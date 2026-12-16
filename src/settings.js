// Settings live in chrome.storage.sync (they follow the user's Chrome
// profile). Everything GroupMail learns about the mailbox lives in
// chrome.storage.local instead (see learning.js), because it is bigger and
// never needs to leave this device.

import { DEFAULT_CATEGORIES } from "./categories.js";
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
  return items;
}

export async function saveSettings(partial) {
  const allowed = Object.fromEntries(Object.entries(partial).filter(([k]) => k in DEFAULTS));
  await chrome.storage.sync.set(allowed);
}

export function resetCategories() {
  return chrome.storage.sync.set({ categories: DEFAULT_CATEGORIES });
}
