# Monarch → Finance Guardian sync

Pull your transactions straight from Monarch Money's API into Finance Guardian —
no CSV download. Monarch becomes authoritative for the dates it covers (it files
categories, matches/creates accounts incl. the manual promo cards, replaces stale
spend, and keeps your income).

## One-time setup

```bash
pip install monarchmoney-enhanced          # the maintained fork (interactive_login + MFA)
python3 -I scripts/monarch_sync.py          # first run: prompts for email / password / MFA
```

The first run caches an encrypted session to `server/data/.monarch_session`
(gitignored). It lasts months, so later runs never prompt.

> Your credentials are entered by you and go only to Monarch. The script never
> prints your password or token, and never sends anything to Finance Guardian
> except the transaction rows.

## Everyday use

- **From the app:** open **Accounts → "Sync from Monarch"**. One click; it runs
  this script (non-interactive) and refreshes the whole app.
- **From a terminal:**
  ```bash
  python3 -I scripts/monarch_sync.py                      # year-to-date
  python3 -I scripts/monarch_sync.py --start 2026-01-01 --end 2026-12-31
  python3 -I scripts/monarch_sync.py --no-supersede       # add, don't replace
  ```

The prod server (`npm run prod`) must be running — the script POSTs to
`http://localhost:8080/finance-guardian/api/monarch/import-rows`.

## Fully hands-off (scheduled daily)

`com.financeguardian.monarch-sync.plist` is a launchd template. Install it:

```bash
# 1) edit the plist: replace __REPO__ with this repo's absolute path
# 2) copy into place and load it
cp scripts/com.financeguardian.monarch-sync.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.financeguardian.monarch-sync.plist
```

It runs the sync every day at 6:00 AM (edit `StartCalendarInterval` to taste).
Logs go to `server/data/monarch-sync.log`. Needs the one-time login above and the
prod server running when it fires.

To stop it: `launchctl unload ~/Library/LaunchAgents/com.financeguardian.monarch-sync.plist`.
