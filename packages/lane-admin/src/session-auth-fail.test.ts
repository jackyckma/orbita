import { describe, expect, it } from "vitest";
import { createAuthFailGuard, InMemoryAuthFailStore } from "@orbita/auth";
import { createErrorHandler, createLogger } from "@orbita/platform";
import { createAdminSessionRoutes } from "./routes.js";

describe("admin session auth-fail guard", () => {
  const adminToken = "test-admin-token-32chars-min!!";
  const secretsKey = "test-secrets-key-32chars-min";

  it("counts failed POST /session logins toward per-IP limit", async () => {
    const logger = createLogger("test");
    const store = new InMemoryAuthFailStore();
    const guard = createAuthFailGuard(
      {
        maxFailures: 2,
        windowSeconds: 300,
        trustedProxyHops: 0,
        scannerTripwireUnits: 5,
        scannerBlockSeconds: 600,
      },
      logger,
      store,
    );
    const app = createAdminSessionRoutes(adminToken, secretsKey, guard);
    app.onError(createErrorHandler(logger));

    const ip = "203.0.113.50";
    const postBad = () =>
      app.request("http://localhost/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": ip,
        },
        body: JSON.stringify({ admin_token: "wrong" }),
      });

    expect((await postBad()).status).toBe(403);
    expect((await postBad()).status).toBe(403);
    const limited = await postBad();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });
});