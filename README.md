# RH Monitor

Temperature and relative humidity monitoring for an ESP8266 + DHT11 sensor, with a
Cloudflare Worker/Durable Object backend and a local Vite + React dashboard.

- **Firmware** (`firmware/`): reads the DHT every 60 s, posts canonical Celsius +
  humidity over HTTPS with a per-device bearer token.
- **Worker** (`worker/`): authenticates devices, stores readings in one SQLite-backed
  Durable Object, serves the read API, and prunes history after 180 days.
- **Web app** (`web/`): local-only dashboard that talks to the Worker through a Vite
  proxy. The read token is injected by the proxy and never appears in browser JS.

The API lives at `https://rh.example.com` in production. Timestamps are server
receive time; Fahrenheit is derived by the API and UI from the stored Celsius value.

## Quick start

Prerequisites: Node 22.12+ (Node 26 recommended for the Worker tests), Python 3.10+,
`curl`, `openssl`, and for firmware either PlatformIO or `arduino-cli`.

```bash
make setup                 # create .env, install deps, generate worker/.dev.vars
$EDITOR .env               # WiFi + device names (tokens are generated)
make worker-dev            # terminal 1: Worker at http://localhost:8787
make simulate              # terminal 2: synthetic readings
make web-dev               # terminal 3: dashboard at http://localhost:5173
```

`make smoke` exercises health/ingest/devices/history against `RH_API_URL`. Point it at
the local Worker with:

```bash
RH_API_URL=http://localhost:8787 make smoke
```

## Repository layout

```
.env.example              committed template (never real secrets)
Makefile                  setup, test, build, flash, deploy targets
docs/OPERATIONS.md        deployment, token rotation, backups, troubleshooting
scripts/                  env generation, simulator, smoke test, deploy helpers
firmware/                 ESP8266 firmware (PlatformIO or arduino-cli)
worker/                   Cloudflare Worker + RhMonitor Durable Object
web/                      Vite + React dashboard
PLAN.md                   full design document
```

## Common commands

| Command | What it does |
|---|---|
| `make setup` | Create `.env` if absent, install Worker/web deps, generate `.dev.vars` |
| `make worker-dev` | Local Worker on port 8787 |
| `make worker-test` | Worker unit tests + real workerd/SQLite integration tests |
| `make web-dev` | Vite dev server on port 5173 |
| `make web-build` | Type-check and bundle the dashboard |
| `make simulate` | Post synthetic readings to the local Worker by default |
| `make smoke` | Health + ingest + devices + history |
| `make secrets DEVICE=garage` | Generate `firmware/src/secrets.h` |
| `make build DEVICE=garage` | Compile firmware with PlatformIO |
| `make upload DEVICE=garage PORT=/dev/ttyUSB0` | Flash firmware |
| `make worker-secrets` | Push `RH_DEVICES` / `RH_READ_TOKEN` to Cloudflare |
| `make worker-deploy` | Deploy the Worker and attach the custom domain |
| `make test` | Worker + web test suites |

## Security model

- `.env` is the single source of truth and is gitignored. Generated files
  (`firmware/src/secrets.h`, `worker/.dev.vars`) are gitignored too.
- Each device has its own bearer token. The web read token is separate and is rejected
  on `POST /api/v1/readings`.
- The Worker deletes any client-supplied internal routing headers and forwards only
  `x-rh-role` / `x-rh-device` derived from the verified token.
- The browser never sees the read token: Vite injects it in the dev proxy.
- Firmware v1 uses `WiFiClientSecure::setInsecure()`. That encrypts traffic but does not
  authenticate Cloudflare. Treat the device token as exposed to an active network
  attacker; see `firmware/README.md` for the tradeoff and future work.

## Documentation

- [Firmware](firmware/README.md) — wiring, build, flash, deep sleep, troubleshooting.
- [Worker](worker/README.md) — API reference, local dev, tests, deployment.
- [Web app](web/README.md) — run/build, proxy/token isolation, chart behavior.
- [Operations](docs/OPERATIONS.md) — add a device, rotate tokens, backups, runbook.
- [PLAN.md](PLAN.md) — approved design and acceptance criteria.
