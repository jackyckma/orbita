import { charterForRegistryProject } from "./charter/match.js";
import type { ProjectCharter, TempBoost } from "./charter/types.js";
import { effectiveTier } from "./charter/validate.js";
import { extractTaskIds } from "./normalize.js";
import {
  splitNeedsYou,
  type NeedsYouCandidateRow,
  type SplitNeedsYouNeedsYouRow,
  type SplitNeedsYouWaitingRow,
} from "./needs-you.js";
import { projectExpectsDeployLine } from "./registry.js";
import type { PlatformDailyRow, PlatformMetric } from "./platform-daily-report.js";
import type {
  HubReportWaitingOn,
  PortfolioProject,
  PortfolioRegistry,
  ReportPeriod,
} from "./types.js";

export type Provenance = "measured" | "derived" | "asserted";

export type WithProvenance<T> = {
  value: T;
  provenance: Provenance;
};

export type ReportEdge = "repo" | "deploy" | "runtime";

export type PortfolioReportNote = {
  id: string;
  updated_at: string;
  frontmatter: Record<string, unknown>;
  body: string;
  parsed_report: Record<string, unknown> | null;
};

export type StaleLineFinding = {
  edge: ReportEdge;
  status: "stale";
  last_report_at: string | null;
  silent_hours: WithProvenance<number>;
  expected_cadence_hours: WithProvenance<number>;
  message: WithProvenance<string>;
};

export type ShaChainEntry = {
  sha: WithProvenance<string>;
  task_ids: WithProvenance<string[]>;
  repo_report: {
    note_id: string;
    status: WithProvenance<string>;
    generated_at: WithProvenance<string | null>;
  } | null;
  deploy_report: {
    note_id: string;
    status: WithProvenance<string>;
    generated_at: WithProvenance<string | null>;
  } | null;
  flags: WithProvenance<string[]>;
};

export type LineSnapshot = {
  edge: ReportEdge;
  status: "present" | "stale" | "absent";
  latest: {
    note_id: string;
    updated_at: WithProvenance<string>;
    report_status: WithProvenance<string | null>;
    source_sha: WithProvenance<string | null>;
    generated_at: WithProvenance<string | null>;
  } | null;
  reports_in_period: Array<{
    note_id: string;
    updated_at: WithProvenance<string>;
    report: WithProvenance<Record<string, unknown> | null>;
    sections: WithProvenance<Record<string, string>>;
  }>;
};

export type CharterBriefFields = {
  priority_tier: WithProvenance<number | null>;
  autonomy_level: WithProvenance<string | null>;
  temp_boost: WithProvenance<TempBoost | null>;
  effective_tier: WithProvenance<number | null>;
  charter_status: WithProvenance<string | null>;
};

export type ProjectBrief = {
  slug: WithProvenance<string>;
  display_name: WithProvenance<string>;
  enabled: WithProvenance<boolean>;
  lines: LineSnapshot[];
  staleness: StaleLineFinding[];
  sha_chains: ShaChainEntry[];
} & CharterBriefFields;

export type PortfolioBrief = {
  schema_version: "1.0";
  generated_at: WithProvenance<string>;
  period: WithProvenance<ReportPeriod>;
  projects: ProjectBrief[];
  needs_you: SplitNeedsYouNeedsYouRow[];
  waiting_on_external: SplitNeedsYouWaitingRow[];
  platforms: PlatformDailyRow[];
  platforms_unattributed: PlatformMetric;
};

export type BuildPortfolioBriefInput = {
  registry: PortfolioRegistry;
  notes: PortfolioReportNote[];
  period: ReportPeriod;
  projectFilter?: string;
  referenceTime?: string;
  generatedAt?: string;
  /** Charter rows for this client. Missing rows leave charter fields null. */
  charters?: ProjectCharter[];
};

function fmString(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = frontmatter[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseEdge(frontmatter: Record<string, unknown>): ReportEdge | null {
  const edge = fmString(frontmatter, "edge");
  if (edge === "repo" || edge === "deploy" || edge === "runtime") return edge;
  return null;
}

function noteInPeriod(note: PortfolioReportNote, period: ReportPeriod): boolean {
  const updatedMs = Date.parse(note.updated_at);
  const sinceMs = Date.parse(period.since);
  const untilMs = Date.parse(period.until);
  if (Number.isNaN(updatedMs) || Number.isNaN(sinceMs) || Number.isNaN(untilMs)) {
    return false;
  }
  return updatedMs >= sinceMs && updatedMs < untilMs;
}

function measured<T>(value: T): WithProvenance<T> {
  return { value, provenance: "measured" };
}

function charterFields(
  project: PortfolioProject,
  charters: ProjectCharter[],
  referenceTime: string,
): CharterBriefFields {
  const charter = charterForRegistryProject(project, charters);
  if (!charter) {
    return {
      priority_tier: measured(null),
      autonomy_level: measured(null),
      temp_boost: measured(null),
      effective_tier: measured(null),
      charter_status: measured(null),
    };
  }
  return {
    priority_tier: measured(charter.priority_tier),
    autonomy_level: measured(charter.autonomy_level),
    temp_boost: measured(charter.temp_boost),
    effective_tier: {
      value: effectiveTier(charter, new Date(referenceTime)),
      provenance: "derived",
    },
    charter_status: measured(charter.status),
  };
}

function expectedEdges(project: PortfolioProject): ReportEdge[] {
  const edges: ReportEdge[] = ["repo"];
  if (projectExpectsDeployLine(project)) edges.push("deploy");
  if (project.runtime_report_url) edges.push("runtime");
  return edges;
}

function reportStatus(
  parsed: Record<string, unknown> | null,
): string | null {
  if (!parsed) return null;
  const status = parsed.status;
  return typeof status === "string" ? status : null;
}

function reportGeneratedAt(
  parsed: Record<string, unknown> | null,
): string | null {
  if (!parsed) return null;
  const generatedAt = parsed.generated_at;
  return typeof generatedAt === "string" ? generatedAt : null;
}

function reportSourceSha(
  note: PortfolioReportNote,
  parsed: Record<string, unknown> | null,
): string | null {
  const fromFm = fmString(note.frontmatter, "source_sha");
  if (fromFm) return fromFm;
  if (!parsed) return null;
  const sha = parsed.source_sha;
  return typeof sha === "string" && sha.trim() ? sha.trim() : null;
}

function sectionBodies(
  parsed: Record<string, unknown> | null,
): Record<string, string> {
  if (!parsed || !Array.isArray(parsed.sections)) return {};
  const out: Record<string, string> = {};
  for (const section of parsed.sections) {
    if (
      section &&
      typeof section === "object" &&
      typeof (section as { id?: unknown }).id === "string" &&
      typeof (section as { body?: unknown }).body === "string"
    ) {
      out[(section as { id: string }).id] = (section as { body: string }).body;
    }
  }
  return out;
}

function shippedShas(sections: Record<string, string>): string[] {
  const shipped = sections.shipped ?? "";
  const shas: string[] = [];
  for (const line of shipped.split("\n")) {
    const match = line.match(/^- ([0-9a-f]{7,40})/i);
    if (match?.[1]) shas.push(match[1].toLowerCase());
  }
  return [...new Set(shas)];
}

/** Task ids on merged commit lines only. Open pull-request lines are not on this sha. */
function shippedCommitTaskIds(shipped: string): string[] {
  const ids: string[] = [];
  for (const line of shipped.split("\n")) {
    if (!/^- [0-9a-f]{7,40}\b/i.test(line)) continue;
    ids.push(...extractTaskIds(line));
  }
  return [...new Set(ids)];
}

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function shaMatches(partialOrFull: string, candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  const left = normalizeSha(partialOrFull);
  const right = normalizeSha(candidate);
  return right === left || right.startsWith(left) || left.startsWith(right);
}

function findDeployForSha(
  sha: string,
  deployBySha: Map<string, PortfolioReportNote>,
  deployNotes: PortfolioReportNote[],
): PortfolioReportNote | undefined {
  const direct = deployBySha.get(normalizeSha(sha));
  if (direct) return direct;
  return deployNotes.find((note) =>
    shaMatches(sha, reportSourceSha(note, note.parsed_report)),
  );
}

function isSuccessfulDeploy(status: string | null): boolean {
  if (!status) return false;
  const normalized = status.toLowerCase();
  return normalized === "ok" || normalized === "success" || normalized === "running";
}

function hoursBetween(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return 0;
  return Math.max(0, (toMs - fromMs) / 3_600_000);
}

function buildStaleness(
  project: PortfolioProject,
  edge: ReportEdge,
  latest: PortfolioReportNote | undefined,
  referenceTime: string,
): StaleLineFinding | null {
  const cadence = project.expected_cadence_hours;
  if (!latest) {
    return {
      edge,
      status: "stale",
      last_report_at: null,
      silent_hours: { value: Infinity, provenance: "derived" },
      expected_cadence_hours: { value: cadence, provenance: "measured" },
      message: {
        value: `${edge} line: no report ever collected for ${project.slug}`,
        provenance: "derived",
      },
    };
  }

  const silentHours = hoursBetween(latest.updated_at, referenceTime);
  if (silentHours <= cadence) return null;

  return {
    edge,
    status: "stale",
    last_report_at: latest.updated_at,
    silent_hours: { value: silentHours, provenance: "derived" },
    expected_cadence_hours: { value: cadence, provenance: "measured" },
    message: {
      value: `${edge} line silent for ${Math.round(silentHours)}h (expected every ${cadence}h) — last report ${latest.updated_at}`,
      provenance: "derived",
    },
  };
}

function buildShaChains(
  projectSlug: string,
  repoNotes: PortfolioReportNote[],
  deployNotes: PortfolioReportNote[],
): ShaChainEntry[] {
  const deployBySha = new Map<string, PortfolioReportNote>();
  for (const note of deployNotes) {
    const sha = reportSourceSha(note, note.parsed_report);
    if (sha) deployBySha.set(normalizeSha(sha), note);
  }

  const chains = new Map<string, ShaChainEntry>();

  for (const note of repoNotes) {
    const parsed = note.parsed_report;
    const sections = sectionBodies(parsed);
    const shipped = sections.shipped ?? "";
    const taskIds = shippedCommitTaskIds(shipped);
    const shas = shippedShas(sections);
    const headSha = reportSourceSha(note, parsed);
    if (headSha && !shas.some((sha) => shaMatches(sha, headSha))) {
      shas.push(normalizeSha(headSha));
    }

    for (const sha of shas) {
      const deploy = findDeployForSha(sha, deployBySha, deployNotes);
      const flags: string[] = [];
      const repoStatus = reportStatus(parsed);
      if (repoStatus === "ok" || shipped.includes(sha)) {
        const deployStatus = deploy ? reportStatus(deploy.parsed_report) : null;
        if (!deploy) {
          flags.push("merged_without_deploy_report");
        } else if (!isSuccessfulDeploy(deployStatus)) {
          flags.push("merged_without_successful_deploy");
        }
      }

      const canonicalSha = deploy
        ? normalizeSha(reportSourceSha(deploy, deploy.parsed_report) ?? sha)
        : normalizeSha(headSha ?? sha);
      const existing = chains.get(canonicalSha);
      const mergedTaskIds = [
        ...new Set([...(existing?.task_ids.value ?? []), ...taskIds]),
      ];

      chains.set(canonicalSha, {
        sha: { value: canonicalSha, provenance: "measured" },
        task_ids: { value: mergedTaskIds, provenance: "derived" },
        repo_report: {
          note_id: note.id,
          status: {
            value: repoStatus ?? "unknown",
            provenance: parsed ? "measured" : "derived",
          },
          generated_at: {
            value: reportGeneratedAt(parsed),
            provenance: parsed ? "measured" : "derived",
          },
        },
        deploy_report: deploy
          ? {
              note_id: deploy.id,
              status: {
                value: reportStatus(deploy.parsed_report) ?? "unknown",
                provenance: "measured",
              },
              generated_at: {
                value: reportGeneratedAt(deploy.parsed_report),
                provenance: "measured",
              },
            }
          : existing?.deploy_report ?? null,
        flags: {
          value: [...new Set([...(existing?.flags.value ?? []), ...flags])],
          provenance: "derived",
        },
      });
    }
  }

  void projectSlug;
  return [...chains.values()];
}

function buildLineSnapshot(
  edge: ReportEdge,
  allNotes: PortfolioReportNote[],
  periodNotes: PortfolioReportNote[],
  stale: StaleLineFinding | null,
): LineSnapshot {
  const edgeNotes = allNotes.filter(
    (n) => parseEdge(n.frontmatter) === edge,
  );
  const latest = edgeNotes[0];
  const periodEdgeNotes = periodNotes.filter(
    (n) => parseEdge(n.frontmatter) === edge,
  );

  return {
    edge,
    status: stale ? "stale" : latest ? "present" : "absent",
    latest: latest
      ? {
          note_id: latest.id,
          updated_at: { value: latest.updated_at, provenance: "measured" },
          report_status: {
            value: reportStatus(latest.parsed_report),
            provenance: latest.parsed_report ? "measured" : "derived",
          },
          source_sha: {
            value: reportSourceSha(latest, latest.parsed_report),
            provenance: "measured",
          },
          generated_at: {
            value: reportGeneratedAt(latest.parsed_report),
            provenance: latest.parsed_report ? "measured" : "derived",
          },
        }
      : null,
    reports_in_period: periodEdgeNotes.map((note) => {
      const sections = sectionBodies(note.parsed_report);
      const assertedSections: Record<string, string> = {};
      for (const [id, body] of Object.entries(sections)) {
        assertedSections[id] = body;
      }
      return {
        note_id: note.id,
        updated_at: { value: note.updated_at, provenance: "measured" },
        report: {
          value: note.parsed_report,
          provenance: note.parsed_report ? "measured" : "derived",
        },
        sections: {
          value: assertedSections,
          provenance: "asserted",
        },
      };
    }),
  };
}

/**
 * Build a structured portfolio brief from registry + collected report notes.
 * Pure function — no I/O.
 */
export function buildPortfolioBrief(
  input: BuildPortfolioBriefInput,
): PortfolioBrief {
  const referenceTime = input.referenceTime ?? input.period.until;
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const charters = input.charters ?? [];

  const projects = input.registry.projects.filter((project) => {
    if (!project.enabled) return false;
    if (input.projectFilter) {
      return project.slug.toLowerCase() === input.projectFilter.toLowerCase();
    }
    return true;
  });

  const notesByProject = new Map<string, PortfolioReportNote[]>();
  for (const note of input.notes) {
    const project = fmString(note.frontmatter, "project");
    if (!project) continue;
    const list = notesByProject.get(project) ?? [];
    list.push(note);
    notesByProject.set(project, list);
  }

  for (const [, list] of notesByProject) {
    list.sort(
      (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
    );
  }

  const periodNotes = input.notes.filter((note) => noteInPeriod(note, input.period));

  const projectBriefs: ProjectBrief[] = projects.map((project) => {
    const allNotes = notesByProject.get(project.slug) ?? [];
    const projectPeriodNotes = periodNotes.filter(
      (n) => fmString(n.frontmatter, "project") === project.slug,
    );

    const edges = expectedEdges(project);
    const staleness: StaleLineFinding[] = [];
    const lines: LineSnapshot[] = [];

    for (const edge of edges) {
      const edgeAll = allNotes.filter((n) => parseEdge(n.frontmatter) === edge);
      const latest = edgeAll[0];
      const stale = buildStaleness(project, edge, latest, referenceTime);
      if (stale) staleness.push(stale);
      lines.push(
        buildLineSnapshot(
          edge,
          allNotes,
          projectPeriodNotes,
          stale,
        ),
      );
    }

    const repoNotes = projectPeriodNotes.filter(
      (n) => parseEdge(n.frontmatter) === "repo",
    );
    const deployNotes = allNotes.filter(
      (n) => parseEdge(n.frontmatter) === "deploy",
    );

    return {
      slug: { value: project.slug, provenance: "measured" },
      display_name: { value: project.display_name, provenance: "measured" },
      enabled: { value: project.enabled, provenance: "measured" },
      ...charterFields(project, charters, referenceTime),
      lines,
      staleness,
      sha_chains: buildShaChains(project.slug, repoNotes, deployNotes),
    };
  });

  const split = splitNeedsYou(collectNeedsYouCandidates(projectBriefs));

  return {
    schema_version: "1.0",
    generated_at: { value: generatedAt, provenance: "derived" },
    period: { value: input.period, provenance: "measured" },
    projects: projectBriefs,
    needs_you: split.needs_you,
    waiting_on_external: split.waiting_on_external,
    platforms: [],
    platforms_unattributed: {
      value: 0,
      kind: "measured",
      source: "unattributed",
    },
  };
}

/** Sections a compact brief keeps. Other section ids stay in detail=full only. */
export const COMPACT_SECTION_IDS = [
  "shipped",
  "needs_founder",
  "risks",
  "ask",
] as const;

export type CompactSectionId = (typeof COMPACT_SECTION_IDS)[number];

/** Trim ceiling for one compact section body, including the ellipsis when cut. */
export const COMPACT_SECTION_CHAR_LIMIT = 600;

const SHORT_SHA_LENGTH = 7;

export type CompactEdgeBrief = {
  edge: ReportEdge;
  status: string | null;
  updated_at: string | null;
  source_sha: string | null;
  sections: Partial<Record<CompactSectionId, string>>;
};

export type CompactStalenessFinding = {
  edge: ReportEdge;
  status: "stale";
  last_report_at: string | null;
  silent_hours: number | null;
  expected_cadence_hours: number;
  message: string;
};

export type CompactShaChain = {
  sha: string;
  task_ids: string[];
  repo_status: string | null;
  deploy_status: string | null;
  flags: string[];
};

export type CompactProjectBrief = {
  slug: string;
  priority_tier: number | null;
  autonomy_level: string | null;
  temp_boost: TempBoost | null;
  effective_tier: number | null;
  charter_status: string | null;
  edges: CompactEdgeBrief[];
  staleness: CompactStalenessFinding[];
  sha_chains: CompactShaChain[];
};

export type CompactPortfolioBrief = {
  detail: "compact";
  schema_version: "1.0";
  generated_at: string;
  period: ReportPeriod;
  projects: CompactProjectBrief[];
  needs_you: SplitNeedsYouNeedsYouRow[];
  waiting_on_external: SplitNeedsYouWaitingRow[];
  platforms: PlatformDailyRow[];
  platforms_unattributed: PlatformMetric;
};

const NEEDS_YOU_ITEM_CHAR_LIMIT = 200;

const HUB_REPORT_WAITING_ON: readonly HubReportWaitingOn[] = [
  "CI pending",
  "review",
  "deploy in progress",
  "third-party reply",
];

function isHubReportWaitingOn(value: unknown): value is HubReportWaitingOn {
  return (
    typeof value === "string" &&
    (HUB_REPORT_WAITING_ON as readonly string[]).includes(value)
  );
}

function trimNeedsYouItem(raw: string): string {
  let trimmed = raw.trim();
  if (trimmed.startsWith("- ")) trimmed = trimmed.slice(2).trim();
  if (trimmed.length > NEEDS_YOU_ITEM_CHAR_LIMIT) {
    trimmed = trimmed.slice(0, NEEDS_YOU_ITEM_CHAR_LIMIT);
  }
  return trimmed;
}

function classifyWaitingMarker(line: string): HubReportWaitingOn | null {
  const lower = line.toLowerCase();
  if (
    lower.includes("ci pending") ||
    lower.includes("checks pending") ||
    lower.includes("waiting on ci")
  ) {
    return "CI pending";
  }
  if (
    lower.includes("awaiting review") ||
    lower.includes("needs review") ||
    lower.includes("review requested")
  ) {
    return "review";
  }
  if (
    lower.includes("in-flight:") ||
    lower.includes("deploy in progress") ||
    /\bdeploying\b/i.test(line)
  ) {
    return "deploy in progress";
  }
  if (
    lower.includes("third party") ||
    lower.includes("third-party") ||
    lower.includes("awaiting reply")
  ) {
    return "third-party reply";
  }
  return null;
}

function parsedSections(
  parsed: Record<string, unknown> | null,
): Array<Record<string, unknown>> {
  if (!parsed || !Array.isArray(parsed.sections)) return [];
  return parsed.sections.filter(
    (section): section is Record<string, unknown> =>
      section != null && typeof section === "object",
  );
}

function parsedNeedsFounderSection(
  parsed: Record<string, unknown> | null,
): Record<string, unknown> | null {
  for (const section of parsedSections(parsed)) {
    if (section.id === "needs_founder") return section;
  }
  return null;
}

function collectNeedsYouCandidates(
  projects: ProjectBrief[],
): NeedsYouCandidateRow[] {
  const candidates: NeedsYouCandidateRow[] = [];

  for (const project of projects) {
    const slug = project.slug.value;
    const tier = project.effective_tier.value;
    const waitingTexts = new Set<string>();

    for (const line of project.lines) {
      const latest = latestReportInPeriod(line.reports_in_period);
      if (!latest) continue;

      const parsed = latest.report.value;
      const generatedAt =
        parsedString(parsed, "generated_at") ?? latest.updated_at.value;
      const sectionBodiesMap = latest.sections.value;

      const structuredWaiting = parsed?.waiting_on_external;
      if (Array.isArray(structuredWaiting)) {
        for (const entry of structuredWaiting) {
          if (!entry || typeof entry !== "object") continue;
          const row = entry as Record<string, unknown>;
          if (typeof row.item !== "string") continue;
          if (typeof row.since !== "string" || row.since.length === 0) continue;
          if (!isHubReportWaitingOn(row.waiting_on)) continue;
          const item = trimNeedsYouItem(row.item);
          if (!item) continue;
          waitingTexts.add(item);
          candidates.push({
            project: slug,
            item,
            effective_tier: tier,
            kind: "waiting",
            waiting_on: row.waiting_on,
            since: row.since,
          });
        }
      } else {
        for (const sectionId of ["needs_founder", "risks", "shipped"] as const) {
          const body = sectionBodiesMap[sectionId];
          if (typeof body !== "string") continue;
          for (const bodyLine of body.split("\n")) {
            const waitingOn = classifyWaitingMarker(bodyLine);
            if (!waitingOn) continue;
            const item = trimNeedsYouItem(bodyLine);
            if (!item) continue;
            waitingTexts.add(item);
            candidates.push({
              project: slug,
              item,
              effective_tier: tier,
              kind: "waiting",
              waiting_on: waitingOn,
              since: generatedAt,
            });
          }
        }
      }

      const needsFounderBody = sectionBodiesMap.needs_founder ?? "";
      const needsFounderSection = parsedNeedsFounderSection(parsed);
      const itemsByText = new Map<string, NeedsYouCandidateRow>();

      const items = needsFounderSection?.items;
      if (Array.isArray(items)) {
        for (const entry of items) {
          if (!entry || typeof entry !== "object") continue;
          const text = (entry as { text?: unknown }).text;
          if (typeof text !== "string") continue;
          const item = trimNeedsYouItem(text);
          if (!item || waitingTexts.has(item)) continue;
          itemsByText.set(item, {
            project: slug,
            item,
            effective_tier: tier,
            kind: "needs_you",
            suggested_replies: (entry as { suggested_replies?: unknown })
              .suggested_replies,
            silent_default: (entry as { silent_default?: unknown }).silent_default,
          });
        }
      }

      const bodyTrimmed = needsFounderBody.trim();
      if (bodyTrimmed.toLowerCase() !== "none") {
        const dashLines = bodyTrimmed
          .split("\n")
          .filter((bodyLine) => bodyLine.trim().startsWith("- "));
        if (dashLines.length > 0) {
          for (const bodyLine of dashLines) {
            const item = trimNeedsYouItem(bodyLine);
            if (!item || waitingTexts.has(item) || itemsByText.has(item)) continue;
            itemsByText.set(item, {
              project: slug,
              item,
              effective_tier: tier,
              kind: "needs_you",
            });
          }
        } else if (bodyTrimmed) {
          const item = trimNeedsYouItem(bodyTrimmed);
          if (item && !waitingTexts.has(item) && !itemsByText.has(item)) {
            itemsByText.set(item, {
              project: slug,
              item,
              effective_tier: tier,
              kind: "needs_you",
            });
          }
        }
      }

      candidates.push(...itemsByText.values());
    }
  }

  return candidates;
}

function shortSha(sha: string | null | undefined): string | null {
  if (typeof sha !== "string") return null;
  const trimmed = sha.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, SHORT_SHA_LENGTH);
}

function trimCompactSection(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.length <= COMPACT_SECTION_CHAR_LIMIT) return trimmed;
  return `${trimmed.slice(0, COMPACT_SECTION_CHAR_LIMIT - 1)}…`;
}

function parsedString(
  parsed: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!parsed) return null;
  const value = parsed[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function latestReportInPeriod(
  reports: LineSnapshot["reports_in_period"],
): LineSnapshot["reports_in_period"][number] | null {
  let best: LineSnapshot["reports_in_period"][number] | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const report of reports) {
    const ms = Date.parse(report.updated_at.value);
    if (Number.isNaN(ms) || ms < bestMs) continue;
    best = report;
    bestMs = ms;
  }
  return best;
}

function compactSections(
  sections: Record<string, string>,
): Partial<Record<CompactSectionId, string>> {
  const out: Partial<Record<CompactSectionId, string>> = {};
  for (const id of COMPACT_SECTION_IDS) {
    const body = sections[id];
    if (typeof body !== "string") continue;
    const trimmed = trimCompactSection(body);
    if (trimmed) out[id] = trimmed;
  }
  return out;
}

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/**
 * Project a full brief down to the latest in-period report per edge.
 * Drops embedded report JSON, older reports, and section ids outside
 * shipped / needs_founder / risks / ask.
 */
export function compactPortfolioBrief(brief: PortfolioBrief): CompactPortfolioBrief {
  return {
    detail: "compact",
    schema_version: "1.0",
    generated_at: brief.generated_at.value,
    period: brief.period.value,
    needs_you: brief.needs_you,
    waiting_on_external: brief.waiting_on_external,
    platforms: brief.platforms,
    platforms_unattributed: brief.platforms_unattributed,
    projects: brief.projects.map((project) => ({
      slug: project.slug.value,
      priority_tier: project.priority_tier.value,
      autonomy_level: project.autonomy_level.value,
      temp_boost: project.temp_boost.value,
      effective_tier: project.effective_tier.value,
      charter_status: project.charter_status.value,
      edges: project.lines.map((line) => {
        const latest = latestReportInPeriod(line.reports_in_period);
        const parsed = latest?.report.value ?? null;
        const sameNote =
          latest != null && line.latest != null && line.latest.note_id === latest.note_id;
        const status =
          parsedString(parsed, "status") ??
          (sameNote ? line.latest?.report_status.value ?? null : null);
        const sourceSha =
          shortSha(parsedString(parsed, "source_sha")) ??
          (sameNote ? shortSha(line.latest?.source_sha.value) : null);
        return {
          edge: line.edge,
          status,
          updated_at: latest?.updated_at.value ?? null,
          source_sha: sourceSha,
          sections: latest ? compactSections(latest.sections.value) : {},
        };
      }),
      staleness: project.staleness.map((finding) => ({
        edge: finding.edge,
        status: "stale" as const,
        last_report_at: finding.last_report_at,
        silent_hours: finiteOrNull(finding.silent_hours.value),
        expected_cadence_hours: finding.expected_cadence_hours.value,
        message: finding.message.value,
      })),
      sha_chains: project.sha_chains.map((chain) => ({
        sha: shortSha(chain.sha.value) ?? chain.sha.value,
        task_ids: chain.task_ids.value,
        repo_status: chain.repo_report?.status.value ?? null,
        deploy_status: chain.deploy_report?.status.value ?? null,
        flags: chain.flags.value,
      })),
    })),
  };
}
