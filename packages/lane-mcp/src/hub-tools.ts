import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { resolveHubClientId } from "@orbita/platform";
import {
  getProjectCharter,
  listProjectCharters,
  updateProjectCharterFromRecord,
  type ProjectCharterStore,
} from "@orbita/portfolio";
import {
  createNoteLink,
  getMemoryByKey,
  getNoteById,
  decodeNoteLinkCursor,
  getNoteNeighbors,
  listMemories,
  listNoteLinksPage,
  decodeNoteListCursor,
  listNotesPage,
  noteListHasFrontmatterFilters,
  parseNoteListFilters,
  parseNoteSearchFilters,
  searchNotesDetailed,
  upsertMemory,
  upsertNote,
} from "@orbita/memory";
import {
  PORTFOLIO_BRIEF_TOOL_DESCRIPTION,
  portfolioBrief,
} from "./portfolio-brief.js";
import {
  executeGithubGetFile,
  executeGithubListCommits,
  executeGithubListPullRequests,
  GITHUB_REPO_ARG_DESCRIPTION,
} from "./github-read.js";
import { executeTriggerAutomation } from "./trigger-automation.js";
import { executeWakeTargets } from "./wake-targets.js";
import {
  DISPATCH_CURSOR_AGENT_DESCRIPTION,
  DISPATCH_STATUS_DESCRIPTION,
  executeDispatchCursorAgent,
  executeDispatchStatus,
  type DispatchCursorAgentDeps,
  type DispatchCursorAgentResult,
  type DispatchStatusResult,
} from "./dispatch-cursor-agent.js";
import {
  HUB_START_HERE_KEY,
  buildStartHereResult,
  type StartHereToolBrief,
} from "./start-here.js";
import {
  EXECUTOR_CAPABILITIES,
  EXECUTOR_STATUSES,
  getExecutor,
  listExecutors,
  type ExecutorStore,
} from "@orbita/portfolio";

export type HubToolDeps = {
  clientId: string;
  memoryDb: MemoryDb;
  memoryEnv: MemoryEnv;
  credentialsDb: CredentialsDb;
  secretsKey: string;
  /** Other tools listed by orbita_start_here. Defaults to the chat catalog. */
  listTools?: () => StartHereToolBrief[];
  /** Hub tenant. project_update is refused for every other client_id. */
  hubClientId?: string;
  charters?: ProjectCharterStore;
  /** Clock for effective_tier. Defaults to now. */
  now?: Date;
  /** Seed plus Postgres overrides. Missing store serves the git seed only. */
  executorStore?: ExecutorStore;
  /** Orbita Chat sets this. MCP leaves it unset so executor_update stays hub-only. */
  allowExecutorUpdate?: boolean;
  externalAgentKeyIds?: ReadonlySet<string>;
  authorApiKeyId?: string;
  /** API key label recorded on dispatch audit notes. Chat uses "orbita-chat". */
  keyLabel?: string | null;
};

export type HubToolResult = {
  text: string;
  isError: boolean;
};

export type HubChatToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ok(payload: unknown): HubToolResult {
  return { text: JSON.stringify(payload, null, 2), isError: false };
}

function fail(text: string): HubToolResult {
  return { text, isError: true };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function reqString(args: Record<string, unknown>, key: string): string | HubToolResult {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    return fail(`${key} is required`);
  }
  return value;
}

function optString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function reqUuid(args: Record<string, unknown>, key: string): string | HubToolResult {
  const value = reqString(args, key);
  if (typeof value !== "string") return value;
  if (!UUID_RE.test(value)) return fail(`${key} must be a UUID`);
  return value;
}

function isFail(value: string | HubToolResult): value is HubToolResult {
  return typeof value !== "string";
}

function dispatchDeps(deps: HubToolDeps): DispatchCursorAgentDeps {
  return {
    clientId: deps.clientId,
    credentialsDb: deps.credentialsDb,
    secretsKey: deps.secretsKey,
    memoryDb: deps.memoryDb,
    memoryEnv: deps.memoryEnv,
    charters: deps.charters,
    keyLabel: deps.keyLabel ?? null,
    authorApiKeyId: deps.authorApiKeyId,
    loadExecutors: async (clientId) =>
      listExecutors(clientId, await storedExecutors(deps)),
  };
}

function fromDispatch(result: DispatchCursorAgentResult | DispatchStatusResult): HubToolResult {
  if (!result.ok) {
    if (result.kind === "credential_missing") {
      return fail(
        `Missing credential: ${result.credential_name ?? "cursor_api"}. ${result.message}`,
      );
    }
    if (result.kind === "rate_limited") {
      return fail(
        `${result.message} (retry after ${result.retry_after_seconds ?? 0}s)`,
      );
    }
    return fail(result.note_id ? `${result.message} (note ${result.note_id})` : result.message);
  }
  if ("outcome" in result && result.outcome === "daily_cap_reached") {
    return ok({
      outcome: result.outcome,
      daily_cap: result.daily_cap,
      dispatches_today: result.dispatches_today,
      note_id: result.note_id,
      repo: result.repo,
    });
  }
  if ("outcome" in result && result.outcome === "quota_deferred") {
    const payload: Record<string, unknown> = {
      outcome: result.outcome,
      repo: result.repo,
      quota_resets_at: result.quota_resets_at,
    };
    if (result.suggested_executor !== undefined) {
      payload.suggested_executor = result.suggested_executor;
    }
    return ok(payload);
  }
  if ("outcome" in result && result.outcome === "dispatched") {
    return ok({
      outcome: result.outcome,
      agent_id: result.agent_id,
      run_id: result.run_id,
      agent_url: result.agent_url,
      model: result.model,
      kind: result.kind,
      repo: result.repo,
      note_id: result.note_id,
    });
  }
  if ("dispatches" in result) {
    return ok({ dispatches: result.dispatches });
  }
  const { ok: _ignored, ...status } = result;
  return ok(status);
}

function isToolResult(value: unknown): value is HubToolResult {
  return typeof value === "object" && value !== null && "isError" in value;
}

export const HUB_CHAT_TOOL_SPECS: HubChatToolSpec[] = [
  {
    name: "orbita_start_here",
    description:
      "Call this tool first in every session, before any other Orbita tool. Returns the tenant memory hub/start-here, or a helpful default when that memory is missing, plus a short list of the other tools.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "project_list",
    description:
      "List this client's project charters. Compact rows: slug, name, priority_tier, autonomy_level, status, temp_boost, and effective_tier. Also returns allocation rules (tier shares, needs-you cap, stop-for-founder categories). Call this before ranking work.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "project_get",
    description:
      "Read one project charter by slug, including goal, constraints, budget, repos, domains, notes, temp_boost, effective_tier, and the change history (who, why, and what changed).",
    parameters: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
    },
  },
  {
    name: "project_update",
    description:
      "Update one project charter. Allowed only for the hub tenant. Requires slug, updated_by (who), and reason (why). Every actual change is appended to the charter history. Pass null for budget_eur_month or temp_boost to clear it. Unknown slugs are not created.",
    parameters: {
      type: "object",
      properties: {
        slug: { type: "string" },
        updated_by: { type: "string", description: "Who is making the change, such as claude, gemini, or orbita-chat" },
        reason: { type: "string", description: "Why this change is being made" },
        name: { type: "string" },
        kind: { type: "string", enum: ["product", "infra", "assistant", "experiment", "content"] },
        goal: { type: "string" },
        constraints: { type: "string" },
        autonomy_level: { type: "string", enum: ["highest", "high", "normal", "align"] },
        priority_tier: { type: "integer", minimum: 1, maximum: 5 },
        budget_eur_month: {
          description: "Monthly budget in EUR. Null clears it.",
          anyOf: [{ type: "number", minimum: 0 }, { type: "null" }],
        },
        repos: { type: "array", items: { type: "string" }, description: "owner/name" },
        domains: { type: "array", items: { type: "string" }, description: "Hostnames" },
        status: { type: "string", enum: ["active", "paused"] },
        temp_boost: {
          description: "Tier override until a date, or null to clear.",
          anyOf: [
            {
              type: "object",
              properties: {
                tier: { type: "integer", minimum: 1, maximum: 5 },
                until: { type: "string", description: "YYYY-MM-DD inclusive UTC" },
                reason: { type: "string" },
              },
              required: ["tier", "until", "reason"],
            },
            { type: "null" },
          ],
        },
        notes: { type: "string" },
      },
      required: ["slug", "updated_by", "reason"],
    },
  },
  {
    name: "portfolio_brief",
    description: PORTFOLIO_BRIEF_TOOL_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        since: {
          type: "string",
          description:
            "ISO-8601 inclusive lower bound on report updated_at. Omit for the last 7 days. Example: 2026-12-04T00:00:00.000Z. Words like today or 7d are rejected.",
        },
        until: { type: "string", description: "ISO-8601 exclusive upper bound (default: now UTC)" },
        project: { type: "string", description: "Optional project slug filter (enabled registry projects only)" },
        detail: {
          type: "string",
          enum: ["compact", "full"],
          description:
            "compact (default) or full. full is for drilling into one project and is much larger.",
        },
      },
    },
  },
  {
    name: "memory_get",
    description: "Read a flat memory entry by key.",
    parameters: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
    },
  },
  {
    name: "memory_list",
    description: "List flat memory keys for the authenticated client.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "memory_put",
    description: "Upsert a flat memory entry by key.",
    parameters: {
      type: "object",
      properties: {
        key: { type: "string" },
        content: { type: "string" },
      },
      required: ["key", "content"],
    },
  },
  {
    name: "note_get",
    description: "Read a note by UUID.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "note_list",
    description:
      "List notes for the authenticated client (id, title, updated_at). Optional filters: frontmatter type, kind, project, read_status, status (equality, case-insensitive); updated_since (ISO, inclusive on updated_at); until (ISO, exclusive upper bound on updated_at, same as REST). Pagination: limit (default 50, max 200) and opaque cursor; response includes next_cursor when more rows exist. Pass include_frontmatter=true to return each note's frontmatter (not body). Ordered by updated_at desc, id tiebreak.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string" },
        kind: { type: "string" },
        project: { type: "string" },
        read_status: { type: "string" },
        status: { type: "string" },
        updated_since: { type: "string", description: "ISO-8601 inclusive lower bound on updated_at" },
        until: { type: "string", description: "ISO-8601 exclusive upper bound on updated_at" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        cursor: { type: "string" },
        include_frontmatter: { type: "boolean" },
      },
    },
  },
  {
    name: "note_search",
    description:
      "Search notes. Uses embeddings when they are available, otherwise keyword match on title and body. The result includes retrieval (vector or keyword), embedding status, and optional next_cursor when more hits exist. Optional filters: frontmatter project and type; since (ISO inclusive on updated_at); until (ISO exclusive on updated_at). Pagination: limit (default 20, max 50) and opaque cursor; top_k is a legacy alias (max 20). Query is required.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        top_k: { type: "integer", minimum: 1, maximum: 20 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        project: { type: "string" },
        type: { type: "string" },
        since: { type: "string", description: "ISO-8601 inclusive lower bound on updated_at" },
        until: { type: "string", description: "ISO-8601 exclusive upper bound on updated_at" },
        cursor: { type: "string" },
      },
      required: ["query"],
    },
  },
  {
    name: "note_put",
    description: "Create or update a note (pass id to update).",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        frontmatter: { type: "object" },
      },
      required: ["body"],
    },
  },
  {
    name: "note_links",
    description:
      "List edges for a note. direction out (default), in, or both. Pagination: limit (default 50, max 200) and opaque cursor; response includes next_cursor when more rows exist. Each link has from_id, to_id, rel, direction, created_at (no body).",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        direction: { type: "string", enum: ["out", "in", "both"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        cursor: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "note_neighbors",
    description:
      "Graph traverse from a note id (BFS, depth-limited; service depth cap unchanged). limit default 50 max 100. Neighbors omit body unless include_body=true.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        depth: { type: "integer", minimum: 1, maximum: 5 },
        include_incoming: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        include_body: { type: "boolean" },
      },
      required: ["id"],
    },
  },
  {
    name: "note_link",
    description: "Create a directed edge between two notes.",
    parameters: {
      type: "object",
      properties: {
        from_id: { type: "string" },
        to_id: { type: "string" },
        rel: { type: "string" },
      },
      required: ["from_id", "to_id", "rel"],
    },
  },
  {
    name: "github_get_file",
    description:
      "Read a file from a GitHub repo (base64-decoded). Uses the github_read credential.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: GITHUB_REPO_ARG_DESCRIPTION },
        path: { type: "string" },
        ref: { type: "string", description: "Branch, tag, or sha (default: repo default branch)" },
      },
      required: ["repo", "path"],
    },
  },
  {
    name: "github_list_commits",
    description: "List recent commits for a GitHub repo. Uses the github_read credential.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: GITHUB_REPO_ARG_DESCRIPTION },
        branch: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        since: { type: "string", description: "ISO-8601 date filter" },
      },
      required: ["repo"],
    },
  },
  {
    name: "github_list_pull_requests",
    description:
      "List pull requests for a GitHub repo. repo is owner/name (example jackyckma/orbita), not a project slug. state is open, closed, or all; omit for open. Uses the github_read credential.",
    parameters: {
      type: "object",
      properties: {
        repo: { type: "string", description: GITHUB_REPO_ARG_DESCRIPTION },
        state: {
          type: "string",
          enum: ["open", "closed", "all"],
          description: "open, closed, or all. Omit for open.",
        },
      },
      required: ["repo"],
    },
  },
  {
    name: "trigger_automation",
    description:
      "On-demand webhook wake for Cursor repo Maker/Checker automations (default repo orbita) or Grok bots. Writes an audit note.",
    parameters: {
      type: "object",
      properties: {
        lane: {
          type: "string",
          enum: ["maker", "checker"],
          description: "Required for cursor automations",
        },
        repo: {
          type: "string",
          description: "Repo slug for cursor automations (default orbita)",
        },
        executor: {
          type: "string",
          enum: ["cursor", "grok"],
          description: "Default cursor; use grok for Grok bot webhooks",
        },
        target: {
          type: "string",
          description: "Grok bot target slug when executor is grok",
        },
        reason: { type: "string" },
      },
      required: ["reason"],
    },
  },
  {
    name: "wake_targets",
    description:
      "List configured webhook wake credentials (names and last triggered time only; never URLs or secrets).",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "dispatch_cursor_agent",
    description: DISPATCH_CURSOR_AGENT_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        repo: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "Portfolio project slug, for example mynote",
        },
        task: {
          type: "string",
          minLength: 1,
          maxLength: 4000,
          description: "Plain-language instruction. Orbita appends guardrails and chooses the model.",
        },
        kind: {
          type: "string",
          enum: ["scoped", "research", "debug"],
          description: "Default scoped. research and debug use grok-4.7; scoped uses composer-2.5.",
        },
        pr_url: {
          type: "string",
          minLength: 1,
          maxLength: 300,
          description: "Optional GitHub pull request URL. The agent works on that PR branch.",
        },
        reason: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description: "Optional short reason stored on the audit note.",
        },
      },
      required: ["repo", "task"],
    },
  },
  {
    name: "dispatch_status",
    description: DISPATCH_STATUS_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "Cursor agent id. Omit to list today's dispatches.",
        },
      },
    },
  },
  {
    name: "executor_list",
    description:
      "List this client's executor capability table (git seed plus hub updates). Pull executors poll on their cadence and exit when ticket_list is empty. Push executors are started by how_to_push. Optional hub quota estimates (quota_remaining, quota_resets_at, quota_estimated_at) are omitted when unset.",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["active", "planned", "disabled"],
        },
        capability: {
          type: "string",
          enum: ["code", "docs", "research", "browse", "content", "ops"],
        },
      },
    },
  },
  {
    name: "executor_get",
    description:
      "Read one executor by id, including hub update history (before/after for each changed field, same shape as a charter change). Optional quota_remaining, quota_resets_at, and quota_estimated_at are hub-written estimates omitted when unset.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "executor_update",
    description:
      "Hub-only. Patch one seeded executor and append a before/after revision. Not registered on MCP. Patch may include quota_remaining (non-negative integer), quota_resets_at, and quota_estimated_at (ISO-8601 with timezone); null clears a field. The hub writes these estimates.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        patch: {
          type: "object",
          description: "Fields to change. id cannot change.",
        },
      },
      required: ["id", "patch"],
    },
  },
];

export const HUB_CHAT_TOOL_NAMES = HUB_CHAT_TOOL_SPECS.map((spec) => spec.name);

function chatToolBriefs(deps: HubToolDeps): StartHereToolBrief[] {
  if (deps.listTools) return deps.listTools();
  return HUB_CHAT_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
  }));
}

export function toMcpToolResult(result: HubToolResult): {
  content: Array<{ type: "text"; text: string }>;
  isError?: true;
} {
  if (result.isError) {
    return {
      content: [{ type: "text", text: result.text }],
      isError: true,
    };
  }
  return { content: [{ type: "text", text: result.text }] };
}

export async function executeHubTool(
  name: string,
  args: unknown,
  deps: HubToolDeps,
): Promise<HubToolResult> {
  const input = asRecord(args);
  const { clientId, memoryDb, memoryEnv, credentialsDb, secretsKey } = deps;
  try {
    switch (name) {
      case "orbita_start_here": {
        const memory = await getMemoryByKey(memoryDb, clientId, HUB_START_HERE_KEY);
        return ok(buildStartHereResult({ memory, tools: chatToolBriefs(deps) }));
      }
      case "memory_list":
        return ok({ memories: await listMemories(memoryDb, clientId) });
      case "memory_get": {
        const key = reqString(input, "key");
        if (isFail(key)) return key;
        const content = await getMemoryByKey(memoryDb, clientId, key);
        if (content === null) return fail(`Memory not found: ${key}`);
        return ok({ key, content });
      }
      case "memory_put": {
        const key = reqString(input, "key");
        if (isFail(key)) return key;
        if (typeof input.content !== "string") return fail("content is required");
        await upsertMemory(memoryDb, clientId, key, input.content, memoryEnv);
        return ok({ key, updated: true });
      }
      case "note_list": {
        const fmString = (key: string): string | undefined =>
          typeof input[key] === "string" ? input[key] : undefined;
        const filters = parseNoteListFilters({
          type: fmString("type"),
          kind: fmString("kind"),
          project: fmString("project"),
          read_status: fmString("read_status"),
          status: fmString("status"),
          updated_since: fmString("updated_since"),
          until: fmString("until"),
        });
        if (input.limit !== undefined) {
          if (
            typeof input.limit !== "number" ||
            !Number.isInteger(input.limit) ||
            input.limit < 1 ||
            input.limit > 200
          ) {
            return fail("limit must be an integer from 1 to 200");
          }
        }
        const cursor = optString(input, "cursor");
        if (input.cursor !== undefined && input.cursor !== null && cursor === null) {
          return fail("cursor must be a string");
        }
        if (cursor && !decodeNoteListCursor(cursor)) {
          return fail("cursor is invalid");
        }
        if (
          input.include_frontmatter !== undefined &&
          typeof input.include_frontmatter !== "boolean"
        ) {
          return fail("include_frontmatter must be a boolean");
        }
        const includeFrontmatter = input.include_frontmatter === true;
        const page = await listNotesPage(
          memoryDb,
          clientId,
          {
            limit: typeof input.limit === "number" ? input.limit : undefined,
            cursor: cursor ?? undefined,
            filters,
            includeFrontmatter,
          },
          deps.externalAgentKeyIds,
        );
        const legacyShape =
          input.limit === undefined &&
          !cursor &&
          !includeFrontmatter &&
          !filters.since &&
          !filters.until &&
          !noteListHasFrontmatterFilters(filters);
        if (legacyShape) {
          return ok({ notes: page.notes });
        }
        if (page.next_cursor) {
          return ok({ notes: page.notes, next_cursor: page.next_cursor });
        }
        return ok({ notes: page.notes });
      }
      case "note_get": {
        const id = reqUuid(input, "id");
        if (isFail(id)) return id;
        const note = await getNoteById(
          memoryDb,
          clientId,
          id,
          deps.externalAgentKeyIds,
        );
        if (!note) return fail(`Note not found: ${id}`);
        return ok(note);
      }
      case "note_put": {
        if (typeof input.body !== "string" || input.body.length === 0) {
          return fail("body is required");
        }
        const id = optString(input, "id");
        if (id && !UUID_RE.test(id)) return fail("id must be a UUID");
        const title =
          input.title === undefined || input.title === null
            ? null
            : typeof input.title === "string"
              ? input.title
              : null;
        const frontmatter =
          input.frontmatter &&
          typeof input.frontmatter === "object" &&
          !Array.isArray(input.frontmatter)
            ? (input.frontmatter as Record<string, unknown>)
            : {};
        const note = await upsertNote(
          memoryDb,
          clientId,
          {
            id,
            title,
            body: input.body,
            frontmatter,
            authorApiKeyId: deps.authorApiKeyId,
          },
          memoryEnv,
        );
        return ok({ id: note.id, title: note.title, updated_at: note.updated_at });
      }
      case "note_link": {
        const fromId = reqUuid(input, "from_id");
        if (isFail(fromId)) return fromId;
        const toId = reqUuid(input, "to_id");
        if (isFail(toId)) return toId;
        const rel = reqString(input, "rel");
        if (isFail(rel)) return rel;
        return ok(await createNoteLink(memoryDb, clientId, fromId, toId, rel));
      }
      case "note_search": {
        const query = reqString(input, "query");
        if (isFail(query)) return query;
        if (input.top_k !== undefined) {
          const n = input.top_k;
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 20) {
            return fail("top_k must be an integer from 1 to 20");
          }
        }
        if (input.limit !== undefined) {
          const n = input.limit;
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 50) {
            return fail("limit must be an integer from 1 to 50");
          }
        }
        if (input.cursor !== undefined && typeof input.cursor !== "string") {
          return fail("cursor must be a string");
        }
        try {
          return ok(
            await searchNotesDetailed(
              memoryDb,
              clientId,
              query,
              memoryEnv,
              {
                top_k: input.top_k as number | undefined,
                limit: input.limit as number | undefined,
                cursor: input.cursor as string | undefined,
                filters: parseNoteSearchFilters({
                  project:
                    typeof input.project === "string" ? input.project : undefined,
                  type: typeof input.type === "string" ? input.type : undefined,
                  since: typeof input.since === "string" ? input.since : undefined,
                  until: typeof input.until === "string" ? input.until : undefined,
                }),
              },
              deps.externalAgentKeyIds,
            ),
          );
        } catch (err) {
          if (err instanceof Error && err.message === "Invalid cursor") {
            return fail("Invalid cursor");
          }
          throw err;
        }
      }
      case "note_neighbors": {
        const id = reqUuid(input, "id");
        if (isFail(id)) return id;
        let depth: number | undefined;
        if (input.depth !== undefined) {
          const n = input.depth;
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 5) {
            return fail("depth must be an integer from 1 to 5");
          }
          depth = n;
        }
        if (input.limit !== undefined) {
          if (
            typeof input.limit !== "number" ||
            !Number.isInteger(input.limit) ||
            input.limit < 1 ||
            input.limit > 100
          ) {
            return fail("limit must be an integer from 1 to 100");
          }
        }
        if (
          input.include_body !== undefined &&
          typeof input.include_body !== "boolean"
        ) {
          return fail("include_body must be a boolean");
        }
        const includeIncoming =
          typeof input.include_incoming === "boolean" ? input.include_incoming : undefined;
        try {
          const neighbors = await getNoteNeighbors(memoryDb, clientId, id, {
            depth,
            includeIncoming,
            limit: typeof input.limit === "number" ? input.limit : undefined,
            includeBody: input.include_body === true,
          });
          return ok({ neighbors });
        } catch (err) {
          if (err instanceof Error && err.message === "Note not found") {
            return fail("Note not found");
          }
          throw err;
        }
      }
      case "note_links": {
        const id = reqUuid(input, "id");
        if (isFail(id)) return id;
        let direction: "out" | "in" | "both" | undefined;
        if (input.direction !== undefined) {
          if (input.direction !== "out" && input.direction !== "in" && input.direction !== "both") {
            return fail("direction must be out, in, or both");
          }
          direction = input.direction;
        }
        if (input.limit !== undefined) {
          if (
            typeof input.limit !== "number" ||
            !Number.isInteger(input.limit) ||
            input.limit < 1 ||
            input.limit > 200
          ) {
            return fail("limit must be an integer from 1 to 200");
          }
        }
        const cursor = optString(input, "cursor");
        if (input.cursor !== undefined && input.cursor !== null && cursor === null) {
          return fail("cursor must be a string");
        }
        if (cursor && !decodeNoteLinkCursor(cursor)) {
          return fail("cursor is invalid");
        }
        try {
          const page = await listNoteLinksPage(memoryDb, clientId, id, {
            direction,
            limit: typeof input.limit === "number" ? input.limit : undefined,
            cursor: cursor ?? undefined,
          });
          if (page.next_cursor) {
            return ok({ links: page.links, next_cursor: page.next_cursor });
          }
          return ok({ links: page.links });
        } catch (err) {
          if (err instanceof Error && err.message === "Invalid cursor") {
            return fail("Invalid cursor");
          }
          if (err instanceof Error && err.message === "Note not found") {
            return fail("Note not found");
          }
          throw err;
        }
      }
      case "project_list": {
        if (!deps.charters) return fail("project charters are not configured");
        return ok(await listProjectCharters(deps.charters, clientId, deps.now));
      }
      case "project_get": {
        if (!deps.charters) return fail("project charters are not configured");
        const slug = reqString(input, "slug");
        if (isFail(slug)) return slug;
        const result = await getProjectCharter(deps.charters, clientId, slug, deps.now);
        if (!result.ok) return fail(result.message);
        return ok({ ...result.charter, history: result.history });
      }
      case "project_update": {
        if (!deps.charters) return fail("project charters are not configured");
        const hubId = deps.hubClientId ?? resolveHubClientId(process.env);
        if (clientId !== hubId) {
          return fail("project_update is only allowed for the hub tenant");
        }
        const result = await updateProjectCharterFromRecord(deps.charters, {
          clientId,
          raw: input,
          now: deps.now,
        });
        if (!result.ok) return fail(result.message);
        return ok({ changed: result.changed, charter: result.charter, event: result.event });
      }
      case "portfolio_brief": {
        const since = optString(input, "since");
        const detailRaw = input.detail;
        let detail: "compact" | "full" | undefined;
        if (detailRaw === undefined) {
          detail = undefined;
        } else if (detailRaw === "compact" || detailRaw === "full") {
          detail = detailRaw;
        } else {
          return fail("detail must be compact or full");
        }
        const brief = await portfolioBrief(
          {
            clientId,
            memoryDb,
            charters: deps.charters,
            executorStore: deps.executorStore,
            now: deps.now,
          },
          {
            since,
            until: optString(input, "until"),
            project: optString(input, "project"),
            detail,
          },
        );
        return ok(brief);
      }
      case "trigger_automation": {
        const reason = reqString(input, "reason");
        if (isFail(reason)) return reason;
        const executorRaw = input.executor;
        const executor =
          executorRaw === undefined
            ? undefined
            : executorRaw === "cursor" || executorRaw === "grok"
              ? executorRaw
              : null;
        if (executor === null) {
          return fail("executor must be cursor or grok");
        }
        let lane: "maker" | "checker" | undefined;
        if (input.lane !== undefined) {
          if (input.lane !== "maker" && input.lane !== "checker") {
            return fail("lane must be maker or checker");
          }
          lane = input.lane;
        }
        const result = await executeTriggerAutomation(
          { clientId, credentialsDb, secretsKey, memoryDb, memoryEnv },
          {
            executor,
            repo: optString(input, "repo"),
            lane,
            target: optString(input, "target"),
            reason,
          },
        );
        if (!result.ok) {
          if (result.kind === "invalid_input") return fail(result.message);
          if (result.kind === "credential_missing") {
            return fail(`Missing credential: ${result.credential_name}. ${result.message}`);
          }
          if (result.kind === "rate_limited") {
            return fail(
              `${result.message} (retry after ${result.retry_after_seconds}s)`,
            );
          }
          return {
            text: JSON.stringify(
              {
                outcome: result.outcome,
                note_id: result.note_id,
                credential_name: result.credential_name,
                error: result.message,
              },
              null,
              2,
            ),
            isError: true,
          };
        }
        if (result.outcome === "daily_cap_reached") {
          return ok({
            outcome: result.outcome,
            note_id: result.note_id,
            credential_name: result.credential_name,
            daily_cap: result.daily_cap,
            wakes_today: result.wakes_today,
            lane,
            repo: optString(input, "repo") ?? "orbita",
            executor: executor ?? "cursor",
            target: optString(input, "target"),
            reason,
          });
        }
        return ok({
          outcome: result.outcome,
          note_id: result.note_id,
          credential_name: result.credential_name,
          lane,
          repo: optString(input, "repo") ?? "orbita",
          executor: executor ?? "cursor",
          target: optString(input, "target"),
          reason,
        });
      }
      case "wake_targets": {
        const result = await executeWakeTargets({
          clientId,
          credentialsDb,
          memoryDb,
        });
        return ok(result);
      }
      case "dispatch_cursor_agent":
        return fromDispatch(await executeDispatchCursorAgent(dispatchDeps(deps), input));
      case "dispatch_status":
        return fromDispatch(
          await executeDispatchStatus(dispatchDeps(deps), {
            agent_id: input.agent_id,
          }),
        );
      case "github_get_file": {
        const repo = reqString(input, "repo");
        if (isFail(repo)) return repo;
        const path = reqString(input, "path");
        if (isFail(path)) return path;
        const result = await executeGithubGetFile(
          { clientId, credentialsDb, secretsKey },
          { repo, path, ref: optString(input, "ref") },
        );
        if (!result.ok) return fail(result.message);
        return ok({
          path: result.path,
          ref: result.ref,
          content: result.content,
          sha: result.sha,
        });
      }
      case "github_list_commits": {
        const repo = reqString(input, "repo");
        if (isFail(repo)) return repo;
        let limit: number | undefined;
        if (input.limit !== undefined) {
          const n = input.limit;
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 50) {
            return fail("limit must be an integer from 1 to 50");
          }
          limit = n;
        }
        const result = await executeGithubListCommits(
          { clientId, credentialsDb, secretsKey },
          {
            repo,
            branch: optString(input, "branch"),
            limit,
            since: optString(input, "since"),
          },
        );
        if (!result.ok) return fail(result.message);
        return ok({ commits: result.commits });
      }
      case "github_list_pull_requests": {
        const repo = reqString(input, "repo");
        if (isFail(repo)) return repo;
        const stateRaw = input.state;
        let state: "open" | "closed" | "all" | undefined;
        if (stateRaw === undefined) state = undefined;
        else if (stateRaw === "open" || stateRaw === "closed" || stateRaw === "all") {
          state = stateRaw;
        } else {
          return fail("state must be open, closed, or all");
        }
        const result = await executeGithubListPullRequests(
          { clientId, credentialsDb, secretsKey },
          { repo, state },
        );
        if (!result.ok) return fail(result.message);
        return ok({ pull_requests: result.pull_requests });
      }
      case "executor_list":
        return listExecutorsForHub(deps, input);
      case "executor_get":
        return getExecutorForHub(deps, input);
      case "executor_update":
        return updateExecutorForHub(deps, input);
      default:
        return fail(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "tool failed";
    return fail(message);
  }
}

function enumFilter<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T | undefined | HubToolResult {
  if (value === undefined) return undefined;
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  return fail(`${label} must be ${allowed.join(", ")}`);
}

async function storedExecutors(deps: HubToolDeps) {
  if (!deps.executorStore) return [];
  return deps.executorStore.listRecords(deps.clientId);
}

async function listExecutorsForHub(
  deps: HubToolDeps,
  input: Record<string, unknown>,
): Promise<HubToolResult> {
  const status = enumFilter(input.status, EXECUTOR_STATUSES, "status");
  if (isToolResult(status)) return status;
  const capability = enumFilter(input.capability, EXECUTOR_CAPABILITIES, "capability");
  if (isToolResult(capability)) return capability;
  const executors = listExecutors(deps.clientId, await storedExecutors(deps), {
    status,
    capability,
  });
  return ok({ executors });
}

async function getExecutorForHub(
  deps: HubToolDeps,
  input: Record<string, unknown>,
): Promise<HubToolResult> {
  const id = reqString(input, "id");
  if (isFail(id)) return id;
  const executor = getExecutor(deps.clientId, id, await storedExecutors(deps));
  if (!executor) return fail(`Executor not found: ${id}`);
  const history = deps.executorStore
    ? await deps.executorStore.history(deps.clientId, id)
    : [];
  return ok({ executor, history });
}

async function updateExecutorForHub(
  deps: HubToolDeps,
  input: Record<string, unknown>,
): Promise<HubToolResult> {
  if (!deps.allowExecutorUpdate) return fail("executor_update is hub-only");
  if (!deps.executorStore) return fail("executor updates are not persisted on this server");
  const id = reqString(input, "id");
  if (isFail(id)) return id;
  const updated = await deps.executorStore.update(deps.clientId, id, input.patch);
  if (!updated.ok) return fail(updated.message);
  return ok({ executor: updated.executor, revision: updated.revision });
}

/** Tool definitions whose execute() calls executeHubTool. */
export function bindHubChatTools(deps: HubToolDeps): Array<{
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}> {
  return HUB_CHAT_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    execute: async (args) => {
      const result = await executeHubTool(spec.name, args, deps);
      if (result.isError) throw new Error(result.text);
      return JSON.parse(result.text) as unknown;
    },
  }));
}
