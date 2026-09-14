#!/usr/bin/env node
// Finance Guardian MCP server (read-only).
//
// Exposes your self-hosted Finance Guardian data to a Claude co-work agent so
// you can ask planning questions ("how should we split income across debt,
// savings, and investments?") against LIVE numbers — no copy-paste.
//
// It is strictly read-only: it only ever GETs /api/state from the running
// Finance Guardian server. It cannot move money, edit data, or trigger a Plaid
// sync. Point it at your instance with FG_API (default: local prod on :8080).
//
// Run it from Claude Desktop / Claude Code as a stdio MCP server:
//   node --experimental-sqlite mcp/finance-guardian-mcp.mjs
// (the flag isn't needed here since we use HTTP, but harmless.) See README-MCP.md.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const API = (process.env.FG_API || "http://localhost:8080/finance-guardian/api").replace(/\/$/, "");

async function getState() {
  let res;
  try {
    res = await fetch(`${API}/state`);
  } catch (e) {
    throw new Error(`Can't reach Finance Guardian at ${API} (${e.message}). Is the server running? Set FG_API to override.`);
  }
  if (!res.ok) throw new Error(`Finance Guardian returned ${res.status} for ${API}/state`);
  return res.json();
}

// ----- helpers (mirror the app's conventions) -----
const CADENCE_PER_MONTH = { weekly: 4.33, biweekly: 2.17, semimonthly: 2, monthly: 1, quarterly: 1 / 3, annually: 1 / 12 };
const monthly = (amount, cadence) => (amount || 0) * (CADENCE_PER_MONTH[cadence] ?? 1);
const owedOf = (a) => Math.max(0, -(a.balance || 0));
const usd = (n) => `$${Math.round(n).toLocaleString("en-US")}`;
const LIQUID = new Set(["checking", "savings"]);
const daysAgo = (iso) => (Date.now() - new Date(iso).getTime()) / 864e5;
const isSpend = (t) => t.amount < 0 && t.category !== "Transfer";

function overview(state) {
  const { accounts = [], income = [], outflows = [], budgets = {}, transactions = [] } = state;
  const netWorth = accounts.reduce((s, a) => s + (a.balance || 0), 0);
  const liquid = accounts.filter((a) => LIQUID.has(a.type)).reduce((s, a) => s + (a.balance || 0), 0);
  const investments = accounts.filter((a) => a.type === "investment").reduce((s, a) => s + (a.balance || 0), 0);
  const debt = accounts.reduce((s, a) => s + owedOf(a), 0);

  const monthlyIncome = income.filter((i) => i.active).reduce((s, i) => s + monthly(i.amount, i.cadence), 0);
  const monthlyBills = outflows.reduce((s, o) => s + monthly(o.amount, o.cadence), 0);
  const monthlyDiscretionary = Object.values(budgets).reduce((s, n) => s + (n || 0), 0);
  const projectedMonthlyNet = monthlyIncome - monthlyBills - monthlyDiscretionary;

  // trailing-90d actual spend, monthly
  const spend = new Map();
  for (const t of transactions) {
    if (!isSpend(t) || daysAgo(t.date) > 90) continue;
    spend.set(t.category, (spend.get(t.category) ?? 0) + Math.abs(t.amount) / 3);
  }
  const topCategories = [...spend.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([category, m]) => ({ category, monthlySpend: Math.round(m) }));

  return {
    netWorth, liquidCash: liquid, investments, totalDebt: debt,
    monthlyIncome: Math.round(monthlyIncome),
    monthlyBills: Math.round(monthlyBills),
    monthlyBudgetedDiscretionary: Math.round(monthlyDiscretionary),
    projectedMonthlyNet: Math.round(projectedMonthlyNet),
    accountCount: accounts.length,
    topSpendCategories: topCategories,
  };
}

function humanOverview(o) {
  return [
    `Net worth: ${usd(o.netWorth)}`,
    `  · Liquid cash (checking+savings): ${usd(o.liquidCash)}`,
    `  · Investments: ${usd(o.investments)}`,
    `  · Total debt owed: ${usd(o.totalDebt)}`,
    ``,
    `Monthly cash flow:`,
    `  · Recurring income: ${usd(o.monthlyIncome)}`,
    `  · Scheduled bills: ${usd(o.monthlyBills)}`,
    `  · Budgeted discretionary: ${usd(o.monthlyBudgetedDiscretionary)}`,
    `  · Projected net / month: ${o.projectedMonthlyNet >= 0 ? "+" : "-"}${usd(Math.abs(o.projectedMonthlyNet))}`,
    ``,
    `Top spend categories (trailing 90d, monthly):`,
    ...o.topSpendCategories.map((c) => `  · ${c.category}: ${usd(c.monthlySpend)}/mo`),
  ].join("\n");
}

// ----- tool definitions -----
const TOOLS = [
  {
    name: "finance_overview",
    description:
      "High-level snapshot for planning: net worth, liquid cash, investments, total debt, monthly recurring income vs. bills vs. budgeted discretionary, projected monthly net, and top spend categories. Start here for wealth / income-distribution questions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_accounts",
    description: "All accounts with balance, type (checking/savings/investment/credit/loan), owner, and institution. Credit/loan balances are negative (money owed).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_liabilities",
    description: "Debts only (credit cards + loans) with amount owed, APR, minimum due, credit limit, and any 0%-promo end date — for debt-paydown and avalanche/snowball planning.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "category_spend",
    description: "Spend grouped by the two-level category → subcategory hierarchy over a trailing window. Use to see where money goes and to reason about budgets.",
    inputSchema: {
      type: "object",
      properties: { sinceDays: { type: "number", description: "Trailing window in days (default 90)." } },
      additionalProperties: false,
    },
  },
  {
    name: "search_transactions",
    description: "Find transactions by free-text merchant match, category, and/or recency. Returns newest first.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive substring of the merchant name." },
        category: { type: "string", description: "Exact category/subcategory to filter by." },
        sinceDays: { type: "number", description: "Only transactions within this many days." },
        limit: { type: "number", description: "Max rows to return (default 50, max 200)." },
      },
      additionalProperties: false,
    },
  },
];

function toolResult(text) {
  return { content: [{ type: "text", text }] };
}

async function callTool(name, args = {}) {
  const state = await getState();
  switch (name) {
    case "finance_overview": {
      const o = overview(state);
      return toolResult(`${humanOverview(o)}\n\n---\nJSON:\n${JSON.stringify(o, null, 2)}`);
    }
    case "list_accounts": {
      const rows = (state.accounts || []).map((a) => ({
        name: a.nickname || a.name, type: a.type, balance: Math.round(a.balance || 0),
        owner: a.owner ?? null, institution: a.institution ?? null, mask: a.mask ?? null,
      })).sort((a, b) => b.balance - a.balance);
      return toolResult(JSON.stringify(rows, null, 2));
    }
    case "list_liabilities": {
      const rows = (state.accounts || [])
        .filter((a) => a.type === "credit" || a.type === "loan")
        .map((a) => ({
          name: a.nickname || a.name, type: a.type, owed: Math.round(owedOf(a)),
          apr: a.apr ?? null, minDue: a.minDue ?? null, creditLimit: a.creditLimit ?? null,
          promoAprUntil: a.promoAprUntil ?? null, owner: a.owner ?? null,
        }))
        .sort((a, b) => b.owed - a.owed);
      const total = rows.reduce((s, r) => s + r.owed, 0);
      return toolResult(`Total owed: ${usd(total)} across ${rows.length} liabilities.\n\n${JSON.stringify(rows, null, 2)}`);
    }
    case "category_spend": {
      const sinceDays = Number(args.sinceDays) > 0 ? Number(args.sinceDays) : 90;
      const months = sinceDays / 30;
      const spend = new Map();
      for (const t of state.transactions || []) {
        if (!isSpend(t) || daysAgo(t.date) > sinceDays) continue;
        spend.set(t.category, (spend.get(t.category) ?? 0) + Math.abs(t.amount));
      }
      const tree = state.categoryTree || [];
      const budgets = state.budgets || {};
      const groups = tree.map(({ group, subcategories }) => {
        const subs = subcategories
          .map((c) => ({ subcategory: c, total: Math.round(spend.get(c) ?? 0), perMonth: Math.round((spend.get(c) ?? 0) / months), budget: budgets[c] ?? null }))
          .filter((s) => s.total > 0 || s.budget);
        const groupTotal = subs.reduce((s, x) => s + x.total, 0);
        return { group, perMonth: Math.round(groupTotal / months), total: groupTotal, subcategories: subs };
      }).filter((g) => g.total > 0).sort((a, b) => b.total - a.total);
      return toolResult(`Spend by category over the last ${sinceDays} days:\n\n${JSON.stringify(groups, null, 2)}`);
    }
    case "search_transactions": {
      const q = (args.query || "").toLowerCase();
      const cat = args.category;
      const sinceDays = Number(args.sinceDays) > 0 ? Number(args.sinceDays) : Infinity;
      const limit = Math.min(200, Number(args.limit) > 0 ? Number(args.limit) : 50);
      const rows = (state.transactions || [])
        .filter((t) => (!q || (t.merchant || "").toLowerCase().includes(q)))
        .filter((t) => (!cat || t.category === cat))
        .filter((t) => daysAgo(t.date) <= sinceDays)
        .sort((a, b) => +new Date(b.date) - +new Date(a.date))
        .slice(0, limit)
        .map((t) => ({ date: t.date.slice(0, 10), merchant: t.merchant, amount: Math.round(t.amount), category: t.category }));
      return toolResult(`${rows.length} transaction(s):\n\n${JSON.stringify(rows, null, 2)}`);
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ----- wire up the server -----
const server = new Server(
  { name: "finance-guardian", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    return await callTool(req.params.name, req.params.arguments || {});
  } catch (e) {
    return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[finance-guardian-mcp] ready (read-only). Data source: ${API}`);
