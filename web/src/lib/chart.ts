import type { Reading } from "../api/types";

export type ChartPoint = {
  time: number; // milliseconds, Recharts numeric X axis
  temperatureC: number | null;
  temperatureF: number | null;
  humidity: number | null;
  raw: Reading | null;
};

export function readingToPoint(reading: Reading): ChartPoint {
  return {
    time: reading.ts * 1000,
    temperatureC: reading.temperature_c,
    temperatureF: reading.temperature_f,
    humidity: reading.humidity,
    raw: reading,
  };
}

/**
 * Insert a single null point when the gap between consecutive readings is
 * larger than 2.5 buckets, so Recharts (connectNulls=false) breaks the line
 * instead of drawing a straight segment across an outage.
 */
export function insertGaps(
  readings: readonly Reading[],
  bucket: number,
): ChartPoint[] {
  if (readings.length === 0) return [];
  const step = bucket > 0 ? bucket : 60;
  const points: ChartPoint[] = [];
  let previousTs: number | null = null;

  for (const reading of readings) {
    if (previousTs !== null && reading.ts - previousTs > 2.5 * step) {
      points.push({
        time: (previousTs + step) * 1000,
        temperatureC: null,
        temperatureF: null,
        humidity: null,
        raw: null,
      });
    }
    points.push(readingToPoint(reading));
    previousTs = reading.ts;
  }
  return points;
}
