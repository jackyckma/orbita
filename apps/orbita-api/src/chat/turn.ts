import { AsyncLocalStorage } from "node:async_hooks";
import { createAgentTurnRunner, type AgentTurnRunnerDeps } from "@orbita/agent";
import type { AgentEnv } from "@orbita/agent";
import type { ToolCallTrace } from "@orbita/platform";
import {
  estimateTokens,
  serializeHistoryForLlm,
  type AgentTurnRunner,
} from "@orbita/sessions";
import { estimateTurnUsage } from "./budget.js";

/** Chat stops gathering after this many executed tool calls, then asks for text. */
export const CHAT_MAX_TOOL_STEPS = 12;

export function chatEmptyAnswer(toolCallsMade: number): string {
  return `已執行 ${toolCallsMade} 個工具但未能完成回答，請再試或把問題縮窄`;
}

const turnBags = new AsyncLocalStorage<{ calls: ToolCallTrace[] }>();

export const chatTurnProgress = new AsyncLocalStorage<{
  onTool?: (call: ToolCallTrace) => void | Promise<void>;
}>();

type UsageLogger = {
  info: (obj: Record<string, unknown>, msg?: string) => void;
};

export function attachChatUsage(inner: AgentTurnRunner, logger: UsageLogger): AgentTurnRunner {
  return async (args) => {
    const bag = { calls: [] as ToolCallTrace[] };
    return turnBags.run(bag, async () => {
      const result = await inner(args);
      const prompt = serializeHistoryForLlm(
        args.session.profileSnapshot,
        args.history,
        args.memoryContext,
        args.session.contextSummary,
      );
      const fallbackInput = prompt.reduce(
        (total, message) => total + estimateTokens(message.content),
        0,
      );
      const billedIn = result.execution_meta.billed_input_tokens;
      const billedOut = result.execution_meta.billed_output_tokens;
      const usage = estimateTurnUsage(
        result.execution_meta.provider,
        typeof billedIn === "number" ? billedIn : fallbackInput,
        typeof billedOut === "number" ? billedOut : estimateTokens(result.assistantText),
      );
      logger.info(
        {
          session_id: args.session.id,
          client_id: args.session.clientId,
          provider: result.execution_meta.provider,
          model_used: result.execution_meta.model_used,
          failover_occurred: result.execution_meta.failover_occurred,
          input_tokens_estimate: usage.input_tokens_estimate,
          output_tokens_estimate: usage.output_tokens_estimate,
          cost_eur_estimate: usage.cost_eur_estimate,
        },
        "chat turn usage",
      );
      return {
        ...result,
        execution_meta: {
          ...result.execution_meta,
          usage,
          ...(bag.calls.length > 0 ? { tool_calls: bag.calls } : {}),
        },
      };
    });
  };
}

export function createChatTurnRunner(
  env: AgentEnv,
  deps: AgentTurnRunnerDeps,
  logger: UsageLogger,
): AgentTurnRunner {
  const inner = createAgentTurnRunner(env, {
    ...deps,
    toolLoop: deps.toolLoop ?? {
      maxIterations: CHAT_MAX_TOOL_STEPS,
      maxSteps: CHAT_MAX_TOOL_STEPS,
      emptyAnswer: chatEmptyAnswer,
    },
    onToolTrace: (event) => {
      if (event.phase !== "complete") {
        void deps.onToolTrace?.(event);
        return;
      }
      const call: ToolCallTrace = {
        name: event.tool_name,
        success: event.success === true,
      };
      turnBags.getStore()?.calls.push(call);
      const notify = chatTurnProgress.getStore()?.onTool?.(call);
      return Promise.resolve(notify).finally(() => {
        void deps.onToolTrace?.(event);
      });
    },
  });
  return attachChatUsage(inner, logger);
}
