// Post-show summary modal — a calm, comprehensive view of pacing for the
// performance just played.
//
// The Run Stats card in ShowView gives the operator an at-a-glance dashboard
// during the show (small footprint, four numbers). This modal gives them the
// full picture they want *after* the last cue fires: total wall-clock
// runtime, every cue in order with elapsed time and gap-from-previous,
// markers in chronological context, and a pull-quote on the longest gap so
// the operator knows where the show dragged.
//
// Lives next to the live stats card, not in place of it — operators reach
// for both, in different moments. The modal is read-only and re-renders
// against the immutable Show Log, so it's deterministic given a log: the
// same performance always summarizes the same way.
//
// Why a modal and not a dedicated tab? Two reasons. First, this view is
// situational — operators want it once or twice per show, not as a primary
// surface that competes with Cues / Console / Channels for tab-bar real
// estate. Second, post-show review is often "show this to the band right
// after the set", and a modal you summon-and-dismiss matches that flow
// better than a tab you have to navigate away from.

import { useMemo, useState } from 'react';
import { fmtClock } from '../../core/tempo';
import {
  computeShowStats,
  cueDensityBuckets,
  CUE_DENSITY_DEFAULT_BUCKET_MS,
  cueTimeline,
  densityRunLengths,
  fmtCv,
  fmtGap,
  fmtPacingHalvesDelta,
  fmtPacingTrend,
  formatShowSummaryJson,
  formatShowSummaryText,
  gapPercentiles,
  GAP_PERCENTILES_DEFAULT,
  pacingHalves,
  pacingTrend,
  pacingTrendLeaderboard,
  sectionColor,
  sectionStats,
  SECTION_COLOR_NEUTRAL,
  showSummaryJsonFilename,
  showSummaryMarkdownFilename,
  topLongestGaps,
  topMarkerLabels,
  topShortestGaps,
  TOP_GAPS_DEFAULT_N,
  TOP_MARKERS_DEFAULT_N,
  TOP_SHORTEST_GAPS_DEFAULT_N,
  totalShowDurationMs,
} from '../../core/showStats';
import { openShowSummaryWindow } from '../../core/showSummaryHtml';
import type { Scene, ShowLog } from '../../types/scene';
import { PacingChart } from './PacingChart';

interface ShowSummaryModalProps {
  open: boolean;
  onClose: () => void;
  log: ShowLog;
  /** Library slots, used to resolve scene labels for cue rows. */
  slots: (Scene | null)[];
}

export function ShowSummaryModal({ open, onClose, log, slots }: ShowSummaryModalProps) {
  // Every derived value below is pure-of-log: the math is identical across
  // renders for the same log entries. Memoizing on `log.entries` keeps the
  // big rows array stable while the modal is open and re-rendered by the
  // 100ms ticker that lives in ShowView (the modal isn't ticked itself —
  // the parent component just re-renders sometimes).
  const stats = useMemo(() => computeShowStats(log), [log]);
  const totalDurMs = useMemo(() => totalShowDurationMs(log), [log]);
  const timeline = useMemo(() => cueTimeline(log), [log]);

  // Transient affirmation for the Copy button. Shows "Copied!" for ~1.4s
  // after a successful clipboard write, then reverts. We don't track the
  // failure case explicitly — clipboard write rejections are vanishingly
  // rare in practice (browsers permit them in user-gesture handlers like
  // this button click), and surfacing a red error chip here would be more
  // visual noise than the failure mode warrants.
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  // Transient affirmation for the Download .md button. Same shape as the
  // copy-status state machine: idle → saved (1.4s) → idle, with a `failed`
  // branch for the rare browser that refuses URL.createObjectURL (e.g. some
  // privacy-hardened embedded viewers). The OS download bar usually surfaces
  // the file landing on disk, but the in-modal affirmation closes the loop
  // for the operator who's not looking at the browser chrome.
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'failed'>('idle');

  // Transient affirmation for the Download .json button. Same shape as the
  // markdown save-status state machine — kept independent so a hammer on one
  // button doesn't visually flicker the other (operator might dump both
  // formats in quick succession for a tour archive).
  const [jsonStatus, setJsonStatus] = useState<'idle' | 'saved' | 'failed'>('idle');

  // Transient affirmation for the Print / open-printable-window button.
  // Distinct from the markdown / JSON download status because this path
  // doesn't produce a file-on-disk: it pops a fresh window with the same
  // post-show data styled for paper, where the operator clicks the document's
  // own "Print / Save as PDF" button. We surface "Opened" briefly so the
  // operator knows the click landed even if a multi-monitor setup placed the
  // new window on a different display. The 'failed' branch covers the rare
  // case where the popup is blocked AND Blob-URL creation also fails (the
  // openShowSummaryWindow helper handles the popup-blocked case internally
  // by falling through to a download).
  const [printStatus, setPrintStatus] = useState<'idle' | 'opened' | 'failed'>('idle');

  // Mark each timeline row that corresponds to the longest-gap end so the
  // table can highlight it without a second pass through the log.
  const longestGapEntryId = stats.longestGapEndedAtId;

  // Chronological markers — separate from cue timeline so the operator can
  // glance at "what punctuated the show" without scanning every row.
  const markers = useMemo(
    () => log.entries.filter((e) => e.kind === 'marker').sort((a, b) => a.firedAt - b.firedAt),
    [log]
  );

  // Top pacing dips (v1.23) — the worst inter-cue gaps in descending order.
  // The single longest gap already gets a pull-quote above, but operators
  // frequently care about the *top few* stretches that dragged. Computed
  // pure-of-log; capped at TOP_GAPS_DEFAULT_N so the panel stays compact.
  // We render only when there are at least two rows to show — a single-row
  // top-N list would just duplicate the pull-quote above it.
  const topGaps = useMemo(
    () => topLongestGaps(log, TOP_GAPS_DEFAULT_N),
    [log]
  );

  // Top tight clusters (v1.26) — symmetric counterpart to Top pacing dips:
  // the *tightest* inter-cue gaps, ascending. Two operator asks this answers
  // (verbatim from debriefs): "where was I working hardest?" and "did I
  // accidentally double-press GO?" Sub-second outliers stand out in this
  // list the way long stretches do in the dips panel above. Same row shape
  // as topGaps so the formatter can be shared. Suppression rule mirrors the
  // dips panel: render only when there are at least two rows to show; a
  // single-row top-N would be uninformative on its own.
  const topTightGaps = useMemo(
    () => topShortestGaps(log, TOP_SHORTEST_GAPS_DEFAULT_N),
    [log]
  );

  // Top markers used (v1.25) — symmetric counterpart to Top pacing dips:
  // marker labels in descending count order. Pacing dips frame "what
  // dragged", top markers frame "what mattered enough to flag". Capped at
  // TOP_MARKERS_DEFAULT_N so the panel doesn't bloat into the full marker
  // list (which still appears, in chronological order, further down). Pure-
  // of-log; same numbers feed the markdown / JSON / HTML printout exports.
  // Single-row output is allowed (unlike the pacing-dip suppression for
  // single-row): one recurring label is its own useful signal — "Set break
  // × 4" tells the reader something even on its own.
  const topMarkers = useMemo(
    () => topMarkerLabels(log, TOP_MARKERS_DEFAULT_N),
    [log]
  );

  // Pacing distribution percentiles (v1.27) — observed-percentile
  // decomposition of the inter-cue gap distribution. Surfaces the *shape* of
  // the show's pacing (median, IQR, tail) in five numbers, which the headline
  // grid's avg/longest pair can't tell on its own. Pure-of-log; same numbers
  // feed the markdown / JSON / HTML printout exports so all surfaces stay in
  // sync. Hidden when the show has fewer than two inter-cue gaps (a single
  // observed gap collapses every percentile to that same value, making the
  // panel uninformative).
  const pacingDist = useMemo(() => gapPercentiles(log, GAP_PERCENTILES_DEFAULT), [log]);

  // Cue density over time (v1.30) — bucketed cue counts in fixed wall-clock
  // windows starting at the first cue fire. Where pacingDist captures the
  // *shape* of pacing, this captures its *evolution*: front-loaded vs back-
  // loaded vs even. Pure-of-log; same numbers feed the markdown / JSON / HTML
  // printout exports so all surfaces stay in sync. Default 5-minute buckets
  // (CUE_DENSITY_DEFAULT_BUCKET_MS) — operator-friendly resolution for a
  // typical 60–120 minute show. We don't expose a per-modal bucket-width
  // picker yet (it'd compete for header real-estate); export pipelines that
  // want a different resolution use the JSON/HTML `densityBucketMs` option.
  const cueDensity = useMemo(
    () => cueDensityBuckets(log, CUE_DENSITY_DEFAULT_BUCKET_MS),
    [log]
  );
  /** True when the cue-density panel carries information beyond what the
   *  timeline already shows. We render when there are 2+ buckets OR a single
   *  bucket with 2+ cues — a single 1-cue bucket conveys nothing the timeline
   *  doesn't already. */
  const hasCueDensity =
    cueDensity.peakIndex !== null &&
    (cueDensity.count >= 2 || cueDensity.totalCues >= 2);

  // v1.31 — Run-length decomposition over the bucket series. Surfaces the
  // longest *consecutive non-empty* and longest *consecutive empty* bucket
  // stretch as a second meta row inside the density panel: the single-bucket
  // peak above answers "what was the busiest 5 minutes?", but a 9-cue spike
  // followed by silence reads very differently from 3-cue activity sustained
  // across 8 buckets — and the longest-quiet stretch is a bucket-aligned
  // partner to `longestGapMs` (millisecond-precise) for a "where did the
  // show go quiet?" reading. Memoized on `cueDensity` so the walk only re-
  // runs when the histogram itself changes.
  const densityRuns = useMemo(() => densityRunLengths(cueDensity), [cueDensity]);
  /** Threshold-suppressed: only surface stretches >= 2 buckets. A 1-bucket
   *  run conveys nothing the single-bucket peak above doesn't already, so
   *  the row would just clutter the panel. Mirrors the markdown / HTML
   *  export's >= 2 rule exactly so all four surfaces agree. */
  const showRunActive = densityRuns.longestActiveRun >= 2;
  const showRunQuiet = densityRuns.longestQuietRun >= 2;
  const showRunLine = showRunActive || showRunQuiet;

  // Pacing trend (v1.41) — least-squares linear fit through the inter-cue
  // gap series. Tells the *direction* of the show's pacing — was the show
  // speeding up or slowing down over time? Pure-of-log; same numbers feed the
  // markdown / JSON / HTML printout exports so all four surfaces stay in sync.
  // Hidden when the show has fewer than PACING_TREND_MIN_GAPS gaps (the
  // helper returns direction='insufficient' in that branch — no signal worth
  // reporting). Where pacingDist captures pacing *shape* (median, IQR, p99
  // tail) and cueDensity captures pacing *evolution* (raw bucket counts), the
  // trend captures *direction* as a single signed slope: complementary read.
  const trend = useMemo(() => pacingTrend(log), [log]);
  const hasPacingTrend = trend.direction !== 'insufficient';

  // Section breakdown — group cue fires by their captured category snapshot.
  // We hide the panel entirely when there's only one section (the breakdown
  // would just restate the top stats grid) or zero sections (empty log,
  // already covered by the empty state). The math is pure-of-log.
  const sections = useMemo(() => sectionStats(log), [log]);
  /** True when at least one section is named (i.e. the breakdown adds info
   *  beyond the global stats). A log of exclusively unsectioned cues has
   *  exactly one row labeled "(unsectioned)" — same numbers as the top
   *  grid, no signal to surface. */
  const hasMultipleSections = sections.length >= 2;

  // Pacing trend leaderboard (v1.43) — picks the section whose intra-section
  // pacing is most-accelerating / most-decelerating. Aggregates the per-
  // section trends already on every `sections[]` row. Hidden when no
  // section is eligible for ranking (every section is steady or
  // insufficient — the panel would have nothing to show).
  const trendLeaderboard = useMemo(
    () => pacingTrendLeaderboard(sections),
    [sections]
  );
  const hasTrendLeaderboard =
    trendLeaderboard.eligibleSections > 0 &&
    (trendLeaderboard.mostAccelerating !== null ||
      trendLeaderboard.mostDecelerating !== null);

  // Pacing halves comparison (v1.44) — splits the inter-cue gap series at
  // the midpoint (by gap index, not wall-clock time) and compares the
  // median gap of each half. Captures the same direction question as the
  // v1.41 trend through a step-not-slope lens; the two metrics genuinely
  // disagree on shows with non-linear pacing (a show that sat tight then
  // slowed sharply after a break can read 'steady' on the regression and
  // 'slowed-down' on the halves comparison) — that's the design point.
  // Hidden when the helper returns direction='insufficient' (fewer than
  // PACING_HALVES_MIN_GAPS gaps — no signal worth surfacing).
  const halves = useMemo(() => pacingHalves(log), [log]);
  const hasPacingHalves = halves.direction !== 'insufficient';

  function sceneLabel(slot: number | undefined): string {
    if (slot === undefined || slot < 0) return '—';
    const s = slots[slot];
    if (!s) return `slot ${String(slot).padStart(2, '0')}`;
    return `${String(slot).padStart(2, '0')} — ${s.meta.name || 'unnamed'}`;
  }

  if (!open) return null;

  // Wall-clock pretty-printer: the show log saves epoch ms, but in the
  // summary the operator wants to read times like "9:42:17 PM" (their local
  // clock, the same one on the wall behind FOH). Date.toLocaleTimeString
  // hits exactly that format on every platform we ship to.
  function wallClock(ms: number): string {
    return new Date(ms).toLocaleTimeString();
  }

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-6"
      onClick={onClose}
    >
      <div
        className="bg-[#0c0c0d] border border-[#3a4659] rounded-md w-[820px] max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-4 py-2.5 border-b border-[#1f2734]">
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-bold tracking-[0.2em] uppercase px-2 py-0.5 rounded bg-accent-blue/20 border border-accent-blue/50 text-accent-blue">
              Show Summary
            </span>
            <span className="text-[#e2e6ef] font-bold text-sm tracking-wide">
              {stats.cuesFired === 0
                ? 'No cues fired yet'
                : `${stats.cuesFired} cue${stats.cuesFired === 1 ? '' : 's'} fired`}
              {markers.length > 0 && (
                <span className="text-[#8993a6] font-normal ml-2">
                  · {markers.length} marker{markers.length === 1 ? '' : 's'}
                </span>
              )}
            </span>
          </div>
          <button
            onClick={onClose}
            className="text-[#8993a6] hover:text-white text-lg leading-none px-2"
            type="button"
            aria-label="Close show summary"
          >
            ×
          </button>
        </header>

        {/* Empty-state — no point rendering tables and stats blocks for a
            log with nothing in it. We point the operator at where data
            comes from rather than just showing zeros. */}
        {log.entries.length === 0 ? (
          <div className="flex-1 flex items-center justify-center px-6 py-10 text-center">
            <div className="max-w-sm">
              <div className="text-3xl font-bold text-console-200 mb-2">No data yet</div>
              <div className="text-sm text-console-400">
                The Show Summary populates as cues fire and markers are dropped.
                Press <span className="font-mono text-console-200">GO</span> to start
                the run, then come back here for the post-show breakdown.
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* ---------- Top stats grid ----------------------------------- */}
            <div className="grid grid-cols-4 gap-4 px-4 py-3 text-[12px] border-b border-[#1f2734]">
              <SummaryStat
                label="Total runtime"
                value={totalDurMs === null ? '—' : fmtClock(totalDurMs).replace(/\.\d$/, '')}
                title="Wall-clock duration from the first cue fire to the most recent."
              />
              <SummaryStat
                label="Cues fired"
                value={String(stats.cuesFired)}
                title="Count of cue fires recorded in the show log."
              />
              <SummaryStat
                label="Markers"
                value={String(stats.markersDropped)}
                title="Manual operator markers dropped during the show."
              />
              <SummaryStat
                label="Avg gap"
                value={fmtGap(stats.avgGapMs)}
                title="Mean wall-clock interval between consecutive cue fires."
              />
              <SummaryStat
                label="Longest gap"
                value={fmtGap(stats.longestGapMs)}
                title="Longest wall-clock interval between two consecutive cue fires."
              />
              <SummaryStat
                label="First fire"
                value={stats.firstFireAt === null ? '—' : wallClock(stats.firstFireAt)}
                title="Wall-clock time the first cue of the show fired."
              />
              <SummaryStat
                label="Last fire"
                value={stats.lastFireAt === null ? '—' : wallClock(stats.lastFireAt)}
                title="Wall-clock time the most recent cue fired."
              />
              <SummaryStat
                label="Pace"
                value={
                  totalDurMs === null || stats.cuesFired === 0
                    ? '—'
                    : `${(stats.cuesFired / Math.max(1, totalDurMs / 60_000)).toFixed(1)} /min`
                }
                title="Cue fires per wall-clock minute, averaged over total runtime."
              />
            </div>

            {/* ---------- Pacing chart -----------------------------------
                Inline SVG bar chart of inter-cue gaps. The chart hides
                itself for runs with fewer than two cue fires (no gaps to
                plot), so we render unconditionally and let the component
                bail. Lives directly under the stats grid because the
                chart visualizes those same numbers — operators read the
                "longest gap" stat above and immediately see the bar that
                produced it (highlighted amber) below. */}
            <PacingChart log={log} />

            {/* ---------- Pull quote: longest gap context ------------------
                Surfaces the same data as the Run Stats tooltip but in a
                spotlight format that's easy to scan in a debrief. We hide
                the section entirely when the show didn't have at least
                two cue fires (no gap math is possible). */}
            {stats.longestGapMs !== null && longestGapEntryId && (() => {
              const entry = log.entries.find((e) => e.id === longestGapEntryId);
              if (!entry) return null;
              return (
                <div className="px-4 py-3 border-b border-[#1f2734] bg-amber-900/10">
                  <div className="text-[10px] uppercase tracking-[0.3em] text-accent-amber mb-1">
                    Longest gap
                  </div>
                  <div className="text-[13px] text-console-200">
                    <span className="font-mono font-bold text-accent-amber">
                      {fmtGap(stats.longestGapMs)}
                    </span>{' '}
                    of stage time before
                    {entry.cueNumber ? (
                      <>
                        {' '}cue{' '}
                        <span className="font-mono font-bold text-console-100">
                          {entry.cueNumber}
                        </span>
                        {' '}—{' '}
                      </>
                    ) : (
                      ' '
                    )}
                    <span className="text-console-100">{entry.label}</span>
                    {entry.sceneSlot !== undefined && entry.sceneSlot >= 0 && (
                      <span className="font-mono text-console-500 ml-2">
                        ({sceneLabel(entry.sceneSlot)})
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-console-500 italic mt-0.5">
                    Useful debrief signal: a long gap usually means a tech
                    issue, applause break, or improvised section. Cross-check
                    against operator markers below to confirm.
                  </div>
                </div>
              );
            })()}

            {/* ---------- Top pacing dips (v1.23) ---------------------------
                The single longest gap is already called out in the amber
                pull-quote above. This panel surfaces the *next few* worst
                gaps too — operators frequently want to see "what were the
                three or four longest stretches" rather than just the worst
                one, since pacing dips often cluster (e.g., the second set
                ran slow across multiple song transitions, not just one).
                The first row always matches the pull-quote above; rows 2..N
                are the second / third / fourth / fifth-longest gaps, with
                the cue that closed each one and a section pill if tagged.

                Hidden when there are fewer than two rows — a single-row
                list would just duplicate the pull-quote and add visual
                noise. The cap (TOP_GAPS_DEFAULT_N) lives in showStats.ts
                so the export surfaces (markdown / JSON) and the modal
                stay in sync without an integer drift between them. */}
            {topGaps.length >= 2 && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-amber mb-2 flex items-center gap-2">
                  <span>Top pacing dips</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {topGaps.length} longest gap{topGaps.length === 1 ? '' : 's'}
                  </span>
                </div>
                <ol className="space-y-1 text-[12px] font-mono">
                  {topGaps.map((row) => (
                    <li
                      key={row.entryId}
                      className="text-console-200"
                      title={
                        row.rank === 1
                          ? 'Longest gap of the show'
                          : `#${row.rank} longest gap`
                      }
                    >
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[#5a6577] tabular-nums w-4 shrink-0">
                          {row.rank}.
                        </span>
                        <span
                          className={
                            'tabular-nums w-16 shrink-0 text-right ' +
                            (row.rank === 1
                              ? 'text-accent-amber font-bold'
                              : 'text-console-200 font-bold')
                          }
                        >
                          {fmtGap(row.gapMs)}
                        </span>
                        <span className="text-console-500 shrink-0">before</span>
                        <span className="text-console-100 tabular-nums shrink-0">
                          {row.cueNumber ?? '—'}
                        </span>
                        {row.cueCategory && (
                          <span
                            className="inline-flex items-center gap-1 px-1 py-0 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 align-middle shrink-0"
                            title={`Section: ${row.cueCategory}`}
                          >
                            <span
                              className="inline-block w-1.5 h-1.5 rounded-sm shrink-0"
                              style={{
                                backgroundColor: sectionColor(row.cueCategory),
                                outline:
                                  sectionColor(row.cueCategory) === SECTION_COLOR_NEUTRAL
                                    ? '1px solid #4a5566'
                                    : 'none',
                              }}
                              aria-hidden="true"
                            />
                            {row.cueCategory}
                          </span>
                        )}
                        <span className="text-console-200 truncate flex-1 min-w-0">
                          {row.label}
                        </span>
                        <span className="text-console-500 text-[11px] tabular-nums shrink-0 truncate max-w-[160px]">
                          {sceneLabel(row.sceneSlot)}
                        </span>
                      </div>
                      {/* v1.24 — operator markers that landed strictly inside
                          this gap. Surfaced as a sub-list nested under the
                          parent row so the operator can scan "this 1:25 stretch
                          had a 'Set break' marker dropped at 0:32 inside it"
                          without leaving the panel. The annotation is the
                          difference between an explained dip and an
                          unexplained one. Indented to line up under the gap
                          duration column above so the visual nesting reads as
                          "this marker belongs to the row above". */}
                      {row.markers.length > 0 && (
                        <ul className="mt-0.5 mb-0.5 space-y-px">
                          {row.markers.map((m) => (
                            <li
                              key={m.id}
                              className="flex items-baseline gap-2 text-[11px] text-console-500 pl-[5.5rem]"
                              title={
                                m.note
                                  ? `${m.label} — ${m.note}`
                                  : m.label
                              }
                            >
                              <span className="text-[#5a6577] shrink-0">↳</span>
                              <span className="text-accent-blue text-[9px] uppercase tracking-widest shrink-0">
                                MARKER
                              </span>
                              <span className="text-console-300 tabular-nums w-16 shrink-0">
                                {m.showElapsed >= 0
                                  ? fmtClock(m.showElapsed).replace(/\.\d$/, '')
                                  : '—'}
                              </span>
                              <span className="text-console-300 truncate flex-1 min-w-0">
                                {m.label}
                              </span>
                              {m.note && (
                                <span className="text-console-600 italic truncate max-w-[200px]">
                                  — {m.note}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Top inter-cue stretches in descending order of duration.
                  Operator markers dropped inside a gap are nested beneath that
                  row (when present), so an explained dip — "Set break", "Crowd
                  cheer", "FOH gain ride" — reads alongside its duration.
                </div>
              </div>
            )}

            {/* ---------- Top tight clusters (v1.26) ---------------------
                Symmetric counterpart to "Top pacing dips" above — the
                *tightest* inter-cue gaps in ascending order. Two operator
                debriefs feed this:
                  1. "Where was I working hardest?" — sub-second cue
                     stacks are the moments the operator was on a knife-
                     edge (rapid scene changes during a song bridge,
                     choreography-driven mute flips). The list lets them
                     review prep notes for those moments specifically.
                  2. "Did I accidentally double-press GO?" — a 0.3s gap
                     where the cue sheet calls for 5s is exactly the
                     symptom of a double-fire that nobody caught live.
                     This list makes that outlier visually obvious in
                     the morning-after debrief.

                Suppression rule mirrors the pacing-dip panel: render only
                when there are at least two rows. The cap
                (TOP_SHORTEST_GAPS_DEFAULT_N) lives in showStats.ts so the
                modal, markdown, JSON, and HTML printout all share one
                integer of truth — the panel reads at the same height in
                every surface. */}
            {topTightGaps.length >= 2 && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Top tight clusters</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {topTightGaps.length} tightest gap{topTightGaps.length === 1 ? '' : 's'}
                  </span>
                </div>
                <ol className="space-y-1 text-[12px] font-mono">
                  {topTightGaps.map((row) => (
                    <li
                      key={row.entryId}
                      className="text-console-200"
                      title={
                        row.rank === 1
                          ? 'Tightest gap of the show'
                          : `#${row.rank} tightest gap`
                      }
                    >
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[#5a6577] tabular-nums w-4 shrink-0">
                          {row.rank}.
                        </span>
                        <span
                          className={
                            'tabular-nums w-16 shrink-0 text-right ' +
                            (row.rank === 1
                              ? 'text-accent-blue font-bold'
                              : 'text-console-200 font-bold')
                          }
                        >
                          {fmtGap(row.gapMs)}
                        </span>
                        <span className="text-console-500 shrink-0">before</span>
                        <span className="text-console-100 tabular-nums shrink-0">
                          {row.cueNumber ?? '—'}
                        </span>
                        {row.cueCategory && (
                          <span
                            className="inline-flex items-center gap-1 px-1 py-0 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 align-middle shrink-0"
                            title={`Section: ${row.cueCategory}`}
                          >
                            <span
                              className="inline-block w-1.5 h-1.5 rounded-sm shrink-0"
                              style={{
                                backgroundColor: sectionColor(row.cueCategory),
                                outline:
                                  sectionColor(row.cueCategory) === SECTION_COLOR_NEUTRAL
                                    ? '1px solid #4a5566'
                                    : 'none',
                              }}
                              aria-hidden="true"
                            />
                            {row.cueCategory}
                          </span>
                        )}
                        <span className="text-console-200 truncate flex-1 min-w-0">
                          {row.label}
                        </span>
                        <span className="text-console-500 text-[11px] tabular-nums shrink-0 truncate max-w-[160px]">
                          {sceneLabel(row.sceneSlot)}
                        </span>
                      </div>
                      {/* Markers nested beneath a tight cluster row are rare
                          — a sub-second gap rarely contains a marker drop —
                          but the data layer carries them anyway for shape
                          parity with topLongestGaps. We render them with the
                          same nested-list style so a tight stretch with an
                          unexpectedly-dropped marker reads like a clue
                          ("0.4s before cue 5.3 with a 'Marker?' drop inside
                          — was that an accidental double-fire AND an
                          accidental marker in the same heartbeat?"). */}
                      {row.markers.length > 0 && (
                        <ul className="mt-0.5 mb-0.5 space-y-px">
                          {row.markers.map((m) => (
                            <li
                              key={m.id}
                              className="flex items-baseline gap-2 text-[11px] text-console-500 pl-[5.5rem]"
                              title={
                                m.note
                                  ? `${m.label} — ${m.note}`
                                  : m.label
                              }
                            >
                              <span className="text-[#5a6577] shrink-0">↳</span>
                              <span className="text-accent-blue text-[9px] uppercase tracking-widest shrink-0">
                                MARKER
                              </span>
                              <span className="text-console-300 tabular-nums w-16 shrink-0">
                                {m.showElapsed >= 0
                                  ? fmtClock(m.showElapsed).replace(/\.\d$/, '')
                                  : '—'}
                              </span>
                              <span className="text-console-300 truncate flex-1 min-w-0">
                                {m.label}
                              </span>
                              {m.note && (
                                <span className="text-console-600 italic truncate max-w-[200px]">
                                  — {m.note}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Tightest inter-cue stretches in ascending order. A near-zero
                  outlier here often means an accidental double-press of GO —
                  worth cross-checking against the cue sheet. Otherwise these
                  are the show's hardest-working moments.
                </div>
              </div>
            )}

            {/* ---------- Top markers used (v1.25) -----------------------
                Symmetric to "Top pacing dips" above — the operator's most-
                used marker labels in descending count order. The pairing
                matters in a debrief: pacing dips frame "what dragged",
                top markers frame "what mattered enough to flag". Reading
                them adjacent to each other tells a fuller story than either
                alone. Hidden when no markers were dropped (or every drop
                had a blank label) — the underlying helper filters trimmed-
                blank labels so a stray Enter on the marker compose box
                doesn't poison the panel.

                Single-row output IS rendered (unlike the pacing-dip
                suppression for single rows): one recurring label is itself
                useful signal — "Set break × 4" reads as a meaningful pulse
                even on its own. */}
            {topMarkers.length > 0 && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Top markers used</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {topMarkers.length} label{topMarkers.length === 1 ? '' : 's'}
                  </span>
                </div>
                <ol className="space-y-1 text-[12px] font-mono">
                  {topMarkers.map((row) => (
                    <li
                      key={row.label}
                      className="text-console-200"
                      title={
                        row.rank === 1
                          ? 'Most-used marker label of the show'
                          : `#${row.rank} most-used label`
                      }
                    >
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[#5a6577] tabular-nums w-4 shrink-0">
                          {row.rank}.
                        </span>
                        <span
                          className={
                            'tabular-nums w-12 shrink-0 text-right ' +
                            (row.rank === 1
                              ? 'text-accent-amber font-bold'
                              : 'text-console-200 font-bold')
                          }
                        >
                          {row.count}×
                        </span>
                        <span className="text-accent-blue text-[9px] uppercase tracking-widest shrink-0">
                          MARKER
                        </span>
                        <span className="text-console-100 truncate flex-1 min-w-0">
                          {row.label}
                        </span>
                        <span className="text-console-500 text-[11px] tabular-nums shrink-0">
                          last{' '}
                          {row.lastShowElapsed >= 0
                            ? fmtClock(row.lastShowElapsed).replace(/\.\d$/, '')
                            : wallClock(row.lastFiredAt)}
                        </span>
                      </div>
                      {row.lastNote && (
                        <div
                          className="text-[11px] text-console-500 italic pl-[5.25rem] truncate"
                          title={row.lastNote}
                        >
                          — {row.lastNote}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Most-frequent operator markers in descending order. The
                  "last" column points to the most recent drop's show-clock
                  elapsed (or wall time when no clock context existed). A
                  label that fired six times early but never returned reads
                  differently than one that recurred all the way through.
                </div>
              </div>
            )}

            {/* ---------- Pacing distribution (v1.27) -------------------
                Observed-percentile decomposition of the inter-cue gap
                distribution. The headline grid above already gives the
                operator the *outliers* (avg + longest); this panel gives
                the *shape* — how concentrated the pacing was around the
                median (p25 → p50 → p75) and how heavy the tail of slow
                stretches ran (p90, p99). Two shows can have the same avg
                and longest gap and still feel completely different to
                operate; the percentile fingerprint catches that.

                Hidden when fewer than two inter-cue gaps exist — every
                percentile collapses to the same observed gap, so the
                panel would just be five copies of one number. Numbers
                are picked nearest-rank (lower-middle convention) so each
                cell points to a real moment in the run rather than an
                interpolated synthetic value. */}
            {pacingDist.count >= 2 && pacingDist.rows.length > 0 && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Pacing distribution</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {pacingDist.count} gap{pacingDist.count === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 text-[12px] font-mono">
                  {pacingDist.rows.map((r) => (
                    <div
                      key={r.p}
                      className="flex flex-col items-start"
                      title={`${Number.isInteger(r.p) ? `p${r.p}` : `p${r.p}`} of ${r.count} inter-cue gap${r.count === 1 ? '' : 's'}`}
                    >
                      <span className="text-[9px] uppercase tracking-widest text-console-500">
                        p{Number.isInteger(r.p) ? r.p : r.p.toFixed(1)}
                      </span>
                      <span className="text-console-100 tabular-nums font-bold">
                        {fmtGap(r.gapMs)}
                      </span>
                    </div>
                  ))}
                  {pacingDist.iqrMs !== null && (
                    <div
                      className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                      title="Inter-quartile range — p75 minus p25. A small IQR means most gaps clustered near the median; a large IQR means the show's pacing was variable."
                    >
                      <span className="text-[9px] uppercase tracking-widest text-console-500">
                        IQR
                      </span>
                      <span className="text-console-300 tabular-nums">
                        {fmtGap(pacingDist.iqrMs)}
                      </span>
                    </div>
                  )}
                </div>
                {/* v1.32 — Pacing variability triple (mean / std-dev / CV).
                    Std-dev is sensitive to every observed gap (vs. the IQR's
                    middle-half window); CV is dimensionless so an operator
                    can cross-compare a tightly-paced 8s show vs. a slow 60s
                    show without normalizing tempo by hand. Rendered as a
                    sub-row beneath the percentile cells, divided by a thin
                    dashed top-border so the visual hierarchy reads
                    "percentiles → IQR → variability triple". Suppressed
                    when std-dev is null (degenerate <2-gap case where the
                    percentile row would already be missing). */}
                {pacingDist.stdDevMs !== null && (
                  <div className="flex flex-wrap gap-3 text-[12px] font-mono mt-2 pt-2 border-t border-dashed border-[#1f2734]">
                    <div
                      className="flex flex-col items-start"
                      title="Population standard deviation of inter-cue gaps. Sensitive to every observed gap, not just the percentile picks."
                    >
                      <span className="text-[9px] uppercase tracking-widest text-console-500">
                        Std dev
                      </span>
                      <span className="text-console-100 tabular-nums font-bold">
                        {fmtGap(pacingDist.stdDevMs)}
                      </span>
                    </div>
                    {pacingDist.coefficientOfVariation !== null && (
                      <div
                        className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                        title="Coefficient of variation = std-dev ÷ mean. Dimensionless. 0.2–0.4 = tight, 0.5–1.0 = typical, >1.0 = wildly variable."
                      >
                        <span className="text-[9px] uppercase tracking-widest text-console-500">
                          CV
                        </span>
                        <span className="text-console-300 tabular-nums">
                          {fmtCv(pacingDist.coefficientOfVariation)}
                        </span>
                      </div>
                    )}
                    {/* v1.38 — MAD (Median Absolute Deviation). Most-robust
                        dispersion measure on the panel (50% breakdown
                        point). Pairs with std-dev (sensitive) and CV
                        (sensitive, dimensionless) and the IQR cell up in
                        the percentile row (moderately robust). Sits at
                        the right edge of the variability sub-row so the
                        operator scans Std dev → CV → MAD in increasing
                        outlier-robustness order. */}
                    {pacingDist.madMs !== null && (
                      <div
                        className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                        title="Median Absolute Deviation — median(|gap − median|). The most outlier-robust dispersion measure on the panel (50% breakdown). Reads as 'what does a typical gap deviation look like?' even on shows where one or two long gaps blow out the std-dev."
                      >
                        <span className="text-[9px] uppercase tracking-widest text-console-500">
                          MAD
                        </span>
                        <span className="text-console-300 tabular-nums">
                          {fmtGap(pacingDist.madMs)}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Observed-percentile fingerprint of inter-cue gaps. p50 is
                  the median; p25 → p75 spans the middle half (the IQR). A
                  small spread means tightly-rehearsed pacing; a fat p90 / p99
                  means the show had occasional long stretches that the
                  average alone doesn't surface. Std-dev / CV give the
                  pure-statistics counterpoint — std-dev is sensitive to
                  every observed gap; CV (std-dev ÷ mean) is dimensionless
                  for cross-show comparisons. MAD (median |gap − median|)
                  is the panel's most-robust dispersion read — half the
                  gaps would have to be outliers before it shifted, so it
                  surfaces "what's a typical gap deviation?" even when one
                  or two long gaps inflate std-dev.
                </div>
              </div>
            )}

            {/* ---------- Cue density over time (v1.30) -------------------
                Where the pacing distribution above captures the *shape* of
                pacing (median, IQR, tail), the density chart captures its
                *evolution*: cue activity bucketed into fixed wall-clock
                windows starting at the first cue fire. Each bar = one
                bucket, height = cues fired in that window. The amber-stroked
                bar is the peak; empty buckets are preserved (a quiet stretch
                between busy ones is itself a story).

                Hidden when the show has only a single bucket *and* a single
                cue — that's no information beyond the timeline below. */}
            {hasCueDensity && cueDensity.peakIndex !== null && (() => {
              const peak = cueDensity.buckets[cueDensity.peakIndex];
              const bucketMins = cueDensity.bucketMs / 60_000;
              const bucketLabel = Number.isInteger(bucketMins)
                ? `${bucketMins}-min`
                : `${bucketMins.toFixed(1)}-min`;
              const meanStr =
                cueDensity.meanCuesPerBucket === null
                  ? '—'
                  : cueDensity.meanCuesPerBucket.toFixed(2);
              // Compute the y-axis denominator once — peak count drives bar
              // height. Floor at 1 protects against an all-empty series
              // (already filtered by `hasCueDensity` but defended twice).
              let peakCount = 0;
              for (const b of cueDensity.buckets) {
                if (b.cuesFired > peakCount) peakCount = b.cuesFired;
              }
              const denom = Math.max(1, peakCount);
              return (
                <div className="border-b border-[#1f2734] px-4 py-3">
                  <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                    <span>Cue density over time</span>
                    <span className="text-console-500 normal-case tracking-normal text-[11px]">
                      {bucketLabel} buckets · peak {peak.cuesFired} in bucket{' '}
                      {peak.index}
                    </span>
                  </div>
                  {/* Inline bar chart — same visual language as PacingChart
                      so the eye reads them as a matched pair. We render with
                      flex rather than SVG (PacingChart's choice) because the
                      density bar count is small and a flex row wraps cleanly
                      on a narrow viewport. Each bar is keyed by bucket index
                      so React reconciles correctly across renders. */}
                  <div
                    className="flex items-end gap-[2px] h-16 mb-1"
                    style={{ minHeight: '4rem' }}
                  >
                    {cueDensity.buckets.map((b, i) => {
                      const isPeak = i === cueDensity.peakIndex;
                      const heightPct =
                        b.cuesFired === 0
                          ? 4 // empty bars are 4% tall — visible baseline tick
                          : Math.max(6, (b.cuesFired / denom) * 100);
                      const fill = b.cuesFired === 0 ? '#3a4659' : '#5b8def';
                      return (
                        <div
                          key={b.index}
                          className="flex-1 rounded-t-sm relative"
                          style={{
                            height: `${heightPct}%`,
                            backgroundColor: fill,
                            outline: isPeak ? '1.5px solid #f59e0b' : 'none',
                            outlineOffset: '-1px',
                          }}
                          title={`bucket ${b.index} — ${b.cuesFired} cue${b.cuesFired === 1 ? '' : 's'} (${wallClock(b.startFiredAt)} – ${wallClock(b.endFiredAt)})`}
                        />
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] font-mono text-console-300 mt-1">
                    <span>{cueDensity.totalCues} cues</span>
                    <span className="text-[#5a6577]">·</span>
                    <span>
                      {cueDensity.count} bucket{cueDensity.count === 1 ? '' : 's'}
                    </span>
                    <span className="text-[#5a6577]">·</span>
                    <span>mean {meanStr}/bucket</span>
                    <span className="text-[#5a6577]">·</span>
                    <span>
                      peak bucket {peak.index} ({wallClock(peak.startFiredAt)} –{' '}
                      {wallClock(peak.endFiredAt)})
                    </span>
                  </div>
                  {/* v1.31 — Run-length decomposition row. Surfaces the
                      longest sustained non-empty stretch and the longest
                      sustained dead-air stretch when either spans >= 2
                      buckets. Mirrors the markdown / HTML export's
                      threshold rule exactly so the four surfaces never
                      disagree. The row degrades gracefully to a single
                      span when only one polarity qualifies, and is
                      suppressed entirely when neither does. */}
                  {showRunLine && (
                    <div
                      className="flex flex-wrap gap-2 text-[11px] font-mono text-console-300 mt-1"
                      title="Longest sustained non-empty / dead-air bucket stretches. Bucket-aligned counterpart to the single-bucket peak above."
                    >
                      {showRunActive && (
                        <span>
                          longest active stretch{' '}
                          <span className="text-[#e2e6ef]">
                            {densityRuns.longestActiveRun} bucket
                            {densityRuns.longestActiveRun === 1 ? '' : 's'}
                          </span>{' '}
                          ({densityRuns.longestActiveRunCues} cue
                          {densityRuns.longestActiveRunCues === 1 ? '' : 's'})
                        </span>
                      )}
                      {showRunActive && showRunQuiet && (
                        <span className="text-[#5a6577]">·</span>
                      )}
                      {showRunQuiet && (
                        <span>
                          longest dead-air{' '}
                          <span className="text-[#e2e6ef]">
                            {densityRuns.longestQuietRun} bucket
                            {densityRuns.longestQuietRun === 1 ? '' : 's'}
                          </span>
                        </span>
                      )}
                    </div>
                  )}
                  <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                    Cue activity bucketed into fixed wall-clock windows starting
                    at the first cue fire. Tells the show's pacing *evolution* —
                    front-loaded vs back-loaded vs even — that the percentile
                    fingerprint above can't on its own. The amber-bordered bar
                    is the peak; empty buckets are preserved so a quiet stretch
                    between busy ones reads as a story, not a missing data
                    point.
                  </div>
                </div>
              );
            })()}

            {/* ---------- Pacing trend (v1.41) ---------------------------
                Linear-regression slope through the inter-cue gap series —
                tells the *direction* of pacing (speeding up vs slowing
                down). Complementary to the percentile fingerprint above
                (pacing *shape*) and the cue-density panel (pacing
                *evolution* as raw counts). The badge surfaces the
                direction first; slope and r² follow as supporting
                numbers. Hidden when fewer than PACING_TREND_MIN_GAPS
                gaps — the helper returns direction='insufficient' in
                that branch and has no signal worth surfacing. */}
            {hasPacingTrend && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Pacing trend</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {trend.count} gap{trend.count === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 text-[12px] font-mono">
                  <div
                    className="flex flex-col items-start"
                    title="Direction of the show's pacing — Accelerating = cues fired closer together as the show progressed (gaps shrinking); Decelerating = cues fired farther apart (gaps growing); Steady = no clear trend or noisy fit."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      Direction
                    </span>
                    <span
                      className={
                        'inline-block px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase ' +
                        (trend.direction === 'steady'
                          ? 'bg-console-700 text-console-300 border border-console-600'
                          : 'bg-amber-900/40 text-amber-300 border border-amber-700')
                      }
                    >
                      {trend.direction === 'accelerating'
                        ? 'Accelerating'
                        : trend.direction === 'decelerating'
                        ? 'Decelerating'
                        : 'Steady'}
                    </span>
                  </div>
                  <div
                    className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                    title="Least-squares slope of the inter-cue gap series, in ms per cue-index advance. Positive = gaps growing (decelerating); negative = gaps shrinking (accelerating)."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      Slope
                    </span>
                    <span className="text-console-100 tabular-nums font-bold">
                      {fmtPacingTrend(trend.slopeMsPerCue)}
                    </span>
                  </div>
                  <div
                    className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                    title="Coefficient of determination — r² in [0, 1]. Measures how much of the gap-series variance the line explains. r² < 0.20 (default threshold) collapses the direction badge into 'Steady' even when the slope is large, since a noisy fit is more likely measuring randomness than a real trend."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      r²
                    </span>
                    <span className="text-console-300 tabular-nums">
                      {trend.rSquared === null ? '—' : trend.rSquared.toFixed(2)}
                    </span>
                  </div>
                </div>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  {trend.direction === 'accelerating'
                    ? 'Cues fired closer together as the show went on (gaps shrinking).'
                    : trend.direction === 'decelerating'
                    ? 'Cues fired farther apart as the show went on (gaps growing).'
                    : 'No clear directional trend in cue pacing across the show.'}{' '}
                  Pairs with the percentile fingerprint above (pacing
                  *shape*) and the cue-density panel (pacing *evolution*) —
                  the trend isolates pacing *direction* as a single signed
                  slope.
                </div>
              </div>
            )}

            {/* ---------- Pacing trend leaderboard (v1.43) -----------------
                Picks the most-accelerating and most-decelerating sections
                from the per-section trends. Where the global v1.41 panel
                above asks "did the show speed up or slow down?", this
                tells the operator *which section* drove the show's
                directional shift most strongly. Hidden when no section is
                eligible for ranking (every section steady or insufficient
                — the panel would have nothing to show). */}
            {hasTrendLeaderboard && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Pacing trend leaderboard</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {trendLeaderboard.eligibleSections} eligible section
                    {trendLeaderboard.eligibleSections === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {(['mostAccelerating', 'mostDecelerating'] as const).map(
                    (key) => {
                      const row = trendLeaderboard[key];
                      const label =
                        key === 'mostAccelerating'
                          ? 'Most accelerating'
                          : 'Most decelerating';
                      if (row === null) {
                        return (
                          <div
                            key={key}
                            className="flex items-center gap-3 text-[11px] font-mono"
                          >
                            <span className="text-[9px] uppercase tracking-widest text-console-500 w-32">
                              {label}
                            </span>
                            <span className="text-console-600">—</span>
                          </div>
                        );
                      }
                      return (
                        <div
                          key={key}
                          className="flex items-center gap-3 text-[11px] font-mono"
                        >
                          <span className="text-[9px] uppercase tracking-widest text-console-500 w-32">
                            {label}
                          </span>
                          <span className="text-console-100 font-bold">
                            {row.sectionName}
                          </span>
                          <span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider uppercase bg-amber-900/40 text-amber-300 border border-amber-700">
                            {row.direction === 'accelerating'
                              ? 'Accelerating'
                              : 'Decelerating'}
                          </span>
                          <span className="text-console-300 tabular-nums">
                            {fmtPacingTrend(row.slopeMsPerCue)}
                          </span>
                          <span className="text-console-500 tabular-nums">
                            r²{' '}
                            {row.rSquared === null
                              ? '—'
                              : row.rSquared.toFixed(2)}
                          </span>
                          <span className="text-console-600 tabular-nums">
                            · {row.count} gap{row.count === 1 ? '' : 's'}
                          </span>
                        </div>
                      );
                    }
                  )}
                </div>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Picks the section whose intra-section gaps shrank fastest
                  (most accelerating) or grew fastest (most decelerating).
                  Steady and insufficient sections are excluded; tie-break
                  is first-fire order.
                </div>
              </div>
            )}

            {/* ---------- Pacing halves (v1.44) -----------------------------
                Splits the inter-cue gap series at the midpoint (by gap
                index) and compares the median gap of each half. Captures
                the same direction question as the v1.41 trend through a
                step-not-slope lens — the two metrics genuinely disagree on
                shows with non-linear pacing (a show that sat tight then
                slowed sharply after a break can read 'steady' on the
                regression and 'slowed-down' on the halves comparison),
                which is the design point. Hidden when fewer than
                PACING_HALVES_MIN_GAPS gaps — the helper returns
                direction='insufficient' in that branch and there's no
                signal worth surfacing. */}
            {hasPacingHalves && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>Pacing halves</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {halves.count} gap{halves.count === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 text-[12px] font-mono">
                  <div
                    className="flex flex-col items-start"
                    title="Direction of the half-vs-half pacing comparison — Sped up = the second half's typical (median) gap was smaller than the first half's; Slowed down = the second half's typical gap was larger; Even = the two halves were paced indistinguishably (median delta below tolerance)."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      Direction
                    </span>
                    <span
                      className={
                        'inline-block px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase ' +
                        (halves.direction === 'even'
                          ? 'bg-console-700 text-console-300 border border-console-600'
                          : 'bg-amber-900/40 text-amber-300 border border-amber-700')
                      }
                    >
                      {halves.direction === 'sped-up'
                        ? 'Sped up'
                        : halves.direction === 'slowed-down'
                        ? 'Slowed down'
                        : 'Even'}
                    </span>
                  </div>
                  <div
                    className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                    title="Median inter-cue gap across the first half of the show (gap index 0 .. ceil(N/2)-1, where N is total gaps). The lower-middle median (sorted-index floor((n-1)/2)) — same picker convention as the rest of the pacing-summary medians."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      First half ({halves.firstHalf.count} gap
                      {halves.firstHalf.count === 1 ? '' : 's'})
                    </span>
                    <span className="text-console-100 tabular-nums font-bold">
                      {halves.firstHalf.medianGapMs === null
                        ? '—'
                        : fmtGap(halves.firstHalf.medianGapMs)}
                    </span>
                  </div>
                  <div
                    className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                    title="Median inter-cue gap across the second half of the show (gap index ceil(N/2) .. N-1)."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      Second half ({halves.secondHalf.count} gap
                      {halves.secondHalf.count === 1 ? '' : 's'})
                    </span>
                    <span className="text-console-100 tabular-nums font-bold">
                      {halves.secondHalf.medianGapMs === null
                        ? '—'
                        : fmtGap(halves.secondHalf.medianGapMs)}
                    </span>
                  </div>
                  <div
                    className="flex flex-col items-start ml-2 pl-3 border-l border-[#1f2734]"
                    title="Second-half median minus first-half median, in ms. Negative = sped up; positive = slowed down. |delta| below the tolerance band (default 500ms) collapses the direction badge into 'Even' even when the medians technically differ — a half-second of drift sits in the noise floor of operator-perceived pacing change."
                  >
                    <span className="text-[9px] uppercase tracking-widest text-console-500">
                      Δ median
                    </span>
                    <span className="text-console-300 tabular-nums">
                      {fmtPacingHalvesDelta(halves.deltaMs)}
                    </span>
                  </div>
                </div>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  {halves.direction === 'sped-up'
                    ? 'Cues fired closer together in the second half (median gap shrunk).'
                    : halves.direction === 'slowed-down'
                    ? 'Cues fired farther apart in the second half (median gap grew).'
                    : 'Halves were paced indistinguishably (median delta below tolerance).'}{' '}
                  Splits the gap series at the midpoint by gap index (not
                  wall-clock time), compares medians. Same direction
                  question as the trend panel above, answered through a
                  step lens rather than a regression slope — the two metrics
                  intentionally disagree on shows with non-linear pacing.
                </div>
              </div>
            )}

            {/* ---------- Section breakdown ------------------------------
                Per-category aggregate of the cues that fired tonight.
                Snapshotted at fire time on each show-log entry, so renaming
                a cue's category afterward doesn't rewrite history. The
                runtime column is intra-section (last-fire − first-fire
                inside that section), and the gap columns measure the
                interval *between consecutive fires of the same section* —
                cross-section "filler" time is the show-wide story, the
                pacing chart above already covers that.

                Hidden when there's only one section, since a single-row
                table would just echo the top stats grid. */}
            {hasMultipleSections && (
              <div className="border-b border-[#1f2734] px-4 py-3">
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2 flex items-center gap-2">
                  <span>By section</span>
                  <span className="text-console-500 normal-case tracking-normal text-[11px]">
                    {sections.length} section
                    {sections.length === 1 ? '' : 's'}
                  </span>
                </div>
                <table className="w-full text-[11px] font-mono">
                  <thead>
                    <tr className="text-left text-[#8993a6] border-b border-[#1f2734]">
                      <th className="py-1 px-2 font-normal">Section</th>
                      <th className="py-1 px-2 font-normal w-16 text-right">Cues</th>
                      <th className="py-1 px-2 font-normal w-20 text-right">Runtime</th>
                      <th className="py-1 px-2 font-normal w-20 text-right">Avg gap</th>
                      {/* v1.28: Median (p50) sits next to the average so the
                          eye can spot mean/median divergence — when they
                          drift wide, a single outlier dominated the section
                          and the median is the more honest "what the
                          section felt like" reading. */}
                      <th
                        className="py-1 px-2 font-normal w-20 text-right"
                        title="Median (p50) interval between consecutive cue fires within this section. More robust than the mean to a single outlier gap."
                      >
                        Median
                      </th>
                      {/* v1.29: tightest gap pairs with longest to surface
                          dispersion at a glance — close-together values
                          mean even pacing, wide-spread values mean a single
                          outlier dominated the section. */}
                      <th
                        className="py-1 px-2 font-normal w-20 text-right"
                        title="Tightest (shortest) interval between two consecutive fires within this section. Pairs with longest below — close together = paced evenly; wide spread = a single outlier dominated."
                      >
                        Tightest
                      </th>
                      <th className="py-1 px-2 font-normal w-20 text-right">Longest</th>
                      {/* v1.33: per-section coefficient of variation
                          (population stdDev ÷ mean). Dimensionless — so
                          a fast VOX section (mean 8s) and a slow BAND
                          section (mean 60s) can be compared on equal
                          footing. 0.2–0.4 = tightly-paced, 0.5–1.0 =
                          typical, > 1.0 = wildly variable. Surfaces the
                          variability picture the avg / median spread
                          already hints at but doesn't quantify. */}
                      <th
                        className="py-1 px-2 font-normal w-16 text-right"
                        title="Pacing variability index — coefficient of variation (population stdDev ÷ mean) over this section's intra-section gap pool. Dimensionless: a fast section and a slow section can be compared on equal footing. 0.2–0.4 = tightly-paced, 0.5–1.0 = typical, > 1.0 = wildly variable."
                      >
                        CV
                      </th>
                      {/* v1.37: per-section IQR (p75 - p25). Robust outlier-
                          immune dispersion read — pairs with CV (which is
                          sensitive to every observation). Small IQR + fat CV
                          = tight middle with one outlier; wide IQR + small
                          CV = evenly spread across the dynamic range. */}
                      <th
                        className="py-1 px-2 font-normal w-20 text-right"
                        title="Inter-quartile range (p75 − p25) over this section's intra-section gap pool. Robust outlier-immune dispersion read — pairs with CV. Small IQR + fat CV = tight middle with one outlier; wide IQR + small CV = evenly spread."
                      >
                        IQR
                      </th>
                      {/* v1.40: per-section MAD (median |Δ−median|). Most-
                          robust dispersion read on the panel — 50% breakdown
                          point. Pairs with CV (sensitive to every observation)
                          and IQR (moderately robust) to give a three-tier
                          dispersion fingerprint per section. The two robust-
                          vs-sensitive metrics genuinely disagree on outlier-
                          heavy fixtures (six tight 100ms gaps + one 10s
                          outlier produces MAD = 0 while stdDev > 1s) — which
                          is the design point of having both. Position: right
                          of IQR so the columns read as increasing outlier-
                          robustness left-to-right (CV → IQR → MAD), matching
                          the global v1.38 pacing-distribution row. */}
                      <th
                        className="py-1 px-2 font-normal w-20 text-right"
                        title="Median Absolute Deviation — most-robust dispersion read (50% breakdown point) over this section's intra-section gap pool. Reads as the typical absolute distance any single gap sits from the section's own median pace. Pairs with CV (sensitive to every observation) and IQR (moderately robust) — together they fingerprint the section's outlier shape."
                      >
                        MAD
                      </th>
                      {/* v1.42: per-section pacing trend. Section-level
                          analog of the global v1.41 pacing-trend headline —
                          tells the operator *which section* drove the
                          show's overall direction. Sections with fewer
                          than 4 fires render '—' (insufficient sample
                          for a meaningful regression). Position: right of
                          MAD so the dispersion-vs-direction split reads
                          left-to-right; the trend column owns the next-
                          to-rightmost slot, with First-fire still pinned
                          to the rightmost column for chronological
                          anchor. */}
                      <th
                        className="py-1 px-2 font-normal w-28 text-right"
                        title="Per-section pacing trend — least-squares linear fit through this section's intra-section gap series. Reads as accelerating (gaps shrinking), decelerating (gaps growing), or steady (no significant slope). Sections with fewer than 4 cue fires render '—' (insufficient sample for a meaningful regression). Pairs with the global pacing-trend headline above to drill into which section drove the show's overall direction."
                      >
                        Trend
                      </th>
                      <th className="py-1 px-2 font-normal w-24 text-right">First fire</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map((sec) => (
                      <tr
                        key={sec.name}
                        className="border-t border-[#1f2734] hover:bg-[#15191f]"
                      >
                        <td className="py-1 px-2">
                          {sec.unsectioned ? (
                            <span className="text-console-500 italic">
                              {sec.name}
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1.5 px-1.5 py-0.5 text-[10px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-100"
                              title={`Cues tagged ${sec.name}`}
                            >
                              {/* Color swatch matches the pacing chart's
                                  bar fill for this section, so the table
                                  row, the chart bars, and the legend chip
                                  are visually unified at a glance. */}
                              <span
                                className="inline-block w-2 h-2 rounded-sm shrink-0"
                                style={{
                                  backgroundColor: sectionColor(sec.name),
                                  outline:
                                    sectionColor(sec.name) === SECTION_COLOR_NEUTRAL
                                      ? '1px solid #4a5566'
                                      : 'none',
                                }}
                                aria-hidden="true"
                              />
                              {sec.name}
                            </span>
                          )}
                        </td>
                        <td className="py-1 px-2 text-console-100 tabular-nums text-right">
                          {sec.cuesFired}
                        </td>
                        <td
                          className="py-1 px-2 text-console-200 tabular-nums text-right"
                          title="Wall-clock from this section's first fire to its last fire."
                        >
                          {sec.runtimeMs > 0 ? fmtGap(sec.runtimeMs) : '—'}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Mean interval between consecutive cue fires within this section."
                        >
                          {fmtGap(sec.avgGapMs)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Median (p50) interval between consecutive cue fires within this section. More robust than the mean to a single outlier gap."
                        >
                          {fmtGap(sec.medianGapMs)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Tightest (shortest) interval between two consecutive fires within this section. Pairs with longest at right — close together = paced evenly; wide spread = a single outlier dominated."
                        >
                          {fmtGap(sec.shortestGapMs)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Longest interval between two consecutive fires within this section."
                        >
                          {fmtGap(sec.longestGapMs)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Pacing variability index — coefficient of variation (population stdDev ÷ mean) over this section's intra-section gap pool."
                        >
                          {fmtCv(sec.coefficientOfVariation)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Inter-quartile range (p75 − p25) over this section's intra-section gap pool. Robust outlier-immune dispersion read."
                        >
                          {fmtGap(sec.iqrGapMs)}
                        </td>
                        <td
                          className="py-1 px-2 text-console-300 tabular-nums text-right"
                          title="Median Absolute Deviation — most-robust dispersion read over this section's intra-section gap pool (50% breakdown point)."
                        >
                          {fmtGap(sec.madGapMs)}
                        </td>
                        {/* v1.42 — per-section pacing trend cell. Reuses
                            the same 4-way bucket vocabulary as the global
                            v1.41 headline. Sections in the 'insufficient'
                            bucket (< 4 fires) render '—' so the column
                            stays compact rather than restating
                            "insufficient" on every short-section row.
                            Color-coded so an operator can scan the
                            column at a glance: amber for accelerating
                            (gaps shrinking, getting busier), sky for
                            decelerating (gaps growing, easing off),
                            neutral for steady. */}
                        <td
                          className={
                            'py-1 px-2 tabular-nums text-right ' +
                            (sec.pacingTrend.direction === 'accelerating'
                              ? 'text-amber-300'
                              : sec.pacingTrend.direction === 'decelerating'
                              ? 'text-sky-300'
                              : sec.pacingTrend.direction === 'steady'
                              ? 'text-console-200'
                              : 'text-console-500')
                          }
                          title={
                            sec.pacingTrend.direction === 'insufficient'
                              ? 'Insufficient sample — fewer than 4 cue fires in this section, so a least-squares fit through the intra-section gap series would be noise. The trend gates at the same threshold as the global v1.41 headline.'
                              : `${sec.pacingTrend.direction === 'accelerating' ? 'Accelerating: gaps shrunk over the section.' : sec.pacingTrend.direction === 'decelerating' ? 'Decelerating: gaps grew over the section.' : 'Steady: no significant slope across the section’s intra-section gap series.'} Slope ${fmtPacingTrend(sec.pacingTrend.slopeMsPerCue)}, r² ${sec.pacingTrend.rSquared === null ? '—' : sec.pacingTrend.rSquared.toFixed(2)}, ${sec.pacingTrend.count} gap${sec.pacingTrend.count === 1 ? '' : 's'}.`
                          }
                        >
                          {sec.pacingTrend.direction === 'insufficient'
                            ? '—'
                            : `${
                                sec.pacingTrend.direction === 'accelerating'
                                  ? 'accel'
                                  : sec.pacingTrend.direction === 'decelerating'
                                  ? 'decel'
                                  : 'steady'
                              } ${fmtPacingTrend(sec.pacingTrend.slopeMsPerCue)}`}
                        </td>
                        <td className="py-1 px-2 text-console-400 tabular-nums text-right">
                          {wallClock(sec.firstFireAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="text-[10px] text-[#5a6577] italic mt-1.5">
                  Per-section gaps measure intervals between cues *within*
                  the same section. Cross-section transitions live in the
                  pacing chart above.
                </div>
              </div>
            )}

            {/* ---------- Cue timeline ------------------------------------- */}
            <div className="flex-1 overflow-auto">
              <table className="w-full text-[11px] font-mono">
                <thead className="sticky top-0 bg-[#0c0c0d]">
                  <tr className="text-left text-[#8993a6] border-b border-[#1f2734]">
                    <th className="py-1.5 px-3 font-normal w-16">#</th>
                    <th className="py-1.5 px-2 font-normal w-20">Cue</th>
                    <th className="py-1.5 px-2 font-normal">Label</th>
                    <th className="py-1.5 px-2 font-normal">Scene</th>
                    <th className="py-1.5 px-2 font-normal w-24 text-right">Wall time</th>
                    <th className="py-1.5 px-3 font-normal w-20 text-right">+ gap</th>
                  </tr>
                </thead>
                <tbody>
                  {timeline.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-3 px-3 text-center text-[#5a6577] italic"
                      >
                        No cues fired yet — only markers in the log.
                      </td>
                    </tr>
                  ) : (
                    timeline.map((row, i) => {
                      const isLongest = row.entry.id === longestGapEntryId;
                      return (
                        <tr
                          key={row.entry.id}
                          className={
                            'border-t border-[#1f2734] ' +
                            (isLongest ? 'bg-amber-900/15' : 'hover:bg-[#15191f]')
                          }
                        >
                          <td className="py-1 px-3 text-[#5a6577] tabular-nums">
                            {i + 1}
                          </td>
                          <td className="py-1 px-2 text-console-100 tabular-nums">
                            {row.entry.cueNumber ?? '—'}
                          </td>
                          <td className="py-1 px-2 text-console-200 truncate max-w-[260px]">
                            {/* Category pill — only rendered when the cue
                                was tagged at fire time. Inline so the
                                column count stays stable; right-margin so
                                the label doesn't crash into the pill.
                                Carries the same color swatch as the
                                section breakdown table and pacing chart
                                legend so the operator can correlate at a
                                glance — bar in the chart, chip in the
                                legend, pill on the row, all the same
                                color. */}
                            {row.entry.cueCategory && (
                              <span
                                className="inline-flex items-center gap-1 px-1 py-0 mr-1.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 align-middle"
                                title={`Section: ${row.entry.cueCategory}`}
                              >
                                <span
                                  className="inline-block w-1.5 h-1.5 rounded-sm shrink-0"
                                  style={{
                                    backgroundColor: sectionColor(row.entry.cueCategory),
                                    outline:
                                      sectionColor(row.entry.cueCategory) === SECTION_COLOR_NEUTRAL
                                        ? '1px solid #4a5566'
                                        : 'none',
                                  }}
                                  aria-hidden="true"
                                />
                                {row.entry.cueCategory}
                              </span>
                            )}
                            {row.entry.label}
                            {row.entry.note && (
                              <span className="text-console-500 italic ml-2">
                                — {row.entry.note}
                              </span>
                            )}
                          </td>
                          <td className="py-1 px-2 text-console-400 truncate max-w-[180px]">
                            {sceneLabel(row.entry.sceneSlot)}
                          </td>
                          <td className="py-1 px-2 text-console-300 tabular-nums text-right">
                            {wallClock(row.entry.firedAt)}
                          </td>
                          <td
                            className={
                              'py-1 px-3 tabular-nums text-right ' +
                              (isLongest ? 'text-accent-amber font-bold' : 'text-console-400')
                            }
                            title={
                              isLongest ? 'Longest gap of the show ended here' : undefined
                            }
                          >
                            {row.gapMs === null ? '—' : fmtGap(row.gapMs)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>

              {/* ---------- Markers list (chronological, separate) -------- */}
              {markers.length > 0 && (
                <div className="border-t border-[#1f2734] px-4 py-3">
                  <div className="text-[10px] uppercase tracking-[0.3em] text-accent-blue mb-2">
                    Markers ({markers.length})
                  </div>
                  <ul className="space-y-1 text-[11px] font-mono">
                    {markers.map((m) => (
                      <li key={m.id} className="flex items-baseline gap-3">
                        <span className="tabular-nums text-console-300 w-20 shrink-0">
                          {m.showElapsed >= 0
                            ? fmtClock(m.showElapsed).replace(/\.\d$/, '')
                            : '—'}
                        </span>
                        <span className="text-accent-blue text-[9px] uppercase tracking-widest shrink-0">
                          MARKER
                        </span>
                        <span className="text-console-100 flex-1">{m.label}</span>
                        {m.note && (
                          <span className="text-console-500 italic">— {m.note}</span>
                        )}
                        <span className="text-console-600 text-[10px] tabular-nums shrink-0">
                          {wallClock(m.firedAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <footer className="px-4 py-2 border-t border-[#1f2734] text-[10px] text-[#5a6577] flex items-center justify-between">
              <span>
                All times are read straight from the Show Log — the same data
                backing the CSV export.
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    // Render the same shape the modal shows above into a
                    // plain-text rendering paste-ready for Slack / email /
                    // notes. Pure-of-log: same input always produces the same
                    // string, so QA copy-pastes are reproducible. We resolve
                    // scene names locally rather than reaching into the store
                    // here, keeping the modal a leaf component on its inputs.
                    const slotNames = slots.map((s) =>
                      s ? s.meta.name || 'unnamed' : null
                    );
                    const text = formatShowSummaryText(log, slotNames);
                    // navigator.clipboard.writeText is a Promise; we don't
                    // need to await for the UX (the affirmation is purely
                    // optimistic on success, and we render a fallback chip
                    // briefly on failure rather than leaving the operator
                    // wondering whether the click landed). Older Safari /
                    // file:// contexts can lack the API entirely — the
                    // optional-chain on `navigator.clipboard` collapses
                    // those into the failure branch without throwing.
                    const writer = navigator.clipboard?.writeText?.bind(navigator.clipboard);
                    if (!writer) {
                      setCopyStatus('failed');
                      window.setTimeout(() => setCopyStatus('idle'), 1400);
                      return;
                    }
                    writer(text)
                      .then(() => {
                        setCopyStatus('copied');
                        window.setTimeout(() => setCopyStatus('idle'), 1400);
                      })
                      .catch(() => {
                        setCopyStatus('failed');
                        window.setTimeout(() => setCopyStatus('idle'), 1400);
                      });
                  }}
                  disabled={log.entries.length === 0}
                  className={
                    'px-3 py-1 text-[10px] uppercase tracking-widest border rounded transition-colors ' +
                    (copyStatus === 'copied'
                      ? 'bg-accent-blue/30 border-accent-blue/60 text-accent-blue'
                      : copyStatus === 'failed'
                        ? 'bg-amber-900/30 border-amber-700 text-accent-amber'
                        : 'bg-console-800 hover:bg-console-700 border-console-600 text-console-200 disabled:opacity-40 disabled:cursor-not-allowed')
                  }
                  title="Copy a plain-text summary suitable for Slack / email / notes."
                >
                  {copyStatus === 'copied'
                    ? 'Copied!'
                    : copyStatus === 'failed'
                      ? 'Copy failed'
                      : 'Copy summary'}
                </button>
                <button
                  onClick={() => {
                    // File-download companion to "Copy summary" — same
                    // markdown rendering, dropped onto disk instead of the
                    // clipboard. Use case: tour archival, attaching to a
                    // production binder, or emailing as a non-spreadsheet
                    // attachment. Distinct from the show-log / sections CSV
                    // exports (which target spreadsheet pivots) and the
                    // clipboard path (which targets chat / email paste).
                    //
                    // Filename comes from the pure helper in showStats so
                    // smoke tests can pin the pattern; the rest of the
                    // download dance mirrors `exportLogToFile` in ShowView.
                    const slotNames = slots.map((s) =>
                      s ? s.meta.name || 'unnamed' : null
                    );
                    const text = formatShowSummaryText(log, slotNames);
                    try {
                      const blob = new Blob([text], { type: 'text/markdown' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = showSummaryMarkdownFilename();
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      URL.revokeObjectURL(url);
                      setSaveStatus('saved');
                    } catch {
                      // Some browsers (a few hardened mobile embeds) refuse
                      // Blob URL creation entirely. Surface the failure
                      // briefly rather than swallowing it — the operator
                      // can fall back to "Copy summary" + paste-into-file.
                      setSaveStatus('failed');
                    }
                    window.setTimeout(() => setSaveStatus('idle'), 1400);
                  }}
                  disabled={log.entries.length === 0}
                  className={
                    'px-3 py-1 text-[10px] uppercase tracking-widest border rounded transition-colors ' +
                    (saveStatus === 'saved'
                      ? 'bg-accent-blue/30 border-accent-blue/60 text-accent-blue'
                      : saveStatus === 'failed'
                        ? 'bg-amber-900/30 border-amber-700 text-accent-amber'
                        : 'bg-console-800 hover:bg-console-700 border-console-600 text-console-200 disabled:opacity-40 disabled:cursor-not-allowed')
                  }
                  title="Download the show summary as a markdown file for archival."
                >
                  {saveStatus === 'saved'
                    ? 'Saved!'
                    : saveStatus === 'failed'
                      ? 'Save failed'
                      : 'Download .md'}
                </button>
                <button
                  onClick={() => {
                    // Machine-readable companion to the markdown / CSV
                    // exports. Use case: a tour archivist drops one of these
                    // per show into a folder and a downstream tool (band
                    // manager, post-show analytics, etc.) ingests them
                    // without having to re-parse markdown or stitch CSVs.
                    // The schema is versioned (`mixme-show-summary-v1`) so
                    // a consumer can pin a parser against it.
                    //
                    // Filename comes from the pure helper in showStats so
                    // smoke tests pin the pattern; the rest of the download
                    // dance mirrors the markdown branch above.
                    const slotNames = slots.map((s) =>
                      s ? s.meta.name || 'unnamed' : null
                    );
                    const text = formatShowSummaryJson(log, slotNames);
                    try {
                      const blob = new Blob([text], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = showSummaryJsonFilename();
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      URL.revokeObjectURL(url);
                      setJsonStatus('saved');
                    } catch {
                      // Same hardened-browser failure mode as the markdown
                      // download. The operator can fall back to "Copy
                      // summary" if Blob URLs are blocked.
                      setJsonStatus('failed');
                    }
                    window.setTimeout(() => setJsonStatus('idle'), 1400);
                  }}
                  disabled={log.entries.length === 0}
                  className={
                    'px-3 py-1 text-[10px] uppercase tracking-widest border rounded transition-colors ' +
                    (jsonStatus === 'saved'
                      ? 'bg-accent-blue/30 border-accent-blue/60 text-accent-blue'
                      : jsonStatus === 'failed'
                        ? 'bg-amber-900/30 border-amber-700 text-accent-amber'
                        : 'bg-console-800 hover:bg-console-700 border-console-600 text-console-200 disabled:opacity-40 disabled:cursor-not-allowed')
                  }
                  title="Download a versioned JSON document of the show — the machine-readable companion to the markdown / CSV exports."
                >
                  {jsonStatus === 'saved'
                    ? 'Saved!'
                    : jsonStatus === 'failed'
                      ? 'Save failed'
                      : 'Download .json'}
                </button>
                <button
                  onClick={() => {
                    // Printable HTML companion to the markdown / JSON / CSV
                    // exports. Use case: tour managers, MDs, and band leaders
                    // who want a paper / PDF copy of the post-show breakdown
                    // for the dressing room or a tour archive. Markdown is
                    // chat-paste; CSV is spreadsheet pivots; JSON is for
                    // integrations; this is for *printing*. Opens a fresh
                    // window with toolbar buttons — the operator's browser
                    // print pipeline handles Save-as-PDF.
                    //
                    // openShowSummaryWindow handles the popup-blocked case
                    // internally (falls back to a Blob download), so we only
                    // surface 'failed' if the helper itself throws — which
                    // would mean the renderer crashed, not the popup.
                    const slotNames = slots.map((s) =>
                      s ? s.meta.name || 'unnamed' : null
                    );
                    try {
                      openShowSummaryWindow(log, slotNames);
                      setPrintStatus('opened');
                    } catch {
                      setPrintStatus('failed');
                    }
                    window.setTimeout(() => setPrintStatus('idle'), 1400);
                  }}
                  disabled={log.entries.length === 0}
                  className={
                    'px-3 py-1 text-[10px] uppercase tracking-widest border rounded transition-colors ' +
                    (printStatus === 'opened'
                      ? 'bg-accent-blue/30 border-accent-blue/60 text-accent-blue'
                      : printStatus === 'failed'
                        ? 'bg-amber-900/30 border-amber-700 text-accent-amber'
                        : 'bg-console-800 hover:bg-console-700 border-console-600 text-console-200 disabled:opacity-40 disabled:cursor-not-allowed')
                  }
                  title="Open a printable summary in a new window — Save-as-PDF from the browser print dialog."
                >
                  {printStatus === 'opened'
                    ? 'Opened!'
                    : printStatus === 'failed'
                      ? 'Open failed'
                      : 'Print…'}
                </button>
                <button
                  onClick={onClose}
                  className="px-3 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded"
                >
                  Close
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

function SummaryStat({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5" title={title}>
      <span className="text-[9px] uppercase tracking-widest text-[#8993a6]">{label}</span>
      <span className="font-mono text-[13px] text-[#e2e6ef] tabular-nums">{value}</span>
    </div>
  );
}
