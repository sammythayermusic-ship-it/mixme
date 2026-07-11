import type { EqBand, EqBlock } from '../../types/scene';
import { Knob } from '../common/Knob';
import { ToggleButton } from '../common/Toggle';

interface EQEditorProps {
  eq: EqBlock;
  onChange: (eq: EqBlock) => void;
  showOnToggle?: boolean;
}

const BAND_TYPES: EqBand['type'][] = ['LCut', 'LShv', 'PEQ', 'VEQ', 'HShv', 'HCut'];
const BAND_COLORS = ['#3ddc84', '#22d3ee', '#f3a712', '#a78bfa', '#3b82f6', '#e63946'];

/** Draw the combined EQ response curve. */
function eqResponse(eq: EqBlock, freq: number): number {
  let gainDb = 0;
  for (const b of eq.bands) {
    gainDb += bandResponse(b, freq);
  }
  return gainDb;
}

function bandResponse(band: EqBand, f: number): number {
  // Approximate biquad responses for visualization purposes only.
  const w = f / band.f;
  const q = Math.max(0.3, band.q);
  switch (band.type) {
    case 'PEQ':
    case 'VEQ': {
      const denom = 1 + Math.pow((Math.log2(w) * q), 2) * 4;
      return band.g / denom;
    }
    case 'LShv': {
      // Below band.f: full gain; above: 0
      return band.g * (1 - 1 / (1 + Math.pow(band.f / Math.max(f, 1), 2)));
    }
    case 'HShv': {
      return band.g * (1 - 1 / (1 + Math.pow(f / band.f, 2)));
    }
    case 'LCut': {
      // 12 dB/oct high-pass below band.f
      const ratio = f / band.f;
      const mag = ratio * ratio / Math.sqrt(1 + Math.pow(ratio, 4));
      return 20 * Math.log10(Math.max(mag, 1e-3));
    }
    case 'HCut': {
      const ratio = f / band.f;
      const mag = 1 / Math.sqrt(1 + Math.pow(ratio, 4));
      return 20 * Math.log10(Math.max(mag, 1e-3));
    }
  }
  return 0;
}

function EqCurve({ eq }: { eq: EqBlock }) {
  const W = 360;
  const H = 110;
  const fMin = 20;
  const fMax = 20000;
  const points: string[] = [];
  for (let x = 0; x <= W; x++) {
    const t = x / W;
    const f = fMin * Math.pow(fMax / fMin, t);
    const g = eqResponse(eq, f);
    const y = H / 2 - (g / 18) * (H / 2);
    points.push(`${x.toFixed(1)},${Math.max(0, Math.min(H, y)).toFixed(1)}`);
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[110px] bg-console-900 rounded border border-console-700">
      {/* Grid */}
      {[-15, -10, -5, 0, 5, 10, 15].map((db) => {
        const y = H / 2 - (db / 18) * (H / 2);
        return (
          <g key={db}>
            <line x1={0} y1={y} x2={W} y2={y} stroke="#1f2734" strokeWidth={db === 0 ? 1.5 : 0.5} />
            <text x={2} y={y - 1} fontSize="8" fill="#5a6577">{db > 0 ? `+${db}` : db}</text>
          </g>
        );
      })}
      {[100, 1000, 10000].map((freq) => {
        const t = Math.log(freq / fMin) / Math.log(fMax / fMin);
        const x = t * W;
        return (
          <g key={freq}>
            <line x1={x} y1={0} x2={x} y2={H} stroke="#1f2734" strokeWidth={0.5} />
            <text x={x + 2} y={H - 2} fontSize="8" fill="#5a6577">
              {freq >= 1000 ? `${freq / 1000}k` : freq}
            </text>
          </g>
        );
      })}
      {/* Curve */}
      <polyline
        fill="none"
        stroke={eq.on ? '#3b82f6' : '#5a6577'}
        strokeWidth={2}
        points={points.join(' ')}
      />
      {/* Band markers */}
      {eq.bands.map((b, i) => {
        const t = Math.log(b.f / fMin) / Math.log(fMax / fMin);
        const x = t * W;
        const y = H / 2 - (b.g / 18) * (H / 2);
        return (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={4}
            fill={BAND_COLORS[i] ?? '#fff'}
            stroke="#0a0d12"
            strokeWidth={1}
            opacity={eq.on ? 1 : 0.4}
          />
        );
      })}
    </svg>
  );
}

export function EQEditor({ eq, onChange, showOnToggle = true }: EQEditorProps) {
  function setBand(i: number, patch: Partial<EqBand>) {
    const bands = [...eq.bands] as [EqBand, EqBand, EqBand, EqBand];
    bands[i] = { ...bands[i], ...patch };
    onChange({ ...eq, bands });
  }

  return (
    <div className="bg-console-800 rounded border border-console-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">Equalizer</div>
        {showOnToggle && (
          <ToggleButton variant="on" active={eq.on} onClick={() => onChange({ ...eq, on: !eq.on })}>
            {eq.on ? 'On' : 'Off'}
          </ToggleButton>
        )}
      </div>
      <EqCurve eq={eq} />
      <div className="grid grid-cols-4 gap-2">
        {eq.bands.map((b, i) => (
          <div key={i} className="bg-console-900 border border-console-700 rounded p-2">
            <div className="flex items-center justify-between mb-1">
              <div className="text-[10px] font-mono" style={{ color: BAND_COLORS[i] }}>BAND {i + 1}</div>
              <select
                value={b.type}
                onChange={(e) => setBand(i, { type: e.target.value as EqBand['type'] })}
                className="text-[10px] bg-console-700 text-console-100 border border-console-600 rounded px-1"
              >
                {BAND_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-1 mt-2">
              <Knob
                value={b.f} min={20} max={20000} log
                onChange={(f) => setBand(i, { f })}
                size={40}
                label="f"
                format={(v) => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0)}
              />
              <Knob
                value={b.g} min={-15} max={15} bipolar
                onChange={(g) => setBand(i, { g })}
                size={40}
                label="dB"
                format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
              />
              <Knob
                value={b.q} min={0.3} max={10} log
                onChange={(q) => setBand(i, { q })}
                size={40}
                label="Q"
                format={(v) => v.toFixed(2)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
