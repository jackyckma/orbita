#!/usr/bin/env bash
# Idempotent batched backfill: embed notes whose embedding column is NULL.
# Safe to re-run. Does not print secrets.
#
# Requires DATABASE_URL and the embedding provider env (see docs/note-search-troubleshooting.md).
# Optional: ORBITA_EMBED_BACKFILL_RPM (default 3).
#
# Usage (from repo root, after the API image or a local build):
#   ./scripts/embed-notes-backfill.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
elif [[ -f "$HOME/.orbita-personal.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$HOME/.orbita-personal.env"
  set +a
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "error: DATABASE_URL is required (Coolify env or .env). Not echoed." >&2
  exit 1
fi

if [[ ! -f packages/lane-memory/dist/embed-backfill-cli.js ]]; then
  pnpm --filter @orbita/memory build
fi

node packages/lane-memory/dist/embed-backfill-cli.js
