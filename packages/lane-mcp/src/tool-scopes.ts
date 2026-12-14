import { isAgentScope } from "@orbita/agent-principals";

const TICKET_FUNCTIONS = new Set([
  "dev",
  "infra",
  "support",
  "marketing",
  "sales",
  "ops",
  "research",
]);

type ScopeRule =
  | { kind: "open" }
  | { kind: "scope"; scope: string }
  | { kind: "ticket-write"; from: "ticket" | "function" | "stored" };

/**
 * Required scope for every MCP tool. A test fails when a registered tool
 * is missing from this table. `open` tools stay available to any
 * authenticated caller (whoami / start-here).
 */
export const MCP_TOOL_SCOPES: Record<string, ScopeRule> = {
  orbita_start_here: { kind: "open" },
  orbita_whoami: { kind: "open" },
  memory_list: { kind: "scope", scope: "sessions:use" },
  memory_get: { kind: "scope", scope: "sessions:use" },
  memory_put: { kind: "scope", scope: "sessions:use" },
  note_list: { kind: "scope", scope: "notes:read" },
  note_get: { kind: "scope", scope: "notes:read" },
  note_links: { kind: "scope", scope: "notes:read" },
  note_neighbors: { kind: "scope", scope: "notes:read" },
  note_search: { kind: "scope", scope: "notes:read" },
  note_put: { kind: "scope", scope: "notes:write" },
  note_link: { kind: "scope", scope: "notes:write" },
  project_list: { kind: "scope", scope: "sessions:use" },
  project_get: { kind: "scope", scope: "sessions:use" },
  project_update: { kind: "scope", scope: "sessions:use" },
  portfolio_brief: { kind: "scope", scope: "sessions:use" },
  executor_list: { kind: "scope", scope: "sessions:use" },
  executor_get: { kind: "scope", scope: "sessions:use" },
  trigger_automation: { kind: "scope", scope: "automation:trigger" },
  wake_targets: { kind: "scope", scope: "automation:trigger" },
  dispatch_cursor_agent: { kind: "scope", scope: "dispatch:cursor" },
  dispatch_status: { kind: "scope", scope: "notes:read" },
  github_get_file: { kind: "scope", scope: "github:read" },
  github_list_commits: { kind: "scope", scope: "github:read" },
  github_list_pull_requests: { kind: "scope", scope: "github:read" },
  assist_complete: { kind: "scope", scope: "sessions:use" },
  ticket_list: { kind: "scope", scope: "tickets:read" },
  ticket_get: { kind: "scope", scope: "tickets:read" },
  ticket_claim: { kind: "scope", scope: "tickets:claim" },
  ticket_approve: { kind: "scope", scope: "tickets:approve" },
  ticket_review: { kind: "scope", scope: "tickets:approve" },
  ticket_resolve: { kind: "scope", scope: "tickets:approve" },
  ticket_cancel: { kind: "scope", scope: "tickets:approve" },
  ticket_update_charter: { kind: "scope", scope: "tickets:approve" },
  ticket_create: { kind: "ticket-write", from: "ticket" },
  ticket_propose: { kind: "ticket-write", from: "function" },
  ticket_extend: { kind: "ticket-write", from: "stored" },
  ticket_progress: { kind: "ticket-write", from: "stored" },
  ticket_complete: { kind: "ticket-write", from: "stored" },
  ticket_block: { kind: "ticket-write", from: "stored" },
  ticket_request_decision: { kind: "ticket-write", from: "stored" },
  ticket_comment: { kind: "ticket-write", from: "stored" },
};

export function isStoredTicketWrite(tool: string): boolean {
  const rule = MCP_TOOL_SCOPES[tool];
  return rule?.kind === "ticket-write" && rule.from === "stored";
}

export function readTicketId(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const id = (args as Record<string, unknown>).ticket_id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

export type ScopeMode = "off" | "shadow" | "enforce";

export type ScopePrincipal = {
  status: string;
  scopes: string[];
};

export type ScopeDecision =
  | { effect: "allow" }
  | { effect: "would-deny"; reason_code: string }
  | { effect: "deny"; reason_code: string; message: string };

function readFunction(args: unknown, from: "ticket" | "function"): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  if (from === "function") {
    return typeof record.function === "string" ? record.function : undefined;
  }
  const ticket = record.ticket;
  if (!ticket || typeof ticket !== "object") return undefined;
  const fn = (ticket as Record<string, unknown>).function;
  return typeof fn === "string" ? fn : undefined;
}

function hasTicketWrite(scopes: string[], fn: string | undefined): boolean {
  if (!fn || !TICKET_FUNCTIONS.has(fn)) return false;
  return scopes.includes(`tickets:write:${fn}`);
}

function writeFunction(rule: ScopeRule, args: unknown): string | undefined {
  if (rule.kind !== "ticket-write") return undefined;
  if (rule.from === "stored") return readFunction(args, "function");
  return readFunction(args, rule.from);
}

function concreteScope(rule: ScopeRule, args: unknown): string {
  if (rule.kind === "scope") return rule.scope;
  const fn = rule.kind === "ticket-write" ? writeFunction(rule, args) : undefined;
  if (fn && TICKET_FUNCTIONS.has(fn)) return `tickets:write:${fn}`;
  return "tickets:write:<function>";
}

function holds(rule: ScopeRule, scopes: string[], args: unknown): boolean {
  if (rule.kind === "open") return true;
  if (rule.kind === "scope") return scopes.includes(rule.scope);
  return hasTicketWrite(scopes, writeFunction(rule, args));
}

/**
 * Scope decision for one MCP tool call.
 * Unbound principals (null) are never restricted.
 * `off` does not evaluate.
 * `shadow` reports would-deny and does not block, except a non-active principal.
 */
export function decideToolScope(input: {
  mode: ScopeMode;
  principal: ScopePrincipal | null;
  tool: string;
  args: unknown;
  /** Stored-ticket write whose row could not be loaded. The tool then reports not found. */
  unresolvedStoredTicket?: boolean;
}): ScopeDecision {
  if (input.mode === "off" || input.principal === null) {
    return { effect: "allow" };
  }
  const rule = MCP_TOOL_SCOPES[input.tool];
  if (rule?.kind === "open") {
    return { effect: "allow" };
  }
  if (input.principal.status !== "active") {
    return {
      effect: "deny",
      reason_code: "principal_not_active",
      message: `scope_denied: principal is ${input.principal.status}`,
    };
  }
  if (
    rule?.kind === "ticket-write" &&
    rule.from === "stored" &&
    input.unresolvedStoredTicket
  ) {
    return { effect: "allow" };
  }
  if (!rule) {
    const message = `scope_denied: ${input.tool} has no scope mapping`;
    if (input.mode === "shadow") {
      return { effect: "would-deny", reason_code: "unmapped_tool" };
    }
    return { effect: "deny", reason_code: "unmapped_tool", message };
  }
  if (holds(rule, input.principal.scopes, input.args)) {
    return { effect: "allow" };
  }
  const needed = concreteScope(rule, input.args);
  const message = `scope_denied: ${input.tool} requires ${needed}`;
  if (input.mode === "shadow") {
    return { effect: "would-deny", reason_code: "missing_scope" };
  }
  return { effect: "deny", reason_code: "missing_scope", message };
}

/** Every concrete scope string declared by the tool map is in the vocabulary. */
export function mappedScopeLiterals(): string[] {
  const out: string[] = [];
  for (const rule of Object.values(MCP_TOOL_SCOPES)) {
    if (rule.kind === "scope") out.push(rule.scope);
  }
  return out;
}

export function mappedScopesAreValid(): boolean {
  return mappedScopeLiterals().every((scope) => isAgentScope(scope));
}

/** Resolve a stored ticket's function, then apply the exact write scope. */
export async function decideToolScopeForCall(input: {
  mode: ScopeMode;
  principal: ScopePrincipal | null;
  tool: string;
  args: unknown;
  loadTicketFunction?: (ticketId: string) => Promise<string | null>;
}): Promise<ScopeDecision> {
  let args = input.args;
  let unresolvedStoredTicket = false;
  if (isStoredTicketWrite(input.tool)) {
    const ticketId = readTicketId(input.args);
    const fn =
      ticketId && input.loadTicketFunction
        ? await input.loadTicketFunction(ticketId)
        : null;
    if (fn) {
      const base =
        input.args && typeof input.args === "object" ? input.args : {};
      args = { ...base, function: fn };
    } else {
      unresolvedStoredTicket = true;
    }
  }
  return decideToolScope({
    mode: input.mode,
    principal: input.principal,
    tool: input.tool,
    args,
    unresolvedStoredTicket,
  });
}
