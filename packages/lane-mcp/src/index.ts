import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CredentialsDb } from "@orbita/credentials";
import type { MemoryDb, MemoryEnv } from "@orbita/memory";
import {
  createNoteLink,
  getMemoryByKey,
  getNoteById,
  getNoteNeighbors,
  listMemories,
  listNoteLinksFrom,
  listNotes,
  searchNotesDetailed,
  upsertMemory,
  upsertNote,
} from "@orbita/memory";
import { z } from "zod";
import { portfolioBrief } from "./portfolio-brief.js";
import {
  executeGithubGetFile,
  executeGithubListCommits,
  executeGithubListPullRequests,
} from "./github-read.js";
import { executeTriggerAutomation } from "./trigger-automation.js";
import { ORBITA_MCP_SERVER_INSTRUCTIONS } from "./mcp-instructions.js";
import {
  HUB_START_HERE_KEY,
  buildStartHereResult,
  type StartHereToolBrief,
} from "./start-here.js";
import { strictToolInputSchema } from "./strict-tool-schema.js";
import { registerTicketMcpTools, type TicketMcpDeps } from "./tickets-mcp.js";
import { buildTicketsWhoamiExtension } from "./whoami-tickets.js";
import type { TicketActorConfig, TicketRepository } from "@orbita/tickets";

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
  /** When true, register ticket_* MCP tools and extend orbita_whoami. */
  ticketsEnabled?: boolean;
  tickets?: {
    repository: TicketRepository;
    actorConfig: TicketActorConfig;
  };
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

  server.registerTool(
    "orbita_start_here",
    {
      title: "Start here",
      description:
        "Call this tool first in every session, before any other Orbita tool. Returns the tenant memory hub/start-here, or a helpful default when that memory is missing, plus a short list of the other tools.",
      inputSchema: z.object({}),
    },
    async () => {
      const memory = await getMemoryByKey(memoryDb, clientId, HUB_START_HERE_KEY);
      return textResult(
        buildStartHereResult({ memory, tools: otherTools() }),
      );
    },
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
    async () => textResult({ memories: await listMemories(memoryDb, clientId) }),
  );

  server.registerTool(
    "memory_get",
    {
      title: "Get memory",
      description: "Read a flat memory entry by key.",
      inputSchema: z.object({ key: z.string().min(1) }),
    },
    async ({ key }) => {
      const content = await getMemoryByKey(memoryDb, clientId, key);
      if (content === null) {
        return {
          content: [{ type: "text" as const, text: `Memory not found: ${key}` }],
          isError: true,
        };
      }
      return textResult({ key, content });
    },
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
    async ({ key, content }) => {
      await upsertMemory(memoryDb, clientId, key, content, memoryEnv);
      return textResult({ key, updated: true });
    },
  );

  server.registerTool(
    "note_list",
    {
      title: "List notes",
      description: "List note ids and titles for the authenticated client.",
      inputSchema: z.object({}),
    },
    async () => textResult({ notes: await listNotes(memoryDb, clientId) }),
  );

  server.registerTool(
    "note_get",
    {
      title: "Get note",
      description: "Read a note by UUID.",
      inputSchema: z.object({ id: z.string().uuid() }),
    },
    async ({ id }) => {
      const note = await getNoteById(memoryDb, clientId, id);
      if (!note) {
        return {
          content: [{ type: "text" as const, text: `Note not found: ${id}` }],
          isError: true,
        };
      }
      return textResult(note);
    },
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
    async ({ id, title, body, frontmatter }) => {
      const note = await upsertNote(
        memoryDb,
        clientId,
        { id, title: title ?? null, body, frontmatter: frontmatter ?? {} },
        memoryEnv,
      );
      return textResult({
        id: note.id,
        title: note.title,
        updated_at: note.updated_at,
      });
    },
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
    async ({ from_id, to_id, rel }) => {
      const link = await createNoteLink(memoryDb, clientId, from_id, to_id, rel);
      return textResult(link);
    },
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
    async ({ query, top_k }) =>
      textResult(
        await searchNotesDetailed(
          memoryDb,
          clientId,
          query,
          memoryEnv,
          top_k ?? memoryEnv.MEMORY_TOP_K ?? 8,
        ),
      ),
  );

  server.registerTool(
    "note_neighbors",
    {
      title: "Note neighbors",
      description: "Graph traverse from a note id (BFS, depth-limited).",
      inputSchema: z.object({
        id: z.string().uuid(),
        depth: z.number().int().min(1).max(5).optional(),
        include_incoming: z.boolean().optional(),
      }),
    },
    async ({ id, depth, include_incoming }) =>
      textResult({
        neighbors: await getNoteNeighbors(memoryDb, clientId, id, {
          depth,
          includeIncoming: include_incoming,
        }),
      }),
  );

  server.registerTool(
    "note_links",
    {
      title: "Note outgoing links",
      description: "List outgoing edges from a note.",
      inputSchema: z.object({ id: z.string().uuid() }),
    },
    async ({ id }) =>
      textResult({ links: await listNoteLinksFrom(memoryDb, clientId, id) }),
  );

  server.registerTool(
    "portfolio_brief",
    {
      title: "Portfolio brief",
      description:
        "Structured portfolio hub brief: collected reports per project, staleness findings for overdue collector lines, and sha chains joining repo/deploy reports. Returns JSON only.",
      inputSchema: z.object({
        since: z
          .string()
          .min(1)
          .describe("ISO-8601 inclusive lower bound on report updated_at"),
        until: z
          .string()
          .optional()
          .describe("ISO-8601 exclusive upper bound (default: now UTC)"),
        project: z
          .string()
          .optional()
          .describe("Optional project slug filter (enabled registry projects only)"),
      }),
    },
    async ({ since, until, project }) => {
      try {
        const brief = await portfolioBrief(
          { clientId, memoryDb },
          { since, until, project },
        );
        return textResult(brief);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "portfolio_brief failed";
        return {
          content: [{ type: "text" as const, text: message }],
          isError: true,
        };
      }
    },
  );

  server.registerTool(
    "trigger_automation",
    {
      title: "Trigger Cursor automation",
      description:
        "On-demand nudge for orbita Maker or Checker Cursor Automations (webhook trigger). Writes an audit note.",
      inputSchema: z.object({
        lane: z.enum(["maker", "checker"]),
        reason: z.string().min(1),
      }),
    },
    async ({ lane, reason }) => {
      const result = await executeTriggerAutomation(
        {
          clientId,
          credentialsDb,
          secretsKey,
          memoryDb,
          memoryEnv,
        },
        { lane, reason },
      );

      if (!result.ok) {
        if (result.kind === "invalid_input") {
          return {
            content: [{ type: "text" as const, text: result.message }],
            isError: true,
          };
        }
        if (result.kind === "credential_missing") {
          return {
            content: [
              {
                type: "text" as const,
                text: `Missing credential: ${result.credential_name}. ${result.message}`,
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text" as const,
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
            },
          ],
          isError: true,
        };
      }

      return textResult({
        outcome: result.outcome,
        note_id: result.note_id,
        credential_name: result.credential_name,
        lane,
        reason,
      });
    },
  );

  server.registerTool(
    "github_get_file",
    {
      title: "Get GitHub file",
      description:
        "Read a file from a GitHub repo (base64-decoded). Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe("owner/repo"),
        path: z.string().min(1),
        ref: z
          .string()
          .optional()
          .describe("Branch, tag, or sha (default: repo default branch)"),
      }),
    },
    async ({ repo, path, ref }) => {
      const result = await executeGithubGetFile(
        { clientId, credentialsDb, secretsKey },
        { repo, path, ref },
      );
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: result.message }],
          isError: true,
        };
      }
      return textResult({
        path: result.path,
        ref: result.ref,
        content: result.content,
        sha: result.sha,
      });
    },
  );

  server.registerTool(
    "github_list_commits",
    {
      title: "List GitHub commits",
      description:
        "List recent commits for a GitHub repo. Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe("owner/repo"),
        branch: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        since: z.string().optional().describe("ISO-8601 date filter"),
      }),
    },
    async ({ repo, branch, limit, since }) => {
      const result = await executeGithubListCommits(
        { clientId, credentialsDb, secretsKey },
        { repo, branch, limit, since },
      );
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: result.message }],
          isError: true,
        };
      }
      return textResult({ commits: result.commits });
    },
  );

  server.registerTool(
    "github_list_pull_requests",
    {
      title: "List GitHub pull requests",
      description:
        "List pull requests for a GitHub repo. Uses the github_read credential.",
      inputSchema: z.object({
        repo: z.string().min(1).describe("owner/repo"),
        state: z.enum(["open", "closed", "all"]).optional(),
      }),
    },
    async ({ repo, state }) => {
      const result = await executeGithubListPullRequests(
        { clientId, credentialsDb, secretsKey },
        { repo, state },
      );
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: result.message }],
          isError: true,
        };
      }
      return textResult({ pull_requests: result.pull_requests });
    },
  );

  if (ticketsOn) {
    const ticketDeps: TicketMcpDeps = {
      clientId,
      apiKeyId: deps.apiKeyId,
      repository: deps.tickets!.repository,
      actorConfig: deps.tickets!.actorConfig,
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
    return registerTool(name, config, cb);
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
