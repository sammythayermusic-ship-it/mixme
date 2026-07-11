// METERS screen — full input/bus meter wall, like the M32R's Meters page.
// 32 input channels + 16 buses + main LR + matrices, each with a vertical
// LED ladder driven by the channel's fader value (cosmetic — no live audio).

import { useStore } from '../../../../core/store';

const SEGMENTS: Array<{ t: number; c: string }> = [
  { t: 0.95, c: '#e63946' },
  { t: 0.85, c: '#e63946' },
  { t: 0.74, c: '#f3a712' },
  { t: 0.62, c: '#f3a712' },
  { t: 0.50, c: '#3ddc84' },
  { t: 0.38, c: '#3ddc84' },
  { t: 0.25, c: '#3ddc84' },
  { t: 0.12, c: '#3ddc84' },
];

function MeterBar({ level, label }: { level: number; label: string }) {
  return (
    <div className="flex flex-col items-center gap-[2px] w-[14px] flex-shrink-0">
      <div className="flex flex-col gap-[1px] w-[6px] h-[60px] justify-end">
        {SEGMENTS.map((s) => {
          const lit = level >= s.t;
          return (
            <div key={s.t} className="flex-1 rounded-[1px]" style={{
              background: lit ? s.c : '#080a10',
              boxShadow: lit ? `0 0 2px ${s.c}` : 'inset 0 0 0 1px #1a1d22',
              minHeight: 3,
            }} />
          );
        })}
      </div>
      <div className="text-[6px] font-mono text-[#5a6577] truncate w-full text-center">{label}</div>
    </div>
  );
}

export function MetersScreen() {
  const channels = useStore((s) => s.current.channels);
  const buses = useStore((s) => s.current.buses);
  const main = useStore((s) => s.current.main);

  return (
    <div className="flex flex-col h-full p-1.5 gap-1.5">
      <div className="flex items-center justify-between text-[8px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc]">
        <span>Inputs 1–32</span>
        <span className="text-[#5a6577]">cosmetic — fed by fader position</span>
      </div>
      <div className="flex gap-[2px] flex-wrap">
        {channels.map((c, i) => (
          <MeterBar
            key={i}
            level={c?.mix.on ? c.mix.fader * 0.95 : 0}
            label={(i + 1).toString().padStart(2, '0')}
          />
        ))}
      </div>
      <div className="flex items-center justify-between text-[8px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mt-1">
        <span>Buses + Main</span>
      </div>
      <div className="flex gap-[2px]">
        {buses.slice(0, 16).map((b, i) => (
          <MeterBar
            key={i}
            level={b?.mix.on ? b.mix.fader * 0.95 : 0}
            label={`B${i + 1}`}
          />
        ))}
        <div className="w-2" />
        <MeterBar level={main.st.mix.fader * 0.95} label="LR" />
        <MeterBar level={main.m.mix.fader * 0.95} label="M" />
      </div>
    </div>
  );
}
