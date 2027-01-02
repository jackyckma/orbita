import postgres from "postgres";
import {
  agentPrincipalsFeatureEnabled,
  createAgentPrincipalAdminRoutes,
  ensureLegacyFullPrincipals,
  externalAgentAuthorKeyIds,
  loadAgentPrincipalsEnv,
  PgAgentPrincipalRepository,
  type ApiKeyTenantBinding,
} from "@orbita/agent-principals";
import { decideToolScopeForCall, type ScopeMode } from "@orbita/mcp";
import type { Logger } from "@orbita/platform";
import {
  actorConfigWithPrincipalMandates,
  type TicketActorConfig,
} from "@orbita/tickets";

export type PrincipalsRuntime = {
  enabled: boolean;
  scopesMode: ScopeMode;
  repo: PgAgentPrincipalRepository | null;
  adminRoutes: ReturnType<typeof createAgentPrincipalAdminRoutes> | null;
};

export async function bootstrapLegacyFullPrincipals(
  runtime: PrincipalsRuntime,
  bindings: Iterable<ApiKeyTenantBinding>,
  logger: Logger,
): Promise<void> {
  if (!runtime.repo) {
    return;
  }
  await ensureLegacyFullPrincipals(runtime.repo, bindings, logger);
}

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

export type BoundPrincipal = {
  id: string;
  kind: string;
  status: string;
  scopes: string[];
  mandate_ids: string[];
};

/** null = no principal row. An array replaces ORBITA_TICKETS_KEY_MANDATES for this key. */
export async function principalMandateIds(
  runtime: PrincipalsRuntime,
  clientId: string,
  apiKeyId: string,
): Promise<readonly string[] | null> {
  if (!runtime.repo) return null;
  const row = await runtime.repo.getPrincipalByApiKeyId(clientId, apiKeyId);
  if (!row) return null;
  return row.status === "active" ? row.mandate_ids : [];
}

export function overlayPrincipalMandates(
  config: TicketActorConfig,
  apiKeyId: string,
  mandateIds: readonly string[] | null,
): TicketActorConfig {
  if (mandateIds === null) return config;
  return actorConfigWithPrincipalMandates(config, apiKeyId, mandateIds);
}

export async function authorizeAgentTool(input: {
  runtime: PrincipalsRuntime;
  clientId: string;
  apiKeyId: string;
  tool: string;
  args: unknown;
  logger: Logger;
  bound: BoundPrincipal | null;
  loadTicketFunction?: (ticketId: string) => Promise<string | null>;
  surface?: "mcp" | "rest";
}): Promise<{ allow: true } | { allow: false; message: string }> {
  if (input.runtime.scopesMode === "off" || !input.runtime.repo) {
    return { allow: true };
  }
  const decision = await decideToolScopeForCall({
    mode: input.runtime.scopesMode,
    principal: input.bound
      ? { status: input.bound.status, scopes: input.bound.scopes }
      : null,
    tool: input.tool,
    args: input.args,
    loadTicketFunction: input.loadTicketFunction,
  });
  if (decision.effect === "allow" || !input.bound) {
    return { allow: true };
  }
  await input.runtime.repo.appendAudit({
    client_id: input.clientId,
    principal_id: input.bound.id,
    surface: input.surface ?? "mcp",
    operation: input.tool,
    decision: decision.effect === "would-deny" ? "would-deny" : "deny",
    reason_code: decision.reason_code,
  });
  if (decision.effect === "would-deny") {
    input.logger.info(
      {
        principal_id: input.bound.id,
        tool: input.tool,
        would_deny: true,
        reason_code: decision.reason_code,
      },
      "agent_scope_shadow",
    );
    return { allow: true };
  }
  return { allow: false, message: decision.message };
}

/** Per-request MCP fields. Empty when principals are off, so whoami stays unchanged. */
export async function principalMcpFields(
  runtime: PrincipalsRuntime,
  clientId: string,
  apiKeyId: string,
  logger: Logger,
  loadTicketFunction?: (ticketId: string) => Promise<string | null>,
) {
  if (!runtime.repo) return {};
  const principals = await runtime.repo.listPrincipals(clientId);
  const bound =
    principals.find((row) => row.bound_api_key_id === apiKeyId) ?? null;
  const externalAgentKeyIds = externalAgentAuthorKeyIds(principals);
  const principal: BoundPrincipal | undefined = bound
    ? {
        id: bound.id,
        kind: bound.kind,
        status: bound.status,
        scopes: bound.scopes,
        mandate_ids: bound.mandate_ids,
      }
    : undefined;
  const authorizeTool =
    runtime.scopesMode === "off"
      ? undefined
      : async (tool: string, args: unknown) =>
          authorizeAgentTool({
            runtime,
            clientId,
            apiKeyId,
            tool,
            args,
            logger,
            bound: principal ?? null,
            loadTicketFunction,
            surface: "mcp",
          });
  return {
    externalAgentKeyIds,
    recordNoteAuthor: true as const,
    authorizeTool,
    principal,
    mandateIds: bound
      ? bound.status === "active"
        ? bound.mandate_ids
        : []
      : null,
  };
}
