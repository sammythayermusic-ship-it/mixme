// Hardware-styled fader — uses the .hw-fader CSS class for the chrome thumb,
// renders a printed dB scale on the left of the slot, and an LED-style
// "fader position" indicator on the right edge of the cap.
//
// The cap visually resembles the metal motorized fader caps on the M32R.

import { faderToDb } from '../../../core/writer';

interface HwFaderProps {
  /** 0..1 normalized fader position. */
  value: number;
  onChange?: (v: number) => void;
  height?: number;
  /** Pixel width of the slot (the chassis cutout the fader rides in). */
  width?: number;
  disabled?: boolean;
  /** Compact layout (no scale, smaller) — used in dense bays. */
  compact?: boolean;
}

const SCALE_TICKS: Array<{ pos: number; label: string; major?: boolean }> = [
  { pos: 1.00, label: '+10', major: true },
  { pos: 0.93, label: '+5' },
  { pos: 0.85, label: '0',   major: true },
  { pos: 0.78, label: '-5' },
  { pos: 0.71, label: '-10', major: true },
  { pos: 0.58, label: '-20', major: true },
  { pos: 0.45, label: '-30' },
  { pos: 0.30, label: '-50' },
  { pos: 0.15, label: '-70' },
  { pos: 0.00, label: '-∞',  major: true },
];

export function HwFader({ value, onChange, height = 200, width = 60, disabled, compact = false }: HwFaderProps) {
  const db = faderToDb(value);
  return (
    <div className="flex items-end justify-center select-none" style={{ height, width }}>
      {/* Printed dB scale on the chassis (left of slot) */}
      {!compact && (
        <div className="relative h-full w-4 mr-1" aria-hidden>
          {SCALE_TICKS.map((t) => {
            const top = `${(1 - t.pos) * 100}%`;
            return (
              <div
                key={t.label}
                className={'absolute left-0 right-0 flex items-center justify-end ' + (t.major ? 'text-[7px]' : 'text-[6px]')}
                style={{ top, transform: 'translateY(-50%)' }}
              >
                <span className="text-console-400 font-mono leading-none">{t.label}</span>
                <span
                  className={'ml-0.5 ' + (t.major ? 'w-1.5 h-px bg-console-300' : 'w-1 h-px bg-console-500')}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* The fader slot itself — recessed dark channel with shadow */}
      <div
        className="relative rounded-sm"
        style={{
          height,
          width: 30,
          background: 'linear-gradient(90deg, #050608 0%, #0d1015 50%, #050608 100%)',
          boxShadow: 'inset 0 0 0 1px #14171d, inset 0 2px 6px rgba(0,0,0,0.9)',
        }}
      >
        <input
          type="range"
          className="hw-fader absolute inset-0 mx-auto"
          min={0}
          max={1}
          step={0.001}
          value={value}
          disabled={disabled || !onChange}
          onChange={(e) => onChange?.(parseFloat(e.target.value))}
          style={{ height, width: 30 }}
        />
        {/* "Unity" line at 0dB */}
        <div className="absolute left-0 right-0 h-px bg-console-500" style={{ top: `${(1 - 0.85) * 100}%` }} />
      </div>

      {/* dB readout */}
      {!compact && (
        <div className="ml-1 text-[8px] font-mono text-console-300 tabular-nums whitespace-nowrap">
          {db <= -89 ? '−∞' : (db >= 0 ? '+' : '') + db.toFixed(1)}
        </div>
      )}
    </div>
  );
}
