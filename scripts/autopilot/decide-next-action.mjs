#!/usr/bin/env node
// Deterministic dispatcher for the autopilot 2-lane loop. No npm dependencies.
//
// Gathers blackboard state (backlog / roadmap / pause / open PRs / prod-check /
// reports) and asks dispatch-core for the ONE action this tick. The thin
// automation shell runs this, then executes the returned action per playbook.md.
//
// Usage:
//   node scripts/autopilot/decide-next-action.mjs --lane maker
//   node scripts/autopilot/decide-next-action.mjs --lane checker
//
// Env:
//   READY_MIN          min actionable-ready tasks before Maker will REPLAN (default 2)
//   STALE_LOCK_HOURS    hours a lock may sit past its expected state before the
//                        dispatcher force-escalates it to needs_human — a normal
//                        IMPLEMENT/REVIEW finishes in one tick, so this only fires
//                        when every run touching it has been crashing (default 4)
//
// Prints a single JSON object: { lane, action, reason, ...payload }
// Exit 0 always; the caller reads stdout.

import { readFile, readdir, access } from "node:fs/promises";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  classifyChangeRisk,
  decideMaker,
  decideChecker,
  interpretRiskPaths,
  isCiGreen,
  prPathsFromFilePages,
  unresolvedThreadCount,
  withoutSkippedPrs,
} from "./dispatch-core.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ap = (p) => path.join(root, "docs", "autopilot", p);

const laneArg = (() => {
  const i = process.argv.indexOf("--lane");
  return i >= 0 ? process.argv[i + 1] : null;
})();
if (laneArg !== "maker" && laneArg !== "checker") {
  process.stdout.write(JSON.stringify({ action: "ERROR", reason: "pass --lane maker|checker" }) + "\n");
  process.exit(0);
}

async function loadJson(p, fallback) {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch {
    return fallback;
  }
}
/** Orbita's deny-list extension is required. A missing or corrupt file must not look like an empty list. */
async function readRiskPaths() {
  try {
    const text = await readFile(ap("risk-paths.json"), "utf8");
    return interpretRiskPaths({ text, required: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return interpretRiskPaths({ missing: true, required: true });
    return { ok: false };
  }
}
async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}
function sh(cmd) {
  try {
    return execSync(cmd, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GH_PAGER: "cat", PAGER: "cat" },
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Attach risk and unresolved-thread count. Failures leave the field unset so
 * the dispatcher treats the PR as unassessed (review it) rather than broken.
 * @param {Array<{number:number}>} prs
 * @param {{ extraPatterns?: string[], classifyRisk?: boolean }} options
 */
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function listChangedPaths(owner, repo, number) {
  const raw = sh(
    `gh api --paginate --slurp ${shellQuote(`repos/${owner}/${repo}/pulls/${number}/files?per_page=100`)}`,
  );
  if (!raw) return null;
  try {
    return prPathsFromFilePages(JSON.parse(raw));
  } catch {
    return null;
  }
}

const THREAD_QUERY =
  "query($o:String!,$r:String!,$n:Int!,$c:String){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100,after:$c){pageInfo{hasNextPage endCursor}nodes{isResolved}}}}}";

function countUnresolvedThreads(owner, repo, number) {
  const pages = [];
  let cursor = "";
  for (let i = 0; i < 20; i++) {
    const cursorArg = cursor ? ` -f c=${shellQuote(cursor)}` : "";
    const raw = sh(
      `gh api graphql -f query=${shellQuote(THREAD_QUERY)} -f o=${shellQuote(owner)} -f r=${shellQuote(repo)} -F n=${number}${cursorArg}`,
    );
    if (!raw) return null;
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return null;
    }
    const conn = body?.data?.repository?.pullRequest?.reviewThreads;
    const pageInfo = conn?.pageInfo;
    if (!pageInfo || typeof pageInfo.hasNextPage !== "boolean" || !Array.isArray(conn.nodes)) return null;
    pages.push({ nodes: conn.nodes, hasNextPage: pageInfo.hasNextPage });
    if (!pageInfo.hasNextPage) return unresolvedThreadCount(pages);
    if (typeof pageInfo.endCursor !== "string" || !/^[A-Za-z0-9_=\-+/]+$/.test(pageInfo.endCursor)) return null;
    cursor = pageInfo.endCursor;
  }
  return null;
}

function enrichOpenPRs(prs, { extraPatterns = [], classifyRisk = true } = {}) {
  if (!prs.length) return prs;
  const slug = sh("gh repo view --json nameWithOwner --jq .nameWithOwner");
  const slash = slug.indexOf("/");
  if (slash <= 0) return prs;
  const owner = slug.slice(0, slash);
  const repo = slug.slice(slash + 1);
  return prs.map((pr) => {
    const next = { ...pr };
    const paths = Number.isInteger(pr.number) ? listChangedPaths(owner, repo, pr.number) : null;
    let diff = "";
    const needsSqlDiff = Array.isArray(paths) && paths.some((p) => p.endsWith(".sql"));
    if (needsSqlDiff) diff = sh(`gh pr diff ${pr.number}`);
    // Missing or truncated file list, or a SQL diff that did not come back,
    // leaves risk unset. A missing or broken risk-paths.json does the same.
    if (
      classifyRisk &&
      Array.isArray(paths) &&
      paths.length > 0 &&
      !(needsSqlDiff && !diff.trim())
    ) {
      const risk = classifyChangeRisk({ paths, diff, extraPatterns });
      if (risk) next.risk = risk;
    }

    if (Number.isInteger(pr.number)) {
      const unresolved = countUnresolvedThreads(owner, repo, pr.number);
      if (unresolved != null) next.unresolvedThreads = unresolved;
    }
    return next;
  });
}

const pause = await loadJson(ap("pause-state.json"), { paused: false });
const paused = pause.paused === true;
const pauseBy = pause.by ?? null;

const nowMs = Date.now();
const staleLockHoursEnv = process.env.STALE_LOCK_HOURS;
const staleLockHours =
  staleLockHoursEnv != null && staleLockHoursEnv !== "" ? Number.parseFloat(staleLockHoursEnv) : undefined;

let result;

if (laneArg === "maker") {
  const backlog = await loadJson(ap("backlog.json"), { tasks: [] });
  const roadmap = await loadJson(ap("roadmap.json"), { epics: [] });
  const locksDoc = await loadJson(ap("locks.json"), { locks: {} });
  const tasks = backlog.tasks ?? [];
  const readyMin = Number.parseInt(process.env.READY_MIN ?? "2", 10);

  // An approved epic "has undecomposed scope" if it lists no tasks yet, or all
  // its referenced tasks are already done (so follow-ups may be needed).
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const hasUndecomposedApprovedEpic = (roadmap.epics ?? [])
    .filter((e) => e.status === "approved")
    .some((e) => {
      const refs = (e.decomposes_into ?? []).flatMap((ref) =>
        byId.has(ref) ? [byId.get(ref)] : tasks.filter((t) => t.id.startsWith(ref)),
      );
      return refs.length === 0 || refs.every((t) => t.status === "done");
    });

  // Active leases on main + any in_progress/in_review row (belt-and-suspenders).
  const lockedFromFile = Object.keys(locksDoc.locks ?? {}).filter((id) => {
    const t = byId.get(id);
    return !t || t.status !== "done";
  });
  const lockedFromStatus = tasks
    .filter((t) => t.status === "in_progress" || t.status === "in_review")
    .map((t) => t.id);
  const lockedTaskIds = [...new Set([...lockedFromFile, ...lockedFromStatus])];

  result = decideMaker({
    paused,
    tasks,
    readyMin,
    hasUndecomposedApprovedEpic,
    lockedTaskIds,
    locks: locksDoc.locks ?? {},
    nowMs,
    staleLockHours,
  });
} else {
  // checker
  let openPRs = [];
  // Checker auto-merges Maker task PRs + docs/report PRs, but NEVER Learner PRs:
  // Learner proposals change the loop's own governance and must be founder-gated,
  // so branches containing "learner" are excluded from the review/merge queue.
  const riskConfig = await readRiskPaths();
  const extraPatterns = riskConfig.ok ? riskConfig.patterns : [];
  const requiredChecks = riskConfig.ok ? riskConfig.requiredChecks : [];
  const raw = sh(
    `gh pr list --state open --json number,title,headRefName,isDraft,createdAt,mergeable,mergeStateStatus,statusCheckRollup --jq '[.[] | select((.headRefName | test("^cursor/")) and (.title | test("T-[0-9]{4}")) and (.headRefName | test("learner") | not))] | sort_by(.createdAt)'`,
  );
  if (raw) {
    try {
      openPRs = JSON.parse(raw).map((p) => ({
        number: p.number,
        branch: p.headRefName,
        isDraft: p.isDraft,
        title: p.title,
        mergeable: p.mergeable ?? null,
        mergeStateStatus: p.mergeStateStatus ?? null,
        ciGreen: Array.isArray(p.statusCheckRollup) ? isCiGreen(p.statusCheckRollup, requiredChecks) : undefined,
      }));
    } catch {
      openPRs = [];
    }
  }
  const skipDoc = await loadJson(ap("pr-skip.json"), { skip: [] });
  openPRs = withoutSkippedPrs(openPRs, skipDoc.skip);
  openPRs = enrichOpenPRs(openPRs, { extraPatterns, classifyRisk: riskConfig.ok });
  // NOTE: if `gh pr list` itself fails (auth expiry, rate limit, network — any
  // reason), sh() swallows the error and `raw` is "", so `openPRs` stays [].
  // A transient list failure is not by itself an escalation. An in_review lock
  // that has never been reviewed still returns REVIEW (the lease names the PR)
  // until REVIEW_UNATTEMPTED_GRACE_HOURS. Only a lock that outlives that grace,
  // or a known high-risk / broken PR, becomes FORCE_NEEDS_HUMAN. Investigate
  // `gh auth status` if Checker ticks keep reporting an empty queue.

  const backlog = await loadJson(ap("backlog.json"), { tasks: [] });
  const locksDoc = await loadJson(ap("locks.json"), { locks: {} });

  const mainSha = sh("git rev-parse origin/main") || sh("git rev-parse HEAD");
  const watchState = await loadJson(ap("watchdog-state.json"), { last_checked_sha: null });
  const mainShaChanged = Boolean(mainSha) && mainSha !== watchState.last_checked_sha;

  const today = new Date().toISOString().slice(0, 10);
  const reportsDir = ap("reports");
  let reportFiles = [];
  if (await exists(reportsDir)) reportFiles = await readdir(reportsDir);
  const dailyReportDue = !reportFiles.includes(`${today}.md`);
  const isMonday = new Date().getUTCDay() === 1;
  const weeklyReportDue = isMonday && !reportFiles.includes(`weekly-${today}.md`);

  result = decideChecker({
    paused,
    pauseBy,
    openPRs,
    tasks: backlog.tasks ?? [],
    locks: locksDoc.locks ?? {},
    mainShaChanged,
    dailyReportDue,
    weeklyReportDue,
    nowMs,
    staleLockHours,
  });
}

process.stdout.write(JSON.stringify(result, null, 2) + "\n");
