// CONFIG/PREAMP section. Two large knobs (Gain, Frequency) flank a vertical
// CLIP/SIG meter strip. 48V and Low Cut buttons sit below.

import { useStore } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

export function PreampPanel() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);
  const setHa = useStore((s) => s.setHeadampGain);
  const setHpf = useStore((s) => s.setChannelHpf);
  const setPhantom = useStore((s) => s.setChannelPhantom);

  const ch = selected.kind === 'channel' && selected.index ? scene.channels[selected.index - 1] : null;
  const editable = !!ch;
  const haIdx = ch?.config.source ?? 0;
  // Headamps only exist for local mic inputs (source 1..32 → haIdx ≥ 1).
  // For source 0 (off) or non-local, the headamp slot doesn't apply.
  const headamp = ch && haIdx > 0 ? scene.headamps[haIdx] : null;
  const gain = headamp?.gain ?? 0;
  const phantom = headamp?.phantom ?? false;
  const hpfOn = ch?.preamp.hpon ?? false;
  const hpfHz = ch?.preamp.hpf ?? 100;
  const haEditable = !!headamp;

  const idx = selected.kind === 'channel' ? selected.index : null;

  return (
    <Section label="Config / Preamp">
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="flex flex-col items-center">
          <HwKnob
            value={gain}
            min={-12}
            max={60}
            arc
            arcColor="#3ddc84"
            label="Gain"
            readout={haEditable ? `${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB` : '— dB'}
            size={64}
            disabled={!haEditable}
            onChange={(v) => haEditable && setHa(haIdx, v)}
          />
        </div>
        {/* CLIP / SIG ladder */}
        <div className="flex items-end gap-1 self-stretch py-1">
          <div className="flex flex-col gap-[2px] justify-end">
            {['#e63946', '#e63946', '#f3a712', '#f3a712', '#3ddc84', '#3ddc84'].map((c, i) => {
              const lit = (gain + 12) / 72 > (5 - i) / 6;
              return (
                <div
                  key={i}
                  className="w-1.5 h-1.5 rounded-[1px]"
                  style={{
                    background: lit ? c : '#0a0c10',
                    boxShadow: lit ? `0 0 4px ${c}` : 'inset 0 0 0 1px #1a1d22',
                  }}
                />
              );
            })}
          </div>
          <div className="flex flex-col text-[6.5px] font-mono text-console-400 leading-[7px] gap-[2px] justify-end">
            <span>CLIP</span><span>0</span><span>-3</span><span>-6</span><span>-12</span><span>SIG</span>
          </div>
        </div>
        <div className="flex flex-col items-center">
          <HwKnob
            value={hpfHz}
            min={20}
            max={400}
            log
            arc
            arcColor="#22d3ee"
            label="Frequency"
            readout={`${hpfHz.toFixed(0)} Hz`}
            size={56}
            disabled={!editable}
            onChange={(v) => idx && setHpf(idx, hpfOn, v)}
          />
        </div>
      </div>
      <div className="flex items-center gap-1 mt-2">
        <HwButton
          variant="talk"
          active={phantom}
          onClick={() => idx && setPhantom(idx, !phantom)}
          disabled={!haEditable}
          title="48V phantom power"
        >
          48V
        </HwButton>
        <HwButton
          variant="default"
          active={hpfOn}
          onClick={() => idx && setHpf(idx, !hpfOn, hpfHz)}
          disabled={!editable}
          title="High-pass filter"
        >
          Low Cut
        </HwButton>
        <div className="ml-auto" />
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}
