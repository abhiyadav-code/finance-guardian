import { useMemo, useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Lock, Trash2, Plus, CornerDownRight } from "lucide-react";
import { useFinanceStore } from "@/lib/finance-store";
import { DEFAULT_CATEGORIES } from "@/lib/finance-data";
import { toast } from "sonner";

const BUILTIN = new Set(DEFAULT_CATEGORIES.map((c) => c.toLowerCase()));
const NO_GROUP = "__none";

export function CategoryManagerDialog({
  open, onOpenChange,
}: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const categories = useFinanceStore((s) => s.categories);
  const categoryTree = useFinanceStore((s) => s.categoryTree);
  const transactions = useFinanceStore((s) => s.transactions);
  const addCategory = useFinanceStore((s) => s.addCategory);
  const removeCategory = useFinanceStore((s) => s.removeCategory);
  const setCategoryParent = useFinanceStore((s) => s.setCategoryParent);
  const [draft, setDraft] = useState("");
  const [draftGroup, setDraftGroup] = useState<string>(NO_GROUP);

  // How many transactions currently use each category.
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of transactions) m.set(t.category, (m.get(t.category) ?? 0) + 1);
    return m;
  }, [transactions]);

  // Group names for the "reclassify" and "add under" pickers.
  const groupNames = useMemo(
    () => categoryTree.map((g) => g.group).filter((g) => g !== "Ungrouped"),
    [categoryTree]
  );
  // Sections to render (fall back to a single flat list before the tree loads).
  const sections = categoryTree.length
    ? categoryTree
    : [{ group: "Ungrouped", subcategories: categories }];

  // Live matches so the user doesn't create a duplicate.
  const trimmed = draft.trim();
  const matches = useMemo(
    () => (trimmed ? categories.filter((c) => c.toLowerCase().includes(trimmed.toLowerCase())) : []),
    [trimmed, categories]
  );
  const exact = trimmed ? categories.find((c) => c.toLowerCase() === trimmed.toLowerCase()) : undefined;

  const add = () => {
    if (!trimmed) return;
    if (exact) { toast.error(`"${exact}" already exists`); return; }
    const parent = draftGroup === NO_GROUP ? null : draftGroup;
    addCategory(trimmed, parent);
    setDraft("");
    toast.success(`Added "${trimmed}"${parent ? ` under ${parent}` : ""}`);
  };

  const remove = (name: string) => {
    const used = usage.get(name) ?? 0;
    removeCategory(name);
    toast.success(`Removed "${name}"`, {
      description: used > 0 ? `${used} transaction${used === 1 ? "" : "s"} kept this label; recategorize them from the list.` : undefined,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Manage categories</DialogTitle>
          <DialogDescription>
            Add categories, file them under a group, or reclassify existing ones. Built-in categories can be regrouped but not removed.
          </DialogDescription>
        </DialogHeader>

        {/* Add box */}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            placeholder="New category name"
            className="h-9 min-w-[10rem] flex-1"
          />
          <Select value={draftGroup} onValueChange={setDraftGroup}>
            <SelectTrigger className="h-9 w-40"><SelectValue placeholder="Group" /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={NO_GROUP}>— No group —</SelectItem>
              {groupNames.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={add} disabled={!trimmed || !!exact} className="h-9 bg-primary text-primary-foreground hover:bg-primary/90">
            <Plus className="mr-1 h-4 w-4" /> Add
          </Button>
        </div>

        {/* Live dedupe feedback */}
        {trimmed && (
          exact ? (
            <p className="text-[11px] text-destructive">“{exact}” already exists — pick it instead of adding a duplicate.</p>
          ) : matches.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Already there: {matches.slice(0, 6).map((m) => `“${m}”`).join(", ")}{matches.length > 6 ? "…" : ""}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">No match — this will be a new category.</p>
          )
        )}

        {/* Grouped list with per-row reclassify + remove */}
        <ul className="mt-1 max-h-80 space-y-3 overflow-y-auto rounded-lg border border-border p-2">
          {sections.map((sec) => (
            <li key={sec.group}>
              <p className="px-1 pb-1 text-[10px] uppercase tracking-[0.16em] text-muted-foreground">{sec.group}</p>
              <div className="divide-y divide-border rounded-md border border-border">
                {sec.subcategories.map((c) => {
                  const builtin = BUILTIN.has(c.toLowerCase());
                  const used = usage.get(c) ?? 0;
                  const parent = sec.group === "Ungrouped" ? NO_GROUP : sec.group;
                  return (
                    <div key={c} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-sm">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <CornerDownRight className="h-3 w-3 shrink-0 text-muted-foreground/50" />
                        <span className="truncate">{c}</span>
                        {used > 0 && <span className="shrink-0 text-[10px] text-muted-foreground">· {used}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <Select value={parent} onValueChange={(v) => { setCategoryParent(c, v === NO_GROUP ? null : v); toast.success(`Moved ${c} to ${v === NO_GROUP ? "no group" : v}`); }}>
                          <SelectTrigger className="h-7 w-36 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent className="max-h-72">
                            <SelectItem value={NO_GROUP}>— No group —</SelectItem>
                            {groupNames.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        {builtin ? (
                          <span className="inline-flex items-center text-muted-foreground/60" title="Built-in category (can be regrouped, not removed)">
                            <Lock className="h-3.5 w-3.5" />
                          </span>
                        ) : (
                          <button
                            onClick={() => remove(c)}
                            className="inline-flex items-center rounded-md px-1 py-1 text-destructive transition-colors hover:bg-destructive/10"
                            title="Remove category"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
