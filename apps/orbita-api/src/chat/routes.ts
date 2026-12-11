import type { AgentEnv } from "@orbita/agent";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  badRequest,
  quotaExceeded,
  type ExecutionMeta,
} from "@orbita/platform";
import type { AgentProfileSnapshot } from "@orbita/profiles";
import type { MessageRow, SessionRow } from "@orbita/sessions";
import {
  chatBudgetExceeded,
  conservativeTurnCostEur,
  estimatePromptTokens,
  monthStartUtc,
} from "./budget.js";
import { messageView } from "./messages.js";
import { buildChatProfileSnapshot } from "./profile.js";
import { chatTurnProgress } from "./turn.js";

const textBody = z.object({
  text: z.string().trim().min(1).max(16_000),
});

export type ChatConversationSummary = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
};

export type ChatDeps = {
  clientId: string;
  budgetEur: number;
  now: () => Date;
  agentEnv: Pick<AgentEnv, "ANTHROPIC_MODEL" | "MINIMAX_MODEL">;
  providerPref: string | undefined;
  readStartHere: (clientId: string) => Promise<string | null>;
  listConversations: (clientId: string) => Promise<ChatConversationSummary[]>;
  createConversation: (
    clientId: string,
    snapshot: AgentProfileSnapshot,
  ) => Promise<ChatConversationSummary>;
  getConversation: (
    clientId: string,
    id: string,
  ) => Promise<{ session: SessionRow; messages: MessageRow[] }>;
  deleteConversation: (clientId: string, id: string) => Promise<void>;
  monthSpendEur: (clientId: string, since: Date) => Promise<number>;
  postMessage: (
    sessionId: string,
    clientId: string,
    text: string,
  ) => Promise<{
    execution_meta: ExecutionMeta;
    user_message: ChatMessageJson;
    assistant_message: ChatMessageJson;
  }>;
};

type ChatMessageJson = {
  id: string;
  role: string;
  input?: MessageRow["input"];
  output?: MessageRow["output"];
  execution_meta?: ExecutionMeta | null;
  created_at: string;
};

function conversationId(raw: string | undefined): string {
  const parsed = z.string().uuid().safeParse(raw);
  if (!parsed.success) throw badRequest("conversation id must be a UUID");
  return parsed.data;
}

export function createChatRoutes(deps: ChatDeps): Hono {
  const app = new Hono();

  app.get("/conversations", async (c) => {
    const conversations = await deps.listConversations(deps.clientId);
    return c.json({ conversations });
  });

  app.post("/conversations", async (c) => {
    const memory = await deps.readStartHere(deps.clientId);
    const snapshot = buildChatProfileSnapshot({
      startHereMemory: memory,
      env: deps.agentEnv,
      providerPref: deps.providerPref,
      now: deps.now(),
    });
    const conversation = await deps.createConversation(deps.clientId, snapshot);
    return c.json({ conversation }, 201);
  });

  app.get("/conversations/:id", async (c) => {
    const id = conversationId(c.req.param("id"));
    const { session, messages } = await deps.getConversation(deps.clientId, id);
    return c.json({
      id: session.id,
      messages: messages.flatMap((row) => {
        const view = messageView(row);
        return view ? [view] : [];
      }),
    });
  });

  app.delete("/conversations/:id", async (c) => {
    const id = conversationId(c.req.param("id"));
    await deps.deleteConversation(deps.clientId, id);
    return c.body(null, 204);
  });

  app.post("/conversations/:id/messages", async (c) => {
    const id = conversationId(c.req.param("id"));
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw badRequest("JSON body required");
    }
    const parsed = textBody.safeParse(body);
    if (!parsed.success) throw badRequest("text is required");

    const { session, messages } = await deps.getConversation(deps.clientId, id);
    const inputTokens = estimatePromptTokens(
      session.profileSnapshot.system_prompt,
      messages,
      parsed.data.text,
    );
    const spentEur = await deps.monthSpendEur(deps.clientId, monthStartUtc(deps.now()));
    const turnEur = conservativeTurnCostEur(inputTokens);
    if (chatBudgetExceeded(spentEur, turnEur, deps.budgetEur)) {
      throw quotaExceeded("Orbita Chat monthly budget would be exceeded", {
        budget_eur: deps.budgetEur,
        spent_eur: spentEur,
        turn_eur_estimate: turnEur,
      });
    }

    const run = () => deps.postMessage(id, deps.clientId, parsed.data.text);
    const accept = c.req.header("accept") ?? "";
    if (!accept.includes("text/event-stream")) {
      const posted = await run();
      return c.json({
        user_message: messageView(posted.user_message),
        assistant_message: messageView(posted.assistant_message),
        execution_meta: posted.execution_meta,
      });
    }

    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache, no-transform");
    return streamSSE(c, async (stream) => {
      const write = async (event: string, data: unknown) => {
        await stream.writeSSE({ event, data: JSON.stringify(data) });
      };
      await write("status", { phase: "working" });
      try {
        const posted = await chatTurnProgress.run(
          {
            onTool: (call) => write("tool", call),
          },
          run,
        );
        await write("done", {
          user_message: messageView(posted.user_message),
          assistant_message: messageView(posted.assistant_message),
          execution_meta: posted.execution_meta,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "送出失敗";
        await write("error", { message });
      }
    });
  });

  return app;
}
