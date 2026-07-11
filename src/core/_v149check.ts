// Standalone v1.49 verifier — runs only the new per-section pacing-thirds
// suite without going through the giant smoke harness. Matches the
// convention established by `_v145check.ts` for v1.45 and `_v146check.ts`
// for v1.46 (single-version drill-down so a developer working on the
// feature can iterate without re-running the full smoke pass).
//
// What's pinned down here:
//   - SectionStat now carries a `pacingThirds: PacingThirds` field that
//     mirrors the global v1.45 helper's shape exactly.
//   - The per-section helper produces bit-identical numbers to the global
//     helper on a single-section synthetic log (the cross-surface
//     consistency invariant).
//   - The classifier surfaces the same 7 buckets as the global helper:
//     'insufficient' / 'even' / 'accelerating' / 'decelerating' /
//     'peak-middle' / 'saggy-middle' / 'mixed'.
//   - Below PACING_THIRDS_MIN_GAPS the section reads 'insufficient' with
//     null per-third medians and null deltas — the same well-defined
//     "no-data" sentinel the global v1.45 row uses.
//   - Cross-section traffic is excluded: a non-VOX cue between two VOX
//     cues doesn't pollute VOX's thirds comparison (the gap pool a
//     section sees only includes that section's own intra-section
//     gaps), mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37 / v1.40
//     / v1.42 / v1.45 / v1.48 invariants for the other gap-derived
//     fields.
//   - The JSON section row carries the pacingThirds field with the same
//     shape as the global row.
//   - The CSV section export appends pacingThirdsDirection +
//     pacingThirdsDeltaMs as columns 22 + 23 (rightmost).
//   - The markdown per-section emit appends a "thirds <bucket> (<delta>)"
//     segment when the section has a real classification, suppresses
//     the segment on 'insufficient' sections.

import {
  pacingThirds,
  pacingThirdsFromGaps,
  PACING_THIRDS_MIN_GAPS,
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
function truthy(a: unknown, msg: string) {
  if (!a) throw new Error(msg);
}

// Reusable empty slot table; the surface code looks up scene names by slot.
const slots: ReadonlyArray<string | null> = new Array(100).fill(null);

// ---- Fixture helpers -------------------------------------------------------

// Decelerating fixture: 7 cues (6 gaps), monotone-growing in big steps so
// every adjacent transition clears the 500ms tolerance.
//   gaps: 1s, 3s, 6s, 10s, 15s, 21s
//   first third  = [1000, 3000]   median 1000
//   middle third = [6000, 10000]  median 6000
//   last third   = [15000, 21000] median 15000
//   middleDelta = 5000, lastDelta = 9000, deltaMs = 14000
//   direction = 'decelerating'
function decelSection(name: string): any[] {
  return [
    { id: `${name}-a`, firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A', cueCategory: name },
    { id: `${name}-b`, firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B', cueCategory: name },
    { id: `${name}-c`, firedAt: 4000,  showElapsed: 0, kind: 'cue', label: 'C', cueCategory: name },
    { id: `${name}-d`, firedAt: 10000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: name },
    { id: `${name}-e`, firedAt: 20000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: name },
    { id: `${name}-f`, firedAt: 35000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: name },
    { id: `${name}-g`, firedAt: 56000, showElapsed: 0, kind: 'cue', label: 'G', cueCategory: name },
  ];
}

// Saggy-middle fixture: 7 cues (6 gaps): 1s, 1s, 30s, 30s, 1s, 1s.
//   first third  = [1000, 1000]    median 1000
//   middle third = [30000, 30000]  median 30000
//   last third   = [1000, 1000]    median 1000
//   middleDelta = 29000, lastDelta = -29000, deltaMs = 0
//   direction = 'saggy-middle'
function saggyMiddleSection(name: string): any[] {
  return [
    { id: `${name}-a`, firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A', cueCategory: name },
    { id: `${name}-b`, firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B', cueCategory: name },
    { id: `${name}-c`, firedAt: 2000,  showElapsed: 0, kind: 'cue', label: 'C', cueCategory: name },
    { id: `${name}-d`, firedAt: 32000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: name },
    { id: `${name}-e`, firedAt: 62000, showElapsed: 0, kind: 'cue', label: 'E', cueCategory: name },
    { id: `${name}-f`, firedAt: 63000, showElapsed: 0, kind: 'cue', label: 'F', cueCategory: name },
    { id: `${name}-g`, firedAt: 64000, showElapsed: 0, kind: 'cue', label: 'G', cueCategory: name },
  ];
}

// Short fixture: 4 cues = 3 gaps, below PACING_THIRDS_MIN_GAPS = 6.
function shortSection(name: string): any[] {
  return [
    { id: `${name}-a`, firedAt: 0,    showElapsed: 0, kind: 'cue', label: 'A', cueCategory: name },
    { id: `${name}-b`, firedAt: 1000, showElapsed: 0, kind: 'cue', label: 'B', cueCategory: name },
    { id: `${name}-c`, firedAt: 2000, showElapsed: 0, kind: 'cue', label: 'C', cueCategory: name },
    { id: `${name}-d`, firedAt: 3000, showElapsed: 0, kind: 'cue', label: 'D', cueCategory: name },
  ];
}

// (1) Empty log → empty section list.
{
  const out = sectionStats({ cap: 100, entries: [] } as any);
  eq(out.length, 0, 'empty.sections');
}

// (2) Single-section decel fixture — per-section thirds matches global helper.
{
  const log: any = { cap: 100, entries: decelSection('VOX') };
  const sections = sectionStats(log);
  eq(sections.length, 1, 'decel.sectionCount');
  const s = sections[0];
  eq(s.name, 'VOX', 'decel.sectionName');
  eq(s.pacingThirds.direction, 'decelerating', 'decel.direction');
  eq(s.pacingThirds.count, 6, 'decel.count');
  eq(s.pacingThirds.firstThird.medianGapMs, 1000, 'decel.firstMedian');
  eq(s.pacingThirds.middleThird.medianGapMs, 6000, 'decel.middleMedian');
  eq(s.pacingThirds.lastThird.medianGapMs, 15000, 'decel.lastMedian');
  eq(s.pacingThirds.middleDeltaMs, 5000, 'decel.middleDelta');
  eq(s.pacingThirds.lastDeltaMs, 9000, 'decel.lastDelta');
  eq(s.pacingThirds.deltaMs, 14000, 'decel.netDelta');

  // Cross-surface invariant — per-section thirds matches the global helper
  // run on the same gap pool. This is the design contract: section-level
  // and global helpers produce bit-identical numbers on identical gap pools.
  const global = pacingThirds(log);
  eq(s.pacingThirds.direction, global.direction, 'decel.crossSurface.direction');
  eq(s.pacingThirds.firstThird.medianGapMs, global.firstThird.medianGapMs, 'decel.crossSurface.first');
  eq(s.pacingThirds.middleThird.medianGapMs, global.middleThird.medianGapMs, 'decel.crossSurface.middle');
  eq(s.pacingThirds.lastThird.medianGapMs, global.lastThird.medianGapMs, 'decel.crossSurface.last');
  eq(s.pacingThirds.deltaMs, global.deltaMs, 'decel.crossSurface.delta');
}

// (3) Single-section saggy-middle fixture — direction reads 'saggy-middle',
//     halves would read 'even' on the same data (the design-point disagreement
//     pinned down at the per-section level).
{
  const log: any = { cap: 100, entries: saggyMiddleSection('VOX') };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingThirds.direction, 'saggy-middle', 'saggy.direction');
  eq(s.pacingThirds.firstThird.medianGapMs, 1000, 'saggy.firstMedian');
  eq(s.pacingThirds.middleThird.medianGapMs, 30000, 'saggy.middleMedian');
  eq(s.pacingThirds.lastThird.medianGapMs, 1000, 'saggy.lastMedian');
  eq(s.pacingThirds.deltaMs, 0, 'saggy.netDelta');
  // Halves agreement: 6 gaps split 3/3 = [1,1,30] vs [30,1,1] → both medians
  // == 1000 → direction 'even' on a section that thirds reads 'saggy-middle'.
  // This pin is the design-point of having both metrics per section.
  eq(s.pacingHalves.direction, 'even', 'saggy.halvesEven');
}

// (4) Short section (3 gaps) below PACING_THIRDS_MIN_GAPS → 'insufficient'.
{
  const log: any = { cap: 100, entries: shortSection('VOX') };
  const sections = sectionStats(log);
  const s = sections[0];
  eq(s.pacingThirds.direction, 'insufficient', 'short.direction');
  eq(s.pacingThirds.count, 3, 'short.count');
  eq(s.pacingThirds.firstThird.medianGapMs, null, 'short.firstMedianNull');
  eq(s.pacingThirds.middleThird.medianGapMs, null, 'short.middleMedianNull');
  eq(s.pacingThirds.lastThird.medianGapMs, null, 'short.lastMedianNull');
  eq(s.pacingThirds.middleDeltaMs, null, 'short.middleDeltaNull');
  eq(s.pacingThirds.lastDeltaMs, null, 'short.lastDeltaNull');
  eq(s.pacingThirds.deltaMs, null, 'short.deltaNull');
}

// (5) Single-fire section → empty default (count=0, direction='insufficient').
{
  const log: any = {
    cap: 100,
    entries: [
      { id: 'a', firedAt: 0, showElapsed: 0, kind: 'cue', label: 'A', cueCategory: 'VOX' },
    ],
  };
  const sections = sectionStats(log);
  eq(sections.length, 1, 'oneFire.sectionCount');
  const s = sections[0];
  eq(s.pacingThirds.direction, 'insufficient', 'oneFire.direction');
  eq(s.pacingThirds.count, 0, 'oneFire.count');
  eq(s.pacingThirds.firstThird.count, 0, 'oneFire.firstCount');
  eq(s.pacingThirds.firstThird.medianGapMs, null, 'oneFire.firstMedianNull');
}

// (6) Cross-section pollution — VOX cues bookended by a BAND cue between
//     them: VOX's per-section thirds must NOT include the BAND cue's gap.
//     The VOX section sees exactly its own intra-section gaps.
{
  const log: any = {
    cap: 100,
    entries: [
      ...decelSection('VOX'),
      // Drop a BAND cue 1ms after VOX's third fire — this would *change*
      // VOX's gap pool if cross-section traffic leaked in, but per-section
      // logic correctly buckets by category so VOX's thirds is unaffected.
      { id: 'BAND-x', firedAt: 4001, showElapsed: 0, kind: 'cue', label: 'X', cueCategory: 'BAND' },
    ],
  };
  const sections = sectionStats(log);
  // Two sections — VOX and BAND.
  eq(sections.length, 2, 'crossPollution.sectionCount');
  const vox = sections.find((s) => s.name === 'VOX')!;
  truthy(vox, 'crossPollution.voxFound');
  // VOX's pacingThirds is identical to what (4) above produced — the BAND
  // cue does not pollute VOX's gap pool.
  eq(vox.pacingThirds.direction, 'decelerating', 'crossPollution.voxDirection');
  eq(vox.pacingThirds.count, 6, 'crossPollution.voxCount');
  eq(vox.pacingThirds.firstThird.medianGapMs, 1000, 'crossPollution.voxFirstMedian');
  eq(vox.pacingThirds.middleThird.medianGapMs, 6000, 'crossPollution.voxMiddleMedian');
  eq(vox.pacingThirds.lastThird.medianGapMs, 15000, 'crossPollution.voxLastMedian');
}

// (7) JSON wiring — per-section pacingThirds field is present with the same
//     shape as the global v1.45 row.
{
  const log: any = { cap: 100, entries: decelSection('VOX') };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  eq(json.sections.length, 1, 'json.sectionCount');
  const sec = json.sections[0];
  truthy(sec.pacingThirds, 'json.pacingThirds present');
  eq(sec.pacingThirds.direction, 'decelerating', 'json.direction');
  eq(sec.pacingThirds.count, 6, 'json.count');
  eq(sec.pacingThirds.firstThird.medianGapMs, 1000, 'json.firstMedian');
  eq(sec.pacingThirds.middleThird.medianGapMs, 6000, 'json.middleMedian');
  eq(sec.pacingThirds.lastThird.medianGapMs, 15000, 'json.lastMedian');
  eq(sec.pacingThirds.middleDeltaMs, 5000, 'json.middleDelta');
  eq(sec.pacingThirds.lastDeltaMs, 9000, 'json.lastDelta');
  eq(sec.pacingThirds.deltaMs, 14000, 'json.netDelta');
  // Schema constant unchanged — additive in v1.
  eq(json.schema, 'mixme-show-summary-v1', 'json.schemaUnchanged');
}

// (8) JSON wiring — short section emits the field with 'insufficient' shape
//     (well-defined "no-data" sentinel; null medians; null deltas).
{
  const log: any = { cap: 100, entries: shortSection('VOX') };
  const json: any = buildShowSummaryJson(log, slots, { now: new Date(0) });
  const sec = json.sections[0];
  truthy(sec.pacingThirds, 'json.short.pacingThirds present');
  eq(sec.pacingThirds.direction, 'insufficient', 'json.short.direction');
  eq(sec.pacingThirds.firstThird.medianGapMs, null, 'json.short.firstMedianNull');
  eq(sec.pacingThirds.middleDeltaMs, null, 'json.short.middleDeltaNull');
  eq(sec.pacingThirds.deltaMs, null, 'json.short.netDeltaNull');
}

// (9) CSV wiring — header carries pacingThirdsDirection +
//     pacingThirdsDeltaMs as the rightmost two columns; row carries the
//     classifier + integer-rounded delta on the decel fixture.
{
  const log: any = { cap: 100, entries: decelSection('VOX') };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  eq(lines.length, 2, 'csv.rowCount'); // header + one section
  truthy(
    lines[0].endsWith(',pacingThirdsDirection,pacingThirdsDeltaMs'),
    'csv.headerSuffix',
  );
  // The data row should end with the bucket label and the integer-rounded
  // net delta.
  truthy(
    lines[1].endsWith(',decelerating,14000'),
    'csv.rowSuffix',
  );
}

// (10) CSV wiring — short section emits the bucket label but a *blank*
//     for the null delta (same blank-not-zero rule the v1.45 halves
//     column uses).
{
  const log: any = { cap: 100, entries: shortSection('VOX') };
  const csv = formatSectionStatsCsv(log);
  const lines = csv.trim().split('\n');
  truthy(lines[1].endsWith(',insufficient,'), 'csv.short.rowSuffix');
}

// (11) Markdown wiring — per-section emit includes the "thirds <bucket>
//     (<delta>)" segment on the decel fixture, omits it on the short
//     fixture. The global v1.45 thirds section also surfaces, but we're
//     pinning the per-section row here.
{
  const log: any = { cap: 100, entries: decelSection('VOX') };
  const md = formatShowSummaryText(log, slots);
  // The per-section row includes "thirds decelerating (+14.00 s)" on
  // the VOX bullet (single section, but the per-section list still
  // renders when there are >= 2 sections — confirm the global thirds
  // section appears at least, and add a multi-section fixture for the
  // per-section bullet test below).
  truthy(md.includes('## Pacing thirds'), 'md.decel.globalThirds');
}

// (12) Markdown wiring — multi-section fixture so the per-section list
//     renders. Decel VOX + short BAND. The VOX bullet should carry the
//     "thirds decelerating (+14.00 s)" segment; the BAND bullet should
//     OMIT the segment entirely (insufficient → suppressed).
{
  // Build a multi-section log: decel VOX then a separate short BAND
  // section starting after VOX.
  const vox = decelSection('VOX');
  const band = shortSection('BAND').map((e: any) => ({
    ...e,
    firedAt: e.firedAt + 100000, // start BAND cleanly after VOX
  }));
  const log: any = { cap: 100, entries: [...vox, ...band] };
  const md = formatShowSummaryText(log, slots);
  // Per-section list renders ("By section" header).
  truthy(md.includes('By section'), 'md.multi.bySection');
  // VOX bullet carries the per-section thirds segment.
  truthy(
    md.includes('thirds decelerating (+14.00 s)'),
    'md.multi.voxThirdsSegment',
  );
  // BAND bullet does NOT carry an "insufficient" thirds segment — we
  // suppress it for short sections to keep the chat-paste readable.
  truthy(
    !md.includes('thirds insufficient'),
    'md.multi.bandThirdsSuppressed',
  );
}

// (13) Helper sanity — the per-section helper delegates to the same
//     pacingThirdsFromGaps the global helper uses, so the same gap
//     pool produces the same struct.
{
  const gaps = [1000, 3000, 6000, 10000, 15000, 21000];
  const r = pacingThirdsFromGaps(gaps);
  eq(r.direction, 'decelerating', 'helper.fromGaps.direction');
  eq(r.firstThird.medianGapMs, 1000, 'helper.fromGaps.first');
  eq(r.middleThird.medianGapMs, 6000, 'helper.fromGaps.middle');
  eq(r.lastThird.medianGapMs, 15000, 'helper.fromGaps.last');
  eq(r.deltaMs, 14000, 'helper.fromGaps.delta');
}

// (14) Threshold constant unchanged — the per-section gate inherits the
//     same floor as the global helper. Six gaps (seven cue fires) is
//     the smallest sample where each third has at least two gaps.
eq(PACING_THIRDS_MIN_GAPS, 6, 'helper.PACING_THIRDS_MIN_GAPS unchanged');

console.log('v1.49 per-section pacing thirds: OK');
