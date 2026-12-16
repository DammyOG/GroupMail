// Persistence for what GroupMail learns, all in chrome.storage.local:
//   localModel  - sender memory + text model (see localModel.js)
//   decisions   - which category GroupMail gave each email it labeled, so
//                 "Learn from my fixes" can spot emails the user moved
//   stats       - counts shown in the popup

import { createModel } from "./localModel.js";

const MAX_DECISIONS = 5000;

export async function loadModel() {
  const { localModel } = await chrome.storage.local.get("localModel");
  return localModel?.version === 1 ? localModel : createModel();
}

export function saveModel(model) {
  return chrome.storage.local.set({ localModel: model });
}

export async function loadDecisions() {
  const { decisions } = await chrome.storage.local.get("decisions");
  return decisions || {};
}

export async function recordDecisions(entries) {
  if (!entries.length) return;
  const decisions = await loadDecisions();
  for (const [id, category] of entries) {
    delete decisions[id]; // re-insert so the newest stay when trimming
    decisions[id] = category;
  }
  const keys = Object.keys(decisions);
  for (const id of keys.slice(0, Math.max(0, keys.length - MAX_DECISIONS))) delete decisions[id];
  await chrome.storage.local.set({ decisions });
}

export async function loadStats() {
  const { stats } = await chrome.storage.local.get("stats");
  return stats || { total: 0, local: 0, ai: 0, fixesLearned: 0, aiInputTokens: 0, aiOutputTokens: 0, byCategory: {} };
}

export async function addStats(delta) {
  const stats = await loadStats();
  for (const key of ["total", "local", "ai", "fixesLearned", "aiInputTokens", "aiOutputTokens"]) {
    stats[key] = (stats[key] || 0) + (delta[key] || 0);
  }
  for (const [cat, n] of Object.entries(delta.byCategory || {})) {
    stats.byCategory[cat] = (stats.byCategory[cat] || 0) + n;
  }
  await chrome.storage.local.set({ stats });
  return stats;
}

// "Start over": forget everything learned. Gmail itself is untouched.
export function forgetEverything() {
  return chrome.storage.local.remove(["localModel", "decisions", "stats", "processedEmailIds"]);
}
