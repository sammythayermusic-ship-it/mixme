// A silkscreened section panel — thin white outline on the chassis with the
// label printed at top-center, breaking the line.

import type { ReactNode } from 'react';

interface SectionProps {
  label: string;
  children: ReactNode;
  className?: string;
  /** Force the label to be left-anchored rather than centered (rare). */
  labelLeft?: boolean;
  /** Tighten padding for cramped panels. */
  dense?: boolean;
  /** Show a small VIEW button in the corner (decorative for now). */
  view?: boolean;
}

export function Section({ label, children, className = '', labelLeft, dense, view }: SectionProps) {
  return (
    <section className={'hw-panel relative ' + className}>
      {label && (
        <div className={'hw-section-label ' + (labelLeft ? 'hw-section-label--left' : '')}>
          {label}
        </div>
      )}
      <div className={dense ? 'p-1.5 pt-2.5' : 'p-2 pt-3'}>
        {children}
      </div>
      {view && (
        <div className="absolute bottom-1 right-1.5 text-[6.5px] tracking-[0.18em] uppercase font-bold text-[#5a6577]">
          View
        </div>
      )}
    </section>
  );
}
