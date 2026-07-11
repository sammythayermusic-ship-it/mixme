// EFFECTS screen — 8 FX rack slots with type, source, and a few primary
// parameters visible. Mirrors the M32R FX page.

import { useStore } from '../../../../core/store';

const FX_LABEL: Record<string, string> = {
  HALL: 'Hall Reverb',
  ROOM: 'Room Reverb',
  PLATE: 'Plate',
  CHAMBER: 'Chamber',
  AMBIENCE: 'Ambience',
  GATEDREV: 'Gated Verb',
  REVERSEREV: 'Reverse Verb',
  CHORUS: 'Chorus',
  FLANGER: 'Flanger',
  PHASER: 'Phaser',
  STEREODELAY: 'Stereo Delay',
  PINGPONGD: 'Ping Pong',
  TAPEDELAY: 'Tape Delay',
  COMP: 'Compressor',
  EQ: 'Graphic EQ',
  GEQ31: 'GEQ 31',
  TEQ: 'TEQ',
  OFF: 'Off',
};

export function EffectsScreen() {
  const racks = useStore((s) => s.current.fxRacks);

  return (
    <div className="flex flex-col h-full p-1.5">
      <div className="flex items-center justify-between text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mb-1.5">
        <span>FX Rack</span>
        <span className="text-[#5a6577] text-[7px]">8 slots</span>
      </div>
      <div className="grid grid-cols-2 gap-1.5 flex-1">
        {racks.slice(0, 8).map((r, i) => {
          const off = r.type === 'OFF' || !r.type;
          return (
            <div
              key={i}
              className="rounded-sm border p-1.5 flex flex-col"
              style={{
                background: off ? '#080a10' : 'linear-gradient(180deg, #0d1626 0%, #050810 100%)',
                borderColor: off ? '#1a1d22' : '#2a3445',
              }}
            >
              <div className="flex items-center justify-between text-[7.5px] font-mono">
                <span className="text-[#7dd3fc] font-bold">FX {i + 1}</span>
                <span className="text-[#5a6577]">{r.source || '—'}</span>
              </div>
              <div
                className="text-[10px] font-bold tracking-wider mt-0.5"
                style={{ color: off ? '#3a4659' : '#f3a712' }}
              >
                {FX_LABEL[r.type] || r.type || 'Off'}
              </div>
              <div className="flex flex-wrap gap-x-1.5 gap-y-0 mt-1 text-[7px] font-mono text-[#8993a6]">
                {(r.params || []).slice(0, 4).map((p, j) => (
                  <span key={j} className="tabular-nums">
                    P{j + 1}: <span className="text-[#c8ccd6]">{p.toFixed(2)}</span>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
