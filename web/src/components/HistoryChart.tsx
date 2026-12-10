import { useMemo } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Reading } from "../api/types";
import { insertGaps, type ChartPoint } from "../lib/chart";
import { formatAxisTick, formatBucket, formatTooltipTime } from "../lib/time";
import {
  formatHumidity,
  formatTemperature,
  type TemperatureUnit,
} from "../lib/units";
import { EmptyState } from "./EmptyState";

type Props = {
  readings: Reading[];
  bucket: number;
  rangeSeconds: number;
  rangeLabel: string;
  unit: TemperatureUnit;
  onUnitChange: (unit: TemperatureUnit) => void;
  loading: boolean;
};

type TooltipPayload = { payload?: ChartPoint };

function ChartTooltip({
  active,
  payload,
  unit,
}: {
  active?: boolean;
  payload?: TooltipPayload[];
  unit: TemperatureUnit;
}) {
  const raw = payload?.[0]?.payload?.raw;
  if (!active || !raw) return null;
  const count = raw.count ?? 1;
  const bucketed =
    count > 1 &&
    raw.temperature_c_min !== undefined &&
    raw.temperature_c_max !== undefined;

  return (
    <div className="chart-tooltip">
      <p className="tt-time">{formatTooltipTime(raw.ts)}</p>
      <p>
        <span className="tt-swatch temp" aria-hidden="true" />
        {unit === "f"
          ? formatTemperature(raw.temperature_c, "f")
          : formatTemperature(raw.temperature_c, "c")}
        <span className="tt-muted">
          {" "}
          ({formatTemperature(raw.temperature_c, unit === "f" ? "c" : "f")})
        </span>
      </p>
      <p>
        <span className="tt-swatch humidity" aria-hidden="true" />
        {formatHumidity(raw.humidity)}
      </p>
      {bucketed ? (
        <p className="tt-range">
          min {formatTemperature(raw.temperature_c_min as number, unit)} · max{" "}
          {formatTemperature(raw.temperature_c_max as number, unit)} · {count} samples
        </p>
      ) : null}
    </div>
  );
}

export function HistoryChart({
  readings,
  bucket,
  rangeSeconds,
  rangeLabel,
  unit,
  onUnitChange,
  loading,
}: Props) {
  const data = useMemo(() => insertGaps(readings, bucket), [readings, bucket]);
  const temperatureKey = unit === "f" ? "temperatureF" : "temperatureC";
  const temperatureName = unit === "f" ? "Temperature (°F)" : "Temperature (°C)";

  return (
    <section className="history-panel" aria-label="History">
      <div className="chart-header">
        <div>
          <h2>History</h2>
          <p className="chart-subtitle">
            Last {rangeLabel} · {formatBucket(bucket || 60)} buckets · {readings.length} points
          </p>
        </div>
        <div className="unit-toggle" role="group" aria-label="Temperature unit">
          <button
            type="button"
            className={unit === "c" ? "is-selected" : ""}
            aria-pressed={unit === "c"}
            onClick={() => onUnitChange("c")}
          >
            °C
          </button>
          <button
            type="button"
            className={unit === "f" ? "is-selected" : ""}
            aria-pressed={unit === "f"}
            onClick={() => onUnitChange("f")}
          >
            °F
          </button>
        </div>
      </div>

      {readings.length === 0 ? (
        loading ? (
          <div className="chart-loading">Loading history…</div>
        ) : (
          <EmptyState
            title="No data for this range"
            message="Flash a device or run `make simulate` to create readings."
          />
        )
      ) : (
        <div className="chart-wrap">
          <ResponsiveContainer width="100%" height={380}>
            <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
              <CartesianGrid stroke="rgba(148, 163, 184, 0.16)" strokeDasharray="3 3" />
              <XAxis
                dataKey="time"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(value) => formatAxisTick(Number(value), rangeSeconds)}
                minTickGap={36}
                stroke="rgba(148, 163, 184, 0.7)"
                tick={{ fill: "#94a3b8", fontSize: 12 }}
              />
              <YAxis
                yAxisId="temperature"
                domain={["auto", "auto"]}
                tickFormatter={(value) => `${Number(value).toFixed(0)}°`}
                stroke="rgba(148, 163, 184, 0.7)"
                tick={{ fill: "#94a3b8", fontSize: 12 }}
                width={46}
              />
              <YAxis
                yAxisId="humidity"
                orientation="right"
                domain={[0, 100]}
                tickFormatter={(value) => `${Number(value)}%`}
                stroke="rgba(148, 163, 184, 0.7)"
                tick={{ fill: "#94a3b8", fontSize: 12 }}
                width={46}
              />
              <Tooltip
                content={(props) => (
                  <ChartTooltip
                    active={props.active}
                    payload={props.payload as unknown as TooltipPayload[] | undefined}
                    unit={unit}
                  />
                )}
                cursor={{ stroke: "rgba(148, 163, 184, 0.45)", strokeDasharray: "3 3" }}
              />
              <Legend wrapperStyle={{ color: "#cbd5e1", fontSize: 13 }} />
              <Line
                yAxisId="temperature"
                type="monotone"
                dataKey={temperatureKey}
                name={temperatureName}
                stroke="#fb923c"
                strokeWidth={2.2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                yAxisId="humidity"
                type="monotone"
                dataKey="humidity"
                name="Humidity (%RH)"
                stroke="#38bdf8"
                strokeWidth={2.2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
