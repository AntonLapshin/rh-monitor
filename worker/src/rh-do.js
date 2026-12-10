// RhMonitor Durable Object — the single source of truth for readings.
//
// One instance (id from name "monitor") owns all devices. Requests are short
// (devices POST and disconnect; the web polls only while open), so there is
// no long-poll and no billable idle duration.
import * as store from "./store.js";
import { parseConfig } from "./config.js";

const RATE_LIMIT = 120;
const RATE_WINDOW_S = 60;
const MAX_BODY_BYTES = 4096;
const MAX_EXPORT_ROWS = 100000;
const MAX_RANGE_S = 366 * 86400;
const DEFAULT_RANGE_S = 86400;
const PRUNE_INTERVAL_S = 86400;
const NICE_BUCKETS = [60, 120, 300, 600, 1800, 3600, 7200, 21600, 43200, 86400];

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function toF(celsius) {
  return round2((celsius * 9) / 5 + 32);
}

function isPrintableId(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function chooseBucket(rangeS, maxPoints) {
  const range = Math.max(1, rangeS);
  for (const bucket of NICE_BUCKETS) {
    if (Math.ceil(range / bucket) <= maxPoints) return bucket;
  }
  return NICE_BUCKETS[NICE_BUCKETS.length - 1];
}

function validateReading(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "request body must be a JSON object";
  }
  if (!isPrintableId(body.reading_id)) {
    return "reading_id: must be 1-64 printable ASCII characters without whitespace";
  }
  if (typeof body.temperature_c !== "number" || !Number.isFinite(body.temperature_c)) {
    return "temperature_c: must be a finite number";
  }
  if (body.temperature_c < -50 || body.temperature_c > 80) {
    return "temperature_c: must be between -50 and 80";
  }
  if (typeof body.humidity !== "number" || !Number.isFinite(body.humidity)) {
    return "humidity: must be a finite number";
  }
  if (body.humidity < 0 || body.humidity > 100) {
    return "humidity: must be between 0 and 100";
  }

  let sensor = null;
  if (body.sensor !== undefined && body.sensor !== null) {
    if (typeof body.sensor !== "string") return "sensor: must be a string";
    sensor = body.sensor.trim();
    if (sensor.length < 1 || sensor.length > 32) return "sensor: must be 1-32 characters";
  }

  let intervalS = 60;
  if (body.interval_s !== undefined && body.interval_s !== null) {
    if (!Number.isInteger(body.interval_s) || body.interval_s < 10 || body.interval_s > 3600) {
      return "interval_s: must be an integer between 10 and 3600";
    }
    intervalS = body.interval_s;
  }

  let rssi = null;
  if (body.rssi !== undefined && body.rssi !== null) {
    if (!Number.isInteger(body.rssi) || body.rssi < -127 || body.rssi > 0) {
      return "rssi: must be an integer between -127 and 0";
    }
    rssi = body.rssi;
  }

  let fw = null;
  if (body.fw !== undefined && body.fw !== null) {
    if (typeof body.fw !== "string") return "fw: must be a string";
    fw = body.fw.trim();
    if (fw.length < 1 || fw.length > 16) return "fw: must be 1-16 characters";
  }

  return {
    readingId: body.reading_id,
    temperatureC: round2(body.temperature_c),
    humidity: round2(body.humidity),
    sensor,
    intervalS,
    rssi,
    fw,
  };
}

function readingView(row) {
  const c = round2(row.temperature_c);
  return {
    ts: Math.floor(Number(row.ts)),
    temperature_c: c,
    temperature_f: toF(c),
    humidity: round2(row.humidity),
    sensor: row.sensor ?? null,
    rssi: row.rssi === null || row.rssi === undefined ? null : Number(row.rssi),
    fw: row.fw ?? null,
  };
}

export class RhMonitor {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
    this.sql = ctx.storage.sql;
    this.config = parseConfig(this.env);
    this.limiter = new Map(); // device id -> [epoch seconds]
    this.loaded = false;
  }

  // -- persistence ---------------------------------------------------------
  ensureLoaded(now) {
    if (this.loaded) return;
    store.ensureSchema(this.sql);
    store.syncDevices(this.sql, this.config.devices, now);
    this.loaded = true;
    this.armPruneAlarm(now);
  }

  armPruneAlarm(now) {
    try {
      const setAlarm = this.ctx && this.ctx.storage && this.ctx.storage.setAlarm;
      if (typeof setAlarm === "function") {
        setAlarm.call(this.ctx.storage, Math.floor((now + PRUNE_INTERVAL_S) * 1000));
      }
    } catch (_) {
      // Best effort. A missed alarm only delays retention.
    }
  }

  async alarm() {
    const now = Date.now() / 1000;
    this.ensureLoaded(now);
    store.pruneBefore(this.sql, now - this.config.retentionDays * 86400);
    this.armPruneAlarm(now);
  }

  // -- rate limit ----------------------------------------------------------
  allowRead(deviceId, now) {
    const cutoff = now - RATE_WINDOW_S;
    const kept = (this.limiter.get(deviceId) || []).filter((t) => t > cutoff);
    if (kept.length >= RATE_LIMIT) {
      this.limiter.set(deviceId, kept);
      return false;
    }
    kept.push(now);
    this.limiter.set(deviceId, kept);
    return true;
  }

  // -- routing -------------------------------------------------------------
  async fetch(request) {
    const url = new URL(request.url);
    const role = request.headers.get("x-rh-role");
    const now = Date.now() / 1000;
    this.ensureLoaded(now);

    if (role === "device") {
      const deviceId = request.headers.get("x-rh-device") || "";
      if (!this.config.devicesById.has(deviceId)) {
        return jsonResponse(
          { error: "invalid_token", detail: "missing or invalid bearer token" },
          401,
        );
      }
      if (url.pathname === "/api/v1/readings" && request.method === "POST") {
        return this.handleIngest(request, deviceId, now);
      }
      return jsonResponse({ error: "forbidden", detail: "devices may only post readings" }, 403);
    }

    if (role === "viewer") {
      if (url.pathname === "/api/v1/readings" && request.method === "POST") {
        return jsonResponse({ error: "forbidden", detail: "write access requires a device token" }, 403);
      }
      if (url.pathname === "/api/v1/devices") {
        if (request.method !== "GET") {
          return jsonResponse(
            { error: "method_not_allowed", detail: "GET only" },
            405,
            { Allow: "GET" },
          );
        }
        return this.handleDevices(now);
      }
      if (url.pathname === "/api/v1/readings") {
        if (request.method !== "GET") {
          return jsonResponse(
            { error: "method_not_allowed", detail: "GET only" },
            405,
            { Allow: "GET" },
          );
        }
        return this.handleReadings(url, now);
      }
      if (url.pathname === "/api/v1/readings/export.csv") {
        if (request.method !== "GET") {
          return jsonResponse(
            { error: "method_not_allowed", detail: "GET only" },
            405,
            { Allow: "GET" },
          );
        }
        return this.handleExport(url, now);
      }
      return jsonResponse({ error: "not_found", detail: "unknown endpoint" }, 404);
    }

    return jsonResponse(
      { error: "invalid_token", detail: "missing or invalid bearer token" },
      401,
    );
  }

  // -- ingest --------------------------------------------------------------
  async handleIngest(request, deviceId, now) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
      return jsonResponse(
        { error: "payload_too_large", detail: `request body must be at most ${MAX_BODY_BYTES} bytes` },
        413,
      );
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch (_) {
      return jsonResponse(
        { error: "validation_error", detail: "request body must be JSON" },
        400,
      );
    }
    const parsed = validateReading(body);
    if (typeof parsed === "string") {
      return jsonResponse({ error: "validation_error", detail: parsed }, 400);
    }

    // Duplicates are idempotent and do not consume rate-limit budget.
    const existing = store.findReading(this.sql, deviceId, parsed.readingId);
    if (existing) {
      store.touchDevice(this.sql, deviceId, now, parsed.intervalS);
      return jsonResponse(
        {
          ok: true,
          device_id: deviceId,
          reading_id: parsed.readingId,
          ts: Math.floor(Number(existing.ts)),
          temperature_c: round2(existing.temperature_c),
          temperature_f: toF(existing.temperature_c),
          humidity: round2(existing.humidity),
          duplicate: true,
        },
        200,
      );
    }

    if (!this.allowRead(deviceId, now)) {
      return jsonResponse(
        {
          error: "rate_limited",
          detail: `at most ${RATE_LIMIT} readings per minute per device`,
        },
        429,
        { "Retry-After": "60" },
      );
    }

    const { row, duplicate } = store.insertReading(this.sql, {
      deviceId,
      readingId: parsed.readingId,
      ts: now,
      temperatureC: parsed.temperatureC,
      humidity: parsed.humidity,
      sensor: parsed.sensor,
      rssi: parsed.rssi,
      fw: parsed.fw,
    });
    store.touchDevice(this.sql, deviceId, now, parsed.intervalS);

    return jsonResponse(
      {
        ok: true,
        device_id: deviceId,
        reading_id: parsed.readingId,
        ts: Math.floor(Number(row.ts)),
        temperature_c: round2(row.temperature_c),
        temperature_f: toF(row.temperature_c),
        humidity: round2(row.humidity),
        duplicate,
      },
      duplicate ? 200 : 201,
    );
  }

  // -- reads ---------------------------------------------------------------
  handleDevices(now) {
    const devices = this.config.devices.map((device) => {
      const state = store.getDevice(this.sql, device.id) || {
        last_seen: 0,
        expected_interval_s: 60,
      };
      const lastSeen = Number(state.last_seen) || 0;
      const interval = Number(state.expected_interval_s) || 60;
      const latest = store.latestForDevice(this.sql, device.id);
      const online =
        lastSeen > 0 &&
        now - lastSeen <= Math.max(3 * interval, this.config.onlineWindowS);
      return {
        id: device.id,
        name: device.name,
        online,
        last_seen: lastSeen > 0 ? Math.floor(lastSeen) : null,
        last_seen_s: lastSeen > 0 ? Math.max(0, Math.floor(now - lastSeen)) : null,
        expected_interval_s: interval,
        latest: latest ? readingView(latest) : null,
        // +1 so a reading inserted in this same millisecond is counted
        // (the history queries use an exclusive upper bound).
        readings_24h: store.countReadings(this.sql, device.id, now - 86400, now + 1),
      };
    });

    return jsonResponse({
      devices,
      server_time: Math.floor(now),
    });
  }

  parseRange(url, now) {
    const fromRaw = url.searchParams.get("from");
    const toRaw = url.searchParams.get("to");
    const from = fromRaw === null || fromRaw === "" ? Math.floor(now - DEFAULT_RANGE_S) : Number(fromRaw);
    // Default upper bound is inclusive of "now": ceil so the just-stored
    // reading (ts has sub-second precision) is not excluded.
    const to = toRaw === null || toRaw === "" ? Math.ceil(now) : Number(toRaw);
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      throw new Error("from/to: must be Unix seconds");
    }
    const f = Math.floor(from);
    const t = Math.floor(to);
    if (f >= t) throw new Error("from must be less than to");
    if (t - f > MAX_RANGE_S) throw new Error("range must be at most 366 days");
    return { from: f, to: t };
  }

  deviceParam(url) {
    const deviceId = url.searchParams.get("device_id");
    if (!deviceId) throw new Error("device_id: required");
    const device = this.config.devicesById.get(deviceId);
    if (!device) throw new Error(`device_id: unknown device ${JSON.stringify(deviceId)}`);
    return device;
  }

  handleReadings(url, now) {
    let device;
    let range;
    let maxPoints;
    try {
      device = this.deviceParam(url);
      range = this.parseRange(url, now);
      const maxRaw = url.searchParams.get("max_points");
      maxPoints = maxRaw === null || maxRaw === "" ? 600 : Number(maxRaw);
      if (!Number.isInteger(maxPoints) || maxPoints < 10 || maxPoints > 2000) {
        throw new Error("max_points: must be an integer between 10 and 2000");
      }
    } catch (error) {
      return jsonResponse({ error: "validation_error", detail: error.message }, 400);
    }

    const bucketRaw = url.searchParams.get("bucket");
    let bucket;
    if (bucketRaw === null || bucketRaw === "" || bucketRaw === "auto") {
      bucket = chooseBucket(range.to - range.from, maxPoints);
    } else {
      bucket = Number(bucketRaw);
      if (!Number.isInteger(bucket) || bucket < 0) {
        return jsonResponse(
          { error: "validation_error", detail: "bucket: must be 'auto', 0, or a positive integer" },
          400,
        );
      }
    }

    let readings;
    if (bucket === 0) {
      const estimated = store.countReadings(this.sql, device.id, range.from, range.to);
      if (estimated > maxPoints) {
        return jsonResponse(
          {
            error: "validation_error",
            detail: `bucket=0 would return ${estimated} rows; use bucket=auto or raise max_points`,
          },
          400,
        );
      }
      readings = store.rawReadings(this.sql, device.id, range.from, range.to, maxPoints).map(
        (row) => {
          const view = readingView(row);
          return {
            ts: view.ts,
            temperature_c: view.temperature_c,
            temperature_f: view.temperature_f,
            humidity: view.humidity,
            temperature_c_min: view.temperature_c,
            temperature_c_max: view.temperature_c,
            humidity_min: view.humidity,
            humidity_max: view.humidity,
            count: 1,
          };
        },
      );
    } else {
      readings = store
        .bucketedReadings(this.sql, device.id, range.from, range.to, bucket)
        .map((row) => ({
          ts: Math.floor(Number(row.bucket_ts)),
          temperature_c: round2(row.temperature_c),
          temperature_f: toF(row.temperature_c),
          humidity: round2(row.humidity),
          temperature_c_min: round2(row.temperature_c_min),
          temperature_c_max: round2(row.temperature_c_max),
          humidity_min: round2(row.humidity_min),
          humidity_max: round2(row.humidity_max),
          count: Number(row.n),
        }));
    }

    return jsonResponse({
      device: { id: device.id, name: device.name },
      from: range.from,
      to: range.to,
      bucket,
      readings,
      count: readings.length,
      truncated: false,
      server_time: Math.floor(now),
    });
  }

  handleExport(url, now) {
    let device;
    let range;
    try {
      device = this.deviceParam(url);
      range = this.parseRange(url, now);
    } catch (error) {
      return jsonResponse({ error: "validation_error", detail: error.message }, 400);
    }

    const total = store.countReadings(this.sql, device.id, range.from, range.to);
    if (total > MAX_EXPORT_ROWS) {
      return jsonResponse(
        {
          error: "validation_error",
          detail: `export would return ${total} rows; narrow from/to (max ${MAX_EXPORT_ROWS})`,
        },
        400,
      );
    }
    const rows = store.rawReadings(this.sql, device.id, range.from, range.to, MAX_EXPORT_ROWS);
    const lines = ["ts,iso_time,temperature_c,temperature_f,humidity"];
    for (const row of rows) {
      const c = round2(row.temperature_c);
      const h = round2(row.humidity);
      lines.push(
        `${Math.floor(Number(row.ts))},${new Date(Number(row.ts) * 1000).toISOString()},` +
          `${c.toFixed(2)},${toF(c).toFixed(2)},${h.toFixed(2)}`,
      );
    }
    return new Response(`${lines.join("\n")}\n`, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="rh-${device.id}-${range.from}-${range.to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }
}
