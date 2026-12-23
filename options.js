import { getSettings, saveSettings, resetCategories } from "./src/settings.js";
import { DEFAULT_CATEGORIES, CATEGORY_PALETTE } from "./src/categories.js";
import { OPENAI_MODELS, ANTHROPIC_MODELS } from "./src/aiClient.js";
import { loadModel, loadStats, forgetEverything } from "./src/learning.js";
import { BUILD_ID } from "./src/buildId.js";
import { KNOWN_MODELS, clearUsage, formatCost, loadUsage, modelInfo, summarize } from "./src/usage.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// Typical tokens per email sent to the AI with the batched prompt: the
// email itself plus its share of the category list, and a short answer.
// Measured with eval/llmEval.mjs on real batches.
const TOKENS_IN_PER_EMAIL = 110;
const TOKENS_OUT_PER_EMAIL = 8;

let settings;

// ------------------------------------------------------------------ helpers

let toastTimer;
function toast(text = "Saved") {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 1400);
}

async function save(partial, quiet = false) {
  Object.assign(settings, partial);
  await saveSettings(partial);
  // An old "add your key" message is about the old settings.
  await chrome.storage.local.remove("jobStatus");
  if (!quiet) toast();
}

function confirmDialog(title, body, okLabel = "Continue") {
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = body;
  $("confirm-ok").textContent = okLabel;
  const dialog = $("confirm");
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

function money(x) {
  if (x < 0.01) return "under 1¢";
  if (x < 1) return `${Math.round(x * 100)}¢`;
  return `$${x.toFixed(2)}`;
}

// ---------------------------------------------------------------------- tabs

function showTab(name) {
  const tab = document.querySelector(`.tabs button[data-tab="${name}"]`);
  if (!tab) return;
  for (const t of document.querySelectorAll(".tabs button")) t.setAttribute("aria-selected", String(t === tab));
  for (const p of document.querySelectorAll(".panel")) p.hidden = p.dataset.panel !== name;
  if (name === "learning") renderLearning();
  if (name === "usage") renderUsage();
}

for (const tab of document.querySelectorAll(".tabs button")) {
  tab.onclick = () => showTab(tab.dataset.tab);
}

// ------------------------------------------------------------------------ AI

function currentModels() {
  return settings.provider === "anthropic" ? ANTHROPIC_MODELS : OPENAI_MODELS;
}

function currentModelId() {
  return settings.provider === "anthropic" ? settings.anthropicModel : settings.openaiModel;
}

function costPer1000(model) {
  const [inPrice, outPrice] = model.price;
  return (1000 * (TOKENS_IN_PER_EMAIL * inPrice + TOKENS_OUT_PER_EMAIL * outPrice)) / 1e6;
}

function renderAi() {
  for (const b of document.querySelectorAll("#provider-seg button")) {
    b.setAttribute("aria-pressed", String(b.dataset.provider === settings.provider));
  }

  const models = currentModels();
  const cheapest = Math.min(...models.map(costPer1000));
  $("models").replaceChildren(
    ...models.map((m) => {
      const input = el("input", { type: "radio", name: "model", value: m.id, checked: m.id === currentModelId() });
      const name = el("span", { className: "m-name", textContent: m.name });
      if (costPer1000(m) === cheapest) name.append(el("span", { className: "badge", textContent: "Best value" }));
      const meta = el("span", { className: "m-meta" },
        `$${m.price[0]} in · $${m.price[1]} out`, el("br"),
        el("span", { className: "muted", textContent: `≈ ${money(costPer1000(m))} per 1,000 emails` }));
      const row = el("label", { className: `model${input.checked ? " selected" : ""}` }, input, name, meta);
      input.onchange = () => {
        save(settings.provider === "anthropic" ? { anthropicModel: m.id } : { openaiModel: m.id });
        renderAi();
      };
      return row;
    })
  );

  const isAnthropic = settings.provider === "anthropic";
  $("api-key-label").textContent = isAnthropic ? "Anthropic API key" : "OpenAI API key";
  $("api-key").placeholder = isAnthropic ? "sk-ant-..." : "sk-...";
  $("api-key").value = isAnthropic ? settings.anthropicApiKey : settings.openaiApiKey;
  $("key-hint").textContent = isAnthropic
    ? "Get one at console.anthropic.com → API keys."
    : "Get one at platform.openai.com → API keys.";
  $("workspace-box").hidden = !isAnthropic;
  $("workspace-id").value = settings.anthropicWorkspaceId;
  renderCost();
}

async function renderCost() {
  const model = currentModels().find((m) => m.id === currentModelId()) || currentModels()[0];
  const stats = await loadStats();
  const spent = (stats.aiInputTokens * model.price[0] + stats.aiOutputTokens * model.price[1]) / 1e6;
  const perThousand = money(costPer1000(model));
  $("cost-line").textContent =
    `With ${model.name}, every 1,000 emails that need the AI cost about ${perThousand}. ` +
    `Most of your mail is sorted on your device for free once GroupMail knows your senders. ` +
    (stats.aiInputTokens ? `So far it has used about ${money(spent)} of AI.` : "");
}

$("provider-seg").addEventListener("click", (e) => {
  const provider = e.target.closest("button")?.dataset.provider;
  if (!provider || provider === settings.provider) return;
  save({ provider });
  renderAi();
});

$("api-key").addEventListener("change", (e) => {
  const value = e.target.value.trim();
  save(settings.provider === "anthropic" ? { anthropicApiKey: value } : { openaiApiKey: value });
});

$("toggle-key").onclick = () => {
  const input = $("api-key");
  input.type = input.type === "password" ? "text" : "password";
  $("toggle-key").textContent = input.type === "password" ? "Show" : "Hide";
};

$("workspace-id").addEventListener("change", (e) => save({ anthropicWorkspaceId: e.target.value.trim() }));

// ---------------------------------------------------------------- categories

function nextColor() {
  const used = new Set(settings.categories.map((c) => c.color));
  return CATEGORY_PALETTE.find(([bg]) => !used.has(bg)) || CATEGORY_PALETTE[settings.categories.length % CATEGORY_PALETTE.length];
}

function saveCategories() {
  const cleaned = settings.categories
    .map((c) => ({ ...c, name: c.name.replace(/\//g, "-").trim(), description: c.description.trim() }))
    .filter((c) => c.name);
  return save({ categories: cleaned });
}

function renderCategories() {
  $("cat-list").replaceChildren(
    ...settings.categories.map((cat, index) => {
      const swatch = el("button", { type: "button", className: "swatch", title: "Change colour", ariaLabel: `Change colour of ${cat.name}` });
      swatch.style.background = cat.color;
      swatch.onclick = () => {
        const i = CATEGORY_PALETTE.findIndex(([bg]) => bg === cat.color);
        const [bg, fg] = CATEGORY_PALETTE[(i + 1) % CATEGORY_PALETTE.length];
        cat.color = bg;
        cat.textColor = fg;
        swatch.style.background = bg;
        saveCategories();
      };

      const name = el("input", { type: "text", className: "cat-name", value: cat.name, ariaLabel: "Category name" });
      name.onchange = () => { cat.name = name.value; saveCategories(); };

      const remove = el("button", { type: "button", className: "icon-btn", title: "Remove", ariaLabel: `Remove ${cat.name}`, textContent: "✕" });
      remove.onclick = async () => {
        if (settings.categories.length <= 2) return toast("Keep at least two categories");
        settings.categories.splice(index, 1);
        await saveCategories();
        renderCategories();
      };

      const desc = el("textarea", { value: cat.description, rows: 2, ariaLabel: `What belongs in ${cat.name}` });
      desc.placeholder = "What belongs here, in plain words";
      desc.onchange = () => { cat.description = desc.value; saveCategories(); };

      return el("li", { className: "cat" }, swatch, name, remove, el("span"), desc);
    })
  );
}

$("add-cat").onclick = async () => {
  const [bg, fg] = nextColor();
  settings.categories.push({ name: "New category", color: bg, textColor: fg, description: "" });
  await saveCategories();
  renderCategories();
  const inputs = document.querySelectorAll(".cat-name");
  inputs[inputs.length - 1].select();
};

$("reset-cats").onclick = async () => {
  if (!(await confirmDialog("Reset categories?", `This puts back the ${DEFAULT_CATEGORIES.length} default categories and their descriptions.`, "Reset"))) return;
  await resetCategories();
  settings.categories = structuredClone(DEFAULT_CATEGORIES);
  renderCategories();
  toast("Categories reset");
};

// ------------------------------------------------------------------ learning

async function renderLearning() {
  const [model, stats] = await Promise.all([loadModel(), loadStats()]);
  $("l-senders").textContent = Object.keys(model.addresses).length.toLocaleString();
  $("l-local").textContent = stats.total ? `${Math.round((stats.local / stats.total) * 100)}%` : "—";
  $("l-fixes").textContent = (stats.fixesLearned || 0).toLocaleString();
}

$("learn-now").onclick = () => {
  $("learn-now").disabled = true;
  $("learn-result").textContent = "Checking your GroupMail labels…";
  chrome.runtime.sendMessage({ type: "LEARN_FIXES" }, (response) => {
    $("learn-now").disabled = false;
    $("learn-result").textContent = response?.error
      ? `Couldn't check: ${response.error}`
      : response?.learned ? `Learned from ${response.learned} email${response.learned === 1 ? "" : "s"}.` : "No new fixes found.";
    renderLearning();
  });
};

$("forget").onclick = async () => {
  if (!(await confirmDialog("Forget what GroupMail learned?", "Every sender and fix it has learned on this computer is cleared. More emails will need the AI until it learns again. Gmail isn't changed.", "Forget"))) return;
  await forgetEverything();
  renderLearning();
  toast("Cleared");
};

// ------------------------------------------------------------------ clean up

function renderJob(status) {
  const line = $("job-line");
  if (!status || status.jobType !== "REMOVE") { line.hidden = true; return; }
  line.hidden = false;
  line.textContent = status.running && status.total
    ? `${status.message} (${status.current} of ${status.total})`
    : status.message;
}

$("remove-groupmail").onclick = async () => {
  const ok = await confirmDialog(
    "Remove all GroupMail labels?",
    "Every GroupMail/… label comes off your emails and is deleted. The emails stay where they are. Your own labels aren't touched.",
    "Remove"
  );
  if (ok) chrome.runtime.sendMessage({ type: "REMOVE_GROUPMAIL_LABELS" });
};

$("find-legacy").onclick = () => {
  $("find-legacy").disabled = true;
  $("find-legacy").textContent = "Looking…";
  chrome.runtime.sendMessage({ type: "LIST_LEGACY_LABELS" }, (response) => {
    $("find-legacy").disabled = false;
    $("find-legacy").textContent = "Find old labels";
    const list = $("legacy-list");
    if (response?.error) {
      list.hidden = false;
      list.replaceChildren(el("li", { className: "muted", textContent: `Couldn't read your labels: ${response.error}. Sign in from the popup first.` }));
      return;
    }
    const labels = response?.labels || [];
    list.hidden = false;
    $("legacy-actions").hidden = labels.length === 0;
    if (!labels.length) {
      list.replaceChildren(el("li", { className: "muted", textContent: "No version 1 labels found." }));
      return;
    }
    list.replaceChildren(
      ...labels.map((l) => el("li", {}, el("label", {},
        el("input", { type: "checkbox", value: l.name, checked: true }),
        l.name,
        el("span", { className: "count", textContent: l.count == null ? "" : l.count.toLocaleString() }))))
    );
    $("legacy-note").textContent = `${labels.length} found`;
  });
};

$("remove-legacy").onclick = async () => {
  const names = [...document.querySelectorAll("#legacy-list input:checked")].map((i) => i.value);
  if (!names.length) return toast("Nothing ticked");
  const ok = await confirmDialog(
    `Delete ${names.length} old label${names.length === 1 ? "" : "s"}?`,
    `${names.join(", ")}. The labels come off your emails and are deleted. The emails stay where they are.`,
    "Delete"
  );
  if (ok) chrome.runtime.sendMessage({ type: "REMOVE_LEGACY_LABELS", names });
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.jobStatus) renderJob(changes.jobStatus.newValue);
});

// --------------------------------------------------------------- stale worker

// This page is read fresh from disk; the background worker may still be
// running older code after an update, so saved changes wouldn't apply.
chrome.runtime.sendMessage({ type: "GET_BUILD_ID" }, (response) => {
  const workerBuild = chrome.runtime.lastError ? null : response?.buildId;
  if (workerBuild === BUILD_ID) return;
  const banner = $("stale-worker");
  banner.hidden = false;
  banner.textContent = "GroupMail's background worker is running an older version. Open chrome://extensions and press Reload on GroupMail.";
});

// ---------------------------------------------------------------------- init

settings = await getSettings();
settings.categories = structuredClone(settings.categories);
renderAi();
renderCategories();
const { jobStatus } = await chrome.storage.local.get("jobStatus");
renderJob(jobStatus);

// --------------------------------------------------------------------- usage

// Each model keeps its own colour (by its place in the model list), so a
// filter never repaints the others. Light and dark steps are both checked
// for colour-blind separation against this page's surfaces.
const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const darkQuery = matchMedia("(prefers-color-scheme: dark)");

function modelColor(id) {
  const i = KNOWN_MODELS.findIndex((m) => m.id === id);
  const series = darkQuery.matches ? SERIES_DARK : SERIES_LIGHT;
  return i >= 0 && i < series.length ? series[i] : "#8a93a6";
}
const modelName = (id) => modelInfo(id)?.name || id;
const providerName = (p) => (p === "anthropic" ? "Anthropic" : p === "openai" ? "OpenAI" : p || "");
const RANGE_TEXT = { "7d": "Last 7 days", "30d": "Last 30 days", month: "This month", all: "All time" };
const usageView = { model: "all", range: "30d" };

async function renderUsage() {
  const log = await loadUsage();
  const view = summarize(log, usageView);

  // Model filter: every model ever used, plus the one picked now.
  const select = $("u-model");
  const ids = [...new Set([...view.modelsEverUsed, currentModelId()])];
  const wanted = ["all", ...ids];
  if ([...select.options].map((o) => o.value).join() !== wanted.join()) {
    select.replaceChildren(
      el("option", { value: "all", textContent: "All models" }),
      ...ids.map((id) => el("option", { value: id, textContent: modelName(id) })),
    );
  }
  select.value = usageView.model;
  for (const b of document.querySelectorAll("#u-range button")) {
    b.setAttribute("aria-pressed", String(b.dataset.range === usageView.range));
  }

  const t = view.totals;
  $("u-cost").textContent = formatCost(t.cost);
  $("u-cost-sub").textContent = `${RANGE_TEXT[usageView.range]} · ${usageView.model === "all" ? "All models" : modelName(usageView.model)}`;
  $("u-emails").textContent = t.emails.toLocaleString();
  $("u-requests").textContent = t.requests.toLocaleString();
  $("u-input").textContent = t.input.toLocaleString();
  $("u-output").textContent = t.output.toLocaleString();

  const empty = t.requests === 0;
  $("u-empty").hidden = !empty;
  $("u-table").hidden = empty;
  renderUsageChart(view, empty);

  $("u-legend").replaceChildren(
    ...(view.models.length > 1 ? view.models : []).map((m) =>
      el("li", {}, el("span", { className: "u-dot", style: `background:${modelColor(m.model)}` }), modelName(m.model)),
    ),
  );

  const tbody = $("u-table").querySelector("tbody");
  tbody.replaceChildren(
    ...view.models.map((m) =>
      el(
        "tr",
        {},
        el("td", {}, el("span", { className: "m-cell" },
          el("span", { className: "u-dot", style: `background:${modelColor(m.model)}` }),
          el("span", {}, modelName(m.model), " ", el("span", { className: "m-prov", textContent: providerName(m.provider) })))),
        el("td", { textContent: m.requests.toLocaleString() }),
        el("td", { textContent: m.emails.toLocaleString() }),
        el("td", { textContent: m.input.toLocaleString() }),
        el("td", { textContent: m.output.toLocaleString() }),
        el("td", { textContent: formatCost(m.cost) }),
      ),
    ),
  );
  let foot = $("u-table").querySelector("tfoot");
  if (!foot) $("u-table").append((foot = el("tfoot")));
  foot.replaceChildren(
    ...(view.models.length > 1
      ? [el("tr", {},
          el("td", { textContent: "Total" }),
          el("td", { textContent: t.requests.toLocaleString() }),
          el("td", { textContent: t.emails.toLocaleString() }),
          el("td", { textContent: t.input.toLocaleString() }),
          el("td", { textContent: t.output.toLocaleString() }),
          el("td", { textContent: formatCost(t.cost) }))]
      : []),
  );
}

const SVG = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const shortDay = (day) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function niceMax(x) {
  if (x <= 0) return 0.001;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const s of [1, 2, 2.5, 5, 10]) if (x <= s * p) return s * p;
  return 10 * p;
}

function renderUsageChart(view, empty) {
  const host = $("u-chart");
  const tip = $("u-tip");
  tip.hidden = true;
  const days = view.days;
  const W = Math.max(320, host.clientWidth || 680), H = 180, left = 56, bottom = 22, top = 8;
  const plotW = W - left, plotH = H - top - bottom;
  const max = niceMax(Math.max(0, ...days.map((d) => d.cost)));
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img",
    "aria-label": `Daily AI cost, ${RANGE_TEXT[usageView.range].toLowerCase()}. Exact figures are in the table below.` });

  for (let i = 0; i <= 2; i++) {
    const v = (max * i) / 2;
    const y = top + plotH - (plotH * i) / 2;
    svg.append(svgEl("line", { class: "grid", x1: left, x2: W, y1: y, y2: y }));
    const label = svgEl("text", { class: "axis", x: left - 8, y: y + 4, "text-anchor": "end" });
    label.textContent = i === 0 ? "$0" : formatCost(v);
    svg.append(label);
  }

  const slot = plotW / Math.max(days.length, 1);
  const barW = Math.max(2, Math.min(28, slot - 2));
  const order = view.models.map((m) => m.model).reverse(); // biggest at the bottom
  days.forEach((d, i) => {
    const x = left + i * slot + (slot - barW) / 2;
    let y = top + plotH;
    const parts = order.filter((id) => d.byModel[id] > 0);
    parts.forEach((id, j) => {
      const h = Math.max(1, (d.byModel[id] / max) * plotH);
      y -= h;
      const isTop = j === parts.length - 1;
      const r = isTop ? Math.min(4, barW / 2, h) : 0;
      // Square bottom, rounded top only on the top segment.
      const path = r
        ? `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + barW - r}Q${x + barW},${y} ${x + barW},${y + r}V${y + h}Z`
        : `M${x},${y + h}V${y}H${x + barW}V${y + h}Z`;
      svg.append(svgEl("path", { d: path, class: "seg-fill", fill: modelColor(id) }));
    });

    const hit = svgEl("rect", { class: "hit", x: left + i * slot, y: top, width: slot, height: plotH });
    hit.addEventListener("mouseenter", () => showTip(d, i, slot, left, W));
    hit.addEventListener("mouseleave", () => (tip.hidden = true));
    svg.append(hit);
  });

  const labelIdx = days.length <= 1 ? [0] : [0, Math.floor((days.length - 1) / 2), days.length - 1];
  for (const i of [...new Set(labelIdx)]) {
    if (!days[i]) continue;
    const anchor = i === 0 && days.length > 1 ? "start" : i === days.length - 1 && days.length > 1 ? "end" : "middle";
    const x = anchor === "start" ? left : anchor === "end" ? W : left + i * slot + slot / 2;
    const t = svgEl("text", { class: "axis", x, y: H - 4, "text-anchor": anchor });
    t.textContent = shortDay(days[i].day);
    svg.append(t);
  }

  host.replaceChildren(svg);
  host.style.opacity = empty ? "0.5" : "1";

  function showTip(d, i, slotW, leftPad, width) {
    const rows = view.models.filter((m) => d.byModel[m.model] > 0);
    tip.replaceChildren(
      el("div", { className: "t-day", textContent: shortDay(d.day) }),
      ...(rows.length
        ? rows.map((m) => el("div", { className: "t-row" },
            el("span", { className: "u-dot", style: `background:${modelColor(m.model)}` }),
            el("span", { textContent: modelName(m.model) }),
            el("span", { textContent: formatCost(d.byModel[m.model]) })))
        : [el("div", { className: "t-row" }, el("span", { textContent: "No AI calls" }), el("span", { textContent: "$0.00" }))]),
    );
    tip.hidden = false;
    const box = host.getBoundingClientRect();
    const cx = ((leftPad + i * slotW + slotW / 2) / width) * box.width;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(0, cx - tw / 2), box.width - tw)}px`;
    tip.style.top = `-${tip.offsetHeight + 6}px`;
  }
}

$("u-model").onchange = (e) => {
  usageView.model = e.target.value;
  renderUsage();
};
for (const b of document.querySelectorAll("#u-range button")) {
  b.onclick = () => {
    usageView.range = b.dataset.range;
    renderUsage();
  };
}
$("u-clear").onclick = async () => {
  const ok = await confirmDialog("Clear usage history?", "This removes GroupMail's record of past AI costs on this computer. It doesn't change anything with Anthropic or OpenAI.", "Clear history");
  if (!ok) return;
  await clearUsage();
  renderUsage();
  toast("Cleared");
};
let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!document.querySelector('[data-panel="usage"]').hidden) renderUsage();
  }, 150);
});
darkQuery.addEventListener("change", () => {
  if (!document.querySelector('[data-panel="usage"]').hidden) renderUsage();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.usageLog && !document.querySelector('[data-panel="usage"]').hidden) renderUsage();
});
if (location.hash === "#usage") showTab("usage");
