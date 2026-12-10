# Operations

Runbook for deploying, changing, and recovering the RH Monitor stack. The repo-root
`.env` is the source of truth; everything else is generated from it.

## 1. First-time setup

```bash
git clone <repo> rh-monitor
cd rh-monitor
make setup
$EDITOR .env          # WiFi SSID/password, device names, RH_API_URL
```

`make setup`:

1. Creates `.env` from `.env.example` with fresh random tokens (if absent).
2. Installs Worker and web dependencies.
3. Installs PlatformIO (`pio`) if it is not already on `PATH`.
4. Generates `worker/.dev.vars`.

Use `SKIP_PIO=1 make setup` on a Worker/web-only machine.

It does **not** generate `firmware/src/secrets.h`, because that requires real WiFi
credentials. Run `make secrets DEVICE=<id>` after editing `.env`.

Verify the local stack before touching production:

```bash
make worker-dev
RH_API_URL=http://localhost:8787 make smoke   # separate terminal
RH_API_URL=http://localhost:8787 make web-dev
```

## 2. Deploying the Worker

### Prerequisites

- Cloudflare account with the `example.com` zone active.
- `npx wrangler login`, or `CLOUDFLARE_API_TOKEN` with Workers Scripts + zone permissions.
- `RH_API_URL=https://rh.example.com` in `.env`.

### Deploy

```bash
make worker-secrets    # RH_DEVICES + RH_READ_TOKEN
make worker-deploy     # wrangler deploy --domain rh.example.com
curl -fsS https://rh.example.com/health
RH_API_URL=https://rh.example.com make smoke
```

`make worker-secrets` must be re-run whenever a device or token changes. It validates
the whole registry before talking to Cloudflare.

`make worker-deploy` passes the behavior vars from `.env` with `--var`, creates/updates
the `RhMonitor` SQLite Durable Object, and attaches the custom domain. The first deploy
uses the `v1` migration in `worker/wrangler.toml`.

### If the custom domain does not work

- `rh.example.com` must not have a conflicting proxied DNS record. Workers
  Custom Domains create the required record; remove a stale A/AAAA/CNAME first.
- A `302` from `/health` usually means another service or redirect rule owns the host.
  Check **Workers Routes**, **Bulk Redirects**, and the DNS record.
- Certificate issuance can take a few minutes after the first deploy.
- Confirm the Worker is healthy on its `workers.dev` URL before debugging DNS.

## 3. Adding a device

1. Pick an id matching `^[a-z][a-z0-9_-]{0,31}$` (e.g. `attic`).
2. Add it to `.env`:

   ```dotenv
   RH_DEVICE_IDS="garage,basement,attic"
   RH_NAME_ATTIC="Attic"
   RH_TOKEN_ATTIC="<openssl rand -hex 24>"
   ```

3. Regenerate local config and production secrets:

   ```bash
   make dev-vars
   make worker-secrets
   ```

4. Generate the firmware header and flash that board:

   ```bash
   make secrets DEVICE=attic
   make upload DEVICE=attic          # PORT is auto-detected
   make ports                        # if nothing is detected
   ```

   If `make upload` reports no serial device, the board is not enumerating: use a USB
   **data** cable, try another port, and confirm `sudo dmesg | tail` shows
   `ch341-uart converter now attached to ttyUSB0` after replugging.

5. The device appears in `/api/v1/devices` immediately (registry entry with no readings)
   and in the dashboard on the next poll.

Rotating a device token is the same flow with a new `RH_TOKEN_<ID>` value: update `.env`,
run `make worker-secrets`, regenerate `secrets.h`, and reflash. The old token stops
working as soon as the new secret version is live.

## 4. Rotating the read token

The read token is used by the local dashboard (through the Vite proxy) and by any manual
`curl` scripts. It cannot write readings.

1. Generate and update `RH_READ_TOKEN` in `.env`.
2. `make worker-secrets`.
3. Restart `make web-dev` (the proxy reads the token at startup).
4. Update any saved `curl` commands or scripts.

Devices do not need reflashing when only the read token changes.

## 5. Backups and export

The Durable Object SQLite database is managed by Cloudflare; there is no direct file to
copy. Use the CSV endpoint for portable exports:

```bash
curl -fsS \
  -H "Authorization: Bearer $RH_READ_TOKEN" \
  "https://rh.example.com/api/v1/readings/export.csv?device_id=garage&from=1764547200&to=1767225600" \
  -o garage.csv
```

- Maximum 100,000 rows per export; narrow `from`/`to` for longer ranges.
- CSV columns: `ts,iso_time,temperature_c,temperature_f,humidity`.
- `iso_time` is UTC; `ts` is Unix seconds.
- Retention deletes rows older than `RH_RETENTION_DAYS` (default 180). Export before the
  window closes if you need a permanent archive.
- The simulator and smoke test create test rows; export or delete them if they pollute a
  production device's history.

## 6. Retention and storage

Retention runs on a DO alarm every 24 hours and deletes rows older than
`RH_RETENTION_DAYS` (1–3650, default 180). Alarms are best effort: a missed alarm only
delays pruning, and the next alarm catches up.

To change retention:

```bash
# edit RH_RETENTION_DAYS in .env, then
make worker-deploy
```

The new value takes effect on the next alarm or the next request that loads the DO
configuration. Lowering retention can delete history on the next prune, so export first.

## 7. Monitoring and logs

```bash
make worker-logs                         # wrangler tail
curl -fsS https://rh.example.com/health
```

Firmware logs are on serial at 115200 baud (`make monitor`). A healthy device logs a
`201` (or `200 duplicate`) roughly every interval. Repeated `5xx`/timeout lines indicate
network or Worker trouble; `401`/`403` indicates a token/role mistake.

Useful checks:

- `/health` returns `200` and `{"status":"ok"}`.
- `/api/v1/devices` shows `online: true` and a recent `last_seen_s`.
- The dashboard chart has data for the selected range.
- No unexpected `429` or `500 config_error` responses in `wrangler tail`.

## 8. Local reset

```bash
# Stop make worker-dev, then:
rm -rf worker/.wrangler

# Remove generated secrets/config (never commit them):
rm -f worker/.dev.vars firmware/src/secrets.h .env
make setup
```

Deleting `.env` generates **new** tokens; any flashed device and the production Worker
must be updated (`make worker-secrets`, `make secrets`, reflash). If you only want to
clear local history, remove `worker/.wrangler` and stop there.

Deleting production data is a separate action; the dashboard and API have no delete
endpoint. Re-deploying does not clear the DO. If a destructive reset is ever required,
delete the Durable Object storage through Cloudflare's tooling only after exporting.

## 9. Rollback

- **Worker code:** use `wrangler rollback` in `worker/` or redeploy a known-good commit
  with `make worker-deploy`.
- **Secrets:** `make worker-secrets` from the previous `.env` backup (or re-enter the old
  tokens with `wrangler secret put`).
- **Firmware:** reflash the previous `secrets.h`/build.
- **Migrations:** never edit an applied migration in place. Add a new migration tag for
  schema changes. SQLite-backed DO classes cannot be converted to key-value classes in
  place.

## 10. Troubleshooting matrix

| Symptom | Likely cause | Action |
|---|---|---|
| `/health` 500 `config_error` | Missing/short/placeholder secret | `make worker-secrets`, check `wrangler secret list` |
| `/health` 302 | DNS/redirect owns the host | Remove conflicting record, check routes |
| Device 401 | Token mismatch | Regenerate `secrets.h`, reflash |
| Device 403 | Read token flashed as device token | Generate the device token, reflash |
| Device 429 | Interval too short / retry storm | Check `RH_INTERVAL_SECONDS`, firmware logs |
| Dashboard 401 | Vite proxy lacks the token | `make dev-vars`, restart `make web-dev` |
| Dashboard 500 / ECONNREFUSED | No Worker at the Vite proxy target | `make web-dev` uses `RH_API_URL` from `.env`; start `make worker-dev` or set `RH_API_URL=http://localhost:8787` |
| Chart gaps | Device offline or network outage | Check online state and serial logs |
| History 400 | Bad range or raw rows > `max_points` | Use `bucket=auto` or narrow the range |
| Data older than expected | Retention or simulator rows | Check `RH_RETENTION_DAYS`; export CSV |
