import { useEffect } from 'react';
import { useStore } from '../../core/store';
import { BusInspector } from './BusInspector';
import { MatrixInspector } from './MatrixInspector';
import { MainInspector } from './MainInspector';
import { DcaInspector } from './DcaInspector';

export function BusesView() {
  const selected = useStore((s) => s.selected);
  const setSelected = useStore((s) => s.selectRef);
  const bank = useStore((s) => s.bank);
  const setBank = useStore((s) => s.setBank);

  // If we land on Buses while inspecting an input, redirect to a bus and flip
  // the fader bank to a relevant layer. Done inside an effect so we never call
  // setState during render.
  useEffect(() => {
    if (
      selected.kind === 'channel' ||
      selected.kind === 'auxin' ||
      selected.kind === 'fxrtn'
    ) {
      setSelected({ kind: 'bus', index: 1 });
      if (bank === 'CH_1_16' || bank === 'CH_17_32' || bank === 'AUX_FX') {
        setBank('BUS');
      }
    }
  }, [selected.kind, bank, setSelected, setBank]);

  switch (selected.kind) {
    case 'bus':
      return <BusInspector />;
    case 'matrix':
      return <MatrixInspector />;
    case 'main_st':
    case 'main_m':
      return <MainInspector />;
    case 'dca':
      return <DcaInspector />;
    default:
      // While the effect above realigns selection, render an empty pane.
      return <div className="flex-1" />;
  }
}
