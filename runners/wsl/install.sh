#!/usr/bin/env bash
# Install the WSL home runner units. Safe to run again.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="${HOME}/.local/lib/orbita-runner"
BIN_DIR="${HOME}/.local/bin"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
ENV_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/orbita-runner"
ENV_FILE="${ENV_DIR}/env"

mkdir -p \
  "$LIB" \
  "$BIN_DIR" \
  "$UNIT_DIR" \
  "$ENV_DIR" \
  "${HOME}/orbita-runner/work/mirrors" \
  "${HOME}/orbita-runner/work/trees"

install -m 0755 "$SRC/orbita-runner.sh" "$LIB/orbita-runner.sh"
install -m 0755 "$SRC/orbita-runner.mjs" "$LIB/orbita-runner.mjs"
install -m 0644 "$SRC/systemd/orbita-runner.service" "$UNIT_DIR/orbita-runner.service"
install -m 0644 "$SRC/systemd/orbita-runner.timer" "$UNIT_DIR/orbita-runner.timer"
install -m 0644 "$SRC/systemd/orbita-heartbeat.service" "$UNIT_DIR/orbita-heartbeat.service"
install -m 0644 "$SRC/systemd/orbita-heartbeat.timer" "$UNIT_DIR/orbita-heartbeat.timer"
ln -sfn "$LIB/orbita-runner.sh" "$BIN_DIR/orbita-runner"

if [[ ! -f "$ENV_FILE" ]]; then
  install -m 0600 "$SRC/env.example" "$ENV_FILE"
  echo "Created $ENV_FILE. Put the API key in it before the first tick."
else
  chmod 600 "$ENV_FILE"
  echo "Kept existing $ENV_FILE and set mode 600."
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemctl not found. Unit files are in $UNIT_DIR."
  echo "Enable systemd in WSL, then run this script again. See docs/personal-steward/wsl-home-runner.md."
  exit 1
fi

if ! systemctl --user daemon-reload; then
  echo "systemctl --user daemon-reload failed."
  echo "Enable systemd and linger, then run this script again. See docs/personal-steward/wsl-home-runner.md."
  exit 1
fi

key_ready=0
if grep -Eq '^ORBITA_API_KEY=.+' "$ENV_FILE"; then
  key_ready=1
fi

if [[ "$key_ready" -eq 1 ]]; then
  systemctl --user enable --now orbita-runner.timer orbita-heartbeat.timer
else
  systemctl --user enable orbita-runner.timer orbita-heartbeat.timer
  echo "ORBITA_API_KEY is empty. Timers are enabled and will start on the next boot or after you run:"
  echo "  systemctl --user start orbita-runner.timer orbita-heartbeat.timer"
fi

systemctl --user list-timers --no-pager || true
echo "Installed. Manual tick: $LIB/orbita-runner.sh"
echo "Guide: docs/personal-steward/wsl-home-runner.md"
