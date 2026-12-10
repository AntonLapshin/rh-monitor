import { RANGES, type RangeId } from "../lib/time";

type Props = {
  value: RangeId;
  onChange: (range: RangeId) => void;
};

export function RangeSelector({ value, onChange }: Props) {
  return (
    <div className="range-selector" role="group" aria-label="History range">
      {RANGES.map((range) => (
        <button
          key={range.id}
          type="button"
          className={range.id === value ? "is-selected" : ""}
          aria-pressed={range.id === value}
          onClick={() => onChange(range.id)}
        >
          {range.label}
        </button>
      ))}
    </div>
  );
}
