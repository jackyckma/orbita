import { shouldSendOnEnter } from "./composer-guard.js";

const app = document.getElementById("app");
let conversations = [];
let activeId = null;
let sending = false;

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (res.status === 204) return null;
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: { message: text } };
  }
  if (!res.ok) {
    const message = body?.error?.message || res.statusText || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return body;
}

function renderMarkdown(source) {
  const escaped = esc(source ?? "");
  const parts = [];
  const fence = /```(?:[^\n`]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = fence.exec(escaped))) {
    parts.push(inlineBlocks(escaped.slice(last, match.index)));
    parts.push(`<pre><code>${match[1]}</code></pre>`);
    last = match.index + match[0].length;
  }
  parts.push(inlineBlocks(escaped.slice(last)));
  return parts.join("");
}

function inlineFormat(text) {
  return text
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function inlineBlocks(text) {
  const lines = text.split("\n");
  const html = [];
  let list = [];
  const flush = () => {
    if (list.length === 0) return;
    html.push(`<ul>${list.map((item) => `<li>${inlineFormat(item)}</li>`).join("")}</ul>`);
    list = [];
  };
  for (const line of lines) {
    const item = line.match(/^\s*[-*]\s+(.*)$/);
    if (item) {
      list.push(item[1]);
      continue;
    }
    flush();
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inlineFormat(heading[2])}</h${level}>`);
      continue;
    }
    if (line.trim() === "") continue;
    html.push(`<p>${inlineFormat(line)}</p>`);
  }
  flush();
  return html.join("");
}

function toolBlock(message) {
  const calls = message.tool_calls || [];
  if (calls.length === 0) return "";
  const items = calls
    .map((call) => `<li>${esc(call.name)}${call.success ? "" : "（失敗）"}</li>`)
    .join("");
  return `<details class="tools"><summary>使用了 ${calls.length} 個工具</summary><ul>${items}</ul></details>`;
}

function metaLine(message) {
  if (message.role !== "assistant") return "";
  const bits = [];
  if (message.failover_occurred) bits.push("已改用備援模型");
  if (message.usage && typeof message.usage.cost_eur_estimate === "number") {
    bits.push(`估計 €${message.usage.cost_eur_estimate}`);
  }
  return bits.length ? `<div class="meta">${esc(bits.join(" · "))}</div>` : "";
}

function renderLogin(message) {
  app.innerHTML = `
    <div class="login">
      <h1>Orbita Chat</h1>
      <p class="lead">用跟管理主控台相同的管理員權杖登入。權杖只會換成 cookie，不會出現在網址。</p>
      <form class="panel" id="login-form">
        <label for="token">管理員權杖</label>
        <input id="token" type="password" autocomplete="current-password" />
        <button type="submit">登入</button>
        ${message ? `<div class="error">${esc(message)}</div>` : ""}
      </form>
    </div>`;
  document.getElementById("login-form").onsubmit = async (event) => {
    event.preventDefault();
    const token = document.getElementById("token").value.trim();
    try {
      await api("/v1/admin/session", {
        method: "POST",
        body: JSON.stringify({ admin_token: token }),
      });
      await boot();
    } catch (error) {
      renderLogin(error.message || "登入失敗");
    }
  };
}

function bubbleHtml(messages) {
  return (messages || [])
    .map(
      (message) => `<article class="bubble ${message.role}">
        <div class="who">${message.role === "user" ? "你" : "Orbita"}</div>
        <div class="body">${renderMarkdown(message.text)}</div>
        ${toolBlock(message)}
        ${metaLine(message)}
      </article>`,
    )
    .join("");
}

function convoHtml() {
  return conversations
    .map(
      (item) => `<li>
        <button type="button" class="pick${item.id === activeId ? " active" : ""}" data-open="${esc(item.id)}">${esc(item.title || "新對話")}</button>
        <button type="button" class="danger" data-del="${esc(item.id)}">刪除</button>
      </li>`,
    )
    .join("");
}

function bindConvoButtons() {
  for (const button of document.querySelectorAll("[data-open]")) {
    button.onclick = () => openConversation(button.getAttribute("data-open"));
  }
  for (const button of document.querySelectorAll("[data-del]")) {
    button.onclick = () => removeConversation(button.getAttribute("data-del"));
  }
}

function syncComposer() {
  const draft = document.getElementById("draft");
  const button = document.querySelector("#composer button[type=submit]");
  const locked = sending || !activeId;
  if (draft) draft.disabled = locked;
  if (button) button.disabled = locked;
}

function ensureShell() {
  if (document.getElementById("draft")) return;
  app.innerHTML = `
    <div class="shell">
      <header class="top">
        <h1>Orbita Chat</h1>
        <button type="button" id="new-btn">新對話</button>
        <button type="button" class="ghost" id="logout-btn">登出</button>
      </header>
      <details class="draw">
        <summary>對話</summary>
        <ul class="convos"></ul>
      </details>
      <main class="thread" id="thread"></main>
      <div id="chat-error" class="error" style="display:none;margin:0 0.75rem"></div>
      <form class="composer" id="composer">
        <label class="hint" for="draft" style="position:absolute;left:-999px">訊息</label>
        <textarea id="draft" rows="2" placeholder="跟 Orbita 說…"></textarea>
        <button type="submit">送出</button>
      </form>
    </div>`;
  document.getElementById("new-btn").onclick = () => startNew();
  document.getElementById("logout-btn").onclick = async () => {
    await api("/v1/admin/session", { method: "DELETE" });
    renderLogin();
  };
  const form = document.getElementById("composer");
  const draft = document.getElementById("draft");
  let imeComposing = false;
  draft.addEventListener("compositionstart", () => {
    imeComposing = true;
  });
  draft.addEventListener("compositionend", () => {
    setTimeout(() => {
      imeComposing = false;
    }, 0);
  });
  draft.addEventListener("keydown", (event) => {
    if (!shouldSendOnEnter(event, imeComposing)) return;
    event.preventDefault();
    form.requestSubmit();
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    const text = draft.value.trim();
    if (!text || !activeId || sending) return;
    const previous = draft.value;
    draft.value = "";
    sending = true;
    syncComposer();
    const thread = document.getElementById("thread");
    thread.insertAdjacentHTML(
      "beforeend",
      bubbleHtml([{ role: "user", text, tool_calls: [] }]),
    );
    thread.scrollTop = thread.scrollHeight;
    try {
      await api(`/v1/chat/conversations/${activeId}/messages`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      sending = false;
      syncComposer();
      await refreshList();
      await openConversation(activeId);
    } catch (error) {
      sending = false;
      draft.value = previous;
      syncComposer();
      await openConversation(activeId, error.message);
    }
  };
}

function renderShell(messages, errorText) {
  ensureShell();
  const current = conversations.find((item) => item.id === activeId);
  const summary = document.querySelector(".draw summary");
  if (summary) summary.textContent = current?.title || "對話";
  const draw = document.querySelector(".draw");
  if (draw) draw.open = Boolean(conversations.length && !activeId);
  const list = document.querySelector(".convos");
  list.innerHTML = convoHtml() || "<li class='hint'>還沒有對話</li>";
  bindConvoButtons();
  const thread = document.getElementById("thread");
  const bubbles = bubbleHtml(messages);
  thread.innerHTML = bubbles || "<p class='empty'>選一個對話，或開始新的。</p>";
  thread.scrollTop = thread.scrollHeight;
  const err = document.getElementById("chat-error");
  err.textContent = errorText || "";
  err.style.display = errorText ? "block" : "none";
  syncComposer();
}

async function refreshList() {
  const body = await api("/v1/chat/conversations");
  conversations = body.conversations || [];
}

async function openConversation(id, errorText) {
  activeId = id;
  const body = await api(`/v1/chat/conversations/${id}`);
  renderShell(body.messages || [], errorText || "");
}

async function startNew() {
  const body = await api("/v1/chat/conversations", { method: "POST" });
  await refreshList();
  await openConversation(body.conversation.id);
}

async function removeConversation(id) {
  if (!confirm("刪除這個對話？")) return;
  await api(`/v1/chat/conversations/${id}`, { method: "DELETE" });
  if (activeId === id) activeId = null;
  await refreshList();
  if (activeId) await openConversation(activeId);
  else renderShell([], "");
}

async function boot() {
  try {
    const session = await api("/v1/admin/session");
    if (!session.authenticated) {
      renderLogin();
      return;
    }
    await refreshList();
    renderShell([], "");
  } catch {
    renderLogin();
  }
}

boot();
