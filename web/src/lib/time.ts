import { format } from "date-fns";

export type RangeId = "1h" | "6h" | "24h" | "7d" | "30d";

export type RangePreset = {
  id: RangeId;
  label: string;
  seconds: number;
};

export const RANGES: readonly RangePreset[] = [
  { id: "1h", label: "1 h", seconds: 3600 },
  { id: "6h", label: "6 h", seconds: 6 * 3600 },
  { id: "24h", label: "24 h", seconds: 24 * 3600 },
  { id: "7d", label: "7 d", seconds: 7 * 86400 },
  { id: "30d", label: "30 d", seconds: 30 * 86400 },
];

export function rangeSeconds(rangeId: RangeId): number {
  return RANGES.find((range) => range.id === rangeId)?.seconds ?? 86400;
}

export function rangeLabel(rangeId: RangeId): string {
  return RANGES.find((range) => range.id === rangeId)?.label ?? "24 h";
}

/** Unix-second window. `to` is rounded up so a just-stored reading is included. */
export function rangeWindow(
  rangeId: RangeId,
  nowMs: number = Date.now(),
): { from: number; to: number } {
  const to = Math.ceil(nowMs / 1000);
  return { from: to - rangeSeconds(rangeId), to };
}

export function formatAxisTick(timestampMs: number, range: number): string {
  const date = new Date(timestampMs);
  if (range <= 86400) return format(date, "HH:mm");
  if (range <= 7 * 86400) return format(date, "EEE HH:mm");
  return format(date, "MMM d");
}

export function formatTooltipTime(timestampSeconds: number): string {
  return format(new Date(timestampSeconds * 1000), "MMM d, HH:mm:ss");
}

export function formatAgeSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "never";
  if (seconds <= 2) return "just now";
  if (seconds < 60) return `${Math.floor(seconds)}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function formatBucket(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} d`;
}
