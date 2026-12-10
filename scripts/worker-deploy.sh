#!/usr/bin/env bash
# Deploy the RH Monitor Worker, attaching the Workers Custom Domain derived
# from RH_API_URL in the repo-root .env.
#
#   RH_API_URL=https://rh.example.com  -> wrangler deploy --domain rh.example.com
#   RH_API_URL=http://localhost:8787 or *.workers.dev -> plain deploy
#
# Behavior vars are always passed with --var so a deploy cannot silently
# revert them to the wrangler.toml defaults. Pass --dry-run to validate the
# bundle/bindings without deploying.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Fail on broken secrets/devices before deploying.
"$ROOT/scripts/build-devices-json.py" >/dev/null

if [ -f "$ROOT/.env" ]; then
  # shellcheck disable=SC1091
  set -a; . "$ROOT/.env"; set +a
fi

URL="${RH_API_URL:-}"
HOST=""
if [[ "$URL" =~ ^https://([^/:]+) ]]; then
  HOST="${BASH_REMATCH[1]}"
fi

VAR_ARGS=(
  --var "RH_RETENTION_DAYS:${RH_RETENTION_DAYS:-180}"
  --var "RH_ONLINE_WINDOW_SECONDS:${RH_ONLINE_WINDOW_SECONDS:-180}"
  --var "RH_CORS_ORIGINS:${RH_CORS_ORIGINS:-http://localhost:5173,http://127.0.0.1:5173}"
)

cd "$ROOT/worker"

if [ -z "$HOST" ] || [[ "$HOST" == *.workers.dev ]] \
    || [[ "$HOST" == localhost || "$HOST" == 127.0.0.1 ]]; then
  echo "worker-deploy: no custom domain in RH_API_URL ($URL) — plain deploy (workers.dev URL only)."
  exec npx wrangler deploy "${VAR_ARGS[@]}" "$@"
fi

echo "worker-deploy: deploying with custom domain $HOST"
exec npx wrangler deploy --domain "$HOST" "${VAR_ARGS[@]}" "$@"
