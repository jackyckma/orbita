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

/** Ticket owners used for platform task attribution (executor ids). */
export const PLATFORM_TICKET_OWNER = {
  claude: "claude-hub",
  chatgpt: "chatgpt-tasks",
  grok: "grok-bot",
  antigravity: "antigravity",
} as const satisfies Record<Exclude<PlatformId, "cursor">, string>;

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

export type PlatformDailyTicketSnapshot = {
  owner: string;
  status: string;
  title: string;
  /** ISO-8601 (typically updated_at) for UTC-day membership */
  event_at: string;
};

export type PlatformDailyHarnessRunSnapshot = {
  /** Orbita scheduler harness — errors never land on a platform row */
  runtime: "orbita";
  status: string;
  error: string | null;
  started_at: string;
};

export type PlatformDailyAgentAuditSnapshot = {
  /** Executor id when the audit row is attributed (e.g. claude-hub) */
  attributed_executor: string;
  decision: string;
  operation: string;
  event_at: string;
};

export type PlatformTicketsQuery = {
  enabled: boolean;
  /** True when ticket_list (or equivalent) ran for this report window */
  queried: boolean;
};

export type PlatformDailyReportInput = {
  utc_day: string;
  now_ms: number;
  notes: PlatformDailyNoteSnapshot[];
  executors: ExecutorRecord[];
  heartbeat: Record<string, unknown> | null;
  tickets?: PlatformDailyTicketSnapshot[];
  tickets_query?: PlatformTicketsQuery;
  harness_runs?: PlatformDailyHarnessRunSnapshot[];
  agent_audit?: PlatformDailyAgentAuditSnapshot[];
};

export type PlatformDailyReportResult = {
  platforms: PlatformDailyRow[];
  unattributed: PlatformMetric;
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

type PlatformBucket = {
  tasks: number;
  wakes: number;
  errors: number;
  what: string[];
};

function emptyBuckets(): Record<PlatformId, PlatformBucket> {
  return {
    claude: { tasks: 0, wakes: 0, errors: 0, what: [] },
    chatgpt: { tasks: 0, wakes: 0, errors: 0, what: [] },
    cursor: { tasks: 0, wakes: 0, errors: 0, what: [] },
    grok: { tasks: 0, wakes: 0, errors: 0, what: [] },
    antigravity: { tasks: 0, wakes: 0, errors: 0, what: [] },
  };
}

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

function executorRowExists(executors: ExecutorRecord[], executorId: string): boolean {
  return executors.some((row) => row.id === executorId);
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

function ticketPlatform(owner: string): PlatformId | null {
  switch (owner) {
    case PLATFORM_TICKET_OWNER.claude:
      return "claude";
    case PLATFORM_TICKET_OWNER.chatgpt:
      return "chatgpt";
    case PLATFORM_TICKET_OWNER.grok:
      return "grok";
    case PLATFORM_TICKET_OWNER.antigravity:
      return "antigravity";
    default:
      return null;
  }
}

function isTicketErrorStatus(status: string): boolean {
  return status === "blocked";
}

function isAuditError(decision: string): boolean {
  const normalized = decision.toLowerCase();
  return normalized === "deny" || normalized === "denied" || normalized === "error";
}

function hasClaudeAuditOnDay(input: PlatformDailyReportInput): boolean {
  return (input.agent_audit ?? []).some(
    (row) =>
      row.attributed_executor === PLATFORM_TICKET_OWNER.claude &&
      onUtcDay(row.event_at, input.utc_day),
  );
}

function ticketTasksMetric(
  platform: Exclude<PlatformId, "cursor">,
  ownerId: string,
  input: PlatformDailyReportInput,
  measuredTaskCount: number,
): PlatformMetric {
  const query = input.tickets_query;
  const auditOnly =
    platform === "claude" && hasClaudeAuditOnDay(input) && measuredTaskCount > 0;
  if (auditOnly && (!query?.enabled || !query.queried)) {
    return measuredMetric(measuredTaskCount, "agent_audit:claude-hub");
  }
  if (!query?.enabled) {
    return unavailableMetric("tickets");
  }
  if (!query.queried) {
    return unavailableMetric("tickets");
  }
  const ownerExists = executorRowExists(input.executors, ownerId);
  if (!ownerExists && measuredTaskCount === 0) {
    return measuredMetric(0, `tickets:owner=${ownerId}`);
  }
  if (!ownerExists) {
    return unavailableMetric("tickets");
  }
  const source =
    platform === "claude" && (input.agent_audit?.length ?? 0) > 0
      ? "tickets+agent_audit:claude-hub"
      : `tickets:owner=${ownerId}`;
  return measuredMetric(measuredTaskCount, source);
}

function ticketBackedErrorsMetric(
  platform: Exclude<PlatformId, "cursor" | "grok">,
  ownerId: string,
  input: PlatformDailyReportInput,
  errorCount: number,
  source: string,
  taskCount: number,
): PlatformMetric {
  if (errorCount > 0) {
    return measuredMetric(errorCount, source);
  }
  const tasks = ticketTasksMetric(platform, ownerId, input, taskCount);
  if (tasks.kind === "unavailable") {
    return unavailableMetric(source);
  }
  return measuredMetric(0, source);
}

function cursorTasksMetric(count: number): PlatformMetric {
  return measuredMetric(count, "type=dispatch");
}

function cursorWakesMetric(count: number): PlatformMetric {
  return measuredMetric(count, "trigger_automation");
}

function rowErrorsMetric(count: number, source: string): PlatformMetric {
  if (count > 0) {
    return measuredMetric(count, source);
  }
  return measuredMetric(0, source);
}

function classifyNotes(
  notes: PlatformDailyNoteSnapshot[],
  utcDay: string,
  buckets: Record<PlatformId, PlatformBucket>,
): number {
  let unattributed = 0;

  for (const note of notes) {
    const eventAt =
      note.kind === "dispatch" ? dispatchEventAt(note) : instructionEventAt(note);
    if (!onUtcDay(eventAt, utcDay)) continue;

    if (note.kind === "dispatch") {
      if (readString(note.frontmatter, "type") !== "dispatch") {
        unattributed += 1;
        continue;
      }
      const outcome = readString(note.frontmatter, "outcome");
      if (outcome === "dispatched") {
        buckets.cursor.tasks += 1;
        const repo = readString(note.frontmatter, "repo");
        pushWhat(
          buckets.cursor.what,
          repo ? `dispatch ${repo}` : note.title || "dispatch dispatched",
        );
      } else if (isFailedDispatchOutcome(outcome)) {
        buckets.cursor.errors += 1;
        pushWhat(buckets.cursor.what, note.title || `dispatch ${outcome ?? "failed"}`);
      } else {
        unattributed += 1;
      }
      continue;
    }

    if (readString(note.frontmatter, "type") !== "instruction") {
      unattributed += 1;
      continue;
    }
    const executor = readString(note.frontmatter, "executor");
    const outcome = readString(note.frontmatter, "outcome");
    if (executor === "cursor") {
      if (isCountableWake(outcome)) {
        buckets.cursor.wakes += 1;
        const repo = readString(note.frontmatter, "project");
        const lane = readString(note.frontmatter, "lane");
        pushWhat(
          buckets.cursor.what,
          repo && lane ? `wake ${repo} ${lane}` : note.title || "automation wake",
        );
      } else if (isFailedWakeOutcome(outcome)) {
        buckets.cursor.errors += 1;
        pushWhat(buckets.cursor.what, note.title || `wake ${outcome ?? "failed"}`);
      } else {
        unattributed += 1;
      }
      continue;
    }
    if (executor === "grok") {
      if (isCountableWake(outcome)) {
        buckets.grok.wakes += 1;
        const target = readString(note.frontmatter, "grok_target");
        pushWhat(buckets.grok.what, target ? `wake grok:${target}` : note.title || "grok wake");
      } else if (isFailedWakeOutcome(outcome)) {
        buckets.grok.errors += 1;
        pushWhat(buckets.grok.what, note.title || `wake ${outcome ?? "failed"}`);
      } else {
        unattributed += 1;
      }
      continue;
    }

    unattributed += 1;
  }

  return unattributed;
}

function classifyTickets(
  tickets: PlatformDailyTicketSnapshot[],
  utcDay: string,
  buckets: Record<PlatformId, PlatformBucket>,
): number {
  let unattributed = 0;
  for (const ticket of tickets) {
    if (!onUtcDay(ticket.event_at, utcDay)) continue;
    const platform = ticketPlatform(ticket.owner);
    if (!platform) {
      unattributed += 1;
      continue;
    }
    buckets[platform].tasks += 1;
    pushWhat(buckets[platform].what, ticket.title || `ticket ${ticket.owner}`);
    if (isTicketErrorStatus(ticket.status)) {
      buckets[platform].errors += 1;
      pushWhat(buckets[platform].what, `ticket blocked ${ticket.title || ticket.owner}`);
    }
  }
  return unattributed;
}

function classifyAgentAudit(
  rows: PlatformDailyAgentAuditSnapshot[],
  utcDay: string,
  buckets: Record<PlatformId, PlatformBucket>,
): number {
  let unattributed = 0;
  for (const row of rows) {
    if (!onUtcDay(row.event_at, utcDay)) continue;
    if (row.attributed_executor !== PLATFORM_TICKET_OWNER.claude) {
      unattributed += 1;
      continue;
    }
    buckets.claude.tasks += 1;
    pushWhat(buckets.claude.what, `${row.operation} ${row.decision}`);
    if (isAuditError(row.decision)) {
      buckets.claude.errors += 1;
    }
  }
  return unattributed;
}

function runnerNamesAntigravity(text: string): boolean {
  return /\bantigravity\b/i.test(text);
}

function classifyHeartbeatAntigravity(
  heartbeat: Record<string, unknown> | null,
  utcDay: string,
  buckets: Record<PlatformId, PlatformBucket>,
): number {
  if (!heartbeat) return 0;
  const at = readString(heartbeat, "at");
  if (!at || !onUtcDay(at, utcDay)) return 0;

  let unattributed = 0;
  const lastResult = readString(heartbeat, "last_result");
  if (lastResult && runnerNamesAntigravity(lastResult) && /fail|error/i.test(lastResult)) {
    buckets.antigravity.errors += 1;
    pushWhat(buckets.antigravity.what, `runner ${lastResult}`);
  } else if (lastResult && /fail|error/i.test(lastResult)) {
    unattributed += 1;
  }
  return unattributed;
}

function classifyHarnessRuns(
  runs: PlatformDailyHarnessRunSnapshot[],
  utcDay: string,
): number {
  let unattributed = 0;
  for (const run of runs) {
    if (run.runtime !== "orbita") continue;
    if (!onUtcDay(run.started_at, utcDay)) continue;
    if (run.error && run.error.trim().length > 0) {
      unattributed += 1;
    }
  }
  return unattributed;
}

function buildRow(
  id: PlatformId,
  day: string,
  bucket: PlatformBucket,
  input: PlatformDailyReportInput,
  taskMetric: PlatformMetric,
  wakesMetric: PlatformMetric,
  errorsSource: string,
): PlatformDailyRow {
  return {
    id,
    day,
    tasks: taskMetric,
    wakes: wakesMetric,
    tokens: tokensUnavailable(),
    errors: rowErrorsMetric(bucket.errors, errorsSource),
    quota: quotaMetric(input.executors, PLATFORM_EXECUTOR_IDS[id], input.now_ms),
    what: bucket.what,
  };
}

/** Pure UTC-day platform rollup from in-repo snapshots (no vendor APIs). */
export function buildPlatformDailyReport(
  input: PlatformDailyReportInput,
): PlatformDailyReportResult {
  const buckets = emptyBuckets();
  let unattributedCount = 0;

  unattributedCount += classifyNotes(input.notes, input.utc_day, buckets);
  unattributedCount += classifyTickets(input.tickets ?? [], input.utc_day, buckets);
  unattributedCount += classifyAgentAudit(input.agent_audit ?? [], input.utc_day, buckets);
  unattributedCount += classifyHeartbeatAntigravity(
    input.heartbeat,
    input.utc_day,
    buckets,
  );
  unattributedCount += classifyHarnessRuns(input.harness_runs ?? [], input.utc_day);

  const platforms: PlatformDailyRow[] = [
    {
      id: "claude",
      day: input.utc_day,
      tasks: ticketTasksMetric(
        "claude",
        PLATFORM_TICKET_OWNER.claude,
        input,
        buckets.claude.tasks,
      ),
      wakes: unavailableMetric("trigger_automation"),
      tokens: tokensUnavailable(),
      errors: ticketBackedErrorsMetric(
        "claude",
        PLATFORM_TICKET_OWNER.claude,
        input,
        buckets.claude.errors,
        "claude-hub+tickets",
        buckets.claude.tasks,
      ),
      quota: quotaMetric(input.executors, PLATFORM_EXECUTOR_IDS.claude, input.now_ms),
      what: buckets.claude.what,
    },
    {
      id: "chatgpt",
      day: input.utc_day,
      tasks: ticketTasksMetric(
        "chatgpt",
        PLATFORM_TICKET_OWNER.chatgpt,
        input,
        buckets.chatgpt.tasks,
      ),
      wakes: unavailableMetric("trigger_automation"),
      tokens: tokensUnavailable(),
      errors: ticketBackedErrorsMetric(
        "chatgpt",
        PLATFORM_TICKET_OWNER.chatgpt,
        input,
        buckets.chatgpt.errors,
        "tickets",
        buckets.chatgpt.tasks,
      ),
      quota: quotaMetric(input.executors, PLATFORM_EXECUTOR_IDS.chatgpt, input.now_ms),
      what: buckets.chatgpt.what,
    },
    buildRow(
      "cursor",
      input.utc_day,
      buckets.cursor,
      input,
      cursorTasksMetric(buckets.cursor.tasks),
      cursorWakesMetric(buckets.cursor.wakes),
      "dispatch_notes+trigger_automation",
    ),
    buildRow(
      "grok",
      input.utc_day,
      buckets.grok,
      input,
      ticketTasksMetric(
        "grok",
        PLATFORM_TICKET_OWNER.grok,
        input,
        buckets.grok.tasks,
      ),
      measuredMetric(buckets.grok.wakes, "trigger_automation"),
      "tickets+trigger_automation",
    ),
    {
      id: "antigravity",
      day: input.utc_day,
      tasks:
        buckets.antigravity.tasks > 0
          ? measuredMetric(
              buckets.antigravity.tasks,
              `tickets:owner=${PLATFORM_TICKET_OWNER.antigravity}`,
            )
          : unavailableMetric("tickets"),
      wakes: unavailableMetric("trigger_automation"),
      tokens: tokensUnavailable(),
      errors:
        buckets.antigravity.errors > 0
          ? measuredMetric(buckets.antigravity.errors, "runner/tickets")
          : unavailableMetric("runner/wsl-home/heartbeat"),
      quota: quotaMetric(
        input.executors,
        PLATFORM_EXECUTOR_IDS.antigravity,
        input.now_ms,
      ),
      what: buckets.antigravity.what,
    },
  ];

  const unattributed: PlatformMetric =
    unattributedCount > 0
      ? measuredMetric(unattributedCount, "unattributed")
      : measuredMetric(0, "unattributed");

  return { platforms, unattributed };
}