import { getGmailService, clearToken, fetchUserProfile } from "./src/gmail_api.js";
import { MAX_LIMIT, getJobOptions, saveJobOptions, normalizeLimit } from "./src/jobOptions.js";
import { getSettings, saveSettings } from "./src/settings.js";
import { loadStats } from "./src/learning.js";
import { hasAiKey } from "./src/aiClient.js";
import { formatCost, loadUsage, summarize } from "./src/usage.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let scope = "unread";
let settings = null;

function setScope(next) {
  scope = next;
  for (const b of document.querySelectorAll("#scope-seg button")) {
    b.setAttribute("aria-pressed", String(b.dataset.scope === next));
  }
}

function describeAge(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

// ------------------------------------------------------------------ stats

async function renderCost() {
  const { totals } = summarize(await loadUsage(), { range: "all" });
  const show = totals.requests > 0 || hasAiKey(settings);
  $("ai-cost").hidden = !show;
  $("ai-cost-amount").textContent = formatCost(totals.cost);
}

async function renderStats() {
  const stats = await loadStats();
  const colors = new Map(settings.categories.map((c) => [c.name, c.color]));
  $("stat-total").textContent = stats.total.toLocaleString();
  $("stat-local").textContent = stats.total ? `${Math.round((stats.local / stats.total) * 100)}%` : "0%";
  $("local-pill").hidden = !stats.total;

  const entries = Object.entries(stats.byCategory).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  $("stats-empty").hidden = entries.length > 0;
  $("category-bar").hidden = entries.length === 0;

  const bar = $("category-bar");
  bar.replaceChildren(
    ...entries.map(([name, n]) => {
      const s = el("span");
      s.style.flex = String(n);
      s.style.background = colors.get(name) || "var(--text-3)";
      s.title = `${name}: ${n}`;
      return s;
    })
  );

  const legend = $("category-legend");
  legend.replaceChildren(
    ...entries.slice(0, 6).map(([name, n]) => {
      const dot = el("span", { className: "dot" });
      dot.style.background = colors.get(name) || "var(--text-3)";
      return el("li", {}, dot, el("span", { className: "name", textContent: name }), el("span", { className: "count", textContent: n.toLocaleString() }));
    })
  );
}

// ------------------------------------------------------------- job status

function showStatus(text, tone, { when, action } = {}) {
  const box = $("status");
  box.hidden = !text;
  box.className = `status ${tone || ""}`;
  const parts = [el("span", { textContent: text })];
  if (action) parts.push(action);
  else if (when) parts.push(el("span", { className: "when", textContent: when }));
  box.replaceChildren(...parts);
}

function renderJob(status) {
  const busy = Boolean(status?.running);
  $("sort").disabled = busy;
  $("sort").textContent = busy ? "Sorting…" : "Sort now";
  for (const b of document.querySelectorAll("#scope-seg button, .stepper button")) b.disabled = busy;
  $("limit").disabled = busy;

  const progress = $("progress");
  progress.hidden = !busy;
  if (busy) {
    const known = Boolean(status.total);
    progress.classList.toggle("indeterminate", !known);
    $("progress-fill").style.width = known ? `${Math.round((status.current / status.total) * 100)}%` : "";
    $("progress-label").textContent = status.message || "Working…";
    $("progress-count").textContent = known ? `${status.current} / ${status.total}` : "";
    showStatus("");
    return;
  }

  if (!status) { showStatus(""); return; }
  const action = status.needsSettings
    ? Object.assign(el("button", { className: "btn", textContent: "Add AI key" }), { onclick: () => chrome.runtime.openOptionsPage() })
    : null;
  showStatus(status.message, status.tone, { when: status.finishedAt ? describeAge(status.finishedAt) : "", action });
}

// ------------------------------------------------------------------- auth

function showSignedOut() {
  $("signed-out").hidden = false;
  $("signed-in").hidden = true;
  const chips = $("preview-chips");
  chips.replaceChildren(
    ...settings.categories.slice(0, 8).map((c) => {
      const dot = el("span", { className: "dot" });
      dot.style.background = c.color;
      return el("li", {}, dot, c.name);
    })
  );
}

function renderAutoWhich() {
  const includeRead = settings.autoSortRead !== false;
  for (const b of document.querySelectorAll("#auto-seg button")) {
    b.setAttribute("aria-pressed", String((b.dataset.read === "true") === includeRead));
    b.disabled = !settings.autoSort;
  }
  $("auto-which").classList.toggle("off", !settings.autoSort);
  $("auto-which-sub").textContent = includeRead
    ? "Includes emails you opened in the last 2 days"
    : "Emails you open before it checks stay unsorted";
}

async function showSignedIn(firstName) {
  $("signed-out").hidden = true;
  $("signed-in").hidden = false;
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  $("greeting").textContent = firstName ? `${hello}, ${firstName}` : hello;

  $("auto-sort").checked = settings.autoSort;
  renderAutoWhich();
  $("auto-sub").textContent = hasAiKey(settings)
    ? "Checks every 15 minutes while Chrome is open"
    : "Add an AI key in Settings to sort senders it hasn't learned yet";

  await renderStats();
  await renderCost();
  const { jobStatus } = await chrome.storage.local.get("jobStatus");
  renderJob(jobStatus);
}

async function trySilentSignIn() {
  try {
    const token = await getGmailService(false);
    await showSignedIn(await fetchUserProfile(token));
  } catch {
    showSignedOut();
  }
}

// ------------------------------------------------------------------ wire-up

document.addEventListener("DOMContentLoaded", async () => {
  settings = await getSettings();

  const { scope: savedScope, limit } = await getJobOptions();
  setScope(savedScope);
  $("limit").value = limit;
  $("limit").max = MAX_LIMIT;

  $("settings").onclick = () => chrome.runtime.openOptionsPage();
  $("ai-cost").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("options.html#usage") });

  for (const b of document.querySelectorAll("#scope-seg button")) {
    b.onclick = () => { setScope(b.dataset.scope); saveJobOptions({ scope, limit: $("limit").value }); };
  }
  const step = (delta) => {
    $("limit").value = normalizeLimit(Number($("limit").value) + delta);
    saveJobOptions({ scope, limit: $("limit").value });
  };
  $("limit-down").onclick = () => step(-50);
  $("limit-up").onclick = () => step(50);
  $("limit").onchange = () => step(0);

  $("sign-in").onclick = async () => {
    try {
      const token = await getGmailService(true);
      await showSignedIn(await fetchUserProfile(token));
    } catch (error) {
      $("sign-in").textContent = "Sign-in didn't finish. Try again";
      console.error(error);
    }
  };

  $("sign-out").onclick = async () => {
    await clearToken();
    showSignedOut();
  };

  $("sort").onclick = async () => {
    const limitValue = normalizeLimit($("limit").value);
    $("limit").value = limitValue;
    await saveJobOptions({ scope, limit: limitValue });
    renderJob({ running: true, message: "Starting…" });
    chrome.runtime.sendMessage({ type: "START_SORT", scope, limit: limitValue });
  };

  $("auto-sort").onchange = async (e) => {
    await saveSettings({ autoSort: e.target.checked });
    settings.autoSort = e.target.checked;
    renderAutoWhich();
  };

  for (const b of document.querySelectorAll("#auto-seg button")) {
    b.onclick = async () => {
      settings.autoSortRead = b.dataset.read === "true";
      renderAutoWhich();
      await saveSettings({ autoSortRead: settings.autoSortRead });
    };
  }

  $("learn").onclick = () => {
    $("learn").textContent = "Learning…";
    $("learn").disabled = true;
    chrome.runtime.sendMessage({ type: "LEARN_FIXES" }, (response) => {
      $("learn").disabled = false;
      $("learn").textContent = "Learn from my fixes";
      if (response?.error) showStatus(`Couldn't check your fixes: ${response.error}`, "error");
      else showStatus(response?.learned ? `Learned from ${response.learned} email${response.learned === 1 ? "" : "s"} you re-filed` : "No new fixes to learn from", "ok");
    });
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.jobStatus) renderJob(changes.jobStatus.newValue);
    if (changes.stats && settings) renderStats();
    if (changes.usageLog && settings) renderCost();
  });

  await trySilentSignIn();
});
