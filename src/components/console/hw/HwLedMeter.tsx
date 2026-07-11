// LED ladder meter — vertical strip of LED segments that light up based on
// a 0..1 level value. The M32R channel strip has segments at:
//
//   CLIP  (red)
//    -3   (red)
//    -6   (yellow)
//   -10   (yellow/green)
//   -20   (green)
//   -30   (green)
//
// We animate brightness based on level so it has a "fed by signal" feel
// even though we don't have real audio. For preset/scene editing the level
// is just a function of the fader position with a small bobbing amount.

interface HwLedMeterProps {
  /** Level in 0..1 range. */
  level: number;
  /** Optional gate-active LED at the bottom of the meter (yellow). */
  gate?: boolean;
  /** Optional comp-active LED above the meter (green). */
  comp?: boolean;
  /** Pixel height of the LED ladder. */
  height?: number;
  /** Show printed dB scale on the right (mimicking the silkscreen). */
  scale?: boolean;
}

const SEGMENTS: Array<{ label: string; threshold: number; color: string; glow: string }> = [
  { label: 'CLIP', threshold: 0.99, color: '#e63946', glow: '#ff5566' },
  { label: '-3',   threshold: 0.92, color: '#e63946', glow: '#ff5566' },
  { label: '-6',   threshold: 0.84, color: '#f3a712', glow: '#ffcc44' },
  { label: '-10',  threshold: 0.74, color: '#f3a712', glow: '#ffcc44' },
  { label: '-20',  threshold: 0.62, color: '#3ddc84', glow: '#5cffaa' },
  { label: '-30',  threshold: 0.46, color: '#3ddc84', glow: '#5cffaa' },
];

export function HwLedMeter({ level, gate, comp, height = 110, scale = true }: HwLedMeterProps) {
  const lit = (t: number) => level >= t;
  return (
    <div className="flex items-stretch gap-0.5" style={{ height }}>
      <div className="flex flex-col gap-[2px] py-0.5 w-2 justify-between">
        {comp !== undefined && (
          <Pip on={comp} color="#3ddc84" glow="#5cffaa" label="C" />
        )}
        <div className="flex flex-col gap-[2px] flex-1 justify-evenly">
          {SEGMENTS.map((s) => (
            <Pip key={s.label} on={lit(s.threshold)} color={s.color} glow={s.glow} />
          ))}
        </div>
        {gate !== undefined && (
          <Pip on={gate} color="#f3a712" glow="#ffcc44" label="G" />
        )}
      </div>
      {scale && (
        <div className="flex flex-col justify-between text-[7px] font-mono text-console-400 leading-none py-0.5">
          {comp !== undefined && <span className="opacity-50">C</span>}
          {SEGMENTS.map((s) => (
            <span key={s.label}>{s.label}</span>
          ))}
          {gate !== undefined && <span className="opacity-50">G</span>}
        </div>
      )}
    </div>
  );
}

function Pip({ on, color, glow, label }: { on: boolean; color: string; glow: string; label?: string }) {
  return (
    <div
      className="rounded-[1px] flex-1"
      style={{
        background: on ? color : '#0a0c10',
        boxShadow: on
          ? `inset 0 0 0 1px ${color}, 0 0 6px ${glow}, 0 0 2px ${glow}`
          : 'inset 0 0 0 1px #1a1d22',
        minHeight: 4,
      }}
      title={label}
    />
  );
}
