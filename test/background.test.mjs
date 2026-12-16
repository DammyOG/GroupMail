import { test } from "node:test";
import assert from "node:assert/strict";
import { installChrome, installFakeGmail } from "./fakeChrome.mjs";

const chromeApi = installChrome();

const msg = (id, from, subject, tab, extra = []) => ({
  id, from, subject, snippet: `About ${subject.toLowerCase()}`, labelIds: ["INBOX", "UNREAD", tab, ...extra].filter(Boolean),
});

const gmail = installFakeGmail({
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "UNREAD", name: "UNREAD", type: "system" },
    { id: "Label_user", name: "Side Project", type: "user" }, // made by the user
    { id: "Label_v1_fin", name: "Finance", type: "user" }, // left over from v1
    { id: "Label_v1_rand", name: "Random", type: "user" },
  ],
  messages: [
    msg("m1", "Acme Shop <orders@acmeshop.example>", "Your order has shipped", "CATEGORY_UPDATES"),
    msg("m2", "Acme Shop <deals@acmeshop.example>", "40% off everything this weekend", "CATEGORY_PROMOTIONS"),
    msg("m3", "Bank <alerts@bank.example>", "New sign-in to your account", "CATEGORY_UPDATES"),
    msg("m4", "Sam Lee <sam.lee@gmail.com>", "Dinner on Friday?", "CATEGORY_PERSONAL"),
    msg("m5", "Daily Brief <hello@brief.example>", "Today in tech", "CATEGORY_UPDATES", ["Label_v1_rand"]),
    msg("m6", "Mystery <x@unknown.example>", "Quarterly thing", "CATEGORY_UPDATES", ["Label_user"]),
  ],
  // The fake AI answers by keyword, like a well-behaved model.
  aiAnswer: (block) =>
    /dinner/i.test(block) ? "Personal" : /today in tech/i.test(block) ? "Newsletters" : /off everything/i.test(block) ? "Promotions" : "Accounts & Security",
});

await import("../background.js");

const until = async (check) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
};
const jobDone = async () => {
  await until(async () => {
    const { jobStatus } = await chrome.storage.local.get("jobStatus");
    return jobStatus && !jobStatus.running && jobStatus.finishedAt;
  });
  return (await chrome.storage.local.get("jobStatus")).jobStatus;
};
const labelName = (id) => gmail.labels.find((l) => l.id === id)?.name;
const groupMailLabelsOf = (m) => m.labelIds.map(labelName).filter((n) => n?.startsWith("GroupMail/"));

test("with no AI key, sure emails are sorted and unsure ones wait", async () => {
  await chromeApi.send({ type: "START_SORT", scope: "unread", limit: 50 });
  const status = await jobDone();
  assert.equal(gmail.aiCalls.length, 0);
  assert.match(status.message, /need an AI key/);
  assert.equal(status.needsSettings, true);
  const byId = Object.fromEntries(gmail.messages.map((m) => [m.id, groupMailLabelsOf(m)]));
  assert.deepEqual(byId.m1, ["GroupMail/Orders & Receipts"]);
  assert.deepEqual(byId.m3, ["GroupMail/Accounts & Security"]);
  assert.deepEqual(byId.m4, []);
});

test("labels are nested under GroupMail with Gmail palette colours", () => {
  const parent = gmail.labels.find((l) => l.name === "GroupMail");
  assert.ok(parent, "parent label created");
  const orders = gmail.labels.find((l) => l.name === "GroupMail/Orders & Receipts");
  assert.deepEqual(orders.color, { backgroundColor: "#fad165", textColor: "#000000" });
});

test("with a key, unsure emails go to the AI in one batched request", async () => {
  await chrome.storage.sync.set({ provider: "anthropic", anthropicApiKey: "test-key" });
  await chrome.storage.local.remove("jobStatus");
  await chromeApi.send({ type: "START_SORT", scope: "unread", limit: 50 });
  const status = await jobDone();
  assert.equal(gmail.aiCalls.length, 1, "one request for the whole chunk");
  const call = gmail.aiCalls[0];
  assert.equal(call.body.model, "claude-haiku-5-5");
  assert.deepEqual(call.body.thinking, { type: "disabled" });
  assert.equal(call.body.temperature, undefined);
  assert.match(call.body.system, /Orders & Receipts:/);
  assert.match(status.message, /^Sorted \d+$/);
  const byId = Object.fromEntries(gmail.messages.map((m) => [m.id, groupMailLabelsOf(m)]));
  assert.deepEqual(byId.m2, ["GroupMail/Promotions"]);
  assert.deepEqual(byId.m4, ["GroupMail/Personal"]);
  assert.deepEqual(byId.m5, ["GroupMail/Newsletters"]);

  // The call's cost is recorded against the model that made it.
  const { usageLog } = await chrome.storage.local.get("usageLog");
  assert.equal(usageLog.length, 1);
  assert.equal(usageLog[0].model, "claude-haiku-5-5");
  assert.equal(usageLog[0].requests, 1);
  assert.equal(usageLog[0].input, 500);
  assert.equal(usageLog[0].output, 40);
  assert.ok(Math.abs(usageLog[0].cost - (500 * 0.1 + 40 * 0.5) / 1e6) < 1e-12);
});

test("it remembers senders, so a repeat sender skips the AI", async () => {
  gmail.messages.push(msg("m7", "Sam Lee <sam.lee@gmail.com>", "Re: the photos", "CATEGORY_PERSONAL"));
  const before = gmail.aiCalls.length;
  await chrome.storage.local.remove("jobStatus");
  await chromeApi.send({ type: "START_SORT", scope: "unread", limit: 50 });
  await jobDone();
  assert.equal(gmail.aiCalls.length, before, "no new AI call");
  assert.deepEqual(groupMailLabelsOf(gmail.messages.find((m) => m.id === "m7")), ["GroupMail/Personal"]);
});

test("learns when the user moves an email to another GroupMail label", async () => {
  const m5 = gmail.messages.find((m) => m.id === "m5");
  const promos = gmail.labels.find((l) => l.name === "GroupMail/Promotions").id;
  m5.labelIds = m5.labelIds.filter((l) => labelName(l) !== "GroupMail/Newsletters").concat(promos);
  const response = await chromeApi.send({ type: "LEARN_FIXES" });
  assert.equal(response.learned, 1);
  const { localModel } = await chrome.storage.local.get("localModel");
  assert.equal(localModel.addresses["hello@brief.example"].Promotions, 1);
  assert.equal(localModel.addresses["hello@brief.example"].Newsletters, 0);
});

test("old v1 labels are listed by exact name only", async () => {
  const { labels } = await chromeApi.send({ type: "LIST_LEGACY_LABELS" });
  assert.deepEqual(labels.map((l) => l.name).sort(), ["Finance", "Random"]);
});

test("removing GroupMail labels never touches the user's own labels", async () => {
  await chrome.storage.local.remove("jobStatus");
  await chromeApi.send({ type: "REMOVE_GROUPMAIL_LABELS" });
  await jobDone();
  assert.ok(gmail.deletedLabels.every((n) => n.startsWith("GroupMail")));
  assert.ok(gmail.labels.some((l) => l.name === "Side Project"));
  assert.ok(gmail.labels.some((l) => l.name === "Finance"));
  assert.ok(gmail.messages.find((m) => m.id === "m6").labelIds.includes("Label_user"));
  assert.ok(!gmail.labels.some((l) => l.name.startsWith("GroupMail")));
});

test("legacy cleanup deletes only the ticked names", async () => {
  await chrome.storage.local.remove("jobStatus");
  await chromeApi.send({ type: "REMOVE_LEGACY_LABELS", names: ["Random", "Side Project"] });
  await jobDone();
  assert.ok(!gmail.labels.some((l) => l.name === "Random"));
  assert.ok(gmail.labels.some((l) => l.name === "Side Project"), "a non-v1 name is never deleted");
  assert.ok(gmail.labels.some((l) => l.name === "Finance"), "unticked v1 label stays");
});

test("auto-sort skips opened mail on Unread only, and sorts it on Read and unread", async () => {
  gmail.messages.push({
    id: "m9", from: "Acme Shop <orders@acmeshop.example>", subject: "Your receipt for order 1042",
    snippet: "Thanks for your order", labelIds: ["INBOX", "CATEGORY_UPDATES"], // already opened
  });
  await chrome.storage.sync.set({ autoSort: true, autoSortRead: false });
  await chromeApi.alarm("pollEmails");
  assert.deepEqual(groupMailLabelsOf(gmail.messages.find((m) => m.id === "m9")), []);

  await chrome.storage.sync.set({ autoSortRead: true });
  await chromeApi.alarm("pollEmails");
  assert.deepEqual(groupMailLabelsOf(gmail.messages.find((m) => m.id === "m9")), ["GroupMail/Orders & Receipts"]);
});
