import { getNoteById, type MemoryDb } from "@orbita/memory";
import {
  executeHubTool,
  HUB_CHAT_TOOL_SPECS,
  type HubChatToolSpec,
  type HubToolDeps,
} from "@orbita/mcp";
import { noteFrontmatterIsPrivate, POE_PRIVATE_NOTE, redactPoeToolPayload } from "./privacy.js";

/** Hub chat tools except writes that are not part of this Poe surface. */
const EXCLUDED = new Set(["trigger_automation", "executor_update"]);

export function poeHubToolSpecs(): HubChatToolSpec[] {
  return HUB_CHAT_TOOL_SPECS.filter((spec) => !EXCLUDED.has(spec.name));
}

export type PoeFunctionTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type PoeToolCatalog = {
  definitions: PoeFunctionTool[];
  execute: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
};

const NOTE_READS = new Set(["note_get", "note_links", "note_neighbors"]);
const NOTE_LISTS = new Set(["note_list", "note_search", "note_neighbors", "note_links"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * defer: ticket_* schemas and handlers live on the MCP server and need an API-key actor.
 * upgrade: pass that registry in when ORBITA_TICKETS_ENABLED=1 and Poe has a hub founder key.
 */
export function createPoeHubTools(deps: HubToolDeps): PoeToolCatalog {
  const specs = poeHubToolSpecs();
  const definitions: PoeFunctionTool[] = specs.map((spec) => ({
    type: "function",
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    },
  }));
  const known = new Set(specs.map((spec) => spec.name));
  const hubDeps: HubToolDeps = {
    ...deps,
    allowExecutorUpdate: false,
    listTools: () => specs.map((spec) => ({ name: spec.name, description: spec.description })),
  };

  return {
    definitions,
    execute: (name, args) => executePoeTool(name, args, hubDeps, known, deps.memoryDb),
  };
}

async function noteIsPrivate(memoryDb: MemoryDb, clientId: string, id: string): Promise<boolean> {
  const note = await getNoteById(memoryDb, clientId, id);
  return note ? noteFrontmatterIsPrivate(note.frontmatter) : false;
}

async function executePoeTool(
  name: string,
  args: Record<string, unknown>,
  deps: HubToolDeps,
  known: Set<string>,
  memoryDb: MemoryDb,
): Promise<{ text: string; isError: boolean }> {
  if (!known.has(name)) return { text: `Unknown tool: ${name}`, isError: true };

  if (name === "note_put") {
    const frontmatter = asRecord(args.frontmatter);
    if (frontmatter && noteFrontmatterIsPrivate(frontmatter)) {
      return { text: POE_PRIVATE_NOTE, isError: true };
    }
    if (typeof args.id === "string" && (await noteIsPrivate(memoryDb, deps.clientId, args.id))) {
      return { text: POE_PRIVATE_NOTE, isError: true };
    }
  }

  if (NOTE_READS.has(name) && typeof args.id === "string") {
    if (await noteIsPrivate(memoryDb, deps.clientId, args.id)) {
      return { text: POE_PRIVATE_NOTE, isError: true };
    }
  }

  const result = await executeHubTool(name, args, deps);
  if (result.isError || !NOTE_LISTS.has(name)) {
    return { text: result.text, isError: result.isError };
  }
  const cache = new Map<string, boolean>();
  const text = await redactPoeToolPayload(result.text, async (id) => {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const hidden = await noteIsPrivate(memoryDb, deps.clientId, id);
    cache.set(id, hidden);
    return hidden;
  });
  return { text, isError: false };
}
