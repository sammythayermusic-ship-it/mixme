import type { Channel } from '../../types/scene';
import { useStore } from '../../core/store';
import { ToggleButton } from '../common/Toggle';

interface Props {
  channel: Channel;
}

// In M32R OSC the insert `sel` value is 0 (off) plus a routing index. The
// most common slots are the eight FX inserts (1..8 — one per FX rack), so we
// expose those plus the raw integer in case a session stores a less-common
// destination.
const INSERT_SLOTS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'OFF' },
  { id: 1, label: 'FX 1 INS' },
  { id: 2, label: 'FX 2 INS' },
  { id: 3, label: 'FX 3 INS' },
  { id: 4, label: 'FX 4 INS' },
  { id: 5, label: 'FX 5 INS' },
  { id: 6, label: 'FX 6 INS' },
  { id: 7, label: 'FX 7 INS' },
  { id: 8, label: 'FX 8 INS' },
];

export function InsertPanel({ channel }: Props) {
  const setInsert = useStore((s) => s.setChannelInsert);

  // sel may exceed 8 if the scene file referenced a non-FX insert; keep a
  // numeric fallback editor visible in that case so we don't truncate data.
  const knownIds = new Set(INSERT_SLOTS.map((o) => o.id));
  const showRawField = !knownIds.has(channel.insert.sel);

  return (
    <div className="bg-console-800 rounded border border-console-700 p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">Insert</div>
        <ToggleButton
          variant="on"
          active={channel.insert.on}
          onClick={() =>
            setInsert(channel.index, !channel.insert.on, channel.insert.pos, channel.insert.sel)
          }
          size="sm"
        >
          {channel.insert.on ? 'On' : 'Off'}
        </ToggleButton>
      </div>
      <div className="grid grid-cols-3 gap-3 items-center">
        <label className="block">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Slot</div>
          <select
            value={channel.insert.sel}
            onChange={(e) =>
              setInsert(
                channel.index,
                channel.insert.on,
                channel.insert.pos,
                parseInt(e.target.value, 10)
              )
            }
            disabled={!channel.insert.on}
            className="w-full bg-console-900 border border-console-700 rounded px-2 py-1 text-xs font-mono text-console-100 disabled:opacity-50 focus:outline-none focus:border-accent-blue"
          >
            {INSERT_SLOTS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
            {showRawField && (
              <option value={channel.insert.sel}>
                {`Raw ${channel.insert.sel}`}
              </option>
            )}
          </select>
        </label>
        <div className="flex flex-col">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Position</div>
          <div className="grid grid-cols-2 gap-1">
            {(['PRE', 'POST'] as const).map((p) => (
              <button
                key={p}
                onClick={() =>
                  setInsert(channel.index, channel.insert.on, p, channel.insert.sel)
                }
                disabled={!channel.insert.on}
                className={
                  'px-2 py-1 text-[11px] uppercase tracking-wider rounded border ' +
                  (channel.insert.pos === p
                    ? 'bg-accent-blue text-white border-accent-blue'
                    : 'bg-console-700 text-console-300 border-console-600 hover:bg-console-600') +
                  ' disabled:opacity-50'
                }
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <div className="text-[10px] text-console-500 leading-tight">
          PRE places the insert before the EQ/dynamics chain; POST is post-fader. Pick an FX rack
          slot, then assign that rack's source to <code>INS</code> in the FX tab.
        </div>
      </div>
    </div>
  );
}
