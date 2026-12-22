import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { OrbitaError } from "@orbita/platform";
import {
  PERSONAL_JACKY_CLIENT_ID,
  createInMemoryCharterStore,
  loadPortfolioRegistry,
  personalJackyCharterSeeds,
  seedExecutors,
  seedProjectCharters,
  type ExecutorRecord,
  type ExecutorStore,
  type PortfolioProject,
  type ProjectCharterStore,
} from "@orbita/portfolio";
import { executeHubTool, type HubToolDeps } from "./hub-tools.js";
import {
  CURSOR_AGENTS_API,
  CURSOR_API_CREDENTIAL,
  DISPATCH_GUARDRAIL_FOOTER,
  MODEL_LADDER_NOTE_ID,
  createAgentRequestBody,
  executeDispatchCursorAgent,
  executeDispatchStatus,
  listDispatchAuditsFromDb,
  modelForDispatchKind,
  resolveDispatchRepo,
  type DispatchAudit,
  type DispatchCursorAgentDeps,
} from "./dispatch-cursor-agent.js";
import {
  createInMemoryDispatchRateLimitStore,
  resetInMemoryDispatchRateLimitStateForTests,
} from "./dispatch-rate-limit.js";

const SECRET = "cursor-key-must-not-leak";
const NOW = Date.parse("2026-12-11T03:00:00.000Z");
const AGENT_ID = "bc-11111111-1111-4111-8111-111111111111";
const RUN_ID = "run-11111111-1111-4111-8111-111111111111";
const AGENT_URL = `https://cursor.com/agents/${AGENT_ID}`;

let charters: ProjectCharterStore;

beforeAll(async () => {
  charters = createInMemoryCharterStore();
  await seedProjectCharters(charters, {
    clientId: PERSONAL_JACKY_CLIENT_ID,
    seeds: personalJackyCharterSeeds,
  });
});

afterEach(() => {
  resetInMemoryDispatchRateLimitStateForTests();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createdAgentResponse(): Response {
  return jsonResponse({
    agent: {
      id: AGENT_ID,
      url: AGENT_URL,
      latestRunId: RUN_ID,
      status: "ACTIVE",
    },
    run: { id: RUN_ID, status: "CREATING" },
  });
}

function baseDeps(
  overrides: Partial<DispatchCursorAgentDeps> = {},
): DispatchCursorAgentDeps {
  return {
    clientId: PERSONAL_JACKY_CLIENT_ID,
    credentialsDb: {} as DispatchCursorAgentDeps["credentialsDb"],
    secretsKey: "test-secrets-key",
    memoryDb: {} as DispatchCursorAgentDeps["memoryDb"],
    memoryEnv: {} as DispatchCursorAgentDeps["memoryEnv"],
    charters,
    keyLabel: "gemini",
    rateLimitStore: createInMemoryDispatchRateLimitStore(),
    rateLimitSeconds: 0,
    dailyCap: 8,
    nowMs: NOW,
    listAudits: async () => [],
    getNote: async () => null,
    resolveCredential: async () => SECRET,
    writeNote: vi.fn(async (_db, _clientId, input) => ({
      id: input.id ?? "note-dispatch",
    })),
    cursorFetch: vi.fn(async () => createdAgentResponse()),
    ...overrides,
  };
}

function dispatchedAudit(at: string, outcome = "dispatched"): DispatchAudit {
  return {
    id: `note-${at}`,
    updatedAt: at,
    frontmatter: {
      type: "dispatch",
      project: "mynote",
      outcome,
      dispatched_at: at,
      model: "composer-2.5",
      kind: "scoped",
      agent_id: AGENT_ID,
      caller_key_label: "gemini",
      reason: "fix viewer",
    },
  };
}

function freshQuotaFields(nowMs: number, remaining: number): Pick<
  ExecutorRecord,
  "quota_remaining" | "quota_estimated_at" | "quota_resets_at"
> {
  return {
    quota_remaining: remaining,
    quota_estimated_at: new Date(nowMs).toISOString(),
    quota_resets_at: new Date(nowMs + 86_400_000).toISOString(),
  };
}

function seedWithCursorQuota(
  nowMs: number,
  cursorRemaining: number,
  patchOther?: (row: ExecutorRecord) => ExecutorRecord,
): ExecutorRecord[] {
  return seedExecutors(PERSONAL_JACKY_CLIENT_ID).map((row) => {
    if (row.id === "cursor-cloud-agents") {
      return { ...row, ...freshQuotaFields(nowMs, cursorRemaining) };
    }
    return patchOther ? patchOther(row) : row;
  });
}

function requestBody(deps: DispatchCursorAgentDeps): Record<string, unknown> {
  const fetchFn = deps.cursorFetch as ReturnType<typeof vi.fn>;
  const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("dispatch model and allow-list", () => {
  it("maps kind to a model and never selects Claude Opus", () => {
    expect(modelForDispatchKind("scoped")).toEqual({
      id: "composer-2.5",
      params: [{ id: "fast", value: "false" }],
    });
    expect(modelForDispatchKind("research")).toEqual({
      id: "grok-4.7",
      params: [
        { id: "reasoning_effort", value: "high" },
        { id: "fast", value: "false" },
      ],
    });
    expect(modelForDispatchKind("debug").id).toBe("grok-4.7");
    expect(JSON.stringify(modelForDispatchKind("scoped"))).not.toMatch(/claude|opus/i);
    expect(JSON.stringify(modelForDispatchKind("research"))).not.toMatch(/claude|opus/i);
  });

  it("rejects an unknown slug and a non-jackyckma repo", async () => {
    const projects = loadPortfolioRegistry().projects;
    const rows = await charters.list(PERSONAL_JACKY_CLIENT_ID);
    expect(resolveDispatchRepo("no-such-repo", projects, rows)).toMatchObject({
      ok: false,
      kind: "unknown",
    });
    expect(resolveDispatchRepo("life-assistant", projects, rows).ok).toBe(false);

    const foreign: PortfolioProject = {
      slug: "foreign",
      display_name: "Foreign",
      github: "other/foreign",
      github_default_branch: "main",
      zeabur_project_name: null,
      runtime_report_url: null,
      expected_cadence_hours: 24,
      enabled: true,
    };
    expect(resolveDispatchRepo("foreign", [foreign], []).ok).toBe(false);

    const fetchFn = vi.fn();
    const result = await executeDispatchCursorAgent(baseDeps({ cursorFetch: fetchFn }), {
      repo: "no-such-repo",
      task: "do something",
    });
    expect(result).toMatchObject({ ok: false, kind: "rejected" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects a paused charter even when the registry still lists the repo", async () => {
    const projects = loadPortfolioRegistry().projects;
    const rows = await charters.list(PERSONAL_JACKY_CLIENT_ID);
    const paused = resolveDispatchRepo("powerhouse", projects, rows);
    expect(paused).toMatchObject({ ok: false, kind: "paused" });
    if (!paused.ok) expect(paused.message).toMatch(/paused/i);

    const fetchFn = vi.fn();
    const resolveCredential = vi.fn();
    const result = await executeDispatchCursorAgent(
      baseDeps({ cursorFetch: fetchFn, resolveCredential }),
      { repo: "Powerhouse", task: "ship something" },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/paused/i);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(resolveCredential).not.toHaveBeenCalled();
  });

  it("maps a charter slug onto the registry GitHub URL", async () => {
    const projects = loadPortfolioRegistry().projects;
    const rows = await charters.list(PERSONAL_JACKY_CLIENT_ID);
    expect(resolveDispatchRepo("ai-transformation-io", projects, rows)).toMatchObject({
      ok: true,
      repo: {
        slug: "ai-transformation",
        url: "https://github.com/jackyckma/ai-transformation-io",
      },
    });
    expect(resolveDispatchRepo("mynote", projects, rows)).toMatchObject({
      ok: true,
      repo: { url: "https://github.com/jackyckma/mynote", defaultBranch: "main" },
    });
    expect(resolveDispatchRepo("mynote", projects, []).ok).toBe(false);
  });
});

describe("executeDispatchCursorAgent", () => {
  it("sends the Orbita-chosen model, guardrail footer, and autoCreatePR", async () => {
    const deps = baseDeps();
    const result = await executeDispatchCursorAgent(deps, {
      repo: "mynote",
      task: "修閱讀器的標題",
      reason: "Jacky asked from Gemini",
    });
    expect(result).toMatchObject({
      ok: true,
      outcome: "dispatched",
      agent_id: AGENT_ID,
      run_id: RUN_ID,
      agent_url: AGENT_URL,
      model: "composer-2.5",
      kind: "scoped",
      repo: "mynote",
    });
    const fetchFn = deps.cursorFetch as ReturnType<typeof vi.fn>;
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(CURSOR_AGENTS_API);
    const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`);
    const body = requestBody(deps);
    expect(body.autoCreatePR).toBe(true);
    expect(body.model).toEqual(modelForDispatchKind("scoped"));
    expect(body.repos).toEqual([
      { url: "https://github.com/jackyckma/mynote", startingRef: "main" },
    ]);
    const prompt = (body.prompt as { text: string }).text;
    expect(prompt.endsWith(DISPATCH_GUARDRAIL_FOOTER)).toBe(true);
    expect(prompt).toContain("修閱讀器的標題");
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(JSON.stringify(body)).not.toMatch(/claude|opus/i);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("uses grok-4.7 for research and debug, and works on an existing PR branch", async () => {
    const research = baseDeps();
    await executeDispatchCursorAgent(research, {
      repo: "mynote",
      task: "看登入流程",
      kind: "research",
    });
    expect(requestBody(research).model).toEqual(modelForDispatchKind("research"));

    const debug = baseDeps();
    await executeDispatchCursorAgent(debug, {
      repo: "mynote",
      task: "找出多寄一封信的原因",
      kind: "debug",
      pr_url: "https://github.com/jackyckma/mynote/pull/12",
    });
    const body = requestBody(debug);
    expect(body.model).toEqual(modelForDispatchKind("debug"));
    expect(body.workOnCurrentBranch).toBe(true);
    expect(body.repos).toEqual([
      {
        url: "https://github.com/jackyckma/mynote",
        prUrl: "https://github.com/jackyckma/mynote/pull/12",
      },
    ]);
    expect(createAgentRequestBody({
      task: "x",
      kind: "debug",
      repo: {
        slug: "mynote",
        github: "jackyckma/mynote",
        url: "https://github.com/jackyckma/mynote",
        defaultBranch: "main",
      },
    }).model).toEqual(modelForDispatchKind("debug"));
  });

  it("fails closed when cursor_api is missing and does not write a success note", async () => {
    const writeNote = vi.fn();
    const cursorFetch = vi.fn();
    const result = await executeDispatchCursorAgent(
      baseDeps({
        writeNote,
        cursorFetch,
        resolveCredential: async () => {
          throw new OrbitaError("not_found", `Credential not found: ${CURSOR_API_CREDENTIAL}`, 404);
        },
      }),
      { repo: "mynote", task: "修標題" },
    );
    expect(result).toMatchObject({
      ok: false,
      kind: "credential_missing",
      credential_name: CURSOR_API_CREDENTIAL,
    });
    if (!result.ok) {
      expect(result.message).toContain(CURSOR_API_CREDENTIAL);
      expect(result.message).not.toContain(SECRET);
    }
    expect(writeNote).not.toHaveBeenCalled();
    expect(cursorFetch).not.toHaveBeenCalled();
  });

  it("returns daily_cap_reached without calling Cursor", async () => {
    const cursorFetch = vi.fn();
    const writeNote = vi.fn(
      async (
        _db: unknown,
        _clientId: unknown,
        input: { frontmatter: Record<string, unknown> },
      ) => {
        expect(input.frontmatter.outcome).toBe("daily_cap_reached");
        expect(input.frontmatter.type).toBe("dispatch");
        return { id: "note-cap" };
      },
    );
    const audits = Array.from({ length: 8 }, (_, index) =>
      dispatchedAudit(`2026-12-11T0${index}:00:00.000Z`),
    );
    const result = await executeDispatchCursorAgent(
      baseDeps({
        cursorFetch,
        writeNote,
        listAudits: async () => audits,
        dailyCap: 8,
      }),
      { repo: "mynote", task: "再派一次" },
    );
    expect(result).toMatchObject({
      ok: true,
      outcome: "daily_cap_reached",
      daily_cap: 8,
      dispatches_today: 8,
      note_id: "note-cap",
      repo: "mynote",
    });
    expect(cursorFetch).not.toHaveBeenCalled();
    expect(writeNote).toHaveBeenCalledTimes(1);
  });

  it("does not count cap notes toward the daily cap", async () => {
    const cursorFetch = vi.fn(async () => createdAgentResponse());
    const result = await executeDispatchCursorAgent(
      baseDeps({
        cursorFetch,
        listAudits: async () => [
          dispatchedAudit("2026-12-11T01:00:00.000Z", "daily_cap_reached"),
        ],
        dailyCap: 1,
      }),
      { repo: "mynote", task: "還可以派" },
    );
    expect(result).toMatchObject({ ok: true, outcome: "dispatched" });
    expect(cursorFetch).toHaveBeenCalledTimes(1);
  });

  it("writes an audit note and appends the model ladder when that note exists", async () => {
    const writeNote = vi.fn(
      async (
        _db: unknown,
        _clientId: unknown,
        input: {
          id?: string;
          body: string;
          frontmatter: Record<string, unknown>;
        },
      ) => ({
        id: input.id ?? "note-new",
      }),
    );
    const ladder = {
      id: MODEL_LADDER_NOTE_ID,
      title: "Model ladder",
      body: "earlier line\n",
      frontmatter: { type: "model-ladder", stable: true },
    };
    const result = await executeDispatchCursorAgent(
      baseDeps({
        writeNote,
        getNote: async () => ladder,
      }),
      { repo: "mynote", task: "修標題", reason: "from Gemini" },
    );
    expect(result).toMatchObject({ ok: true, note_id: "note-new" });
    expect(writeNote).toHaveBeenCalledTimes(2);
    const audit = writeNote.mock.calls[0]?.[2] as {
      frontmatter: Record<string, unknown>;
      body: string;
    };
    expect(audit.frontmatter).toMatchObject({
      type: "dispatch",
      project: "mynote",
      agent_id: AGENT_ID,
      run_id: RUN_ID,
      model: "composer-2.5",
      kind: "scoped",
      caller_key_label: "gemini",
      reason: "from Gemini",
      outcome: "dispatched",
    });
    expect(JSON.stringify(audit)).not.toContain(SECRET);
    const appended = writeNote.mock.calls[1]?.[2] as {
      id: string;
      body: string;
      frontmatter: Record<string, unknown>;
    };
    expect(appended.id).toBe(MODEL_LADDER_NOTE_ID);
    expect(appended.frontmatter).toEqual(ladder.frontmatter);
    expect(appended.body).toContain("kind=scoped");
    expect(appended.body).toContain(`model=composer-2.5`);
    expect(appended.body).toContain(`agent=${AGENT_ID}`);
    expect(appended.body.startsWith("earlier line\n")).toBe(true);
  });

  it("skips the model ladder when the note is missing or the client has no stable id", async () => {
    const writeNote = vi.fn(async () => ({ id: "note-only" }));
    const getNote = vi.fn(async () => null);
    await executeDispatchCursorAgent(baseDeps({ writeNote, getNote }), {
      repo: "mynote",
      task: "修標題",
    });
    expect(getNote).toHaveBeenCalledWith(
      expect.anything(),
      PERSONAL_JACKY_CLIENT_ID,
      MODEL_LADDER_NOTE_ID,
    );
    expect(writeNote).toHaveBeenCalledTimes(1);

    const otherCharters = createInMemoryCharterStore();
    await seedProjectCharters(otherCharters, {
      clientId: "other-client",
      seeds: personalJackyCharterSeeds,
    });
    const otherWrite = vi.fn(async () => ({ id: "note-other" }));
    const otherGet = vi.fn(async () => null);
    await executeDispatchCursorAgent(
      baseDeps({
        clientId: "other-client",
        charters: otherCharters,
        writeNote: otherWrite,
        getNote: otherGet,
        loadProjects: () => loadPortfolioRegistry().projects,
      }),
      { repo: "mynote", task: "修標題" },
    );
    expect(otherGet).not.toHaveBeenCalled();
    expect(otherWrite).toHaveBeenCalledTimes(1);
  });

  it("without loadExecutors still calls Cursor", async () => {
    const cursorFetch = vi.fn(async () => createdAgentResponse());
    const deps = baseDeps({ cursorFetch });
    expect(deps.loadExecutors).toBeUndefined();
    await executeDispatchCursorAgent(deps, { repo: "mynote", task: "plain path" });
    expect(cursorFetch).toHaveBeenCalledTimes(1);
  });

  it("defers when cursor-cloud-agents has a fresh remaining 0", async () => {
    const cursorFetch = vi.fn();
    const resolveCredential = vi.fn();
    const store = createInMemoryDispatchRateLimitStore();
    const reserveSpy = vi.spyOn(store, "tryReserveDispatch");
    const executors = seedWithCursorQuota(NOW, 0);
    const result = await executeDispatchCursorAgent(
      baseDeps({
        cursorFetch,
        resolveCredential,
        rateLimitStore: store,
        loadExecutors: async () => executors,
      }),
      { repo: "mynote", task: "should defer" },
    );
    expect(result).toMatchObject({
      ok: true,
      outcome: "quota_deferred",
      repo: "mynote",
      suggested_executor: "cursor-automations",
    });
    if (result.ok && result.outcome === "quota_deferred") {
      expect(result.quota_resets_at).toBe(freshQuotaFields(NOW, 0).quota_resets_at);
    }
    expect(cursorFetch).not.toHaveBeenCalled();
    expect(resolveCredential).not.toHaveBeenCalled();
    expect(reserveSpy).not.toHaveBeenCalled();
  });

  it("omits suggested_executor when every code/docs alternative is also short", async () => {
    const cursorFetch = vi.fn();
    const executors = seedWithCursorQuota(NOW, 0, (row) =>
      row.id === "cursor-automations" && row.status === "active"
        ? { ...row, ...freshQuotaFields(NOW, 0) }
        : row,
    );
    const result = await executeDispatchCursorAgent(
      baseDeps({
        cursorFetch,
        loadExecutors: async () => executors,
      }),
      { repo: "mynote", task: "defer with no suggestion" },
    );
    expect(result).toMatchObject({ ok: true, outcome: "quota_deferred", repo: "mynote" });
    if (result.ok && result.outcome === "quota_deferred") {
      expect(result).not.toHaveProperty("suggested_executor");
    }
    expect(cursorFetch).not.toHaveBeenCalled();
  });

  it("still calls Cursor when quota fields are missing or the estimate is stale", async () => {
    const cursorFetch = vi.fn(async () => createdAgentResponse());
    const missing = seedExecutors(PERSONAL_JACKY_CLIENT_ID);
    await executeDispatchCursorAgent(
      baseDeps({ cursorFetch, loadExecutors: async () => missing }),
      { repo: "mynote", task: "no quota fields" },
    );
    expect(cursorFetch).toHaveBeenCalledTimes(1);

    const stale = seedWithCursorQuota(NOW - 49 * 3_600_000, 0);
    const staleFetch = vi.fn(async () => createdAgentResponse());
    await executeDispatchCursorAgent(
      baseDeps({ cursorFetch: staleFetch, nowMs: NOW, loadExecutors: async () => stale }),
      { repo: "mynote", task: "stale quota" },
    );
    expect(staleFetch).toHaveBeenCalledTimes(1);
  });

  it("still calls Cursor when loadExecutors throws", async () => {
    const cursorFetch = vi.fn(async () => createdAgentResponse());
    await executeDispatchCursorAgent(
      baseDeps({
        cursorFetch,
        loadExecutors: async () => {
          throw new Error("executor store down");
        },
      }),
      { repo: "mynote", task: "loader failed" },
    );
    expect(cursorFetch).toHaveBeenCalledTimes(1);
  });

  it("calls Cursor when cursor-cloud-agents has quota_left", async () => {
    const cursorFetch = vi.fn(async () => createdAgentResponse());
    const executors = seedWithCursorQuota(NOW, 3);
    await executeDispatchCursorAgent(
      baseDeps({ cursorFetch, loadExecutors: async () => executors }),
      { repo: "mynote", task: "quota left" },
    );
    expect(cursorFetch).toHaveBeenCalledTimes(1);
  });

  it("waits two minutes between dispatches for the same client", async () => {
    const store = createInMemoryDispatchRateLimitStore();
    const first = await executeDispatchCursorAgent(
      baseDeps({ rateLimitStore: store, rateLimitSeconds: 120, nowMs: NOW }),
      { repo: "mynote", task: "first" },
    );
    expect(first).toMatchObject({ ok: true, outcome: "dispatched" });
    const second = await executeDispatchCursorAgent(
      baseDeps({
        rateLimitStore: store,
        rateLimitSeconds: 120,
        nowMs: NOW + 30_000,
        cursorFetch: vi.fn(),
      }),
      { repo: "orbita", task: "second" },
    );
    expect(second).toMatchObject({ ok: false, kind: "rate_limited" });
    if (!second.ok && second.kind === "rate_limited") {
      expect(second.retry_after_seconds).toBeGreaterThan(0);
    }
  });
});

describe("dispatch_status", () => {
  it("lists today's audit notes and skips yesterday", async () => {
    const result = await executeDispatchStatus(
      baseDeps({
        listAudits: async () => [
          dispatchedAudit("2026-12-11T02:00:00.000Z"),
          dispatchedAudit("2026-12-10T23:00:00.000Z"),
        ],
      }),
      {},
    );
    expect(result.ok).toBe(true);
    if (result.ok && "dispatches" in result) {
      expect(result.dispatches).toHaveLength(1);
      expect(result.dispatches[0]).toMatchObject({
        project: "mynote",
        status: "dispatched",
        agent_id: AGENT_ID,
        model: "composer-2.5",
      });
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it("returns run status and the pull request link for an agent id", async () => {
    const cursorFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${SECRET}`);
      if (String(url).endsWith(`/runs/${RUN_ID}`)) {
        return jsonResponse({
          id: RUN_ID,
          status: "FINISHED",
          git: {
            branches: [
              { prUrl: "https://github.com/jackyckma/mynote/pull/12", branch: "cursor/fix" },
            ],
          },
        });
      }
      return jsonResponse({
        id: AGENT_ID,
        status: "IDLE",
        url: AGENT_URL,
        latestRunId: RUN_ID,
      });
    });
    const result = await executeDispatchStatus(baseDeps({ cursorFetch }), {
      agent_id: AGENT_ID,
    });
    expect(result).toEqual({
      ok: true,
      agent_id: AGENT_ID,
      agent_status: "IDLE",
      agent_url: AGENT_URL,
      run_id: RUN_ID,
      run_status: "FINISHED",
      pr_url: "https://github.com/jackyckma/mynote/pull/12",
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(cursorFetch).toHaveBeenCalled();
  });

  it("fails closed on a live status lookup when cursor_api is missing", async () => {
    const cursorFetch = vi.fn();
    const result = await executeDispatchStatus(
      baseDeps({
        cursorFetch,
        resolveCredential: async () => {
          throw new OrbitaError("not_found", `Credential not found: ${CURSOR_API_CREDENTIAL}`, 404);
        },
      }),
      { agent_id: AGENT_ID },
    );
    expect(result).toMatchObject({
      ok: false,
      kind: "credential_missing",
      credential_name: CURSOR_API_CREDENTIAL,
    });
    expect(cursorFetch).not.toHaveBeenCalled();
  });
});

/** Drizzle SQL objects point at table columns, so JSON.stringify loops. */
function drizzleSqlText(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || seen.has(value)) return "";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => drizzleSqlText(item, seen)).join("");
  const record = value as { value?: unknown; queryChunks?: unknown };
  if (
    Array.isArray(record.value) &&
    record.value.every((part) => typeof part === "string")
  ) {
    return record.value.join("");
  }
  return record.queryChunks ? drizzleSqlText(record.queryChunks, seen) : "";
}

describe("dispatch audit query", () => {
  it("filters type=dispatch and the last 2 days in SQL before the limit", async () => {
    let whereArg: unknown;
    const chain = {
      select() {
        return chain;
      },
      from() {
        return chain;
      },
      where(predicate: unknown) {
        whereArg = predicate;
        return chain;
      },
      orderBy() {
        return chain;
      },
      limit: async () => [
        {
          id: "keep",
          frontmatter: { type: "dispatch", outcome: "dispatched" },
          updatedAt: new Date("2026-12-11T01:00:00.000Z"),
        },
        {
          id: "drop",
          frontmatter: { type: "instruction", outcome: "sent" },
          updatedAt: new Date("2026-12-11T01:00:00.000Z"),
        },
      ],
    };
    const audits = await listDispatchAuditsFromDb(
      { db: chain } as unknown as DispatchCursorAgentDeps["memoryDb"],
      PERSONAL_JACKY_CLIENT_ID,
    );
    expect(audits.map((audit) => audit.id)).toEqual(["keep"]);
    const sqlText = drizzleSqlText(whereArg);
    expect(sqlText).toContain("->>'type' = 'dispatch'");
    expect(sqlText).toContain("interval '2 days'");
  });
});

describe("hub tool surface", () => {
  it("defers via dispatchDeps loadExecutors without touching credentials", async () => {
    const now = Date.now();
    const cursorRow = seedExecutors(PERSONAL_JACKY_CLIENT_ID).find(
      (row) => row.id === "cursor-cloud-agents",
    )!;
    const store: ExecutorStore = {
      async listRecords() {
        return [
          {
            ...cursorRow,
            quota_remaining: 0,
            quota_estimated_at: new Date(now).toISOString(),
            quota_resets_at: new Date(now + 86_400_000).toISOString(),
          },
        ];
      },
      async history() {
        return [];
      },
      async update() {
        throw new Error("not used");
      },
    };
    const query = {
      select() {
        return query;
      },
      from() {
        return query;
      },
      where() {
        return query;
      },
      orderBy() {
        return query;
      },
      limit: async () => [],
    };
    let credentialsTouched = false;
    const credentialsDb = new Proxy(
      { db: query } as unknown as HubToolDeps["credentialsDb"],
      {
        get(target, prop) {
          credentialsTouched = true;
          return Reflect.get(target, prop);
        },
      },
    );
    const deps: HubToolDeps = {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      memoryDb: { db: query } as unknown as HubToolDeps["memoryDb"],
      memoryEnv: {} as HubToolDeps["memoryEnv"],
      credentialsDb,
      secretsKey: "test-secrets-key",
      charters,
      keyLabel: "gemini",
      executorStore: store,
    };
    const result = await executeHubTool(
      "dispatch_cursor_agent",
      { repo: "mynote", task: "hub defer path" },
      deps,
    );
    expect(result.isError).toBe(false);
    expect(credentialsTouched).toBe(false);
    const body = JSON.parse(result.text) as {
      outcome: string;
      suggested_executor?: string;
    };
    expect(body).toMatchObject({
      outcome: "quota_deferred",
      suggested_executor: "cursor-automations",
    });
  });

  it("names cursor_api when the credential is missing", async () => {
    const query = {
      select() {
        return query;
      },
      from() {
        return query;
      },
      where() {
        return query;
      },
      orderBy() {
        return query;
      },
      limit: async () => [],
    };
    const deps: HubToolDeps = {
      clientId: PERSONAL_JACKY_CLIENT_ID,
      memoryDb: { db: query } as unknown as HubToolDeps["memoryDb"],
      memoryEnv: {} as HubToolDeps["memoryEnv"],
      credentialsDb: { db: query } as unknown as HubToolDeps["credentialsDb"],
      secretsKey: "test-secrets-key",
      charters,
      keyLabel: "gemini",
    };
    const result = await executeHubTool(
      "dispatch_cursor_agent",
      { repo: "mynote", task: "修標題" },
      deps,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain(CURSOR_API_CREDENTIAL);
    expect(result.text).not.toContain(SECRET);
  });
});
