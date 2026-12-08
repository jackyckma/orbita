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
# Run the cli from inside lane-portfolio. A root scripts/*.ts file cannot
# resolve @orbita/portfolio, because that dependency is not on the repo root.
pnpm --filter @orbita/api exec tsx ../../packages/lane-portfolio/src/seed-cli.ts
