// Pure tempo + clock math, decoupled from React.
//
// The Tempo view component composes these helpers — extracting them into a
// pure module makes the math testable from _smoke.ts and reusable if we
// ever surface delay-time math elsewhere (e.g. a "tempo-stamped FX rack
// preset" command in the FX view, or an MS/BPM badge in the header).
//
// All functions are deterministic and side-effect-free.

import type { FxType } from '../types/scene';

// ---------------------------------------------------------------------------
// BPM <-> period
// ---------------------------------------------------------------------------

/** Quarter-note period in ms at the given BPM. Returns 0 for non-positive BPM. */
export function quarterMs(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) return 0;
  return 60000 / bpm;
}

/** Inverse — BPM from a quarter-note period in ms. */
export function bpmFromQuarterMs(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return 60000 / ms;
}

// ---------------------------------------------------------------------------
// Tap-tempo averaging
// ---------------------------------------------------------------------------
//
// `taps` is an ascending list of timestamps (ms, monotonic). We derive an
// average BPM from intervals between taps. Outliers — intervals more than
// 2x or less than 0.5x the median — are dropped to forgive the operator
// pausing mid-tap or double-tapping.

export interface BpmEstimate {
  /** Estimated BPM (0 if not enough data). */
  bpm: number;
  /** Number of taps that contributed to the average. */
  samples: number;
}

export function bpmFromTaps(taps: number[]): BpmEstimate {
  if (taps.length < 2) return { bpm: 0, samples: 0 };
  const intervals: number[] = [];
  for (let i = 1; i < taps.length; i++) intervals.push(taps[i] - taps[i - 1]);
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const filtered = intervals.filter((iv) => iv >= median * 0.5 && iv <= median * 2);
  if (filtered.length === 0) return { bpm: 0, samples: 0 };
  const avg = filtered.reduce((s, x) => s + x, 0) / filtered.length;
  return { bpm: avg > 0 ? 60000 / avg : 0, samples: filtered.length + 1 };
}

// ---------------------------------------------------------------------------
// Note divisions
// ---------------------------------------------------------------------------

export interface NoteRow {
  /** Friendly label, e.g. "Quarter (1/4)". */
  label: string;
  /** Quarter-note multiplier — 1 = quarter, 0.5 = 8th, etc. */
  factor: number;
  /** Whether this row should be visually emphasized as a common default. */
  emphasize?: boolean;
}

export const NOTE_ROWS: NoteRow[] = [
  { label: 'Whole (1/1)', factor: 4 },
  { label: 'Half (1/2)', factor: 2 },
  { label: 'Quarter (1/4)', factor: 1, emphasize: true },
  { label: '8th (1/8)', factor: 0.5, emphasize: true },
  { label: '16th (1/16)', factor: 0.25 },
  { label: '32nd (1/32)', factor: 0.125 },
];

// ---------------------------------------------------------------------------
// Display formatting
// ---------------------------------------------------------------------------

/** Format a millisecond value for the delay grid. */
export function fmtMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms >= 100) return `${ms.toFixed(0)} ms`;
  return `${ms.toFixed(1)} ms`;
}

/** Format a frequency derived from a millisecond period: f = 1 / T. */
export function fmtHz(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const hz = 1000 / ms;
  if (hz >= 100) return `${hz.toFixed(0)} Hz`;
  if (hz >= 10) return `${hz.toFixed(1)} Hz`;
  return `${hz.toFixed(2)} Hz`;
}

/** Format `elapsed` ms as HH:MM:SS.t for the show clock. */
export function fmtClock(elapsed: number): string {
  const safe = Math.max(0, Number.isFinite(elapsed) ? elapsed : 0);
  const totalSec = Math.floor(safe / 1000);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return (
    String(hh).padStart(2, '0') +
    ':' +
    String(mm).padStart(2, '0') +
    ':' +
    String(ss).padStart(2, '0') +
    '.' +
    tenths
  );
}

// ---------------------------------------------------------------------------
// Stamp specs — which FX rack params receive a delay value
// ---------------------------------------------------------------------------

export const DELAY_FX_TYPES: FxType[] = ['DLY', 'SDLY', '3TAP', '4TAP'];

export interface StampDelaySpec {
  /** Param indices (0-based) that should receive the full delay value (ms). */
  paramIndices: number[];
  /** Param indices that receive proportionally smaller mid-tap times. */
  halfIndices?: number[];
}

export function stampSpecFor(type: FxType): StampDelaySpec | null {
  switch (type) {
    case 'DLY':
    case 'SDLY':
      return { paramIndices: [0, 1] };
    case '3TAP':
      return { paramIndices: [0], halfIndices: [1] };
    case '4TAP':
      return { paramIndices: [0], halfIndices: [1, 2, 3] };
    default:
      return null;
  }
}

/**
 * Compute the param-index → ms map produced by stamping `mainMs` into a rack
 * of the given type. Useful for previewing in the UI without mutating state.
 */
export function previewStamp(
  type: FxType,
  mainMs: number
): Array<{ paramIdx: number; ms: number }> {
  const spec = stampSpecFor(type);
  if (!spec || mainMs <= 0) return [];
  const out: Array<{ paramIdx: number; ms: number }> = [];
  for (const idx of spec.paramIndices) out.push({ paramIdx: idx, ms: mainMs });
  if (spec.halfIndices) {
    spec.halfIndices.forEach((paramIdx, i) => {
      const fraction = (i + 1) / (spec.halfIndices!.length + 1);
      out.push({ paramIdx, ms: Math.round(mainMs * fraction) });
    });
  }
  return out;
}
