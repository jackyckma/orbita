import type { MemoryDb } from "@orbita/memory";
import { getNoteById, listNotes } from "@orbita/memory";
import {
  buildPortfolioBrief,
  compactPortfolioBrief,
  loadPortfolioRegistry,
  parseHubReportFromNoteBody,
  type CompactPortfolioBrief,
  type PortfolioBrief,
  type PortfolioReportNote,
  type ProjectCharterStore,
} from "@orbita/portfolio";

export type PortfolioBriefDetail = "compact" | "full";

export const PORTFOLIO_BRIEF_TOOL_DESCRIPTION =
  "Portfolio hub brief as JSON. detail=compact is the default: for each enabled project, only the latest report in the period on each edge (repo, deploy, runtime), with status, updated_at, a 7-character source_sha, and shipped, needs_founder, risks, and ask each trimmed to about 600 characters, plus staleness findings and a sha-chain summary. It omits embedded report JSON and older reports. detail=full returns every report in the period, including bodies and embedded JSON, and can be hundreds of thousands of characters — use it only to drill into one project, and pass project. The project filter works in both modes. Each project also includes priority_tier, autonomy_level, temp_boost, effective_tier, and charter_status when a charter matches the registry slug or github repo. Rank needs-you by effective_tier (at most 3; tier 4 and 5 batch weekly). project_list has the tier shares and stop-for-founder categories.";

export type PortfolioBriefDeps = {
  clientId: string;
  memoryDb: MemoryDb;
  charters?: ProjectCharterStore;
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
    since: string;
    until?: string;
    project?: string;
    detail?: PortfolioBriefDetail;
  },
): Promise<PortfolioBrief | CompactPortfolioBrief> {
  const detail = input.detail ?? "compact";
  const until = input.until ?? new Date().toISOString();
  const sinceMs = Date.parse(input.since);
  const untilMs = Date.parse(until);
  if (Number.isNaN(sinceMs) || Number.isNaN(untilMs)) {
    throw new Error("since and until must be valid ISO-8601 timestamps");
  }
  if (sinceMs >= untilMs) {
    throw new Error("since must be before until");
  }

  const period = { since: input.since, until };
  const notes = await fetchPortfolioReportNotes(deps, {
    project: input.project,
  });

  const charters = deps.charters ? await deps.charters.list(deps.clientId) : [];
  const full = buildPortfolioBrief({
    registry: loadPortfolioRegistry(),
    notes,
    period,
    projectFilter: input.project,
    referenceTime: until,
    charters,
  });
  if (detail === "full") return full;
  return compactPortfolioBrief(full);
}
