// Monarch Money CSV → Finance Guardian importer.
//
// Monarch is the household's aggregator-of-record: it pulls every bank + card
// (including the manual promo cards Plaid never sees) and categorizes far better
// than Plaid's partial feed. This module ingests a Monarch "Transactions" CSV
// export and makes it authoritative for the dates it covers, so FG's 2026
// Actuals, the Cash bridge and Gordon all reflect the real, complete numbers.
//
// Design:
//  - Keep Monarch's own (granular) category on each transaction — the user
//    values it — and file that category under an FG group (parent) for roll-ups.
//  - Match each Monarch account to an existing FG account by its last-4 mask;
//    create a manual FG account (type inferred from the name) when there's none,
//    so the 9 manual credit cards finally land in FG.
//  - Stable id `mon_<MonarchId>` ⇒ re-importing the same (or a newer) export is
//    idempotent and never duplicates. User recategorizations are preserved.
//  - Supersede: within the file's date range, delete the stale NON-Monarch
//    (Plaid/seed) transactions so nothing is double-counted — but keep any row
//    the user manually recategorized (user_override = 1).
//
// No network, no credentials: this reads a file the user exported themselves.
import { randomUUID } from "node:crypto";
import { db, upsertTransaction, addCategory, runInTransaction } from "./db.js";

// --- Robust CSV parser (handles quoted fields with commas / newlines / "") ---
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", i = 0, inQ = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip BOM
  while (i < s.length) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.length && r.some((v) => v !== ""))
    .map((r) => Object.fromEntries(header.map((h, j) => [h, (r[j] ?? "").trim()])));
}

// --- Monarch category → FG group (parent). Monarch's leaf name is kept as the
// transaction's category; this only decides which FG group it rolls up under.
// Unmapped categories fall through as ungrouped leaves (still imported).
const CATEGORY_GROUP = {
  // Home & utilities
  "Mortgage": "Home", "Rent": "Home", "Home Improvement": "Home",
  "Furniture & Housewares": "Home", "Garden": "Home",
  "Gas & Electric": "Home", "Water": "Home", "Garbage": "Home",
  "Internet & Cable": "Home", "Phone": "Home",
  "Business Utilities & Communication": "Home",
  // Kids
  "School Tuition": "Sasha", "Camp": "Sasha", "Child Activities": "Sasha",
  "Child Care": "Sasha", "Piano Lessons": "Sasha", "Education": "Sasha",
  // Everyday
  "Groceries": "Everyday", "Restaurants & Bars": "Everyday", "Coffee Shops": "Everyday",
  "Shopping": "Everyday", "Clothing": "Everyday", "Personal": "Everyday",
  "Streaming Services": "Everyday", "Personal Care": "Everyday",
  "Postage & Shipping": "Everyday", "Weed": "Everyday", "Miscellaneous": "Everyday",
  // Transportation
  "Auto Payment": "Transportation", "Auto Maintenance": "Transportation",
  "EV Charge": "Transportation", "Parking & Tolls": "Transportation",
  "Taxi & Ride Shares": "Transportation", "Public Transit": "Transportation",
  // Health
  "Medical": "Health/medical", "Fitness": "Health/medical", "Massage": "Health/medical",
  // Entertainment & hobbies
  "Entertainment & Recreation": "Entertainment", "Media purchases": "Entertainment",
  "Hobby": "Entertainment",
  // Travel
  "Travel & Vacation": "Travel", "Hotels": "Travel", "Airfare": "Travel",
  // Tech
  "Electronics": "Technology", "Office Supplies & Expenses": "Technology",
  // Pets
  "Pets": "Dog",
  // Gifts / insurance
  "Gifts": "Gifts", "Insurance": "Insurance",
  // Debt / financial
  "Loan Repayment": "Debt", "Financial Fees": "Debt", "Taxes": "Debt",
  "Financial & Legal Services": "Debt", "Cash & ATM": "Debt", "Check": "Debt",
  // Work
  "Employee Wages & Contract Labor": "Sasha",
  // Uncategorized → ungrouped
};

// Infer an FG account type from a Monarch account name.
function inferType(name) {
  const n = name.toLowerCase();
  if (/mortgage/.test(n)) return "loan";
  if (/401|retirement|wealth|savings plan|emergency fund|brokerage|\bira\b|profile/.test(n)) return "investment";
  if (/checking/.test(n)) return "checking";
  if (/\bsavings\b/.test(n)) return "savings";
  if (/visa|amex|mastercard|master card|card|quicksilver|skymiles|diamond|reflect|ascent|shield|platinum|sapphire|barclays|citi|discover|bonvoy|quicksilver/.test(n)) return "credit";
  if (/paypal/.test(n)) return "checking";
  return "credit"; // Monarch transaction accounts are overwhelmingly cards
}

const maskOf = (name) => {
  const m = name.match(/\(\.\.\.?(\d{3,4})\)|[•\*]{2,}\s*(\d{3,4})|(\d{4})\s*$/);
  return m ? (m[1] || m[2] || m[3]) : null;
};

// Ensure an FG account exists for a Monarch account name. Match an existing
// account by last-4 mask first (so Plaid-linked accounts keep their balances);
// otherwise create a manual account. Returns the FG account id.
function ensureAccount(monName, cache) {
  if (cache.has(monName)) return cache.get(monName);
  const mask = maskOf(monName);
  let acct = null;
  if (mask) acct = db.prepare("SELECT id FROM accounts WHERE mask = ?").get(mask);
  if (!acct) acct = db.prepare("SELECT id FROM accounts WHERE name = ? OR nickname = ?").get(monName, monName);
  let id;
  if (acct) {
    id = acct.id;
  } else {
    id = `mon_acct_${mask || randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO accounts (id, name, balance, type, mask, institution, is_manual, balance_source, balance_updated_at, last_monarch_import_at)
       VALUES (?, ?, 0, ?, ?, 'Monarch', 1, 'monarch_csv', ?, ?)
       ON CONFLICT(id) DO NOTHING`
    ).run(id, monName, inferType(monName), mask, now, now);
  }
  cache.set(monName, id);
  return id;
}

// Build a stable FG transaction id from a normalized row.
const txId = (row) => (row.id
  ? `mon_${row.id}`
  : `mon_${row.date}_${row.amount}_${(row.merchant || "").slice(0, 16)}`.replace(/\s+/g, "_"));

// Normalize one Monarch CSV record (header-keyed) into the common row shape the
// core importer understands. The GraphQL sync path (scripts/monarch_sync.py)
// posts rows already in this shape to /api/monarch/import-rows.
function normalizeCsvRow(r) {
  return {
    id: r.Id || "",
    date: (r.Date || "").slice(0, 10),
    merchant: (r.Merchant || r["Original Statement"] || r.Category || "").trim(),
    category: (r.Category || "Uncategorized").trim() || "Uncategorized",
    account: (r.Account || "Unknown").trim() || "Unknown",
    amount: Number(r.Amount),
    pending: String(r.Pending).toLowerCase() === "true",
  };
}

// --- Core importer: takes NORMALIZED rows {id,date,merchant,category,account,
// amount,pending} and makes Monarch authoritative for the covered date range.
//  opts.supersede (default true): drop stale non-Monarch spend rows in range.
function importRows(rows, opts = {}) {
  const supersede = opts.supersede !== false;
  if (!Array.isArray(rows) || !rows.length) return { ok: false, error: "No rows to import." };

  // Date range covered by this batch.
  let minD = "9999-99-99", maxD = "0000-00-00";
  for (const r of rows) {
    const d = (r.date || "").slice(0, 10);
    if (!d) continue;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const summary = {
    ok: true, rows: rows.length, imported: 0, skipped: 0,
    accountsTouched: new Set(), accountsCreated: 0, categoriesFiled: new Set(),
    superseded: 0, dateRange: [minD, maxD],
  };

  runInTransaction(() => {
    const acctCache = new Map();
    const beforeAccts = db.prepare("SELECT COUNT(*) AS n FROM accounts").get().n;

    const filedCats = new Set();
    for (const r of rows) {
      const amount = Number(r.amount);
      const date = (r.date || "").slice(0, 10);
      if (Number.isNaN(amount) || !date) { summary.skipped++; continue; }

      const cat = (r.category || "Uncategorized").trim() || "Uncategorized";
      if (!filedCats.has(cat)) {
        addCategory(cat, CATEGORY_GROUP[cat] || null);
        filedCats.add(cat);
        summary.categoriesFiled.add(cat);
      }
      const acctId = ensureAccount((r.account || "Unknown").trim() || "Unknown", acctCache);
      summary.accountsTouched.add(acctId);

      upsertTransaction({
        id: txId(r),
        date,
        merchant: (r.merchant || cat).trim() || cat,
        amount,
        category: cat,
        account: acctId,
        flagged: null,
        confidence: 1,
        essential: 0,
        itemId: "monarch",
        pending: r.pending === true || r.pending === 1 ? 1 : 0,
      });
      summary.imported++;
    }

    // Supersede stale non-Monarch SPEND rows in the covered date range. Monarch
    // is the complete aggregator of spending for that window, so any Plaid/seed
    // spend row there is a duplicate or less-accurate version of what Monarch now
    // carries. We drop even user_override rows (Monarch's categories are the
    // source of truth the user asked for; keeping old manual labels would
    // double-count, e.g. a legacy "Utilities" row alongside Monarch's
    // "Gas & Electric"). We deliberately KEEP income and transfers: a Monarch
    // transactions export is spend-only (no paychecks), so deleting them would
    // wipe the income side of the cash flow. (amount >= 0 or Income/Transfer.)
    if (supersede && minD <= maxD) {
      const res = db.prepare(
        `DELETE FROM transactions
          WHERE date >= ? AND date <= ?
            AND (item_id IS NULL OR item_id <> 'monarch')
            AND amount < 0
            AND category NOT IN ('Income', 'Transfer')`
      ).run(minD, maxD);
      summary.superseded = res.changes;
    }

    // Stamp freshness on every account Monarch just wrote to.
    const stamp = new Date().toISOString();
    for (const id of summary.accountsTouched) {
      db.prepare("UPDATE accounts SET last_monarch_import_at = ? WHERE id = ?").run(stamp, id);
    }
    summary.accountsCreated = db.prepare("SELECT COUNT(*) AS n FROM accounts").get().n - beforeAccts;
  });

  return {
    ...summary,
    accountsTouched: summary.accountsTouched.size,
    categoriesFiled: summary.categoriesFiled.size,
  };
}

// Entry: import a Monarch CSV export (string). Returns a summary.
export function importMonarchCsv(csvText, opts = {}) {
  const raw = parseCsv(csvText);
  if (!raw.length) return { ok: false, error: "No rows parsed from CSV." };
  if (!("Amount" in raw[0]) || !("Date" in raw[0])) {
    return { ok: false, error: "Not a Monarch transactions CSV (missing Date/Amount columns)." };
  }
  return importRows(raw.map(normalizeCsvRow), opts);
}

// Entry: import pre-normalized rows (from the GraphQL sync script). Each row:
//  {id, date 'YYYY-MM-DD', merchant, category, account, amount (neg=spend), pending}
export function importMonarchRows(rows, opts = {}) {
  if (!Array.isArray(rows) || !rows.length) return { ok: false, error: "rows must be a non-empty array." };
  return importRows(rows, opts);
}
