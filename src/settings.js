// Settings live in chrome.storage.sync (they follow the user's Chrome
// profile). Everything GroupMail learns about the mailbox lives in
// chrome.storage.local instead (see learning.js), because it is bigger and
// never needs to leave this device.

import { ADDED_DEFAULTS, DEFAULT_CATEGORIES } from "./categories.js";
import { OPENAI_MODELS, ANTHROPIC_MODELS } from "./aiClient.js";

const DEFAULTS = {
  provider: "anthropic", // "openai" | "anthropic"
  openaiApiKey: "",
  openaiModel: OPENAI_MODELS[0].id,
  anthropicApiKey: "",
  anthropicModel: ANTHROPIC_MODELS[0].id,
  // Only needed for identity-linked Anthropic keys.
  anthropicWorkspaceId: "",
  // Sort new mail every 15 minutes in the background.
  autoSort: true,
  // Also sort mail you already opened (inbox mail from the last 2 days),
  // not just unread mail.
  autoSortRead: true,
  categories: DEFAULT_CATEGORIES,
};

export async function getSettings() {
  const items = await chrome.storage.sync.get(DEFAULTS);
  if (!Array.isArray(items.categories) || items.categories.length === 0) {
    items.categories = DEFAULT_CATEGORIES;
  }
  await addNewDefaults(items);
  return items;
}

// Someone who edited their categories has the whole list saved, so a
// default category added in a later release would never reach them. This
// adds each such category once, next to where it sits in the defaults, and
// remembers that it did, so deleting it in Settings keeps it deleted.
async function addNewDefaults(items) {
  const { categories: saved, seenDefaults = [] } = await chrome.storage.sync.get(["categories", "seenDefaults"]);
  const unseen = ADDED_DEFAULTS.filter((name) => !seenDefaults.includes(name));
  if (!unseen.length) return;
  if (Array.isArray(saved) && saved.length) {
    const list = [...saved];
    for (const name of unseen) {
      if (list.some((c) => c.name === name)) continue;
      const index = DEFAULT_CATEGORIES.findIndex((c) => c.name === name);
      const before = DEFAULT_CATEGORIES[index - 1]?.name;
      const at = list.findIndex((c) => c.name === before);
      list.splice(at === -1 ? list.length : at + 1, 0, DEFAULT_CATEGORIES[index]);
    }
    items.categories = list;
    await chrome.storage.sync.set({ categories: list, seenDefaults: [...seenDefaults, ...unseen] });
  } else {
    await chrome.storage.sync.set({ seenDefaults: [...seenDefaults, ...unseen] });
  }
}

export async function saveSettings(partial) {
  const allowed = Object.fromEntries(Object.entries(partial).filter(([k]) => k in DEFAULTS));
  await chrome.storage.sync.set(allowed);
}

export function resetCategories() {
  return chrome.storage.sync.set({ categories: DEFAULT_CATEGORIES });
}
