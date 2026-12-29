#!/usr/bin/env python3
"""
Monarch Money -> Finance Guardian sync.

Pulls your transactions straight from Monarch's GraphQL API (no CSV download)
and POSTs them to Finance Guardian's /api/monarch/import-rows endpoint, which
makes Monarch authoritative for the covered date range (same importer as the
CSV path: files categories, matches/creates accounts, supersedes stale spend,
keeps your income).

FIRST RUN (one-time auth):
    pip install monarchmoney-enhanced       # or: monarchmoney
    python3 -I scripts/monarch_sync.py
  It will prompt for your Monarch email, password, and MFA code, then cache an
  (encrypted) session so later runs are hands-off for months.

LATER RUNS (hands-off):
    python3 -I scripts/monarch_sync.py                 # year-to-date
    python3 -I scripts/monarch_sync.py --start 2026-01-01 --end 2026-12-31
    python3 -I scripts/monarch_sync.py --no-supersede  # add, don't replace

Run with `python3 -I` so the interpreter does not import stray local modules.
Credentials are entered by you and never leave this machine except to Monarch;
the session file lives under server/data/ (gitignored). This script never prints
your password or token.
"""
import argparse
import asyncio
import datetime as dt
import json
import os
import sys
import urllib.request
import urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SESSION_FILE = os.path.join(REPO, "server", "data", ".monarch_session")
DEFAULT_BASE = "http://localhost:8080/finance-guardian"


def _g(obj, *keys, default=None):
    """Safe nested get: _g(txn, 'merchant', 'name')."""
    cur = obj
    for k in keys:
        if not isinstance(cur, dict):
            return default
        cur = cur.get(k)
        if cur is None:
            return default
    return cur


def normalize(txn):
    """Monarch GraphQL transaction -> Finance Guardian import row."""
    acct_name = _g(txn, "account", "displayName") or _g(txn, "account", "name") or "Unknown"
    mask = _g(txn, "account", "mask")
    # Embed the mask so FG can match this to an existing Plaid-linked account and
    # not create a duplicate (the importer reads a (...1234) suffix).
    if mask and str(mask) not in acct_name:
        acct_name = f"{acct_name} (...{mask})"
    merchant = _g(txn, "merchant", "name") or txn.get("plaidName") or _g(txn, "category", "name") or ""
    return {
        "id": str(txn.get("id") or ""),
        "date": (txn.get("date") or "")[:10],
        "merchant": merchant,
        "category": _g(txn, "category", "name") or "Uncategorized",
        "account": acct_name,
        "amount": txn.get("amount"),
        "pending": bool(txn.get("pending", False)),
    }


async def fetch_transactions(start, end, limit, non_interactive=False):
    try:
        from monarchmoney import MonarchMoney
    except ImportError:
        sys.exit("monarchmoney is not installed.\n  pip install monarchmoney-enhanced   (or: pip install monarchmoney)")

    mm = MonarchMoney()

    logged_in = False
    if os.path.exists(SESSION_FILE):
        try:
            mm.load_session(SESSION_FILE)
            logged_in = True
            print("Using saved Monarch session.")
        except Exception as e:
            print(f"Saved session unusable ({e}); logging in again.")

    if not logged_in and non_interactive:
        # Server/scheduled runs have no TTY for the MFA prompt. Fail clearly so the
        # UI can tell the user to authenticate once from a terminal.
        sys.exit("NO_SESSION: no saved Monarch session. Run `python3 -I scripts/monarch_sync.py` in a terminal once to log in.")

    if not logged_in:
        # interactive_login (monarchmoney-enhanced) prompts for email/password and
        # auto-detects email-OTP vs authenticator MFA. Falls back to classic login.
        if hasattr(mm, "interactive_login"):
            await mm.interactive_login()
        else:
            email = input("Monarch email: ").strip()
            import getpass
            pw = getpass.getpass("Monarch password: ")
            mfa = input("MFA code (blank if none): ").strip()
            await mm.login(email, pw, mfa_secret_key=mfa or None)
        try:
            mm.save_session(SESSION_FILE)
            os.chmod(SESSION_FILE, 0o600)
            print(f"Session saved to {SESSION_FILE}")
        except Exception as e:
            print(f"(Could not save session: {e})")

    print(f"Fetching transactions {start} -> {end} ...")
    data = await mm.get_transactions(limit=limit, start_date=start, end_date=end)
    results = _g(data, "allTransactions", "results", default=None)
    if results is None:
        results = data.get("results") if isinstance(data, dict) else None
    if results is None:
        sys.exit(f"Unexpected response shape from Monarch: {list(data)[:8] if isinstance(data, dict) else type(data)}")
    return results


def post_rows(base_url, rows, supersede):
    url = base_url.rstrip("/") + "/api/monarch/import-rows"
    body = json.dumps({"rows": rows, "supersede": supersede}).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        sys.exit(f"Import failed (HTTP {e.code}): {detail}")
    except urllib.error.URLError as e:
        sys.exit(f"Could not reach Finance Guardian at {url}: {e.reason}\nIs the prod server running? (npm run prod)")


def main():
    today = dt.date.today()
    ap = argparse.ArgumentParser(description="Sync Monarch Money transactions into Finance Guardian.")
    ap.add_argument("--start", default=f"{today.year}-01-01", help="start date YYYY-MM-DD (default: Jan 1 this year)")
    ap.add_argument("--end", default=today.isoformat(), help="end date YYYY-MM-DD (default: today)")
    ap.add_argument("--limit", type=int, default=20000, help="max transactions to fetch")
    ap.add_argument("--base-url", default=os.environ.get("FG_BASE_URL", DEFAULT_BASE), help="Finance Guardian base URL")
    ap.add_argument("--no-supersede", action="store_true", help="add transactions without replacing stale ones")
    ap.add_argument("--non-interactive", action="store_true", help="never prompt; fail if no saved session (for server/cron)")
    args = ap.parse_args()

    results = asyncio.run(fetch_transactions(args.start, args.end, args.limit, non_interactive=args.non_interactive))
    rows = [normalize(t) for t in results]
    rows = [r for r in rows if r["date"] and r["amount"] is not None]
    if not rows:
        sys.exit("No transactions returned for that range.")
    print(f"Pulled {len(rows)} transactions. Importing into Finance Guardian ...")

    summary = post_rows(args.base_url, rows, supersede=not args.no_supersede)
    print("\nImport summary:")
    for k in ("rows", "imported", "skipped", "accountsTouched", "accountsCreated",
              "categoriesFiled", "superseded", "dateRange"):
        if k in summary:
            print(f"  {k:16} {summary[k]}")
    print("\nDone. Open Finance Guardian to see the refreshed numbers.")


if __name__ == "__main__":
    main()
