#!/usr/bin/env bash
# Smoke test: health, ingest, devices, history. Prints HTTP codes only.
#
#   ./scripts/smoke.sh
#   RH_API_URL=http://localhost:8787 ./scripts/smoke.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# An explicit RH_API_URL on the command line wins over the value in .env.
OVERRIDE_URL="${RH_API_URL:-}"
if [ -f "$ROOT/.env" ]; then
  # shellcheck disable=SC1091
  set -a; . "$ROOT/.env"; set +a
fi

URL="${OVERRIDE_URL:-${RH_API_URL:-http://localhost:8787}}"
URL="${URL%/}"
FIRST="${RH_DEVICE_IDS%%,*}"
FIRST="$(echo "$FIRST" | tr -d '[:space:]')"
ID_UPPER="${FIRST^^}"
ID_UPPER="${ID_UPPER//-/_}"
TOKEN_VAR="RH_TOKEN_${ID_UPPER}"
DEVICE_TOKEN="${!TOKEN_VAR:-}"
READ_TOKEN="${RH_READ_TOKEN:-}"

if [ -z "$DEVICE_TOKEN" ] || [ -z "$READ_TOKEN" ]; then
  echo "smoke: RH_DEVICE_IDS / RH_TOKEN_* / RH_READ_TOKEN missing from .env" >&2
  exit 1
fi

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
body="$tmp.body"

code() { curl -sS -o "$body" -w '%{http_code}' "$@"; }

health="$(code "$URL/health")"
now="$(date +%s)"
ingest="$(code -X POST "$URL/api/v1/readings" \
  -H "Authorization: Bearer $DEVICE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"reading_id\":\"smoke-$now\",\"temperature_c\":21.4,\"humidity\":46.2,\"sensor\":\"DHT11\",\"interval_s\":60}")"
devices="$(code "$URL/api/v1/devices" -H "Authorization: Bearer $READ_TOKEN")"
history="$(code "$URL/api/v1/readings?device_id=$FIRST&from=$((now - 3600))&to=$((now + 60))&bucket=auto" \
  -H "Authorization: Bearer $READ_TOKEN")"

echo "health=$health ingest=$ingest devices=$devices history=$history ($URL)"
for c in "$health" "$ingest" "$devices" "$history"; do
  case "$c" in
    2*) ;;
    *)
      echo "smoke: non-2xx response; last body:" >&2
      cat "$body" >&2
      echo >&2
      exit 1
      ;;
  esac
done
