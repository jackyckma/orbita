import type {
  HubDeployReport,
  HubReportSection,
  HubReportWaitingOnExternalRow,
  NormalizeDeployReportInput,
  ZeaburDeployment,
} from "./types.js";

const IN_FLIGHT = new Set(["BUILDING", "DEPLOYING"]);

function parseDeploySince(
  d: ZeaburDeployment,
  generatedAt: string,
): string {
  for (const candidate of [d.startedAt, d.createdAt, generatedAt]) {
    if (!candidate) continue;
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms)) return candidate;
  }
  return generatedAt;
}

function buildDeployWaitingRows(
  deployments: ZeaburDeployment[],
  generatedAt: string,
): HubReportWaitingOnExternalRow[] {
  const rows: HubReportWaitingOnExternalRow[] = [];
  for (const d of deployments) {
    if (!IN_FLIGHT.has(d.status.toUpperCase())) continue;
    const line = formatDeployLine(d);
    const item = line.startsWith("- ") ? line.slice(2) : line;
    rows.push({
      item,
      waiting_on: "deploy in progress",
      since: parseDeploySince(d, generatedAt),
    });
  }
  return rows;
}

const SECTION_TITLES = {
  intent_vs_actual: "Intent vs last period",
  shipped: "Shipped / merged",
  needs_founder: "Blocked / needs founder",
  autopilot: "Autopilot health",
  risks: "Risks / drift",
  ask: "Ask",
} as const;

function section(
  id: keyof typeof SECTION_TITLES,
  body: string,
): HubReportSection {
  return { id, title: SECTION_TITLES[id], body: body.trim() || "none" };
}

const FAILED = new Set(["FAILED", "CRASHED", "ERROR"]);
const RUNNING_OK = new Set(["RUNNING", "SUCCESS", "SUCCEEDED"]);

export function isFailedDeployStatus(status: string): boolean {
  return FAILED.has(status.toUpperCase());
}

export function isOkDeployStatus(status: string): boolean {
  return RUNNING_OK.has(status.toUpperCase());
}

function shortSha(sha: string): string {
  const s = sha.trim();
  if (!s) return "(no sha)";
  return s.length > 12 ? s.slice(0, 7) : s;
}

function formatDeployLine(d: ZeaburDeployment): string {
  const sha = d.commitSha?.trim()
    ? shortSha(d.commitSha)
    : "sha=unavailable (timestamp correlation only)";
  const when = d.finishedAt ?? d.startedAt ?? d.createdAt ?? "?";
  return `- ${d.serviceName}/${d.environmentName} ${d.status} ${sha} @ ${when} (${d.id})`;
}

function pickSourceSha(deployments: ZeaburDeployment[]): {
  source_sha: string | null;
  sha_confidence: HubDeployReport["sha_confidence"];
} {
  for (const d of deployments) {
    const sha = d.commitSha?.trim();
    if (sha) return { source_sha: sha, sha_confidence: "commit" };
  }
  if (deployments.length > 0) {
    return { source_sha: null, sha_confidence: "timestamp" };
  }
  return { source_sha: null, sha_confidence: "none" };
}

function formatIntent(
  previousAsk: string | null,
  deployments: ZeaburDeployment[],
): string {
  if (!previousAsk || previousAsk === "none") return "none";
  const shas = deployments
    .map((d) => d.commitSha?.trim())
    .filter(Boolean) as string[];
  return [
    `Previous ask: ${previousAsk}`,
    `Deployments this period: ${deployments.length}`,
    shas.length
      ? `Commit SHAs seen: ${[...new Set(shas)].map(shortSha).join(", ")}`
      : "No commitSHA on deployments — join to git line is timestamp-only (lower confidence).",
  ].join("\n");
}

function formatShipped(deployments: ZeaburDeployment[]): string {
  const ok = deployments.filter((d) => isOkDeployStatus(d.status));
  if (ok.length === 0) return "none";
  return ok.map(formatDeployLine).join("\n");
}

function formatNeedsFounder(
  deployments: ZeaburDeployment[],
  failedBuildLogs: Record<string, string>,
): string {
  const failed = deployments.filter((d) => isFailedDeployStatus(d.status));
  if (failed.length === 0) return "none";
  const lines: string[] = [
    "Failed deployments may leave production on an older successful build — Checker WATCHDOG can still PASS against stale traffic.",
  ];
  for (const d of failed) {
    lines.push(formatDeployLine(d));
    const log = failedBuildLogs[d.id]?.trim();
    if (log) {
      lines.push(`  build log (tail): ${log.slice(0, 400)}`);
    }
  }
  return lines.join("\n");
}

function formatAutopilot(
  deployments: ZeaburDeployment[],
  hostApplicationName: string | null | undefined,
  hostApplicationStatus: string | null | undefined,
): string {
  const counts: Record<string, number> = {};
  for (const d of deployments) {
    const s = d.status || "UNKNOWN";
    counts[s] = (counts[s] ?? 0) + 1;
  }
  const countLine =
    Object.keys(counts).length === 0
      ? "deployments in period: none"
      : `deployments by status: ${Object.entries(counts)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")}`;
  const nameLine = hostApplicationName
    ? `host application: ${hostApplicationName}`
    : "host application: (unmatched)";
  const statusLine = hostApplicationStatus
    ? `application status: ${hostApplicationStatus}`
    : null;
  const shaMissing = deployments.filter((d) => !d.commitSha?.trim()).length;
  const shaLine =
    deployments.length === 0
      ? "commitSHA: no deployments in period"
      : shaMissing === 0
        ? "commitSHA: present on all rows"
        : `commitSHA missing on ${shaMissing}/${deployments.length} row(s) — timestamp fallback`;
  return [nameLine, statusLine, countLine, shaLine].filter(Boolean).join("\n");
}

function hostStatusValue(part: string): string {
  const lowered = part.trim().toLowerCase();
  return lowered.includes("=") ? (lowered.split("=").pop() ?? lowered) : lowered;
}

function hostStatusIsUnhealthy(status: string | null | undefined): boolean {
  if (!status) return false;
  const parts = status.split(";").map((part) => part.trim()).filter(Boolean);
  return parts.some((part) => {
    const value = hostStatusValue(part);
    if (value === "running:healthy" || value === "running:unknown") return false;
    return (
      value.includes("unhealthy") ||
      value.includes("exited") ||
      value.includes("error") ||
      value.includes("failed") ||
      value === "degraded"
    );
  });
}

/** Every non-empty `;`-separated part is running:healthy or running:unknown. */
function hostStatusAllPartsRunningOk(
  status: string | null | undefined,
): boolean {
  if (!status?.trim()) return false;
  const parts = status.split(";").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const value = hostStatusValue(part);
    return value === "running:healthy" || value === "running:unknown";
  });
}

function formatRisks(
  deployments: ZeaburDeployment[],
  failedBuildLogs: Record<string, string>,
): string {
  const lines: string[] = [];
  for (const d of deployments.filter((x) => isFailedDeployStatus(x.status))) {
    lines.push(formatDeployLine(d));
    const log = failedBuildLogs[d.id]?.trim();
    if (log) lines.push(`  ${log.slice(0, 240)}`);
  }
  const inFlight = deployments.filter((d) =>
    ["BUILDING", "DEPLOYING"].includes(d.status.toUpperCase()),
  );
  for (const d of inFlight) {
    lines.push(`in-flight: ${formatDeployLine(d)}`);
  }
  return lines.length ? lines.join("\n") : "none";
}

function formatAsk(deployments: ZeaburDeployment[]): string {
  const failed = deployments.filter((d) => isFailedDeployStatus(d.status));
  if (failed[0]) {
    const d = failed[0];
    return `Investigate failed deploy ${d.serviceName} (${shortSha(d.commitSha || d.id)}) — production may still serve the previous build`;
  }
  const missingSha = deployments.filter((d) => !d.commitSha?.trim());
  if (missingSha.length && deployments.length) {
    return "Confirm deploy commit sha exposure for git↔deploy joins (currently timestamp-only)";
  }
  return "none";
}

/**
 * Pure normaliser: turns already-fetched Zeabur deployments into a hub deploy report.
 */
export function normalizeDeployReport(
  input: NormalizeDeployReportInput,
): HubDeployReport {
  if (input.fetchError) {
    return {
      schema_version: "1.1",
      edge: "deploy",
      project: input.project,
      generated_at: input.generatedAt,
      period: input.period,
      status: "failed",
      source_sha: null,
      sha_confidence: "none",
      error: input.fetchError,
      sections: [
        section("intent_vs_actual", "none"),
        section("shipped", "none"),
        section("needs_founder", "none"),
        section("autopilot", "none"),
        section("risks", input.fetchError),
        section(
          "ask",
          `Restore deploy API access (credential coolify_api, or COOLIFY_TOKEN + COOLIFY_BASE_URL) for ${input.hubClientId}`,
        ),
      ],
    };
  }

  const { source_sha, sha_confidence } = pickSourceSha(input.deployments);
  const failed = input.deployments.filter((d) => isFailedDeployStatus(d.status));
  const hostName = input.hostApplicationName ?? input.zeaburProjectName;
  const hostUnhealthy = hostStatusIsUnhealthy(input.hostApplicationStatus);
  const status =
    failed.length > 0 || hostUnhealthy
      ? "degraded"
      : input.deployments.length === 0
        ? hostStatusAllPartsRunningOk(input.hostApplicationStatus)
          ? "ok"
          : "degraded"
        : "ok";

  const waiting_on_external = buildDeployWaitingRows(
    input.deployments,
    input.generatedAt,
  );

  return {
    schema_version: "1.1",
    edge: "deploy",
    project: input.project,
    generated_at: input.generatedAt,
    period: input.period,
    status,
    source_sha,
    sha_confidence,
    sections: [
      section(
        "intent_vs_actual",
        formatIntent(input.previousAsk, input.deployments),
      ),
      section("shipped", formatShipped(input.deployments)),
      section(
        "needs_founder",
        formatNeedsFounder(input.deployments, input.failedBuildLogs),
      ),
      section(
        "autopilot",
        formatAutopilot(
          input.deployments,
          hostName,
          input.hostApplicationStatus,
        ),
      ),
      section(
        "risks",
        [
          formatRisks(input.deployments, input.failedBuildLogs),
          hostUnhealthy && input.hostApplicationStatus
            ? `application status: ${input.hostApplicationStatus}`
            : "",
        ]
          .filter((line) => line && line !== "none")
          .join("\n") || "none",
      ),
      section("ask", formatAsk(input.deployments)),
    ],
    ...(waiting_on_external.length > 0 ? { waiting_on_external } : {}),
  };
}

export function deployReportToNoteBody(report: HubDeployReport): string {
  const lines = [
    `# Deploy report — ${report.project}`,
    "",
    `- schema_version: ${report.schema_version}`,
    `- edge: ${report.edge}`,
    `- status: ${report.status}`,
    `- source_sha: ${report.source_sha ?? "null"}`,
    `- sha_confidence: ${report.sha_confidence}`,
    `- period: ${report.period.since} → ${report.period.until}`,
    "",
  ];
  if (report.error) {
    lines.push(`**Error:** ${report.error}`, "");
  }
  for (const s of report.sections) {
    lines.push(`## ${s.title}`, "", s.body, "");
  }
  lines.push("<!-- orbita-hub-report-json");
  lines.push(JSON.stringify(report));
  lines.push("-->");
  return lines.join("\n");
}
