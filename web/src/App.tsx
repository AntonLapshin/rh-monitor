import { useEffect, useMemo, useState } from "react";
import { CurrentReadingCard } from "./components/CurrentReadingCard";
import { DeviceSelector } from "./components/DeviceSelector";
import { EmptyState } from "./components/EmptyState";
import { ErrorBanner } from "./components/ErrorBanner";
import { HistoryChart } from "./components/HistoryChart";
import { RangeSelector } from "./components/RangeSelector";
import { StatusBar } from "./components/StatusBar";
import { useDevices } from "./hooks/useDevices";
import { useReadings } from "./hooks/useReadings";
import { RANGES, rangeLabel, rangeWindow, type RangeId } from "./lib/time";
import type { TemperatureUnit } from "./lib/units";

const UNIT_KEY = "rh-monitor-unit";
const RANGE_KEY = "rh-monitor-range";

function loadUnit(): TemperatureUnit {
  try {
    return localStorage.getItem(UNIT_KEY) === "f" ? "f" : "c";
  } catch {
    return "c";
  }
}

function loadRange(): RangeId {
  try {
    const stored = localStorage.getItem(RANGE_KEY);
    return RANGES.some((range) => range.id === stored) ? (stored as RangeId) : "24h";
  } catch {
    return "24h";
  }
}

export default function App() {
  const devicesQuery = useDevices();
  const devices = useMemo(() => devicesQuery.data?.devices ?? [], [devicesQuery.data]);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [rangeId, setRangeId] = useState<RangeId>(loadRange);
  const [unit, setUnit] = useState<TemperatureUnit>(loadUnit);

  useEffect(() => {
    if (devices.length === 0) return;
    setSelectedId((previous) =>
      previous && devices.some((device) => device.id === previous)
        ? previous
        : devices[0].id,
    );
  }, [devices]);

  useEffect(() => {
    try {
      localStorage.setItem(UNIT_KEY, unit);
    } catch {
      // localStorage is optional (private mode, etc.)
    }
  }, [unit]);

  useEffect(() => {
    try {
      localStorage.setItem(RANGE_KEY, rangeId);
    } catch {
      // localStorage is optional.
    }
  }, [rangeId]);

  // Align the window to the minute so the query key is stable between polls.
  const nowSecond = Math.ceil(Date.now() / 60_000) * 60;
  const { from, to } = useMemo(
    () => rangeWindow(rangeId, nowSecond * 1000),
    [rangeId, nowSecond],
  );
  const readingsQuery = useReadings(selectedId, from, to);
  const selected = devices.find((device) => device.id === selectedId);

  const error = devicesQuery.error ?? readingsQuery.error;
  const errorMessage = error instanceof Error ? error.message : error ? String(error) : null;
  const refreshing = devicesQuery.isFetching || readingsQuery.isFetching;
  const lastUpdated =
    readingsQuery.dataUpdatedAt || devicesQuery.dataUpdatedAt || null;
  const readings = readingsQuery.data?.readings ?? [];
  const bucket = readingsQuery.data?.bucket ?? 0;
  const showNoDevices =
    !devicesQuery.isLoading && !devicesQuery.isError && devices.length === 0;

  const refresh = () => {
    void devicesQuery.refetch();
    void readingsQuery.refetch();
  };

  return (
    <div className="app">
      <StatusBar
        online={selected?.online}
        lastUpdated={lastUpdated}
        refreshing={refreshing}
        onRefresh={refresh}
      />

      <main className="layout">
        {devicesQuery.isLoading ? <div className="loading">Connecting to the Worker…</div> : null}

        {showNoDevices ? (
          <EmptyState
            title="No devices configured"
            message="Add a device to .env, run `make worker-secrets` / `make dev-vars`, then flash it."
          />
        ) : null}

        {devices.length > 0 ? (
          <>
            <DeviceSelector
              devices={devices}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />

            {errorMessage ? <ErrorBanner message={errorMessage} onRetry={refresh} /> : null}

            {selected ? <CurrentReadingCard device={selected} unit={unit} /> : null}

            <section className="history-section">
              <div className="history-toolbar">
                <RangeSelector value={rangeId} onChange={setRangeId} />
                {readingsQuery.isPlaceholderData ? (
                  <span className="loading-inline">updating…</span>
                ) : null}
              </div>
              <HistoryChart
                readings={readings}
                bucket={bucket}
                rangeSeconds={to - from}
                rangeLabel={rangeLabel(rangeId)}
                unit={unit}
                onUnitChange={setUnit}
                loading={readingsQuery.isFetching}
              />
            </section>
          </>
        ) : null}

        {errorMessage && devices.length === 0 && !devicesQuery.isLoading ? (
          <ErrorBanner message={errorMessage} onRetry={refresh} />
        ) : null}
      </main>

      <footer className="footer">
        Readings live in a Cloudflare Durable Object. This page polls every 60 s while open.
      </footer>
    </div>
  );
}
