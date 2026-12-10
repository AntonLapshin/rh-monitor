import { describe, expect, it } from "vitest";
import {
  cToF,
  fToC,
  formatHumidity,
  formatTemperature,
  formatTemperatureValue,
  unitSymbol,
} from "./units";

describe("temperature conversion", () => {
  it("matches the API's 21.4C -> 70.52F example", () => {
    expect(cToF(21.4)).toBeCloseTo(70.52, 6);
    expect(fToC(70.52)).toBeCloseTo(21.4, 6);
  });

  it("round-trips freezing and boiling", () => {
    expect(cToF(0)).toBe(32);
    expect(cToF(100)).toBe(212);
    expect(fToC(32)).toBe(0);
    expect(fToC(212)).toBe(100);
  });
});

describe("formatting", () => {
  it("formats one decimal by default and honours the unit", () => {
    expect(formatTemperatureValue(21.4, "c")).toBe("21.4");
    expect(formatTemperatureValue(21.4, "f")).toBe("70.5");
    expect(formatTemperature(21.4, "c")).toBe("21.4 °C");
    expect(formatTemperature(21.4, "f")).toBe("70.5 °F");
    expect(unitSymbol("c")).toBe("°C");
    expect(unitSymbol("f")).toBe("°F");
  });

  it("formats humidity with %RH", () => {
    expect(formatHumidity(46.24)).toBe("46.2 %RH");
    expect(formatHumidity(46)).toBe("46.0 %RH");
  });
});
