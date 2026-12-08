import postgres from "postgres";
import {
  agentPrincipalsFeatureEnabled,
  createAgentPrincipalAdminRoutes,
  externalAgentAuthorKeyIds,
  loadAgentPrincipalsEnv,
  PgAgentPrincipalRepository,
} from "@orbita/agent-principals";
import { decideToolScope, type ScopeMode } from "@orbita/mcp";
import type { Logger } from "@orbita/platform";

export type PrincipalsRuntime = {
  enabled: boolean;
  scopesMode: ScopeMode;
  repo: PgAgentPrincipalRepository | null;
  adminRoutes: ReturnType<typeof createAgentPrincipalAdminRoutes> | null;
};

export function loadPrincipalsRuntime(databaseUrl: string): PrincipalsRuntime {
  const env = loadAgentPrincipalsEnv();
  if (!agentPrincipalsFeatureEnabled(env)) {
    return { enabled: false, scopesMode: "off", repo: null, adminRoutes: null };
  }
  const repo = new PgAgentPrincipalRepository(postgres(databaseUrl, { max: 2 }));
  return {
    enabled: true,
    scopesMode: env.ORBITA_AGENT_SCOPES_MODE ?? "off",
    repo,
    adminRoutes: createAgentPrincipalAdminRoutes(repo),
  };
}

export async function externalKeysFor(
  runtime: PrincipalsRuntime,
  clientId: string,
): Promise<ReadonlySet<string>> {
  if (!runtime.repo) return new Set();
  return externalAgentAuthorKeyIds(await runtime.repo.listPrincipals(clientId));
}

/** Per-request MCP fields. Empty when principals are off, so whoami stays unchanged. */
export async function principalMcpFields(
  runtime: PrincipalsRuntime,
  clientId: string,
  apiKeyId: string,
  logger: Logger,
) {
  if (!runtime.repo) return {};
  const principals = await runtime.repo.listPrincipals(clientId);
  const bound =
    principals.find((row) => row.bound_api_key_id === apiKeyId) ?? null;
  const externalAgentKeyIds = externalAgentAuthorKeyIds(principals);
  const authorizeTool =
    runtime.scopesMode === "off"
      ? undefined
      : async (tool: string, args: unknown) => {
          const decision = decideToolScope({
            mode: runtime.scopesMode,
            principal: bound
              ? { status: bound.status, scopes: bound.scopes }
              : null,
            tool,
            args,
          });
          if (decision.effect === "allow" || !bound || !runtime.repo) {
            return { allow: true as const };
          }
          await runtime.repo.appendAudit({
            client_id: clientId,
            principal_id: bound.id,
            surface: "mcp",
            operation: tool,
            decision: decision.effect === "would-deny" ? "would-deny" : "deny",
            reason_code: decision.reason_code,
          });
          if (decision.effect === "would-deny") {
            logger.info(
              {
                principal_id: bound.id,
                tool,
                would_deny: true,
                reason_code: decision.reason_code,
              },
              "agent_scope_shadow",
            );
            return { allow: true as const };
          }
          return { allow: false as const, message: decision.message };
        };
  return {
    externalAgentKeyIds,
    recordNoteAuthor: true as const,
    authorizeTool,
    principal: bound
      ? {
          id: bound.id,
          kind: bound.kind,
          status: bound.status,
          scopes: bound.scopes,
          mandate_ids: bound.mandate_ids,
        }
      : undefined,
  };
}
