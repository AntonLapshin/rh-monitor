# RH Monitor — Implementation Plan

**Status:** proposed; no code written yet  
**Date:** 2026-12-10  
**Target domain:** `rh.example.com`  
**Project root:** `/path/to/rh-monitor`

A three-part home temperature/humidity monitor:

1. **Firmware** for the TempMonitor device (ESP8266 + DHT11) that reads temperature and
   relative humidity every minute and POSTs the reading over WiFi/HTTPS to a server.
2. **Cloudflare Worker + Durable Object** at `rh.example.com` that authenticates
   devices, stores readings in SQLite, and serves history/current values to the web app.
3. **Local web app** (Vite + React) that polls the Worker and displays current readings and
   historical charts in °C/°F and %RH.

The DO is the source of truth. The laptop only runs the web UI while someone is looking at
it; it does not need to collect or persist data. The device can keep posting while the web
app is closed.

---

## 1. Goals and non-goals

### Goals

- Reuse the **same sensor hardware** as `../TempMonitor`: ESP8266 + DHT11 on GPIO4.
- Send a reading every **60 seconds by default**, configurable through `.env`.
- Support **multiple devices** with stable device IDs, names, and per-device bearer tokens.
- Store **temperature in °C and humidity in %RH**; derive °F in the API and UI.
- Serve a **historical chart** with selectable time ranges (1 h, 6 h, 24 h, 7 d, 30 d).
- Keep the web app **local-only** and keep the read token out of the browser.
- Be reliable across WiFi drops, device reboots, duplicate POSTs, and Worker restarts.
- Run comfortably inside Cloudflare's free tier.

### Non-goals for the first version

- Alerts/notifications, threshold rules, or automation.
- Native mobile apps, PWA/offline mode, or public multi-tenant accounts.
- OTA firmware updates.
- Battery/solar optimization (deep sleep is documented as optional).
- Long-term analytical rollups beyond the retention window.
- A local database or a local collection daemon.
- Control endpoints (relays, heaters, etc.).

---

## 2. What we reuse from the references

| Reference | What we take | What we change |
|---|---|---|
| `../TempMonitor/arduino` | ESP8266 + DHT11 wiring, `DHT` library usage, JSON POST shape, `WiFiClientSecure::setInsecure()` starting point | 1-minute interval, Cloudflare endpoint, device ID, idempotency, retries/backoff, env-generated config |
| `../TempMonitor/web` | Vite + React + TypeScript + TanStack Query structure; card/current-value presentation | Remove AWS Amplify/Cognito/DynamoDB; add Recharts history; local-only; no AWS SDK |
| `morse-code` `worker/` (master) | Worker entry + Bearer auth + routing; SQLite-backed DO; `ctx.storage.sql`; DO alarm for retention; `wrangler deploy --domain`; `.dev.vars`; vitest unit + workerd integration tests | No messages/long-poll/ack/presence; append-only readings, bucketed history queries |
| `morse-code` `.env` + `gen-secrets.py` | Repo-root `.env` as single source of truth; generated gitignored `firmware/src/secrets.h`; per-device tokens; placeholder validation | New `RH_*` variable names and device registry |
| `morse-code` Makefile / scripts | `setup`, `secrets`, `build`, `upload`, `worker-dev`, `worker-secrets`, `worker-deploy`, `smoke` targets | Firmware target is ESP8266, not ESP32 |
| `chess-watch/web/vite.config.mjs` | Vite dev proxy adds an auth header server-side, so the browser never sees the token | Proxy path is `/api`, target is the RH Worker |

### TempMonitor AWS concepts → RH Monitor Cloudflare concepts

| TempMonitor (AWS) | RH Monitor (Cloudflare) |
|---|---|
| ESP8266 POSTs JSON to API Gateway + Lambda | ESP8266 POSTs JSON to Worker `/api/v1/readings` |
| API key header `x-api-key` | Per-device `Authorization: Bearer <token>` |
| Lambda `TempRecorder.js` validates + writes | Worker auth/config + DO ingest/validation |
| DynamoDB `TempSnapshots` (`userId`, `timestamp`) | DO SQLite `readings` (`device_id`, `ts`) |
| Cognito identity + Amplify auth | Local read token injected by the Vite proxy |
| Amplify-hosted React web app | Local Vite/React web app |
| CloudWatch logs | `wrangler tail` + DO/Worker logs |

### Important reference details

- `morse-code` currently uses a **single DO instance named `"family"`** for all messages. We
  use the same idea with one `"monitor"` instance for all readings; at one reading per minute
  per device this is nowhere near the DO's serialization limit.
- `morse-code` uses a **long-poll**, which keeps the DO non-hibernatable and bills duration.
  RH Monitor does **not** long-poll: devices POST and disconnect; the web polls only while
  open. This is cheaper and simpler.
- The TempMonitor web contains a sensor-specific calibration
  (`adjustTemperature = 0.520284 * F + 37.4992`). That is not a generic conversion and must
  **not** be copied blindly. RH Monitor stores raw °C and offers optional calibration later.
- The `example.com` zone is already active in Cloudflare (the `browser.` and
  `chess.` subdomains use Cloudflare tunnels). `rh.` is currently unused; a Workers Custom
  Domain is the right fit and does not need `cloudflared`.

---

## 3. Assumptions and key decisions

| Decision | Choice | Why |
|---|---|---|
| Device hardware | ESP8266 + DHT11, data on GPIO4 (same as TempMonitor) | "Same device" as the reference; no new hardware |
| Firmware framework | Arduino/PlatformIO, ESP8266 core | Matches TempMonitor; simple to flash |
| Power mode | Always-on by default; deep sleep optional | No D0→RST jumper required; USB power is assumed. Deep sleep needs that jumper |
| Send interval | 60 s default; `.env` configurable 10–3600 s | Requirement; 60 s is also cheap on Cloudflare |
| Canonical units | Store `temperature_c` + `humidity`; derive `temperature_f` | One source of truth; °F exact in API/UI |
| Timestamp source | Server receive time (`Date.now()`), not device clock | ESP8266 has no reliable RTC; avoids clock drift |
| Device identity | Stable `device_id` from env; device token maps to ID server-side | A device cannot spoof another device by editing JSON |
| Server auth | Per-device bearer tokens + one read token | Devices only ingest; web only reads |
| Web token handling | Vite dev proxy injects `Authorization` server-side | Token never appears in browser JS/devtools |
| DO topology | One DO instance (`"monitor"`) with all devices/readings | Cross-device queries, one retention alarm, trivial volume |
| DO storage | SQLite (`ctx.storage.sql`, `new_sqlite_classes`) | Same as morse-code; indexed time-series queries |
| Retention | 180 days default, configurable | ~518k rows for 2 devices; well under SQLite limits |
| Chart library | Recharts | Easy React integration; 300–600 points is comfortable |
| Web hosting | Local Vite dev server only | Requirement; DO remains source of truth |
| Domain | Workers Custom Domain `rh.example.com` | Zone already on Cloudflare; no tunnel/laptop needed |
| CORS | Not required in normal local dev (proxy is same-origin); optional allowlist for direct mode | Simpler and safer |
| Calibration | Raw values stored; optional per-device offsets later | DHT11 accuracy is limited; avoid baking in a bad linear fit |

### Open questions to confirm before implementation

1. Is the actual board the TempMonitor ESP8266 (NodeMCU/Wemos D1 mini) with DHT11, or an
   ESP32? The Worker/web/API are identical either way; only the firmware includes, board
   config, and deep-sleep call change.
2. Confirm Cloudflare account/zone access for `example.com`, and that
   `rh.example.com` has no existing DNS record.
3. Is a **read token** acceptable, or should history be publicly readable? This plan uses a
   read token and a local proxy.
4. Is 180-day retention right? 30/90/365 days are equally easy.
5. Always-on USB power, or battery/deep-sleep? Deep sleep needs `D0` wired to `RST`.
6. Device IDs/names/locations: examples here are `garage` / `basement`.
7. Do you want a calibration offset per device (e.g. `+0.8 °C`, `-3 %RH`)?
8. Any need for threshold alerts later? The schema leaves room for it.

---

## 4. Architecture

```
┌──────────────────────────────┐
│ ESP8266 + DHT11              │
│  device_id=garage            │
│  interval=60 s               │
│  read -> validate -> POST    │
└──────────────┬───────────────┘
               │ HTTPS POST /api/v1/readings
               │ Authorization: Bearer <device token>
               ▼
┌──────────────────────────────────────────────────────────┐
│ Cloudflare Worker  rh.example.com                        │
│  - validates config + Bearer token                       │
│  - maps token -> device_id / viewer                      │
│  - CORS (optional)                                       │
│  - routes to the DO                                      │
└──────────────┬───────────────────────────────────────────┘
               │ stub.fetch(request)
               ▼
┌──────────────────────────────────────────────────────────┐
│ Durable Object  RhMonitor  (one instance: "monitor")      │
│  SQLite: devices, readings, meta                          │
│  - idempotent insert (device_id, reading_id)              │
│  - latest/current queries                                 │
│  - bucketed history queries                               │
│  - rate limit (in memory)                                 │
│  - retention alarm                                        │
└──────────────▲───────────────────────────────────────────┘
               │ GET /api/v1/devices
               │ GET /api/v1/readings?...
               │ Authorization: Bearer <read token>
               │
┌──────────────┴───────────────────────────────────────────┐
│ Local laptop: Vite dev server + React app                │
│  browser -> http://localhost:5173/api/...                │
│  Vite proxy adds read token -> https://rh...             │
│  React Query polls every 60 s                            │
└──────────────────────────────────────────────────────────┘
```

### Data flow

**Ingest:** DHT11 read → validate range → build `reading_id` → connect WiFi → HTTPS POST →
Worker auth → DO `INSERT OR duplicate` → response → sleep/next interval.

**Read:** browser opens `localhost:5173` → React Query calls `/api/v1/devices` and
`/api/v1/readings` through the Vite proxy → Worker auths as viewer → DO queries → JSON →
chart and cards. Poll again every 60 s while the tab is open.

**Failure isolation:** the device does not need the web app; the web app does not need the
device to be online. The DO retains history either way.

---

## 5. Repository layout

```
rh-monitor/
  PLAN.md                        this document
  README.md                      quick start, links to part-specific docs
  .env.example                   committed template, no real secrets
  .gitignore                     .env, secrets.h, .dev.vars, node_modules, build output
  Makefile                       setup/build/flash/dev/test/deploy shortcuts
  docs/
    API.md                       endpoint reference (optional; can live in worker/README.md)
    OPERATIONS.md                deploy, rotate tokens, add a device, backup/export
  scripts/
    init-env.sh                  create .env with random per-device + read tokens
    gen-secrets.py               .env -> firmware/src/secrets.h for one device
    gen-dev-vars.py              .env -> worker/.dev.vars for local dev
    worker-secrets.sh            .env -> `wrangler secret put` for production
    worker-deploy.sh             deploy with `--domain rh.example.com`
    simulate.py                  post synthetic readings for web development
    smoke.sh                     curl health + ingest + history
  firmware/
    platformio.ini               espressif8266, DHT, ArduinoJson
    build-arduino-cli.sh         optional arduino-cli wrapper
    README.md                    wiring, build, flash, troubleshooting
    src/
      main.cpp                   setup/loop, scheduling, orchestration
      config.h                   compile-time defaults (pins, limits, timeouts)
      sensor.h / sensor.cpp      DHT read + validation + retries
      net.h / net.cpp            WiFi lifecycle + HTTPS POST + backoff
      reading.h                  Reading struct + reading_id generation
      log.h                      Serial logging helpers
      secrets.h                  GENERATED, gitignored
  worker/
    package.json                 wrangler + vitest dev deps
    wrangler.toml                Worker + DO binding + vars + migration
    README.md                    API, local dev, deploy, limits, troubleshooting
    .dev.vars.example            local-only tokens/devices template
    src/
      index.js                   Worker entry: config, auth, CORS, routing
      rh-do.js                   RhMonitor Durable Object: ingest/query/prune
      store.js                   SQLite schema + queries
      config.js                  env parsing/validation helpers
    tests/
      store.test.mjs             unit tests against fake SQL
      rh-do.test.mjs             DO behavior with fake storage
      index.test.mjs             Worker auth/routing/config tests
      integration.test.mjs       real workerd + SQLite (optional but planned)
    test-config/
      wrangler.test.toml         test-only config, fake tokens, no route
  web/
    package.json                 Vite, React, TypeScript, React Query, Recharts
    vite.config.ts               `/api` proxy + read-token injection
    index.html
    src/
      main.tsx
      App.tsx
      api/
        client.ts                fetch wrapper + types
        types.ts                 Reading, Device, response types
      components/
        StatusBar.tsx
        DeviceSelector.tsx
        CurrentReadingCard.tsx
        HistoryChart.tsx
        RangeSelector.tsx
        EmptyState.tsx
        ErrorBanner.tsx
      hooks/
        useDevices.ts
        useReadings.ts
      lib/
        units.ts                 C<->F, formatters
        chart.ts                 gap insertion, bucket labels
        time.ts                  range presets, tick formats
      styles.css
    README.md                    run instructions, proxy/token note
```

---

## 6. Configuration and secrets

### 6.1 Single source of truth: repo-root `.env`

`.env` is gitignored and holds WiFi credentials, device tokens, the read token, and all
deployment-specific configuration. `init-env.sh` fills random tokens; the user edits WiFi
and device names.

```dotenv
# ---------------------------------------------------------------------------
# WiFi (2.4 GHz only; ESP8266 cannot join 5 GHz-only SSIDs)
# ---------------------------------------------------------------------------
WIFI_SSID="home-2.4"
WIFI_PASS="..."

# ---------------------------------------------------------------------------
# API + sampling
# ---------------------------------------------------------------------------
# Production: https://rh.example.com
# Local Worker: http://localhost:8787
RH_API_URL="https://rh.example.com"

# 10..3600; default 60
RH_INTERVAL_SECONDS=60
# GPIO4 = D2 on NodeMCU/Wemos D1 mini
RH_SENSOR_PIN=4
# DHT11 | DHT22 | AM2302
RH_SENSOR_MODEL=DHT11
# always_on | deep_sleep
RH_POWER_MODE=always_on
RH_HTTP_TIMEOUT_MS=10000
RH_DEBUG=1

# ---------------------------------------------------------------------------
# Devices: add a pair of lines per device
# ---------------------------------------------------------------------------
RH_DEVICE_IDS="garage,basement"
RH_NAME_GARAGE="Garage"
RH_TOKEN_GARAGE="<openssl rand -hex 24>"
RH_NAME_BASEMENT="Basement"
RH_TOKEN_BASEMENT="<openssl rand -hex 24>"

# ---------------------------------------------------------------------------
# Read-only token for the local web app (never put this in browser JS)
# ---------------------------------------------------------------------------
RH_READ_TOKEN="<openssl rand -hex 24>"

# ---------------------------------------------------------------------------
# Worker behavior
# ---------------------------------------------------------------------------
RH_RETENTION_DAYS=180
RH_ONLINE_WINDOW_SECONDS=180
RH_CORS_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
```

Rules:

- Tokens must be **distinct** and at least 32 characters (e.g. `openssl rand -hex 24` gives
  48 hex chars). The scripts reject placeholders, missing values, duplicate tokens, and
  tokens shorter than 32 characters.
- `RH_DEVICE_IDS` is a comma-separated list of ids matching `^[a-z][a-z0-9_-]{0,31}$`.
  `gen-secrets.py <id>` refuses an id that is not in that list.
- Device tokens are **ingest-only**. `RH_READ_TOKEN` is **read-only**. A device token cannot
  fetch history; the read token cannot post readings.
- Keep one `KEY=VALUE` per line. Comments belong on their own line; the small shell/Python
  parser does not strip inline comments after a value.
- `.env` is never committed. `.env.example` contains only placeholders.

### 6.2 Generated firmware header

`./scripts/gen-secrets.py garage` writes `firmware/src/secrets.h` (mode 0600):

```cpp
// Generated from .env - do not edit or commit.
#pragma once

#define RH_WIFI_SSID       "..."
#define RH_WIFI_PASS       "..."

#define RH_API_URL         "https://rh.example.com"

#define RH_DEVICE_ID       "garage"
#define RH_DEVICE_NAME     "Garage"
#define RH_DEVICE_TOKEN    "..."

#define RH_INTERVAL_SECONDS 60
#define RH_SENSOR_PIN       4
#define RH_SENSOR_MODEL     DHT11
#define RH_POWER_MODE       0        // 0 = always_on, 1 = deep_sleep
#define RH_HTTP_TIMEOUT_MS  10000
#define RH_DEBUG            1
```

`config.h` supplies `#ifndef` defaults so the firmware compiles with or without the
generated header, but production builds must use it. The generator refuses to overwrite an
existing `secrets.h` unless `--force`, and never prints the token.

### 6.3 Generated Worker local vars

`./scripts/gen-dev-vars.py` writes `worker/.dev.vars` (gitignored) from `.env`:

```dotenv
RH_DEVICES={"garage":{"name":"Garage","token":"..."},"basement":{"name":"Basement","token":"..."}}
RH_READ_TOKEN="..."
RH_RETENTION_DAYS=180
RH_ONLINE_WINDOW_SECONDS=180
RH_CORS_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
```

`wrangler dev` reads this file. Production uses Worker secrets, not `.dev.vars`.

### 6.4 Production Worker secrets

`./scripts/worker-secrets.sh` builds the same `RH_DEVICES` JSON from `.env` and pushes it on
stdin so tokens never appear in shell history or a file:

```bash
npx wrangler secret put RH_DEVICES   < <(python3 scripts/build-devices-json.py)
npx wrangler secret put RH_READ_TOKEN
```

(`build-devices-json.py` can be a small helper shared with `gen-dev-vars.py`.)

### 6.5 Web app configuration

The web app needs **only** the API URL and the read token, and both are consumed by the
**Vite process**, not the browser:

- `web/vite.config.ts` reads the repo-root `.env` with Vite's `loadEnv(mode, '..', '')`.
- It proxies `/api` to `RH_API_URL` and adds `Authorization: Bearer ${RH_READ_TOKEN}`.
- The browser only sees same-origin `/api/...` requests. No `VITE_*` secret is used.

If you later want a static build, either add a tiny local reverse proxy or accept exposing a
read-only token in the bundle. That is explicitly out of scope for v1.

---

## 7. Part 1 — Firmware

### 7.1 Hardware

| Item | Value |
|---|---|
| Board | ESP8266 (NodeMCU / Wemos D1 mini), same class as TempMonitor |
| Sensor | DHT11 (default), DHT22/AM2302 supported by config |
| Data pin | GPIO4 (D2) |
| Power | 3.3 V and GND; 10 kΩ pull-up from data to 3.3 V |
| Cable | Keep short (≤ 1 m); long cables cause NaN/checksum failures |
| Deep sleep (optional) | Wire `D0` (GPIO16) to `RST`; otherwise use `always_on` |
| Serial | 115200 baud |

DHT11 limits: 0–50 °C, 20–90 %RH, ±2 °C, ±5 %RH, 1 Hz max (2 s between reads recommended).
This is a home monitor, not a precision instrument. The firmware validates readings before
sending; the UI should not display a reading if the device never sent one.

### 7.2 Files and responsibilities

| File | Responsibility |
|---|---|
| `main.cpp` | `setup()`, `loop()`, scheduling, orchestrating sensor + net, deep sleep |
| `config.h` | Compile-time defaults: pin, interval bounds, timeouts, retry counts |
| `sensor.h/.cpp` | Construct `DHT`, `begin()`, read temperature/humidity with retries, validate |
| `net.h/.cpp` | WiFi connect/reconnect, `WiFiClientSecure` + `HTTPClient`, POST, parse status |
| `reading.h` | `Reading` struct, `reading_id` generation, C→F conversion for logs |
| `log.h` | `LOG_I`, `LOG_W`, `LOG_E` macros, rate-limited serial output |
| `secrets.h` | Generated deployment config |

Keep the firmware small and linear. There is no display, no UI task, and no need for
FreeRTOS tasks. A single `loop()` with non-blocking scheduling is enough.

### 7.3 Boot and loop flow

```
setup():
  Serial.begin(115200)
  print banner (firmware version, device id, API host, interval)
  sensor.begin()
  WiFi.mode(WIFI_STA); WiFi.persistent(false); WiFi.setAutoReconnect(true)
  WiFi.setSleep(false)
  WiFi.setHostname("rh-<device_id>")
  lastSend = millis() - interval   // send soon after boot
  connect WiFi with 15 s timeout (retry in loop if it fails)

loop():
  if (millis() - lastSend >= interval):
      lastSend += interval          // fixed cadence, no cumulative drift
      Reading r
      if (!sensorRead(r)):
          log warning; return
      if (!ensureWifi()):
          log warning; retry next tick (or shorter backoff)
          return
      code = postReading(r)
      handle code:
          200/201 -> log success, RSSI, next send time
          400     -> log validation error, drop reading
          401     -> log AUTH error, back off 60 s (do not hammer)
          429     -> log rate limit, back off 60 s
          5xx     -> keep reading pending, retry with backoff (5/10/20/30 s)
          <0      -> transport/TLS error, retry with backoff
  delay(50)
```

Details:

- **First reading** happens ~5 s after boot, not immediately, to let the DHT and WiFi settle.
- **Cadence** uses `lastSend += interval`, so a slow send does not permanently shift the
  schedule.
- **Retries** apply to the current reading only. If it cannot be delivered after ~3 attempts
  or before the next interval, drop it and move on. Losing one minute is acceptable; filling
  RAM/flash is not.
- **No blocking delays longer than 2 s** in `loop()` without `yield()`/`delay(0)`; keep the
  ESP8266 watchdog happy.
- **Always-on mode** keeps WiFi associated between sends; `ensureWifi()` only reconnects when
  needed.
- **Deep-sleep mode** connects from scratch each wake. It must store the pending reading in
  RTC memory if it wants to retry across a sleep; v1 can simply sleep a shorter interval on
  failure. Deep sleep requires the D0→RST jumper.

### 7.4 Reading and payload

The device sends canonical Celsius and relative humidity. Fahrenheit is derived by the API
and UI, so there is only one stored temperature.

Request:

```http
POST /api/v1/readings HTTP/1.1
Host: rh.example.com
Content-Type: application/json
Authorization: Bearer <device token>

{
  "reading_id": "garage-7f3a19c2-42",
  "temperature_c": 21.40,
  "humidity": 46.20,
  "sensor": "DHT11",
  "interval_s": 60,
  "rssi": -63,
  "fw": "1.0.0"
}
```

Response `201`:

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

A retry of the same `(device_id, reading_id)` returns `200` with `"duplicate": true` and the
original `ts`; it does not insert a second row.

Firmware only needs the status code. It may log `ts` from the body for diagnostics, but no
logic depends on parsing the response.

### 7.5 `reading_id` and idempotency

- `reading_id` is opaque printable ASCII, 1–64 chars.
- Generate it as `DEVICE_ID + "-" + boot_tag + "-" + counter`.
- `boot_tag` is a random 32-bit value generated at boot (e.g. `os_random()` on ESP8266).
- `counter` increments once per attempted reading in that boot.
- If a POST times out after the DO committed it, the retry reuses the same `reading_id`, so
  the DO returns `duplicate` instead of storing twice.
- A device reboot starts a new `boot_tag`; a reading that was in flight during a reboot may
  be duplicated in the rare case the old POST committed and the new boot re-sends it. This
  is acceptable for a 1-minute monitor. A persistent NVS sequence could eliminate it later.

### 7.6 Error handling

| Result | Firmware action |
|---|---|
| `200` / `201` | Success; clear pending reading; schedule next interval |
| `400` validation | Log body (truncated); drop the reading; fix firmware/config |
| `401` invalid token | Log `AUTH ERR` once; back off 60 s; do not spam |
| `403` wrong role | Same as 401; indicates a read token was flashed by mistake |
| `429` rate limited | Back off 60 s; check interval/config |
| `5xx` | Retry current reading with exponential backoff up to 30 s |
| Timeout / TLS / DNS | Retry with backoff; keep WiFi reconnect logic |
| DHT `NaN` | Retry sensor up to 3 times with 2 s delay; skip this interval if still bad |
| Out-of-range value | Treat as sensor failure; do not send |

### 7.7 TLS note

The reference TempMonitor uses `WiFiClientSecure` with `setInsecure()`. RH Monitor will start
the same way for v1:

- ESP8266 RAM is tight; full certificate validation is harder than on ESP32.
- Cloudflare rotates certificates, so pinning a leaf certificate is fragile.
- `setInsecure()` means a network attacker could impersonate the API and read the bearer
  token/readings. This is the same trust level as the old local-HTTP prototype.
- Document the tradeoff prominently. Future work: bundle the ISRG/Cloudflare root and use
  `setTrustAnchors()` / `setCACert()` on ESP32; or move to ESP32 with a pinned CA.

If TLS handshakes fail with memory errors, try `client.setBufferSizes(1024, 1024)` first;
if the board still cannot sustain TLS, an ESP32 is the pragmatic upgrade.

### 7.8 Logging

Serial output at 115200:

```
rh-monitor v1.0.0 device=garage api=rh.example.com interval=60s
wifi: connecting to "home-2.4"
wifi: ok ip=192.168.1.42 rssi=-61
dht: t=21.4C h=46.2%
tx: reading=garage-7f3a19c2-42 status=201 ts=1765372800
next send in 60s
```

Never log `RH_DEVICE_TOKEN`. Log the endpoint host, not the full URL with query strings.

### 7.9 Build and flash

PlatformIO (preferred):

```bash
cd firmware
pio run
pio run -t upload
pio device monitor
```

Arduino CLI (optional wrapper):

```bash
./firmware/build-arduino-cli.sh --device garage --upload /dev/ttyUSB0
```

From the repo root:

```bash
make secrets DEVICE=garage
make build DEVICE=garage
make upload DEVICE=garage PORT=/dev/ttyUSB0
make monitor PORT=/dev/ttyUSB0
```

`make upload` regenerates `secrets.h` for the requested device first. One checkout can flash
multiple devices: `make upload DEVICE=garage`, swap the cable, `make upload DEVICE=basement`.

`platformio.ini`:

```ini
[env:nodemcuv2]
platform = espressif8266
board = nodemcuv2
framework = arduino
monitor_speed = 115200
lib_deps =
  adafruit/DHT sensor library@^1.4.6
  bblanchon/ArduinoJson@^7.2.0
build_flags = -DRH_FW_VERSION=\"1.0.0\"
```

If the board is a Wemos D1 mini, `board = d1_mini` is equivalent for this purpose.

---

## 8. Part 2 — Cloudflare Worker + Durable Object

### 8.1 Worker entry (`src/index.js`)

Responsibilities:

1. Parse the URL/method.
2. Validate `RH_DEVICES` + `RH_READ_TOKEN` config; fail closed with `500 config_error` if
   missing, duplicate, placeholder, or too short.
3. Handle CORS preflight for `/api/v1/*` (optional, for direct mode).
4. Answer `/health` without auth.
5. Resolve the Bearer token to a role:
   - device token → `{ type: "device", id: "garage" }`
   - read token → `{ type: "viewer" }`
6. Enforce route permissions:
   - `POST /api/v1/readings` → device only.
   - `GET /api/v1/devices`, `GET /api/v1/readings`, `GET /api/v1/readings/export.csv` →
     viewer only (devices could be allowed read-own later).
7. Forward to the DO stub with internal headers `x-rh-role` and `x-rh-device`.
   The Worker overwrites these headers; never trust a client-supplied `x-rh-*` value.
8. Pass CORS headers through on the response.

Use timing-safe string comparison for tokens (compare all candidates, no early return). Keep
the error body shape `{ "error": "...", "detail": "..." }`, matching morse-code.

### 8.2 Auth model

| Caller | Token | Can do |
|---|---|---|
| Device `garage` | `RH_TOKEN_GARAGE` | `POST /api/v1/readings` only; device ID is derived from the token |
| Device `basement` | `RH_TOKEN_BASEMENT` | same, different ID |
| Local web app | `RH_READ_TOKEN` | `GET` devices/history/export only |
| Health check | none | `GET /health` |
| Unknown/missing | — | `401 invalid_token` |
| Valid token, wrong route | — | `403 forbidden` |

The device never supplies its own `device_id` in the body. This prevents one device from
writing into another device's series if a token leaks.

### 8.3 Durable Object design

One class `RhMonitor`, one instance `"monitor"` (id from name `"monitor"`). All devices share
it. At 1 reading/min/device the serialization is irrelevant, and one instance makes
cross-device queries and retention simple.

In-memory state:

- `waiters` — not needed (no long-poll).
- `limiter: Map<deviceId, number[]>` — ingest timestamps for a 120/min limit.
- `loaded` — schema initialized flag.

Persistent schema (`store.js`):

```sql
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  last_seen            REAL NOT NULL DEFAULT 0,
  expected_interval_s  INTEGER NOT NULL DEFAULT 60,
  created_at           REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS readings (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id      TEXT NOT NULL REFERENCES devices(id),
  reading_id     TEXT NOT NULL,
  ts             REAL NOT NULL,          -- server receive time, unix seconds
  temperature_c  REAL NOT NULL,
  humidity       REAL NOT NULL,
  sensor         TEXT,
  rssi           INTEGER,
  fw             TEXT,
  UNIQUE(device_id, reading_id)
);

CREATE INDEX IF NOT EXISTS idx_readings_device_ts
  ON readings(device_id, ts);
CREATE INDEX IF NOT EXISTS idx_readings_ts
  ON readings(ts);
```

Notes:

- `ts` is a REAL Unix timestamp in seconds. The API returns integer seconds for chart JSON.
- `reading_id` + `device_id` is the idempotency key.
- `devices.expected_interval_s` is updated from the device payload and used for online
  detection: `online = now - last_seen <= max(3 * expected_interval_s, online_window)`.
- `meta` stores `schema_version` for future migrations.
- On `ensureLoaded()`, run `CREATE TABLE IF NOT EXISTS`, insert/refresh devices from
  `RH_DEVICES`, and arm the retention alarm.

### 8.4 API

All `/api/v1/*` endpoints require `Authorization: Bearer <token>` unless noted.

| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/health` | none | Liveness: `{status, version}` |
| `POST` | `/api/v1/readings` | device | Ingest one reading |
| `GET` | `/api/v1/devices` | viewer | Device list + latest reading + online state |
| `GET` | `/api/v1/readings` | viewer | Historical readings, raw or bucketed |
| `GET` | `/api/v1/readings/export.csv` | viewer | CSV export (optional, useful for backups) |
| `OPTIONS` | `/api/v1/*` | none | CORS preflight (optional) |

#### `POST /api/v1/readings`

Request body (max 4 KB):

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

Validation:

- `reading_id`: string, printable ASCII without whitespace, 1–64 chars.
- `temperature_c`: finite number, `-50.0 .. 80.0`.
- `humidity`: finite number, `0.0 .. 100.0`.
- `sensor`: optional string, 1–32 chars.
- `interval_s`: optional integer, `10 .. 3600`; defaults to 60.
- `rssi`: optional integer, `-127 .. 0`.
- `fw`: optional string, 1–16 chars.

Behavior:

1. `touch` the device's `last_seen`.
2. Insert `(device_id, reading_id, ts=now, ...)`.
3. If the unique key already exists, return `200` with the stored row and
   `"duplicate": true`.
4. Otherwise return `201` with `"duplicate": false`.
5. Derive `temperature_f = temperature_c * 9/5 + 32` in the response.

Rate limit: 120 accepted readings/minute/device. A duplicate re-send does not consume
budget. `429` includes `Retry-After: 60`.

#### `GET /api/v1/devices`

Response:

```json
{
  "devices": [
    {
      "id": "garage",
      "name": "Garage",
      "online": true,
      "last_seen": 1765372800,
      "last_seen_s": 12,
      "expected_interval_s": 60,
      "latest": {
        "ts": 1765372795,
        "temperature_c": 21.4,
        "temperature_f": 70.52,
        "humidity": 46.2
      },
      "readings_24h": 1440
    }
  ],
  "server_time": 1765372812
}
```

`latest` is omitted or `null` if the device has never sent a reading. `online` uses the
device's expected interval and the configured minimum window.

#### `GET /api/v1/readings`

Query parameters:

| Name | Required | Meaning |
|---|---|---|
| `device_id` | yes | Device to chart |
| `from` | no | Unix seconds, inclusive; default `now - 24h` |
| `to` | no | Unix seconds, exclusive; default `now` |
| `bucket` | no | `auto` (default), `0` = raw, or seconds (e.g. 60, 300, 3600) |
| `max_points` | no | 10–2000, default 600; used when `bucket=auto` |

Behavior:

- Validate `from < to`, range ≤ 366 days, `device_id` known.
- `bucket=auto`: choose the smallest "nice" bucket from
  `[60, 120, 300, 600, 1800, 3600, 7200, 21600, 43200, 86400]` such that
  `(to - from) / bucket <= max_points`, with a minimum of 60 s.
- Raw (`bucket=0`) returns individual rows. It is rejected with `400 validation_error`
  when the estimated row count exceeds `max_points`; the web app always uses `auto`. This
  keeps the response size bounded and the behavior predictable.
- Bucketed query groups by `CAST(ts / bucket AS INTEGER) * bucket` and returns average,
  min, and max for both metrics, plus `count`.
- Order ascending by `ts` for charting.
- `truncated` is reserved for future hard caps; with `bucket=auto` it is false because the
  response is already bounded by `max_points`.

Response:

```json
{
  "device": { "id": "garage", "name": "Garage" },
  "from": 1765286400,
  "to": 1765372800,
  "bucket": 300,
  "readings": [
    {
      "ts": 1765286400,
      "temperature_c": 20.9,
      "temperature_f": 69.62,
      "humidity": 47.1,
      "temperature_c_min": 20.7,
      "temperature_c_max": 21.1,
      "humidity_min": 46.8,
      "humidity_max": 47.4,
      "count": 5
    }
  ],
  "count": 288,
  "truncated": false,
  "server_time": 1765372812
}
```

For `bucket=0`, `count` is 1, min/max equal the value, and the response may include every
row in the range (subject to `max_points`).

#### `GET /api/v1/readings/export.csv`

Optional but cheap:

```
ts,iso_time,temperature_c,temperature_f,humidity
1765372800,2026-12-10T14:00:00Z,21.40,70.52,46.20
```

Content-Type `text/csv`, `Content-Disposition: attachment`. Use a bounded range and raw
rows (or the same bucketing parameters). This gives a backup path without adding a local DB.

### 8.5 Retention and alarms

- Default `RH_RETENTION_DAYS=180`.
- On first request, arm a DO alarm for `now + 24h`.
- `alarm()` deletes readings older than `now - retention_days * 86400`, then re-arms itself.
- Prune on an alarm, not on every write, so ingest stays cheap.
- The `readings_24h` and history queries use the `(device_id, ts)` index.
- If the device list changes, `syncDevices` upserts names and leaves old rows intact. Removing
  a device from env hides it from `GET /devices` but keeps its history; add an admin delete
  later if needed.

### 8.6 Free-tier math

Assume two devices, one reading/minute:

- Device ingest: `2 * 1440 = 2,880` requests/day.
- Web open 8 h with two requests/minute: `~960` requests/day.
- Total: `~3,840` requests/day vs the 100,000/day free limit.
- No long-poll, so DO duration is just the short request time; this avoids the binding
  duration constraint that affects the morse-code relay.
- Storage: `2 * 1440 * 180 ≈ 518,000` rows. At roughly 100 bytes/row plus indexes, tens of
  MB — far below the SQLite allowance.
- CPU: small indexed inserts and `GROUP BY` over a few hundred buckets.

This design is intentionally cheaper than the reference long-poll relay.

### 8.7 `wrangler.toml`

```toml
name = "rh-monitor"
main = "src/index.js"
compatibility_date = "2026-12-10"
workers_dev = true

[[durable_objects.bindings]]
name = "RH_MONITOR"
class_name = "RhMonitor"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["RhMonitor"]

[vars]
RH_RETENTION_DAYS = "180"
RH_ONLINE_WINDOW_SECONDS = "180"
RH_CORS_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
```

`RH_DEVICES` and `RH_READ_TOKEN` are secrets, not vars. Do not put them in `wrangler.toml`.

### 8.8 Deploy and custom domain

One-time:

```bash
cd worker
npm install
npx wrangler login
```

Secrets:

```bash
make worker-secrets
# equivalent:
#   npx wrangler secret put RH_DEVICES
#   npx wrangler secret put RH_READ_TOKEN
```

Deploy:

```bash
make worker-deploy
# -> npx wrangler deploy --domain rh.example.com
```

`scripts/worker-deploy.sh` reads `RH_API_URL` from `.env`, derives the host only for a
non-local `https://` URL, and skips `--domain` for `localhost`/`*.workers.dev`. It also
passes the behavior values from `.env` as `--var` overrides so a deploy cannot silently
revert them to the `wrangler.toml` defaults:

```bash
--var "RH_RETENTION_DAYS:$RH_RETENTION_DAYS"
--var "RH_ONLINE_WINDOW_SECONDS:$RH_ONLINE_WINDOW_SECONDS"
--var "RH_CORS_ORIGINS:$RH_CORS_ORIGINS"
```

Why `--domain` and not `--route`: the custom domain creates/updates the proxied DNS record
and certificate, so the Worker actually receives the request even if an old record existed.
If the deploy reports a DNS conflict, delete the conflicting `rh` record in the Cloudflare
dashboard (DNS → Records), then re-run. Do not add a route by hand.

Verify:

```bash
curl -s https://rh.example.com/health
# {"status":"ok","version":"1.0.0"}

curl -s -X POST https://rh.example.com/api/v1/readings \
  -H "Authorization: Bearer $RH_TOKEN_GARAGE" \
  -H 'Content-Type: application/json' \
  -d '{"reading_id":"manual-1","temperature_c":21.4,"humidity":46.2,"sensor":"DHT11","interval_s":60}'

curl -s https://rh.example.com/api/v1/devices \
  -H "Authorization: Bearer $RH_READ_TOKEN"
```

The `workers.dev` URL stays enabled for pre-cutover testing.

### 8.9 Local Worker development

```bash
make dev-vars          # .env -> worker/.dev.vars
make worker-dev        # wrangler dev, http://localhost:8787
```

Local SQLite state lives under `worker/.wrangler/state/` (gitignored). To reset, stop the dev
server and delete that directory or use `wrangler dev --persist-to`. Local requests are free.

### 8.10 Worker tests

- `tests/index.test.mjs`: config validation, missing/bad token, role permissions, CORS,
  unknown routes, method not allowed.
- `tests/rh-do.test.mjs`: ingest 201, duplicate 200, validation 400, range checks, rate
  limit 429, device touch, online window.
- `tests/store.test.mjs`: schema, insert idempotency, latest, history raw/bucketed, bucket
  auto-selection, retention prune.
- `tests/integration.test.mjs`: real workerd + SQLite via `@cloudflare/vitest-pool-workers`,
  test-only `wrangler.test.toml` with fake tokens and no route.
- Never deploy with `test-config/wrangler.test.toml`.

---

## 9. Part 3 — Local web app

### 9.1 Stack

- Vite + React 18 + TypeScript.
- TanStack Query for fetching/caching/polling.
- Recharts for the historical chart.
- `date-fns` for tick/tooltip formatting.
- Plain CSS (or CSS modules). No UI framework required.
- Optional: ESLint + TypeScript `tsc -b`.

The app is local-only; there is no login screen, no Cognito, and no AWS SDK.

### 9.2 Vite proxy and read-token isolation

`web/vite.config.ts`:

```ts
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, "RH_");
  // process.env wins so `RH_API_URL=http://localhost:8787 make web-dev` works.
  const target = process.env.RH_API_URL || env.RH_API_URL || "http://localhost:8787";
  const token = process.env.RH_READ_TOKEN || env.RH_READ_TOKEN || "";

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target,
          changeOrigin: true,
          secure: true,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
  };
});
```

The browser calls only relative URLs (`/api/v1/...`). The Vite process adds the read token.
This is the same pattern used by `chess-watch/web/vite.config.mjs` for a Cloudflare Access
service token.

If you want to test against the local Worker instead of production:

```bash
RH_API_URL=http://localhost:8787 npm run dev
```

### 9.3 Screens and components

```
┌─────────────────────────────────────────────────────────────┐
│ RH Monitor                         Garage ▾   Updated 12s  │
│ ● online                                                     │
├─────────────────────────────────────────────────────────────┤
│  ┌──────────────────────┐  ┌──────────────────────┐         │
│  │ 21.4 °C / 70.5 °F    │  │ 46.2 %RH             │         │
│  │ Garage               │  │ DHT11 · 1 min ago    │         │
│  └──────────────────────┘  └──────────────────────┘         │
│                                                             │
│  1h  6h  24h  7d  30d        °C / °F toggle                 │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ temperature (left) + humidity (right) line chart       │  │
│  │                                                       │  │
│  └───────────────────────────────────────────────────────┘  │
│  last 24h · 5 min buckets · 288 points                      │
└─────────────────────────────────────────────────────────────┘
```

Components:

- `StatusBar`: app title, API health/last-updated, manual refresh, online/offline indicator.
- `DeviceSelector`: tabs/dropdown when more than one device; shows name and online dot.
- `CurrentReadingCard`: large temperature in the selected unit, secondary unit, humidity,
  sensor name, relative last-seen time.
- `RangeSelector`: 1 h / 6 h / 24 h / 7 d / 30 d; optional custom range later.
- `HistoryChart`: dual-axis line chart; temperature + humidity; tooltip with min/max;
  `connectNulls={false}` so outages show as gaps.
- `EmptyState`: "No readings yet. Flash a device or run `make simulate`."
- `ErrorBanner`: failed fetch, retry button, keeps the last successful chart visible if
  possible.

### 9.4 Data fetching and polling

`src/api/client.ts`:

```ts
const api = {
  devices: () => fetch("/api/v1/devices").then(handle),
  readings: (params: ReadingsParams) =>
    fetch(`/api/v1/readings?${new URLSearchParams(params)}`).then(handle),
};
```

Hooks:

- `useDevices()`: `queryKey: ["devices"]`, `refetchInterval: 60_000`,
  `refetchOnWindowFocus: true`, `staleTime: 30_000`.
- `useReadings(deviceId, range)`: `queryKey: ["readings", deviceId, range.from, range.to,
  range.bucket]`, `refetchInterval: 60_000`, `placeholderData: keepPreviousData`.
- When the selected device changes, immediately fetch its history; keep the previous data
  visible while loading to avoid a blank chart.
- If the tab is backgrounded, React Query may throttle; that is fine because the DO is the
  source of truth and the next focus refetches.
- Error handling: show a banner, keep the last data, provide a Retry button.

### 9.5 Chart behavior

- X axis: timestamps in ms; format based on range:
  - ≤ 6 h: `HH:mm`
  - ≤ 24 h: `HH:mm`
  - ≤ 7 d: `EEE HH:mm`
  - ≤ 30 d: `MMM d`
- Y axis left: temperature; right: humidity (0–100 %).
- Unit toggle:
  - `°C` uses `temperature_c`.
  - `°F` uses `temperature_f` (precomputed by the API, exact).
  - Persist in `localStorage`.
- Tooltip shows both units and humidity, plus min/max when bucketed.
- Gap handling:
  - The server returns only buckets that have data. Insert `null` points for gaps larger than
    `2.5 * bucket` so Recharts breaks the line instead of drawing a straight line across an
    outage.
  - Do not interpolate missing minutes.
- Responsive: `ResponsiveContainer` with a fixed height (e.g. 360 px) and a min-width guard.
- Legend: "Temperature" and "Humidity"; the unit label updates with the toggle.
- Optional: a `Brush` for zoom on 7 d/30 d, but not required for v1.

### 9.6 Range presets and buckets

| Preset | Range | Effective bucket (auto) | Points |
|---|---|---|---|
| 1 h | 3600 s | 60 s | ~60 |
| 6 h | 21600 s | 60 s | ~360 |
| 24 h | 86400 s | 300 s | ~288 |
| 7 d | 604800 s | 1800 s | ~336 |
| 30 d | 2592000 s | 7200 s | ~360 |

`bucket=auto` is computed server-side; the UI displays the effective bucket and point count
from the response. This keeps payloads small and charts readable.

### 9.7 Units and formatting

- Store/display °C and °F to one decimal place.
- Humidity to one decimal place, `%RH`.
- Use the browser's local timezone for axis/tooltip labels; the API uses UTC seconds.
- `timeAgo` for last seen: "just now", "2m ago", "1h ago", "3d ago".
- Offline threshold: the device is offline if `online === false` from `/devices`; the card
  still shows the last reading with its age.
- Show "No data for this range" if the selected range has no readings.

### 9.8 Run and build

```bash
make web-dev      # http://localhost:5173
make web-build    # type-check + production bundle (optional)
```

To expose the local page to another machine on the LAN:

```bash
npm run dev -- --host
```

Warning: the Vite proxy injects the read token for any request to `/api`, so only do this on
a trusted LAN.

---

## 10. Consolidated data contract

### 10.1 Types

```ts
export type Reading = {
  ts: number;                 // unix seconds
  temperature_c: number;
  temperature_f: number;
  humidity: number;
  temperature_c_min?: number;
  temperature_c_max?: number;
  humidity_min?: number;
  humidity_max?: number;
  count?: number;
};

export type Device = {
  id: string;
  name: string;
  online: boolean;
  last_seen: number | null;
  last_seen_s: number | null;
  expected_interval_s: number;
  latest: Omit<Reading, "count" | "temperature_c_min" | "temperature_c_max" |
    "humidity_min" | "humidity_max"> | null;
  readings_24h: number;
};

export type ReadingsResponse = {
  device: { id: string; name: string };
  from: number;
  to: number;
  bucket: number;
  readings: Reading[];
  count: number;
  truncated: boolean;
  server_time: number;
};
```

### 10.2 Canonical units

- Database stores `temperature_c` and `humidity` only.
- `temperature_f` is derived as `c * 9 / 5 + 32` in the Worker response.
- The UI never sends a unit preference to the server; it selects which field to plot.
- This satisfies "temp in F and C" without storing two drifting values.

### 10.3 Timestamps

- `ts` is server receive time, Unix seconds, UTC.
- The device does not need NTP or an RTC.
- Charts display in the browser's local timezone.
- CSV export includes an ISO-8601 UTC column for portability.

---

## 11. End-to-end flows

### 11.1 Device boot and first reading

1. Device boots, loads `secrets.h`, initializes Serial and DHT.
2. Connects to WiFi (`rh-<device_id>` hostname), logs IP/RSSI.
3. Waits ~5 s, reads DHT with retries.
4. Validates °C/RH; builds `reading_id`.
5. POSTs to `RH_API_URL/api/v1/readings` with its device token.
6. Worker validates token/config; DO upserts the device, inserts the reading (or returns
   duplicate), updates `last_seen`.
7. Device logs `201`, schedules the next send in 60 s.

### 11.2 Web app load

1. User runs `make web-dev` and opens `http://localhost:5173`.
2. Browser calls `/api/v1/devices` through the Vite proxy.
3. Vite adds the read token and forwards to the Worker.
4. Worker authenticates as viewer, forwards to the DO.
5. DO returns devices + latest readings.
6. Browser selects the first device and calls `/api/v1/readings` for 24 h.
7. DO returns bucketed history; Recharts renders the chart.
8. React Query refetches every 60 s.

### 11.3 WiFi/server outage

1. Device read succeeds, POST times out or returns 5xx.
2. Firmware keeps the reading pending and retries with backoff (5/10/20/30 s).
3. If the next interval arrives, drop the old reading and read a fresh one.
4. When the Worker is reachable again, the next reading succeeds.
5. The web chart shows a gap; no fake interpolation.

### 11.4 Duplicate POST

1. Device POSTs `reading_id=garage-abc-42`.
2. Response is lost; device retries the same id.
3. DO finds `UNIQUE(device_id, reading_id)`, returns `200` with `duplicate: true` and the
   original `ts`.
4. Only one row exists; the chart has one point.

### 11.5 Add a device

1. Add `RH_NAME_<ID>` and `RH_TOKEN_<ID>` to `.env`, append the id to `RH_DEVICE_IDS`.
2. `make dev-vars` for local or `make worker-secrets` for production.
3. `make secrets DEVICE=<id>` then flash the board.
4. On the first ingest, the DO upserts the device; the web selector shows it.

---

## 12. Local development workflow

### 12.1 First-time setup

```bash
cd /path/to/rh-monitor
./scripts/init-env.sh          # copies .env.example and fills random tokens
$EDITOR .env                   # WiFi + device names/tokens + RH_API_URL
make setup                     # installs worker/web deps, copies .dev.vars example
make secrets DEVICE=garage     # writes firmware/src/secrets.h
```

### 12.2 Run the whole stack locally

Terminal 1 — Worker:

```bash
make dev-vars
make worker-dev                # http://localhost:8787
```

Terminal 2 — web app:

```bash
RH_API_URL=http://localhost:8787 make web-dev
# http://localhost:5173
```

Terminal 3 — fake device while hardware is not connected:

```bash
python3 scripts/simulate.py --device garage --interval 5
# or: make simulate DEVICE=garage INTERVAL=5
```

The simulator posts realistic values through the same API with the device token. It is the
fastest way to iterate on the chart and to verify the DO without flashing.

### 12.3 Smoke test

```bash
make smoke
# health, one ingest, one history query, prints HTTP codes only
```

Manual curl examples are in §8.8.

### 12.4 Flash the real device

```bash
# .env must point RH_API_URL at production or at the LAN worker
make secrets DEVICE=garage
make upload DEVICE=garage PORT=/dev/ttyUSB0
make monitor PORT=/dev/ttyUSB0
```

Open the web app pointed at the same API URL. A reading should appear within one interval
(plus the web's 60 s poll; use the manual refresh button to see it immediately).

---

## 13. Testing and acceptance

### 13.1 Worker tests

| Case | Expected |
|---|---|
| Missing/garbage token | `401 invalid_token` |
| Device token on `GET /readings` | `403 forbidden` |
| Read token on `POST /readings` | `403 forbidden` |
| Valid ingest | `201`, row present |
| Same `reading_id` again | `200`, `duplicate: true`, one row |
| Temp `-51` / `81`, RH `-1` / `101` | `400`, no row |
| `reading_id` empty/too long/whitespace | `400` |
| Unknown `device_id` in query | `400`/`404` |
| `from >= to` | `400` |
| Range > 366 days | `400` |
| `bucket=auto` | returns a nice bucket and ≤ `max_points` points |
| Raw history | ascending rows, correct device only |
| Bucketed history | averages/min/max match seeded rows |
| Device list | latest reading, online window, `readings_24h` |
| Rate limit | 121st new reading in a minute → `429` |
| Duplicate while rate-limited | still `200`, no budget consumed |
| Retention alarm | rows older than N days removed, newer kept |
| Config missing/duplicate/short tokens | `500 config_error` |
| CORS preflight | `204` with allowed origin |

### 13.2 Firmware hardware matrix

| Case | Expected |
|---|---|
| Power on with DHT connected | Boot log, WiFi IP, `201` within ~10 s |
| DHT disconnected/NaN | Retries, warning, no POST, device stays alive |
| Wrong token | `401` log, 60 s backoff, no crash |
| Worker unreachable | Backoff, retries, recovers without reboot |
| WiFi dropped/reconnected | Reconnects, next reading succeeds |
| Duplicate retry | Server logs duplicate, no second point |
| Interval change in `.env` + reflash | New cadence |
| Two devices | Separate IDs/series, no cross-talk |
| Power cycle | New boot tag, first reading within ~10 s |
| 24 h soak | Stable heap, no watchdog resets, no gaps except network |
| Deep sleep (if wired) | Wake → send → sleep, cadence approximately interval |

### 13.3 Web app checks

- TypeScript build and lint pass.
- Unit tests for `units.ts` (C↔F), `chart.ts` (gap insertion), `time.ts` (range presets).
- Manual/Playwright optional:
  - empty state with no devices;
  - one device with 24 h data;
  - multiple devices, selector switches series;
  - unit toggle updates both card and chart;
  - range buttons change point count;
  - offline device shows last reading + offline badge;
  - API error shows banner and retry;
  - token is absent from browser network requests (only Vite's upstream request has it).

### 13.4 End-to-end acceptance

1. `make worker-dev` + `make web-dev` + `make simulate` shows a live chart.
2. Flash `garage`; its reading appears in production within 60 s.
3. Add `basement`; both appear, each with its own token and chart.
4. Stop the Worker: firmware retries; restart: next reading succeeds.
5. Wrong token: `401` in firmware log; no data written.
6. Replay a reading: no duplicate point.
7. `https://rh.example.com/health` returns 200.
8. `GET /devices` with the read token works; without it returns 401.
9. The read token is not present in the browser bundle or network panel.
10. 24 h run: chart continuity, retention alarm does not delete recent data.

---

## 14. Deployment runbook

### 14.1 Prerequisites

- Cloudflare account with `example.com` active as a zone.
- `wrangler` installed as a worker dev dependency (no global install required).
- `openssl` for token generation.
- ESP8266 board + DHT11 + USB data cable; `arduino-cli`/PlatformIO.

### 14.2 One-time Cloudflare setup

```bash
cd worker
npm install
npx wrangler login
npx wrangler whoami
```

### 14.3 Configure and deploy

```bash
# 1. Fill .env (WiFi, RH_API_URL=https://rh.example.com, tokens)
./scripts/init-env.sh
$EDITOR .env

# 2. Push production secrets from .env (never copy-paste tokens)
make worker-secrets

# 3. Deploy and attach the custom domain
make worker-deploy

# 4. Verify
curl -s https://rh.example.com/health
```

### 14.4 Flash devices

```bash
make secrets DEVICE=garage
make upload DEVICE=garage PORT=/dev/ttyUSB0
make monitor PORT=/dev/ttyUSB0

# repeat for basement
```

### 14.5 Run the web app

```bash
make web-dev
# open http://localhost:5173
```

To keep it running on the dev machine, use a terminal multiplexer or a systemd user unit.
This is optional because the DO stores all data; the page can be started only when needed.

### 14.6 Add or rotate a device token

Add/rotate:

1. Update `RH_TOKEN_<ID>` in `.env`.
2. `make worker-secrets` (production) and `make dev-vars` (local).
3. Re-flash the device with `make secrets DEVICE=<id>` + `make upload`.
4. Old token stops working immediately after the secret update.

### 14.7 Rollback

- Worker: `npx wrangler rollback` (Cloudflare version history) or redeploy the previous git
  commit.
- DO data survives deploys; schema changes need a migration.
- Device: re-flash the previous firmware.
- Web: `git checkout` the previous commit; no server-side state.

---

## 15. Implementation phases and estimates

Estimates are focused-work estimates; hardware iteration adds calendar time.

| Phase | Work | Estimate |
|---|---|---|
| 0. Scaffold | Repo layout, `.env.example`, init/gen scripts, Makefile, Worker health route, `wrangler.toml`, deploy dry run | 0.5 day |
| 1. Worker + DO | Schema, config/auth, ingest, devices, history/auto-bucket, retention, unit + integration tests | 1–1.5 days |
| 2. Firmware | Sensor/net modules, secrets generation, POST/backoff, serial logs, hardware smoke test | 1–1.5 days |
| 3. Web app | Vite/React/TS shell, proxy, devices/readings hooks, cards, chart, ranges, units, error states | 1–1.5 days |
| 4. Deploy + E2E | Custom domain, production secrets, flash real device, verify from web, docs | 0.5–1 day |
| 5. Hardening | 24 h soak, retention check, token rotation, optional deep sleep/calibration | 0.5 day |

**Total:** roughly 4.5–6 focused days, spread over a week of evenings.

---

## 16. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| ESP8266 TLS handshake runs out of RAM | Medium | High | `setInsecure()`, `setBufferSizes(1024, 1024)`, one connection per send, retry; fall back to ESP32 if needed |
| DHT11 NaN/checksum errors | Medium | Medium | Short cable, 10 k pull-up, 2 s between reads, 3 retries, skip interval |
| DHT11 accuracy is poor | High | Low | Document ±2 °C/±5 %RH; optional per-device offsets; don't over-trust |
| WiFi 5 GHz-only or guest isolation | Medium | High | Use a 2.4 GHz SSID with client isolation off; log RSSI |
| Device clock drift | Low | Low | Server timestamps; device only needs `millis()` |
| Duplicate reading after reboot | Low | Low | `reading_id`; rare duplicates acceptable; NVS sequence later |
| Cloudflare custom-domain/DNS conflict | Medium | Medium | `wrangler deploy --domain`; delete conflicting `rh` record; wait for cert |
| Free-tier duration/requests | Low | Low | No long-poll; ~4k requests/day; retention |
| Long-range query too heavy | Medium | Medium | Auto-bucketing, `max_points`, `(device_id, ts)` index, 180-day retention |
| Read token exposed | Medium | Medium | Vite proxy keeps it server-side; local-only; rotate if leaked |
| Browser tab polling load | Low | Low | 60 s interval, foreground-only, manual refresh |
| Chart misleads across outages | Medium | Medium | Insert nulls for gaps, `connectNulls={false}`, show last-seen |
| Deep sleep does not wake | Medium | Medium | Default always-on; document D0→RST; test on hardware |
| Sensor-specific calibration copied | Low | Medium | Store raw; no linear transform; calibration as explicit offsets later |
| Secret committed | Low | High | `.gitignore`, generated headers, placeholder validation, no token logs |
| Web app not running | High | Low | DO retains data; start the page when needed |

---

## 17. Future extensions

1. **Calibration** — per-device `temp_offset_c` / `humidity_offset` in the device registry,
   applied in the API/UI.
2. **Alerts** — threshold rules, email/ntfy/Telegram via a scheduled Worker or queue.
3. **Daily rollups** — keep long-term min/avg/max after raw retention expires.
4. **CSV/JSON export** — already planned as a small endpoint; add a UI download button.
5. **Public dashboard** — Cloudflare Access or a scoped read token; deploy the web app to
   Pages.
6. **PWA/offline** — cache the last chart; not needed for local use.
7. **OTA firmware updates** — ArduinoOTA on the LAN, then signed HTTPS OTA.
8. **Battery/deep sleep** — D0→RST, RTC-memory pending reading, shorter wake time.
9. **ESP32 upgrade** — pinned CA, more headroom, BLE provisioning.
10. **Multiple sensors per device** — indoor/outdoor, soil, pressure; schema can add
    `sensor_id` or a `metrics` JSON column later.

---

## 18. Definition of done (v1)

- A freshly flashed `garage` device joins WiFi and posts a reading within ~10 s, then every
  60 s.
- `https://rh.example.com/health` returns 200.
- `POST /api/v1/readings` with a valid device token stores exactly one row per `reading_id`.
- `GET /api/v1/devices` and `GET /api/v1/readings` work with the read token and reject other
  tokens.
- The local web app shows current °C/°F and %RH plus a 1 h/6 h/24 h/7 d/30 d chart.
- A second device appears as a separate selectable series.
- WiFi/server outages produce retries and chart gaps, not crashes or fake data.
- The read token is not visible in the browser; device tokens are not in git.
- Retention runs on an alarm and keeps the configured window.
- The README documents setup, flashing, local dev, deploy, and token rotation.

---

## 19. File checklist

```
PLAN.md
README.md
.env.example
.gitignore
Makefile
docs/OPERATIONS.md
scripts/init-env.sh
scripts/gen-secrets.py
scripts/gen-dev-vars.py
scripts/build-devices-json.py
scripts/worker-secrets.sh
scripts/worker-deploy.sh
scripts/simulate.py
scripts/smoke.sh
firmware/platformio.ini
firmware/build-arduino-cli.sh
firmware/README.md
firmware/src/main.cpp
firmware/src/config.h
firmware/src/sensor.h
firmware/src/sensor.cpp
firmware/src/net.h
firmware/src/net.cpp
firmware/src/reading.h
firmware/src/log.h
firmware/src/secrets.h          (generated, gitignored)
worker/package.json
worker/wrangler.toml
worker/README.md
worker/.dev.vars.example
worker/src/index.js
worker/src/rh-do.js
worker/src/store.js
worker/src/config.js
worker/tests/store.test.mjs
worker/tests/rh-do.test.mjs
worker/tests/index.test.mjs
worker/tests/integration.test.mjs
worker/test-config/wrangler.test.toml
web/package.json
web/vite.config.ts
web/tsconfig.json
web/index.html
web/README.md
web/src/main.tsx
web/src/App.tsx
web/src/api/client.ts
web/src/api/types.ts
web/src/components/StatusBar.tsx
web/src/components/DeviceSelector.tsx
web/src/components/CurrentReadingCard.tsx
web/src/components/HistoryChart.tsx
web/src/components/RangeSelector.tsx
web/src/components/EmptyState.tsx
web/src/components/ErrorBanner.tsx
web/src/hooks/useDevices.ts
web/src/hooks/useReadings.ts
web/src/lib/units.ts
web/src/lib/chart.ts
web/src/lib/time.ts
web/src/styles.css
```
