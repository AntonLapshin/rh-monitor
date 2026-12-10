# RH Monitor web app

Local Vite + React 18 + TypeScript dashboard for the RH Monitor Worker. It shows the
current temperature (Celsius or Fahrenheit) and relative humidity for each device, plus
a 1 h / 6 h / 24 h / 7 d / 30 d history chart.

## Run

```bash
cd ..
make dev-vars       # if worker/.dev.vars does not exist yet
make worker-dev     # terminal 1: http://localhost:8787
RH_API_URL=http://localhost:8787 make web-dev   # terminal 2: http://localhost:5173
```

Or from this directory:

```bash
npm install
npm run dev         # proxies to RH_API_URL from the repo-root .env
npm run build       # tsc --noEmit + vite build
npm test            # unit tests for units/chart/time helpers
```

The dev server proxies `/api` to `RH_API_URL`, resolved in this order: shell environment,
repo-root `.env`, then `http://localhost:8787` when unset (or still the `your-url`
placeholder). That means a plain `make web-dev` after `make worker-deploy` talks to the
deployed Worker; add the local override when developing against `make worker-dev`:

```bash
RH_API_URL=http://localhost:8787 make web-dev
RH_API_URL=https://rh.example.com npm run dev   # explicit remote target
```

Vite prints the active proxy target at startup.

`RH_READ_TOKEN` is read from `.env` as well. If it is missing, the proxy sends an empty
bearer token and the Worker returns `401`.

## Token isolation

The browser only calls relative URLs such as `/api/v1/devices`. The Vite process adds:

```http
Authorization: Bearer <RH_READ_TOKEN>
```

so the read token is **not** present in the bundled JS, browser storage, or devtools
network payloads. It is still available to anyone who can inspect the Vite process or
`.env`; this dashboard is intended for local/trusted use.

`npm run dev -- --host` exposes the proxy to the LAN. Anyone who can reach the dev server
can read your data. Only do that on a trusted network.

## Behavior

- TanStack Query polls `/devices` and `/readings` every 60 s while the tab is open, and
  refetches on window focus. The Durable Object is the source of truth; the browser keeps
  no database.
- The selected device, range, and °C/°F preference are remembered in `localStorage`.
- The range window is aligned to the minute so the query key is stable between polls.
- The chart uses `bucket=auto` from the API. `HistoryChart` inserts a single `null` point
  when the gap between readings exceeds `2.5 * bucket`, and `connectNulls={false}` makes
  outages visible instead of drawing a straight line across them.
- The tooltip shows both temperature units and humidity; bucketed points also show
  min/max and the sample count.
- On API errors, the banner appears and the last successful chart stays visible. Use
  Refresh to retry.

## Build output

`npm run build` writes `web/dist/`. The Worker does not serve this bundle; run it locally
or host the static files wherever you prefer. The app expects `/api` to be proxied to the
Worker, so a static host needs an equivalent rewrite/proxy that injects the read token.

## Troubleshooting

| Symptom | Check |
|---|---|
| `401 invalid_token` in the browser | `.env` missing `RH_READ_TOKEN`, or Vite not restarted after changing it |
| `ECONNREFUSED` / `HTTP 500` / `Failed to reach the API` | No Worker at the proxy target. Vite prints `[rh-monitor] proxying /api to <target>` at startup; start `make worker-dev` or set `RH_API_URL` to the deployed host |
| Empty chart but cards show data | Selected range has no rows; try 24 h/7 d or check retention |
| Stale data after changing devices | Hard-refresh; React Query caches for 30 s |
| Token visible in browser requests | You are bypassing the proxy (e.g. absolute `RH_API_URL` fetch); use relative `/api` URLs |

## Files

```
src/
  main.tsx                 QueryClient + app bootstrap
  App.tsx                  selection, range, polling, layout
  api/client.ts            fetch wrapper + error mapping
  api/types.ts             Reading/Device/response types
  components/              StatusBar, DeviceSelector, CurrentReadingCard,
                           HistoryChart, RangeSelector, EmptyState, ErrorBanner
  hooks/                   useDevices, useReadings
  lib/                     units, chart gap insertion, time/range helpers
  styles.css               dark dashboard styling
```
