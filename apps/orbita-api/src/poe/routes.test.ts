import { Hono } from "hono";
import type { HubToolDeps } from "@orbita/mcp";
import { HUB_CHAT_TOOL_SPECS } from "@orbita/mcp";
import { describe, expect, it, vi } from "vitest";
import { bearerMatches, isPoeBotEnabled, parsePoeAllowedUserIds, poeModelBot } from "./auth.js";
import { POE_MODEL_CALL_BUDGET } from "./model.js";
import { createPoeModelClient } from "./model.js";
import { noteFrontmatterIsPrivate, redactPoeToolPayload } from "./privacy.js";
import { mountPoeBot, POE_INTRODUCTION_MESSAGE, type PoeDeps } from "./routes.js";
import { createPoeHubTools, poeHubToolSpecs } from "./tools.js";

const KEY = "k".repeat(32);
const USER = "u-founder0123456789abcdef012345";
const OTHER = "u-someone0123456789abcdef012345";
const CONV = "c-abcdefghijklmnopqrstuvwxyz012345";
const MSG = "m-abcdefghijklmnopqrstuvwxyz012345";

function catalog() {
  return {
    definitions: poeHubToolSpecs().map((spec) => ({
      type: "function" as const,
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    })),
    execute: vi.fn(async () => ({ text: "inbox body", isError: false })),
  };
}

function poeDeps(overrides: Partial<PoeDeps> = {}): PoeDeps {
  return {
    accessKey: KEY,
    allowedUserIds: new Set([USER]),
    modelBot: "Claude-Sonnet-5.5",
    clientId: "personal-jacky",
    readStartHere: async () => "hub 開場",
    tools: catalog(),
    callModel: createPoeModelClient(async () => new Response("", { status: 500 })),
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

function queryBody(userId: string = USER, extra: Record<string, unknown> = {}) {
  return {
    version: "1.0",
    type: "query",
    query: [
      {
        role: "bot",
        content: "上次",
        metadata: JSON.stringify([{ role: "tool", content: "先前查過" }]),
      },
      { role: "user", content: "香港見", content_type: "text/markdown" },
    ],
    user_id: userId,
    conversation_id: CONV,
    message_id: MSG,
    ...extra,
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

function toolCallSse(): string {
  const payload = {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "memory_get", arguments: "{\"key\":\"hub/inbox\"}" },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  };
  return `event: json\ndata: ${JSON.stringify(payload)}\n\nevent: done\ndata: {}\n\n`;
}

function textSse(text: string): string {
  return `event: text\ndata: ${JSON.stringify({ text })}\n\nevent: done\ndata: {}\n\n`;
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
    expect(poeModelBot(undefined)).toBe("Claude-Sonnet-5.5");
    expect(poeModelBot("  GPT-5.4  ")).toBe("GPT-5.4");
    expect(parsePoeAllowedUserIds(undefined).size).toBe(0);
    expect(parsePoeAllowedUserIds(` ${USER}, ${OTHER} `)).toEqual(new Set([USER, OTHER]));
  });

  it("rejects a missing or wrong access key and does not call the model", async () => {
    const callModel = vi.fn();
    const deps = poeDeps({ callModel });
    const { app, callerAuth } = build(true, deps);

    expect((await post(app, queryBody())).status).toBe(401);
    expect((await post(app, queryBody(), "Bearer not-the-key")).status).toBe(401);
    expect((await post(app, { ...queryBody(), access_key: KEY })).status).toBe(401);

    const unconfigured = build(true, poeDeps({ accessKey: undefined, callModel }));
    expect((await post(unconfigured.app, queryBody(), `Bearer ${KEY}`)).status).toBe(401);
    expect(callModel).not.toHaveBeenCalled();
    expect(callerAuth).not.toHaveBeenCalled();
    expect(unconfigured.callerAuth).not.toHaveBeenCalled();
  });
});

describe("Poe user allow-list", () => {
  it("refuses anyone who is not listed and does not call the model", async () => {
    const callModel = vi.fn();
    const execute = vi.fn();
    const logger = { info: vi.fn(), error: vi.fn() };
    const tools = catalog();
    tools.execute = execute;
    const { app, callerAuth } = build(
      true,
      poeDeps({ logger, tools, callModel, allowedUserIds: new Set([USER]) }),
    );
    const res = await post(app, queryBody(OTHER), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(OTHER);
    expect(body).toContain("沒有執行任何動作");
    expect(callModel).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(callerAuth).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith({ poe_user_id: OTHER }, "poe user refused");
  });

  it("refuses every user when the allow-list env is missing", async () => {
    const callModel = vi.fn();
    const deps = poeDeps({
      callModel,
      allowedUserIds: parsePoeAllowedUserIds(undefined),
    });
    const res = await post(build(true, deps).app, queryBody(USER), `Bearer ${KEY}`);
    expect(await res.text()).toContain("沒有執行任何動作");
    expect(callModel).not.toHaveBeenCalled();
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

describe("Poe model loop", () => {
  it("runs one tool round against the Poe bot stream, then returns the text", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const execute = vi.fn(async () => ({ text: "inbox body", isError: false }));
    const tools = catalog();
    tools.execute = execute;
    const fetchImpl: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(url), body });
      const sse = requests.length === 1 ? toolCallSse() : textSse("找到了");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const { app } = build(
      true,
      poeDeps({ tools, callModel: createPoeModelClient(fetchImpl) }),
    );
    const res = await post(app, queryBody(), `Bearer ${KEY}`);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).toContain('data: {"text":"找到了"}');
    expect(raw).toContain("event: data");
    expect(raw).toContain("function_call");
    expect(raw).toContain("inbox body");
    expect(raw.indexOf("event: meta")).toBeLessThan(raw.indexOf("event: text"));
    expect(raw.indexOf("event: text")).toBeLessThan(raw.indexOf("event: done"));

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toBe("https://api.poe.com/bot/Claude-Sonnet-5.5");
    const firstQuery = requests[0]?.body.query as Array<{ role: string; content?: string; metadata?: string }>;
    expect(firstQuery[0]?.role).toBe("system");
    expect(firstQuery[0]?.content).toContain("繁體中文");
    expect(firstQuery[0]?.content).toContain("hub 開場");
    expect(firstQuery.some((message) => message.content === "先前查過")).toBe(true);
    expect(firstQuery.every((message) => message.metadata === undefined)).toBe(true);
    const memoryGet = (requests[0]?.body.tools as Array<{ function: { name: string; parameters: unknown } }>)
      .find((tool) => tool.function.name === "memory_get");
    const spec = HUB_CHAT_TOOL_SPECS.find((tool) => tool.name === "memory_get");
    expect(memoryGet?.function.parameters).toStrictEqual(spec?.parameters);
    expect(execute).toHaveBeenCalledWith("memory_get", { key: "hub/inbox" });
    const secondQuery = requests[1]?.body.query as Array<{ role: string; content?: string }>;
    expect(secondQuery.some((message) => message.role === "bot" && message.content?.includes("memory_get"))).toBe(true);
    expect(secondQuery.some((message) => message.role === "tool" && message.content?.includes("inbox body"))).toBe(true);
  });

  it("stops after 8 tool rounds and forces a final answer with no tools", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const execute = vi.fn(async () => ({ text: "ok", isError: false }));
    const tools = catalog();
    tools.execute = execute;
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      const sse = body.tools ? toolCallSse() : textSse("停");
      return new Response(sse, { status: 200 });
    });
    const res = await post(
      build(true, poeDeps({ tools, callModel: createPoeModelClient(fetchImpl) })).app,
      queryBody(),
      `Bearer ${KEY}`,
    );
    expect(await res.text()).toContain('data: {"text":"停"}');
    expect(execute).toHaveBeenCalledTimes(8);
    expect(requests).toHaveLength(POE_MODEL_CALL_BUDGET);
    expect(requests.at(-1)?.tools).toBeUndefined();
    expect(requests.slice(0, 8).every((body) => Array.isArray(body.tools))).toBe(true);
  });

  it("declares the Poe model bot and acks reports", async () => {
    const { app } = build(true, poeDeps({ modelBot: "Claude-Sonnet-5.5" }));
    const settings = await post(app, { version: "1.0", type: "settings" }, `Bearer ${KEY}`);
    expect(await settings.json()).toEqual({
      introduction_message: POE_INTRODUCTION_MESSAGE,
      allow_attachments: false,
      server_bot_dependencies: { "Claude-Sonnet-5.5": POE_MODEL_CALL_BUDGET },
    });
    expect(POE_INTRODUCTION_MESSAGE).toContain("繁體中文");
    const feedback = await post(app, { version: "1.0", type: "report_feedback" }, `Bearer ${KEY}`);
    expect(await feedback.json()).toEqual({});
    const error = await post(app, { version: "1.0", type: "report_error" }, `Bearer ${KEY}`);
    expect(error.status).toBe(200);
  });
});

describe("Poe tool catalog", () => {
  it("reuses hub tool schemas and omits tools this bot does not offer", () => {
    const tools = createPoeHubTools({ clientId: "personal-jacky" } as HubToolDeps);
    const names = tools.definitions.map((tool) => tool.function.name);
    expect(names).toContain("orbita_start_here");
    expect(names).toContain("note_search");
    expect(names).toContain("github_get_file");
    expect(names).toContain("executor_list");
    expect(names).not.toContain("executor_update");
    expect(names).not.toContain("trigger_automation");
    expect(names).not.toContain("web_search");
    const spec = HUB_CHAT_TOOL_SPECS.find((tool) => tool.name === "portfolio_brief");
    const offered = tools.definitions.find((tool) => tool.function.name === "portfolio_brief");
    expect(offered?.function.parameters).toBe(spec?.parameters);
  });
});

describe("Poe note privacy", () => {
  it("hides life/family, health, and finance notes", async () => {
    expect(noteFrontmatterIsPrivate({ project: "life/family" })).toBe(true);
    expect(noteFrontmatterIsPrivate({ project: "Life/Family" })).toBe(true);
    expect(noteFrontmatterIsPrivate({ type: "health" })).toBe(true);
    expect(noteFrontmatterIsPrivate({ type: "Finance" })).toBe(true);
    expect(noteFrontmatterIsPrivate({ project: "orbita", type: "note" })).toBe(false);

    const payload = JSON.stringify({
      notes: [
        { id: "11111111-1111-4111-8111-111111111111", body: "家族" },
        { id: "22222222-2222-4222-8222-222222222222", body: "公開" },
      ],
    });
    const redacted = await redactPoeToolPayload(payload, async (id) => id.startsWith("1111"));
    expect(redacted).not.toContain("家族");
    expect(redacted).toContain("公開");
  });
});
