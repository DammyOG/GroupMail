// The AI step. Only emails the local stage isn't sure about get here, and
// they go up in batches: one request sorts up to BATCH_SIZE emails, so the
// category definitions are paid for once per batch instead of once per
// email.
//
// What is sent: sender name and address, subject, Gmail's own ~200
// character preview, and which Gmail tab the email is in. Never the body.
// No chrome.* APIs here, so eval/llmEval.mjs can run the same code in Node.

import { makeCategoryMatcher } from "./categories.js";
import { NonRetryableError, RetryableError, withRetries } from "./retry.js";

export const BATCH_SIZE = 20;

// Models offered in Settings. Prices are USD per million tokens, input /
// output, from each provider's pricing page (checked 2026-12-16).
export const OPENAI_MODELS = [
  { id: "gpt-4o-mini", name: "GPT-4o mini", price: [0.15, 0.6] },
  { id: "gpt-6-luna", name: "GPT-6 Luna", price: [0.1, 0.5], reasoning: true },
  { id: "gpt-4.1-mini", name: "GPT-4.1 mini", price: [0.4, 1.6] },
];

export const ANTHROPIC_MODELS = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", price: [0.1, 0.5], canDisableThinking: true },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", price: [1, 5] },
];

const GMAIL_TAB_NAMES = {
  CATEGORY_PERSONAL: "Primary",
  CATEGORY_UPDATES: "Updates",
  CATEGORY_PROMOTIONS: "Promotions",
  CATEGORY_SOCIAL: "Social",
  CATEGORY_FORUMS: "Forums",
};

export function buildPrompt(emails, categories) {
  const system = [
    "You sort emails into folders for one person. Each email goes in exactly one category.",
    "",
    "Categories:",
    ...categories.map((c) => `- ${c.name}: ${c.description}`),
    "",
    "How to choose:",
    "- Decide by what the email is for the reader, not by the sender's industry. A bank's sale pitch is Promotions; the same bank's statement is Money.",
    "- Anything mainly trying to sell, upsell or win the reader back is Promotions, even from a service they use.",
    "- A real person writing to the reader is Personal, unless it is clearly about work, school or a job.",
    "- Gmail's own tab is a hint, not the answer.",
    "",
    "Reply with one line per email, in order, formatted exactly as `<number>: <category name>`. No other text.",
  ].join("\n");

  const user = emails
    .map((e, i) => {
      const parts = [
        `${i + 1}. From: ${e.sender.name ? `${e.sender.name} <${e.sender.address}>` : e.sender.address}`,
        e.gmailCategory ? `Gmail tab: ${GMAIL_TAB_NAMES[e.gmailCategory] || e.gmailCategory}` : null,
        `Subject: ${e.subject || "(none)"}`,
        e.snippet ? `Preview: ${e.snippet}` : null,
      ];
      return parts.filter(Boolean).join("\n   ");
    })
    .join("\n\n");

  return { system, user };
}

// Returns one category name (or null when the line is missing or names no
// category) per email, in order.
export function parseReply(text, count, categories) {
  const match = makeCategoryMatcher(categories);
  const answers = new Array(count).fill(null);
  for (const line of String(text || "").split("\n")) {
    const m = line.match(/^\s*(\d+)\s*[:.)-]\s*(.+)$/);
    if (!m) continue;
    const index = Number(m[1]) - 1;
    if (index >= 0 && index < count && !answers[index]) answers[index] = match(m[2]);
  }
  return answers;
}

function errorFor(provider, status, body, retryAfter) {
  if (status === 401 || status === 403) {
    return new NonRetryableError(`${provider} rejected the API key. Check it in Settings.`);
  }
  if (status === 400 || status === 404) {
    if (body.includes("anthropic-workspace-id")) {
      return new NonRetryableError(
        "This Anthropic key is identity-linked, so it needs a Workspace ID. Add it in Settings."
      );
    }
    return new NonRetryableError(`${provider} rejected the request: ${body.slice(0, 300)}`);
  }
  if (status === 429) {
    const seconds = parseInt(retryAfter, 10);
    return new RetryableError(`${provider} rate limit hit.`, Number.isFinite(seconds) ? seconds * 1000 : undefined);
  }
  return new RetryableError(`${provider} API error ${status}.`);
}

async function post(provider, url, headers, body) {
  return withRetries(async () => {
    let response;
    try {
      response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    } catch (networkError) {
      throw new RetryableError(`Network error reaching ${provider}: ${networkError.message}`);
    }
    if (response.ok) return response.json();
    throw errorFor(provider, response.status, await response.text(), response.headers.get("retry-after"));
  });
}

// Room for "NN: Orders & Receipts" per email, with headroom.
const maxOutputTokens = (count) => 40 + count * 14;

async function callOpenAI({ system, user }, count, settings) {
  if (!settings.openaiApiKey) throw new NonRetryableError("Add an OpenAI API key in Settings.");
  const modelId = settings.openaiModel || OPENAI_MODELS[0].id;
  const model = OPENAI_MODELS.find((m) => m.id === modelId);

  const body = {
    model: modelId,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_completion_tokens: maxOutputTokens(count),
  };
  // Sorting needs no long reasoning; without this a reasoning model spends
  // its output budget thinking and returns nothing.
  if (model?.reasoning) body.reasoning_effort = "none";

  const data = await post("OpenAI", "https://api.openai.com/v1/chat/completions", {
    "Content-Type": "application/json",
    Authorization: `Bearer ${settings.openaiApiKey}`,
  }, body);

  return {
    text: data.choices?.[0]?.message?.content || "",
    usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 },
  };
}

async function callAnthropic({ system, user }, count, settings) {
  if (!settings.anthropicApiKey) throw new NonRetryableError("Add an Anthropic API key in Settings.");
  const modelId = settings.anthropicModel || ANTHROPIC_MODELS[0].id;
  const model = ANTHROPIC_MODELS.find((m) => m.id === modelId);

  const headers = {
    "Content-Type": "application/json",
    "x-api-key": settings.anthropicApiKey,
    "anthropic-version": "2023-06-01",
    // The extension calls the API straight from the browser (there is no
    // server to proxy through), which Anthropic otherwise blocks.
    "anthropic-dangerous-direct-browser-access": "true",
  };
  // Only identity-linked keys need this; workspace-scoped keys must not send it.
  if (settings.anthropicWorkspaceId) headers["anthropic-workspace-id"] = settings.anthropicWorkspaceId;

  const body = {
    model: modelId,
    max_tokens: maxOutputTokens(count),
    system,
    messages: [{ role: "user", content: user }],
  };
  // Haiku 5.5 thinks by default; a sorting answer doesn't need it, and
  // thinking would eat the small output budget.
  if (model?.canDisableThinking) body.thinking = { type: "disabled" };

  const data = await post("Anthropic", "https://api.anthropic.com/v1/messages", headers, body);
  const usage = { input: data.usage?.input_tokens || 0, output: data.usage?.output_tokens || 0 };
  // A refusal is still billed, so keep its usage; its text is not an answer.
  if (data.stop_reason === "refusal") return { text: "", usage };

  return {
    text: (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n"),
    usage,
  };
}

export function hasAiKey(settings) {
  return settings.provider === "anthropic" ? Boolean(settings.anthropicApiKey) : Boolean(settings.openaiApiKey);
}

// Sorts `emails` (the normalized shape from emailFeatures.toEmail) and
// returns { labels: [category | null, ...], usage }.
export async function classifyWithAi(emails, settings, categories) {
  const labels = [];
  const usage = { input: 0, output: 0, requests: 0 };
  for (let i = 0; i < emails.length; i += BATCH_SIZE) {
    const batch = emails.slice(i, i + BATCH_SIZE);
    const prompt = buildPrompt(batch, categories);
    const call = settings.provider === "anthropic" ? callAnthropic : callOpenAI;
    let result;
    try {
      result = await call(prompt, batch.length, settings);
    } catch (error) {
      // Earlier batches were still billed; keep their usage on the error.
      error.usage = usage;
      throw error;
    }
    const { text, usage: u } = result;
    usage.emails = (usage.emails || 0) + batch.length;
    labels.push(...parseReply(text, batch.length, categories));
    usage.input += u.input;
    usage.output += u.output;
    usage.requests += 1;
  }
  return { labels, usage };
}
