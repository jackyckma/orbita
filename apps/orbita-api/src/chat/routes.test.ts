import {
  ADMIN_SESSION_COOKIE,
  createAdminAuthMiddleware,
  createAdminSessionToken,
} from "@orbita/admin";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createErrorHandler, createLogger } from "@orbita/platform";
import type { SessionRow } from "@orbita/sessions";
import { describe, expect, it, vi } from "vitest";
import { createChatConsoleRoutes } from "./console.js";
import { createChatRoutes, type ChatDeps } from "./routes.js";
import { chatTurnProgress } from "./turn.js";

const TOKEN = "admin-token";
const SECRETS = "secrets-key-16chars";
const CONV = "11111111-1111-4111-8111-111111111111";

function session(): SessionRow {
  return {
    id: CONV,
    clientId: "personal-jacky",
    agentProfileId: "orbita-chat",
    profileSnapshot: {
      id: "orbita-chat",
      description: "chat",
      model: { provider: "anthropic", model: "claude-sonnet-4-6" },
      system_prompt: "你是助理",
      skills: [],
      allowed_tools: ["web_search"],
      skill_contents: {},
      bound_at: "2026-12-08T00:00:00.000Z",
    },
    status: "active",
    tokenCountEstimate: 1,
    contextSummary: null,
    createdAt: new Date("2026-12-08T00:00:00.000Z"),
    updatedAt: new Date("2026-12-08T00:00:00.000Z"),
    endedAt: null,
  };
}

function deps(overrides: Partial<ChatDeps> = {}): ChatDeps {
  return {
    clientId: "personal-jacky",
    budgetEur: 20,
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    agentEnv: { ANTHROPIC_MODEL: "claude-sonnet-4-6", MINIMAX_MODEL: "MiniMax-M3" },
    providerPref: undefined,
    readStartHere: async () => null,
    listConversations: async () => [],
    createConversation: async () => {
      throw new Error("not used");
    },
    getConversation: async () => ({ session: session(), messages: [] }),
    deleteConversation: async () => undefined,
    monthSpendEur: async () => 0,
    postMessage: async () => {
      throw new Error("should not run");
    },
    ...overrides,
  };
}

function buildApp(chat: ChatDeps) {
  const app = new OpenAPIHono();
  app.onError(createErrorHandler(createLogger("test")));
  const guarded = new OpenAPIHono();
  guarded.use("*", createAdminAuthMiddleware(TOKEN, SECRETS));
  guarded.route("/", createChatRoutes(chat));
  app.route("/v1/chat", guarded);
  app.route("/", createChatConsoleRoutes());
  return app;
}

describe("Orbita Chat auth", () => {
  it("rejects conversation routes without the admin session", async () => {
    const res = await buildApp(deps()).request("/v1/chat/conversations");
    expect(res.status).toBe(403);
  });

  it("accepts the admin token header and the admin session cookie", async () => {
    const header = await buildApp(deps()).request("/v1/chat/conversations", {
      headers: { "x-orbita-admin-token": TOKEN },
    });
    expect(header.status).toBe(200);
    expect(await header.json()).toEqual({ conversations: [] });

    const cookie = createAdminSessionToken(SECRETS);
    const session = await buildApp(deps()).request("/v1/chat/conversations", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=${cookie}` },
    });
    expect(session.status).toBe(200);
  });

  it("serves the phone page without putting a token in the URL", async () => {
    const res = await buildApp(deps()).request("/chat");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Orbita Chat");
    expect(html).toContain("/chat/chat.js");
    expect(html).not.toContain("admin_token=");
    const script = await buildApp(deps()).request("/chat/chat.js");
    expect(script.status).toBe(200);
    const source = await script.text();
    expect(source).not.toContain("location.search");
    expect(source).not.toContain("URLSearchParams");
    expect(source).toContain("compositionstart");
    expect(source).toContain("shouldSendOnEnter");
    const guard = await buildApp(deps()).request("/chat/composer-guard.js");
    expect(guard.status).toBe(200);
    expect(await guard.text()).toContain("isComposing");
  });
});

describe("Orbita Chat budget cap", () => {
  it("refuses the turn before the model runs when the month would exceed the cap", async () => {
    const postMessage = vi.fn();
    const res = await buildApp(
      deps({
        budgetEur: 20,
        monthSpendEur: async () => 20,
        postMessage,
      }),
    ).request(`/v1/chat/conversations/${CONV}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-orbita-admin-token": TOKEN,
      },
      body: JSON.stringify({ text: "香港見" }),
    });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("quota_exceeded");
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe("Orbita Chat progress stream", () => {
  const posted = {
    execution_meta: {
      model_used: "claude-sonnet-4-6",
      provider: "anthropic",
      failover_occurred: false,
    },
    user_message: {
      id: "u",
      role: "user",
      input: { type: "text" as const, text: "今日重點" },
      created_at: "2026-12-11T12:00:00.000Z",
    },
    assistant_message: {
      id: "a",
      role: "assistant",
      output: { natural_language: "三句重點。", structured: { reply: "三句重點。" } },
      created_at: "2026-12-11T12:00:01.000Z",
    },
  };

  it("streams tool events and then the final answer", async () => {
    const res = await buildApp(
      deps({
        postMessage: async () => {
          await chatTurnProgress.getStore()?.onTool?.({ name: "portfolio_brief", success: false });
          await chatTurnProgress.getStore()?.onTool?.({ name: "memory_get", success: true });
          return posted;
        },
      }),
    ).request(`/v1/chat/conversations/${CONV}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-orbita-admin-token": TOKEN,
      },
      body: JSON.stringify({ text: "今日重點" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("event: status");
    expect(body).toContain("portfolio_brief");
    expect(body).toContain("event: done");
    expect(body).toContain("三句重點。");
    const script = await buildApp(deps()).request("/chat/sse-parse.js");
    expect(script.status).toBe(200);
  });

  it("streams an error event when the turn fails", async () => {
    const res = await buildApp(
      deps({
        postMessage: async () => {
          throw new Error("模型沒有回應");
        },
      }),
    ).request(`/v1/chat/conversations/${CONV}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-orbita-admin-token": TOKEN,
      },
      body: JSON.stringify({ text: "今日重點" }),
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("event: error");
    expect(body).toContain("模型沒有回應");
  });
});
