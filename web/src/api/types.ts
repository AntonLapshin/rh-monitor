// Wire types shared with the Worker API.
export type Reading = {
  ts: number; // Unix seconds
  temperature_c: number;
  temperature_f: number;
  humidity: number;
  temperature_c_min?: number;
  temperature_c_max?: number;
  humidity_min?: number;
  humidity_max?: number;
  count?: number;
};

export type LatestReading = {
  ts: number;
  temperature_c: number;
  temperature_f: number;
  humidity: number;
  sensor?: string | null;
  rssi?: number | null;
  fw?: string | null;
};

export type Device = {
  id: string;
  name: string;
  online: boolean;
  last_seen: number | null;
  last_seen_s: number | null;
  expected_interval_s: number;
  latest: LatestReading | null;
  readings_24h: number;
};

export type DevicesResponse = {
  devices: Device[];
  server_time: number;
};

export type ReadingsResponse = {
  device: { id: string; name: string };
  from: number;
  to: number;
  bucket: number;
  readings: Reading[];
  count: number;
  truncated: boolean;
  server_time: number;
};
