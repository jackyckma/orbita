# Session handoff

**Last updated:** 2026-12-11

## Latest change (2026-12-11)

WSL home runner can use Antigravity CLI (`agy`) as a second engine. Default stays Codex. `ORBITA_RUNNER_ENGINE=codex|antigravity`, and ticket `data.engine` (or a top-level `engine`) overrides it. Non-interactive invocation, confirmed from Google's headless docs, is `agy -p` in the worktree directory. Heartbeat `engines.codex` and `engines.antigravity` are a version string or `null`. `codex_version` remains. Founder steps are in `docs/personal-steward/wsl-home-runner.md`. No API, auth, or prod change. Pluto still needs `git pull` and `install.sh` after this merges, plus a one-time human `agy` login.

Orbita Chat no longer stores an empty assistant reply when the tool loop hits its cap or the model returns no text. Chat stops after 12 tool calls, then makes one tools-off model call. If that call is empty or throws, the reply is 「已執行 N 個工具但未能完成回答，請再試或把問題縮窄」. The phone page shows 「處理中…」 and elapsed seconds immediately, and lists tools over SSE. Short questions are steered to `hub/start-here` or `hub/latest-brief`. `portfolio_brief` treats a missing `since` as the last 7 days. GitHub `repo` accepts a github.com URL and rejects a bare slug. Not deployed until this merges.

## Previous change (2026-12-10)

WSL home runner, first version, under `runners/wsl/`. Pull executor `wsl-home-runner` (planned, code/docs) is in the personal-jacky seed. One tick heartbeats `runner/wsl-home/heartbeat`, lists tickets owned by that id, and exits when the list is empty. A ticket is claimed, done with `codex exec --full-auto` in a git worktree, pushed as `runner/<ticket-id>`, and completed with the PR URL. systemd user timers: work every 10 minutes, heartbeat every 15 minutes. Daily chief-of-staff treats a heartbeat older than 45 minutes as offline. Founder guide: `docs/personal-steward/wsl-home-runner.md`. The documented API key scopes stay `sessions:use, notes:read`. Ticket tools need `tickets:read`, `tickets:claim`, and `tickets:write:dev`; that is an open item, scopes were not widened. API, auth, and prod config were not changed.

## Previous change (2026-12-09)

MyNote charter slug `mynote` for `personal-jacky`: product, tier 1, autonomy high, active, repo `jackyckma/mynote`, domain `mynote.prismstudio.cc`. Direction B: articles and knowledge live in Orbita; MyNote is the viewer and editor. `seedProjectCharters` already inserts missing slugs into a tenant that has rows, and leaves edited charters alone; API boot uses that path, so production `personal-jacky` receives `mynote` on the next start. `portfolio-registry.json` enables the repo for the 06:00 UTC collect. The row is appended after existing projects so it does not occupy the same array slot as open PR #102 (`jackyma-info`, `agent-mind-en`). No Coolify uuid, no credential or prod env change. Not deployed.

Poe integration was subsequently removed on `main` (#106); use Orbita Chat — see `docs/personal-steward/multi-ai-access.md#poe` and `docs/implementation-notes.md`.

`cursor/orbita-portfolio-coverage-for-autoorbit-agent-system-book-4b13` (PR #102): portfolio registry enables `jackyma-info` (`jackyckma/AutoOrbit`) and `agent-mind-en` (`jackyckma/agent_system_book`). The 06:00 UTC repo collector lists open pull requests in `shipped`. HTTP 403, and a thrown pull-list request (timeout or dropped connection), do not fail the report: commits stay, status is `degraded`, and collection continues with the next project. Sha chains take task ids from commit lines only, so an open pull request is not attributed to the default-branch sha. No credential or prod env change. Not deployed until PR #102 merges. After merge, the next 06:00 UTC collect should make `portfolio_brief` show `jackyma-info` (tier 2).

## Previous change (2026-12-08)

Merged `main` project charters with the executor capability table. Charters stay in `packages/lane-portfolio/drizzle/0001_project_charters.sql` (docker init `010_`) and `init.sql`. Executor tables stay in `init.sql` only, after the charter DDL. MCP lists both `project_*` and `executor_list` / `executor_get` (22 tools with tickets off). `project_update` and `executor_update` record who/why or before/after. `orbita_start_here` tells callers to read project charters and to `ticket_list` then exit when empty. Production flags were not flipped.

## Previous change (2026-12-08)

`portfolio_brief` defaults to `detail=compact`: per enabled project, only the latest in-period report on each edge (status, updated_at, 7-char source_sha, shipped / needs_founder / risks / ask trimmed to 600 characters), plus staleness and a sha-chain summary. `detail=full` is the previous output. `project` filters both modes. Tool text, `orbita_start_here` default, Orbita Chat system prompt, and `docs/personal-steward/multi-ai-access.md` tell models to use compact unless drilling into one project. Not deployed.

## Previous change (2026-12-08)

Orbita Chat: `GET /chat` on orbita-api (phone-first HTML, admin session cookie, hub client). Turns use the existing Anthropic tool loop with MiniMax failover. Tools call `executeHubTool` (same handlers as MCP) plus `web_search`. Conversations are `sessions` with profile `orbita-chat`. Each turn logs and stores a token/EUR estimate summed across every model call in the tool loop. The monthly cap reads append-only `usage_ledger` rows (`source = chat`), so compression cannot erase spend. `ORBITA_CHAT_MONTHLY_BUDGET_EUR` (default 20) refuses the turn before the model call. Enter does not send during IME composition, and the composer textarea is not recreated while typing. Runbook: `docs/personal-steward/multi-ai-access.md` section “Orbita Chat — works anywhere”. Not deployed.

## Previous change (2026-12-08)

`orbita_start_here` is the first MCP call. It returns memory `hub/start-here` (or a default) and the other tools. Server instructions say to call it first. `tools/list` schemas drop keywords Gemini rejects (`$schema`, `additionalProperties`, and the rest in `strict-tool-schema.ts`). OAuth also serves RFC 9728 metadata at `/.well-known/oauth-protected-resource/v1/mcp`, rejects a non-MCP `resource` indicator with `invalid_target`, and accepts an access-token `aud` array that includes the MCP resource. Founder runbook: `docs/personal-steward/multi-ai-access.md`. Direction index: `docs/vision/next-stage.md` (note `a73c856d-aecd-44a4-b741-c179d165735e`). Not deployed in this session.

Checker no longer treats a ~7h `in_review` lease as a failed REVIEW. Low-risk PRs with green `verify` + `e2e-tier-a` and no unresolved review threads are rebased if needed and merged. High-risk work (destructive SQL, auth/credentials, money or outbound messages, production env, deleting resources) still goes to `needs_human`. 2026-12-08 triage: merged #75 #79 #81 #82 #83 #84 #85; T-0030 and T-0063 done; T-0105 back to ready (PR #69, auth scope gap); T-0081 stays needs_human. #66 and #72 could not be closed (`gh` 403) and are listed in `docs/autopilot/pr-skip.json`.

## Previous change (2026-12-03)

Deploy reports read Coolify (`GET /api/v1/applications/{uuid}` and `/deployments/applications/{uuid}`) instead of Zeabur. The 06:30 harness key stays `portfolio_zeabur`; `zeabur_api` is rewritten to vault `coolify_api` or `COOLIFY_TOKEN`, and `COOLIFY_BASE_URL` must be set on the API. Only `orbita` → `orbita-api` (`wtbjxr5k24nsiw624qqa7vl2`) is mapped; other projects are skipped `not_configured`. `note_search` falls back to title+body keyword match when embeddings are missing, and `GET /v1/health` includes `embedding`. Vector quality still needs `EMBEDDING_PROVIDER=openai_compatible` plus `./scripts/embed-notes-backfill.sh`. Not deployed in this session.

## Previous change (2026-10-08)

`/v1/mcp` access log is one info line `mcp request` for every status: JSON-RPC method names, per-message result or error code (message truncated to 300), and `tools/list` tool count. GET SSE is not read. `ORBITA_MCP_ACCESS_LOG=0` turns it off (unset or `1` stays on). Response bodies are unchanged. Not deployed yet — after deploy, a ChatGPT `tools/list` should show `tool_count` or a JSON-RPC error code inside HTTP 200.

## Previous change (2026-10-08)

Stateless `POST /v1/mcp` drops `MCP-Protocol-Version: 2026-07-28` before the v1 transport (that header was HTTP 400 in ~5ms, so ChatGPT never listed tools). Other unknown protocol versions still 400. `server/discover` is still unimplemented.

## Earlier (2026-09-30)

Cron harness tick no longer wedges after one failed slot: `next_run_at` advances on every terminal cron outcome (`last_run_at` still means last success), and a repeat fingerprint warns `harness run skipped: already attempted for this slot; advanced next_run_at`. After deploy, `portfolio-git-collect` (`c46c8213-308b-4391-abfe-f00eb037d4b6`) runs at the next 06:00 UTC; a collector that is still failing logs `harness run failed`.

## Metadata

| Item | Value |
|------|--------|
| Branch | `cursor/orbita-add-mynote-charter-tier-1-portfolio-coverage-7827` |
| Commit | merge `origin/main` into mynote charter PR (keep mynote seed/registry; absorb WSL runner + admin insights from main) |
| Prod API | https://api.get-orbita.com — **`0.0.1-w36`** |
| Marketing site | https://get-orbita.com |
| Autopilot | Maker/Checker twice daily — see `docs/autopilot/` |

## Active focus

1. **Autopilot fuel** — E-02 notes export (T-0010…), E-03 harness status (T-0020), E-04 note_search (T-0030).
2. **Founder decision D-001** — personal notes seed approach (default: manual via Claude Desktop).
3. **L2 dogfood** — re-verify supply/poll after pause when ready.

## Do not

- Merge unrelated `cursor/*` PRs without `T-xxxx` in title (Checker filter enforces this).
- Invent personal-jacky note content in Maker without D-001 → B.

## Verify

```bash
curl -fsS https://api.get-orbita.com/v1/health
node scripts/autopilot/decide-next-action.mjs --lane maker
node scripts/autopilot/queue-status.mjs
```

## Key paths

| Topic | Path |
|-------|------|
| Autopilot | `docs/autopilot/` |
| Personal steward | `docs/personal-steward/` |
| Portfolio registry | `docs/personal-steward/portfolio-registry.json` |
| Orbita Chat | `apps/orbita-api/src/chat/`, `packages/lane-mcp/src/hub-tools.ts` |
| Lanes | `docs/DEVELOPMENT_LANES.md` |
