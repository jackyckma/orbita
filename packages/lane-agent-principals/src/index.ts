export {
  agentPrincipalsFeatureEnabled,
  loadAgentPrincipalsEnv,
  AgentPrincipalsEnvSchema,
  type AgentPrincipalsEnv,
} from "./config.js";
export { createAgentPrincipalAdminRoutes } from "./admin-routes.js";
export {
  ALL_AGENT_SCOPES,
  EXTERNAL_AGENT_DEFAULT_SCOPES,
  LEGACY_FULL_PRINCIPAL_NAME,
  externalAgentAuthorKeyIds,
  isAgentScope,
} from "./scopes.js";
export {
  ensureLegacyFullPrincipals,
  type ApiKeyTenantBinding,
} from "./legacy-bootstrap.js";
export { FakeAgentPrincipalRepository } from "./fake-repository.js";
export { PgAgentPrincipalRepository } from "./pg-repository.js";
export type { AgentPrincipalRepository } from "./repository.js";
export type {
  AgentAuditEvent,
  AgentPrincipal,
  AppendAuditInput,
  AuditDecision,
  AuditSurface,
  CreatePrincipalInput,
  ListAuditQuery,
  PrincipalKind,
  PrincipalStatus,
  UpdatePrincipalPatch,
} from "./types.js";
