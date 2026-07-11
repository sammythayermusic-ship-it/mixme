// MAIN BUS section.
//
// On the real M32R the M/C LEVEL knob drives the mono-center bus output
// level, and the PAN/BAL knob acts on the *currently selected channel's
// pan* (the same knob doubles as a strip-pan control when you SEL a
// channel). We mirror that: PAN/BAL reads/writes the selected channel's
// pan field. When nothing channel-like is selected the knob disables.

import { useStore } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

export function MainBusPanel() {
  const main = useStore((s) => s.current.main);
  const monoLink = useStore((s) => s.current.config.mono?.link ?? false);
  const setMonoLink = useStore((s) => s.setMonoLink);
  const setMainMFader = useStore((s) => s.setMainMFader);
  const setMainStMute = useStore((s) => s.setMainStMute);

  // PAN/BAL — context-sensitive on the selected channel/aux/bus
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);
  const setChannelPan = useStore((s) => s.setChannelPan);
  const setAuxPan = useStore((s) => s.setAuxPan);
  const setFxRtnPan = useStore((s) => s.setFxRtnPan);

  let panValue = 0;
  let panTargetLabel = '—';
  let setPan: ((v: number) => void) | null = null;
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    panValue = ch?.mix.pan ?? 0;
    panTargetLabel = ch?.config.name || `Ch ${selected.index}`;
    setPan = (v) => setChannelPan(selected.index!, Math.round(v));
  } else if (selected.kind === 'auxin' && selected.index) {
    const a = scene.auxIns[selected.index - 1];
    panValue = a?.mix.pan ?? 0;
    panTargetLabel = a?.config.name || `Aux ${selected.index}`;
    setPan = (v) => setAuxPan(selected.index!, Math.round(v));
  } else if (selected.kind === 'fxrtn' && selected.index) {
    const f = scene.fxReturns[selected.index - 1];
    panValue = f?.mix.pan ?? 0;
    panTargetLabel = f?.config.name || `FX ${selected.index}`;
    setPan = (v) => setFxRtnPan(selected.index!, Math.round(v));
  }

  const mLevel = main.m.mix.fader;

  return (
    <Section label="Main Bus" className="w-[180px]">
      <div className="flex items-end justify-around gap-2">
        <HwKnob
          value={mLevel}
          min={0}
          max={1}
          size={56}
          arc
          arcColor="#3ddc84"
          label="M/C Level"
          readout={`${(mLevel * 100).toFixed(0)}%`}
          onChange={(v) => setMainMFader(v)}
        />
        <HwKnob
          value={panValue}
          min={-100}
          max={100}
          size={56}
          arc
          arcColor="#22d3ee"
          bipolar
          label={`Pan · ${panTargetLabel}`}
          readout={panValue === 0 ? 'C' : (panValue > 0 ? `R ${panValue}` : `L ${-panValue}`)}
          disabled={!setPan}
          onChange={(v) => setPan?.(v)}
        />
      </div>
      <div className="flex items-center gap-1 mt-2">
        <HwButton variant="default" active={monoLink} onClick={() => setMonoLink(!monoLink)}>
          Mono Centr
        </HwButton>
        <HwButton
          variant="on"
          active={main.st.mix.on}
          onClick={() => setMainStMute(main.st.mix.on)}
          title="Toggle main stereo bus on/off"
        >
          Main Stereo
        </HwButton>
        <div className="ml-auto" />
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}
