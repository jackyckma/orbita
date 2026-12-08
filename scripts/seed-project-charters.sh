#!/usr/bin/env bash
# Idempotent personal-jacky project charter seed.
# Inserts missing rows. Does not overwrite charters changed after the seed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi
cd "$ROOT"
pnpm --filter @orbita/portfolio build
pnpm --filter @orbita/api exec tsx ../../scripts/seed-project-charters.ts
