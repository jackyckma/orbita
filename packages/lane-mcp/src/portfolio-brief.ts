import type { MemoryDb } from "@orbita/memory";
import { getMemoryByKey, getNoteById, listNotes, schema } from "@orbita/memory";
import {
  buildPlatformDailyReport,
  buildPortfolioBrief,
  compactPortfolioBrief,
  listExecutors,
  loadPortfolioRegistry,
  parseHubReportFromNoteBody,
  platformUtcDayId,
  type CompactPortfolioBrief,
  type ExecutorStore,
  type PlatformDailyNoteSnapshot,
  type PlatformDailyTicketSnapshot,
  type PlatformTicketsQuery,
  type PortfolioBrief,
  type PortfolioReportNote,
  type ProjectCharterStore,
} from "@orbita/portfolio";
import { desc, eq } from "drizzle-orm";

export type PortfolioBriefDetail = "compact" | "full";

export const PORTFOLIO_BRIEF_TOOL_DESCRIPTION =
  "Portfolio hub brief as JSON. detail=compact is the default: for each enabled project, only the latest report in the period on each edge (repo, deploy, runtime), with status, updated_at, a 7-character source_sha, and shipped, needs_founder, risks, and ask each trimmed to about 600 characters, plus staleness findings and a sha-chain summary. It omits embedded report JSON and older reports. The brief root includes needs_you (capped at 3, ranked by effective_tier; tier 4 and 5 are omitted) and waiting_on_external (external waits; does not count toward the needs_you cap). The root also includes platforms: one UTC-day row per preset AI platform (claude, chatgpt, cursor, grok, antigravity) with tasks, wakes, tokens, errors, quota, and a short what list; each metric is measured, estimated, or the string unavailable. detail=full returns every report in the period, including bodies and embedded JSON, and can be hundreds of thousands of characters — use it only to drill into one project, and pass project. The project filter works in both modes. Each project also includes priority_tier, autonomy_level, temp_boost, effective_tier, and charter_status when a charter matches the registry slug or github repo. project_list has the tier shares and stop-for-founder categories. Omit since for the last 7 days. since must be ISO-8601 (example 2026-12-04T00:00:00.000Z); words like today or 7d are rejected.";

export const PORTFOLIO_BRIEF_DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const { notes: notesTable } = schema;

/** Missing since means the 7 days before until (or now). Invalid timestamps throw. */
export function resolvePortfolioWindow(input: {
  since?: string;
  until?: string;
  now?: Date;
}): { since: string; until: string } {
  const now = input.now ?? new Date();
  const until = input.until?.trim() ? input.until.trim() : now.toISOString();
  const untilMs = Date.parse(until);
  if (Number.isNaN(untilMs)) {
    throw new Error("until must be an ISO-8601 timestamp such as 2026-12-11T00:00:00.000Z");
  }
  const since = input.since?.trim()
    ? input.since.trim()
    : new Date(untilMs - PORTFOLIO_BRIEF_DEFAULT_WINDOW_MS).toISOString();
  const sinceMs = Date.parse(since);
  if (Number.isNaN(sinceMs)) {
    throw new Error("since must be an ISO-8601 timestamp such as 2026-12-04T00:00:00.000Z");
  }
  if (sinceMs >= untilMs) {
    throw new Error("since must be before until");
  }
  return { since, until };
}

export type PortfolioBriefDeps = {
  clientId: string;
  memoryDb: MemoryDb;
  charters?: ProjectCharterStore;
  executorStore?: ExecutorStore;
  /** When set and enabled, ticket_list results feed platform task attribution. */
  tickets?: {
    query: PlatformTicketsQuery;
    items: PlatformDailyTicketSnapshot[];
  };
  now?: Date;
};

function toReportNote(
  id: string,
  updated_at: string,
  frontmatter: Record<string, unknown>,
  body: string,
): PortfolioReportNote {
  return {
    id,
    updated_at,
    frontmatter,
    body,
    parsed_report: parseHubReportFromNoteBody(body),
  };
}

function frontmatterRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

async function loadPlatformDailyNoteSnapshots(
  memoryDb: MemoryDb,
  clientId: string,
): Promise<PlatformDailyNoteSnapshot[]> {
  const rows = await memoryDb.db
    .select({
      title: notesTable.title,
      frontmatter: notesTable.frontmatter,
      updatedAt: notesTable.updatedAt,
    })
    .from(notesTable)
    .where(eq(notesTable.clientId, clientId))
    .orderBy(desc(notesTable.updatedAt))
    .limit(3000);

  const snapshots: PlatformDailyNoteSnapshot[] = [];
  for (const row of rows) {
    const frontmatter = frontmatterRecord(row.frontmatter);
    const type = frontmatter.type;
    if (type === "dispatch") {
      snapshots.push({
        kind: "dispatch",
        title: row.title ?? "",
        frontmatter,
        event_at: row.updatedAt.toISOString(),
      });
    } else if (type === "instruction") {
      snapshots.push({
        kind: "instruction",
        title: row.title ?? "",
        frontmatter,
        event_at: row.updatedAt.toISOString(),
      });
    }
  }
  return snapshots;
}

async function loadRunnerHeartbeat(
  memoryDb: MemoryDb,
  clientId: string,
): Promise<Record<string, unknown> | null> {
  const raw = await getMemoryByKey(memoryDb, clientId, "runner/wsl-home/heartbeat");
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveExecutors(deps: PortfolioBriefDeps) {
  const stored = deps.executorStore
    ? await deps.executorStore.listRecords(deps.clientId)
    : [];
  return listExecutors(deps.clientId, stored);
}

/** Load type=report notes for portfolio_brief (client-scoped). */
export async function fetchPortfolioReportNotes(
  deps: PortfolioBriefDeps,
  filters: {
    project?: string;
  },
): Promise<PortfolioReportNote[]> {
  const items = await listNotes(deps.memoryDb, deps.clientId, 500, {
    type: "report",
    project: filters.project,
  });

  const records = await Promise.all(
    items.map((item) => getNoteById(deps.memoryDb, deps.clientId, item.id)),
  );

  return records
    .filter((note): note is NonNullable<typeof note> => note != null)
    .map((note) =>
      toReportNote(
        note.id,
        note.updated_at,
        note.frontmatter,
        note.body,
      ),
    );
}

export async function portfolioBrief(
  deps: PortfolioBriefDeps,
  input: {
    since?: string;
    until?: string;
    project?: string;
    detail?: PortfolioBriefDetail;
  },
): Promise<PortfolioBrief | CompactPortfolioBrief> {
  const detail = input.detail ?? "compact";
  const now = deps.now ?? new Date();
  const period = resolvePortfolioWindow({ since: input.since, until: input.until, now });
  const untilMs = Date.parse(period.until);
  const utcDay = platformUtcDayId(untilMs);
  const notes = await fetchPortfolioReportNotes(deps, {
    project: input.project,
  });

  const charters = deps.charters ? await deps.charters.list(deps.clientId) : [];
  const [platformNotes, heartbeat, executors] = await Promise.all([
    loadPlatformDailyNoteSnapshots(deps.memoryDb, deps.clientId),
    loadRunnerHeartbeat(deps.memoryDb, deps.clientId),
    resolveExecutors(deps),
  ]);
  const platformReport = buildPlatformDailyReport({
    utc_day: utcDay,
    now_ms: untilMs,
    notes: platformNotes,
    executors,
    heartbeat,
    tickets: deps.tickets?.items,
    tickets_query: deps.tickets?.query ?? { enabled: false, queried: false },
  });

  const full = buildPortfolioBrief({
    registry: loadPortfolioRegistry(),
    notes,
    period,
    projectFilter: input.project,
    referenceTime: period.until,
    charters,
  });
  full.platforms = platformReport.platforms;
  full.platforms_unattributed = platformReport.unattributed;
  if (detail === "full") return full;
  return compactPortfolioBrief(full);
}