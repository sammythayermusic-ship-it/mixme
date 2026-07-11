// Standalone v1.53 verifier — runs only the new lag-1 autocorrelation suite
// without going through the giant smoke harness. Matches the convention
// established by `_v145check.ts`, `_v146check.ts`, `_v149check.ts`,
// `_v150check.ts`, and `_v152check.ts` (single-version drill-down so a
// developer working on the feature can iterate without re-running the
// full smoke pass).
//
// What's pinned down here:
//   - PacingAutocorrelation has the documented shape: { count, pairCount,
//     r, direction }.
//   - Empty / 1-gap / flat-pacing logs collapse to direction='insufficient'
//     / r=null (the zero-variance case is distinct from r=0 'independent').
//   - Strictly alternating gap series (e.g. [1, 9, 1, 9, 1]) produces r
//     near -1 and direction='alternating'.
//   - Strictly clustering gap series (e.g. [1, 1, 1, 9, 9, 9]) produces
//     r > +0.30 and direction='clustering'.
//   - Hand-computed math fixture [2, 4, 6, 8, 10] produces exactly r=0.40
//     to floating-point tolerance.
//   - Threshold overrides clamp on junk and on inverted gates (same
//     defensive posture as v1.51).
//   - Log wrapper applies the same defensive pre-pass as v1.50 / v1.51:
//     cue-only filter, junk-firedAt rejection, ascending sort.
//   - JSON document-root field carries the typed shape; schema constant
//     unchanged on additive change.
//   - Markdown surface emits the section on non-insufficient logs and
//     suppresses it on insufficient logs and via the opt-out flag.

import {
  pacingAutocorrelation,
  pacingAutocorrelationFromGaps,
  fmtAutocorrelation,
  buildShowSummaryJson,
  formatShowSummaryText,
  PACING_AUTOCORRELATION_ALTERNATING_R,
  PACING_AUTOCORRELATION_CLUSTERING_R,
} from './showStats';

function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) {
    throw new Error(`${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
  }
}
function approx(a: number | null, b: number | null, eps: number, msg: string) {
  if (a === null || b === null) {
    if (a !== b) throw new Error(`${msg}: got ${a}, expected ${b}`);
    return;
  }
  if (Math.abs(a - b) > eps) {
    throw new Error(`${msg}: got ${a}, expected ${b} (eps ${eps})`);
  }
}
function truthy(a: unknown, msg: string) {
  if (!a) throw new Error(msg);
}

const slots: ReadonlyArray<string | null> = new Array(100).fill(null);

function buildLog(firedAts: number[]) {
  return {
    entries: firedAts.map((firedAt, i) => ({
      id: `c-${i}`,
      kind: 'cue' as const,
      label: String.fromCharCode(65 + i),
      firedAt,
      showElapsed: 0,
    })),
    cap: 500,
  };
}

// ---- (1) Threshold constants pinned at -0.30 / +0.30. -----------------------
eq(PACING_AUTOCORRELATION_ALTERNATING_R, -0.3, 'const ALT');
eq(PACING_AUTOCORRELATION_CLUSTERING_R, 0.3, 'const CLUS');

// ---- (2) Empty / 1-gap collapse to insufficient. ----------------------------
{
  const empty = pacingAutocorrelationFromGaps([]);
  eq(empty.count, 0, 'empty count');
  eq(empty.pairCount, 0, 'empty pairCount');
  eq(empty.r, null, 'empty r');
  eq(empty.direction, 'insufficient', 'empty direction');

  const one = pacingAutocorrelationFromGaps([100]);
  eq(one.count, 1, '1-gap count');
  eq(one.pairCount, 0, '1-gap pairCount');
  eq(one.r, null, '1-gap r');
  eq(one.direction, 'insufficient', '1-gap direction');
}

// ---- (3) Flat-pacing (zero variance) collapses to insufficient. -------------
{
  const flat = pacingAutocorrelationFromGaps([5, 5, 5, 5, 5]);
  eq(flat.count, 5, 'flat count');
  eq(flat.pairCount, 4, 'flat pairCount');
  eq(flat.r, null, 'flat r (must be null, not 0)');
  eq(flat.direction, 'insufficient', 'flat direction');
}

// ---- (4) Two-gap minimum case is well-defined when values differ. -----------
// [1, 2] → mean 1.5, dev -0.5 / +0.5, denom 0.5, numer (-0.5)(+0.5) = -0.25,
// r = -0.5 → 'alternating'.
{
  const r = pacingAutocorrelationFromGaps([1, 2]);
  eq(r.count, 2, '2-gap count');
  eq(r.pairCount, 1, '2-gap pairCount');
  approx(r.r, -0.5, 1e-12, '2-gap r');
  eq(r.direction, 'alternating', '2-gap direction');
}

// ---- (5) Strictly alternating series → r near -1. ---------------------------
// [1, 9, 1, 9, 1]: mean 4.2; deviations −3.2 / +4.8 / −3.2 / +4.8 / −3.2.
// denom = 10.24*3 + 23.04*2 = 30.72 + 46.08 = 76.80
// numer = (-3.2)(+4.8) + (+4.8)(-3.2) + (-3.2)(+4.8) + (+4.8)(-3.2)
//       = -15.36 * 4 = -61.44
// r = -61.44 / 76.80 = -0.80
{
  const r = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1]);
  approx(r.r, -0.8, 1e-12, 'alternating r');
  eq(r.direction, 'alternating', 'alternating direction');
  eq(r.count, 5, 'alternating count');
  eq(r.pairCount, 4, 'alternating pairCount');
}

// ---- (6) Strictly clustering series → r > +0.30. ---------------------------
{
  const r = pacingAutocorrelationFromGaps([1, 1, 1, 9, 9, 9]);
  truthy((r.r ?? 0) > 0.3, `clustering r ${r.r} must exceed +0.30`);
  eq(r.direction, 'clustering', 'clustering direction');
}

// ---- (7) Hand-computed reference math: [2, 4, 6, 8, 10] → r = 0.40. --------
// mean = 6, deviations: -4, -2, 0, 2, 4.
// denom = 16+4+0+4+16 = 40.
// numer = (-4)(-2) + (-2)(0) + (0)(2) + (2)(4) = 8+0+0+8 = 16.
// r = 16/40 = 0.40 → clustering.
{
  const r = pacingAutocorrelationFromGaps([2, 4, 6, 8, 10]);
  approx(r.r, 0.4, 1e-12, 'ramp math r');
  eq(r.direction, 'clustering', 'ramp math direction');
}

// ---- (8) Threshold overrides clamp on junk and on inverted gates. ----------
{
  // Inverted gates fall back to defaults so bucketing stays coherent.
  const r1 = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], 0.5, -0.5);
  eq(r1.direction, 'alternating', 'inverted gates fallback');

  // NaN gates fall back to defaults.
  const r2 = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], NaN, NaN);
  eq(r2.direction, 'alternating', 'NaN gates fallback');

  // Out-of-range gates fall back to defaults.
  const r3 = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1], -2, 2);
  eq(r3.direction, 'alternating', 'oob gates fallback');
}

// ---- (9) Log wrapper sorts out-of-order persistence and drops junk. --------
{
  const log = {
    entries: [
      { id: 'cE', kind: 'cue' as const, label: 'E', firedAt: 16000, showElapsed: 0 },
      { id: 'cJ', kind: 'cue' as const, label: 'J', firedAt: NaN, showElapsed: 0 },
      { id: 'cN', kind: 'cue' as const, label: 'N', firedAt: -100, showElapsed: 0 },
      { id: 'cA', kind: 'cue' as const, label: 'A', firedAt: 0, showElapsed: 0 },
      { id: 'cC', kind: 'cue' as const, label: 'C', firedAt: 8000, showElapsed: 0 },
      { id: 'cB', kind: 'cue' as const, label: 'B', firedAt: 1000, showElapsed: 0 },
      { id: 'cD', kind: 'cue' as const, label: 'D', firedAt: 9000, showElapsed: 0 },
    ],
    cap: 500,
  };
  // After sort + junk filter: 0, 1000, 8000, 9000, 16000.
  // Gaps: 1000, 7000, 1000, 7000 → alternating.
  const r = pacingAutocorrelation(log);
  eq(r.direction, 'alternating', 'wrapper sort direction');
  eq(r.count, 4, 'wrapper sort count');
  eq(r.pairCount, 3, 'wrapper sort pairCount');
}

// ---- (10) JSON document-root wiring carries the typed shape. ---------------
{
  const log = buildLog([0, 1000, 5000, 6000, 10000, 11000]);
  const json = buildShowSummaryJson(log, slots, {});
  truthy(json.pacingAutocorrelation, 'JSON: document-root field present');
  const a = json.pacingAutocorrelation;
  truthy(typeof a.count === 'number', 'JSON: count number');
  truthy(typeof a.pairCount === 'number', 'JSON: pairCount number');
  truthy(
    a.direction === 'alternating' ||
      a.direction === 'clustering' ||
      a.direction === 'independent' ||
      a.direction === 'insufficient',
    `JSON: direction ${a.direction} must be one of the four buckets`,
  );
  eq(json.schema, 'mixme-show-summary-v1', 'JSON schema preserved');
}

// ---- (11) JSON empty-log shape. -------------------------------------------
{
  const json = buildShowSummaryJson({ entries: [], cap: 500 }, slots, {});
  eq(json.pacingAutocorrelation.direction, 'insufficient', 'JSON empty direction');
  eq(json.pacingAutocorrelation.r, null, 'JSON empty r');
}

// ---- (12) Markdown emit on non-insufficient log. ---------------------------
{
  const log = buildLog([0, 1000, 9000, 10000, 18000, 19000]);
  const md = formatShowSummaryText(log, slots, {});
  truthy(md.includes('## Pacing autocorrelation'), 'markdown: header missing');
  truthy(/Alternating|Clustering|Independent/.test(md), 'markdown: direction badge');
  truthy(/r [+-]\d/.test(md), 'markdown: signed r value');
}

// ---- (13) Markdown silent suppression on insufficient. ---------------------
{
  const flat = buildLog([0, 1000, 2000, 3000, 4000]);
  const md = formatShowSummaryText(flat, slots, {});
  truthy(!md.includes('## Pacing autocorrelation'), 'markdown: hide on flat-pacing');
}

// ---- (14) Markdown opt-out via suppressPacingAutocorrelation. --------------
{
  const log = buildLog([0, 1000, 9000, 10000, 18000, 19000]);
  const md = formatShowSummaryText(log, slots, {
    suppressPacingAutocorrelation: true,
  });
  truthy(!md.includes('## Pacing autocorrelation'), 'markdown: opt-out works');
}

// ---- (15) Formatter: signed 2-decimal, em-dash for junk. -------------------
eq(fmtAutocorrelation(null), '—', 'fmt null');
eq(fmtAutocorrelation(undefined), '—', 'fmt undef');
eq(fmtAutocorrelation(NaN), '—', 'fmt NaN');
eq(fmtAutocorrelation(0), '+0.00', 'fmt 0');
eq(fmtAutocorrelation(-0), '+0.00', 'fmt -0');
eq(fmtAutocorrelation(0.42), '+0.42', 'fmt 0.42');
eq(fmtAutocorrelation(-0.78), '-0.78', 'fmt -0.78');
eq(fmtAutocorrelation(1), '+1.00', 'fmt +1');
eq(fmtAutocorrelation(-1), '-1.00', 'fmt -1');
// Tiny negative rounds to -0.00 → display as +0.00 (avoid the confusing token).
eq(fmtAutocorrelation(-0.001), '+0.00', 'fmt small negative rounds');
eq(fmtAutocorrelation(0.001), '+0.00', 'fmt small positive rounds');

console.log('v1.53 lag-1 autocorrelation: all checks passed.');
