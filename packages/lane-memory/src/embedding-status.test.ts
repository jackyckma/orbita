import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMemoryEnv } from "./config.js";
import { embedText } from "./embed.js";
import { resetEmbedRateLimitBreakerForTests } from "./embed-breaker.js";
import { setEmbedLogger } from "./embed-log.js";
import {
  embeddingProviderConfigured,
  embeddingStatusSnapshot,
  resetEmbeddingStatusForTests,
} from "./embedding-status.js";

describe("embeddingStatusSnapshot", () => {
  beforeEach(() => {
    resetEmbeddingStatusForTests();
    resetEmbedRateLimitBreakerForTests();
    setEmbedLogger({ warn: () => {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports unconfigured when OpenAI-compatible key or model is missing", () => {
    const missingKey = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_MODEL: "openai/text-embedding-3-small",
    });
    expect(embeddingProviderConfigured(missingKey)).toBe(false);
    expect(embeddingStatusSnapshot(missingKey).status).toBe("unconfigured");
    expect(embeddingStatusSnapshot(missingKey).reason).toBe("missing_key");

    const missingModel = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: "sk-test",
    });
    expect(embeddingStatusSnapshot(missingModel).reason).toBe("missing_model");
    expect(embeddingStatusSnapshot(missingModel).base_url_host).toBe("openrouter.ai");
  });

  it("moves from unknown to degraded after a failed embed, without logging the key", async () => {
    const env = loadMemoryEnv({
      EMBEDDING_PROVIDER: "openai_compatible",
      EMBEDDING_API_KEY: "sk-test-secret",
      EMBEDDING_MODEL: "baai/bge-m3",
      EMBEDDING_BASE_URL: "https://openrouter.ai/api/v1",
    });
    expect(embeddingStatusSnapshot(env)).toMatchObject({
      configured: true,
      status: "unknown",
      model: "baai/bge-m3",
    });

    const warns: string[] = [];
    setEmbedLogger({
      warn: (obj) => warns.push(JSON.stringify(obj)),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    await embedText(env, "hello");

    const snapshot = embeddingStatusSnapshot(env);
    expect(snapshot.status).toBe("degraded");
    expect(snapshot.reason).toBe("network_error");
    expect(warns.join("\n")).not.toContain("sk-test-secret");
  });
});

describe("embedding failure detail", () => {
  it("exposes the provider status code and message on health", async () => {
    const { describeEmbedFailure } = await import("./embed.js");
    expect(
      describeEmbedFailure({ reason: "minimax_status", statusCode: 1004, statusMsg: "login fail" }),
    ).toBe("status_code 1004: login fail");
    expect(describeEmbedFailure({ reason: "http_error", httpStatus: 401 })).toBe("HTTP 401");
    expect(
      describeEmbedFailure({
        reason: "network_error",
        detail: "Request cannot be constructed from a URL that includes credentials: https://u:secret@x/v1",
      }),
    ).toBe("network error");
  });
});
