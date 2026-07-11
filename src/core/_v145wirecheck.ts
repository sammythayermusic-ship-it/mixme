// Standalone cross-surface verifier for v1.45's pacingThirds wiring.
// The helper shape is exercised by _v145check.ts; this script focuses on
// the JSON / markdown / HTML emissions and the suppressPacingThirds opt-out
// that the pre-existing v1.42 CSV column-count drift in the giant smoke
// harness would otherwise hide behind unrelated breakage.
import {
  buildShowSummaryJson,
  formatShowSummaryText,
  pacingThirds,
  PACING_THIRDS_MIN_GAPS,
} from './showStats';
import { renderShowSummaryHtml } from './showSummaryHtml';

function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) throw new Error(`${msg}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
}
function truthy(a: unknown, msg: string) {
  if (!a) throw new Error(msg);
}

// Reusable empty slot table; the surface code looks up scene names by slot.
const slots: (string | null)[] = new Array(100).fill(null);

// Decelerating fixture (7 cues, 6 gaps: 1s, 3s, 6s, 10s, 15s, 21s).
function decelLog(): any {
  return {
    cap: 100,
    entries: [
      { id: 'a', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A' },
      { id: 'b', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B' },
      { id: 'c', firedAt: 4000,  showElapsed: 0, kind: 'cue', label: 'C' },
      { id: 'd', firedAt: 10000, showElapsed: 0, kind: 'cue', label: 'D' },
      { id: 'e', firedAt: 20000, showElapsed: 0, kind: 'cue', label: 'E' },
      { id: 'f', firedAt: 35000, showElapsed: 0, kind: 'cue', label: 'F' },
      { id: 'g', firedAt: 56000, showElapsed: 0, kind: 'cue', label: 'G' },
    ],
  };
}

function emptyLog(): any {
  return { cap: 100, entries: [] };
}

// Saggy-middle fixture (6 gaps: 1s, 1s, 30s, 30s, 1s, 1s). Halves would
// read 'even' on this; thirds should call it out as 'saggy-middle'. This
// is the design-point fixture — pinning that thirds and halves DISAGREE
// on three-act shows.
function saggyMiddleLog(): any {
  return {
    cap: 100,
    entries: [
      { id: 'a', firedAt: 0,     showElapsed: 0, kind: 'cue', label: 'A' },
      { id: 'b', firedAt: 1000,  showElapsed: 0, kind: 'cue', label: 'B' },
      { id: 'c', firedAt: 2000,  showElapsed: 0, kind: 'cue', label: 'C' },
      { id: 'd', firedAt: 32000, showElapsed: 0, kind: 'cue', label: 'D' },
      { id: 'e', firedAt: 62000, showElapsed: 0, kind: 'cue', label: 'E' },
      { id: 'f', firedAt: 63000, showElapsed: 0, kind: 'cue', label: 'F' },
      { id: 'g', firedAt: 64000, showElapsed: 0, kind: 'cue', label: 'G' },
    ],
  };
}

// ---- helper sanity (re-uses the v1.45 helper to confirm fixture shapes) ----
{
  const t = pacingThirds(decelLog());
  eq(t.direction, 'decelerating', 'fixture: decel direction');
  eq(t.firstThird.medianGapMs, 1000, 'fixture: decel first');
  eq(t.middleThird.medianGapMs, 6000, 'fixture: decel middle');
  eq(t.lastThird.medianGapMs, 15000, 'fixture: decel last');
  eq(t.deltaMs, 14000, 'fixture: decel deltaMs');
  eq(t.middleDeltaMs, 5000, 'fixture: decel middleDeltaMs');
  eq(t.lastDeltaMs, 9000, 'fixture: decel lastDeltaMs');
}
{
  const t = pacingThirds(saggyMiddleLog());
  eq(t.direction, 'saggy-middle', 'fixture: saggy direction');
  eq(t.firstThird.medianGapMs, 1000, 'fixture: saggy first');
  eq(t.middleThird.medianGapMs, 30000, 'fixture: saggy middle');
  eq(t.lastThird.medianGapMs, 1000, 'fixture: saggy last');
  // net delta is zero on the symmetric saggy fixture, but middle peaks.
  eq(t.deltaMs, 0, 'fixture: saggy deltaMs');
}

// ---- JSON wiring -----------------------------------------------------------
// Always present, even on empty logs. Every numeric is null and direction is
// 'insufficient' on the empty stub.
{
  const json: any = buildShowSummaryJson(emptyLog(), slots);
  truthy(json.pacingThirds, 'json: pacingThirds present on empty log');
  eq(json.pacingThirds.direction, 'insufficient', 'json: empty direction insufficient');
  eq(json.pacingThirds.count, 0, 'json: empty count 0');
  eq(json.pacingThirds.firstThird.medianGapMs, null, 'json: empty firstThird median null');
  eq(json.pacingThirds.middleThird.medianGapMs, null, 'json: empty middleThird median null');
  eq(json.pacingThirds.lastThird.medianGapMs, null, 'json: empty lastThird median null');
  eq(json.pacingThirds.middleDeltaMs, null, 'json: empty middleDeltaMs null');
  eq(json.pacingThirds.lastDeltaMs, null, 'json: empty lastDeltaMs null');
  eq(json.pacingThirds.deltaMs, null, 'json: empty deltaMs null');
}

// Decelerating fixture: every numeric should match the helper output.
{
  const json: any = buildShowSummaryJson(decelLog(), slots);
  eq(json.pacingThirds.direction, 'decelerating', 'json: decel direction');
  eq(json.pacingThirds.count, 6, 'json: decel count');
  eq(json.pacingThirds.firstThird.medianGapMs, 1000, 'json: decel first median');
  eq(json.pacingThirds.middleThird.medianGapMs, 6000, 'json: decel middle median');
  eq(json.pacingThirds.lastThird.medianGapMs, 15000, 'json: decel last median');
  eq(json.pacingThirds.middleDeltaMs, 5000, 'json: decel middleDeltaMs');
  eq(json.pacingThirds.lastDeltaMs, 9000, 'json: decel lastDeltaMs');
  eq(json.pacingThirds.deltaMs, 14000, 'json: decel deltaMs');
  // schema constant unchanged (additive in v1)
  eq(json.schema, 'mixme-show-summary-v1', 'json: schema constant unchanged');
}

// Saggy-middle fixture: thirds emits the shape, halves emits 'even' — pinning
// the design-point disagreement at the JSON level.
{
  const json: any = buildShowSummaryJson(saggyMiddleLog(), slots);
  eq(json.pacingThirds.direction, 'saggy-middle', 'json: saggy direction');
  eq(json.pacingHalves.direction, 'even', 'json: saggy halves disagree (even)');
}

// ---- Markdown wiring -------------------------------------------------------
// Empty logs collapse to the no-data stub well before the thirds section.
{
  const md = formatShowSummaryText(emptyLog(), slots);
  eq(md.includes('## Pacing thirds'), false, 'md: empty log omits Pacing thirds');
}

// Decelerating fixture: section appears, badge present, footnote present.
{
  const md = formatShowSummaryText(decelLog(), slots);
  truthy(md.includes('## Pacing thirds'), 'md: decel log emits Pacing thirds heading');
  truthy(md.includes('Decelerating'), 'md: decel log emits Decelerating badge');
  truthy(md.includes('first 1.0s'), 'md: decel log emits first-third median');
  truthy(md.includes('middle 6.0s'), 'md: decel log emits middle median');
  truthy(md.includes('last 0:15'), 'md: decel log emits last-third median');
  truthy(md.includes('Δ first→middle +5.00 s'), 'md: decel log emits first→middle delta');
  truthy(md.includes('Δ middle→last +9.00 s'), 'md: decel log emits middle→last delta');
  truthy(md.includes('net Δ +14.00 s'), 'md: decel log emits net Δ');
  truthy(md.includes('Gaps loosened across both transitions'), 'md: decel log emits explainer');
}

// Saggy-middle fixture: emits the peak/saggy footnote.
{
  const md = formatShowSummaryText(saggyMiddleLog(), slots);
  truthy(md.includes('Saggy middle'), 'md: saggy log emits Saggy middle badge');
  truthy(md.includes('Middle third paced slowest'), 'md: saggy log emits high-U footnote');
}

// suppressPacingThirds opt-out cleanly hides the section.
{
  const md = formatShowSummaryText(decelLog(), slots, { suppressPacingThirds: true });
  eq(md.includes('## Pacing thirds'), false, 'md: suppressPacingThirds hides section');
  // The rest of the document still renders — pin one downstream landmark.
  truthy(md.includes('# Show Summary'), 'md: suppressPacingThirds keeps title');
}

// suppressPacingThirds is independent of suppressPacingHalves.
{
  const md = formatShowSummaryText(decelLog(), slots, { suppressPacingHalves: true });
  truthy(md.includes('## Pacing thirds'), 'md: suppressPacingHalves does NOT hide thirds');
}

// ---- HTML wiring -----------------------------------------------------------
// Empty logs collapse to the no-data stub before the thirds panel.
{
  const html = renderShowSummaryHtml(emptyLog(), slots);
  eq(html.includes('class="pacing-thirds"'), false, 'html: empty log omits pacing-thirds panel');
}

// Decelerating fixture: panel appears, badge present, deltas rendered.
{
  const html = renderShowSummaryHtml(decelLog(), slots);
  truthy(html.includes('class="pacing-thirds"'), 'html: decel log emits pacing-thirds panel');
  truthy(html.includes('>Pacing thirds'), 'html: decel log emits panel heading');
  truthy(html.includes('Decelerating'), 'html: decel log emits Decelerating badge');
  truthy(html.includes('pacing-trend-active'), 'html: decel uses active badge class');
  truthy(html.includes('Δ first→middle'), 'html: decel emits first→middle delta cell');
  truthy(html.includes('Δ middle→last'), 'html: decel emits middle→last delta cell');
  truthy(html.includes('Net Δ first→last'), 'html: decel emits net Δ cell');
}

// Saggy-middle fixture: panel emits the U-shape badge with the active class.
{
  const html = renderShowSummaryHtml(saggyMiddleLog(), slots);
  truthy(html.includes('Saggy middle'), 'html: saggy log emits Saggy middle badge');
  truthy(html.includes('pacing-trend-active'), 'html: saggy uses active badge class');
}

// PACING_THIRDS_MIN_GAPS is exposed and stable.
eq(PACING_THIRDS_MIN_GAPS, 6, 'helper: PACING_THIRDS_MIN_GAPS unchanged');

console.log('v1.45 cross-surface wiring checks: OK');
