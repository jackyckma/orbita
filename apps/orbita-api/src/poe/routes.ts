import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { bearerMatches, poeAccessKey, poeModelBot } from "./auth.js";
import { expandPoeToolMetadata, runPoeToolLoop } from "./loop.js";
import { POE_MODEL_CALL_BUDGET, type PoeModelClient, type PoeProtocolMessage } from "./model.js";
import { buildPoeSystemPrompt } from "./prompt.js";
import type { PoeToolCatalog } from "./tools.js";

const USER_TEXT_MAX = 16_000;

export const POE_INTRODUCTION_MESSAGE =
  "我是 Orbita。在 Poe 裡跟我說話會用 Poe 上的模型，記憶、筆記和專案仍放在 Orbita。預設用繁體中文。";

const ACCEPTED_CONTENT_TYPES = new Set(["text/plain", "text/markdown"]);

const envelope = z
  .object({
    type: z.string(),
    query: z
      .array(
        z
          .object({
            role: z.string(),
            content: z.string().optional(),
            content_type: z.string().optional(),
            message_type: z.string().optional(),
            metadata: z.string().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    user_id: z.string().optional(),
    conversation_id: z.string().optional(),
    message_id: z.string().optional(),
    user: z.string().optional(),
    conversation: z.string().optional(),
  })
  .passthrough();

type PoeLog = {
  info: (obj: Record<string, unknown>, msg?: string) => void;
  error: (obj: Record<string, unknown>, msg?: string) => void;
};

export type PoeDeps = {
  /** Raw env value. Blank fails closed. */
  accessKey: string | undefined;
  /** Empty set refuses every user. */
  allowedUserIds: Set<string>;
  /** Poe bot handle. Blank uses Claude-Sonnet-5.5. */
  modelBot: string;
  clientId: string;
  readStartHere: (clientId: string) => Promise<string | null>;
  tools: PoeToolCatalog;
  callModel: PoeModelClient;
  logger: PoeLog;
};

type QueryOutcome =
  | { event: "text"; data: { text: string }; metadata?: string }
  | {
      event: "error";
      data: { allow_retry: boolean; text: string; error_type?: string };
    };

function refusalText(userId: string): string {
  return `這個 bot 只給已允許的 Poe 使用者，這次沒有執行任何動作。你的 Poe user id 是 ${userId}。把它加進 ORBITA_POE_ALLOWED_USER_IDS 後再試。`;
}

function identifier(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 128) return null;
  return trimmed;
}

function safeErrorMessage(err: unknown, secret: string | null): string {
  const message = err instanceof Error ? err.message : "error";
  const redacted = secret ? message.replaceAll(secret, "[redacted]") : message;
  return redacted.slice(0, 200);
}

function latestUserText(
  query: Array<{ role: string; content?: string; content_type?: string }>,
): { text: string } | { error: QueryOutcome } | { unsupported: true } {
  for (let i = query.length - 1; i >= 0; i -= 1) {
    const message = query[i];
    if (!message || message.role !== "user") continue;
    const contentType = message.content_type ?? "text/markdown";
    if (!ACCEPTED_CONTENT_TYPES.has(contentType)) return { unsupported: true };
    const text = message.content?.trim() ?? "";
    if (text.length === 0) {
      return {
        error: {
          event: "error",
          data: {
            allow_retry: false,
            text: "這個 bot 目前只接收文字。",
            error_type: "user_caused_error",
          },
        },
      };
    }
    if (text.length > USER_TEXT_MAX) {
      return {
        error: {
          event: "error",
          data: {
            allow_retry: false,
            text: "這則訊息太長了，沒有送給模型。",
            error_type: "user_message_too_long",
          },
        },
      };
    }
    return { text };
  }
  return {
    error: {
      event: "error",
      data: {
        allow_retry: false,
        text: "沒有收到文字訊息，沒有執行。",
        error_type: "user_caused_error",
      },
    },
  };
}

function protocolMessages(
  query: z.infer<typeof envelope>["query"],
): PoeProtocolMessage[] {
  return (query ?? []).map((message) => ({
    role: message.role,
    content: message.content,
    content_type: message.content_type,
    message_type: message.message_type,
    metadata: message.metadata,
  }));
}

async function answerQuery(deps: PoeDeps, body: z.infer<typeof envelope>): Promise<QueryOutcome> {
  const userId = identifier(body.user_id ?? body.user);
  if (!userId || !deps.allowedUserIds.has(userId)) {
    if (userId) deps.logger.info({ poe_user_id: userId }, "poe user refused");
    return {
      event: "text",
      data: {
        text: userId ? refusalText(userId) : "這次請求沒有 Poe user id，沒有執行。",
      },
    };
  }
  const conversationId = identifier(body.conversation_id ?? body.conversation);
  const messageId = identifier(body.message_id);
  if (!conversationId || !messageId) {
    return {
      event: "error",
      data: {
        allow_retry: false,
        text: "這次請求缺少對話身份，沒有執行。",
        error_type: "user_caused_error",
      },
    };
  }
  const latest = latestUserText(body.query ?? []);
  if ("error" in latest) return latest.error;
  if ("unsupported" in latest) {
    return {
      event: "error",
      data: {
        allow_retry: false,
        text: "這個 bot 目前只接收文字。",
        error_type: "user_caused_error",
      },
    };
  }

  const key = poeAccessKey(deps.accessKey);
  if (!key) {
    return {
      event: "error",
      data: { allow_retry: false, text: "Orbita 這次沒有完成回覆。請稍後再試一次。" },
    };
  }

  deps.logger.info(
    { poe_user_id: userId, poe_conversation_id: conversationId, model_bot: poeModelBot(deps.modelBot) },
    "poe query",
  );
  const memory = await deps.readStartHere(deps.clientId);
  const query: PoeProtocolMessage[] = [
    { role: "system", content: buildPoeSystemPrompt(memory), content_type: "text/markdown" },
    ...expandPoeToolMetadata(protocolMessages(body.query)),
  ];
  const result = await runPoeToolLoop({
    callModel: deps.callModel,
    bot: poeModelBot(deps.modelBot),
    accessKey: key,
    query,
    tools: deps.tools,
    userId,
    conversationId,
    messageId,
  });
  const text = result.text.trim() ? result.text : "（沒有文字回覆）";
  return {
    event: "text",
    data: { text },
    metadata:
      result.toolMessages.length > 0 ? JSON.stringify(result.toolMessages) : undefined,
  };
}

export function createPoeRoutes(deps: PoeDeps): Hono {
  const app = new Hono();
  const bot = poeModelBot(deps.modelBot);

  app.post("/", async (c) => {
    const key = poeAccessKey(deps.accessKey);
    if (!key || !bearerMatches(c.req.header("authorization"), key)) {
      deps.logger.info(
        { configured: Boolean(key) },
        key ? "poe access key rejected" : "poe access key is not configured",
      );
      return c.json({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }

    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const parsed = envelope.safeParse(json);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

    if (parsed.data.type === "settings") {
      return c.json({
        introduction_message: POE_INTRODUCTION_MESSAGE,
        allow_attachments: false,
        server_bot_dependencies: { [bot]: POE_MODEL_CALL_BUDGET },
      });
    }
    if (
      parsed.data.type === "report_feedback" ||
      parsed.data.type === "report_error" ||
      parsed.data.type === "report_reaction"
    ) {
      return c.json({});
    }
    if (parsed.data.type !== "query") {
      return c.json({ error: "not_implemented" }, 501);
    }

    return streamSSE(c, async (stream) => {
      const write = async (event: string, data: unknown) => {
        await stream.writeSSE({ event, data: JSON.stringify(data) });
      };
      await write("meta", { content_type: "text/markdown" });
      try {
        const outcome = await answerQuery(deps, parsed.data);
        await write(outcome.event, outcome.data);
        if (outcome.event === "text" && outcome.metadata) {
          await write("data", { metadata: outcome.metadata });
        }
      } catch (err) {
        deps.logger.error({ message: safeErrorMessage(err, key) }, "poe query failed");
        await write("error", {
          allow_retry: true,
          text: "Orbita 這次沒有完成回覆。請稍後再試一次。",
        });
      }
      await write("done", {});
    });
  });

  return app;
}

/**
 * Flag off: the bot handler is not mounted. The 404 exists so `/v1/poe`
 * does not fall through into caller API-key auth.
 */
export function mountPoeBot(
  app: {
    post(path: string, handler: () => Response): unknown;
    route(path: string, child: Hono): unknown;
  },
  options: { enabled: boolean; deps?: PoeDeps },
): void {
  if (!options.enabled || !options.deps) {
    app.post("/v1/poe", () => new Response("Not found", { status: 404 }));
    return;
  }
  app.route("/v1/poe", createPoeRoutes(options.deps));
}
