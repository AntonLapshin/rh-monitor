// Environment parsing/validation for the RH Monitor Worker and Durable Object.
//
// The Worker fails closed (500 config_error) on every request when the
// device registry or read token is missing, duplicated, too short, or still
// a placeholder. The DO calls the same helpers so its unit tests and direct
// request path validate identically.
export const VERSION = "1.0.0";
export const DEVICE_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const MIN_TOKEN_LEN = 32;
const PLACEHOLDER_RE = /^(REPLACE|CHANGEME|YOUR-)/i;
const MAX_DEVICE_NAME = 64;

export class ConfigError extends Error {}

function asString(value) {
  return value === undefined || value === null ? "" : String(value);
}

function validToken(token, label) {
  if (!token) throw new ConfigError(`missing ${label}`);
  if (PLACEHOLDER_RE.test(token)) {
    throw new ConfigError(`${label} is still a placeholder; set a real secret`);
  }
  if (token.length < MIN_TOKEN_LEN) {
    throw new ConfigError(`${label} must be at least ${MIN_TOKEN_LEN} characters`);
  }
  if (/\s/.test(token)) throw new ConfigError(`${label} must not contain whitespace`);
  return token;
}

function intEnv(env, key, fallback, low, high) {
  const raw = asString(env[key]).trim();
  if (!raw) return fallback;
  if (!/^-?\d+$/.test(raw)) throw new ConfigError(`${key} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < low || value > high) {
    throw new ConfigError(`${key} must be between ${low} and ${high}`);
  }
  return value;
}

function parseCors(raw) {
  return asString(raw)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function parseDevices(raw) {
  let registry;
  try {
    registry = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (_) {
    throw new ConfigError("RH_DEVICES must be valid JSON");
  }
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    throw new ConfigError("RH_DEVICES must be a JSON object keyed by device id");
  }
  const entries = Object.entries(registry);
  if (entries.length === 0) throw new ConfigError("RH_DEVICES is empty");

  const devices = [];
  const seenTokens = new Map();
  for (const [id, value] of entries) {
    if (!DEVICE_ID_RE.test(id)) {
      throw new ConfigError(
        `RH_DEVICES has invalid device id ${JSON.stringify(id)} ` +
          "(must match ^[a-z][a-z0-9_-]{0,31}$)",
      );
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new ConfigError(`RH_DEVICES[${id}] must be an object with name and token`);
    }
    const name = asString(value.name).trim();
    if (!name) throw new ConfigError(`RH_DEVICES[${id}].name is required`);
    if (name.length > MAX_DEVICE_NAME) {
      throw new ConfigError(`RH_DEVICES[${id}].name must be at most ${MAX_DEVICE_NAME} characters`);
    }
    const token = validToken(asString(value.token).trim(), `RH_DEVICES[${id}].token`);
    if (seenTokens.has(token)) {
      throw new ConfigError(`RH_DEVICES[${id}].token must differ from ${seenTokens.get(token)}`);
    }
    seenTokens.set(token, `RH_DEVICES[${id}].token`);
    devices.push({ id, name, token });
  }
  return devices;
}

export function parseConfig(env) {
  const devices = parseDevices(env.RH_DEVICES);
  const readToken = validToken(asString(env.RH_READ_TOKEN).trim(), "RH_READ_TOKEN");
  const matching = devices.find((device) => device.token === readToken);
  if (matching) {
    throw new ConfigError(`RH_READ_TOKEN must differ from RH_DEVICES[${matching.id}].token`);
  }
  return {
    devices,
    devicesById: new Map(devices.map((device) => [device.id, device])),
    readToken,
    retentionDays: intEnv(env, "RH_RETENTION_DAYS", 180, 1, 3650),
    onlineWindowS: intEnv(env, "RH_ONLINE_WINDOW_SECONDS", 180, 30, 86400),
    corsOrigins: parseCors(env.RH_CORS_ORIGINS),
  };
}

/** Returns an error message, or null when the config is usable. */
export function validateConfig(env) {
  try {
    parseConfig(env);
    return null;
  } catch (error) {
    return error instanceof ConfigError ? error.message : String(error);
  }
}
