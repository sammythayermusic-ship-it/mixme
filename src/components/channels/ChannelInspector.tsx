import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { colorHex, colorOptions } from '../common/colors';
import type { ColorCode } from '../../types/scene';
import { EQEditor } from './EQEditor';
import { DynamicsPanel } from './DynamicsPanel';
import { GatePanel } from './GatePanel';
import { PreampPanel } from './PreampPanel';
import { InsertPanel } from './InsertPanel';
import { SendsPanel } from './SendsPanel';
import { ChannelNotesPanel } from './ChannelNotesPanel';

export function ChannelInspector() {
  const selected = useStore((s) => s.selected);
  const channel = useStore((s) =>
    selected.kind === 'channel' && selected.index ? s.current.channels[selected.index - 1] : null
  );
  const setName = useStore((s) => s.setChannelName);
  const setColor = useStore((s) => s.setChannelColor);
  const setIcon = useStore((s) => s.setChannelIcon);
  const setMute = useStore((s) => s.setChannelMute);
  const setPan = useStore((s) => s.setChannelPan);
  const setFader = useStore((s) => s.setChannelFader);
  const setEqBand = useStore((s) => s.setChannelEqBand);
  const setEqOn = useStore((s) => s.setChannelEqOn);
  const setDynParam = useStore((s) => s.setChannelDynParam);
  const setDynOn = useStore((s) => s.setChannelDynOn);
  const setGateParam = useStore((s) => s.setChannelGateParam);
  const setGateOn = useStore((s) => s.setChannelGateOn);
  const setDcaAssign = useStore((s) => s.setDcaAssign);
  const setMuteAssign = useStore((s) => s.setMuteAssign);
  const setAutomix = useStore((s) => s.setChannelAutomix);

  if (!channel) {
    return (
      <div className="flex-1 flex items-center justify-center text-console-400">
        Select a channel from the fader bank below to begin editing.
      </div>
    );
  }

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* Left: identity strip */}
      <aside className="w-[200px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
            Input {String(channel.index).padStart(2, '0')}
          </div>
          <input
            value={channel.config.name}
            onChange={(e) => setName(channel.index, e.target.value)}
            placeholder="Name…"
            maxLength={12}
            className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
          />
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Color</div>
          <div className="grid grid-cols-8 gap-1">
            {colorOptions.map((c: ColorCode) => (
              <button
                key={c}
                onClick={() => setColor(channel.index, c)}
                className={
                  'h-6 rounded border ' +
                  (channel.config.color === c ? 'border-white' : 'border-console-700')
                }
                style={{ background: colorHex(c) }}
                title={c}
              />
            ))}
          </div>
        </div>

        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
            Scribble Icon
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIcon(channel.index, channel.config.icon - 1)}
              disabled={channel.config.icon <= 1}
              className="w-7 h-7 rounded border border-console-700 bg-console-800 hover:bg-console-700 text-console-200 text-sm disabled:opacity-40"
              title="Previous icon"
            >
              ◀
            </button>
            <input
              type="number"
              min={1}
              max={74}
              value={channel.config.icon}
              onChange={(e) =>
                setIcon(channel.index, parseInt(e.target.value, 10) || 1)
              }
              className="flex-1 bg-console-800 border border-console-700 rounded px-2 py-1 text-center text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            />
            <button
              onClick={() => setIcon(channel.index, channel.config.icon + 1)}
              disabled={channel.config.icon >= 74}
              className="w-7 h-7 rounded border border-console-700 bg-console-800 hover:bg-console-700 text-console-200 text-sm disabled:opacity-40"
              title="Next icon"
            >
              ▶
            </button>
          </div>
          <div className="text-[9px] text-console-500 mt-0.5">
            Glyph index 1–74 from the M32R icon set.
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Fader value={channel.mix.fader} onChange={(v) => setFader(channel.index, v)} height={220} />
          <div className="flex flex-col items-center gap-2">
            <ToggleButton variant="mute" active={!channel.mix.on} onClick={() => setMute(channel.index, channel.mix.on)}>
              Mute
            </ToggleButton>
            <ToggleButton variant="solo" active={false} onClick={() => { /* solo not stored in scene */ }}>
              Solo
            </ToggleButton>
            <div className="flex flex-col items-center mt-2">
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={channel.mix.pan}
                onChange={(e) => setPan(channel.index, parseInt(e.target.value, 10))}
                className="w-20 accent-blue-500"
              />
              <div className="text-[10px] font-mono">
                {channel.mix.pan === 0 ? 'C' : (channel.mix.pan > 0 ? `R${channel.mix.pan}` : `L${Math.abs(channel.mix.pan)}`)}
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">DCA Assign</div>
          <div className="grid grid-cols-4 gap-1">
            {Array.from({ length: 8 }, (_, i) => i + 1).map((d) => (
              <ToggleButton
                key={d}
                size="sm"
                active={channel.grp.dca[d - 1] === '1'}
                onClick={() => setDcaAssign(channel.index, d, channel.grp.dca[d - 1] !== '1')}
              >
                {d}
              </ToggleButton>
            ))}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Mute Group</div>
          <div className="grid grid-cols-6 gap-1">
            {Array.from({ length: 6 }, (_, i) => i + 1).map((m) => (
              <ToggleButton
                key={m}
                size="sm"
                variant="mute"
                active={channel.grp.mute[m - 1] === '1'}
                onClick={() => setMuteAssign(channel.index, m, channel.grp.mute[m - 1] !== '1')}
              >
                {m}
              </ToggleButton>
            ))}
          </div>
        </div>

        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Automix</div>
          <div className="grid grid-cols-3 gap-1">
            {(['OFF', 'X', 'Y'] as const).map((g) => (
              <ToggleButton
                key={g}
                size="sm"
                variant={g === 'OFF' ? 'default' : 'on'}
                active={channel.automix.group === g}
                onClick={() => setAutomix(channel.index, g, channel.automix.weight)}
              >
                {g}
              </ToggleButton>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-1">
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              value={channel.automix.weight}
              onChange={(e) =>
                setAutomix(channel.index, channel.automix.group, parseFloat(e.target.value) || 0)
              }
              disabled={channel.automix.group === 'OFF'}
              className="flex-1 accent-blue-500 disabled:opacity-50"
            />
            <span className="text-[10px] font-mono text-console-300 w-10 text-right">
              {channel.automix.weight >= 0 ? '+' : ''}
              {channel.automix.weight.toFixed(1)}
            </span>
          </div>
        </div>
      </aside>

      {/* Right: processing */}
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <PreampPanel channel={channel} />
        <GatePanel
          gate={channel.gate}
          onChange={(g) => {
            // Apply changed fields one by one through typed setters (cheap & safe).
            (Object.keys(g) as Array<keyof typeof g>).forEach((k) => {
              const a: any = (g as any)[k];
              const b: any = (channel.gate as any)[k];
              if (JSON.stringify(a) !== JSON.stringify(b)) {
                if (k === 'on') setGateOn(channel.index, a);
                else setGateParam(channel.index, k, a);
              }
            });
          }}
        />
        <DynamicsPanel
          dyn={channel.dyn}
          onChange={(d) => {
            (Object.keys(d) as Array<keyof typeof d>).forEach((k) => {
              const a: any = (d as any)[k];
              const b: any = (channel.dyn as any)[k];
              if (JSON.stringify(a) !== JSON.stringify(b)) {
                if (k === 'on') setDynOn(channel.index, a);
                else setDynParam(channel.index, k, a);
              }
            });
          }}
        />
        <EQEditor
          eq={channel.eq}
          onChange={(eq) => {
            if (eq.on !== channel.eq.on) setEqOn(channel.index, eq.on);
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(channel.eq.bands[i])) {
                setEqBand(channel.index, i, b);
              }
            });
          }}
        />
        <InsertPanel channel={channel} />
        <ChannelNotesPanel
          kind="channel"
          index={channel.index}
          label={`Channel ${String(channel.index).padStart(2, '0')}${channel.config.name ? ` – ${channel.config.name}` : ''}`}
        />
        <SendsPanel channel={channel} />
      </section>
    </div>
  );
}
