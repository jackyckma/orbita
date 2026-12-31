---
status: active
maintained_by: jacky
created: 2026-07-07
---

# Memory & note conventions (personal-jacky)

## Flat memory keys

| Key pattern | Content |
|-------------|---------|
| `projects/{slug}/summary` | 1–2 paragraph living summary (JSON or prose) |
| `projects/{slug}/status` | `{ "pace": "active|background|paused", "next": "…" }` |
| `inbox/unsorted` | Quick captures before steward organizes |
| `steward/last-sync` | ISO timestamp of last cross-tool ingest |
| `runner/wsl-home/heartbeat` | JSON `{ at, hostname, runner_version, codex_version, engines, last_result }`. `engines.codex` and `engines.antigravity` are a version string, or `null` if that CLI is not installed. `codex_version` stays for older readers (`unavailable` when Codex is missing). Daily chief-of-staff: `at` older than 45 minutes means the home PC is offline |

## Notes (markdown + frontmatter)

```yaml
---
project: vios          # slug from project-registry.md
type: report|instruction|decision|taxonomy|chapter|spec|field-note|meeting|registry
# Hub workflow types (report/instruction/decision/taxonomy): see portfolio-hub.md — each has purpose/scope in the taxonomy note.
# Knowledge types (chapter/spec/…): long-form PA0 content.
tags: [ui, research]   # optional freeform; promote into taxonomy before agents must rely on them
source: cursor|claude|chatgpt|manual|orbita-pull
updated: 2026-07-07
period_since: 2026-08-01   # required for type=report when known
period_until: 2026-08-07
---
```

**When to use notes vs memory:**

| Use | Store |
|-----|--------|
| Paragraphs, chapters, specs | `note_put` / `PUT /v1/notes/{id}` |
| Status, JSON state, pointers | `memory_put` / `PUT /v1/memories/{key}` |
| Relationships | `note_link` (`relates_to`, `depends_on`, `contradicts`, `see_also`) |

## Hub briefs — list/filter contract (`GET /v1/notes`)

Use this when a fresh Claude/Cursor session needs **deterministic** hub retrieval
(“reports for project X since date Y”) without re-reading lane-memory source.
Semantic search (`GET /v1/notes/search`) is unchanged and separate — do not use
it for date/project filters.

### Endpoint

`GET /v1/notes` on the authenticated client (`personal-jacky` for the steward).
Auth is the same Bearer + `x-orbita-client-id` pattern as other PA0 REST calls.
Results are scoped to that client only; ordered by `updated_at` descending with
`id` tiebreak (same order on REST and MCP `note_list`).

Default page size is **50**. With **no** optional list params, the response is
still `{ "notes": [...] }` only (legacy shape, at most 50 rows). When you pass
filters or pagination params, the response may include `next_cursor` when more
rows exist.

### Query params (exact names)

| Param | Semantics |
|-------|-----------|
| `project` | Match frontmatter `project` **exactly** (case-insensitive). Omit = no project constraint. |
| `type` | Match frontmatter `type` **exactly** (case-insensitive). Omit = no type constraint. |
| `kind` | Match frontmatter `kind` (case-insensitive). |
| `read_status` | Match frontmatter `read_status` (case-insensitive). |
| `status` | Match frontmatter `status` (case-insensitive). |
| `since` | ISO-8601 timestamp; filter on note `updated_at`, **inclusive** lower bound. Invalid/empty → ignored (no constraint). |
| `updated_since` | Same as `since` (MCP `note_list` name). |
| `until` | ISO-8601 timestamp; filter on note `updated_at`, **exclusive** upper bound. Invalid/empty → ignored. |
| `limit` | Page size, default 50, max 200. |
| `cursor` | Opaque token from a previous `next_cursor`. |
| `include_frontmatter` | `true` to return each note's `frontmatter` (not `body`). |

Omitted params mean no constraint. Unknown query keys are ignored (not errors).
Allow-listed frontmatter filters match **string** fields only — non-string or
missing fields fail the filter.

MCP tool **`note_list`** uses the same semantics (`updated_since` instead of
`since`). See `packages/lane-mcp/INTERFACE.md`.

### Frontmatter required to be findable

A note is returned by these filters only if its frontmatter carries the fields
you filter on. For hub workflow notes (see `portfolio-hub.md` **H0**):

| Field | Value |
|-------|--------|
| `project` | Stable **slug** (e.g. `powerhouse`, `orbita`, `ai-transformation`) — same slug space as the portfolio registry. |
| `type` | One of hub workflow types: **`report`** · **`instruction`** · **`decision`** · **`taxonomy`**. Knowledge types (`chapter` / `spec` / …) also filter if present, but hub briefs usually ask for `type=report`. |

Example frontmatter for a findable report:

```yaml
---
project: powerhouse
type: report
period_since: 2026-08-01
period_until: 2026-08-07
---
```

### Curl — “reports for project X since date Y”

```bash
source ~/.orbita-personal.env
AUTH=(-H "Authorization: Bearer $ORBITA_PERSONAL_API_KEY" \
      -H "x-orbita-client-id: personal-jacky")

# Reports for powerhouse updated on/after 2026-08-01 (inclusive)
curl -sS "${AUTH[@]}" \
  "$ORBITA_API_BASE/v1/notes?project=powerhouse&type=report&since=2026-08-01T00:00:00.000Z" \
  | jq .
```

Optional upper bound (exclusive): add `&until=2026-08-08T00:00:00.000Z`.
Response shape: `{ "notes": [{ "id", "title", "updated_at" }, ...] }` (legacy, no
args). With pagination: optional `next_cursor`, optional `frontmatter` per note
when `include_frontmatter=true`.

## MyNote read map (E-34)

MyNote reads **only** through Orbita tools and REST on the `personal-jacky` tenant.
There is no second document store and **no plan table** — plans live as notes or in
`project_list` / `project_get` charters.

| Need | Read path | Notes |
|------|-----------|-------|
| **Knowledge** | `note_list` with `type` and/or `kind` (e.g. `chapter`, `spec`, `field-note`, `meeting`, `registry`), plus optional `project`, `updated_since`, `until`, `limit` (max 200), `cursor`; full text via **`note_get`**. | Same filter fields as hub workflow types; paginate, do not list the whole vault. |
| **Plans** | No plan API. Filter **`note_list`** by `type` or `kind`, then **`note_get`**. Project charters: **`project_list`** / **`project_get`**. | Do not invent a plan table or object type. |
| **Reports** | **`note_list`** with **`type=report`** (and optional `project`, date bounds); **`note_get`** for body. Rolling brief: MCP **`portfolio_brief`** (`detail=compact` or `full`; platform rollup contract in `ai-platform-daily-report-and-mynote-window.md`). | Hub reports require `project` + `type=report` in frontmatter to be findable (see above). |
| **Tickets** | **`ticket_list`** (limit max 200, `cursor`) and **`ticket_get`** **only when** `ORBITA_TICKETS_ENABLED=1` on the API instance and the caller has **`tickets:read`**. | When the flag is off, MyNote must show tickets as **`unavailable`** — not an empty list implying no work. |
| **Search** | **`note_search`** / `GET /v1/notes/search?q=…`: required `query`; optional `project`, `type`, `since`, `until`, `limit` (default 20, max 50), `cursor` (`top_k` alias, max 20). Response includes `retrieval` (`vector` \| `keyword`) and optional `next_cursor`. | T-0148 contract; detail in `packages/lane-mcp/INTERFACE.md` → `note_search`. |
| **Links** | **`note_links`**: `direction` `out` (default) \| `in` \| `both`, `limit` (default 50, max 200), `cursor`; link rows have no `body`. **`note_neighbors`**: `depth` 1–5, `limit` (default 50, max 100); neighbors omit `body` unless `include_body=true`, then use **`note_get`** for text. | T-0149 contract; detail in `packages/lane-mcp/INTERFACE.md` → `note_links` / `note_neighbors`. |

Authoritative tool argument tables: `packages/lane-mcp/INTERFACE.md`. Design context:
`docs/personal-steward/ai-platform-daily-report-and-mynote-window.md` § C.

## Export notes (Obsidian-friendly Markdown)

`GET /v1/notes/export` returns JSON `{ "files": [{ "path", "body" }] }` for the authenticated `client_id`. Each file is Obsidian-ready Markdown (H1 title, body, outgoing `[[wikilinks]]` from note links). Auth is the same API-key pattern as other personal-steward REST calls — not OAuth.

```bash
source ~/.orbita-personal.env
AUTH=(-H "Authorization: Bearer $ORBITA_PERSONAL_API_KEY" \
      -H "x-orbita-client-id: personal-jacky")

curl -sS "${AUTH[@]}" "$ORBITA_API_BASE/v1/notes/export" | jq .
# optional: write each file under ./export/
# jq -r '.files[] | "\(.path)\t\(.body)"' …
```

## Idempotency

- Prefer **stable note ids** (uuid you keep in project README) for living docs
- Append-only logs: new note + link to previous version

## Privacy

`personal-jacky` is **your** tenant on your Orbita Postgres. Do not share API keys across people. Separate from `content-ai-transformation-org` editorial memory.
