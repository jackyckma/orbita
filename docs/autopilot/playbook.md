# Autopilot playbook — the file the automations execute

> **This file IS the automation logic.** Each Cursor Automation is a thin shell:
> pull → run dispatcher → do exactly one action below → stop.
>
> - **Maker** — produces changes; **never merges.**
> - **Checker** — verifies, merges, optional prod guard, reports; **never writes feature code.**

## Every run

```bash
git fetch --all -q && git checkout main -q && git pull --rebase -q
node scripts/autopilot/decide-next-action.mjs --lane <maker|checker>
```

Execute only the returned JSON `action`. If `IDLE`, stop.

Prefer dependency-free verify commands documented in `docs/AGENT_ENV.md`.

**`FORCE_NEEDS_HUMAN` means this tick only does the bookkeeping below.** It does
**not** mean "the PR looked old, so skip review." `locks.json.since` is the
Maker lease time. The Checker often first sees that lease ~7h later, which is
already past `STALE_LOCK_HOURS` (default 4). That age is not a failed REVIEW.
The dispatcher returns `REVIEW` for an unreviewed lock inside the grace window,
and for every low-risk CI-green PR with no unresolved threads. It returns
`FORCE_NEEDS_HUMAN` for high-risk work, for a review attempt that already
failed to clear the lock, and for locks that sat unreviewed past the grace
window (18h). Execute the action you were given; do not upgrade `REVIEW` into
an escalation.

---

## MAKER lane actions

### `FORCE_NEEDS_HUMAN` (payload: `taskId`, `ageHours`, `reason`)

On **main**:

1. `backlog.json`: task → `status: needs_human`. Append to `feedback`: one
   entry noting the lock age and that it was auto-escalated (not a bounce from
   a completed run — no run this tick actually touched the task).
2. `locks.json`: remove the `<taskId>` entry entirely.
3. Commit + push to `main`. **Do not** attempt to diagnose or fix the
   underlying task in the same tick — that is a fresh `IMPLEMENT` after a human
   re-approves it, not a continuation of this one.

### `IMPLEMENT` (payload: `taskId`, `task`)

**Lock on `main` first — never only on the feature branch.**

1. `git checkout main && git pull --rebase`.
2. Lease on **main**:
   - `backlog.json`: task `status: in_progress`.
   - `locks.json`: `"locks": { "<taskId>": { "by": "maker", "since": "<ISO>", "branch": null, "pr": null } }`.
   - Commit + **push to `main`**. Only then create a feature branch.
3. `git checkout -b cursor/…` from that tip. Implement per task `description`.
   New user-facing behavior **must** use the task's `flag` (default off).
   Stage only changed files — **never `git add -A`**. Prefer not editing
   backlog/locks on the feature branch.
4. Run every `acceptance` command (+ project base verify). All must exit 0.
   - Green → `gh pr create` with title including **`T-xxxx`**. Draft OK.
     On **main**: `status: in_review`, set lock `pr` + `branch`, append
     `feedback`, push **main**. **Do NOT merge.**
   - Mechanical fail & retries left → on main: clear lock, `ready`,
     increment `retries`, log error, push.
   - Judgment fail / retries exhausted → on main: clear lock,
     `needs_human`, push. Never replan judgment tasks yourself.

#### runtime-activation acceptance

Tasks whose value depends on a **harness row**, **credential**, **cron**,
**feature flag**, or **prod env** must include at least one acceptance
command that proves **observable output** — not only that code exists
(typecheck, unit tests, `rg` on source).

Examples: a report note written; `portfolio_brief` no longer stale for a
real project; a verify script exits 0 against prod.

When decomposing or reviewing tasks, apply this rule. Full pattern and
examples: [`planner-preferences.md`](planner-preferences.md) →
*runtime-activation tasks*.

#### Needs-you replies

When setting a task to `needs_human`, the backlog row may include
`suggested_replies` (exactly 2 or 3 strings, each at most 80 characters) and
`silent_default` (one of those strings). Omit both fields rather than
inventing reply text. Optional `waiting_on` is one of `CI pending`, `review`,
`deploy in progress`, or `third-party reply` when the item is waiting on CI, a
non-founder reviewer, a deploy, or a third party — so it does not consume a
needs-you slot. `in_review` with no `waiting_on` is treated as `review`.
`docs/autopilot/decisions.json` already stores `options` and `default_if_silent`;
keep 2 or 3 short option labels. Repo/deploy collectors map labels to
`suggested_replies` and the `default_if_silent` option's label to
`silent_default` (defaults script still stores the option id).

### `REPLAN`

Edit **only** `docs/autopilot/*`. No app code / flags / PR merges.

1. `node scripts/autopilot/apply-decision-defaults.mjs` — flip `unblocks` tasks to `ready` when auto-decided.
2. `node scripts/autopilot/queue-status.mjs`.
3. Decompose the next `approved` epic into small `ready` tasks
   (contract → API → thin UI), each with machine-checkable `acceptance`.
   - Reversible → ready tasks (decide-and-log).
   - Direction / contract / compliance → `decisions.json` (options + recommendation;
     `default_if_silent` null only for high-stakes).
   - Never invent direction → `proposed` epic + decision.
4. Optionally append durable patterns to `planner-preferences.md`.
5. Commit + push `docs/autopilot/*` to main (no PR).

### `IDLE`

Stop.

---

## CHECKER lane actions

> Exclude branches containing `learner` from auto-merge (founder-gated process PRs).
> Only review open PRs whose **title includes a task id** (`T-xxxx`) — Maker must put
> the task id in the PR title. Unrelated `cursor/*` drafts are ignored.
> The dispatcher reviews `in_review` tasks, closes PRs whose task is already `done`,
> and also merges a `ready` task when its PR is already low-risk and CI-green.
> Any other `ready` PR stays with Maker (so bouncing a high-risk PR back to `ready`
> is not immediately escalated again).

### Low risk

A change is **not** low risk when the diff does any of these:

- destructive DB migration or data deletion (`DROP`, `TRUNCATE`, `DELETE FROM`, dropping a column)
- auth, permission, credential, or secret handling
- spending money, or sending an external message in the founder's name
- production config or env changes (host env, deploy secrets)
- deleting repos or cloud resources

Everything else is low risk: docs, tests, internal code, and additive
migrations (`CREATE … IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` only).
The dispatcher sets `risk` from paths plus added lines of `*.sql` files.
A path that misses the list is **not** proof of low risk: before any merge,
read the diff against the deny-list above. Orbita entry points that do not
say "auth" in the path are in `docs/autopilot/risk-paths.json`:
`apps/orbita-api/src/index.ts`, `packages/lane-admin` routes / middleware /
device-routes / session, and `packages/lane-agent-principals` source other
than tests. This file is required. If it is missing, unreadable, or its `patterns` field is not an array of RegExp sources, `risk` stays unset and the Checker does not auto-merge. If the file list or a `*.sql` diff failed to load, or a later page of files or review threads did not come back, `risk` or the thread count stays unset — do not auto-merge.
If `autoMerge` is false only because that data was missing, and you have now
read the diff, CI on **this** head is green, and unresolved threads are 0,
you may merge. A deny-list hit means `needs_human` even when `autoMerge` is true.

### `FORCE_NEEDS_HUMAN` (payload: `taskId`, `pr`, `ageHours`, `reason`)

When escalating a task to `needs_human`, see **Needs-you replies** under MAKER
`IMPLEMENT` — optional `suggested_replies`, `silent_default`, and `waiting_on`
on the backlog row (do not invent them).

Use this only when the dispatcher returned it (high risk, broken work that
already failed review, or an unreviewed lock past the grace window). On **main**:

1. `backlog.json`: task → `status: needs_human`. Append to `feedback`: one
   entry with the lock age and the dispatcher `reason` (do not claim REVIEW
   failed when the reason says the PR was high risk or past the grace window).
2. `locks.json`: remove the `<taskId>` entry entirely.
3. Commit + push to `main`. **Leave the pull request itself untouched** — do
   not close it, do not merge it. It stays open for a human. Once the task is
   `needs_human`, later PRs get a turn.

### `CLOSE_STALE` (`pr`, `branch`, `taskId?`)

If task is `done` on main or `locks.json` points at another PR for the same
`T-xxxx`: close this PR as superseded. Do not change backlog for the winner.
If `gh pr close` returns 403, add the PR number to `docs/autopilot/pr-skip.json`
(`skip` array), commit that file to main, and stop. Do not retry the same
close on later ticks — the dispatcher drops skipped numbers before REVIEW.

### `REVIEW` (`pr`, `branch`, `autoMerge?`, `rebase?`)

You did not author this PR.

1. Superseded? → `CLOSE_STALE`.
2. On **main**, set `locks[<taskId>].reviewAttempts` to `(reviewAttempts ?? 0) + 1`
   and push. If that push fails, continue this review anyway.
3. **Auto-merge** when `autoMerge` is true, or when all of these hold: the diff
   is low risk (list above), GitHub checks `verify` and `e2e-tier-a` are
   SUCCESS, and unresolved review threads are 0 (Codex bot threads count).
   Then:
   - Do **not** run local `verify-all` when CI for the head you are about to
     merge is already green. A `gh pr comment` 403 must not stop the merge.
   - If `rebase` is true, or `mergeable` is `CONFLICTING`, or
     `mergeStateStatus` is `DIRTY` or `UNKNOWN`: `gh pr view <n> --json mergeable,mergeStateStatus`
     once. If it is still conflicting, check out the PR branch,
     `git fetch origin main && git rebase origin/main`, resolve mechanical
     conflicts, and `git push --force-with-lease` (**the PR branch only**).
     If you cannot resolve without changing behavior, on main clear the lock,
     set the task `ready`, increment `retries`, and stop. Do **not**
     `FORCE_NEEDS_HUMAN` a low-risk PR.
   - After any push that changes the PR head, the previous green CI does **not**
     count. `gh pr checks <n>` (or `gh pr view <n> --json statusCheckRollup,headRefOid`)
     and merge only when `verify` and `e2e-tier-a` are SUCCESS on **that** head.
     If they are still running, stop this tick without merging and without
     escalating — the next tick reads the new result. If they fail, bounce
     (step 5). Do not use `gh pr merge` on a head whose checks you have not
     seen, and do not pass `--auto` as a substitute for reading those two jobs.
   - `gh pr ready` if it is a draft, then `gh pr merge --merge --delete-branch`.
   - On main: task `done`, clear the lock, push. Close duplicate `T-xxxx` PRs.
4. **Not low risk** (the deny-list above), even if CI is green: do not merge.
   On main set `needs_human`, append one feedback line naming the deny-list
   item, clear the lock, push. Leave the PR open.
5. Otherwise check out the PR head and run `node scripts/autopilot/verify-all.mjs`.
   FAIL, or CI not green, or unresolved threads: comment only if `gh` allows
   (a 403 does not abort), then bounce. Retries left → `ready` and increment
   `retries`. Retries exhausted → `needs_human`. Never merge red CI.
   Clear the lock and push main either way.

### `WATCHDOG`

1. Allow deploy time after merge if the project auto-deploys.
2. `node scripts/autopilot/deploy-watchdog.mjs`.
   - PASS → stop.
   - FAIL → pause set (`by=deploy-watchdog`). Revert the bad merge if safe,
     note `needs_human`, re-run watchdog after recovery.

If no `prod_smoke_cmd` is configured, watchdog only records the main sha (see
`project-hooks.json`).

### `REPORT` (`kind` = daily | weekly)

- daily: `node scripts/autopilot/render-report.mjs > docs/autopilot/reports/$(date -u +%F).md`
- weekly: `node scripts/autopilot/weekly-report.mjs > docs/autopilot/reports/weekly-$(date -u +%F).md`
- Commit + push reports. No feature code.

### `IDLE`

Stop.
