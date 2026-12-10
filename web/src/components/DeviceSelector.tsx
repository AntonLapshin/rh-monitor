import type { Device } from "../api/types";

type Props = {
  devices: Device[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
};

export function DeviceSelector({ devices, selectedId, onSelect }: Props) {
  if (devices.length === 0) return null;

  return (
    <section className="device-selector" role="tablist" aria-label="Devices">
      {devices.map((device) => {
        const selected = device.id === selectedId;
        return (
          <button
            key={device.id}
            type="button"
            role="tab"
            aria-selected={selected}
            className={`device-tab${selected ? " is-selected" : ""}`}
            onClick={() => onSelect(device.id)}
          >
            <span className={`dot ${device.online ? "is-online" : "is-offline"}`} aria-hidden="true" />
            <span>{device.name}</span>
            <span className="device-count">{device.readings_24h}/24h</span>
          </button>
        );
      })}
    </section>
  );
}
