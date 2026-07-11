// Home-group screens: EQ / Dyn / Sends. These are companions to HomeScreen
// and are reached by tapping the breadcrumb tabs above the central display
// (HOME / EQ / DYN / SENDS / SETUP). Each one focuses the page on a single
// processing block of the currently-selected channel/bus/aux.

import { useStore } from '../../../../core/store';
import type { EqBand, EqBlock, DynBlock, GateBlock, ChannelMixSend } from '../../../../types/scene';

// ---------------------------------------------------------------------------
// Shared math + drawing helpers (lifted from HomeScreen so each screen can
// render its own EQ shape independently — no cross-screen coupling).
// ---------------------------------------------------------------------------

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

const BAND_COLORS = ['#3ddc84', '#22d3ee', '#a78bfa', '#e63946'];
const BAND_LABELS = ['LO', 'LM', 'HM', 'HI'];

// ---------------------------------------------------------------------------
// EqScreen — full-screen EQ curve. Larger viewport than HomeScreen's compact
// panel; band markers are CLICKABLE so the operator can switch the active
// band straight from the curve. Also draws a vertical "active" guide.
// ---------------------------------------------------------------------------

interface EqScreenProps {
  /** Active band index (0..3). Mirrors EqualiserPanel's store-backed state. */
  activeBand?: number;
  /** Callback when a band marker is clicked. */
  onSelectBand?: (i: number) => void;
}

export function EqScreen({ activeBand = 2, onSelectBand }: EqScreenProps = {}) {
  // Subscribe directly to keep render reactive (resolveSelectionEq pulls a
  // snapshot only on first render — we want continuous updates from the
  // store). Mirrors HomeScreen's selector pattern.
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  let eq: EqBlock | null = null;
  let label = 'No selection';
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    if (ch) { eq = ch.eq; label = ch.config.name || `Ch ${selected.index}`; }
  } else if (selected.kind === 'bus' && selected.index) {
    const b = scene.buses[selected.index - 1];
    if (b) { eq = b.eq; label = b.config.name || `Mix ${selected.index}`; }
  } else if (selected.kind === 'auxin' && selected.index) {
    const a = scene.auxIns[selected.index - 1];
    if (a) { eq = a.eq; label = a.config.name || `Aux ${selected.index}`; }
  }

  const W = 360, H = 156, fMin = 20, fMax = 20000;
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

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-2 py-[3px] text-[9px] font-mono border-b border-[#1a2230]">
        <span className="text-[#3ddc84] font-bold tracking-wider">{label}</span>
        <span className="text-[#8993a6]">EQ · band {activeBand + 1}/{eq?.bands.length ?? 0}</span>
      </div>
      <div className="flex-1 min-h-0">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-full">
          {[-15, -10, -5, 0, 5, 10, 15].map((db) => {
            const y = H / 2 - (db / 18) * (H / 2);
            return (
              <g key={db}>
                <line x1={0} y1={y} x2={W} y2={y}
                  stroke={db === 0 ? '#3a4659' : '#1a2230'}
                  strokeWidth={db === 0 ? 1 : 0.5} />
                <text x={2} y={y - 1} fontSize="6" fill="#5a6577">{db > 0 ? `+${db}` : db}</text>
              </g>
            );
          })}
          {[100, 1000, 10000].map((f) => {
            const t = Math.log(f / fMin) / Math.log(fMax / fMin);
            const x = t * W;
            return (
              <g key={f}>
                <line x1={x} y1={0} x2={x} y2={H} stroke="#1a2230" strokeWidth={0.5} />
                <text x={x + 2} y={H - 2} fontSize="6.5" fill="#5a6577">
                  {f >= 1000 ? `${f/1000}k` : f}
                </text>
              </g>
            );
          })}
          {/* Active band guide line */}
          {eq?.on && eq.bands[activeBand] && (() => {
            const b = eq.bands[activeBand];
            const t = Math.log(b.f / fMin) / Math.log(fMax / fMin);
            const x = t * W;
            return <line x1={x} y1={0} x2={x} y2={H} stroke={BAND_COLORS[activeBand]} strokeWidth={0.6} strokeDasharray="2,2" opacity={0.5} />;
          })()}
          {/* EQ curve */}
          {eq?.on && (
            <polyline points={points.join(' ')} fill="none"
              stroke="#f3a712" strokeWidth={1.6}
              style={{ filter: 'drop-shadow(0 0 2px #f3a712)' }} />
          )}
          {/* Band markers — clickable */}
          {eq?.on && eq.bands.map((b, i) => {
            const t = Math.log(b.f / fMin) / Math.log(fMax / fMin);
            const x = t * W;
            const y = H / 2 - (b.g / 18) * (H / 2);
            const isActive = i === activeBand;
            return (
              <g key={i}
                style={{ cursor: onSelectBand ? 'pointer' : 'default' }}
                onClick={() => onSelectBand?.(i)}>
                <circle cx={x} cy={y} r={isActive ? 6 : 4} fill={BAND_COLORS[i]} stroke="#0a0c10" strokeWidth={1}
                  style={{ filter: `drop-shadow(0 0 ${isActive ? 4 : 2}px ${BAND_COLORS[i]})` }} />
                <text x={x} y={y - 8} textAnchor="middle" fontSize={isActive ? 8 : 7} fontWeight="bold"
                  fill={BAND_COLORS[i]}>{BAND_LABELS[i]}</text>
              </g>
            );
          })}
          {!eq && (
            <text x={W/2} y={H/2} textAnchor="middle" fontSize="10" fill="#5a6577">
              No selection · tap a SEL button below
            </text>
          )}
        </svg>
      </div>
      {/* Band readout strip */}
      {eq && (
        <div className="grid grid-cols-4 gap-1 px-1.5 py-1 border-t border-[#1a2230] text-[8px] font-mono">
          {eq.bands.map((b, i) => {
            const fStr = b.f >= 1000 ? `${(b.f/1000).toFixed(1)}k` : `${b.f.toFixed(0)}`;
            const isActive = i === activeBand;
            return (
              <button
                key={i}
                onClick={() => onSelectBand?.(i)}
                className="flex flex-col items-start rounded-[2px] px-1 py-0.5 text-left"
                style={{
                  background: isActive ? `${BAND_COLORS[i]}22` : 'transparent',
                  border: `1px solid ${isActive ? BAND_COLORS[i] : '#1a2230'}`,
                }}
              >
                <span className="text-[7px] font-bold tracking-wider"
                  style={{ color: BAND_COLORS[i] }}>
                  {BAND_LABELS[i]} · {b.type}
                </span>
                <span className="tabular-nums text-[#c8ccd6]">{fStr} Hz</span>
                <span className="tabular-nums"
                  style={{ color: b.g >= 0 ? '#3ddc84' : '#e63946' }}>
                  {b.g >= 0 ? '+' : ''}{b.g.toFixed(1)} dB
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DynScreen — comp/gate snapshot for the selected channel.
// ---------------------------------------------------------------------------
// Shows the dynamics block (comp) and the gate block side-by-side: each
// reads out THR/RATIO/ATTACK/RELEASE and the on-state. We add a simple GR
// meter for each — purely synthetic since MixMe is offline (no audio
// engine), but it tracks the threshold so dialing the knob shows movement.

function GrBar({ on, thr, max = 60 }: { on: boolean; thr: number; max?: number }) {
  // Map threshold to a 0..1 reduction estimate — tighter thresholds drive
  // bigger reductions. Fully synthetic; replaced by real metering when the
  // OSC live-connect lands.
  const reduction = on ? Math.max(0, Math.min(20, (thr + 60) / 3)) : 0;
  const lit = (reduction / 20) * max;
  return (
    <div className="flex items-center gap-1">
      <span className="text-[6.5px] font-mono text-[#5a6577] w-3 tracking-wider">GR</span>
      <div className="flex flex-row-reverse gap-[1.5px] flex-1 h-1.5">
        {Array.from({ length: max }).map((_, i) => (
          <div key={i} className="flex-1 rounded-[1px]" style={{
            background: i < lit ? '#f3a712' : '#0a0c10',
            boxShadow: i < lit ? '0 0 2px #f3a712' : 'inset 0 0 0 1px #1a1d22',
          }} />
        ))}
      </div>
      <span className="text-[6.5px] font-mono text-[#c8ccd6] tabular-nums w-7 text-right">
        −{reduction.toFixed(1)}
      </span>
    </div>
  );
}

function DynRow({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="flex items-baseline justify-between text-[8.5px] font-mono py-[1px]">
      <span className="text-[#5a6577] uppercase tracking-[0.12em] text-[7px]">{label}</span>
      <span className="tabular-nums text-right" style={{ color: emphasis ? '#f3a712' : '#c8ccd6' }}>
        {value}
      </span>
    </div>
  );
}

export function DynScreen() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  let label = 'No selection';
  let dyn: DynBlock | null = null;
  let gate: GateBlock | null = null;
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    label = ch?.config.name || `Ch ${selected.index}`;
    dyn = ch?.dyn ?? null;
    gate = ch?.gate ?? null;
  } else if (selected.kind === 'bus' && selected.index) {
    const b = scene.buses[selected.index - 1];
    label = b?.config.name || `Mix ${selected.index}`;
    dyn = b?.dyn ?? null;
  } else if (selected.kind === 'auxin' && selected.index) {
    const a = scene.auxIns[selected.index - 1];
    label = a?.config.name || `Aux ${selected.index}`;
    // Aux ins on the M32R don't carry a dynamics block — only EQ + insert.
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-2 py-[3px] text-[9px] font-mono border-b border-[#1a2230]">
        <span className="text-[#3ddc84] font-bold tracking-wider">{label}</span>
        <span className="text-[#8993a6]">Dynamics · Gate</span>
      </div>
      <div className="flex-1 grid grid-cols-2 gap-1.5 p-1.5">
        <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc]">
              Compressor
            </span>
            <span className="text-[7px] font-mono px-1 py-[1px] rounded-[2px] uppercase tracking-wider"
              style={{
                background: dyn?.on ? '#22d3ee' : '#0a0c10',
                color: dyn?.on ? '#0a0c10' : '#3a4659',
                border: `1px solid ${dyn?.on ? '#22d3ee' : '#1a1d22'}`,
              }}>
              {dyn?.on ? 'On' : 'Off'}
            </span>
          </div>
          {dyn ? (
            <>
              <DynRow label="Mode" value={dyn.mode} />
              <DynRow label="Thr" value={`${dyn.thr.toFixed(1)} dB`} emphasis />
              <DynRow label="Ratio" value={dyn.ratio} />
              <DynRow label="Attack" value={`${dyn.attack.toFixed(1)} ms`} />
              <DynRow label="Release" value={`${dyn.release.toFixed(0)} ms`} />
              <DynRow label="Mgain" value={`${dyn.mgain.toFixed(1)} dB`} />
              <div className="mt-1.5">
                <GrBar on={dyn.on} thr={dyn.thr} />
              </div>
            </>
          ) : <div className="text-[#5a6577] text-[8px] italic">No dynamics on this selection.</div>}
        </div>

        <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc]">
              Gate
            </span>
            <span className="text-[7px] font-mono px-1 py-[1px] rounded-[2px] uppercase tracking-wider"
              style={{
                background: gate?.on ? '#3ddc84' : '#0a0c10',
                color: gate?.on ? '#0a0c10' : '#3a4659',
                border: `1px solid ${gate?.on ? '#3ddc84' : '#1a1d22'}`,
              }}>
              {gate?.on ? 'On' : 'Off'}
            </span>
          </div>
          {gate ? (
            <>
              <DynRow label="Mode" value={gate.mode} />
              <DynRow label="Thr" value={`${gate.thr.toFixed(1)} dB`} emphasis />
              <DynRow label="Range" value={`${gate.range.toFixed(0)} dB`} />
              <DynRow label="Attack" value={`${gate.attack.toFixed(1)} ms`} />
              <DynRow label="Hold" value={`${gate.hold.toFixed(0)} ms`} />
              <DynRow label="Release" value={`${gate.release.toFixed(0)} ms`} />
              <div className="mt-1.5">
                <GrBar on={gate.on} thr={gate.thr} />
              </div>
            </>
          ) : <div className="text-[#5a6577] text-[8px] italic">No gate on this selection.</div>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SendsScreen — bus send levels for the selected channel.
// ---------------------------------------------------------------------------
// 16 buses × 1 send each. We render an 8-wide grid showing the level + on
// state + tap point. Per-send pan is omitted from this overview but lives
// in the Sends panel of the Channels tab.

function SendBar({ send, idx }: { send: ChannelMixSend | undefined; idx: number }) {
  const lvl = send?.level ?? 0;
  const on = send?.on ?? false;
  const pct = Math.round(lvl * 100);
  return (
    <div className="rounded-[2px] px-1 py-0.5 border text-[7.5px] font-mono"
      style={{
        background: on ? '#0a1623' : '#080a10',
        borderColor: on ? '#22d3ee44' : '#1a2230',
      }}>
      <div className="flex items-center justify-between">
        <span className="text-[#5a6577] tracking-wider text-[6.5px]">B{idx.toString().padStart(2, '0')}</span>
        <span className="text-[6.5px]" style={{ color: on ? '#22d3ee' : '#3a4659' }}>
          {send?.tap ?? 'PRE'}
        </span>
      </div>
      <div className="mt-0.5 h-1 rounded-[1px] bg-[#0a0c10] overflow-hidden">
        <div className="h-full rounded-[1px]" style={{
          width: `${Math.max(0, Math.min(100, pct))}%`,
          background: on ? '#22d3ee' : '#3a4659',
          boxShadow: on ? '0 0 3px #22d3ee88' : undefined,
        }} />
      </div>
      <div className="text-right tabular-nums mt-0.5" style={{ color: on ? '#c8ccd6' : '#3a4659' }}>
        {pct}%
      </div>
    </div>
  );
}

export function SendsScreen() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  let label = 'No selection';
  let sends: ChannelMixSend[] | null = null;
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    label = ch?.config.name || `Ch ${selected.index}`;
    sends = ch?.mix.sends ?? null;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-2 py-[3px] text-[9px] font-mono border-b border-[#1a2230]">
        <span className="text-[#3ddc84] font-bold tracking-wider">{label}</span>
        <span className="text-[#8993a6]">Bus sends 1–16</span>
      </div>
      {sends ? (
        <div className="flex-1 grid grid-cols-8 gap-1 p-1.5 content-start">
          {Array.from({ length: 16 }).map((_, i) => (
            <SendBar key={i} send={sends![i + 1]} idx={i + 1} />
          ))}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-[8px] text-[#5a6577]">
          Sends only apply to a channel selection.
        </div>
      )}
    </div>
  );
}
