# lane-mcp — hub tool surface

Hub and Streamable HTTP MCP tools share `executeHubTool` in `src/hub-tools.ts`.

## `note_list`

List notes for the authenticated `client_id`.

| Argument | Semantics |
|----------|-----------|
| `type`, `kind`, `project`, `read_status`, `status` | Frontmatter equality (case-insensitive string fields). Allow-list only. |
| `updated_since` | ISO-8601 inclusive lower bound on `updated_at` (same as REST `since`). |
| `limit` | Page size, default 50, max 200. |
| `cursor` | Opaque pagination token from a previous `next_cursor`. |
| `include_frontmatter` | When `true`, each note includes `frontmatter` (not `body`). |

Response: `{ "notes": [{ "id", "title", "updated_at", ... }] }`. When pagination or filter args are used and more rows exist, `next_cursor` is included. With **no** optional args, behaviour matches the legacy 50-item list (no `next_cursor` field).

Ordering: `updated_at` descending, `id` descending tiebreak.

REST mirror: `GET /v1/notes` with the same filters plus optional `since` / `until` / `updated_since`.

## `dispatch_cursor_agent` / `dispatch_status`

`dispatch_cursor_agent` starts a Cursor Cloud Agent (`POST https://api.cursor.com/v1/agents`, `Authorization: Bearer` the vault secret `cursor_api`). Orbita picks the model, rejects unknown or paused repos, and writes a `type: dispatch` note. Over the UTC daily cap the tool returns `outcome: "daily_cap_reached"` and does not call Cursor. `dispatch_status` is read-only: one agent id returns run status and a PR link; no arguments lists today's audit notes. Secrets are never returned. See `docs/personal-steward/dispatch-cursor-agent.md`.