import { describe, it, expect } from "vitest";
import worker, { resolveAuth, validateConfig } from "../src/index.js";
import { parseConfig } from "../src/config.js";

const GARAGE = "test-token-garage-0000000000000001";
const BASEMENT = "test-token-basement-00000000000002";
const READ = "test-read-token-000000000000000001";

const DEVICES = JSON.stringify({
  garage: { name: "Garage", token: GARAGE },
  basement: { name: "Basement", token: BASEMENT },
});

const GOOD_ENV = {
  RH_DEVICES: DEVICES,
  RH_READ_TOKEN: READ,
  RH_RETENTION_DAYS: "180",
  RH_ONLINE_WINDOW_SECONDS: "180",
  RH_CORS_ORIGINS: "http://localhost:5173",
};

function stubEnv(overrides = {}) {
  let seen = null;
  const env = {
    ...GOOD_ENV,
    RH_MONITOR: {
      idFromName: (name) => `id:${name}`,
      get: () => ({
        fetch: async (request) => {
          seen = request;
          return new Response(
            JSON.stringify({
              ok: true,
              role: request.headers.get("x-rh-role"),
              device: request.headers.get("x-rh-device"),
              authorization: request.headers.get("authorization"),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    },
    ...overrides,
  };
  return { env, seen: () => seen };
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

describe("validateConfig", () => {
  it("accepts a good registry", () => {
    expect(validateConfig(GOOD_ENV)).toBe(null);
  });

  it("rejects missing and malformed registries", () => {
    expect(validateConfig({ ...GOOD_ENV, RH_DEVICES: "" })).toMatch(/RH_DEVICES/);
    expect(validateConfig({ ...GOOD_ENV, RH_DEVICES: "not json" })).toMatch(/valid JSON/);
    expect(validateConfig({ ...GOOD_ENV, RH_DEVICES: "{}" })).toMatch(/empty/);
    expect(
      validateConfig({
        ...GOOD_ENV,
        RH_DEVICES: JSON.stringify({ "Bad Id": { name: "X", token: GARAGE } }),
      }),
    ).toMatch(/invalid device id/);
    expect(
      validateConfig({
        ...GOOD_ENV,
        RH_DEVICES: JSON.stringify({ garage: { name: "", token: GARAGE } }),
      }),
    ).toMatch(/name/);
  });

  it("rejects missing, short, placeholder, duplicate, and read-equal tokens", () => {
    expect(validateConfig({ ...GOOD_ENV, RH_READ_TOKEN: "" })).toMatch(/RH_READ_TOKEN/);
    expect(validateConfig({ ...GOOD_ENV, RH_READ_TOKEN: "short" })).toMatch(/at least 32/);
    expect(
      validateConfig({ ...GOOD_ENV, RH_READ_TOKEN: "REPLACE_WITH_openssl_rand_hex_24" }),
    ).toMatch(/placeholder/);
    expect(
      validateConfig({
        ...GOOD_ENV,
        RH_DEVICES: JSON.stringify({
          garage: { name: "Garage", token: GARAGE },
          basement: { name: "Basement", token: GARAGE },
        }),
      }),
    ).toMatch(/must differ/);
    expect(validateConfig({ ...GOOD_ENV, RH_READ_TOKEN: GARAGE })).toMatch(/must differ/);
  });

  it("validates numeric behavior vars", () => {
    expect(validateConfig({ ...GOOD_ENV, RH_RETENTION_DAYS: "soon" })).toMatch(/integer/);
    expect(validateConfig({ ...GOOD_ENV, RH_RETENTION_DAYS: "0" })).toMatch(/between/);
    expect(validateConfig({ ...GOOD_ENV, RH_ONLINE_WINDOW_SECONDS: "10" })).toMatch(/between/);
  });
});

describe("resolveAuth", () => {
  const config = parseConfig(GOOD_ENV);

  it("maps device tokens and the read token without early returns", () => {
    expect(resolveAuth(`Bearer ${GARAGE}`, config)).toEqual({ type: "device", id: "garage" });
    expect(resolveAuth(`Bearer ${BASEMENT}`, config)).toEqual({ type: "device", id: "basement" });
    expect(resolveAuth(`Bearer ${READ}`, config)).toEqual({ type: "viewer" });
  });

  it("rejects missing, malformed, and wrong tokens", () => {
    expect(resolveAuth(null, config)).toBe(null);
    expect(resolveAuth("Basic abc", config)).toBe(null);
    expect(resolveAuth("Bearer", config)).toBe(null);
    expect(resolveAuth("Bearer nope-nope-nope-nope-nope", config)).toBe(null);
  });
});

describe("worker fetch", () => {
  it("health is public and config-gated", async () => {
    const ok = await worker.fetch(new Request("http://test/health"), stubEnv().env, {});
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "ok", version: "1.0.0" });

    const bad = await worker.fetch(
      new Request("http://test/health"),
      stubEnv({ RH_READ_TOKEN: "" }).env,
      {},
    );
    expect(bad.status).toBe(500);
    expect((await bad.json()).error).toBe("config_error");
  });

  it("rejects missing and invalid tokens", async () => {
    const missing = await worker.fetch(
      new Request("http://test/api/v1/devices"),
      stubEnv().env,
      {},
    );
    expect(missing.status).toBe(401);
    expect((await missing.json()).error).toBe("invalid_token");

    const bad = await worker.fetch(
      new Request("http://test/api/v1/devices", { headers: auth("nope") }),
      stubEnv().env,
      {},
    );
    expect(bad.status).toBe(401);
  });

  it("enforces device/viewer permissions", async () => {
    const deviceReads = await worker.fetch(
      new Request("http://test/api/v1/devices", { headers: auth(GARAGE) }),
      stubEnv().env,
      {},
    );
    expect(deviceReads.status).toBe(403);

    const viewerWrites = await worker.fetch(
      new Request("http://test/api/v1/readings", {
        method: "POST",
        headers: { ...auth(READ), "Content-Type": "application/json" },
        body: "{}",
      }),
      stubEnv().env,
      {},
    );
    expect(viewerWrites.status).toBe(403);
  });

  it("forwards sanitized internal headers to the DO", async () => {
    const { env, seen } = stubEnv();
    const res = await worker.fetch(
      new Request("http://test/api/v1/readings", {
        method: "POST",
        headers: {
          ...auth(GARAGE),
          "Content-Type": "application/json",
          "x-rh-role": "viewer",
          "x-rh-device": "basement",
        },
        body: JSON.stringify({ reading_id: "x" }),
      }),
      env,
      {},
    );
    expect(res.status).toBe(200);
    const forwarded = seen();
    expect(forwarded.headers.get("x-rh-role")).toBe("device");
    expect(forwarded.headers.get("x-rh-device")).toBe("garage");
    expect(forwarded.headers.get("authorization")).toBe(null);
  });

  it("forwards viewer reads with an empty device header", async () => {
    const { env, seen } = stubEnv();
    const res = await worker.fetch(
      new Request("http://test/api/v1/devices", { headers: auth(READ) }),
      env,
      {},
    );
    expect(res.status).toBe(200);
    expect(seen().headers.get("x-rh-role")).toBe("viewer");
    expect(seen().headers.get("x-rh-device")).toBe("");
  });

  it("returns 404/405 for unknown paths and wrong methods", async () => {
    const unknown = await worker.fetch(
      new Request("http://test/api/v1/nope", { headers: auth(READ) }),
      stubEnv().env,
      {},
    );
    expect(unknown.status).toBe(404);

    const wrong = await worker.fetch(
      new Request("http://test/api/v1/devices", { method: "POST", headers: auth(READ) }),
      stubEnv().env,
      {},
    );
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("Allow")).toBe("GET");
  });

  it("answers CORS preflight for allowed origins only", async () => {
    const allowed = await worker.fetch(
      new Request("http://test/api/v1/devices", {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173" },
      }),
      stubEnv().env,
      {},
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");

    const denied = await worker.fetch(
      new Request("http://test/api/v1/devices", {
        method: "OPTIONS",
        headers: { Origin: "https://example.com" },
      }),
      stubEnv().env,
      {},
    );
    expect(denied.status).toBe(204);
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBe(null);
  });

  it("adds configured extra origins", async () => {
    const { env } = stubEnv({
      RH_CORS_ORIGINS: "http://localhost:5173, https://other.example",
    });
    const res = await worker.fetch(
      new Request("http://test/api/v1/devices", {
        method: "OPTIONS",
        headers: { Origin: "https://other.example" },
      }),
      env,
      {},
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://other.example");
  });

  it("passes CORS through on DO responses", async () => {
    const res = await worker.fetch(
      new Request("http://test/api/v1/devices", {
        headers: { ...auth(READ), Origin: "http://localhost:5173" },
      }),
      stubEnv().env,
      {},
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
  });
});
