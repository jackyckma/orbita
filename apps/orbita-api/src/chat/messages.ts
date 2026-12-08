import type { ExecutionMeta, MessageInput, MessageOutput } from "@orbita/platform";
import type { MessageRow } from "@orbita/sessions";

export type ChatMessageView = {
  id: string;
  role: "user" | "assistant";
  text: string;
  created_at: string;
  tool_calls: Array<{ name: string; success: boolean }>;
  usage: ExecutionMeta["usage"] | null;
  failover_occurred: boolean;
};

type MessageLike = {
  id: string;
  role: string;
  input?: MessageInput | null;
  output?: MessageOutput | null;
  executionMeta?: ExecutionMeta | null;
  execution_meta?: ExecutionMeta | null;
  createdAt?: Date;
  created_at?: string;
};

function createdAt(row: MessageLike): string {
  if (row.createdAt instanceof Date) return row.createdAt.toISOString();
  if (typeof row.created_at === "string") return row.created_at;
  return new Date(0).toISOString();
}

function metaOf(row: MessageLike): ExecutionMeta | null {
  return row.executionMeta ?? row.execution_meta ?? null;
}

export function messageView(row: MessageLike): ChatMessageView | null {
  const meta = metaOf(row);
  if (row.role === "user" && row.input?.type === "text") {
    return {
      id: row.id,
      role: "user",
      text: row.input.text,
      created_at: createdAt(row),
      tool_calls: [],
      usage: null,
      failover_occurred: false,
    };
  }
  if (row.role !== "assistant") return null;
  const reply = row.output?.structured?.reply;
  const text =
    row.output?.natural_language ?? (typeof reply === "string" ? reply : "");
  return {
    id: row.id,
    role: "assistant",
    text,
    created_at: createdAt(row),
    tool_calls: meta?.tool_calls ?? [],
    usage: meta?.usage ?? null,
    failover_occurred: meta?.failover_occurred === true,
  };
}

export function conversationTitle(messages: MessageRow[]): string {
  for (const row of messages) {
    if (row.role !== "user" || row.input?.type !== "text") continue;
    const flat = row.input.text.replace(/\s+/g, " ").trim();
    if (!flat) continue;
    return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
  }
  return "新對話";
}
