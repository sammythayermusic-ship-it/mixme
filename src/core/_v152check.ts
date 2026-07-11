// Standalone v1.52 verifier — runs only the new per-section pacing-oscillation
// suite without going through the giant smoke harness. Matches the convention
// established by `_v145check.ts`, `_v146check.ts`, `_v149check.ts`, and
// `_v150check.ts` (single-version drill-down so a developer working on the
// feature can iterate without re-running the full smoke pass).
//
// What's pinned down here:
//   - SectionStat.pacingOscillation is always present (never absent on the
//     type), with the same shape as the global v1.51 `pacingOscillation`
//     field at the document root: { count, inflectionCount,
//     maxPossibleInflections, rate, meanGapsBetweenInflections, direction }.
//   - Single-fire sections collapse to direction='insufficient' / rate=null
//     (no gap pool), distinguishable from a multi-gap section that
//     legitimately classifies as 'monotone' (rate=0, well-defined).
//   - Per-section result is bit-identical to the global helper on a single-
//     section synthetic log — the cross-surface consistency invariant.
//   - Cross-section traffic is excluded from each section's gap pool: a
//     non-VOX cue between two VOX cues doesn't change VOX's oscillation
//     numbers, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37 / v1.40 /
//     v1.42 / v1.45 / v1.48 / v1.49 / v1.50 invariants for the other gap-
//     derived per-section fields.
//   - The JSON section row carries `pacingOscillation` with the same shape
//     as the global v1.51 root, including the 'insufficient' shape on
//     short sections.
//   - The CSV section export appends `pacingOscillationDirection` +
//     `pacingOscillationRate` as columns 26 + 27 (rightmost), with the
//     'insufficient' / blank rules pinned down for short sections.
//   - The markdown per-section emit appends an "osc <bucket> (<rate>)"
//     segment when the section has a real classification, suppresses the
//     segment on 'insufficient' sections to keep chat-pastes clean.
//   - Schema constant unchanged — additive in v1.

import {
  pacingInflections,
  pacingInflectionsFromGaps,
  pacingOscillationIndex,
  pacingOscillationIndexFromInflections,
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
// (1) SectionStat.pacingOscillation present + shape on a real fixture
// ---------------------------------------------------------------------------
{
  // Maximally-oscillatory: gaps [1, 5, 1, 5, 1] → 3 inflections, max possible
  // = 5 - 2 = 3, rate = 1.0, direction = 'oscillatory'.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const sections = sectionStats(log);
  eq(sections.length, 1, 'shape.sectionCount');
  const s = sections[0];
  truthy(s.pacingOscillation, 'shape.pacingOscillation present');
  eq(s.pacingOscillation.count, 5, 'shape.count');
  eq(s.pacingOscillation.inflectionCount, 3, 'shape.inflectionCount');
  eq(s.pacingOscillation.maxPossibleInflections, 3, 'shape.maxPossible');
  approx(s.pacingOscillation.rate, 1.0, 1e-9, 'shape.rate');
  eq(s.pacingOscillation.direction, 'oscillatory', 'shape.direction');
}

// ---------------------------------------------------------------------------
// (2) Short section — single-gap collapses to direction='insufficient'
// ---------------------------------------------------------------------------
{
  // Two cues = 1 gap; no interior position → max=0, rate=null.
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingOscillation.count, 1, 'short.count');
  eq(s.pacingOscillation.maxPossibleInflections, 0, 'short.max');
  eq(s.pacingOscillation.rate, null, 'short.rate');
  eq(s.pacingOscillation.direction, 'insufficient', 'short.direction');
}

// ---------------------------------------------------------------------------
// (3) Single-fire section — no gap pool at all
// ---------------------------------------------------------------------------
{
  // One cue = 0 gaps. Per-section field still present with 'insufficient'.
  const log: any = { cap: 100, entries: section('VOX', [0]) };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingOscillation.count, 0, 'oneFire.count');
  eq(s.pacingOscillation.maxPossibleInflections, 0, 'oneFire.max');
  eq(s.pacingOscillation.rate, null, 'oneFire.rate');
  eq(s.pacingOscillation.direction, 'insufficient', 'oneFire.direction');
}

// ---------------------------------------------------------------------------
// (4) Monotone fixture — rate=0, direction='monotone'
// ---------------------------------------------------------------------------
{
  // Strictly increasing gaps: [1000, 2000, 3000, 4000, 5000] → 0 inflections,
  // max=3, rate=0, direction='monotone'.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 2000, 3000, 4000, 5000])),
  };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingOscillation.count, 5, 'mono.count');
  eq(s.pacingOscillation.inflectionCount, 0, 'mono.inflectionCount');
  eq(s.pacingOscillation.maxPossibleInflections, 3, 'mono.max');
  approx(s.pacingOscillation.rate, 0.0, 1e-9, 'mono.rate');
  eq(s.pacingOscillation.direction, 'monotone', 'mono.direction');
  // meanGapsBetweenInflections is null when inflectionCount===0.
  eq(s.pacingOscillation.meanGapsBetweenInflections, null, 'mono.meanGaps');
}

// ---------------------------------------------------------------------------
// (5) Mixed fixture — rate in [0.20, 0.70], direction='mixed'
// ---------------------------------------------------------------------------
{
  // [100, 500, 100, 200, 300] → 5 gaps, max=3. Index 1: 100 < 500 > 100 (peak).
  // Index 2: 500 > 100 < 200 (valley). Index 3: 100 < 200 < 300 (no extremum).
  // Total = 2 inflections, rate = 2/3 ≈ 0.667, direction='mixed'.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([100, 500, 100, 200, 300])),
  };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingOscillation.count, 5, 'mixed.count');
  eq(s.pacingOscillation.inflectionCount, 2, 'mixed.inflectionCount');
  eq(s.pacingOscillation.maxPossibleInflections, 3, 'mixed.max');
  approx(s.pacingOscillation.rate, 2 / 3, 1e-9, 'mixed.rate');
  eq(s.pacingOscillation.direction, 'mixed', 'mixed.direction');
  approx(
    s.pacingOscillation.meanGapsBetweenInflections,
    5 / 2,
    1e-9,
    'mixed.meanGaps',
  );
}

// ---------------------------------------------------------------------------
// (6) Cross-surface consistency — section helper === global helper
// ---------------------------------------------------------------------------
{
  const gaps = [1000, 5000, 1000, 5000, 1000];
  const log: any = { cap: 100, entries: section('VOX', gapsToFiredAts(gaps)) };
  const sections = sectionStats(log);
  const s = sections[0];

  // The global oscillation index over the same single-section log.
  const global = pacingOscillationIndex(log);

  eq(s.pacingOscillation.count, global.count, 'crossSurf.count');
  eq(
    s.pacingOscillation.inflectionCount,
    global.inflectionCount,
    'crossSurf.inflectionCount',
  );
  eq(
    s.pacingOscillation.maxPossibleInflections,
    global.maxPossibleInflections,
    'crossSurf.max',
  );
  eq(s.pacingOscillation.rate, global.rate, 'crossSurf.rate');
  eq(
    s.pacingOscillation.meanGapsBetweenInflections,
    global.meanGapsBetweenInflections,
    'crossSurf.meanGaps',
  );
  eq(s.pacingOscillation.direction, global.direction, 'crossSurf.direction');

  // Also pin: the section's pacingOscillation is exactly what
  // pacingOscillationIndexFromInflections produces from the section's
  // pacingInflections — so the chain helper(infl) === section.osc holds
  // bit-identical, regardless of which entry point a downstream consumer
  // takes.
  const fromInfl = pacingOscillationIndexFromInflections(s.pacingInflections);
  eq(s.pacingOscillation.count, fromInfl.count, 'chain.count');
  eq(
    s.pacingOscillation.inflectionCount,
    fromInfl.inflectionCount,
    'chain.inflectionCount',
  );
  eq(s.pacingOscillation.rate, fromInfl.rate, 'chain.rate');
  eq(s.pacingOscillation.direction, fromInfl.direction, 'chain.direction');
}

// ---------------------------------------------------------------------------
// (7) Cross-section traffic exclusion
// ---------------------------------------------------------------------------
{
  // VOX cues at 0, 1000, 6000, 11000, 12000 → VOX gaps [1000, 5000, 5000, 1000]
  // → 5 gaps minus one... wait recount: 5 cues = 4 gaps. gaps = [1000, 5000,
  // 5000, 1000]. Index 1: 1000 < 5000 = 5000 — equality kills the inflection.
  // Index 2: 5000 = 5000 > 1000 — equality on left kills the inflection.
  // 0 inflections expected. Direction = 'monotone' (rate 0 / max 2).
  //
  // Now drop a BAND cue at 3000 (between VOX cues 2 and 3). If cross-section
  // traffic leaked in, VOX's gap pool would change. The per-section helper
  // must isolate it.
  const log: any = {
    cap: 100,
    entries: [
      ...section('VOX', [0, 1000, 6000, 11000, 12000]),
      { id: 'BAND-x', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'X', cueCategory: 'BAND' },
    ],
  };
  const sections = sectionStats(log);
  const vox = sections.find((s) => s.name === 'VOX')!;
  truthy(vox, 'pollution.voxFound');

  // Compute the expected oscillation index from the isolated VOX gap pool.
  const isolatedGaps = [1000, 5000, 5000, 1000];
  const isolatedInfl = pacingInflectionsFromGaps(isolatedGaps);
  const expected = pacingOscillationIndexFromInflections(isolatedInfl);

  eq(vox.pacingOscillation.count, expected.count, 'pollution.count');
  eq(
    vox.pacingOscillation.inflectionCount,
    expected.inflectionCount,
    'pollution.inflectionCount',
  );
  eq(vox.pacingOscillation.rate, expected.rate, 'pollution.rate');
  eq(vox.pacingOscillation.direction, expected.direction, 'pollution.direction');
}

// ---------------------------------------------------------------------------
// (8) JSON per-section wiring — present with same shape as global root
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  eq(json.sections.length, 1, 'json.section.count');
  const sec = json.sections[0];
  truthy(sec.pacingOscillation, 'json.section.pacingOscillation present');
  eq(sec.pacingOscillation.count, 5, 'json.section.count5');
  eq(sec.pacingOscillation.inflectionCount, 3, 'json.section.inflCount');
  eq(sec.pacingOscillation.maxPossibleInflections, 3, 'json.section.max');
  approx(sec.pacingOscillation.rate, 1.0, 1e-9, 'json.section.rate');
  eq(sec.pacingOscillation.direction, 'oscillatory', 'json.section.direction');
  // Schema constant unchanged — additive in v1.
  eq(json.schema, 'mixme-show-summary-v1', 'json.schemaUnchanged');
}

// ---------------------------------------------------------------------------
// (9) JSON per-section wiring — short section emits with 'insufficient' shape
// ---------------------------------------------------------------------------
{
  // Two cues = 1 gap = no interior position; per-section field still present
  // with rate=null and direction='insufficient'.
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  const sec = json.sections[0];
  truthy(sec.pacingOscillation, 'json.short.section.present');
  eq(sec.pacingOscillation.count, 1, 'json.short.count');
  eq(sec.pacingOscillation.maxPossibleInflections, 0, 'json.short.max');
  eq(sec.pacingOscillation.rate, null, 'json.short.rate');
  eq(sec.pacingOscillation.direction, 'insufficient', 'json.short.direction');
}

// ---------------------------------------------------------------------------
// (10) CSV wiring — header carries the two new columns as 26 + 27
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  eq(lines.length, 2, 'csv.rowCount');
  // Use `includes` rather than `endsWith` — the v1.52 columns are no
  // longer the absolute tail (v1.54 appended more), but the append-only
  // contract guarantees the v1.52 pair stays at fixed positions 26 + 27
  // in header order.
  truthy(
    lines[0].includes(',pacingOscillationDirection,pacingOscillationRate,'),
    'csv.headerSuffix',
  );
  // Data row carries direction='oscillatory', rate=1.0000 at the same
  // positions, regardless of trailing v1.54+ columns.
  truthy(lines[1].includes(',oscillatory,1.0000,'), 'csv.rowSuffix');
  // Column count: header columns must equal data columns (append-only
  // contract — header column count grows with each version, the row
  // alignment invariant is what matters here).
  const headerCols = lines[0].split(',').length;
  const dataCols = lines[1].split(',').length;
  eq(headerCols, dataCols, 'csv.columnAlignment');
  // The v1.52 columns must exist at positions 26 (index 25) and 27
  // (index 26), regardless of how many columns follow.
  const headerColsArr = lines[0].split(',');
  eq(headerColsArr[25], 'pacingOscillationDirection', 'csv.col26.name');
  eq(headerColsArr[26], 'pacingOscillationRate', 'csv.col27.name');
}

// ---------------------------------------------------------------------------
// (11) CSV wiring — short section emits "insufficient,<blank>"
// ---------------------------------------------------------------------------
{
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  // Direction always emitted (including 'insufficient' sentinel); rate blank
  // when null (matches the v1.49 deltaMs blank-not-zero rule). Use
  // includes-based fragment match since v1.54 appended more columns; the
  // v1.52 cell pair shape `,insufficient,,` (insufficient direction, blank
  // rate, then the boundary comma into v1.54's column) still anchors.
  truthy(lines[1].includes(',insufficient,,'), 'csv.short.rowSuffix');
}

// ---------------------------------------------------------------------------
// (12) CSV wiring — monotone section emits "monotone,0.0000"
// ---------------------------------------------------------------------------
{
  // Strictly monotone gaps yield rate=0 (well-defined, distinguishable from
  // the blank 'insufficient' case above).
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 2000, 3000, 4000, 5000])),
  };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  // Use includes to anchor the cell pair regardless of trailing v1.54+
  // columns. The fragment `,monotone,0.0000,` is bounded on both sides by
  // commas so it can't be confused with a substring of a different cell.
  truthy(lines[1].includes(',monotone,0.0000,'), 'csv.mono.rowSuffix');
}

// ---------------------------------------------------------------------------
// (13) Markdown per-section bullet — emits "osc <bucket> (<rate>)" when real
// ---------------------------------------------------------------------------
{
  // Multi-section log so the "By section" list renders.
  // VOX has alternating gaps → oscillatory at rate 1.00.
  // BAND has only 2 cues (1 gap) → 'insufficient' (segment must be omitted).
  const vox = section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000]));
  const band = section('BAND', [100000, 105000]);
  const log: any = { cap: 100, entries: [...vox, ...band] };
  const md = formatShowSummaryText(log, slots);
  truthy(md.includes('By section'), 'md.bySection.header');
  // VOX bullet carries the per-section oscillation segment.
  truthy(md.includes('osc oscillatory (1.00)'), 'md.vox.oscSegment');
  // Insufficient sections must NOT carry an "osc insufficient (—)" segment —
  // we suppress it to keep the chat-paste clean.
  truthy(!md.includes('osc insufficient'), 'md.band.suppressed');
}

// ---------------------------------------------------------------------------
// (14) Markdown per-section bullet — monotone section still emits the segment
// ---------------------------------------------------------------------------
{
  // 'monotone' is a real classification (rate well-defined at 0), distinct
  // from 'insufficient'. The segment must be emitted on monotone sections.
  // Multi-section log so the "By section" list renders.
  const v = section('VOX', gapsToFiredAts([1000, 2000, 3000, 4000, 5000]));
  const b = section('BAND', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])).map(
    (e: any) => ({ ...e, firedAt: e.firedAt + 1_000_000 }),
  );
  const log: any = { cap: 100, entries: [...v, ...b] };
  const md = formatShowSummaryText(log, slots);
  truthy(md.includes('osc monotone (0.00)'), 'md.mono.oscSegment');
}

console.log('v1.52 per-section pacing oscillation: OK');
