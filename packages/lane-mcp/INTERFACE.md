# lane-mcp — hub tool surface

Hub and Streamable HTTP MCP tools share `executeHubTool` in `src/hub-tools.ts`.

## `note_list`

List notes for the authenticated `client_id`.

| Argument | Semantics |
|----------|-----------|
| `type`, `kind`, `project`, `read_status`, `status` | Frontmatter equality (case-insensitive string fields). Allow-list only. |
| `updated_since` | ISO-8601 inclusive lower bound on `updated_at` (same as REST `since`). |
| `until` | ISO-8601 exclusive upper bound on `updated_at` (same as REST `until`). Invalid values are ignored. |
| `limit` | Page size, default 50, max 200. |
| `cursor` | Opaque pagination token from a previous `next_cursor`. |
| `include_frontmatter` | When `true`, each note includes `frontmatter` (not `body`). |

Response: `{ "notes": [{ "id", "title", "updated_at", ... }] }`. When pagination or filter args are used and more rows exist, `next_cursor` is included. With **no** optional args, behaviour matches the legacy 50-item list (no `next_cursor` field).

Ordering: `updated_at` descending, `id` descending tiebreak.

REST mirror: `GET /v1/notes` with the same filters plus optional `since` / `until` / `updated_since`.

## `note_search`

Semantic / keyword search over note title and body for the authenticated `client_id`.

| Argument | Semantics |
|----------|-----------|
| `query` | **Required.** Natural-language or keyword query (same as REST `q`). |
| `project`, `type` | Frontmatter equality (case-insensitive), same fields as `note_list`. |
| `since` | ISO-8601 inclusive lower bound on `updated_at`. Invalid values are ignored. |
| `until` | ISO-8601 exclusive upper bound on `updated_at`. Invalid values are ignored. |
| `limit` | Page size, default **20**, max **50**. |
| `top_k` | Legacy alias for `limit`, max **20** when used without `limit`. |
| `cursor` | Opaque pagination token from a previous `next_cursor`. |

Response: `{ "notes": [...], "retrieval": "vector" \| "keyword", "embedding": { "status", ... }, "next_cursor"? }`. When more hits exist beyond this page, `next_cursor` is included. Embedding unavailable uses keyword search on title and body; `retrieval` and `embedding.status` reflect which path ran.

REST mirror: `GET /v1/notes/search?q=…` with the same optional query params (`limit`, `top_k`, `project`, `type`, `since`, `until`, `cursor`).

## `note_links`

List directed edges for a note (`id` required) for the authenticated `client_id`.

| Argument | Semantics |
|----------|-----------|
| `direction` | `out` (default), `in`, or `both`. Incoming edges appear only when `direction` is `in` or `both`. |
| `limit` | Page size, default **50**, max **200**. |
| `cursor` | Opaque pagination token from a previous `next_cursor`. |

Response: `{ "links": [{ "from_id", "to_id", "rel", "direction", "created_at" }] }` — no `body` on links. When more rows exist, `next_cursor` is included.

Ordering: `created_at` descending, `from_id` / `to_id` / `rel` tiebreak.

## `note_neighbors`

BFS graph neighbors from a root note (`id` required).

| Argument | Semantics |
|----------|-----------|
| `depth` | Hop depth **1–5** accepted at the tool; the memory service depth cap is unchanged (max **4**). |
| `include_incoming` | When `false`, traverse outgoing edges only (default follows service: include incoming). |
| `limit` | Max neighbors returned, default **50**, max **100**. |
| `include_body` | When `true`, each neighbor includes `body`; **omitted by default** (no `body` field). |

Response: `{ "neighbors": [{ "id", "title", "depth", "rel", "direction", "body"? }] }`.

## `portfolio_brief`

Rolls up the latest in-period hub reports into a compact founder brief. Report shape is defined in `docs/autopilot/report.schema.json`; section ids are unchanged — exactly six, in order: `intent_vs_actual`, `shipped`, `needs_founder`, `autopilot`, `risks`, `ask`.

Brief fields (emitted when downstream tasks wire producers; contract in schema 1.3+):

| Field | Semantics |
|-------|-----------|
| `needs_you` | At most **3** items needing founder action. Ranked by `effective_tier` ascending (lower tier first). Rows with tier **4** or **5** are excluded from this list. Each row may include optional `suggested_replies` (exactly **2** or **3** short strings) and optional `silent_default`; omit both rather than inventing placeholders. |
| `waiting_on_external` | Rows blocked on an external party. These rows **do not** consume a `needs_you` slot. Each row has `item`, `since` (ISO date-time), and `waiting_on` — one of: **`CI pending`**, **`review`**, **`deploy in progress`**, **`third-party reply`**. |

Per-report optional `sections[].items[]` fields `suggested_replies` and `silent_default` follow the same shape as above and feed into `needs_you` when producers attach them.

| Field | Semantics |
|-------|-----------|
| `platforms` | UTC-day rollup for preset platforms `claude`, `chatgpt`, `cursor`, `grok`, `antigravity` (same array in `detail=compact` and `detail=full`). Each row has `id`, `day` (UTC `YYYY-MM-DD` from `until`), `tasks`, `wakes`, `tokens`, `errors`, `quota`, and optional `what` (short titles/outcomes, capped). |
| `platforms_unattributed` | Single metric for work in the UTC day that did not belong on any platform row (same `{ value, kind, source }` shape as below). `kind` is `measured` when the count is known; omitted rows are not guessed onto a platform. |

**Platform metric object** (on each of `tasks`, `wakes`, `tokens`, `errors`, `quota`, and `platforms_unattributed`):

| Key | Semantics |
|-----|-----------|
| `kind` | One of **`measured`** (Orbita-stored, countable), **`estimated`** (fresh hub executor quota estimate per E-30), or **`unavailable`**. |
| `value` | A non-negative integer when `kind` is `measured` or `estimated`. When `kind` is **`unavailable`**, `value` is the string **`unavailable`** (never numeric `0`, never `null`). |
| `source` | Provenance label (e.g. `tickets`, `dispatch`, `executor:cursor-cloud-agents`, `usage_ledger`). |

Rules wired in `packages/lane-portfolio/src/platform-daily-report.ts`: **`tokens`** on every platform row is always `kind: unavailable` with `value: "unavailable"` — not copied from `usage_ledger` chat or `assist:*` rows. **Cursor Cloud Agents API** `GET /v1/agents/{id}/usage` returning all zeros for plan-included work is **unavailable**, not zero tokens. **Quota** uses the platform's executor row only when `quotaEstimateState` is fresh (`quota_left` or `short`); then `kind` is `estimated` and `value` is `quota_remaining` (including hub-written **0**). Missing or stale quota is `unavailable`. **Tasks** on ChatGPT/Grok are `unavailable` (not `0`) when tickets were not queried or the owner row is not in the seed; a successful query with zero matches is `measured` **0**.

## `dispatch_cursor_agent` / `dispatch_status`

`dispatch_cursor_agent` starts a Cursor Cloud Agent (`POST https://api.cursor.com/v1/agents`, `Authorization: Bearer` the vault secret `cursor_api`). Orbita picks the model, rejects unknown or paused repos, and writes a `type: dispatch` note. Over the UTC daily cap the tool returns `outcome: "daily_cap_reached"` and does not call Cursor. When the hub's fresh quota estimate for `cursor-cloud-agents` is 0 remaining, the tool returns `outcome: "quota_deferred"` instead of calling Cursor: optional `suggested_executor` names another active code/docs executor (on today's seed that is often `cursor-automations`); the daily cap and guardrail footer are unchanged. Hub writes estimates via `executor_update`, not this tool. `dispatch_status` is read-only: one agent id returns run status and a PR link; no arguments lists today's audit notes. Secrets are never returned. See `docs/personal-steward/dispatch-cursor-agent.md`.

## `executor_list` / `executor_get` / `executor_update`

`executor_list` and `executor_get` merge the `personal-jacky` git seed (`packages/lane-portfolio/data/executor-registry.personal-jacky.json`) with stored hub rows; stored wins per `id`.

Optional quota estimate fields on each executor record:

| Field | Semantics |
|-------|-----------|
| `quota_remaining` | Non-negative integer estimate of uses left (not a provider API balance). |
| `quota_resets_at` | ISO-8601 date-time **with timezone** when quota is expected to reset. |
| `quota_estimated_at` | ISO-8601 date-time **with timezone** when the hub last wrote the estimate. |

All three are optional and **omitted** when unknown (not `null`, not `0` by default). A missing field must not be treated as zero remaining.

The **only writer** is hub `executor_update` (Orbita Chat, `allowExecutorUpdate`, revision actor `"hub"`). Streamable HTTP MCP exposes `executor_list` and `executor_get` only; **`executor_update` is not registered on MCP.**

Values are **hub estimates**, not live readings from Cursor, OpenAI, xAI, or Google usage APIs.

`executor_update` patch objects may set `quota_remaining`, `quota_resets_at`, and `quota_estimated_at`; `null` clears a field (absent on the next record). Other patch rules are unchanged (`id` cannot change).