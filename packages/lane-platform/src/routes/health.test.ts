import { describe, expect, it } from "vitest";
import { createHealthRoutes } from "./health.js";

describe("GET /health", () => {
  it("stays ok and includes embedding status when a probe is wired", async () => {
    const app = createHealthRoutes("0.0.0-test", {
      embeddingStatus: () => ({
        provider: "openai_compatible",
        configured: false,
        status: "unconfigured",
        model: "(unset)",
        base_url_host: "openrouter.ai",
        reason: "missing_key",
      }),
    });
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      embedding?: { status: string; reason?: string };
    };
    expect(body.status).toBe("ok");
    expect(body.embedding).toEqual({
      provider: "openai_compatible",
      configured: false,
      status: "unconfigured",
      model: "(unset)",
      base_url_host: "openrouter.ai",
      reason: "missing_key",
    });
  });
});
