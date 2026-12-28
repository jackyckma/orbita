---
status: active
maintained_by: jacky
created: 2026-08-09
purpose: How the portfolio hub collects reports — three lines, correlation key, how to add a project.
related: portfolio-registry.json, portfolio-hub.md, docs/autopilot/roadmap.json (E-09)
---

# Portfolio collectors

Read [`portfolio-registry.json`](./portfolio-registry.json) first. That file is the founder-owned list of projects the hub watches. Collection lives in **Orbita** (not in each product repo).

## Three report lines

| Line | Source | What it answers |
|------|--------|-----------------|
| **autopilot** (repo edge) | GitHub: `docs/autopilot/*.json` + recent commits on the default branch | What Autopilot shipped, what's blocked, what's waiting on the founder |
| **deploy** | Coolify REST (projects with `coolify_applications`) | Whether the merge actually reached production (failed builds stay visible) |
| **runtime** | Per-project `runtime_report_url` (E-10; all null for now) | Live product signals (signups, queues, …) — only when a product has real users |

Lines 1–2 need **zero work inside product repos**: autopilot state is already committed by Maker/Checker; deploy state is one shared Coolify token. Runtime is the only line that needs an app endpoint — deferred until a product has signals worth reporting.

## Correlation key: git commit sha

Join the lines on **git commit sha**, not timestamps.

```text
task / PR  →  merge commit sha  →  Coolify deployment (built that sha)  →  serving version
```

Without the sha, "T-xxxx merged" and "deploy failed" are only correlated by clock guesswork. Collectors must carry `source_sha` (or equivalent) on each report note so a brief can say: *this task merged as `abc123`, and its deployment failed*.

## How to add a project

1. Append one object to `projects` in `portfolio-registry.json`.
2. Required fields: `slug` (lowercase kebab, stable join key), `display_name`, `github` (`owner/repo`), `github_default_branch`, `zeabur_project_name` (legacy, unused by the collector), `coolify_applications` (array of `{ uuid, name? }`, or omit it), `runtime_report_url` (`null` until E-10), `expected_cadence_hours`, `enabled`, `notes`.
3. Set `enabled: true` only when collectors should include it. Staleness (T-0053) uses `expected_cadence_hours` — absence of a due report is a finding, not an error to hide.
4. Commit on `main`. No migration, no product-repo task — onboarding is a registry row.

Credentials for collectors (GitHub read token, Coolify API token) are founder-provisioned into the Orbita vault — see autopilot decision D-002. Do not put secrets in this registry file. `zeabur_project_name` remains in the file so older rows still parse; the deploy collector ignores it.

## Autopilot line (T-0051) — implementation notes

- Package: `@orbita/portfolio` — pure `normalizeRepoReport` + GitHub fetch + note writer.
- Schedule: harness template `portfolio-git-collect@v1` with `application.collector=portfolio_git` (same cron/idempotency path as AT1b; no new scheduler).
- Setup: `./scripts/portfolio-git-collect-setup-harness.sh` (client `personal-jacky`, credential name `github_read`).
- Registry file is copied into the API image (`docs/personal-steward/portfolio-registry.json`) and also bundled under `packages/lane-portfolio/data/` as fallback.
- Private-repo GitHub 404 → report `status=failed` (never an empty success). A 404 on `docs/autopilot/*.json` is that failure only when commit listing also fails. If commits return HTTP 200, the files are absent: the report is `degraded` and still includes commits and open pull requests. Book and site repos often have no autopilot JSON.

### Open pull requests

After commits, the collector lists open pull requests (`GET /repos/{owner}/{repo}/pulls?state=open`). They are written into `shipped`. A period with no commits on the default branch and at least one open pull request is progress, not an empty shipped section. `agent-mind-en` (`jackyckma/agent_system_book`) works on branches, so this is the overnight signal when `main` is quiet.

HTTP 403 on that call does not fail the report. Commits are still recorded, `status` is `degraded`, and `risks` is:

`PR listing forbidden — github_read token lacks Pull requests:read`

The fine-grained `github_read` token can read commits without Pull requests:read. Do not rotate or widen that token from this collector. Any other non-200 on the pull list also degrades (`PR listing unavailable — GitHub HTTP <status>`). A timeout or dropped connection degrades the same way (`PR listing unavailable — request failed`) and the collector continues with the next project. Open pull-request titles stay in `shipped` for the brief. The sha chain reads task ids only from commit lines, so an unmerged pull request is not treated as shipped on the default-branch sha.

### Registry rows (2026-12-09)

| slug | github | charter join |
|------|--------|----------------|
| `jackyma-info` | `jackyckma/AutoOrbit` | same slug, tier 2 |
| `agent-mind-en` | `jackyckma/agent_system_book` | same slug, tier 4 |

Neither row has `coolify_applications`. The deploy collector skips them (`not_configured`).

## Coolify deploy line — REST

Zeabur GraphQL is removed. The daily harness still uses template id `portfolio-zeabur-collect@v1` and collector key `portfolio_zeabur` so the existing 06:30 UTC job keeps running. At run time, credential name `zeabur_api` is rewritten to `coolify_api`.

### What Jacky sets (nothing is committed)

| Name | Where | What it is |
|------|--------|------------|
| `coolify_api` | Orbita vault, hub client (`POST /v1/admin/credentials`, scopes `deploy:read`) | Coolify API token only. Do not prefix `Bearer`. |
| `COOLIFY_BASE_URL` | Coolify env on **orbita-api** | Instance origin, for example `https://coolify.example.com`. A value that already ends in `/api/v1` is accepted. Empty string is treated as unset. |
| `COOLIFY_TOKEN` | same env, optional | Hub client only, and only when that client's vault `coolify_api` is missing. Other clients never receive this token. |

The vault row wins when it exists. A non-hub harness with no `coolify_api` row fails closed and does not call Coolify.

### Per-project mapping

`coolify_applications` on the registry row. Known mapping:

| slug | Coolify application | uuid |
|------|---------------------|------|
| `orbita` | `orbita-api` | `wtbjxr5k24nsiw624qqa7vl2` |
| `mynote` | `mynote` | `ynbbymdzu0lm85i6zcwf1d0w` |
| `jackyma-info` | `consultant` | `j6hlq608opn5dmqrnxnol0dd` |

A project with no uuid is **skipped** (`not_configured`). It does not get `status: failed` and it does not ask anyone to restore Zeabur.

### Reads (Bearer token, GET only)

1. `GET /api/v1/applications/{uuid}` — `name`, `status` (for example `running:healthy`).
2. `GET /api/v1/deployments/applications/{uuid}?take=20` — `status`, `commit`, `created_at`, `updated_at`.

`commit` is the join key (`source_sha`, `sha_confidence: commit`) when it is a 7–40 hex sha. Rows outside the report period are dropped. Failed deployment `logs` are tailed into the risks section. The collector never deploys, restarts, or rolls back.

### Scheduling

Harness template `portfolio-zeabur-collect@v1` with `application.collector=portfolio_zeabur`. Setup: `./scripts/portfolio-zeabur-collect-setup-harness.sh`. Read-only.

### Registry row (2026-12-09) — mynote

| slug | github | charter join |
|------|--------|----------------|
| `mynote` | `jackyckma/mynote` | same slug, tier 1 |

`enabled` is true, so the 06:00 UTC repo collector writes a report. Coolify application `mynote` (`ynbbymdzu0lm85i6zcwf1d0w`) is on the registry row for the deploy line. This row is appended after the older projects so it does not sit in the same array slot as the open registry edit for `jackyma-info` and `agent-mind-en`.
