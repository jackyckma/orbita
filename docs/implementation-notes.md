# Implementation notes

**Maintained by:** ai-agents

## Poe server bot (`POST /v1/poe`)

- Flag `ORBITA_POE_BOT_ENABLED=1` mounts the handler. Otherwise the URL is 404 and does not enter admin, API-key, or OAuth auth.
- Every request needs `Authorization: Bearer` matching `ORBITA_POE_ACCESS_KEY` (SHA-256 then `timingSafeEqual`). A missing key rejects everyone. The key in the JSON body is ignored.
- `ORBITA_POE_ALLOWED_USER_IDS` is a comma-separated allow-list. Missing or empty refuses every user with a Traditional Chinese reply and logs `poe user refused` / `poe_user_id`. Nothing is executed.
- The model is a Poe-hosted bot (`ORBITA_POE_MODEL_BOT`, default `Claude-Sonnet-5.5`), declared in `server_bot_dependencies` and called at `https://api.poe.com/bot/{handle}` with the same access key. Points are charged on Poe, not on Orbita's Anthropic or MiniMax keys. This path does not use the chat monthly EUR cap.
- Tools are the hub specs in `HUB_CHAT_TOOL_SPECS` (not copied), minus `trigger_automation` and `executor_update`. The bot runs at most 8 tool rounds, then one call with no tools. Tool-call messages are stored on the Poe reply as a `data` metadata event. Notes with frontmatter project `life/family` or type `health` / `finance` are withheld. Memories have no sensitivity tag yet.
- defer: `ticket_*` stay on the MCP server because they need an API-key actor. upgrade: pass that registry in when tickets are enabled and Poe has a hub founder key.
- `settings` returns a Traditional Chinese introduction. `report_feedback`, `report_reaction`, and `report_error` return `{}`.

## E-17 tier 1 — OAuth key identity, principals, scopes

- Consent stores the presented API key id on the authorization code and refresh token (`api_key_id`, nullable). The access token carries `api_key_id` only when that value is present. Missing claim keeps the `"oauth"` placeholder, including refreshes of older rows.
- A bound key that is suspended, revoked, expired, or missing rejects the OAuth token. `orbita_whoami` uses the key row's prefix and label.
- Admin principal routes and note/ticket `untrusted_author` run only when `ORBITA_AGENT_PRINCIPALS_ENABLED=1`. Scope checks run only when that flag is on and `ORBITA_AGENT_SCOPES_MODE` is `shadow` or `enforce`.
- Unbound keys are not scope-checked (no synthetic `legacy-full` row). Shadow appends `agent_audit` `would-deny` and still calls the tool. Enforce returns a tool error starting with `scope_denied`. Non-active principals are denied except `orbita_whoami` and `orbita_start_here`.
- Note authorship is `notes.author_api_key_id`, written in the same INSERT or UPDATE as the note body, and only while principals are enabled. Reads add `untrusted_author: true` when that id belongs to `kind=external-agent`.
- A bound principal's `mandate_ids` replace `ORBITA_TICKETS_KEY_MANDATES` for that key on MCP and REST. Unbound keys keep the env map.
- `tickets:write:<function>` for transitions uses the stored ticket's function. A research-only principal cannot progress a dev ticket.

## W7 — Scheduler cron + webhook

- Cron parsing uses `cron-parser` (structured expressions only; no natural-language scheduling).
- Jobs accept **exactly one** of `every_seconds` or `cron`.
- `next_run_at` is stored for cron jobs and recomputed after each run.
- Webhook delivery POSTs JSON to caller-supplied `webhook_url` only (never inferred). Failures are logged, not thrown from the tick loop.

## W7 — Rate limiting

- Fixed-window per-minute limiter backed by Postgres `rate_limit_counters` (multi-replica safe).
- Effective limit: `api_keys.rate_limit_per_minute` if set, else env `RATE_LIMIT_PER_MINUTE` (default 120).
- HTTP 429 with `rate_limited` code and `Retry-After` header when exceeded.
- **W17 prep:** optional daily quotas via `ORBITA_QUOTA_SESSIONS_PER_DAY` / `ORBITA_QUOTA_MESSAGES_PER_DAY` (0 = unlimited). Enforced per `client_id` on `POST /sessions` and `POST .../messages`; HTTP 429 with `quota_exceeded`.
- Token-bucket / sliding-window deferred.

## W9 — Tools & skills

- Seven tools in `@orbita/tools`; HTTP tools enforce HTTPS + optional `ORBITA_HTTP_ALLOWED_DOMAINS`.
- Trajectory emits `tool_call_start` / `tool_call_complete` per invocation (args redacted).
- Profiles: `default`, `research`, `coding` with skill markdown in `profiles/skills/`.
- Anthropic failover runs the same tool loop as MiniMax when `allowed_tools` is non-empty.

## Project charters (Phase 1)

- Postgres `project_charters` and append-only `project_charter_events`, scoped by `client_id`. The JSON registry remains the collector list.
- `project_update` is hub-tenant only. A change is logged with `updated_by` and `reason`. The seed inserts missing personal-jacky rows and does not clobber later edits.
- `effective_tier` uses `temp_boost` while `until` (UTC date, inclusive) is today or later. Briefs carry tier, autonomy, boost, effective tier, and charter status so needs-you can be ranked (max 3; tier 4–5 batched weekly).
- Money, external/legal, irreversible, credentials, and sensitive personal data leaving Orbita stay stop-for-founder rules in the tool `allocation` payload. This slice does not add a second enforcement engine.

## Orbita Chat (`GET /chat`)

- Founder browser UI on the API, gated by the existing admin session cookie (same token as `/admin`). No token in the URL.
- Conversations are `sessions` rows with profile id `orbita-chat` for the hub client. Delete ends the session (existing `deleteSession`).
- Tool calls go through `executeHubTool` in `@orbita/mcp` (the MCP handlers call it too), plus registry `web_search`.
- Chat primary provider is Anthropic (`ORBITA_CHAT_PROVIDER=minimax` swaps). Failover stays in `execution_meta`.
- Each turn stores `execution_meta.usage` (token and EUR estimates) and logs `chat turn usage`. Token totals sum every model call in the tool loop (`billed_input_tokens` / `billed_output_tokens`), preferring provider-reported usage. `ORBITA_CHAT_MONTHLY_BUDGET_EUR` (default 20) refuses a turn before the model call. Rates are a static card until E-21.
- Monthly spend is `SUM(eur)` from append-only `usage_ledger` (`source = chat`), not from messages. Compression can delete messages without moving the cap. The table is the seed of the E-21 usage ledger.
- `hub/start-here` is copied into the system prompt when the conversation is created. Default reply language is Traditional Chinese.
- `portfolio_brief` defaults to `detail=compact` (latest in-period report per edge, sections trimmed to 600 characters, staleness, sha-chain summary). `detail=full` is the previous full brief and is for drilling into one project. The chat system prompt says so even when stored `hub/start-here` does not.

## W10 — Trajectory replay & ops

- Replay: `buildTrajectoryReplay`, `GET .../trajectory/replay`
- Eval: `evaluateTrajectory`, `scripts/eval-session.sh`
- Ops: `docs/ops-multi-replica.md` (scheduler duplicate tick on N replicas)
