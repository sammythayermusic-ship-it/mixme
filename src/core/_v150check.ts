// Standalone v1.50 verifier — runs only the new pacing-inflection-points
// suite without going through the giant smoke harness. Matches the
// convention established by `_v145check.ts`, `_v146check.ts`, and
// `_v149check.ts` (single-version drill-down so a developer working on
// the feature can iterate without re-running the full smoke pass).
//
// What's pinned down here:
//   - The new global helper `pacingInflections(log)` returns a
//     PacingInflections struct with shape:
//       { count, peakCount, valleyCount, inflectionCount,
//         peakIndices, valleyIndices }
//   - Strict-comparison rule: equality on either side disqualifies a
//     position from being a peak / valley (matches v1.46 streak
//     strict-monotonicity rule). All-equal gaps produce zero counts.
//   - Endpoints (gap-index 0 and n-1) are NEVER candidates — only interior
//     positions (1..n-2). For series of length < 3, every count collapses
//     to zero with empty index lists.
//   - The per-section helper produces bit-identical numbers to the global
//     helper on a single-section synthetic log (cross-surface consistency
//     invariant that v1.46 / v1.49 also pin down for their helpers).
//   - Cross-section traffic is excluded: a non-VOX cue between two VOX
//     cues doesn't pollute VOX's inflection walk (the gap pool a section
//     sees only includes that section's own intra-section gaps), mirroring
//     the v1.16 / v1.28 / v1.29 / v1.33 / v1.37 / v1.40 / v1.42 / v1.45 /
//     v1.48 / v1.49 invariants for the other gap-derived fields.
//   - The JSON document root carries `pacingInflections` with the same
//     shape as the helper output.
//   - The JSON section row carries `pacingInflections` with the same
//     shape as the global root.
//   - The CSV section export appends `pacingInflectionPeakCount` +
//     `pacingInflectionValleyCount` as columns 24 + 25 (rightmost).
//   - The markdown global "## Pacing inflections" section emits when
//     `inflectionCount >= 1`, suppresses entirely on flat / monotone
//     fixtures (where the count is 0).
//   - The markdown per-section emit appends an "infl Np↑/Nv↓" segment
//     when the section has at least one inflection, suppresses the
//     segment on no-inflection sections.

import {
  pacingInflections,
  pacingInflectionsFromGaps,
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
function deepEq(a: unknown, b: unknown, msg: string) {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa !== sb) {
    throw new Error(`${msg}: got ${sa}, expected ${sb}`);
  }
}
function truthy(a: unknown, msg: string) {
  if (!a) throw new Error(msg);
}

// Reusable empty slot table; the surface code looks up scene names by slot.
const slots: ReadonlyArray<string | null> = new Array(100).fill(null);

// ---- Fixture helpers -------------------------------------------------------

/** Build a section of N cues with the given cumulative firedAt offsets. */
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

/** Convert a gap series (e.g. [1000, 5000, 1000]) to a firedAt series
 *  starting at 0. */
function gapsToFiredAts(gaps: number[]): number[] {
  const out: number[] = [0];
  let acc = 0;
  for (const g of gaps) {
    acc += g;
    out.push(acc);
  }
  return out;
}

// ---------------------------------------------------------------------------
// (1) Pure helper: empty / degenerate inputs
// ---------------------------------------------------------------------------
{
  // Empty gap pool → all zeros, empty index lists.
  const r = pacingInflectionsFromGaps([]);
  eq(r.count, 0, 'empty.count');
  eq(r.peakCount, 0, 'empty.peakCount');
  eq(r.valleyCount, 0, 'empty.valleyCount');
  eq(r.inflectionCount, 0, 'empty.inflectionCount');
  deepEq(r.peakIndices, [], 'empty.peakIndices');
  deepEq(r.valleyIndices, [], 'empty.valleyIndices');
}
{
  // Single-gap series — count=1 but no interior position; no peaks / valleys.
  const r = pacingInflectionsFromGaps([5000]);
  eq(r.count, 1, 'single.count');
  eq(r.peakCount, 0, 'single.peakCount');
  eq(r.valleyCount, 0, 'single.valleyCount');
  eq(r.inflectionCount, 0, 'single.inflectionCount');
}
{
  // Two-gap series — count=2 but still no interior position.
  const r = pacingInflectionsFromGaps([1000, 5000]);
  eq(r.count, 2, 'two.count');
  eq(r.peakCount, 0, 'two.peakCount');
  eq(r.valleyCount, 0, 'two.valleyCount');
  eq(r.inflectionCount, 0, 'two.inflectionCount');
}

// ---------------------------------------------------------------------------
// (2) Pure helper: pure peak / valley fixtures
// ---------------------------------------------------------------------------
{
  // Pure peak: [1, 5, 1] → index 1 is a peak (1 < 5 > 1), no valleys.
  const r = pacingInflectionsFromGaps([1000, 5000, 1000]);
  eq(r.count, 3, 'peak.count');
  eq(r.peakCount, 1, 'peak.peakCount');
  eq(r.valleyCount, 0, 'peak.valleyCount');
  eq(r.inflectionCount, 1, 'peak.inflectionCount');
  deepEq(r.peakIndices, [1], 'peak.peakIndices');
  deepEq(r.valleyIndices, [], 'peak.valleyIndices');
}
{
  // Pure valley: [5, 1, 5] → index 1 is a valley (5 > 1 < 5), no peaks.
  const r = pacingInflectionsFromGaps([5000, 1000, 5000]);
  eq(r.count, 3, 'valley.count');
  eq(r.peakCount, 0, 'valley.peakCount');
  eq(r.valleyCount, 1, 'valley.valleyCount');
  eq(r.inflectionCount, 1, 'valley.inflectionCount');
  deepEq(r.peakIndices, [], 'valley.peakIndices');
  deepEq(r.valleyIndices, [1], 'valley.valleyIndices');
}

// ---------------------------------------------------------------------------
// (3) Pure helper: strict-comparison rule (equality kills the inflection)
// ---------------------------------------------------------------------------
{
  // [5, 5, 5, 5] — all equal, zero inflections (strict comparison required).
  const r = pacingInflectionsFromGaps([5000, 5000, 5000, 5000]);
  eq(r.count, 4, 'flat.count');
  eq(r.peakCount, 0, 'flat.peakCount');
  eq(r.valleyCount, 0, 'flat.valleyCount');
  eq(r.inflectionCount, 0, 'flat.inflectionCount');
}
{
  // [1, 5, 5, 1] — middle pair is equal; neither index 1 nor index 2 is a
  // strict local maximum (each has an equal neighbor on one side). Both
  // counts must be zero.
  const r = pacingInflectionsFromGaps([1000, 5000, 5000, 1000]);
  eq(r.count, 4, 'plateau.count');
  eq(r.peakCount, 0, 'plateau.peakCount');
  eq(r.valleyCount, 0, 'plateau.valleyCount');
}

// ---------------------------------------------------------------------------
// (4) Pure helper: strictly-monotone series → zero inflections
// ---------------------------------------------------------------------------
{
  // [1, 2, 3, 4, 5] — strictly increasing throughout. No interior position
  // is a strict local extremum.
  const r = pacingInflectionsFromGaps([1000, 2000, 3000, 4000, 5000]);
  eq(r.count, 5, 'monoInc.count');
  eq(r.peakCount, 0, 'monoInc.peakCount');
  eq(r.valleyCount, 0, 'monoInc.valleyCount');
  eq(r.inflectionCount, 0, 'monoInc.inflectionCount');
}
{
  // Mirror — strictly decreasing.
  const r = pacingInflectionsFromGaps([5000, 4000, 3000, 2000, 1000]);
  eq(r.count, 5, 'monoDec.count');
  eq(r.peakCount, 0, 'monoDec.peakCount');
  eq(r.valleyCount, 0, 'monoDec.valleyCount');
}

// ---------------------------------------------------------------------------
// (5) Pure helper: alternating fixture — peaks AND valleys
// ---------------------------------------------------------------------------
{
  // [1, 5, 1, 5, 1] → indices 1, 3 are peaks (low-high-low); index 2 is a
  // valley (high-low-high). Counts: 2 peaks + 1 valley = 3 inflections.
  // Index lists in ascending order.
  const r = pacingInflectionsFromGaps([1000, 5000, 1000, 5000, 1000]);
  eq(r.count, 5, 'alt.count');
  eq(r.peakCount, 2, 'alt.peakCount');
  eq(r.valleyCount, 1, 'alt.valleyCount');
  eq(r.inflectionCount, 3, 'alt.inflectionCount');
  deepEq(r.peakIndices, [1, 3], 'alt.peakIndices');
  deepEq(r.valleyIndices, [2], 'alt.valleyIndices');
}

// ---------------------------------------------------------------------------
// (6) Wrapper: pacingInflections(log) — sort + filter behavior
// ---------------------------------------------------------------------------
{
  // Out-of-order persisted fires must be sorted by firedAt before the walk.
  const log: any = {
    cap: 100,
    entries: [
      { id: 'c', firedAt: 6000,  showElapsed: 0, kind: 'cue', label: 'C' },
      { id: 'a', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A' },
      { id: 'b', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B' },
      // Junk firedAt — must be filtered out (not poison the gap math).
      { id: 'x', firedAt: NaN,   showElapsed: 0, kind: 'cue', label: 'X' },
      { id: 'y', firedAt: -1,    showElapsed: 0, kind: 'cue', label: 'Y' },
      { id: 'd', firedAt: 7000,  showElapsed: 0, kind: 'cue', label: 'D' },
      // Marker between cues — must be filtered (markers don't break gaps).
      { id: 'm', firedAt: 2500,  showElapsed: 0, kind: 'marker', label: 'mark' },
    ],
  };
  // Sorted cue firedAts: [0, 1000, 6000, 7000] → gaps [1000, 5000, 1000]
  // → index 1 is a peak (1 < 5 > 1), no valleys.
  const r = pacingInflections(log);
  eq(r.count, 3, 'wrapper.count');
  eq(r.peakCount, 1, 'wrapper.peakCount');
  eq(r.valleyCount, 0, 'wrapper.valleyCount');
  deepEq(r.peakIndices, [1], 'wrapper.peakIndices');
}

// ---------------------------------------------------------------------------
// (7) Per-section: cross-surface consistency with global helper
// ---------------------------------------------------------------------------
{
  // Single-section alternating fixture. Section helper must produce
  // bit-identical numbers to the global helper on the same gap pool.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const sections = sectionStats(log);
  eq(sections.length, 1, 'crossSurf.sectionCount');
  const s = sections[0];
  const global = pacingInflections(log);
  eq(s.pacingInflections.count, global.count, 'crossSurf.count');
  eq(s.pacingInflections.peakCount, global.peakCount, 'crossSurf.peakCount');
  eq(s.pacingInflections.valleyCount, global.valleyCount, 'crossSurf.valleyCount');
  eq(s.pacingInflections.inflectionCount, global.inflectionCount, 'crossSurf.inflectionCount');
  deepEq(s.pacingInflections.peakIndices, global.peakIndices, 'crossSurf.peakIndices');
  deepEq(s.pacingInflections.valleyIndices, global.valleyIndices, 'crossSurf.valleyIndices');
}

// ---------------------------------------------------------------------------
// (8) Per-section: cross-section traffic exclusion
// ---------------------------------------------------------------------------
{
  // VOX cues at 0, 1000, 6000, 7000 → VOX gaps [1000, 5000, 1000]
  // → 1 peak at index 1, 0 valleys.
  // BAND cue dropped at 3000 (between VOX cues 2 and 3) — must NOT pollute
  // VOX's gap pool. If cross-section traffic leaked in, VOX's pool would
  // become [1000, 2000, 3000, 1000] instead and the inflection counts
  // would change.
  const log: any = {
    cap: 100,
    entries: [
      ...section('VOX', [0, 1000, 6000, 7000]),
      { id: 'BAND-x', firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'X', cueCategory: 'BAND' },
    ],
  };
  const sections = sectionStats(log);
  eq(sections.length, 2, 'pollution.sectionCount');
  const vox = sections.find((s) => s.name === 'VOX')!;
  truthy(vox, 'pollution.voxFound');
  eq(vox.pacingInflections.count, 3, 'pollution.voxCount');
  eq(vox.pacingInflections.peakCount, 1, 'pollution.voxPeakCount');
  eq(vox.pacingInflections.valleyCount, 0, 'pollution.voxValleyCount');
  deepEq(vox.pacingInflections.peakIndices, [1], 'pollution.voxPeakIndices');
}

// ---------------------------------------------------------------------------
// (9) JSON document-root wiring — present on cue-less log with empty shape
// ---------------------------------------------------------------------------
{
  const log: any = { cap: 100, entries: [] };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  truthy(json.pacingInflections, 'json.empty.pacingInflections present');
  eq(json.pacingInflections.count, 0, 'json.empty.count');
  eq(json.pacingInflections.peakCount, 0, 'json.empty.peakCount');
  eq(json.pacingInflections.valleyCount, 0, 'json.empty.valleyCount');
  eq(json.pacingInflections.inflectionCount, 0, 'json.empty.inflectionCount');
  deepEq(json.pacingInflections.peakIndices, [], 'json.empty.peakIndices');
  deepEq(json.pacingInflections.valleyIndices, [], 'json.empty.valleyIndices');
  // Schema constant unchanged — additive in v1.
  eq(json.schema, 'mixme-show-summary-v1', 'json.empty.schemaUnchanged');
}

// ---------------------------------------------------------------------------
// (10) JSON document-root wiring — populated from a real fixture
// ---------------------------------------------------------------------------
{
  // [1, 5, 1, 5, 1] → 2 peaks + 1 valley = 3 inflections.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  eq(json.pacingInflections.count, 5, 'json.populated.count');
  eq(json.pacingInflections.peakCount, 2, 'json.populated.peakCount');
  eq(json.pacingInflections.valleyCount, 1, 'json.populated.valleyCount');
  eq(json.pacingInflections.inflectionCount, 3, 'json.populated.inflectionCount');
  deepEq(json.pacingInflections.peakIndices, [1, 3], 'json.populated.peakIndices');
  deepEq(json.pacingInflections.valleyIndices, [2], 'json.populated.valleyIndices');
}

// ---------------------------------------------------------------------------
// (11) JSON per-section wiring — present with same shape as global root
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000])),
  };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  eq(json.sections.length, 1, 'json.section.count');
  const sec = json.sections[0];
  truthy(sec.pacingInflections, 'json.section.pacingInflections present');
  eq(sec.pacingInflections.count, 3, 'json.section.count3');
  eq(sec.pacingInflections.peakCount, 1, 'json.section.peakCount');
  eq(sec.pacingInflections.valleyCount, 0, 'json.section.valleyCount');
  deepEq(sec.pacingInflections.peakIndices, [1], 'json.section.peakIndices');
}

// ---------------------------------------------------------------------------
// (12) JSON per-section wiring — short section emits with empty shape
// ---------------------------------------------------------------------------
{
  // Two cues = 1 gap = no interior position; per-section field still present
  // with count=1 / both polarity counts 0 / empty index lists.
  const log: any = {
    cap: 100,
    entries: section('VOX', [0, 5000]),
  };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  const sec = json.sections[0];
  truthy(sec.pacingInflections, 'json.short.section.present');
  eq(sec.pacingInflections.count, 1, 'json.short.section.count');
  eq(sec.pacingInflections.peakCount, 0, 'json.short.section.peakCount');
  eq(sec.pacingInflections.valleyCount, 0, 'json.short.section.valleyCount');
  deepEq(sec.pacingInflections.peakIndices, [], 'json.short.section.peakIndices');
}

// ---------------------------------------------------------------------------
// (13) CSV wiring — header carries the two new columns as 24 + 25
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  eq(lines.length, 2, 'csv.rowCount'); // header + one section
  // Use `includes` rather than `endsWith` — the v1.50 columns are no
  // longer the absolute tail (v1.52 / v1.54 appended more), but the
  // append-only contract guarantees the v1.50 pair stays at fixed
  // positions 24 + 25 in header order.
  truthy(
    lines[0].includes(',pacingInflectionPeakCount,pacingInflectionValleyCount,'),
    'csv.headerSuffix',
  );
  // Data row carries peak count + valley count at the same positions.
  // [1, 5, 1, 5, 1] → 2 peaks, 1 valley. We assert their pair appears in
  // the row regardless of trailing v1.52+ columns.
  truthy(lines[1].includes(',2,1,'), 'csv.rowSuffix');
}

// ---------------------------------------------------------------------------
// (14) CSV wiring — short section emits "0,0" (not blank)
// ---------------------------------------------------------------------------
{
  const log: any = { cap: 100, entries: section('VOX', [0, 5000]) };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  // No interior position → 0 peaks, 0 valleys. Always integer (count, not
  // blank — distinguishable from the v1.49 deltaMs blank-not-zero rule).
  // Use includes rather than endsWith — v1.52 / v1.54 appended more
  // columns, but the v1.50 cell pair stays at positions 24-25 with `,0,0,`
  // bounded on both sides by commas (the trailing comma being the boundary
  // into v1.52's `pacingOscillationDirection` column).
  truthy(lines[1].includes(',0,0,'), 'csv.short.rowSuffix');
}

// ---------------------------------------------------------------------------
// (15) Markdown global section — emits when inflectionCount >= 1
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const md = formatShowSummaryText(log, slots);
  truthy(md.includes('## Pacing inflections'), 'md.global.header');
  // Headline carries totals: "3 total · peaks 2 · valleys 1".
  truthy(md.includes('3 total · peaks 2 · valleys 1'), 'md.global.headline');
}

// ---------------------------------------------------------------------------
// (16) Markdown global section — suppressed on flat / monotone fixtures
// ---------------------------------------------------------------------------
{
  // Strictly monotone (zero inflections) — global section must be absent.
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 2000, 3000, 4000, 5000])),
  };
  const md = formatShowSummaryText(log, slots);
  truthy(!md.includes('## Pacing inflections'), 'md.mono.suppressed');
}

// ---------------------------------------------------------------------------
// (17) Markdown global section — suppressPacingInflections opt
// ---------------------------------------------------------------------------
{
  const log: any = {
    cap: 100,
    entries: section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000])),
  };
  const md = formatShowSummaryText(log, slots, { suppressPacingInflections: true });
  truthy(!md.includes('## Pacing inflections'), 'md.suppressed.optRespected');
}

// ---------------------------------------------------------------------------
// (18) Markdown per-section bullet — emits "infl Np↑/Nv↓" when count > 0
// ---------------------------------------------------------------------------
{
  // Multi-section log so the "By section" list renders.
  // VOX has alternating gaps → 2 peaks + 1 valley.
  // BAND has monotone gaps → 0 inflections (segment must be omitted).
  const vox = section('VOX', gapsToFiredAts([1000, 5000, 1000, 5000, 1000]));
  const band = section('BAND', gapsToFiredAts([1000, 2000, 3000, 4000, 5000]))
    .map((e: any) => ({ ...e, firedAt: e.firedAt + 100000 }));
  const log: any = { cap: 100, entries: [...vox, ...band] };
  const md = formatShowSummaryText(log, slots);
  truthy(md.includes('By section'), 'md.bySection.header');
  // VOX bullet carries the per-section inflection segment.
  truthy(md.includes('infl 2↑/1↓'), 'md.vox.inflSegment');
  // BAND bullet does NOT carry a "0↑/0↓" segment — we suppress it for
  // sections with no inflection to keep the chat-paste clean.
  truthy(!md.includes('infl 0↑/0↓'), 'md.band.suppressed');
}

console.log('v1.50 pacing inflections: OK');
