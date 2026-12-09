import type { SessionsDb } from "@orbita/sessions";

export type PoeLink = {
  poeConversationId: string;
  sessionId: string;
  userId: string;
  lastUserMessageId: string | null;
};

export type PoeLinkStore = {
  get(conversationId: string): Promise<PoeLink | null>;
  /** Keeps the first session if two requests create one at the same time. */
  insertIfAbsent(link: PoeLink): Promise<PoeLink>;
  rememberUserMessage(conversationId: string, messageId: string): Promise<void>;
  /** Point the Poe thread at a new Chat session after the old one was deleted. */
  replaceSession(conversationId: string, sessionId: string): Promise<void>;
};

type LinkRow = {
  poe_conversation_id: string;
  session_id: string;
  user_id: string;
  last_user_message_id: string | null;
};

function fromRow(row: LinkRow): PoeLink {
  return {
    poeConversationId: row.poe_conversation_id,
    sessionId: row.session_id,
    userId: row.user_id,
    lastUserMessageId: row.last_user_message_id,
  };
}

export function createMemoryPoeLinkStore(): PoeLinkStore {
  const rows = new Map<string, PoeLink>();
  return {
    async get(conversationId) {
      return rows.get(conversationId) ?? null;
    },
    async insertIfAbsent(link) {
      const existing = rows.get(link.poeConversationId);
      if (existing) return existing;
      rows.set(link.poeConversationId, link);
      return link;
    },
    async rememberUserMessage(conversationId, messageId) {
      const row = rows.get(conversationId);
      if (row) row.lastUserMessageId = messageId;
    },
    async replaceSession(conversationId, sessionId) {
      const row = rows.get(conversationId);
      if (!row) return;
      row.sessionId = sessionId;
      row.lastUserMessageId = null;
    },
  };
}

export function createPostgresPoeLinkStore(sql: SessionsDb["client"]): PoeLinkStore {
  return {
    async get(conversationId) {
      const rows = await sql<LinkRow[]>`
        select poe_conversation_id, session_id, user_id, last_user_message_id
        from poe_chat_links
        where poe_conversation_id = ${conversationId}
      `;
      const row = rows[0];
      return row ? fromRow(row) : null;
    },
    async insertIfAbsent(link) {
      const rows = await sql<LinkRow[]>`
        insert into poe_chat_links (
          poe_conversation_id, session_id, user_id, last_user_message_id
        )
        values (
          ${link.poeConversationId},
          ${link.sessionId},
          ${link.userId},
          ${link.lastUserMessageId}
        )
        on conflict (poe_conversation_id) do nothing
        returning poe_conversation_id, session_id, user_id, last_user_message_id
      `;
      const row = rows[0];
      if (row) return fromRow(row);
      const existing = await this.get(link.poeConversationId);
      if (!existing) throw new Error("poe link insert failed");
      return existing;
    },
    async rememberUserMessage(conversationId, messageId) {
      await sql`
        update poe_chat_links
        set last_user_message_id = ${messageId}
        where poe_conversation_id = ${conversationId}
      `;
    },
    async replaceSession(conversationId, sessionId) {
      await sql`
        update poe_chat_links
        set session_id = ${sessionId}, last_user_message_id = null
        where poe_conversation_id = ${conversationId}
      `;
    },
  };
}
