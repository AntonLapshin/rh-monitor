import { describe, it, expect } from "vitest";
import { RhMonitor } from "../src/rh-do.js";
import * as store from "../src/store.js";
import {
  makeRelay,
  call,
  ingest,
  readingBody,
  devices,
  history,
  GARAGE_TOKEN,
  BASEMENT_TOKEN,
} from "./helpers.mjs";

const BASE = 1_800_000_000; // divisible by 60/300/3600

function seed(relay, id, ts, temperatureC = 21, humidity = 46) {
  relay.ensureLoaded(Date.now() / 1000);
  return store.insertReading(relay.sql, {
    deviceId: "garage",
    readingId: id,
    ts,
    temperatureC,
    humidity,
    sensor: "DHT11",
    rssi: -60,
    fw: "1.0.0",
  });
}

describe("auth at the DO boundary", () => {
  it("requires an internal role header", async () => {
    const { relay } = makeRelay();
    const res = await relay.fetch(new Request("http://test/api/v1/devices"));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("invalid_token");
  });

  it("rejects unknown device ids and unknown roles", async () => {
    const { relay } = makeRelay();
    expect((await call(relay, "/api/v1/readings", { role: "device", device: "attic" })).status).toBe(401);
    expect((await call(relay, "/api/v1/devices", { role: "web" })).status).toBe(401);
  });

  it("enforces device/viewer route permissions", async () => {
    const { relay } = makeRelay();
    expect(
      (await call(relay, "/api/v1/readings", { role: "viewer", method: "POST", body: readingBody("v-1") })).status,
    ).toBe(403);
    expect((await call(relay, "/api/v1/devices", { role: "device", device: "garage" })).status).toBe(403);
    expect((await call(relay, "/api/v1/nope", { role: "viewer" })).status).toBe(404);
    expect((await call(relay, "/api/v1/devices", { role: "viewer", method: "POST" })).status).toBe(405);
  });
});

describe("ingest", () => {
  it("stores a reading and returns derived Fahrenheit", async () => {
    const { relay } = makeRelay();
    const res = await ingest(relay, "garage", "g-1");
    expect(res.status).toBe(201);
    expect(res.data).toMatchObject({
      ok: true,
      device_id: "garage",
      reading_id: "g-1",
      temperature_c: 21.4,
      temperature_f: 70.52,
      humidity: 46.2,
      duplicate: false,
    });
    expect(Number.isInteger(res.data.ts)).toBe(true);
  });

  it("returns the original row for a duplicate reading_id", async () => {
    const { relay } = makeRelay();
    const first = await ingest(relay, "garage", "g-dup");
    const second = await ingest(relay, "garage", "g-dup", { temperature_c: 25 });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.data.duplicate).toBe(true);
    expect(second.data.ts).toBe(first.data.ts);
    expect(second.data.temperature_c).toBe(21.4);
    const list = await devices(relay);
    expect(list.data.devices.find((d) => d.id === "garage").readings_24h).toBe(1);
  });

  it("validates every numeric and identity field", async () => {
    const { relay } = makeRelay();
    const bad = [
      { temperature_c: -51 },
      { temperature_c: 81 },
      { humidity: -1 },
      { humidity: 101 },
      { reading_id: "" },
      { reading_id: "x".repeat(65) },
      { reading_id: "has space" },
      { interval_s: 9 },
      { interval_s: 3601 },
      { rssi: -128 },
      { rssi: 1 },
      { sensor: "" },
      { sensor: "x".repeat(33) },
      { fw: "x".repeat(17) },
    ];
    for (const [i, overrides] of bad.entries()) {
      const res = await call(relay, "/api/v1/readings", {
        role: "device",
        device: "garage",
        method: "POST",
        body: readingBody(`bad-${i}`, overrides),
      });
      expect(res.status, JSON.stringify(overrides)).toBe(400);
      expect(res.data.error).toBe("validation_error");
    }
    expect(store.countReadings(relay.sql, "garage", 0, 9e12)).toBe(0);
  });

  it("rejects non-JSON and oversized bodies", async () => {
    const { relay } = makeRelay();
    const nonJson = await relay.fetch(
      new Request("http://test/api/v1/readings", {
        method: "POST",
        headers: { "x-rh-role": "device", "x-rh-device": "garage", "Content-Type": "application/json" },
        body: "{not json",
      }),
    );
    expect(nonJson.status).toBe(400);

    const oversized = await call(relay, "/api/v1/readings", {
      role: "device",
      device: "garage",
      method: "POST",
      body: readingBody("huge", { sensor: "A".repeat(5000) }),
    });
    expect(oversized.status).toBe(413);
  });
});

describe("rate limit", () => {
  it("allows 120 new readings/minute, then 429 without consuming duplicates", async () => {
    const { relay } = makeRelay();
    for (let i = 0; i < 120; i++) {
      expect((await ingest(relay, "garage", `rate-${i}`)).status).toBe(201);
    }
    const limited = await ingest(relay, "garage", "rate-120");
    expect(limited.status).toBe(429);
    expect(limited.data.error).toBe("rate_limited");
    expect(limited.headers.get("Retry-After")).toBe("60");

    // A duplicate is still idempotent and does not consume budget.
    expect((await ingest(relay, "garage", "rate-0")).status).toBe(200);
    // The other device is unaffected.
    expect((await ingest(relay, "basement", "b-0")).status).toBe(201);
  });
});

describe("device list", () => {
  it("lists configured devices with latest/online state", async () => {
    const { relay } = makeRelay();
    const empty = await devices(relay);
    expect(empty.status).toBe(200);
    expect(empty.data.devices.map((d) => d.id)).toEqual(["garage", "basement"]);
    expect(empty.data.devices[0].latest).toBe(null);
    expect(empty.data.devices[0].online).toBe(false);
    expect(empty.data.devices[0].readings_24h).toBe(0);

    await ingest(relay, "garage", "g-live", { interval_s: 30 });
    const list = await devices(relay);
    const garage = list.data.devices.find((d) => d.id === "garage");
    const basement = list.data.devices.find((d) => d.id === "basement");
    expect(garage.online).toBe(true);
    expect(garage.expected_interval_s).toBe(30);
    expect(garage.latest).toMatchObject({
      temperature_c: 21.4,
      temperature_f: 70.52,
      humidity: 46.2,
      sensor: "DHT11",
    });
    expect(garage.readings_24h).toBe(1);
    expect(basement.online).toBe(false);
    expect(basement.latest).toBe(null);
  });

  it("uses max(3 * interval, online window) for presence", async () => {
    const { relay } = makeRelay({ RH_ONLINE_WINDOW_SECONDS: "180" });
    relay.ensureLoaded(Date.now() / 1000);
    const now = Date.now() / 1000;
    store.touchDevice(relay.sql, "garage", now - 100, 10); // 100 < 180 -> online
    store.touchDevice(relay.sql, "basement", now - 200, 10); // 200 > 180 -> offline
    const list = await devices(relay);
    expect(list.data.devices.find((d) => d.id === "garage").online).toBe(true);
    expect(list.data.devices.find((d) => d.id === "basement").online).toBe(false);
  });
});

describe("history", () => {
  it("auto-buckets to a nice bucket and bounds the response", async () => {
    const { relay } = makeRelay();
    for (let i = 0; i < 10; i++) seed(relay, `auto-${i}`, BASE + i * 300, 20 + i, 40 + i);
    const res = await history(relay, {
      device_id: "garage",
      from: BASE,
      to: BASE + 3600,
      bucket: "auto",
      max_points: 60,
    });
    expect(res.status).toBe(200);
    expect(res.data.bucket).toBe(60);
    expect(res.data.count).toBeLessThanOrEqual(60);
    expect(res.data.count).toBe(res.data.readings.length);
    expect(res.data.truncated).toBe(false);
    expect(res.data.device).toEqual({ id: "garage", name: "Garage" });
  });

  it("returns raw rows with min/max/count for bucket=0", async () => {
    const { relay } = makeRelay();
    seed(relay, "raw-1", BASE, 20);
    seed(relay, "raw-2", BASE + 60, 21);
    const res = await history(relay, {
      device_id: "garage",
      from: BASE,
      to: BASE + 3600,
      bucket: 0,
    });
    expect(res.status).toBe(200);
    expect(res.data.bucket).toBe(0);
    expect(res.data.readings.map((r) => r.temperature_c)).toEqual([20, 21]);
    expect(res.data.readings[0]).toMatchObject({
      temperature_c_min: 20,
      temperature_c_max: 20,
      humidity_min: 46,
      humidity_max: 46,
      count: 1,
    });
  });

  it("rejects raw ranges larger than max_points", async () => {
    const { relay } = makeRelay();
    for (let i = 0; i < 12; i++) seed(relay, `many-${i}`, BASE + i, 20);
    const res = await history(relay, {
      device_id: "garage",
      from: BASE,
      to: BASE + 3600,
      bucket: 0,
      max_points: 10,
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toBe("validation_error");
  });

  it("groups averages/min/max by an explicit bucket", async () => {
    const { relay } = makeRelay();
    seed(relay, "b-1", BASE, 20, 40);
    seed(relay, "b-2", BASE + 30, 22, 44);
    seed(relay, "b-3", BASE + 300, 26, 50);
    const res = await history(relay, {
      device_id: "garage",
      from: BASE,
      to: BASE + 600,
      bucket: 300,
    });
    expect(res.status).toBe(200);
    expect(res.data.readings.map((r) => r.ts)).toEqual([BASE, BASE + 300]);
    expect(res.data.readings[0]).toMatchObject({
      temperature_c: 21,
      temperature_c_min: 20,
      temperature_c_max: 22,
      humidity: 42,
      humidity_min: 40,
      humidity_max: 44,
      count: 2,
    });
  });

  it("validates parameters", async () => {
    const { relay } = makeRelay();
    const cases = [
      { from: BASE, to: BASE, bucket: "auto" },
      { from: BASE, to: BASE + 367 * 86400, bucket: "auto" },
      { from: "nope", to: BASE, bucket: "auto" },
      { from: BASE, to: BASE + 60, bucket: "auto", max_points: 9 },
      { from: BASE, to: BASE + 60, bucket: "auto", max_points: 2001 },
      { from: BASE, to: BASE + 60, bucket: -1 },
      { from: BASE, to: BASE + 60, bucket: "soon" },
    ];
    for (const params of cases) {
      const res = await history(relay, { device_id: "garage", ...params });
      expect(res.status, JSON.stringify(params)).toBe(400);
    }
    expect((await history(relay, { device_id: "attic", from: BASE, to: BASE + 60 })).status).toBe(400);
    expect((await history(relay, { from: BASE, to: BASE + 60 })).status).toBe(400);
  });
});

describe("CSV export", () => {
  it("returns raw rows with an ISO timestamp column", async () => {
    const { relay } = makeRelay();
    seed(relay, "csv-1", BASE, 21.4, 46.2);
    const res = await call(
      relay,
      `/api/v1/readings/export.csv?device_id=garage&from=${BASE}&to=${BASE + 3600}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(res.headers.get("Content-Disposition")).toMatch(/attachment/);
    const lines = String(res.data).trim().split("\n");
    expect(lines[0]).toBe("ts,iso_time,temperature_c,temperature_f,humidity");
    expect(lines[1]).toMatch(/^1800000000,2027-01-15T08:00:00\.000Z,21\.40,70\.52,46\.20$/);
  });
});

describe("retention", () => {
  it("prunes only rows older than the retention window and re-arms", async () => {
    const { relay, alarms } = makeRelay({ RH_RETENTION_DAYS: "180" });
    const now = Date.now() / 1000;
    seed(relay, "old", now - 200 * 86400, 20);
    seed(relay, "new", now - 10, 21);
    const before = alarms.length;
    await relay.alarm();
    expect(alarms.length).toBeGreaterThan(before);
    expect(store.findReading(relay.sql, "garage", "old")).toBe(null);
    expect(store.findReading(relay.sql, "garage", "new")).not.toBe(null);
  });
});

describe("constructor", () => {
  it("refuses an invalid device registry", () => {
    const { relay } = makeRelay();
    expect(() => new RhMonitor(relay.ctx, { RH_DEVICES: "{}", RH_READ_TOKEN: "x".repeat(40) })).toThrow(
      /empty/,
    );
    expect(() =>
      new RhMonitor(relay.ctx, { RH_DEVICES: "not json", RH_READ_TOKEN: "x".repeat(40) }),
    ).toThrow(/valid JSON/);
  });
});
