// Integration test: the real Worker + RhMonitor DO on workerd SQLite.
// Run with: npm run test:workers
// Fake tokens come from test-config/wrangler.test.toml.
import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";

const GARAGE = { Authorization: "Bearer test-token-garage-0000000000000001" };
const BASEMENT = { Authorization: "Bearer test-token-basement-00000000000002" };
const READ = { Authorization: "Bearer test-read-token-000000000000000001" };

async function ingest(headers, body) {
  const res = await SELF.fetch("https://rh.test/api/v1/readings", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function get(path, headers) {
  const res = await SELF.fetch(`https://rh.test${path}`, { headers });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

const reading = (id, overrides = {}) => ({
  reading_id: id,
  temperature_c: 21.4,
  humidity: 46.2,
  sensor: "DHT11",
  interval_s: 60,
  rssi: -63,
  fw: "1.0.0",
  ...overrides,
});

describe("worker + DO integration (real workerd SQLite)", () => {
  it("health is public", async () => {
    const res = await SELF.fetch("https://rh.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "1.0.0" });
  });

  it("auth and role permissions", async () => {
    expect((await get("/api/v1/devices", {})).status).toBe(401);
    expect((await get("/api/v1/devices", GARAGE)).status).toBe(403);
    expect((await ingest(READ, reading("viewer-write"))).status).toBe(403);
    expect((await get("/api/v1/nope", READ)).status).toBe(404);
  });

  it("lists configured devices", async () => {
    const res = await get("/api/v1/devices", READ);
    expect(res.status).toBe(200);
    expect(res.data.devices.map((d) => d.id)).toEqual(["garage", "basement"]);
    for (const device of res.data.devices) {
      expect(device).toHaveProperty("online");
      expect(device).toHaveProperty("latest");
      expect(device).toHaveProperty("readings_24h");
    }
  });

  it("ingests exactly once per reading_id and returns Fahrenheit", async () => {
    const first = await ingest(GARAGE, reading("int-1"));
    expect(first.status).toBe(201);
    expect(first.data).toMatchObject({
      ok: true,
      device_id: "garage",
      reading_id: "int-1",
      temperature_c: 21.4,
      temperature_f: 70.52,
      humidity: 46.2,
      duplicate: false,
    });
    expect(Number.isInteger(first.data.ts)).toBe(true);

    const duplicate = await ingest(GARAGE, reading("int-1", { temperature_c: 30 }));
    expect(duplicate.status).toBe(200);
    expect(duplicate.data.duplicate).toBe(true);
    expect(duplicate.data.ts).toBe(first.data.ts);
    expect(duplicate.data.temperature_c).toBe(21.4);
  });

  it("shows the latest reading and online state", async () => {
    const res = await get("/api/v1/devices", READ);
    const garage = res.data.devices.find((d) => d.id === "garage");
    expect(garage.online).toBe(true);
    expect(garage.latest).toMatchObject({ temperature_c: 21.4, temperature_f: 70.52 });
    expect(garage.readings_24h).toBeGreaterThanOrEqual(1);
  });

  it("validates readings before inserting", async () => {
    const before = (await get("/api/v1/devices", READ)).data.devices.find(
      (d) => d.id === "garage",
    ).readings_24h;
    const bad = await ingest(GARAGE, reading("int-bad", { temperature_c: 81 }));
    expect(bad.status).toBe(400);
    expect(bad.data.error).toBe("validation_error");
    const after = (await get("/api/v1/devices", READ)).data.devices.find(
      (d) => d.id === "garage",
    ).readings_24h;
    expect(after).toBe(before);
  });

  it("returns auto-bucketed and raw history", async () => {
    const now = Math.floor(Date.now() / 1000);
    const auto = await get(
      `/api/v1/readings?device_id=garage&from=${now - 3600}&to=${now + 60}&bucket=auto`,
      READ,
    );
    expect(auto.status).toBe(200);
    expect(auto.data.bucket).toBeGreaterThanOrEqual(60);
    expect(auto.data.count).toBe(auto.data.readings.length);
    expect(auto.data.readings.length).toBeGreaterThanOrEqual(1);
    expect(auto.data.readings[0]).toHaveProperty("temperature_f");
    expect(auto.data.truncated).toBe(false);

    const raw = await get(
      `/api/v1/readings?device_id=garage&from=${now - 3600}&to=${now + 60}&bucket=0`,
      READ,
    );
    expect(raw.status).toBe(200);
    expect(raw.data.bucket).toBe(0);
    expect(raw.data.readings.length).toBeGreaterThanOrEqual(1);
    expect(raw.data.readings[0]).toHaveProperty("count", 1);
  });

  it("rejects unknown devices and invalid ranges", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await get(`/api/v1/readings?device_id=attic&from=${now - 60}&to=${now}`, READ)).status).toBe(400);
    expect((await get(`/api/v1/readings?device_id=garage&from=${now}&to=${now}`, READ)).status).toBe(400);
  });

  it("exports CSV", async () => {
    const now = Math.floor(Date.now() / 1000);
    const res = await get(
      `/api/v1/readings/export.csv?device_id=garage&from=${now - 3600}&to=${now + 60}`,
      READ,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(String(res.data).split("\n")[0]).toBe("ts,iso_time,temperature_c,temperature_f,humidity");
  });

  it("answers CORS preflight for the configured dev origin", async () => {
    const res = await SELF.fetch("https://rh.test/api/v1/devices", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
  });
});
