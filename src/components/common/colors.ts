import type { ColorCode } from '../../types/scene';

const map: Record<ColorCode, string> = {
  OFF: '#3a4659',
  RD: '#dc2626',
  GN: '#16a34a',
  YE: '#eab308',
  BL: '#2563eb',
  MG: '#c026d3',
  CY: '#0891b2',
  WH: '#f1f5f9',
  OFFi: '#1f2734',
  RDi: '#7f1d1d',
  GNi: '#14532d',
  YEi: '#713f12',
  BLi: '#1e3a8a',
  MGi: '#581c87',
  CYi: '#164e63',
  WHi: '#94a3b8',
};

export function colorHex(c: ColorCode): string {
  return map[c] ?? '#3a4659';
}

export const colorOptions: ColorCode[] = [
  'OFF', 'RD', 'GN', 'YE', 'BL', 'MG', 'CY', 'WH',
  'RDi', 'GNi', 'YEi', 'BLi', 'MGi', 'CYi', 'WHi', 'OFFi',
];
