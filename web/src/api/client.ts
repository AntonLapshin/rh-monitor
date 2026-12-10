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

export const api = {
  devices(): Promise<DevicesResponse> {
    return fetch("/api/v1/devices", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    }).then((res) => handle<DevicesResponse>(res));
  },

  readings(params: ReadingsParams): Promise<ReadingsResponse> {
    const query = new URLSearchParams({
      device_id: params.device_id,
      from: String(params.from),
      to: String(params.to),
      bucket: String(params.bucket ?? "auto"),
      max_points: String(params.max_points ?? 600),
    });
    return fetch(`/api/v1/readings?${query.toString()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    }).then((res) => handle<ReadingsResponse>(res));
  },
};
