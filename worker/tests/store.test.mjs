import { describe, it, expect } from "vitest";
import * as store from "../src/store.js";
import { fakeCtx } from "./sqlite.mjs";

function setup() {
  const { sql } = fakeCtx();
  store.ensureSchema(sql);
  store.syncDevices(
    sql,
    [
      { id: "garage", name: "Garage" },
      { id: "basement", name: "Basement" },
    ],
    1000,
  );
  return sql;
}

function seed(sql, id, ts, temperatureC, humidity = 46) {
  return store.insertReading(sql, {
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

describe("schema and devices", () => {
  it("creates the schema and stores the version", () => {
    const sql = setup();
    const meta = sql.exec("SELECT key, value FROM meta").toArray();
    expect(meta).toEqual([{ key: "schema_version", value: store.SCHEMA_VERSION }]);
  });

  it("syncDevices refreshes names without clearing last_seen", () => {
    const sql = setup();
    expect(store.getDevice(sql, "garage")).toMatchObject({
      id: "garage",
      name: "Garage",
      last_seen: 0,
      expected_interval_s: 60,
    });
    store.touchDevice(sql, "garage", 500, 30);
    store.syncDevices(sql, [{ id: "garage", name: "Garage v2" }], 2000);
    expect(store.getDevice(sql, "garage")).toMatchObject({
      name: "Garage v2",
      last_seen: 500,
      expected_interval_s: 30,
    });
  });
});

describe("readings", () => {
  it("inserts once and returns the stored row on a duplicate", () => {
    const sql = setup();
    const first = seed(sql, "g-1", 100, 21.4, 46.2);
    expect(first.duplicate).toBe(false);
    expect(first.row.reading_id).toBe("g-1");
    const second = seed(sql, "g-1", 200, 99, 99);
    expect(second.duplicate).toBe(true);
    expect(Number(second.row.ts)).toBe(100);
    expect(store.countReadings(sql, "garage", 0, 1000)).toBe(1);
  });

  it("scopes idempotency to one device", () => {
    const sql = setup();
    seed(sql, "shared-id", 100, 21);
    store.insertReading(sql, {
      deviceId: "basement",
      readingId: "shared-id",
      ts: 100,
      temperatureC: 18,
      humidity: 50,
      sensor: null,
      rssi: null,
      fw: null,
    });
    expect(store.countReadings(sql, "garage", 0, 1000)).toBe(1);
    expect(store.countReadings(sql, "basement", 0, 1000)).toBe(1);
  });

  it("latestForDevice returns the newest row", () => {
    const sql = setup();
    seed(sql, "g-1", 100, 20);
    seed(sql, "g-2", 300, 22);
    seed(sql, "g-3", 200, 21);
    const latest = store.latestForDevice(sql, "garage");
    expect(latest.reading_id).toBe("g-2");
    expect(Number(latest.temperature_c)).toBe(22);
  });

  it("rawReadings filters the range, orders ascending, and honours limit", () => {
    const sql = setup();
    seed(sql, "g-1", 100, 20);
    seed(sql, "g-2", 200, 21);
    seed(sql, "g-3", 300, 22);
    const rows = store.rawReadings(sql, "garage", 150, 350, 10);
    expect(rows.map((r) => r.reading_id)).toEqual(["g-2", "g-3"]);
  });

  it("bucketedReadings averages, min/max, and counts per bucket", () => {
    const sql = setup();
    seed(sql, "g-1", 100, 20, 40);
    seed(sql, "g-2", 110, 22, 44);
    seed(sql, "g-3", 200, 26, 50);
    const rows = store.bucketedReadings(sql, "garage", 0, 400, 60);
    expect(rows.map((r) => Number(r.bucket_ts))).toEqual([60, 180]);
    expect(Number(rows[0].temperature_c)).toBeCloseTo(21, 6);
    expect(Number(rows[0].temperature_c_min)).toBe(20);
    expect(Number(rows[0].temperature_c_max)).toBe(22);
    expect(Number(rows[0].humidity)).toBeCloseTo(42, 6);
    expect(Number(rows[0].n)).toBe(2);
    expect(Number(rows[1].n)).toBe(1);
  });

  it("pruneBefore deletes only rows older than the cutoff", () => {
    const sql = setup();
    seed(sql, "g-1", 100, 20);
    seed(sql, "g-2", 200, 21);
    seed(sql, "g-3", 300, 22);
    store.pruneBefore(sql, 150);
    expect(store.rawReadings(sql, "garage", 0, 1000, 10).map((r) => r.reading_id)).toEqual([
      "g-2",
      "g-3",
    ]);
  });
});
