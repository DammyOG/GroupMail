// A small stand-in for the chrome.* APIs and for Gmail and the AI
// providers, so background.js can run end to end in Node. All data here is
// made up.

function storageArea() {
  let data = {};
  const pick = (keys) => {
    if (keys == null) return { ...data };
    if (typeof keys === "string") return keys in data ? { [keys]: structuredClone(data[keys]) } : {};
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    return Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in data ? structuredClone(data[k]) : d]));
  };
  const area = {
    get(keys, cb) { const r = pick(keys); if (cb) { cb(r); return; } return Promise.resolve(r); },
    set(items, cb) { data = { ...data, ...structuredClone(items) }; notify(area, items); if (cb) { cb(); return; } return Promise.resolve(); },
    remove(keys, cb) { for (const k of [].concat(keys)) delete data[k]; if (cb) { cb(); return; } return Promise.resolve(); },
    _dump: () => data,
  };
  return area;
}

const changeListeners = [];
function notify(area, items) {
  const name = area === globalThis.chrome.storage.local ? "local" : "sync";
  const changes = Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { newValue: v }]));
  for (const l of changeListeners) l(changes, name);
}

export function installChrome() {
  const listeners = { message: [], alarm: [], installed: [] };
  globalThis.chrome = {
    runtime: {
      lastError: null,
      onInstalled: { addListener: (f) => listeners.installed.push(f) },
      onMessage: { addListener: (f) => listeners.message.push(f) },
      sendMessage: () => {},
      openOptionsPage: () => {},
    },
    alarms: { create: () => {}, onAlarm: { addListener: (f) => listeners.alarm.push(f) } },
    identity: { getAuthToken: (_o, cb) => cb("fake-token"), removeCachedAuthToken: (_o, cb) => cb?.() },
    storage: { local: storageArea(), sync: storageArea(), onChanged: { addListener: (f) => changeListeners.push(f) } },
  };
  return {
    send(message) {
      return new Promise((resolve) => {
        let answered = false;
        for (const l of listeners.message) {
          const async = l(message, {}, (r) => { answered = true; resolve(r); });
          if (!async && !answered) resolve(undefined);
        }
      });
    },
    alarm: (name) => Promise.all(listeners.alarm.map((l) => l({ name }))),
  };
}

// --- Fake Gmail -----------------------------------------------------------

export function installFakeGmail({ messages, labels, aiAnswer }) {
  let nextLabel = 1;
  const state = { messages, labels, aiCalls: [], deletedLabels: [] };
  const json = (body, status = 200) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;

    if (u.host === "api.anthropic.com" || u.host === "api.openai.com") {
      state.aiCalls.push({ host: u.host, body, headers: init.headers });
      const prompt = u.host === "api.anthropic.com" ? body.messages[0].content : body.messages[1].content;
      const lines = prompt.split("\n\n").map((block, i) => `${i + 1}: ${aiAnswer(block)}`).join("\n");
      return u.host === "api.anthropic.com"
        ? json({ content: [{ type: "text", text: lines }], stop_reason: "end_turn", usage: { input_tokens: 500, output_tokens: 40 } })
        : json({ choices: [{ message: { content: lines } }], usage: { prompt_tokens: 500, completion_tokens: 40 } });
    }

    const path = u.pathname.replace("/gmail/v1/users/me/", "");
    if (path === "labels" && method === "GET") return json({ labels: state.labels });
    if (path === "labels" && method === "POST") {
      if (state.labels.some((l) => l.name === body.name)) return json({ error: "exists" }, 409);
      const label = { id: `Label_${nextLabel++}`, name: body.name, type: "user", color: body.color };
      state.labels.push(label);
      return json(label);
    }
    const labelMatch = path.match(/^labels\/(.+)$/);
    if (labelMatch && method === "DELETE") {
      state.deletedLabels.push(state.labels.find((l) => l.id === labelMatch[1])?.name);
      state.labels = state.labels.filter((l) => l.id !== labelMatch[1]);
      return new Response(null, { status: 204 });
    }
    if (labelMatch && method === "GET") {
      return json({ messagesTotal: state.messages.filter((m) => m.labelIds.includes(labelMatch[1])).length });
    }
    if (path === "messages/batchModify") {
      for (const m of state.messages.filter((m) => body.ids.includes(m.id))) {
        m.labelIds = m.labelIds.filter((l) => !(body.removeLabelIds || []).includes(l));
        for (const l of body.addLabelIds || []) if (!m.labelIds.includes(l)) m.labelIds.push(l);
      }
      return new Response(null, { status: 204 });
    }
    if (path === "messages") {
      let list = state.messages;
      const q = u.searchParams.get("q");
      const labelId = u.searchParams.get("labelIds");
      if (q?.includes("is:unread")) list = list.filter((m) => m.labelIds.includes("UNREAD"));
      if (labelId) list = list.filter((m) => m.labelIds.includes(labelId));
      // Pages like Gmail: maxResults per call, nextPageToken while more remain.
      const from = Number(u.searchParams.get("pageToken") || 0);
      const size = Number(u.searchParams.get("maxResults") || 100);
      state.listCalls = (state.listCalls || 0) + 1;
      const page = list.slice(from, from + size).map((m) => ({ id: m.id }));
      return json({ messages: page, ...(from + size < list.length ? { nextPageToken: String(from + size) } : {}) });
    }
    const msgMatch = path.match(/^messages\/([^/]+)$/);
    if (msgMatch) {
      const m = state.messages.find((x) => x.id === msgMatch[1]);
      if (!m) return json({ error: "not found" }, 404);
      return json({ id: m.id, snippet: m.snippet, labelIds: m.labelIds, payload: { headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }] } });
    }
    if (u.host === "people.googleapis.com") return json({ names: [{ givenName: "Test" }] });
    throw new Error(`Unexpected request: ${method} ${url}`);
  };
  return state;
}
