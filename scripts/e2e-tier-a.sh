#!/usr/bin/env bash
# Tier A E2E: Docker Postgres + API with ORBITA_E2E_MOCK=1 (no live LLM).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export DATABASE_URL="${DATABASE_URL:-postgresql://orbita:orbita@localhost:5432/orbita}"
export ORBITA_ADMIN_TOKEN="${ORBITA_ADMIN_TOKEN:-e2e-admin-token}"
export ORBITA_SECRETS_KEY="${ORBITA_SECRETS_KEY:-e2e0123456789012345678901234567}"
export ORBITA_E2E_MOCK=1
unset ORBITA_TICKETS_ENABLED
export HOST=127.0.0.1
export PORT="${PORT:-3099}"
export E2E_API_URL="http://${HOST}:${PORT}"
export E2E_TIER_A=1

API_PID=""

free_port() {
  if command -v fuser >/dev/null 2>&1; then
    fuser -k "${PORT}/tcp" >/dev/null 2>&1 || true
    sleep 1
  fi
}

cleanup() {
  if [[ -n "$API_PID" ]] && kill -0 "$API_PID" 2>/dev/null; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

echo "==> starting postgres (docker compose)"
docker compose up -d postgres

echo "==> waiting for postgres"
for _ in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U orbita -d orbita >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "==> building packages"
pnpm build

echo "==> starting API (mock LLM) on :$PORT"
free_port
node apps/orbita-api/dist/index.js &
API_PID=$!

ready=0
for _ in $(seq 1 60); do
  if curl -sf "$E2E_API_URL/v1/health" >/dev/null; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != "1" ]]; then
  echo "API failed to become ready on $E2E_API_URL"
  exit 1
fi

echo "==> running tier A HTTP tests"
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier-a-api.test.ts tests/e2e/oauth-bound-key.test.ts

echo "==> tickets migration golden + optional DDL (ORBITA_TICKETS_ENABLED=1, apply twice)"
export ORBITA_TICKETS_ENABLED=1
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tickets-migration.test.ts
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tickets-pg-repository.test.ts
unset ORBITA_TICKETS_ENABLED

echo "==> agent principals migration + pg repo (ORBITA_AGENT_PRINCIPALS_ENABLED=1, apply twice)"
export ORBITA_AGENT_PRINCIPALS_ENABLED=1
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/agent-principals-migration.test.ts
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/agent-principals-pg-repository.test.ts
unset ORBITA_AGENT_PRINCIPALS_ENABLED

echo "==> executor registry round-trip (init.sql twice + hub history)"
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/executor-registry.test.ts

echo "==> agent principals admin + shadow scopes (flags on for this API only)"
if [[ -n "${API_PID}" ]] && kill -0 "${API_PID}" 2>/dev/null; then
  kill "${API_PID}" 2>/dev/null || true
  wait "${API_PID}" 2>/dev/null || true
fi
API_PID=""
export ORBITA_AGENT_PRINCIPALS_ENABLED=1
export ORBITA_AGENT_SCOPES_MODE=shadow
free_port
node apps/orbita-api/dist/index.js &
API_PID=$!
ready=0
for _ in $(seq 1 60); do
  if curl -sf "$E2E_API_URL/v1/health" >/dev/null; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != "1" ]]; then
  echo "API failed to become ready with agent principals enabled"
  exit 1
fi
export E2E_PRINCIPALS=1
pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/agent-principals-http.test.ts
unset E2E_PRINCIPALS
unset ORBITA_AGENT_PRINCIPALS_ENABLED
unset ORBITA_AGENT_SCOPES_MODE

echo "==> tickets bot-loop smoke (REST executor day)"
# The tier-A API is still bound to $PORT. The smoke script defaults to 3100
# only when PORT is unset; pass 3100 so it does not attach to the flag-off API.
PORT=3100 bash scripts/tickets-bot-loop-smoke.sh

echo "==> tier A E2E OK"
