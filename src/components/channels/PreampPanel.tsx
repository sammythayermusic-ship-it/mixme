import type { Channel } from '../../types/scene';
import { useStore } from '../../core/store';
import { Knob } from '../common/Knob';
import { ToggleButton } from '../common/Toggle';

interface Props {
  channel: Channel;
}

const HP_SLOPES: Array<'OFF' | '12' | '18' | '24'> = ['OFF', '12', '18', '24'];

export function PreampPanel({ channel }: Props) {
  const setPreampTrim = useStore((s) => s.setChannelPreampTrim);
  const setPreampInvert = useStore((s) => s.setChannelPreampInvert);
  const setHpf = useStore((s) => s.setChannelHpf);
  const setHpSlope = useStore((s) => s.setChannelHpSlope);
  const setPhantom = useStore((s) => s.setChannelPhantom);
  const setHeadampGain = useStore((s) => s.setHeadampGain);
  const setChannelDelay = useStore((s) => s.setChannelDelay);
  const headamp = useStore((s) => s.current.headamps[channel.config.source]);
  const haIndex = channel.config.source;
  const haEditable = haIndex >= 0 && haIndex < 128;

  return (
    <div className="bg-console-800 rounded border border-console-700 p-3 space-y-3">
      <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">Preamp</div>
      <div className="grid grid-cols-7 gap-3 items-center">
        <Knob
          value={headamp?.gain ?? 0}
          min={-12}
          max={60}
          onChange={(v) => {
            if (haEditable) setHeadampGain(haIndex, v);
          }}
          label="Head Amp"
          format={(v) => `${v.toFixed(1)} dB`}
        />
        <Knob
          value={channel.preamp.trim}
          min={-18}
          max={18}
          bipolar
          onChange={(v) => setPreampTrim(channel.index, v)}
          label="Trim"
          format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
        />
        <div className="flex flex-col items-center gap-1">
          <ToggleButton
            active={headamp?.phantom ?? false}
            onClick={() => setPhantom(channel.index, !(headamp?.phantom ?? false))}
          >
            +48V
          </ToggleButton>
          <div className="text-[9px] uppercase text-console-400">Phantom</div>
        </div>
        <div className="flex flex-col items-center gap-1">
          <ToggleButton
            active={channel.preamp.invert}
            onClick={() => setPreampInvert(channel.index, !channel.preamp.invert)}
          >
            Ø
          </ToggleButton>
          <div className="text-[9px] uppercase text-console-400">Phase</div>
        </div>
        <div className="flex flex-col items-center gap-1">
          <ToggleButton
            variant="on"
            active={channel.preamp.hpon}
            onClick={() => setHpf(channel.index, !channel.preamp.hpon, channel.preamp.hpf)}
          >
            HPF
          </ToggleButton>
          <div className="text-[9px] uppercase text-console-400">High-Pass</div>
        </div>
        <Knob
          value={channel.preamp.hpf}
          min={20}
          max={400}
          log
          onChange={(v) => setHpf(channel.index, channel.preamp.hpon, v)}
          label="HPF Hz"
          format={(v) => `${v.toFixed(0)} Hz`}
        />
        <div className="flex flex-col items-center gap-1">
          <select
            value={channel.preamp.hpslope}
            onChange={(e) => setHpSlope(channel.index, e.target.value as 'OFF' | '12' | '18' | '24')}
            className="bg-console-900 border border-console-700 rounded px-1.5 py-0.5 text-[11px] font-mono text-console-100 focus:outline-none focus:border-accent-blue"
          >
            {HP_SLOPES.map((s) => (
              <option key={s} value={s}>
                {s === 'OFF' ? 'Off' : `${s} dB/oct`}
              </option>
            ))}
          </select>
          <div className="text-[9px] uppercase text-console-400">Slope</div>
        </div>
      </div>

      {/* Channel delay row */}
      <div className="flex items-center gap-3 pt-2 border-t border-console-700">
        <div className="text-[10px] uppercase tracking-widest text-console-400 w-14">Delay</div>
        <ToggleButton
          variant="on"
          active={channel.delay.on}
          onClick={() => setChannelDelay(channel.index, !channel.delay.on, channel.delay.time)}
        >
          {channel.delay.on ? 'On' : 'Off'}
        </ToggleButton>
        <input
          type="range"
          min={0}
          max={500}
          step={0.1}
          value={channel.delay.time}
          onChange={(e) =>
            setChannelDelay(channel.index, channel.delay.on, parseFloat(e.target.value) || 0)
          }
          disabled={!channel.delay.on}
          className="flex-1 accent-blue-500 disabled:opacity-50"
        />
        <input
          type="number"
          min={0}
          max={500}
          step={0.1}
          value={channel.delay.time}
          onChange={(e) =>
            setChannelDelay(channel.index, channel.delay.on, parseFloat(e.target.value) || 0)
          }
          disabled={!channel.delay.on}
          className="w-20 bg-console-900 border border-console-700 rounded px-1.5 py-0.5 text-[11px] font-mono text-console-100 disabled:opacity-50"
        />
        <span className="text-[10px] text-console-400 w-6">ms</span>
        <span className="text-[10px] text-console-500 ml-2">
          {channel.delay.time > 0 ? `~${(channel.delay.time * 0.343).toFixed(1)} ft` : ''}
        </span>
      </div>
    </div>
  );
}
