# Lane 10 — Admin console

Single-user admin UI and deployment settings.

## Provides

- `GET /admin` — static console
- `POST /v1/admin/session` — admin token → HttpOnly cookie
- `GET/DELETE /v1/admin/session`
- `GET /v1/admin/api-keys`, `POST`, `DELETE` (via lane-auth)
- `GET/POST /v1/admin/credentials` and `PUT/PATCH/DELETE /v1/admin/credentials/{client_id}/{name}` (via lane-credentials)
- `GET /v1/admin/settings`, `PUT /v1/admin/settings/http-domains`
- `GET /v1/admin/usage/keys` — per API key metering + RPM (W17 prep)
- `GET /v1/admin/sessions` — recent sessions (all clients)
- `GET /v1/admin/scheduler/jobs` — scheduler jobs (all clients)
- `GET /v1/admin/attention` — read-only founder summary (`insights[]` with `severity`, `sentence`, `hint`). Empty `insights` means nothing needs action. Same admin auth as the other observability routes. No secret values.

### Database backup/restore (E-28)

Planned admin routes `GET /v1/admin/db/export` and `POST /v1/admin/db/import` use the PostgreSQL 18 client binaries shipped in the API runtime image (`postgresql18-client` in the Dockerfile runner stage; prod `orbita-pg18`, local compose still uses pg16 — client major must be ≥ server). Implementation spawns `pg_dump` and `pg_restore` with `child_process.spawn` and an explicit argv array — never a shell (`exec` / `sh -c`). Child stdout is piped as binary (`Buffer` chunks); do not use `execFile` (utf8 corruption and `maxBuffer` truncation).

**Auth:** same gate as all other `/v1/admin/*` routes (`x-orbita-admin-token` or admin session cookie). Caller API keys and unauthenticated clients receive `401`/`403`. These routes are excluded from the public `GET /v1/openapi.json` document (admin prefix filter).

**Environment (import / safety):**

| Variable | Role |
| --- | --- |
| `ORBITA_ADMIN_IMPORT_MAX_BYTES` | Maximum uploaded archive size for `POST /v1/admin/db/import` (stream-enforced; reject with `413` when exceeded). |
| `ORBITA_BACKUP_DIR` | Fixed directory on the API host for automatic pre-restore snapshots and optional on-disk exports; no client-supplied paths (no traversal). |

#### `GET /v1/admin/db/export`

- **Response:** streamed HTTP body — PostgreSQL **custom format** (`pg_dump -Fc`), never buffered entirely in memory.
- **Default:** excludes table **data** (schema still included) for rows that hold vault ciphertext, API key hashes, OAuth secrets/tokens/codes, or admin device session tokens — see `PG_DUMP_SECRET_TABLE_DATA_EXCLUDES` in `packages/lane-admin/src/pg-dump.ts`.
- **Query `include_secrets=true`:** optional; requires header `x-orbita-export-passphrase` (min 8 characters). Response body is a passphrase-encrypted wrapper around the same `pg_dump -Fc` bytes (including excluded tables). Passphrase is **never** stored, logged, or written to trajectory/audit.

**Encrypted export file layout** (for restore / T-0132):

| Offset | Length | Content |
| --- | --- | --- |
| 0 | 9 | Magic ASCII `ORBEDUMP1` |
| 9 | 16 | Salt (`scrypt` input, random) |
| 25 | 12 | AES-256-GCM IV (nonce) |
| 37 | *n* | Ciphertext (encrypted pg_dump archive) |
| 37+*n* | 16 | AES-256-GCM authentication tag |

Key derivation: `scrypt(passphrase, salt, 32)` → AES-256-GCM key. Decrypt ciphertext with `createDecipheriv('aes-256-gcm', key, iv)`, `setAuthTag(tag)`, then `final()` — tampering fails at `final()`. Plaintext is a standard PostgreSQL custom-format archive for `pg_restore`.
- **DB password:** supplied to `pg_dump` via `PGPASSWORD` env only; `DATABASE_URL` must not appear in logs.
- **Errors:** `500` with a safe message if `pg_dump` fails; no stderr leakage of secrets.

#### `POST /v1/admin/db/import`

- **Request:** streamed upload of a custom-format archive (same format as export). Enforce `ORBITA_ADMIN_IMPORT_MAX_BYTES` on the upload stream.
- **Confirmation:** JSON body field `confirm` must equal `RESTORE <db-name>` where `<db-name>` is the logical database name from the active `DATABASE_URL` (e.g. `RESTORE orbita`). Missing or mismatched `confirm` → `400`.
- **Pre-restore snapshot:** before mutating data, run `pg_dump` to `ORBITA_BACKUP_DIR` and return the snapshot path/identifier in the response metadata.
- **Maintenance mode:** for the duration of restore, non-admin **write** routes under `/v1/*` return `503` (`Retry-After` optional). Admin routes and health remain available. Maintenance flag is **always** cleared in a `finally` block (including on failure).
- **Validation:** run `pg_restore --list` on the archive before restore; refuse with a clear `400` if invalid. Check migration/schema compatibility with `runMigrations` / `init.sql` expectations; refuse on mismatch.
- **Restore mechanics:** `pg_restore` into the **existing** database with `--clean --if-exists` scoped to Orbita-owned tables only — do not drop/recreate the database or touch extensions (e.g. pgvector).
- **After restore:** run `runMigrations` idempotently; respond with row counts per major table (no cell values).
- **Credentials:** if the archive did not include secrets (default export), the target instance’s existing credentials vault remains **unchanged**.
- **Audit:** append one `admin_audit` row (actor, timestamp, archive size, outcome). **No** secrets, passphrases, or dump paths with sensitive content.

`GET /v1/capabilities` does not enumerate individual admin paths today; discovery for these routes is **this file** plus the admin console (E-28 task 5).

## See also

- `docs/admin-ui-brainstorm.md`
