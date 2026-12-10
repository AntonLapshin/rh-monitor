import { useEffect, useState } from "react";
import { formatAgeSeconds } from "../lib/time";

type Props = {
  online: boolean | undefined;
  lastUpdated: number | null;
  refreshing: boolean;
  onRefresh: () => void;
};

export function StatusBar({ online, lastUpdated, refreshing, onRefresh }: Props) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const age =
    lastUpdated === null ? null : Math.max(0, (Date.now() - lastUpdated) / 1000);

  return (
    <header className="status-bar">
      <div className="brand">
        <h1>RH Monitor</h1>
        <p>Temperature &amp; relative humidity</p>
      </div>
      <div className="status-right">
        {online !== undefined ? (
          <span className={`presence ${online ? "is-online" : "is-offline"}`}>
            <span className="dot" aria-hidden="true" />
            {online ? "online" : "offline"}
          </span>
        ) : null}
        <span className="updated">
          {lastUpdated === null ? "Waiting for data" : `Updated ${formatAgeSeconds(age)}`}
        </span>
        <button className="button refresh" type="button" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
    </header>
  );
}
