import type { HubReportWaitingOn } from "./types.js";

export type NeedsYouCandidateKind = "needs_you" | "waiting";

export type NeedsYouCandidateRow = {
  project: string;
  item: string;
  effective_tier: number | null;
  kind: NeedsYouCandidateKind;
  waiting_on?: unknown;
  since?: unknown;
  suggested_replies?: unknown;
  silent_default?: unknown;
};

export type SplitNeedsYouNeedsYouRow = {
  project: string;
  item: string;
  kind: "needs_you";
  effective_tier: number | null;
  suggested_replies?: string[];
  silent_default?: string;
};

export type SplitNeedsYouWaitingRow = {
  project: string;
  item: string;
  waiting_on: HubReportWaitingOn;
  since: string;
};

export type SplitNeedsYouResult = {
  needs_you: SplitNeedsYouNeedsYouRow[];
  waiting_on_external: SplitNeedsYouWaitingRow[];
};

const WAITING_ON_VALUES: readonly HubReportWaitingOn[] = [
  "CI pending",
  "review",
  "deploy in progress",
  "third-party reply",
];

function isHubReportWaitingOn(value: unknown): value is HubReportWaitingOn {
  return (
    typeof value === "string" &&
    (WAITING_ON_VALUES as readonly string[]).includes(value)
  );
}

function normalizeSuggestedReplies(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length !== 2 && value.length !== 3) return undefined;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 80) {
      return undefined;
    }
    out.push(entry);
  }
  return out;
}

function normalizeSilentDefault(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > 80) return undefined;
  return value;
}

function tierSortKey(tier: number | null): number {
  if (tier === 1) return 0;
  if (tier === 2) return 1;
  if (tier === 3) return 2;
  return 3;
}

function isDroppedNeedsYouTier(tier: number | null): boolean {
  return tier === 4 || tier === 5;
}

function compareNeedsYouCandidates(
  a: NeedsYouCandidateRow,
  b: NeedsYouCandidateRow,
): number {
  const tierDiff = tierSortKey(a.effective_tier) - tierSortKey(b.effective_tier);
  if (tierDiff !== 0) return tierDiff;
  const projectDiff = a.project.localeCompare(b.project);
  if (projectDiff !== 0) return projectDiff;
  return a.item.localeCompare(b.item);
}

function toNeedsYouOutput(row: NeedsYouCandidateRow): SplitNeedsYouNeedsYouRow {
  const out: SplitNeedsYouNeedsYouRow = {
    project: row.project,
    item: row.item,
    kind: "needs_you",
    effective_tier: row.effective_tier,
  };
  const replies = normalizeSuggestedReplies(row.suggested_replies);
  if (replies) out.suggested_replies = replies;
  const silent = normalizeSilentDefault(row.silent_default);
  if (silent) out.silent_default = silent;
  return out;
}

/**
 * Caps needs-you rows (max 3, tier 4–5 excluded) and classifies waiting rows for
 * waiting_on_external. Pure — caller supplies pre-extracted candidates.
 */
export function splitNeedsYou(rows: NeedsYouCandidateRow[]): SplitNeedsYouResult {
  const waiting_on_external: SplitNeedsYouWaitingRow[] = [];

  for (const row of rows) {
    if (row.kind === "waiting") {
      const since = row.since;
      if (typeof since !== "string" || since.length === 0) continue;
      if (!isHubReportWaitingOn(row.waiting_on)) continue;
      waiting_on_external.push({
        project: row.project,
        item: row.item,
        waiting_on: row.waiting_on,
        since,
      });
    }
  }

  const needsYouCandidates = rows.filter(
    (row) => row.kind === "needs_you" && !isDroppedNeedsYouTier(row.effective_tier),
  );
  needsYouCandidates.sort(compareNeedsYouCandidates);

  const needs_you = needsYouCandidates
    .slice(0, 3)
    .map((row) => toNeedsYouOutput(row));

  return { needs_you, waiting_on_external };
}