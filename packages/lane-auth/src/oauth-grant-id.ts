/** Legacy MCP OAuth tokens without a bound key id used this shared placeholder. */
export const OAUTH_PLACEHOLDER_API_KEY_ID = "oauth";

const OAUTH_GRANT_PREFIX = "oauth-grant:";

/** Stable synthetic api_keys.id for an OAuth refresh-token grant row. */
export function formatOAuthGrantApiKeyId(grantRowId: string): string {
  return `${OAUTH_GRANT_PREFIX}${grantRowId}`;
}

export function isLegacyOAuthPlaceholderApiKeyId(apiKeyId: string): boolean {
  return apiKeyId === OAUTH_PLACEHOLDER_API_KEY_ID;
}

export function isOAuthGrantApiKeyId(apiKeyId: string): boolean {
  return apiKeyId.startsWith(OAUTH_GRANT_PREFIX);
}

/**
 * The generic OAuth placeholder must never match founder/integrator allowlists.
 * Per-grant ids (`oauth-grant:<uuid>`) may be listed explicitly.
 */
export function isPrivilegedTicketKeyId(apiKeyId: string): boolean {
  return !isLegacyOAuthPlaceholderApiKeyId(apiKeyId);
}