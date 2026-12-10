import { describe, expect, it } from "vitest";
import type { Reading } from "../api/types";
import { insertGaps, readingToPoint } from "./chart";

function reading(ts: number, temperature_c = 21.4, humidity = 46.2): Reading {
  return {
    ts,
    temperature_c,
    temperature_f: (temperature_c * 9) / 5 + 32,
    humidity,
  };
}

describe("readingToPoint", () => {
  it("converts Unix seconds to milliseconds and keeps both units", () => {
    const point = readingToPoint(reading(1_800_000_000, 20));
    expect(point.time).toBe(1_800_000_000_000);
    expect(point.temperatureC).toBe(20);
    expect(point.temperatureF).toBe(68);
    expect(point.humidity).toBe(46.2);
    expect(point.raw?.ts).toBe(1_800_000_000);
  });
});

describe("insertGaps", () => {
  it("returns an empty series for no readings", () => {
    expect(insertGaps([], 60)).toEqual([]);
  });

  it("leaves contiguous readings untouched", () => {
    const points = insertGaps([reading(100), reading(160), reading(220)], 60);
    expect(points).toHaveLength(3);
    expect(points.map((point) => point.time)).toEqual([100_000, 160_000, 220_000]);
    expect(points.every((point) => point.temperatureC !== null)).toBe(true);
  });

  it("inserts one null point when a gap exceeds 2.5 buckets", () => {
    const points = insertGaps([reading(100), reading(400)], 60);
    expect(points).toHaveLength(3);
    expect(points[1]).toMatchObject({
      time: 160_000,
      temperatureC: null,
      temperatureF: null,
      humidity: null,
      raw: null,
    });
    expect(points[2].time).toBe(400_000);
  });

  it("does not break at exactly 2.5 buckets", () => {
    const points = insertGaps([reading(100), reading(250)], 60);
    expect(points).toHaveLength(2);
  });

  it("treats bucket 0 (raw) as a 60 s step", () => {
    const points = insertGaps([reading(100), reading(400)], 0);
    expect(points).toHaveLength(3);
    expect(points[1].time).toBe(160_000);
  });

  it("preserves the input order and raw metadata", () => {
    const points = insertGaps([reading(100, 20), reading(1000, 30)], 300);
    // 900 > 2.5 * 300, so exactly one break is inserted.
    expect(points).toHaveLength(3);
    expect(points[0].raw?.temperature_c).toBe(20);
    expect(points[2].raw?.temperature_c).toBe(30);
  });
});
