import type { GateBlock } from '../../types/scene';
import { Knob } from '../common/Knob';
import { ToggleButton } from '../common/Toggle';

interface Props {
  gate: GateBlock;
  onChange: (next: GateBlock) => void;
}

const MODES: GateBlock['mode'][] = ['EXP2', 'EXP3', 'EXP4', 'GATE', 'DUCK'];

export function GatePanel({ gate, onChange }: Props) {
  function set<K extends keyof GateBlock>(key: K, value: GateBlock[K]) {
    onChange({ ...gate, [key]: value });
  }
  return (
    <div className="bg-console-800 rounded border border-console-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">Gate</div>
        <div className="flex gap-1">
          <select
            value={gate.mode}
            onChange={(e) => set('mode', e.target.value as GateBlock['mode'])}
            className="bg-console-900 border border-console-600 rounded text-[11px] px-1 py-0.5 text-console-100"
          >
            {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <ToggleButton variant="on" active={gate.on} onClick={() => set('on', !gate.on)}>{gate.on ? 'On' : 'Off'}</ToggleButton>
        </div>
      </div>
      <div className="grid grid-cols-5 gap-2">
        <Knob value={gate.thr} min={-80} max={0} onChange={(v) => set('thr', v)} label="Thresh" format={(v) => `${v.toFixed(1)} dB`} />
        <Knob value={gate.range} min={3} max={60} onChange={(v) => set('range', v)} label="Range" format={(v) => `${v.toFixed(0)} dB`} />
        <Knob value={gate.attack} min={0} max={120} onChange={(v) => set('attack', v)} label="Attack" format={(v) => `${v.toFixed(2)}ms`} />
        <Knob value={gate.hold} min={0.02} max={2000} log onChange={(v) => set('hold', v)} label="Hold" format={(v) => `${v.toFixed(2)}ms`} />
        <Knob value={gate.release} min={5} max={4000} log onChange={(v) => set('release', v)} label="Release" format={(v) => `${v.toFixed(0)}ms`} />
      </div>
    </div>
  );
}
