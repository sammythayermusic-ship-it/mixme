import { useStore } from '../../core/store';
import { ChannelInspector } from './ChannelInspector';
import { AuxInspector } from './AuxInspector';
import { FxRtnInspector } from './FxRtnInspector';
import { BusInspector } from '../buses/BusInspector';
import { MatrixInspector } from '../buses/MatrixInspector';
import { MainInspector } from '../buses/MainInspector';
import { DcaInspector } from '../buses/DcaInspector';

export function ChannelsView() {
  const selected = useStore((s) => s.selected);

  switch (selected.kind) {
    case 'channel': return <ChannelInspector />;
    case 'auxin': return <AuxInspector />;
    case 'fxrtn': return <FxRtnInspector />;
    case 'bus': return <BusInspector />;
    case 'matrix': return <MatrixInspector />;
    case 'main_st':
    case 'main_m': return <MainInspector />;
    case 'dca': return <DcaInspector />;
  }
}
