import { RhMonitor } from "../src/rh-do.js";
import { fakeCtx } from "./sqlite.mjs";

export const GARAGE_TOKEN = "test-token-garage-0000000000000001";
export const BASEMENT_TOKEN = "test-token-basement-00000000000002";
export const READ_TOKEN = "test-read-token-000000000000000001";

export const TEST_ENV = {
  RH_DEVICES: JSON.stringify({
    garage: { name: "Garage", token: GARAGE_TOKEN },
    basement: { name: "Basement", token: BASEMENT_TOKEN },
  }),
  RH_READ_TOKEN: READ_TOKEN,
  RH_RETENTION_DAYS: "180",
  RH_ONLINE_WINDOW_SECONDS: "180",
  RH_CORS_ORIGINS: "http://localhost:5173",
};

export function makeRelay(overrides = {}) {
  const { ctx, sql, alarms } = fakeCtx();
  const relay = new RhMonitor(ctx, { ...TEST_ENV, ...overrides });
  return { relay, sql, alarms };
}

function request(path, { role = "viewer", device = "", method = "GET", body, headers } = {}) {
  return new Request(`http://test${path}`, {
    method,
    headers: {
      "x-rh-role": role,
      "x-rh-device": device,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(headers || {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function call(relay, path, options = {}) {
  const res = await relay.fetch(request(path, options));
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

export function readingBody(readingId, overrides = {}) {
  return {
    reading_id: readingId,
    temperature_c: 21.4,
    humidity: 46.2,
    sensor: "DHT11",
    interval_s: 60,
    rssi: -63,
    fw: "1.0.0",
    ...overrides,
  };
}

export async function ingest(relay, device, readingId, overrides = {}) {
  return call(relay, "/api/v1/readings", {
    role: "device",
    device,
    method: "POST",
    body: readingBody(readingId, overrides),
  });
}

export async function devices(relay) {
  return call(relay, "/api/v1/devices");
}

export async function history(relay, params) {
  return call(relay, `/api/v1/readings?${new URLSearchParams(params)}`);
}
