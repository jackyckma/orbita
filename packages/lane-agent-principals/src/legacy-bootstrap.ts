import type { Logger } from "@orbita/platform";
import type { AgentPrincipalRepository } from "./repository.js";
import {
  ALL_AGENT_SCOPES,
  LEGACY_FULL_PRINCIPAL_NAME,
} from "./scopes.js";

export type ApiKeyTenantBinding = {
  api_key_id: string;
  client_id: string;
};

/**
 * On first boot with principals enabled, map every active API key to a
 * legacy-full principal per allowed client_id so existing callers keep all scopes.
 */
export async function ensureLegacyFullPrincipals(
  repo: AgentPrincipalRepository,
  bindings: Iterable<ApiKeyTenantBinding>,
  logger: Logger,
): Promise<{ created: number }> {
  let created = 0;
  for (const { api_key_id, client_id } of bindings) {
    const existing = await repo.getPrincipalByApiKeyId(client_id, api_key_id);
    if (existing) {
      continue;
    }
    await repo.createPrincipal({
      client_id,
      kind: "human",
      name: LEGACY_FULL_PRINCIPAL_NAME,
      bound_api_key_id: api_key_id,
      scopes: [...ALL_AGENT_SCOPES],
      mandate_ids: [],
      status: "active",
    });
    created += 1;
  }
  if (created > 0) {
    logger.info(
      { created },
      "agent_principals_legacy_full_bootstrap",
    );
  }
  return { created };
}