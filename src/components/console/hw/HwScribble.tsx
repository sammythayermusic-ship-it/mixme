// Scribble strip — small color LCD label above each fader.
// Real M32R has a 128×32 OLED-ish display per channel showing the channel
// name on a colored background. We render a slightly glossy color tile.

import type { ColorCode } from '../../../types/scene';
import { colorHex } from '../../common/colors';

interface HwScribbleProps {
  name: string;
  color: ColorCode;
  /** Sub-line (e.g. "Ch 03") — printed below the name in smaller text. */
  sub?: string;
  selected?: boolean;
  onClick?: () => void;
  width?: number;
}

export function HwScribble({ name, color, sub, selected, onClick, width = 60 }: HwScribbleProps) {
  const isInverse = color.endsWith('i');
  const bg = colorHex(color);
  const fg = isInverse ? '#0a0c10' : '#f1f5f9';

  return (
    <button
      onClick={onClick}
      type="button"
      className="flex flex-col items-center justify-center transition-all relative overflow-hidden"
      style={{
        width,
        height: 30,
        // Subtle gloss highlight on top half — fakes the LCD's glass surface
        background: `linear-gradient(180deg, ${bg} 0%, ${bg} 50%, ${shade(bg, -0.18)} 100%)`,
        color: fg,
        border: selected ? '1.5px solid #f1f3f7' : '1px solid #050608',
        boxShadow: selected
          ? `0 0 0 1px #050608, 0 0 6px #3b82f680, inset 0 1px 0 rgba(255,255,255,0.18)`
          : 'inset 0 1px 0 rgba(255,255,255,0.16), inset 0 -1px 0 rgba(0,0,0,0.32)',
        borderRadius: 2,
      }}
      title={name}
    >
      {/* Top sheen */}
      <div
        className="absolute left-0 right-0 top-0 h-[40%] pointer-events-none"
        style={{
          background: 'linear-gradient(180deg, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0) 100%)',
        }}
      />
      <div
        className="font-bold tracking-tight text-[11px] leading-none truncate w-full text-center px-0.5 relative z-10"
        style={{ textShadow: isInverse ? 'none' : '0 1px 0 rgba(0,0,0,0.45)' }}
      >
        {name}
      </div>
      {sub && (
        <div
          className="text-[8px] leading-none mt-0.5 opacity-85 truncate w-full text-center relative z-10"
          style={{ letterSpacing: '0.05em' }}
        >
          {sub}
        </div>
      )}
    </button>
  );
}

// Lighten/darken a hex color by a factor (-1..1)
function shade(hex: string, factor: number): string {
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map((s) => parseInt(s, 16));
  const adjust = (c: number) => Math.max(0, Math.min(255, Math.round(c + (factor < 0 ? c : 255 - c) * factor)));
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${toHex(adjust(r))}${toHex(adjust(g))}${toHex(adjust(b))}`;
}
