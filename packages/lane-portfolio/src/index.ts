export type {
  AutopilotBacklog,
  AutopilotLocks,
  AutopilotPauseState,
  AutopilotTask,
  FetchedAutopilotFiles,
  GithubCommit,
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
  buildPortfolioBrief,
  compactPortfolioBrief,
  COMPACT_SECTION_CHAR_LIMIT,
  COMPACT_SECTION_IDS,
  type BuildPortfolioBriefInput,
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
