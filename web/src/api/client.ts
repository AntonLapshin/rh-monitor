import type { DevicesResponse, ReadingsResponse } from "./types";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function handle<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; detail?: string };
      detail = body.detail || body.error || detail;
    } catch {
      // Keep the status-code message when the body is not JSON.
    }
    throw new ApiError(detail, response.status);
  }
  return (await response.json()) as T;
}

export type ReadingsParams = {
  device_id: string;
  from: number;
  to: number;
  bucket?: "auto" | 0 | number;
  max_points?: number;
};

async function request<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch {
    // fetch only rejects for network-level failures (dev server down, proxy
    // target unreachable). Surface that as an actionable message instead of
    // the browser's bare "Failed to fetch".
    throw new ApiError(
      "Failed to reach the API. Check the Vite proxy target (RH_API_URL) and that the Worker is running.",
      0,
    );
  }
  return handle<T>(response);
}

export const api = {
  devices(): Promise<DevicesResponse> {
    return request<DevicesResponse>("/api/v1/devices");
  },

  readings(params: ReadingsParams): Promise<ReadingsResponse> {
    const query = new URLSearchParams({
      device_id: params.device_id,
      from: String(params.from),
      to: String(params.to),
      bucket: String(params.bucket ?? "auto"),
      max_points: String(params.max_points ?? 600),
    });
    return request<ReadingsResponse>(`/api/v1/readings?${query.toString()}`);
  },
};
