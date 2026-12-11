import { describe, expect, it, vi } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createErrorHandler, createLogger, requestIdMiddleware } from "@orbita/platform";
import * as signalsModule from "./attention-signals.js";
import { createAdminAuthMiddleware } from "./middleware.js";
import { createAdminObservabilityRoutes } from "./observability-routes.js";
import type { AttentionSignals } from "./insights.js";

const quiet: AttentionSignals = {
  credentials: [],
  api_keys: [],
  suspended_key_refs: [],
  failing_runs: [],
  tool_failures_24h: 0,
  tool_failures_prior_6d: 0,
  failover_turns_24h: 0,
  failover_turns_prior_6d: 0,
  budgets: [],
  would_deny_7d: 0,
  inactive_principals: [],
};

function adminApp() {
  const adminDb = { db: {}, sql: vi.fn() } as never;
  const app = new OpenAPIHono();
  const logger = createLogger("test");
  app.onError(createErrorHandler(logger));
  app.use("*", requestIdMiddleware);
  app.use("*", createAdminAuthMiddleware("test-admin-token", "test-secrets-key-32chars!!!!"));
  app.route("/", createAdminObservabilityRoutes(adminDb));
  return app;
}

describe("GET /attention", () => {
  it("returns 403 without admin auth", async () => {
    const res = await adminApp().request("http://localhost/attention");
    expect(res.status).toBe(403);
  });

  it("returns insight sentences and no secret fields", async () => {
    vi.spyOn(signalsModule, "loadAttentionSignals").mockResolvedValue({
      ...quiet,
      would_deny_7d: 3,
      credentials: [
        {
          client_id: "personal-jacky",
          name: "coolify_api",
          expires_at: "2020-01-01T00:00:00.000Z",
        },
      ],
    });
    const res = await adminApp().request("http://localhost/attention", {
      headers: { "x-orbita-admin-token": "test-admin-token" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      generated_at: string;
      insights: Array<{ id: string; severity: string; sentence: string; hint: string }>;
    };
    expect(body.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.insights.map((row) => row.id)).toEqual([
      "credentials-expired",
      "would-deny",
    ]);
    expect(body.insights[0]?.severity).toBe("red");
    expect(body.insights[1]?.sentence).toContain("would-deny");
    const blob = JSON.stringify(body);
    expect(blob).not.toMatch(/secret|ciphertext|key_hash|admin_token/i);
    vi.restoreAllMocks();
  });
});
