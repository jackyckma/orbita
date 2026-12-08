// Pure decision logic for the autopilot 2-lane dispatcher (Maker / Checker).
// No IO here — callers gather state and pass it in, so this is unit-testable.
//
// The whole point: "deciding what to do this tick" is DETERMINISTIC (here),
// and the LLM only EXECUTES the returned action per the playbook. This keeps
// the loop predictable and debuggable.
//
// Invariant preserved by design: the Maker lane never merges; the Checker lane
// never writes feature code. Independence of review comes from each cron tick
// being a fresh agent run doing exactly ONE action.

/**
 * @typedef {Object} Task
 * @property {string} id
 * @property {string} status   ready|in_progress|in_review|blocked|done|needs_human
 * @property {string[]} [deps]
 * @property {number} [retries]
 */

/**
 * @typedef {Object} OpenPR
 * @property {number} number
 * @property {string} branch
 * @property {boolean} [isDraft]
 * @property {string} [title]
 */

/** @param {string|null|undefined} title */
export function extractAutopilotTaskId(title) {
  const m = String(title ?? "").match(/\bT-\d{4}\b/);
  return m ? m[0] : null;
}

/**
 * Normalise a PR reference to a number.
 *
 * `locks.json` lease.pr is written by the Maker, and the playbook did not
 * originally pin its format — in practice agents have written all three of
 * `609`, `"609"` and `"https://github.com/owner/repo/pull/609"`. Accept all.
 *
 * @param {unknown} value
 * @returns {number|null} the PR number, or null if it cannot be determined
 */
export function parsePrNumber(value) {
  if (value == null) return null;
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  const text = String(value).trim();
  if (text === "") return null;
  if (/^\d+$/.test(text)) return Number(text);
  const fromUrl = text.match(/\/pull\/(\d+)/);
  if (fromUrl) return Number(fromUrl[1]);
  const bareHash = text.match(/^#(\d+)$/);
  if (bareHash) return Number(bareHash[1]);
  return null;
}

/**
 * A PR is stale when its task is already done on main, or main's locks.json
 * leases a *different* PR for the same task id (duplicate Maker run).
 *
 * SAFETY RULE: if the lease exists but its PR reference cannot be parsed, this
 * returns FALSE — "unknown" must never be read as "superseded". Closing a
 * healthy PR is destructive and cannot be undone by the loop; sending it to
 * REVIEW instead costs one tick. A previous version did `Number(lease.pr)`,
 * which yields NaN for a URL, and `NaN !== 6` is true — so every oldest PR
 * looked superseded, CLOSE_STALE was proposed ahead of REVIEW on every tick,
 * the Checker agent correctly refused at the playbook gate, and the lane
 * deadlocked with PRs accumulating for days. (This is the incident referenced
 * in orbita's pause-state.json _last_incident, 2026-08-09.)
 *
 * @param {OpenPR} pr
 * @param {{ tasksById: Map<string, Task>, locks?: Record<string, { pr?: number|string|null }> }} ctx
 */
export function isPrSuperseded(pr, ctx) {
  const taskId = extractAutopilotTaskId(pr.title);
  if (!taskId) return false;
  const task = ctx.tasksById.get(taskId);
  if (task?.status === "done") return true;

  const lease = ctx.locks?.[taskId];
  if (lease == null || lease.pr == null) return false;

  const leasedPr = parsePrNumber(lease.pr);
  if (leasedPr == null) return false; // unparseable → not a superseded signal
  const thisPr = parsePrNumber(pr.number);
  if (thisPr == null) return false;

  return leasedPr !== thisPr;
}

/**
 * Age of a lock in hours, or null if `since` is missing/unparseable.
 * Unparseable/missing must never be read as "stale" or "fresh" — null lets
 * the caller skip it, same safety posture as parsePrNumber above.
 * @param {string|null|undefined} since
 * @param {number} nowMs
 */
export function lockAgeHours(since, nowMs) {
  if (!since) return null;
  const t = Date.parse(String(since));
  if (Number.isNaN(t)) return null;
  return (nowMs - t) / 3_600_000;
}

/**
 * STALL SAFETY NET.
 *
 * A lock's `since` timestamp is written once, when Maker first leases a task
 * on main — before it branches, before it implements, before anything that
 * could crash. Under normal operation a task moves out of the state matching
 * `statusMatch` within one tick (minutes). If it hasn't after `staleHours`,
 * that is not "still working" — a normal IMPLEMENT or REVIEW run does not take
 * hours — it means every run that picked up this lock crashed or errored
 * before it could reach the playbook's own bounce-to-ready / bounce-to-
 * needs_human step. The agent-side retry/needs_human bookkeeping in
 * backlog.json never got a chance to fire, so without this check the same
 * lock gets silently re-picked (or silently ignored) forever.
 *
 * This reuses `locks.json.since`, which already exists for a different
 * purpose (lease bookkeeping) — no new persisted counters, no extra commits
 * on the happy path. Only fires (and only then does the caller write
 * anything) once a lock has actually been stuck past the threshold.
 *
 * @param {Record<string, {since?: string, pr?: number|string|null}>} locks
 * @param {Map<string, Task>} tasksById
 * @param {{ nowMs: number, staleHours?: number, statusMatch: string }} opts
 * @returns {{ taskId: string, since: string, ageHours: number, pr: number|null } | null}
 *   The single oldest offending lock, or null if none qualify.
 */
export function findStaleLock(locks, tasksById, opts) {
  const staleHours = opts.staleHours ?? 4;
  let worst = null;
  for (const [taskId, lease] of Object.entries(locks ?? {})) {
    const task = tasksById.get(taskId);
    if (!task || task.status !== opts.statusMatch) continue;
    const age = lockAgeHours(lease?.since, opts.nowMs);
    if (age == null || age < staleHours) continue;
    if (!worst || age > worst.ageHours) {
      worst = { taskId, since: lease.since, ageHours: age, pr: parsePrNumber(lease?.pr ?? null) };
    }
  }
  return worst;
}

/**
 * Hours an in_review lock may age before the Checker has had a tick.
 *
 * Maker leases around 23:00 UTC and the next Checker commit lands around
 * 06:00 UTC (~7h later). STALE_LOCK_HOURS defaults to 4, so the Checker's
 * first look always used to look "stale" and returned FORCE_NEEDS_HUMAN
 * ("REVIEW has been failing") without REVIEW ever running. 18h covers that
 * gap plus a missed tick; multi-day locks still escalate.
 */
export const REVIEW_UNATTEMPTED_GRACE_HOURS = 18;

/**
 * Project-agnostic deny-list. A repo adds its own entry points via
 * `extraPatterns` (loaded from `docs/autopilot/risk-paths.json` by the caller).
 * Do not put application paths in this list.
 */
export const GENERIC_HIGH_RISK_PATH = [
  /(^|\/)\.env($|\.)/,
  /(^|\/)deploy\//,
  /(^|\/)lane-auth\//,
  /(^|\/)lane-oauth\//,
  /(^|\/)lane-credentials\//,
  /credential/i,
  /secret/i,
  /\bsmtp\b/i,
  /billing/i,
  /stripe/i,
  /(^|\/)auth\.ts$/,
  /auth-fail/,
  /permission/i,
];

const DESTRUCTIVE_SQL = /\b(?:DROP\s+(?:TABLE|COLUMN|INDEX|SCHEMA|DATABASE)|TRUNCATE\s+|DELETE\s+FROM)\b/i;

/**
 * Parse `docs/autopilot/risk-paths.json`.
 *
 * A missing file is an empty extension unless `required` is set. That flag is
 * for a project whose own deny-list lives only in the file. Invalid JSON, a
 * non-object document, or `patterns` that is not an array of non-empty,
 * compilable RegExp sources is not an empty list: `ok: false` means the
 * caller must leave PR risk unset so auto-merge cannot widen.
 *
 * @param {{ missing?: boolean, text?: string, required?: boolean }} input
 * @returns {{ ok: true, patterns: string[], requiredChecks: string[] } | { ok: false }}
 */
export function interpretRiskPaths({ missing = false, text = "", required = false } = {}) {
  if (missing) {
    return required ? { ok: false } : { ok: true, patterns: [], requiredChecks: [] };
  }
  let doc;
  try {
    doc = JSON.parse(String(text));
  } catch {
    return { ok: false };
  }
  if (doc == null || typeof doc !== "object" || Array.isArray(doc)) return { ok: false };
  if (!Array.isArray(doc.patterns)) return { ok: false };
  for (const item of doc.patterns) {
    if (typeof item !== "string" || item.trim() === "") return { ok: false };
    try {
      RegExp(item);
    } catch {
      return { ok: false };
    }
  }
  if (doc.required_checks != null && !Array.isArray(doc.required_checks)) return { ok: false };
  const requiredChecks = [];
  for (const name of doc.required_checks ?? []) {
    if (typeof name !== "string" || name.trim() === "") return { ok: false };
    requiredChecks.push(name);
  }
  return { ok: true, patterns: doc.patterns, requiredChecks };
}

/**
 * Compile project-supplied RegExp sources. Throws on an invalid pattern so
 * the caller can fail closed (treat the change as high risk).
 * @param {Array<string|RegExp>|null|undefined} extraPatterns
 * @returns {RegExp[]}
 */
export function compileExtraHighRiskPatterns(extraPatterns) {
  if (extraPatterns == null) return [];
  if (!Array.isArray(extraPatterns)) {
    throw new TypeError("extraPatterns must be an array");
  }
  const compiled = [];
  for (const item of extraPatterns) {
    if (item instanceof RegExp) {
      compiled.push(item);
      continue;
    }
    if (typeof item !== "string") continue;
    const source = item.trim();
    if (!source) continue;
    compiled.push(new RegExp(source));
  }
  return compiled;
}

/**
 * Founder rule (2026-12-08): not low risk = destructive DB migration or data
 * deletion, auth/permission/credential/secret handling, money or outbound
 * messages in the founder's name, production config/env, deleting
 * repos/resources. Docs, tests, internal code, and additive migrations are
 * low risk. `diff` is only consulted for added lines of `*.sql` files so a
 * test that mentions DROP as a forbidden pattern does not flip the result.
 * A `*.sql` path with no diff is unassessed (`null`) — an empty patch is not
 * evidence that the migration is additive. An invalid `extraPatterns` entry
 * is high risk: a broken project deny-list must not widen auto-merge.
 *
 * @param {{ paths?: string[], diff?: string, extraPatterns?: Array<string|RegExp> }} change
 * @returns {"low"|"high"|null}
 */
export function classifyChangeRisk({ paths = [], diff = "", extraPatterns = [] } = {}) {
  let patterns;
  try {
    patterns = [...GENERIC_HIGH_RISK_PATH, ...compileExtraHighRiskPatterns(extraPatterns)];
  } catch {
    return "high";
  }
  if (paths.some((p) => patterns.some((re) => re.test(String(p))))) return "high";
  if (paths.some((p) => String(p).endsWith(".sql")) && !String(diff).trim()) return null;
  if (sqlDiffIsDestructive(diff)) return "high";
  return "low";
}

function sqlDiffIsDestructive(diff) {
  if (!diff) return false;
  let inSql = false;
  let added = [];
  const flush = () => {
    const hit = inSql && added.length > 0 && DESTRUCTIVE_SQL.test(added.join("\n"));
    added = [];
    return hit;
  };
  for (const line of String(diff).split("\n")) {
    if (line.startsWith("+++ ")) {
      if (flush()) return true;
      inSql = /\.sql(?:\s|$)/.test(line);
      continue;
    }
    if (!inSql || !line.startsWith("+") || line.startsWith("+++")) continue;
    added.push(line.slice(1));
  }
  return flush();
}

/**
 * Flatten `gh api --paginate --slurp` pages of pull-file objects.
 * Null means the payload is not a complete page list.
 * @param {unknown} pages
 * @returns {string[]|null}
 */
export function prPathsFromFilePages(pages) {
  if (!Array.isArray(pages)) return null;
  const paths = [];
  for (const page of pages) {
    if (!Array.isArray(page)) return null;
    for (const file of page) {
      if (!file || typeof file.filename !== "string" || file.filename === "") return null;
      paths.push(file.filename);
    }
  }
  return paths;
}

/**
 * Count unresolved review threads across GraphQL pages.
 * Every page before the last must have a next page, and the last must not.
 * A truncated series is unknown (`null`), not zero.
 * @param {Array<{ nodes?: unknown, hasNextPage?: boolean }>|null|undefined} pages
 * @returns {number|null}
 */
export function unresolvedThreadCount(pages) {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  let unresolved = 0;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page || !Array.isArray(page.nodes) || typeof page.hasNextPage !== "boolean") return null;
    const last = i === pages.length - 1;
    if (last ? page.hasNextPage : !page.hasNextPage) return null;
    for (const node of page.nodes) {
      if (!node || typeof node.isResolved !== "boolean") return null;
      if (!node.isResolved) unresolved += 1;
    }
  }
  return unresolved;
}

const BAD_CHECK_CONCLUSIONS = new Set([
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "STARTUP_FAILURE",
  "STALE",
]);

/** Check names that must be SUCCESS when a project does not override them. */
export const DEFAULT_REQUIRED_CHECKS = ["verify", "e2e-tier-a"];

/**
 * CI is green only when every required job succeeded and nothing else failed
 * or is still running. Missing rollup is not green. An empty override uses
 * {@link DEFAULT_REQUIRED_CHECKS}.
 * @param {Array<{name?: string, status?: string, conclusion?: string|null}>|null|undefined} checks
 * @param {string[]|null|undefined} [requiredChecks]
 */
export function isCiGreen(checks, requiredChecks = DEFAULT_REQUIRED_CHECKS) {
  if (!Array.isArray(checks) || checks.length === 0) return false;
  const named = Array.isArray(requiredChecks)
    ? requiredChecks.filter((name) => typeof name === "string" && name.trim())
    : [];
  const required = named.length > 0 ? named : DEFAULT_REQUIRED_CHECKS;
  for (const name of required) {
    const job = checks.find((c) => c?.name === name);
    if (job?.conclusion !== "SUCCESS") return false;
  }
  for (const check of checks) {
    if (!check) continue;
    if (check.status && check.status !== "COMPLETED") return false;
    if (check.conclusion && BAD_CHECK_CONCLUSIONS.has(check.conclusion)) return false;
  }
  return true;
}

/**
 * Low-risk + required CI jobs green + zero unresolved review threads (bots count).
 * Unknown risk, unknown CI, or unknown thread count is not eligible.
 * @param {{ risk?: string, ciGreen?: boolean, unresolvedThreads?: number|null }|null|undefined} pr
 */
export function isLowRiskAutoMerge(pr) {
  if (!pr) return false;
  if (pr.risk !== "low") return false;
  if (pr.ciGreen !== true) return false;
  if (pr.unresolvedThreads == null || pr.unresolvedThreads !== 0) return false;
  return true;
}

/** Conflicting or not-yet-computed mergeability. A merge commit may still take BEHIND. */
export function needsBranchUpdate(pr) {
  if (!pr) return false;
  if (pr.mergeable === "CONFLICTING") return true;
  const state = pr.mergeStateStatus;
  return state === "DIRTY" || state === "UNKNOWN" || state === "CONFLICTING";
}

/**
 * Whether a stale in_review lock should become FORCE_NEEDS_HUMAN.
 * Low-risk CI-green PRs never escalate (the Checker rebases and merges).
 * Known high-risk escalates. Unassessed locks get one grace window so the
 * first Checker tick can REVIEW. Genuinely broken work escalates once a
 * review attempt was recorded, or once the grace window has passed.
 *
 * @param {{ ageHours: number, staleHours?: number, reviewAttempts?: number, pr?: { risk?: string, ciGreen?: boolean, unresolvedThreads?: number|null }|null }} args
 */
export function shouldEscalateStaleReview({ ageHours, staleHours = 4, reviewAttempts = 0, pr = null }) {
  if (!(ageHours >= staleHours)) return false;
  if (isLowRiskAutoMerge(pr)) return false;
  if (pr?.risk === "high") return true;
  const attempts = reviewAttempts ?? 0;
  const broken = pr?.ciGreen === false || (pr?.unresolvedThreads ?? 0) > 0;
  if (broken && attempts >= 1) return true;
  if (attempts < 1 && ageHours < REVIEW_UNATTEMPTED_GRACE_HOURS) return false;
  if (attempts >= 1) return true;
  return ageHours >= REVIEW_UNATTEMPTED_GRACE_HOURS;
}

/** Drop PRs the Checker cannot close (gh 403) so CLOSE_STALE does not stall the lane. */
export function withoutSkippedPrs(prs, skipIds) {
  const skip = new Set((skipIds ?? []).map((n) => Number(n)).filter((n) => Number.isInteger(n)));
  return (prs ?? []).filter((pr) => !skip.has(Number(pr.number)));
}

function findOpenPrForTask(openPRs, taskId, prNumber) {
  const list = Array.isArray(openPRs) ? openPRs : [];
  if (prNumber != null) {
    const byNumber = list.find((p) => parsePrNumber(p.number) === prNumber);
    if (byNumber) return byNumber;
  }
  if (!taskId) return null;
  return list.find((p) => extractAutopilotTaskId(p.title) === taskId) ?? null;
}

/**
 * Decide the single Maker action for this tick.
 * @param {{
 *   paused:boolean,
 *   tasks:Task[],
 *   readyMin:number,
 *   hasUndecomposedApprovedEpic:boolean,
 *   lockedTaskIds?: string[],
 *   locks?: Record<string, { since?: string, pr?: number|string|null }>,
 *   nowMs?: number,
 *   staleLockHours?: number,
 * }} state
 */
export function decideMaker(state) {
  const lane = "maker";
  if (state.paused) {
    return { lane, action: "IDLE", reason: "loop paused; Maker holds" };
  }

  const tasksById = new Map(state.tasks.map((t) => [t.id, t]));

  // Checked first, ahead of picking new work: a stuck lease blocks nothing in
  // actionableReady (it's already excluded there), so without this check it
  // would just sit invisible forever rather than surfacing to the founder.
  // (Checker also runs this same check on 'in_progress' locks — see
  // decideChecker below — because on projects where Maker only ticks once or
  // twice a day, Checker's much more frequent ticks catch a Maker-side stall
  // far sooner. This check stays here too so Maker self-heals even on a
  // project with no Checker traffic at all.)
  const stale = findStaleLock(state.locks ?? {}, tasksById, {
    nowMs: state.nowMs ?? Date.now(),
    staleHours: state.staleLockHours,
    statusMatch: "in_progress",
  });
  if (stale) {
    return {
      lane,
      action: "FORCE_NEEDS_HUMAN",
      taskId: stale.taskId,
      ageHours: stale.ageHours,
      reason: `lock held ${stale.ageHours.toFixed(1)}h with task still in_progress — normal IMPLEMENT finishes in one tick, so every run since must have crashed before it could bounce itself. Escalating instead of retrying blind.`,
    };
  }

  const locked = new Set(state.lockedTaskIds ?? []);
  const doneIds = new Set(state.tasks.filter((t) => t.status === "done").map((t) => t.id));
  const actionableReady = state.tasks.filter(
    (t) =>
      t.status === "ready" &&
      !locked.has(t.id) &&
      (t.deps ?? []).every((d) => doneIds.has(d)),
  );

  // Fix-first: a task the Checker bounced back to ready (retries>0) beats fresh work.
  const bounced = actionableReady.find((t) => (t.retries ?? 0) > 0);
  const pick = bounced ?? actionableReady[0];
  if (pick) {
    return {
      lane,
      action: "IMPLEMENT",
      taskId: pick.id,
      task: pick,
      reason: bounced ? "fix bounced task (retries>0)" : "next ready task, deps done",
    };
  }

  if (actionableReady.length < state.readyMin && state.hasUndecomposedApprovedEpic) {
    return { lane, action: "REPLAN", reason: "ready queue below READY_MIN; approved epic has scope to decompose" };
  }

  return { lane, action: "IDLE", reason: "no actionable ready task; nothing to replan" };
}

/**
 * Decide the single Checker action for this tick.
 * @param {{
 *   paused:boolean,
 *   pauseBy?: string|null,
 *   openPRs:OpenPR[],
 *   tasks?: Task[],
 *   locks?: Record<string, { since?: string, pr?: number|string|null, reviewAttempts?: number, branch?: string|null }>,
 *   mainShaChanged:boolean,
 *   dailyReportDue:boolean,
 *   weeklyReportDue:boolean,
 *   nowMs?: number,
 *   staleLockHours?: number,
 * }} state
 */
export function decideChecker(state) {
  const lane = "checker";

  // Watchdog-set pause → recovery only. Founder/manual pause → full IDLE (do not
  // review/merge or clear the pause via a healthy smoke).
  if (state.paused) {
    if (state.pauseBy === "deploy-watchdog") {
      return { lane, action: "WATCHDOG", reason: "paused by watchdog — attempt prod recovery / clear pause" };
    }
    return { lane, action: "IDLE", reason: "paused (founder/manual); Checker holds" };
  }

  const tasksById = new Map((state.tasks ?? []).map((t) => [t.id, t]));
  const staleOpts = { nowMs: state.nowMs ?? Date.now(), staleHours: state.staleLockHours };

  // Checked first, ahead of picking a PR to review. A lock older than
  // staleHours is NOT proof that REVIEW failed: `since` is the Maker lease,
  // and the Checker often does not tick until ~7h later. Escalate only for
  // high-risk work, a recorded review that still did not finish, or a lock
  // that outlived REVIEW_UNATTEMPTED_GRACE_HOURS. Low-risk CI-green PRs fall
  // through to REVIEW (rebase + merge) instead.
  const locks = state.locks ?? {};
  const staleReview = findStaleLock(locks, tasksById, { ...staleOpts, statusMatch: "in_review" });
  if (staleReview) {
    const stalePr = findOpenPrForTask(state.openPRs, staleReview.taskId, staleReview.pr);
    const reviewAttempts = locks[staleReview.taskId]?.reviewAttempts ?? 0;
    if (
      shouldEscalateStaleReview({
        ageHours: staleReview.ageHours,
        staleHours: staleOpts.staleHours ?? 4,
        reviewAttempts,
        pr: stalePr,
      })
    ) {
      return {
        lane,
        action: "FORCE_NEEDS_HUMAN",
        taskId: staleReview.taskId,
        pr: staleReview.pr,
        ageHours: staleReview.ageHours,
        reason: `lock held ${staleReview.ageHours.toFixed(1)}h with task still in_review — not a low-risk CI-green PR, and REVIEW did not clear it. Escalating; PR stays open and unmerged for manual inspection.`,
      };
    }
    // gh pr list failed or the PR is outside the cursor/ filter, but the lease
    // still names it. Review that PR instead of falling through to watchdog.
    if (!stalePr && staleReview.pr != null) {
      const branch = locks[staleReview.taskId]?.branch ?? null;
      return {
        lane,
        action: "REVIEW",
        pr: staleReview.pr,
        branch,
        taskId: staleReview.taskId,
        autoMerge: false,
        rebase: false,
        reason: `lock held ${staleReview.ageHours.toFixed(1)}h with task still in_review, but REVIEW has not been attempted yet — review before escalating`,
      };
    }
  }

  // Checker also catches a MAKER-side stall (lock still in_progress), not
  // just its own. Rationale: Checker ticks far more often than Maker on most
  // projects — event-triggered on every new draft PR, plus its own schedule —
  // while Maker may only run once or twice a day. Waiting for Maker's own
  // next tick to notice its own crash could mean a stuck task sits for most
  // of a day. This does not blur "Checker never writes feature code": the
  // action here only clears a lock and flips a status to needs_human, the
  // exact same administrative escalation Maker would perform on itself —
  // Checker is just often the first lane to get a chance to run it.
  const staleImplement = findStaleLock(state.locks ?? {}, tasksById, { ...staleOpts, statusMatch: "in_progress" });
  if (staleImplement) {
    return {
      lane,
      action: "FORCE_NEEDS_HUMAN",
      taskId: staleImplement.taskId,
      ageHours: staleImplement.ageHours,
      reason: `lock held ${staleImplement.ageHours.toFixed(1)}h with task still in_progress — normal IMPLEMENT finishes in one tick, so every run since must have crashed before it could bounce itself. Caught by Checker (ticks more often than Maker on this project) rather than waiting for Maker's own next scheduled run.`,
    };
  }

  if (Array.isArray(state.openPRs) && state.openPRs.length > 0) {
    const ctx = { tasksById, locks: state.locks ?? {} };

    // A PR whose task was already escalated (by either check above, this tick
    // or a previous one) has nothing left for this lane to do automatically —
    // skip it so later PRs in the queue still get a turn, rather than the
    // FIFO order re-picking the same stuck PR forever.
    // A PR with no backlog row (docs and report PRs have no T-xxxx) stays
    // reviewable. Status limits apply only once a task is known.
    // needs_human is already escalated. in_progress belongs to Maker.
    // ready + a low-risk green PR is finished work whose status was bounced
    // by mistake (merge it). ready + anything else waits for Maker, so a
    // bounced high-risk PR is not immediately escalated again.
    const actionable = state.openPRs.filter((pr) => {
      const taskId = extractAutopilotTaskId(pr.title);
      const task = taskId ? tasksById.get(taskId) : null;
      if (!task) return true;
      if (task.status === "needs_human" || task.status === "in_progress") return false;
      if (task.status === "done" || task.status === "in_review") return true;
      return task.status === "ready" && isLowRiskAutoMerge(pr);
    });

    // Drain duplicates/superseded PRs before spending a tick on verify-all (L-008).
    const stale = actionable.find((pr) => isPrSuperseded(pr, ctx));
    if (stale) {
      const taskId = extractAutopilotTaskId(stale.title);
      return {
        lane,
        action: "CLOSE_STALE",
        pr: stale.number,
        branch: stale.branch,
        taskId,
        reason: "superseded autopilot PR (task done or lease points at another PR)",
      };
    }

    const pr = actionable[0]; // oldest first (caller sorts)
    if (pr) {
      const autoMerge = isLowRiskAutoMerge(pr);
      return {
        lane,
        action: "REVIEW",
        pr: pr.number,
        branch: pr.branch,
        autoMerge,
        rebase: autoMerge && needsBranchUpdate(pr),
        reason: autoMerge
          ? needsBranchUpdate(pr)
            ? "low-risk, CI-green, no unresolved threads — update the branch, then merge only after the required checks are SUCCESS on the new head; do not escalate"
            : "low-risk, CI-green, no unresolved review threads — merge this head; do not escalate"
          : "open autopilot PR awaiting review",
      };
    }
    // Every open PR's task is already needs_human — nothing actionable here;
    // fall through to watchdog/report/idle below instead of returning early.
  }

  if (state.mainShaChanged) {
    return { lane, action: "WATCHDOG", reason: "main advanced since last prod check" };
  }

  if (state.weeklyReportDue) {
    return { lane, action: "REPORT", kind: "weekly", reason: "weekly review due" };
  }
  if (state.dailyReportDue) {
    return { lane, action: "REPORT", kind: "daily", reason: "no report yet today" };
  }

  return { lane, action: "IDLE", reason: "no open PRs, prod checked, reports current" };
}
