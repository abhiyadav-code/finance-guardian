// Finance Guardian local backend.
// - Serves the REST API at {BASE_PATH}/api/*
// - In production, also serves the built frontend from /dist under {BASE_PATH}
// Mounted under a base path (default /finance-guardian) so multiple local apps
// can share a host. Keep BASE_PATH in sync with vite.config.ts.
// Run: npm run server   (dev)  or  npm start  (build + serve on one port)
import express from "express";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as store from "./db.js";
import * as plaid from "./plaid.js";
import { computeBrief } from "./brief.js";
import { aiConfigured, suggestBudgetCuts } from "./ai.js";
import * as gordon from "./gordon.js";
import { importMonarchCsv, importMonarchRows } from "./monarch.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8787;
const BASE_PATH = process.env.BASE_PATH || "/finance-guardian";
const INSTANCE = process.env.FG_INSTANCE || "local";

const app = express();
app.use(express.json({ limit: "16mb" })); // Monarch CSV/rows imports can be large

// Permissive CORS so the Vite dev server (different port) can talk to us.
// In single-process production mode this is same-origin and a no-op.
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const ok = (res, data = { ok: true }) => res.json(data);
const wrap = (fn) => (req, res) => {
  try {
    return fn(req, res);
  } catch (e) {
    console.error(`[api] ${req.method} ${req.path}`, e);
    res.status(500).json({ error: e instanceof Error ? e.message : "Unknown error" });
  }
};

// ----- API router, mounted at {BASE_PATH}/api -----
const api = express.Router();

api.get("/health", (_req, res) => ok(res, { ok: true, ts: new Date().toISOString() }));

// Which instance is this + Plaid env — drives the DEMO/LIVE badge in the UI.
api.get("/config", (_req, res) => res.json({ instance: INSTANCE, plaid: plaid.plaidStatus(), ai: { configured: aiConfigured() } }));

// Full app state for store hydration
api.get("/state", wrap((_req, res) => res.json(store.getState())));

// Mutations — mirror the Zustand store actions
api.post("/transactions/:id/recategorize", wrap((req, res) => {
  const { category } = req.body ?? {};
  if (!category) return res.status(400).json({ error: "category required" });
  const found = store.recategorize(req.params.id, category);
  if (!found) return res.status(404).json({ error: "transaction not found" });
  ok(res);
}));

// Import a Monarch Money "Transactions" CSV export. Body: { csv: "<file text>",
// supersede?: boolean }. Makes Monarch authoritative for its date range.
api.post("/monarch/import", wrap((req, res) => {
  const { csv, supersede } = req.body ?? {};
  if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "csv (string) required" });
  const result = importMonarchCsv(csv, { supersede: supersede !== false });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// Import pre-normalized Monarch rows pulled over the GraphQL API by
// scripts/monarch_sync.py. Body: { rows: [{id,date,merchant,category,account,
// amount,pending}], supersede?: boolean }. Same importer as the CSV path.
api.post("/monarch/import-rows", wrap((req, res) => {
  const { rows, supersede } = req.body ?? {};
  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: "rows (non-empty array) required" });
  const result = importMonarchRows(rows, { supersede: supersede !== false });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
}));

// One-click "Sync from Monarch": run scripts/monarch_sync.py, which pulls over
// the Monarch GraphQL API and imports via /monarch/import-rows. Needs a saved
// session (authenticate once from a terminal); otherwise returns no_session.
api.post("/monarch/sync", wrap((req, res) => {
  const { start, end, supersede } = req.body ?? {};
  const repoRoot = join(__dirname, "..");
  const script = join(repoRoot, "scripts", "monarch_sync.py");
  const args = ["-I", script, "--non-interactive"];
  const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (isDate(start)) args.push("--start", start);
  if (isDate(end)) args.push("--end", end);
  if (supersede === false) args.push("--no-supersede");
  execFile("python3", args, { cwd: repoRoot, timeout: 180000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
    const log = `${stdout || ""}${stderr || ""}`.trim();
    if (err) {
      const noSession = /NO_SESSION/.test(log);
      const missingLib = /No module named|not installed/.test(log);
      // 409 for user-actionable preconditions (log in / install), 500 for real faults.
      return res.status(noSession || missingLib ? 409 : 500).json({
        ok: false,
        error: noSession ? "no_session" : missingLib ? "missing_dependency" : "sync_failed",
        log: log.slice(-4000),
      });
    }
    res.json({ ok: true, log: log.slice(-4000) });
  });
}));

api.post("/institutions", wrap((req, res) => {
  const { institutionName, accounts = [], transactions = [] } = req.body ?? {};
  if (!institutionName) return res.status(400).json({ error: "institutionName required" });
  store.addInstitution(institutionName, accounts, transactions);
  ok(res);
}));

api.post("/budgets", wrap((req, res) => {
  const { category, amount } = req.body ?? {};
  if (!category || typeof amount !== "number") return res.status(400).json({ error: "category and numeric amount required" });
  store.setBudget(category, amount);
  ok(res);
}));

// Auto-generate budget baselines from local transaction history (no Plaid call).
api.post("/budgets/generate", wrap((_req, res) => res.json({ created: plaid.generateBudgets() })));

api.post("/categories", wrap((req, res) => {
  const { name, parent } = req.body ?? {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: "name required" });
  res.json({ name: store.addCategory(name, parent ?? null) });
}));

// Re-file a leaf under a different group (parent === null → top level).
api.patch("/categories/:name", wrap((req, res) => {
  const { parent } = req.body ?? {};
  const ok = store.setCategoryParent(decodeURIComponent(req.params.name), parent ?? null);
  if (!ok) return res.status(404).json({ error: "category not found" });
  res.json({ ok: true });
}));

api.delete("/categories/:name", wrap((req, res) => {
  const result = store.deleteCategory(decodeURIComponent(req.params.name));
  if (!result.deleted) return res.status(400).json({ error: result.reason });
  res.json(result);
}));

// ----- Accounts: manual accounts + nicknames -----
api.post("/accounts", wrap((req, res) => {
  const { name, type, balance, nickname } = req.body ?? {};
  if (!name || !type) return res.status(400).json({ error: "name and type required" });
  try {
    res.json({ id: store.createManualAccount({ name, type, balance, nickname }) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "invalid account" });
  }
}));

api.patch("/accounts/:id/nickname", wrap((req, res) => {
  if (!store.setAccountNickname(req.params.id, req.body?.nickname ?? "")) return res.status(404).json({ error: "account not found" });
  ok(res);
}));

api.patch("/accounts/:id/balance", wrap((req, res) => {
  const { balance } = req.body ?? {};
  if (typeof balance !== "number") return res.status(400).json({ error: "numeric balance required" });
  try {
    if (!store.setManualBalance(req.params.id, balance)) return res.status(404).json({ error: "account not found" });
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : "cannot set balance" });
  }
  ok(res);
}));

api.delete("/accounts/:id", wrap((req, res) => {
  try {
    if (!store.deleteManualAccount(req.params.id)) return res.status(404).json({ error: "account not found" });
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : "cannot delete" });
  }
  ok(res);
}));

api.get("/accounts/:id/history", wrap((req, res) => res.json({ history: store.getAccountHistory(req.params.id) })));

// ----- Planned cash-flow adjustments (forecast) -----
api.post("/planned", wrap((req, res) => {
  const { name, kind, amount, category, startMonth, endMonth } = req.body ?? {};
  if (!name || !kind || !startMonth) return res.status(400).json({ error: "name, kind, startMonth required" });
  try {
    res.json({ id: store.addPlannedItem({ name, kind, amount, category, startMonth, endMonth }) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "invalid item" });
  }
}));
api.patch("/planned/:id", wrap((req, res) => {
  if (!store.updatePlannedItem(req.params.id, req.body ?? {})) return res.status(404).json({ error: "not found" });
  ok(res);
}));
api.delete("/planned/:id", wrap((req, res) => {
  if (!store.deletePlannedItem(req.params.id)) return res.status(404).json({ error: "not found" });
  ok(res);
}));

// ----- Long-term goals (FIRE / 529 / debt cliff / runway) -----
api.get("/goals", wrap((_req, res) => res.json({ goals: store.getGoals() })));
api.post("/goals", wrap((req, res) => {
  if (!req.body?.name || !String(req.body.name).trim()) return res.status(400).json({ error: "name required" });
  try {
    res.json({ id: store.createGoal(req.body) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "invalid goal" });
  }
}));
api.patch("/goals/:id", wrap((req, res) => {
  if (!store.updateGoal(req.params.id, req.body ?? {})) return res.status(404).json({ error: "goal not found" });
  gordon.writeLiveStateMirror(); // let Gordon see milestone/target edits
  ok(res);
}));
api.delete("/goals/:id", wrap((req, res) => {
  if (!store.deleteGoal(req.params.id)) return res.status(404).json({ error: "goal not found" });
  ok(res);
}));

// ----- Budget savings suggestions (Claude when configured, else heuristic) -----
api.post("/budget/suggest", async (req, res) => {
  try {
    const goal = req.body?.goal || "balanced";
    const stats = store.computeCategoryStats();
    if (aiConfigured()) {
      try {
        const suggestions = await suggestBudgetCuts(stats, goal);
        return res.json({ source: "ai", suggestions });
      } catch (e) {
        console.warn("[ai] budget suggest failed, using heuristic:", e instanceof Error ? e.message : e);
      }
    }
    res.json({ source: "heuristic", suggestions: store.heuristicBudgetSuggestions(goal) });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "suggest failed" });
  }
});

// ----- Reports -----
api.get("/reports/cc-payments", wrap((_req, res) =>
  res.json({ payments: store.getCcPaymentsByMonth(), balances: store.getCcBalanceByMonth() })
));

// ----- Agent brief (read-only) -----
// A compact "what needs attention" feed for an assistant (e.g. a Daily Exec
// brief agent). Optionally gate with FG_AGENT_TOKEN via ?token= or a
// Bearer/X-Agent-Token header. Read-only; never exposes account numbers/tokens.
const AGENT_TOKEN = process.env.FG_AGENT_TOKEN || "";
function agentAuthorized(req) {
  if (!AGENT_TOKEN) return true; // no token configured → open on localhost
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const provided = req.query.token || req.headers["x-agent-token"] || bearer;
  return provided === AGENT_TOKEN;
}
api.get("/agent/brief", wrap((req, res) => {
  if (!agentAuthorized(req)) return res.status(401).json({ error: "unauthorized" });
  const { accounts } = store.getState();
  res.json(computeBrief(accounts));
}));

api.post("/income/:id/toggle", wrap((req, res) => {
  store.toggleIncome(req.params.id);
  ok(res);
}));

api.post("/income/:id/amount", wrap((req, res) => {
  const { amount } = req.body ?? {};
  if (typeof amount !== "number") return res.status(400).json({ error: "numeric amount required" });
  store.setIncomeAmount(req.params.id, amount);
  ok(res);
}));

// Rename / reclassify a recurring income or bill stream (persists across syncs)
api.patch("/income/:id", wrap((req, res) => {
  if (!store.updateIncomeStream(req.params.id, req.body ?? {})) return res.status(404).json({ error: "stream not found" });
  ok(res);
}));
api.patch("/outflows/:id", wrap((req, res) => {
  if (!store.updateOutflowStream(req.params.id, req.body ?? {})) return res.status(404).json({ error: "stream not found" });
  ok(res);
}));
api.delete("/income/:id", wrap((req, res) => {
  if (!store.dismissIncomeStream(req.params.id)) return res.status(404).json({ error: "stream not found" });
  ok(res);
}));
api.delete("/outflows/:id", wrap((req, res) => {
  if (!store.dismissOutflowStream(req.params.id)) return res.status(404).json({ error: "stream not found" });
  ok(res);
}));

// ----- Liabilities -----
api.patch("/accounts/:id/liability", wrap((req, res) => {
  const patch = req.body ?? {};
  const found = store.updateLiability(req.params.id, patch);
  if (!found) return res.status(404).json({ error: "account not found" });
  ok(res);
}));

// Freeze / refresh the checking snapshot used for payment allocation.
api.post("/liabilities/snapshot", wrap((req, res) => {
  const { value } = req.body ?? {};
  res.json({ fundingSnapshot: store.setFundingSnapshot(typeof value === "number" ? value : undefined) });
}));

// Manually reclassify an account's type (e.g. a brokerage CMA Plaid calls cash).
api.post("/accounts/:id/type", wrap((req, res) => {
  const { type } = req.body ?? {};
  if (!type) return res.status(400).json({ error: "type required" });
  try {
    if (!store.setAccountType(req.params.id, type)) return res.status(404).json({ error: "account not found" });
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : "invalid type" });
  }
  ok(res);
}));

// Choose which cash account funds the payments.
api.post("/liabilities/funding", wrap((req, res) => {
  const { accountId } = req.body ?? {};
  if (!accountId) return res.status(400).json({ error: "accountId required" });
  if (!store.setFundingAccount(accountId)) return res.status(404).json({ error: "account not found" });
  ok(res);
}));

// ----- Plaid -----
const asyncWrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    const pd = e?.response?.data;
    if (pd) console.error("[plaid]", req.path, pd);
    else console.error("[plaid]", req.path, e);
    res.status(502).json({ error: pd?.error_message || (e instanceof Error ? e.message : "Plaid error"), plaid: pd });
  }
};

api.get("/plaid/status", (_req, res) => res.json(plaid.plaidStatus()));

api.post("/plaid/link-token", asyncWrap(async (_req, res) => {
  if (!plaid.isConfigured()) return res.status(400).json({ error: "Plaid not configured" });
  const linkToken = await plaid.createLinkToken();
  res.json({ link_token: linkToken });
}));

api.post("/plaid/exchange", asyncWrap(async (req, res) => {
  const { public_token, institution } = req.body ?? {};
  if (!public_token) return res.status(400).json({ error: "public_token required" });
  const result = await plaid.exchangePublicToken(public_token, institution);
  res.json(result);
}));

api.post("/plaid/sync", asyncWrap(async (_req, res) => {
  const result = await plaid.syncAll();
  gordon.writeLiveStateMirror(); // refresh Gordon's mirror with new balances
  res.json(result);
}));

// ----- Gordon (Gemini advisor) bridge -----
// Ingest a GordonFeedPayload directly (the file-bridge watcher does the same).
api.post("/gordon/ingest", wrap((req, res) => {
  const feed = req.body ?? {};
  if (!feed || typeof feed !== "object") return res.status(400).json({ error: "JSON payload required" });
  const result = store.ingestGordonFeed(feed);
  gordon.writeLiveStateMirror();
  res.json(result);
}));
// Poll the file bridge on demand (the "↻ Sync from Gordon" button). Always
// refreshes the outbound mirror too, so Gordon sees the latest live state.
api.post("/gordon/sync", wrap((_req, res) => {
  const result = gordon.maybeIngestFeed();
  gordon.writeLiveStateMirror();
  res.json(result ?? { ingested: 0, note: "no newer feed" });
}));
// React to a recommendation: accept (-> goal + budget), dismiss, or modify.
api.post("/gordon/recommendations/:id/react", wrap((req, res) => {
  const { action, userNote } = req.body ?? {};
  const result = gordon.reactToRecommendation(req.params.id, action, userNote ?? null);
  if (!result.ok) return res.status(result.error === "recommendation not found" ? 404 : 400).json(result);
  res.json(result);
}));

// Dev/sandbox smoke test: add a fake sandbox bank end-to-end, no browser needed.
api.post("/plaid/sandbox/quick-add", asyncWrap(async (req, res) => {
  if (!plaid.isConfigured()) return res.status(400).json({ error: "Plaid not configured" });
  const result = await plaid.sandboxQuickAdd(req.body?.institution_id);
  res.json(result);
}));

// Unknown API routes return JSON 404 (never fall through to the SPA shell)
api.use((_req, res) => res.status(404).json({ error: "not found" }));

app.use(`${BASE_PATH}/api`, api);

// ----- Serve built frontend in production (single process) -----
const distDir = join(__dirname, "..", "dist");
if (existsSync(distDir)) {
  app.use(BASE_PATH, express.static(distDir));
  // SPA fallback: any non-API path under BASE_PATH returns index.html
  app.get(`${BASE_PATH}/*`, (_req, res) => res.sendFile(join(distDir, "index.html")));
}

// Convenience: bare root redirects to the app's base path
app.get("/", (_req, res) => res.redirect(`${BASE_PATH}/`));

app.listen(PORT, () => {
  console.log(`Finance Guardian [${INSTANCE}] · Plaid ${plaid.plaidStatus().env}${plaid.isConfigured() ? "" : " (not configured)"}`);
  console.log(`  API   http://localhost:${PORT}${BASE_PATH}/api`);
  if (existsSync(distDir)) console.log(`  App   http://localhost:${PORT}${BASE_PATH}/`);
  gordon.startBridge(); // mirror live state + watch gordon_feed.json
});
