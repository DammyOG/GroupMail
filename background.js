import {
  addLabelToEmails,
  createLabel,
  deleteLabel,
  getEmailDetails,
  getEmails,
  getGmailService,
  getLabelCount,
  listLabels,
  listMessageIdsByLabel,
  removeLabelFromEmails,
} from "./src/gmail_api.js";
import {
  LABEL_PREFIX,
  LEGACY_LABEL_NAMES,
  categoryFromLabelName,
  gmailLabelName,
  isGroupMailLabelName,
} from "./src/categories.js";
import { toEmail } from "./src/emailFeatures.js";
import { applyRules } from "./src/rules.js";
import { learn, predictLocal, unlearn } from "./src/localModel.js";
import { classifyWithAi, hasAiKey } from "./src/aiClient.js";
import { getSettings } from "./src/settings.js";
import { addStats, loadDecisions, loadModel, recordDecisions, saveModel } from "./src/learning.js";
import { costOf, formatCost, recordUsage } from "./src/usage.js";
import { addProcessedEmailIds, clearProcessedEmailIds, getProcessedEmailIds } from "./src/processedIds.js";
import { BUILD_ID } from "./src/buildId.js";
import { DEFAULT_LIMIT, DEFAULT_SCOPE, autoSortQuery, limitCount, normalizeLimit, normalizeScope, queryForScope } from "./src/jobOptions.js";

// Emails fetched and sorted per round. Matches the AI batch size, so each
// round costs at most one AI request.
const CHUNK_SIZE = 20;

// How often the background sort also checks for emails the user re-filed.
const FIX_CHECK_INTERVAL_MS = 60 * 60 * 1000;

function setJobStatus(status) {
  // A finished status is kept so the popup can show how the last run went.
  const stamped = status.running ? status : { ...status, finishedAt: Date.now() };
  return chrome.storage.local.set({ jobStatus: stamped });
}

// ---------------------------------------------------------------------
// Gmail labels
// ---------------------------------------------------------------------

async function buildLabelCache(authToken) {
  const labels = await listLabels(authToken);
  return new Map(labels.map((label) => [label.name, label.id]));
}

// Shared across jobs so the background sort and a manual run can't both
// create the same new label.
const labelCreationsInFlight = new Map();

async function createLabelIfMissing(authToken, labelName, color) {
  try {
    return (await createLabel(authToken, labelName, color)).id;
  } catch (error) {
    if (error.alreadyExists) {
      const existing = (await listLabels(authToken)).find((l) => l.name === labelName);
      if (existing) return existing.id;
    }
    // A colour Gmail won't take shouldn't cost the user their label.
    if (error.nameRejected && color) return (await createLabel(authToken, labelName)).id;
    throw error;
  }
}

async function resolveLabelId(authToken, labelCache, labelName, color) {
  if (labelCache.has(labelName)) return labelCache.get(labelName);
  if (!labelCreationsInFlight.has(labelName)) {
    labelCreationsInFlight.set(labelName, createLabelIfMissing(authToken, labelName, color));
  }
  try {
    const id = await labelCreationsInFlight.get(labelName);
    labelCache.set(labelName, id);
    return id;
  } finally {
    labelCreationsInFlight.delete(labelName);
  }
}

async function resolveCategoryLabelId(authToken, labelCache, category) {
  // The parent comes first so Gmail shows every category nested under it.
  await resolveLabelId(authToken, labelCache, LABEL_PREFIX);
  const color = category.color && category.textColor
    ? { backgroundColor: category.color, textColor: category.textColor }
    : undefined;
  return resolveLabelId(authToken, labelCache, gmailLabelName(category.name), color);
}

function groupMailLabelIds(labelCache) {
  const ids = new Map();
  for (const [name, id] of labelCache) {
    const category = categoryFromLabelName(name);
    if (category) ids.set(id, category);
  }
  return ids;
}

// ---------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------

function isKeyProblem(error) {
  return /api key|workspace id/i.test(error?.message || "");
}

// Sorts one chunk of message ids end to end and returns what happened.
async function sortChunk(authToken, ids, ctx) {
  const { settings, categories, model, labelCache } = ctx;
  const categoryNames = categories.map((c) => c.name);
  const existingGroupMail = groupMailLabelIds(labelCache);

  const details = await Promise.all(
    ids.map((id) => getEmailDetails(authToken, id).catch((error) => ({ id, error })))
  );

  const decided = []; // { id, email, category, source, learnIt }
  const unsure = []; // { id, email }
  const alreadySorted = [];
  let failed = 0;

  for (const d of details) {
    if (d.error) { failed++; continue; }
    if (d.labelIds.some((labelId) => existingGroupMail.has(labelId))) {
      alreadySorted.push(d.id);
      continue;
    }
    const email = toEmail(d);
    const p = predictLocal(model, email, categoryNames, applyRules);
    if (!p.needsAi) {
      // Only rules are new evidence; learning from the model's own guesses
      // would just reinforce its mistakes.
      decided.push({ id: d.id, email, category: p.label, source: p.source, learnIt: p.source.startsWith("rule:") });
    } else {
      unsure.push({ id: d.id, email });
    }
  }

  let aiError = null;
  let usage = { input: 0, output: 0 };
  const aiModel = settings.provider === "anthropic" ? settings.anthropicModel : settings.openaiModel;
  let leftForAi = 0;
  if (unsure.length) {
    if (hasAiKey(settings)) {
      try {
        const result = await classifyWithAi(unsure.map((u) => u.email), settings, categories);
        usage = result.usage;
        result.labels.forEach((label, i) => {
          const u = unsure[i];
          if (label) decided.push({ id: u.id, email: u.email, category: label, source: "ai", learnIt: true });
          else leftForAi++;
        });
      } catch (error) {
        aiError = error;
        if (error.usage) usage = error.usage;
        leftForAi += unsure.length;
      }
      await recordUsage({
        provider: settings.provider,
        model: aiModel,
        requests: usage.requests || 0,
        emails: usage.emails || 0,
        input: usage.input,
        output: usage.output,
      }).catch((e) => console.warn("Could not record AI usage:", e));
    } else {
      leftForAi += unsure.length;
    }
  }

  // Apply: one Gmail call per category.
  const byCategory = new Map();
  for (const d of decided) {
    if (!byCategory.has(d.category)) byCategory.set(d.category, []);
    byCategory.get(d.category).push(d);
  }
  const labeled = [];
  for (const [name, items] of byCategory) {
    const category = categories.find((c) => c.name === name);
    try {
      const labelId = await resolveCategoryLabelId(authToken, labelCache, category);
      await addLabelToEmails(authToken, items.map((d) => d.id), labelId);
      labeled.push(...items);
    } catch (error) {
      console.error(`Could not apply ${name}:`, error);
      failed += items.length;
    }
  }

  for (const d of labeled) if (d.learnIt) learn(model, d.email, d.category);

  await recordDecisions(labeled.map((d) => [d.id, { c: d.category, l: d.learnIt }]));
  await addProcessedEmailIds([...labeled.map((d) => d.id), ...alreadySorted]);
  const counts = {};
  for (const d of labeled) counts[d.category] = (counts[d.category] || 0) + 1;
  await addStats({
    total: labeled.length,
    ai: labeled.filter((d) => d.source === "ai").length,
    local: labeled.filter((d) => d.source !== "ai").length,
    aiInputTokens: usage.input,
    aiOutputTokens: usage.output,
    byCategory: counts,
  });

  return {
    labeled: labeled.length,
    failed,
    leftForAi,
    alreadySorted: alreadySorted.length,
    cost: costOf(aiModel, usage.input, usage.output),
    aiError,
  };
}

async function makeContext(authToken) {
  const settings = await getSettings();
  return {
    settings,
    categories: settings.categories,
    model: await loadModel(),
    labelCache: await buildLabelCache(authToken),
  };
}

// ---------------------------------------------------------------------
// Learning from the user's own fixes
// ---------------------------------------------------------------------

// Finds emails in GroupMail labels that GroupMail didn't put there (the
// user moved or labeled them), and learns the user's answer.
async function learnFromFixes(authToken, { perLabel = 300 } = {}) {
  const ctx = await makeContext(authToken);
  const decisions = await loadDecisions();
  const groupMail = groupMailLabelIds(ctx.labelCache);
  const categoryNames = new Set(ctx.categories.map((c) => c.name));
  const changed = [];

  for (const [labelId, category] of groupMail) {
    if (!categoryNames.has(category)) continue;
    const ids = await listMessageIdsByLabel(authToken, labelId, perLabel);
    for (const id of ids) {
      const previous = decisions[id];
      if (previous?.c === category) continue;
      const details = await getEmailDetails(authToken, id).catch(() => null);
      if (!details) continue;
      // Only trust an email that now sits in exactly one GroupMail label.
      if (details.labelIds.filter((l) => groupMail.has(l)).length !== 1) continue;
      const email = toEmail(details);
      if (previous?.l) unlearn(ctx.model, email, previous.c);
      learn(ctx.model, email, category);
      changed.push([id, { c: category, l: true }]);
    }
  }

  await saveModel(ctx.model);
  await recordDecisions(changed);
  await addStats({ fixesLearned: changed.length });
  await chrome.storage.local.set({ lastFixCheck: Date.now() });
  return changed.length;
}

// ---------------------------------------------------------------------
// Background sort of new mail (chrome.alarms)
// ---------------------------------------------------------------------

let backgroundSortInProgress = false;

async function sortNewMail(authToken) {
  if (backgroundSortInProgress || manualSortInProgress) return;
  const settings = await getSettings();
  if (!settings.autoSort) return;

  backgroundSortInProgress = true;
  try {
    const { lastFixCheck = 0 } = await chrome.storage.local.get("lastFixCheck");
    if (Date.now() - lastFixCheck > FIX_CHECK_INTERVAL_MS) {
      await learnFromFixes(authToken, { perLabel: 100 }).catch((e) => console.warn("Fix check failed:", e));
    }

    // Recent mail only (unread, or read and unread if the user chose that),
    // whatever scope they picked for manual runs.
    const messages = await getEmails(authToken, { query: autoSortQuery(settings.autoSortRead !== false), limit: DEFAULT_LIMIT });
    const processed = await getProcessedEmailIds();
    const ids = messages.map((m) => m.id).filter((id) => !processed.has(id));
    if (!ids.length) return;

    const ctx = await makeContext(authToken);
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const result = await sortChunk(authToken, ids.slice(i, i + CHUNK_SIZE), ctx);
      await saveModel(ctx.model);
      if (result.aiError && isKeyProblem(result.aiError)) break;
    }
    await chrome.storage.local.set({ lastBackgroundSort: Date.now() });
  } catch (error) {
    console.error("Background sort failed:", error);
  } finally {
    backgroundSortInProgress = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("firstOn", { when: Date.now() + 60000 });
  chrome.alarms.create("pollEmails", { periodInMinutes: 15 });
  // Chrome recycles the service worker after ~30s of activity; this wakes
  // once a minute and carries on any job that was cut off.
  chrome.alarms.create("resumeJobs", { periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "pollEmails" || alarm.name === "firstOn") {
    try {
      await sortNewMail(await getGmailService(false));
    } catch (error) {
      console.log("Skipping background sort (not signed in):", error.message);
    }
  }

  if (alarm.name === "resumeJobs") {
    const { jobStatus: status } = await chrome.storage.local.get("jobStatus");
    if (!status?.running) return;
    // `running` still true with no job in this worker means the worker was
    // recycled mid-job.
    if (status.jobType === "SORT" && !manualSortInProgress) {
      runSortJob(status.scope ?? DEFAULT_SCOPE, status.limit ?? DEFAULT_LIMIT, status.jobId);
    } else if (status.jobType === "REMOVE" && !removeInProgress) {
      runRemoveJob(status.names);
    }
  }
});

// ---------------------------------------------------------------------
// Manual "Sort now" from the popup
// ---------------------------------------------------------------------

let manualSortInProgress = false;
let stopRequested = false;

// A run's list of email ids and how far it got, kept in storage so a run
// cut off by a service-worker recycle carries on from the same email
// instead of listing (and re-checking) the whole inbox again.
// The id list is written once; the small progress record is rewritten
// after every chunk.
const QUEUE_KEY = "sortQueue";
const QUEUE_IDS_KEY = "sortQueueIds";

async function loadQueue(jobId) {
  if (!jobId) return null;
  const { [QUEUE_KEY]: queue, [QUEUE_IDS_KEY]: ids } = await chrome.storage.local.get([QUEUE_KEY, QUEUE_IDS_KEY]);
  return queue?.jobId === jobId && Array.isArray(ids) ? { ...queue, ids } : null;
}

async function startQueue(queue) {
  const { ids, ...progress } = queue;
  await chrome.storage.local.set({ [QUEUE_IDS_KEY]: ids, [QUEUE_KEY]: progress });
}

function saveProgress(queue) {
  const { ids, ...progress } = queue;
  return chrome.storage.local.set({ [QUEUE_KEY]: progress });
}

function clearQueue() {
  return chrome.storage.local.remove([QUEUE_KEY, QUEUE_IDS_KEY]);
}

function summaryMessage(totals, { noKey, stopped }) {
  const parts = [`${stopped ? "Stopped. " : ""}Sorted ${totals.labeled.toLocaleString()}`];
  if (totals.leftForAi) parts.push(noKey ? `${totals.leftForAi} need an AI key` : `${totals.leftForAi} skipped`);
  if (totals.failed) parts.push(`${totals.failed} failed`);
  if (totals.cost) parts.push(`AI cost ${formatCost(totals.cost)}`);
  return parts.join(" · ");
}

async function runSortJob(rawScope, rawLimit, resumeJobId = null) {
  if (manualSortInProgress) return;
  manualSortInProgress = true;
  stopRequested = false;
  const scope = normalizeScope(rawScope);
  const limit = normalizeLimit(rawLimit);
  const jobId = resumeJobId || Date.now();
  const base = { jobType: "SORT", scope, limit, jobId };

  try {
    const authToken = await getGmailService(false);
    let queue = await loadQueue(resumeJobId);

    if (!queue) {
      await clearQueue();
      await setJobStatus({ ...base, running: true, message: "Learning from your fixes…" });
      await learnFromFixes(authToken).catch((e) => console.warn("Fix check failed:", e));

      await setJobStatus({ ...base, running: true, message: "Looking for emails…" });
      const messages = await getEmails(authToken, {
        query: queryForScope(scope),
        limit: limitCount(limit),
        onPage: (found) =>
          setJobStatus({ ...base, running: true, message: `Looking for emails… ${found.toLocaleString()} found` }),
      });
      if (stopRequested) return finishStopped(base, { labeled: 0, failed: 0, leftForAi: 0, alreadySorted: 0, cost: 0 });

      const processed = await getProcessedEmailIds();
      const ids = messages.map((m) => m.id).filter((id) => !processed.has(id));

      if (!ids.length) {
        await setJobStatus({
          ...base,
          running: false,
          tone: "ok",
          message: messages.length ? "Everything here is already sorted." : "No emails matched.",
        });
        return;
      }
      queue = { jobId, ids, next: 0, totals: { labeled: 0, failed: 0, leftForAi: 0, alreadySorted: 0, cost: 0 } };
      await startQueue(queue);
    }

    const ctx = await makeContext(authToken);
    const { ids, totals } = queue;
    let stop = null;

    while (queue.next < ids.length && !stop && !stopRequested) {
      const result = await sortChunk(authToken, ids.slice(queue.next, queue.next + CHUNK_SIZE), ctx);
      await saveModel(ctx.model);
      for (const k of Object.keys(totals)) totals[k] += result[k] || 0;
      if (result.aiError && isKeyProblem(result.aiError)) stop = result.aiError.message;
      queue.next = Math.min(queue.next + CHUNK_SIZE, ids.length);
      await saveProgress(queue);

      await setJobStatus({
        ...base,
        running: !stop,
        needsSettings: Boolean(stop),
        tone: stop ? "error" : undefined,
        current: queue.next,
        total: ids.length,
        totals,
        message: stop || "Sorting…",
      });
    }

    if (stopRequested) return finishStopped(base, totals);
    if (!stop) {
      const noKey = !hasAiKey(ctx.settings);
      await setJobStatus({
        ...base,
        running: false,
        tone: totals.failed ? "warn" : "ok",
        needsSettings: totals.leftForAi > 0 && noKey,
        totals,
        message: summaryMessage(totals, { noKey }),
      });
    }
    await clearQueue();
  } catch (error) {
    console.error("Sort job failed:", error);
    await clearQueue();
    await setJobStatus({ ...base, running: false, tone: "error", message: `Error: ${error.message}` });
  } finally {
    manualSortInProgress = false;
  }
}

async function finishStopped(base, totals) {
  await clearQueue();
  await setJobStatus({ ...base, running: false, tone: "ok", totals, message: summaryMessage(totals, { stopped: true }) });
}

// Stop works whether or not this worker is the one running the job: a run
// whose worker was recycled is just marked finished, so the resume alarm
// leaves it alone.
async function stopSortJob() {
  if (manualSortInProgress) {
    stopRequested = true;
    return;
  }
  const { jobStatus: status } = await chrome.storage.local.get("jobStatus");
  if (status?.running && status.jobType === "SORT") {
    const queue = await loadQueue(status.jobId);
    await finishStopped(status, queue?.totals || status.totals || { labeled: 0, failed: 0, leftForAi: 0, cost: 0 });
  }
}

// ---------------------------------------------------------------------
// Removing labels. Only ever touches GroupMail's own labels, or old v1
// labels the user ticked by name in Settings. Labels the user made
// themselves are never deleted.
// ---------------------------------------------------------------------

let removeInProgress = false;

async function runRemoveJob(names) {
  if (removeInProgress) return;
  removeInProgress = true;
  const base = { jobType: "REMOVE", names };

  try {
    const authToken = await getGmailService(false);
    const labels = await listLabels(authToken);
    const targets = names === "groupmail"
      ? labels.filter((l) => l.type === "user" && isGroupMailLabelName(l.name))
      : labels.filter((l) => l.type === "user" && LEGACY_LABEL_NAMES.includes(l.name) && names.includes(l.name));

    // Children before the parent.
    targets.sort((a, b) => b.name.length - a.name.length);

    let done = 0;
    for (const label of targets) {
      await setJobStatus({ ...base, running: true, current: done, total: targets.length, message: `Removing ${label.name}…` });
      const ids = await listMessageIdsByLabel(authToken, label.id, 20000);
      await removeLabelFromEmails(authToken, ids, label.id);
      await deleteLabel(authToken, label.id);
      done++;
    }

    if (names === "groupmail") {
      await clearProcessedEmailIds();
      await chrome.storage.local.remove("decisions");
    }
    await setJobStatus({ ...base, running: false, tone: "ok", message: `Removed ${done} label${done === 1 ? "" : "s"}.` });
  } catch (error) {
    console.error("Remove job failed:", error);
    await setJobStatus({ ...base, running: false, tone: "error", message: `Error: ${error.message}` });
  } finally {
    removeInProgress = false;
  }
}

async function listLegacyLabels() {
  const authToken = await getGmailService(false);
  const labels = await listLabels(authToken);
  const legacy = labels.filter((l) => l.type === "user" && LEGACY_LABEL_NAMES.includes(l.name));
  const withCounts = await Promise.all(
    legacy.map(async (l) => ({ name: l.name, count: await getLabelCount(authToken, l.id) }))
  );
  return withCounts.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
}

// ---------------------------------------------------------------------
// Messages from the popup and Settings
// ---------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message?.type) {
    case "GET_BUILD_ID":
      sendResponse({ buildId: BUILD_ID });
      return false;
    case "START_SORT":
      runSortJob(message.scope, message.limit);
      sendResponse({ started: true });
      return false;
    case "STOP_SORT":
      stopSortJob().then(() => sendResponse({ stopping: true }));
      return true;
    case "REMOVE_GROUPMAIL_LABELS":
      runRemoveJob("groupmail");
      sendResponse({ started: true });
      return false;
    case "REMOVE_LEGACY_LABELS":
      runRemoveJob(Array.isArray(message.names) ? message.names : []);
      sendResponse({ started: true });
      return false;
    case "LIST_LEGACY_LABELS":
      listLegacyLabels().then(
        (labels) => sendResponse({ labels }),
        (error) => sendResponse({ error: error.message })
      );
      return true; // answered asynchronously
    case "LEARN_FIXES":
      getGmailService(false)
        .then((token) => learnFromFixes(token))
        .then((learned) => sendResponse({ learned }), (error) => sendResponse({ error: error.message }));
      return true;
    default:
      return false;
  }
});
