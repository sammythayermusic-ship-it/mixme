import { useState } from 'react';
import { useStore } from '../../core/store';
import { FX_SCHEMAS, getFxSchema, formatFxParam } from '../../core/fxParams';
import type { FxRack, FxType } from '../../types/scene';
import { Knob } from '../common/Knob';

// Curated FX type list, grouped for the type-picker.
const FX_GROUPS: Array<{ label: string; types: FxType[] }> = [
  { label: 'Off', types: ['OFF'] },
  { label: 'Reverb', types: ['HALL', 'AMBI', 'RPLT', 'ROOM', 'CHAM', 'PLAT', 'VREV', 'VRM', 'GATE', 'RVRS'] },
  { label: 'Delay', types: ['DLY', 'SDLY', '3TAP', '4TAP'] },
  { label: 'Modulation', types: ['CRS', 'FLNG', 'PHAS', 'DIMC', 'FILT', 'ROTA', 'TREM', 'SUB'] },
  { label: 'EQ', types: ['GEQ', 'GEQ2', 'TEQ', 'TEQ2', 'P1A', 'P1A2', 'PQ5', 'PQ5S'] },
  { label: 'Dynamics', types: ['DES', 'DES2', 'WAVD', 'LIM', 'CMB', 'CMB2'] },
  { label: 'Amp', types: ['AMP', 'AMP2', 'DRV', 'DRV2'] },
  { label: 'Pitch / Special', types: ['PIT', 'PIT2', 'FAC', 'FAC1M', 'FAC2'] },
];

export function FxView() {
  const racks = useStore((s) => s.current.fxRacks);
  const [selected, setSelected] = useState<number>(1);

  const rack = racks[selected - 1];

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* Sidebar — FX rack list */}
      <div className="w-48 border-r border-console-700 bg-console-900 p-3 overflow-y-auto space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-400">FX Racks</div>
        <div className="space-y-1">
          {racks.map((r) => (
            <button
              key={r.index}
              onClick={() => setSelected(r.index)}
              className={
                'w-full text-left px-2 py-1.5 rounded border text-xs transition ' +
                (r.index === selected
                  ? 'bg-accent-blue/20 border-accent-blue text-console-100'
                  : 'bg-console-800 border-console-700 hover:bg-console-700 text-console-200')
              }
            >
              <div className="flex items-center justify-between">
                <span className="font-mono">FX {r.index}</span>
                <span
                  className={
                    'font-mono text-[10px] uppercase ' +
                    (r.type === 'OFF' ? 'text-console-500' : 'text-accent-blue')
                  }
                >
                  {r.type}
                </span>
              </div>
              <div className="text-[10px] text-console-400 mt-0.5">
                {FX_SCHEMAS[r.type]?.display ?? (r.type === 'OFF' ? '— empty —' : r.type)}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Main editor */}
      {rack && <FxRackEditor rack={rack} />}
    </div>
  );
}

function FxRackEditor({ rack }: { rack: FxRack }) {
  const setType = useStore((s) => s.setFxRackType);
  const setSource = useStore((s) => s.setFxRackSource);
  const setParam = useStore((s) => s.setFxRackParam);

  const schema = getFxSchema(rack.type);
  const isOff = rack.type === 'OFF';

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-console-400">FX {rack.index}</div>
          <div className="text-xl font-bold text-console-100">{schema.display}</div>
          <div className="text-xs text-console-400 mt-1 max-w-xl">{schema.desc}</div>
        </div>
        <div className="flex flex-col gap-2 min-w-[260px]">
          <label className="block">
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Algorithm</div>
            <select
              value={rack.type}
              onChange={(e) => setType(rack.index, e.target.value as FxType)}
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            >
              {FX_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.types.map((t) => (
                    <option key={t} value={t}>
                      {t}
                      {FX_SCHEMAS[t] ? ` — ${FX_SCHEMAS[t]!.display}` : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="block">
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Routing / Source</div>
            <input
              type="text"
              value={rack.source}
              onChange={(e) => setSource(rack.index, e.target.value)}
              placeholder="INS or bus address"
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            />
            <div className="text-[10px] text-console-500 mt-0.5">
              <code>INS</code> for insert-style routing; otherwise an OSC address (e.g. <code>BUS01</code>).
            </div>
          </label>
        </div>
      </div>

      {isOff ? (
        <div className="bg-console-900 border border-console-700 rounded p-6 text-center text-console-400">
          <div className="text-sm">No FX assigned to this slot.</div>
          <div className="text-xs mt-1 text-console-500">Pick an algorithm above to enable parameters.</div>
        </div>
      ) : (
        <ParamGrid rack={rack} onChange={(p, v) => setParam(rack.index, p, v)} />
      )}

      <RawParamsTable rack={rack} onChange={(p, v) => setParam(rack.index, p, v)} />
    </div>
  );
}

function ParamGrid({
  rack,
  onChange,
}: {
  rack: FxRack;
  onChange: (paramIdx: number, value: number) => void;
}) {
  const schema = getFxSchema(rack.type);

  // 31-band GEQ gets a horizontal slider strip; everything else gets knob grid.
  if (rack.type === 'GEQ' || rack.type === 'GEQ2') {
    return (
      <div className="bg-console-900 border border-console-700 rounded p-3 overflow-x-auto">
        <div className="text-[10px] uppercase tracking-widest text-console-400 mb-2">31-Band Graphic EQ</div>
        <div className="flex gap-1 min-w-max">
          {schema.params.map((spec) => {
            const v = rack.params[spec.index] ?? 0;
            return (
              <div key={spec.index} className="flex flex-col items-center w-7">
                <input
                  type="range"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step ?? 0.5}
                  value={v}
                  onChange={(e) => onChange(spec.index, parseFloat(e.target.value))}
                  className="appearance-none bg-transparent w-32 -rotate-90 origin-center"
                  style={{ accentColor: '#3b82f6' }}
                />
                <div className="text-[9px] font-mono text-console-200 mt-1">{v.toFixed(1)}</div>
                <div className="text-[8px] text-console-500 mt-0.5 truncate w-full text-center">
                  {spec.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-console-900 border border-console-700 rounded p-4">
      <div className="text-[10px] uppercase tracking-widest text-console-400 mb-3">Parameters</div>
      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-4">
        {schema.params.map((spec) => {
          const v = rack.params[spec.index] ?? 0;
          if (spec.choices) {
            return (
              <div key={spec.index} className="flex flex-col gap-1">
                <div className="text-[10px] uppercase tracking-wider text-console-300">{spec.label}</div>
                <select
                  value={Math.max(0, Math.min(spec.choices.length - 1, Math.round(v)))}
                  onChange={(e) => onChange(spec.index, parseInt(e.target.value, 10))}
                  className="bg-console-800 border border-console-700 rounded px-2 py-1 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue"
                >
                  {spec.choices.map((c, i) => (
                    <option key={c} value={i}>{c}</option>
                  ))}
                </select>
              </div>
            );
          }
          return (
            <Knob
              key={spec.index}
              value={Math.max(spec.min, Math.min(spec.max, v))}
              min={spec.min}
              max={spec.max}
              size={56}
              label={spec.label}
              format={(x) => formatFxParam(spec, x)}
              onChange={(x) => onChange(spec.index, x)}
            />
          );
        })}
      </div>
    </div>
  );
}

function RawParamsTable({
  rack,
  onChange,
}: {
  rack: FxRack;
  onChange: (paramIdx: number, value: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // Show up to the highest non-zero index, padded to a multiple of 8.
  let lastNonZero = 0;
  for (let i = 0; i < rack.params.length; i++) {
    if (rack.params[i] !== 0) lastNonZero = i;
  }
  const visibleCount = Math.max(8, Math.ceil((lastNonZero + 1) / 8) * 8);

  return (
    <div className="bg-console-900 border border-console-700 rounded">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-3 py-2 text-[10px] uppercase tracking-widest text-console-400 hover:bg-console-800"
      >
        <span>Raw P1–P{visibleCount} ({rack.params.filter((p) => p !== 0).length} non-zero)</span>
        <span className="font-mono">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="p-3 grid grid-cols-4 lg:grid-cols-8 gap-2 border-t border-console-700">
          {Array.from({ length: visibleCount }, (_, i) => {
            const v = rack.params[i] ?? 0;
            return (
              <label key={i} className="flex flex-col gap-0.5">
                <span className="text-[9px] font-mono text-console-500">P{String(i + 1).padStart(2, '0')}</span>
                <input
                  type="number"
                  step={0.0001}
                  value={v}
                  onChange={(e) => onChange(i, parseFloat(e.target.value) || 0)}
                  className="bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-[11px] font-mono text-console-100 focus:outline-none focus:border-accent-blue"
                />
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
