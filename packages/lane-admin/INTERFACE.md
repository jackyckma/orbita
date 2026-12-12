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

Planned admin routes `GET /v1/admin/db/export` and `POST /v1/admin/db/import` use the PostgreSQL 18 client binaries shipped in the API runtime image (`postgresql18-client` in the Dockerfile runner stage; prod `orbita-pg18`, local compose still uses pg16 — client major must be ≥ server). Implementation spawns `pg_dump` and `pg_restore` with `child_process.execFile` and an explicit argv array — never a shell (`exec` / `sh -c`).

## See also

- `docs/admin-ui-brainstorm.md`
