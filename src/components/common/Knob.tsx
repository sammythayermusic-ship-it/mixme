import { useEffect, useRef, useState } from 'react';

interface KnobProps {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  size?: number;
  label?: string;
  format?: (v: number) => string;
  /** Logarithmic scale (useful for frequencies). */
  log?: boolean;
  bipolar?: boolean;
}

export function Knob({
  value,
  min,
  max,
  onChange,
  size = 48,
  label,
  format,
  log = false,
  bipolar = false,
}: KnobProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragStart, setDragStart] = useState<{ y: number; v: number } | null>(null);

  function valueToPos(v: number): number {
    if (log) {
      const lo = Math.log(min);
      const hi = Math.log(max);
      return (Math.log(Math.max(v, min)) - lo) / (hi - lo);
    }
    return (v - min) / (max - min);
  }

  function posToValue(p: number): number {
    const c = Math.max(0, Math.min(1, p));
    if (log) {
      const lo = Math.log(min);
      const hi = Math.log(max);
      return Math.exp(lo + (hi - lo) * c);
    }
    return min + (max - min) * c;
  }

  useEffect(() => {
    if (!dragStart) return;
    function onMove(e: MouseEvent) {
      const dy = (dragStart!.y - e.clientY) / 200;
      const newPos = Math.max(0, Math.min(1, valueToPos(dragStart!.v) + dy));
      onChange(posToValue(newPos));
    }
    function onUp() {
      setDragStart(null);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragStart, onChange, log, min, max]);

  const pos = valueToPos(value);
  // Sweep from -135deg (min) to +135deg (max).
  const angle = -135 + pos * 270;
  const indicatorPathLength = 2 * Math.PI * (size / 2 - 4);

  // For bipolar, fill from center; otherwise from min.
  const arcLen = bipolar
    ? Math.abs(pos - 0.5) * 270
    : pos * 270;
  const arcStart = bipolar ? 0 : -135;
  const arcAngle = bipolar ? (pos > 0.5 ? 0 : -arcLen) : arcStart;

  return (
    <div className="flex flex-col items-center gap-0.5 select-none">
      <div
        ref={ref}
        className="relative cursor-ns-resize"
        style={{ width: size, height: size }}
        onMouseDown={(e) => {
          e.preventDefault();
          setDragStart({ y: e.clientY, v: value });
        }}
        onDoubleClick={() => onChange(bipolar ? (max + min) / 2 : min)}
        onWheel={(e) => {
          e.preventDefault();
          const step = (max - min) / 200;
          onChange(Math.max(min, Math.min(max, value - Math.sign(e.deltaY) * step)));
        }}
      >
        <svg viewBox={`0 0 ${size} ${size}`} className="absolute inset-0">
          <circle cx={size / 2} cy={size / 2} r={size / 2 - 2} fill="#1f2734" stroke="#2a3445" strokeWidth={1} />
          {/* Outer arc */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={size / 2 - 4}
            fill="none"
            stroke="#3b82f6"
            strokeWidth={2}
            strokeDasharray={`${(arcLen / 360) * indicatorPathLength} ${indicatorPathLength}`}
            transform={`rotate(${arcAngle - 90} ${size / 2} ${size / 2})`}
            opacity={0.85}
          />
          {/* Indicator line */}
          <line
            x1={size / 2}
            y1={size / 2}
            x2={size / 2 + Math.cos((angle - 90) * Math.PI / 180) * (size / 2 - 6)}
            y2={size / 2 + Math.sin((angle - 90) * Math.PI / 180) * (size / 2 - 6)}
            stroke="#e2e6ef"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div className="text-[9px] font-mono text-console-200 leading-tight">
        {format ? format(value) : value.toFixed(1)}
      </div>
      {label && <div className="text-[9px] uppercase tracking-wider text-console-400 leading-tight">{label}</div>}
    </div>
  );
}
