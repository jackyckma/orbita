import { OrbitaError } from "@orbita/platform";
import type { MessageRow } from "@orbita/sessions";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  chatBudgetExceeded,
  conservativeTurnCostEur,
  estimatePromptTokens,
  monthStartUtc,
} from "../chat/budget.js";
import { messageView } from "../chat/messages.js";
import { buildChatProfileSnapshot } from "../chat/profile.js";
import type { ChatDeps } from "../chat/routes.js";
import { bearerMatches, poeAccessKey } from "./auth.js";
import type { PoeLink, PoeLinkStore } from "./store.js";

const USER_TEXT_MAX = 16_000;

export const POE_INTRODUCTION_MESSAGE =
  "我是 Orbita。在這裡說話會走同一套 Orbita Chat：記憶、筆記、專案章程和 portfolio。預設用繁體中文。";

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
  chat: ChatDeps;
  links: PoeLinkStore;
  logger: PoeLog;
};

type QueryOutcome =
  | { event: "text"; data: { text: string } }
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

function isMissingConversation(err: unknown): boolean {
  return err instanceof OrbitaError && err.code === "not_found";
}

function safeErrorMessage(err: unknown, secret: string | null): string {
  const message = err instanceof Error ? err.message : "error";
  const redacted = secret ? message.replaceAll(secret, "[redacted]") : message;
  return redacted.slice(0, 200);
}

async function chatSnapshot(deps: PoeDeps) {
  const memory = await deps.chat.readStartHere(deps.chat.clientId);
  return buildChatProfileSnapshot({
    startHereMemory: memory,
    env: deps.chat.agentEnv,
    providerPref: deps.chat.providerPref,
    now: deps.chat.now(),
  });
}

async function createChatSession(deps: PoeDeps): Promise<string> {
  const created = await deps.chat.createConversation(deps.chat.clientId, await chatSnapshot(deps));
  return created.id;
}

async function promptForTurn(
  deps: PoeDeps,
  loaded: { session: { profileSnapshot: { system_prompt: string } }; messages: MessageRow[] } | null,
): Promise<{
  systemPrompt: string;
  snapshot: Awaited<ReturnType<typeof chatSnapshot>> | null;
  messages: MessageRow[];
}> {
  if (loaded) {
    return {
      systemPrompt: loaded.session.profileSnapshot.system_prompt,
      snapshot: null,
      messages: loaded.messages,
    };
  }
  const snapshot = await chatSnapshot(deps);
  return { systemPrompt: snapshot.system_prompt, snapshot, messages: [] };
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
            text: "這則訊息太長了，沒有送給 Orbita。",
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

async function loadSession(deps: PoeDeps, link: PoeLink) {
  try {
    return await deps.chat.getConversation(deps.chat.clientId, link.sessionId);
  } catch (err) {
    if (!isMissingConversation(err)) throw err;
    const sessionId = await createChatSession(deps);
    await deps.links.replaceSession(link.poeConversationId, sessionId);
    link.sessionId = sessionId;
    link.lastUserMessageId = null;
    return deps.chat.getConversation(deps.chat.clientId, sessionId);
  }
}

function assistantText(messages: Awaited<ReturnType<ChatDeps["getConversation"]>>["messages"]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const row = messages[i];
    if (!row) continue;
    const view = messageView(row);
    if (view?.role === "assistant" && view.text.trim()) return view.text;
  }
  return null;
}

async function answerQuery(
  deps: PoeDeps,
  body: z.infer<typeof envelope>,
): Promise<QueryOutcome> {
  const userId = identifier(body.user_id ?? body.user);
  if (!userId || !deps.allowedUserIds.has(userId)) {
    if (userId) deps.logger.info({ poe_user_id: userId }, "poe user refused");
    return {
      event: "text",
      data: {
        text: userId
          ? refusalText(userId)
          : "這次請求沒有 Poe user id，沒有執行。",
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

  deps.logger.info(
    { poe_user_id: userId, poe_conversation_id: conversationId },
    "poe query",
  );

  let link = await deps.links.get(conversationId);
  if (link && link.userId !== userId) {
    deps.logger.info({ poe_user_id: userId }, "poe user refused");
    return { event: "text", data: { text: refusalText(userId) } };
  }

  const loaded = link ? await loadSession(deps, link) : null;
  if (link?.lastUserMessageId === messageId) {
    const previous = loaded ? assistantText(loaded.messages) : null;
    if (previous) return { event: "text", data: { text: previous } };
    return {
      event: "error",
      data: {
        allow_retry: false,
        text: "這則訊息已經處理過。",
      },
    };
  }

  const prepared = await promptForTurn(deps, loaded);
  const inputTokens = estimatePromptTokens(
    prepared.systemPrompt,
    prepared.messages,
    latest.text,
  );
  const spentEur = await deps.chat.monthSpendEur(
    deps.chat.clientId,
    monthStartUtc(deps.chat.now()),
  );
  const turnEur = conservativeTurnCostEur(inputTokens);
  if (chatBudgetExceeded(spentEur, turnEur, deps.chat.budgetEur)) {
    return {
      event: "error",
      data: {
        allow_retry: false,
        text: "這個月的 Orbita Chat 預算已經用完，這次沒有送給模型。",
      },
    };
  }

  if (!link) {
    const snapshot = prepared.snapshot ?? (await chatSnapshot(deps));
    const created = await deps.chat.createConversation(deps.chat.clientId, snapshot);
    link = await deps.links.insertIfAbsent({
      poeConversationId: conversationId,
      sessionId: created.id,
      userId,
      lastUserMessageId: null,
    });
    if (link.userId !== userId) {
      deps.logger.info({ poe_user_id: userId }, "poe user refused");
      return { event: "text", data: { text: refusalText(userId) } };
    }
  }

  // defer: overlapping retries can both pass the message-id check and post twice.
  // upgrade: claim last_user_message_id before postMessage if duplicate turns show up.
  const posted = await deps.chat.postMessage(link.sessionId, deps.chat.clientId, latest.text);
  try {
    await deps.links.rememberUserMessage(conversationId, messageId);
  } catch (err) {
    deps.logger.error(
      { message: safeErrorMessage(err, poeAccessKey(deps.accessKey)) },
      "poe link update failed",
    );
  }
  const view = messageView(posted.assistant_message);
  const text = view?.text.trim() ? view.text : "（沒有文字回覆）";
  return { event: "text", data: { text } };
}

export function createPoeRoutes(deps: PoeDeps): Hono {
  const app = new Hono();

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
      } catch (err) {
        deps.logger.error(
          { message: safeErrorMessage(err, key) },
          "poe query failed",
        );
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
