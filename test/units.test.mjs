import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseReply } from "../src/aiClient.js";
import { DEFAULT_CATEGORIES, makeCategoryMatcher } from "../src/categories.js";
import { toEmail, cleanSnippet } from "../src/emailFeatures.js";
import { createModel, learn, unlearn, predictLocal } from "../src/localModel.js";
import { applyRules } from "../src/rules.js";
import { autoSortQuery } from "../src/jobOptions.js";

const names = DEFAULT_CATEGORIES.map((c) => c.name);
const email = (from, subject, gmailCategory = "CATEGORY_UPDATES", snippet = "") =>
  toEmail({ from, subject, snippet, gmailCategory });

test("reply parsing tolerates the usual model quirks", () => {
  const text = "1: Money\n2) orders and receipts\n3: Promotions.\nnoise\n5: Not a category";
  assert.deepEqual(parseReply(text, 5, DEFAULT_CATEGORIES), ["Money", "Orders & Receipts", "Promotions", null, null]);
});

test("category matcher refuses ambiguous answers", () => {
  const match = makeCategoryMatcher(DEFAULT_CATEGORIES);
  assert.equal(match("Money or Investing"), null);
  assert.equal(match("  social "), "Social");
});

test("prompt carries definitions once and every email numbered", () => {
  const emails = [email("A <a@x.example>", "One"), email("B <b@y.example>", "Two", "CATEGORY_PROMOTIONS")];
  const { system, user } = buildPrompt(emails, DEFAULT_CATEGORIES);
  for (const c of DEFAULT_CATEGORIES) assert.ok(system.includes(`- ${c.name}: `));
  assert.match(user, /^1\. From: A <a@x\.example>/);
  assert.match(user, /2\. From: B <b@y\.example>\n {3}Gmail tab: Promotions/);
});

test("invisible preview padding is stripped", () => {
  assert.equal(cleanSnippet("Hi͏͏​ there &amp; you"), "Hi there & you");
});

test("sender memory decides after one example, and unlearn takes it back", () => {
  const model = createModel();
  const e = email("News <n@paper.example>", "Morning edition");
  learn(model, e, "Newsletters");
  assert.equal(predictLocal(model, email("News <n@paper.example>", "Evening edition"), names, applyRules).label, "Newsletters");
  unlearn(model, e, "Newsletters");
  assert.equal(predictLocal(model, email("News <n@paper.example>", "Evening edition"), names, applyRules).needsAi, true);
});

test("shared mail domains are never used as evidence", () => {
  const model = createModel();
  for (let i = 0; i < 5; i++) learn(model, email(`P${i} <p${i}@gmail.com>`, `hello ${i}`), "Personal");
  const p = predictLocal(model, email("Stranger <s@gmail.com>", "Invoice"), names, applyRules);
  assert.notEqual(p.source, "domain");
  assert.equal(model.domains["gmail.com"], undefined);
});

test("a shipping update beats the sender's usual category", () => {
  const model = createModel();
  for (let i = 0; i < 3; i++) learn(model, email("Shop <news@shop.example>", `Sale ${i}`, "CATEGORY_PROMOTIONS"), "Promotions");
  const p = predictLocal(model, email("Shop <news@shop.example>", "Your package is out for delivery"), names, applyRules);
  assert.equal(p.label, "Orders & Receipts");
});

test("auto-sort looks at unread mail, or the last 2 days of inbox mail", () => {
  assert.equal(autoSortQuery(false), "is:unread in:inbox");
  assert.equal(autoSortQuery(true), "in:inbox newer_than:2d");
});
