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

const MAX_TOOL_ITERATIONS = 8;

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
) => void;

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

  let toolCallsMade = 0;
  const usage = emptyBilledTokens();

  try {
    for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
      const response = await client.messages.create({
        model,
        max_tokens: 4096,
        system,
        messages,
        tools: tools.length > 0 ? (tools as Anthropic.Tool[]) : undefined,
      });

      const toolUses = response.content.filter((b) => b.type === "tool_use");
      if (toolUses.length === 0) {
        const text = response.content
          .filter((b) => b.type === "text")
          .map((b) => (b.type === "text" ? b.text : ""))
          .join("");
        addBilledTokens(
          usage,
          response.usage,
          estimateCallTokens(system, messages, text),
        );
        return { text: stripThinkingContent(text), tool_calls_made: toolCallsMade, usage };
      }

      addBilledTokens(
        usage,
        response.usage,
        estimateCallTokens(system, messages, JSON.stringify(response.content)),
      );
      messages.push({ role: "assistant", content: response.content });
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const toolUse of toolUses) {
        if (toolUse.type !== "tool_use") continue;
        const outcome = await executeToolCall(
          toolUse.name,
          JSON.stringify(toolUse.input),
          allowedTools,
          toolCtx,
          extraTools,
        );
        toolCallsMade++;
        toolResults.push({
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: JSON.stringify(outcome),
        });
      }
      messages.push({ role: "user", content: toolResults });
    }

    return { text: "", tool_calls_made: toolCallsMade, usage };
  } catch (err) {
    throw classifyError("anthropic", err);
  }
}

async function callPoeWithTools(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
): Promise<ModelCallResult> {
  if (!env.POE_API_KEY) {
    throw new ProviderCallError("poe", "provider_error", "POE_API_KEY not set");
  }
  const client = new OpenAI({
    apiKey: env.POE_API_KEY,
    baseURL: env.POE_BASE_URL,
  });
  return callOpenAiCompatibleWithTools(
    client,
    "poe",
    model,
    chatMessages,
    allowedTools,
    toolCtx,
    extraTools,
  );
}

async function callOpenAiCompatibleWithTools(
  client: OpenAI,
  provider: string,
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
): Promise<ModelCallResult> {
  const tools = getToolDefinitions(allowedTools, extraTools);
  const messages: OpenAI.ChatCompletionMessageParam[] = chatMessages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  let toolCallsMade = 0;
  const usage = emptyBilledTokens();

  try {
    for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
      const response = await client.chat.completions.create({
        model,
        messages,
        ...(tools.length > 0 ? { tools } : {}),
      });
      const reported = response.usage
        ? {
            input_tokens: response.usage.prompt_tokens,
            output_tokens: response.usage.completion_tokens,
          }
        : undefined;
      const choice = response.choices[0]?.message;
      if (!choice) {
        addBilledTokens(usage, reported, estimateCallTokens("", messages, ""));
        return { text: "", tool_calls_made: toolCallsMade, usage };
      }

      const toolCalls = choice.tool_calls ?? [];
      if (toolCalls.length === 0) {
        const text = stripThinkingContent(choice.content ?? "");
        addBilledTokens(usage, reported, estimateCallTokens("", messages, text));
        return { text, tool_calls_made: toolCallsMade, usage };
      }

      addBilledTokens(
        usage,
        reported,
        estimateCallTokens("", messages, JSON.stringify(choice)),
      );
      messages.push(choice);
      for (const toolCall of toolCalls) {
        if (toolCall.type !== "function") continue;
        const outcome = await executeToolCall(
          toolCall.function.name,
          toolCall.function.arguments,
          allowedTools,
          toolCtx,
          extraTools,
        );
        toolCallsMade++;
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(outcome),
        });
      }
    }

    return { text: "", tool_calls_made: toolCallsMade, usage };
  } catch (err) {
    throw classifyError(provider, err);
  }
}

async function callMinimaxWithTools(
  env: AgentEnv,
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
): Promise<ModelCallResult> {
  if (!env.MINIMAX_API_KEY) {
    throw new ProviderCallError("minimax", "provider_error", "MINIMAX_API_KEY not set");
  }
  const client = new OpenAI({
    apiKey: env.MINIMAX_API_KEY,
    baseURL: env.MINIMAX_BASE_URL,
  });
  return callOpenAiCompatibleWithTools(
    client,
    "minimax",
    model,
    chatMessages,
    allowedTools,
    toolCtx,
    extraTools,
  );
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

async function dispatchWithTools(
  env: AgentEnv,
  provider: AgentProfileSnapshot["model"]["provider"],
  model: string,
  chatMessages: LlmChatMessage[],
  allowedTools: string[],
  toolCtx: ToolExecutionContext,
  extraTools?: readonly ToolDefinition[],
): Promise<ModelCallResult> {
  if (provider === "poe") {
    if (allowedTools.length > 0) {
      return callPoeWithTools(env, model, chatMessages, allowedTools, toolCtx, extraTools);
    }
    return callPoeWithTools(env, model, chatMessages, [], toolCtx, extraTools);
  }
  if (provider === "minimax") {
    if (allowedTools.length > 0) {
      return callMinimaxWithTools(
        env,
        model,
        chatMessages,
        allowedTools,
        toolCtx,
        extraTools,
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

    const providerChain = buildProviderChain(profile, env);

    let assistantText = "";
    let toolCallsMade = 0;
    const billed = emptyBilledTokens();
    let execution_meta: ExecutionMeta = {
      model_used: providerChain[0]!.model,
      provider: providerChain[0]!.provider,
      failover_occurred: false,
    };

    let lastProviderError: ProviderCallError | undefined;
    let succeeded = false;
    for (let i = 0; i < providerChain.length; i += 1) {
      const candidate = providerChain[i]!;
      try {
        const result = await dispatchWithTools(
          env,
          candidate.provider,
          candidate.model,
          chatMessages,
          allowedTools,
          toolCtx,
          deps.extraTools,
        );
        assistantText = result.text;
        toolCallsMade = result.tool_calls_made;
        addBilledTokens(billed, result.usage);
        execution_meta = {
          model_used: candidate.model,
          provider: candidate.provider,
          failover_occurred: i > 0,
          ...(i > 0 && lastProviderError
            ? { primary_provider_error: lastProviderError.kind }
            : {}),
        };
        succeeded = true;
        break;
      } catch (err) {
        if (!(err instanceof ProviderCallError)) {
          throw err;
        }
        lastProviderError = err;
      }
    }
    if (!succeeded) {
      throw lastProviderError ?? new ProviderCallError("unknown", "provider_error", "No providers");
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

function modelRefKey(ref: AgentProfileSnapshot["model"]): string {
  return `${ref.provider}:${ref.model}`;
}

function buildProviderChain(
  profile: AgentProfileSnapshot,
  env: AgentEnv,
): AgentProfileSnapshot["model"][] {
  const fallback = profile.fallback_model ?? {
    provider: "anthropic" as const,
    model: env.ANTHROPIC_MODEL,
  };
  const chain: AgentProfileSnapshot["model"][] = [profile.model];
  const seen = new Set([modelRefKey(profile.model)]);
  const push = (ref: AgentProfileSnapshot["model"]) => {
    const key = modelRefKey(ref);
    if (seen.has(key)) return;
    seen.add(key);
    chain.push(ref);
  };
  push(fallback);
  for (const ref of profile.failover_chain ?? []) {
    push(ref);
  }
  return chain;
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
