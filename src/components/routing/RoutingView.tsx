// Routing view: input source assignments and output assignments.
//
// In a real M32R the routing matrix is more capable than what we surface
// here (block-level patches, link groups, dual-card swaps). v1 covers the
// fields most operators reach for from a tablet: per-channel input source,
// rear-panel main outs, aux outs, and the 16-channel Ultranet (P16) feed.
// Each row lets the user adjust source, PRE/POST tap, and polarity invert.

import { useStore } from '../../core/store';

const SOURCE_OPTIONS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'OFF' },
  ...Array.from({ length: 32 }, (_, i) => ({ id: i + 1, label: `Local ${i + 1}` })),
  ...Array.from({ length: 16 }, (_, i) => ({ id: i + 33, label: `AES50-A ${i + 1}` })),
  ...Array.from({ length: 16 }, (_, i) => ({ id: i + 49, label: `AES50-B ${i + 1}` })),
  ...Array.from({ length: 32 }, (_, i) => ({ id: i + 65, label: `Card ${i + 1}` })),
];

// Output bus picker — mixes 1..16, mains L/R/M, matrices 1..6, plus stems.
const OUTPUT_SOURCE_OPTIONS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'OFF' },
  ...Array.from({ length: 16 }, (_, i) => ({ id: 1 + i, label: `MIX ${i + 1}` })),
  { id: 17, label: 'MAIN L' },
  { id: 18, label: 'MAIN R' },
  { id: 19, label: 'MAIN M' },
  ...Array.from({ length: 6 }, (_, i) => ({ id: 20 + i, label: `MTX ${i + 1}` })),
];

function PosToggle({
  value,
  onChange,
}: {
  value: 'PRE' | 'POST';
  onChange: (v: 'PRE' | 'POST') => void;
}) {
  return (
    <button
      onClick={() => onChange(value === 'POST' ? 'PRE' : 'POST')}
      className={
        'text-[9px] font-mono uppercase px-1.5 py-0.5 rounded border ' +
        (value === 'POST'
          ? 'bg-console-700 border-console-600 text-console-100'
          : 'bg-accent-amber/20 border-accent-amber/60 text-accent-amber')
      }
      title="Toggle PRE / POST tap"
    >
      {value}
    </button>
  );
}

function InvertToggle({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      onClick={() => onChange(!value)}
      className={
        'text-[9px] font-mono uppercase px-1.5 py-0.5 rounded border ' +
        (value
          ? 'bg-accent-red/20 border-accent-red/60 text-accent-red'
          : 'bg-console-800 border-console-700 text-console-400')
      }
      title="Invert polarity (180°)"
    >
      Ø
    </button>
  );
}

export function RoutingView() {
  const channels = useStore((s) => s.current.channels);
  const outputs = useStore((s) => s.current.outputs);
  const setChannelSource = useStore((s) => s.setChannelSource);
  const setOutputMain = useStore((s) => s.setOutputMain);
  const setOutputMainPos = useStore((s) => s.setOutputMainPos);
  const setOutputMainInvert = useStore((s) => s.setOutputMainInvert);
  const setOutputAux = useStore((s) => s.setOutputAux);
  const setOutputAuxPos = useStore((s) => s.setOutputAuxPos);
  const setOutputAuxInvert = useStore((s) => s.setOutputAuxInvert);
  const setOutputP16 = useStore((s) => s.setOutputP16);
  const setOutputP16Pos = useStore((s) => s.setOutputP16Pos);
  const setOutputP16Invert = useStore((s) => s.setOutputP16Invert);
  const setOutputP16Iso = useStore((s) => s.setOutputP16Iso);

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---------- Channel Sources ------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded">
        <div className="px-3 py-2 border-b border-console-700 flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Channel Sources
          </div>
          <div className="text-[10px] text-console-400">32 input channels</div>
        </div>
        <div className="p-2 grid grid-cols-2 lg:grid-cols-4 gap-2">
          {channels.map((c) => (
            <div
              key={c.index}
              className="bg-console-800 border border-console-700 rounded px-2 py-1.5 flex items-center gap-2"
            >
              <div className="text-[11px] font-mono w-12 truncate text-console-200">
                Ch {String(c.index).padStart(2, '0')}
              </div>
              <select
                value={c.config.source}
                onChange={(e) => setChannelSource(c.index, parseInt(e.target.value, 10))}
                className="flex-1 bg-console-900 border border-console-700 rounded text-[11px] font-mono text-console-100 px-1 py-0.5 focus:outline-none focus:border-accent-blue"
              >
                {SOURCE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
        <div className="px-3 pb-2 text-[10px] text-console-500">
          Sources 1–32 are the rear-panel local inputs. AES50-A/B feeds appear when an SD16 or
          DL16 is connected. Card slots 1–32 are USB / DN32 expansion.
        </div>
      </div>

      {/* ---------- Rear Panel Main Outputs ------------------------------ */}
      <div className="bg-console-900 border border-console-700 rounded">
        <div className="px-3 py-2 border-b border-console-700 flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Rear Panel Main Outputs
          </div>
          <div className="text-[10px] text-console-400">16 outputs</div>
        </div>
        <div className="p-2 grid grid-cols-2 lg:grid-cols-4 gap-2">
          {outputs.mains.map((o, i) => (
            <div
              key={i}
              className="bg-console-800 border border-console-700 rounded px-2 py-1.5 flex items-center gap-2"
            >
              <div className="text-[11px] font-mono w-12 text-console-200">
                OUT {String(i + 1).padStart(2, '0')}
              </div>
              <select
                value={o.src}
                onChange={(e) => setOutputMain(i + 1, parseInt(e.target.value, 10))}
                className="flex-1 bg-console-900 border border-console-700 rounded text-[11px] font-mono text-console-100 px-1 py-0.5 focus:outline-none focus:border-accent-blue"
              >
                {OUTPUT_SOURCE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <PosToggle value={o.pos} onChange={(p) => setOutputMainPos(i + 1, p)} />
              <InvertToggle value={o.invert} onChange={(v) => setOutputMainInvert(i + 1, v)} />
            </div>
          ))}
        </div>
      </div>

      {/* ---------- Aux Outputs ----------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded">
        <div className="px-3 py-2 border-b border-console-700 flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Aux Outputs
          </div>
          <div className="text-[10px] text-console-400">8 outputs (rear panel TRS)</div>
        </div>
        <div className="p-2 grid grid-cols-2 lg:grid-cols-4 gap-2">
          {outputs.aux.map((o, i) => (
            <div
              key={i}
              className="bg-console-800 border border-console-700 rounded px-2 py-1.5 flex items-center gap-2"
            >
              <div className="text-[11px] font-mono w-12 text-console-200">
                AUX {String(i + 1).padStart(2, '0')}
              </div>
              <select
                value={o.src}
                onChange={(e) => setOutputAux(i + 1, parseInt(e.target.value, 10))}
                className="flex-1 bg-console-900 border border-console-700 rounded text-[11px] font-mono text-console-100 px-1 py-0.5 focus:outline-none focus:border-accent-blue"
              >
                {OUTPUT_SOURCE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <PosToggle value={o.pos} onChange={(p) => setOutputAuxPos(i + 1, p)} />
              <InvertToggle value={o.invert} onChange={(v) => setOutputAuxInvert(i + 1, v)} />
            </div>
          ))}
        </div>
      </div>

      {/* ---------- Ultranet (P16) -------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded">
        <div className="px-3 py-2 border-b border-console-700 flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Ultranet P16 (Personal Monitors)
          </div>
          <div className="text-[10px] text-console-400">16 channels</div>
        </div>
        <div className="p-2 grid grid-cols-2 lg:grid-cols-4 gap-2">
          {outputs.p16.map((o, i) => (
            <div
              key={i}
              className="bg-console-800 border border-console-700 rounded px-2 py-1.5 flex items-center gap-2"
            >
              <div className="text-[11px] font-mono w-12 text-console-200">
                P16 {String(i + 1).padStart(2, '0')}
              </div>
              <select
                value={o.src}
                onChange={(e) => setOutputP16(i + 1, parseInt(e.target.value, 10))}
                className="flex-1 bg-console-900 border border-console-700 rounded text-[11px] font-mono text-console-100 px-1 py-0.5 focus:outline-none focus:border-accent-blue"
              >
                {OUTPUT_SOURCE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <PosToggle value={o.pos} onChange={(p) => setOutputP16Pos(i + 1, p)} />
              <InvertToggle value={o.invert} onChange={(v) => setOutputP16Invert(i + 1, v)} />
              <button
                onClick={() => setOutputP16Iso(i + 1, !o.iso)}
                className={
                  'text-[9px] font-mono uppercase px-1.5 py-0.5 rounded border ' +
                  (o.iso
                    ? 'bg-accent-blue/20 border-accent-blue/60 text-accent-blue'
                    : 'bg-console-800 border-console-700 text-console-400')
                }
                title="Isolate from scene recall (mixer's ISO flag)"
              >
                ISO
              </button>
            </div>
          ))}
        </div>
        <div className="px-3 pb-2 text-[10px] text-console-500">
          ISO marks a P16 channel as scene-isolated — recalls won't overwrite the assignment.
        </div>
      </div>
    </div>
  );
}
