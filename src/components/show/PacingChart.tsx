// Pacing chart — inline SVG bar chart of inter-cue gaps for the Show Summary.
//
// The Show Summary's tabular cue timeline already lists every cue fire and
// its inbound gap. That table is great for line-by-line scanning, but it
// hides the *shape* of the show: where did pacing slow to a crawl? Where did
// the cues fly fast? A small bar chart along the top of the modal answers
// both questions in one glance, and frees the operator from mentally
// computing relative gaps from a column of m:ss strings.
//
// Each bar corresponds to one inter-cue gap (so there are `cuesFired - 1`
// bars total). The first cue has no inbound gap and is omitted, matching
// the convention used by `pacingBars` / `cueTimeline`. The longest gap is
// painted amber — same accent the modal uses elsewhere for the "longest
// gap" pull quote and the highlighted table row — so the operator's eye
// can immediately link "biggest bar in the chart" to "longest entry below".
//
// A subtle horizontal dashed line marks the *median* gap, giving the
// operator a baseline for "typical pacing" without having to read the
// numeric summary text below the chart.
//
// Why hand-rolled SVG and not a chart library? Three reasons. First, this
// project ships zero chart deps and we'd rather not pull one in for a
// 60-line bar plot. Second, the control over hover/tooltip/aria here is
// tighter when we own the layout. Third, the data shape is fixed (a small
// bounded series of ms values) so we never need the full grammar of a
// chart library — just rectangles and a baseline.
//
// Layout sizing notes:
//   - viewBox is fixed at 800×120 user units; the SVG scales with its
//     parent via preserveAspectRatio. The chart looks identical on every
//     display the modal lands on.
//   - bar width is computed as (chartW / count) - gap, with a 1px floor;
//     the chart degrades gracefully from "5 fat bars" to "200 hairlines"
//     without any branching code.
//   - the median reference line is dashed (stroke-dasharray) so it reads
//     as "guideline, not data" even at a glance.

import { useMemo } from 'react';
import type { ShowLog } from '../../types/scene';
import {
  fmtGap,
  pacingBars,
  pacingLegend,
  pacingSummary,
  sectionColor,
  SECTION_COLOR_NEUTRAL,
} from '../../core/showStats';

/** SVG canvas dimensions in user units. The plot scales to its container
 *  via the parent's `width: 100%` style; we keep the user-unit math simple
 *  by working against this fixed coordinate space. */
const VIEWBOX_W = 800;
const VIEWBOX_H = 120;
/** Padding inside the viewBox so bars don't touch the edges and the
 *  median axis label has room to render above the plot area. */
const PAD_TOP = 14;
const PAD_BOTTOM = 18;
const PAD_LEFT = 8;
const PAD_RIGHT = 8;
const PLOT_W = VIEWBOX_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = VIEWBOX_H - PAD_TOP - PAD_BOTTOM;
/** Inter-bar gap in user units. Drops to 0 when bar slots are too narrow
 *  to spare any pixels for whitespace (200+ bars in the modal). */
const BAR_GAP = 1;

interface PacingChartProps {
  log: ShowLog;
}

export function PacingChart({ log }: PacingChartProps) {
  // Memoize the heavy reads against the entry array so re-renders triggered
  // by the modal's parent ticker (the 100ms show-clock loop in ShowView)
  // don't re-walk the log entries on every frame.
  const bars = useMemo(() => pacingBars(log), [log]);
  const summary = useMemo(() => pacingSummary(bars), [bars]);
  // Section legend — populated only when the show has at least one tagged
  // cue. When every bar is untagged, `pacingLegend` returns []  and the
  // chip row collapses to nothing (no point showing a single neutral chip).
  const legend = useMemo(() => pacingLegend(bars), [bars]);

  // Empty state — the modal already hides this section when there's no
  // data, but we keep a defensive bail so the component is safe to drop
  // into other contexts later (e.g., a sidebar live-pacing widget) without
  // having to predicate every call site on `cuesFired >= 2`.
  if (!summary || bars.length === 0) return null;

  // Bar slot width — what each bar's reserved horizontal slice covers.
  // Bar visual width subtracts the inter-bar gap so adjacent bars don't
  // touch. We floor at 1px so a 500-bar chart still renders something
  // (the bars become hairlines, but the shape of pacing is preserved).
  const slotW = PLOT_W / bars.length;
  const barW = Math.max(1, slotW - BAR_GAP);

  // Vertical scale: clamp the smallest visible bar to 1px so a 100ms gap
  // in a 5-minute-gap show doesn't render as zero pixels (which would lie
  // about pacing — "this gap was tiny" reads better than "this gap was
  // missing"). Max gap maps to PLOT_H.
  const maxGap = Math.max(1, summary.maxGapMs);
  const medianY = PAD_TOP + PLOT_H - (summary.medianGapMs / maxGap) * PLOT_H;

  return (
    <div className="px-4 py-3 border-b border-[#1f2734]">
      <div className="flex items-baseline justify-between gap-3 mb-1.5">
        <div className="text-[10px] uppercase tracking-[0.3em] text-console-400">
          Pacing
        </div>
        <div className="text-[10px] text-console-500 font-mono tabular-nums">
          min {fmtGap(summary.minGapMs)}
          <span className="mx-1.5 text-console-600">·</span>
          median <span className="text-console-300">{fmtGap(summary.medianGapMs)}</span>
          <span className="mx-1.5 text-console-600">·</span>
          max <span className="text-accent-amber">{fmtGap(summary.maxGapMs)}</span>
          <span className="ml-3 text-console-600">{bars.length} gap{bars.length === 1 ? '' : 's'}</span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${VIEWBOX_W} ${VIEWBOX_H}`}
        preserveAspectRatio="none"
        className="w-full h-[120px] block"
        role="img"
        aria-label={
          `Pacing chart: ${bars.length} inter-cue gap${bars.length === 1 ? '' : 's'}, ` +
          `min ${fmtGap(summary.minGapMs)}, median ${fmtGap(summary.medianGapMs)}, ` +
          `max ${fmtGap(summary.maxGapMs)}.`
        }
      >
        {/* Plot baseline (zero gap line). Subtle so it reads as a frame,
            not a data series. */}
        <line
          x1={PAD_LEFT}
          x2={VIEWBOX_W - PAD_RIGHT}
          y1={PAD_TOP + PLOT_H}
          y2={PAD_TOP + PLOT_H}
          stroke="#1f2734"
          strokeWidth={1}
        />

        {/* Median reference line — dashed, sub-axis label to the left.
            The label is in the SVG (not HTML) so it stays anchored to the
            line at every container width. */}
        <line
          x1={PAD_LEFT}
          x2={VIEWBOX_W - PAD_RIGHT}
          y1={medianY}
          y2={medianY}
          stroke="#3a4659"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
        <text
          x={PAD_LEFT + 2}
          y={medianY - 3}
          fill="#5a6577"
          fontSize={9}
          fontFamily="ui-monospace, monospace"
        >
          median
        </text>

        {/* Bars. Each bar's <title> child renders as the SVG-native tooltip
            on hover, no extra JS needed. Bars are filled with their section
            color (deterministic palette in showStats.ts); the longest-gap
            bar carries an amber stroke instead of an amber fill so we keep
            the section-color signal AND the longest-gap signal at once. The
            stroke approach also degrades gracefully when the longest gap
            happens in a section whose color happens to be close to amber:
            the outline still reads, where a fill swap would have erased
            the section identity. */}
        {bars.map((bar, i) => {
          const x = PAD_LEFT + i * slotW;
          const h = Math.max(1, (bar.gapMs / maxGap) * PLOT_H);
          const y = PAD_TOP + PLOT_H - h;
          const fill = sectionColor(bar.cueCategory);
          // Stroke is *outside* a 1px-narrower rect so the outline doesn't
          // visually steal width from the bar. We keep the visible bar
          // width at `barW` and let the stroke sit on top — at viewBox
          // scale 1px stroke is a hairline, which is what we want.
          const tip =
            (bar.cueNumber ? `Cue ${bar.cueNumber} — ` : '') +
            `${bar.label}\n` +
            (bar.cueCategory ? `Section: ${bar.cueCategory}\n` : '') +
            `Gap from previous fire: ${fmtGap(bar.gapMs)}` +
            (bar.isLongest ? '\n(longest gap of the show)' : '');
          return (
            <rect
              key={bar.id}
              x={x}
              y={y}
              width={barW}
              height={h}
              fill={fill}
              opacity={bar.isLongest ? 1 : 0.85}
              stroke={bar.isLongest ? '#f59e0b' : 'none'}
              strokeWidth={bar.isLongest ? 1.5 : 0}
            >
              <title>{tip}</title>
            </rect>
          );
        })}
      </svg>
      {/* Section legend — chips matching the bar colors. Hidden when every
          bar is untagged (pacingLegend returns [] in that case) so a
          single-section debrief doesn't pay for the visual real estate.
          The chips are rendered in first-occurrence order so reading them
          left-to-right matches the operator's chronology. */}
      {legend.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono">
          {legend.map((row) => (
            <span
              key={row.name}
              className="inline-flex items-center gap-1.5 text-console-300"
              title={
                row.unsectioned
                  ? `${row.count} cue${row.count === 1 ? '' : 's'} fired without a section tag`
                  : `${row.count} cue${row.count === 1 ? '' : 's'} in section ${row.name}`
              }
            >
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                style={{
                  backgroundColor: row.color,
                  // Border keeps the neutral chip visible against the
                  // panel background — without it, an unsectioned chip
                  // matching SECTION_COLOR_NEUTRAL would blend with the
                  // panel border and look like a missing swatch.
                  outline:
                    row.color === SECTION_COLOR_NEUTRAL
                      ? '1px solid #4a5566'
                      : 'none',
                }}
                aria-hidden="true"
              />
              <span
                className={
                  row.unsectioned
                    ? 'italic text-console-500'
                    : 'uppercase tracking-widest text-console-200'
                }
              >
                {row.name}
              </span>
              <span className="text-console-600 tabular-nums">
                ×{row.count}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
