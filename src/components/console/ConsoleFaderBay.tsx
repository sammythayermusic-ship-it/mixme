// Fader bay — the lower half of the M32R surface. Renders 8 channel
// strips, an 8-strip secondary group (DCAs by default), and the MAIN LR
// master strip on the far right.
//
// Visually it should read as one continuous black slab with the strips
// inset into it, separated only by thin vertical bevels — not as three
// separate panels.

import { useState } from 'react';
import { useStore, type Bank, type SelectedRef } from '../../core/store';
import type { ColorCode } from '../../types/scene';
import { ConsoleChannelStrip } from './ConsoleChannelStrip';

/**
 * Solo is a runtime/listening state on the real M32R — it's not part of the
 * saved scene file, so we keep it as ephemeral component state instead of
 * pushing it into the persistent store. The key is the SelectedRef stringify
 * (kind + index), which uniquely identifies any channel/bus/dca/main strip.
 */
function useSoloSet() {
  const [solos, setSolos] = useState<Set<string>>(() => new Set());
  return {
    isSolo: (k: string) => solos.has(k),
    toggleSolo: (k: string) => setSolos((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    }),
  };
}
function refKey(r: SelectedRef): string {
  return `${r.kind}:${r.index ?? 0}`;
}

interface BankSlot {
  ref: SelectedRef;
  name: string;
  sub: string;
  color: ColorCode;
  fader: number;
  setFader: (v: number) => void;
  muted: boolean;
  setMute: () => void;
  comp?: boolean;
  gate?: boolean;
}

function buildPrimary(bank: Bank, store: ReturnType<typeof useStore.getState>): BankSlot[] {
  const scene = store.current;
  const slots: BankSlot[] = [];

  function chSlot(i: number): BankSlot {
    const c = scene.channels[i - 1];
    return {
      ref: { kind: 'channel', index: i },
      name: c?.config.name || `Ch${i.toString().padStart(2, '0')}`,
      sub: `Ch ${i.toString().padStart(2, '0')}`,
      color: c?.config.color ?? 'OFF',
      fader: c?.mix.fader ?? 0,
      setFader: (v) => store.setChannelFader(i, v),
      muted: !(c?.mix.on ?? true),
      setMute: () => store.setChannelMute(i, c?.mix.on ?? true),
      comp: c?.dyn.on,
      gate: c?.gate.on,
    };
  }
  function busSlot(i: number): BankSlot {
    const b = scene.buses[i - 1];
    return {
      ref: { kind: 'bus', index: i },
      name: b?.config.name || `MIX${i}`,
      sub: `Bus ${i}`,
      color: b?.config.color ?? 'OFF',
      fader: b?.mix.fader ?? 0,
      setFader: (v) => store.setBusFader(i, v),
      muted: !(b?.mix.on ?? true),
      setMute: () => store.setBusMute(i, b?.mix.on ?? true),
    };
  }
  function auxSlot(i: number): BankSlot {
    const a = scene.auxIns[i - 1];
    return {
      ref: { kind: 'auxin', index: i },
      name: a?.config.name || `AUX${i}`,
      sub: `Aux ${i}`,
      color: a?.config.color ?? 'OFF',
      fader: a?.mix.fader ?? 0,
      setFader: (v) => store.setAuxFader(i, v),
      muted: !(a?.mix.on ?? true),
      setMute: () => store.setAuxMute(i, a?.mix.on ?? true),
    };
  }
  function mtxSlot(i: number): BankSlot {
    const m = scene.matrices[i - 1];
    return {
      ref: { kind: 'matrix', index: i },
      name: m?.config.name || `MTX${i}`,
      sub: `Mtx ${i}`,
      color: m?.config.color ?? 'WH',
      fader: m?.mix.fader ?? 0,
      setFader: (v) => store.setMatrixFader(i, v),
      muted: !(m?.mix.on ?? true),
      setMute: () => store.setMatrixMute(i, m?.mix.on ?? true),
    };
  }

  switch (bank) {
    case 'CH_1_16':
      for (let i = 1; i <= 8; i++) slots.push(chSlot(i));
      break;
    case 'CH_17_32':
      for (let i = 17; i <= 24; i++) slots.push(chSlot(i));
      break;
    case 'AUX_FX':
      for (let i = 1; i <= 8; i++) slots.push(auxSlot(i));
      break;
    case 'BUS':
      for (let i = 1; i <= 8; i++) slots.push(busSlot(i));
      break;
    case 'MTX':
      for (let i = 1; i <= 6; i++) slots.push(mtxSlot(i));
      break;
    case 'MAIN_DCA':
      for (let i = 1; i <= 8; i++) slots.push(chSlot(i));
      break;
  }
  while (slots.length < 8) {
    slots.push({
      ref: { kind: 'channel', index: 0 },
      name: '',
      sub: '',
      color: 'OFF',
      fader: 0,
      setFader: () => {},
      muted: false,
      setMute: () => {},
    });
  }
  return slots;
}

function buildSecondary(bank: Bank, store: ReturnType<typeof useStore.getState>): BankSlot[] {
  const scene = store.current;
  if (bank === 'BUS') {
    const slots: BankSlot[] = [];
    for (let i = 9; i <= 16; i++) {
      const b = scene.buses[i - 1];
      slots.push({
        ref: { kind: 'bus', index: i },
        name: b?.config.name || `MIX${i}`,
        sub: `Bus ${i}`,
        color: b?.config.color ?? 'OFF',
        fader: b?.mix.fader ?? 0,
        setFader: (v) => store.setBusFader(i, v),
        muted: !(b?.mix.on ?? true),
        setMute: () => store.setBusMute(i, b?.mix.on ?? true),
      });
    }
    return slots;
  }
  if (bank === 'AUX_FX') {
    const slots: BankSlot[] = [];
    for (let i = 1; i <= 8; i++) {
      const f = scene.fxReturns[i - 1];
      slots.push({
        ref: { kind: 'fxrtn', index: i },
        name: f?.config.name || `FX${i}`,
        sub: `FX ${i}`,
        color: f?.config.color ?? 'OFF',
        fader: f?.mix.fader ?? 0,
        setFader: (v) => store.setFxRtnFader(i, v),
        muted: !(f?.mix.on ?? true),
        setMute: () => store.setFxRtnMute(i, f?.mix.on ?? true),
      });
    }
    return slots;
  }
  // Default: DCA 1-8
  const slots: BankSlot[] = [];
  for (let i = 1; i <= 8; i++) {
    const d = scene.dcas[i - 1];
    slots.push({
      ref: { kind: 'dca', index: i },
      name: d?.config.name || `DCA ${i}`,
      sub: `DCA ${i}`,
      color: d?.config.color ?? 'WH',
      fader: d?.fader ?? 0,
      setFader: (v) => store.setDcaFader(i, v),
      muted: !(d?.on ?? true),
      setMute: () => store.setDcaMute(i, d?.on ?? true),
    });
  }
  return slots;
}

export function ConsoleFaderBay() {
  const bank = useStore((s) => s.bank);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.selectRef);
  // Subscribe to scene mutations so the bay re-renders on store changes.
  useStore((s) => s.current);

  const store = useStore.getState();
  const primary = buildPrimary(bank, store);
  const secondary = buildSecondary(bank, store);

  const main = useStore((s) => s.current.main.st);
  const setMainFader = useStore((s) => s.setMainStFader);
  const setMainMute = useStore((s) => s.setMainStMute);

  const { isSolo, toggleSolo } = useSoloSet();

  function isSelected(ref: SelectedRef): boolean {
    if (selected.kind !== ref.kind) return false;
    if (ref.index === undefined) return true;
    return selected.index === ref.index;
  }

  return (
    <div
      className="rounded mt-2 px-3 py-3 flex items-stretch justify-center relative"
      style={{
        // Single uniform black surface for the whole bay
        background: 'linear-gradient(180deg, #0a0a0c 0%, #06070a 100%)',
        border: '1px solid #050608',
        boxShadow:
          'inset 0 1px 0 rgba(255,255,255,0.025), ' +
          'inset 0 0 30px rgba(0,0,0,0.6), ' +
          '0 1px 0 rgba(0,0,0,0.7)',
      }}
    >
      {/* Primary 8 strips */}
      <div className="flex">
        {primary.map((s, i) => (
          <ConsoleChannelStrip
            key={`p${i}`}
            name={s.name}
            sub={s.sub}
            color={s.color}
            selectRef={s.ref}
            selected={isSelected(s.ref)}
            onSelect={() => s.ref.index && select(s.ref)}
            fader={s.fader}
            onFader={s.setFader}
            muted={s.muted}
            onMute={s.setMute}
            solo={isSolo(refKey(s.ref))}
            onSolo={() => s.ref.index && toggleSolo(refKey(s.ref))}
            comp={s.comp}
            gate={s.gate}
          />
        ))}
      </div>

      {/* Thin silkscreen rule between groups — same trick the photo uses */}
      <div
        className="w-px flex-shrink-0 my-3 mx-2"
        style={{ background: 'rgba(255,255,255,0.10)' }}
      />

      {/* Secondary 8 strips */}
      <div className="flex">
        {secondary.map((s, i) => (
          <ConsoleChannelStrip
            key={`s${i}`}
            name={s.name}
            sub={s.sub}
            color={s.color}
            selectRef={s.ref}
            selected={isSelected(s.ref)}
            onSelect={() => s.ref.index && select(s.ref)}
            fader={s.fader}
            onFader={s.setFader}
            muted={s.muted}
            onMute={s.setMute}
            solo={isSolo(refKey(s.ref))}
            onSolo={() => s.ref.index && toggleSolo(refKey(s.ref))}
          />
        ))}
      </div>

      {/* gap */}
      <div className="w-1.5 flex-shrink-0" />

      {/* MAIN LR strip */}
      <div className="flex">
        <ConsoleChannelStrip
          name={main.config.name || 'L/R'}
          sub="Main"
          color={main.config.color || 'CY'}
          selectRef={{ kind: 'main_st' }}
          selected={isSelected({ kind: 'main_st' })}
          onSelect={() => select({ kind: 'main_st' })}
          fader={main.mix.fader}
          onFader={(v) => setMainFader(v)}
          muted={!main.mix.on}
          onMute={() => setMainMute(main.mix.on)}
          solo={isSolo(refKey({ kind: 'main_st' }))}
          onSolo={() => toggleSolo(refKey({ kind: 'main_st' }))}
          width={108}
        />
      </div>
    </div>
  );
}
