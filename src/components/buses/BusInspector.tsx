import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { colorHex, colorOptions } from '../common/colors';
import { EQEditor } from '../channels/EQEditor';
import { ChannelNotesPanel } from '../channels/ChannelNotesPanel';
import { faderToDb, dbToFader } from '../../core/writer';
import type { ColorCode } from '../../types/scene';

export function BusInspector() {
  const selected = useStore((s) => s.selected);
  const bus = useStore((s) =>
    selected.kind === 'bus' && selected.index ? s.current.buses[selected.index - 1] : null
  );
  const matrices = useStore((s) => s.current.matrices);

  const setFader = useStore((s) => s.setBusFader);
  const setMute = useStore((s) => s.setBusMute);
  const setName = useStore((s) => s.setBusName);
  const setColor = useStore((s) => s.setBusColor);
  const setEqBand = useStore((s) => s.setBusEqBand);
  const setSend = useStore((s) => s.setBusSend);

  if (!bus) return null;

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[220px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Mix Bus {bus.index}</div>
          <input
            value={bus.config.name}
            onChange={(e) => setName(bus.index, e.target.value)}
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
                onClick={() => setColor(bus.index, c)}
                className={'h-6 rounded border ' + (bus.config.color === c ? 'border-white' : 'border-console-700')}
                style={{ background: colorHex(c) }}
              />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Fader value={bus.mix.fader} onChange={(v) => setFader(bus.index, v)} height={240} />
          <ToggleButton variant="mute" active={!bus.mix.on} onClick={() => setMute(bus.index, bus.mix.on)}>
            Mute
          </ToggleButton>
        </div>
      </aside>

      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <EQEditor
          eq={bus.eq}
          onChange={(eq) => {
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(bus.eq.bands[i])) {
                setEqBand(bus.index, i, b);
              }
            });
          }}
        />
        <div className="bg-console-800 rounded border border-console-700 p-3">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-2">Matrix Sends</div>
          <div className="grid grid-cols-3 gap-2">
            {Array.from({ length: 6 }, (_, i) => i + 1).map((m) => {
              const send = bus.mix.sends[m];
              const mtx = matrices[m - 1];
              const dbValue = send ? faderToDb(send.level) : -90;
              return (
                <div key={m} className="bg-console-900 border border-console-700 rounded p-2">
                  <div className="flex items-center justify-between mb-1">
                    <div className="font-mono text-[11px]">{mtx?.config.name || `MTX ${m}`}</div>
                    <ToggleButton size="sm" variant="on" active={send?.on ?? false} onClick={() => setSend(bus.index, m, !(send?.on ?? false), send?.level ?? 0)}>
                      {send?.on ? 'On' : 'Off'}
                    </ToggleButton>
                  </div>
                  <input
                    type="range"
                    min={-90}
                    max={10}
                    step={0.5}
                    value={dbValue}
                    onChange={(e) => setSend(bus.index, m, send?.on ?? false, dbToFader(parseFloat(e.target.value)))}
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
          kind="bus"
          index={bus.index}
          label={`Mix Bus ${bus.index}${bus.config.name ? ` – ${bus.config.name}` : ''}`}
        />
      </section>
    </div>
  );
}
