// GATE + DYNAMICS sections — sit side-by-side under EQ.
// Channel-specific (gate/dyn aren't on buses on the M32R), so when a
// non-channel is selected the controls read-only.

import { useStore } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

function MeterStrip({ level, color, height = 64 }: { level: number; color: string; height?: number }) {
  return (
    <div className="flex flex-col gap-[2px] py-0.5" style={{ height }}>
      {[0.95, 0.8, 0.65, 0.5, 0.35, 0.2].map((t, i) => {
        const lit = level >= t;
        const c = i === 0 ? '#e63946' : (i === 1 ? '#f3a712' : color);
        return (
          <div
            key={t}
            className="w-2 h-1.5 rounded-[1px]"
            style={{
              background: lit ? c : '#0a0c10',
              boxShadow: lit ? `0 0 4px ${c}, inset 0 0 0 1px ${c}` : 'inset 0 0 0 1px #1a1d22',
            }}
          />
        );
      })}
    </div>
  );
}

export function GatePanel() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);
  const setOn = useStore((s) => s.setChannelGateOn);
  const setParam = useStore((s) => s.setChannelGateParam);

  const ch = selected.kind === 'channel' && selected.index ? scene.channels[selected.index - 1] : null;
  const idx = selected.kind === 'channel' ? selected.index : null;
  const thr = ch?.gate.thr ?? -50;
  const on = ch?.gate.on ?? false;
  const editable = !!ch;

  return (
    <Section label="Gate" className="w-[148px]">
      <div className="flex items-center justify-around gap-2">
        <HwKnob
          value={thr}
          min={-80}
          max={0}
          arc
          arcColor="#f3a712"
          size={50}
          readout={`${thr.toFixed(0)} dB`}
          label="Threshold"
          disabled={!editable}
          onChange={(v) => idx && setParam(idx, 'thr', v)}
        />
        <MeterStrip level={(thr + 80) / 80} color="#3ddc84" />
      </div>
      <div className="flex items-center gap-1 mt-2">
        <HwButton variant="solo" active={on} onClick={() => idx && setOn(idx, !on)} disabled={!editable}>
          Gate
        </HwButton>
        <div className="ml-auto" />
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}

export function DynamicsPanel() {
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);
  const setOn = useStore((s) => s.setChannelDynOn);
  const setParam = useStore((s) => s.setChannelDynParam);

  const ch = selected.kind === 'channel' && selected.index ? scene.channels[selected.index - 1] : null;
  const idx = selected.kind === 'channel' ? selected.index : null;
  const thr = ch?.dyn.thr ?? -20;
  const on = ch?.dyn.on ?? false;
  const editable = !!ch;

  return (
    <Section label="Dynamics" className="w-[148px]">
      <div className="flex items-center justify-around gap-2">
        <HwKnob
          value={thr}
          min={-60}
          max={0}
          arc
          arcColor="#3ddc84"
          size={50}
          readout={`${thr.toFixed(0)} dB`}
          label="Threshold"
          disabled={!editable}
          onChange={(v) => idx && setParam(idx, 'thr', v)}
        />
        <MeterStrip level={(thr + 60) / 60} color="#3ddc84" />
      </div>
      <div className="flex items-center gap-1 mt-2">
        <HwButton variant="on" active={on} onClick={() => idx && setOn(idx, !on)} disabled={!editable}>
          Comp
        </HwButton>
        <div className="ml-auto" />
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}
