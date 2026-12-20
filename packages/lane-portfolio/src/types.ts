/** Hub report shape — portfolio-hub.md + schema_version 1.1 */

export type ReportPeriod = {
  since: string;
  until: string;
};

export type ReportStatus = "ok" | "degraded" | "failed";

export type HubReportSectionId =
  | "intent_vs_actual"
  | "shipped"
  | "needs_founder"
  | "autopilot"
  | "risks"
  | "ask";

export type HubReportSectionItem = {
  text: string;
  url?: string;
  suggested_replies?: string[];
  silent_default?: string;
};

export type HubReportSection = {
  id: HubReportSectionId;
  title: string;
  body: string;
  items?: HubReportSectionItem[];
};

/** External wait reason on a report row (schema 1.3+). */
export type HubReportWaitingOn =
  | "CI pending"
  | "review"
  | "deploy in progress"
  | "third-party reply";

export type HubReportWaitingOnExternalRow = {
  item: string;
  waiting_on: HubReportWaitingOn;
  since: string;
};

export type HubReportEdge = "repo" | "deploy" | "runtime";

export type HubRepoReport = {
  schema_version: "1.1";
  edge: "repo";
  project: string;
  generated_at: string;
  period: ReportPeriod;
  status: ReportStatus;
  source_sha: string | null;
  sections: HubReportSection[];
  waiting_on_external?: HubReportWaitingOnExternalRow[];
  error?: string;
};

export type HubDeployReport = {
  schema_version: "1.1";
  edge: "deploy";
  project: string;
  generated_at: string;
  period: ReportPeriod;
  status: ReportStatus;
  /** Commit SHA used to join deploy ↔ git lines; null if the host omitted it. */
  source_sha: string | null;
  /** true when source_sha came from commitSHA; false when falling back to timestamps. */
  sha_confidence: "commit" | "timestamp" | "none";
  sections: HubReportSection[];
  waiting_on_external?: HubReportWaitingOnExternalRow[];
  error?: string;
};

/** One Coolify application the deploy collector should read. `uuid` is the Coolify application UUID. */
export type CoolifyApplicationRef = {
  uuid: string;
  /** Display name only (for example `orbita-api`). The API is addressed by uuid. */
  name?: string;
};

export type PortfolioProject = {
  slug: string;
  display_name: string;
  github: string;
  github_default_branch: string;
  /** Legacy Zeabur label. Deploy collection no longer reads this. */
  zeabur_project_name: string | null;
  /**
   * Coolify applications for the deploy line.
   * Missing or empty → collector records skipped/not_configured and does not write a failed report.
   */
  coolify_applications?: CoolifyApplicationRef[];
  runtime_report_url: string | null;
  expected_cadence_hours: number;
  enabled: boolean;
  notes?: string;
};

export type PortfolioRegistry = {
  _doc?: string;
  projects: PortfolioProject[];
};

export type AutopilotTask = {
  id?: string;
  title?: string;
  status?: string;
  retries?: number;
  feedback?: unknown[];
  suggested_replies?: string[];
  silent_default?: string;
  waiting_on?: HubReportWaitingOn;
};

export type AutopilotBacklog = {
  tasks?: AutopilotTask[];
};

export type AutopilotLocks = {
  locks?: Record<string, { by?: string; since?: string; branch?: string | null; pr?: number | null }>;
};

export type AutopilotPauseState = {
  paused?: boolean;
  by?: string;
  reason?: string;
  [key: string]: unknown;
};

export type AutopilotDecisionOption = {
  id?: string;
  label?: string;
};

export type AutopilotDecision = {
  id?: string;
  status?: string;
  title?: string;
  options?: AutopilotDecisionOption[];
  default_if_silent?: string | null;
};

export type AutopilotDecisionsFile = {
  decisions?: AutopilotDecision[];
};

export type GithubCommit = {
  sha: string;
  message: string;
  date: string | null;
};

/** Open pull request. Work on a branch counts even when the default branch is quiet. */
export type GithubOpenPullRequest = {
  number: number;
  title: string;
  branch: string;
  draft: boolean;
  updatedAt: string | null;
};

export type FetchedAutopilotFiles = {
  backlog: AutopilotBacklog | null;
  roadmap: unknown | null;
  locks: AutopilotLocks | null;
  pauseState: AutopilotPauseState | null;
  decisions: AutopilotDecisionsFile | null;
  latestReport: unknown | null;
  /** Missing optional files (not failures). */
  missingOptional: string[];
};

export type NormalizeRepoReportInput = {
  project: string;
  period: ReportPeriod;
  generatedAt: string;
  sourceSha: string | null;
  files: FetchedAutopilotFiles;
  commits: GithubCommit[];
  /** Open pull requests. Omitted means the caller did not list them. */
  pullRequests?: GithubOpenPullRequest[];
  /**
   * Set when PR listing did not succeed. The report stays non-failed and
   * this string is appended to risks (403 uses the Pull requests:read line).
   */
  prListingRisk?: string | null;
  /** Previous period report's ask body, if any. */
  previousAsk: string | null;
  /** Hard failure (e.g. private repo 404 / no access). */
  fetchError?: string | null;
  /** Ready tasks older than this many ms without feedback → risk (default 7d). */
  readyStaleMs?: number;
  nowMs?: number;
};

/** Deploy row normalised into the hub report. Originally Zeabur-shaped; Coolify maps into the same fields. */
export type ZeaburDeployment = {
  id: string;
  projectId: string;
  serviceId: string;
  serviceName: string;
  environmentId: string;
  environmentName: string;
  status: string;
  commitSha: string;
  commitMessage: string;
  repoName: string;
  ref: string;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type NormalizeDeployReportInput = {
  project: string;
  period: ReportPeriod;
  generatedAt: string;
  /** Hub tenant client_id for credential helper text. */
  hubClientId: string;
  deployments: ZeaburDeployment[];
  /** Truncated build-log snippets keyed by deployment id (failed only). */
  failedBuildLogs: Record<string, string>;
  previousAsk: string | null;
  fetchError?: string | null;
  /** @deprecated Display name fallback. Prefer hostApplicationName. */
  zeaburProjectId?: string | null;
  zeaburProjectName?: string | null;
  /** Coolify application name(s) shown in the autopilot section. */
  hostApplicationName?: string | null;
  /** Raw host status, for example `running:healthy`. */
  hostApplicationStatus?: string | null;
};
