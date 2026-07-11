// MONITOR + REC sections — sit to the right of Talkback.
//
// MONITOR has two knobs (Monitor Level, Phones Level) plus a DIM button.
// On the M32R the monitor and phones outs share the solo bus; we drive the
// Monitor knob from cfg.solo.level. The Phones knob is mapped to the dim
// attenuation as a useful adjacent parameter (the model doesn't expose a
// separate phones master).

import { useStore } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

export function MonitorPanel() {
  const solo = useStore((s) => s.current.config.solo);
  const setSoloLevel = useStore((s) => s.setSoloLevel);
  const setSoloDim = useStore((s) => s.setSoloDim);
  const setSoloDimAtt = useStore((s) => s.setSoloDimAtt);

  return (
    <Section label="Monitor" className="w-[200px]">
      <div className="flex items-end gap-3 justify-around">
        <HwKnob
          value={solo.level}
          min={0}
          max={1}
          size={48}
          arc
          arcColor="#c8ccd6"
          label="Monitor Level"
          readout={`${(solo.level * 100).toFixed(0)}%`}
          onChange={(v) => setSoloLevel(v)}
        />
        <HwKnob
          value={solo.dimatt}
          min={-40}
          max={0}
          size={48}
          arc
          arcColor="#c8ccd6"
          label="Phones / Dim"
          readout={`${solo.dimatt.toFixed(0)} dB`}
          onChange={(v) => setSoloDimAtt(v)}
        />
      </div>
      <div className="flex items-center gap-1 mt-2 justify-end">
        <HwButton variant="solo" active={solo.dim} onClick={() => setSoloDim(!solo.dim)}>
          Dim
        </HwButton>
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}

export function RecPanel() {
  return (
    <Section label="Rec" className="w-[78px]" dense>
      <div className="flex flex-col items-center gap-2">
        <div
          className="w-9 h-7 border border-[#3a3f48] rounded-sm flex items-center justify-center text-[#8993a6]"
          style={{ background: '#0a0c10' }}
          title="USB recording port"
          aria-label="USB"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden>
            <path d="M5 1h6v3h-1V2H6v2H5V1zm-3 5h12v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6zm2 2v6h8V8H4z" />
          </svg>
        </div>
        <HwButton variant="default">Access</HwButton>
        <HwButton variant="default">View</HwButton>
      </div>
    </Section>
  );
}
