# Note search troubleshooting (`note_search` / `GET /v1/notes/search`)

## Symptom

`note_put` / `PUT /v1/notes/{id}` succeeds and `GET /v1/notes/{id}` returns the
note, but `note_search` / `GET /v1/notes/search?q=…` returns `{ "notes": [] }`.

## Root cause (code, fixed in T-0030)

`packages/lane-memory/src/embed.ts` previously called MiniMax through the OpenAI
SDK (`embeddings.create({ model, input })`). MiniMax `/embeddings` is **not**
OpenAI-compatible:

| | OpenAI-style (broken here) | MiniMax (required) |
|---|---|---|
| Body | `{ model, input }` | `{ model, texts: [...], type }` |
| `type` | n/a | `db` when indexing notes/memories; `query` when searching |
| Reply | `data[0].embedding` | `vectors[0]` (+ `base_resp`) |

Failures were swallowed (`catch { return null }`), so `upsertNote` still wrote
the row with `embedding IS NULL`. Search only considers rows with non-null
embeddings, so results were empty.

## Production finding (2026-12-03)

After #89–#91, prod `note_search` returns keyword results and reports
`embedding.reason: minimax_status`, `detail: status_code 1002: rate limit exceeded(RPM)`.
The error persists for a single request after a 90 s pause, so it is not a burst:
the MiniMax key in Coolify cannot use `/embeddings` (`embo-01`) at a usable rate.
No code fix — switch provider or raise the MiniMax limit. Candidate on OpenRouter
with native 1024 dimensions (matches existing vectors, no `EMBEDDING_SEND_DIMENSIONS`):
`baai/bge-m3` (multilingual) or `mistralai/mistral-embed-2312` (EU provider).
Then run `./scripts/embed-notes-backfill.sh`.

## When embeddings are missing

`searchNotes` no longer returns `{ "notes": [] }` just because the embed call failed or every stored embedding is null.

1. The embed client logs `embedding attempt failed` (reason code, provider, model, base-url **host** only — never the key or the text).
2. Search logs `note_search fell back to keyword search over title and body` and matches the query tokens against `title` and `body` (`ILIKE`, every token must hit).
3. The HTTP and MCP payloads add `retrieval` (`vector` or `keyword`) and `embedding.status` (`ok` or `unavailable`).
4. `GET /v1/health` adds `embedding`: `provider`, `configured`, `status` (`ok` | `unconfigured` | `degraded` | `unknown`), `model`, `base_url_host`, and a `reason` code. The process status stays `ok`.

The default provider is still MiniMax so an unset `EMBEDDING_PROVIDER` behaves as before. Coolify's current API env has `MINIMAX_API_KEY` but no `EMBEDDING_*` variables. MiniMax token-plan keys do not serve `embo-01`, so the startup self-test stays degraded and search uses the keyword fallback until the OpenAI-compatible vars below are set and notes are backfilled.

## Env to add on Coolify (orbita-api)

Prefer OpenRouter (OpenAI-compatible). The base URL and model are env, so a later EU provider is a config change.

```text
EMBEDDING_PROVIDER=openai_compatible
EMBEDDING_API_KEY=<OpenRouter key>
EMBEDDING_BASE_URL=https://openrouter.ai/api/v1
EMBEDDING_MODEL=<embedding model id>
EMBEDDING_DIMENSIONS=1024
EMBEDDING_SEND_DIMENSIONS=1
```

`EMBEDDING_DIMENSIONS` must stay `1024` (the `vector(1024)` column). Optional: `EMBEDDING_HTTP_REFERER`, `EMBEDDING_APP_TITLE`. Do not put the key in git or chat.

After the API restarts, `GET /v1/health` should show `embedding.status` `ok` (or `degraded` with a reason if the key/model is wrong). The log line is `embedding selftest ok dims=1024` when `ORBITA_EMBED_SELFTEST` is not `0`.

MiniMax (only if a key that actually includes embeddings is used): `EMBEDDING_PROVIDER=minimax` (the default), `MINIMAX_API_KEY`, optional `MINIMAX_BASE_URL`, `EMBEDDING_MODEL=embo-01`, `EMBEDDING_DIMENSIONS=1024`, optional `MINIMAX_GROUP_ID`.

## Backfill existing notes

Rows written while embed was failing have `embedding IS NULL`. Keyword search finds them; vector search does not until they are embedded. The command only updates NULL embeddings, in batches, and is safe to re-run:

```bash
./scripts/embed-notes-backfill.sh
```

On the API host that already has `DATABASE_URL` and the `EMBEDDING_*` vars:

```bash
node packages/lane-memory/dist/embed-backfill-cli.js
```

Optional `ORBITA_EMBED_BACKFILL_RPM` (default 3). It stops on a missing key, a dimension mismatch, or a rate limit instead of looping. Exit 0 when `remaining` is 0.

`ORBITA_EMBED_BACKFILL=1` is the separate background pass inside the API process. The command above does not need that flag.

Smoke: `./scripts/note-search-embed-diagnose.sh` (needs an Orbita API key in `.env` or `~/.orbita-personal.env`). It exits 0 when search returns the probe note, including via keyword fallback.

## Still empty after redeploy?

| Check | What it means |
|---|---|
| `retrieval: keyword` and `embedding.reason: missing_key` or `missing_model` | Provider env incomplete — search still returns keyword hits |
| Embed HTTP 4xx/5xx or `base_resp.status_code != 0` | Key / model / region issue — env-only; do not rotate secrets in chat |
| Vector length ≠ `EMBEDDING_DIMENSIONS` | Model dims ≠ `vector(1024)` — needs a coordinated migration + env change |
| `retrieval: vector` and the note is missing | The phrase is not close to any embedded note, or the row was not backfilled |
| Wrong `client_id` | Auth client scope; search never crosses clients |

## Scale (~100k notes)

Before **T-0151**, keyword fallback used unindexed `ILIKE '%token%'` on `title` and
`body` (every token must match). Vector search used an exact scan
`ORDER BY embedding <=> query` over all embedded rows for the client. That worked
for small libraries but was the performance ceiling at roughly **10k–100k** notes.

`apps/orbita-api/migrations/init.sql` now adds:

- `notes_embedding_hnsw_idx` — HNSW on `notes.embedding` with `vector_cosine_ops`
  (matches the `<=>` cosine distance used in search).
- `notes_title_trgm_gin_idx` / `notes_body_trgm_gin_idx` — `pg_trgm` GIN indexes so
  the same `ILIKE` patterns can use trigram indexes instead of full table scans.

Search **semantics are unchanged**; only the planner can use these indexes. After
deploy, run `pnpm db:migrate` (or fresh init) so existing Postgres picks up the DDL.
Re-run keyword and vector smoke searches; `EXPLAIN` on a representative query should
show index scans when statistics are warm.

## Code map

- Embed client: `packages/lane-memory/src/embed.ts`
- Env: `loadMemoryEnv` in `packages/lane-memory/src/config.ts`
- Index path: `upsertNote` → `embedText(..., { purpose: "db" })`
- Search path: `searchNotes` → `embedText(..., { purpose: "query" })`
- HTTP: `GET /v1/notes/search` in `packages/lane-memory/src/routes/notes.ts`
- MCP tool: `note_search` in `packages/lane-mcp/src/index.ts` (same `searchNotes` path as HTTP)
