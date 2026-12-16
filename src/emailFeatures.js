// Turns the raw bits of an email (From header, subject, snippet, Gmail's
// own labels) into the pieces the local classifier and the AI prompt use.
// No chrome.* APIs here, so the same code runs in the extension and in the
// Node evaluation scripts.

const GMAIL_CATEGORY_IDS = [
  "CATEGORY_PERSONAL",
  "CATEGORY_UPDATES",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_FORUMS",
];

// Two-part public suffixes that matter for root-domain grouping.
const TWO_PART_SUFFIXES = new Set(["co.uk", "com.au", "co.jp", "com.br", "co.in"]);

export function parseFrom(fromHeader = "", fromEmailOverride = "", fromNameOverride = "") {
  let name = fromNameOverride;
  let address = fromEmailOverride;

  if (!address) {
    const angle = fromHeader.match(/<([^>]+)>/);
    address = angle ? angle[1] : fromHeader.trim();
    if (!name && angle) name = fromHeader.slice(0, angle.index).replace(/["']/g, "").trim();
  }

  address = address.toLowerCase().trim();
  const domain = address.includes("@") ? address.split("@").pop() : "";
  const parts = domain.split(".").filter(Boolean);
  const lastTwo = parts.slice(-2).join(".");
  const rootDomain = TWO_PART_SUFFIXES.has(lastTwo) ? parts.slice(-3).join(".") : lastTwo;

  return { name, address, domain, rootDomain };
}

export function gmailCategoryOf(labelIds = []) {
  return labelIds.find((id) => GMAIL_CATEGORY_IDS.includes(id)) || null;
}

// Gmail pads marketing snippets with invisible characters (U+034F and
// friends) to hide the preview text; they waste tokens and confuse the
// model, so they are stripped before anything else sees the snippet.
export function cleanSnippet(snippet = "") {
  return snippet
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[͏​-‏⁠﻿­]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

const STOPWORDS = new Set(
  ("a an and are as at be by for from has have i in is it its of on or our " +
    "that the this to was we were will with you your yours me my am").split(" ")
);

export function tokenize(text = "") {
  return text
    .toLowerCase()
    .replace(/\d+(?:[.,]\d+)*/g, " # ")
    .split(/[^a-z#$%]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

// The normalized shape every other module works with.
export function toEmail({ id, from, fromEmail, fromName, subject, snippet, labelIds, gmailCategory }) {
  const sender = parseFrom(from, fromEmail, fromName);
  return {
    id,
    sender,
    subject: (subject || "").trim(),
    snippet: cleanSnippet(snippet),
    gmailCategory: gmailCategory ?? gmailCategoryOf(labelIds),
  };
}
