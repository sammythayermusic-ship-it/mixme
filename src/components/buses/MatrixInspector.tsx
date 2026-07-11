import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { EQEditor } from '../channels/EQEditor';
import { ChannelNotesPanel } from '../channels/ChannelNotesPanel';

export function MatrixInspector() {
  const selected = useStore((s) => s.selected);
  const mtx = useStore((s) =>
    selected.kind === 'matrix' && selected.index ? s.current.matrices[selected.index - 1] : null
  );
  const setFader = useStore((s) => s.setMatrixFader);
  const setMute = useStore((s) => s.setMatrixMute);
  const setName = useStore((s) => s.setMatrixName);
  const setEqBand = useStore((s) => s.setMatrixEqBand);
  const setEqOn = useStore((s) => s.setMatrixEqOn);

  if (!mtx) return null;

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[220px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div className="text-[10px] uppercase tracking-widest text-console-400">Matrix {mtx.index}</div>
        <input
          value={mtx.config.name}
          onChange={(e) => setName(mtx.index, e.target.value)}
          maxLength={12}
          className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-accent-blue"
        />
        <div className="flex items-center gap-3">
          <Fader value={mtx.mix.fader} onChange={(v) => setFader(mtx.index, v)} height={240} />
          <ToggleButton variant="mute" active={!mtx.mix.on} onClick={() => setMute(mtx.index, mtx.mix.on)}>
            Mute
          </ToggleButton>
        </div>
      </aside>
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <EQEditor
          eq={mtx.eq}
          onChange={(eq) => {
            // Diff and dispatch through typed setters so history entries stay
            // granular (one undo per band nudge).
            if (eq.on !== mtx.eq.on) setEqOn(mtx.index, eq.on);
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(mtx.eq.bands[i])) {
                setEqBand(mtx.index, i, b);
              }
            });
          }}
        />
        <div className="text-[11px] text-console-400">
          Matrix sources are routed via the routing matrix view (sources from buses or main mixes).
        </div>
        <ChannelNotesPanel
          kind="matrix"
          index={mtx.index}
          label={`Matrix ${mtx.index}${mtx.config.name ? ` – ${mtx.config.name}` : ''}`}
        />
      </section>
    </div>
  );
}
