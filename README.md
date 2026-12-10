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
`curl`, `openssl`, and for firmware either PlatformIO (`pio`) or `arduino-cli`. PlatformIO
is preferred; `make setup` installs it automatically if it is missing.

```bash
make setup                 # create .env, install deps + PlatformIO, generate worker/.dev.vars
$EDITOR .env               # WiFi + device names (tokens are generated)
make worker-dev            # terminal 1: Worker at http://localhost:8787
make simulate              # terminal 2: synthetic readings
RH_API_URL=http://localhost:8787 make web-dev   # terminal 3: dashboard at http://localhost:5173
```

`make web-dev` proxies `/api` to `RH_API_URL` (shell environment, then the repo-root
`.env`). Leave the assignment off to use the value in `.env` — for example the deployed
Worker after `make worker-deploy`.

If you only work on the Worker/web app, `SKIP_PIO=1 make setup` leaves PlatformIO alone.
To install or verify it directly:

```bash
make pio-install           # idempotent; uses uv, pipx, or a private venv
# or install manually:
uv tool install platformio
# pipx install platformio
# python3 -m pip install --user platformio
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
| `make setup` | Create `.env` if absent, install Worker/web deps, install PlatformIO, generate `.dev.vars` |
| `make pio-install` | Install PlatformIO's `pio` CLI (no-op when already present) |
| `make dev-vars` | Regenerate local `worker/.dev.vars` from `.env` |
| `make worker-dev` | Local Worker on port 8787 |
| `make worker-test` | Worker unit tests + real workerd/SQLite integration tests |
| `make web-dev` | Vite dev server on port 5173 (proxies to `RH_API_URL` from the environment or `.env`) |
| `make web-build` | Type-check and bundle the dashboard |
| `make simulate` | Post synthetic readings to the local Worker by default |
| `make smoke` | Health + ingest + devices + history |
| `make secrets DEVICE=garage` | Generate `firmware/src/secrets.h` |
| `make build DEVICE=garage` | Compile firmware with PlatformIO |
| `make upload DEVICE=garage [PORT=/dev/ttyUSB0]` | Flash firmware (port auto-detected) |
| `make monitor [PORT=/dev/ttyUSB0]` | Serial monitor at 115200 baud |
| `make ports` | List attached USB serial ports |
| `make worker-secrets` | Push `RH_DEVICES` / `RH_READ_TOKEN` to Cloudflare |
| `make worker-deploy` | Deploy the Worker and attach the custom domain |
| `make worker-logs` | Tail the deployed Worker's logs |
| `make test` | Worker + web test suites |

## Production deployment

Production is one Cloudflare Worker (`rh-monitor`) plus one SQLite-backed `RhMonitor`
Durable Object. `wrangler deploy` uploads the Worker, the DO class, and applies the
migration; there is no separate DO deploy command. The single `monitor` instance is
created lazily on the first request, and its SQLite data survives Worker deploys.

The web dashboard is not deployed by this repository. It is a local Vite app that relies
on its dev proxy to inject `RH_READ_TOKEN`; see step 7 below.

### Prerequisites

- A Cloudflare account with the zone for your API host active (for `rh.example.com`, the
  `example.com` zone) on the same account.
- Wrangler auth via `npx wrangler login` or `CLOUDFLARE_API_TOKEN` with Workers Scripts
  and zone/DNS permissions.
- Node 22.12+, Python 3.10+, `openssl`, and a repo-root `.env`.

### 1. Prepare `.env`

```bash
make setup
$EDITOR .env
```

Set the production hostname and verify the tokens are real (`scripts/init-env.sh`
generates random device and read tokens when `.env` is first created):

```dotenv
RH_API_URL="https://rh.example.com"
RH_DEVICE_IDS="garage,basement"
RH_NAME_GARAGE="Garage"
RH_TOKEN_GARAGE="<generated>"
RH_NAME_BASEMENT="Basement"
RH_TOKEN_BASEMENT="<generated>"
RH_READ_TOKEN="<generated>"
```

Replace `rh.example.com` with your host. `.env` is the single source of truth:
`RH_API_URL` selects the custom domain and the firmware/dashboard target, while the
tokens feed both `make worker-secrets` and the generated firmware headers.

`RH_RETENTION_DAYS`, `RH_ONLINE_WINDOW_SECONDS`, and `RH_CORS_ORIGINS` are optional
Worker vars; defaults are in `worker/wrangler.toml`. Set `RH_CORS_ORIGINS` only if a
browser will call the Worker directly (the local dashboard uses the proxy and does not
need CORS).

### 2. Authenticate Wrangler

```bash
cd worker
npx wrangler login
npx wrangler whoami
cd ..
```

For CI or headless deploys, export `CLOUDFLARE_API_TOKEN` instead of logging in.

### 3. Push Worker secrets

```bash
make worker-secrets
```

This validates the device registry and pushes `RH_DEVICES` and `RH_READ_TOKEN` with
`wrangler secret put`. Secrets are never written to `wrangler.toml`. Re-run it whenever a
device, device token, or the read token changes. On a brand-new Worker, Wrangler creates
a stub Worker automatically so the secrets can be attached; the deploy replaces it with
the real code.

### 4. Deploy the Worker and Durable Object

```bash
make worker-deploy
```

`scripts/worker-deploy.sh`:

- validates the device registry before touching Cloudflare;
- passes `RH_RETENTION_DAYS`, `RH_ONLINE_WINDOW_SECONDS`, and `RH_CORS_ORIGINS` as
  `--var` values, so `.env` wins over `wrangler.toml`;
- derives the host from `RH_API_URL` and runs `wrangler deploy --domain <host>`;
- creates the `RhMonitor` SQLite class on first deploy and applies the `v1` migration.

If `RH_API_URL` is `localhost`, `127.0.0.1`, or a `*.workers.dev` URL, the script does a
plain deploy and the `workers.dev` URL stays enabled. For a custom domain, the first
deploy also creates or updates the Cloudflare DNS record and certificate, which can take
a few minutes.

Do not change `new_sqlite_classes` to `new_classes`: the DO uses `ctx.storage.sql` and
cannot be converted in place. For schema changes, add a new migration tag instead of
editing an applied one.

### 5. Verify production

```bash
curl -i https://rh.example.com/health
RH_API_URL=https://rh.example.com make smoke
make worker-logs          # optional: wrangler tail
```

`/health` returns `500 config_error` until both secrets are valid. `make smoke` posts one
reading with the first device in `RH_DEVICE_IDS` and then checks devices and history. It
needs real tokens in `.env`.

### 6. Flash firmware

```bash
make secrets DEVICE=garage
make upload DEVICE=garage          # auto-detects /dev/ttyUSB* or /dev/ttyACM*
make monitor
```

`PORT` is optional: the Makefile prefers `/dev/serial/by-id/*` links and otherwise picks
the first `ttyUSB*`/`ttyACM*`/`ttyCH343USB*` device. `make ports` lists what is attached.
If no port is found, `make upload` stops with a hardware checklist instead of an esptool
traceback — in practice that means a charge-only USB cable, a dead port, or a board that
never enumerated. `secrets.h` embeds WiFi credentials, `RH_API_URL`, the device id, and
that device's token. Regenerate and reflash whenever any of those change. Repeat for each
device.

### 7. Dashboard

Run the dashboard locally against the deployed Worker. `make web-dev` proxies to the
`RH_API_URL` in `.env`:

```bash
make web-dev
```

To point it at a local Worker instead, override the target:

```bash
RH_API_URL=http://localhost:8787 make web-dev
```

Vite prints the active target (`[rh-monitor] proxying /api to ...`) at startup. The proxy
reads `RH_READ_TOKEN` from `.env` and adds it upstream, so the token never reaches browser
JavaScript. `make web-build` produces static files in `web/dist/`, but a static host needs
an equivalent `/api` proxy that injects the read token; the repository does not include a
production web deployment target.

### Ongoing operations

- **Code or behavior changes:** `make worker-deploy`.
- **Device or device-token changes:** edit `.env`, then `make worker-secrets`, regenerate
  firmware headers, and reflash. `make dev-vars` only updates local dev.
- **Read-token changes:** `make worker-secrets`, then restart `make web-dev` so the proxy
  reloads it.
- **Logs:** `make worker-logs`.
- **Rollback:** `npx wrangler rollback` in `worker/`, or redeploy a known-good commit
  with `make worker-deploy`.
- **Backups:** export CSV through the API before retention prunes old rows.
- **Custom domain failures:** remove a conflicting proxied DNS record for the host and
  redeploy; confirm the Worker is healthy on its `workers.dev` URL first.

See [Operations](docs/OPERATIONS.md) for the full runbook, token rotation, exports, and
troubleshooting.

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
