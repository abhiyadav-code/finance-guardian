import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceDot,
} from "recharts";
import {
  ArrowLeft, Sparkles, RefreshCw, Check, X, ChevronDown, TrendingUp, Flag, Loader2, CircleDollarSign,
  Maximize2, Minimize2, ExternalLink,
} from "lucide-react";
import { TopBar } from "@/components/finance/TopBar";
import { Button } from "@/components/ui/button";
import { useFinanceStore } from "@/lib/finance-store";
import { fmt } from "@/lib/finance-data";
import type { GordonKpi, GordonRec, GordonBucket, Goal, Milestone } from "@/lib/api";
import { toast } from "sonner";

// Gordon sends semantic color names; map to concrete swatches (data-driven,
// so we can't rely on Tailwind's static class scan).
const SWATCH: Record<string, string> = {
  emerald: "#10b981", amber: "#f59e0b", yellow: "#eab308", sky: "#0ea5e9",
  blue: "#3b82f6", violet: "#8b5cf6", rose: "#f43f5e", slate: "#64748b",
};
const swatch = (c?: string) => SWATCH[c ?? ""] ?? "hsl(var(--primary))";

// Render a KPI value per its `format` hint (nothing hard-coded; all from feed).
function fmtKpi(k: GordonKpi): string {
  const v = k.value ?? 0;
  switch (k.format) {
    case "currency": return fmt(v);
    case "currency_per_mo": return `${fmt(v)}/mo`;
    case "currency_compact":
      return v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : fmt(v);
    case "percent": return `${v}%`;
    default: return typeof v === "number" ? v.toLocaleString() : String(v);
  }
}

const Advisor = () => {
  const gordon = useFinanceStore((s) => s.gordon);
  const hydrated = useFinanceStore((s) => s.hydrated);
  const syncFromGordon = useFinanceStore((s) => s.syncFromGordon);
  const [syncing, setSyncing] = useState(false);
  const [tab, setTab] = useState<"overview" | "planner">("overview");
  const [wide, setWide] = useState(true);

  const snap = gordon?.postureSnapshot;
  const recs = gordon?.recommendations ?? [];
  const pending = recs.filter((r) => r.status === "pending_review");

  const sync = async () => {
    setSyncing(true);
    const n = await syncFromGordon();
    setSyncing(false);
    toast.success(n > 0 ? `Synced ${n} recommendation${n === 1 ? "" : "s"} from Gordon` : "Already up to date with Gordon");
  };

  return (
    <div className="min-h-screen">
      <TopBar />
      <main className="mx-auto max-w-7xl px-6 py-8 pb-28 md:px-10 md:py-10 md:pb-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link to="/" className="inline-flex items-center gap-1.5 text-xs uppercase tracking-[0.18em] text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-3 w-3" /> Dashboard
            </Link>
            <h1 className="font-display mt-2 flex items-center gap-2 text-4xl md:text-5xl">
              <Sparkles className="h-7 w-7 text-primary" /> Advisor
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Gordon's independent read on your finances — posture, priorities, and the plan. Accept a recommendation to
              turn it into a tracked goal.
            </p>
          </div>
          {tab === "overview" && (
            <Button onClick={sync} disabled={syncing} variant="outline" className="h-auto py-2.5">
              {syncing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
              Sync from Gordon
            </Button>
          )}
        </div>

        <div className="mt-5 inline-flex rounded-xl border border-border bg-secondary/40 p-1">
          {([["overview", "Overview"], ["planner", "Annual Planner"]] as const).map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              className={`rounded-lg px-4 py-1.5 text-sm transition-colors ${tab === key ? "bg-background font-medium text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"}`}>
              {label}
            </button>
          ))}
        </div>

        {tab === "planner" ? (
          <section className={wide ? "mt-6 ml-[calc(50%-50vw)] w-screen px-4 sm:px-6 lg:px-10" : "mt-6"}>
            <div className="mb-3 flex items-center justify-end gap-2">
              <button
                onClick={() => setWide((w) => !w)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                title={wide ? "Shrink to the page width" : "Use the full window width"}
              >
                {wide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {wide ? "Fit to page" : "Full width"}
              </button>
              <a
                href={`${import.meta.env.BASE_URL}gordon.html`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                title="Open the planner in its own full-screen tab"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open full screen
              </a>
            </div>
            <iframe
              title="2027 Annual Planner"
              src={`${import.meta.env.BASE_URL}gordon.html`}
              className="h-[calc(100dvh-220px)] min-h-[640px] w-full rounded-2xl border border-border bg-background"
            />
            <p className="mt-2 text-xs text-muted-foreground">
              Your 2027 gross-to-net Sankey planner. It's built for a wide layout — use <strong>Full width</strong> (or <strong>Open full screen</strong>) for the roomy view. Edits here save in your browser until we wire it to your live data.
            </p>
          </section>
        ) : !gordon ? (
          <EmptyState hydrated={hydrated} />
        ) : (
          <div className="mt-6 space-y-6">
            {gordon.advisorSessionSummary && (
              <p className="rounded-xl border border-primary/20 bg-primary/[0.04] p-4 text-sm text-foreground/80">
                <span className="font-medium text-primary">Session note · </span>{gordon.advisorSessionSummary}
                {gordon.generatedAt && (
                  <span className="ml-1 text-[11px] text-muted-foreground">({new Date(gordon.generatedAt).toLocaleString()})</span>
                )}
              </p>
            )}

            {snap && <PosturePanel snap={snap} />}

            {pending.length > 0 && <RecommendationsPanel recs={recs} />}

            {gordon.cashFlowAllocationModel?.buckets?.length ? <AllocationPanel model={gordon.cashFlowAllocationModel} /> : null}

            <GoalsPanel />

            {gordon.portfolioTrajectoryModel?.points?.length ? <TrajectoryPanel points={gordon.portfolioTrajectoryModel.points} /> : null}
          </div>
        )}
      </main>
    </div>
  );
};

function EmptyState({ hydrated }: { hydrated: boolean }) {
  return (
    <div className="panel mt-6 p-10 text-center">
      <Sparkles className="mx-auto h-8 w-8 text-muted-foreground/50" />
      <h2 className="font-display mt-3 text-2xl">No advisory feed yet</h2>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
        {hydrated
          ? "Gordon hasn't dropped a feed yet. When he writes gordon_feed.json to the bridge folder, it'll appear here — or hit “Sync from Gordon”."
          : "Loading…"}
      </p>
    </div>
  );
}

// ---------- Posture: score + pillars + KPIs ----------
function PosturePanel({ snap }: { snap: NonNullable<ReturnType<() => any>> }) {
  const cur = snap.currentScore ?? 0;
  const proj = snap.projectedScore ?? cur;
  return (
    <section className="panel p-6 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Financial posture</p>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="font-mono-fin text-5xl tabular-nums">{cur}</span>
            {proj !== cur && (
              <span className="flex items-center gap-1 text-lg text-success">
                <TrendingUp className="h-4 w-4" /> {proj}
                <span className="text-xs text-muted-foreground">if you act</span>
              </span>
            )}
            <span className="text-sm text-muted-foreground">/ 100</span>
          </div>
        </div>
      </div>
      {/* current vs projected bar */}
      <div className="relative mt-4 h-3 w-full overflow-hidden rounded-full bg-secondary">
        <div className="absolute inset-y-0 left-0 rounded-full bg-success/30" style={{ width: `${proj}%` }} />
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${cur}%` }} />
      </div>

      {/* pillars */}
      {snap.pillars?.length ? (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {snap.pillars.map((p: any) => {
            const pct = p.maxScore ? Math.round((p.score / p.maxScore) * 100) : 0;
            const tone = pct >= 80 ? "bg-success" : pct >= 55 ? "bg-primary" : "bg-destructive";
            return (
              <div key={p.id} className="rounded-xl border border-border bg-background/40 p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">{p.label}</span>
                  <span className="font-mono-fin text-xs tabular-nums text-muted-foreground">{p.score}/{p.maxScore}</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                  <div className={`h-full rounded-full ${tone}`} style={{ width: `${pct}%` }} />
                </div>
                {p.summary && <p className="mt-2 text-[11px] leading-snug text-muted-foreground">{p.summary}</p>}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* KPIs */}
      {snap.kpis?.length ? (
        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          {snap.kpis.map((k: GordonKpi) => (
            <div key={k.id} className="rounded-xl border border-border bg-background/40 p-4">
              <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">{k.label}</p>
              <p className="font-mono-fin mt-1.5 text-xl tabular-nums">{fmtKpi(k)}</p>
              {k.sublabel && <p className="mt-0.5 text-[10px] text-muted-foreground">{k.sublabel}</p>}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ---------- Recommendations ----------
const URGENCY: Record<string, string> = {
  high: "border-destructive/40 bg-destructive/10 text-destructive",
  medium: "border-primary/40 bg-primary/10 text-primary",
  low: "border-border bg-secondary text-muted-foreground",
};

function RecommendationsPanel({ recs }: { recs: GordonRec[] }) {
  const react = useFinanceStore((s) => s.reactToRecommendation);
  const [busy, setBusy] = useState<string | null>(null);
  const visible = recs.filter((r) => r.status === "pending_review");

  const act = async (id: string, action: "accept" | "dismiss") => {
    setBusy(id);
    await react(id, action);
    setBusy(null);
    toast.success(action === "accept" ? "Accepted — added to your goals" : "Dismissed");
  };

  return (
    <section className="panel p-6 md:p-8">
      <header>
        <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">What to work on</p>
        <h2 className="font-display mt-1 text-2xl">Gordon's recommendations</h2>
      </header>
      <ul className="mt-5 space-y-3">
        {visible.map((r) => (
          <li key={r.id} className="rounded-xl border border-border bg-background/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {r.rank != null && <span className="grid h-5 w-5 place-items-center rounded-full bg-primary text-[11px] font-medium text-primary-foreground">{r.rank}</span>}
                  {r.urgency && <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${URGENCY[r.urgency] ?? URGENCY.low}`}>{r.urgency}</span>}
                  {r.impactBadge && <span className="rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-[10px] font-medium text-success">{r.impactBadge}</span>}
                  {r.scoreBoost ? <span className="text-[10px] text-muted-foreground">+{r.scoreBoost} posture</span> : null}
                </div>
                <h3 className="mt-2 text-base font-medium">{r.headline}</h3>
                {r.oneLiner && <p className="mt-0.5 text-sm text-muted-foreground">{r.oneLiner}</p>}
              </div>
            </div>

            {r.detailsDrawer && (
              <details className="group mt-3">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-primary">
                  <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" /> Details
                </summary>
                <div className="mt-2 rounded-lg border border-border bg-background/60 p-3">
                  {r.detailsDrawer.summary && <p className="mb-3 text-xs text-muted-foreground">{r.detailsDrawer.summary}</p>}
                  {r.detailsDrawer.tableHeaders?.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-muted-foreground">
                            {r.detailsDrawer.tableHeaders.map((h, i) => <th key={i} className="py-1 pr-3 font-medium">{h}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {(r.detailsDrawer.tableRows ?? []).map((row, i) => (
                            <tr key={i} className="border-t border-border">
                              {row.map((cell, j) => <td key={j} className={`py-1.5 pr-3 ${j === 0 ? "font-medium" : "font-mono-fin tabular-nums"}`}>{cell}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              </details>
            )}

            <div className="mt-3 flex items-center gap-2">
              <Button size="sm" disabled={busy === r.id} onClick={() => act(r.id, "accept")} className="bg-primary text-primary-foreground hover:bg-primary/90">
                {busy === r.id ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1 h-3.5 w-3.5" />} Accept as goal
              </Button>
              <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => act(r.id, "dismiss")} className="text-muted-foreground">
                <X className="mr-1 h-3.5 w-3.5" /> Dismiss
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------- Cash-flow allocation (planned vs actual MTD) ----------
function AllocationPanel({ model }: { model: NonNullable<ReturnType<() => any>> }) {
  const transactions = useFinanceStore((s) => s.transactions);
  const base = model.monthlyNetBaseInflow ?? 0;

  // Actual month-to-date spend per bucket, matched by categoryFilter.
  const actualByBucket = useMemo(() => {
    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const m = new Map<string, number>();
    for (const b of model.buckets as GordonBucket[]) {
      if (!b.categoryFilter?.length) continue;
      const set = new Set(b.categoryFilter.map((c) => c.toLowerCase()));
      let sum = 0;
      for (const t of transactions) {
        if (t.amount >= 0 || !t.date.startsWith(ym)) continue;
        if (set.has((t.category ?? "").toLowerCase())) sum += Math.abs(t.amount);
      }
      m.set(b.id, Math.round(sum));
    }
    return m;
  }, [model.buckets, transactions]);

  const maxPlanned = Math.max(...model.buckets.map((b: GordonBucket) => b.plannedMonthly ?? 0), 1);

  return (
    <section className="panel p-6 md:p-8">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Planned deployment</p>
          <h2 className="font-display mt-1 text-2xl">{model.title ?? "Monthly cash flow allocation"}</h2>
        </div>
        {base ? <span className="text-sm text-muted-foreground">Net base inflow <span className="font-mono-fin text-foreground">{fmt(base)}/mo</span></span> : null}
      </header>

      <div className="mt-5 space-y-4">
        {(model.buckets as GordonBucket[]).map((b) => {
          const planned = b.plannedMonthly ?? 0;
          const actual = actualByBucket.get(b.id);
          const pct = Math.round((planned / maxPlanned) * 100);
          const actualPct = actual != null && planned ? Math.min(100, Math.round((actual / planned) * 100)) : null;
          return (
            <div key={b.id}>
              <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                <span className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: swatch(b.color) }} />
                  {b.label}
                </span>
                <span className="font-mono-fin tabular-nums">
                  {fmt(planned)}<span className="text-[10px] text-muted-foreground">/mo</span>
                  {actual != null && <span className="ml-2 text-[11px] text-muted-foreground">actual MTD {fmt(actual)}</span>}
                </span>
              </div>
              <div className="relative h-5 w-full overflow-hidden rounded-md bg-secondary">
                <div className="absolute inset-y-0 left-0 rounded-md opacity-35" style={{ width: `${pct}%`, backgroundColor: swatch(b.color) }} />
                {actualPct != null && (
                  <div className="absolute inset-y-0 left-0 rounded-md" style={{ width: `${(actualPct / 100) * pct}%`, backgroundColor: swatch(b.color) }} />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-[11px] text-muted-foreground">
        Faded bar = Gordon's planned allocation · solid = your actual spend this month (where a category match exists).
      </p>
    </section>
  );
}

// ---------- Active goals + milestones ----------
function GoalsPanel() {
  const goals = useFinanceStore((s) => s.goals);
  const accounts = useFinanceStore((s) => s.accounts);
  const updateGoal = useFinanceStore((s) => s.updateGoal);
  const active = goals.filter((g) => (g.status ?? "active") !== "archived");

  if (!active.length) {
    return (
      <section className="panel p-6 md:p-8">
        <h2 className="font-display text-2xl">Active goals</h2>
        <p className="mt-2 text-sm text-muted-foreground">No goals yet. Accept a recommendation above to start tracking one.</p>
      </section>
    );
  }

  const toggleMilestone = (g: Goal, mi: number) => {
    const milestones = (g.milestones ?? []).map((m, i) => (i === mi ? { ...m, done: !m.done } : m));
    updateGoal(g.id, { milestones });
  };

  // Live progress for debt/cliff goals: how much of the linked balance is paid.
  const liveProgress = (g: Goal): number | null => {
    if (!g.linkedAccountMasks?.length || !g.targetAmount) return null;
    const stillOwed = accounts
      .filter((a) => g.linkedAccountMasks!.some((mask) => (a.mask ?? "").includes(mask) || (a.name ?? "").toLowerCase().includes(String(mask).toLowerCase()) || (a.nickname ?? "").toLowerCase().includes(String(mask).toLowerCase())))
      .reduce((s, a) => s + Math.max(0, -(a.balance ?? 0)), 0);
    const paid = Math.max(0, g.targetAmount - stillOwed);
    return Math.min(100, Math.round((paid / g.targetAmount) * 100));
  };

  return (
    <section className="panel p-6 md:p-8">
      <header className="flex items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Execution</p>
          <h2 className="font-display mt-1 text-2xl">Active goals</h2>
        </div>
        <Link to="/goals" className="text-xs text-primary hover:underline">Manage all goals →</Link>
      </header>
      <ul className="mt-5 space-y-4">
        {active.map((g) => {
          const msDone = (g.milestones ?? []).filter((m) => m.done).length;
          const msTotal = (g.milestones ?? []).length;
          const pct = liveProgress(g) ?? (msTotal ? Math.round((msDone / msTotal) * 100) : (g.targetAmount && g.currentAmount != null ? Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100)) : 0));
          return (
            <li key={g.id} className="rounded-xl border border-border bg-background/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {g.source === "gordon" && <Sparkles className="h-3.5 w-3.5 text-primary" />}
                    <h3 className="text-sm font-medium">{g.name}</h3>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {g.category ? `${String(g.category).replace(/_/g, " ")} · ` : ""}
                    {g.targetAmount != null ? `target ${fmt(g.targetAmount)}` : ""}
                    {g.monthlyAllocation ? ` · ${fmt(g.monthlyAllocation)}/mo` : ""}
                    {g.targetDate ? ` · by ${g.targetDate}` : ""}
                  </p>
                </div>
                <span className="font-mono-fin text-sm tabular-nums text-success">{pct}%</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
              </div>
              {msTotal > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {(g.milestones as Milestone[]).map((m, i) => (
                    <li key={m.id ?? i}>
                      <button onClick={() => toggleMilestone(g, i)} className="flex w-full items-start gap-2 text-left text-xs">
                        <span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border ${m.done ? "border-success bg-success text-white" : "border-border"}`}>
                          {m.done && <Check className="h-3 w-3" />}
                        </span>
                        <span className={m.done ? "text-muted-foreground line-through" : ""}>{m.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------- Portfolio trajectory ----------
function TrajectoryPanel({ points }: { points: any[] }) {
  const fmtM = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${(v / 1e3).toFixed(0)}K`);
  return (
    <section className="panel p-6 md:p-8">
      <header>
        <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">The long game</p>
        <h2 className="font-display mt-1 text-2xl">Portfolio trajectory</h2>
        <p className="mt-1 text-sm text-muted-foreground">Baseline (stay the course) vs. recommended (act on the plan).</p>
      </header>
      <div className="mt-5 h-[320px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ left: 4, right: 12, top: 8, bottom: 0 }}>
            <defs>
              <linearGradient id="recFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="hsl(var(--success))" stopOpacity={0.35} />
                <stop offset="100%" stopColor="hsl(var(--success))" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="2 4" vertical={false} />
            <XAxis dataKey="year" stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} />
            <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} tickLine={false} axisLine={false} tickFormatter={fmtM} width={48} />
            <Tooltip content={<TrajTooltip />} />
            <Area type="monotone" dataKey="recommended" stroke="hsl(var(--success))" strokeWidth={2} fill="url(#recFill)" name="Recommended" />
            <Area type="monotone" dataKey="baseline" stroke="hsl(var(--muted-foreground))" strokeWidth={1.5} strokeDasharray="5 3" fill="transparent" name="Baseline" />
            {points.filter((p) => p.milestone).map((p, i) => (
              <ReferenceDot key={i} x={p.year} y={p.recommended} r={4} fill="hsl(var(--primary))" stroke="none" />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {points.filter((p) => p.milestone).map((p, i) => (
          <span key={i} className="inline-flex items-center gap-1"><Flag className="h-3 w-3 text-primary" />{p.year}: {p.milestone}</span>
        ))}
      </div>
    </section>
  );
}

function TrajTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-xl border border-border bg-popover p-3 text-xs shadow-soft">
      <p className="font-medium">{label}{p.age ? ` · age ${p.age}` : ""}</p>
      <p className="mt-1 text-success">Recommended {fmt(p.recommended)}</p>
      <p className="text-muted-foreground">Baseline {fmt(p.baseline)}</p>
      {p.milestone && <p className="mt-1 border-t border-border pt-1 text-primary">{p.milestone}</p>}
    </div>
  );
}

export default Advisor;
