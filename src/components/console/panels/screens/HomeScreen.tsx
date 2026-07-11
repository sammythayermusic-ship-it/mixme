// HOME screen — channel-edit overview. EQ curve + per-band readouts +
// gain reduction + status badges + mini channel strip preview.
//
// This was the original CentralDisplay content, now extracted so the
// touchscreen can swap between multiple screens.

import { useStore } from '../../../../core/store';
import type { EqBand, EqBlock } from '../../../../types/scene';

function bandResponse(b: EqBand, f: number): number {
  const w = f / Math.max(b.f, 1);
  const q = Math.max(0.3, b.q);
  switch (b.type) {
    case 'PEQ':
    case 'VEQ': {
      const denom = 1 + Math.pow(Math.log2(w) * q, 2) * 4;
      return b.g / denom;
    }
    case 'LShv': return b.g * (1 - 1 / (1 + Math.pow(b.f / Math.max(f, 1), 2)));
    case 'HShv': return b.g * (1 - 1 / (1 + Math.pow(f / b.f, 2)));
    case 'LCut': {
      const r = f / b.f;
      const m = r * r / Math.sqrt(1 + Math.pow(r, 4));
      return 20 * Math.log10(Math.max(m, 1e-3));
    }
    case 'HCut': {
      const r = f / b.f;
      const m = 1 / Math.sqrt(1 + Math.pow(r, 4));
      return 20 * Math.log10(Math.max(m, 1e-3));
    }
  }
  return 0;
}
function eqResponse(eq: EqBlock, f: number): number {
  let g = 0; for (const b of eq.bands) g += bandResponse(b, f);
  return g;
}

function EqCurve({ eq }: { eq: EqBlock | null }) {
  const W = 360, H = 110, fMin = 20, fMax = 20000;
  const points: string[] = [];
  if (eq) {
    for (let x = 0; x <= W; x += 2) {
      const t = x / W;
      const f = fMin * Math.pow(fMax / fMin, t);
      const g = eqResponse(eq, f);
      const y = H / 2 - (g / 18) * (H / 2);
      points.push(`${x},${Math.max(0, Math.min(H, y)).toFixed(1)}`);
    }
  }
  const colors = ['#3ddc84', '#22d3ee', '#a78bfa', '#e63946'];
  const labels = ['LO', 'LM', 'HM', 'HI'];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-full">
      {[-15, -10, -5, 0, 5, 10, 15].map((db) => {
        const y = H / 2 - (db / 18) * (H / 2);
        return (
          <line key={db} x1={0} y1={y} x2={W} y2={y}
            stroke={db === 0 ? '#3a4659' : '#1a2230'}
            strokeWidth={db === 0 ? 1 : 0.5} />
        );
      })}
      {[100, 1000, 10000].map((f) => {
        const t = Math.log(f / fMin) / Math.log(fMax / fMin);
        const x = t * W;
        return (
          <g key={f}>
            <line x1={x} y1={0} x2={x} y2={H} stroke="#1a2230" strokeWidth={0.5} />
            <text x={x + 2} y={H - 2} fontSize="7" fill="#5a6577">{f >= 1000 ? `${f/1000}k` : f}</text>
          </g>
        );
      })}
      {eq?.on && eq.bands.map((b, i) => {
        const t = Math.log(b.f / fMin) / Math.log(fMax / fMin);
        const x = t * W;
        const y = H / 2 - (b.g / 18) * (H / 2);
        return (
          <g key={i}>
            <circle cx={x} cy={y} r={3.5} fill={colors[i]} stroke="#0a0c10" strokeWidth={1}
              style={{ filter: `drop-shadow(0 0 3px ${colors[i]})` }} />
            <text x={x} y={y - 6} textAnchor="middle" fontSize="6.5" fontWeight="bold" fill={colors[i]}>
              {labels[i]}
            </text>
          </g>
        );
      })}
      {eq?.on && (
        <polyline points={points.join(' ')} fill="none" stroke="#f3a712" strokeWidth={1.6}
          style={{ filter: 'drop-shadow(0 0 2px #f3a712)' }} />
      )}
      {!eq && (
        <text x={W/2} y={H/2} textAnchor="middle" fontSize="10" fill="#5a6577">
          No selection · click a channel strip
        </text>
      )}
    </svg>
  );
}

function GrMeter({ thr, on }: { thr: number; on: boolean }) {
  const reduction = on ? Math.max(0, Math.min(20, (thr + 60) / 3)) : 0;
  const segments = 12;
  return (
    <div className="flex items-center gap-1 mt-2">
      <span className="text-[7px] font-mono text-[#5a6577] tracking-wider">GR</span>
      <div className="flex flex-row-reverse gap-[1.5px] flex-1">
        {Array.from({ length: segments }).map((_, i) => {
          const lit = i < (reduction / 20) * segments;
          return (
            <div key={i} className="h-1.5 flex-1 rounded-[1px]"
              style={{
                background: lit ? '#f3a712' : '#0a0c10',
                boxShadow: lit ? '0 0 3px #f3a712' : 'inset 0 0 0 1px #1a1d22',
              }} />
          );
        })}
      </div>
      <span className="text-[7px] font-mono text-[#c8ccd6] tabular-nums w-7 text-right">
        −{reduction.toFixed(1)}
      </span>
    </div>
  );
}

function Badge({ label, on, color }: { label: string; on: boolean; color: string }) {
  return (
    <span className="text-[7px] font-bold tracking-[0.12em] uppercase px-1 py-[1px] rounded-[2px]"
      style={{
        background: on ? color : '#0a0c10',
        color: on ? '#0a0c10' : '#3a4659',
        border: `1px solid ${on ? color : '#1a1d22'}`,
        boxShadow: on ? `0 0 4px ${color}66` : undefined,
      }}>
      {label}
    </span>
  );
}

export function HomeScreen() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  let label = 'No selection';
  let eq: EqBlock | null = null;
  let dynThr = -20, dynOn = false, gateOn = false, src = 0;
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    label = ch?.config.name || `Ch ${selected.index}`;
    eq = ch?.eq ?? null;
    dynThr = ch?.dyn.thr ?? -20;
    dynOn = ch?.dyn.on ?? false;
    gateOn = ch?.gate.on ?? false;
    src = ch?.config.source ?? 0;
  } else if (selected.kind === 'bus' && selected.index) {
    const b = scene.buses[selected.index - 1];
    label = b?.config.name || `Mix ${selected.index}`;
    eq = b?.eq ?? null;
  } else if (selected.kind === 'auxin' && selected.index) {
    const a = scene.auxIns[selected.index - 1];
    label = a?.config.name || `Aux ${selected.index}`;
    eq = a?.eq ?? null;
  } else if (selected.kind === 'main_st') {
    label = 'Main L/R';
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header bar */}
      <div className="flex items-center justify-between px-2 py-[3px] text-[9px] font-mono border-b border-[#1a2230]">
        <span className="text-[#3ddc84] font-bold tracking-wider">{label}</span>
        <span className="text-[#8993a6]">scene · {scene.meta.name || '—'}</span>
      </div>
      <div className="flex-1 flex">
        <div className="flex-1 min-w-0">
          <EqCurve eq={eq} />
        </div>
        <div className="w-[120px] border-l border-[#1a2230] p-1.5 flex flex-col text-[8.5px]">
          {!eq ? (
            <div className="text-[#5a6577] flex items-center justify-center h-full text-center">
              Tap a SEL button below to inspect a channel
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-[#7dd3fc] font-bold uppercase tracking-wider text-[8px]">EQ</span>
                <span className="text-[#5a6577] text-[7px] font-mono">SRC {src.toString().padStart(2, '0')}</span>
              </div>
              <div className="flex flex-col gap-[3px] mt-1">
                {eq.bands.map((b, i) => {
                  const colors = ['#3ddc84', '#22d3ee', '#a78bfa', '#e63946'];
                  const fmt = b.f >= 1000 ? `${(b.f/1000).toFixed(1)}k` : `${b.f.toFixed(0)}`;
                  return (
                    <div key={i} className="flex items-center gap-1">
                      <div className="w-1.5 h-1.5 rounded-full" style={{
                        background: colors[i],
                        opacity: eq?.on ? 1 : 0.4,
                      }} />
                      <span className="text-[#c8ccd6] tabular-nums w-9">{fmt}</span>
                      <span className="text-[#8993a6] tabular-nums w-7 text-right">
                        {b.g >= 0 ? '+' : ''}{b.g.toFixed(1)}
                      </span>
                      <span className="text-[#5a6577] text-[7px]">{b.type}</span>
                    </div>
                  );
                })}
              </div>
              <GrMeter thr={dynThr} on={dynOn} />
              <div className="flex items-center gap-1 mt-auto pt-2">
                <Badge label="EQ" on={eq.on} color="#3ddc84" />
                <Badge label="Cmp" on={dynOn} color="#22d3ee" />
                <Badge label="Gat" on={gateOn} color="#f3a712" />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
