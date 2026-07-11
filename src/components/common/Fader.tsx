import { useStore } from '../../core/store';
import { faderToDb } from '../../core/writer';

interface FaderProps {
  value: number;
  onChange: (v: number) => void;
  height?: number;
  showValue?: boolean;
  disabled?: boolean;
}

export function Fader({ value, onChange, height = 180, showValue = true, disabled }: FaderProps) {
  const db = faderToDb(value);
  return (
    <div className="flex flex-col items-center gap-1 select-none" style={{ height }}>
      <div className="relative flex-1 flex items-center">
        <input
          type="range"
          className="fader"
          min={0}
          max={1}
          step={0.001}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          style={{ height: height - 24 }}
        />
        {/* Tick marks */}
        <div
          className="absolute inset-y-0 -left-3 flex flex-col justify-between pointer-events-none text-[8px] text-console-400"
          style={{ height: height - 24 }}
        >
          {['+10', '+5', '0', '-10', '-20', '-30', '-90'].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>
      {showValue && (
        <div className="text-[10px] font-mono text-console-200 leading-none w-10 text-center">
          {db <= -89 ? '−∞' : (db >= 0 ? '+' : '') + db.toFixed(1)}
        </div>
      )}
    </div>
  );
}

interface QuickFaderProps {
  /** 1-based channel index. */
  channel: number;
}

/** Fader bound to channel store state. */
export function ChannelFader({ channel }: QuickFaderProps) {
  const value = useStore((s) => s.current.channels[channel - 1]?.mix.fader ?? 0);
  const set = useStore((s) => s.setChannelFader);
  return <Fader value={value} onChange={(v) => set(channel, v)} />;
}
