export { createAuthDb, closeAuthDb, schema } from "./db/client.js";
export type { AuthDb } from "./db/client.js";
export {
  apiKeyAuditFields,
  bearerKeyPrefix,
  createApiKey,
  deriveApiKeyState,
  findActiveApiKeyByPlaintext,
  findApiKeyByPlaintextNotRevoked,
  resolveApiKeyBearerToken,
  resolveApiKeyById,
  hashApiKey,
  isApiKeyUnlabelled,
  isClientIdAllowed,
  listApiKeys,
  patchApiKey,
  revokeApiKey,
} from "./services/api-keys.js";
export type {
  ApiKeyLifecycleState,
  ApiKeySummary,
  CreateApiKeyInput,
  CreateApiKeyResult,
  PatchApiKeyInput,
} from "./services/api-keys.js";
export {
  createAuthMiddleware,
  extractBearerToken,
  getAuth,
  requireScope,
} from "./middleware/auth.js";
export { createRateLimitMiddleware } from "./middleware/rate-limit.js";
export type { AuthContext } from "./middleware/auth.js";
export {
  createAdminAuthGuard,
  createAdminRoutes,
} from "./routes/admin.js";
export type { AdminAuthGuard } from "./routes/admin.js";
export {
  OAUTH_PLACEHOLDER_API_KEY_ID,
  formatOAuthGrantApiKeyId,
  isLegacyOAuthPlaceholderApiKeyId,
  isOAuthGrantApiKeyId,
  isPrivilegedTicketKeyId,
} from "./oauth-grant-id.js";
