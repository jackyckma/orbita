import { formatOAuthGrantApiKeyId } from "@orbita/auth";

/** Access-token and refresh-token `api_key_id` stored for one OAuth grant. */
export function oauthTokenIdentityApiKeyId(
  consentApiKeyId: string | null | undefined,
  refreshRowId: string,
): string {
  const trimmed = consentApiKeyId?.trim();
  if (trimmed) {
    return trimmed;
  }
  return formatOAuthGrantApiKeyId(refreshRowId);
}