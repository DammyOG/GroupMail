import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseReply } from "../src/aiClient.js";
import { DEFAULT_CATEGORIES, makeCategoryMatcher } from "../src/categories.js";
import { toEmail, cleanSnippet } from "../src/emailFeatures.js";
import { createModel, learn, unlearn, predictLocal } from "../src/localModel.js";
import { applyRules } from "../src/rules.js";
import { autoSortQuery } from "../src/jobOptions.js";
import { addToLog, costOf, formatCost, summarize } from "../src/usage.js";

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

test("usage log keeps one row per day per model, with cost from the model's price", () => {
  const day1 = new Date(2026, 11, 10, 9);
  const day2 = new Date(2026, 11, 16, 9);
  let log = [];
  log = addToLog(log, { provider: "anthropic", model: "claude-haiku-5-5", input: 1_000_000, output: 0, emails: 20, at: day1 });
  log = addToLog(log, { provider: "anthropic", model: "claude-haiku-5-5", input: 0, output: 1_000_000, emails: 20, at: day1 });
  log = addToLog(log, { provider: "openai", model: "gpt-4o-mini", input: 1_000_000, output: 0, emails: 5, at: day2 });
  assert.equal(log.length, 2);
  assert.equal(log[0].requests, 2);
  assert.ok(Math.abs(log[0].cost - 0.6) < 1e-9);
  assert.ok(Math.abs(costOf("gpt-4o-mini", 1_000_000, 1_000_000) - 0.75) < 1e-9);

  const all = summarize(log, { range: "all", now: day2 });
  assert.ok(Math.abs(all.totals.cost - 0.75) < 1e-9);
  assert.equal(all.totals.emails, 45);
  assert.equal(all.days.length, 7);
  assert.deepEqual(all.models.map((m) => m.model), ["claude-haiku-5-5", "gpt-4o-mini"]);

  const one = summarize(log, { model: "gpt-4o-mini", range: "all", now: day2 });
  assert.ok(Math.abs(one.totals.cost - 0.15) < 1e-9);
  assert.deepEqual(one.modelsEverUsed.sort(), ["claude-haiku-5-5", "gpt-4o-mini"]);

  const week = summarize(log, { range: "7d", now: day2 });
  assert.equal(week.days.length, 7);
  assert.equal(week.days[0].day, "2026-12-10");
  const recent = summarize(log, { range: "7d", now: new Date(2026, 11, 20) });
  assert.equal(recent.totals.requests, 1);

  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.00421), "$0.0042");
  assert.equal(formatCost(12.3), "$12.30");
});

test("rent, lease and utility mail goes to Home, even from a sender learned as Money", () => {
  const home = (from, subject, tab) => applyRules(email(from, subject, tab), names)?.label;
  assert.equal(home("Maple Court <noreply@mapleportal.example>", "Your rent payment receipt"), "Home");
  assert.equal(home("Maple Court <noreply@mapleportal.example>", "Time to renew your lease"), "Home");
  assert.equal(home("Power Co <bills@powerco.example>", "Weekly electricity update: you used 7% less"), "Home");
  assert.equal(home("City Water <billing@citywater.example>", "Your water bill is ready"), "Home");
  assert.equal(home("Apartments Plus <deals@aptplus.example>", "Move-in specials this week", "CATEGORY_PROMOTIONS"), undefined);
  assert.equal(home("Bank <alerts@bank.example>", "Your statement is ready"), "Money");

  const model = createModel();
  for (let i = 0; i < 3; i++) learn(model, email("Power Co <bills@powerco.example>", "Account update"), "Money");
  assert.equal(predictLocal(model, email("Power Co <bills@powerco.example>", "Your electric bill is ready"), names, applyRules).label, "Home");
});

test("the Newsletters and Promotions definitions say where a salesy newsletter goes", () => {
  const def = (n) => DEFAULT_CATEGORIES.find((c) => c.name === n).description;
  assert.match(def("Promotions"), /newsletter/i);
  assert.match(def("Newsletters"), /it is Promotions/);
});
