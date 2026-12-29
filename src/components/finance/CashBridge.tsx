import { useEffect, useMemo, useRef, useState } from "react";
import {
  Sankey, Tooltip, ResponsiveContainer, Layer, Rectangle,
  ComposedChart, Bar, CartesianGrid, XAxis, YAxis,
} from "recharts";
import { RotateCcw, Info, Plus, X, Save, CreditCard } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useFinanceStore } from "@/lib/finance-store";
import { fmt, fmtCents, type Transaction } from "@/lib/finance-data";
import { deriveAnnualBridge } from "@/lib/derive";

type Row = { id: string; label: string; amount: number; color: string };

const SOURCE_COLORS = ["#2563eb", "#3b82f6", "#60a5fa", "#93c5fd", "#1d4ed8"];
const EXPENSE_COLORS = ["#f87171", "#a78bfa", "#f472b6", "#c4b5fd", "#fbbf24", "#fb923c", "#34d399", "#22d3ee", "#e879f9", "#fca5a5"];
const POOL_COLOR = "#1d4ed8";
const COMMIT_COLOR = "#f87171";
const DRY_COLOR = "#10b981";

const round = (n: number) => Math.max(0, Math.round(n));

// ============================================================================
//  Top-level: mode switch between the 60-day pool bridge and the annual view.
// ============================================================================
export function CashBridge() {
  const [mode, setMode] = useState<"annual" | "pool">("annual");
  return (
    <div className="space-y-6">
      <div className="inline-flex rounded-xl border border-border bg-secondary/40 p-1">
        <ModeTab active={mode === "annual"} onClick={() => setMode("annual")}>Annual overview</ModeTab>
        <ModeTab active={mode === "pool"} onClick={() => setMode("pool")}>60-day pool</ModeTab>
      </div>
      {mode === "annual" ? <AnnualBridgeView /> : <PoolBridge />}
    </div>
  );
}

function ModeTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick}
      className={`rounded-lg px-4 py-1.5 text-sm transition-colors ${active ? "bg-background font-medium text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"}`}>
      {children}
    </button>
  );
}

// ============================================================================
//  ANNUAL / MONTHLY VIEW — 2026 actual vs 2027 plan, with what-if tweaks.
// ============================================================================
const YEARS = [2026, 2027] as const;

function AnnualBridgeView() {
  const transactions = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const income = useFinanceStore((s) => s.income);
  const outflows = useFinanceStore((s) => s.outflows);
  const budgets = useFinanceStore((s) => s.budgets);
  const plannedItems = useFinanceStore((s) => s.plannedItems);
  const catParents = useFinanceStore((s) => s.catParents);
  const setBudget = useFinanceStore((s) => s.setBudget);
  const updatePlannedItem = useFinanceStore((s) => s.updatePlannedItem);
  const removePlannedItem = useFinanceStore((s) => s.removePlannedItem);

  const [year, setYear] = useState<number>(2026);
  const [view, setView] = useState<"year" | "month">("year");
  const [monthSel, setMonthSel] = useState<string | null>(null);

  // What-if overrides (2027 only). Nothing persists until "Save" is clicked.
  const [budgetOv, setBudgetOv] = useState<Record<string, number>>({});
  const [plannedOv, setPlannedOv] = useState<Record<string, Partial<{ amount: number; startMonth: string; endMonth: string }>>>({});
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  const isPlan = year === 2027;
  const effBudgets = useMemo(() => ({ ...budgets, ...budgetOv }), [budgets, budgetOv]);
  const effPlanned = useMemo(
    () => plannedItems.filter((p) => !removed.has(p.id)).map((p) => ({ ...p, ...(plannedOv[p.id] ?? {}) })),
    [plannedItems, plannedOv, removed]
  );
  const dirty = isPlan && (Object.keys(budgetOv).length > 0 || Object.keys(plannedOv).length > 0 || removed.size > 0);

  const bridge = useMemo(
    () => deriveAnnualBridge(
      year, view === "month" ? monthSel : null, transactions, income, outflows,
      isPlan ? effBudgets : budgets, isPlan ? effPlanned : plannedItems, catParents
    ),
    [year, view, monthSel, transactions, income, outflows, isPlan, effBudgets, budgets, effPlanned, plannedItems, catParents]
  );

  // ---- Drill into the REAL transactions behind a spend category ----
  const [drill, setDrill] = useState<{ title: string; subtitle: string; txns: Transaction[] } | null>(null);
  const acctType = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of accounts) m.set(a.id, a.type);
    return m;
  }, [accounts]);

  const inScope = (t: Transaction) => {
    if (!(t.amount < 0 && t.category !== "Income" && t.category !== "Transfer")) return false;
    const k = t.date.slice(0, 7);
    if (k.slice(0, 4) !== String(year)) return false;
    if (bridge.monthKey && k !== bridge.monthKey) return false;
    return true;
  };
  const openDrill = (title: string, leaves: string[], creditOnly = false) => {
    const set = new Set(leaves);
    const txns = transactions
      .filter((t) => inScope(t) && set.has(t.category) && (!creditOnly || acctType.get(t.account) === "credit"))
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    setDrill({ title, subtitle: `${creditOnly ? "Charged to credit cards · " : ""}${bridge.scopeLabel}`, txns });
  };
  const nodeClick = (name: string) => {
    const g = bridge.spend.find((x) => x.group === name);
    if (g) openDrill(g.group, g.items.map((i) => i.label));
  };

  // What was actually CHARGED TO CREDIT-CARD accounts, grouped by category —
  // the real purchases behind the user's "credit-card payments" shorthand
  // (distinct from the cash "Credit card payments" leaf that pays the cards off).
  const cardRows = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of transactions) {
      if (!(t.amount < 0 && t.category !== "Income" && t.category !== "Transfer")) continue;
      const k = t.date.slice(0, 7);
      if (k.slice(0, 4) !== String(year) || (bridge.monthKey && k !== bridge.monthKey)) continue;
      if (acctType.get(t.account) !== "credit") continue;
      m.set(t.category, (m.get(t.category) ?? 0) + Math.abs(t.amount));
    }
    return [...m.entries()].map(([cat, amount]) => ({ cat, amount: Math.round(amount) })).sort((a, b) => b.amount - a.amount);
  }, [transactions, acctType, year, bridge.monthKey]);
  const cardTotal = cardRows.reduce((s, r) => s + r.amount, 0);

  // Switching years resets scope to the full year and discards unsaved tweaks.
  const switchYear = (y: number) => {
    setYear(y); setView("year"); setMonthSel(null);
    setBudgetOv({}); setPlannedOv({}); setRemoved(new Set());
  };
  const pickMonth = (key: string) => { setMonthSel(key); setView("month"); };
  const discard = () => { setBudgetOv({}); setPlannedOv({}); setRemoved(new Set()); };

  const save = () => {
    for (const [leaf, amt] of Object.entries(budgetOv)) if (amt !== budgets[leaf]) setBudget(leaf, amt);
    for (const [id, patch] of Object.entries(plannedOv)) updatePlannedItem(id, patch);
    for (const id of removed) removePlannedItem(id);
    discard();
  };

  // Build the Sankey graph: streams → {period} cash → spend groups (+ savings).
  const { nodes, links, linkColors } = useMemo(() => {
    const srcs = bridge.income;
    const groups = bridge.spend;
    const nodes: { name: string; color: string }[] = [];
    const push = (name: string, color: string) => nodes.push({ name, color }) - 1;
    const srcIdx = srcs.map((r, i) => push(r.label, SOURCE_COLORS[i % SOURCE_COLORS.length]));
    const cashIdx = push(`${bridge.scopeLabel} cash`, POOL_COLOR);
    const savedIdx = bridge.saved > 0 ? push("Savings / surplus", DRY_COLOR) : -1;
    const grpIdx = groups.map((g, i) => push(g.group, EXPENSE_COLORS[i % EXPENSE_COLORS.length]));

    const links: { source: number; target: number; value: number }[] = [];
    const linkColors: string[] = [];
    const addLink = (source: number, target: number, value: number, color: string) => {
      links.push({ source, target, value: Math.max(1, Math.round(value)) });
      linkColors.push(color);
    };
    srcs.forEach((r, i) => addLink(srcIdx[i], cashIdx, r.amount, nodes[srcIdx[i]].color));
    // Green savings band first so the category ribbons paint on top where they cross.
    if (savedIdx >= 0) addLink(cashIdx, savedIdx, bridge.saved, DRY_COLOR);
    groups.forEach((g, i) => addLink(cashIdx, grpIdx[i], g.amount, nodes[grpIdx[i]].color));
    return { nodes, links, linkColors };
  }, [bridge]);

  const canRender = nodes.length >= 2 && links.length >= 1;
  const overspent = bridge.saved < 0;
  const note = year === 2026
    ? `Actuals · ${bridge.months.filter((m) => m.included).length} months with data`
    : "Projected from your income streams, bills, budgets & planned items";

  return (
    <div className="space-y-6">
      {/* Controls */}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-border bg-secondary/40 p-1">
          {YEARS.map((y) => (
            <button key={y} onClick={() => switchYear(y)}
              className={`rounded-lg px-4 py-1.5 text-sm transition-colors ${year === y ? "bg-background font-medium text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"}`}>
              {y} <span className="text-[11px] text-muted-foreground">· {y === 2026 ? "actual" : "plan"}</span>
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-xl border border-border bg-secondary/40 p-1">
          <button onClick={() => { setView("year"); setMonthSel(null); }}
            className={`rounded-lg px-4 py-1.5 text-sm transition-colors ${view === "year" ? "bg-background font-medium text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"}`}>Full year</button>
          <button onClick={() => pickMonth(monthSel ?? bridge.months.find((m) => m.included)?.key ?? `${year}-01`)}
            className={`rounded-lg px-4 py-1.5 text-sm transition-colors ${view === "month" ? "bg-background font-medium text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"}`}>Monthly</button>
        </div>
      </section>

      {/* KPIs */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Money in" value={fmt(bridge.totalIn)} sub={bridge.scopeLabel} tone="text-foreground" />
        <Kpi label="Money out" value={fmt(bridge.totalOut)} sub="Spent + budgeted" tone="text-destructive" />
        <Kpi label={overspent ? "Shortfall" : "Saved / surplus"} value={fmt(Math.abs(bridge.saved))} sub={overspent ? "Over income" : "Kept"} tone={overspent ? "text-destructive" : "text-success"} />
        <Kpi label="Savings rate" value={`${bridge.savingsRate}%`} sub="Of money in" tone={bridge.savingsRate >= 0 ? "text-success" : "text-destructive"} />
      </section>

      {/* Monthly strip */}
      <section className="panel p-5 md:p-6">
        <header className="mb-3 flex items-center justify-between">
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Month by month · {year}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">Click a month to drill into it. Amber = a high-spend month.</p>
          </div>
          {view === "month" && (
            <button onClick={() => { setView("year"); setMonthSel(null); }} className="text-xs text-primary hover:underline">← Back to full year</button>
          )}
        </header>
        <MonthStrip months={bridge.months} selected={view === "month" ? monthSel : null} highThreshold={bridge.highThreshold} onPick={pickMonth} />
      </section>

      {/* Sankey */}
      <section className="panel p-6 md:p-8">
        <header className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Where the money flows · {bridge.scopeLabel}</p>
            <h2 className="font-display mt-1 text-2xl">{isPlan ? "Projected" : "Actual"} cash-flow Sankey</h2>
          </div>
          <span className="text-sm text-muted-foreground">{note}</span>
        </header>
        {canRender ? (
          <div className="h-[420px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <Sankey data={{ nodes, links }} nodePadding={22} nodeWidth={14}
                margin={{ left: 8, right: 8, top: 14, bottom: 14 }}
                link={<BridgeLink colors={linkColors} />} node={<BridgeNode onNodeClick={isPlan ? undefined : nodeClick} spendNames={bridge.spend.map((g) => g.group)} />}>
                <Tooltip content={<SankeyTip />} />
              </Sankey>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">No flows for {bridge.scopeLabel} yet.</p>
        )}
        {overspent && (
          <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
            {bridge.scopeLabel}: money out exceeds money in by {fmt(-bridge.saved)}.{isPlan ? " Trim a budget or move a planned item below." : ""}
          </p>
        )}
      </section>

      {/* Breakdown table */}
      <section className="grid gap-4 md:grid-cols-2">
        <div className="panel p-5">
          <p className="mb-3 text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Money in · {fmt(bridge.totalIn)}</p>
          <div className="space-y-1.5">
            {bridge.income.map((r) => (
              <div key={r.id} className="flex items-center justify-between text-sm">
                <span className="truncate">{r.label}</span>
                <span className="font-mono-fin tabular-nums text-muted-foreground">{fmt(r.amount)}</span>
              </div>
            ))}
            {bridge.income.length === 0 && <p className="text-sm text-muted-foreground">No income in scope.</p>}
          </div>
        </div>
        <div className="panel p-5">
          <p className="mb-1 text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Money out · {fmt(bridge.totalOut)}</p>
          {!isPlan && <p className="mb-3 text-[11px] text-muted-foreground">Click a category to see the actual transactions behind it.</p>}
          <div className="space-y-2.5">
            {bridge.spend.map((g) => (
              <details key={g.group} className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm">
                  <span className="flex items-center gap-1.5"><span className="text-muted-foreground transition-transform group-open:rotate-90">›</span>{g.group}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-mono-fin tabular-nums">{fmt(g.amount)}</span>
                    {!isPlan && (
                      <button
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); openDrill(g.group, g.items.map((i) => i.label)); }}
                        className="rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground/70 transition-colors hover:bg-secondary hover:text-foreground"
                        title={`See all ${g.group} transactions`}
                      >txns</button>
                    )}
                  </span>
                </summary>
                <div className="ml-4 mt-1 space-y-0.5 border-l border-border pl-3">
                  {g.items.map((it) => (
                    isPlan ? (
                      <div key={it.label} className="flex items-center justify-between py-0.5 text-xs text-muted-foreground">
                        <span className="truncate">{it.label}</span><span className="font-mono-fin tabular-nums">{fmt(it.amount)}</span>
                      </div>
                    ) : (
                      <button key={it.label} onClick={() => openDrill(it.label, [it.label])}
                        className="flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        title={`See ${it.label} transactions`}>
                        <span className="truncate">{it.label}</span><span className="font-mono-fin tabular-nums">{fmt(it.amount)}</span>
                      </button>
                    )
                  ))}
                </div>
              </details>
            ))}
            {bridge.spend.length === 0 && <p className="text-sm text-muted-foreground">No spending in scope.</p>}
          </div>
        </div>
      </section>

      {/* What was actually charged to credit cards — the real purchases behind the "card payments" shorthand */}
      {!isPlan && cardRows.length > 0 && (
        <section className="panel p-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.16em] text-muted-foreground">
              <CreditCard className="h-3.5 w-3.5" /> Charged to credit cards · {fmt(cardTotal)}
            </p>
            <span className="text-[11px] text-muted-foreground">{bridge.scopeLabel}</span>
          </div>
          <p className="mb-3 text-xs text-muted-foreground">
            What you actually bought on your cards, by category — separate from the cash “Credit card payments” that pays the cards off. Click a row for the transactions.
          </p>
          <div className="grid gap-x-8 gap-y-0.5 sm:grid-cols-2">
            {cardRows.map((r) => (
              <button key={r.cat} onClick={() => openDrill(r.cat, [r.cat], true)}
                className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-sm transition-colors hover:bg-secondary">
                <span className="truncate">{r.cat}</span>
                <span className="font-mono-fin tabular-nums text-muted-foreground">{fmt(r.amount)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 2027 what-if editor */}
      {isPlan && (
        <PlanEditor
          scopeLabel={bridge.scopeLabel}
          budgets={budgets} effBudgets={effBudgets} catParents={catParents}
          onBudget={(leaf, amt) => setBudgetOv((o) => ({ ...o, [leaf]: amt }))}
          planned={effPlanned.filter((p) => p.kind === "expense" || p.kind === "income")}
          removed={removed}
          onPlanned={(id, patch) => setPlannedOv((o) => ({ ...o, [id]: { ...(o[id] ?? {}), ...patch } }))}
          onRemovePlanned={(id) => setRemoved((s) => new Set(s).add(id))}
          dirty={dirty} onSave={save} onDiscard={discard}
        />
      )}

      <CategoryTxnDrawer drill={drill} onClose={() => setDrill(null)} />
    </div>
  );
}

// Slide-out list of the real transactions behind a clicked category, with a
// monthly mini time-series — so "how much did I actually spend on X?" is one click.
function CategoryTxnDrawer({ drill, onClose }: { drill: { title: string; subtitle: string; txns: Transaction[] } | null; onClose: () => void }) {
  const txns = drill?.txns ?? [];
  const total = txns.reduce((s, t) => s + Math.abs(t.amount), 0);
  const series = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of txns) { const k = t.date.slice(0, 7); m.set(k, (m.get(k) ?? 0) + Math.abs(t.amount)); }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => ({ month: new Date(k + "-01").toLocaleDateString("en-US", { month: "short" }), amount: Math.round(v) }));
  }, [txns]);
  return (
    <Sheet open={!!drill} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="font-display text-2xl">{drill?.title}</SheetTitle>
          <SheetDescription>{drill?.subtitle}</SheetDescription>
        </SheetHeader>
        <div className="mt-5 space-y-5">
          <div className="rounded-xl border border-border bg-secondary/30 p-3">
            <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Actual spend</p>
            <p className="font-mono-fin mt-0.5 text-2xl tabular-nums">{fmtCents(total)}</p>
            <p className="text-[11px] text-muted-foreground">{txns.length} transaction{txns.length === 1 ? "" : "s"}</p>
          </div>
          {series.length > 1 && (
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Month by month</p>
              <div className="h-[140px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={series} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                    <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="month" stroke="hsl(var(--muted-foreground))" fontSize={10} tickLine={false} axisLine={false} />
                    <YAxis stroke="hsl(var(--muted-foreground))" fontSize={10} tickLine={false} axisLine={false} width={34}
                      tickFormatter={(v) => (v >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v}`)} />
                    <Tooltip content={<MiniTip />} />
                    <Bar dataKey="amount" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={26} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
          {txns.length === 0 ? (
            <p className="text-sm text-muted-foreground">No actual transactions in this scope (this period is projected).</p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {txns.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate">{t.merchant}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {new Date(t.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" })} · {t.category}
                    </p>
                  </div>
                  <span className="font-mono-fin shrink-0 tabular-nums">−{fmtCents(Math.abs(t.amount))}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

// 12 clickable monthly bars; height = expense, amber if "high", muted if no data.
function MonthStrip({ months, selected, highThreshold, onPick }: {
  months: { key: string; label: string; income: number; expense: number; actual: boolean; included: boolean }[];
  selected: string | null; highThreshold: number; onPick: (key: string) => void;
}) {
  const max = Math.max(1, ...months.map((m) => Math.max(m.income, m.expense)));
  return (
    <div className="flex items-end gap-1.5">
      {months.map((m) => {
        const high = m.included && highThreshold > 0 && m.expense > highThreshold;
        const isSel = m.key === selected;
        const h = m.included ? Math.max(4, Math.round((m.expense / max) * 110)) : 0;
        const incH = m.included ? Math.max(2, Math.round((m.income / max) * 110)) : 0;
        return (
          <button key={m.key} onClick={() => m.included && onPick(m.key)} disabled={!m.included}
            className={`group flex flex-1 flex-col items-center gap-1 rounded-lg px-0.5 py-1 transition-colors ${isSel ? "bg-secondary" : "hover:bg-secondary/50"} ${!m.included ? "cursor-default opacity-40" : ""}`}
            title={m.included ? `${m.label}: in ${fmt(m.income)}, out ${fmt(m.expense)}` : `${m.label}: no data`}>
            <div className="relative flex h-[112px] w-full items-end justify-center gap-0.5">
              {m.included ? (
                <>
                  <div className="w-1.5 rounded-t bg-primary/30" style={{ height: incH }} title={`In ${fmt(m.income)}`} />
                  <div className={`w-2.5 rounded-t ${high ? "bg-amber-400" : m.actual ? "bg-destructive/70" : "bg-destructive/40"} ${isSel ? "ring-2 ring-foreground/30" : ""}`} style={{ height: h }} title={`Out ${fmt(m.expense)}`} />
                </>
              ) : <div className="h-px w-full bg-border" />}
            </div>
            <span className={`text-[10px] ${isSel ? "font-medium text-foreground" : "text-muted-foreground"}`}>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// 2027 plan tweaks: budget sliders grouped by category + planned-item placement.
function PlanEditor({ scopeLabel, budgets, effBudgets, catParents, onBudget, planned, removed, onPlanned, onRemovePlanned, dirty, onSave, onDiscard }: {
  scopeLabel: string;
  budgets: Record<string, number>;
  effBudgets: Record<string, number>;
  catParents: Record<string, string | null>;
  onBudget: (leaf: string, amt: number) => void;
  planned: { id: string; name: string; kind: "income" | "expense"; amount: number; startMonth: string; endMonth: string }[];
  removed: Set<string>;
  onPlanned: (id: string, patch: Partial<{ amount: number; startMonth: string; endMonth: string }>) => void;
  onRemovePlanned: (id: string) => void;
  dirty: boolean; onSave: () => void; onDiscard: () => void;
}) {
  // Group budget leaves by their category group.
  const groups = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const leaf of Object.keys(budgets)) {
      const g = catParents[leaf] || "Ungrouped";
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(leaf);
    }
    return [...m.entries()].map(([group, leaves]) => ({ group, leaves: leaves.sort() })).sort((a, b) => a.group.localeCompare(b.group));
  }, [budgets, catParents]);

  return (
    <section className="panel p-6 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xl">Tweak the {scopeLabel.length === 4 ? scopeLabel : "2027"} plan</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">What-if only — nothing changes elsewhere until you save.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onDiscard} disabled={!dirty} className="text-muted-foreground"><RotateCcw className="mr-1.5 h-3.5 w-3.5" />Discard</Button>
          <Button size="sm" onClick={onSave} disabled={!dirty}><Save className="mr-1.5 h-3.5 w-3.5" />Save to budget &amp; plan</Button>
        </div>
      </header>

      {/* Budget sliders */}
      <p className="mt-6 text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Monthly budgets</p>
      <div className="mt-3 space-y-5">
        {groups.map((g) => (
          <div key={g.group}>
            <p className="mb-2 text-xs font-medium text-muted-foreground">{g.group}</p>
            <div className="grid gap-x-10 gap-y-4 md:grid-cols-2">
              {g.leaves.map((leaf) => (
                <BudgetSlider key={leaf} label={leaf} value={effBudgets[leaf] ?? 0} onChange={(v) => onBudget(leaf, v)} />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Planned items */}
      <p className="mt-7 text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Planned items — move or resize a one-off (e.g. a vacation)</p>
      <div className="mt-3 space-y-2">
        {planned.filter((p) => !removed.has(p.id)).map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2.5">
            <span className={`h-2 w-2 shrink-0 rounded-full ${p.kind === "income" ? "bg-primary" : "bg-destructive/70"}`} />
            <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
            <div className="relative w-28">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
              <Input type="number" value={p.amount} onChange={(e) => onPlanned(p.id, { amount: round(Number(e.target.value)) })}
                className="h-8 pl-5 text-right font-mono-fin text-sm tabular-nums" title="Amount per month" />
            </div>
            <input type="month" value={p.startMonth} onChange={(e) => onPlanned(p.id, { startMonth: e.target.value })}
              className="h-8 rounded-md border border-input bg-background px-2 text-sm" title="From" />
            <span className="text-xs text-muted-foreground">→</span>
            <input type="month" value={p.endMonth} onChange={(e) => onPlanned(p.id, { endMonth: e.target.value })}
              className="h-8 rounded-md border border-input bg-background px-2 text-sm" title="To" />
            <button onClick={() => onRemovePlanned(p.id)} title="Remove from plan"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted-foreground/60 transition-colors hover:bg-destructive/10 hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        {planned.filter((p) => !removed.has(p.id)).length === 0 && <p className="text-sm text-muted-foreground">No planned items.</p>}
      </div>
      <p className="mt-4 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Info className="h-3 w-3" /> Lower a budget to cut back, or shift a planned item's months to move a big expense out of a crowded month. Save writes it to your real budget &amp; plan.
      </p>
    </section>
  );
}

function BudgetSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const max = Math.max(1000, Math.ceil((value * 2 || 4000) / 250) * 250);
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="truncate text-sm">{label}</span>
        <div className="relative w-24">
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
          <Input type="number" value={value} onChange={(e) => onChange(round(Number(e.target.value)))} className="h-8 pl-5 text-right font-mono-fin text-sm tabular-nums" />
        </div>
      </div>
      <Slider value={[value]} onValueChange={(v) => onChange(v[0])} min={0} max={max} step={50} className="cursor-pointer" />
    </div>
  );
}

// ============================================================================
//  60-DAY POOL BRIDGE (original balance-based view).
// ============================================================================
function PoolBridge() {
  const accounts = useFinanceStore((s) => s.accounts);
  const plannedItems = useFinanceStore((s) => s.plannedItems);
  const goals = useFinanceStore((s) => s.goals);

  const seed = () => {
    const cash = accounts
      .filter((a) => (a.type === "checking" || a.type === "savings") && a.balance > 0)
      .sort((a, b) => b.balance - a.balance);
    const income: Row[] = cash.map((a, i) => ({
      id: `acct:${a.id}`,
      label: a.nickname || a.name,
      amount: round(a.balance),
      color: SOURCE_COLORS[i % SOURCE_COLORS.length],
    }));
    const plannedIncome = (plannedItems ?? []).filter((p) => p.kind === "income").reduce((s, p) => s + p.amount, 0);
    if (plannedIncome > 0) income.push({ id: "planned-income", label: "Planned income", amount: round(plannedIncome), color: "#1d4ed8" });

    const committed: Row[] = [];
    const ccPayoff = goals
      .filter((g) => (g.status ?? "active") !== "archived" && (g.category === "debt_payoff" || g.category === "debt_cliff"))
      .reduce((s, g) => s + (g.targetAmount ?? 0), 0);
    committed.push({ id: "cc-payoff", label: "Credit-card payoff", amount: round(ccPayoff), color: EXPENSE_COLORS[0] });
    (plannedItems ?? []).filter((p) => p.kind === "expense").forEach((p, i) =>
      committed.push({ id: `plan:${p.id}`, label: p.name, amount: round(p.amount), color: EXPENSE_COLORS[(i + 1) % EXPENSE_COLORS.length] })
    );
    return { income, committed };
  };

  const [income, setIncome] = useState<Row[]>([]);
  const [committed, setCommitted] = useState<Row[]>([]);
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !accounts.length) return;
    seeded.current = true;
    const s = seed();
    setIncome(s.income);
    setCommitted(s.committed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, plannedItems, goals]);

  const reset = () => { const s = seed(); setIncome(s.income); setCommitted(s.committed); };

  const addRow = (set: typeof setCommitted, palette: string[]) => (r: { id: string; label: string; amount: number }) =>
    set((xs) => (xs.some((x) => x.id === r.id) ? xs : [...xs, { ...r, color: palette[xs.length % palette.length] }]));
  const removeRow = (set: typeof setCommitted) => (id: string) => set((xs) => xs.filter((x) => x.id !== id));
  const addCommitted = addRow(setCommitted, EXPENSE_COLORS);
  const removeCommitted = removeRow(setCommitted);
  const addIncome = addRow(setIncome, SOURCE_COLORS);
  const removeIncome = removeRow(setIncome);
  const committedIds = useMemo(() => new Set(committed.map((r) => r.id)), [committed]);

  const totalIn = income.reduce((s, r) => s + r.amount, 0);
  const totalCommit = committed.reduce((s, r) => s + r.amount, 0);
  const dryPowder = totalIn - totalCommit;
  const savingsRate = totalIn > 0 ? Math.round((dryPowder / totalIn) * 100) : 0;
  const overcommitted = dryPowder < 0;

  const { nodes, links, linkColors } = useMemo(() => {
    const srcs = income.filter((r) => r.amount > 0);
    const exps = committed.filter((r) => r.amount > 0);
    const nodes: { name: string; color: string }[] = [];
    const push = (name: string, color: string) => nodes.push({ name, color }) - 1;

    const srcIdx = srcs.map((r) => push(r.label, r.color));
    const poolIdx = push("60-Day Cash Pool", POOL_COLOR);
    const commitIdx = totalCommit > 0 ? push("Committed Outflows", COMMIT_COLOR) : -1;
    const dryIdx = dryPowder > 0 ? push("Cash & Dry Powder", DRY_COLOR) : -1;
    const expIdx = exps.map((r) => push(r.label, r.color));

    const links: { source: number; target: number; value: number }[] = [];
    const linkColors: string[] = [];
    const addLink = (source: number, target: number, value: number, color: string) => {
      links.push({ source, target, value: Math.max(1, Math.round(value)) });
      linkColors.push(color);
    };
    srcs.forEach((r, i) => addLink(srcIdx[i], poolIdx, r.amount, r.color));
    if (dryIdx >= 0) addLink(poolIdx, dryIdx, dryPowder, DRY_COLOR);
    if (commitIdx >= 0) addLink(poolIdx, commitIdx, totalCommit, COMMIT_COLOR);
    exps.forEach((r, i) => { if (commitIdx >= 0) addLink(commitIdx, expIdx[i], r.amount, r.color); });

    return { nodes, links, linkColors };
  }, [income, committed, totalCommit, dryPowder]);

  const canRender = nodes.length >= 2 && links.length >= 1;

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Kpi label="Committed outflows" value={fmt(totalCommit)} sub="Cards + planned payments" tone="text-destructive" />
        <Kpi label="Cash & dry powder" value={fmt(Math.max(0, dryPowder))} sub={overcommitted ? `Short by ${fmt(-dryPowder)}` : "Left after commitments"} tone={overcommitted ? "text-destructive" : "text-success"} />
        <Kpi label="Savings rate" value={`${savingsRate}%`} sub="Of total cash in play" tone={savingsRate >= 0 ? "text-success" : "text-destructive"} />
      </section>

      <section className="panel p-6 md:p-8">
        <header className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Where the cash goes</p>
            <h2 className="font-display mt-1 text-2xl">Cash &amp; dry-powder bridge</h2>
          </div>
          <span className="text-sm text-muted-foreground">Total in play <span className="font-mono-fin text-foreground">{fmt(totalIn)}</span></span>
        </header>
        {canRender ? (
          <div className="h-[360px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <Sankey data={{ nodes, links }} nodePadding={26} nodeWidth={14}
                margin={{ left: 8, right: 8, top: 12, bottom: 12 }}
                link={<BridgeLink colors={linkColors} />} node={<BridgeNode />}>
                <Tooltip content={<SankeyTip />} />
              </Sankey>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">Add a cash source below to see the flow.</p>
        )}
        {overcommitted && (
          <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
            Your committed outflows exceed cash in play by {fmt(-dryPowder)}. Trim a commitment or add an inflow below.
          </p>
        )}
      </section>

      <section className="panel p-6 md:p-8">
        <header className="flex items-center justify-between">
          <h2 className="font-display text-xl">Adjust your cashflow</h2>
          <Button variant="ghost" size="sm" onClick={reset} className="text-muted-foreground">
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Reset to live
          </Button>
        </header>

        <div className="mt-5 flex items-center justify-between">
          <p className="text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Cash in</p>
          <AddManual label="Add cash source" onAdd={addIncome} />
        </div>
        <div className="mt-3 grid gap-x-10 gap-y-5 md:grid-cols-2">
          {income.map((r) => (
            <RowSlider key={r.id} row={r}
              onChange={(v) => setIncome((xs) => xs.map((x) => x.id === r.id ? { ...x, amount: v } : x))}
              onRemove={() => removeIncome(r.id)} />
          ))}
        </div>

        <div className="mt-7 flex items-center justify-between">
          <p className="text-[11px] uppercase tracking-[0.16em] text-muted-foreground">Committed out</p>
          <AddCommitment existingIds={committedIds} onAdd={addCommitted} />
        </div>
        <div className="mt-3 grid gap-x-10 gap-y-5 md:grid-cols-2">
          {committed.map((r) => (
            <RowSlider key={r.id} row={r}
              onChange={(v) => setCommitted((xs) => xs.map((x) => x.id === r.id ? { ...x, amount: v } : x))}
              onRemove={() => removeCommitted(r.id)} />
          ))}
          {committed.length === 0 && <p className="text-sm text-muted-foreground">No commitments. Add one with “Add commitment”.</p>}
        </div>
        <p className="mt-5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Info className="h-3 w-3" /> Seeded from your live data. Remove any you don't care about, pull in a scheduled bill / card / planned item, or add one manually. Changes stay on this screen.
        </p>
      </section>
    </div>
  );
}

// ============================================================================
//  Shared pieces.
// ============================================================================
function Kpi({ label, value, sub, tone }: { label: string; value: string; sub: string; tone: string }) {
  return (
    <div className="panel p-4">
      <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">{label}</p>
      <p className={`font-mono-fin mt-1.5 text-2xl tabular-nums ${tone}`}>{value}</p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">{sub}</p>
    </div>
  );
}

function RowSlider({ row, onChange, onRemove }: { row: Row; onChange: (v: number) => void; onRemove?: () => void }) {
  const max = Math.max(2000, Math.ceil((row.amount * 2 || 20000) / 500) * 500);
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
          <span className="truncate">{row.label}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="relative w-24">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
            <Input type="number" value={row.amount} onChange={(e) => onChange(round(Number(e.target.value)))}
              className="h-8 pl-5 text-right font-mono-fin text-sm tabular-nums" />
          </div>
          {onRemove && (
            <button onClick={onRemove} title="Remove" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted-foreground/60 transition-colors hover:bg-destructive/10 hover:text-destructive">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      <Slider value={[row.amount]} onValueChange={(v) => onChange(v[0])} min={0} max={max} step={250} className="cursor-pointer" />
    </div>
  );
}

function AddCommitment({ existingIds, onAdd }: { existingIds: Set<string>; onAdd: (r: { id: string; label: string; amount: number }) => void }) {
  const outflows = useFinanceStore((s) => s.outflows);
  const accounts = useFinanceStore((s) => s.accounts);
  const plannedItems = useFinanceStore((s) => s.plannedItems);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [amt, setAmt] = useState("");

  const groups = useMemo(() => {
    const mk = (id: string, label: string, amount: number) => ({ id, label, amount: round(amount) });
    const bills = (outflows ?? []).map((o) => mk(`bill:${o.id}`, o.name, o.amount));
    const cards = (accounts ?? []).filter((a) => a.type === "credit" && -(a.balance ?? 0) > 0)
      .sort((a, b) => a.balance - b.balance)
      .map((a) => mk(`card:${a.id}`, `Pay off ${a.nickname || a.name}`, -(a.balance ?? 0)));
    const planned = (plannedItems ?? []).filter((p) => p.kind === "expense").map((p) => mk(`plan:${p.id}`, p.name, p.amount));
    const flt = (xs: { id: string; label: string; amount: number }[]) =>
      xs.filter((c) => !existingIds.has(c.id) && c.label.toLowerCase().includes(q.toLowerCase()));
    return [
      { heading: "Credit cards", items: flt(cards) },
      { heading: "Scheduled bills", items: flt(bills) },
      { heading: "Planned items", items: flt(planned) },
    ].filter((g) => g.items.length > 0);
  }, [outflows, accounts, plannedItems, existingIds, q]);

  const pick = (r: { id: string; label: string; amount: number }) => { onAdd(r); };
  const addCustom = () => {
    const clean = name.trim();
    if (!clean) return;
    onAdd({ id: `custom:${Date.now()}`, label: clean, amount: round(Number(amt)) });
    setName(""); setAmt(""); setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQ(""); }}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8"><Plus className="mr-1 h-3.5 w-3.5" /> Add commitment</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your outbound items…" className="h-8 text-sm" autoFocus />
        <div className="mt-2 max-h-60 overflow-y-auto">
          {groups.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">No matching items. Add a custom one below.</p>}
          {groups.map((g) => (
            <div key={g.heading} className="mb-1.5">
              <p className="px-1 pb-0.5 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{g.heading}</p>
              {g.items.map((it) => (
                <button key={it.id} onClick={() => pick(it)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-secondary">
                  <span className="min-w-0 truncate">{it.label}</span>
                  <span className="font-mono-fin shrink-0 text-xs tabular-nums text-muted-foreground">{fmt(it.amount)}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="mt-1 border-t border-border pt-2">
          <p className="px-1 pb-1 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Custom</p>
          <div className="flex items-center gap-1.5">
            <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCustom(); }}
              placeholder="e.g. Home project" className="h-8 flex-1 text-sm" />
            <div className="relative w-24">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
              <Input type="number" value={amt} onChange={(e) => setAmt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCustom(); }}
                placeholder="0" className="h-8 pl-5 text-right text-sm" />
            </div>
            <Button size="sm" className="h-8 shrink-0" onClick={addCustom} disabled={!name.trim()}>Add</Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AddManual({ label, onAdd }: { label: string; onAdd: (r: { id: string; label: string; amount: number }) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [amt, setAmt] = useState("");
  const add = () => {
    const clean = name.trim();
    if (!clean) return;
    onAdd({ id: `custom:${Date.now()}`, label: clean, amount: round(Number(amt)) });
    setName(""); setAmt(""); setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-8"><Plus className="mr-1 h-3.5 w-3.5" /> {label}</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <div className="flex items-center gap-1.5">
          <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} placeholder="Name" className="h-8 flex-1 text-sm" autoFocus />
          <div className="relative w-24">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
            <Input type="number" value={amt} onChange={(e) => setAmt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} placeholder="0" className="h-8 pl-5 text-right text-sm" />
          </div>
          <Button size="sm" className="h-8 shrink-0" onClick={add} disabled={!name.trim()}>Add</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function BridgeNode(props: any) {
  const { x, y, width, height, index, payload, containerWidth, onNodeClick, spendNames } = props;
  const color = payload?.color ?? "#64748b";
  const isLeft = x < 60;
  const isRight = x + width > (containerWidth ?? 700) - 60;
  const labelX = isRight ? x - 8 : isLeft ? x + width + 8 : x + width / 2;
  const anchor = isRight ? "end" : isLeft ? "start" : "middle";
  const labelY = (isLeft || isRight) ? y + height / 2 : y - 6;
  const raw = String(payload?.name ?? "");
  const name = raw.length > 26 ? raw.slice(0, 25).trimEnd() + "…" : raw;
  const clickable = !!onNodeClick && Array.isArray(spendNames) && spendNames.includes(raw);
  const handle = clickable ? () => onNodeClick(raw) : undefined;
  return (
    <Layer key={`node-${index}`}>
      <Rectangle x={x} y={y} width={width} height={height} fill={color} fillOpacity={0.95} radius={3}
        onClick={handle} style={clickable ? { cursor: "pointer" } : undefined} />
      <title>{clickable ? `${raw} — click to see the actual transactions` : raw}</title>
      <text x={labelX} y={labelY} textAnchor={anchor} dominantBaseline={(isLeft || isRight) ? "middle" : "auto"}
        fontSize={11} fill="hsl(var(--foreground))" onClick={handle} style={clickable ? { cursor: "pointer" } : undefined}>
        <tspan fontWeight={500} textDecoration={clickable ? "underline" : undefined}>{name}</tspan>
        <tspan dx={6} fill="hsl(var(--muted-foreground))">{fmt(payload?.value ?? 0)}</tspan>
      </text>
    </Layer>
  );
}

function BridgeLink(props: any) {
  const { sourceX, targetX, sourceY, targetY, sourceControlX, targetControlX, linkWidth, index, colors } = props;
  const color = colors?.[index] ?? "#94a3b8";
  const h = Math.max(0.5, linkWidth / 2);
  const d = [
    `M${sourceX},${sourceY - h}`,
    `C${sourceControlX},${sourceY - h} ${targetControlX},${targetY - h} ${targetX},${targetY - h}`,
    `L${targetX},${targetY + h}`,
    `C${targetControlX},${targetY + h} ${sourceControlX},${sourceY + h} ${sourceX},${sourceY + h}`,
    "Z",
  ].join(" ");
  return <path d={d} fill={color} fillOpacity={0.45} stroke={color} strokeOpacity={0.15} strokeWidth={0.5} />;
}

function MiniTip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-border bg-popover p-2.5 text-xs shadow-soft">
      <p className="font-medium">{label}</p>
      <p className="font-mono-fin mt-0.5">{fmt(payload[0].value ?? 0)}</p>
    </div>
  );
}

function SankeyTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload;
  if (!p) return null;
  if (p.name) return (
    <div className="rounded-xl border border-border bg-popover p-2.5 text-xs shadow-soft">
      <p className="font-medium">{p.name}</p><p className="font-mono-fin">{fmt(p.value ?? 0)}</p>
    </div>
  );
  const s = p.source?.name, t = p.target?.name;
  return (
    <div className="rounded-xl border border-border bg-popover p-2.5 text-xs shadow-soft">
      <p className="text-muted-foreground">{s} → {t}</p><p className="font-mono-fin">{fmt(p.value ?? 0)}</p>
    </div>
  );
}
