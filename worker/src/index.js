// RH Monitor Worker entry: config validation, Bearer auth, routing to the
// RhMonitor Durable Object, and optional CORS for direct browser access.
//
// Normal local development does not use CORS at all: the Vite proxy injects
// the read token server-side and calls the Worker same-origin. The allow-list
// exists for the optional direct mode documented in worker/README.md.
import { RhMonitor } from "./rh-do.js";
import { parseConfig, validateConfig, VERSION } from "./config.js";

export { RhMonitor };

const PATH_ROLES = {
  "/api/v1/readings": { POST: "device" },
  "/api/v1/devices": { GET: "viewer" },
  "/api/v1/readings/export.csv": { GET: "viewer" },
};
// /api/v1/readings is also a viewer GET; keep the two method tables explicit.
const READINGS_GET = "viewer";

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

/** Constant-time string compare (no crypto.subtle needed). */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function resolveAuth(authorization, config) {
  if (!authorization) return null;
  const parts = authorization.split(/\s+/, 2);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer") return null;
  const token = parts[1].trim();
  if (!token) return null;

  let result = null;
  // Compare against every candidate; there is no early return.
  for (const device of config.devices) {
    if (safeEqual(token, device.token)) result = { type: "device", id: device.id };
  }
  if (safeEqual(token, config.readToken)) result = { type: "viewer" };
  return result;
}

function corsHeaders(request, origins) {
  const origin = request.headers.get("Origin");
  if (!origin || !origins.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function withCors(response, cors) {
  if (Object.keys(cors).length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function allowedMethods(pathname) {
  if (pathname === "/api/v1/readings") return ["GET", "POST"];
  const methods = PATH_ROLES[pathname];
  return methods ? Object.keys(methods) : null;
}

function roleFor(pathname, method) {
  if (pathname === "/api/v1/readings" && method === "GET") return READINGS_GET;
  const methods = PATH_ROLES[pathname];
  return methods && methods[method] ? methods[method] : null;
}

export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);

    let config = null;
    let configError = null;
    try {
      config = parseConfig(env);
    } catch (error) {
      configError = error.message || String(error);
    }
    const cors = config ? corsHeaders(request, config.corsOrigins) : {};

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/v1/")) {
      if (configError) {
        return jsonResponse({ error: "config_error", detail: configError }, 500, cors);
      }
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/health" || url.pathname === "/api/v1/health") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed", detail: "GET only" }, 405, {
          ...cors,
          Allow: "GET",
        });
      }
      if (configError) {
        return jsonResponse({ error: "config_error", detail: configError }, 500, cors);
      }
      return jsonResponse({ status: "ok", version: VERSION }, 200, cors);
    }

    if (!url.pathname.startsWith("/api/v1/")) {
      return jsonResponse({ error: "not_found", detail: "unknown endpoint" }, 404, cors);
    }
    if (configError) {
      return jsonResponse({ error: "config_error", detail: configError }, 500, cors);
    }

    const auth = resolveAuth(request.headers.get("Authorization"), config);
    if (!auth) {
      return jsonResponse(
        { error: "invalid_token", detail: "missing or invalid bearer token" },
        401,
        cors,
      );
    }

    const methods = allowedMethods(url.pathname);
    if (!methods) {
      return jsonResponse({ error: "not_found", detail: "unknown endpoint" }, 404, cors);
    }
    if (!methods.includes(request.method)) {
      return jsonResponse(
        { error: "method_not_allowed", detail: `${methods.join(", ")} only` },
        405,
        { ...cors, Allow: methods.join(", ") },
      );
    }

    const requiredRole = roleFor(url.pathname, request.method);
    if (requiredRole !== auth.type) {
      return jsonResponse(
        { error: "forbidden", detail: `this token may not ${request.method} ${url.pathname}` },
        403,
        cors,
      );
    }

    const headers = new Headers(request.headers);
    // Never trust client-supplied internal headers.
    headers.delete("x-rh-role");
    headers.delete("x-rh-device");
    headers.delete("authorization");
    headers.set("x-rh-role", auth.type);
    headers.set("x-rh-device", auth.type === "device" ? auth.id : "");

    const stub = env.RH_MONITOR.get(env.RH_MONITOR.idFromName("monitor"));
    const response = await stub.fetch(new Request(request, { headers }));
    return withCors(response, cors);
  },
};

// Re-exported for tests that assert the same config checks the Worker uses.
export { validateConfig };
