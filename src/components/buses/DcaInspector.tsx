import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { ChannelNotesPanel } from '../channels/ChannelNotesPanel';

export function DcaInspector() {
  const selected = useStore((s) => s.selected);
  const dca = useStore((s) =>
    selected.kind === 'dca' && selected.index ? s.current.dcas[selected.index - 1] : null
  );
  const channels = useStore((s) => s.current.channels);
  const setFader = useStore((s) => s.setDcaFader);
  const setMute = useStore((s) => s.setDcaMute);
  const setName = useStore((s) => s.setDcaName);

  if (!dca) return null;

  const assignedChannels = channels.filter((c) => c.grp.dca[dca.index - 1] === '1');

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[220px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div className="text-[10px] uppercase tracking-widest text-console-400">DCA {dca.index}</div>
        <input
          value={dca.config.name}
          onChange={(e) => setName(dca.index, e.target.value)}
          maxLength={12}
          className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-accent-blue"
        />
        <div className="flex items-center gap-3">
          <Fader value={dca.fader} onChange={(v) => setFader(dca.index, v)} height={240} />
          <ToggleButton variant="mute" active={!dca.on} onClick={() => setMute(dca.index, dca.on)}>
            Mute
          </ToggleButton>
        </div>
      </aside>
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <div className="bg-console-800 rounded border border-console-700 p-3">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-2">
            Assigned Channels ({assignedChannels.length})
          </div>
          {assignedChannels.length === 0 ? (
            <div className="text-[11px] text-console-400">
              No channels assigned to DCA {dca.index}. Assign channels from the channel inspector.
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2">
              {assignedChannels.map((c) => (
                <div key={c.index} className="bg-console-900 border border-console-700 rounded px-2 py-1 text-[11px] font-mono">
                  Ch {c.index} — {c.config.name || '(unnamed)'}
                </div>
              ))}
            </div>
          )}
        </div>
        <ChannelNotesPanel
          kind="dca"
          index={dca.index}
          label={`DCA ${dca.index}${dca.config.name ? ` – ${dca.config.name}` : ''}`}
        />
      </section>
    </div>
  );
}
