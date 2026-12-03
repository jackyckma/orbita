import { createHash } from "node:crypto";
import {
  deployReportToNoteBody,
  normalizeDeployReport,
} from "./normalize-deploy.js";
import {
  coolifyApplicationsForProject,
  enabledPortfolioProjects,
  loadPortfolioRegistry,
} from "./registry.js";
import type {
  HubDeployReport,
  PortfolioProject,
  ReportPeriod,
} from "./types.js";
import {
  fetchCoolifyProjectDeployments,
  type CoolifyDeps,
} from "./coolify.js";
import { resolveHubClientId } from "@orbita/platform";

export type NoteWriter = (input: {
  id?: string;
  title?: string | null;
  body: string;
  frontmatter?: Record<string, unknown>;
}) => Promise<{ id: string }>;

export type PreviousAskLookup = (projectSlug: string) => Promise<string | null>;

export type CollectPortfolioDeployOptions = {
  clientId?: string;
  period: ReportPeriod;
  /** Coolify API token. Empty string → mapped projects get a config failure, not a thrown error. */
  token: string;
  /** Coolify origin, with or without `/api/v1`. */
  baseUrl: string;
  putNote: NoteWriter;
  previousAskForProject?: PreviousAskLookup;
  projects?: PortfolioProject[];
  fetchImpl?: typeof fetch;
  generatedAt?: string;
};

/** @deprecated Use CollectPortfolioDeployOptions. Kept so existing imports compile. */
export type CollectPortfolioZeaburOptions = CollectPortfolioDeployOptions;

export type CollectPortfolioDeployResult = {
  reports: HubDeployReport[];
  noteIds: string[];
  failures: Array<{ project: string; error: string }>;
  skipped: Array<{ project: string; reason: string }>;
};

export type CollectPortfolioZeaburResult = CollectPortfolioDeployResult;

function stableNoteId(project: string, period: ReportPeriod, edge: string): string {
  const dig = createHash("sha256")
    .update(`portfolio-report:${edge}:${project}:${period.since}:${period.until}`)
    .digest("hex")
    .slice(0, 32);
  return `${dig.slice(0, 8)}-${dig.slice(8, 12)}-${dig.slice(12, 16)}-${dig.slice(16, 20)}-${dig.slice(20, 32)}`;
}

function configError(options: CollectPortfolioDeployOptions): string | null {
  if (!options.baseUrl.trim()) return "COOLIFY_BASE_URL is unset";
  if (!options.token.trim()) {
    return "Coolify token missing (credential coolify_api or env COOLIFY_TOKEN)";
  }
  return null;
}

/**
 * Collect deploy-edge reports from Coolify.
 * Projects with no `coolify_applications` are skipped (`not_configured`) and do not
 * produce a failed report. Report JSON shape is unchanged (schema 1.1, edge deploy).
 */
export async function collectPortfolioDeployReports(
  options: CollectPortfolioDeployOptions,
): Promise<CollectPortfolioDeployResult> {
  const projects = options.projects ?? enabledPortfolioProjects(loadPortfolioRegistry());
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const hubClientId =
    options.clientId?.trim() ||
    resolveHubClientId({
      ORBITA_HUB_CLIENT_ID: process.env.ORBITA_HUB_CLIENT_ID,
    });
  const missing = configError(options);
  const deps: CoolifyDeps = {
    baseUrl: options.baseUrl,
    token: options.token,
    fetchImpl: options.fetchImpl,
  };

  const reports: HubDeployReport[] = [];
  const noteIds: string[] = [];
  const failures: Array<{ project: string; error: string }> = [];
  const skipped: Array<{ project: string; reason: string }> = [];

  for (const project of projects) {
    if (!project.enabled) {
      skipped.push({ project: project.slug, reason: "disabled" });
      continue;
    }
    const applications = coolifyApplicationsForProject(project);
    if (applications.length === 0) {
      skipped.push({ project: project.slug, reason: "not_configured" });
      continue;
    }

    const previousAsk = options.previousAskForProject
      ? await options.previousAskForProject(project.slug)
      : null;

    const fetched = missing
      ? {
          ok: false as const,
          error: missing,
          deployments: [],
          failedBuildLogs: {},
        }
      : await fetchCoolifyProjectDeployments(applications, options.period, deps);

    const report = fetched.ok
      ? normalizeDeployReport({
          project: project.slug,
          period: options.period,
          generatedAt,
          hubClientId,
          deployments: fetched.deployments,
          failedBuildLogs: fetched.failedBuildLogs,
          previousAsk,
          hostApplicationName: fetched.hostApplicationName,
          hostApplicationStatus: fetched.hostApplicationStatus,
        })
      : normalizeDeployReport({
          project: project.slug,
          period: options.period,
          generatedAt,
          hubClientId,
          deployments: fetched.deployments,
          failedBuildLogs: fetched.failedBuildLogs,
          previousAsk,
          fetchError: fetched.error,
        });

    reports.push(report);
    if (report.status === "failed" && report.error) {
      failures.push({ project: project.slug, error: report.error });
    }

    const noteId = stableNoteId(project.slug, options.period, "deploy");
    const note = await options.putNote({
      id: noteId,
      title: `deploy report — ${project.slug} — ${options.period.until.slice(0, 10)}`,
      body: deployReportToNoteBody(report),
      frontmatter: {
        type: "report",
        project: project.slug,
        edge: "deploy",
        period: options.period,
        period_since: options.period.since,
        period_until: options.period.until,
        source_sha: report.source_sha,
        sha_confidence: report.sha_confidence,
        schema_version: "1.1",
        status: report.status,
        source: "orbita-pull",
      },
    });
    noteIds.push(note.id);
  }

  return { reports, noteIds, failures, skipped };
}

/** @deprecated Coolify-backed. Name kept for the existing harness collector import. */
export const collectPortfolioZeaburReports = collectPortfolioDeployReports;

/** Default period: last 24h ending now (UTC). */
export function defaultCollectPeriod(now = new Date()): ReportPeriod {
  const until = now.toISOString();
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  return { since, until };
}
