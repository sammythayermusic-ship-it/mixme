// Printable HTML show summary — the post-show companion to rigCheck.ts.
//
// Operators already have:
//   - Markdown export (formatShowSummaryText) for chat-paste / notes
//   - JSON export   (formatShowSummaryJson)   for archival / integrations
//   - CSV exports   (formatShowLogCsv,        for spreadsheet analysis
//                    formatSectionStatsCsv)
//   - On-screen modal (ShowSummaryModal)      for at-the-console debrief
//
// What's missing is a *printable* face. Tour managers, FOH/monitor engineers,
// musical directors, and band leaders routinely want a one-document summary
// of the night they can hand around in the dressing room — or attach as PDF
// to a tour archive. Markdown gets the data across but reads ugly on paper;
// the on-screen modal isn't print-styled. This module fills that gap with a
// single-page (auto-paginating) HTML report sized for US Letter portrait,
// styled to look polished when printed or saved to PDF via the browser's
// print dialog.
//
// The content tracks the on-screen modal's structural layout 1:1 so a reader
// who learned the modal can read the printout at a glance: headline stats →
// pacing chart → longest-gap call-out → section breakdown → cue timeline →
// markers list. The pacing chart renders as inline SVG (same fill colors as
// the modal's chart, via sectionColor) so the visual identity is preserved on
// paper.
//
// Pure renderer — no React deps. The Show Summary modal opens it in a fresh
// window via openShowSummaryWindow, exactly the way SheetView opens
// rigCheck. A Blob-download fallback handles pop-up blockers.
//
// All data flows through the existing showStats aggregators (computeShowStats,
// totalShowDurationMs, cueTimeline, sectionStats, pacingBars, pacingSummary,
// pacingLegend) so the printout is mathematically identical to the modal,
// the markdown export, and the JSON export. There's no parallel code path
// here that could drift.

import type { ShowLog } from '../types/scene';
import type { PacingHalves, PacingMonotonicStreaks, PacingThirds, PacingTrend } from './showStats';
import {
  computeShowStats,
  cueDensityBuckets,
  CUE_DENSITY_DEFAULT_BUCKET_MS,
  cueTimeline,
  densityRunLengths,
  fmtCv,
  fmtGap,
  fmtPacingHalvesDelta,
  fmtPacingThirdsDelta,
  fmtPacingTrend,
  gapPercentiles,
  GAP_PERCENTILES_DEFAULT,
  pacingBars,
  pacingHalves,
  pacingLegend,
  pacingSummary,
  pacingMonotonicStreaks,
  pacingThirds,
  pacingTrend,
  pacingTrendLeaderboard,
  sectionColor,
  sectionStats,
  SECTION_COLOR_NEUTRAL,
  topLongestGaps,
  TOP_GAPS_DEFAULT_N,
  topMarkerLabels,
  TOP_MARKERS_DEFAULT_N,
  topShortestGaps,
  TOP_SHORTEST_GAPS_DEFAULT_N,
  totalShowDurationMs,
} from './showStats';

// ---------------------------------------------------------------------------
// HTML escape — duplicated from rigCheck.ts so this module stays free of an
// inbound dep on a sibling renderer. The two helpers must agree, which they
// do: same character set, same replacements.
// ---------------------------------------------------------------------------
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Wall-clock format used in the printout. Short, locale-aware (the printout
 * sits on the same wall as the FOH clock, so the local format reads natural).
 */
function fmtWallClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  return new Date(ms).toLocaleTimeString();
}

/**
 * v1.42 — Per-section pacing-trend cell renderer for the HTML report. Returns
 * the operator-readable badge plus the formatted slope ("decel +123 ms/cue"),
 * or '—' for the 'insufficient' bucket so a printout reader sees an honest
 * blank rather than a noisy "insufficient" label on every short-section row.
 * The badge mirrors the markdown export's three-letter abbreviations
 * (accel / decel / steady) so a reader cross-referencing the two surfaces
 * never has to learn two vocabularies.
 *
 * Pure of inputs — same trend struct in always returns the same string.
 * Lives next to the other cell formatters here rather than in showStats so
 * the abbreviation choice is co-located with the HTML table that uses it
 * (the markdown export inlines its own abbreviations for the same reason).
 */
function fmtSectionTrendCell(trend: PacingTrend): string {
  if (trend.direction === 'insufficient') return '—';
  const badge =
    trend.direction === 'accelerating'
      ? 'accel'
      : trend.direction === 'decelerating'
      ? 'decel'
      : 'steady';
  return `${badge} ${fmtPacingTrend(trend.slopeMsPerCue)}`;
}

/**
 * Format a per-section pacing-halves cell for the by-section table (v1.45).
 * Mirrors the v1.42 trend cell convention so the two columns visually
 * parallel each other on paper.
 *
 * For sections below {@link PACING_HALVES_MIN_GAPS} gaps (where the helper
 * returns direction='insufficient'), returns an em-dash so a short-section
 * row reads as a quiet blank rather than a noisy "insufficient" label on
 * every row that didn't have enough cues. The badge mirrors the markdown
 * export's vocabulary ('sped-up' / 'slowed-down' / 'even') so a reader
 * cross-referencing the two surfaces never has to learn two vocabularies.
 *
 * Pure of inputs — same halves struct in always returns the same string.
 * Lives next to {@link fmtSectionTrendCell} here rather than in showStats
 * so the abbreviation choice is co-located with the HTML table that uses
 * it (the markdown export inlines its own abbreviations for the same
 * reason).
 */
function fmtSectionHalvesCell(halves: PacingHalves): string {
  if (halves.direction === 'insufficient') return '—';
  const badge =
    halves.direction === 'sped-up'
      ? 'sped-up'
      : halves.direction === 'slowed-down'
      ? 'slowed-down'
      : 'even';
  return `${badge} ${fmtPacingHalvesDelta(halves.deltaMs)}`;
}

/**
 * Format a per-section monotonic-streaks cell for the by-section table
 * (v1.48). Mirrors the v1.42 trend / v1.45 halves cell convention so the
 * three direction-flavored columns visually parallel each other on paper.
 *
 * For sections where neither polarity reached length 2 (no monotone run
 * of >= 2 consecutive gaps in the same direction), returns an em-dash so
 * a "no streak" row reads as a quiet blank rather than a noisy "0↑/0↓"
 * label on every short or genuinely-noisy section. When at least one
 * polarity has a real streak, both numbers surface (`<inc>↑/<dec>↓`) so
 * a reader sees the full local-direction picture — a section that
 * climbed then dropped cleanly reads as "4↑/3↓" and the engineer knows
 * at a glance there were two directional pushes, not one.
 *
 * Pure of inputs — same streak struct in always returns the same string.
 * Lives next to {@link fmtSectionTrendCell} / {@link fmtSectionHalvesCell}
 * here rather than in showStats so the abbreviation choice is co-located
 * with the HTML table that uses it.
 */
function fmtSectionStreaksCell(streaks: PacingMonotonicStreaks): string {
  const inc = streaks.longestIncreasingGaps;
  const dec = streaks.longestDecreasingGaps;
  if (inc < 2 && dec < 2) return '—';
  return `${inc}↑/${dec}↓`;
}

/**
 * Format a per-section pacing-thirds cell for the by-section table (v1.49).
 * Mirrors the v1.42 trend / v1.45 halves / v1.48 streaks cell convention
 * so the four direction-flavored columns visually parallel each other on
 * paper.
 *
 * For sections below {@link PACING_THIRDS_MIN_GAPS} gaps (where the helper
 * returns direction='insufficient'), returns an em-dash so a short-section
 * row reads as a quiet blank rather than a noisy "insufficient" label on
 * every row that didn't have enough cues. The badge mirrors the markdown
 * export's vocabulary ('accelerating' / 'decelerating' / 'peak-middle' /
 * 'saggy-middle' / 'mixed' / 'even') so a reader cross-referencing the
 * two surfaces never has to learn two vocabularies.
 *
 * The cell format pairs the bucket label with the *net* delta (first→last)
 * so a reader gets shape + magnitude in one glance. The per-transition
 * deltas (first→middle and middle→last) are intentionally *not* surfaced
 * here — they live in the JSON face for archival pipelines, and packing
 * three numbers into a single table cell would crowd the row at the
 * expense of legibility on a printed page. The shape classifier already
 * encodes the direction of each transition (e.g. 'saggy-middle' implies
 * m1<m2 AND m2>m3), so the most-useful single number to surface here is
 * the *net* span — same convention the v1.45 per-section halves cell
 * uses for its single delta.
 *
 * Pure of inputs — same thirds struct in always returns the same string.
 * Lives next to {@link fmtSectionTrendCell} / {@link fmtSectionHalvesCell}
 * / {@link fmtSectionStreaksCell} here rather than in showStats so the
 * abbreviation choice is co-located with the HTML table that uses it.
 */
function fmtSectionThirdsCell(thirds: PacingThirds): string {
  if (thirds.direction === 'insufficient') return '—';
  return `${thirds.direction} ${fmtPacingThirdsDelta(thirds.deltaMs)}`;
}

/**
 * Total-duration format mirroring the modal's "Total runtime" cell: H:MM:SS
 * (or M:SS for sub-hour shows). No decimals — second-fractional noise reads
 * worse on paper than on screen.
 */
function fmtTotalDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/**
 * Resolve a scene-slot index against a slotNames lookup. Mirrors the
 * fmtSceneLabel helper in showStats.ts — duplicated here to keep that
 * function private to its module while still letting us produce identical
 * labels in the printout.
 */
function fmtSceneLabel(
  slot: number | undefined,
  slotNames: ReadonlyArray<string | null>
): string {
  if (slot === undefined || slot < 0) return '—';
  const name = slotNames[slot];
  if (!name) return `slot ${String(slot).padStart(2, '0')}`;
  return `${String(slot).padStart(2, '0')} — ${name}`;
}

// ---------------------------------------------------------------------------
// Public renderer options
// ---------------------------------------------------------------------------

export interface ShowSummaryHtmlOptions {
  /** Operator-supplied title shown in the document header. Defaults to
   *  'Show Summary'. Trimmed; blank values fall back to the default so the
   *  printout never has an empty title bar. */
  title?: string;
  /** Override generation timestamp (used by smoke tests). Defaults to "now"
   *  via {@link Date}. */
  generatedAt?: string;
  /**
   * Bucket width (ms) for the v1.30 "Cue density over time" panel. Defaults
   * to {@link CUE_DENSITY_DEFAULT_BUCKET_MS} (5 minutes). Non-positive / non-
   * finite values silently fall back to the default — the printable HTML
   * always reflects the *effective* width that was used in its meta line.
   * Override when an archival pipeline wants a different time resolution.
   */
  densityBucketMs?: number;
}

// ---------------------------------------------------------------------------
// Pacing chart — inline SVG bar series, colored by section.
// ---------------------------------------------------------------------------
//
// The on-screen pacing chart (PacingChart.tsx) is a React component — we
// can't reuse it here. But the *math* is shared: pacingBars / pacingSummary
// already give us a chronologically-ordered series of (gap ms, color) pairs.
// The SVG below is hand-rolled because it has to live inside a static HTML
// document with no runtime libraries; it's deliberately simple and matches
// the modal's visual language (muted bar fills, amber stroke on the longest
// gap, single-line legend chips).

interface ChartBarRender {
  id: string;
  cueNumber: string | null;
  label: string;
  cueCategory: string | null;
  gapMs: number;
  isLongest: boolean;
  fill: string;
}

function renderPacingChartSvg(log: ShowLog): string {
  const bars = pacingBars(log);
  if (bars.length === 0) {
    // No measurable gaps: a chart with one bar would be misleading. Hide.
    return '';
  }
  const summary = pacingSummary(bars);
  if (summary === null) return '';

  // Inline SVG layout — one bar per gap, equal widths, bar height proportional
  // to gapMs / maxGap. We bias the floor so the smallest bar still has a
  // visible silhouette (otherwise a near-zero gap renders as a thin line and
  // operators reading on paper miss it).
  const renders: ChartBarRender[] = bars.map((b) => ({
    id: b.id,
    cueNumber: b.cueNumber ?? null,
    label: b.label,
    cueCategory: b.cueCategory ?? null,
    gapMs: b.gapMs,
    isLongest: b.isLongest,
    fill: sectionColor(b.cueCategory ?? null),
  }));

  // Geometry: viewBox 100 wide, 30 tall; bars share the width with a small
  // gap. We use viewBox so the SVG scales with the .page width on print.
  // Bars are anchored to the bottom, growing upward — the visual mirror of
  // the on-screen chart.
  const W = 800;
  const H = 90;
  const padX = 4;
  const padY = 6;
  const usableW = W - padX * 2;
  const usableH = H - padY * 2;
  const slotW = usableW / renders.length;
  const barW = Math.max(1, slotW * 0.78);
  const slotPad = (slotW - barW) / 2;

  const maxGap = Math.max(1, summary.maxGapMs);
  const minVisibleH = 1.5; // px; no bar disappears entirely

  const barEls = renders.map((r, i) => {
    const heightFraction = r.gapMs / maxGap;
    const h = Math.max(minVisibleH, heightFraction * usableH);
    const x = padX + slotPad + i * slotW;
    const y = H - padY - h;
    const stroke = r.isLongest ? '#f59e0b' : 'none';
    const strokeW = r.isLongest ? 1.25 : 0;
    const titleParts = [
      r.cueNumber ? `cue ${r.cueNumber}` : null,
      r.label,
      `gap ${fmtGap(r.gapMs)}`,
      r.cueCategory ? `[${r.cueCategory}]` : null,
    ].filter(Boolean);
    const tooltip = titleParts.join(' — ');
    return `<g><title>${esc(tooltip)}</title><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}" fill="${r.fill}" stroke="${stroke}" stroke-width="${strokeW}" /></g>`;
  }).join('');

  return `
    <svg
      viewBox="0 0 ${W} ${H}"
      preserveAspectRatio="none"
      width="100%"
      height="80"
      role="img"
      aria-label="Pacing chart — inter-cue gap durations"
    >
      <rect x="0" y="0" width="${W}" height="${H}" fill="#f8f9fb" stroke="#e5e7eb" stroke-width="1" />
      ${barEls}
    </svg>
    <div class="pacing-meta">
      <span>${renders.length} gap${renders.length === 1 ? '' : 's'}</span>
      <span class="dim">·</span>
      <span>min ${fmtGap(summary.minGapMs)}</span>
      <span class="dim">·</span>
      <span>median ${fmtGap(summary.medianGapMs)}</span>
      <span class="dim">·</span>
      <span>max ${fmtGap(summary.maxGapMs)}</span>
    </div>
  `;
}

function renderPacingLegendChips(log: ShowLog): string {
  const bars = pacingBars(log);
  const legend = pacingLegend(bars);
  if (legend.length === 0) return '';
  const chips = legend.map((entry) => {
    // Untagged catch-all keeps a thin dark outline so the neutral gray reads
    // as "no section" rather than blending into the white page background.
    const outline =
      entry.color === SECTION_COLOR_NEUTRAL ? 'border:1px solid #4a5566;' : '';
    const labelStyle = entry.unsectioned ? 'font-style:italic;color:#666;' : '';
    return `
      <span class="legend-chip">
        <span class="legend-swatch" style="background:${entry.color};${outline}" aria-hidden="true"></span>
        <span style="${labelStyle}">${esc(entry.name)}</span>
        <span class="dim">×${entry.count}</span>
      </span>`;
  }).join('');
  return `<div class="legend">${chips}</div>`;
}

// ---------------------------------------------------------------------------
// v1.30 — Cue-density section + sister inline SVG.
// ---------------------------------------------------------------------------
//
// Sister to renderPacingChartSvg above. Pacing chart bars represent
// inter-cue *gap durations* (one bar per gap, height = gapMs). Density chart
// bars represent *cue counts in fixed-width windows* (one bar per bucket,
// height = cuesFired). Same visual vocabulary on the printed page so a reader
// who learned the pacing chart reads the density chart at a glance, but the
// charts answer different questions:
//   - Pacing chart: "what was the inter-cue spacing pattern?"
//   - Density chart: "when in the show was activity concentrated?"
// The peak bucket is highlighted with the same amber stroke the pacing
// chart's longest bar uses, so the eye snaps to it on either chart with the
// same visual cue.

function renderCueDensitySvg(
  buckets: ReturnType<typeof cueDensityBuckets>['buckets'],
  peakIndex: number | null
): string {
  if (buckets.length === 0) return '';
  // Geometry mirrors renderPacingChartSvg exactly so the two charts visually
  // line up on a printed page when stacked.
  const W = 800;
  const H = 90;
  const padX = 4;
  const padY = 6;
  const usableW = W - padX * 2;
  const usableH = H - padY * 2;
  const slotW = usableW / buckets.length;
  const barW = Math.max(1, slotW * 0.78);
  const slotPad = (slotW - barW) / 2;

  // Peak count drives the y-axis — bars scale relative to the busiest bucket.
  // A floor of 1 protects against an empty-bucket-only series (which we
  // already filter for via the `worthShowing` gate but defend twice).
  let peakCount = 0;
  for (const b of buckets) if (b.cuesFired > peakCount) peakCount = b.cuesFired;
  const denom = Math.max(1, peakCount);
  const minVisibleH = 1.5; // px — empty buckets render as a thin baseline tick.

  const barEls = buckets.map((b, i) => {
    // Empty buckets get a near-zero bar so the gap is visually present
    // (the operator's zero-activity stretch IS a story); non-empty bars
    // scale to peak.
    const heightFraction = b.cuesFired === 0 ? 0 : b.cuesFired / denom;
    const h = b.cuesFired === 0
      ? minVisibleH
      : Math.max(minVisibleH, heightFraction * usableH);
    const x = padX + slotPad + i * slotW;
    const y = H - padY - h;
    const isPeak = peakIndex !== null && i === peakIndex;
    // Empty buckets paint a muted gray; non-empty buckets paint the same
    // muted blue the legend swatches use so the chart reads as "MixMe data"
    // on a printed page rather than a generic histogram.
    const fill = b.cuesFired === 0 ? '#cbd5e1' : '#5b8def';
    const stroke = isPeak ? '#f59e0b' : 'none';
    const strokeW = isPeak ? 1.25 : 0;
    const startWall = fmtWallClock(b.startFiredAt);
    const endWall = fmtWallClock(b.endFiredAt);
    const tooltip = `bucket ${b.index} — ${b.cuesFired} cue${b.cuesFired === 1 ? '' : 's'} (${startWall} – ${endWall})`;
    return `<g><title>${esc(tooltip)}</title><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${h.toFixed(2)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" /></g>`;
  }).join('');

  return `
    <svg
      viewBox="0 0 ${W} ${H}"
      preserveAspectRatio="none"
      width="100%"
      height="80"
      role="img"
      aria-label="Cue density chart — cue fires per fixed-width time bucket"
    >
      <rect x="0" y="0" width="${W}" height="${H}" fill="#f8f9fb" stroke="#e5e7eb" stroke-width="1" />
      ${barEls}
    </svg>
  `;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

/**
 * Render the post-show summary as a complete standalone HTML document.
 * Caller writes the returned string into a fresh window/tab and triggers
 * print (or the user clicks the toolbar's Print button). Sized for US Letter
 * portrait; auto-paginates with section breaks via @media print rules.
 *
 * @param log         the show log to summarize
 * @param slotNames   scene slot 0..99 → display name (or null for empty
 *                    slots). Same lookup the markdown / JSON exports use.
 *                    Caller can synthesize via
 *                    `library.slots.map(s => s?.meta.name ?? null)`.
 * @param opts        optional title and generatedAt override.
 *
 * Pure — same inputs always produce the same output (modulo `opts.generatedAt`
 * defaulting to `new Date()`). Smoke-testable.
 */
export function renderShowSummaryHtml(
  log: ShowLog,
  slotNames: ReadonlyArray<string | null>,
  opts: ShowSummaryHtmlOptions = {}
): string {
  const title = (opts.title ?? '').trim() || 'Show Summary';
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const generatedAtFriendly = new Date(generatedAt).toLocaleString();

  const stats = computeShowStats(log);
  const totalDur = totalShowDurationMs(log);
  const timeline = cueTimeline(log);
  const sections = sectionStats(log);
  const markers = log.entries
    .filter((e) => e.kind === 'marker' && Number.isFinite(e.firedAt) && e.firedAt >= 0)
    .sort((a, b) => a.firedAt - b.firedAt);

  // Empty-log fast path — same honest "no data" stub the markdown export
  // emits, but rendered in the document chrome so the operator can still
  // print/attach a meaningful sheet rather than a blank page.
  if (log.entries.length === 0 || stats.cuesFired + stats.markersDropped === 0) {
    return wrapDocument(
      title,
      generatedAtFriendly,
      `<div class="empty-state">
        <h2>No data yet</h2>
        <p>The Show Summary populates as cues fire and markers are dropped during a run.</p>
        <p class="dim">Press <span class="kbd">GO</span> to start the show, then come back here for the post-show breakdown.</p>
      </div>`
    );
  }

  const paceCuesPerMin =
    totalDur !== null && totalDur > 0 && stats.cuesFired > 0
      ? `${(stats.cuesFired / Math.max(1, totalDur / 60_000)).toFixed(1)} /min`
      : '—';

  // ---------- Headline stats grid ------------------------------------------
  const headlineRows: Array<[string, string, string?]> = [
    ['Total runtime', fmtTotalDuration(totalDur),
      'Wall-clock duration from the first cue fire to the most recent.'],
    ['Cues fired', String(stats.cuesFired),
      'Count of cue fires recorded in the show log.'],
    ['Markers', String(stats.markersDropped),
      'Manual operator markers dropped during the show.'],
    ['Avg gap', fmtGap(stats.avgGapMs),
      'Mean wall-clock interval between consecutive cue fires.'],
    ['Longest gap', fmtGap(stats.longestGapMs),
      'Longest wall-clock interval between two consecutive cue fires.'],
    ['First fire', stats.firstFireAt === null ? '—' : fmtWallClock(stats.firstFireAt),
      'Wall-clock time the first cue of the show fired.'],
    ['Last fire', stats.lastFireAt === null ? '—' : fmtWallClock(stats.lastFireAt),
      'Wall-clock time the most recent cue fired.'],
    ['Pace', paceCuesPerMin,
      'Cues fired per wall-clock minute, averaged over total runtime.'],
  ];
  const headlineHtml = headlineRows.map(([k, v, t]) =>
    `<div class="stat" title="${esc(t ?? '')}">
      <span class="stat-label">${esc(k)}</span>
      <span class="stat-value">${esc(v)}</span>
    </div>`
  ).join('');

  // ---------- Longest-gap pull quote ---------------------------------------
  let longestGapHtml = '';
  if (stats.longestGapMs !== null && stats.longestGapEndedAtId !== null) {
    const entry = log.entries.find((e) => e.id === stats.longestGapEndedAtId);
    if (entry) {
      const cueRef = entry.cueNumber
        ? ` cue <span class="mono">${esc(entry.cueNumber)}</span> —`
        : '';
      const sceneLabel = fmtSceneLabel(entry.sceneSlot, slotNames);
      const sceneSuffix =
        sceneLabel === '—' ? '' : ` <span class="dim mono">(${esc(sceneLabel)})</span>`;
      longestGapHtml = `
        <section class="longest-gap">
          <div class="kicker">Longest gap</div>
          <div class="callout">
            <span class="callout-amount mono">${esc(fmtGap(stats.longestGapMs))}</span>
            of stage time before${cueRef} ${esc(entry.label)}${sceneSuffix}
          </div>
          <div class="callout-note">
            Useful debrief signal: a long gap usually means a tech issue, applause break,
            or improvised section. Cross-check against operator markers below to confirm.
          </div>
        </section>`;
    }
  }

  // ---------- Pacing chart -------------------------------------------------
  // Hidden when fewer than two cue fires (no inter-cue gaps to plot).
  const pacingChartHtml = renderPacingChartSvg(log);
  const pacingLegendHtml = renderPacingLegendChips(log);
  const pacingSection = pacingChartHtml
    ? `<section class="pacing">
        <div class="kicker">Pacing — inter-cue gaps</div>
        ${pacingChartHtml}
        ${pacingLegendHtml}
      </section>`
    : '';

  // ---------- Top pacing dips (v1.23) -------------------------------------
  // Lists the worst-N inter-cue gaps in descending order. Rendered for shows
  // with at least two pacing dips so the panel doesn't duplicate the longest-
  // gap pull quote above. The first row always matches that pull quote;
  // rows 2..N capture the second / third / fourth / fifth-longest stretches.
  //
  // v1.24 — Each row also lists any operator markers that landed inside the
  // gap, sub-rowed beneath the gap line, so a printout reader can answer
  // "was this stretch flagged at the time?" without cross-referencing the
  // standalone Markers section. A row with no inside-markers renders just
  // the parent line; the marker rows are dim/italic so the parent line
  // stays the visual anchor of the row.
  let topGapsHtml = '';
  const topGaps = topLongestGaps(log, TOP_GAPS_DEFAULT_N);
  if (topGaps.length >= 2) {
    const rowsHtml = topGaps.map((row) => {
      const sceneLabel = fmtSceneLabel(row.sceneSlot, slotNames);
      const sceneSuffix =
        sceneLabel === '—' ? '' : `<span class="dim mono">${esc(sceneLabel)}</span>`;
      const sectionTag =
        row.cueCategory && row.cueCategory.length > 0
          ? `<span class="section-tag" style="background:${sectionColor(row.cueCategory)};${
              sectionColor(row.cueCategory) === SECTION_COLOR_NEUTRAL
                ? 'border:1px solid #4a5566;'
                : ''
            }">${esc(row.cueCategory)}</span>`
          : '';
      // Rank #1 gets the same amber emphasis the pull-quote uses, so the
      // visual identity is preserved across surfaces.
      const rankClass = row.rank === 1 ? 'top-gap-row top-gap-rank-1' : 'top-gap-row';
      const parentRow = `<tr class="${rankClass}">
        <td class="num dim">${row.rank}</td>
        <td class="num mono ${row.rank === 1 ? 'longest' : ''}">${esc(fmtGap(row.gapMs))}</td>
        <td class="mono">${esc(row.cueNumber ?? '—')}</td>
        <td>
          <div class="cue-label">${esc(row.label)}${sectionTag}</div>
        </td>
        <td>${sceneSuffix}</td>
      </tr>`;
      // v1.24 — gap-internal marker sub-rows. Each marker becomes a thin
      // continuation row that visually nests under the parent row. We use
      // the existing table grid so columns stay aligned with the header,
      // pushing the marker content into the rightmost three cells (cue / label
      // / scene) and using the leftmost two for indentation + the elapsed
      // timestamp at marker-drop time.
      const markerRowsHtml = row.markers.map((m) => {
        const elapsed = m.showElapsed >= 0 ? fmtTotalDuration(m.showElapsed) : '—';
        const noteHtml =
          m.note && m.note.length > 0
            ? ` <span class="dim italic">— ${esc(m.note)}</span>`
            : '';
        return `<tr class="top-gap-marker-row">
          <td class="num dim"></td>
          <td class="num mono dim">${esc(elapsed)}</td>
          <td class="dim mono">↳</td>
          <td class="dim">
            <span class="marker-pill">MARKER</span>
            <span>${esc(m.label)}</span>${noteHtml}
          </td>
          <td></td>
        </tr>`;
      }).join('');
      return parentRow + markerRowsHtml;
    }).join('');
    topGapsHtml = `
      <section class="top-gaps">
        <h2>Top pacing dips
          <span class="h2-meta">${topGaps.length} longest gap${topGaps.length === 1 ? '' : 's'}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th class="num">#</th>
              <th class="num">Gap</th>
              <th>Cue</th>
              <th>Label</th>
              <th>Scene</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <p class="footnote italic">
          Top inter-cue stretches in descending order. Operator markers dropped
          inside a gap are nested beneath that row (when present) so a stretch
          flagged at the time — "Set break", "Crowd cheer", a tech note —
          reads as the explanation right next to the duration.
        </p>
      </section>`;
  }

  // ---------- Top tight clusters (v1.26) -----------------------------------
  // Symmetric counterpart to "Top pacing dips" above: the *tightest* inter-cue
  // gaps in ascending order. The pacing-dip panel surfaces stretches where the
  // operator was waiting; this one surfaces moments where they were on a
  // knife-edge — and, just as importantly, the morning-after place where an
  // accidental double-press of GO becomes visually obvious (a 0.3s gap where
  // the cue sheet calls for 5s is exactly the symptom). Suppression rule
  // mirrors the dips panel: render only with two-or-more gap rows so a single-
  // row mini-table doesn't masquerade as a meaningful debrief signal. Sub-row
  // marker annotation matches the dips renderer for shape parity (rare in
  // practice — a sub-second gap rarely contains a marker drop — but when it
  // happens it's a useful clue, e.g. "0.4s before cue 5.3 with a 'Marker?'
  // drop inside" reads as a possible accidental double-fire on its own).
  let topTightGapsHtml = '';
  const topTightGaps = topShortestGaps(log, TOP_SHORTEST_GAPS_DEFAULT_N);
  if (topTightGaps.length >= 2) {
    const rowsHtml = topTightGaps.map((row) => {
      const sceneLabel = fmtSceneLabel(row.sceneSlot, slotNames);
      const sceneSuffix =
        sceneLabel === '—' ? '' : `<span class="dim mono">${esc(sceneLabel)}</span>`;
      const sectionTag =
        row.cueCategory && row.cueCategory.length > 0
          ? `<span class="section-tag" style="background:${sectionColor(row.cueCategory)};${
              sectionColor(row.cueCategory) === SECTION_COLOR_NEUTRAL
                ? 'border:1px solid #4a5566;'
                : ''
            }">${esc(row.cueCategory)}</span>`
          : '';
      // Rank #1 gets a blue emphasis (vs. the amber of the pacing-dips
      // panel) so the two top-N panels read as a clearly-distinguished
      // pair on paper — long-gap stories are amber, tight-cluster
      // stories are blue.
      const rankClass = row.rank === 1 ? 'top-tight-row top-tight-rank-1' : 'top-tight-row';
      const parentRow = `<tr class="${rankClass}">
        <td class="num dim">${row.rank}</td>
        <td class="num mono ${row.rank === 1 ? 'tightest' : ''}">${esc(fmtGap(row.gapMs))}</td>
        <td class="mono">${esc(row.cueNumber ?? '—')}</td>
        <td>
          <div class="cue-label">${esc(row.label)}${sectionTag}</div>
        </td>
        <td>${sceneSuffix}</td>
      </tr>`;
      // Marker sub-rows — same nested rendering as the pacing-dips panel,
      // since both panels share the LongestGapRow shape. We re-use the
      // top-gap-marker-row CSS class (one shared style, no class explosion)
      // and the row's parent class is enough to scope visual differences.
      const markerRowsHtml = row.markers.map((m) => {
        const elapsed = m.showElapsed >= 0 ? fmtTotalDuration(m.showElapsed) : '—';
        const noteHtml =
          m.note && m.note.length > 0
            ? ` <span class="dim italic">— ${esc(m.note)}</span>`
            : '';
        return `<tr class="top-gap-marker-row">
          <td class="num dim"></td>
          <td class="num mono dim">${esc(elapsed)}</td>
          <td class="dim mono">↳</td>
          <td class="dim">
            <span class="marker-pill">MARKER</span>
            <span>${esc(m.label)}</span>${noteHtml}
          </td>
          <td></td>
        </tr>`;
      }).join('');
      return parentRow + markerRowsHtml;
    }).join('');
    topTightGapsHtml = `
      <section class="top-tight-gaps">
        <h2>Top tight clusters
          <span class="h2-meta">${topTightGaps.length} tightest gap${topTightGaps.length === 1 ? '' : 's'}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th class="num">#</th>
              <th class="num">Gap</th>
              <th>Cue</th>
              <th>Label</th>
              <th>Scene</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <p class="footnote italic">
          Tightest inter-cue stretches in ascending order. A near-zero outlier
          here often means an accidental double-press of GO — worth
          cross-checking against the cue sheet. Otherwise these are the show's
          hardest-working moments, where the operator was firing cues in rapid
          succession.
        </p>
      </section>`;
  }

  // ---------- Top markers used (v1.25) -------------------------------------
  // Symmetric to "Top pacing dips" above: tells the operator which marker
  // labels they reached for most. A label dropped six times tells two stories
  // — what mattered enough to flag, and which preset chips actually got used.
  // Hidden when the show has no markers (or only blank-label markers); the
  // panel would only render an empty table otherwise.
  let topMarkersHtml = '';
  const topMarkers = topMarkerLabels(log, TOP_MARKERS_DEFAULT_N);
  if (topMarkers.length > 0) {
    const rowsHtml = topMarkers.map((row) => {
      const rankClass = row.rank === 1 ? 'top-marker-row top-marker-rank-1' : 'top-marker-row';
      const lastDropElapsed =
        row.lastShowElapsed >= 0 ? fmtTotalDuration(row.lastShowElapsed) : '—';
      const noteHtml =
        row.lastNote && row.lastNote.length > 0
          ? `<div class="cue-note dim italic">${esc(row.lastNote)}</div>`
          : '';
      // The count cell is the visual anchor of the row — same amber accent as
      // the top-pacing-dip rank-1 row keeps the two panels feeling like a
      // matched pair on the printout.
      return `<tr class="${rankClass}">
        <td class="num dim">${row.rank}</td>
        <td class="num mono ${row.rank === 1 ? 'longest' : ''}">${row.count}×</td>
        <td>
          <div class="cue-label">
            <span class="marker-pill">MARKER</span>
            <span>${esc(row.label)}</span>
          </div>
          ${noteHtml}
        </td>
        <td class="num mono">${esc(lastDropElapsed)}</td>
        <td class="num mono">${esc(fmtWallClock(row.lastFiredAt))}</td>
      </tr>`;
    }).join('');
    topMarkersHtml = `
      <section class="top-markers">
        <h2>Top markers used
          <span class="h2-meta">${topMarkers.length} label${topMarkers.length === 1 ? '' : 's'}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th class="num">#</th>
              <th class="num">Drops</th>
              <th>Label</th>
              <th class="num">Last drop (elapsed)</th>
              <th class="num">Last drop (wall)</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <p class="footnote italic">
          Most-used marker labels in descending order. The "last drop" columns
          point to the most recent time each label was used — a label that
          fired six times but stopped early in the show reads differently than
          one that recurred all the way through.
        </p>
      </section>`;
  }

  // ---------- Pacing distribution (v1.27) ---------------------------------
  // Observed-percentile decomposition of the inter-cue gap distribution.
  // Same numbers the modal panel surfaces; rendered on paper as a small
  // single-row table (one cell per percentile + an IQR cell on the right)
  // so a binder reader can scan the show's pacing fingerprint without
  // re-deriving it from the timeline.
  //
  // Suppressed when the show has fewer than two inter-cue gaps (a single
  // observed gap collapses every percentile to the same value, so the
  // panel would just print five copies of one number).
  let pacingDistHtml = '';
  {
    const dist = gapPercentiles(log, GAP_PERCENTILES_DEFAULT);
    if (dist.count >= 2 && dist.rows.length > 0) {
      const cellsHtml = dist.rows
        .map((r) => {
          const label = Number.isInteger(r.p) ? `p${r.p}` : `p${r.p}`;
          return `<td class="num">
            <div class="pct-label">${esc(label)}</div>
            <div class="pct-value mono">${esc(fmtGap(r.gapMs))}</div>
          </td>`;
        })
        .join('');
      const iqrCellHtml =
        dist.iqrMs !== null
          ? `<td class="num pct-iqr">
              <div class="pct-label">IQR</div>
              <div class="pct-value mono">${esc(fmtGap(dist.iqrMs))}</div>
            </td>`
          : '';
      // v1.32 — variability triple (std-dev + CV) below the percentile row.
      // Std-dev is sensitive to every observation (vs. the IQR's middle-half
      // window); CV is dimensionless so cross-show comparison reads cleanly
      // without normalizing tempo by hand. Rendered as a small key:value
      // sub-row under the percentile table so a binder reader gets the
      // pacing-shape fingerprint AND the variability index in the same
      // panel. Suppressed entirely when std-dev is null (degenerate
      // <2-gap case where the percentile row would already be missing).
      let variabilityRowHtml = '';
      if (dist.stdDevMs !== null) {
        const stdDevCell = `<td class="num pct-stddev">
            <div class="pct-label">Std dev</div>
            <div class="pct-value mono">${esc(fmtGap(dist.stdDevMs))}</div>
          </td>`;
        const cvCell =
          dist.coefficientOfVariation !== null
            ? `<td class="num pct-cv">
                <div class="pct-label">CV</div>
                <div class="pct-value mono">${esc(fmtCv(dist.coefficientOfVariation))}</div>
              </td>`
            : '';
        // v1.38 — MAD cell. Most-robust dispersion measure on the panel
        // (50% breakdown), pairing with stdDev / CV (sensitive) and IQR
        // (moderately robust) to give a three-tier dispersion read on
        // paper. Sits at the right edge of the variability sub-row so
        // a binder reader scans the panel left-to-right in increasing
        // outlier-robustness order: Std dev → CV → MAD.
        const madCell =
          dist.madMs !== null
            ? `<td class="num pct-mad">
                <div class="pct-label">MAD</div>
                <div class="pct-value mono">${esc(fmtGap(dist.madMs))}</div>
              </td>`
            : '';
        variabilityRowHtml = `
          <table class="pct-table pct-variability">
            <tr>${stdDevCell}${cvCell}${madCell}</tr>
          </table>`;
      }
      pacingDistHtml = `
        <section class="pacing-dist">
          <h2>Pacing distribution
            <span class="h2-meta">${dist.count} gap${dist.count === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table">
            <tr>${cellsHtml}${iqrCellHtml}</tr>
          </table>${variabilityRowHtml}
          <p class="footnote italic">
            Observed-percentile fingerprint of inter-cue gaps. p50 is the
            median; the p25 → p75 spread (the IQR) tells how concentrated
            the show's pacing was. A heavy p90 / p99 tail surfaces long
            stretches the average alone hides. Each cell is a real observed
            gap from the show — picked nearest-rank, lower-middle.
            Std dev / CV close the variability picture: std-dev is sensitive
            to every observed gap (not just the percentile picks), and the
            coefficient of variation (std-dev ÷ mean) is dimensionless so
            you can compare it across shows of different overall tempo.
            MAD (median absolute deviation from the median) is the most
            robust dispersion measure here — half the gaps would have to
            be outliers before it shifted noticeably, so it reads as
            "what does a typical gap deviation look like?" even on shows
            where one or two long gaps blow out the std-dev.
          </p>
        </section>`;
    }
  }

  // ---------- Cue density over time (v1.30) --------------------------------
  // Sister panel to the pacing distribution above. Where the percentile fingerprint
  // captures the *shape* of the show's pacing, the density chart captures its
  // *evolution*: front-loaded vs back-loaded vs even. Hidden when the show
  // had only a single bucket *and* a single cue (1 fire in 1 bucket conveys
  // nothing the timeline below doesn't already).
  let cueDensityHtml = '';
  {
    const density = cueDensityBuckets(
      log,
      typeof opts.densityBucketMs === 'number' && Number.isFinite(opts.densityBucketMs) && opts.densityBucketMs > 0
        ? opts.densityBucketMs
        : CUE_DENSITY_DEFAULT_BUCKET_MS
    );
    const worthShowing =
      density.peakIndex !== null && (density.count >= 2 || density.totalCues >= 2);
    if (worthShowing) {
      const peak = density.buckets[density.peakIndex!];
      const bucketMins = density.bucketMs / 60_000;
      const bucketLabel = Number.isInteger(bucketMins)
        ? `${bucketMins}-min`
        : `${bucketMins.toFixed(1)}-min`;
      const meanStr =
        density.meanCuesPerBucket === null
          ? '—'
          : density.meanCuesPerBucket.toFixed(2);
      // v1.31 — Run-length decomposition over the bucket series. Surfaces
      // the longest *consecutive non-empty* and longest *consecutive empty*
      // bucket stretches as a second meta row between the peak callout and
      // the footnote, mirroring the markdown export's >=2 threshold rule:
      // the single-bucket peak is already in the headline above, so a
      // 1-bucket run conveys nothing new — only multi-bucket stretches earn
      // the extra line. Both polarities share the row when both qualify;
      // when only one qualifies the row degrades gracefully to a single
      // span. When neither qualifies, the row is suppressed entirely so
      // the panel doesn't accumulate empty chrome.
      const runs = densityRunLengths(density);
      const runActiveWorth = runs.longestActiveRun >= 2;
      const runQuietWorth = runs.longestQuietRun >= 2;
      let runLine = '';
      if (runActiveWorth || runQuietWorth) {
        const parts: string[] = [];
        if (runActiveWorth) {
          parts.push(
            `<span>longest active stretch ${runs.longestActiveRun} bucket${runs.longestActiveRun === 1 ? '' : 's'} (${runs.longestActiveRunCues} cue${runs.longestActiveRunCues === 1 ? '' : 's'})</span>`
          );
        }
        if (runQuietWorth) {
          parts.push(
            `<span>longest dead-air ${runs.longestQuietRun} bucket${runs.longestQuietRun === 1 ? '' : 's'}</span>`
          );
        }
        runLine = `
          <div class="pacing-meta">
            ${parts.join('\n            <span class="dim">·</span>\n            ')}
          </div>`;
      }
      cueDensityHtml = `
        <section class="cue-density">
          <h2>Cue density over time
            <span class="h2-meta">${bucketLabel} buckets · peak ${peak.cuesFired} in bucket ${peak.index}</span>
          </h2>
          ${renderCueDensitySvg(density.buckets, density.peakIndex)}
          <div class="pacing-meta">
            <span>${density.totalCues} cues</span>
            <span class="dim">·</span>
            <span>${density.count} bucket${density.count === 1 ? '' : 's'}</span>
            <span class="dim">·</span>
            <span>mean ${meanStr}/bucket</span>
            <span class="dim">·</span>
            <span>peak bucket ${peak.index} (${esc(fmtWallClock(peak.startFiredAt))} – ${esc(fmtWallClock(peak.endFiredAt))})</span>
          </div>${runLine}
          <p class="footnote italic">
            Cue activity bucketed into fixed wall-clock windows starting at the
            first cue fire. Each bar = one window; height = cues fired in that
            window. The amber-stroked bar is the peak. Empty buckets are
            preserved (an empty stretch between busy ones is itself a story —
            transitions, applause, or a tech delay).
          </p>
        </section>`;
    }
  }

  // ---------- Pacing trend (v1.41) -----------------------------------------
  // Linear-regression slope of inter-cue gaps over cue index. Where the
  // pacing-distribution panel above captures pacing *shape* (median, IQR,
  // p99 tail) and the cue-density panel captures pacing *evolution* (front-
  // loaded vs back-loaded as raw counts), this panel captures pacing
  // *direction* — was the show speeding up or slowing down over time? The
  // operator-readable badge ('Accelerating' / 'Decelerating' / 'Steady')
  // surfaces at the top of the panel so a binder reader scans direction
  // first; slope, r², and gap count follow as supporting numbers.
  // Suppressed when the helper returns `direction === 'insufficient'` (the
  // show didn't have enough cue fires to support a regression — fewer than
  // PACING_TREND_MIN_GAPS gaps).
  let pacingTrendHtml = '';
  {
    const trend = pacingTrend(log);
    if (trend.direction !== 'insufficient') {
      const badge =
        trend.direction === 'accelerating'
          ? 'Accelerating'
          : trend.direction === 'decelerating'
          ? 'Decelerating'
          : 'Steady';
      // Badge color follows the convention from the rest of the doc — amber
      // for the "interesting" cases (accelerating / decelerating signals a
      // direction the operator might want to know about), neutral for the
      // null-result steady case. Class names are stable so smoke tests can
      // pin them down without parsing inline color.
      const badgeClass =
        trend.direction === 'steady'
          ? 'pacing-trend-badge pacing-trend-steady'
          : 'pacing-trend-badge pacing-trend-active';
      const slopeStr = fmtPacingTrend(trend.slopeMsPerCue);
      const rSqStr =
        trend.rSquared === null ? '—' : trend.rSquared.toFixed(2);
      const explain =
        trend.direction === 'accelerating'
          ? 'Cues fired closer together as the show went on (gaps shrinking).'
          : trend.direction === 'decelerating'
          ? 'Cues fired farther apart as the show went on (gaps growing).'
          : 'No clear directional trend in cue pacing across the show.';
      pacingTrendHtml = `
        <section class="pacing-trend">
          <h2>Pacing trend
            <span class="h2-meta">${trend.count} gap${trend.count === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table pct-trend">
            <tr>
              <td class="num pct-trend-direction">
                <div class="pct-label">Direction</div>
                <div class="pct-value mono"><span class="${badgeClass}">${esc(badge)}</span></div>
              </td>
              <td class="num pct-trend-slope">
                <div class="pct-label">Slope</div>
                <div class="pct-value mono">${esc(slopeStr)}</div>
              </td>
              <td class="num pct-trend-rsq">
                <div class="pct-label">r²</div>
                <div class="pct-value mono">${esc(rSqStr)}</div>
              </td>
            </tr>
          </table>
          <p class="footnote italic">
            ${esc(explain)} The slope is a least-squares linear fit through
            the inter-cue gap series — positive = gaps growing (decelerating);
            negative = gaps shrinking (accelerating). r² in [0, 1] measures
            how cleanly the gaps follow the line; a noisy or balanced show
            classifies as "Steady" regardless of slope sign.
          </p>
        </section>`;
    }
  }

  // ---------- Pacing trend leaderboard (v1.43) -----------------------------
  // Picks the most-accelerating and most-decelerating sections out of the
  // per-section trends. Where the global v1.41 trend asks "did the show
  // speed up or slow down?" the leaderboard tells the operator *which
  // section* drove the show's directional shift most strongly.
  // Suppressed when no section is eligible for ranking (every section
  // steady or insufficient — the panel would have nothing to show).
  let pacingTrendLeaderboardHtml = '';
  {
    const lb = pacingTrendLeaderboard(sections);
    if (
      lb.eligibleSections > 0 &&
      (lb.mostAccelerating !== null || lb.mostDecelerating !== null)
    ) {
      const renderRow = (
        label: string,
        row: typeof lb.mostAccelerating
      ): string => {
        if (row === null) {
          return `
            <tr>
              <td class="num pct-leader-label">${esc(label)}</td>
              <td class="num pct-leader-section" colspan="4">—</td>
            </tr>`;
        }
        const slopeStr = fmtPacingTrend(row.slopeMsPerCue);
        const rSqStr =
          row.rSquared === null ? '—' : row.rSquared.toFixed(2);
        const badgeClass =
          row.direction === 'accelerating'
            ? 'pacing-trend-badge pacing-trend-active'
            : 'pacing-trend-badge pacing-trend-active';
        const badge =
          row.direction === 'accelerating' ? 'Accelerating' : 'Decelerating';
        return `
            <tr>
              <td class="num pct-leader-label">${esc(label)}</td>
              <td class="num pct-leader-section">${esc(row.sectionName)}</td>
              <td class="num pct-leader-direction"><span class="${badgeClass}">${esc(badge)}</span></td>
              <td class="num pct-leader-slope mono">${esc(slopeStr)}</td>
              <td class="num pct-leader-rsq mono">${esc(rSqStr)}</td>
            </tr>`;
      };
      pacingTrendLeaderboardHtml = `
        <section class="pacing-trend-leaderboard">
          <h2>Pacing trend leaderboard
            <span class="h2-meta">${lb.eligibleSections} eligible section${lb.eligibleSections === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table pct-leaderboard">
            <thead>
              <tr>
                <th class="num">&nbsp;</th>
                <th class="num">Section</th>
                <th class="num">Direction</th>
                <th class="num">Slope</th>
                <th class="num">r²</th>
              </tr>
            </thead>
            <tbody>
              ${renderRow('Most accelerating', lb.mostAccelerating)}
              ${renderRow('Most decelerating', lb.mostDecelerating)}
            </tbody>
          </table>
          <p class="footnote italic">
            The leaderboard ranks the per-section pacing trends by absolute
            slope. Picks point at the section whose intra-section gaps
            shrank fastest (most accelerating) or grew fastest (most
            decelerating). Steady and insufficient sections are excluded
            from ranking. Tie-break: first-fire order.
          </p>
        </section>`;
    }
  }

  // ---------- Pacing halves (v1.44) ----------------------------------------
  // Splits the inter-cue gap series at the midpoint (by gap index) and
  // compares the median gap of each half. Where the v1.41 trend captures
  // pacing direction as a single signed slope (assumes smooth drift), the
  // halves comparison captures the same question through a step lens —
  // first-half typical pace vs second-half typical pace, with a single
  // signed delta. The two metrics genuinely disagree on shows with non-
  // linear pacing (the design point). Suppressed when fewer than
  // PACING_HALVES_MIN_GAPS gaps (the helper returns
  // direction='insufficient' in that branch — no signal worth surfacing).
  let pacingHalvesHtml = '';
  {
    const halves = pacingHalves(log);
    if (halves.direction !== 'insufficient') {
      const badge =
        halves.direction === 'sped-up'
          ? 'Sped up'
          : halves.direction === 'slowed-down'
          ? 'Slowed down'
          : 'Even';
      // Badge color follows the same convention as the v1.41 panel — amber
      // for the "interesting" cases (sped-up / slowed-down signals a step
      // the operator might want to know about), neutral for the null-result
      // even case. Class names are stable so smoke tests can pin them down
      // without parsing inline color.
      const badgeClass =
        halves.direction === 'even'
          ? 'pacing-trend-badge pacing-trend-steady'
          : 'pacing-trend-badge pacing-trend-active';
      const firstStr =
        halves.firstHalf.medianGapMs === null
          ? '—'
          : fmtGap(halves.firstHalf.medianGapMs);
      const secondStr =
        halves.secondHalf.medianGapMs === null
          ? '—'
          : fmtGap(halves.secondHalf.medianGapMs);
      const deltaStr = fmtPacingHalvesDelta(halves.deltaMs);
      const explain =
        halves.direction === 'sped-up'
          ? 'Cues fired closer together in the second half (median gap shrunk).'
          : halves.direction === 'slowed-down'
          ? 'Cues fired farther apart in the second half (median gap grew).'
          : 'Halves were paced indistinguishably (median delta below tolerance).';
      pacingHalvesHtml = `
        <section class="pacing-halves">
          <h2>Pacing halves
            <span class="h2-meta">${halves.count} gap${halves.count === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table pct-halves">
            <tr>
              <td class="num pct-halves-direction">
                <div class="pct-label">Direction</div>
                <div class="pct-value mono"><span class="${badgeClass}">${esc(badge)}</span></div>
              </td>
              <td class="num pct-halves-first">
                <div class="pct-label">First half (${halves.firstHalf.count} gap${halves.firstHalf.count === 1 ? '' : 's'})</div>
                <div class="pct-value mono">${esc(firstStr)}</div>
              </td>
              <td class="num pct-halves-second">
                <div class="pct-label">Second half (${halves.secondHalf.count} gap${halves.secondHalf.count === 1 ? '' : 's'})</div>
                <div class="pct-value mono">${esc(secondStr)}</div>
              </td>
              <td class="num pct-halves-delta">
                <div class="pct-label">Δ median</div>
                <div class="pct-value mono">${esc(deltaStr)}</div>
              </td>
            </tr>
          </table>
          <p class="footnote italic">
            ${esc(explain)} The halves comparison splits the inter-cue gap
            series at the midpoint by gap index (not wall-clock time), then
            compares the median gap of each half — the same direction
            question the trend panel above asks, answered through a step
            lens rather than a regression slope. The two metrics
            intentionally disagree on shows with non-linear pacing.
          </p>
        </section>`;
    }
  }

  // ---------- Pacing thirds (v1.45) ----------------------------------------
  // Splits the inter-cue gap series into three equal slices (by gap index)
  // and compares the median gap of each third. Where the v1.44 halves
  // comparison reduces the show to a single before/after step, the thirds
  // comparison resolves three-act structures the halves can't see — a
  // peak-middle show (slow open, busy middle, slow end) reads 'even' on
  // halves but 'peak-middle' on thirds; a saggy-middle show reads 'even'
  // on halves but 'saggy-middle' on thirds. Suppressed when fewer than
  // PACING_THIRDS_MIN_GAPS gaps (the helper returns
  // direction='insufficient' in that branch — no signal worth surfacing).
  let pacingThirdsHtml = '';
  {
    const thirds = pacingThirds(log);
    if (thirds.direction !== 'insufficient') {
      const badge =
        thirds.direction === 'accelerating'
          ? 'Accelerating'
          : thirds.direction === 'decelerating'
          ? 'Decelerating'
          : thirds.direction === 'peak-middle'
          ? 'Peak middle'
          : thirds.direction === 'saggy-middle'
          ? 'Saggy middle'
          : thirds.direction === 'mixed'
          ? 'Mixed'
          : 'Even';
      // Badge color follows the same convention as the v1.41 / v1.44 panels
      // — the active class for the "interesting" cases (any non-even
      // direction signals a shape the operator might want to know about),
      // neutral for the null-result even case. Class names are stable so
      // smoke tests can pin them down without parsing inline color.
      const badgeClass =
        thirds.direction === 'even'
          ? 'pacing-trend-badge pacing-trend-steady'
          : 'pacing-trend-badge pacing-trend-active';
      const firstStr =
        thirds.firstThird.medianGapMs === null
          ? '—'
          : fmtGap(thirds.firstThird.medianGapMs);
      const middleStr =
        thirds.middleThird.medianGapMs === null
          ? '—'
          : fmtGap(thirds.middleThird.medianGapMs);
      const lastStr =
        thirds.lastThird.medianGapMs === null
          ? '—'
          : fmtGap(thirds.lastThird.medianGapMs);
      const middleDeltaStr = fmtPacingThirdsDelta(thirds.middleDeltaMs);
      const lastDeltaStr = fmtPacingThirdsDelta(thirds.lastDeltaMs);
      const netDeltaStr = fmtPacingThirdsDelta(thirds.deltaMs);
      const explain =
        thirds.direction === 'accelerating'
          ? 'Gaps tightened across both transitions — the show wound up.'
          : thirds.direction === 'decelerating'
          ? 'Gaps loosened across both transitions — the show wound down.'
          : thirds.direction === 'peak-middle'
          ? 'Middle third paced fastest, with slower opens and closes (low U).'
          : thirds.direction === 'saggy-middle'
          ? 'Middle third paced slowest, with tighter opens and closes (high U).'
          : thirds.direction === 'mixed'
          ? 'Adjacent transitions disagreed — pacing shifted but didn’t fit a single shape.'
          : 'Thirds were paced indistinguishably (max-min within tolerance).';
      pacingThirdsHtml = `
        <section class="pacing-thirds">
          <h2>Pacing thirds
            <span class="h2-meta">${thirds.count} gap${thirds.count === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table pct-thirds">
            <tr>
              <td class="num pct-thirds-direction">
                <div class="pct-label">Direction</div>
                <div class="pct-value mono"><span class="${badgeClass}">${esc(badge)}</span></div>
              </td>
              <td class="num pct-thirds-first">
                <div class="pct-label">First third (${thirds.firstThird.count} gap${thirds.firstThird.count === 1 ? '' : 's'})</div>
                <div class="pct-value mono">${esc(firstStr)}</div>
              </td>
              <td class="num pct-thirds-middle">
                <div class="pct-label">Middle (${thirds.middleThird.count} gap${thirds.middleThird.count === 1 ? '' : 's'})</div>
                <div class="pct-value mono">${esc(middleStr)}</div>
              </td>
              <td class="num pct-thirds-last">
                <div class="pct-label">Last third (${thirds.lastThird.count} gap${thirds.lastThird.count === 1 ? '' : 's'})</div>
                <div class="pct-value mono">${esc(lastStr)}</div>
              </td>
            </tr>
            <tr class="pct-thirds-deltas">
              <td class="num pct-thirds-middle-delta">
                <div class="pct-label">Δ first→middle</div>
                <div class="pct-value mono">${esc(middleDeltaStr)}</div>
              </td>
              <td class="num pct-thirds-last-delta">
                <div class="pct-label">Δ middle→last</div>
                <div class="pct-value mono">${esc(lastDeltaStr)}</div>
              </td>
              <td class="num pct-thirds-net-delta" colspan="2">
                <div class="pct-label">Net Δ first→last</div>
                <div class="pct-value mono">${esc(netDeltaStr)}</div>
              </td>
            </tr>
          </table>
          <p class="footnote italic">
            ${esc(explain)} The thirds comparison splits the inter-cue gap
            series into three equal slices by gap index (not wall-clock
            time), then compares the median gap of each third. Resolves
            three-act structures the v1.44 halves comparison can't see — a
            peak-middle or saggy-middle show reads 'even' on halves but
            shape-classified here.
          </p>
        </section>`;
    }
  }

  // Monotonic pacing streaks (v1.46) — local-pattern complement to the
  // v1.41 trend / v1.44 halves / v1.45 thirds aggregates. Surfaces the
  // longest stretch of cues where pacing pushed in one direction
  // without reversing. Hidden when neither polarity reaches length 2.
  let pacingStreaksHtml = '';
  {
    const streaks = pacingMonotonicStreaks(log);
    const inc = streaks.longestIncreasingGaps;
    const dec = streaks.longestDecreasingGaps;
    if (inc >= 2 || dec >= 2) {
      const incCueCount = inc >= 2 ? inc + 1 : 0;
      const decCueCount = dec >= 2 ? dec + 1 : 0;
      const incCell =
        inc >= 2
          ? `${inc} gap${inc === 1 ? '' : 's'} (${incCueCount} cues)`
          : '—';
      const decCell =
        dec >= 2
          ? `${dec} gap${dec === 1 ? '' : 's'} (${decCueCount} cues)`
          : '—';
      // Footnote — same wording the markdown export uses so a reader
      // following both surfaces sees identical prose.
      let explain: string;
      if (inc > dec) {
        explain = `Longest sustained slow-down: ${inc} gaps in a row each longer than the previous.`;
      } else if (dec > inc) {
        explain = `Longest sustained speed-up: ${dec} gaps in a row each shorter than the previous.`;
      } else {
        explain = `Longest sustained drift: ${inc} gaps in each direction.`;
      }
      // Active-class colors only the polarity that actually qualified;
      // a tied show colors both. Reuses the trend / halves / thirds
      // active-vs-steady palette so a reader cross-referencing the
      // direction panels sees consistent visual vocabulary.
      const incClass = inc >= 2 ? 'pacing-trend-badge pacing-trend-active' : 'pacing-trend-badge pacing-trend-steady';
      const decClass = dec >= 2 ? 'pacing-trend-badge pacing-trend-active' : 'pacing-trend-badge pacing-trend-steady';
      pacingStreaksHtml = `
        <section class="pacing-streaks">
          <h2>Monotonic pacing streaks
            <span class="h2-meta">${streaks.count} gap${streaks.count === 1 ? '' : 's'}</span>
          </h2>
          <table class="pct-table pct-streaks">
            <tr>
              <td class="num pct-streaks-decel">
                <div class="pct-label">Longest deceleration</div>
                <div class="pct-value mono"><span class="${incClass}">${esc(incCell)}</span></div>
              </td>
              <td class="num pct-streaks-accel">
                <div class="pct-label">Longest acceleration</div>
                <div class="pct-value mono"><span class="${decClass}">${esc(decCell)}</span></div>
              </td>
            </tr>
          </table>
          <p class="footnote italic">
            ${esc(explain)} Walks the inter-cue gap series pairwise and
            finds the longest run of consecutive gaps that all moved in
            the same direction without reversing. Local-pattern
            complement to the v1.41 trend / v1.44 halves / v1.45 thirds
            aggregates — captures sustained directional pushes those
            metrics can blur into the average.
          </p>
        </section>`;
    }
  }

  // ---------- Section breakdown --------------------------------------------
  // Mirrors the modal's panel: hidden for single-section / empty shows, where
  // the breakdown would just restate the headline grid.
  let sectionHtml = '';
  if (sections.length >= 2) {
    const rows = sections.map((sec) => {
      const swatchOutline =
        sectionColor(sec.unsectioned ? null : sec.name) === SECTION_COLOR_NEUTRAL
          ? 'border:1px solid #4a5566;'
          : '';
      const nameCell = sec.unsectioned
        ? `<span class="dim italic">${esc(sec.name)}</span>`
        : `<span class="section-pill">
            <span class="section-swatch" style="background:${sectionColor(sec.name)};${swatchOutline}" aria-hidden="true"></span>
            <span class="mono">${esc(sec.name)}</span>
          </span>`;
      return `<tr>
        <td>${nameCell}</td>
        <td class="num">${sec.cuesFired}</td>
        <td class="num" title="Wall-clock from this section's first fire to its last fire.">
          ${esc(sec.runtimeMs > 0 ? fmtGap(sec.runtimeMs) : '—')}
        </td>
        <td class="num" title="Mean interval between consecutive cue fires within this section.">
          ${esc(fmtGap(sec.avgGapMs))}
        </td>
        <td class="num" title="Median (p50) interval between consecutive cue fires within this section. More robust than the mean to a single outlier gap.">
          ${esc(fmtGap(sec.medianGapMs))}
        </td>
        <td class="num" title="Tightest (shortest) interval between two consecutive fires within this section. Pairs with longest below — close together = paced evenly; wide spread = a single outlier dominated.">
          ${esc(fmtGap(sec.shortestGapMs))}
        </td>
        <td class="num" title="Longest interval between two consecutive fires within this section.">
          ${esc(fmtGap(sec.longestGapMs))}
        </td>
        <td class="num" title="Pacing variability index — coefficient of variation (population stdDev ÷ mean) over this section's intra-section gap pool. Dimensionless, so a section with a fast pace and a section with a slow pace can be compared on equal footing. 0.2–0.4 = tightly-paced, 0.5–1.0 = typical, > 1.0 = wildly variable.">
          ${esc(fmtCv(sec.coefficientOfVariation))}
        </td>
        <td class="num" title="Inter-quartile range (p75 − p25) over this section's intra-section gap pool. Robust outlier-immune dispersion read — pairs with CV (which is sensitive to every observation). Small IQR + fat CV = tight middle with one outlier; wide IQR + small CV = evenly spread across the dynamic range.">
          ${esc(fmtGap(sec.iqrGapMs))}
        </td>
        <td class="num pct-mad" title="Median Absolute Deviation — most-robust dispersion read (50% breakdown point) over this section's intra-section gap pool. The typical absolute distance any single gap sits from the section's own median pace. Pairs with CV (sensitive to every observation) and IQR (moderately robust) — together they fingerprint the section's outlier shape. Six tight 100ms gaps + one 10s outlier produces MAD = 0 but stdDev > 1s, which is the design point of having both.">
          ${esc(fmtGap(sec.madGapMs))}
        </td>
        <td class="num" title="Per-section pacing trend — least-squares linear fit through this section's intra-section gap series. Direction reads as accelerating (gaps shrinking), decelerating (gaps growing), or steady (no significant slope). Sections with fewer than 4 cue fires render '—' (insufficient sample for a meaningful regression). Pairs with the global pacing-trend section above to drill into which section drove the show's overall direction.">
          ${esc(fmtSectionTrendCell(sec.pacingTrend))}
        </td>
        <td class="num pct-halves" title="Per-section pacing halves — splits the section's intra-section gap series at the midpoint by gap index (NOT wall-clock time) and compares the median gap of each half. Direction reads as sped-up (second half tighter), slowed-down (second half looser), or even (delta below tolerance). Sections with fewer than 5 cue fires render '—' (insufficient sample). Pairs with the trend column to its left through a different lens — the trend is a regression slope (assumes smooth drift), the halves comparison is a step (no smoothness assumption); the two metrics intentionally disagree on sections with non-linear pacing.">
          ${esc(fmtSectionHalvesCell(sec.pacingHalves))}
        </td>
        <td class="num pct-streaks" title="Per-section monotonic streaks — longest strictly-increasing run (↑, sustained deceleration without reversal) and longest strictly-decreasing run (↓, sustained acceleration without reversal) within this section, in gap-units. Section-level analog of the global v1.46 monotonic-streaks panel; pairs with the trend column to its left as the local-pattern complement to the regression slope. Sections where neither polarity reaches length 2 render '—' (no run is just a single gap with no neighbor in the same direction). Strict monotonicity required — a flat gap-pair ends both polarities, so an all-equal-gap section renders '—' even on a long gap pool.">
          ${esc(fmtSectionStreaksCell(sec.pacingMonotonicStreaks))}
        </td>
        <td class="num pct-thirds" title="Per-section pacing thirds — splits this section's intra-section gap series at the third- and two-third points (by gap index, NOT wall-clock time) and reports the operator-readable 7-bucket shape ('accelerating' / 'decelerating' / 'peak-middle' / 'saggy-middle' / 'mixed' / 'even'), paired with the net delta (last third median − first third median). Section-level analog of the global v1.45 pacing-thirds panel; pairs with the halves column to its left through a different lens — halves reduces the section to a single before/after step (blind to U-shapes), thirds resolves three-act structure (a tight-loose-tight section reads 'even' on halves but 'saggy-middle' here, which is the design point of having both per section). Sections with fewer than 7 cue fires render '—' (insufficient sample for a meaningful per-third median).">
          ${esc(fmtSectionThirdsCell(sec.pacingThirds))}
        </td>
        <td class="num">${esc(fmtWallClock(sec.firstFireAt))}</td>
      </tr>`;
    }).join('');
    sectionHtml = `
      <section>
        <h2>By section
          <span class="h2-meta">${sections.length} section${sections.length === 1 ? '' : 's'}</span>
        </h2>
        <table>
          <thead>
            <tr>
              <th>Section</th>
              <th class="num">Cues</th>
              <th class="num">Runtime</th>
              <th class="num">Avg gap</th>
              <th class="num">Median</th>
              <th class="num">Tightest</th>
              <th class="num">Longest</th>
              <th class="num">CV</th>
              <th class="num">IQR</th>
              <th class="num pct-mad">MAD</th>
              <th class="num">Trend</th>
              <th class="num pct-halves">Halves</th>
              <th class="num pct-streaks">Streaks</th>
              <th class="num pct-thirds">Thirds</th>
              <th class="num">First fire</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <p class="footnote italic">
          Per-section gaps measure intervals between cues within the same section.
          Cross-section transitions live in the pacing chart above.
        </p>
      </section>`;
  }

  // ---------- Cue timeline -------------------------------------------------
  let cueRowsHtml = '';
  if (timeline.length > 0) {
    cueRowsHtml = timeline.map((row, i) => {
      const e = row.entry;
      const isLongest = e.id === stats.longestGapEndedAtId;
      const sectionTag = e.cueCategory && e.cueCategory.trim().length > 0
        ? `<span class="section-tag" style="background:${sectionColor(e.cueCategory.trim())};${
            sectionColor(e.cueCategory.trim()) === SECTION_COLOR_NEUTRAL ? 'border:1px solid #4a5566;' : ''
          }">${esc(e.cueCategory.trim())}</span>`
        : '';
      const sceneLabel = fmtSceneLabel(e.sceneSlot, slotNames);
      const gap = row.gapMs === null ? '—' : `+${fmtGap(row.gapMs)}`;
      const note = e.note && e.note.length > 0
        ? `<div class="cue-note dim">${esc(e.note)}</div>`
        : '';
      return `<tr class="${isLongest ? 'longest-gap-row' : ''}">
        <td class="num dim">${i + 1}</td>
        <td class="mono">${esc(e.cueNumber ?? '—')}</td>
        <td>
          <div class="cue-label">${esc(e.label)}${sectionTag}</div>
          ${note}
        </td>
        <td class="mono">${esc(sceneLabel)}</td>
        <td class="num mono">${esc(fmtWallClock(e.firedAt))}</td>
        <td class="num mono ${isLongest ? 'longest' : ''}">${esc(gap)}</td>
      </tr>`;
    }).join('');
  }
  const cueTimelineHtml =
    timeline.length === 0
      ? `<section><h2>Cue timeline</h2><p class="empty-row italic">No cues fired — only markers in the log.</p></section>`
      : `<section>
          <h2>Cue timeline
            <span class="h2-meta">${timeline.length} cue${timeline.length === 1 ? '' : 's'}</span>
          </h2>
          <table>
            <thead>
              <tr>
                <th class="num">#</th>
                <th>Cue</th>
                <th>Label</th>
                <th>Scene</th>
                <th class="num">Wall time</th>
                <th class="num">+ gap</th>
              </tr>
            </thead>
            <tbody>${cueRowsHtml}</tbody>
          </table>
        </section>`;

  // ---------- Markers list -------------------------------------------------
  let markersHtml = '';
  if (markers.length > 0) {
    const rows = markers.map((m, i) => {
      const elapsed = m.showElapsed >= 0 ? fmtTotalDuration(m.showElapsed) : '—';
      const note = m.note && m.note.length > 0
        ? `<div class="cue-note dim">${esc(m.note)}</div>`
        : '';
      return `<tr>
        <td class="num dim">${i + 1}</td>
        <td class="mono">${esc(elapsed)}</td>
        <td>
          <div>${esc(m.label)}</div>
          ${note}
        </td>
        <td class="num mono">${esc(fmtWallClock(m.firedAt))}</td>
      </tr>`;
    }).join('');
    markersHtml = `<section>
      <h2>Markers
        <span class="h2-meta">${markers.length} marker${markers.length === 1 ? '' : 's'}</span>
      </h2>
      <table>
        <thead>
          <tr>
            <th class="num">#</th>
            <th>Show elapsed</th>
            <th>Label</th>
            <th class="num">Wall time</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </section>`;
  }

  // ---------- Compose body -------------------------------------------------
  // Order of precedence on the printed page:
  //   1. headline stats — the at-a-glance numbers.
  //   2. pacing chart  — visual "shape of the show".
  //   3. longest-gap pull quote — the one stat that tells the most.
  //   4. top pacing dips (v1.23) — worst inter-cue stretches, with their
  //      gap-internal markers nested beneath (v1.24).
  //   5. top markers used (v1.25) — most-frequent operator markers. Pairs
  //      visually with the v1.23 panel above so a reader scans both at once.
  //   6. section breakdown.
  //   7. cue timeline.
  //   8. standalone markers list.
  const body = `
    <section class="headline">
      <div class="stats-grid">${headlineHtml}</div>
    </section>
    ${pacingSection}
    ${longestGapHtml}
    ${topGapsHtml}
    ${topTightGapsHtml}
    ${topMarkersHtml}
    ${pacingDistHtml}
    ${cueDensityHtml}
    ${pacingTrendHtml}
    ${pacingTrendLeaderboardHtml}
    ${pacingHalvesHtml}
    ${pacingThirdsHtml}
    ${pacingStreaksHtml}
    ${sectionHtml}
    ${cueTimelineHtml}
    ${markersHtml}
  `;

  return wrapDocument(title, generatedAtFriendly, body);
}

// ---------------------------------------------------------------------------
// Document chrome — same toolbar/print rules as rigCheck.ts so a folder of
// MixMe printouts has a unified visual identity. We keep the styles inline
// (in a <style> block) rather than a linked stylesheet because the document
// is meant to live as a self-contained HTML file the operator can email or
// archive without a CSS asset alongside it.
// ---------------------------------------------------------------------------

function wrapDocument(title: string, generatedAtFriendly: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(title)} — Show Summary</title>
<style>
  * { box-sizing: border-box; }
  body {
    font: 11px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #111;
    margin: 0;
    background: #fff;
  }
  .page {
    max-width: 8.5in;
    margin: 0 auto;
    padding: 0.5in 0.4in;
  }
  header {
    display: flex; align-items: baseline; justify-content: space-between;
    border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 14px;
  }
  header h1 { font-size: 22px; margin: 0; }
  header .meta { font-size: 10px; color: #555; }
  h2 {
    font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em;
    margin: 22px 0 8px; border-bottom: 1px solid #999; padding-bottom: 3px;
    display: flex; align-items: baseline; justify-content: space-between;
  }
  h2 .h2-meta {
    font-size: 10px; letter-spacing: 0; text-transform: none;
    color: #777; font-weight: normal;
  }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th { text-align: left; background: #f3f3f3; padding: 4px 6px; border-bottom: 1px solid #999; }
  td { padding: 4px 6px; border-bottom: 1px solid #eee; vertical-align: top; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, Menlo, Consolas, monospace; }
  .italic { font-style: italic; }
  .dim { color: #888; }
  .footnote { font-size: 9.5px; color: #888; margin-top: 6px; }
  .empty-row { padding: 12px; color: #888; }
  .empty-state {
    padding: 40px 20px; text-align: center;
  }
  .empty-state h2 {
    border: none; font-size: 24px; text-transform: none; letter-spacing: 0; margin: 0 0 12px;
    justify-content: center;
  }
  .kbd {
    font-family: ui-monospace, Menlo, monospace;
    background: #f3f3f3; border: 1px solid #ccc; border-radius: 3px;
    padding: 1px 6px; font-size: 10px;
  }
  /* Headline stats grid */
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px 14px;
    padding: 10px 0 4px;
  }
  .stat { display: flex; flex-direction: column; gap: 2px; }
  .stat-label {
    font-size: 9px; text-transform: uppercase; letter-spacing: 0.18em; color: #777;
  }
  .stat-value {
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 14px; font-variant-numeric: tabular-nums; color: #111;
  }
  /* Pacing block */
  .pacing { margin: 18px 0 8px; }
  .pacing svg { display: block; width: 100%; height: 80px; }
  .kicker {
    font-size: 9px; text-transform: uppercase; letter-spacing: 0.25em;
    color: #d97706; margin-bottom: 4px;
  }
  .pacing-meta {
    margin-top: 4px; font-size: 9.5px; color: #555; display: flex; gap: 6px; flex-wrap: wrap;
  }
  .legend {
    margin-top: 6px; display: flex; flex-wrap: wrap; gap: 6px 10px;
    font-size: 9.5px;
  }
  .legend-chip { display: inline-flex; align-items: center; gap: 4px; }
  .legend-swatch {
    display: inline-block; width: 9px; height: 9px; border-radius: 2px;
  }
  /* Longest-gap pull quote */
  .longest-gap {
    margin: 14px 0;
    border-left: 3px solid #f59e0b;
    background: #fffbeb;
    padding: 8px 12px;
  }
  .longest-gap .kicker { color: #b45309; }
  .callout { font-size: 12px; color: #111; }
  .callout-amount { color: #b45309; font-weight: bold; font-size: 13px; }
  .callout-note {
    font-size: 9.5px; color: #777; font-style: italic; margin-top: 3px;
  }
  /* Section pill / tag (used in section table + cue timeline) */
  .section-pill {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 1px 6px; border-radius: 3px;
    background: #f3f4f6; border: 1px solid #d1d5db;
    font-size: 9px; text-transform: uppercase; letter-spacing: 0.1em;
  }
  .section-swatch {
    display: inline-block; width: 8px; height: 8px; border-radius: 2px;
  }
  .cue-label { display: flex; align-items: center; gap: 6px; }
  .section-tag {
    display: inline-block;
    padding: 1px 5px; font-size: 8px;
    font-family: ui-monospace, Menlo, monospace;
    text-transform: uppercase; letter-spacing: 0.12em;
    color: #fff;
    border-radius: 2px;
    /* Most palette colors are dark enough that #fff text reads. The neutral
       gray + lime are the edge cases — the inline border + slight darken
       below pull them back into legibility. */
    text-shadow: 0 0 1px rgba(0,0,0,0.5);
  }
  .cue-note { font-size: 9px; margin-top: 2px; }
  .longest-gap-row td { background: #fffbeb; }
  .longest-gap-row td.longest { color: #b45309; font-weight: bold; }
  /* v1.23 — Top pacing dips list. Same amber accent as the longest-gap pull
     quote so the eye reads the rank-1 row as the worst stretch. Subsequent
     rows use the table's neutral palette so the panel reads as "the longest
     gap, then the runners-up" rather than five equally-emphatic rows. */
  .top-gap-rank-1 td { background: #fffbeb; }
  .top-gap-rank-1 td.longest { color: #b45309; font-weight: bold; }
  /* v1.24 — Marker sub-rows nested under each top-pacing-dip row. We use a
     thinner border and remove the bottom rule so the marker line visually
     attaches to its parent gap row rather than reading as a peer entry.
     The marker pill mirrors the .section-tag visual vocabulary but with a
     muted blue fill so it doesn't compete with the section colors. */
  .top-gap-marker-row td {
    padding-top: 1px; padding-bottom: 2px;
    border-bottom: none; font-size: 9.5px;
  }
  .top-gap-marker-row + tr.top-gap-row td { border-top: 1px solid #eee; }
  .marker-pill {
    display: inline-block;
    padding: 0 4px; margin-right: 4px;
    background: #e0e7ff; color: #4338ca;
    border-radius: 2px; font-size: 8px;
    font-family: ui-monospace, Menlo, monospace;
    text-transform: uppercase; letter-spacing: 0.12em;
    vertical-align: 1px;
  }
  /* v1.25 — Top markers used. Same amber rank-1 emphasis as the v1.23 panel
     so the two top-N panels read as a matched pair on the printout. */
  .top-marker-rank-1 td { background: #fffbeb; }
  .top-marker-rank-1 td.longest { color: #b45309; font-weight: bold; }
  /* v1.26 — Top tight clusters. Symmetric to the pacing-dip panel above, but
     the visual identity is *blue* rather than amber: long stretches are an
     "uh-oh, the show dragged" signal, tight stretches are an "uh-oh, did I
     double-press GO?" signal — different stories, distinct visual languages.
     The rank-1 row gets a blue tinted background so the eye reads it as the
     tightest gap of the show, mirroring the rank-1 amber row in the dips
     panel without competing with it visually. */
  .top-tight-rank-1 td { background: #eff6ff; }
  .top-tight-rank-1 td.tightest { color: #1d4ed8; font-weight: bold; }
  /* v1.27 — Pacing distribution table. One row, one cell per percentile,
     plus an IQR cell on the right separated by a thin divider. We don't use
     the standard table style here because the cells are vertically stacked
     pairs (label-on-top, value-on-bottom) rather than the usual single-line
     row, and the kicker styling makes the panel read as a "fingerprint"
     rather than a continuation of the data tables above. */
  .pct-table { width: auto; border: none; margin: 4px 0 6px; }
  .pct-table td {
    border: none; padding: 2px 14px 2px 0; vertical-align: top;
  }
  .pct-table td.pct-iqr {
    padding-left: 12px; border-left: 1px solid #ddd;
  }
  .pct-label {
    font-size: 9px; text-transform: uppercase; letter-spacing: 0.18em;
    color: #777;
  }
  .pct-value {
    font-size: 13px; font-variant-numeric: tabular-nums; color: #111;
    font-weight: bold;
  }
  /* v1.32 — Pacing variability sub-row. Same vertical-pair cell layout as
     the percentile row above, rendered as a second table tucked tightly
     under the percentile fingerprint so the panel reads as a stacked
     statistical breakdown (percentiles → IQR → std-dev / CV). The
     std-dev cell shares the percentile cell's strong styling; the CV
     cell sits to its right with the divider treatment that the IQR cell
     uses on the percentile row, mirroring the visual vocabulary so a
     binder reader recognizes the pattern at a glance. */
  .pct-table.pct-variability {
    margin-top: 0; margin-bottom: 8px; padding-top: 4px;
    border-top: 1px dashed #ddd;
  }
  .pct-table td.pct-cv {
    padding-left: 12px; border-left: 1px solid #ddd;
  }
  .pct-table td.pct-stddev {
    padding-right: 14px;
  }
  /* v1.41 — Pacing trend panel. Same vertical-pair cell layout as the
     percentile / variability rows above so a binder reader recognizes the
     pattern at a glance. The badge cell at the leftmost position uses a
     pill background to surface the operator-readable direction first; the
     slope and r² cells follow with the same neutral styling as the rest
     of the document's numeric panels. */
  .pct-table.pct-trend {
    margin-top: 0; margin-bottom: 8px;
  }
  .pct-table td.pct-trend-slope,
  .pct-table td.pct-trend-rsq {
    padding-left: 12px; border-left: 1px solid #ddd;
  }
  .pacing-trend-badge {
    display: inline-block; padding: 1px 6px;
    border-radius: 9999px; font-size: 11px;
    font-weight: bold; line-height: 1.4;
  }
  .pacing-trend-badge.pacing-trend-active {
    background: #fff4d6; color: #8a5400;
    border: 1px solid #d8a142;
  }
  .pacing-trend-badge.pacing-trend-steady {
    background: #f0f0f0; color: #555;
    border: 1px solid #bbb;
  }
  /* Toolbar — visible in window, hidden on print */
  .toolbar {
    position: sticky; top: 0; background: #fff;
    border-bottom: 1px solid #ddd; padding: 8px 16px;
    display: flex; gap: 8px; align-items: center;
    z-index: 10;
  }
  .toolbar button {
    font: inherit; padding: 4px 10px; border: 1px solid #888;
    background: #fafafa; border-radius: 3px; cursor: pointer;
  }
  .toolbar button:hover { background: #f0f0f0; }
  /* Print rules */
  @media print {
    .toolbar { display: none; }
    .page { padding: 0.4in 0.3in; max-width: 100%; }
    h2 { break-after: avoid-page; }
    table { break-inside: auto; }
    tr { break-inside: avoid; }
    .longest-gap, .pacing, .top-gaps, .top-markers, .pacing-dist, .pacing-trend, .pacing-halves, .pacing-thirds { break-inside: avoid; }
    .stats-grid { break-inside: avoid; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
    <button onclick="window.close()">Close</button>
    <span class="dim" style="margin-left:auto">${esc(generatedAtFriendly)}</span>
  </div>
  <div class="page">
    <header>
      <div>
        <h1>${esc(title)}</h1>
        <div class="meta">Post-show summary · ${esc(generatedAtFriendly)}</div>
      </div>
      <div class="meta dim">Generated by MixMe</div>
    </header>
    ${bodyHtml}
    <footer style="margin-top:24px;font-size:9px;color:#888;text-align:center;">
      Generated by MixMe — ${esc(generatedAtFriendly)}
    </footer>
  </div>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Window opener — mirrors openRigCheckWindow's pop-up-blocker fallback so
// the user always gets the document, even if their browser refuses
// `window.open`. The Blob path produces a downloadable .html file that opens
// straight into the same printable view; the operator can save-to-PDF from
// there.
// ---------------------------------------------------------------------------

/**
 * Open the printable Show Summary in a fresh window. Falls back to a Blob
 * download when `window.open` returns null (most likely a pop-up blocker).
 *
 * Same call shape as {@link openRigCheckWindow} so the two surfaces feel
 * uniform from the caller's side.
 */
export function openShowSummaryWindow(
  log: ShowLog,
  slotNames: ReadonlyArray<string | null>,
  opts: ShowSummaryHtmlOptions = {}
): void {
  const html = renderShowSummaryHtml(log, slotNames, opts);
  const win = window.open('', '_blank', 'width=1024,height=900');
  if (!win) {
    // Pop-up blocker — fall back to a Blob download so the user still gets
    // the file. Better than silently doing nothing.
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = showSummaryHtmlFilename();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
}

/**
 * Canonical filename for the Show Summary HTML export, ISO-stamped to match
 * the show-log / sections CSV / markdown / JSON export filename convention.
 * Distinct from the markdown / JSON exports via the `.html` extension; same
 * `mixme-show-summary-` prefix so an "I exported everything" folder sorts
 * predictably.
 *
 * Pure so smoke tests can pin the pattern down with a fixed `now`.
 */
export function showSummaryHtmlFilename(now: Date = new Date()): string {
  // Same `[:.] → -` rewrite as the markdown / JSON / CSV exports so the
  // filenames sort alongside each other in a folder. Only the trailing 19-
  // char slice and the extension change between formats.
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `mixme-show-summary-${stamp}.html`;
}
