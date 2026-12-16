// Running record of what GroupMail has spent on AI, kept in
// chrome.storage.local as one row per day per model:
//   { day: "2026-12-16", provider, model, requests, emails, input, output, cost }
// Cost is worked out when the call is made, from the model's published price
// per million tokens (aiClient.js), so a later price change doesn't rewrite
// history. It's an estimate: the provider's own billing page is the final word.

import { ANTHROPIC_MODELS, OPENAI_MODELS } from "./aiClient.js";

const KEY = "usageLog";

export const KNOWN_MODELS = [
  ...ANTHROPIC_MODELS.map((m) => ({ ...m, provider: "anthropic" })),
  ...OPENAI_MODELS.map((m) => ({ ...m, provider: "openai" })),
];

export function modelInfo(id) {
  return KNOWN_MODELS.find((m) => m.id === id) || null;
}

export function costOf(modelId, input, output) {
  const m = modelInfo(modelId);
  if (!m) return 0;
  return (input * m.price[0] + output * m.price[1]) / 1e6;
}

// Local calendar day, so "today" matches the user's clock.
export function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Pure: returns a new log with one call added to its day/model row.
export function addToLog(log, { provider, model, requests = 1, emails = 0, input = 0, output = 0, at = new Date() }) {
  const day = dayKey(at);
  const rows = log.map((r) => ({ ...r }));
  let row = rows.find((r) => r.day === day && r.model === model);
  if (!row) {
    row = { day, provider, model, requests: 0, emails: 0, input: 0, output: 0, cost: 0 };
    rows.push(row);
  }
  row.requests += requests;
  row.emails += emails;
  row.input += input;
  row.output += output;
  row.cost += costOf(model, input, output);
  rows.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return rows;
}

export async function loadUsage() {
  const { [KEY]: log } = await chrome.storage.local.get(KEY);
  return Array.isArray(log) ? log : [];
}

export async function recordUsage(entry) {
  if (!entry.requests && !entry.input && !entry.output) return;
  const log = addToLog(await loadUsage(), entry);
  await chrome.storage.local.set({ [KEY]: log });
}

export function clearUsage() {
  return chrome.storage.local.remove(KEY);
}

// First day (inclusive) of a range, or null for all time.
export function rangeStart(range, now = new Date()) {
  if (range === "all") return null;
  if (range === "month") return dayKey(new Date(now.getFullYear(), now.getMonth(), 1));
  const days = range === "7d" ? 7 : 30;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return dayKey(start);
}

// Pure: what the Usage page shows for a model filter ("all" or a model id)
// and a range ("7d" | "30d" | "month" | "all").
export function summarize(log, { model = "all", range = "30d", now = new Date() } = {}) {
  const start = rangeStart(range, now);
  const end = dayKey(now);
  const rows = log.filter((r) => (model === "all" || r.model === model) && (!start || r.day >= start) && r.day <= end);

  const totals = { cost: 0, requests: 0, emails: 0, input: 0, output: 0 };
  const byModel = new Map();
  for (const r of rows) {
    for (const k of Object.keys(totals)) totals[k] += r[k] || 0;
    const m = byModel.get(r.model) || { model: r.model, provider: r.provider, cost: 0, requests: 0, emails: 0, input: 0, output: 0 };
    for (const k of ["cost", "requests", "emails", "input", "output"]) m[k] += r[k] || 0;
    byModel.set(r.model, m);
  }

  // One entry per calendar day in the range (all time starts at the first row).
  const firstDay = start || rows[0]?.day || end;
  const days = [];
  for (let d = parseDay(firstDay); dayKey(d) <= end; d.setDate(d.getDate() + 1)) {
    days.push({ day: dayKey(d), byModel: {}, cost: 0 });
  }
  const dayIndex = new Map(days.map((d, i) => [d.day, i]));
  for (const r of rows) {
    const d = days[dayIndex.get(r.day)];
    if (!d) continue;
    d.byModel[r.model] = (d.byModel[r.model] || 0) + r.cost;
    d.cost += r.cost;
  }

  return {
    totals,
    models: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    days,
    modelsEverUsed: [...new Set(log.map((r) => r.model))],
  };
}

function parseDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// "$0.0042" under a dollar, "$1.23" above; tiny non-zero amounts stay visible.
export function formatCost(dollars) {
  if (!dollars) return "$0.00";
  if (dollars < 0.0001) return "<$0.0001";
  if (dollars < 1) return `$${dollars.toFixed(4)}`;
  return `$${dollars.toFixed(2)}`;
}
