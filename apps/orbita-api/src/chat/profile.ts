import type { AgentEnv } from "@orbita/agent";
import { buildStartHereResult, HUB_CHAT_TOOL_NAMES } from "@orbita/mcp";
import type { AgentProfileSnapshot } from "@orbita/profiles";

export const CHAT_PROFILE_ID = "orbita-chat";

/** Hub MCP tools for this chat, plus the existing web_search tool. */
export const CHAT_ALLOWED_TOOLS = [...HUB_CHAT_TOOL_NAMES, "web_search"];

export type ChatModelEnv = Pick<
  AgentEnv,
  "ANTHROPIC_MODEL" | "MINIMAX_MODEL" | "ORBITA_CHAT_POE_MODEL"
>;

export function resolveChatModelPair(env: ChatModelEnv, providerPref: string | undefined) {
  const anthropic = { provider: "anthropic" as const, model: env.ANTHROPIC_MODEL };
  const minimax = { provider: "minimax" as const, model: env.MINIMAX_MODEL };
  const poe = { provider: "poe" as const, model: env.ORBITA_CHAT_POE_MODEL };
  const pref = providerPref?.trim().toLowerCase();
  if (pref === "minimax") {
    return { primary: minimax, fallback: anthropic, failover_chain: undefined };
  }
  if (pref === "poe") {
    return { primary: poe, fallback: anthropic, failover_chain: [minimax] };
  }
  return { primary: anthropic, fallback: minimax, failover_chain: undefined };
}

export function buildChatSystemPrompt(startHereMemory: string | null): string {
  const brief = buildStartHereResult({ memory: startHereMemory, tools: [] });
  return [
    "你是 Orbita Chat，Jacky 的個人 hub 助理，從瀏覽器使用 Orbita。",
    "預設以繁體中文回答。只有使用者明確要求其他語言時才改用該語言。",
    "先用工具讀記憶、筆記、專案章程、portfolio、GitHub（唯讀）或搜尋，再回答。不要編造個人紀錄。",
    "專案章程用 project_list 與 project_get。needs you 依 effective_tier 排，一份 brief 最多 3 項；tier 4 與 5 的決定每週批次。改章程用 project_update，並寫上 updated_by 與 reason。",
    "portfolio_brief 預設 detail=compact。要鑽進單一專案才傳 detail=full，並帶上 project。",
    "執行者用 ticket_list 找這個 key 的 mandate 工作；清單是空的就立刻結束，不要空等。executor_list / executor_get 看誰負責、是 push 還是 pull。",
    "非 Claude 的決定只附加到 memory hub/inbox：先讀再接在後面，不要整筆覆蓋。",
    "這段對話開始時的 hub/start-here：",
    brief.content,
  ].join("\n\n");
}

export function buildChatProfileSnapshot(args: {
  startHereMemory: string | null;
  env: ChatModelEnv;
  providerPref: string | undefined;
  now?: Date;
}): AgentProfileSnapshot {
  const models = resolveChatModelPair(args.env, args.providerPref);
  return {
    id: CHAT_PROFILE_ID,
    description: "Founder browser chat for the hub tenant",
    model: models.primary,
    fallback_model: models.fallback,
    ...(models.failover_chain ? { failover_chain: models.failover_chain } : {}),
    system_prompt: buildChatSystemPrompt(args.startHereMemory),
    skills: [],
    allowed_tools: [...CHAT_ALLOWED_TOOLS],
    skill_contents: {},
    bound_at: (args.now ?? new Date()).toISOString(),
  };
}
