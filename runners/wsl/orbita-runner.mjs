/**
 * One pull tick for executor wsl-home-runner.
 * Heartbeat via MCP memory_put, then ticket_list. Empty list exits 0.
 * Otherwise claim one task, run Codex or Antigravity in an isolated git
 * worktree, push runner/<ticket-id>, open a PR, and complete the ticket.
 * Engine: ORBITA_RUNNER_ENGINE=codex|antigravity (default codex). A ticket
 * data.engine or engine field overrides it. Heartbeat engines.* is a
 * version string, or null when that CLI is not installed.
 * Node 22 stdlib only. The API key is never written to stdout or stderr.
 *
 * defer: exclusive lock file plus a dead-pid steal. upgrade: flock(2) if two ticks overlap often.
 * defer: ticket tools need scopes this key does not have. upgrade: founder adds them; see the guide.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXECUTOR_ID = "wsl-home-runner";
const RUNNER_VERSION = "0.1.1";
const HEARTBEAT_KEY = "runner/wsl-home/heartbeat";
function mcpUrl() {
  return process.env.ORBITA_MCP_URL || "https://api.get-orbita.com/v1/mcp";
}
const CODEX_TIMEOUT_MS = 45 * 60 * 1000;
const ACCEPT_TIMEOUT_MS = 10 * 60 * 1000;
const GIT_TIMEOUT_MS = 3 * 60 * 1000;
const CLONE_TIMEOUT_MS = 10 * 60 * 1000;

const RESUME_STATUSES = new Set(["claimed", "in_progress", "in_review"]);
const STATUS_RANK = { in_review: 0, in_progress: 1, claimed: 2, approved: 3 };
const ACTIONABLE_STATUSES = ["in_review", "in_progress", "claimed", "approved"];
const MAX_LIST_PAGES = 20;
// Keep in sync with packages/lane-portfolio/src/quota-preference.ts (QUOTA_ESTIMATE_MAX_AGE_MS).
const QUOTA_ESTIMATE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/**
 * True when the record matches quotaEstimateState === "short" in lane-portfolio.
 * Never throws.
 */
function quotaBlocksClaim(record, nowMs) {
  if (!record || typeof record !== "object") return false;
  const { quota_remaining, quota_estimated_at, quota_resets_at } = record;
  if (
    quota_remaining === undefined ||
    quota_estimated_at === undefined ||
    quota_resets_at === undefined
  ) {
    return false;
  }
  if (typeof quota_remaining !== "number" || !Number.isInteger(quota_remaining) || quota_remaining < 0) {
    return false;
  }
  const estimatedMs = Date.parse(quota_estimated_at);
  const resetsMs = Date.parse(quota_resets_at);
  if (Number.isNaN(estimatedMs) || Number.isNaN(resetsMs)) {
    return false;
  }
  if (estimatedMs > nowMs) return false;
  if (nowMs - estimatedMs > QUOTA_ESTIMATE_MAX_AGE_MS) return false;
  if (resetsMs <= nowMs) return false;
  return quota_remaining === 0;
}

function redact(text) {
  const key = process.env.ORBITA_API_KEY || "";
  const raw = String(text ?? "");
  if (!key) return raw;
  return raw.split(key).join("[redacted]");
}

function log(line) {
  console.log(redact(line));
}

function logError(line) {
  console.error(redact(line));
}

function runnerHome() {
  return process.env.ORBITA_RUNNER_HOME || path.join(os.homedir(), "orbita-runner");
}

function statePath() {
  return path.join(runnerHome(), "state.json");
}

function loadEnvFile() {
  const file =
    process.env.ORBITA_RUNNER_ENV ||
    path.join(os.homedir(), ".config", "orbita-runner", "env");
  let text;
  try {
    const info = fs.statSync(file);
    const mode = info.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(`${file} must be mode 600`);
    }
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const name = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    if (process.env[name] !== undefined) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[name] = value;
  }
}

function requireConfig() {
  const key = process.env.ORBITA_API_KEY || "";
  const clientId = process.env.ORBITA_CLIENT_ID || "";
  if (!key || !clientId) {
    throw new Error(
      "Set ORBITA_API_KEY and ORBITA_CLIENT_ID in ~/.config/orbita-runner/env",
    );
  }
}

function readLastResult() {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.last_result == null) return null;
    return typeof parsed.last_result === "string"
      ? parsed.last_result
      : JSON.stringify(parsed.last_result);
  } catch {
    return null;
  }
}

function writeState(lastResult) {
  const dir = runnerHome();
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${statePath()}.tmp`;
  fs.writeFileSync(
    tmp,
    `${JSON.stringify({ last_result: lastResult, updated_at: new Date().toISOString() })}\n`,
  );
  fs.renameSync(tmp, statePath());
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function acquireLock() {
  const home = runnerHome();
  fs.mkdirSync(home, { recursive: true });
  const lockPath = path.join(home, "tick.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, String(process.pid));
      const release = () => {
        try {
          fs.closeSync(fd);
        } catch {
          // already closed
        }
        try {
          const current = Number(fs.readFileSync(lockPath, "utf8"));
          if (current === process.pid) fs.unlinkSync(lockPath);
        } catch {
          // lock already gone
        }
      };
      process.on("exit", release);
      return;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      let pid = NaN;
      try {
        pid = Number(fs.readFileSync(lockPath, "utf8").trim());
      } catch {
        pid = NaN;
      }
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) {
        log("tick already running");
        process.exit(0);
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // the other side released it
      }
    }
  }
  throw new Error("could not acquire tick lock");
}

function childEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
  delete env.ORBITA_API_KEY;
  return env;
}

function commandLabel(cmd, args) {
  const base = path.basename(cmd);
  if (base === "codex") return "codex exec";
  if (base === "agy") return "agy -p";
  return [cmd, ...args.slice(0, 4)].join(" ");
}

function run(cmd, args, options = {}) {
  const timeout = options.timeout ?? GIT_TIMEOUT_MS;
  const display = commandLabel(cmd, args);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env ?? childEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const take = (prev, chunk) => (prev.length >= 16_000 ? prev : (prev + chunk).slice(0, 16_000));
    child.stdout.on("data", (chunk) => {
      stdout = take(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = take(stderr, chunk);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeout);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(redact(`${display} failed to start: ${err.message}`)));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const detail = redact((stderr || stdout).trim()).slice(0, 800);
      const why = signal ? `signal ${signal}` : `exit ${code}`;
      reject(new Error(`${display} ${why}${detail ? `: ${detail}` : ""}`));
    });
  });
}

function agyBinary() {
  const candidate = path.join(os.homedir(), ".local", "bin", "agy");
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return candidate;
  } catch {
    return "agy";
  }
}

function readTicketEngine(ticket) {
  if (!ticket || typeof ticket !== "object") return null;
  const data =
    ticket.data && typeof ticket.data === "object" && !Array.isArray(ticket.data)
      ? ticket.data
      : null;
  const candidates = [];
  if (data && Object.prototype.hasOwnProperty.call(data, "engine")) candidates.push(data.engine);
  if (Object.prototype.hasOwnProperty.call(ticket, "engine")) candidates.push(ticket.engine);
  for (const value of candidates) {
    if (value == null) continue;
    if (typeof value !== "string") throw new Error("engine must be codex or antigravity");
    const trimmed = value.trim();
    if (!trimmed) continue;
    return trimmed;
  }
  return null;
}

function selectEngine(ticket, env = process.env) {
  const chosen = readTicketEngine(ticket);
  const raw = (chosen ?? (env.ORBITA_RUNNER_ENGINE || "codex")).trim().toLowerCase();
  if (raw !== "codex" && raw !== "antigravity") {
    throw new Error("engine must be codex or antigravity");
  }
  return raw;
}

function engineInvocation(engine, tree, prompt) {
  if (engine === "antigravity") {
    return { cmd: agyBinary(), args: ["-p", prompt], cwd: tree };
  }
  return {
    cmd: "codex",
    args: ["exec", "--full-auto", "--skip-git-repo-check", "--cd", tree, prompt],
    cwd: tree,
  };
}

async function toolVersion(cmd, args) {
  try {
    const { stdout, stderr } = await run(cmd, args, { timeout: 10_000, env: childEnv() });
    const line = (stdout.trim() || stderr.trim()).split("\n").find((row) => row.trim()) || "";
    const text = redact(line.trim()).slice(0, 120);
    return text || null;
  } catch {
    return null;
  }
}

async function installedEngines() {
  const [codex, antigravity] = await Promise.all([
    toolVersion("codex", ["--version"]),
    toolVersion(agyBinary(), ["--version"]),
  ]);
  return { codex, antigravity };
}

function parseMcpMessage(text) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("empty MCP response");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  }
  const messages = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    messages.push(JSON.parse(data));
  }
  if (messages.length === 0) throw new Error("MCP response was not JSON");
  return messages[messages.length - 1];
}

function toolPayload(message) {
  if (!message || typeof message !== "object") throw new Error("MCP response was not JSON");
  if (message.error) {
    throw new Error(message.error.message || "MCP error");
  }
  const result = message.result;
  if (!result) throw new Error("MCP response missing result");
  const text = Array.isArray(result.content)
    ? result.content.map((part) => (part && part.text) || "").join("\n")
    : "";
  if (result.isError) throw new Error(text || "MCP tool error");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function toolsCall(name, args) {
  const response = await fetch(mcpUrl(), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: {
      authorization: `Bearer ${process.env.ORBITA_API_KEY}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
      "x-orbita-client-id": process.env.ORBITA_CLIENT_ID,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`MCP HTTP ${response.status} calling ${name}`);
  }
  return toolPayload(parseMcpMessage(await response.text()));
}

async function loadSelfExecutor() {
  try {
    const payload = await toolsCall("executor_get", { id: EXECUTOR_ID });
    if (!payload || typeof payload !== "object" || !payload.executor || typeof payload.executor !== "object") {
      log("executor_get returned no executor");
      return null;
    }
    return payload.executor;
  } catch (err) {
    logError(redact(err.message || String(err)).slice(0, 500));
    return null;
  }
}

async function writeHeartbeat(lastResult) {
  const installed = await installedEngines();
  const content = JSON.stringify({
    at: new Date().toISOString(),
    hostname: os.hostname(),
    runner_version: RUNNER_VERSION,
    codex_version: installed.codex ?? "unavailable",
    engines: {
      codex: installed.codex,
      antigravity: installed.antigravity,
    },
    last_result: lastResult,
  });
  await toolsCall("memory_put", { key: HEARTBEAT_KEY, content });
  log("heartbeat ok");
}

function assignedToUs(ticket) {
  if (ticket.owner === EXECUTOR_ID) return true;
  const data = ticket.data;
  if (!data || typeof data !== "object") return false;
  return (
    data.executor === EXECUTOR_ID ||
    data.executor_id === EXECUTOR_ID ||
    data.assignee === EXECUTOR_ID
  );
}

async function findTicket() {
  for (const status of ACTIONABLE_STATUSES) {
    let cursor = "";
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const args = { owner: EXECUTOR_ID, status, limit: 50 };
      if (cursor) args.cursor = cursor;
      const listed = await toolsCall("ticket_list", args);
      const ticket = pickTicket(listed);
      if (ticket) return ticket;
      const next =
        listed && typeof listed.next_cursor === "string" ? listed.next_cursor : "";
      if (!next || next === cursor) break;
      cursor = next;
    }
  }
  return null;
}

function pickTicket(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.tickets)) {
    throw new Error("ticket_list returned no tickets array");
  }
  const eligible = payload.tickets.filter((ticket) => {
    if (!ticket || typeof ticket !== "object") return false;
    if (ticket.kind !== "task") return false;
    if (!assignedToUs(ticket)) return false;
    return Object.prototype.hasOwnProperty.call(STATUS_RANK, ticket.status);
  });
  eligible.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  return eligible[0] ?? null;
}

function safeTicketId(id) {
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("ticket id is not a uuid");
  }
  return id;
}

function normalizeRepo(ticket) {
  const data = ticket.data && typeof ticket.data === "object" ? ticket.data : {};
  const raw = data.repo || data.repo_url || data.github;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  let slug = null;
  const short = trimmed.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (short) slug = `${short[1]}/${short[2]}`;
  const ssh = trimmed.match(/^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (ssh) slug = `${ssh[1]}/${ssh[2]}`;
  const https = trimmed.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (https) slug = `${https[1]}/${https[2]}`;
  if (!slug) return null;
  const base =
    typeof data.base_branch === "string" && data.base_branch.trim()
      ? data.base_branch.trim()
      : "main";
  if (!/^[\w.-]+$/.test(base)) throw new Error("data.base_branch is not a branch name");
  return { slug, url: `https://github.com/${slug}.git`, base };
}

function acceptanceCommands(ticket) {
  const list = Array.isArray(ticket.acceptance_criteria) ? ticket.acceptance_criteria : [];
  return list.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim());
}

function oneLine(text, max) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  return line.slice(0, max);
}

async function refExists(repoDir, ref) {
  try {
    await run("git", ["-C", repoDir, "rev-parse", "--verify", "--quiet", ref], {
      timeout: 15_000,
    });
    return true;
  } catch {
    return false;
  }
}

async function worktreeBranch(tree) {
  if (!fs.existsSync(tree)) return "";
  try {
    const inside = await run("git", ["-C", tree, "rev-parse", "--is-inside-work-tree"], {
      timeout: 15_000,
    });
    if (inside.stdout.trim() !== "true") return "";
    return (await run("git", ["-C", tree, "branch", "--show-current"], { timeout: 15_000 })).stdout.trim();
  } catch {
    return "";
  }
}

async function preserveTree(cache, tree) {
  if (!fs.existsSync(tree)) return;
  const saved = `${tree}.saved-${Date.now()}`;
  fs.renameSync(tree, saved);
  if (fs.existsSync(path.join(cache, ".git"))) {
    await run("git", ["-C", cache, "worktree", "prune"], { timeout: 15_000 }).catch(() => {});
  }
  log(`saved previous worktree to ${saved}`);
}

async function prepareWorktree(repo, ticketId) {
  const root = path.join(runnerHome(), "work");
  const cache = path.join(root, "mirrors", repo.slug.replaceAll("/", "--"));
  const tree = path.join(root, "trees", ticketId);
  const branch = `runner/${ticketId}`;
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  try {
    if (!fs.existsSync(path.join(cache, ".git"))) {
      fs.rmSync(cache, { recursive: true, force: true });
      await run("git", ["clone", repo.url, cache], { timeout: CLONE_TIMEOUT_MS });
    } else {
      await run("git", ["-C", cache, "fetch", "origin", "--prune"], { timeout: GIT_TIMEOUT_MS });
    }
  } catch (err) {
    if ((await worktreeBranch(tree)) === branch) {
      log("keeping local worktree");
      return { tree, branch };
    }
    throw err;
  }
  if ((await worktreeBranch(tree)) === branch) {
    return { tree, branch };
  }
  if (fs.existsSync(tree)) await preserveTree(cache, tree);
  const localBranch = `refs/heads/${branch}`;
  if (await refExists(cache, localBranch)) {
    await run("git", ["-C", cache, "worktree", "add", tree, branch], { timeout: GIT_TIMEOUT_MS });
    return { tree, branch };
  }
  const remoteBranch = `refs/remotes/origin/${branch}`;
  const start = (await refExists(cache, remoteBranch)) ? `origin/${branch}` : `origin/${repo.base}`;
  if (!(await refExists(cache, start.startsWith("origin/") ? `refs/remotes/${start}` : start))) {
    throw new Error(`missing git ref ${start}`);
  }
  await run(
    "git",
    ["-C", cache, "worktree", "add", "-b", branch, tree, start],
    { timeout: GIT_TIMEOUT_MS },
  );
  return { tree, branch };
}

function promptFor(ticket, commands) {
  const description = String(ticket.description || "").slice(0, 100_000);
  const checks = commands.length
    ? commands.map((command) => `- ${command}`).join("\n")
    : "- (none)";
  return [
    `Ticket ${ticket.id}: ${oneLine(ticket.title, 200) || ticket.id}`,
    "",
    "Do the work described below in this repository. Stay on the current git branch.",
    "Do not read environment variables, home-directory secrets, or API keys.",
    "Do not push and do not open a pull request. The runner does that after you finish.",
    "",
    "Description:",
    description || "(no description)",
    "",
    "After you finish, the runner runs these acceptance commands and they must pass:",
    checks,
  ].join("\n");
}

async function commitAndPullRequest(tree, ticket, repo, branch) {
  const branchNow = (await run("git", ["-C", tree, "branch", "--show-current"])).stdout.trim();
  if (branchNow !== branch) throw new Error(`engine left branch ${branchNow || "(detached)"}`);
  const dirty = (await run("git", ["-C", tree, "status", "--porcelain"])).stdout.trim();
  if (dirty) {
    const message = `runner: ${oneLine(ticket.title, 120) || ticket.id}`;
    await run("git", ["-C", tree, "add", "-A"]);
    await run("git", [
      "-C",
      tree,
      "-c",
      "user.name=Orbita WSL Runner",
      "-c",
      "user.email=orbita-runner@localhost",
      "commit",
      "-m",
      message,
    ]);
  }
  const ahead = (
    await run("git", ["-C", tree, "rev-list", "--count", `origin/${repo.base}..HEAD`])
  ).stdout.trim();
  if (ahead === "0") throw new Error("no changes to push");
  await run("git", ["-C", tree, "push", "-u", "origin", `HEAD:${branch}`], {
    timeout: GIT_TIMEOUT_MS,
  });
  const title = `runner: ${oneLine(ticket.title, 120) || ticket.id}`;
  const body = [
    `Ticket: ${ticket.id}`,
    `Executor: ${EXECUTOR_ID}`,
    "",
    oneLine(ticket.title, 300),
    "",
    "Opened by the Orbita WSL home runner.",
  ].join("\n");
  let url = "";
  try {
    const created = await run(
      "gh",
      [
        "pr",
        "create",
        "--repo",
        repo.slug,
        "--base",
        repo.base,
        "--head",
        branch,
        "--title",
        title,
        "--body",
        body,
      ],
      { cwd: tree },
    );
    url = created.stdout
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("http")) || "";
  } catch (err) {
    const viewed = await run(
      "gh",
      ["pr", "view", branch, "--repo", repo.slug, "--json", "url", "--jq", ".url"],
      { cwd: tree },
    );
    url = viewed.stdout.trim();
    if (!url.startsWith("http")) throw err;
  }
  if (!url.startsWith("http")) throw new Error("gh pr create did not return a URL");
  return url;
}

async function finishTicket(ticketId, url, branch, status) {
  let current = status;
  const note = url;
  if (current === "claimed") {
    await toolsCall("ticket_progress", { ticket_id: ticketId, comment: note, note });
    current = "in_progress";
  }
  if (current === "in_progress") {
    await toolsCall("ticket_progress", { ticket_id: ticketId, comment: note, note });
    current = "in_review";
  }
  if (current !== "in_review") {
    throw new Error(`cannot complete ticket from ${current}`);
  }
  await toolsCall("ticket_complete", {
    ticket_id: ticketId,
    comment: url,
    result_refs: { pr_url: url, branch },
  });
}

async function blockTicket(ticketId, message) {
  const text = redact(message).slice(0, 2000);
  await toolsCall("ticket_block", {
    ticket_id: ticketId,
    blocked_on: text.slice(0, 500),
    reason: text,
    comment: text,
  });
}

async function runOne(ticket) {
  const ticketId = safeTicketId(ticket.id);
  const engine = selectEngine(ticket);
  let status = ticket.status;
  if (status === "approved") {
    await toolsCall("ticket_claim", {
      ticket_id: ticketId,
      lease_holder: EXECUTOR_ID,
      lease_seconds: 7200,
      idempotency_key: `wsl-home-runner:${ticketId}`.slice(0, 128),
    });
    status = "claimed";
    log(`claimed ${ticketId}`);
  } else if (RESUME_STATUSES.has(status)) {
    await toolsCall("ticket_extend", {
      ticket_id: ticketId,
      lease_holder: EXECUTOR_ID,
      lease_seconds: 7200,
    });
    log(`resumed ${ticketId} from ${status}`);
  } else {
    throw new Error(`refusing status ${status}`);
  }

  const repo = normalizeRepo(ticket);
  if (!repo) throw new Error("ticket needs data.repo (owner/name or https://github.com/owner/name)");
  const commands = acceptanceCommands(ticket);
  const { tree, branch } = await prepareWorktree(repo, ticketId);
  const invocation = engineInvocation(engine, tree, redact(promptFor(ticket, commands)));
  log(`engine ${engine}`);
  await run(invocation.cmd, invocation.args, {
    cwd: invocation.cwd,
    timeout: CODEX_TIMEOUT_MS,
  });
  for (const command of commands) {
    await run("bash", ["-c", command], { cwd: tree, timeout: ACCEPT_TIMEOUT_MS });
  }
  const url = await commitAndPullRequest(tree, ticket, repo, branch);
  await finishTicket(ticketId, url, branch, status);
  try {
    writeState(`pr:${url}`);
  } catch (err) {
    logError(`state file not updated: ${err.message}`);
  }
  log(`pr ${url}`);
}

async function main() {
  loadEnvFile();
  requireConfig();
  const heartbeatOnly = process.argv.includes("--heartbeat-only");
  if (!heartbeatOnly) acquireLock();
  const lastResult = readLastResult();
  await writeHeartbeat(lastResult);
  if (heartbeatOnly) return;

  const executor = await loadSelfExecutor();
  if (executor && quotaBlocksClaim(executor, Date.now())) {
    writeState("quota_deferred");
    log("quota deferred");
    return;
  }

  let ticketId = null;
  try {
    const ticket = await findTicket();
    if (!ticket) {
      writeState("no_tickets");
      log("no tickets");
      return;
    }
    ticketId = typeof ticket.id === "string" ? ticket.id : null;
    await runOne(ticket);
  } catch (err) {
    const message = redact(err.message || String(err)).slice(0, 2000);
    if (ticketId) {
      try {
        await blockTicket(ticketId, message);
        writeState(`blocked: ${message}`.slice(0, 500));
        logError(message);
        return;
      } catch (blockErr) {
        const both = `${message}; ticket_block failed: ${redact(blockErr.message || String(blockErr))}`;
        writeState(`error: ${both}`.slice(0, 500));
        logError(both.slice(0, 2000));
        process.exitCode = 1;
        return;
      }
    }
    writeState(`error: ${message}`.slice(0, 500));
    logError(message);
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    logError(err && err.message ? err.message : String(err));
    process.exitCode = 1;
  });
}

export { engineInvocation, prepareWorktree, quotaBlocksClaim, selectEngine };
