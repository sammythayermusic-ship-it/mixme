import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { EQEditor } from './EQEditor';
import { colorHex, colorOptions } from '../common/colors';
import { faderToDb, dbToFader } from '../../core/writer';
import type { ColorCode } from '../../types/scene';
import { ChannelNotesPanel } from './ChannelNotesPanel';

export function FxRtnInspector() {
  const selected = useStore((s) => s.selected);
  const fxr = useStore((s) =>
    selected.kind === 'fxrtn' && selected.index ? s.current.fxReturns[selected.index - 1] : null
  );
  const buses = useStore((s) => s.current.buses);
  const setFader = useStore((s) => s.setFxRtnFader);
  const setMute = useStore((s) => s.setFxRtnMute);
  const setName = useStore((s) => s.setFxRtnName);
  const setColor = useStore((s) => s.setFxRtnColor);
  const setSend = useStore((s) => s.setFxRtnSend);
  const setPan = useStore((s) => s.setFxRtnPan);
  const setEqBand = useStore((s) => s.setFxRtnEqBand);
  const setEqOn = useStore((s) => s.setFxRtnEqOn);

  if (!fxr) return null;

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[200px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">FX Return {fxr.index}</div>
          <input
            value={fxr.config.name}
            onChange={(e) => setName(fxr.index, e.target.value)}
            placeholder="Name…"
            maxLength={12}
            className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-accent-blue"
          />
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Color</div>
          <div className="grid grid-cols-8 gap-1">
            {colorOptions.map((c: ColorCode) => (
              <button
                key={c}
                onClick={() => setColor(fxr.index, c)}
                className={'h-6 rounded border ' + (fxr.config.color === c ? 'border-white' : 'border-console-700')}
                style={{ background: colorHex(c) }}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Fader value={fxr.mix.fader} onChange={(v) => setFader(fxr.index, v)} height={220} />
          <div className="flex flex-col items-center gap-2">
            <ToggleButton variant="mute" active={!fxr.mix.on} onClick={() => setMute(fxr.index, fxr.mix.on)}>
              Mute
            </ToggleButton>
            <div className="flex flex-col items-center mt-2">
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={fxr.mix.pan}
                onChange={(e) => setPan(fxr.index, parseInt(e.target.value, 10))}
                className="w-20 accent-blue-500"
              />
              <div className="text-[10px] font-mono">
                {fxr.mix.pan === 0 ? 'C' : (fxr.mix.pan > 0 ? `R${fxr.mix.pan}` : `L${Math.abs(fxr.mix.pan)}`)}
              </div>
            </div>
          </div>
        </div>
      </aside>
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <EQEditor
          eq={fxr.eq}
          onChange={(eq) => {
            // Diff and dispatch through typed setters. FX returns get the
            // same per-band granularity as channels — this matters for the
            // post-Reverb high-cut tweak that operators routinely undo.
            if (eq.on !== fxr.eq.on) setEqOn(fxr.index, eq.on);
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(fxr.eq.bands[i])) {
                setEqBand(fxr.index, i, b);
              }
            });
          }}
        />
        <div className="bg-console-800 rounded border border-console-700 p-3">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-2">Bus Sends</div>
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 16 }, (_, i) => i + 1).map((b) => {
              const send = fxr.mix.sends[b];
              const bus = buses[b - 1];
              const dbValue = send ? faderToDb(send.level) : -90;
              return (
                <div key={b} className="bg-console-900 border border-console-700 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: colorHex(bus?.config.color ?? 'OFF') }} />
                      <div className="text-[10px] font-mono truncate">{bus?.config.name || `MIX ${b}`}</div>
                    </div>
                    <ToggleButton size="sm" variant="on" active={send?.on ?? false} onClick={() => setSend(fxr.index, b, { on: !(send?.on ?? false) })}>
                      {send?.on ? 'On' : 'Off'}
                    </ToggleButton>
                  </div>
                  <input
                    type="range"
                    min={-90}
                    max={10}
                    step={0.5}
                    value={dbValue}
                    onChange={(e) => setSend(fxr.index, b, { level: dbToFader(parseFloat(e.target.value)) })}
                    className="w-full accent-blue-500"
                  />
                  <div className="text-[10px] font-mono text-right">
                    {dbValue <= -89.5 ? '−∞' : `${dbValue >= 0 ? '+' : ''}${dbValue.toFixed(1)} dB`}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <ChannelNotesPanel
          kind="fxrtn"
          index={fxr.index}
          label={`FX Return ${fxr.index}${fxr.config.name ? ` – ${fxr.config.name}` : ''}`}
        />
      </section>
    </div>
  );
}
