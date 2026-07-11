// FADER LAYER section — the bank of small rectangular buttons that
// reassign what's under the channel strip faders. On the M32R this is
// where you choose between INPUT 1-8, BUS 1-8, DCA 1-8, etc.
//
// We map these onto our existing `bank` enum from the store. Buttons that
// don't have a 1:1 mapping are visual-only for now.

import { useStore, type Bank } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { Section } from '../hw/Section';

interface LayerKey {
  label: string;
  bank?: Bank;
  hint?: string;
}

const COL_A: LayerKey[] = [
  { label: 'Inputs 1-8',   bank: 'CH_1_16',  hint: 'channels 1–8' },
  { label: 'Inputs 1-16',  bank: 'CH_1_16' },
  { label: 'Aux In/USB',   bank: 'AUX_FX' },
  { label: 'DAW Remote' },
  { label: 'Bends on Fader' },
  { label: 'DCA 1-8',      bank: 'MAIN_DCA' },
];
const COL_B: LayerKey[] = [
  { label: 'Inputs 9-16',  bank: 'CH_1_16' },
  { label: 'Inputs 17-32', bank: 'CH_17_32' },
  { label: 'Bus 1-8',      bank: 'BUS' },
  { label: 'FX Ret',       bank: 'AUX_FX' },
  { label: 'Matrix Main/C',bank: 'MTX' },
  { label: 'Bus 1-2',      bank: 'BUS' },
];
const COL_C: LayerKey[] = [
  { label: 'Inputs 17-24', bank: 'CH_17_32' },
  { label: 'Fader Flip' },
  { label: 'Bus 9-16',     bank: 'BUS' },
  { label: '' },
  { label: '' },
  { label: '' },
];

export function FaderLayerPanel() {
  const bank = useStore((s) => s.bank);
  const setBank = useStore((s) => s.setBank);

  function Btn({ k }: { k: LayerKey }) {
    if (!k.label) return <div className="h-[20px]" />;
    return (
      <HwButton
        active={k.bank === bank}
        variant={k.bank === bank ? 'soft' : 'default'}
        onClick={() => k.bank && setBank(k.bank)}
        title={k.hint}
        className="w-full"
      >
        {k.label}
      </HwButton>
    );
  }

  return (
    <Section label="Fader Layer" className="w-[260px]">
      <div className="grid grid-cols-3 gap-1">
        <div className="flex flex-col gap-1">
          {COL_A.map((k, i) => <Btn key={`a${i}`} k={k} />)}
        </div>
        <div className="flex flex-col gap-1">
          {COL_B.map((k, i) => <Btn key={`b${i}`} k={k} />)}
        </div>
        <div className="flex flex-col gap-1">
          {COL_C.map((k, i) => <Btn key={`c${i}`} k={k} />)}
        </div>
      </div>
    </Section>
  );
}
