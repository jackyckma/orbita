# Multi-replica operations

Orbita is designed for **stateless API replicas** with **Postgres as the single source of truth**. No in-process session state.

## Safe across replicas

| Component | Mechanism |
|-----------|-----------|
| Sessions / messages | Postgres rows |
| Memory / embeddings | Postgres + pgvector |
| Credentials vault | Postgres ciphertext; `ORBITA_SECRETS_KEY` must be identical on all replicas |
| Trajectory | Postgres append-only events |
| Rate limiting | Postgres `rate_limit_counters` (fixed window per key) |
| API key auth | Postgres lookup |

## Caveats

### Scheduler tick

Each replica runs `startSchedulerTick` (5s poll). **Multiple replicas can fire the same job** unless you run a single API replica or add an external leader lock (not in v1).

**Recommendation for production:** one scheduler-active replica, or accept duplicate ticks and make webhook consumers idempotent.

### Harness tick

Each replica runs `startHarnessTick` (5s poll) and evaluates cron harnesses independently. **Duplicate cron harness runs are possible** with multiple API replicas (same class of problem as the scheduler tick).

T-0073 briefly added a Postgres **advisory** leader lock around harness cron processing; it was **reverted** (session-level lock on the shared pool could skip ticks indefinitely). As of today there is **no** active advisory lock in `packages/lane-harness/src/tick.ts`. Multi-replica leader election is planned again in **T-0081** (dedicated reserved connection + in-process `isLeader`).

Until then: prefer **one API replica** for harness-heavy workloads, or accept duplicate runs and rely on harness idempotency (cron fingerprint, stale-`started` retry — see `@orbita/harness` `INTERFACE.md`).

### Migrations

`runMigrations` runs on every API startup. Migrations are idempotent (`IF NOT EXISTS`). Safe on parallel deploys; brief lock contention possible.

### Rate limit windows

Fixed-window counters are replica-safe but not a token bucket. Bursts at window boundaries can exceed nominal RPM slightly.

## Coolify / PaaS checklist

1. Set identical env on all replicas: `DATABASE_URL`, `ORBITA_SECRETS_KEY`, `ORBITA_ADMIN_TOKEN`, LLM keys.
2. Postgres is `orbita-pg18` on the same Coolify host; pgvector must stay enabled.
3. Health: `GET /v1/health` for load balancer probes.
4. Prefer **one replica** until scheduler leader election exists, or document idempotent webhook handlers.
5. Git deploy from `main`; verify version in health after rollout.

## Local Docker

`docker compose up` runs single API + Postgres — no replica concerns.

## Observability

- Trajectory (caller): `GET /v1/sessions/{id}/trajectory` and `/trajectory/replay`
- Admin usage: `GET /v1/admin/usage/summary` (sessions, messages, tool calls, token estimates, scheduler)
- Admin sessions: `GET /v1/admin/sessions`, `GET /v1/admin/sessions/{id}/trajectory/replay`
- Admin UI: `/admin` → Usage + Recent sessions panels
- Prod smoke: `scripts/smoke-prod.sh`
- Session eval: `scripts/eval-session.sh`
