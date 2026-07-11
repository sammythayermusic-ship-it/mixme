// EQUALISER — the largest section on the upper half of the M32R.
// Layout reads from left to right:
//   • Vertical Mode list (HCUT / HSHV / VEQ / PEQ / LSHV / LCUT)
//   • Width (Q) knob
//   • Vertical band-selector buttons (HIGH / HIGH 2 / HI MID / LO MID / LOW)
//   • Frequency knob
//   • Gain knob
//   • EQ on/off + View buttons
//
// Works for channel, bus, aux-in, and fx-return selection — the M32R lets
// you edit any of these with the same panel layout.

import { useStore } from '../../../core/store';
import type { EqBand } from '../../../types/scene';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

const MODES: Array<{ id: EqBand['type']; label: string }> = [
  { id: 'HCut', label: 'HCUT' },
  { id: 'HShv', label: 'HSHV' },
  { id: 'VEQ',  label: 'VEQ' },
  { id: 'PEQ',  label: 'PEQ' },
  { id: 'LShv', label: 'LSHV' },
  { id: 'LCut', label: 'LCUT' },
];

export function EqualiserPanel() {
  // Active band is shared with the central display's EQ screen so both
  // surfaces stay in sync. Lives in the store rather than panel-local state.
  const activeBand = useStore((s) => s.activeEqBand);
  const setActiveBand = useStore((s) => s.setActiveEqBand);
  const setConsoleScreen = useStore((s) => s.setConsoleScreen);
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  // Channel-targeted setters
  const setChEqBand = useStore((s) => s.setChannelEqBand);
  const setChEqOn = useStore((s) => s.setChannelEqOn);
  // Bus-targeted setters
  const setBusEqBand = useStore((s) => s.setBusEqBand);
  const setBusEqOn = useStore((s) => s.setBusEqOn);
  // Aux-targeted setters
  const setAuxEqBand = useStore((s) => s.setAuxEqBand);
  const setAuxEqOn = useStore((s) => s.setAuxEqOn);

  // Resolve current EQ source from the selection
  let eq: { on: boolean; bands: EqBand[] } | null = null;
  let label = '';
  if (selected.kind === 'channel' && selected.index) {
    const ch = scene.channels[selected.index - 1];
    if (ch) { eq = ch.eq; label = ch.config.name || `Ch ${selected.index}`; }
  } else if (selected.kind === 'bus' && selected.index) {
    const b = scene.buses[selected.index - 1];
    if (b) { eq = b.eq; label = b.config.name || `Mix ${selected.index}`; }
  } else if (selected.kind === 'auxin' && selected.index) {
    const a = scene.auxIns[selected.index - 1];
    if (a) { eq = a.eq; label = a.config.name || `Aux ${selected.index}`; }
  }

  const band = eq?.bands[activeBand] ?? { type: 'PEQ', f: 1000, g: 0, q: 1.0 };
  const eqOn = eq?.on ?? false;
  const editable = eq != null;

  function patchBand(p: Partial<EqBand>) {
    if (!editable) return;
    const next = { ...band, ...p } as EqBand;
    if (selected.kind === 'channel' && selected.index) {
      setChEqBand(selected.index, activeBand, next);
    } else if (selected.kind === 'bus' && selected.index) {
      setBusEqBand(selected.index, activeBand, next);
    } else if (selected.kind === 'auxin' && selected.index) {
      setAuxEqBand(selected.index, activeBand, next);
    }
  }
  function toggleEqOn() {
    if (selected.kind === 'channel' && selected.index) {
      setChEqOn(selected.index, !eqOn);
    } else if (selected.kind === 'bus' && selected.index) {
      setBusEqOn(selected.index, !eqOn);
    } else if (selected.kind === 'auxin' && selected.index) {
      setAuxEqOn(selected.index, !eqOn);
    }
  }

  return (
    <Section label="Equaliser">
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="flex flex-col items-stretch gap-[2px] py-1">
          {MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => patchBand({ type: m.id })}
              disabled={!editable}
              className={
                'text-[7.5px] font-bold tracking-[0.12em] px-1.5 py-[2px] rounded-[2px] border ' +
                (band.type === m.id
                  ? 'bg-[#353a44] border-[#5a6577] text-white'
                  : 'bg-[#0d0f13] border-[#1f2228] text-[#8993a6] hover:text-white')
              }
            >
              {m.label}
            </button>
          ))}
          <div className="hw-label-sm text-center mt-0.5">Mode</div>
        </div>

        <HwKnob
          value={band.q}
          min={0.3}
          max={10}
          log
          arc
          arcColor="#f3a712"
          label="Width"
          readout={`Q ${band.q.toFixed(2)}`}
          size={56}
          onChange={(v) => patchBand({ q: v })}
        />

        <div className="flex flex-col gap-[3px] py-1">
          <HwButton variant={activeBand === 3 ? 'soft' : 'default'} active={activeBand === 3} onClick={() => setActiveBand(3)}>High</HwButton>
          <HwButton variant={activeBand === 2 ? 'soft' : 'default'} active={activeBand === 2} onClick={() => setActiveBand(2)}>Hi Mid</HwButton>
          <HwButton variant={activeBand === 1 ? 'soft' : 'default'} active={activeBand === 1} onClick={() => setActiveBand(1)}>Lo Mid</HwButton>
          <HwButton variant={activeBand === 0 ? 'soft' : 'default'} active={activeBand === 0} onClick={() => setActiveBand(0)}>Low</HwButton>
        </div>

        <HwKnob
          value={band.f}
          min={20}
          max={20000}
          log
          arc
          arcColor="#22d3ee"
          label="Frequency"
          readout={band.f >= 1000 ? `${(band.f / 1000).toFixed(2)} kHz` : `${band.f.toFixed(0)} Hz`}
          size={66}
          onChange={(v) => patchBand({ f: v })}
        />

        <HwKnob
          value={band.g}
          min={-15}
          max={15}
          bipolar
          arc
          arcColor="#a78bfa"
          label="Gain"
          readout={`${band.g >= 0 ? '+' : ''}${band.g.toFixed(1)} dB`}
          size={66}
          onChange={(v) => patchBand({ g: v })}
        />
      </div>
      <div className="flex items-center gap-1 mt-2">
        <HwButton variant="on" active={eqOn} onClick={toggleEqOn} disabled={!editable}>
          EQ
        </HwButton>
        {label && (
          <span className="text-[8.5px] font-mono text-[#5a6577] ml-2 truncate">→ {label}</span>
        )}
        <div className="flex-1" />
        <HwButton variant="default" onClick={() => setConsoleScreen('eq')}>View</HwButton>
      </div>
    </Section>
  );
}
