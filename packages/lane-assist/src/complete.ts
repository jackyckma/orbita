import {
  callPlainModel,
  ProviderCallError,
  type AgentEnv,
} from "@orbita/agent";
import type { UsageLedgerInput } from "@orbita/sessions";
import { estimateTokens } from "@orbita/sessions";
import {
  assistBudgetExceeded,
  conservativeAssistCallCostEur,
  estimateAssistUsage,
} from "./budget.js";
import {
  assistUsageSource,
  resolveAssistModels,
  type AssistEnv,
} from "./config.js";
import { parseAssistSuggestions } from "./parse.js";
import { ASSIST_PROMPT_VERSION, buildAssistMessages } from "./prompts/v1.js";
import type { AssistCompleteInput, AssistCompleteResult } from "./types.js";
import { AssistCompleteInputSchema } from "./types.js";

export type PlainModelCaller = (
  provider: "minimax" | "anthropic",
  model: string,
  promptForEstimate: string,
) => Promise<{ text: string; provider: string; model: string; inputTokens: number; outputTokens: number }>;

export type AssistCompleteDeps = {
  clientId: string;
  assistEnv: AssistEnv;
  agentEnv: AgentEnv;
  now?: () => Date;
  monthSpendEur: (clientId: string, month: string) => Promise<number>;
  recordUsage: (input: UsageLedgerInput) => Promise<void>;
  /** Tests inject a fake provider; production uses callPlainModel. */
  callModel?: PlainModelCaller;
};

export class AssistBudgetError extends Error {
  readonly code = "assist_budget_exceeded";
  constructor(
    public readonly spentEur: number,
    public readonly budgetEur: number,
  ) {
    super(
      `Assist monthly budget exceeded (${spentEur.toFixed(2)} EUR spent of ${budgetEur.toFixed(2)} EUR cap). No model call was made.`,
    );
    this.name = "AssistBudgetError";
  }
}

export async function assistComplete(
  deps: AssistCompleteDeps,
  rawInput: unknown,
): Promise<AssistCompleteResult> {
  const parsed = AssistCompleteInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new Error(parsed.error.errors.map((e) => e.message).join("; "));
  }
  const input: AssistCompleteInput = parsed.data;
  const now = deps.now?.() ?? new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const spent = await deps.monthSpendEur(deps.clientId, month);
  const messages = buildAssistMessages(input.task, input.text, input.context);
  const promptForEstimate = messages.map((m) => m.content).join("\n");
  const reserved = conservativeAssistCallCostEur(promptForEstimate);
  if (assistBudgetExceeded(spent, reserved, deps.assistEnv.budgetEur)) {
    throw new AssistBudgetError(spent, deps.assistEnv.budgetEur);
  }

  const { primary, fallback } = resolveAssistModels(
    deps.agentEnv,
    deps.assistEnv,
    input.caller,
  );

  let text = "";
  let provider = primary.provider;
  let modelUsed = primary.model;
  let failover = false;
  let primaryError: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;

  const runCall = deps.callModel
    ? async (prov: "minimax" | "anthropic", model: string) => {
        const out = await deps.callModel!(prov, model, promptForEstimate);
        return {
          text: out.text,
          usage: { input_tokens: out.inputTokens, output_tokens: out.outputTokens },
        };
      }
    : async (prov: "minimax" | "anthropic", model: string) => {
        const out = await callPlainModel(deps.agentEnv, prov, model, messages);
        return { text: out.text, usage: out.usage };
      };

  try {
    const result = await runCall(primary.provider, primary.model);
    text = result.text;
    inputTokens = result.usage.input_tokens;
    outputTokens = result.usage.output_tokens;
  } catch (primaryErr) {
    if (!(primaryErr instanceof ProviderCallError)) throw primaryErr;
    primaryError = primaryErr.kind;
    const result = await runCall(fallback.provider, fallback.model);
    text = result.text;
    provider = fallback.provider;
    modelUsed = fallback.model;
    failover = true;
    inputTokens = result.usage.input_tokens;
    outputTokens = result.usage.output_tokens;
  }

  if (!deps.callModel && (inputTokens === 0 && outputTokens === 0)) {
    inputTokens = estimateTokens(promptForEstimate);
    outputTokens = estimateTokens(text);
  }

  const suggestions = parseAssistSuggestions(input.task, text);
  const usage = estimateAssistUsage(provider, inputTokens, outputTokens);

  await deps.recordUsage({
    clientId: deps.clientId,
    at: now,
    eur: usage.cost_eur_estimate,
    tokens: usage.input_tokens_estimate + usage.output_tokens_estimate,
    model: modelUsed,
    source: assistUsageSource(input.caller),
  });

  return {
    task: input.task,
    suggestions,
    prompt_version: ASSIST_PROMPT_VERSION,
    execution_meta: {
      model_used: modelUsed,
      provider,
      failover_occurred: failover,
      ...(primaryError ? { primary_provider_error: primaryError } : {}),
      usage,
    },
  };
}