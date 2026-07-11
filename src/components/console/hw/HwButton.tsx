// Hardware-styled button — flat printed-plastic style, modeled on the
// rounded rectangle buttons on the M32R surface.
//
// On real hardware these are MOULDED PLASTIC with a thin printed legend.
// They're NOT glossy or domed — they're flat with a single sharp
// silkscreen border and a faint inner inset shadow. When illuminated, the
// face glows from inside (back-lit), the border slightly brightens, and
// the legend pops to a saturated foreground.
//
// Variants follow the colors visible in the photo:
//   default — black plastic, white-grey label
//   mute    — black off / red glow when on
//   solo    — black off / amber glow when on (dark text)
//   sel     — light grey plastic (white when active)
//   talk    — pinky-salmon (TALK A/B and ACCESS)
//   soft    — soft-key around screen (illuminates blue)
//   on      — generic green "engaged"

import type { ReactNode, MouseEvent } from 'react';

type HwButtonVariant = 'default' | 'mute' | 'solo' | 'sel' | 'talk' | 'soft' | 'on';

interface HwButtonProps {
  active?: boolean;
  onClick?: (e: MouseEvent) => void;
  variant?: HwButtonVariant;
  children?: ReactNode;
  className?: string;
  title?: string;
  disabled?: boolean;
  pip?: boolean;
}

interface FaceSpec {
  faceOff: string;
  faceOn: string;
  borderOff: string;
  borderOn: string;
  textOff: string;
  textOn: string;
  glow?: string;
}

const FACES: Record<HwButtonVariant, FaceSpec> = {
  default: {
    faceOff:    '#16181d',
    faceOn:     '#2a2e36',
    borderOff:  '#2a2e36',
    borderOn:   '#5a6577',
    textOff:    '#c8ccd6',
    textOn:     '#ffffff',
  },
  mute: {
    faceOff:    '#16181d',
    faceOn:     '#bb1f29',
    borderOff:  '#3a1c1c',
    borderOn:   '#e63946',
    textOff:    '#9a4248',
    textOn:     '#ffffff',
    glow:       '#e63946',
  },
  solo: {
    faceOff:    '#16181d',
    faceOn:     '#e9b410',
    borderOff:  '#3a2a0c',
    borderOn:   '#f3a712',
    textOff:    '#a37b16',
    textOn:     '#0c0c0d',
    glow:       '#f3a712',
  },
  sel: {
    faceOff:    '#bdc1c8',
    faceOn:     '#f1f3f7',
    borderOff:  '#2a2e36',
    borderOn:   '#ffffff',
    textOff:    '#1a1d22',
    textOn:     '#0a0c10',
    glow:       '#dee1e6',
  },
  talk: {
    faceOff:    '#16181d',
    faceOn:     '#c64535',
    borderOff:  '#3a1c1a',
    borderOn:   '#e26352',
    textOff:    '#9d4338',
    textOn:     '#ffffff',
    glow:       '#e26352',
  },
  soft: {
    faceOff:    '#16181d',
    faceOn:     '#1f4ba8',
    borderOff:  '#2a2e36',
    borderOn:   '#3b82f6',
    textOff:    '#c8ccd6',
    textOn:     '#ffffff',
    glow:       '#3b82f6',
  },
  on: {
    faceOff:    '#16181d',
    faceOn:     '#26a35e',
    borderOff:  '#1d3a2a',
    borderOn:   '#3ddc84',
    textOff:    '#5a8979',
    textOn:     '#0a0c10',
    glow:       '#3ddc84',
  },
};

export function HwButton({
  active = false,
  onClick,
  variant = 'default',
  children,
  className = '',
  title,
  disabled,
  pip = false,
}: HwButtonProps) {
  const f = FACES[variant];

  // Flat, printed-plastic style:
  //   • single solid background color (no gradient)
  //   • thin border of a slightly-lighter shade
  //   • inset shadow at the top to suggest a recessed face
  //   • when active, a soft outer halo ("LED back-lighting")
  const baseShadow = active && f.glow
    ? `inset 0 0 0 1px rgba(255,255,255,0.08), 0 0 8px ${f.glow}55, 0 0 1px ${f.glow}88`
    : 'inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,0.45)';

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      type="button"
      className={
        'inline-flex items-center justify-center transition-colors select-none ' +
        'text-[8px] font-bold tracking-[0.18em] uppercase leading-none whitespace-nowrap ' +
        (pip ? 'rounded-full p-0 ' : 'rounded-[3px] px-1.5 py-[3px] min-h-[18px] ') +
        (disabled ? 'opacity-40 cursor-not-allowed ' : 'cursor-pointer hover:brightness-110 ') +
        (active && (variant === 'mute' || variant === 'solo' || variant === 'talk') ? 'hw-led-pulse ' : '') +
        className
      }
      style={{
        background: active ? f.faceOn : f.faceOff,
        border: `1px solid ${active ? f.borderOn : f.borderOff}`,
        color: active ? f.textOn : f.textOff,
        boxShadow: baseShadow,
      }}
    >
      {children}
    </button>
  );
}
