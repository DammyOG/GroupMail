// Scores GroupMail's sorting on a labeled set of emails.
//
//   node eval/evaluate.mjs path/to/dataset.json [--climb]
//
// The dataset is a JSON array of records:
//   { fromName, fromEmail, subject, snippet, gmailCategory,
//     split: "train" | "val" | "test", truth: "<category>", oldLabel?: "<label from v1>" }
//
// Keep real datasets OUT of this repo (it is public). eval/sample.json has a
// few made-up records that show the format.
//
// What it reports, on the test split:
//   - before: the label the old version (v1) gave each email, mapped onto the
//     new categories (only when records carry oldLabel)
//   - after, local only: the new pipeline with no AI calls at all
//   - how much of the mail the local stage handles confidently, and how
//     accurate it is there (the rest would go to the AI model)
//
// --climb hill-climbs the local parameters with cross-validation over the
// train and val splits (never test), then scores test once.

import fs from "node:fs";
import { DEFAULT_CATEGORIES } from "../src/categories.js";
import { toEmail } from "../src/emailFeatures.js";
import { applyRules } from "../src/rules.js";
import { createModel, learn, predictLocal, DEFAULT_PARAMS } from "../src/localModel.js";
import { OLD_TO_NEW } from "./oldTaxonomy.mjs";



const CATEGORY_NAMES = DEFAULT_CATEGORIES.map((c) => c.name);

function load(path) {
  return JSON.parse(fs.readFileSync(path, "utf8")).map((r) => ({
    ...r,
    email: toEmail({ fromName: r.fromName, fromEmail: r.fromEmail, subject: r.subject, snippet: r.snippet, gmailCategory: r.gmailCategory }),
  }));
}

function train(records, params) {
  const model = createModel();
  for (const r of records) learn(model, r.email, r.truth, params);
  return model;
}

function score(model, records, params) {
  let right = 0, confident = 0, confidentRight = 0, newSender = 0, newSenderRight = 0;
  let withV1 = 0, withV1Right = 0;
  const bySource = {};
  for (const r of records) {
    const known = Boolean(model.addresses[r.email.sender.address]);
    const p = predictLocal(model, r.email, CATEGORY_NAMES, applyRules, params);
    const ok = p.label === r.truth;
    right += ok;
    if (r.oldLabel) {
      // What the full pipeline would score if the emails it hands to the AI
      // got the same answer v1's AI gave them.
      withV1++;
      withV1Right += p.needsAi ? OLD_TO_NEW[r.oldLabel] === r.truth : ok;
    }
    if (!known) { newSender++; newSenderRight += ok; }
    if (!p.needsAi) {
      confident++; confidentRight += ok;
      bySource[p.source] ??= [0, 0];
      bySource[p.source][0]++; bySource[p.source][1] += ok;
    }
  }
  return {
    n: records.length,
    accuracy: right / records.length,
    coverage: confident / records.length,
    confidentAccuracy: confident ? confidentRight / confident : 0,
    newSenders: newSender,
    newSenderAccuracy: newSender ? newSenderRight / newSender : 0,
    withV1Ai: withV1 ? withV1Right / withV1 : null,
    bySource,
  };
}

// The objective: accuracy of what the local stage decides by itself, with a
// small reward for deciding more (fewer AI calls). Emails it hands to the AI
// are not counted as wrong here because the AI is expected to handle them.
function objective(s) {
  return s.confidentAccuracy * 0.8 + s.coverage * 0.2 + s.accuracy * 0.5;
}

const SEARCH_SPACE = {
  alpha: [0.05, 0.1, 0.3, 0.5, 1],
  senderMinCount: [1, 2, 3],
  senderMinPurity: [0.6, 0.75, 0.9, 1],
  domainMinCount: [2, 3, 5],
  domainMinPurity: [0.8, 0.9, 1],
  useDomainMemory: [true, false],
  useRules: [true, false],
  textThreshold: [0.6, 0.75, 0.9, 0.97, 0.99],
  senderFeatureWeight: [1, 2, 3, 5],
  categoryFeatureWeight: [0, 1, 2, 4],
  useSnippet: [true, false],
};

// 5-fold cross-validation over train + val: steadier than one small val
// split, and the test split is never touched.
function cvObjective(records, params, k = 5) {
  let total = 0;
  for (let f = 0; f < k; f++) {
    const tr = records.filter((_, i) => i % k !== f);
    const te = records.filter((_, i) => i % k === f);
    total += objective(score(train(tr, params), te, params));
  }
  return total / k;
}

function climb(records) {
  let best = { ...DEFAULT_PARAMS };
  let bestScore = cvObjective(records, best);
  const log = [{ step: 0, change: "start", val: bestScore }];
  let improved = true;
  let step = 0;
  while (improved && step < 50) {
    improved = false;
    for (const [key, values] of Object.entries(SEARCH_SPACE)) {
      for (const v of values) {
        if (best[key] === v) continue;
        const candidate = { ...best, [key]: v };
        const s = cvObjective(records, candidate);
        if (s > bestScore + 1e-9) {
          step++;
          best = candidate;
          bestScore = s;
          improved = true;
          log.push({ step, change: `${key}=${v}`, val: s });
        }
      }
    }
  }
  return { best, log };
}

function oldLabelAccuracy(records) {
  const withOld = records.filter((r) => r.oldLabel);
  if (!withOld.length) return null;
  const right = withOld.filter((r) => OLD_TO_NEW[r.oldLabel] === r.truth).length;
  return { n: withOld.length, accuracy: right / withOld.length };
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;

const [path, flag] = process.argv.slice(2);
if (!path) {
  console.error("usage: node eval/evaluate.mjs dataset.json [--climb]");
  process.exit(1);
}
const all = load(path);
const split = (s) => all.filter((r) => r.split === s);
const [trainSet, valSet, testSet] = [split("train"), split("val"), split("test")];

let params = { ...DEFAULT_PARAMS };
if (flag === "--climb") {
  const { best, log } = climb([...trainSet, ...valSet]);
  params = best;
  console.log("Hill climb (5-fold CV on train + val):");
  for (const l of log) console.log(`  ${l.step}. ${l.change}  -> ${l.val.toFixed(4)}`);
  console.log("Best params:", JSON.stringify(best));
  const v = score(train(trainSet, best), valSet, best);
  console.log(`Val: local ${pct(v.accuracy)}, handles ${pct(v.coverage)} at ${pct(v.confidentAccuracy)}`);
}

// Final model learns from train + val, scored on test once.
const model = train([...trainSet, ...valSet], params);
const t = score(model, testSet, params);
const before = oldLabelAccuracy(testSet);

console.log(`\nTest set: ${t.n} emails`);
if (before) console.log(`  Before (v1 labels):       ${pct(before.accuracy)}`);
console.log(`  After, local only:        ${pct(t.accuracy)}`);
if (t.withV1Ai !== null) console.log(`  After, local + v1's AI:   ${pct(t.withV1Ai)}  (the unsure ones get v1's answer)`);
console.log(`  Handled locally:          ${pct(t.coverage)} of mail, ${pct(t.confidentAccuracy)} right`);
console.log(`  New senders (${t.newSenders}):          ${pct(t.newSenderAccuracy)}`);
for (const [src, [n, ok]] of Object.entries(t.bySource)) console.log(`    via ${src}: ${ok}/${n}`);
