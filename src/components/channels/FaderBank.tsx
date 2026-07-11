// Bottom-of-screen 16-fader bank with bank switching.
//
// Bank semantics mirror the M32R surface:
//   CH 1-16     -> input channels 1..16
//   CH 17-32    -> input channels 17..32
//   AUX/FX      -> 8 aux ins + 8 fx returns
//   BUS         -> mix buses 1..16
//   MTX         -> matrices 1..6 + main LR + main M
//   MAIN/DCA    -> 8 DCAs + main LR + main M

import { useStore, type Bank, type SelectedRef } from '../../core/store';
import { ToggleButton } from '../common/Toggle';
import { Fader } from '../common/Fader';
import { colorHex } from '../common/colors';

interface BankSlot {
  ref: SelectedRef;
  /** Display label for the scribble strip. */
  scribble: () => { name: string; color: string; sub: string };
  /** Fader value getter / setter. */
  fader: () => number;
  setFader: (v: number) => void;
  /** Mute getter / setter. */
  muted: () => boolean;
  setMute: (on: boolean) => void;
}

function useBankSlots(bank: Bank): BankSlot[] {
  const store = useStore();
  const scene = store.current;
  const slots: BankSlot[] = [];

  function chSlot(i: number): BankSlot {
    return {
      ref: { kind: 'channel', index: i },
      scribble: () => {
        const c = scene.channels[i - 1];
        return { name: c?.config.name || `CH ${i.toString().padStart(2, '0')}`, color: colorHex(c?.config.color ?? 'OFF'), sub: `Ch ${i}` };
      },
      fader: () => scene.channels[i - 1]?.mix.fader ?? 0,
      setFader: (v) => store.setChannelFader(i, v),
      muted: () => !(scene.channels[i - 1]?.mix.on ?? true),
      setMute: (on) => store.setChannelMute(i, on),
    };
  }
  function auxSlot(i: number): BankSlot {
    return {
      ref: { kind: 'auxin', index: i },
      scribble: () => {
        const a = scene.auxIns[i - 1];
        return { name: a?.config.name || `AUX ${i}`, color: colorHex(a?.config.color ?? 'OFF'), sub: `Aux ${i}` };
      },
      fader: () => scene.auxIns[i - 1]?.mix.fader ?? 0,
      setFader: (v) => store.setAuxFader(i, v),
      muted: () => !(scene.auxIns[i - 1]?.mix.on ?? true),
      setMute: (on) => store.setAuxMute(i, on),
    };
  }
  function fxRtnSlot(i: number): BankSlot {
    return {
      ref: { kind: 'fxrtn', index: i },
      scribble: () => {
        const f = scene.fxReturns[i - 1];
        return { name: f?.config.name || `FX${i}`, color: colorHex(f?.config.color ?? 'OFF'), sub: `FX rtn` };
      },
      fader: () => scene.fxReturns[i - 1]?.mix.fader ?? 0,
      setFader: (v) => store.setFxRtnFader(i, v),
      muted: () => !(scene.fxReturns[i - 1]?.mix.on ?? true),
      setMute: (on) => store.setFxRtnMute(i, on),
    };
  }
  function busSlot(i: number): BankSlot {
    return {
      ref: { kind: 'bus', index: i },
      scribble: () => {
        const b = scene.buses[i - 1];
        return { name: b?.config.name || `MIX ${i}`, color: colorHex(b?.config.color ?? 'OFF'), sub: `Bus ${i}` };
      },
      fader: () => scene.buses[i - 1]?.mix.fader ?? 0,
      setFader: (v) => store.setBusFader(i, v),
      muted: () => !(scene.buses[i - 1]?.mix.on ?? true),
      setMute: (on) => store.setBusMute(i, on),
    };
  }
  function mtxSlot(i: number): BankSlot {
    return {
      ref: { kind: 'matrix', index: i },
      scribble: () => {
        const m = scene.matrices[i - 1];
        return { name: m?.config.name || `MTX ${i}`, color: colorHex(m?.config.color ?? 'WH'), sub: `Mtx ${i}` };
      },
      fader: () => scene.matrices[i - 1]?.mix.fader ?? 0,
      setFader: (v) => store.setMatrixFader(i, v),
      muted: () => !(scene.matrices[i - 1]?.mix.on ?? true),
      setMute: (on) => store.setMatrixMute(i, on),
    };
  }
  function dcaSlot(i: number): BankSlot {
    return {
      ref: { kind: 'dca', index: i },
      scribble: () => {
        const d = scene.dcas[i - 1];
        return { name: d?.config.name || `DCA ${i}`, color: colorHex(d?.config.color ?? 'WH'), sub: `DCA ${i}` };
      },
      fader: () => scene.dcas[i - 1]?.fader ?? 0,
      setFader: (v) => store.setDcaFader(i, v),
      muted: () => !(scene.dcas[i - 1]?.on ?? true),
      setMute: (on) => store.setDcaMute(i, on),
    };
  }
  const mainStSlot: BankSlot = {
    ref: { kind: 'main_st' },
    scribble: () => ({ name: scene.main.st.config.name || 'L/R', color: colorHex(scene.main.st.config.color), sub: 'Main' }),
    fader: () => scene.main.st.mix.fader,
    setFader: (v) => store.setMainStFader(v),
    muted: () => !scene.main.st.mix.on,
    setMute: (on) => store.setMainStMute(on),
  };
  const mainMSlot: BankSlot = {
    ref: { kind: 'main_m' },
    scribble: () => ({ name: scene.main.m.config.name || 'M/C', color: colorHex(scene.main.m.config.color), sub: 'Mono' }),
    fader: () => scene.main.m.mix.fader,
    setFader: (v) => store.setMainMFader(v),
    muted: () => !scene.main.m.mix.on,
    setMute: (on) => store.setMainMMute(on),
  };

  switch (bank) {
    case 'CH_1_16':
      for (let i = 1; i <= 16; i++) slots.push(chSlot(i));
      break;
    case 'CH_17_32':
      for (let i = 17; i <= 32; i++) slots.push(chSlot(i));
      break;
    case 'AUX_FX':
      for (let i = 1; i <= 8; i++) slots.push(auxSlot(i));
      for (let i = 1; i <= 8; i++) slots.push(fxRtnSlot(i));
      break;
    case 'BUS':
      for (let i = 1; i <= 16; i++) slots.push(busSlot(i));
      break;
    case 'MTX':
      for (let i = 1; i <= 6; i++) slots.push(mtxSlot(i));
      // Pad with mains so the row is balanced
      slots.push(mainStSlot, mainMSlot);
      break;
    case 'MAIN_DCA':
      for (let i = 1; i <= 8; i++) slots.push(dcaSlot(i));
      slots.push(mainStSlot, mainMSlot);
      break;
  }
  return slots;
}

export function FaderBank() {
  const bank = useStore((s) => s.bank);
  const setBank = useStore((s) => s.setBank);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.selectRef);
  const slots = useBankSlots(bank);

  const banks: Array<{ id: typeof bank; label: string }> = [
    { id: 'CH_1_16', label: 'Ch 1-16' },
    { id: 'CH_17_32', label: 'Ch 17-32' },
    { id: 'AUX_FX', label: 'Aux/FX' },
    { id: 'BUS', label: 'Bus' },
    { id: 'MTX', label: 'Mtx' },
    { id: 'MAIN_DCA', label: 'Main+DCA' },
  ];

  function isSelected(s: BankSlot): boolean {
    return selected.kind === s.ref.kind &&
      (s.ref.index === undefined || selected.index === s.ref.index);
  }

  return (
    <div className="bg-console-900 border-t border-console-700 p-2 select-none fader-bank-print-hide">
      <div className="flex gap-1 mb-2">
        {banks.map((b) => (
          <ToggleButton key={b.id} active={bank === b.id} onClick={() => setBank(b.id)}>
            {b.label}
          </ToggleButton>
        ))}
        <div className="ml-auto text-[10px] text-console-400 self-center">
          Click a strip to inspect • Drag faders to set level
        </div>
      </div>
      <div className="flex gap-1 overflow-x-auto pb-1">
        {slots.map((s, i) => {
          const meta = s.scribble();
          const sel = isSelected(s);
          return (
            <button
              key={i}
              onClick={() => select(s.ref)}
              className={
                'flex flex-col items-center w-[58px] flex-shrink-0 rounded border ' +
                (sel ? 'border-accent-blue bg-console-800' : 'border-console-700 bg-console-800/50 hover:border-console-500')
              }
            >
              <div
                className="w-full h-5 rounded-t border-b border-console-950"
                style={{ background: meta.color }}
              />
              <div className="w-full text-[10px] font-mono px-1 py-1 truncate text-center" title={meta.name}>
                {meta.name || meta.sub}
              </div>
              <div className="px-1 pb-1">
                <Fader value={s.fader()} onChange={s.setFader} height={140} showValue={false} />
              </div>
              <div className="flex gap-0.5 px-1 pb-1">
                <ToggleButton variant="mute" active={s.muted()} onClick={() => s.setMute(s.muted())} size="sm">
                  M
                </ToggleButton>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
