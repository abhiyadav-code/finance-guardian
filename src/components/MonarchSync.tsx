import { Download, RefreshCw, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { useFinanceStore } from "@/lib/finance-store";
import { toast } from "sonner";

// "Sync from Monarch" — pulls transactions over the Monarch GraphQL API (via the
// server running scripts/monarch_sync.py) with no CSV download. Falls back to a
// manual CSV import for ad-hoc use. After either, the store re-hydrates so the
// whole app reflects the fresh numbers.
export function MonarchSync() {
  const hydrate = useFinanceStore((s) => s.hydrate);
  const [busy, setBusy] = useState<null | "sync" | "csv">(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const runSync = async () => {
    if (busy) return;
    setBusy("sync");
    const t = toast.loading("Pulling transactions from Monarch…");
    try {
      const r = await api.monarchSync();
      if (!r.ok) throw new Error(r.error || "sync_failed");
      await hydrate();
      toast.success("Synced from Monarch", { id: t, description: "Finance Guardian now reflects your latest Monarch data." });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "no_session") {
        toast.error("Monarch isn't connected yet", {
          id: t,
          description: "Run `python3 -I scripts/monarch_sync.py` in a terminal once to log in, then this button works hands-off.",
          duration: 10000,
        });
      } else if (msg === "missing_dependency") {
        toast.error("Monarch library not installed", { id: t, description: "Run `pip install monarchmoney-enhanced`, then try again." });
      } else {
        toast.error("Monarch sync failed", { id: t, description: msg });
      }
    } finally {
      setBusy(null);
    }
  };

  const onCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    setBusy("csv");
    const t = toast.loading(`Importing ${file.name}…`);
    try {
      const csv = await file.text();
      const r = await api.monarchImportCsv(csv);
      if (!r.ok) throw new Error(r.error || "import failed");
      await hydrate();
      toast.success("Monarch CSV imported", {
        id: t,
        description: `${r.imported} transactions · ${r.accountsCreated} new accounts · ${r.superseded} stale rows replaced.`,
      });
    } catch (err) {
      toast.error("CSV import failed", { id: t, description: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={runSync}
        disabled={!!busy}
        title="Pull your latest transactions straight from Monarch (no CSV needed)"
        className="inline-flex h-9 items-center gap-2 rounded-full border border-border bg-background/60 px-3.5 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
      >
        {busy === "sync" ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
        Sync from Monarch
      </button>
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={!!busy}
        title="Import a Monarch transactions CSV export instead"
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-background/60 px-3 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
      >
        {busy === "csv" ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
        CSV
      </button>
      <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onCsv} className="hidden" />
    </div>
  );
}
