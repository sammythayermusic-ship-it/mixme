// ROUTING screen — high-level patch view: input source per channel,
// output assignments. Densely-packed grid that mirrors the M32R routing
// page.

import { useStore } from '../../../../core/store';

function sourceLabel(src: number): string {
  if (src === 0) return '—';
  if (src >= 1 && src <= 32) return `Lcl ${src.toString().padStart(2, '0')}`;
  if (src >= 33 && src <= 40) return `AUX ${src - 32}`;
  if (src >= 41 && src <= 48) return `USB ${src - 40}`;
  if (src >= 49 && src <= 64) return `A50 ${src - 48}`;
  return `${src}`;
}

export function RoutingScreen() {
  const channels = useStore((s) => s.current.channels);
  const buses = useStore((s) => s.current.buses);

  return (
    <div className="flex h-full text-[8px] font-mono">
      {/* Channel inputs (left half) */}
      <div className="flex-1 p-1.5 border-r border-[#1a2230]">
        <div className="flex items-center justify-between text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mb-1.5">
          <span>Channel Inputs</span>
          <span className="text-[#5a6577] text-[7px]">Ch · Source</span>
        </div>
        <div className="grid grid-cols-4 gap-x-2 gap-y-[2px]">
          {channels.slice(0, 32).map((c, i) => (
            <div key={i} className="flex items-center gap-1">
              <span className="text-[#5a6577] tabular-nums w-4 text-right">{(i + 1).toString().padStart(2, '0')}</span>
              <span
                className="text-[8px] truncate flex-1"
                style={{ color: c?.config.source ? '#c8ccd6' : '#3a4659' }}
              >
                {sourceLabel(c?.config.source ?? 0)}
              </span>
            </div>
          ))}
        </div>
      </div>
      {/* Buses (right half) */}
      <div className="flex-1 p-1.5">
        <div className="flex items-center justify-between text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mb-1.5">
          <span>Buses 1–16</span>
          <span className="text-[#5a6577] text-[7px]">Bus · Name</span>
        </div>
        <div className="grid grid-cols-2 gap-x-2 gap-y-[2px]">
          {buses.slice(0, 16).map((b, i) => (
            <div key={i} className="flex items-center gap-1">
              <span className="text-[#5a6577] tabular-nums w-4 text-right">{(i + 1).toString().padStart(2, '0')}</span>
              <span
                className="text-[8px] truncate flex-1"
                style={{ color: b?.mix.on ? '#c8ccd6' : '#3a4659' }}
              >
                {b?.config.name || `Mix ${i + 1}`}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
