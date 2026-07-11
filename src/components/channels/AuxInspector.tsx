import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { EQEditor } from './EQEditor';
import { colorHex, colorOptions } from '../common/colors';
import { faderToDb, dbToFader } from '../../core/writer';
import type { ColorCode } from '../../types/scene';
import { ChannelNotesPanel } from './ChannelNotesPanel';

export function AuxInspector() {
  const selected = useStore((s) => s.selected);
  const aux = useStore((s) =>
    selected.kind === 'auxin' && selected.index ? s.current.auxIns[selected.index - 1] : null
  );
  const buses = useStore((s) => s.current.buses);
  const setFader = useStore((s) => s.setAuxFader);
  const setMute = useStore((s) => s.setAuxMute);
  const setName = useStore((s) => s.setAuxName);
  const setColor = useStore((s) => s.setAuxColor);
  const setEqBand = useStore((s) => s.setAuxEqBand);
  const setSend = useStore((s) => s.setAuxSend);
  const setPan = useStore((s) => s.setAuxPan);

  if (!aux) return null;

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[200px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Aux In {aux.index}</div>
          <input
            value={aux.config.name}
            onChange={(e) => setName(aux.index, e.target.value)}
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
                onClick={() => setColor(aux.index, c)}
                className={'h-6 rounded border ' + (aux.config.color === c ? 'border-white' : 'border-console-700')}
                style={{ background: colorHex(c) }}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Fader value={aux.mix.fader} onChange={(v) => setFader(aux.index, v)} height={220} />
          <div className="flex flex-col items-center gap-2">
            <ToggleButton variant="mute" active={!aux.mix.on} onClick={() => setMute(aux.index, aux.mix.on)}>
              Mute
            </ToggleButton>
            <div className="flex flex-col items-center mt-2">
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={aux.mix.pan}
                onChange={(e) => setPan(aux.index, parseInt(e.target.value, 10))}
                className="w-20 accent-blue-500"
              />
              <div className="text-[10px] font-mono">
                {aux.mix.pan === 0 ? 'C' : (aux.mix.pan > 0 ? `R${aux.mix.pan}` : `L${Math.abs(aux.mix.pan)}`)}
              </div>
            </div>
          </div>
        </div>
      </aside>
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <EQEditor
          eq={aux.eq}
          onChange={(eq) => {
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(aux.eq.bands[i])) {
                setEqBand(aux.index, i, b);
              }
            });
          }}
        />
        <div className="bg-console-800 rounded border border-console-700 p-3">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-2">Bus Sends</div>
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 16 }, (_, i) => i + 1).map((b) => {
              const send = aux.mix.sends[b];
              const bus = buses[b - 1];
              const dbValue = send ? faderToDb(send.level) : -90;
              return (
                <div key={b} className="bg-console-900 border border-console-700 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: colorHex(bus?.config.color ?? 'OFF') }} />
                      <div className="text-[10px] font-mono truncate">{bus?.config.name || `MIX ${b}`}</div>
                    </div>
                    <ToggleButton size="sm" variant="on" active={send?.on ?? false} onClick={() => setSend(aux.index, b, { on: !(send?.on ?? false) })}>
                      {send?.on ? 'On' : 'Off'}
                    </ToggleButton>
                  </div>
                  <input
                    type="range"
                    min={-90}
                    max={10}
                    step={0.5}
                    value={dbValue}
                    onChange={(e) => setSend(aux.index, b, { level: dbToFader(parseFloat(e.target.value)) })}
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
          kind="auxin"
          index={aux.index}
          label={`Aux In ${aux.index}${aux.config.name ? ` – ${aux.config.name}` : ''}`}
        />
      </section>
    </div>
  );
}
