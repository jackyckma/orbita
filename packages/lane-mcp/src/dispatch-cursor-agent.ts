import { resolveCredentialSecret } from "@orbita/credentials";
import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { getNoteById, schema, upsertNote } from "@orbita/memory";
import { OrbitaError } from "@orbita/platform";
import {
  charterForRegistryProject,
  loadPortfolioRegistry,
  preferExecutors,
  quotaEstimateState,
  type ExecutorRecord,
  type PortfolioProject,
  type ProjectCharter,
  type ProjectCharterStore,
} from "@orbita/portfolio";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  createInMemoryDispatchRateLimitStore,
  DISPATCH_MIN_INTERVAL_SECONDS,
  dispatchDailyCapFromEnv,
  utcDayId,
  type DispatchRateLimitStore,
} from "./dispatch-rate-limit.js";

const { notes } = schema;

/** Vault credential name. The secret is a Cursor API key string, never returned. */
export const CURSOR_API_CREDENTIAL = "cursor_api";

export const CURSOR_AGENTS_API = "https://api.cursor.com/v1/agents";

/**
 * Appended to every dispatch prompt. Callers cannot remove it.
 * The model is chosen here; this tool never selects Claude Opus.
 */
export const DISPATCH_GUARDRAIL_FOOTER =
  "Do not change auth, credentials, payment/money, production config, or destructive SQL; if the task requires it, stop and explain in the PR description. One focused change; open a PR; never merge.";

/** personal-jacky model-ladder note. Missing note is skipped. */
export const MODEL_LADDER_NOTE_ID = "ec84ee43-8985-4881-92bd-18df7eac721b";
export const MODEL_LADDER_CLIENT_ID = "personal-jacky";

const TASK_MAX_CHARS = 4000;
const REASON_MAX_CHARS = 500;

export const DISPATCH_CURSOR_AGENT_DESCRIPTION =
  "Dispatch a Cursor Cloud Agent on an allow-listed jackyckma portfolio repo. Orbita chooses the model (scoped uses composer-2.5; research and debug use grok-4.7). The caller cannot pick a model. Appends a fixed guardrail footer, opens a pull request, and never merges. A fresh hub quota estimate of 0 remaining for cursor-cloud-agents defers the push instead of calling Cursor; a missing or stale estimate does not. Requires vault credential cursor_api. repo is a portfolio slug such as mynote.";

export const DISPATCH_STATUS_DESCRIPTION =
  "Read Cursor dispatch status. Pass agent_id for that agent's run status and pull request link. Omit agent_id to list this client's dispatches from today (UTC) recorded in audit notes. Never returns secrets.";

export type DispatchKind = "scoped" | "research" | "debug";

export type DispatchModelSelection = {
  id: string;
  params: Array<{ id: string; value: string }>;
};

/** Orbita picks the model. There is no caller override and no Claude Opus path. */
export function modelForDispatchKind(kind: DispatchKind): DispatchModelSelection {
  if (kind === "scoped") {
    return {
      id: "composer-2.5",
      params: [{ id: "fast", value: "false" }],
    };
  }
  return {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "false" },
    ],
  };
}

export function dispatchPrompt(task: string): string {
  return `${task.trim()}\n\n${DISPATCH_GUARDRAIL_FOOTER}`;
}

export type ResolvedDispatchRepo = {
  slug: string;
  github: string;
  url: string;
  defaultBranch: string;
};

export type ResolveDispatchRepoResult =
  | { ok: true; repo: ResolvedDispatchRepo }
  | { ok: false; kind: "unknown" | "paused" | "not_allowed"; message: string };

export function resolveDispatchRepo(
  repoInput: string,
  projects: PortfolioProject[],
  charters: ProjectCharter[],
): ResolveDispatchRepoResult {
  const slug = repoInput.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return {
      ok: false,
      kind: "unknown",
      message: `Unknown repo slug "${repoInput.trim()}". Dispatch only allows portfolio project slugs under jackyckma.`,
    };
  }

  let project = projects.find((row) => row.slug.toLowerCase() === slug);
  if (!project) {
    const charter = charters.find((row) => row.slug.toLowerCase() === slug);
    if (charter) {
      const repos = new Set(charter.repos.map((repo) => repo.toLowerCase()));
      const matches = projects.filter((row) => repos.has(row.github.toLowerCase()));
      if (matches.length === 1) project = matches[0];
    }
  }
  if (!project || !project.github.includes("/")) {
    return {
      ok: false,
      kind: "unknown",
      message: `Unknown repo slug "${slug}". Dispatch only allows portfolio project slugs under jackyckma.`,
    };
  }
  if (!project.github.toLowerCase().startsWith("jackyckma/")) {
    return {
      ok: false,
      kind: "not_allowed",
      message: `Repo ${project.slug} is not under jackyckma. Dispatch refused.`,
    };
  }

  const charter = charterForRegistryProject(project, charters);
  if (!charter) {
    return {
      ok: false,
      kind: "not_allowed",
      message: `Project ${project.slug} has no charter for this client. Dispatch refused.`,
    };
  }
  if (charter.status === "paused") {
    return {
      ok: false,
      kind: "paused",
      message: `Project ${project.slug} is paused. Dispatch is refused until its charter status is active.`,
    };
  }

  const branch = project.github_default_branch.trim() || "main";
  return {
    ok: true,
    repo: {
      slug: project.slug,
      github: project.github,
      url: `https://github.com/${project.github}`,
      defaultBranch: branch,
    },
  };
}

export type DispatchNoteSnapshot = {
  id: string;
  title: string | null;
  body: string;
  frontmatter: Record<string, unknown>;
};

export type DispatchAudit = {
  id: string;
  frontmatter: Record<string, unknown>;
  updatedAt: string;
};

export type WriteDispatchNote = (
  db: MemoryDb,
  clientId: string,
  input: {
    id?: string;
    title?: string | null;
    body: string;
    frontmatter: Record<string, unknown>;
  },
  env: MemoryEnv,
) => Promise<{ id: string }>;

export type DispatchCursorAgentDeps = {
  clientId: string;
  credentialsDb: CredentialsDb;
  secretsKey: string;
  memoryDb: MemoryDb;
  memoryEnv: MemoryEnv;
  charters?: ProjectCharterStore;
  keyLabel?: string | null;
  /** Set on note writes when principals record the caller key. */
  authorApiKeyId?: string;
  cursorFetch?: typeof fetch;
  resolveCredential?: typeof resolveCredentialSecret;
  writeNote?: WriteDispatchNote;
  getNote?: (
    db: MemoryDb,
    clientId: string,
    id: string,
  ) => Promise<DispatchNoteSnapshot | null>;
  listAudits?: (clientId: string) => Promise<DispatchAudit[]>;
  loadProjects?: () => PortfolioProject[];
  rateLimitStore?: DispatchRateLimitStore;
  /** Test seam. Production uses DISPATCH_MIN_INTERVAL_SECONDS (120). */
  rateLimitSeconds?: number;
  dailyCap?: number;
  nowMs?: number;
  loadExecutors?: (clientId: string) => Promise<ExecutorRecord[]>;
};

export type DispatchCursorAgentInput = {
  repo?: unknown;
  task?: unknown;
  kind?: unknown;
  pr_url?: unknown;
  reason?: unknown;
};

type DispatchFailure = {
  ok: false;
  kind: "invalid_input" | "rejected" | "rate_limited" | "credential_missing" | "cursor_failed";
  message: string;
  credential_name?: string;
  retry_after_seconds?: number;
  note_id?: string;
};

export type DispatchCursorAgentResult =
  | {
      ok: true;
      outcome: "dispatched";
      agent_id: string;
      run_id: string;
      agent_url: string;
      model: string;
      kind: DispatchKind;
      repo: string;
      note_id: string;
    }
  | {
      ok: true;
      outcome: "daily_cap_reached";
      daily_cap: number;
      dispatches_today: number;
      note_id: string;
      repo: string;
    }
  | {
      ok: true;
      outcome: "quota_deferred";
      repo: string;
      quota_resets_at: string;
      suggested_executor?: string;
    }
  | DispatchFailure;

export type DispatchStatusResult =
  | {
      ok: true;
      dispatches: Array<{
        note_id: string;
        project: string | null;
        kind: string | null;
        model: string | null;
        agent_id: string | null;
        run_id: string | null;
        agent_url: string | null;
        status: string | null;
        dispatched_at: string;
        caller_key_label: string | null;
        reason: string | null;
      }>;
    }
  | {
      ok: true;
      agent_id: string;
      agent_status: string | null;
      agent_url: string | null;
      run_id: string | null;
      run_status: string | null;
      pr_url: string | null;
    }
  | DispatchFailure;

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function redact(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function createAgentRequestBody(input: {
  task: string;
  kind: DispatchKind;
  repo: ResolvedDispatchRepo;
  prUrl?: string;
}): Record<string, unknown> {
  const model = modelForDispatchKind(input.kind);
  const repo: Record<string, string> = { url: input.repo.url };
  if (input.prUrl) repo.prUrl = input.prUrl;
  else repo.startingRef = input.repo.defaultBranch;
  return {
    prompt: { text: dispatchPrompt(input.task) },
    model: { id: model.id, params: model.params },
    repos: [repo],
    autoCreatePR: true,
    ...(input.prUrl ? { workOnCurrentBranch: true } : {}),
  };
}

function parseKind(value: unknown): DispatchKind | { message: string } {
  if (value === undefined || value === "") return "scoped";
  if (value === "scoped" || value === "research" || value === "debug") return value;
  return { message: "kind must be scoped, research, or debug" };
}

function parsePrUrl(value: unknown): { prUrl?: string } | { message: string } {
  if (value === undefined || value === "") return {};
  if (typeof value !== "string") {
    return { message: "pr_url must be an https GitHub pull request URL" };
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { message: "pr_url must be an https GitHub pull request URL" };
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    !/\/pull\/\d+/.test(url.pathname)
  ) {
    return { message: "pr_url must be an https GitHub pull request URL" };
  }
  return { prUrl: url.toString() };
}

function frontmatterOf(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? {};
}

export async function listDispatchAuditsFromDb(
  memoryDb: MemoryDb,
  clientId: string,
): Promise<DispatchAudit[]> {
  const rows = await memoryDb.db
    .select({
      id: notes.id,
      frontmatter: notes.frontmatter,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .where(
      and(
        eq(notes.clientId, clientId),
        sql`${notes.frontmatter}->>'type' = 'dispatch'`,
        sql`${notes.updatedAt} >= now() - interval '2 days'`,
      ),
    )
    .orderBy(desc(notes.updatedAt))
    .limit(2000);

  const audits: DispatchAudit[] = [];
  for (const row of rows) {
    const frontmatter = frontmatterOf(row.frontmatter);
    if (readString(frontmatter, "type") !== "dispatch") continue;
    audits.push({
      id: row.id,
      frontmatter,
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return audits;
}

function auditTime(audit: DispatchAudit): string {
  return readString(audit.frontmatter, "dispatched_at") ?? audit.updatedAt;
}

function isCountedDispatch(audit: DispatchAudit): boolean {
  return readString(audit.frontmatter, "outcome") === "dispatched";
}

function dispatchesToday(audits: DispatchAudit[], nowMs: number): number {
  const day = utcDayId(nowMs);
  let count = 0;
  for (const audit of audits) {
    if (!isCountedDispatch(audit)) continue;
    const at = Date.parse(auditTime(audit));
    if (Number.isFinite(at) && utcDayId(at) === day) count += 1;
  }
  return count;
}

function lastDispatchedAt(audits: DispatchAudit[]): string | null {
  let latest: string | null = null;
  for (const audit of audits) {
    if (!isCountedDispatch(audit)) continue;
    const at = auditTime(audit);
    if (!latest || at > latest) latest = at;
  }
  return latest;
}

async function cursorJson(
  fetchFn: typeof fetch,
  apiKey: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<
  | { ok: true; json: unknown }
  | { ok: false; message: string }
> {
  let response: Response;
  try {
    response = await fetchFn(`https://api.cursor.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Cursor request failed";
    return { ok: false, message: redact(message, apiKey) };
  }
  const text = await response.text();
  if (!response.ok) {
    const snippet = text.replace(/\s+/g, " ").slice(0, 180);
    return {
      ok: false,
      message: redact(
        `Cursor API HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
        apiKey,
      ),
    };
  }
  try {
    return { ok: true, json: text ? (JSON.parse(text) as unknown) : {} };
  } catch {
    return { ok: false, message: "Cursor API returned non-JSON" };
  }
}

function readCreatedAgent(json: unknown): {
  agentId: string;
  runId: string;
  agentUrl: string;
} | null {
  const root = asRecord(json);
  if (!root) return null;
  const agent = asRecord(root.agent);
  const run = asRecord(root.run);
  const agentId = agent ? readString(agent, "id") : undefined;
  const runId = (run ? readString(run, "id") : undefined) ?? (agent ? readString(agent, "latestRunId") : undefined);
  if (!agentId || !runId) return null;
  const agentUrl =
    (agent ? readString(agent, "url") : undefined) ??
    `https://cursor.com/agents/${agentId}`;
  return { agentId, runId, agentUrl };
}

function prUrlFromRun(json: unknown): string | null {
  const root = asRecord(json);
  const git = root ? asRecord(root.git) : null;
  const branches = git?.branches;
  if (!Array.isArray(branches)) return null;
  for (const branch of branches) {
    const row = asRecord(branch);
    const prUrl = row ? readString(row, "prUrl") : undefined;
    if (prUrl && prUrl.startsWith("https://")) return prUrl;
  }
  return null;
}

function defaultWriteNote(
  authorApiKeyId: string | undefined,
): WriteDispatchNote {
  return async (db, clientId, input, env) => {
    const note = await upsertNote(
      db,
      clientId,
      { ...input, authorApiKeyId },
      env,
    );
    return { id: note.id };
  };
}

export async function executeDispatchCursorAgent(
  deps: DispatchCursorAgentDeps,
  input: DispatchCursorAgentInput,
): Promise<DispatchCursorAgentResult> {
  if (!deps.charters) {
    return {
      ok: false,
      kind: "invalid_input",
      message: "Project charters are unavailable, so dispatch cannot check paused projects.",
    };
  }
  if (typeof input.repo !== "string" || input.repo.trim() === "") {
    return { ok: false, kind: "invalid_input", message: "repo is required" };
  }
  if (typeof input.task !== "string" || input.task.trim() === "") {
    return { ok: false, kind: "invalid_input", message: "task is required" };
  }
  const task = input.task.trim();
  if (task.length > TASK_MAX_CHARS) {
    return {
      ok: false,
      kind: "invalid_input",
      message: `task must be at most ${TASK_MAX_CHARS} characters`,
    };
  }
  const kindParsed = parseKind(input.kind);
  if (typeof kindParsed !== "string") {
    return { ok: false, kind: "invalid_input", message: kindParsed.message };
  }
  const prParsed = parsePrUrl(input.pr_url);
  if ("message" in prParsed) {
    return { ok: false, kind: "invalid_input", message: prParsed.message };
  }
  let reason: string | undefined;
  if (input.reason !== undefined && input.reason !== "") {
    if (typeof input.reason !== "string" || input.reason.trim() === "") {
      return { ok: false, kind: "invalid_input", message: "reason must be a non-empty string" };
    }
    reason = oneLine(input.reason);
    if (reason.length > REASON_MAX_CHARS) {
      return {
        ok: false,
        kind: "invalid_input",
        message: `reason must be at most ${REASON_MAX_CHARS} characters`,
      };
    }
  }

  const projects = (deps.loadProjects ?? (() => loadPortfolioRegistry().projects))();
  const charters = await deps.charters.list(deps.clientId);
  const resolved = resolveDispatchRepo(input.repo, projects, charters);
  if (!resolved.ok) {
    return { ok: false, kind: "rejected", message: resolved.message };
  }
  const repo = resolved.repo;
  const kind = kindParsed;
  const model = modelForDispatchKind(kind);
  const nowMs = deps.nowMs ?? Date.now();

  if (deps.loadExecutors) {
    try {
      const executors = await deps.loadExecutors(deps.clientId);
      const cursorRow = executors.find((row) => row.id === "cursor-cloud-agents");
      if (cursorRow && quotaEstimateState(cursorRow, nowMs) === "short") {
        const candidates = executors.filter(
          (row) =>
            row.status === "active" &&
            row.id !== "cursor-cloud-agents" &&
            (row.capabilities.includes("code") || row.capabilities.includes("docs")),
        );
        const { suggested_id } = preferExecutors({ nowMs, candidates });
        const deferred: Extract<DispatchCursorAgentResult, { outcome: "quota_deferred" }> = {
          ok: true,
          outcome: "quota_deferred",
          repo: repo.slug,
          quota_resets_at: cursorRow.quota_resets_at!,
        };
        if (suggested_id !== null) {
          deferred.suggested_executor = suggested_id;
        }
        return deferred;
      }
    } catch {
      // Missing or broken executor table does not block dispatch.
    }
  }

  const listAudits = deps.listAudits ?? ((clientId) => listDispatchAuditsFromDb(deps.memoryDb, clientId));
  const audits = await listAudits(deps.clientId);
  const rateLimitStore = deps.rateLimitStore ?? createInMemoryDispatchRateLimitStore();
  const limitSeconds = deps.rateLimitSeconds ?? DISPATCH_MIN_INTERVAL_SECONDS;
  const dailyCap = deps.dailyCap ?? dispatchDailyCapFromEnv();
  const writeNote = deps.writeNote ?? defaultWriteNote(deps.authorApiKeyId);
  const dispatchedAt = new Date(nowMs).toISOString();

  const reserve = rateLimitStore.tryReserveDispatch({
    clientId: deps.clientId,
    limitSeconds,
    dailyCap,
    nowMs,
    lastDispatchedAtIso: lastDispatchedAt(audits),
    dispatchesTodayFromAudit: dispatchesToday(audits, nowMs),
  });
  if (!reserve.ok && reserve.kind === "rate_limited") {
    return {
      ok: false,
      kind: "rate_limited",
      retry_after_seconds: reserve.retry_after_seconds,
      message: `Dispatch rate limit: wait ${reserve.retry_after_seconds}s before dispatching another Cursor agent`,
    };
  }
  if (!reserve.ok && reserve.kind === "daily_cap_reached") {
    const note = await writeNote(
      deps.memoryDb,
      deps.clientId,
      {
        title: `Cursor dispatch (${repo.slug})`,
        body: `Skipped dispatch for ${repo.github}: daily cap reached (${reserve.dispatches_today}/${reserve.daily_cap} UTC today).`,
        frontmatter: {
          type: "dispatch",
          project: repo.slug,
          model: model.id,
          kind,
          caller_key_label: deps.keyLabel ?? null,
          reason: reason ?? null,
          outcome: "daily_cap_reached",
          dispatched_at: dispatchedAt,
          daily_cap: reserve.daily_cap,
          dispatches_today: reserve.dispatches_today,
        },
      },
      deps.memoryEnv,
    );
    return {
      ok: true,
      outcome: "daily_cap_reached",
      daily_cap: reserve.daily_cap,
      dispatches_today: reserve.dispatches_today,
      note_id: note.id,
      repo: repo.slug,
    };
  }
  const reservedAtMs = reserve.ok ? reserve.reservedAtMs : nowMs;

  const resolveCredential = deps.resolveCredential ?? resolveCredentialSecret;
  let apiKey: string;
  try {
    apiKey = await resolveCredential(
      deps.credentialsDb,
      deps.secretsKey,
      deps.clientId,
      CURSOR_API_CREDENTIAL,
    );
  } catch (err) {
    rateLimitStore.releaseReservation({ clientId: deps.clientId, reservedAtMs });
    if (err instanceof OrbitaError && err.code === "not_found") {
      return {
        ok: false,
        kind: "credential_missing",
        credential_name: CURSOR_API_CREDENTIAL,
        message: `Credential not found: ${CURSOR_API_CREDENTIAL}. Add it in Admin → Credentials for this client (Name ${CURSOR_API_CREDENTIAL}, Secret = the Cursor API key). Nothing was dispatched.`,
      };
    }
    throw err;
  }
  if (!apiKey.trim()) {
    rateLimitStore.releaseReservation({ clientId: deps.clientId, reservedAtMs });
    return {
      ok: false,
      kind: "credential_missing",
      credential_name: CURSOR_API_CREDENTIAL,
      message: `Credential not found: ${CURSOR_API_CREDENTIAL}. Add it in Admin → Credentials for this client (Name ${CURSOR_API_CREDENTIAL}, Secret = the Cursor API key). Nothing was dispatched.`,
    };
  }

  const fetchFn = deps.cursorFetch ?? fetch;
  const requestBody = createAgentRequestBody({
    task,
    kind,
    repo,
    prUrl: prParsed.prUrl,
  });
  const created = await cursorJson(fetchFn, apiKey, "POST", "/v1/agents", requestBody);
  const createdAgent = created.ok ? readCreatedAgent(created.json) : null;

  if (!created.ok || !createdAgent) {
    rateLimitStore.releaseReservation({ clientId: deps.clientId, reservedAtMs });
    const failure = created.ok
      ? "Cursor API response did not include an agent id and run id"
      : created.message;
    const note = await writeNote(
      deps.memoryDb,
      deps.clientId,
      {
        title: `Cursor dispatch (${repo.slug})`,
        body: `Dispatch to ${repo.github} failed. ${failure}`,
        frontmatter: {
          type: "dispatch",
          project: repo.slug,
          model: model.id,
          kind,
          caller_key_label: deps.keyLabel ?? null,
          reason: reason ?? null,
          outcome: "failed",
          dispatched_at: dispatchedAt,
          failure,
        },
      },
      deps.memoryEnv,
    );
    return {
      ok: false,
      kind: "cursor_failed",
      message: failure,
      note_id: note.id,
    };
  }

  const note = await writeNote(
    deps.memoryDb,
    deps.clientId,
    {
      title: `Cursor dispatch (${repo.slug})`,
      body: [
        `Dispatched ${kind} agent on ${repo.github} with ${model.id}.`,
        reason ? `Reason: ${reason}.` : "",
        `Task: ${task}`,
      ]
        .filter((line) => line.length > 0)
        .join(" "),
      frontmatter: {
        type: "dispatch",
        project: repo.slug,
        agent_id: createdAgent.agentId,
        run_id: createdAgent.runId,
        agent_url: createdAgent.agentUrl,
        model: model.id,
        kind,
        caller_key_label: deps.keyLabel ?? null,
        reason: reason ?? null,
        outcome: "dispatched",
        dispatched_at: dispatchedAt,
        ...(prParsed.prUrl ? { pr_url: prParsed.prUrl } : {}),
      },
    },
    deps.memoryEnv,
  );

  await appendModelLadder(deps, {
    dispatchedAt,
    repo: repo.slug,
    kind,
    model: model.id,
    agentId: createdAgent.agentId,
    reason,
  });

  return {
    ok: true,
    outcome: "dispatched",
    agent_id: createdAgent.agentId,
    run_id: createdAgent.runId,
    agent_url: createdAgent.agentUrl,
    model: model.id,
    kind,
    repo: repo.slug,
    note_id: note.id,
  };
}

async function appendModelLadder(
  deps: DispatchCursorAgentDeps,
  line: {
    dispatchedAt: string;
    repo: string;
    kind: DispatchKind;
    model: string;
    agentId: string;
    reason?: string;
  },
): Promise<void> {
  if (deps.clientId !== MODEL_LADDER_CLIENT_ID) return;
  const getNote =
    deps.getNote ??
    (async (db, clientId, id) => {
      const note = await getNoteById(db, clientId, id);
      if (!note) return null;
      return {
        id: note.id,
        title: note.title,
        body: note.body,
        frontmatter: note.frontmatter,
      };
    });
  const writeNote = deps.writeNote ?? defaultWriteNote(deps.authorApiKeyId);
  try {
    const existing = await getNote(deps.memoryDb, deps.clientId, MODEL_LADDER_NOTE_ID);
    if (!existing) return;
    const text = oneLine(
      `${line.dispatchedAt} dispatch ${line.repo} kind=${line.kind} model=${line.model} agent=${line.agentId}${
        line.reason ? ` reason=${line.reason}` : ""
      }`,
    );
    const body = existing.body.endsWith("\n")
      ? `${existing.body}${text}\n`
      : `${existing.body}\n${text}\n`;
    await writeNote(
      deps.memoryDb,
      deps.clientId,
      {
        id: existing.id,
        title: existing.title,
        body,
        frontmatter: existing.frontmatter,
      },
      deps.memoryEnv,
    );
  } catch {
    // The dispatch note is the audit of record. A missing or unwritable ladder is skipped.
  }
}

function todayDispatchRows(audits: DispatchAudit[], nowMs: number) {
  const day = utcDayId(nowMs);
  return audits
    .filter((audit) => {
      const at = Date.parse(auditTime(audit));
      return Number.isFinite(at) && utcDayId(at) === day;
    })
    .map((audit) => {
      const fm = audit.frontmatter;
      return {
        note_id: audit.id,
        project: readString(fm, "project") ?? null,
        kind: readString(fm, "kind") ?? null,
        model: readString(fm, "model") ?? null,
        agent_id: readString(fm, "agent_id") ?? null,
        run_id: readString(fm, "run_id") ?? null,
        agent_url: readString(fm, "agent_url") ?? null,
        status: readString(fm, "outcome") ?? null,
        dispatched_at: auditTime(audit),
        caller_key_label: readString(fm, "caller_key_label") ?? null,
        reason: readString(fm, "reason") ?? null,
      };
    });
}

export async function executeDispatchStatus(
  deps: DispatchCursorAgentDeps,
  input: { agent_id?: unknown },
): Promise<DispatchStatusResult> {
  const listAudits =
    deps.listAudits ?? ((clientId) => listDispatchAuditsFromDb(deps.memoryDb, clientId));
  const rawId = input.agent_id;
  if (rawId === undefined || rawId === "") {
    const nowMs = deps.nowMs ?? Date.now();
    const audits = await listAudits(deps.clientId);
    return { ok: true, dispatches: todayDispatchRows(audits, nowMs) };
  }
  if (typeof rawId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(rawId.trim())) {
    return { ok: false, kind: "invalid_input", message: "agent_id must be a Cursor agent id" };
  }
  const agentId = rawId.trim();

  const resolveCredential = deps.resolveCredential ?? resolveCredentialSecret;
  let apiKey: string;
  try {
    apiKey = await resolveCredential(
      deps.credentialsDb,
      deps.secretsKey,
      deps.clientId,
      CURSOR_API_CREDENTIAL,
    );
  } catch (err) {
    if (err instanceof OrbitaError && err.code === "not_found") {
      return {
        ok: false,
        kind: "credential_missing",
        credential_name: CURSOR_API_CREDENTIAL,
        message: `Credential not found: ${CURSOR_API_CREDENTIAL}. Add it in Admin → Credentials for this client (Name ${CURSOR_API_CREDENTIAL}).`,
      };
    }
    throw err;
  }

  const fetchFn = deps.cursorFetch ?? fetch;
  const agentRes = await cursorJson(fetchFn, apiKey, "GET", `/v1/agents/${agentId}`);
  if (!agentRes.ok) {
    return { ok: false, kind: "cursor_failed", message: agentRes.message };
  }
  const agent = asRecord(agentRes.json);
  const latestRunId = agent ? readString(agent, "latestRunId") : undefined;
  let runStatus: string | null = null;
  let prUrl: string | null = null;
  let runId: string | null = latestRunId ?? null;
  if (latestRunId && /^[A-Za-z0-9_-]{1,80}$/.test(latestRunId)) {
    const runRes = await cursorJson(
      fetchFn,
      apiKey,
      "GET",
      `/v1/agents/${agentId}/runs/${latestRunId}`,
    );
    if (runRes.ok) {
      const run = asRecord(runRes.json);
      runId = (run ? readString(run, "id") : undefined) ?? latestRunId;
      runStatus = (run ? readString(run, "status") : undefined) ?? null;
      prUrl = prUrlFromRun(runRes.json);
    }
  }

  return {
    ok: true,
    agent_id: agentId,
    agent_status: (agent ? readString(agent, "status") : undefined) ?? null,
    agent_url: (agent ? readString(agent, "url") : undefined) ?? null,
    run_id: runId,
    run_status: runStatus,
    pr_url: prUrl,
  };
}
