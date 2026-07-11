// Channel strip — column layout matches the photo:
//   SEL → C-pip → 6-segment LED meter → G-pip → SOLO → scribble → MUTE → fader

import type { SelectedRef } from '../../core/store';
import type { ColorCode } from '../../types/scene';
import { HwButton } from './hw/HwButton';
import { HwFader } from './hw/HwFader';
import { HwScribble } from './hw/HwScribble';

interface ConsoleChannelStripProps {
  name: string;
  sub?: string;
  color: ColorCode;
  selectRef: SelectedRef;
  selected: boolean;
  onSelect: () => void;
  fader: number;
  onFader: (v: number) => void;
  muted: boolean;
  onMute: () => void;
  solo?: boolean;
  onSolo?: () => void;
  comp?: boolean;
  gate?: boolean;
  width?: number;
}

const METER_SEGMENTS: Array<{ label: string; threshold: number; color: string }> = [
  { label: 'CLIP', threshold: 0.99, color: '#e63946' },
  { label: '-3',   threshold: 0.92, color: '#e63946' },
  { label: '-6',   threshold: 0.84, color: '#f3a712' },
  { label: '-10',  threshold: 0.74, color: '#f3a712' },
  { label: '-20',  threshold: 0.62, color: '#3ddc84' },
  { label: '-30',  threshold: 0.46, color: '#3ddc84' },
];

function MeterColumn({ level }: { level: number }) {
  return (
    <div className="flex items-stretch gap-[3px] h-full px-1">
      <div className="flex flex-col gap-[2px] py-0.5 justify-evenly flex-1">
        {METER_SEGMENTS.map((s) => {
          const lit = level >= s.threshold;
          return (
            <div
              key={s.label}
              className="rounded-[1px] flex-1"
              style={{
                background: lit ? s.color : '#0a0c10',
                boxShadow: lit ? `0 0 4px ${s.color}, inset 0 0 0 1px ${s.color}` : 'inset 0 0 0 1px #1a1d22',
                minHeight: 5,
              }}
            />
          );
        })}
      </div>
      <div className="flex flex-col py-0.5 justify-evenly text-[6px] font-mono text-console-400 leading-none">
        {METER_SEGMENTS.map((s) => <span key={s.label}>{s.label}</span>)}
      </div>
    </div>
  );
}

function Pip({ on, color, label }: { on: boolean; color: string; label: string }) {
  return (
    <div className="flex items-center justify-center gap-1">
      <div
        className="w-1.5 h-1.5 rounded-full"
        style={{
          background: on ? color : '#0a0c10',
          boxShadow: on ? `0 0 4px ${color}, inset 0 0 0 1px ${color}` : 'inset 0 0 0 1px #1a1d22',
        }}
      />
      <span className="text-[6px] font-bold tracking-[0.1em] text-[#7a8295] leading-none">{label}</span>
    </div>
  );
}

export function ConsoleChannelStrip({
  name,
  sub,
  color,
  selected,
  onSelect,
  fader,
  onFader,
  muted,
  onMute,
  solo,
  onSolo,
  comp,
  gate,
  width = 90,
}: ConsoleChannelStripProps) {
  // Cosmetic meter level — driven from the fader so it bobs visually
  const meterLevel = !muted ? Math.min(1, Math.max(0, fader * 0.95)) : 0;

  return (
    <div
      className="flex flex-col items-center select-none hw-strip"
      style={{ width, paddingTop: 4, paddingBottom: 6 }}
    >
      {/* SEL */}
      <HwButton variant="sel" active={selected} onClick={onSelect} className="!min-h-[20px]" >
        Sel
      </HwButton>

      {/* C / Comp pip */}
      <div className="mt-1.5">
        <Pip on={!!comp} color="#3ddc84" label="C" />
      </div>

      {/* LED meter */}
      <div className="mt-1 w-full" style={{ height: 92 }}>
        <MeterColumn level={meterLevel} />
      </div>

      {/* G / Gate pip */}
      <div className="mt-1">
        <Pip on={!!gate} color="#f3a712" label="G" />
      </div>

      {/* SOLO */}
      <div className="mt-1.5">
        <HwButton variant="solo" active={!!solo} onClick={onSolo} className="!min-h-[20px]">
          Solo
        </HwButton>
      </div>

      {/* Scribble strip */}
      <div className="mt-1.5">
        <HwScribble name={name} color={color} sub={sub} selected={selected} onClick={onSelect} width={width - 10} />
      </div>

      {/* MUTE */}
      <div className="mt-1.5">
        <HwButton variant="mute" active={muted} onClick={onMute} className="!min-h-[22px] !px-2">
          Mute
        </HwButton>
      </div>

      {/* Fader */}
      <div className="mt-2 flex justify-center" style={{ width }}>
        <HwFader value={fader} onChange={onFader} height={196} width={width - 4} compact />
      </div>
    </div>
  );
}
