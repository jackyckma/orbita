#!/usr/bin/env bash
# Prod smoke for note_search (T-0063).
# PUT a short probe note, then search for its unique token.
# Exit 0 when the probe id is in the search hits (vector or keyword fallback).
# Never prints the API key or the full note body.
#
# Credentials (never echoed) — any ONE key name:
#   ORBITA_API_KEY | ORBITA_PERSONAL_API_KEY | PERSONAL_ORBITA_API_KEY
# Client id: ORBITA_CLIENT_ID or ORBITA_HUB_CLIENT_ID
# read from ./.env or ~/.orbita-personal.env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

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

: "${ORBITA_API_BASE:=${ORBITA_API_URL:-https://api.get-orbita.com}}"
API_KEY="${ORBITA_API_KEY:-${ORBITA_PERSONAL_API_KEY:-${PERSONAL_ORBITA_API_KEY:-}}}"
CLIENT_ID="${ORBITA_CLIENT_ID:-${ORBITA_HUB_CLIENT_ID:-}}"

if [[ -z "$CLIENT_ID" ]]; then
  echo "error: set ORBITA_CLIENT_ID or ORBITA_HUB_CLIENT_ID." >&2
  exit 1
fi

if [[ -z "$API_KEY" ]]; then
  echo "error: no Orbita API key found for client '${CLIENT_ID}'." >&2
  echo "  Looked for: ORBITA_API_KEY, ORBITA_PERSONAL_API_KEY, PERSONAL_ORBITA_API_KEY" >&2
  echo "  Searched:   ${ROOT}/.env, \$HOME/.orbita-personal.env, and the current environment" >&2
  exit 1
fi

NOTE_ID="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN="orbita-embed-probe-${NOTE_ID:0:8}"
BASE="${ORBITA_API_BASE%/}"

echo "client_id=${CLIENT_ID} api_base=${BASE} note_id=${NOTE_ID} (key not echoed)"

PUT_FILE="$(mktemp)"
trap 'rm -f "$PUT_FILE"' EXIT

HTTP_CODE="$(curl -4 -sS -o "$PUT_FILE" -w '%{http_code}' \
  -X PUT "${BASE}/v1/notes/${NOTE_ID}" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "x-orbita-client-id: ${CLIENT_ID}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  --data-binary @- <<EOF
{"title":"embed probe","body":"probe token ${TOKEN}","frontmatter":{"type":"probe"}}
EOF
)"

python3 - "$PUT_FILE" "$HTTP_CODE" <<'PY'
import json, sys
path, code = sys.argv[1], sys.argv[2]
raw = open(path, encoding="utf-8").read()
if code != "200":
    message = ""
    try:
        message = (json.loads(raw).get("error") or {}).get("message") or ""
    except Exception:
        message = ""
    print(f"error: PUT /v1/notes returned HTTP {code} {message[:200]}", file=sys.stderr)
    sys.exit(1)
body = json.loads(raw)
meta = body.get("embedding_meta") or {}
failure = meta.get("failure") or {}
reason = failure.get("reason") if isinstance(failure, dict) else None
print(f"embedding_indexed={str(meta.get('indexed')).lower()} failure_reason={reason or 'none'}")
PY

SEARCH_FILE="$(mktemp)"
trap 'rm -f "$PUT_FILE" "$SEARCH_FILE"' EXIT

SEARCH_CODE="$(curl -4 -sS -o "$SEARCH_FILE" -w '%{http_code}' \
  -G "${BASE}/v1/notes/search" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "x-orbita-client-id: ${CLIENT_ID}" \
  -H "Accept: application/json" \
  --data-urlencode "q=${TOKEN}")"

python3 - "$SEARCH_FILE" "$SEARCH_CODE" "$NOTE_ID" <<'PY'
import json, sys
path, code, note_id = sys.argv[1], sys.argv[2], sys.argv[3]
raw = open(path, encoding="utf-8").read()
if code != "200":
    print(f"error: GET /v1/notes/search returned HTTP {code}", file=sys.stderr)
    sys.exit(1)
body = json.loads(raw)
notes = body.get("notes") or []
ids = [n.get("id") for n in notes if isinstance(n, dict)]
retrieval = body.get("retrieval") or "unknown"
embedding = body.get("embedding") or {}
print(
    f"search_hits={len(ids)} retrieval={retrieval} embedding_status={embedding.get('status')} "
    f"embedding_reason={embedding.get('reason') or 'none'}"
)
if note_id not in ids:
    print("error: probe note was not in search results", file=sys.stderr)
    sys.exit(1)
print("ok: probe note found")
PY
