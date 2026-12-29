import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Target, Sparkles, Plus, Pencil, Trash2, Check, Archive, ArchiveRestore, X } from "lucide-react";
import { TopBar } from "@/components/finance/TopBar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFinanceStore } from "@/lib/finance-store";
import { fmt, type Account } from "@/lib/finance-data";
import type { Goal, Milestone } from "@/lib/api";
import { toast } from "sonner";

const CATEGORIES = [
  "FIRE", "college_529", "debt_cliff", "debt_payoff", "runway",
  "tax_shield", "wealth_multiplier", "savings", "other",
];
const prettyCat = (c?: string | null) => (c ? String(c).replace(/_/g, " ") : "");

// Live progress: debt goals from linked card balances, else milestones, else amount.
function goalProgress(g: Goal, accounts: Account[]): number {
  if (g.linkedAccountMasks?.length && g.targetAmount) {
    const stillOwed = accounts
      .filter((a) => g.linkedAccountMasks!.some((m) => `${a.mask ?? ""}${a.name ?? ""}${a.nickname ?? ""}`.toLowerCase().includes(String(m).toLowerCase())))
      .reduce((s, a) => s + Math.max(0, -(a.balance ?? 0)), 0);
    return Math.min(100, Math.round((Math.max(0, g.targetAmount - stillOwed) / g.targetAmount) * 100));
  }
  const ms = g.milestones ?? [];
  if (ms.length) return Math.round((ms.filter((m) => m.done).length / ms.length) * 100);
  if (g.targetAmount && g.currentAmount != null) return Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100));
  return 0;
}

const Goals = () => {
  const goals = useFinanceStore((s) => s.goals);
  const [addOpen, setAddOpen] = useState(false);
  const active = goals.filter((g) => (g.status ?? "active") !== "archived");
  const archived = goals.filter((g) => g.status === "archived");

  return (
    <div className="min-h-screen">
      <TopBar />
      <main className="mx-auto max-w-5xl px-6 py-8 pb-28 md:px-10 md:py-10 md:pb-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link to="/" className="inline-flex items-center gap-1.5 text-xs uppercase tracking-[0.18em] text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-3 w-3" /> Dashboard
            </Link>
            <h1 className="font-display mt-2 flex items-center gap-2 text-4xl md:text-5xl">
              <Target className="h-7 w-7 text-primary" /> Goals
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Every goal in one place — the ones you've accepted from Gordon and any you set yourself. Track progress,
              check off milestones, and adjust targets.
            </p>
          </div>
          <Button onClick={() => setAddOpen(true)} className="bg-primary text-primary-foreground hover:bg-primary/90">
            <Plus className="mr-1.5 h-4 w-4" /> New goal
          </Button>
        </div>

        {active.length === 0 ? (
          <div className="panel mt-6 p-10 text-center">
            <Target className="mx-auto h-8 w-8 text-muted-foreground/50" />
            <h2 className="font-display mt-3 text-2xl">No goals yet</h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Accept a recommendation on the <Link to="/advisor" className="text-primary hover:underline">Advisor</Link> tab,
              or create one yourself with “New goal”.
            </p>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            {active.map((g) => <GoalCard key={g.id} goal={g} />)}
          </div>
        )}

        {archived.length > 0 && (
          <details className="group mt-6">
            <summary className="cursor-pointer list-none text-xs uppercase tracking-[0.18em] text-muted-foreground hover:text-foreground">
              Archived ({archived.length})
            </summary>
            <div className="mt-3 space-y-4 opacity-70">
              {archived.map((g) => <GoalCard key={g.id} goal={g} />)}
            </div>
          </details>
        )}

        <AddGoalDialog open={addOpen} onOpenChange={setAddOpen} />
      </main>
    </div>
  );
};

function GoalCard({ goal: g }: { goal: Goal }) {
  const accounts = useFinanceStore((s) => s.accounts);
  const updateGoal = useFinanceStore((s) => s.updateGoal);
  const removeGoal = useFinanceStore((s) => s.removeGoal);
  const [newMilestone, setNewMilestone] = useState("");
  const archived = g.status === "archived";
  const pct = goalProgress(g, accounts);

  const toggleMilestone = (i: number) => {
    const milestones = (g.milestones ?? []).map((m, j) => (j === i ? { ...m, done: !m.done } : m));
    updateGoal(g.id, { milestones });
  };
  const addMilestone = () => {
    const label = newMilestone.trim();
    if (!label) return;
    const milestones: Milestone[] = [...(g.milestones ?? []), { id: `m_${Date.now()}`, label, done: false }];
    updateGoal(g.id, { milestones });
    setNewMilestone("");
  };
  const removeMilestone = (i: number) => {
    updateGoal(g.id, { milestones: (g.milestones ?? []).filter((_, j) => j !== i) });
  };

  return (
    <section className="panel p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {g.source === "gordon" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                <Sparkles className="h-2.5 w-2.5" /> Gordon
              </span>
            ) : (
              <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">Manual</span>
            )}
            {g.category && <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{prettyCat(g.category)}</span>}
          </div>
          <h2 className="font-display mt-1.5 text-xl">{g.name}</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {g.targetAmount != null ? `Target ${fmt(g.targetAmount)}` : ""}
            {g.currentAmount ? ` · ${fmt(g.currentAmount)} saved` : ""}
            {g.monthlyAllocation ? ` · ${fmt(g.monthlyAllocation)}/mo` : ""}
            {g.targetDate ? ` · by ${g.targetDate}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="font-mono-fin text-lg tabular-nums text-success">{pct}%</span>
          <EditGoal goal={g} />
          <button onClick={() => updateGoal(g.id, { status: archived ? "active" : "archived" })}
            className="grid h-8 w-8 place-items-center rounded-lg border border-border text-muted-foreground hover:text-foreground" title={archived ? "Unarchive" : "Archive"}>
            {archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
          </button>
          <button onClick={() => { if (confirm(`Delete goal "${g.name}"?`)) { removeGoal(g.id); toast.success("Goal deleted"); } }}
            className="grid h-8 w-8 place-items-center rounded-lg border border-border text-destructive hover:bg-destructive/10" title="Delete">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-secondary">
        <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
      </div>
      {g.linkedAccountMasks?.length ? (
        <p className="mt-1.5 text-[10px] text-muted-foreground">Progress tracked live from: {g.linkedAccountMasks.join(", ")}</p>
      ) : null}

      {/* milestones */}
      <ul className="mt-4 space-y-1.5">
        {(g.milestones ?? []).map((m, i) => (
          <li key={m.id ?? i} className="flex items-start gap-2 text-sm">
            <button onClick={() => toggleMilestone(i)} className="flex min-w-0 flex-1 items-start gap-2 text-left">
              <span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border ${m.done ? "border-success bg-success text-white" : "border-border"}`}>
                {m.done && <Check className="h-3 w-3" />}
              </span>
              <span className={`text-xs ${m.done ? "text-muted-foreground line-through" : ""}`}>{m.label}</span>
            </button>
            <button onClick={() => removeMilestone(i)} className="text-muted-foreground/40 hover:text-destructive" title="Remove milestone">
              <X className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
      {!archived && (
        <div className="mt-2 flex items-center gap-2">
          <Input value={newMilestone} onChange={(e) => setNewMilestone(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addMilestone(); } }}
            placeholder="Add a milestone…" className="h-8 text-xs" />
          <Button size="sm" variant="ghost" onClick={addMilestone} disabled={!newMilestone.trim()} className="shrink-0 text-muted-foreground">
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
    </section>
  );
}

function EditGoal({ goal: g }: { goal: Goal }) {
  const updateGoal = useFinanceStore((s) => s.updateGoal);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(g.name);
  const [target, setTarget] = useState(g.targetAmount == null ? "" : String(g.targetAmount));
  const [current, setCurrent] = useState(g.currentAmount == null ? "" : String(g.currentAmount));
  const [monthly, setMonthly] = useState(g.monthlyAllocation == null ? "" : String(g.monthlyAllocation));
  const [date, setDate] = useState((g.targetDate ?? "").slice(0, 10));
  const num = (s: string) => (s.trim() === "" ? null : Number(s));

  const save = () => {
    updateGoal(g.id, {
      name: name.trim() || g.name,
      targetAmount: num(target), currentAmount: num(current),
      monthlyAllocation: num(monthly), targetDate: date || null,
    });
    setOpen(false);
    toast.success("Goal updated");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="grid h-8 w-8 place-items-center rounded-lg border border-border text-muted-foreground hover:text-foreground" title="Edit goal">
          <Pencil className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-4">
        <p className="mb-2 font-display text-lg">Edit goal</p>
        <div className="space-y-2.5">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 text-sm" /></Field>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Target $"><Input type="number" value={target} onChange={(e) => setTarget(e.target.value)} className="h-8 text-sm" /></Field>
            <Field label="Saved $"><Input type="number" value={current} onChange={(e) => setCurrent(e.target.value)} className="h-8 text-sm" /></Field>
            <Field label="Monthly $"><Input type="number" value={monthly} onChange={(e) => setMonthly(e.target.value)} className="h-8 text-sm" /></Field>
            <Field label="By date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 text-sm" /></Field>
          </div>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)} className="text-muted-foreground">Cancel</Button>
          <Button size="sm" onClick={save} className="bg-primary text-primary-foreground hover:bg-primary/90">Save</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AddGoalDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const addGoal = useFinanceStore((s) => s.addGoal);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("savings");
  const [target, setTarget] = useState("");
  const [monthly, setMonthly] = useState("");
  const [date, setDate] = useState("");
  const key = open ? "open" : "closed";
  const [seed, setSeed] = useState(key);
  if (seed !== key) { setSeed(key); if (open) { setName(""); setCategory("savings"); setTarget(""); setMonthly(""); setDate(""); } }

  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  const save = async () => {
    if (!name.trim()) { toast.error("Name the goal"); return; }
    const id = await addGoal({
      name: name.trim(), category, targetAmount: num(target),
      monthlyAllocation: num(monthly), targetDate: date || null, currentAmount: 0,
    });
    if (id) { toast.success(`Added "${name.trim()}"`); onOpenChange(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">New goal</DialogTitle>
          <DialogDescription>Set a target to track yourself — a savings goal, a payoff, a sinking fund. Add milestones after you create it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Emergency fund" className="h-9" autoFocus /></Field>
          <Field label="Category">
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c} value={c}>{prettyCat(c)}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Target amount">
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                <Input type="number" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0" className="h-9 pl-6" />
              </div>
            </Field>
            <Field label="Monthly $">
              <Input type="number" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="0" className="h-9" />
            </Field>
          </div>
          <Field label="Target date (optional)"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-9" /></Field>
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="text-muted-foreground">Cancel</Button>
          <Button onClick={save} className="bg-primary text-primary-foreground hover:bg-primary/90">Create</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{label}</label>
      <div className="mt-1">{children}</div>
    </div>
  );
}

export default Goals;
