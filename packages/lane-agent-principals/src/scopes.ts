import type { AgentPrincipal } from "./types.js";

const SCOPE_LITERALS = new Set([
  "tickets:read",
  "tickets:claim",
  "tickets:approve",
  "notes:read",
  "notes:write",
  "github:read",
  "automation:trigger",
  "dispatch:cursor",
  "admin",
  "sessions:use",
]);

const TICKET_WRITE =
  /^tickets:write:(dev|infra|support|marketing|sales|ops|research)$/;

/** True when `scope` is in the E-17 vocabulary (`scopes.schema.json`). */
export function isAgentScope(scope: string): boolean {
  return SCOPE_LITERALS.has(scope) || TICKET_WRITE.test(scope);
}

/** API key ids whose current principal kind is external-agent. */
export function externalAgentAuthorKeyIds(
  principals: Iterable<Pick<AgentPrincipal, "kind" | "bound_api_key_id">>,
): Set<string> {
  const ids = new Set<string>();
  for (const row of principals) {
    if (row.kind === "external-agent") {
      ids.add(row.bound_api_key_id);
    }
  }
  return ids;
}
