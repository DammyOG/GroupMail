// Scores the full pipeline, AI step included, on the test split of a
// labeled dataset. Uses YOUR API key and costs a few cents.
//
//   ANTHROPIC_API_KEY=... node eval/llmEval.mjs dataset.json --provider anthropic --model claude-haiku-5-5
//   OPENAI_API_KEY=...    node eval/llmEval.mjs dataset.json --provider openai --model gpt-4o-mini
//   add --old to score v1's approach instead (50 labels, one request per email)
//
// It sends the sender, subject and preview of the test emails to the
// provider, exactly what the extension sends. Don't run it on mail you
// wouldn't send there.

import fs from "node:fs";
import { DEFAULT_CATEGORIES } from "../src/categories.js";
import { toEmail } from "../src/emailFeatures.js";
import { applyRules } from "../src/rules.js";
import { createModel, learn, predictLocal } from "../src/localModel.js";
import { classifyWithAi, OPENAI_MODELS, ANTHROPIC_MODELS } from "../src/aiClient.js";
import { OLD_TO_NEW } from "./oldTaxonomy.mjs";
import { classifyOldWay } from "./oldPrompt.mjs";

const args = process.argv.slice(2);
const path = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const provider = opt("provider", "anthropic");
const model = opt("model", provider === "anthropic" ? ANTHROPIC_MODELS[0].id : OPENAI_MODELS[0].id);
const settings = {
  provider,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  anthropicModel: model,
  anthropicWorkspaceId: process.env.ANTHROPIC_WORKSPACE_ID || "",
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiModel: model,
};

const records = JSON.parse(fs.readFileSync(path, "utf8")).map((r) => ({ ...r, email: toEmail(r) }));
const names = DEFAULT_CATEGORIES.map((c) => c.name);
const test = records.filter((r) => r.split === "test");
const price = [...OPENAI_MODELS, ...ANTHROPIC_MODELS].find((m) => m.id === model)?.price;

let right = 0;
let usage = { input: 0, output: 0, requests: 0 };

if (args.includes("--old")) {
  for (const r of test) {
    const { label, usage: u } = await classifyOldWay(r.email, settings);
    right += OLD_TO_NEW[label] === r.truth;
    usage.input += u.input; usage.output += u.output; usage.requests++;
  }
} else {
  const local = createModel();
  for (const r of records.filter((r) => r.split !== "test")) learn(local, r.email, r.truth);
  const unsure = [];
  for (const r of test) {
    const p = predictLocal(local, r.email, names, applyRules);
    if (p.needsAi) unsure.push(r);
    else right += p.label === r.truth;
  }
  const result = await classifyWithAi(unsure.map((r) => r.email), settings, DEFAULT_CATEGORIES);
  result.labels.forEach((label, i) => { right += label === unsure[i].truth; });
  usage = result.usage;
  console.log(`${unsure.length} of ${test.length} test emails went to the AI.`);
}

const cost = price ? (usage.input * price[0] + usage.output * price[1]) / 1e6 : null;
console.log(`Accuracy: ${((right / test.length) * 100).toFixed(1)}% (${right}/${test.length})`);
console.log(`Tokens: ${usage.input} in, ${usage.output} out, ${usage.requests} requests` +
  (cost != null ? `, about $${cost.toFixed(4)}` : ""));
