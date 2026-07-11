// Standalone v1.54 verifier — runs only the new per-section pacing-
// autocorrelation suite without going through the giant smoke harness.
// Matches the convention established by `_v145check.ts`, `_v146check.ts`,
// `_v149check.ts`, `_v150check.ts`, `_v152check.ts`, and `_v153check.ts`
// (single-version drill-down so a developer working on the feature can
// iterate without re-running the full smoke pass).
//
// What's pinned down here:
//   - SectionStat.pacingAutocorrelation is always present (never absent on
//     the type), with the same shape as the global v1.53
//     `pacingAutocorrelation` field at the document root: { count,
//     pairCount, r, direction }.
//   - Single-fire sections collapse to direction='insufficient' / r=null /
//     pairCount=0 (no gap pool), distinguishable from a multi-gap section
//     that legitimately classifies as 'independent' (r=0, well-defined).
//   - Two-fire (1-gap) sections collapse to 'insufficient' (no consecutive
//     pair available), distinct from "no gap" and from 'independent'.
//   - Flat-pacing sections (zero variance over their intra-section gap
//     pool) collapse to 'insufficient' / r=null — distinct from r=0
//     'independent', mirroring the global v1.53 helper exactly.
//   - Strictly alternating intra-section gaps (e.g. [1, 9, 1, 9, 1])
//     produce r near -1 and direction='alternating'.
//   - Strictly clustering intra-section gaps (e.g. [1, 1, 1, 9, 9, 9])
//     produce r > +0.30 and direction='clustering'.
//   - Per-section result is bit-identical to the global helper on a
//     single-section synthetic log — the cross-surface consistency
//     invariant (matches the v1.52 chain-helper invariant exactly).
//   - Cross-section traffic is excluded from each section's gap pool: a
//     non-VOX cue between two VOX cues doesn't change VOX's
//     autocorrelation numbers, mirroring the v1.16 / v1.28 / v1.29 / v1.33
//     / v1.37 / v1.40 / v1.42 / v1.45 / v1.48 / v1.49 / v1.50 / v1.52
//     invariants for the other gap-derived per-section fields.
//   - The JSON section row carries `pacingAutocorrelation` with the same
//     shape as the global v1.53 root, including the 'insufficient' shape
//     on short / flat-pacing sections.
//   - The CSV section export appends `pacingAutocorrelationDirection` +
//     `pacingAutocorrelationR` as columns 28 + 29 (rightmost), with the
//     'insufficient' / blank rules pinned down for short / flat-pacing
//     sections.
//   - The markdown per-section emit appends an "autocorr <bucket> (<r>)"
//     segment when the section has a real classification, suppresses the
//     segment on 'insufficient' sections to keep chat-pastes clean.
//   - Schema constant unchanged — additive in v1.

import {
  pacingAutocorrelation,
  pacingAutocorrelationFromGaps,
  sectionStats,
  buildShowSummaryJson,
  formatShowSummaryText,
  formatSectionStatsCsv,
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

// Reusable empty slot table; the surface code looks up scene names by slot.
const slots: ReadonlyArray<string | null> = new Array(100).fill(null);

// ---- Fixture helpers -------------------------------------------------------

/** Build a section of N cues with the given firedAt offsets. */
function section(name: string, firedAts: number[]): any[] {
  return firedAts.map((firedAt, i) => ({
    id: `${name}-${i}`,
    firedAt,
    showElapsed: 0,
    kind: 'cue',
    label: String.fromCharCode(65 + i),
    cueCategory: name,
  }));
}

/** Convert a gap series to a firedAt series starting at `start`. */
function gapsToFiredAts(gaps: number[], start: number = 0): number[] {
  const out: number[] = [start];
  let acc = start;
  for (const g of gaps) {
    acc += g;
    out.push(acc);
  }
  return out;
}

// ---------------------------------------------------------------------------
// (1) SectionStat.pacingAutocorrelation present + shape on alternating fixture
// ---------------------------------------------------------------------------
{
  // Strictly alternating: intra-section gaps [1, 9, 1, 9, 1] → r near -0.80
  // (hand-computed in the global v1.53 verifier), direction='alternating'.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 9, 1, 9, 1])),
  };
  const sections = sectionStats(log);
  eq(sections.length, 1, 'shape.sectionCount');
  const s = sections[0];
  truthy(s.pacingAutocorrelation, 'shape.pacingAutocorrelation present');
  eq(s.pacingAutocorrelation.count, 5, 'shape.count');
  eq(s.pacingAutocorrelation.pairCount, 4, 'shape.pairCount');
  approx(s.pacingAutocorrelation.r, -0.8, 1e-9, 'shape.r');
  eq(s.pacingAutocorrelation.direction, 'alternating', 'shape.direction');
}

// ---------------------------------------------------------------------------
// (2) Single-fire section — no gap pool at all
// ---------------------------------------------------------------------------
{
  // One cue = 0 gaps. Per-section field still present with 'insufficient'.
  const log: any = { cap: 100, entries: section('VOX', [0]) };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingAutocorrelation.count, 0, 'oneFire.count');
  eq(s.pacingAutocorrelation.pairCount, 0, 'oneFire.pairCount');
  eq(s.pacingAutocorrelation.r, null, 'oneFire.r');
  eq(s.pacingAutocorrelation.direction, 'insufficient', 'oneFire.direction');
}

// ---------------------------------------------------------------------------
// (3) Two-fire (1-gap) section — no consecutive pair available
// ---------------------------------------------------------------------------
{
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingAutocorrelation.count, 1, 'twoFire.count');
  eq(s.pacingAutocorrelation.pairCount, 0, 'twoFire.pairCount');
  eq(s.pacingAutocorrelation.r, null, 'twoFire.r');
  eq(s.pacingAutocorrelation.direction, 'insufficient', 'twoFire.direction');
}

// ---------------------------------------------------------------------------
// (4) Flat-pacing section (zero variance) — direction='insufficient'
// ---------------------------------------------------------------------------
{
  // All gaps equal: [5, 5, 5, 5] → denom=0, r is undefined, classified as
  // 'insufficient' (distinct from r=0 'independent') — mirrors the global
  // v1.53 zero-variance behavior.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([5000, 5000, 5000, 5000])),
  };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingAutocorrelation.count, 4, 'flat.count');
  eq(s.pacingAutocorrelation.pairCount, 3, 'flat.pairCount');
  eq(s.pacingAutocorrelation.r, null, 'flat.r (must be null, not 0)');
  eq(s.pacingAutocorrelation.direction, 'insufficient', 'flat.direction');
}

// ---------------------------------------------------------------------------
// (5) Clustering fixture — r > +0.30, direction='clustering'
// ---------------------------------------------------------------------------
{
  // Strictly clustering: [1, 1, 1, 9, 9, 9] → high positive correlation.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 1, 1, 9, 9, 9])),
  };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingAutocorrelation.count, 6, 'clus.count');
  eq(s.pacingAutocorrelation.pairCount, 5, 'clus.pairCount');
  truthy(
    s.pacingAutocorrelation.r !== null && s.pacingAutocorrelation.r > 0.3,
    'clus.r above threshold',
  );
  eq(s.pacingAutocorrelation.direction, 'clustering', 'clus.direction');
}

// ---------------------------------------------------------------------------
// (6) Independent fixture — |r| <= 0.30, direction='independent'
// ---------------------------------------------------------------------------
{
  // Hand-computed: gaps [2, 4, 6, 8, 10] → r=0.40 → above the 0.30 ceiling.
  // We need a pool that lands inside the independence band. A small two-pair
  // alternating fixture [1, 2] only produces 1 pair (r = -0.5 → alternating).
  // Use [1, 3, 2, 4, 3] — mean=2.6, devs=-1.6/0.4/-0.6/1.4/0.4. Compute by
  // hand to confirm landing inside the band.
  // dev: [-1.6, 0.4, -0.6, 1.4, 0.4]
  // denom = sum dev^2 = 2.56+0.16+0.36+1.96+0.16 = 5.20
  // numer = sum_{i=0..3} dev[i]*dev[i+1]
  //       = (-1.6)(0.4) + (0.4)(-0.6) + (-0.6)(1.4) + (1.4)(0.4)
  //       = -0.64 + -0.24 + -0.84 + 0.56 = -1.16
  // r = -1.16 / 5.20 ≈ -0.2231 → independent (|r| < 0.30).
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 3, 2, 4, 3])),
  };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingAutocorrelation.count, 5, 'indep.count');
  eq(s.pacingAutocorrelation.pairCount, 4, 'indep.pairCount');
  approx(s.pacingAutocorrelation.r, -1.16 / 5.2, 1e-9, 'indep.r hand-computed');
  eq(s.pacingAutocorrelation.direction, 'independent', 'indep.direction');
}

// ---------------------------------------------------------------------------
// (7) Cross-surface consistency — section helper === global helper
// ---------------------------------------------------------------------------
{
  // Single-section log, gap series [1, 9, 1, 9, 1]. The section's
  // pacingAutocorrelation must be bit-identical to what the global helper
  // produces on the same log — same `r`, same direction, same count, same
  // pairCount.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 9, 1, 9, 1])),
  };
  const sections = sectionStats(log);
  const s = sections[0];

  const global = pacingAutocorrelation(log);

  eq(s.pacingAutocorrelation.count, global.count, 'crossSurf.count');
  eq(s.pacingAutocorrelation.pairCount, global.pairCount, 'crossSurf.pairCount');
  eq(s.pacingAutocorrelation.r, global.r, 'crossSurf.r');
  eq(s.pacingAutocorrelation.direction, global.direction, 'crossSurf.direction');

  // Also pin: the section's pacingAutocorrelation is exactly what
  // pacingAutocorrelationFromGaps produces from the section's
  // chronological gap series — so the chain helper(gaps) === section.auto
  // holds bit-identical, regardless of which entry point a downstream
  // consumer takes.
  const fromGaps = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1]);
  eq(s.pacingAutocorrelation.count, fromGaps.count, 'chain.count');
  eq(s.pacingAutocorrelation.pairCount, fromGaps.pairCount, 'chain.pairCount');
  eq(s.pacingAutocorrelation.r, fromGaps.r, 'chain.r');
  eq(s.pacingAutocorrelation.direction, fromGaps.direction, 'chain.direction');
}

// ---------------------------------------------------------------------------
// (8) Cross-section traffic exclusion
// ---------------------------------------------------------------------------
{
  // VOX cues at firedAts that produce gap series [1, 9, 1, 9, 1] in
  // isolation. A BAND cue lands at a firedAt strictly between two VOX
  // cues. If cross-section traffic leaked in, VOX's gap pool (and
  // therefore its autocorrelation) would change. The per-section helper
  // must isolate it.
  const voxFiredAts = gapsToFiredAts([1, 9, 1, 9, 1]); // [0, 1, 10, 11, 20, 21]
  const log: any = {
    cap: 100,
    entries: [
      ...section('VOX', voxFiredAts),
      // BAND cue strictly inside the third VOX gap (firedAt between 11 and 20).
      { id: 'BAND-x', firedAt: 15, showElapsed: 0, kind: 'cue', label: 'X', cueCategory: 'BAND' },
    ],
  };
  const sections = sectionStats(log);
  const vox = sections.find((s) => s.name === 'VOX')!;
  truthy(vox, 'pollution.voxFound');

  // Compute the expected autocorrelation from the isolated VOX gap pool.
  const expected = pacingAutocorrelationFromGaps([1, 9, 1, 9, 1]);

  eq(vox.pacingAutocorrelation.count, expected.count, 'pollution.count');
  eq(vox.pacingAutocorrelation.pairCount, expected.pairCount, 'pollution.pairCount');
  eq(vox.pacingAutocorrelation.r, expected.r, 'pollution.r');
  eq(vox.pacingAutocorrelation.direction, expected.direction, 'pollution.direction');
}

// ---------------------------------------------------------------------------
// (9) JSON per-section wiring — present with same shape as global root
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 9, 1, 9, 1])),
  };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  eq(json.sections.length, 1, 'json.section.count');
  const sec = json.sections[0];
  truthy(sec.pacingAutocorrelation, 'json.section.pacingAutocorrelation present');
  eq(sec.pacingAutocorrelation.count, 5, 'json.section.count5');
  eq(sec.pacingAutocorrelation.pairCount, 4, 'json.section.pairCount');
  approx(sec.pacingAutocorrelation.r, -0.8, 1e-9, 'json.section.r');
  eq(sec.pacingAutocorrelation.direction, 'alternating', 'json.section.direction');
  // Schema constant unchanged — additive in v1.
  eq(json.schema, 'mixme-show-summary-v1', 'json.schemaUnchanged');
}

// ---------------------------------------------------------------------------
// (10) JSON per-section wiring — short section emits 'insufficient' shape
// ---------------------------------------------------------------------------
{
  // Two cues = 1 gap = no consecutive pair; per-section field still present
  // with r=null and direction='insufficient'.
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  const sec = json.sections[0];
  truthy(sec.pacingAutocorrelation, 'json.short.section.present');
  eq(sec.pacingAutocorrelation.count, 1, 'json.short.count');
  eq(sec.pacingAutocorrelation.pairCount, 0, 'json.short.pairCount');
  eq(sec.pacingAutocorrelation.r, null, 'json.short.r');
  eq(sec.pacingAutocorrelation.direction, 'insufficient', 'json.short.direction');
}

// ---------------------------------------------------------------------------
// (11) CSV wiring — header carries the two new columns as 28 + 29
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1, 9, 1, 9, 1])),
  };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  eq(lines.length, 2, 'csv.rowCount');
  truthy(
    lines[0].endsWith(',pacingAutocorrelationDirection,pacingAutocorrelationR'),
    'csv.headerSuffix',
  );
  // Data row should end with direction='alternating', r=-0.8000.
  truthy(lines[1].endsWith(',alternating,-0.8000'), 'csv.rowSuffix');
  // Column count: header columns must equal data columns (append-only
  // contract — 29 columns in v1.54).
  const headerCols = lines[0].split(',').length;
  const dataCols = lines[1].split(',').length;
  eq(headerCols, 29, 'csv.headerColumnCount');
  eq(dataCols, 29, 'csv.dataColumnCount');
}

// ---------------------------------------------------------------------------
// (12) CSV wiring — short section emits "insufficient,<blank>"
// ---------------------------------------------------------------------------
{
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  // Direction always emitted (including 'insufficient' sentinel); r blank
  // when null (matches the v1.49 deltaMs / v1.52 oscillation-rate blank-
  // not-zero rule).
  truthy(lines[1].endsWith(',insufficient,'), 'csv.short.rowSuffix');
}

// ---------------------------------------------------------------------------
// (13) CSV wiring — flat-pacing section also emits "insufficient,<blank>"
// ---------------------------------------------------------------------------
{
  // Zero-variance gap pool is a distinct case from "no pair" but produces
  // the same CSV cell shape — direction='insufficient' / r=blank.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([5000, 5000, 5000, 5000])),
  };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  truthy(lines[1].endsWith(',insufficient,'), 'csv.flat.rowSuffix');
}

// ---------------------------------------------------------------------------
// (14) Markdown per-section bullet — emits "autocorr <bucket> (<r>)" when real
// ---------------------------------------------------------------------------
{
  // Multi-section log so the "By section" list renders.
  // VOX has alternating gaps → alternating at r=-0.80.
  // BAND has only 2 cues (1 gap) → 'insufficient' (segment must be omitted).
  const vox = section('VOX', gapsToFiredAts([1, 9, 1, 9, 1]));
  const band = section('BAND', [100000, 105000]);
  const log: any = { cap: 100, entries: [...vox, ...band] };
  const md = formatShowSummaryText(log, slots);
  truthy(md.includes('By section'), 'md.bySection.header');
  // VOX bullet carries the per-section autocorrelation segment with the
  // signed-r token (fmtAutocorrelation always emits the explicit sign).
  truthy(md.includes('autocorr alternating (-0.80)'), 'md.vox.autoSegment');
  // Insufficient sections must NOT carry an "autocorr insufficient (—)"
  // segment — we suppress it to keep the chat-paste clean.
  truthy(!md.includes('autocorr insufficient'), 'md.band.suppressed');
}

// ---------------------------------------------------------------------------
// (15) Markdown per-section bullet — independent section still emits segment
// ---------------------------------------------------------------------------
{
  // 'independent' is a real classification (r well-defined, just inside the
  // independence band), distinct from 'insufficient'. The segment must be
  // emitted on independent sections. Multi-section log so the "By section"
  // list renders. Use the hand-computed [1, 3, 2, 4, 3] fixture from (6) —
  // r ≈ -0.2231 → independent.
  const v = section('VOX', gapsToFiredAts([1, 3, 2, 4, 3]));
  const b = section('BAND', gapsToFiredAts([1, 9, 1, 9, 1])).map((e: any) => ({
    ...e,
    firedAt: e.firedAt + 1_000_000,
  }));
  const log: any = { cap: 100, entries: [...v, ...b] };
  const md = formatShowSummaryText(log, slots);
  // VOX bullet carries 'independent' with the signed-r token. The exact
  // signed-r value depends on fmtAutocorrelation's formatting (-0.22 from
  // the hand-computed -0.2231).
  truthy(md.includes('autocorr independent (-0.22)'), 'md.indep.autoSegment');
}

console.log('v1.54 per-section pacing autocorrelation: OK');
