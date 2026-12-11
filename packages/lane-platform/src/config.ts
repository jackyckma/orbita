import { z } from "zod";

export const PlatformEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default("127.0.0.1"),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z.string().url().optional(),
  ORBITA_ADMIN_TOKEN: z.string().min(1).optional(),
  ORBITA_SECRETS_KEY: z.string().min(16).optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
  ORBITA_HTTP_ALLOWED_DOMAINS: z.string().optional(),
  ORBITA_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  ORBITA_WEB_SEARCH_PROVIDER: z.enum(["searxng", "tavily"]).default("searxng"),
  ORBITA_SEARXNG_BASE_URL: z.string().url().optional(),
  ORBITA_PUBLIC_BASE_URL: z.string().url().optional(),
  ORBITA_SANDBOX_DOCKER: z.enum(["0", "1"]).optional(),
  ORBITA_INBOUND_EMAIL_TOKEN: z.string().min(16).optional(),
  ORBITA_INBOUND_CLIENT_ID: z.string().min(1).optional(),
  ORBITA_INBOUND_AGENT_PROFILE: z.string().min(1).optional(),
  ORBITA_INSTANCE_FROM_EMAIL: z.string().email().optional(),
  /** 0 = unlimited. Rolling 24h window per client_id. */
  ORBITA_QUOTA_SESSIONS_PER_DAY: z.coerce.number().int().nonnegative().default(0),
  ORBITA_QUOTA_MESSAGES_PER_DAY: z.coerce.number().int().nonnegative().default(0),
  /** Hub tenant client_id; unset uses deprecated fallback (see resolveHubClientId). */
  ORBITA_HUB_CLIENT_ID: z.string().min(1).optional(),
  /** E-16 tickets lane: unset or not `1` keeps DDL, REST, and MCP ticket tools off. */
  ORBITA_TICKETS_ENABLED: z.enum(["0", "1"]).optional(),
  /** E-17 agent principals: unset or not `1` keeps DDL and principal repository off. */
  ORBITA_AGENT_PRINCIPALS_ENABLED: z.enum(["0", "1"]).optional(),
  /** E-17 scope gate: off | shadow | enforce (default off). */
  ORBITA_AGENT_SCOPES_MODE: z.enum(["off", "shadow", "enforce"]).optional(),
  /**
   * /v1/mcp access log. Unset or `1` logs method names and JSON-RPC outcomes.
   * `0` disables. Empty string is invalid (do not set `ORBITA_MCP_ACCESS_LOG=`).
   */
  ORBITA_MCP_ACCESS_LOG: z.enum(["0", "1"]).optional(),
  /** Comma-separated api_keys.id values that act as human-capable ticket actors (approver gates). */
  ORBITA_TICKETS_FOUNDER_KEY_IDS: z.string().optional(),
  ORBITA_TICKETS_INTEGRATOR_KEY_IDS: z.string().optional(),
  ORBITA_TICKETS_APPROVER_KEY_IDS: z.string().optional(),
  /** JSON map api_keys.id → mandate uuid[] for agent ticket actors (invalid JSON fails startup when tickets enabled). */
  ORBITA_TICKETS_KEY_MANDATES: z.string().optional(),
  /** Per-IP failed-auth attempts before 429 (fixed window). In-memory per process; see docs/site/security.md. */
  ORBITA_AUTH_FAIL_MAX: z.coerce.number().int().positive().default(20),
  ORBITA_AUTH_FAIL_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  /** Trusted reverse-proxy hops for X-Forwarded-For (Zeabur default: 1). */
  ORBITA_TRUSTED_PROXY_HOPS: z.coerce.number().int().nonnegative().default(1),
  /** Failed-auth units added when a scanner decoy path is hit. */
  ORBITA_SCANNER_TRIPWIRE_UNITS: z.coerce.number().int().positive().default(5),
  /** Temporary IP block duration after scanner tripwire. */
  ORBITA_SCANNER_BLOCK_SECONDS: z.coerce.number().int().positive().default(600),
});

export type PlatformEnv = z.infer<typeof PlatformEnvSchema>;

export function loadPlatformEnv(
  source: NodeJS.ProcessEnv = process.env,
): PlatformEnv {
  return PlatformEnvSchema.parse(source);
}
