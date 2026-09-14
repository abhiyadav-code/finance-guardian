# Finance Guardian MCP server

A **read-only** connector that lets a Claude co-work agent read your live
Finance Guardian data, so you can ask planning questions — wealth allocation,
income distribution, debt paydown, "can we afford X?" — against real numbers
instead of copy-pasting.

It only ever `GET`s `/api/state` from your running Finance Guardian server. It
**cannot** move money, edit data, add accounts, or trigger a Plaid sync.

## Tools it exposes

| Tool | What it returns |
| --- | --- |
| `finance_overview` | Net worth, liquid cash, investments, total debt; monthly income vs. bills vs. budgeted discretionary; projected monthly net; top spend categories. Start here. |
| `list_accounts` | Every account with balance, type, owner, institution. |
| `list_liabilities` | Debts only — amount owed, APR, min due, credit limit, 0%-promo end date — for avalanche/snowball planning. |
| `category_spend` | Spend grouped by the category → subcategory hierarchy over a trailing window, with budgets. |
| `search_transactions` | Transactions by merchant text, category, and/or recency. |

## Prerequisites

The Finance Guardian server must be running (the MCP server reads from it):

```bash
npm run prod    # serves the app + API on http://localhost:8080/finance-guardian
```

By default the MCP server reads from `http://localhost:8080/finance-guardian/api`.
Override with the `FG_API` environment variable (e.g. to point at the demo on
`:8081`, or a remote instance).

## Add it to Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` and add:

```json
{
  "mcpServers": {
    "finance-guardian": {
      "command": "node",
      "args": ["/Users/abhiyadav/pocket-pal-proto/mcp/finance-guardian-mcp.mjs"],
      "env": { "FG_API": "http://localhost:8080/finance-guardian/api" }
    }
  }
}
```

Restart Claude Desktop. You'll see a 🔌 with `finance-guardian` and its five
tools. Then just ask, e.g.:

> Given our net worth, cash flow, and debts, how should we split next month's
> surplus across debt paydown, savings, and investments?

Claude will call `finance_overview` / `list_liabilities` / `category_spend` and
reason over your live figures.

## Add it to Claude Code (CLI)

```bash
claude mcp add finance-guardian \
  --env FG_API=http://localhost:8080/finance-guardian/api \
  -- node /Users/abhiyadav/pocket-pal-proto/mcp/finance-guardian-mcp.mjs
```

Or run it directly to sanity-check it (it speaks JSON-RPC over stdio; Ctrl-C to
quit):

```bash
npm run mcp
```

## Safety notes

- **Read-only by construction** — the server has no write path. It cannot be
  told to move money or change your data no matter what any prompt says.
- Runs entirely on your machine; data never leaves your network except to the
  Claude client you connect it to.
- If Finance Guardian isn't running, every tool returns a clear "can't reach"
  error rather than stale data.
