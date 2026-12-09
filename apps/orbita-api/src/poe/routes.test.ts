import { Hono } from "hono";
import type { AgentProfileSnapshot } from "@orbita/profiles";
import type { SessionRow } from "@orbita/sessions";
import { describe, expect, it, vi } from "vitest";
import { CHAT_ALLOWED_TOOLS } from "../chat/profile.js";
import type { ChatDeps } from "../chat/routes.js";
import { bearerMatches, isPoeBotEnabled, parsePoeAllowedUserIds } from "./auth.js";
import { mountPoeBot, POE_INTRODUCTION_MESSAGE, type PoeDeps } from "./routes.js";
import { createMemoryPoeLinkStore } from "./store.js";

const KEY = "k".repeat(32);
const USER = "u-founder0123456789abcdef012345";
const OTHER = "u-someone0123456789abcdef012345";
const SESSION = "11111111-1111-4111-8111-111111111111";
const CONV = "c-abcdefghijklmnopqrstuvwxyz012345";
const MSG = "m-abcdefghijklmnopqrstuvwxyz012345";

function session(): SessionRow {
  return {
    id: SESSION,
    clientId: "personal-jacky",
    agentProfileId: "orbita-chat",
    profileSnapshot: {
      id: "orbita-chat",
      description: "chat",
      model: { provider: "anthropic", model: "claude-sonnet-4-6" },
      system_prompt: "你是助理。預設以繁體中文回答。",
      skills: [],
      allowed_tools: [...CHAT_ALLOWED_TOOLS],
      skill_contents: {},
      bound_at: "2026-12-09T00:00:00.000Z",
    },
    status: "active",
    tokenCountEstimate: 1,
    contextSummary: null,
    createdAt: new Date("2026-12-09T00:00:00.000Z"),
    updatedAt: new Date("2026-12-09T00:00:00.000Z"),
    endedAt: null,
  };
}

function chatDeps(overrides: Partial<ChatDeps> = {}): ChatDeps {
  return {
    clientId: "personal-jacky",
    budgetEur: 20,
    now: () => new Date("2026-12-09T12:00:00.000Z"),
    agentEnv: { ANTHROPIC_MODEL: "claude-sonnet-4-6", MINIMAX_MODEL: "MiniMax-M3" },
    providerPref: undefined,
    readStartHere: async () => "hub 開場",
    listConversations: async () => [],
    createConversation: async () => ({
      id: SESSION,
      title: "新對話",
      created_at: "2026-12-09T00:00:00.000Z",
      updated_at: "2026-12-09T00:00:00.000Z",
    }),
    getConversation: async () => ({
      session: session(),
      messages: [
        {
          id: "a1",
          sessionId: SESSION,
          sequence: 2,
          role: "assistant",
          input: null,
          output: { natural_language: "你好", structured: { reply: "你好" } },
          executionMeta: null,
          createdAt: new Date("2026-12-09T00:00:00.000Z"),
        },
      ],
    }),
    deleteConversation: async () => undefined,
    monthSpendEur: async () => 0,
    postMessage: async () => ({
      execution_meta: {
        model_used: "claude-sonnet-4-6",
        provider: "anthropic",
        failover_occurred: false,
      },
      user_message: {
        id: "u1",
        role: "user",
        input: { type: "text", text: "香港見" },
        created_at: "2026-12-09T00:00:00.000Z",
      },
      assistant_message: {
        id: "a1",
        role: "assistant",
        output: { natural_language: "你好", structured: { reply: "你好" } },
        created_at: "2026-12-09T00:00:00.000Z",
      },
    }),
    ...overrides,
  };
}

function poeDeps(overrides: Partial<PoeDeps> = {}, chatOverrides: Partial<ChatDeps> = {}): PoeDeps {
  return {
    accessKey: KEY,
    allowedUserIds: new Set([USER]),
    chat: chatDeps(chatOverrides),
    links: createMemoryPoeLinkStore(),
    logger: { info: vi.fn(), error: vi.fn() },
    ...overrides,
  };
}

function build(enabled: boolean, deps?: PoeDeps) {
  const app = new Hono();
  const callerAuth = vi.fn();
  mountPoeBot(app, { enabled, deps });
  const guarded = new Hono();
  guarded.use("*", async (c) => {
    callerAuth();
    return c.text("caller-auth", 401);
  });
  app.route("/v1", guarded);
  return { app, callerAuth };
}

function queryBody(userId: string = USER, messageId: string = MSG) {
  return {
    version: "1.0",
    type: "query",
    query: [{ role: "user", content: "香港見", content_type: "text/markdown" }],
    user_id: userId,
    conversation_id: CONV,
    message_id: messageId,
  };
}

function post(app: Hono, body: unknown, authorization?: string) {
  return app.request("/v1/poe", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("Poe access key", () => {
  it("compares the bearer token in constant time and rejects a missing key", () => {
    expect(bearerMatches(`Bearer ${KEY}`, KEY)).toBe(true);
    expect(bearerMatches(`Bearer ${KEY}x`, KEY)).toBe(false);
    expect(bearerMatches("Bearer short", KEY)).toBe(false);
    expect(bearerMatches(undefined, KEY)).toBe(false);
    expect(bearerMatches(`Bearer ${KEY}`, "")).toBe(false);
    expect(isPoeBotEnabled({})).toBe(false);
    expect(isPoeBotEnabled({ ORBITA_POE_BOT_ENABLED: "true" })).toBe(false);
    expect(isPoeBotEnabled({ ORBITA_POE_BOT_ENABLED: "1" })).toBe(true);
    expect(parsePoeAllowedUserIds(undefined).size).toBe(0);
    expect(parsePoeAllowedUserIds("  ")).toEqual(new Set());
    expect(parsePoeAllowedUserIds(` ${USER}, ${OTHER} `)).toEqual(new Set([USER, OTHER]));
  });

  it("rejects a missing or wrong access key and does not run a turn", async () => {
    const postMessage = vi.fn();
    const deps = poeDeps({}, { postMessage });
    const { app, callerAuth } = build(true, deps);

    const missing = await post(app, queryBody());
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "unauthorized" });

    const wrong = await post(app, queryBody(), "Bearer not-the-key");
    expect(wrong.status).toBe(401);

    const bodyKeyOnly = await post(app, { ...queryBody(), access_key: KEY });
    expect(bodyKeyOnly.status).toBe(401);

    const unconfigured = build(true, poeDeps({ accessKey: undefined }, { postMessage }));
    const noKey = await post(unconfigured.app, queryBody(), `Bearer ${KEY}`);
    expect(noKey.status).toBe(401);

    expect(postMessage).not.toHaveBeenCalled();
    expect(callerAuth).not.toHaveBeenCalled();
    expect(unconfigured.callerAuth).not.toHaveBeenCalled();
  });
});

describe("Poe user allow-list", () => {
  it("refuses anyone who is not listed and does not run a turn", async () => {
    const postMessage = vi.fn();
    const createConversation = vi.fn();
    const logger = { info: vi.fn(), error: vi.fn() };
    const deps = poeDeps(
      { logger, allowedUserIds: new Set([USER]) },
      { postMessage, createConversation },
    );
    const { app, callerAuth } = build(true, deps);
    const res = await post(app, queryBody(OTHER), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain(OTHER);
    expect(body).toContain("沒有執行任何動作");
    expect(body).not.toContain("你好");
    expect(postMessage).not.toHaveBeenCalled();
    expect(createConversation).not.toHaveBeenCalled();
    expect(callerAuth).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith({ poe_user_id: OTHER }, "poe user refused");
  });

  it("refuses every user when the allow-list env is missing", async () => {
    const postMessage = vi.fn();
    const deps = poeDeps({ allowedUserIds: parsePoeAllowedUserIds(undefined) }, { postMessage });
    const res = await post(build(true, deps).app, queryBody(USER), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("沒有執行任何動作");
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe("Poe flag", () => {
  it("returns 404 when the bot is off and does not enter caller auth", async () => {
    const { app, callerAuth } = build(false);
    const res = await post(app, queryBody(), `Bearer ${KEY}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
    expect(callerAuth).not.toHaveBeenCalled();
  });
});

describe("Poe query", () => {
  it("runs the latest user message through the chat turn and frames Poe SSE", async () => {
    const postMessage = vi.fn(async () => ({
      execution_meta: {
        model_used: "claude-sonnet-4-6",
        provider: "anthropic",
        failover_occurred: false,
      },
      user_message: {
        id: "u1",
        role: "user",
        input: { type: "text" as const, text: "香港見" },
        created_at: "2026-12-09T00:00:00.000Z",
      },
      assistant_message: {
        id: "a1",
        role: "assistant",
        output: { natural_language: "你好", structured: { reply: "你好" } },
        created_at: "2026-12-09T00:00:00.000Z",
      },
    }));
    const createConversation = vi.fn(async (_clientId: string, _snapshot: AgentProfileSnapshot) => ({
      id: SESSION,
      title: "新對話",
      created_at: "2026-12-09T00:00:00.000Z",
      updated_at: "2026-12-09T00:00:00.000Z",
    }));
    const readStartHere = vi.fn(async () => "hub 開場");
    const deps = poeDeps(
      {},
      { postMessage, createConversation, readStartHere },
    );
    const { app, callerAuth } = build(true, deps);
    const res = await post(app, queryBody(), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toBe(
      [
        "event: meta",
        'data: {"content_type":"text/markdown"}',
        "",
        "event: text",
        'data: {"text":"你好"}',
        "",
        "event: done",
        "data: {}",
        "",
        "",
      ].join("\n"),
    );
    expect(readStartHere).toHaveBeenCalledWith("personal-jacky");
    expect(createConversation).toHaveBeenCalledOnce();
    const snapshot = createConversation.mock.calls[0]?.[1];
    if (!snapshot) throw new Error("missing chat snapshot");
    expect(snapshot.system_prompt).toContain("繁體中文");
    expect(snapshot.allowed_tools).toEqual([...CHAT_ALLOWED_TOOLS]);
    expect(postMessage).toHaveBeenCalledWith(SESSION, "personal-jacky", "香港見");
    expect(callerAuth).not.toHaveBeenCalled();

    const retry = await post(app, queryBody(), `Bearer ${KEY}`);
    expect(retry.status).toBe(200);
    expect(await retry.text()).toContain('data: {"text":"你好"}');
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it("stops on the chat monthly budget before the turn", async () => {
    const postMessage = vi.fn();
    const createConversation = vi.fn();
    const deps = poeDeps(
      {},
      { postMessage, createConversation, monthSpendEur: async () => 20, budgetEur: 20 },
    );
    const res = await post(build(true, deps).app, queryBody(), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("event: meta");
    expect(body).toContain("event: error");
    expect(body).toContain("預算已經用完");
    expect(body).toContain("event: done");
    expect(body.indexOf("event: meta")).toBeLessThan(body.indexOf("event: error"));
    expect(body.indexOf("event: error")).toBeLessThan(body.indexOf("event: done"));
    expect(postMessage).not.toHaveBeenCalled();
    expect(createConversation).not.toHaveBeenCalled();
  });

  it("returns the Traditional Chinese introduction and acks reports", async () => {
    const postMessage = vi.fn();
    const { app } = build(true, poeDeps({}, { postMessage }));
    const settings = await post(app, { version: "1.0", type: "settings" }, `Bearer ${KEY}`);
    expect(settings.status).toBe(200);
    expect(settings.headers.get("content-type")).toContain("application/json");
    expect(await settings.json()).toEqual({
      introduction_message: POE_INTRODUCTION_MESSAGE,
      allow_attachments: false,
    });
    expect(POE_INTRODUCTION_MESSAGE).toContain("繁體中文");

    const feedback = await post(
      app,
      { version: "1.0", type: "report_feedback", user_id: OTHER },
      `Bearer ${KEY}`,
    );
    expect(feedback.status).toBe(200);
    expect(await feedback.json()).toEqual({});

    const error = await post(app, { version: "1.0", type: "report_error" }, `Bearer ${KEY}`);
    expect(error.status).toBe(200);
    expect(await error.json()).toEqual({});
    expect(postMessage).not.toHaveBeenCalled();
  });
});
