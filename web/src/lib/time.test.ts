import { describe, expect, it } from "vitest";
import { formatAgeSeconds, formatBucket, rangeSeconds, rangeWindow } from "./time";

describe("range presets", () => {
  it("maps ids to the documented windows", () => {
    expect(rangeSeconds("1h")).toBe(3600);
    expect(rangeSeconds("6h")).toBe(6 * 3600);
    expect(rangeSeconds("24h")).toBe(86400);
    expect(rangeSeconds("7d")).toBe(7 * 86400);
    expect(rangeSeconds("30d")).toBe(30 * 86400);
  });

  it("rounds the upper bound up so a just-stored reading is included", () => {
    expect(rangeWindow("1h", 1_800_000_000_400)).toEqual({
      from: 1_800_000_001 - 3600,
      to: 1_800_000_001,
    });
  });

  it("produces an exact window for whole seconds", () => {
    const { from, to } = rangeWindow("24h", 1_800_000_000_000);
    expect(to - from).toBe(86400);
    expect(to).toBe(1_800_000_000);
  });
});

describe("formatting helpers", () => {
  it("formats bucket sizes", () => {
    expect(formatBucket(0)).toBe("0s");
    expect(formatBucket(30)).toBe("30s");
    expect(formatBucket(60)).toBe("1 min");
    expect(formatBucket(300)).toBe("5 min");
    expect(formatBucket(1800)).toBe("30 min");
    expect(formatBucket(3600)).toBe("1 h");
    expect(formatBucket(86400)).toBe("1 d");
  });

  it("formats last-seen ages", () => {
    expect(formatAgeSeconds(null)).toBe("never");
    expect(formatAgeSeconds(undefined)).toBe("never");
    expect(formatAgeSeconds(1)).toBe("just now");
    expect(formatAgeSeconds(42)).toBe("42s ago");
    expect(formatAgeSeconds(120)).toBe("2m ago");
    expect(formatAgeSeconds(2 * 3600)).toBe("2h ago");
    expect(formatAgeSeconds(3 * 86400)).toBe("3d ago");
  });
});
