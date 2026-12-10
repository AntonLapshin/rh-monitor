# RH Monitor Worker

Cloudflare Worker front door plus one SQLite-backed `RhMonitor` Durable Object instance
named `monitor`. The DO is the source of truth for devices and readings.

```
device ── POST /api/v1/readings ──► Worker (Bearer auth, routing)
                                        │
                                        ▼
                                  RhMonitor ("monitor")
                                  ctx.storage.sql
                                        ▲
web ── GET /api/v1/devices, /readings ──┘
```

The Worker validates configuration, maps credentials to a role, strips client-supplied
internal headers, and forwards to the DO. It does not cache responses.

## Local development

```bash
cd ..
make dev-vars        # .env -> worker/.dev.vars
make worker-dev      # http://localhost:8787
```

`wrangler dev` uses local Miniflare storage under `worker/.wrangler/`. Auth values and
the local behavior values (`RH_RETENTION_DAYS`, `RH_ONLINE_WINDOW_SECONDS`,
`RH_CORS_ORIGINS`) come from the generated `worker/.dev.vars`; `wrangler.toml` holds the
production defaults. To reset local history, stop the dev server and remove
`worker/.wrangler/`.

The repository-root `.env` is the single source of truth. Do not edit `.dev.vars` by
hand; change `.env` and re-run `make dev-vars`.

## Tests

```bash
npm test               # unit tests: node:sqlite + fake DO storage
npm run test:workers   # real workerd + SQLite via @cloudflare/vitest-plugin
```

- Unit tests run the same SQL statements against Node's built-in `node:sqlite`.
- Integration tests use `test-config/wrangler.test.toml` with fake, ≥32-character tokens
  and no route. Never deploy with that config.
- From the repo root, `make worker-test` runs both.

## API

Base URL: `https://rh.example.com` (or `http://localhost:8787` locally).
All `/api/v1/*` endpoints except preflight require `Authorization: Bearer <token>`.

Errors use:

```json
{ "error": "validation_error", "detail": "temperature_c: must be between -50 and 80" }
```

| Error | Status |
|---|---|
| Missing/invalid token | `401 invalid_token` |
| Valid token, wrong role | `403 forbidden` |
| Wrong method for path | `405 method_not_allowed` + `Allow` |
| Unknown path | `404 not_found` |
| Bad JSON/parameters | `400 validation_error` |
| Body > 4096 bytes | `413 payload_too_large` |
| >120 new readings/minute/device | `429 rate_limited` + `Retry-After: 60` |
| Invalid Worker secrets/vars | `500 config_error` |

### `GET /health` (public)

```json
{ "status": "ok", "version": "1.0.0" }
```

Returns `500 config_error` if `RH_DEVICES` or `RH_READ_TOKEN` is missing/invalid, so a
misconfigured deployment fails visibly. `/api/v1/health` is an alias.

### `POST /api/v1/readings` (device token)

```json
{
  "reading_id": "garage-7f3a19c2-42",
  "temperature_c": 21.4,
  "humidity": 46.2,
  "sensor": "DHT11",
  "interval_s": 60,
  "rssi": -63,
  "fw": "1.0.0"
}
```

- `reading_id`: 1–64 printable ASCII characters, no whitespace. Required.
- `temperature_c`: finite, −50…80. Required.
- `humidity`: finite, 0…100. Required.
- `sensor`: optional string, 1–32 chars.
- `interval_s`: optional integer, 10…3600 (default 60). Also updates the device's
  expected interval for presence detection.
- `rssi`: optional integer, −127…0.
- `fw`: optional string, 1–16 chars.

Response `201` (or `200` for a duplicate):

```json
{
  "ok": true,
  "device_id": "garage",
  "reading_id": "garage-7f3a19c2-42",
  "ts": 1765372800,
  "temperature_c": 21.4,
  "temperature_f": 70.52,
  "humidity": 46.2,
  "duplicate": false
}
```

`ts` is the server receive time in Unix seconds. `(device_id, reading_id)` is unique;
a replay returns the original row with `"duplicate": true` and does not consume
rate-limit budget.

### `GET /api/v1/devices` (read token)

```json
{
  "devices": [
    {
      "id": "garage",
      "name": "Garage",
      "online": true,
      "last_seen": 1765372800,
      "last_seen_s": 4,
      "expected_interval_s": 60,
      "latest": {
        "ts": 1765372800,
        "temperature_c": 21.4,
        "temperature_f": 70.52,
        "humidity": 46.2,
        "sensor": "DHT11",
        "rssi": -63,
        "fw": "1.0.0"
      },
      "readings_24h": 720
    }
  ],
  "server_time": 1765372804
}
```

A device is online when the last reading is within
`max(3 * expected_interval_s, RH_ONLINE_WINDOW_SECONDS)`. Devices come from the
`RH_DEVICES` registry, even before their first reading.

### `GET /api/v1/readings` (read token)

| Parameter | Meaning |
|---|---|
| `device_id` | Required; must be a configured device |
| `from`, `to` | Unix seconds; `from < to`; range ≤ 366 days; default last 24 h |
| `bucket` | `auto` (default), `0` (raw), or a positive integer number of seconds |
| `max_points` | 10…2000, default 600 |

`auto` picks the smallest "nice" bucket (60, 120, 300, 600, 1800, 3600, 7200, 21600,
43200, 86400 s) that keeps the range under `max_points`.

Bucketed response (`bucket > 0`):

```json
{
  "device": { "id": "garage", "name": "Garage" },
  "from": 1765286400,
  "to": 1765372800,
  "bucket": 300,
  "readings": [
    {
      "ts": 1765372500,
      "temperature_c": 21.35,
      "temperature_f": 70.43,
      "humidity": 46.1,
      "temperature_c_min": 21.1,
      "temperature_c_max": 21.6,
      "humidity_min": 45.9,
      "humidity_max": 46.4,
      "count": 5
    }
  ],
  "count": 288,
  "truncated": false,
  "server_time": 1765372804
}
```

`bucket=0` returns raw rows with `count: 1` and min/max equal to the value. It rejects the
request if more than `max_points` rows would be returned; raise `max_points` or use
`auto`.

### `GET /api/v1/readings/export.csv` (read token)

Same `device_id`/`from`/`to` parameters, raw rows only, max 100,000 rows. The response is
an attachment with columns:

```csv
ts,iso_time,temperature_c,temperature_f,humidity
```

## Configuration

### Secrets (never in `wrangler.toml`)

| Name | Value |
|---|---|
| `RH_DEVICES` | Compact JSON object keyed by device id: `{"garage":{"name":"Garage","token":"..."}}` |
| `RH_READ_TOKEN` | Read-only bearer token, ≥32 chars, distinct from every device token |

Device ids must match `^[a-z][a-z0-9_-]{0,31}$`. Tokens must be at least 32 characters,
must not contain whitespace, and must not start with `REPLACE` / `CHANGEME` / `YOUR-`.

Push from the repo root:

```bash
make worker-secrets
```

The script validates `.env` first and pipes values to `wrangler secret put` over stdin.

### Vars (`wrangler.toml`, overridden on deploy)

| Name | Default | Meaning |
|---|---|---|
| `RH_RETENTION_DAYS` | `180` | 1…3650; rows older than this are pruned daily |
| `RH_ONLINE_WINDOW_SECONDS` | `180` | 30…86400; minimum offline threshold |
| `RH_CORS_ORIGINS` | local Vite origins | Comma-separated allow-list for direct browser access |

Normal local development does **not** use CORS: the Vite proxy makes same-origin calls.
CORS exists for optional direct access from a browser.

## Deployment

Prerequisites:

1. `npx wrangler login` (or `CLOUDFLARE_API_TOKEN` in the environment).
2. The `example.com` zone is active on the same Cloudflare account.
3. `RH_API_URL=https://rh.example.com` in `.env`.

```bash
make worker-secrets    # RH_DEVICES + RH_READ_TOKEN
make worker-deploy     # wrangler deploy --domain rh.example.com
curl -fsS https://rh.example.com/health
```

`worker-deploy.sh` derives the custom domain host from `RH_API_URL`. If the URL is
`localhost`, `127.0.0.1`, or `*.workers.dev`, it does a plain deploy instead. Behavior
vars are passed with `--var` so a deploy cannot silently revert them.

The first deploy creates the `RhMonitor` SQLite class via the `v1` migration in
`wrangler.toml`. Do not change `new_sqlite_classes` to `new_classes`; SQLite-backed DOs
use `ctx.storage.sql` and cannot be converted in place.

### Verifying a deploy

```bash
curl -i https://rh.example.com/health
RH_API_URL=https://rh.example.com make smoke
```

`make smoke` needs real device/read tokens in `.env`. It creates one reading with a
timestamp-based id, so repeated runs are idempotent-safe.

## Limits and retention

- One DO instance (`"monitor"`) serializes writes; this is ample for home-scale traffic.
- 120 new readings/minute/device. Duplicates do not consume budget.
- Request body ≤ 4096 bytes.
- History range ≤ 366 days; raw history and CSV are bounded.
- Retention runs on a DO alarm every 24 h. Alarms are best effort; a missed alarm only
  delays pruning.
- The DO stores Celsius and humidity only. Fahrenheit is computed per response.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `500 config_error` on every route | Missing/short/placeholder `RH_DEVICES` or `RH_READ_TOKEN`; run `make worker-secrets` |
| `401 invalid_token` from a device | Token mismatch; regenerate `secrets.h` for that device |
| `403 forbidden` | Device token used for a read, or read token used for a write |
| `429 rate_limited` | Interval below 10 s or a retry loop; check firmware config |
| `400` on history | Missing `device_id`, `from >= to`, range > 366 days, or raw rows > `max_points` |
| Custom domain 522/302 | Zone/DNS/certificate state; confirm the route and DNS record in Cloudflare |
| Local data looks stale | Remove `worker/.wrangler/` and restart `make worker-dev` |
