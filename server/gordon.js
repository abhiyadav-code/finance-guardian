// Gordon (Gemini advisor) <-> Finance Guardian bridge.
//
// - Outbound: mirror the full live state to <BRIDGE_DIR>/fg_live_state.json so
//   Gordon can read live balances/transactions/goals with zero approval popups.
// - Inbound: watch <BRIDGE_DIR>/gordon_feed.json and auto-ingest a newer payload.
// - Reactions: accept a recommendation -> promote its proposedGoal into goals[]
//   (and any proposedBudgetAllocation into budgets); dismiss -> remember it.
//
// FG's system of record is SQLite; fg_live_state.json is a derived mirror.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as store from "./db.js";

const DEFAULT_BRIDGE = path.join(
  os.homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs", "Finance Guardian"
);
export const BRIDGE_DIR = process.env.FG_BRIDGE_DIR || DEFAULT_BRIDGE;
const FEED_FILE = path.join(BRIDGE_DIR, "gordon_feed.json");
const MIRROR_FILE = path.join(BRIDGE_DIR, "fg_live_state.json");

function ensureDir() {
  try { fs.mkdirSync(BRIDGE_DIR, { recursive: true }); return true; }
  catch (e) { console.error("[gordon] cannot create bridge dir:", BRIDGE_DIR, e.message); return false; }
}

// Write the outbound mirror Gordon reads. Debounced so a burst of mutations
// doesn't thrash the disk / iCloud.
let mirrorTimer = null;
export function writeLiveStateMirror() {
  if (mirrorTimer) return;
  mirrorTimer = setTimeout(() => {
    mirrorTimer = null;
    try {
      ensureDir();
      const state = store.getState();
      const mirror = { exportedAt: new Date().toISOString(), source: "finance-guardian", ...state };
      fs.writeFileSync(MIRROR_FILE, JSON.stringify(mirror, null, 2));
    } catch (e) {
      console.error("[gordon] mirror write failed:", e.message);
    }
  }, 400);
}

// Read gordon_feed.json and ingest it when its generatedAt is new. Returns a
// short result object or null when there's nothing new.
export function maybeIngestFeed() {
  let raw;
  try { raw = fs.readFileSync(FEED_FILE, "utf8"); } catch { return null; } // no feed yet
  let feed;
  try { feed = JSON.parse(raw); } catch (e) { console.error("[gordon] feed JSON parse error:", e.message); return null; }
  const lastGen = store.getGordonState()?.generatedAt ?? null;
  if (feed.generatedAt && feed.generatedAt === lastGen) return null; // already ingested this one
  const res = store.ingestGordonFeed(feed);
  writeLiveStateMirror();
  console.error(`[gordon] ingested feed (${res.ingested} recs) generatedAt=${feed.generatedAt}`);
  return { ...res, generatedAt: feed.generatedAt };
}

// Accept / dismiss / modify a recommendation. On accept, promote the proposed
// goal and (if present) its budget allocation.
export function reactToRecommendation(id, action, userNote = null) {
  const rec = store.getGordonRecommendation(id);
  if (!rec) return { ok: false, error: "recommendation not found" };

  if (action === "accept") {
    const g = rec.proposedGoal;
    let goalId = null;
    if (g) {
      goalId = store.createGoal({
        id: g.id, name: g.title || g.name || rec.headline, category: g.category ?? null,
        targetAmount: g.targetAmount ?? null, currentAmount: g.currentAmount ?? 0,
        targetDate: g.targetDate ?? null, monthlyAllocation: g.monthlyAllocation ?? null,
        linkedAccountMasks: g.linkedAccountMasks ?? [], milestones: g.milestones ?? [],
        status: "active", source: "gordon", recId: rec.id,
      });
    }
    // Optional: a recommendation may carry a budget allocation to apply.
    const alloc = rec.proposedBudgetAllocation;
    if (alloc?.category && typeof alloc.monthlyAmount === "number") {
      store.addCategory(alloc.category, alloc.group ?? null);
      store.setBudget(alloc.category, alloc.monthlyAmount);
    }
    store.setRecommendationStatus(id, "accepted", userNote);
    writeLiveStateMirror();
    return { ok: true, status: "accepted", goalId };
  }

  if (action === "dismiss") {
    store.setRecommendationStatus(id, "dismissed", userNote);
    writeLiveStateMirror();
    return { ok: true, status: "dismissed" };
  }

  if (action === "modify") {
    store.setRecommendationStatus(id, "modified", userNote);
    writeLiveStateMirror();
    return { ok: true, status: "modified" };
  }

  return { ok: false, error: `unknown action: ${action}` };
}

let pollTimer = null;
// Start the bridge: initial mirror + ingest, then poll the feed every 3s.
export function startBridge() {
  ensureDir();
  try { maybeIngestFeed(); } catch (e) { console.error("[gordon] initial ingest failed:", e.message); }
  writeLiveStateMirror();
  if (!pollTimer) {
    pollTimer = setInterval(() => { try { maybeIngestFeed(); } catch (e) { console.error("[gordon] poll ingest error:", e.message); } }, 3000);
    pollTimer.unref?.();
  }
  console.error(`[gordon] bridge active. dir=${BRIDGE_DIR}`);
}
