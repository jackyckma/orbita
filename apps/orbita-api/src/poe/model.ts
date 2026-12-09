export const DEFAULT_POE_MODEL_BOT = "Claude-Sonnet-5.5";
export const POE_MAX_TOOL_ROUNDS = 8;
/** 8 tool rounds, then one call with no tools so the model must answer in text. */
export const POE_MODEL_CALL_BUDGET = POE_MAX_TOOL_ROUNDS + 1;
const POE_PROTOCOL_VERSION = "1.2";

export type PoeProtocolMessage = {
  role: string;
  content?: string;
  content_type?: string;
  message_type?: string;
  metadata?: string | null;
};

export type PoeToolCall = {
  index: number;
  id: string;
  name: string;
  arguments: string;
};

export type PoeModelTurn = {
  text: string;
  toolCalls: PoeToolCall[];
};

export type PoeModelRequest = {
  bot: string;
  accessKey: string;
  query: PoeProtocolMessage[];
  tools: unknown[] | null;
  userId: string;
  conversationId: string;
  messageId: string;
};

export type PoeModelClient = (request: PoeModelRequest) => Promise<PoeModelTurn>;

type ToolDelta = {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
};

export function parsePoeModelSse(body: string): PoeModelTurn {
  let text = "";
  const calls = new Map<number, PoeToolCall>();
  for (const block of body.split(/\n\n/)) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    const raw = dataLines.join("\n");
    if (event === "done" || event === "meta" || event === "ping") continue;
    if (event === "error") {
      throw new Error(errorText(raw));
    }
    if (event === "text" || event === "replace_response") {
      const chunk = jsonField(raw, event === "text" ? "text" : "text");
      text = event === "replace_response" ? chunk : text + chunk;
      continue;
    }
    if (event === "json") absorbJson(raw, calls, (chunk) => {
      text += chunk;
    });
  }
  return { text, toolCalls: [...calls.values()].sort((a, b) => a.index - b.index) };
}

function errorText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { text?: unknown };
    if (typeof parsed.text === "string" && parsed.text.trim()) return parsed.text;
  } catch {
    // Poe sometimes sends a non-JSON error payload.
  }
  return "Poe model returned an error";
}

function jsonField(raw: string, key: string): string {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const value = parsed[key];
  return typeof value === "string" ? value : "";
}

function absorbJson(raw: string, calls: Map<number, PoeToolCall>, onText: (chunk: string) => void): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const choices = (parsed as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return;
  const choice = choices[0] as { finish_reason?: unknown; delta?: Record<string, unknown> };
  if (choice.finish_reason != null) return;
  const delta = choice.delta;
  if (!delta) return;
  if (Array.isArray(delta.tool_calls)) {
    for (const item of delta.tool_calls) absorbToolDelta(item as ToolDelta, calls);
    return;
  }
  if (typeof delta.content === "string") onText(delta.content);
}

function absorbToolDelta(delta: ToolDelta, calls: Map<number, PoeToolCall>): void {
  const index = delta.index ?? 0;
  const existing = calls.get(index);
  if (!existing) {
    if (!delta.id || !delta.function?.name) return;
    calls.set(index, {
      index,
      id: delta.id,
      name: delta.function.name,
      arguments: delta.function.arguments ?? "",
    });
    return;
  }
  if (delta.function?.arguments) existing.arguments += delta.function.arguments;
}

export function createPoeModelClient(fetchImpl: typeof fetch = fetch): PoeModelClient {
  return async (request) => {
    const payload: Record<string, unknown> = {
      version: POE_PROTOCOL_VERSION,
      type: "query",
      query: request.query,
      user_id: request.userId,
      conversation_id: request.conversationId,
      message_id: request.messageId,
    };
    if (request.tools) payload.tools = request.tools;
    const response = await fetchImpl(`https://api.poe.com/bot/${encodeURIComponent(request.bot)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${request.accessKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(payload),
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Poe model HTTP ${response.status}`);
    }
    return parsePoeModelSse(body);
  };
}
