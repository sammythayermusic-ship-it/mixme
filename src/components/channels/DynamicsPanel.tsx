import type { DynBlock } from '../../types/scene';
import { Knob } from '../common/Knob';
import { ToggleButton } from '../common/Toggle';

const RATIOS: DynBlock['ratio'][] = ['1.1', '1.3', '1.5', '2.0', '2.5', '3.0', '4.0', '5.0', '7.0', '10', '20', '100'];

interface Props {
  dyn: DynBlock;
  onChange: (next: DynBlock) => void;
  title?: string;
}

export function DynamicsPanel({ dyn, onChange, title = 'Dynamics' }: Props) {
  function set<K extends keyof DynBlock>(key: K, value: DynBlock[K]) {
    onChange({ ...dyn, [key]: value });
  }
  return (
    <div className="bg-console-800 rounded border border-console-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">{title}</div>
        <div className="flex gap-1">
          <ToggleButton active={dyn.mode === 'COMP'} onClick={() => set('mode', 'COMP')} size="sm">Comp</ToggleButton>
          <ToggleButton active={dyn.mode === 'EXP'} onClick={() => set('mode', 'EXP')} size="sm">Exp</ToggleButton>
          <ToggleButton variant="on" active={dyn.on} onClick={() => set('on', !dyn.on)}>{dyn.on ? 'On' : 'Off'}</ToggleButton>
        </div>
      </div>
      <div className="grid grid-cols-6 gap-2">
        <Knob value={dyn.thr} min={-60} max={0} onChange={(v) => set('thr', v)} label="Thresh" format={(v) => `${v.toFixed(1)} dB`} />
        <div className="flex flex-col items-center">
          <select
            value={dyn.ratio}
            onChange={(e) => set('ratio', e.target.value as DynBlock['ratio'])}
            className="bg-console-900 border border-console-600 rounded text-[11px] px-1 py-0.5 mb-1 text-console-100"
          >
            {RATIOS.map((r) => <option key={r} value={r}>{r}:1</option>)}
          </select>
          <div className="text-[9px] uppercase text-console-400">Ratio</div>
        </div>
        <Knob value={dyn.attack} min={0} max={120} onChange={(v) => set('attack', v)} label="Attack" format={(v) => `${v.toFixed(1)}ms`} />
        <Knob value={dyn.release} min={5} max={4000} log onChange={(v) => set('release', v)} label="Release" format={(v) => `${v.toFixed(0)}ms`} />
        <Knob value={dyn.knee} min={0} max={5} onChange={(v) => set('knee', v)} label="Knee" format={(v) => v.toFixed(1)} />
        <Knob value={dyn.mgain} min={0} max={24} onChange={(v) => set('mgain', v)} label="Make Up" format={(v) => `+${v.toFixed(1)}`} />
      </div>
    </div>
  );
}
