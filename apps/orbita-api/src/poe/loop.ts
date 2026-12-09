import { POE_MAX_TOOL_ROUNDS, type PoeModelClient, type PoeProtocolMessage, type PoeToolCall } from "./model.js";
import type { PoeToolCatalog } from "./tools.js";

export type PoeLoopResult = {
  text: string;
  toolMessages: PoeProtocolMessage[];
};

function callMessage(calls: PoeToolCall[]): PoeProtocolMessage {
  return {
    role: "bot",
    message_type: "function_call",
    content: JSON.stringify(
      calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    ),
  };
}

function resultMessage(
  results: Array<{ role: "tool"; name: string; tool_call_id: string; content: string }>,
): PoeProtocolMessage {
  return { role: "tool", content: JSON.stringify(results) };
}

export async function runPoeToolLoop(input: {
  callModel: PoeModelClient;
  bot: string;
  accessKey: string;
  query: PoeProtocolMessage[];
  tools: PoeToolCatalog;
  userId: string;
  conversationId: string;
  messageId: string;
}): Promise<PoeLoopResult> {
  let query = input.query;
  const toolMessages: PoeProtocolMessage[] = [];
  for (let round = 0; round < POE_MAX_TOOL_ROUNDS; round += 1) {
    const turn = await input.callModel({
      bot: input.bot,
      accessKey: input.accessKey,
      query,
      tools: input.tools.definitions,
      userId: input.userId,
      conversationId: input.conversationId,
      messageId: input.messageId,
    });
    if (turn.toolCalls.length === 0) {
      return { text: turn.text, toolMessages };
    }
    const results = [];
    for (const call of turn.toolCalls) {
      const args = parseArgs(call.arguments);
      const executed = await input.tools.execute(call.name, args);
      results.push({
        role: "tool" as const,
        name: call.name,
        tool_call_id: call.id,
        content: executed.text,
      });
    }
    const calls = callMessage(turn.toolCalls);
    const toolResults = resultMessage(results);
    query = [...query, calls, toolResults];
    toolMessages.push(calls, toolResults);
  }
  const finalTurn = await input.callModel({
    bot: input.bot,
    accessKey: input.accessKey,
    query,
    tools: null,
    userId: input.userId,
    conversationId: input.conversationId,
    messageId: input.messageId,
  });
  return { text: finalTurn.text, toolMessages };
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // The model sent arguments that are not a JSON object.
  }
  return {};
}

/** Pull tool-call messages stored on earlier bot replies back into the query. */
export function expandPoeToolMetadata(query: PoeProtocolMessage[]): PoeProtocolMessage[] {
  const expanded: PoeProtocolMessage[] = [];
  for (const message of query) {
    if (typeof message.metadata === "string" && message.metadata.trim()) {
      expanded.push(...storedMessages(message.metadata));
    }
    const { metadata: _metadata, ...rest } = message;
    expanded.push(rest);
  }
  return expanded;
}

function storedMessages(metadata: string): PoeProtocolMessage[] {
  try {
    const parsed = JSON.parse(metadata) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isProtocolMessage);
  } catch {
    return [];
  }
}

function isProtocolMessage(value: unknown): value is PoeProtocolMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return typeof (value as { role?: unknown }).role === "string";
}
