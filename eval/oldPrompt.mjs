// v1's prompt, reproduced only so llmEval.mjs --old can score it the same
// way as the new pipeline. One request per email, the 50-label list, no
// definitions.

import { OLD_LABELS } from "./oldTaxonomy.mjs";

function prompt(email) {
  const from = email.sender.name ? `${email.sender.name} <${email.sender.address}>` : email.sender.address;
  return `Email:
From: ${from}
Subject: ${email.subject}
Preview: ${email.snippet}

Choose the single most appropriate label from this list:
${OLD_LABELS.join(", ")}

Respond with the label only. Do not explain, and do not invent new labels.`;
}

export async function classifyOldWay(email, settings) {
  const content = prompt(email);
  let text = "";
  let usage = { input: 0, output: 0 };
  if (settings.provider === "anthropic") {
    const headers = { "Content-Type": "application/json", "x-api-key": settings.anthropicApiKey, "anthropic-version": "2023-06-01" };
    if (settings.anthropicWorkspaceId) headers["anthropic-workspace-id"] = settings.anthropicWorkspaceId;
    const body = { model: settings.anthropicModel, max_tokens: 10, messages: [{ role: "user", content }] };
    if (settings.anthropicModel === "claude-haiku-5-5") body.thinking = { type: "disabled" };
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers, body: JSON.stringify(body) });
    const data = await r.json();
    text = data.content?.find((b) => b.type === "text")?.text || "";
    usage = { input: data.usage?.input_tokens || 0, output: data.usage?.output_tokens || 0 };
  } else {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.openaiApiKey}` },
      body: JSON.stringify({ model: settings.openaiModel, max_tokens: 10, messages: [{ role: "user", content }] }),
    });
    const data = await r.json();
    text = data.choices?.[0]?.message?.content || "";
    usage = { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 };
  }
  const label = OLD_LABELS.find((l) => l.toLowerCase() === text.trim().replace(/[."]/g, "").toLowerCase()) || "Updates";
  return { label, usage };
}
