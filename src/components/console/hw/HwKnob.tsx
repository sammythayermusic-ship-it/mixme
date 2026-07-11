// Hardware-styled knob — modeled on the M32R's plastic encoders.
//
// Anatomy of a real M32R knob, working outwards:
//   1. White-painted indicator notch on the top face (recessed)
//   2. Top "cap" — slightly raised disk with a soft specular highlight
//   3. Mid step — concentric chamfer between cap and body
//   4. Lower body — ribbed plastic for grip (visible as concentric ticks)
//   5. Drop shadow at base
//   6. Optional LED ring on the chassis around the body — 13 dots on a
//      faint dark arc track. Lit dots glow brightly with a halo.
//
// Built as overlapping SVG elements, scaled with `size`. Tuned 36..72.

import { useEffect, useRef, useState } from 'react';

interface HwKnobProps {
  value: number;
  min: number;
  max: number;
  onChange?: (v: number) => void;
  /** Outer body diameter in px. */
  size?: number;
  /** Show the LED ring around the body. */
  arc?: boolean;
  /** LED ring color (default amber, like the photo). */
  arcColor?: string;
  /** Center the LED ring fill at 12 o'clock (true for pan/bal). */
  bipolar?: boolean;
  /** Logarithmic mapping (frequency knobs). */
  log?: boolean;
  /** Label printed under the knob. */
  label?: string;
  /** Optional numeric readout above the label. */
  readout?: string;
  /** Disabled (visual only). */
  disabled?: boolean;
}

export function HwKnob({
  value,
  min,
  max,
  onChange,
  size = 44,
  arc = false,
  arcColor = '#f3a712',
  bipolar = false,
  log = false,
  label,
  readout,
  disabled,
}: HwKnobProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ y: number; v: number } | null>(null);

  function valueToPos(v: number): number {
    if (log) {
      const lo = Math.log(Math.max(min, 1e-6));
      const hi = Math.log(max);
      return (Math.log(Math.max(v, min)) - lo) / (hi - lo);
    }
    return (v - min) / (max - min);
  }
  function posToValue(p: number): number {
    const c = Math.max(0, Math.min(1, p));
    if (log) {
      const lo = Math.log(Math.max(min, 1e-6));
      const hi = Math.log(max);
      return Math.exp(lo + (hi - lo) * c);
    }
    return min + (max - min) * c;
  }

  useEffect(() => {
    if (!drag) return;
    function onMove(e: MouseEvent) {
      const dy = (drag!.y - e.clientY) / 200;
      const newPos = Math.max(0, Math.min(1, valueToPos(drag!.v) + dy));
      onChange?.(posToValue(newPos));
    }
    function onUp() { setDrag(null); }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag, onChange, log, min, max]);

  const pos = valueToPos(value);
  const indicatorAngle = -135 + pos * 270;

  // Geometry — give the LED ring a bit more room to breathe so it looks
  // like a separate halo on the chassis rather than hugging the body.
  const ringPad = arc ? 11 : 3;
  const totalSize = size + ringPad * 2;
  const cx = totalSize / 2;
  const cy = totalSize / 2;

  // LED ring — 13 dots from -135° to +135°, sitting on the chassis a bit
  // outside the knob body so the halo is clearly its own ring.
  const numDots = 13;
  const fullSweep = 270;
  const stepDeg = fullSweep / (numDots - 1);
  const ringRadius = size / 2 + 7;
  const litCount = Math.round(pos * (numDots - 1));
  const centerDot = Math.floor((numDots - 1) / 2);

  function isLit(i: number): boolean {
    if (bipolar) {
      const target = Math.round(centerDot + (pos - 0.5) * (numDots - 1));
      if (target === centerDot) return i === centerDot;
      if (target > centerDot) return i >= centerDot && i <= target;
      return i <= centerDot && i >= target;
    }
    return i <= litCount;
  }

  const knobId = `kbid-${size}-${arcColor.replace('#', '')}`;

  // Concentric grip ridges around the body — drawn as thin radial ticks.
  // These read as a moulded grip pattern at any size.
  const numRibs = Math.max(36, Math.min(72, Math.round(size * 1.2)));
  const ribInner = size / 2 - 1.5;
  const ribOuter = size / 2 - 0.5;

  return (
    <div className="flex flex-col items-center gap-0.5 select-none">
      <div
        ref={ref}
        className={'relative ' + (disabled ? 'opacity-60' : 'cursor-ns-resize')}
        style={{ width: totalSize, height: totalSize }}
        onMouseDown={(e) => {
          if (disabled || !onChange) return;
          e.preventDefault();
          setDrag({ y: e.clientY, v: value });
        }}
        onDoubleClick={() => onChange?.(bipolar ? (max + min) / 2 : min)}
        onWheel={(e) => {
          if (disabled || !onChange) return;
          e.preventDefault();
          const step = (max - min) / 200;
          onChange(Math.max(min, Math.min(max, value - Math.sign(e.deltaY) * step)));
        }}
      >
        <svg viewBox={`0 0 ${totalSize} ${totalSize}`} className="absolute inset-0 pointer-events-none">
          <defs>
            {/* Body — matte rubberized plastic, lit from upper-left.
                Real M32R encoders are NOT shiny; the gradient is gentle. */}
            <radialGradient id={`${knobId}-body`} cx="40%" cy="32%" r="74%">
              <stop offset="0%"   stopColor="#34373f" />
              <stop offset="28%"  stopColor="#22252c" />
              <stop offset="60%"  stopColor="#13151a" />
              <stop offset="90%"  stopColor="#0a0c10" />
              <stop offset="100%" stopColor="#050607" />
            </radialGradient>
            {/* Top cap — slightly lighter raised disk */}
            <radialGradient id={`${knobId}-cap`} cx="42%" cy="32%" r="80%">
              <stop offset="0%"   stopColor="#2e3139" />
              <stop offset="65%"  stopColor="#191c22" />
              <stop offset="100%" stopColor="#0d0f14" />
            </radialGradient>
            {/* Specular highlight on the top — subtle, matte not glossy */}
            <linearGradient id={`${knobId}-spec`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%"   stopColor="rgba(255,255,255,0.16)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>
            {/* Indicator recess — the painted notch on the cap.
                Slight inner shadow gives it a recessed look. */}
            <linearGradient id={`${knobId}-notch`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%"   stopColor="#dadde4" />
              <stop offset="100%" stopColor="#a4aab5" />
            </linearGradient>
          </defs>

          {/* LED ring — track + dots */}
          {arc && (
            <>
              {/* Faint arc track behind the dots */}
              <path
                d={describeArc(cx, cy, ringRadius + 0.5, -135, 135)}
                fill="none"
                stroke="#0c0e13"
                strokeWidth={2.5}
                strokeLinecap="round"
              />
              {Array.from({ length: numDots }).map((_, i) => {
                const a = -135 + i * stepDeg;
                const x = cx + Math.cos((a - 90) * Math.PI / 180) * ringRadius;
                const y = cy + Math.sin((a - 90) * Math.PI / 180) * ringRadius;
                const lit = isLit(i);
                return (
                  <circle
                    key={i}
                    cx={x}
                    cy={y}
                    r={1.6}
                    fill={lit ? arcColor : '#1a1c22'}
                    style={lit ? { filter: `drop-shadow(0 0 3px ${arcColor})` } : undefined}
                  />
                );
              })}
            </>
          )}

          {/* Drop shadow under the body */}
          <ellipse cx={cx} cy={cy + size / 2 - 1} rx={size / 2 - 1} ry={2.5} fill="rgba(0,0,0,0.7)" />

          {/* Body */}
          <circle cx={cx} cy={cy} r={size / 2} fill={`url(#${knobId}-body)`} />

          {/* Concentric ribs — tiny radial dashes, like a grip pattern */}
          <g opacity={0.32}>
            {Array.from({ length: numRibs }).map((_, i) => {
              const a = (i / numRibs) * 360;
              const rad = (a - 90) * Math.PI / 180;
              const x1 = cx + Math.cos(rad) * ribInner;
              const y1 = cy + Math.sin(rad) * ribInner;
              const x2 = cx + Math.cos(rad) * ribOuter;
              const y2 = cy + Math.sin(rad) * ribOuter;
              return (
                <line
                  key={i}
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth={0.5}
                />
              );
            })}
          </g>

          {/* Outer rim — thin dark/light pair to fake a chamfer */}
          <circle cx={cx} cy={cy} r={size / 2} fill="none" stroke="rgba(0,0,0,0.7)" strokeWidth={1} />
          <circle cx={cx} cy={cy} r={size / 2 - 1} fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth={0.5} />

          {/* Top cap (raised disk) */}
          <circle cx={cx} cy={cy} r={size / 2 - 4.5} fill={`url(#${knobId}-cap)`} />

          {/* Cap chamfer */}
          <circle cx={cx} cy={cy} r={size / 2 - 4.5} fill="none" stroke="rgba(0,0,0,0.6)" strokeWidth={1} />
          <circle cx={cx} cy={cy} r={size / 2 - 5.5} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={0.5} />

          {/* Specular highlight inside the cap */}
          <ellipse
            cx={cx - size / 12}
            cy={cy - size / 5.5}
            rx={size / 4}
            ry={size / 9}
            fill={`url(#${knobId}-spec)`}
            opacity={0.85}
          />

          {/* Indicator notch — short oblong, recessed into the cap.
              We rotate the whole element around the knob center. */}
          <g transform={`rotate(${indicatorAngle - 90} ${cx} ${cy})`}>
            <rect
              x={cx + (size / 2 - 11)}
              y={cy - 1.2}
              width={6}
              height={2.4}
              fill={`url(#${knobId}-notch)`}
              rx={0.8}
              style={{ filter: 'drop-shadow(0 0 1.2px rgba(255,255,255,0.5))' }}
            />
          </g>
        </svg>
      </div>
      {readout && (
        <div className="text-[8.5px] font-mono text-console-200 leading-none tabular-nums mt-0.5">{readout}</div>
      )}
      {label && (
        <div className="hw-label-knob leading-tight mt-px">{label}</div>
      )}
    </div>
  );
}

// Polar arc helper for the LED ring track
function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = (deg - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}
function describeArc(cx: number, cy: number, r: number, start: number, end: number) {
  const s = polar(cx, cy, r, end);
  const e = polar(cx, cy, r, start);
  const largeArc = end - start <= 180 ? '0' : '1';
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${largeArc} 0 ${e.x} ${e.y}`;
}
