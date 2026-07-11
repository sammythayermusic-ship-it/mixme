import { useStore } from '../../core/store';
import { Fader } from '../common/Fader';
import { ToggleButton } from '../common/Toggle';
import { EQEditor } from '../channels/EQEditor';
import { ChannelNotesPanel } from '../channels/ChannelNotesPanel';

export function MainInspector() {
  const selected = useStore((s) => s.selected);
  const stereo = useStore((s) => s.current.main.st);
  const mono = useStore((s) => s.current.main.m);

  const setStFader = useStore((s) => s.setMainStFader);
  const setStMute = useStore((s) => s.setMainStMute);
  const setMFader = useStore((s) => s.setMainMFader);
  const setMMute = useStore((s) => s.setMainMMute);
  const setStEqBand = useStore((s) => s.setMainStEqBand);
  const setStEqOn = useStore((s) => s.setMainStEqOn);
  const setMEqBand = useStore((s) => s.setMainMEqBand);
  const setMEqOn = useStore((s) => s.setMainMEqOn);

  const isMono = selected.kind === 'main_m';
  const target = isMono ? mono : stereo;

  return (
    <div className="flex-1 flex overflow-hidden">
      <aside className="w-[220px] bg-console-900 border-r border-console-700 p-3 flex flex-col gap-3">
        <div className="text-[10px] uppercase tracking-widest text-console-400">
          {isMono ? 'Main Mono / Center' : 'Main L / R'}
        </div>
        <div className="font-mono">{target.config.name}</div>
        <div className="flex items-center gap-3">
          <Fader
            value={target.mix.fader}
            onChange={(v) => (isMono ? setMFader(v) : setStFader(v))}
            height={240}
          />
          <ToggleButton
            variant="mute"
            active={!target.mix.on}
            onClick={() => (isMono ? setMMute(target.mix.on) : setStMute(target.mix.on))}
          >
            Mute
          </ToggleButton>
        </div>
      </aside>
      <section className="flex-1 overflow-y-auto p-3 space-y-3">
        <EQEditor
          eq={target.eq}
          onChange={(eq) => {
            // Diff incoming EQ block against the current target and dispatch
            // through typed setters. Same pattern as ChannelInspector — we
            // avoid blanket-replacing the EQ block so history entries stay
            // granular (one undo per knob nudge).
            const setEqOn = isMono ? setMEqOn : setStEqOn;
            const setEqBand = isMono ? setMEqBand : setStEqBand;
            if (eq.on !== target.eq.on) setEqOn(eq.on);
            eq.bands.forEach((b, i) => {
              if (JSON.stringify(b) !== JSON.stringify(target.eq.bands[i])) {
                setEqBand(i, b);
              }
            });
          }}
        />
        <ChannelNotesPanel
          kind={isMono ? 'main_m' : 'main_st'}
          label={isMono ? 'Main Mono / Center' : 'Main L / R'}
        />
      </section>
    </div>
  );
}
