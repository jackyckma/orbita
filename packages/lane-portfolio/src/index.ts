export type {
  AutopilotBacklog,
  AutopilotLocks,
  AutopilotPauseState,
  AutopilotTask,
  FetchedAutopilotFiles,
  GithubCommit,
  GithubOpenPullRequest,
  HubDeployReport,
  HubRepoReport,
  HubReportEdge,
  HubReportSection,
  HubReportSectionId,
  NormalizeDeployReportInput,
  NormalizeRepoReportInput,
  CoolifyApplicationRef,
  PortfolioProject,
  PortfolioRegistry,
  ReportPeriod,
  ReportStatus,
  ZeaburDeployment,
} from "./types.js";

export {
  splitNeedsYou,
  type NeedsYouCandidateKind,
  type NeedsYouCandidateRow,
  type SplitNeedsYouNeedsYouRow,
  type SplitNeedsYouResult,
  type SplitNeedsYouWaitingRow,
} from "./needs-you.js";

export {
  extractTaskIds,
  normalizeRepoReport,
  reportToNoteBody,
} from "./normalize.js";

export {
  deployReportToNoteBody,
  isFailedDeployStatus,
  isOkDeployStatus,
  normalizeDeployReport,
} from "./normalize-deploy.js";

export {
  coolifyApplicationsForProject,
  enabledPortfolioProjects,
  isLikelyPrivateRepo,
  loadPortfolioRegistry,
  projectExpectsDeployLine,
  resolvePortfolioRegistryPath,
  zeaburPortfolioProjects,
} from "./registry.js";

export {
  fetchProjectAutopilotFromGithub,
  PR_LISTING_FORBIDDEN_RISK,
  PR_LISTING_REQUEST_FAILED_RISK,
  type GithubFetchResult,
  type GithubFetcherDeps,
} from "./github.js";

export {
  coolifyApiUrl,
  fetchCoolifyProjectDeployments,
  mapCoolifyDeploymentStatus,
  type CoolifyDeps,
  type FetchCoolifyProjectResult,
} from "./coolify.js";

export {
  collectPortfolioGitReports,
  defaultCollectPeriod,
  type CollectPortfolioGitOptions,
  type CollectPortfolioGitResult,
  type NoteWriter,
  type PreviousAskLookup,
} from "./collect.js";

export {
  collectPortfolioDeployReports,
  collectPortfolioZeaburReports,
  type CollectPortfolioDeployOptions,
  type CollectPortfolioDeployResult,
  type CollectPortfolioZeaburOptions,
  type CollectPortfolioZeaburResult,
} from "./collect-deploy.js";

export { parseHubReportFromNoteBody } from "./parse-report.js";

export {
  applyExecutorPatch,
  commitExecutorPatch,
  getExecutor,
  listExecutors,
  mergeExecutors,
  parseExecutorRecord,
  seedExecutors,
  QUOTA_ESTIMATE_MAX_AGE_MS,
  DISPATCH_MODES,
  EXECUTOR_CAPABILITIES,
  EXECUTOR_CAPACITIES,
  EXECUTOR_COST_MODELS,
  EXECUTOR_STATUSES,
  EXECUTOR_TRUST,
} from "./executors.js";
export type {
  DispatchMode,
  ExecutorCapability,
  ExecutorCapacity,
  ExecutorCostModel,
  ExecutorPatch,
  ExecutorRecord,
  ExecutorRevision,
  ExecutorUpdateResult,
  ExecutorStatus,
  ExecutorStore,
  ExecutorTrust,
} from "./executors.js";

export {
  PLATFORM_IDS,
  PLATFORM_TICKET_OWNER,
  PLATFORM_UNAVAILABLE,
  buildPlatformDailyReport,
  utcDayId as platformUtcDayId,
  type PlatformDailyAgentAuditSnapshot,
  type PlatformDailyHarnessRunSnapshot,
  type PlatformDailyNoteSnapshot,
  type PlatformDailyReportInput,
  type PlatformDailyReportResult,
  type PlatformDailyRow,
  type PlatformDailyTicketSnapshot,
  type PlatformId,
  type PlatformMetric,
  type PlatformMetricKind,
  type PlatformTicketsQuery,
} from "./platform-daily-report.js";

export { preferExecutors, quotaEstimateState } from "./quota-preference.js";
export type {
  PreferExecutorsInput,
  PreferExecutorsResult,
  QuotaEstimateState,
} from "./quota-preference.js";

export {
  buildPortfolioBrief,
  compactPortfolioBrief,
  COMPACT_SECTION_CHAR_LIMIT,
  COMPACT_SECTION_IDS,
  type BuildPortfolioBriefInput,
  type CharterBriefFields,
  type CompactEdgeBrief,
  type CompactPortfolioBrief,
  type CompactProjectBrief,
  type CompactSectionId,
  type CompactShaChain,
  type CompactStalenessFinding,
  type PortfolioBrief,
  type PortfolioReportNote,
  type Provenance,
  type ReportEdge,
  type ShaChainEntry,
  type StaleLineFinding,
  type WithProvenance,
} from "./brief.js";

export { CHARTER_ALLOCATION, type CharterAllocation } from "./charter/allocation.js";
export { charterForRegistryProject } from "./charter/match.js";
export { createPostgresCharterStore } from "./charter/postgres.js";
export {
  PERSONAL_JACKY_CLIENT_ID,
  personalJackyCharterSeeds,
} from "./charter/seeds.js";
export {
  createInMemoryCharterStore,
  getProjectCharter,
  isUniqueViolation,
  listProjectCharters,
  seedProjectCharters,
  updateProjectCharter,
  updateProjectCharterFromRecord,
  type CharterFailure,
  type CharterListItem,
  type SeedChartersResult,
} from "./charter/store.js";
export {
  AUTONOMY_LEVELS,
  CHARTER_CONTENT_KEYS,
  CHARTER_KINDS,
  CHARTER_PATCH_KEYS,
  CHARTER_STATUSES,
  type AutonomyLevel,
  type ApplyCharterUpdateResult,
  type CharterEvent,
  type CharterUpdateDraft,
  type CharterFieldChange,
  type CharterKind,
  type CharterPatch,
  type CharterPatchKey,
  type CharterSeed,
  type CharterStatus,
  type ProjectCharter,
  type ProjectCharterStore,
  type TempBoost,
} from "./charter/types.js";
export {
  assertCharterSeed,
  assertCharterSeeds,
  contentOf,
  effectiveTier,
  isBoostActive,
  isIsoDate,
  parseCharterPatch,
  parseTempBoost,
  sameCharterContent,
  utcDateString,
} from "./charter/validate.js";
export { createPortfolioDb, type PortfolioDb } from "./db/client.js";
