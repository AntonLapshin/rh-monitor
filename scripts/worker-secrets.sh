#!/usr/bin/env bash
# Push RH_DEVICES and RH_READ_TOKEN from the repo-root .env to the Worker.
# Values go through stdin and are never echoed or written to a temp file.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Validate the whole device registry before touching Cloudflare.
"$ROOT/scripts/build-devices-json.py" >/dev/null

echo "pushing RH_DEVICES..."
"$ROOT/scripts/build-devices-json.py" |
  (cd "$ROOT/worker" && npx wrangler secret put RH_DEVICES)

echo "pushing RH_READ_TOKEN..."
"$ROOT/scripts/build-devices-json.py" --read-token |
  (cd "$ROOT/worker" && npx wrangler secret put RH_READ_TOKEN)

echo "worker secrets updated"
