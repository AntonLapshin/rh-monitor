import type { Device } from "../api/types";
import { formatAgeSeconds } from "../lib/time";
import {
  formatHumidityValue,
  formatTemperature,
  formatTemperatureValue,
  unitSymbol,
  type TemperatureUnit,
} from "../lib/units";

type Props = {
  device: Device;
  unit: TemperatureUnit;
};

export function CurrentReadingCard({ device, unit }: Props) {
  const latest = device.latest;
  const age = latest ? Math.max(0, Date.now() / 1000 - latest.ts) : null;

  return (
    <section className="cards" aria-label="Current reading">
      <article className="card temperature-card">
        <p className="card-label">Temperature</p>
        {latest ? (
          <>
            <p className="card-value">
              {formatTemperatureValue(latest.temperature_c, unit)}
              <span className="card-unit">{unitSymbol(unit)}</span>
            </p>
            <p className="card-secondary">
              {formatTemperature(latest.temperature_c, unit === "c" ? "f" : "c")}
            </p>
          </>
        ) : (
          <p className="card-empty">No readings yet</p>
        )}
      </article>

      <article className="card humidity-card">
        <p className="card-label">Relative humidity</p>
        {latest ? (
          <>
            <p className="card-value">
              {formatHumidityValue(latest.humidity)}
              <span className="card-unit">%RH</span>
            </p>
            <p className="card-secondary">
              {latest.sensor ?? "sensor"} · {formatAgeSeconds(age)}
            </p>
          </>
        ) : (
          <p className="card-empty">No readings yet</p>
        )}
      </article>
    </section>
  );
}
