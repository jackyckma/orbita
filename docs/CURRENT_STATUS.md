# Current status

**Last updated:** 2026-12-11

**Navigation:** `docs/DEVELOPMENT_LANES.md` · `docs/development-plan.md` · `docs/at-editorial-poll.md` · `docs/autopilot/`

## Summary

Orbita **W0–W36 shipped** on prod; API **`0.0.1-w36`** includes `GET /v1/notes/export` (Obsidian-friendly Markdown + wikilinks; Autopilot **E-02** ✅). **E-03** ✅ (`scripts/at1b-harness-status.sh` for AT supply/poll harness visibility). **D-001** ✅ (manual personal notes seed, option A). Harness hardening (**E-14** strands 1–3) merged; docs catch-up is **T-0075**.

**Focus:** Autopilot Maker/Checker (twice daily) on ConsultOS epics (**E-16** lane-tickets next in sequence); AT dogfood can resume when `/editorial` is back.

## Dogfood — AT1b

| Piece | Status |
|-------|--------|
| AT1a proof E2E | ✅ |
| Harness supply 07:00 UTC | ✅ confirm with `scripts/at1b-harness-status.sh` |
| Editorial poll | ✅ scripts + poll harness |
| Agent poll 18:00 UTC | ✅ confirm with harness status script |
| Human `/editorial` | ongoing when dogfood resumes |

## Infrastructure

| URL | Role |
|-----|------|
| https://api.get-orbita.com | Production API (`0.0.1-w36`), Coolify on netcup (`orbita-api`). Zeabur is retired. |
| https://api.get-orbita.com/v1/mcp | PA1 MCP (22 tools on this branch, `orbita_start_here`, project charters, `executor_list` / `executor_get`) + OAuth for Claude / Gemini / ChatGPT / Grok |
| https://api.get-orbita.com/chat | Orbita Chat (founder browser; admin session; not deployed until this lands on main) |
| https://get-orbita.com | Marketing + docs |

## Personal steward

| Piece | Status |
|-------|--------|
| PA0 `personal-jacky` | ✅ `~/.orbita-personal.env` + Cursor skill |
| PA1 MCP | ✅ 22 tools on this branch (`packages/lane-mcp`), call `orbita_start_here` first |
| Project charters | Postgres `project_charters` (drizzle `0001`); `project_list` / `project_get` / `project_update` |
| Portfolio repo reports | `jackyma-info` (`jackyckma/AutoOrbit`) and `agent-mind-en` (`jackyckma/agent_system_book`) are enabled in `portfolio-registry.json`. After this is on main, the 06:00 UTC git collect writes their repo reports; `portfolio_brief` then lists `jackyma-info` (tier 2). PR listing HTTP 403 degrades the report instead of failing it. Not deployed until merge. |
| Executor capability table | seed for `personal-jacky` in `packages/lane-portfolio`; `executor_update` is hub-only and writes before/after history. Not a production flag. |
| Orbita Chat `GET /chat` | phone browser, hub tools + `web_search`, monthly EUR cap. A turn that ends without text gets one tools-off closing call (12 tool steps). The page shows 「處理中…」 and live tool names over SSE. Not deployed until this merges. |
| Poe | removed (server bot + API); use Orbita Chat — see `docs/personal-steward/multi-ai-access.md#poe` |
| PA1.5 Claude Custom Connector | ✅ OAuth + DCR (user connected) |
| Notes export `GET /v1/notes/export` | ✅ w36 (see `memory-conventions.md`) |
| D-001 notes seed | ✅ manual / Claude Desktop (not Autopilot-invented) |
| MyNote charter | seed slug `mynote` (tier 1, autonomy high). Direction B: articles and knowledge live in Orbita; MyNote is the viewer and editor. `jackyckma/mynote` is enabled for the 06:00 UTC repo report. Not deployed until merge. |
| WSL home runner | planned executor `wsl-home-runner` (pull, code/docs). Guide: [`wsl-home-runner.md`](personal-steward/wsl-home-runner.md). Heartbeat `runner/wsl-home/heartbeat`; 45 minutes stale = offline. Engine `ORBITA_RUNNER_ENGINE=codex` (default) or `antigravity`; ticket `data.engine` overrides |

## E-17 — Agent principals

Lane: [`packages/lane-agent-principals`](../packages/lane-agent-principals/INTERFACE.md). Per-agent identity, scope vocabulary, and append-only audit. The code default stays off; production has principals **on** since 2026-12-08 and scopes in **enforce** since 2026-12-10T15:27Z ([D-006](autopilot/decisions.json) decided).

| Piece | Status |
|-------|--------|
| `ORBITA_AGENT_PRINCIPALS_ENABLED` | **on** on prod since 2026-12-08 ([D-006](autopilot/decisions.json) decided) |
| `ORBITA_AGENT_SCOPES_MODE` | **enforce** on prod since 2026-12-10T15:27Z (`off` \| `shadow` \| `enforce`; revert = `shadow` — [D-006](autopilot/decisions.json) option B enforce early) |
| T-0107 contracts + INTERFACE | ✅ |
| T-0109 API key suspension | ✅ |
| T-0114 monorepo build graph | ✅ |
| T-0108 optional DDL + repository | ✅ code; prod flag **on** since 2026-12-08 |
| OAuth grant stores consent API key id | ✅ `api_key_id` column; old tokens stay `"oauth"` |
| `POST/GET/PATCH /v1/admin/agent-principals` | ✅ mounted only when the principals flag is `1`; `GET /v1/admin/agent-audit` reads shadow rows |
| MCP `ORBITA_AGENT_SCOPES_MODE` | ✅ `off` (default) / `shadow` (allow + `would-deny`) / `enforce` (`scope_denied`). Unbound keys are not restricted |
| `untrusted_author` on external-agent reads | ✅ ticket get/list and note get/list/search when principals are on |

Activation checklist (flags, keys, Grok bots): [`grok-bot-pilot-activation.md`](personal-steward/grok-bot-pilot-activation.md).

## Autopilot

| Piece | Status |
|-------|--------|
| Cadence | Maker `0 7,19 * * *` UTC; Checker `0 8,20 * * *` UTC |
| Fuel | E-14 ConsultOS foundation (in progress); E-02/E-03 done — see `docs/autopilot/roadmap.json` |
| Checker PR filter | Title must include `T-xxxx` |

## Deferred (off radar)

W15 multi-user · W17 billing · AT webhooks Phase 2 · Orbita Loop 4 auto-improve · E-06 AT graph dogfood (until L2 green) · harness multi-replica leader lock (**T-0081**, blocked)
