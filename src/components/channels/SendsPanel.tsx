import type { Channel } from '../../types/scene';
import { useStore } from '../../core/store';
import { faderToDb, dbToFader } from '../../core/writer';
import { ToggleButton } from '../common/Toggle';
import { colorHex } from '../common/colors';

interface Props {
  channel: Channel;
}

export function SendsPanel({ channel }: Props) {
  const buses = useStore((s) => s.current.buses);
  const setSend = useStore((s) => s.setChannelSend);

  return (
    <div className="bg-console-800 rounded border border-console-700 p-3">
      <div className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-2">Bus Sends</div>
      <div className="grid grid-cols-4 gap-2">
        {Array.from({ length: 16 }, (_, i) => i + 1).map((b) => {
          const send = channel.mix.sends[b];
          const bus = buses[b - 1];
          const dbValue = send ? faderToDb(send.level) : -90;
          return (
            <div key={b} className="bg-console-900 border border-console-700 rounded p-2">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: colorHex(bus?.config.color ?? 'OFF') }} />
                  <div className="text-[10px] font-mono truncate">{bus?.config.name || `MIX ${b}`}</div>
                </div>
                <ToggleButton size="sm" variant="on" active={send?.on ?? false} onClick={() => setSend(channel.index, b, { on: !(send?.on ?? false) })}>
                  {send?.on ? 'On' : 'Off'}
                </ToggleButton>
              </div>
              <input
                type="range"
                min={-90}
                max={10}
                step={0.5}
                value={dbValue}
                onChange={(e) => setSend(channel.index, b, { level: dbToFader(parseFloat(e.target.value)) })}
                className="w-full accent-blue-500"
              />
              <div className="flex items-center justify-between text-[10px] font-mono">
                <span className="text-console-400">{send?.tap ?? 'POST'}</span>
                <span className="text-console-100">{dbValue <= -89.5 ? '−∞' : `${dbValue >= 0 ? '+' : ''}${dbValue.toFixed(1)} dB`}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
