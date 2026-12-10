// SQLite persistence for the RhMonitor Durable Object.
//
// Every function takes the `sql` object (ctx.storage.sql), so unit tests can
// run the exact same statements against node:sqlite and the integration test
// runs them against real workerd SQLite.
export const SCHEMA_VERSION = "1";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  last_seen            REAL NOT NULL DEFAULT 0,
  expected_interval_s  INTEGER NOT NULL DEFAULT 60,
  created_at           REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS readings (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id      TEXT NOT NULL REFERENCES devices(id),
  reading_id     TEXT NOT NULL,
  ts             REAL NOT NULL,
  temperature_c  REAL NOT NULL,
  humidity       REAL NOT NULL,
  sensor         TEXT,
  rssi           INTEGER,
  fw             TEXT,
  UNIQUE(device_id, reading_id)
);

CREATE INDEX IF NOT EXISTS idx_readings_device_ts
  ON readings(device_id, ts);
CREATE INDEX IF NOT EXISTS idx_readings_ts
  ON readings(ts);
`;

export const READING_COLUMNS =
  "id, device_id, reading_id, ts, temperature_c, humidity, sensor, rssi, fw";
export const DEVICE_COLUMNS = "id, name, last_seen, expected_interval_s";

function rows(cursor) {
  if (!cursor) return [];
  if (typeof cursor.toArray === "function") return cursor.toArray();
  if (Array.isArray(cursor)) return cursor;
  return [...cursor];
}

export function ensureSchema(sql) {
  sql.exec(SCHEMA);
  sql.exec(
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)",
    SCHEMA_VERSION,
  );
}

/** Insert configured devices, refreshing names but keeping runtime state. */
export function syncDevices(sql, devices, now) {
  for (const device of devices) {
    sql.exec(
      `INSERT INTO devices (id, name, last_seen, expected_interval_s, created_at)
       VALUES (?, ?, 0, 60, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
      device.id,
      device.name,
      now,
    );
  }
}

export function getDevice(sql, deviceId) {
  return rows(
    sql.exec(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE id = ?`, deviceId),
  )[0] || null;
}

export function touchDevice(sql, deviceId, now, expectedIntervalS) {
  sql.exec(
    "UPDATE devices SET last_seen = ?, expected_interval_s = ? WHERE id = ?",
    now,
    expectedIntervalS,
    deviceId,
  );
}

export function findReading(sql, deviceId, readingId) {
  return rows(
    sql.exec(
      `SELECT ${READING_COLUMNS} FROM readings WHERE device_id = ? AND reading_id = ?`,
      deviceId,
      readingId,
    ),
  )[0] || null;
}

/** Insert one reading, or return the stored row on a duplicate. */
export function insertReading(sql, reading) {
  const existing = findReading(sql, reading.deviceId, reading.readingId);
  if (existing) return { row: existing, duplicate: true };

  try {
    sql.exec(
      `INSERT INTO readings
         (device_id, reading_id, ts, temperature_c, humidity, sensor, rssi, fw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      reading.deviceId,
      reading.readingId,
      reading.ts,
      reading.temperatureC,
      reading.humidity,
      reading.sensor,
      reading.rssi,
      reading.fw,
    );
  } catch (error) {
    // The DO serializes requests, so this is only a guard against an
    // unexpected replay/race: a unique-key collision returns the original.
    const raced = findReading(sql, reading.deviceId, reading.readingId);
    if (raced) return { row: raced, duplicate: true };
    throw error;
  }

  const inserted = findReading(sql, reading.deviceId, reading.readingId);
  if (!inserted) throw new Error("inserted reading disappeared");
  return { row: inserted, duplicate: false };
}

export function latestForDevice(sql, deviceId) {
  return rows(
    sql.exec(
      `SELECT ${READING_COLUMNS} FROM readings
       WHERE device_id = ?
       ORDER BY ts DESC, id DESC
       LIMIT 1`,
      deviceId,
    ),
  )[0] || null;
}

export function countReadings(sql, deviceId, from, to) {
  const result = rows(
    sql.exec(
      "SELECT COUNT(*) AS n FROM readings WHERE device_id = ? AND ts >= ? AND ts < ?",
      deviceId,
      from,
      to,
    ),
  );
  return result.length > 0 ? Number(result[0].n) : 0;
}

export function rawReadings(sql, deviceId, from, to, limit) {
  return rows(
    sql.exec(
      `SELECT ${READING_COLUMNS} FROM readings
       WHERE device_id = ? AND ts >= ? AND ts < ?
       ORDER BY ts ASC, id ASC
       LIMIT ?`,
      deviceId,
      from,
      to,
      limit,
    ),
  );
}

export function bucketedReadings(sql, deviceId, from, to, bucket) {
  return rows(
    sql.exec(
      `SELECT CAST(ts / ? AS INTEGER) * ? AS bucket_ts,
              AVG(temperature_c) AS temperature_c,
              MIN(temperature_c) AS temperature_c_min,
              MAX(temperature_c) AS temperature_c_max,
              AVG(humidity) AS humidity,
              MIN(humidity) AS humidity_min,
              MAX(humidity) AS humidity_max,
              COUNT(*) AS n
       FROM readings
       WHERE device_id = ? AND ts >= ? AND ts < ?
       GROUP BY bucket_ts
       ORDER BY bucket_ts ASC`,
      bucket,
      bucket,
      deviceId,
      from,
      to,
    ),
  );
}

/** Delete readings older than `cutoff` (Unix seconds). */
export function pruneBefore(sql, cutoff) {
  sql.exec("DELETE FROM readings WHERE ts < ?", cutoff);
}
