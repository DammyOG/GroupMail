// What a "Group Emails" run should cover. The popup writes the user's
// choice here and background.js reads it back, so the two can't drift
// apart — and so a job interrupted by a service-worker recycle resumes
// with the same scope it started with.

export const SCOPES = {
  unread: {
    label: "Unread only",
    query: "is:unread in:inbox",
  },
  inbox: {
    label: "Inbox (read + unread)",
    query: "in:inbox",
  },
};

export const DEFAULT_SCOPE = "unread";
export const DEFAULT_LIMIT = 50;

// A run covers either the newest N matching emails or "all" of them.
// There's no upper limit: emails the local model can't place cost a
// fraction of a cent each to send to the AI, the popup shows the running
// AI cost while a run goes, and Stop ends a run at any point.
export const ALL = "all";

// What background auto-sort looks at. Unread-only misses anything opened
// before the 15-minute check runs, so "read too" looks at the last 2 days of
// inbox mail instead; emails already sorted are skipped either way.
export function autoSortQuery(includeRead) {
  return includeRead ? "in:inbox newer_than:2d" : SCOPES.unread.query;
}

export function queryForScope(scope) {
  return (SCOPES[scope] || SCOPES[DEFAULT_SCOPE]).query;
}

// Turns whatever came from the popup into "all" or a whole number of at
// least 1, so a blank or nonsense value falls back to the default.
export function normalizeLimit(rawLimit) {
  if (rawLimit === ALL) return ALL;
  const limit = Math.floor(Number(rawLimit));
  if (!Number.isFinite(limit) || limit < 1) return DEFAULT_LIMIT;
  return limit;
}

// The number of ids to ask Gmail for.
export function limitCount(limit) {
  return limit === ALL ? Infinity : normalizeLimit(limit);
}

export function normalizeScope(rawScope) {
  return rawScope in SCOPES ? rawScope : DEFAULT_SCOPE;
}

// Last-used values, so the popup reopens the way the user left it.
export async function getJobOptions() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      { groupingScope: DEFAULT_SCOPE, groupingLimit: DEFAULT_LIMIT },
      (items) =>
        resolve({
          scope: normalizeScope(items.groupingScope),
          limit: normalizeLimit(items.groupingLimit),
        })
    );
  });
}

export async function saveJobOptions({ scope, limit }) {
  return new Promise((resolve) => {
    chrome.storage.local.set(
      { groupingScope: normalizeScope(scope), groupingLimit: normalizeLimit(limit) },
      resolve
    );
  });
}
