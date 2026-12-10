export type TemperatureUnit = "c" | "f";

export function cToF(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}

export function fToC(fahrenheit: number): number {
  return ((fahrenheit - 32) * 5) / 9;
}

export function unitSymbol(unit: TemperatureUnit): string {
  return unit === "f" ? "°F" : "°C";
}

export function formatTemperature(
  celsius: number,
  unit: TemperatureUnit,
  digits = 1,
): string {
  const value = unit === "f" ? cToF(celsius) : celsius;
  return `${value.toFixed(digits)} ${unitSymbol(unit)}`;
}

export function formatTemperatureValue(
  celsius: number,
  unit: TemperatureUnit,
  digits = 1,
): string {
  const value = unit === "f" ? cToF(celsius) : celsius;
  return value.toFixed(digits);
}

export function formatHumidity(humidity: number, digits = 1): string {
  return `${humidity.toFixed(digits)} %RH`;
}

export function formatHumidityValue(humidity: number, digits = 1): string {
  return humidity.toFixed(digits);
}
