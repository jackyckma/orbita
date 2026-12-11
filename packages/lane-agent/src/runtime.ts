import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import type { AgentProfileSnapshot } from "@orbita/profiles";
import type { ExecutionMeta } from "@orbita/platform";
import {
  buildAssistantOutput,
  estimateTokens,
  serializeHistoryForLlm,
  type AgentTurnRunner,
  type LlmChatMessage,
} from "@orbita/sessions";
import {
  executeToolCall,
  getAnthropicToolDefinitions,
  getToolDefinitions,
  listRegisteredTools,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolTraceEvent,
} from "@orbita/tools";
import type { AgentEnv } from "./config.js";

/** Model rounds that may request tools, when a caller does not set its own cap. */
export const DEFAULT_MAX_TOOL_ITERATIONS = 8;

export const CLOSING_ANSWER_NUDGE =
  "工具已停用。請只根據上面已取得的對話與工具結果，直接回答使用者最後的問題，不要再呼叫工具。使用使用者最後一則訊息的語言。資料不夠就簡短說明缺什麼。";

export type ToolLoopLimits = {
  /** Model rounds that may request tools. Default 8. */
  maxIterations?: number;
  /** Executed tool calls before a tools-off closing call. Default unlimited. */
  maxSteps?: number;
  /** Used when the closing call returns empty text or throws. */
  emptyAnswer?: (toolCallsMade: number) => string;
};

export function defaultEmptyAnswer(toolCallsMade: number): string {
  return `Completed ${toolCallsMade} tool calls but produced no final answer.`;
}

export type ToolLoopStep = {
  id: string;
  name: string;
  arguments: string;
};

export type ToolLoopTurn = {
  text: string;
  toolCalls: ToolLoopStep[];
  rawAssistant?: unknown;
  usage?: { input_tokens?: number | null; output_tokens?: number | null } | null;
  usageFallback?: BilledTokens;
};

/**
 * Run tools until the model answers, the iteration cap, or the step cap.
 * A final call with tools disabled covers a cap or an empty completion.
 */
export async function completeToolLoop(args: {
  maxIterations: number;
  maxSteps: number;
  invoke: (toolsEnabled: boolean) => Promise<ToolLoopTurn>;
  execute: (step: ToolLoopStep) => Promise<unknown>;
  recordToolUse: (turn: ToolLoopTurn, results: Array<{ id: string; output: unknown }>) => void;
  nudgeClosing: () => void;
  emptyAnswer?: (toolCallsMade: number) => string;
}): Promise<ModelCallResult> {
  const emptyAnswer = args.emptyAnswer ?? defaultEmptyAnswer;
  const usage = emptyBilledTokens();
  let toolCallsMade = 0;
  let text = "";

  const bill = (turn: ToolLoopTurn) => {
    addBilledTokens(usage, turn.usage, turn.usageFallback);
  };

  for (let i = 0; i < args.maxIterations; i++) {
    const turn = await args.invoke(true);
    bill(turn);
    if (turn.toolCalls.length === 0) {
      text = stripThinkingContent(turn.text);
      break;
    }
    const results: Array<{ id: string; output: unknown }> = [];
    for (const step of turn.toolCalls) {
      if (toolCallsMade >= args.maxSteps) {
        results.push({
          id: step.id,
          output: {
            success: false,
            error: "tool step cap reached; answer from the results you already have",
          },
        });
        continue;
      }
      results.push({ id: step.id, output: await args.execute(step) });
      toolCallsMade += 1;
    }
    args.recordToolUse(turn, results);
    if (toolCallsMade >= args.maxSteps) break;
  }

  if (!text.trim()) {
    args.nudgeClosing();
    try {
      const closing = await args.invoke(false);
      bill(closing);
      text = stripThinkingContent(closing.text);
    } catch {
      text = "";
    }
    if (!text.trim()) text = emptyAnswer(toolCallsMade);
  }

  return { text, tool_calls_made: toolCallsMade, usage };
}

export type BilledTokens = {
  input_tokens: number;
  output_tokens: number;
};

export function emptyBilledTokens(): BilledTokens {
  return { input_tokens: 0, output_tokens: 0 };
}

/**
 * Add one model call. Provider-reported tokens win; otherwise the caller
 * supplies an estimate of that same call (prompt sent + output received).
 */
export function addBilledTokens(
  total: BilledTokens,
  reported: { input_tokens?: number | null; output_tokens?: number | null } | null | undefined,
  fallback?: BilledTokens,
): void {
  const input = reported?.input_tokens;
  const output = reported?.output_tokens;
  const reportedInput = typeof input === "number" && Number.isFinite(input) ? input : undefined;
  const reportedOutput = typeof output === "number" && Number.isFinite(output) ? output : undefined;
  if (reportedInput === undefined && reportedOutput === undefined) {
    total.input_tokens += Math.max(0, Math.round(fallback?.input_tokens ?? 0));
    total.output_tokens += Math.max(0, Math.round(fallback?.output_tokens ?? 0));
    return;
  }
  total.input_tokens += Math.max(0, Math.round(reportedInput ?? 0));
  total.output_tokens += Math.max(0, Math.round(reportedOutput ?? 0));
}

export function estimateCallTokens(
  system: string,
  messages: unknown,
  outputText: string,
): BilledTokens {
  return {
    input_tokens: estimateTokens(`${system}\n${JSON.stringify(messages)}`),
    output_tokens: estimateTokens(outputText),
  };
}

export type ProviderErrorKind =
  | "rate_limit_exceeded"
  | "quota_exhausted"
  | "provider_error";

export class ProviderCallError extends Error {
  constructor(
    public readonly provider: string,
    public readonly kind: ProviderErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "ProviderCallError";
  }
}

export type CredentialResolver = (
  clientId: string,
  name: string,
) => Promise<string>;

export type ToolTraceCallback = (
  event: ToolTraceEvent & { sessionId: string; clientId: string },
) => void | Promise<void>;

export type AgentTurnRunnerDeps = {
  resolveCredential?: CredentialResolver;
  putMemory?: (clientId: string, key: string, content: string) => Promise<void>;
  getMemory?: (clientId: string, key: string) => Promise<string | null>;
  putNote?: (
    clientId: string,
    input: {
      id?: string;
      title?: string | null;
      body: string;
      frontmatter?: Record<string, unknown>;
    },
  ) => Promise<{ id: string; title: string | null; updated_at: string }>;
  getNote?: (
    clientId: string,
    id: string,
  ) => Promise<{
    id: string;
    title: string | null;
    body: string;
    frontmatter: Record<string, unknown>;
    updated_at: string;
  } | null>;
  linkNotes?: (
    clientId: string,
    fromId: string,
    toId: string,
    rel: string,
  ) => Promise<{ from_id: string; to_id: string; rel: string }>;
  searchNotes?: (
    clientId: string,
    query: string,
    topK?: number,
  ) => Promise<Array<{ id: string; title: string | null; body: string; updated_at: string }>>;
  onToolTrace?: ToolTraceCallback;
  /** Same-named tools override the shared registry for this runner only. */
  extraTools?: readonly ToolDefinition[];
  /** Chat sets a step cap and a Traditional Chinese empty-answer line. */
  toolLoop?: ToolLoopLimits;
};

function classifyError(provider: string, err: unknown): ProviderCallError {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  if (lower.includes("rate") && lower.includes("limit")) {
    return new ProviderCallError(provider, "rate_limit_exceeded", message);
  }
  if (lower.includes("quota") || lower.includes("insufficient")) {
    return new ProviderCallError(provider, "quota_exhausted", message);
  }
  return new ProviderCallError(provider, "provider_error", message);
}

type ModelCallResult = {
  text: string;
  tool_calls_made: number;
  usage: BilledTokens;
};

async function callAnthropicPlain(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
): Promise<ModelCallResult> {
  if (!env.ANTHROPIC_API_KEY) {
    throw new ProviderCallError("anthropic", "provider_error", "ANTHROPIC_API_KEY not set");
  }
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const system = chatMessages.find((m) => m.role === "system")?.content ?? "";
  const messages = chatMessages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

  try {
    const response = await client.messages.create({
      model,
      max_tokens: 4096,
      system,
      messages,
    });
    const textBlock = response.content.find((b) => b.type === "text");
    const text = textBlock?.type === "text" ? textBlock.text : "";
    const usage = emptyBilledTokens();
    addBilledTokens(usage, response.usage, estimateCallTokens(system, messages, text));
    return { text, tool_calls_made: 0, usage };
  } catch (err) {
    throw classifyError("anthropic", err);
  }
}

async function callAnthropicWithTools(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
  limits?: ToolLoopLimits,
): Promise<ModelCallResult> {
  if (!env.ANTHROPIC_API_KEY) {
    throw new ProviderCallError("anthropic", "provider_error", "ANTHROPIC_API_KEY not set");
  }
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const system = chatMessages.find((m) => m.role === "system")?.content ?? "";
  const tools = getAnthropicToolDefinitions(allowedTools, extraTools);
  const messages: Anthropic.MessageParam[] = chatMessages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
  let closing = false;

  try {
    return await completeToolLoop({
      maxIterations: limits?.maxIterations ?? DEFAULT_MAX_TOOL_ITERATIONS,
      maxSteps: limits?.maxSteps ?? Number.POSITIVE_INFINITY,
      emptyAnswer: limits?.emptyAnswer,
      nudgeClosing: () => {
        closing = true;
      },
      invoke: async (toolsEnabled) => {
        const systemForCall = closing ? `${system}\n\n${CLOSING_ANSWER_NUDGE}` : system;
        const response = await client.messages.create({
          model,
          max_tokens: 4096,
          system: systemForCall,
          messages,
          ...(toolsEnabled && tools.length > 0 ? { tools: tools as Anthropic.Tool[] } : {}),
        });
        const blocks = response.content;
        const text = blocks
          .filter((block) => block.type === "text")
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        const toolCalls = toolsEnabled
          ? blocks.flatMap((block) =>
              block.type === "tool_use"
                ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }]
                : [],
            )
          : [];
        return {
          text,
          toolCalls,
          rawAssistant: blocks,
          usage: response.usage,
          usageFallback: estimateCallTokens(
            systemForCall,
            messages,
            text || JSON.stringify(blocks),
          ),
        };
      },
      execute: (step) =>
        executeToolCall(step.name, step.arguments, allowedTools, toolCtx, extraTools),
      recordToolUse: (turn, results) => {
        messages.push({
          role: "assistant",
          content: turn.rawAssistant as Anthropic.ContentBlockParam[],
        });
        messages.push({
          role: "user",
          content: results.map((row) => ({
            type: "tool_result" as const,
            tool_use_id: row.id,
            content: JSON.stringify(row.output),
          })),
        });
      },
    });
  } catch (err) {
    throw classifyError("anthropic", err);
  }
}

async function callMinimaxWithTools(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
  limits?: ToolLoopLimits,
): Promise<ModelCallResult> {
  if (!env.MINIMAX_API_KEY) {
    throw new ProviderCallError("minimax", "provider_error", "MINIMAX_API_KEY not set");
  }
  const client = new OpenAI({
    apiKey: env.MINIMAX_API_KEY,
    baseURL: env.MINIMAX_BASE_URL,
  });
  const tools = getToolDefinitions(allowedTools, extraTools);
  const messages: OpenAI.ChatCompletionMessageParam[] = chatMessages.map((m) => ({
    role: m.role,
    content: m.content,
  }));
  let closing = false;

  try {
    return await completeToolLoop({
      maxIterations: limits?.maxIterations ?? DEFAULT_MAX_TOOL_ITERATIONS,
      maxSteps: limits?.maxSteps ?? Number.POSITIVE_INFINITY,
      emptyAnswer: limits?.emptyAnswer,
      nudgeClosing: () => {
        closing = true;
        const last = messages.at(-1);
        if (last && last.role === "user" && typeof last.content === "string") {
          last.content = `${last.content}\n\n${CLOSING_ANSWER_NUDGE}`;
          return;
        }
        messages.push({ role: "user", content: CLOSING_ANSWER_NUDGE });
      },
      invoke: async (toolsEnabled) => {
        const response = await client.chat.completions.create({
          model,
          messages,
          ...(toolsEnabled && tools.length > 0 ? { tools } : {}),
        });
        const reported = response.usage
          ? {
              input_tokens: response.usage.prompt_tokens,
              output_tokens: response.usage.completion_tokens,
            }
          : undefined;
        const choice = response.choices[0]?.message;
        const text = choice?.content ?? "";
        const toolCalls =
          toolsEnabled && choice
            ? (choice.tool_calls ?? []).flatMap((toolCall) =>
                toolCall.type === "function"
                  ? [
                      {
                        id: toolCall.id,
                        name: toolCall.function.name,
                        arguments: toolCall.function.arguments,
                      },
                    ]
                  : [],
              )
            : [];
        return {
          text,
          toolCalls,
          rawAssistant: choice,
          usage: reported,
          usageFallback: estimateCallTokens("", messages, text || JSON.stringify(choice ?? "")),
        };
      },
      execute: (step) =>
        executeToolCall(step.name, step.arguments, allowedTools, toolCtx, extraTools),
      recordToolUse: (turn, results) => {
        if (turn.rawAssistant) {
          messages.push(turn.rawAssistant as OpenAI.ChatCompletionAssistantMessageParam);
        }
        for (const row of results) {
          messages.push({
            role: "tool",
            tool_call_id: row.id,
            content: JSON.stringify(row.output),
          });
        }
      },
    });
  } catch (err) {
    throw classifyError("minimax", err);
  }
}

async function callMinimaxPlain(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
): Promise<ModelCallResult> {
  return callMinimaxWithTools(env, model, chatMessages, [], {
    clientId: "",
    resolveCredential: async () => {
      throw new Error("credentials unavailable");
    },
  });
}

/** Single model call with no tools (assist, summarizer-style). */
export async function callPlainModel(
  env: AgentEnv,
  provider: AgentProfileSnapshot["model"]["provider"],
  model: string,
  chatMessages: LlmChatMessage[],
): Promise<ModelCallResult> {
  if (provider === "minimax") {
    return callMinimaxPlain(env, model, chatMessages);
  }
  if (provider === "anthropic") {
    return callAnthropicPlain(env, model, chatMessages);
  }
  throw new ProviderCallError(provider, "provider_error", `Unsupported plain provider: ${provider}`);
}

async function dispatchWithTools(
  env: AgentEnv,
  provider: AgentProfileSnapshot["model"]["provider"],
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
  limits?: ToolLoopLimits,
): Promise<ModelCallResult> {
  if (provider === "minimax") {
    if (allowedTools.length > 0) {
      return callMinimaxWithTools(
        env,
        model,
        chatMessages,
        allowedTools,
        toolCtx,
        extraTools,
        limits,
      );
    }
    return callMinimaxPlain(env, model, chatMessages);
  }
  if (provider === "anthropic") {
    if (allowedTools.length > 0) {
      return callAnthropicWithTools(
        env,
        model,
        chatMessages,
        allowedTools,
        toolCtx,
        extraTools,
        limits,
      );
    }
    return callAnthropicPlain(env, model, chatMessages);
  }
  throw new ProviderCallError(provider, "provider_error", `Unsupported provider: ${provider}`);
}

export function createAgentTurnRunner(
  env: AgentEnv,
  deps: AgentTurnRunnerDeps = {},
): AgentTurnRunner {
  return async ({ session, history, memoryContext }) => {
    const profile = session.profileSnapshot;
    const chatMessages = serializeHistoryForLlm(
      profile,
      history,
      memoryContext,
      session.contextSummary,
    );
    const includeNl = true;
    const allowedTools = profile.allowed_tools ?? [];

    const primary = profile.model;
    const fallback = profile.fallback_model ?? {
      provider: "anthropic" as const,
      model: env.ANTHROPIC_MODEL,
    };

    const toolCtx: ToolExecutionContext = {
      clientId: session.clientId,
      resolveCredential: async (name) => {
        if (!deps.resolveCredential) {
          throw new Error("Credential resolver not configured");
        }
        return deps.resolveCredential(session.clientId, name);
      },
      putMemory: deps.putMemory
        ? async (key, content) => deps.putMemory!(session.clientId, key, content)
        : undefined,
      getMemory: deps.getMemory
        ? async (key) => deps.getMemory!(session.clientId, key)
        : undefined,
      putNote: deps.putNote
        ? async (input) => deps.putNote!(session.clientId, input)
        : undefined,
      getNote: deps.getNote
        ? async (id) => deps.getNote!(session.clientId, id)
        : undefined,
      linkNotes: deps.linkNotes
        ? async (fromId, toId, rel) =>
            deps.linkNotes!(session.clientId, fromId, toId, rel)
        : undefined,
      searchNotes: deps.searchNotes
        ? async (query, topK) => deps.searchNotes!(session.clientId, query, topK)
        : undefined,
      onToolTrace: deps.onToolTrace
        ? (event) =>
            deps.onToolTrace!({
              ...event,
              sessionId: session.id,
              clientId: session.clientId,
            })
        : undefined,
    };

    let assistantText = "";
    let toolCallsMade = 0;
    const billed = emptyBilledTokens();
    let execution_meta: ExecutionMeta = {
      model_used: primary.model,
      provider: primary.provider,
      failover_occurred: false,
    };

    try {
      const result = await dispatchWithTools(
        env,
        primary.provider,
        primary.model,
        chatMessages,
        allowedTools,
        toolCtx,
        deps.extraTools,
        deps.toolLoop,
      );
      assistantText = result.text;
      toolCallsMade = result.tool_calls_made;
      addBilledTokens(billed, result.usage);
    } catch (primaryErr) {
      if (!(primaryErr instanceof ProviderCallError)) {
        throw primaryErr;
      }
      const result = await dispatchWithTools(
        env,
        fallback.provider,
        fallback.model,
        chatMessages,
        allowedTools,
        toolCtx,
        deps.extraTools,
        deps.toolLoop,
      );
      assistantText = result.text;
      toolCallsMade = result.tool_calls_made;
      addBilledTokens(billed, result.usage);
      execution_meta = {
        model_used: fallback.model,
        provider: fallback.provider,
        failover_occurred: true,
        primary_provider_error: primaryErr.kind,
      };
    }

    execution_meta = {
      ...execution_meta,
      billed_input_tokens: billed.input_tokens,
      billed_output_tokens: billed.output_tokens,
      ...(toolCallsMade > 0 ? { tool_calls_made: toolCallsMade } : {}),
    };

    return {
      assistantText,
      output: buildAssistantOutput(assistantText, includeNl),
      execution_meta,
    };
  };
}

function stripThinkingContent(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/redacted_thinking>\s*/gi, "")
    .replace(/[\s\S]*?<\/think>\s*/gi, "")
    .trim();
}

export function createCapabilitiesResponse(publicBaseUrl?: string) {
  const base = publicBaseUrl?.replace(/\/$/, "") ?? "";
  return {
    intents: [
      {
        intent: "echo",
        params_schema: { type: "object", properties: { text: { type: "string" } } },
      },
    ],
    input_modes: ["structured", "text"],
    output_modes: ["structured", "natural_language"],
    tools: listRegisteredTools(),
    auth: {
      caller: {
        type: "api_key",
        header: "Authorization: Bearer <api_key>",
        client_id_header: "x-orbita-client-id",
        docs: "Pre-issued keys via admin console or POST /v1/admin/api-keys",
      },
      admin: {
        modes: ["admin_token_header", "admin_session_cookie", "device_flow"],
        admin_token_header: "x-orbita-admin-token",
        session_login: "POST /v1/admin/session",
        session_check: "GET /v1/admin/session",
        device_flow: {
          start: "POST /v1/auth/device",
          poll: "GET /v1/auth/device/poll?device_code=...",
          approve: "POST /v1/auth/device/approve",
        },
        console_path: base ? `${base}/admin` : "/admin",
      },
    },
  };
}
