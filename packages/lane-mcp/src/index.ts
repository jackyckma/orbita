import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import { z } from "zod";
import type { ProjectCharterStore } from "@orbita/portfolio";
import { GITHUB_REPO_ARG_DESCRIPTION } from "./github-read.js";
import {
  DISPATCH_CURSOR_AGENT_DESCRIPTION,
  DISPATCH_STATUS_DESCRIPTION,
} from "./dispatch-cursor-agent.js";
import { PORTFOLIO_BRIEF_TOOL_DESCRIPTION } from "./portfolio-brief.js";
import { ORBITA_MCP_SERVER_INSTRUCTIONS } from "./mcp-instructions.js";
import type { StartHereToolBrief } from "./start-here.js";
import {
  executeHubTool,
  toMcpToolResult,
  type HubToolDeps,
} from "./hub-tools.js";
import { strictToolInputSchema } from "./strict-tool-schema.js";
import type { AssistCompleteDeps } from "@orbita/assist";
import { executeAssistComplete } from "./assist-mcp.js";
import { registerTicketMcpTools, type TicketMcpDeps } from "./tickets-mcp.js";
import { buildTicketsWhoamiExtension } from "./whoami-tickets.js";
import type { TicketActorConfig, TicketRepository } from "@orbita/tickets";
import type { ExecutorStore } from "@orbita/portfolio";

export type OrbitaMcpDeps = {
  clientId: string;
  keyPrefix: string;
  keyLabel: string | null;
  apiKeyId: string;
  scopes: string[];
  memoryDb: MemoryDb;
  memoryEnv: MemoryEnv;
  credentialsDb: CredentialsDb;
  secretsKey: string;
  version: string;
  /** Hub tenant. project_update is refused unless clientId matches. */
  hubClientId?: string;
  charters?: ProjectCharterStore;
  /** When true, register ticket_* MCP tools and extend orbita_whoami. */
  ticketsEnabled?: boolean;
  tickets?: {
    repository: TicketRepository;
    actorConfig: TicketActorConfig;
  };
  executorStore?: ExecutorStore;
  /** When set, MCP tools are checked before they run. Absent means no scope gate. */
  authorizeTool?: (
    tool: string,
    args: unknown,
  ) => Promise<{ allow: true } | { allow: false; message: string }>;
  /** Bound principal, included on orbita_whoami only when present. */
  principal?: {
    id: string;
    kind: string;
    status: string;
    scopes: string[];
    mandate_ids: string[];
  };
  /** API key ids of external-agent principals. Absent means no untrusted markers. */
  externalAgentKeyIds?: ReadonlySet<string>;
  /** Record the caller key on note writes. Off unless principals are enabled. */
  recordNoteAuthor?: boolean;
  /** Budgeted LLM suggestions for MyNote (assist_complete). */
  assist?: AssistCompleteDeps;
};

function textResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function registerOrbitaTools(
  server: McpServer,
  deps: OrbitaMcpDeps,
  otherTools: () => StartHereToolBrief[],
) {
  const { clientId, memoryDb, memoryEnv, credentialsDb, secretsKey } = deps;
  const ticketsOn = deps.ticketsEnabled === true && deps.tickets !== undefined;
  const hubDeps: HubToolDeps = {
    clientId,
    memoryDb,
    memoryEnv,
    credentialsDb,
    secretsKey,
    listTools: otherTools,
    hubClientId: deps.hubClientId,
    charters: deps.charters,
    executorStore: deps.executorStore,
    externalAgentKeyIds: deps.externalAgentKeyIds,
    authorApiKeyId: deps.recordNoteAuthor ? deps.apiKeyId : undefined,
    keyLabel: deps.keyLabel,
  };
  const hub = (name: string, args?: unknown) =>
    executeHubTool(name, args ?? {}, hubDeps).then(toMcpToolResult);

  server.registerTool(
    "orbita_start_here",
    {
      title: "Start here",
      description:
        "Call this tool first in every session, before any other Orbita tool. Returns the tenant memory hub/start-here, or a helpful default when that memory is missing, plus a short list of the other tools.",
      inputSchema: z.object({}),
    },
    async () => hub("orbita_start_here"),
  );

  server.registerTool(
    "orbita_whoami",
    {
      title: "Orbita whoami",
      description:
        "Return the authenticated Orbita client_id and API key metadata. When tickets are enabled, includes ticket_role and mandate charter summaries.",
      inputSchema: z.object({}),
    },
    async () => {
      const base = {
        client_id: clientId,
        key_prefix: deps.keyPrefix,
        key_label: deps.keyLabel,
        scopes: deps.scopes,
        ...(deps.principal
          ? {
              principal_id: deps.principal.id,
              principal_kind: deps.principal.kind,
              principal_status: deps.principal.status,
              principal_scopes: deps.principal.scopes,
              mandate_ids: deps.principal.mandate_ids,
            }
          : {}),
      };
      if (!ticketsOn) {
        return textResult(base);
      }
      const ticketWhoami = await buildTicketsWhoamiExtension({
        clientId,
        auth: { apiKey: { id: deps.apiKeyId } },
        actorConfig: deps.tickets!.actorConfig,
        repository: deps.tickets!.repository,
      });
      return textResult({
        ...base,
        ...ticketWhoami,
        ticket_propose_hint:
          "To suggest a change or ask for something, use ticket_propose; never instruct another bot; the integrator answers via ticket_resolve.",
      });
    },
  );

  server.registerTool(
    "memory_list",
    {
      title: "List memories",
      description: "List flat memory keys for the authenticated client.",
      inputSchema: z.object({}),
    },
    async () => hub("memory_list"),
  );

  server.registerTool(
    "memory_get",
    {
      title: "Get memory",
      description: "Read a flat memory entry by key.",
      inputSchema: z.object({ key: z.string().min(1) }),
    },
    async (args) => hub("memory_get", args),
  );

  server.registerTool(
    "memory_put",
    {
      title: "Put memory",
      description: "Upsert a flat memory entry by key.",
      inputSchema: z.object({
        key: z.string().min(1),
        content: z.string(),
      }),
    },
    async (args) => hub("memory_put", args),
  );

  server.registerTool(
    "note_list",
    {
      title: "List notes",
      description:
        "List notes for the authenticated client (id, title, updated_at). Optional filters: frontmatter type, kind, project, read_status, status (equality, case-insensitive); updated_since (ISO, inclusive on updated_at); until (ISO, exclusive upper bound on updated_at, same as REST). Pagination: limit (default 50, max 200) and opaque cursor; response includes next_cursor when more rows exist. Pass include_frontmatter=true to return each note's frontmatter (not body). Ordered by updated_at desc, id tiebreak.",
      inputSchema: z.object({
        type: z.string().optional(),
        kind: z.string().optional(),
        project: z.string().optional(),
        read_status: z.string().optional(),
        status: z.string().optional(),
        updated_since: z.string().optional(),
        until: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        cursor: z.string().optional(),
        include_frontmatter: z.boolean().optional(),
      }),
    },
    async (args) => hub("note_list", args),
  );

  server.registerTool(
    "note_get",
    {
      title: "Get note",
      description: "Read a note by UUID.",
      inputSchema: z.object({ id: z.string().uuid() }),
    },
    async (args) => hub("note_get", args),
  );

  server.registerTool(
    "note_put",
    {
      title: "Put note",
      description: "Create or update a note (pass id to update).",
      inputSchema: z.object({
        id: z.string().uuid().optional(),
        title: z.string().nullable().optional(),
        body: z.string().min(1),
        frontmatter: z.record(z.unknown()).optional(),
      }),
    },
    async (args) => hub("note_put", args),
  );

  server.registerTool(
    "note_link",
    {
      title: "Link notes",
      description: "Create a directed edge between two notes.",
      inputSchema: z.object({
        from_id: z.string().uuid(),
        to_id: z.string().uuid(),
        rel: z.string().min(1),
      }),
    },
    async (args) => hub("note_link", args),
  );

  server.registerTool(
    "note_search",
    {
      title: "Search notes",
      description:
        "Search notes. Uses embeddings when they are available, otherwise keyword match on title and body. The result includes retrieval (vector or keyword) and embedding status.",
      inputSchema: z.object({
        query: z.string().min(1),
        top_k: z.number().int().min(1).max(20).optional(),
      }),
    },
    async (args) => hub("note_search", args),
  );

  server.registerTool(
    "note_neighbors",
    {
      title: "Note neighbors",
      description:
        "Graph traverse from a note id (BFS, depth-limited; service depth cap unchanged). limit default 50 max 100. Neighbors omit body unless include_body=true.",
      inputSchema: z.object({
        id: z.string().uuid(),
        depth: z.number().int().min(1).max(5).optional(),
        include_incoming: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        include_body: z.boolean().optional(),
      }),
    },
    async (args) => hub("note_neighbors", args),
  );

  server.registerTool(
    "note_links",
    {
      title: "Note links",
      description:
        "List edges for a note. direction out (default), in, or both. Pagination: limit (default 50, max 200) and cursor; next_cursor when more rows exist. Links have no body.",
      inputSchema: z.object({
        id: z.string().uuid(),
        direction: z.enum(["out", "in", "both"]).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        cursor: z.string().optional(),
      }),
    },
    async (args) => hub("note_links", args),
  );

  server.registerTool(
    "project_list",
    {
      title: "List project charters",
      description:
        "List this client's project charters. Compact rows: slug, name, priority_tier, autonomy_level, status, temp_boost, and effective_tier. Also returns allocation rules (tier shares, needs-you cap, stop-for-founder categories). Call this before ranking work.",
      inputSchema: z.object({}),
    },
    async () => hub("project_list"),
  );

  server.registerTool(
    "project_get",
    {
      title: "Get project charter",
      description:
        "Read one project charter by slug, including goal, constraints, budget, repos, domains, notes, temp_boost, effective_tier, and the change history (who, why, and what changed).",
      inputSchema: z.object({ slug: z.string().min(1) }),
    },
    async (args) => hub("project_get", args),
  );

  server.registerTool(
    "project_update",
    {
      title: "Update project charter",
      description:
        "Update one project charter. Allowed only for the hub tenant. Requires slug, updated_by (who), and reason (why). Every actual change is appended to the charter history. Pass null for budget_eur_month or temp_boost to clear it. Unknown slugs are not created.",
      inputSchema: z.object({
        slug: z.string().min(1),
        updated_by: z
          .string()
          .min(1)
          .describe("Who is making the change, such as claude, gemini, or orbita-chat"),
        reason: z.string().min(1).describe("Why this change is being made"),
        name: z.string().min(1).optional(),
        kind: z.enum(["product", "infra", "assistant", "experiment", "content"]).optional(),
        goal: z.string().min(1).optional(),
        constraints: z.string().optional(),
        autonomy_level: z.enum(["highest", "high", "normal", "align"]).optional(),
        priority_tier: z.number().int().min(1).max(5).optional(),
        budget_eur_month: z.number().min(0).nullable().optional(),
        repos: z.array(z.string().min(1)).optional().describe("owner/name"),
        domains: z.array(z.string().min(1)).optional().describe("Hostnames"),
        status: z.enum(["active", "paused"]).optional(),
        temp_boost: z
          .object({
            tier: z.number().int().min(1).max(5),
            until: z.string().min(1).describe("YYYY-MM-DD inclusive UTC"),
            reason: z.string().min(1),
          })
          .nullable()
          .optional(),
        notes: z.string().optional(),
      }),
    },
    async (args) => hub("project_update", args),
  );

  server.registerTool(
    "portfolio_brief",
    {
      title: "Portfolio brief",
      description: PORTFOLIO_BRIEF_TOOL_DESCRIPTION,
      inputSchema: z.object({
        since: z
          .string()
          .min(1)
          .optional()
          .describe(
            "ISO-8601 inclusive lower bound on report updated_at. Omit for the last 7 days. Example: 2026-12-04T00:00:00.000Z. Words like today or 7d are rejected.",
          ),
        until: z
          .string()
          .optional()
          .describe("ISO-8601 exclusive upper bound (default: now UTC)"),
        project: z
          .string()
          .optional()
          .describe("Optional project slug filter (enabled registry projects only)"),
        detail: z
          .enum(["compact", "full"])
          .optional()
          .describe(
            "compact (default) or full. full is for drilling into one project and is much larger.",
          ),
      }),
    },
    async (args) => hub("portfolio_brief", args),
  );

  server.registerTool(
    "trigger_automation",
    {
      title: "Trigger automation wake",
      description:
        "On-demand webhook wake for Cursor repo Maker/Checker automations (default repo orbita) or Grok bots. Writes an audit note.",
      inputSchema: z.object({
        lane: z
          .enum(["maker", "checker"])
          .optional()
          .describe("Required for cursor automations"),
        repo: z
          .string()
          .min(1)
          .optional()
          .describe("Repo slug for cursor automations (default orbita)"),
        executor: z
          .enum(["cursor", "grok"])
          .optional()
          .describe("Default cursor; use grok for Grok bot webhooks"),
        target: z
          .string()
          .min(1)
          .optional()
          .describe("Grok bot target slug when executor is grok"),
        reason: z.string().min(1),
      }),
    },
    async (args) => hub("trigger_automation", args),
  );

  server.registerTool(
    "wake_targets",
    {
      title: "List wake targets",
      description:
        "List configured webhook wake credentials (names and last triggered time only; never URLs or secrets).",
      inputSchema: z.object({}),
    },
    async (args) => hub("wake_targets", args),
  );

  server.registerTool(
    "dispatch_cursor_agent",
    {
      title: "Dispatch Cursor agent",
      description: DISPATCH_CURSOR_AGENT_DESCRIPTION,
      inputSchema: z.object({
        repo: z
          .string()
          .min(1)
          .max(80)
          .describe("Portfolio project slug, for example mynote"),
        task: z
          .string()
          .min(1)
          .max(4000)
          .describe("Plain-language instruction. Orbita appends guardrails and chooses the model."),
        kind: z
          .enum(["scoped", "research", "debug"])
          .optional()
          .describe("Default scoped. research and debug use grok-4.7; scoped uses composer-2.5."),
        pr_url: z
          .string()
          .min(1)
          .max(300)
          .optional()
          .describe("Optional GitHub pull request URL. The agent works on that PR branch."),
        reason: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe("Optional short reason stored on the audit note."),
      }),
    },
    async (args) => hub("dispatch_cursor_agent", args),
  );

  server.registerTool(
    "dispatch_status",
    {
      title: "Dispatch status",
      description: DISPATCH_STATUS_DESCRIPTION,
      inputSchema: z.object({
        agent_id: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe("Cursor agent id. Omit to list today's dispatches."),
      }),
    },
    async (args) => hub("dispatch_status", args),
  );

  server.registerTool(
    "github_get_file",
    {
      title: "Get GitHub file",
      description:
        "Read a file from a GitHub repo (base64-decoded). Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe(GITHUB_REPO_ARG_DESCRIPTION),
        path: z.string().min(1),
        ref: z
          .string()
          .optional()
          .describe("Branch, tag, or sha (default: repo default branch)"),
      }),
    },
    async (args) => hub("github_get_file", args),
  );

  server.registerTool(
    "github_list_commits",
    {
      title: "List GitHub commits",
      description:
        "List recent commits for a GitHub repo. Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe(GITHUB_REPO_ARG_DESCRIPTION),
        branch: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        since: z.string().optional().describe("ISO-8601 date filter"),
      }),
    },
    async (args) => hub("github_list_commits", args),
  );

  server.registerTool(
    "github_list_pull_requests",
    {
      title: "List GitHub pull requests",
      description:
        "List pull requests for a GitHub repo. repo is owner/name (example jackyckma/orbita), not a project slug. state is open, closed, or all; omit for open. Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe(GITHUB_REPO_ARG_DESCRIPTION),
        state: z
          .enum(["open", "closed", "all"])
          .optional()
          .describe("open, closed, or all. Omit for open."),
      }),
    },
    async (args) => hub("github_list_pull_requests", args),
  );

  server.registerTool(
    "executor_list",
    {
      title: "List executors",
      description:
        "List this client's executor capability table (git seed plus hub updates). Pull executors poll on their cadence and exit when ticket_list is empty. Push executors are started by how_to_push. Optional hub quota estimates (quota_remaining, quota_resets_at, quota_estimated_at) are omitted when unset.",
      inputSchema: z.object({
        status: z.enum(["active", "planned", "disabled"]).optional(),
        capability: z
          .enum(["code", "docs", "research", "browse", "content", "ops"])
          .optional(),
      }),
    },
    async (args) => hub("executor_list", args),
  );

  server.registerTool(
    "executor_get",
    {
      title: "Get executor",
      description:
        "Read one executor by id, including hub update history (before/after for each changed field, same shape as a charter change). Optional quota_remaining, quota_resets_at, and quota_estimated_at are hub-written estimates omitted when unset.",
      inputSchema: z.object({
        id: z.string().min(1),
      }),
    },
    async (args) => hub("executor_get", args),
  );

  server.registerTool(
    "assist_complete",
    {
      title: "Assist complete (suggestions only)",
      description:
        "MyNote-style AI suggestions via Orbita (format markdown, tags, link titles, or title options). Never writes notes — returns structured JSON only. Respects ORBITA_ASSIST_MONTHLY_BUDGET_EUR.",
      inputSchema: z.object({
        task: z.enum(["format", "tags", "links", "title"]),
        text: z.string().min(1).max(20_000),
        context: z
          .object({
            note_titles: z.array(z.string()).max(80).optional(),
            tags: z.array(z.string()).max(120).optional(),
          })
          .optional(),
        caller: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe('Label for usage ledger source, e.g. "mynote"'),
      }),
    },
    async (args) => {
      const result = await executeAssistComplete(deps.assist, args);
      return toMcpToolResult(result);
    },
  );

  if (ticketsOn) {
    const ticketDeps: TicketMcpDeps = {
      clientId,
      apiKeyId: deps.apiKeyId,
      repository: deps.tickets!.repository,
      actorConfig: deps.tickets!.actorConfig,
      externalAgentKeyIds: deps.externalAgentKeyIds,
    };
    registerTicketMcpTools(server, ticketDeps);
  }
}

type ListToolsHandlerResult = {
  tools?: Array<{
    name?: string;
    description?: string;
    inputSchema?: unknown;
  }>;
};

function installStrictToolSchemas(server: McpServer): void {
  const handlers = (
    server.server as unknown as {
      _requestHandlers: Map<
        string,
        (request: unknown, extra: unknown) => Promise<ListToolsHandlerResult>
      >;
    }
  )._requestHandlers;
  const original = handlers.get("tools/list");
  if (!original) {
    throw new Error("tools/list handler missing");
  }
  handlers.set("tools/list", async (request, extra) => {
    const result = await original(request, extra);
    return {
      ...result,
      tools: (result.tools ?? []).map((tool) => {
        const description =
          typeof tool.description === "string" ? tool.description.trim() : "";
        return {
          ...tool,
          description: description || `Orbita tool ${tool.name ?? "tool"}`,
          inputSchema: strictToolInputSchema(tool.inputSchema),
        };
      }),
    };
  });
}

export function createOrbitaMcpServer(deps: OrbitaMcpDeps): McpServer {
  const server = new McpServer(
    { name: "orbita", version: deps.version },
    { instructions: ORBITA_MCP_SERVER_INSTRUCTIONS },
  );
  const briefs: StartHereToolBrief[] = [];
  // Ticket tools call server.registerTool too, so the catalog has to wrap the method.
  const registerTool = server.registerTool.bind(server);
  server.registerTool = ((
    name: string,
    config: { description?: string },
    cb: Parameters<typeof registerTool>[2],
  ) => {
    const description =
      typeof config.description === "string" ? config.description.trim() : "";
    if (!description) {
      throw new Error(`MCP tool ${name} is missing a description`);
    }
    briefs.push({ name, description });
    if (!deps.authorizeTool) {
      return registerTool(name, config, cb);
    }
    const call = cb as (args: unknown, extra: unknown) => Promise<unknown>;
    return registerTool(name, config, (async (args: unknown, extra: unknown) => {
      const decision = await deps.authorizeTool!(name, args);
      if (!decision.allow) {
        return {
          content: [{ type: "text" as const, text: decision.message }],
          isError: true,
        };
      }
      return call(args, extra);
    }) as typeof cb);
  }) as typeof server.registerTool;
  registerOrbitaTools(server, deps, () =>
    briefs.filter((tool) => tool.name !== "orbita_start_here"),
  );
  installStrictToolSchemas(server);
  return server;
}

/**
 * MCP-Protocol-Version 2026-07-28 is the stateless revision current clients
 * send on every POST, with no initialize. The v1 streamable transport
 * rejects any value outside its legacy list with HTTP 400 before the
 * method runs. Dropping only this known modern value lets the stateless
 * handler answer the JSON-RPC method. Any other unknown value is left
 * untouched so the transport still returns 400.
 *
 * defer: native 2026-07-28 (server/discover, resultType, cache hints).
 * upgrade: @modelcontextprotocol/server createMcpHandler when tool
 * registration moves to that SDK.
 */
const MODERN_PROTOCOL_VERSION_SERVED_AS_LEGACY = "2026-07-28";

function requestForStatelessTransport(request: Request): Request {
  const header = request.headers.get("mcp-protocol-version");
  if (header === null || header.trim() !== MODERN_PROTOCOL_VERSION_SERVED_AS_LEGACY) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.delete("mcp-protocol-version");
  return new Request(request, { headers });
}

export {
  bindHubChatTools,
  executeHubTool,
  HUB_CHAT_TOOL_NAMES,
  HUB_CHAT_TOOL_SPECS,
  toMcpToolResult,
} from "./hub-tools.js";
export type { HubChatToolSpec, HubToolDeps, HubToolResult } from "./hub-tools.js";
export { HUB_START_HERE_KEY, buildStartHereResult } from "./start-here.js";
export {
  decideToolScope,
  decideToolScopeForCall,
  MCP_TOOL_SCOPES,
} from "./tool-scopes.js";
export type { ScopeDecision, ScopeMode, ScopePrincipal } from "./tool-scopes.js";

export function createOrbitaMcpHandler(deps: OrbitaMcpDeps) {
  return async (request: Request): Promise<Response> => {
    const server = createOrbitaMcpServer(deps);

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    return transport.handleRequest(requestForStatelessTransport(request));
  };
}
