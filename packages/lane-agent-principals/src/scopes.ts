import type { AgentPrincipal } from "./types.js";

const TICKET_WRITE_FUNCTIONS = [
  "dev",
  "infra",
  "support",
  "marketing",
  "sales",
  "ops",
  "research",
] as const;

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

/** Full E-17 scope vocabulary for built-in legacy-full principals. */
export const ALL_AGENT_SCOPES: readonly string[] = [
  ...SCOPE_LITERALS,
  ...TICKET_WRITE_FUNCTIONS.map((fn) => `tickets:write:${fn}`),
];

/** Default scopes when admin creates an external-agent without an explicit list. */
export const EXTERNAL_AGENT_DEFAULT_SCOPES: readonly string[] = [
  "tickets:read",
  "tickets:claim",
  "notes:read",
  "sessions:use",
];

export const LEGACY_FULL_PRINCIPAL_NAME = "legacy-full";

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
