// What GroupMail learns from this mailbox, kept entirely on the device:
//
//   1. Sender memory: which category each sender address (and domain) has
//      ended up in. Most mail comes from senders seen before, and a sender
//      almost always sends the same kind of mail.
//   2. A small naive Bayes text model over the sender, Gmail's own tab,
//      the subject and the snippet.
//
// It learns from every email GroupMail labels and, more importantly, from
// the user's corrections: moving an email to a different GroupMail label in
// Gmail and pressing "Learn from my fixes" teaches it the right answer.
// The whole model is a plain JSON object so it fits in chrome.storage.

import { tokenize } from "./emailFeatures.js";

// Tuned on a held-out validation set (see eval/README.md). Changing these
// changes how often the AI model is called, so re-run the eval after.
export const DEFAULT_PARAMS = {
  alpha: 1, // Laplace smoothing for the text model
  senderMinCount: 1, // times a sender must be seen before memory is trusted
  senderMinPurity: 0.75, // share of that sender's mail in its top category
  domainMinCount: 3,
  domainMinPurity: 0.9,
  useDomainMemory: true,
  useRules: true,
  textThreshold: 0.97, // text-model confidence needed to skip the AI call
  senderFeatureWeight: 1, // how many times sender features count vs one word
  categoryFeatureWeight: 4,
  useSnippet: true,
};

// Many unrelated people share these domains, so they say nothing about
// what kind of mail it is.
const SHARED_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com",
  "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "msn.com",
]);
const isShared = (domain) => SHARED_DOMAINS.has(domain);

export function createModel() {
  return { version: 1, addresses: {}, domains: {}, nb: { docs: {}, tokens: {}, totals: {}, vocab: {} } };
}

function features(email, params) {
  const f = [];
  const repeat = (token, n) => { for (let i = 0; i < n; i++) f.push(token); };
  repeat(`from:${email.sender.address}`, params.senderFeatureWeight);
  if (!isShared(email.sender.rootDomain)) repeat(`dom:${email.sender.rootDomain}`, params.senderFeatureWeight);
  if (email.gmailCategory) repeat(`tab:${email.gmailCategory}`, params.categoryFeatureWeight);
  for (const t of tokenize(email.sender.name)) f.push(`n:${t}`);
  for (const t of tokenize(email.subject)) f.push(`s:${t}`);
  if (params.useSnippet) for (const t of tokenize(email.snippet)) f.push(`b:${t}`);
  return f;
}

function bump(map, key, category, by = 1) {
  map[key] ??= {};
  map[key][category] = (map[key][category] || 0) + by;
}

export function learn(model, email, category, params = DEFAULT_PARAMS) {
  bump(model.addresses, email.sender.address, category);
  if (!isShared(email.sender.rootDomain)) bump(model.domains, email.sender.rootDomain, category);

  const nb = model.nb;
  nb.docs[category] = (nb.docs[category] || 0) + 1;
  nb.tokens[category] ??= {};
  for (const token of features(email, params)) {
    nb.tokens[category][token] = (nb.tokens[category][token] || 0) + 1;
    nb.totals[category] = (nb.totals[category] || 0) + 1;
    nb.vocab[token] = 1;
  }
}

// Undo a previous learn() — used when the user corrects a label, so the
// wrong answer stops counting as evidence.
export function unlearn(model, email, category, params = DEFAULT_PARAMS) {
  bump(model.addresses, email.sender.address, category, -1);
  if (!isShared(email.sender.rootDomain)) bump(model.domains, email.sender.rootDomain, category, -1);
  const nb = model.nb;
  if (!nb.docs[category]) return;
  nb.docs[category] -= 1;
  for (const token of features(email, params)) {
    if (nb.tokens[category]?.[token]) {
      nb.tokens[category][token] -= 1;
      nb.totals[category] -= 1;
    }
  }
}

function topOf(counts = {}, allowed) {
  let best = null;
  let bestCount = 0;
  let total = 0;
  for (const [category, n] of Object.entries(counts)) {
    if (!allowed.has(category) || n <= 0) continue;
    total += n;
    if (n > bestCount) { best = category; bestCount = n; }
  }
  return { best, count: bestCount, total, purity: total ? bestCount / total : 0 };
}

export function textModelScores(model, email, categoryNames, params = DEFAULT_PARAMS) {
  const nb = model.nb;
  const vocabSize = Object.keys(nb.vocab).length + 1;
  const totalDocs = categoryNames.reduce((s, c) => s + (nb.docs[c] || 0), 0);
  if (totalDocs === 0) return null;

  const feats = features(email, params);
  const logScores = categoryNames.map((category) => {
    const docs = nb.docs[category] || 0;
    let score = Math.log((docs + 1) / (totalDocs + categoryNames.length));
    const counts = nb.tokens[category] || {};
    const denom = (nb.totals[category] || 0) + params.alpha * vocabSize;
    for (const token of feats) {
      score += Math.log(((counts[token] || 0) + params.alpha) / denom);
    }
    return score;
  });

  const max = Math.max(...logScores);
  const exps = logScores.map((s) => Math.exp(s - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return categoryNames
    .map((category, i) => ({ category, p: exps[i] / sum }))
    .sort((a, b) => b.p - a.p);
}

// Returns { label, source, confidence, needsAi }. When needsAi is true the
// label is only the local best guess, and the caller should ask the model.
export function predictLocal(model, email, categoryNames, rules, params = DEFAULT_PARAMS) {
  const allowed = new Set(categoryNames);

  // A few patterns are specific enough to beat the sender's history (a shop
  // that mostly sends ads still sends real shipping updates).
  if (params.useRules && rules) {
    const strong = rules(email, categoryNames, { strongOnly: true });
    if (strong) return { ...strong, confidence: 0.95, needsAi: false };
  }

  // Otherwise the user's own history beats a generic pattern.
  const byAddress = topOf(model.addresses[email.sender.address], allowed);
  if (byAddress.best && byAddress.total >= params.senderMinCount && byAddress.purity >= params.senderMinPurity) {
    return { label: byAddress.best, source: "sender", confidence: byAddress.purity, needsAi: false };
  }

  if (params.useRules && rules) {
    const hit = rules(email, categoryNames);
    if (hit) return { ...hit, confidence: 0.95, needsAi: false };
  }

  if (params.useDomainMemory && !isShared(email.sender.rootDomain)) {
    const byDomain = topOf(model.domains[email.sender.rootDomain], allowed);
    if (byDomain.best && byDomain.total >= params.domainMinCount && byDomain.purity >= params.domainMinPurity) {
      return { label: byDomain.best, source: "domain", confidence: byDomain.purity, needsAi: false };
    }
  }

  const scores = textModelScores(model, email, categoryNames, params);
  if (!scores) return { label: null, source: "none", confidence: 0, needsAi: true };

  const [top] = scores;
  return {
    label: top.category,
    source: "text",
    confidence: top.p,
    needsAi: top.p < params.textThreshold,
    alternatives: scores.slice(0, 3),
  };
}
