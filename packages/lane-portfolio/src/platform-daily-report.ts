import type { ExecutorRecord } from "./executors.js";
import { quotaEstimateState } from "./quota-preference.js";

export const PLATFORM_UNAVAILABLE = "unavailable" as const;

export type PlatformId = "claude" | "chatgpt" | "cursor" | "grok" | "antigravity";

export const PLATFORM_IDS: readonly PlatformId[] = [
  "claude",
  "chatgpt",
  "cursor",
  "grok",
  "antigravity",
] as const;

export type PlatformMetricKind = "measured" | "estimated" | "unavailable";

export type PlatformMetric = {
  value: number | typeof PLATFORM_UNAVAILABLE;
  kind: PlatformMetricKind;
  source: string;
};

export type PlatformDailyRow = {
  id: PlatformId;
  day: string;
  tasks: PlatformMetric;
  wakes: PlatformMetric;
  tokens: PlatformMetric;
  errors: PlatformMetric;
  quota: PlatformMetric;
  what: string[];
};

export type PlatformDailyNoteSnapshot = {
  kind: "dispatch" | "instruction";
  title: string;
  frontmatter: Record<string, unknown>;
  /** ISO-8601 time used for UTC-day membership */
  event_at: string;
};

export type PlatformDailyReportInput = {
  utc_day: string;
  now_ms: number;
  notes: PlatformDailyNoteSnapshot[];
  executors: ExecutorRecord[];
  heartbeat: Record<string, unknown> | null;
};

const WHAT_MAX = 8;
const WHAT_ITEM_MAX = 120;

const PLATFORM_EXECUTOR_IDS: Record<PlatformId, readonly string[]> = {
  claude: ["claude-hub"],
  chatgpt: ["chatgpt-tasks"],
  cursor: ["cursor-cloud-agents", "cursor-automations"],
  grok: ["grok-bot"],
  antigravity: ["antigravity"],
};

export function utcDayId(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

function readString(fm: Record<string, unknown>, key: string): string | undefined {
  const value = fm[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function onUtcDay(eventAt: string, utcDay: string): boolean {
  const ms = Date.parse(eventAt);
  return Number.isFinite(ms) && utcDayId(ms) === utcDay;
}

function unavailableMetric(source: string): PlatformMetric {
  return {
    value: PLATFORM_UNAVAILABLE,
    kind: "unavailable",
    source,
  };
}

function measuredMetric(value: number, source: string): PlatformMetric {
  return { value, kind: "measured", source };
}

function estimatedMetric(value: number, source: string): PlatformMetric {
  return { value, kind: "estimated", source };
}

function pushWhat(list: string[], text: string): void {
  if (list.length >= WHAT_MAX) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  list.push(
    trimmed.length > WHAT_ITEM_MAX
      ? `${trimmed.slice(0, WHAT_ITEM_MAX - 1)}…`
      : trimmed,
  );
}

function dispatchEventAt(note: PlatformDailyNoteSnapshot): string {
  return (
    readString(note.frontmatter, "dispatched_at") ??
    readString(note.frontmatter, "triggered_at") ??
    note.event_at
  );
}

function instructionEventAt(note: PlatformDailyNoteSnapshot): string {
  return readString(note.frontmatter, "triggered_at") ?? note.event_at;
}

function isFailedDispatchOutcome(outcome: string | undefined): boolean {
  return (
    outcome === "failed" ||
    outcome === "daily_cap_reached" ||
    outcome === "quota_deferred"
  );
}

function isFailedWakeOutcome(outcome: string | undefined): boolean {
  return outcome === "failed" || outcome === "daily_cap_reached";
}

function isCountableWake(outcome: string | undefined): boolean {
  return outcome === "sent";
}

function findExecutor(
  executors: ExecutorRecord[],
  ids: readonly string[],
): ExecutorRecord | undefined {
  for (const id of ids) {
    const row = executors.find((entry) => entry.id === id);
    if (row) return row;
  }
  return undefined;
}

function quotaMetric(
  executors: ExecutorRecord[],
  ids: readonly string[],
  nowMs: number,
): PlatformMetric {
  const executor = findExecutor(executors, ids);
  if (!executor) {
    return unavailableMetric("executor_capabilities");
  }
  const state = quotaEstimateState(executor, nowMs);
  if (state === "unknown") {
    return unavailableMetric(`executor:${executor.id}`);
  }
  const remaining = executor.quota_remaining!;
  const at = executor.quota_estimated_at ?? "unknown";
  return estimatedMetric(remaining, `executor:${executor.id}@${at}`);
}

function tokensUnavailable(): PlatformMetric {
  return unavailableMetric("usage_ledger");
}

function buildCursorRow(
  input: PlatformDailyReportInput,
): PlatformDailyRow {
  const { utc_day, notes, executors, now_ms } = input;
  let tasks = 0;
  let wakes = 0;
  let errors = 0;
  const what: string[] = [];

  for (const note of notes) {
    if (!onUtcDay(
      note.kind === "dispatch" ? dispatchEventAt(note) : instructionEventAt(note),
      utc_day,
    )) {
      continue;
    }
    if (note.kind === "dispatch") {
      const outcome = readString(note.frontmatter, "outcome");
      if (outcome === "dispatched") {
        tasks += 1;
        const repo = readString(note.frontmatter, "repo");
        pushWhat(what, repo ? `dispatch ${repo}` : note.title || "dispatch dispatched");
      } else if (isFailedDispatchOutcome(outcome)) {
        errors += 1;
        pushWhat(what, note.title || `dispatch ${outcome ?? "failed"}`);
      }
      continue;
    }
    if (readString(note.frontmatter, "type") !== "instruction") continue;
    const executor = readString(note.frontmatter, "executor");
    if (executor !== "cursor") continue;
    const outcome = readString(note.frontmatter, "outcome");
    if (isCountableWake(outcome)) {
      wakes += 1;
      const repo = readString(note.frontmatter, "project");
      const lane = readString(note.frontmatter, "lane");
      pushWhat(
        what,
        repo && lane ? `wake ${repo} ${lane}` : note.title || "automation wake",
      );
    } else if (isFailedWakeOutcome(outcome)) {
      errors += 1;
      pushWhat(what, note.title || `wake ${outcome ?? "failed"}`);
    }
  }

  return {
    id: "cursor",
    day: utc_day,
    tasks:
      tasks > 0
        ? measuredMetric(tasks, "type=dispatch")
        : measuredMetric(0, "type=dispatch"),
    wakes:
      wakes > 0
        ? measuredMetric(wakes, "trigger_automation")
        : measuredMetric(0, "trigger_automation"),
    tokens: tokensUnavailable(),
    errors:
      errors > 0
        ? measuredMetric(errors, "dispatch_notes+trigger_automation")
        : measuredMetric(0, "dispatch_notes+trigger_automation"),
    quota: quotaMetric(executors, PLATFORM_EXECUTOR_IDS.cursor, now_ms),
    what,
  };
}

function buildGrokRow(input: PlatformDailyReportInput): PlatformDailyRow {
  const { utc_day, notes, executors, now_ms } = input;
  let wakes = 0;
  let errors = 0;
  const what: string[] = [];

  for (const note of notes) {
    if (note.kind !== "instruction") continue;
    if (!onUtcDay(instructionEventAt(note), utc_day)) continue;
    if (readString(note.frontmatter, "executor") !== "grok") continue;
    const outcome = readString(note.frontmatter, "outcome");
    if (isCountableWake(outcome)) {
      wakes += 1;
      const target = readString(note.frontmatter, "grok_target");
      pushWhat(what, target ? `wake grok:${target}` : note.title || "grok wake");
    } else if (isFailedWakeOutcome(outcome)) {
      errors += 1;
      pushWhat(what, note.title || `wake ${outcome ?? "failed"}`);
    }
  }

  return {
    id: "grok",
    day: utc_day,
    tasks: unavailableMetric("tickets"),
    wakes:
      wakes > 0
        ? measuredMetric(wakes, "trigger_automation")
        : measuredMetric(0, "trigger_automation"),
    tokens: tokensUnavailable(),
    errors:
      errors > 0
        ? measuredMetric(errors, "trigger_automation")
        : measuredMetric(0, "trigger_automation"),
    quota: quotaMetric(executors, PLATFORM_EXECUTOR_IDS.grok, now_ms),
    what,
  };
}

function buildChatgptRow(input: PlatformDailyReportInput): PlatformDailyRow {
  return {
    id: "chatgpt",
    day: input.utc_day,
    tasks: unavailableMetric("tickets"),
    wakes: unavailableMetric("trigger_automation"),
    tokens: tokensUnavailable(),
    errors: unavailableMetric("tickets"),
    quota: quotaMetric(input.executors, PLATFORM_EXECUTOR_IDS.chatgpt, input.now_ms),
    what: [],
  };
}

function buildClaudeRow(input: PlatformDailyReportInput): PlatformDailyRow {
  return {
    id: "claude",
    day: input.utc_day,
    tasks: unavailableMetric("tickets+agent_audit"),
    wakes: unavailableMetric("trigger_automation"),
    tokens: tokensUnavailable(),
    errors: unavailableMetric("claude-hub"),
    quota: quotaMetric(input.executors, PLATFORM_EXECUTOR_IDS.claude, input.now_ms),
    what: [],
  };
}

function heartbeatAntigravityErrors(
  heartbeat: Record<string, unknown> | null,
): { errors: number; what: string[] } {
  if (!heartbeat) {
    return { errors: 0, what: [] };
  }
  const engines =
    heartbeat.engines &&
    typeof heartbeat.engines === "object" &&
    !Array.isArray(heartbeat.engines)
      ? (heartbeat.engines as Record<string, unknown>)
      : {};
  const what: string[] = [];
  let errors = 0;
  const lastResult = readString(heartbeat, "last_result");
  if (lastResult && /fail|error/i.test(lastResult)) {
    errors += 1;
    pushWhat(what, `runner ${lastResult}`);
  }
  if (engines.antigravity === false) {
    pushWhat(what, "antigravity engine offline");
  }
  return { errors, what };
}

function buildAntigravityRow(input: PlatformDailyReportInput): PlatformDailyRow {
  const hb = heartbeatAntigravityErrors(input.heartbeat);
  return {
    id: "antigravity",
    day: input.utc_day,
    tasks: unavailableMetric("tickets"),
    wakes: unavailableMetric("trigger_automation"),
    tokens: tokensUnavailable(),
    errors:
      hb.errors > 0
        ? measuredMetric(hb.errors, "runner/wsl-home/heartbeat")
        : unavailableMetric("runner/wsl-home/heartbeat"),
    quota: quotaMetric(
      input.executors,
      PLATFORM_EXECUTOR_IDS.antigravity,
      input.now_ms,
    ),
    what: hb.what,
  };
}

/** Pure UTC-day platform rollup from in-repo snapshots (no vendor APIs). */
export function buildPlatformDailyReport(
  input: PlatformDailyReportInput,
): PlatformDailyRow[] {
  return [
    buildClaudeRow(input),
    buildChatgptRow(input),
    buildCursorRow(input),
    buildGrokRow(input),
    buildAntigravityRow(input),
  ];
}