#!/usr/bin/env bash
# One pull tick, or heartbeat only with --heartbeat-only.
# Reads ~/.config/orbita-runner/env and does not print ORBITA_API_KEY.
set -euo pipefail

# Resolve symlinks so ~/.local/bin/orbita-runner finds the mjs next to the real script.
SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  LINK_DIR="$(cd "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  if [[ "$SOURCE" != /* ]]; then
    SOURCE="${LINK_DIR}/${SOURCE}"
  fi
done
DIR="$(cd "$(dirname "$SOURCE")" && pwd)"
ENV_FILE="${ORBITA_RUNNER_ENV:-${XDG_CONFIG_HOME:-$HOME/.config}/orbita-runner/env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "orbita-runner: missing $ENV_FILE" >&2
  exit 1
fi

mode="$(stat -c %a "$ENV_FILE")"
if [[ "$mode" != "600" ]]; then
  echo "orbita-runner: $ENV_FILE is mode $mode; run chmod 600 on it" >&2
  exit 1
fi

# Pin the system Node 22 (/usr/bin/node) so an nvm default in the user's shell cannot change it.
NODE_BIN="${ORBITA_RUNNER_NODE:-/usr/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node || true)"
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "orbita-runner: node is not installed (need Node.js 22)" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

if [[ -z "${ORBITA_API_KEY:-}" || -z "${ORBITA_CLIENT_ID:-}" ]]; then
  echo "orbita-runner: set ORBITA_API_KEY and ORBITA_CLIENT_ID in $ENV_FILE" >&2
  exit 1
fi

exec "$NODE_BIN" "$DIR/orbita-runner.mjs" "$@"
