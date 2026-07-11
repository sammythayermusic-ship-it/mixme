// TALKBACK section — upper-left of the M32R surface.
// Two illuminated TALK buttons (A/B) and a TALK LEVEL knob.

import { useStore } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { Section } from '../hw/Section';

export function TalkbackPanel() {
  const talk = useStore((s) => s.current.config.talk);
  const setLatch = useStore((s) => s.setTalkLatch);
  const setLevel = useStore((s) => s.setTalkLevel);

  // The level knob targets whichever talk channel is currently latched on;
  // if both / neither, it controls A by default. Same behavior as the real
  // board's shared TALK LEVEL knob.
  const target = talk.b.latch && !talk.a.latch ? 'b' : 'a';
  const level = talk[target].level;

  return (
    <Section label="Talkback" className="w-[120px]">
      <div className="flex items-center gap-2">
        <div className="flex flex-col gap-1.5">
          <HwButton variant="talk" active={talk.a.latch} onClick={() => setLatch('a', !talk.a.latch)}>
            Talk A
          </HwButton>
          <HwButton variant="talk" active={talk.b.latch} onClick={() => setLatch('b', !talk.b.latch)}>
            Talk B
          </HwButton>
        </div>
        <div className="flex-1 flex justify-center">
          <HwKnob
            value={level}
            min={0}
            max={1}
            arc
            arcColor="#c44d3e"
            size={44}
            label={`Talk ${target.toUpperCase()} Level`}
            readout={`${(level * 100).toFixed(0)}%`}
            onChange={(v) => setLevel(target, v)}
          />
        </div>
      </div>
    </Section>
  );
}
