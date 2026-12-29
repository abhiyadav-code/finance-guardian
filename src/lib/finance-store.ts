// Shared store for transactions + accounts so the user can override
// AI categories and see new accounts after the connect flow completes.
//
// Source of truth is the local backend (server/). On load we hydrate from
// GET /api/state; every mutation updates the UI optimistically and persists
// to the backend so nothing is lost on refresh.
import { create } from "zustand";
import {
  transactions as seedTx,
  accounts as seedAccounts,
  DEFAULT_CATEGORIES,
  type Transaction,
  type Category,
  type Account,
} from "./finance-data";
import {
  seedIncome, seedOutflows, seedBudgets,
  type IncomeStream, type OutflowStream, type PlannedItem,
} from "./cashflow-data";
import { api, type CategoryGroup, type Goal, type GordonState } from "./api";
import { toast } from "sonner";

export type { Account } from "./finance-data";

/** Editable liability fields (subset of Account) the Liabilities page can patch. */
export type LiabilityPatch = Partial<
  Pick<
    Account,
    | "owner" | "apr" | "creditLimit" | "statementBalance" | "balance"
    | "minDue" | "dueDay" | "autopay" | "liabilityGroup" | "notes"
    | "payment" | "paymentDate" | "payStatus" | "debtClass"
    | "promoKind" | "promoAprUntil" | "balanceTransferDate"
    | "currentApr" | "postPromoApr" | "plannedPayment" | "avgMonthlySpend"
    | "balanceSource" | "balanceUpdatedAt" | "lastMonarchImportAt"
  >
>;

type State = {
  transactions: Transaction[];
  accounts: Account[];
  income: IncomeStream[];
  outflows: OutflowStream[];
  /** monthly discretionary spend ceiling per category */
  budgets: Record<Category, number>;
  /** all selectable categories (built-in + user-added custom ones) */
  categories: Category[];
  /** two-level hierarchy: each group with its leaf subcategories */
  categoryTree: CategoryGroup[];
  /** leaf → parent group (null = ungrouped) */
  catParents: Record<string, string | null>;
  /** frozen checking balance the payment allocation draws from (null = use live) */
  fundingSnapshot: number | null;
  /** forward-looking one-off / seasonal cash-flow adjustments */
  plannedItems: PlannedItem[];
  /** long-term goals (manual + Gordon-accepted) */
  goals: Goal[];
  /** Gordon (Gemini advisor) advisory feed, null until ingested */
  gordon: GordonState | null;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  sync: () => Promise<void>;
  recategorize: (id: string, category: Category) => void;
  /** add a custom category (optionally under a group); returns the canonical name */
  addCategory: (name: string, parent?: string | null) => Category;
  /** move a subcategory under a different group (null = top level) */
  setCategoryParent: (name: string, parent: string | null) => void;
  addInstitution: (institutionName: string, newAccounts: Account[], newTx: Transaction[]) => void;
  setBudget: (category: Category, amount: number) => void;
  toggleIncome: (id: string) => void;
  setIncomeAmount: (id: string, amount: number) => void;
  /** rename / reclassify a recurring income stream (persists across syncs) */
  updateIncomeStream: (id: string, patch: { source?: string; kind?: IncomeStream["kind"] }) => void;
  /** rename / recategorize a recurring bill (persists across syncs) */
  updateOutflowStream: (id: string, patch: { name?: string; category?: string; kind?: OutflowStream["kind"] }) => void;
  /** dismiss a mis-detected recurring income/bill (stays hidden across syncs) */
  removeIncomeStream: (id: string) => void;
  removeOutflowStream: (id: string) => void;
  /** patch liability fields on an account (Liabilities page) */
  updateLiability: (id: string, patch: LiabilityPatch) => void;
  /** freeze the checking snapshot; omit value to capture the live balance */
  setFundingSnapshot: (value?: number) => void;
  /** choose which cash account funds the payments (snapshots its balance) */
  setFundingAccount: (accountId: string) => void;
  /** manually reclassify an account's type (persists across syncs) */
  setAccountType: (id: string, type: Account["type"]) => void;
  /** add a forward cash-flow adjustment; resolves with its id */
  addPlannedItem: (input: Omit<PlannedItem, "id">) => Promise<string | null>;
  updatePlannedItem: (id: string, patch: Partial<PlannedItem>) => void;
  removePlannedItem: (id: string) => void;
  /** create a manual (non-Plaid) account; resolves with its id */
  addManualAccount: (input: { name: string; type: Account["type"]; balance: number; nickname?: string }) => Promise<string | null>;
  /** rename an account (nickname only; Plaid name preserved) */
  setNickname: (id: string, nickname: string) => void;
  /** update a manual account's balance (stamped, tracked over time) */
  setManualBalance: (id: string, balance: number) => void;
  /** delete a manual account */
  removeAccount: (id: string) => void;
  /** remove a custom category from the picklist */
  removeCategory: (name: string) => void;
  // ----- Gordon advisor + goals -----
  /** pull a newer gordon_feed.json from the bridge, then rehydrate */
  syncFromGordon: () => Promise<number>;
  /** accept / dismiss / modify a Gordon recommendation (accept promotes a goal) */
  reactToRecommendation: (id: string, action: "accept" | "dismiss" | "modify", userNote?: string | null) => Promise<void>;
  /** create a goal yourself (manual); resolves with its id */
  addGoal: (input: Partial<Goal> & { name: string }) => Promise<string | null>;
  /** patch a goal (toggle a milestone, edit target/allocation, archive) */
  updateGoal: (id: string, patch: Partial<Goal>) => void;
  /** remove a goal */
  removeGoal: (id: string) => void;
};

const initialBudgets = Object.fromEntries(
  seedBudgets.map((b) => [b.category, b.baseline])
) as Record<Category, number>;

// Rebuild the group→subcategory tree from a leaf→parent map, preserving the
// order in which leaves (and thus their groups) first appear.
function buildTree(catParents: Record<string, string | null>, categories: string[]): CategoryGroup[] {
  const order: string[] = [];
  const map = new Map<string, string[]>();
  for (const leaf of categories) {
    const g = catParents[leaf] || "Ungrouped";
    if (!map.has(g)) { map.set(g, []); order.push(g); }
    map.get(g)!.push(leaf);
  }
  return order.map((group) => ({ group, subcategories: map.get(group)! }));
}

// Fire-and-forget persistence: keep the optimistic UI, surface failures.
function persist(p: Promise<unknown>, label: string) {
  p.catch((e) => {
    console.error(`[finance-store] failed to persist ${label}:`, e);
    toast.error("Couldn't save change", { description: "The backend may be offline." });
  });
}

export const useFinanceStore = create<State>((set, get) => ({
  // Seed values render instantly; hydrate() replaces them with the DB's copy.
  transactions: seedTx,
  accounts: seedAccounts,
  income: seedIncome,
  outflows: seedOutflows,
  budgets: initialBudgets,
  categories: [...DEFAULT_CATEGORIES],
  categoryTree: [],
  catParents: {},
  fundingSnapshot: seedAccounts.find((a) => a.isFunding)?.balance ?? null,
  plannedItems: [],
  goals: [],
  gordon: null,
  hydrated: false,

  hydrate: async () => {
    try {
      const state = await api.getState();
      set({
        transactions: state.transactions,
        accounts: state.accounts as Account[],
        income: state.income,
        outflows: state.outflows,
        budgets: state.budgets,
        categories: state.categories?.length ? state.categories : [...DEFAULT_CATEGORIES],
        categoryTree: state.categoryTree ?? [],
        catParents: state.catParents ?? {},
        fundingSnapshot: state.fundingSnapshot ?? null,
        plannedItems: state.plannedItems ?? [],
        goals: state.goals ?? [],
        gordon: state.gordon ?? null,
        hydrated: true,
      });
    } catch (e) {
      console.error("[finance-store] hydrate failed, using seed data:", e);
      toast.error("Backend offline", { description: "Showing sample data; changes won't be saved." });
    }
  },

  sync: async () => {
    await api.plaidSync();
    await get().hydrate();
  },

  recategorize: (id, category) => {
    set((s) => ({
      transactions: s.transactions.map((t) =>
        t.id === id ? { ...t, category, confidence: 1, userOverride: true } as Transaction : t
      ),
    }));
    persist(api.recategorize(id, category), "recategorize");
  },
  addCategory: (name, parent = null) => {
    const clean = name.trim();
    if (!clean) return clean;
    const group = parent?.trim() || null;
    const existing = get().categories.find((c) => c.toLowerCase() === clean.toLowerCase());
    if (existing) {
      if (group) get().setCategoryParent(existing, group);
      return existing;
    }
    set((s) => {
      const catParents = { ...s.catParents, [clean]: group };
      return { categories: [...s.categories, clean], catParents, categoryTree: buildTree(catParents, [...s.categories, clean]) };
    });
    persist(api.addCategory(clean, group), "addCategory");
    return clean;
  },
  setCategoryParent: (name, parent) => {
    const group = parent?.trim() || null;
    set((s) => {
      const catParents = { ...s.catParents, [name]: group };
      return { catParents, categoryTree: buildTree(catParents, s.categories) };
    });
    persist(api.setCategoryParent(name, group), "setCategoryParent");
  },
  addInstitution: (institutionName, newAccounts, newTx) => {
    set((s) => ({
      accounts: [...s.accounts, ...newAccounts],
      transactions: [...newTx, ...s.transactions],
    }));
    persist(api.addInstitution(institutionName, newAccounts, newTx), "addInstitution");
  },
  setBudget: (category, amount) => {
    const amt = Math.max(0, Math.round(amount));
    set((s) => ({ budgets: { ...s.budgets, [category]: amt } }));
    persist(api.setBudget(category, amt), "setBudget");
  },
  toggleIncome: (id) => {
    set((s) => ({ income: s.income.map((i) => (i.id === id ? { ...i, active: !i.active } : i)) }));
    persist(api.toggleIncome(id), "toggleIncome");
  },
  setIncomeAmount: (id, amount) => {
    const amt = Math.max(0, Math.round(amount));
    set((s) => ({ income: s.income.map((i) => (i.id === id ? { ...i, amount: amt } : i)) }));
    persist(api.setIncomeAmount(id, amt), "setIncomeAmount");
  },
  updateIncomeStream: (id, patch) => {
    set((s) => ({ income: s.income.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
    persist(api.updateIncomeStream(id, patch), "updateIncomeStream");
  },
  updateOutflowStream: (id, patch) => {
    set((s) => ({ outflows: s.outflows.map((o) => (o.id === id ? { ...o, ...patch } : o)) }));
    persist(api.updateOutflowStream(id, patch), "updateOutflowStream");
  },
  removeIncomeStream: (id) => {
    set((s) => ({ income: s.income.filter((i) => i.id !== id) }));
    persist(api.deleteIncomeStream(id), "removeIncomeStream");
  },
  removeOutflowStream: (id) => {
    set((s) => ({ outflows: s.outflows.filter((o) => o.id !== id) }));
    persist(api.deleteOutflowStream(id), "removeOutflowStream");
  },
  updateLiability: (id, patch) => {
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
    persist(api.updateLiability(id, patch), "updateLiability");
  },
  setFundingSnapshot: (value) => {
    set((s) => {
      const funding =
        s.accounts.find((a) => a.isFunding) ??
        s.accounts.filter((a) => a.type === "checking").sort((a, b) => b.balance - a.balance)[0];
      const next = value !== undefined ? value : funding?.balance ?? s.fundingSnapshot ?? 0;
      return { fundingSnapshot: next };
    });
    persist(api.setFundingSnapshot(value), "setFundingSnapshot");
  },
  setFundingAccount: (accountId) => {
    set((s) => {
      const chosen = s.accounts.find((a) => a.id === accountId);
      if (!chosen) return {};
      return {
        accounts: s.accounts.map((a) => ({ ...a, isFunding: a.id === accountId })),
        fundingSnapshot: chosen.balance,
      };
    });
    persist(api.setFundingAccount(accountId), "setFundingAccount");
  },
  setAccountType: (id, type) => {
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, type } : a)) }));
    persist(api.setAccountType(id, type), "setAccountType");
  },
  addPlannedItem: async (input) => {
    try {
      const { id } = await api.createPlanned(input);
      set((s) => ({ plannedItems: [...s.plannedItems, { id, ...input }] }));
      return id;
    } catch (e) {
      console.error("[finance-store] addPlannedItem failed:", e);
      toast.error("Couldn't add adjustment", { description: "The backend may be offline." });
      return null;
    }
  },
  updatePlannedItem: (id, patch) => {
    set((s) => ({ plannedItems: s.plannedItems.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
    persist(api.updatePlanned(id, patch), "updatePlannedItem");
  },
  removePlannedItem: (id) => {
    set((s) => ({ plannedItems: s.plannedItems.filter((p) => p.id !== id) }));
    persist(api.deletePlanned(id), "removePlannedItem");
  },
  addManualAccount: async (input) => {
    try {
      const { id } = await api.createAccount(input);
      const acct: Account = {
        id, name: input.name, nickname: input.nickname?.trim() || null,
        balance: input.balance, type: input.type, mask: "",
        isManual: true, institution: "Manual", balanceAsof: new Date().toISOString(),
      };
      set((s) => ({ accounts: [...s.accounts, acct] }));
      return id;
    } catch (e) {
      console.error("[finance-store] addManualAccount failed:", e);
      toast.error("Couldn't add account", { description: "The backend may be offline." });
      return null;
    }
  },
  setNickname: (id, nickname) => {
    const clean = nickname.trim() || null;
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, nickname: clean } : a)) }));
    persist(api.setNickname(id, nickname), "setNickname");
  },
  setManualBalance: (id, balance) => {
    const amt = Number(balance) || 0;
    set((s) => ({
      accounts: s.accounts.map((a) => (a.id === id ? { ...a, balance: amt, balanceAsof: new Date().toISOString() } : a)),
    }));
    persist(api.setManualBalance(id, amt), "setManualBalance");
  },
  removeAccount: (id) => {
    set((s) => ({ accounts: s.accounts.filter((a) => a.id !== id) }));
    persist(api.deleteAccount(id), "removeAccount");
  },
  removeCategory: (name) => {
    set((s) => ({ categories: s.categories.filter((c) => c.toLowerCase() !== name.toLowerCase()) }));
    persist(api.deleteCategory(name), "removeCategory");
  },
  syncFromGordon: async () => {
    try {
      const { ingested } = await api.gordonSync();
      await get().hydrate();
      return ingested ?? 0;
    } catch (e) {
      console.error("[finance-store] syncFromGordon failed:", e);
      toast.error("Couldn't sync from Gordon", { description: "The backend may be offline." });
      return 0;
    }
  },
  reactToRecommendation: async (id, action, userNote = null) => {
    // optimistic: reflect the new status immediately
    set((s) => s.gordon ? ({
      gordon: { ...s.gordon, recommendations: (s.gordon.recommendations ?? []).map((r) =>
        r.id === id ? { ...r, status: action === "accept" ? "accepted" : action === "dismiss" ? "dismissed" : "modified" } : r) },
    }) : {});
    try {
      await api.reactToRecommendation(id, action, userNote);
      await get().hydrate(); // pull the authoritative goal/budget changes
    } catch (e) {
      console.error("[finance-store] reactToRecommendation failed:", e);
      toast.error("Couldn't save your decision", { description: "The backend may be offline." });
      await get().hydrate();
    }
  },
  addGoal: async (input) => {
    try {
      const { id } = await api.createGoal({ source: "manual", status: "active", ...input });
      set((s) => ({ goals: [...s.goals, { id, source: "manual", status: "active", milestones: [], ...input }] }));
      return id;
    } catch (e) {
      console.error("[finance-store] addGoal failed:", e);
      toast.error("Couldn't add goal", { description: "The backend may be offline." });
      return null;
    }
  },
  updateGoal: (id, patch) => {
    set((s) => ({ goals: s.goals.map((g) => (g.id === id ? { ...g, ...patch } : g)) }));
    persist(api.updateGoal(id, patch), "updateGoal");
  },
  removeGoal: (id) => {
    set((s) => ({ goals: s.goals.filter((g) => g.id !== id) }));
    persist(api.deleteGoal(id), "removeGoal");
  },
}));

// Built-in fallback list. Live category list comes from the store (`categories`).
export const ALL_CATEGORIES: Category[] = [...DEFAULT_CATEGORIES];
