// Standalone v1.46 verifier — runs only the new monotonic-pacing-streak
// suite without going through the giant smoke harness. Matches the
// convention established by `_v145check.ts` for v1.45 (single-version
// drill-down so a developer working on the feature can iterate without
// re-running the full smoke pass).
import {
  pacingMonotonicStreaks,
  pacingMonotonicStreaksFromGaps,
  buildShowSummaryJson,
  formatShowSummaryText,
} from './showStats';

function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) {
    throw new Error(`${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
  }
}

// (1) Empty log → all zeros / nulls.
{
  const r = pacingMonotonicStreaks({ entries: [], cap: 100 } as any);
  eq(r.count, 0, 'empty.count');
  eq(r.longestIncreasingGaps, 0, 'empty.incGaps');
  eq(r.longestIncreasingStartIndex, null, 'empty.incStart');
  eq(r.longestDecreasingGaps, 0, 'empty.decGaps');
  eq(r.longestDecreasingStartIndex, null, 'empty.decStart');
}

// (2) Single cue → count=0, both runs 0.
{
  const log: any = {
    cap: 100,
    entries: [{ id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A' }],
  };
  const r = pacingMonotonicStreaks(log);
  eq(r.count, 0, '1cue.count');
  eq(r.longestIncreasingGaps, 0, '1cue.inc');
  eq(r.longestDecreasingGaps, 0, '1cue.dec');
}

// (3) Two cues → count=1; both runs 0 (no neighbor).
{
  const log: any = {
    cap: 100,
    entries: [
      { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' },
      { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' },
    ],
  };
  const r = pacingMonotonicStreaks(log);
  eq(r.count, 1, '2cue.count');
  eq(r.longestIncreasingGaps, 0, '2cue.inc');
  eq(r.longestDecreasingGaps, 0, '2cue.dec');
}

// (4) All-equal gaps → both 0 (strict monotonicity required).
{
  const r = pacingMonotonicStreaksFromGaps([100, 100, 100, 100, 100]);
  eq(r.count, 5, 'flat.count');
  eq(r.longestIncreasingGaps, 0, 'flat.inc');
  eq(r.longestDecreasingGaps, 0, 'flat.dec');
}

// (5) Monotone-growing → entire span is one increasing run.
{
  const r = pacingMonotonicStreaksFromGaps([1000, 2000, 3000, 4000, 5000]);
  eq(r.count, 5, 'monoInc.count');
  eq(r.longestIncreasingGaps, 5, 'monoInc.inc');
  eq(r.longestIncreasingStartIndex, 0, 'monoInc.incStart');
  eq(r.longestDecreasingGaps, 0, 'monoInc.dec');
}

// (6) Monotone-shrinking → mirror.
{
  const r = pacingMonotonicStreaksFromGaps([5000, 4000, 3000, 2000, 1000]);
  eq(r.longestDecreasingGaps, 5, 'monoDec.dec');
  eq(r.longestDecreasingStartIndex, 0, 'monoDec.decStart');
  eq(r.longestIncreasingGaps, 0, 'monoDec.inc');
}

// (7) First-occurrence tie-break — earlier wins on equal length.
{
  const r = pacingMonotonicStreaksFromGaps([1, 2, 3, 1, 2, 3]);
  eq(r.longestIncreasingGaps, 3, 'tie.inc');
  eq(r.longestIncreasingStartIndex, 0, 'tie.incStart');
}

// (8) Mixed series.
{
  const r = pacingMonotonicStreaksFromGaps([1, 2, 3, 4, 2, 3]);
  eq(r.longestIncreasingGaps, 4, 'mixed.inc');
  eq(r.longestIncreasingStartIndex, 0, 'mixed.incStart');
  eq(r.longestDecreasingGaps, 2, 'mixed.dec');
  eq(r.longestDecreasingStartIndex, 3, 'mixed.decStart');
}

// (9) Cross-surface wiring — JSON always emits, markdown only renders
//     the section when at least one polarity reaches >= 2.
{
  const log: any = {
    cap: 100,
    entries: [
      { id: 'a', firedAt: 0,      showElapsed: 0, kind: 'cue', label: 'A' },
      { id: 'b', firedAt: 1000,   showElapsed: 0, kind: 'cue', label: 'B' },
      { id: 'c', firedAt: 3000,   showElapsed: 0, kind: 'cue', label: 'C' },
      { id: 'd', firedAt: 6000,   showElapsed: 0, kind: 'cue', label: 'D' },
      { id: 'e', firedAt: 10_000, showElapsed: 0, kind: 'cue', label: 'E' },
    ],
  };
  const slotNames: ReadonlyArray<string | null> = new Array(100).fill(null);
  const json: any = buildShowSummaryJson(log, slotNames, { now: new Date(0) });
  eq(json.pacingMonotonicStreaks.longestIncreasingGaps, 4, 'wiring.json.inc');
  eq(json.pacingMonotonicStreaks.longestDecreasingGaps, 0, 'wiring.json.dec');
  eq(json.schema, 'mixme-show-summary-v1', 'wiring.schema');
  const md = formatShowSummaryText(log, slotNames);
  if (!md.includes('## Monotonic pacing streaks')) {
    throw new Error('wiring.md.header missing');
  }
  if (!md.includes('decel 4 gaps (5 cues)')) {
    throw new Error('wiring.md.headline missing');
  }
}

// (10) Out-of-order persistence is sorted before the gap walk.
{
  const a = { id: 'a', firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A' };
  const b = { id: 'b', firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B' };
  const c = { id: 'c', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'C' };
  const d = { id: 'd', firedAt: 6000, showElapsed: 0, kind: 'cue', label: 'D' };
  const ordered: any = { cap: 100, entries: [a, b, c, d] };
  const shuffled: any = { cap: 100, entries: [c, a, d, b] };
  const rO = pacingMonotonicStreaks(ordered);
  const rS = pacingMonotonicStreaks(shuffled);
  eq(rO.longestIncreasingGaps, rS.longestIncreasingGaps, 'order.inc-equal');
  eq(rO.longestIncreasingStartIndex, rS.longestIncreasingStartIndex, 'order.start-equal');
}

console.log('v1.46 monotonic pacing streaks: OK');
