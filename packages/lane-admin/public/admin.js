const app = document.getElementById("app");

async function api(path, options = {}) {
  const res = await fetch(`/v1/admin${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || res.statusText;
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return body;
}

function esc(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Mirrors packages/lane-admin/src/credential-expiry.ts */
function credentialExpiryWarning(expiresAt) {
  if (!expiresAt) return "none";
  const exp = new Date(expiresAt);
  if (Number.isNaN(exp.getTime())) return "none";
  const now = Date.now();
  if (exp.getTime() <= now) return "expired";
  if (exp.getTime() - now <= 14 * 24 * 60 * 60 * 1000) return "soon";
  return "none";
}

// PUT/PATCH/DELETE /credentials/{client_id}/{name}
function credentialAdminPath(clientId, name) {
  return `/credentials/${encodeURIComponent(clientId)}/${encodeURIComponent(name)}`;
}

function promptForPassword(label) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:9999";
    const box = document.createElement("div");
    box.style.cssText =
      "background:var(--panel,#fff);padding:1rem;border-radius:8px;min-width:280px;box-shadow:0 8px 24px rgba(0,0,0,.2)";
    const title = document.createElement("p");
    title.textContent = label;
    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    input.style.width = "100%";
    const row = document.createElement("div");
    row.className = "row";
    row.style.marginTop = "0.75rem";
    const ok = document.createElement("button");
    ok.textContent = "OK";
    const cancel = document.createElement("button");
    cancel.className = "secondary";
    cancel.textContent = "Cancel";
    const finish = (value) => {
      overlay.remove();
      resolve(value);
    };
    ok.onclick = () => finish(input.value);
    cancel.onclick = () => finish(null);
    row.append(ok, cancel);
    box.append(title, input, row);
    overlay.append(box);
    document.body.append(overlay);
    input.focus();
  });
}

function renderLogin() {
  app.innerHTML = `
    <div class="wrap">
      <h1>Orbita Admin</h1>
      <p class="lead">Sign in with your deployment <code>ORBITA_ADMIN_TOKEN</code>.</p>
      <div class="panel">
        <label for="token">Admin token</label>
        <input id="token" type="password" autocomplete="current-password" placeholder="Paste admin token" />
        <div class="row">
          <button id="login-btn">Sign in</button>
        </div>
        <div id="login-error" class="error hidden"></div>
        <p class="hint">Session cookie lasts 12 hours. LLM keys remain in server <code>.env</code>.</p>
      </div>
    </div>`;

  document.getElementById("login-btn").onclick = async () => {
    const token = document.getElementById("token").value.trim();
    const err = document.getElementById("login-error");
    err.classList.add("hidden");
    try {
      await api("/session", {
        method: "POST",
        body: JSON.stringify({ admin_token: token }),
      });
      await renderDashboard();
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove("hidden");
    }
  };
}

async function renderDeviceApprove(userCode) {
  app.innerHTML = `
    <div class="wrap">
      <h1>Approve device</h1>
      <p class="lead">Confirm admin access for code <span class="mono">${esc(userCode)}</span></p>
      <div id="device-panel" class="panel">Checking session…</div>
    </div>`;

  const panel = document.getElementById("device-panel");
  try {
    const session = await api("/session");
    if (!session.authenticated) {
      panel.innerHTML = `
        <p>Sign in first to approve this device.</p>
        <label for="token">Admin token</label>
        <input id="token" type="password" />
        <button id="login-btn">Sign in</button>
        <div id="login-error" class="error hidden"></div>`;
      document.getElementById("login-btn").onclick = async () => {
        const token = document.getElementById("token").value.trim();
        try {
          await fetch("/v1/admin/session", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ admin_token: token }),
          }).then(async (r) => {
            if (!r.ok) throw new Error("Login failed");
          });
          await approveDevice(userCode, panel);
        } catch (e) {
          const err = document.getElementById("login-error");
          err.textContent = e.message;
          err.classList.remove("hidden");
        }
      };
      return;
    }
    await approveDevice(userCode, panel);
  } catch (e) {
    panel.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

async function approveDevice(userCode, panel) {
  const res = await fetch("/v1/auth/device/approve", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_code: userCode }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || "Approval failed");
  }
  panel.innerHTML = `<p class="flash">Device approved. You can close this tab.</p>`;
}

async function renderDashboard() {
  const session = await api("/session");
  if (!session.authenticated) {
    renderLogin();
    return;
  }

  app.innerHTML = `
    <div class="wrap">
      <div class="topbar">
        <div>
          <h1>Orbita Admin</h1>
          <p class="lead">Manage API keys, credentials, and HTTP tool policy.</p>
        </div>
        <div class="row">
          <span class="badge">single-user</span>
          <button class="secondary" id="logout-btn">Sign out</button>
        </div>
      </div>
      <div id="flash"></div>

      <section class="panel" id="attention-panel" lang="zh-Hant" aria-labelledby="attention-heading">
        <h2 id="attention-heading">需要留意</h2>
        <p class="hint">先看這裡。下面的長表格預設收合。</p>
        <div id="attention-summary">載入中…</div>
      </section>

      <section class="panel">
        <h2>Usage</h2>
        <details>
          <summary>Show table</summary>
          <p class="hint">Deployment-wide counts from Postgres (sessions, messages, trajectory, scheduler).</p>
          <div id="usage-summary">Loading…</div>
        </details>
      </section>

      <section class="panel">
        <h2>Recent sessions</h2>
        <details>
          <summary>Show table</summary>
          <p class="hint">Read-only view across all client IDs. Trajectory replay for debugging.</p>
          <div id="sessions-table">Loading…</div>
          <pre id="session-replay" class="replay hidden"></pre>
        </details>
      </section>

      <section class="panel">
        <h2>Scheduler jobs</h2>
        <details>
          <summary>Show table</summary>
          <p class="hint">Cron / interval jobs across all clients (read-only).</p>
          <div id="scheduler-table">Loading…</div>
        </details>
      </section>

      <section class="panel">
        <h2>Harnesses</h2>
        <details>
          <summary>Show table</summary>
          <div id="harness-help"></div>
          <div id="harness-table">Loading…</div>
        </details>
      </section>

      <div class="panel">
        <h2>HTTP allowed domains</h2>
        <p class="hint">Comma-separated hostnames for <code>http_get</code> / <code>http_post</code>. Empty = allow any HTTPS host.</p>
        <label for="domains">Domains</label>
        <textarea id="domains" placeholder="api.firecrawl.dev, api.example.com"></textarea>
        <div class="row">
          <button id="save-domains">Save domains</button>
          <span id="domains-source" class="hint"></span>
        </div>
      </div>

      <div class="panel">
        <h2>LLM providers</h2>
        <div id="llm-status"></div>
      </div>

      <div class="panel">
        <h2>Create API key</h2>
        <label for="key-label">Label (short name)</label>
        <input id="key-label" placeholder="chatgpt-mcp-desktop" required />
        <label for="key-purpose">Purpose (which platform or use)</label>
        <input id="key-purpose" placeholder="ChatGPT desktop MCP connector" />
        <label for="client-ids">Allowed client IDs (comma-separated)</label>
        <input id="client-ids" value="default-client" />
        <label for="scopes">Scopes (comma-separated)</label>
        <input id="scopes" value="sessions:create, sessions:use" />
        <label for="key-expires">Expires at (optional, ISO UTC ending in Z)</label>
        <input id="key-expires" placeholder="2027-01-01T00:00:00.000Z" />
        <label for="key-rpm">Rate limit per minute (optional)</label>
        <input id="key-rpm" type="number" min="1" placeholder="60" />
        <button id="create-key">Create key</button>
        <div id="new-key" class="flash hidden"></div>
      </div>

      <section class="panel">
        <h2>API keys</h2>
        <details>
          <summary>Show table</summary>
          <div id="keys-table">Loading…</div>
        </details>
      </section>

      <div class="panel">
        <h2>Add credential</h2>
        <label for="cred-client">Client ID</label>
        <input id="cred-client" value="default-client" />
        <label for="cred-name">Name (credential_ref)</label>
        <input id="cred-name" placeholder="firecrawl" />
        <label for="cred-secret">Secret</label>
        <input id="cred-secret" type="password" autocomplete="off" />
        <button id="add-cred">Store credential</button>
      </div>

      <section class="panel">
        <h2>Credentials</h2>
        <details>
          <summary>Show table</summary>
          <div id="creds-table">Loading…</div>
        </details>
      </section>
    </div>`;

  document.getElementById("logout-btn").onclick = async () => {
    await api("/session", { method: "DELETE" });
    renderLogin();
  };

  document.getElementById("save-domains").onclick = async () => {
    const raw = document.getElementById("domains").value;
    const domains = raw
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api("/settings/http-domains", {
        method: "PUT",
        body: JSON.stringify({ domains }),
      });
      flash("HTTP domains updated.");
      await loadSettings();
    } catch (e) {
      flash(e.message, true);
    }
  };

  document.getElementById("create-key").onclick = async () => {
    const label = document.getElementById("key-label").value.trim();
    if (!label) {
      flash("Label is required for new API keys.", true);
      return;
    }
    const purpose = document.getElementById("key-purpose").value.trim();
    const allowed_client_ids = document
      .getElementById("client-ids")
      .value.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const scopes = document
      .getElementById("scopes")
      .value.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const expiresRaw = document.getElementById("key-expires").value.trim();
    const rpmRaw = document.getElementById("key-rpm").value.trim();
    const payload = { allowed_client_ids, scopes, label };
    if (purpose) payload.purpose = purpose;
    if (expiresRaw) {
      if (!expiresRaw.endsWith("Z")) {
        flash("expires_at must be ISO-8601 UTC ending with Z.", true);
        return;
      }
      payload.expires_at = expiresRaw;
    }
    if (rpmRaw) {
      const rpm = Number.parseInt(rpmRaw, 10);
      if (!Number.isFinite(rpm) || rpm < 1) {
        flash("Rate limit must be a positive integer.", true);
        return;
      }
      payload.rate_limit_per_minute = rpm;
    }
    try {
      const res = await api("/api-keys", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const box = document.getElementById("new-key");
      box.classList.remove("hidden");
      box.innerHTML = `<strong>Copy now — shown once:</strong><br><span class="mono">${esc(res.key)}</span>`;
      await loadKeys();
    } catch (e) {
      flash(e.message, true);
    }
  };

  document.getElementById("add-cred").onclick = async () => {
    const client_id = document.getElementById("cred-client").value.trim();
    const name = document.getElementById("cred-name").value.trim();
    const secret = document.getElementById("cred-secret").value;
    try {
      await api("/credentials", {
        method: "POST",
        body: JSON.stringify({ client_id, name, secret, scope: [] }),
      });
      document.getElementById("cred-secret").value = "";
      flash(`Credential "${esc(name)}" stored.`);
      await loadCreds();
    } catch (e) {
      flash(e.message, true);
    }
  };

  await loadAttention();
  await loadUsage();
  await loadSessions();
  await loadScheduler();
  await loadHarnesses();
  await loadSettings();
  await loadKeys();
  await loadCreds();
}

function attentionSeverity(value) {
  if (value === "red" || value === "amber" || value === "info") return value;
  return "info";
}

const ATTENTION_SEVERITY_LABEL = {
  red: "緊急",
  amber: "留意",
  info: "參考",
};

async function loadAttention() {
  const el = document.getElementById("attention-summary");
  if (!el) return;
  try {
    const { insights } = await api("/attention");
    if (!Array.isArray(insights) || insights.length === 0) {
      el.innerHTML = `<p class="attention-ok">一切正常</p>`;
      return;
    }
    const items = insights
      .map((item) => {
        const severity = attentionSeverity(item.severity);
        return `<li class="attention-item attention-${severity}">
          <p class="attention-sev">${ATTENTION_SEVERITY_LABEL[severity]}</p>
          <p class="attention-sentence">${esc(item.sentence || "")}</p>
          <p class="attention-hint">${esc(item.hint || "")}</p>
        </li>`;
      })
      .join("");
    el.innerHTML = `<ul class="attention-list">${items}</ul>`;
  } catch (e) {
    el.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

function flash(message, isError = false) {
  const el = document.getElementById("flash");
  if (!el) return;
  el.className = isError ? "error" : "flash";
  el.textContent = message;
}

async function loadUsage() {
  const el = document.getElementById("usage-summary");
  try {
    const { summary } = await api("/usage/summary");
  const p24 = summary.periods.hours_24;
  const p7 = summary.periods.days_7;
  const all = summary.periods.all;
  const fmt = (n) => Number(n).toLocaleString();
  const clientRows = (summary.top_clients || [])
    .map(
      (c) =>
        `<tr><td class="mono">${esc(c.client_id)}</td><td>${fmt(c.session_count)}</td><td>${fmt(c.message_count)}</td></tr>`,
    )
    .join("");
  const providerRows = (summary.providers || [])
    .map((p) => `<tr><td>${esc(p.provider)}</td><td>${fmt(p.turn_count)}</td></tr>`)
    .join("");
  el.innerHTML = `
    <table>
      <thead>
        <tr><th>Window</th><th>Sessions</th><th>Messages</th><th>Turns</th><th>Tool calls</th><th>Token est.</th><th>Failover</th></tr>
      </thead>
      <tbody>
        <tr><td>24h</td><td>${fmt(p24.sessions_created)}</td><td>${fmt(p24.messages)}</td><td>${fmt(p24.assistant_turns)}</td><td>${fmt(p24.tool_calls)}</td><td>${fmt(p24.token_estimate)}</td><td>${fmt(p24.failover_turns)}</td></tr>
        <tr><td>7d</td><td>${fmt(p7.sessions_created)}</td><td>${fmt(p7.messages)}</td><td>${fmt(p7.assistant_turns)}</td><td>${fmt(p7.tool_calls)}</td><td>${fmt(p7.token_estimate)}</td><td>${fmt(p7.failover_turns)}</td></tr>
        <tr><td>All</td><td>${fmt(all.sessions_created)}</td><td>${fmt(all.messages)}</td><td>${fmt(all.assistant_turns)}</td><td>${fmt(all.tool_calls)}</td><td>${fmt(all.token_estimate)}</td><td>${fmt(all.failover_turns)}</td></tr>
      </tbody>
    </table>
    <p class="hint">Scheduler: ${fmt(summary.scheduler.enabled_jobs)} enabled / ${fmt(summary.scheduler.total_jobs)} total jobs${
      summary.quotas?.unlimited
        ? " · Quotas: unlimited"
        : ` · Quotas: ${summary.quotas?.sessions_per_day ?? 0} sessions/day, ${summary.quotas?.messages_per_day ?? 0} msgs/day per client_id`
    } · Default RPM: ${summary.rate_limit?.default_per_minute ?? "—"}</p>
    <h3>Top clients</h3>
    <table>
      <thead><tr><th>Client ID</th><th>Sessions</th><th>Messages</th></tr></thead>
      <tbody>${clientRows || '<tr><td colspan="3">No sessions yet.</td></tr>'}</tbody>
    </table>
    <h3>Providers (turns)</h3>
    <table>
      <thead><tr><th>Provider</th><th>Turns</th></tr></thead>
      <tbody>${providerRows || '<tr><td colspan="2">No turns yet.</td></tr>'}</tbody>
    </table>`;

    const { keys } = await api("/usage/keys");
    const keyRows = keys
      .map((k) => {
        const u = k.usage_24h || {};
        const limit = k.effective_rate_limit_per_minute;
        const rpm = k.requests_this_minute;
        const hot = rpm >= limit * 0.8 ? " style=\"color:var(--danger)\"" : "";
        return `<tr>
        <td class="mono">${esc(k.key_prefix)}…</td>
        <td class="mono">${esc((k.allowed_client_ids || []).join(", "))}</td>
        <td${hot}>${rpm} / ${limit}</td>
        <td>${fmt(u.sessions || 0)}</td>
        <td>${fmt(u.messages || 0)}</td>
        <td>${fmt(u.turns || 0)}</td>
        <td>${k.revoked_at ? "revoked" : "active"}</td>
      </tr>`;
      })
      .join("");
    el.innerHTML += `
    <h3>API key metering (24h, W17 prep)</h3>
    <p class="hint">Usage attributed by allowed client_id(s). RPM = requests this minute vs effective limit.</p>
    <table>
      <thead><tr><th>Key</th><th>Client IDs</th><th>RPM</th><th>Sessions</th><th>Msgs</th><th>Turns</th><th>Status</th></tr></thead>
      <tbody>${keyRows || '<tr><td colspan="7">No API keys.</td></tr>'}</tbody>
    </table>`;
  } catch (e) {
    el.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

async function loadSessions() {
  const tableEl = document.getElementById("sessions-table");
  try {
    const { sessions } = await api("/sessions?limit=40");
  const rows = sessions
    .map(
      (s) => `<tr>
        <td class="mono">${esc(s.id.slice(0, 8))}…</td>
        <td class="mono">${esc(s.client_id)}</td>
        <td>${esc(s.agent_profile_id)}</td>
        <td>${esc(s.status)}</td>
        <td>${s.message_count}</td>
        <td>${esc(s.updated_at)}</td>
        <td><button class="secondary" data-replay="${esc(s.id)}">Replay</button></td>
      </tr>`,
    )
    .join("");
  tableEl.innerHTML = `
    <table>
      <thead><tr><th>Session</th><th>Client</th><th>Profile</th><th>Status</th><th>Msgs</th><th>Updated</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7">No sessions yet.</td></tr>'}</tbody>
    </table>`;
  document.querySelectorAll("[data-replay]").forEach((btn) => {
    btn.onclick = async () => {
      const replayEl = document.getElementById("session-replay");
      replayEl.classList.remove("hidden");
      replayEl.textContent = "Loading trajectory…";
      try {
        const { replay } = await api(`/sessions/${btn.dataset.replay}/trajectory/replay`);
        replayEl.textContent = replay.timeline_text || "No trajectory events.";
      } catch (e) {
        replayEl.textContent = e.message;
      }
    };
  });
  } catch (e) {
    tableEl.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

function harnessEnabledLabel(enabled) {
  return enabled ? "Enabled" : "Paused";
}

function harnessToggleLabel(enabled) {
  return enabled ? "Pause" : "Resume";
}

function harnessHelpHtml() {
  const lines = [
    "Scheduled agent runs (harnesses) that Orbita starts on a cron for each tenant.",
    "Check here when a tenant’s scheduled job should be running but is not, or when you need to stop Orbita from firing a schedule without deleting the harness.",
    "Pausing stops Orbita from starting this scheduled agent run. It does not stop a manual trigger by the tenant and does not change anything outside Orbita.",
  ];
  return lines.map((line) => `<p class="hint">${esc(line)}</p>`).join("");
}

function harnessRowHtml(h) {
  const badge = harnessEnabledLabel(h.enabled);
  const schedule = h.cron ? `${esc(h.cron)} (${esc(h.timezone)})` : "—";
  const nextRun = h.next_run_at ? esc(h.next_run_at) : "—";
  const last = h.latest_run
    ? `${esc(h.latest_run.status)} @ ${esc(h.latest_run.finished_at || h.latest_run.started_at)}`
    : "—";
  const action = harnessToggleLabel(h.enabled);
  return `<tr>
        <td class="mono">${esc(h.name)}</td>
        <td class="mono">${esc(h.client_id)}</td>
        <td><span class="badge">${esc(badge)}</span></td>
        <td>${schedule}</td>
        <td>${nextRun}</td>
        <td>${last}</td>
        <td><button class="secondary" data-harness-toggle="${esc(h.id)}" data-enabled="${h.enabled ? "1" : "0"}">${esc(action)}</button></td>
      </tr>`;
}

function renderHarnessTable(harnesses) {
  const rows = harnesses.map((h) => harnessRowHtml(h)).join("");
  return `
    <table>
      <thead><tr><th>Name</th><th>Client</th><th>Status</th><th>Cron</th><th>Next run</th><th>Last run</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7">No harnesses yet.</td></tr>'}</tbody>
    </table>`;
}

async function loadHarnesses() {
  const helpEl = document.getElementById("harness-help");
  const tableEl = document.getElementById("harness-table");
  if (helpEl) helpEl.innerHTML = harnessHelpHtml();
  try {
    const { harnesses } = await api("/harnesses");
    tableEl.innerHTML = renderHarnessTable(harnesses);
    document.querySelectorAll("[data-harness-toggle]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.harnessToggle;
        const currentlyEnabled = btn.dataset.enabled === "1";
        const nextEnabled = !currentlyEnabled;
        const reason = window.prompt(
          `Reason for ${harnessToggleLabel(currentlyEnabled).toLowerCase()} (required):`,
        );
        if (reason == null) return;
        const trimmed = reason.trim();
        if (!trimmed) {
          flash("A short reason is required.", true);
          return;
        }
        const verb = harnessToggleLabel(currentlyEnabled);
        if (!confirm(`${verb} this harness?`)) return;
        try {
          await api(`/harnesses/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ enabled: nextEnabled, reason: trimmed }),
          });
          flash(`Harness ${verb.toLowerCase()}d.`);
          await loadHarnesses();
        } catch (e) {
          flash(e.message, true);
        }
      };
    });
  } catch (e) {
    tableEl.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

async function loadScheduler() {
  const el = document.getElementById("scheduler-table");
  try {
    const { jobs } = await api("/scheduler/jobs?limit=40");
    const rows = jobs
      .map(
        (j) => `<tr>
        <td class="mono">${esc(j.id.slice(0, 8))}…</td>
        <td class="mono">${esc(j.client_id)}</td>
        <td>${esc(j.task_kind)}</td>
        <td>${esc(j.schedule)}</td>
        <td>${j.enabled ? "on" : "off"}</td>
        <td>${esc(j.last_run_at || "—")}</td>
        <td>${esc(j.next_run_at || "—")}</td>
      </tr>`,
      )
      .join("");
    el.innerHTML = `
    <table>
      <thead><tr><th>Job</th><th>Client</th><th>Task</th><th>Schedule</th><th>Enabled</th><th>Last run</th><th>Next run</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="7">No scheduler jobs.</td></tr>'}</tbody>
    </table>`;
  } catch (e) {
    el.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

async function loadSettings() {
  const s = await api("/settings");
  const domains = s.http_allowed_domains.domains.join(", ");
  document.getElementById("domains").value = domains;
  document.getElementById("domains-source").textContent = `Source: ${s.http_allowed_domains.source}`;
  document.getElementById("llm-status").innerHTML = `
    <p>MiniMax: ${s.llm_keys.configured.minimax ? "configured" : "missing"}</p>
    <p>Anthropic fallback: ${s.llm_keys.configured.anthropic ? "configured" : "missing"}</p>
    <p class="hint">${esc(s.llm_keys.note)}</p>`;
}

function apiKeySuspended(k) {
  return k.state === "suspended" || Boolean(k.suspended_at);
}

function apiKeySuspendToggleLabel(suspended) {
  return suspended ? "Resume" : "Suspend";
}

async function loadKeys() {
  const { keys } = await api("/api-keys");
  const rows = keys
    .map(
      (k) => {
        const labelCell = k.unlabelled
          ? '<span class="hint">unlabelled</span>'
          : esc(k.label);
        const purposeCell = k.purpose ? esc(k.purpose) : "—";
        const expiresCell = k.expires_at ? esc(k.expires_at) : "—";
        const state = k.state || (k.revoked_at ? "revoked" : "active");
        const suspended = apiKeySuspended(k);
        const suspendAction = apiKeySuspendToggleLabel(suspended);
        return `<tr>
        <td>${labelCell}</td>
        <td>${purposeCell}</td>
        <td class="mono">${esc(k.key_prefix)}…</td>
        <td class="mono">${esc(k.allowed_client_ids.join(", "))}</td>
        <td>${esc(k.created_at)}</td>
        <td>${expiresCell}</td>
        <td>${esc(state)}</td>
        <td class="row">
          <button class="secondary" data-edit-key="${esc(k.id)}" data-key-label="${esc(k.label || "")}" data-key-purpose="${esc(k.purpose || "")}">Edit label</button>
          ${k.revoked_at ? "" : `<button class="secondary" data-key-suspend="${esc(k.id)}" data-suspended="${suspended ? "1" : "0"}">${esc(suspendAction)}</button>`}
          ${k.revoked_at ? "" : `<button class="danger" data-revoke="${esc(k.id)}">Revoke</button>`}
        </td>
      </tr>`;
      },
    )
    .join("");
  document.getElementById("keys-table").innerHTML = `
    <table>
      <thead><tr><th>Label</th><th>Purpose</th><th>Prefix</th><th>Client IDs</th><th>Created</th><th>Expires</th><th>State</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8">No keys yet.</td></tr>'}</tbody>
    </table>`;
  document.querySelectorAll("[data-key-suspend]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.keySuspend;
      const currentlySuspended = btn.dataset.suspended === "1";
      const nextSuspended = !currentlySuspended;
      const verb = apiKeySuspendToggleLabel(currentlySuspended);
      if (!confirm(`${verb} this API key?`)) return;
      try {
        await api(`/api-keys/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ suspended: nextSuspended }),
        });
        flash(`API key ${verb.toLowerCase()}ed.`);
        await loadKeys();
      } catch (e) {
        flash(e.message, true);
      }
    };
  });
  document.querySelectorAll("[data-revoke]").forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm("Revoke this API key?")) return;
      await api(`/api-keys/${btn.dataset.revoke}`, { method: "DELETE" });
      await loadKeys();
    };
  });
  document.querySelectorAll("[data-edit-key]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.editKey;
      const label = window.prompt("Label (short name):", btn.dataset.keyLabel || "");
      if (label == null) return;
      const trimmed = label.trim();
      if (!trimmed) {
        flash("Label cannot be empty.", true);
        return;
      }
      const purpose = window.prompt(
        "Purpose (optional):",
        btn.dataset.keyPurpose || "",
      );
      if (purpose == null) return;
      try {
        const body = { label: trimmed };
        const purposeTrim = purpose.trim();
        if (purposeTrim) body.purpose = purposeTrim;
        await api(`/api-keys/${id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        flash("API key label updated.");
        await loadKeys();
      } catch (e) {
        flash(e.message, true);
      }
    };
  });
}

async function loadCreds() {
  const { credentials } = await api("/credentials");
  const rows = credentials
    .map((c) => {
      const warn = credentialExpiryWarning(c.expires_at);
      const badge =
        warn === "expired"
          ? '<span class="badge" style="background:var(--danger);color:#fff">expired</span>'
          : warn === "soon"
            ? '<span class="badge" style="background:#b45309;color:#fff">expires soon</span>'
            : "";
      return `<tr>
        <td class="mono">${esc(c.client_id)}</td>
        <td class="mono">${esc(c.name)}</td>
        <td>${esc(c.created_at)}</td>
        <td>${c.rotated_at ? esc(c.rotated_at) : "—"}</td>
        <td>${c.expires_at ? esc(c.expires_at) : "—"} ${badge}</td>
        <td class="row">
          <button class="secondary" data-cred-replace="${esc(c.client_id)}" data-cred-name="${esc(c.name)}">Replace</button>
          <button class="secondary" data-cred-expiry="${esc(c.client_id)}" data-cred-name="${esc(c.name)}">Set expiry</button>
          <button class="danger" data-cred-delete="${esc(c.client_id)}" data-cred-name="${esc(c.name)}">Delete</button>
        </td>
      </tr>`;
    })
    .join("");
  document.getElementById("creds-table").innerHTML = `
    <table>
      <thead><tr><th>Client</th><th>Name</th><th>Created</th><th>Rotated</th><th>Expires</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6">No credentials.</td></tr>'}</tbody>
    </table>`;

  document.querySelectorAll("[data-cred-replace]").forEach((btn) => {
    btn.onclick = async () => {
      const clientId = btn.dataset.credReplace;
      const name = btn.dataset.credName;
      const secret = await promptForPassword(`New secret for ${name}`);
      if (secret == null) return;
      if (!secret.trim()) {
        flash("Secret cannot be empty.", true);
        return;
      }
      const confirmName = window.prompt(`Type the credential name to confirm rotation:`, "");
      if (confirmName !== name) {
        if (confirmName != null) flash("Name did not match — rotation cancelled.", true);
        return;
      }
      try {
        await api(credentialAdminPath(clientId, name), {
          method: "PUT",
          body: JSON.stringify({ secret }),
        });
        flash(`Credential "${esc(name)}" rotated.`);
        await loadCreds();
      } catch (e) {
        flash(e.message, true);
      }
    };
  });

  document.querySelectorAll("[data-cred-expiry]").forEach((btn) => {
    btn.onclick = async () => {
      const clientId = btn.dataset.credExpiry;
      const name = btn.dataset.credName;
      const raw = window.prompt(
        "Expiry (ISO 8601 datetime, or empty to clear):",
        "",
      );
      if (raw == null) return;
      const expires_at = raw.trim() === "" ? null : raw.trim();
      try {
        await api(credentialAdminPath(clientId, name), {
          method: "PATCH",
          body: JSON.stringify({ expires_at }),
        });
        flash(`Expiry updated for "${esc(name)}".`);
        await loadCreds();
      } catch (e) {
        flash(e.message, true);
      }
    };
  });

  document.querySelectorAll("[data-cred-delete]").forEach((btn) => {
    btn.onclick = async () => {
      const clientId = btn.dataset.credDelete;
      const name = btn.dataset.credName;
      const confirmName = window.prompt(`Type "${name}" to delete this credential:`);
      if (confirmName !== name) {
        if (confirmName != null) flash("Name did not match — delete cancelled.", true);
        return;
      }
      try {
        await api(`${credentialAdminPath(clientId, name)}?confirm=${encodeURIComponent(name)}`, {
          method: "DELETE",
        });
        flash(`Credential "${esc(name)}" deleted.`);
        await loadCreds();
      } catch (e) {
        flash(e.message, true);
      }
    };
  });
}

(async () => {
  const params = new URLSearchParams(window.location.search);
  const userCode = params.get("user_code");
  if (userCode && window.location.pathname.includes("/device")) {
    await renderDeviceApprove(userCode);
    return;
  }
  try {
    const session = await api("/session");
    if (session.authenticated) {
      await renderDashboard();
    } else {
      renderLogin();
    }
  } catch {
    renderLogin();
  }
})();
