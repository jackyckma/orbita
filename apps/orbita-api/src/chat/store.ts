import type { AgentEnv } from "@orbita/agent";
import { getMemoryByKey, type MemoryDb } from "@orbita/memory";
import { HUB_START_HERE_KEY } from "@orbita/mcp";
import { notFound } from "@orbita/platform";
import {
  CHAT_USAGE_SOURCE,
  createSession,
  deleteSession,
  getSessionForClient,
  listClientSessions,
  listMessages,
  postMessage,
  recordUsage,
  sumUsageEur,
  usageMonthKey,
  type AgentTurnRunner,
  type SessionSummarizer,
  type SessionsDb,
} from "@orbita/sessions";
import { conversationTitle } from "./messages.js";
import { CHAT_PROFILE_ID } from "./profile.js";
import type { ChatDeps } from "./routes.js";

export function createPostgresChatDeps(input: {
  clientId: string;
  budgetEur: number;
  providerPref: string | undefined;
  agentEnv: Pick<AgentEnv, "ANTHROPIC_MODEL" | "MINIMAX_MODEL" | "ORBITA_CHAT_POE_MODEL">;
  now: () => Date;
  sessionsDb: SessionsDb;
  memoryDb: MemoryDb;
  runTurn: AgentTurnRunner;
  summarizer?: SessionSummarizer;
}): ChatDeps {
  const { sessionsDb, memoryDb } = input;
  return {
    clientId: input.clientId,
    budgetEur: input.budgetEur,
    now: input.now,
    agentEnv: input.agentEnv,
    providerPref: input.providerPref,
    readStartHere: (clientId) => getMemoryByKey(memoryDb, clientId, HUB_START_HERE_KEY),
    listConversations: async (clientId) => {
      const rows = await listClientSessions(sessionsDb, clientId, {
        agentProfileId: CHAT_PROFILE_ID,
        status: "active",
      });
      const conversations = [];
      // defer: one query per conversation. upgrade: join previews if the list grows past a personal inbox
      for (const row of rows) {
        const messages = await listMessages(sessionsDb, row.id);
        conversations.push({
          id: row.id,
          title: conversationTitle(messages),
          created_at: row.createdAt.toISOString(),
          updated_at: row.updatedAt.toISOString(),
        });
      }
      return conversations;
    },
    createConversation: async (clientId, snapshot) => {
      const row = await createSession(sessionsDb, clientId, CHAT_PROFILE_ID, snapshot);
      return {
        id: row.id,
        title: "新對話",
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
      };
    },
    getConversation: async (clientId, id) => {
      const session = await getSessionForClient(sessionsDb, id, clientId);
      if (session.agentProfileId !== CHAT_PROFILE_ID || session.status !== "active") {
        throw notFound("Conversation not found");
      }
      const messages = await listMessages(sessionsDb, id);
      return { session, messages };
    },
    deleteConversation: async (clientId, id) => {
      const session = await getSessionForClient(sessionsDb, id, clientId);
      if (session.agentProfileId !== CHAT_PROFILE_ID) {
        throw notFound("Conversation not found");
      }
      await deleteSession(sessionsDb, id, clientId);
    },
    monthSpendEur: (clientId, since) =>
      sumUsageEur(sessionsDb, clientId, usageMonthKey(since), CHAT_USAGE_SOURCE),
    postMessage: async (sessionId, clientId, text) => {
      const result = await postMessage(
        sessionsDb,
        sessionId,
        clientId,
        { type: "text", text },
        true,
        input.runTurn,
        input.summarizer,
      );
      const usage = result.execution_meta.usage;
      await recordUsage(sessionsDb, {
        clientId,
        at: new Date(),
        eur: usage?.cost_eur_estimate ?? 0,
        tokens: (usage?.input_tokens_estimate ?? 0) + (usage?.output_tokens_estimate ?? 0),
        model: result.execution_meta.model_used,
        source: CHAT_USAGE_SOURCE,
      });
      return {
        execution_meta: result.execution_meta,
        user_message: result.user_message,
        assistant_message: result.assistant_message,
      };
    },
  };
}
