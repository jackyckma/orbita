import type {
  AutopilotDecision,
  AutopilotTask,
  GithubCommit,
  GithubOpenPullRequest,
  HubReportSection,
  HubReportSectionItem,
  HubReportWaitingOn,
  HubReportWaitingOnExternalRow,
  HubRepoReport,
  NormalizeRepoReportInput,
} from "./types.js";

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

function normalizeSilentDefault(
  value: unknown,
  replies: string[] | undefined,
): string | undefined {
  if (!replies) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 80) {
    return undefined;
  }
  return replies.includes(value) ? value : undefined;
}

function decisionReplyFields(
  d: AutopilotDecision,
): { suggested_replies?: string[]; silent_default?: string } {
  const options = d.options;
  if (!options || options.length < 2 || options.length > 3) return {};
  const labels: string[] = [];
  for (const opt of options) {
    const label = typeof opt.label === "string" ? opt.label.trim() : "";
    if (!label || label.length > 80) return {};
    labels.push(label);
  }
  const silentDefaultId = d.default_if_silent;
  let silent_default: string | undefined;
  if (silentDefaultId != null && silentDefaultId !== "") {
    const match = options.find((o) => o.id === silentDefaultId);
    const label =
      typeof match?.label === "string" ? match.label.trim() : undefined;
    if (label && labels.includes(label)) silent_default = label;
  }
  return { suggested_replies: labels, silent_default };
}

function taskNeedsHumanLine(task: AutopilotTask): string {
  return `${task.id ?? "?"}: ${task.title ?? "(no title)"} — needs founder judgment`;
}

function decisionBodyLine(d: AutopilotDecision): string {
  return `- decision ${d.id ?? "?"}: ${d.title ?? "(untitled)"} (status=${d.status})`;
}

const SECTION_TITLES = {
  intent_vs_actual: "Intent vs last period",
  shipped: "Shipped / merged",
  needs_founder: "Blocked / needs founder",
  autopilot: "Autopilot health",
  risks: "Risks / drift",
  ask: "Ask",
} as const;

const TASK_ID_RE = /\bT-\d{4}\b/g;

export function extractTaskIds(text: string): string[] {
  const found = text.match(TASK_ID_RE) ?? [];
  return [...new Set(found)];
}

function section(
  id: keyof typeof SECTION_TITLES,
  body: string,
): HubReportSection {
  return { id, title: SECTION_TITLES[id], body: body.trim() || "none" };
}

function countByStatus(tasks: AutopilotTask[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const task of tasks) {
    const status = (task.status ?? "unknown").trim() || "unknown";
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
}

function formatCommitLines(commits: GithubCommit[]): string[] {
  if (commits.length === 0) return [];
  const lines = commits.slice(0, 40).map((c) => {
    const ids = extractTaskIds(c.message);
    const idPart = ids.length ? ` [${ids.join(", ")}]` : "";
    const firstLine = c.message.split("\n")[0]?.trim() ?? c.sha.slice(0, 7);
    return `- ${c.sha.slice(0, 7)}${idPart}: ${firstLine}`;
  });
  if (commits.length > 40) {
    lines.push(`- …and ${commits.length - 40} more commits`);
  }
  return lines;
}

function formatPullRequestLines(pullRequests: GithubOpenPullRequest[]): string[] {
  if (pullRequests.length === 0) return [];
  const lines = ["Open pull requests:"];
  for (const pr of pullRequests.slice(0, 20)) {
    const draft = pr.draft ? " draft" : "";
    const branch = pr.branch ? ` \`${pr.branch}\`` : "";
    const updated = pr.updatedAt ? ` (updated ${pr.updatedAt.slice(0, 10)})` : "";
    lines.push(`- #${pr.number}${draft}${branch}${updated}: ${pr.title}`);
  }
  if (pullRequests.length > 20) {
    lines.push(`- …and ${pullRequests.length - 20} more open pull requests`);
  }
  return lines;
}

function formatShipped(
  commits: GithubCommit[],
  pullRequests: GithubOpenPullRequest[],
): string {
  const commitLines = formatCommitLines(commits);
  const prLines = formatPullRequestLines(pullRequests);
  if (commitLines.length === 0 && prLines.length === 0) return "none";
  const lines: string[] = [];
  if (commitLines.length === 0) {
    lines.push("No commits on the default branch in this period.");
  } else {
    lines.push(...commitLines);
  }
  lines.push(...prLines);
  return lines.join("\n");
}

function formatIntentVsActual(
  previousAsk: string | null,
  commits: GithubCommit[],
  pullRequests: GithubOpenPullRequest[],
): string {
  if (!previousAsk || previousAsk === "none") return "none";
  const shippedIds = new Set([
    ...commits.flatMap((c) => extractTaskIds(c.message)),
    ...pullRequests.flatMap((pr) => extractTaskIds(`${pr.title}\n${pr.branch}`)),
  ]);
  const askIds = extractTaskIds(previousAsk);
  if (askIds.length === 0) {
    const prPart =
      pullRequests.length > 0
        ? ` ${pullRequests.length} open pull request(s).`
        : "";
    return `Previous ask: ${previousAsk}\nShipped this period: ${commits.length} commit(s).${prPart}`;
  }
  const hit = askIds.filter((id) => shippedIds.has(id));
  const miss = askIds.filter((id) => !shippedIds.has(id));
  const parts = [`Previous ask: ${previousAsk}`];
  if (hit.length) {
    parts.push(`Matched in commits or open pull requests: ${hit.join(", ")}`);
  }
  if (miss.length) {
    parts.push(`Not seen in commits or open pull requests: ${miss.join(", ")}`);
  }
  return parts.join("\n");
}

type NeedsFounderBuild = {
  body: string;
  items?: HubReportSectionItem[];
  waiting_on_external?: HubReportWaitingOnExternalRow[];
};

function buildNeedsFounder(
  tasks: AutopilotTask[],
  decisions: AutopilotDecision[],
  generatedAt: string,
): NeedsFounderBuild {
  const lines: string[] = [];
  const items: HubReportSectionItem[] = [];
  const waiting_on_external: HubReportWaitingOnExternalRow[] = [];

  for (const task of tasks) {
    if (task.status === "in_review") {
      const item = `${task.id ?? "?"}: ${task.title ?? "(no title)"}`;
      const waiting_on = isHubReportWaitingOn(task.waiting_on)
        ? task.waiting_on
        : "review";
      waiting_on_external.push({ item, waiting_on, since: generatedAt });
      continue;
    }
    if (task.status !== "needs_human") continue;

    const lineText = taskNeedsHumanLine(task);
    if (isHubReportWaitingOn(task.waiting_on)) {
      waiting_on_external.push({
        item: lineText,
        waiting_on: task.waiting_on,
        since: generatedAt,
      });
      continue;
    }

    lines.push(`- ${lineText}`);
    const replies = normalizeSuggestedReplies(task.suggested_replies);
    const silent = normalizeSilentDefault(task.silent_default, replies);
    if (replies && silent) {
      items.push({
        text: lineText,
        suggested_replies: replies,
        silent_default: silent,
      });
    }
  }

  for (const d of decisions.filter(
    (x) => x.status === "open" || x.status === "proposed",
  )) {
    const bodyLine = decisionBodyLine(d);
    lines.push(bodyLine);
    const replies = decisionReplyFields(d);
    if (replies.suggested_replies?.length) {
      const text = bodyLine.startsWith("- ") ? bodyLine.slice(2) : bodyLine;
      const item: HubReportSectionItem = {
        text,
        suggested_replies: replies.suggested_replies,
      };
      if (replies.silent_default) item.silent_default = replies.silent_default;
      items.push(item);
    }
  }

  return {
    body: lines.length ? lines.join("\n") : "none",
    ...(items.length > 0 ? { items } : {}),
    ...(waiting_on_external.length > 0 ? { waiting_on_external } : {}),
  };
}

function formatAutopilot(
  tasks: AutopilotTask[],
  locks: Record<string, unknown> | undefined,
  pauseState: Record<string, unknown> | null,
): string {
  const counts = countByStatus(tasks);
  const countLine =
    Object.keys(counts).length === 0
      ? "tasks: (none)"
      : `tasks by status: ${Object.entries(counts)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")}`;
  const lockKeys = locks ? Object.keys(locks) : [];
  const lockLine =
    lockKeys.length === 0
      ? "locks: none"
      : `locks held: ${lockKeys.join(", ")}`;
  const paused =
    pauseState &&
    (pauseState.paused === true ||
      (typeof pauseState.paused === "object" && pauseState.paused !== null));
  // pause-state.json shapes vary; also treat non-empty pause without paused:false as set
  const pauseSet =
    pauseState != null &&
    (paused ||
      (pauseState.by != null && pauseState.paused !== false) ||
      (typeof pauseState.reason === "string" && pauseState.reason.length > 0));
  const pauseLine = pauseSet
    ? `pause-state: set${pauseState?.by ? ` (by=${String(pauseState.by)})` : ""}`
    : "pause-state: clear";
  return [countLine, lockLine, pauseLine].join("\n");
}

function formatRisks(
  tasks: AutopilotTask[],
  readyStaleMs: number,
  nowMs: number,
): string {
  const lines: string[] = [];
  for (const task of tasks) {
    if ((task.retries ?? 0) > 0) {
      lines.push(
        `- ${task.id ?? "?"}: retries=${task.retries} (status=${task.status ?? "?"})`,
      );
    }
  }
  // Ready tasks with no feedback and no signal of recent touch → soft staleness.
  // Backlog tasks lack updated_at; use empty feedback as "untouched" proxy when ready.
  for (const task of tasks) {
    if (task.status !== "ready") continue;
    const feedback = Array.isArray(task.feedback) ? task.feedback : [];
    if (feedback.length > 0) continue;
    // Without timestamps, flag ready+untouched when readyStaleMs > 0 as caution list
    // (collector period itself is the observation window; list them for hub attention).
    if (readyStaleMs > 0) {
      lines.push(
        `- ${task.id ?? "?"}: ready with empty feedback (possible stall; window=${Math.round(readyStaleMs / 3600000)}h)`,
      );
    }
  }
  void nowMs;
  return lines.length ? lines.join("\n") : "none";
}

function withPrListingRisk(
  risks: string,
  prListingRisk: string | null | undefined,
): string {
  const extra = prListingRisk?.trim();
  if (!extra) return risks;
  if (risks === "none") return extra;
  return `${risks}\n${extra}`;
}

function formatAsk(
  tasks: AutopilotTask[],
  decisions: { id?: string; status?: string; title?: string }[],
): string {
  const needsHuman = tasks.filter((t) => t.status === "needs_human");
  if (needsHuman[0]) {
    const t = needsHuman[0];
    return `Unblock ${t.id ?? "task"}: ${t.title ?? "needs_human item"}`;
  }
  const open = decisions.find(
    (d) => d.status === "open" || d.status === "proposed",
  );
  if (open) {
    return `Decide ${open.id ?? "decision"}: ${open.title ?? "open decision"}`;
  }
  const retry = tasks.find((t) => (t.retries ?? 0) > 0);
  if (retry) {
    return `Investigate retries on ${retry.id ?? "task"}: ${retry.title ?? ""}`.trim();
  }
  return "none";
}

/**
 * Pure normaliser: turns already-fetched autopilot files + commits into a hub report.
 * No network I/O.
 */
export function normalizeRepoReport(
  input: NormalizeRepoReportInput,
): HubRepoReport {
  if (input.fetchError) {
    return {
      schema_version: "1.1",
      edge: "repo",
      project: input.project,
      generated_at: input.generatedAt,
      period: input.period,
      status: "failed",
      source_sha: input.sourceSha,
      error: input.fetchError,
      sections: [
        section("intent_vs_actual", "none"),
        section("shipped", "none"),
        section("needs_founder", "none"),
        section("autopilot", "none"),
        section("risks", input.fetchError),
        section("ask", "Restore GitHub read access for this registered project"),
      ],
    };
  }

  const tasks = input.files.backlog?.tasks ?? [];
  const decisions = input.files.decisions?.decisions ?? [];
  const locks = input.files.locks?.locks;
  const pullRequests = input.pullRequests ?? [];
  const prListingRisk = input.prListingRisk?.trim() || null;
  const readyStaleMs = input.readyStaleMs ?? 7 * 24 * 3600 * 1000;
  const nowMs = input.nowMs ?? Date.now();

  const needsFounder = buildNeedsFounder(tasks, decisions, input.generatedAt);
  const needsSection: HubReportSection = {
    id: "needs_founder",
    title: SECTION_TITLES.needs_founder,
    body: needsFounder.body.trim() || "none",
  };
  if (needsFounder.items?.length) needsSection.items = needsFounder.items;

  const sections: HubReportSection[] = [
    section(
      "intent_vs_actual",
      formatIntentVsActual(input.previousAsk, input.commits, pullRequests),
    ),
    section("shipped", formatShipped(input.commits, pullRequests)),
    needsSection,
    section(
      "autopilot",
      formatAutopilot(tasks, locks, input.files.pauseState),
    ),
    section(
      "risks",
      withPrListingRisk(formatRisks(tasks, readyStaleMs, nowMs), prListingRisk),
    ),
    section("ask", formatAsk(tasks, decisions)),
  ];

  const degraded =
    prListingRisk != null ||
    input.files.backlog == null ||
    input.files.missingOptional.includes("docs/autopilot/backlog.json");

  return {
    schema_version: "1.1",
    edge: "repo",
    project: input.project,
    generated_at: input.generatedAt,
    period: input.period,
    status: degraded ? "degraded" : "ok",
    source_sha: input.sourceSha,
    sections,
    ...(needsFounder.waiting_on_external?.length
      ? { waiting_on_external: needsFounder.waiting_on_external }
      : {}),
  };
}

export function reportToNoteBody(report: HubRepoReport): string {
  const lines = [
    `# Repo report — ${report.project}`,
    "",
    `- schema_version: ${report.schema_version}`,
    `- edge: ${report.edge}`,
    `- status: ${report.status}`,
    `- source_sha: ${report.source_sha ?? "null"}`,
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
