import { createMiddleware } from "hono/factory";
import {
  extractBearerToken,
  getAuth,
  isClientIdAllowed,
  resolveApiKeyBearerToken,
  resolveApiKeyById,
  type AuthContext,
  type AuthDb,
} from "@orbita/auth";
import { forbidden, OrbitaError, unauthorized } from "@orbita/platform";
import type { AuthFailGuard } from "@orbita/auth";
import type { OAuthRuntimeConfig } from "../config.js";
import { verifyAccessToken } from "../jwt.js";

export type McpAuthContext = AuthContext & {
  authMethod: "api_key" | "oauth";
};

function mcpUnauthorizedChallenge(config: OAuthRuntimeConfig): OrbitaError {
  return new OrbitaError(
    "unauthorized",
    "OAuth authorization required",
    401,
    undefined,
    {
      "WWW-Authenticate": `Bearer realm="orbita", resource_metadata="${config.prmUrl}", scope="${config.scopes.join(" ")}"`,
    },
  );
}

export function createMcpAuthMiddleware(
  authDb: AuthDb,
  config: OAuthRuntimeConfig,
  authFailGuard?: AuthFailGuard,
) {
  return createMiddleware<{ Variables: { auth: McpAuthContext } }>(
    async (c, next) => {
      const path = c.req.path;
      authFailGuard?.checkBlocked(c, path);
      try {
        const token = extractBearerToken(c.req.header("authorization"));
        if (!token) {
          throw mcpUnauthorizedChallenge(config);
        }

        const oauthClaims = verifyAccessToken(
          token,
          config.signingSecret,
          config.mcpResource,
        );
        if (oauthClaims) {
          const scopes = oauthClaims.scope.split(/\s+/).filter(Boolean);
          if (!scopes.includes("sessions:use")) {
            throw forbidden("Missing required scope: sessions:use");
          }
          if (!oauthClaims.api_key_id) {
            c.set("auth", {
              authMethod: "oauth",
              clientId: oauthClaims.sub,
              apiKey: {
                id: "oauth",
                keyPrefix: "oauth",
                keyHash: "",
                allowedClientIds: [oauthClaims.sub],
                scopes,
                label: null,
                purpose: null,
                rateLimitPerMinute: null,
                expiresAt: null,
                suspendedAt: null,
                revokedAt: null,
                createdAt: new Date(),
              },
            });
            await next();
            return;
          }
          const boundKey = await resolveApiKeyById(authDb, oauthClaims.api_key_id);
          if (!boundKey) {
            throw unauthorized("OAuth bound API key is not active");
          }
          if (!isClientIdAllowed(boundKey, oauthClaims.sub)) {
            throw forbidden("client_id not allowed for this API key");
          }
          c.set("auth", {
            authMethod: "oauth",
            clientId: oauthClaims.sub,
            apiKey: boundKey,
          });
          await next();
          return;
        }

        const apiKey = await resolveApiKeyBearerToken(authDb, token);
        if (!apiKey) {
          throw mcpUnauthorizedChallenge(config);
        }

        const clientId =
          c.req.header("x-orbita-client-id") ??
          c.req.query("client_id") ??
          undefined;
        if (!clientId) {
          throw unauthorized("Missing client_id (header x-orbita-client-id)");
        }
        if (!isClientIdAllowed(apiKey, clientId)) {
          throw forbidden("client_id not allowed for this API key");
        }

        c.set("auth", { authMethod: "api_key", apiKey, clientId });
        await next();
      } catch (err) {
        if (authFailGuard?.isAuthFailureError(err)) {
          try {
            authFailGuard.recordFailure(c, {
              path,
              reason: err instanceof Error ? err.message : "oauth_unauthorized",
              bearerToken: extractBearerToken(c.req.header("authorization")),
            });
          } catch (limitErr) {
            throw limitErr;
          }
        }
        throw err;
      }
    },
  );
}

export function requireMcpScope(scope: string) {
  return createMiddleware<{ Variables: { auth: McpAuthContext } }>(
    async (c, next) => {
      const auth = getAuth(c);
      if (!auth.apiKey.scopes.includes(scope)) {
        throw forbidden(`Missing required scope: ${scope}`);
      }
      await next();
    },
  );
}