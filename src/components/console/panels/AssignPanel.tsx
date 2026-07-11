// ASSIGN — six numbered user-assignable buttons in a 3×2 grid.

import { HwButton } from '../hw/HwButton';
import { Section } from '../hw/Section';

export function AssignPanel() {
  return (
    <Section label="Assign" className="w-[140px]">
      <div className="grid grid-cols-3 gap-1.5">
        {[1, 2, 3, 4, 5, 6].map((n) => (
          <HwButton
            key={n}
            variant={n === 3 ? 'soft' : 'default'}
            active={n === 3}
            className="!min-h-[28px] !text-[12px] !tracking-tight !font-mono"
          >
            {n}
          </HwButton>
        ))}
      </div>
    </Section>
  );
}
