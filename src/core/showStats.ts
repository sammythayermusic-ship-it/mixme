// Pure run-statistics for the live show.
//
// The Show Log captures *what happened* during a performance — every cue
// fire and every operator marker, in playback order. This module turns that
// raw log into a small bundle of at-a-glance metrics that operators want
// while the show is running:
//
//   - "How many cues have I fired tonight?"
//   - "What's the longest gap I've left between cues?"
//   - "Average inter-cue gap — is the show pacing how I expected?"
//   - "How long since the last cue fire?" (live counter)
//
// The Show Log itself is the system of record (entries timestamped with
// wall-clock ms); this module only *reads* it. Everything here is pure and
// referentially transparent — same log + same `now` always yields the same
// stats — which lets _smoke.ts pin the math down with deterministic tests.
//
// Why not bake this into ShowView.tsx? Because the math has subtle invariants
// (gaps are computed only between *cue* entries, not markers; an empty log
// must not divide by zero; a single-fire log has no gaps at all) and those
// invariants are easier to assert from a unit-test seam than from a React
// render path. Keeping the formatter (`fmtGap`) here too means the Show view
// and any future surfaces (a post-show summary, an export footer) all
// agree on the same wall-clock vocabulary.
//
// All durations are in milliseconds. Negative or non-finite inputs are
// treated as missing — this defends against persisted-but-corrupt log
// entries with junk timestamps making it through `loadPersisted`.

import type { ShowLog, ShowLogEntry } from '../types/scene';

/**
 * Aggregate statistics for a show log. All ms-typed fields are non-negative
 * or null. The "no data yet" case is represented uniformly: counts are 0,
 * timestamps and gap fields are null. This lets the UI render dashes for
 * absent values without juggling separate "no data" booleans.
 */
export interface ShowStats {
  /** Number of cue-kind entries in the log. */
  cuesFired: number;
  /** Number of marker-kind entries in the log. */
  markersDropped: number;
  /** Total entries (cuesFired + markersDropped). */
  totalEntries: number;
  /** Wall-clock ms of the first cue fire; null if none. */
  firstFireAt: number | null;
  /** Wall-clock ms of the most recent cue fire; null if none. */
  lastFireAt: number | null;
  /**
   * Mean inter-cue gap in ms — computed only over cue entries (markers are
   * ignored, since dropping a marker doesn't itself constitute a "cue fire"
   * the way an operator thinks about pacing). Null when fewer than two cue
   * fires exist (no gap to measure).
   */
  avgGapMs: number | null;
  /**
   * Longest single gap (ms) between consecutive cue fires. Null when fewer
   * than two cue fires exist. Useful for spotting the long stretches in a
   * show where the operator was waiting (transitions, dialogue, applause).
   */
  longestGapMs: number | null;
  /**
   * Identifies the cue *after* which the longest gap ended — i.e., the cue
   * fire that closed the longest gap. Pairs with `longestGapMs` for UI
   * rendering "longest gap (12s) before cue 3.5". Null when no gap exists.
   * The cue-end entry's id is captured (not its index) so list edits don't
   * dangle the reference.
   */
  longestGapEndedAtId: string | null;
}

/**
 * Compute aggregate stats from a show log. Pure — same input always returns
 * the same output. Markers are counted separately from cue fires; gaps are
 * measured only across cue fires (markers are ignored when computing
 * inter-cue intervals because dropping a marker doesn't change the show's
 * pacing).
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → all counts 0, all timestamps null, all gap fields null.
 *   - Single cue fire → cuesFired=1, firstFireAt=lastFireAt, gap fields null.
 *   - Two cue fires → avgGapMs == longestGapMs == diff between them.
 *   - Markers between cue fires do NOT split the gap; they're invisible to
 *     the gap math.
 *   - Junk entries (NaN / negative firedAt) are skipped silently.
 */
export function computeShowStats(log: ShowLog): ShowStats {
  const empty: ShowStats = {
    cuesFired: 0,
    markersDropped: 0,
    totalEntries: 0,
    firstFireAt: null,
    lastFireAt: null,
    avgGapMs: null,
    longestGapMs: null,
    longestGapEndedAtId: null,
  };
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  let cuesFired = 0;
  let markersDropped = 0;
  // Maintain a sorted-by-firedAt cue list so out-of-order persistence (which
  // shouldn't happen but might if a log entry is hand-edited) doesn't make
  // gaps go negative. We sort once at the end.
  const cueEntries: ShowLogEntry[] = [];

  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') {
      cuesFired += 1;
      cueEntries.push(e);
    } else if (e.kind === 'marker') {
      markersDropped += 1;
    }
  }

  if (cuesFired === 0) {
    // Markers but no cues — populate counts, leave timestamp/gap fields null.
    return {
      ...empty,
      markersDropped,
      totalEntries: markersDropped,
    };
  }

  // Stable sort by firedAt so gap math is robust to out-of-order entries.
  cueEntries.sort((a, b) => a.firedAt - b.firedAt);
  const firstFireAt = cueEntries[0].firedAt;
  const lastFireAt = cueEntries[cueEntries.length - 1].firedAt;

  let avgGapMs: number | null = null;
  let longestGapMs: number | null = null;
  let longestGapEndedAtId: string | null = null;

  if (cueEntries.length >= 2) {
    let total = 0;
    let max = -1;
    let maxEndId = cueEntries[1].id;
    for (let i = 1; i < cueEntries.length; i++) {
      const gap = cueEntries[i].firedAt - cueEntries[i - 1].firedAt;
      total += gap;
      if (gap > max) {
        max = gap;
        maxEndId = cueEntries[i].id;
      }
    }
    avgGapMs = total / (cueEntries.length - 1);
    longestGapMs = Math.max(0, max);
    longestGapEndedAtId = maxEndId;
  }

  return {
    cuesFired,
    markersDropped,
    totalEntries: cuesFired + markersDropped,
    firstFireAt,
    lastFireAt,
    avgGapMs,
    longestGapMs,
    longestGapEndedAtId,
  };
}

/**
 * Compute the wall-clock ms elapsed since the most recent cue fire. Returns
 * null when no cue has fired yet, or when `now` is somehow earlier than the
 * last fire (clock skew, hand-edited persistence). Bounded to a non-negative
 * number so a tiny `now < lastFireAt` race doesn't paint a negative duration.
 *
 * Pure helper — pass `Date.now()` from the UI on each tick.
 */
export function timeSinceLastFire(log: ShowLog, now: number): number | null {
  const stats = computeShowStats(log);
  if (stats.lastFireAt === null) return null;
  if (!Number.isFinite(now)) return null;
  return Math.max(0, now - stats.lastFireAt);
}

/**
 * Format an inter-cue gap (ms) for compact display. Mirrors the convention
 * used by `fmtDur` in ShowView for auto-follow countdowns: sub-10s shows one
 * decimal of seconds, longer durations roll into m:ss / h:mm:ss. Null /
 * non-finite / negative input renders as an em-dash so empty stats cells
 * stay visually quiet.
 *
 * Examples:
 *   0      → "—"
 *   500    → "0.5s"
 *   3_200  → "3.2s"
 *   62_000 → "1:02"
 *   3_700_000 → "1:01:40"
 */
export function fmtGap(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

// ---------------------------------------------------------------------------
// Runtime budget — show clock vs. operator-set target.
// ---------------------------------------------------------------------------
//
// The operator dials in a planned overall show duration via ShowPrefs.targetMs
// (e.g. 90 minutes). During the show, the show clock counts up. This helper
// turns the elapsed-vs-target relationship into a single status code + a
// signed delta, which Show Mode renders as a small at-a-glance badge.
//
// The status taxonomy is deliberately small — operators glance at this
// during a show, they don't read it. Five buckets:
//
//   - 'idle'      target not set (targetMs <= 0). UI hides the badge.
//   - 'ahead'     elapsed < target by more than the on-track tolerance.
//                 Engineer is running faster than plan.
//   - 'on-track'  elapsed within ±tolerance of target. The show is hitting
//                 the planned mark within the wiggle room operators expect.
//   - 'behind'    elapsed > target by more than tolerance, but within the
//                 target. Engineer is running slow and *will probably overrun*.
//   - 'over'      elapsed > target. Show has gone past the planned end.
//
// The tolerance ("on-track" band) defaults to 60 seconds — narrower than that
// and the badge flickers between ahead/on-track/behind on every passing
// minute, wider than that and "on-track" stops meaning anything. We expose
// it as a parameter so a future operator preference can adjust it.
//
// All math is pure: same elapsed + target + tolerance always produces the
// same result. No clock reads, no log dependency — the caller passes
// `Date.now()`-derived elapsed in.

/**
 * Default ±tolerance (ms) around the target before the budget badge flips
 * out of 'on-track'. 60 seconds is the operator-friendly sweet spot — small
 * enough to be meaningful for a 90-minute show, large enough to avoid
 * second-by-second flicker between buckets.
 */
export const RUNTIME_BUDGET_DEFAULT_TOLERANCE_MS = 60_000;

export type RuntimeBudgetStatus =
  | 'idle'      // No target set — UI should hide the badge.
  | 'ahead'     // elapsed is well under target (faster than plan).
  | 'on-track'  // elapsed is within ±tolerance of target.
  | 'behind'    // elapsed is over target by less than... wait, no — behind = under target by lots? See below.
  | 'over';     // elapsed has passed target (overrun).

/**
 * Decoded runtime budget for the live show. The semantics are:
 *
 *   - `targetMs`: the operator's planned show length, in ms. 0 = no target.
 *   - `elapsedMs`: the show-clock elapsed time, in ms. Bounded non-negative.
 *   - `deltaMs`: signed = `elapsedMs - targetMs`. Positive means the show has
 *     run *longer* than planned (i.e. an overrun); negative means there's
 *     still planned runtime ahead. Zero when target = elapsed exactly.
 *   - `status`: see {@link RuntimeBudgetStatus} above.
 *   - `fractionElapsed`: elapsed / target, clamped to [0, +∞). Useful for a
 *     progress-bar UI: 0.5 = half the planned show has elapsed; 1.2 = 20%
 *     past plan. Returns 0 when there's no target set.
 *
 * Naming note: "behind" here means "behind plan" in the *show-running-slow*
 * sense — the operator hasn't reached the planned end yet, but is *trending
 * to overshoot*. We do NOT have a separate "running short" bucket: an
 * operator who's a couple minutes ahead of plan past the midway mark just
 * lands in 'on-track' or 'ahead'. The four-bucket structure tracks the
 * questions operators actually ask:
 *   - "Am I close?" → on-track
 *   - "Am I ahead of plan?" → ahead
 *   - "Am I trending to overrun?" → behind
 *   - "Have I overrun?" → over
 */
export interface RuntimeBudget {
  targetMs: number;
  elapsedMs: number;
  /** Signed: positive = past plan, negative = plan still has room. */
  deltaMs: number;
  status: RuntimeBudgetStatus;
  fractionElapsed: number;
}

/**
 * Compute the runtime budget from elapsed-vs-target. Pure; safe for tests.
 *
 * Status decision tree:
 *   - `targetMs <= 0`   → 'idle' (no target)
 *   - `elapsedMs > targetMs` → 'over'
 *   - `|deltaMs| <= tolerance` → 'on-track'
 *   - `elapsedMs < targetMs` and the gap is large but the show has consumed
 *     more than 75% of planned runtime → 'behind' (running slow, will overrun)
 *   - otherwise → 'ahead' (running fast)
 *
 * The 75%-consumed threshold for 'behind' is what disambiguates "I'm 10
 * minutes from the planned end and I'm tracking close" from "I'm 10 minutes
 * into a 90-minute show and I'm fine". A naïve `elapsed < target -
 * tolerance ⇒ ahead` doesn't capture that distinction.
 */
export function computeRuntimeBudget(
  elapsedMs: number,
  targetMs: number,
  toleranceMs: number = RUNTIME_BUDGET_DEFAULT_TOLERANCE_MS
): RuntimeBudget {
  const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const target = Number.isFinite(targetMs) && targetMs > 0 ? targetMs : 0;
  const tol = Number.isFinite(toleranceMs) && toleranceMs >= 0
    ? toleranceMs
    : RUNTIME_BUDGET_DEFAULT_TOLERANCE_MS;
  if (target <= 0) {
    return {
      targetMs: 0,
      elapsedMs: elapsed,
      deltaMs: 0,
      status: 'idle',
      fractionElapsed: 0,
    };
  }
  const delta = elapsed - target;
  const frac = elapsed / target;
  let status: RuntimeBudgetStatus;
  if (delta > 0) {
    status = 'over';
  } else if (Math.abs(delta) <= tol) {
    status = 'on-track';
  } else if (frac >= 0.75) {
    // Plenty of show consumed, still under target by more than tolerance —
    // the operator is trending into the back half slow. Flag as behind so
    // they can pick up the pace if they want to land on plan.
    status = 'behind';
  } else {
    status = 'ahead';
  }
  return { targetMs: target, elapsedMs: elapsed, deltaMs: delta, status, fractionElapsed: frac };
}

/**
 * Format a signed runtime-budget delta as a compact, signed duration string.
 * Sign is *always* explicit — a positive delta is "+1:23" (over plan), a
 * negative delta is "−1:23" (under plan). This matters because the budget
 * badge surfaces both kinds and the operator needs to read the sign at
 * distance. Uses an actual minus sign (U+2212) for negatives so it visually
 * lines up with the "+" — the ASCII hyphen-minus is too narrow to balance.
 *
 * Granularity matches the rest of the operator-facing duration formatters:
 * sub-10s shows one decimal of seconds, longer rolls into m:ss / h:mm:ss.
 *
 * Examples (all signs explicit):
 *   0       → "±0s"
 *   500     → "+0.5s"
 *   -500    → "−0.5s"
 *   62000   → "+1:02"
 *   -3700000 → "−1:01:40"
 *   non-finite → "—"
 */
export function fmtBudgetDelta(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (!Number.isFinite(ms)) return '—';
  if (ms === 0) return '±0s';
  const sign = ms > 0 ? '+' : '−';
  const abs = Math.abs(ms);
  if (abs < 10_000) return `${sign}${(abs / 1000).toFixed(1)}s`;
  const total = Math.round(abs / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${sign}${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${sign}${m}:${ss}`;
}

/**
 * Total wall-clock duration the show actually ran, measured first-fire to
 * last-fire (in ms). This is the *real* on-stage runtime — distinct from the
 * Show Clock, which the operator may have started before downbeat or paused
 * during set break. Returns null when fewer than two cue fires exist (no
 * span to measure). A single fire collapses to zero span so we'd be lying
 * to call it "duration"; null is the honest answer.
 *
 * Pure — same log always yields the same number.
 */
export function totalShowDurationMs(log: ShowLog): number | null {
  const stats = computeShowStats(log);
  if (stats.firstFireAt === null || stats.lastFireAt === null) return null;
  if (stats.firstFireAt === stats.lastFireAt) return null;
  return Math.max(0, stats.lastFireAt - stats.firstFireAt);
}

/**
 * Cue-only timeline used by the Show Summary modal: returns every cue
 * entry sorted by fire time, alongside the gap (ms) leading into it from
 * the previous cue fire. The first cue always has gap=null. Markers are
 * filtered out — they're shown separately so the timeline reads as a clean
 * list of "what played and when". Bounded to ~500 (the show-log cap), so
 * the linear walk is cheap enough to compute on every render that needs it.
 *
 * Pure — safe for unit tests.
 */
export interface CueTimelineRow {
  entry: ShowLogEntry;
  /** Wall-clock ms gap from the previous cue fire; null on the first cue. */
  gapMs: number | null;
}
export function cueTimeline(log: ShowLog): CueTimelineRow[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  cues.sort((a, b) => a.firedAt - b.firedAt);
  const out: CueTimelineRow[] = [];
  for (let i = 0; i < cues.length; i++) {
    const gap = i === 0 ? null : Math.max(0, cues[i].firedAt - cues[i - 1].firedAt);
    out.push({ entry: cues[i], gapMs: gap });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pacing visualization helpers
// ---------------------------------------------------------------------------
//
// The Show Summary's tabular cue timeline answers "what fired and how long
// after the previous cue?". A scanning operator wants the same data in a
// glanceable visual: a small inline bar chart where each bar represents a
// gap between consecutive cue fires. Long bars are stretches of stage time
// (transitions, applause, dialogue); short bars are tight cue clusters
// (rapid scene changes during a song bridge, for instance).
//
// The math here lives in showStats — not the UI component — so the same
// numbers feed both the SVG renderer and any test assertions / future
// exporters (e.g., a CSV pacing column added to the show log download).
// Markers are intentionally ignored: this is a *cue-fire pacing* view and
// dropping a marker doesn't perturb how often cues actually played.

/**
 * One bar in the pacing chart — the gap (ms) leading into a cue, plus the
 * cue's id (for keyed React rendering and tooltip lookups). Mirrors
 * `CueTimelineRow` but trimmed to the fields the visualizer actually needs,
 * which keeps the chart's prop shape independent of the table's columns
 * (so adding a new field to the table doesn't reshape the chart's input).
 */
export interface PacingBar {
  /** Stable id from the show-log entry — safe React key, tooltip lookup. */
  id: string;
  /** Cue display number captured at fire time. May be undefined on legacy logs. */
  cueNumber?: string;
  /**
   * Section / category snapshot captured at fire time. Mirrors
   * {@link ShowLogEntry.cueCategory} — undefined for cues that fired with no
   * tag set. The pacing chart uses this to color bars by section so the
   * shape of the show ("VOX section paced fast, BAND section paced slow") is
   * legible at a glance, not just an inferable read of the table below.
   * Snapshotted at fire time, so renaming a cue's category afterward doesn't
   * recolor the chart for past runs.
   */
  cueCategory?: string;
  /** Cue label captured at fire time. */
  label: string;
  /** Wall-clock ms between this cue fire and the previous one. */
  gapMs: number;
  /** True for the gap matching `ShowStats.longestGapMs`. UI highlights it. */
  isLongest: boolean;
}

/**
 * Build the bar series for the Show Summary's pacing chart. The first cue
 * fire of the show has no preceding gap, so it's omitted — a chart with
 * `cuesFired - 1` bars matches the "gap between cues" semantics exactly.
 *
 * Returns an empty array for logs with fewer than two cue fires (no gap
 * to plot). Pure — same log always returns the same series. The longest-bar
 * highlight uses the same selection rule as `computeShowStats`: ties are
 * broken by *first occurrence*, so the earliest-firing of two equal-length
 * gaps is the one marked, matching the modal's pull-quote and the cue
 * table row's amber highlight.
 *
 * Why a bespoke walk instead of mapping over `cueTimeline`? The timeline
 * carries the full log entry (including label/note/scene) by reference,
 * which is what the table wants. The chart needs only what's in `PacingBar`,
 * and we'd rather have a small struct that the renderer can serialize for
 * future export than a fat row that pulls in the whole entry shape.
 */
export function pacingBars(log: ShowLog): PacingBar[] {
  const stats = computeShowStats(log);
  if (stats.cuesFired < 2) return [];
  const rows = cueTimeline(log);
  const out: PacingBar[] = [];
  for (const row of rows) {
    if (row.gapMs === null) continue; // first cue — no inbound gap.
    out.push({
      id: row.entry.id,
      cueNumber: row.entry.cueNumber,
      // Trim defensively — a hand-edited persisted entry could carry padded
      // whitespace; an empty string after trim collapses to undefined so the
      // chart treats it the same as "never tagged" rather than as a section
      // named " ".
      cueCategory: (() => {
        const raw = (row.entry.cueCategory ?? '').trim();
        return raw.length > 0 ? raw : undefined;
      })(),
      label: row.entry.label,
      gapMs: row.gapMs,
      isLongest: row.entry.id === stats.longestGapEndedAtId,
    });
  }
  return out;
}

/**
 * Summary numbers for the pacing chart — minimum, maximum, and median gap.
 * The chart uses `maxGapMs` to scale bar heights and `medianGapMs` to draw
 * a reference line ("typical pacing"). Computed in one walk over the
 * already-sorted bars so the visualizer doesn't pay the cost twice.
 *
 * Returns null when there are no bars (no inter-cue gaps to summarize).
 * The median is the lower-middle value for even-length series — we don't
 * average the two middle elements because operators reading a chart want
 * a real observed gap, not a synthetic between-bars value.
 *
 * Pure helper — safe for tests.
 */
export interface PacingSummary {
  minGapMs: number;
  maxGapMs: number;
  /** Lower-middle observed gap, in ms. */
  medianGapMs: number;
  /** Bar count — `cuesFired - 1`. */
  count: number;
}
// ---------------------------------------------------------------------------
// Section / category breakdown
// ---------------------------------------------------------------------------
//
// Operators using cue categories ("VOX", "BAND", "INTERLUDE", …) already see
// section pills in the Cues view and the Show Mode lookahead. Post-show, a
// debrief usually wraps with a sentence like "the VOX section ran 12 minutes
// across 18 cues" — that sentence is what the section breakdown gives them
// at a glance, without anyone having to scroll the cue timeline counting
// pills.
//
// The data model:
//   - We group on `cueCategory` (snapshotted onto the show-log entry at
//     fire time, so renaming the cue afterward doesn't rewrite history).
//   - Untagged cues collapse into a single sentinel bucket so we don't end
//     up with a row of empty section labels in the UI.
//   - Section order in the result is *first-fire order*: the section whose
//     first cue fired earliest comes first. Operators read this top-down,
//     and chronological order matches their mental model of how the show
//     unfolded ("first the openers, then the headliner's vox section…").
//   - Per-section gap math is intra-section: the gap leading into the second
//     VOX cue is computed against the first VOX cue, not against whatever
//     non-VOX cue happened to fire between them. Cross-section "filler" time
//     is the show-wide story; section-internal time is the section story.
//   - Markers and junk entries (NaN firedAt) are filtered out, mirroring
//     `computeShowStats`.
//
// The math here is pure and runs in a single linear walk over the log.
// That's already cheap enough for the bounded log size, and keeps the
// invariants easy to lock down in smoke tests.

/** Sentinel bucket label for cue fires that had no category at fire time.
 *  Exposed so the UI can render the same string without re-deriving it
 *  (and so a future relabel — ‘Unsectioned’ vs ‘No section’ — flips in
 *  one place). */
export const UNSECTIONED_BUCKET = '(unsectioned)';

/**
 * Per-section aggregate. Mirrors {@link ShowStats} field-for-field where it
 * makes sense, so the section table can reuse the same formatters
 * (`fmtGap`, etc.) and the same null/empty conventions.
 */
export interface SectionStat {
  /**
   * Display name. Either the raw category as it was tagged on the cue at
   * fire time, or {@link UNSECTIONED_BUCKET} for the catch-all bucket. The
   * UNSECTIONED bucket is the only label that's normalized — case-sensitive
   * tags like "VOX" vs "vox" are kept distinct in case the operator is
   * intentionally separating them.
   */
  name: string;
  /** True iff this row is the catch-all bucket (no category snapshot). */
  unsectioned: boolean;
  /** Number of cue fires that landed in this section. >= 1 (we never emit
   *  a row for an empty section). */
  cuesFired: number;
  /** Wall-clock ms of the first cue fire within the section. */
  firstFireAt: number;
  /** Wall-clock ms of the most recent cue fire within the section. */
  lastFireAt: number;
  /**
   * Section runtime (ms): lastFireAt − firstFireAt. Zero when only one cue
   * fired in the section. We deliberately keep zero rather than null here —
   * a "0s runtime" cell with a single-fire row reads honestly as "section
   * had one cue, no measurable span", which matches operator intuition.
   */
  runtimeMs: number;
  /**
   * Mean gap (ms) between consecutive cue fires *within the section*.
   * Null when fewer than two cues fired in the section (no inter-cue
   * interval to average).
   */
  avgGapMs: number | null;
  /**
   * Longest gap (ms) between two consecutive cue fires within the section.
   * Null when fewer than two cues fired in the section.
   */
  longestGapMs: number | null;
  /**
   * Median gap (ms) between consecutive cue fires within the section — the
   * p50 of intra-section inter-cue gaps, picked nearest-rank with the
   * lower-middle convention (matches `pacingSummary.medianGapMs` and the
   * v1.27 `gapPercentiles` p50 picker, so a reader cross-referencing
   * surfaces never has to learn two median definitions). Null when fewer
   * than two cues fired in the section.
   *
   * Rationale: the mean is sensitive to a single long pause within a
   * section (e.g. a vocal handoff that stretched 90s in an otherwise
   * 12s-paced VOX section will pull the mean noticeably up), but the
   * median sits on a real observed mid-pace gap and gives a "what did the
   * section feel like, typically?" reading the mean alone obscures.
   * Surfacing both lets an operator spot mean/median divergence as a
   * one-glance hint that a single outlier dominated the section.
   */
  medianGapMs: number | null;
  /**
   * Shortest (tightest) gap (ms) between two consecutive cue fires within
   * the section — symmetric counterpart to {@link longestGapMs}. Null when
   * fewer than two cues fired in the section.
   *
   * Surfaces "where was I working hardest in this section?" the same way
   * v1.26's global "Top tight clusters" panel surfaces it for the show as
   * a whole, but expressed per-section so an operator can spot a section
   * with a sub-second gap (frequently a double-fire symptom or a
   * tightly-stacked applause-cue / set-piece-cue pair) without scanning
   * the global top-N. Adjacent to `longestGapMs` in every surface so the
   * spread between tightest and longest reads at a glance — a section
   * whose tightest and longest gaps are close together was paced evenly,
   * a section where they differ by an order of magnitude had a single
   * dominant outlier (signal that pairs with the mean/median divergence
   * `medianGapMs` already lets the operator spot).
   *
   * Picker convention: literal min over the intra-section gap pool, no
   * interpolation. Every value returned is an actually-observed gap from
   * the show — same convention as `longestGapMs` and the v1.27 percentile
   * picker so a reader cross-referencing surfaces never has to learn two
   * picker definitions.
   */
  shortestGapMs: number | null;
  /**
   * Population standard deviation (ms) of intra-section inter-cue gaps —
   * the section-level analog of {@link GapPercentiles.stdDevMs}. Null when
   * the section has fewer than two cue fires (no gap pool to disperse over).
   *
   * Threshold rationale (matches v1.32 exactly): a single observed gap *is*
   * a well-defined population (mean = the gap, stdDev = 0, CV = 0), but a
   * section with one cue has no gap pool at all — `null` honestly says "no
   * data" the same way the rest of the gap fields do for single-fire
   * sections. This keeps the v1.16 / v1.28 / v1.29 blank-rather-than-zero
   * convention going.
   *
   * Why population and not sample? The intra-section gap pool IS the entire
   * observed run for this section — no sampling-from-a-larger-population
   * framing where Bessel's correction would apply. We're describing the
   * section as it ran, not estimating a parameter of an unobserved
   * distribution. Same convention as the global v1.32 stdDevMs.
   *
   * Surfaces a per-section variability read that the avg / median spread
   * already hints at but doesn't quantify — a VOX section paced at 12s
   * with one 90s outlier reads as "wildly variable" even though median +
   * tightest sit close together; std-dev catches that explicitly.
   */
  stdDevGapMs: number | null;
  /**
   * Coefficient of variation (`stdDevGapMs / avgGapMs`), dimensionless —
   * the section-level analog of {@link GapPercentiles.coefficientOfVariation}.
   * Null when the section has fewer than two cue fires (no gap pool), and
   * also null when the mean gap is zero (every gap was zero — vanishingly
   * unlikely with ms-resolution timestamps but defensive).
   *
   * Reads as a "section variability index" on the same 0–1+ scale as the
   * global CV: 0.2–0.4 = tightly-paced section, 0.5–1.0 = typical, > 1.0 =
   * wildly variable. Dimensionless so an operator can cross-compare a fast-
   * paced VOX section against a slow BAND section without normalizing
   * tempo by hand — a CV of 0.4 in VOX (mean 8s) and 0.4 in BAND (mean
   * 60s) means both sections were equally consistent relative to their
   * own pace.
   */
  coefficientOfVariation: number | null;
  /**
   * Inter-quartile range (`p75 - p25`, ms) over the section's intra-section
   * inter-cue gap pool — the section-level analog of
   * {@link GapPercentiles.iqrMs}. Null when the section has fewer than two
   * cue fires (no gap pool to take percentiles over). Zero in the
   * degenerate single-gap case (p25 and p75 collapse onto the only
   * observation), matching the same "well-defined limit case" convention
   * the global v1.27 IQR uses for its low-count edge.
   *
   * Why both IQR *and* stdDev/CV per section? They answer different
   * questions about dispersion:
   *
   *   - {@link stdDevGapMs} / {@link coefficientOfVariation} are sensitive
   *     to *every* observation. A single 90-second outlier in an
   *     otherwise-tight section pulls them noticeably up. That sensitivity
   *     is exactly what an operator wants when asking "did this section
   *     have any pacing dramas?", but it can read as "wildly variable"
   *     when really the answer is "tight middle, one weird gap".
   *   - `iqrGapMs` is the *robust* dispersion measure — the spread of the
   *     middle 50% of gaps, immune to outlier tails. A section with a
   *     single 90-second outlier and 18 tightly-paced 12-second gaps reads
   *     as a small IQR (the middle 50% are still all tight) and a fat CV
   *     (one outlier dominated the variance). The two together tell the
   *     full story: small IQR + fat CV = "tight middle, one outlier";
   *     wide IQR + fat CV = "the whole middle was wide, plus outliers";
   *     wide IQR + small CV = "evenly spread across the dynamic range".
   *
   * Picker convention: standard nearest-rank, `index = ceil((p/100) * n) - 1`
   * clamped to `[0, n-1]` — same as the global v1.27 `gapPercentiles`
   * picker so a reader cross-referencing surfaces never has to learn two
   * percentile definitions. Every value used in the IQR subtraction is an
   * actually-observed intra-section gap, not interpolated. Result is
   * clamped to non-negative (defensive against a degenerate case where
   * the picker rounding could land p25 above p75 — can't happen with the
   * standard nearest-rank but the clamp costs nothing and pins the
   * contract that an IQR is never negative).
   */
  iqrGapMs: number | null;
  /**
   * Population Median Absolute Deviation (`median(|gap_i - median(gaps)|)`,
   * ms) over the section's intra-section inter-cue gap pool — the section-
   * level analog of {@link GapPercentiles.madMs}. Null when the section has
   * fewer than two cue fires (no gap pool); zero in the degenerate single-
   * gap case (the only observation IS its own median, so its absolute
   * deviation is 0 — well-defined limit case, distinct from "no data").
   *
   * Why both MAD *and* IQR *and* stdDev/CV per section? Each answers a
   * different dispersion question:
   *
   *   - {@link stdDevGapMs} / {@link coefficientOfVariation} are sensitive
   *     to *every* observation (a single 90-second outlier in an
   *     otherwise-tight section pulls them noticeably up). Parametric.
   *   - {@link iqrGapMs} is *moderately* robust — middle-50% spread,
   *     ignores tails. Already insulated from a single outlier.
   *   - `madGapMs` is the *most* robust — 50% breakdown point. You'd
   *     need half the gaps to be outliers before MAD shifted noticeably.
   *     Reads as "the typical absolute deviation in ms" rather than an
   *     asymptotic stdDev estimate.
   *
   * Reading the three together fingerprints a section's outlier shape
   * the same way the global v1.38 MAD reads against the global IQR /
   * stdDev: small MAD + small IQR + small stdDev = uniformly tight; small
   * MAD + small IQR + fat stdDev = tight middle, one big outlier; fat MAD
   * + fat IQR + fat stdDev = genuinely variable throughout. The two
   * robust-vs-sensitive metrics genuinely disagree on outlier-heavy
   * fixtures — six tight 100ms gaps + one 10000ms outlier produces MAD = 0
   * (median deviation unaffected) while stdDev climbs above 1000ms — which
   * is the design point of having both per section.
   *
   * Picker convention: lower-middle median (sorted-index `floor((n-1)/2)`)
   * of the absolute deviations, matching {@link medianGapMs} / the global
   * v1.38 `madMs` / the v1.27 p50 picker exactly so a reader cross-
   * referencing surfaces never has to learn two median definitions.
   *
   * Population formula (no 1.4826 scaling): we describe the section as it
   * ran, not estimate a parameter of an unobserved distribution; the
   * classical 1.4826 scale factor (which would make MAD a consistent
   * estimator of stdDev for a normal distribution) is intentionally NOT
   * applied — cue gaps aren't normally distributed, and the raw MAD reads
   * more naturally as "the typical absolute deviation in ms" than as an
   * asymptotic stdDev estimate. Same convention as the global v1.38
   * `madMs` so cross-referencing surfaces never has to learn two
   * conventions.
   */
  madGapMs: number | null;
  /**
   * Per-section pacing trend (v1.42) — least-squares linear fit through this
   * section's intra-section inter-cue gap series, classified into one of the
   * four operator-readable buckets ({@link PacingTrendDirection}). Section-
   * level analog of the global v1.41 {@link pacingTrend}.
   *
   * Tells the *direction* of pacing within a single section — a VOX section
   * that decelerated (gaps growing) reads as the band stretching their last
   * songs; a BAND section that accelerated reads as a tight final stretch
   * into the encore. Where the global v1.41 trend asks "did the show speed
   * up or slow down?", the v1.42 per-section trend lets the operator drill
   * into "*which section* was responsible for that direction?". Two sections
   * can have identical avg/median/CV/IQR/MAD readings and still tell
   * different pacing stories — one tightly steady, the other accelerating
   * fast then crashing late — and the trend slope catches that.
   *
   * Always present (never absent on the type) so a downstream consumer can
   * cell-render without guarding the field. The shape mirrors the global
   * trend exactly so `fmtPacingTrend(slopeMsPerCue)` works on both surfaces:
   *   - `count` is the number of intra-section gaps fed into the regression
   *     (>= 0). For a single-fire section this is 0; for a two-fire section
   *     it's 1; etc.
   *   - `direction` collapses (slope, r², count) into a 4-way bucket. Below
   *     {@link PACING_TREND_MIN_GAPS} (i.e. fewer than 4 cue fires in the
   *     section), `direction === 'insufficient'` and every numeric is null.
   *   - `slopeMsPerCue`, `interceptMs`, `rSquared` follow the same null
   *     conventions as the global trend.
   *
   * Threshold rationale: the global v1.41 needs ≥ 4 cue fires (≥ 3 gaps) to
   * compute a meaningful trend; the per-section version inherits the same
   * floor unchanged, since the same r²-quality argument applies (with two
   * gaps a line trivially fits — useless r²; with three gaps the fit
   * quality starts to mean something). Sections with < 4 cue fires emit
   * `direction: 'insufficient'` rather than null to match the global
   * helper's shape exactly.
   *
   * Math is delegated to {@link pacingTrendFromGaps} so the global and
   * per-section trends produce bit-identical numbers on identical gap
   * pools — a cross-surface consistency invariant pinned down by the v1.42
   * smoke tests.
   */
  pacingTrend: PacingTrend;
  /**
   * Per-section pacing halves (v1.45) — section-level analog of v1.44's
   * global {@link PacingHalves}. Splits the section's intra-section gap
   * series at the midpoint (by gap index, NOT wall-clock time) and compares
   * the median gap of each half, surfacing a single signed delta and an
   * operator-readable badge ('insufficient' / 'even' / 'sped-up' /
   * 'slowed-down').
   *
   * Where the v1.42 per-section pacing trend asks "what regression slope
   * fits this section's gap series?", the per-section halves comparison
   * answers the same direction question through a step lens — first-half
   * typical pace vs second-half typical pace, with no smoothness
   * assumption. The two metrics genuinely *disagree* on sections with non-
   * linear pacing (a section that sat tight then slowed sharply mid-way
   * can read 'steady' on the regression and 'slowed-down' on the halves
   * comparison), which is the design point of having both per section.
   *
   * Always present (never absent on the type) so a downstream consumer can
   * cell-render without guarding the field. Below
   * {@link PACING_HALVES_MIN_GAPS} (i.e. fewer than 5 cue fires in the
   * section), `direction === 'insufficient'` and both medians + delta are
   * null — the same well-defined "no-data" sentinel the global v1.44 row
   * uses, distinguishable from an 'even' result (genuine comparison but
   * the delta sat below the tolerance).
   *
   * Threshold: per-section sections with fewer than `PACING_HALVES_MIN_GAPS`
   * gaps inherit the same floor unchanged from the global helper. Five cue
   * fires (4 gaps, 2 per half) is the smallest sample where each half's
   * median actually summarizes a small distribution rather than reporting
   * a single observation.
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * halves comparison, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37
   * / v1.40 / v1.42 invariants for the other gap-derived fields exactly.
   *
   * Math is delegated to {@link pacingHalvesFromGaps} so the global and
   * per-section halves comparisons produce bit-identical numbers on
   * identical gap pools — a cross-surface consistency invariant pinned
   * down by the v1.45 smoke tests.
   */
  pacingHalves: PacingHalves;
  /**
   * Per-section monotonic pacing streaks (v1.48) — section-level analog of
   * v1.46's global {@link PacingMonotonicStreaks}. Walks this section's
   * intra-section inter-cue gap series pairwise and surfaces the longest
   * strictly-increasing run (sustained deceleration without reversal) and
   * the longest strictly-decreasing run (sustained acceleration without
   * reversal), both measured in gap-units (a length-3 increasing run
   * involves 3 gaps and 4 cues).
   *
   * Captures the *micro-pattern* version of pacing direction within a
   * single section the same way the global v1.46 metric captures it for
   * the show as a whole. Where v1.42's per-section pacing trend reads as
   * a regression slope (assumes smooth drift) and v1.45's per-section
   * halves reads as a single before/after step, the per-section monotonic
   * streaks read as the longest *unbroken* push in either direction —
   * answering "did this section have a run where pacing kept tightening
   * (or kept easing) without reversing?" The aggregate metrics can blur a
   * clean drift into the average; the streak metric never can.
   *
   * Always present (never absent on the type) so a downstream consumer
   * can cell-render the object without existence checks. For sections
   * with fewer than two cue fires, every numeric collapses to zero / null
   * (the same shape the global helper returns on an empty log) — well-
   * defined "no streak" sentinel, distinguishable from a section with
   * actual gaps where neither polarity reached length 2 (which also
   * produces zero / null since strict monotonicity is required).
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * monotone walk, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37 /
   * v1.40 / v1.42 / v1.45 invariants for the other gap-derived fields.
   *
   * Math is delegated to {@link pacingMonotonicStreaksFromGaps} so the
   * global and per-section streak helpers produce bit-identical numbers
   * on identical gap pools — a cross-surface consistency invariant
   * pinned down by the v1.48 smoke tests.
   */
  pacingMonotonicStreaks: PacingMonotonicStreaks;
  /**
   * Per-section pacing thirds (v1.49) — section-level analog of v1.45's
   * global {@link PacingThirds}. Splits this section's intra-section gap
   * series at the third- and two-third points (by gap index, NOT wall-
   * clock time) and reports the per-third median gap plus a 7-bucket
   * shape classifier ('insufficient' / 'even' / 'accelerating' /
   * 'decelerating' / 'peak-middle' / 'saggy-middle' / 'mixed').
   *
   * Captures the *three-act* version of pacing direction within a single
   * section. Where v1.45's per-section halves comparison reduces the
   * section to a single before/after step (good for monotone drift but
   * blind to U-shapes), per-section thirds resolves opener vs middle vs
   * closer pacing — the operator-side warning sign that a section had a
   * saggy middle (m1≈m3, m2 slowest) or peak-middle (m1≈m3, m2 fastest)
   * shape. Halves and thirds intentionally disagree on three-act sections
   * for the same reason the global v1.44 / v1.45 metrics do: a tight-
   * loose-tight section reads 'even' on halves (each half averages a
   * tight slice with a loose one to similar medians) but 'saggy-middle'
   * on thirds, which is the design point of having both per section.
   *
   * Always present (never absent on the type) so a downstream consumer
   * can cell-render the object without existence checks. Below
   * {@link PACING_THIRDS_MIN_GAPS} (i.e. fewer than 7 cue fires in the
   * section), `direction === 'insufficient'` and every per-third median
   * + delta is null — the same well-defined "no-data" sentinel the
   * global v1.45 row uses, distinguishable from an 'even' result
   * (genuine comparison but the spread sat below the tolerance).
   *
   * Threshold: per-section sections with fewer than
   * `PACING_THIRDS_MIN_GAPS` gaps inherit the same floor unchanged from
   * the global helper. Six gaps (seven cue fires) is the smallest sample
   * where each third has at least two gaps, so the per-third medians
   * actually summarize a small distribution rather than reporting a
   * single observation. Mirrors the parallel rule for the global thirds
   * helper exactly.
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * thirds comparison, mirroring the v1.16 / v1.28 / v1.29 / v1.33 /
   * v1.37 / v1.40 / v1.42 / v1.45 / v1.48 invariants for the other
   * gap-derived fields exactly.
   *
   * Math is delegated to {@link pacingThirdsFromGaps} so the global and
   * per-section thirds comparisons produce bit-identical numbers on
   * identical gap pools — a cross-surface consistency invariant pinned
   * down by the v1.49 smoke tests.
   */
  pacingThirds: PacingThirds;
  /**
   * Per-section pacing inflection points (v1.50) — section-level analog of
   * v1.50's global {@link PacingInflections}. Walks this section's
   * intra-section gap series once and counts the strict local extrema —
   * peaks (where a gap is strictly larger than both neighbors) and valleys
   * (where a gap is strictly smaller than both neighbors) — plus the
   * 0-based gap-indices of each, sorted ascending.
   *
   * Captures the *count of direction changes* version of pacing direction
   * within a single section. Where the per-section v1.46 monotonic streaks
   * surface the *longest* unbroken push in either direction (one number per
   * polarity), per-section inflections surface *how often* pacing actually
   * shifted — a section that constantly oscillates produces a high
   * `inflectionCount` even though its longest streak might be tiny, and a
   * section that holds steady for a long stretch and then has one big push
   * can produce a low `inflectionCount` despite a long streak.
   *
   * The two metrics are intentionally complementary, the same way the
   * per-section v1.45 halves and v1.49 thirds metrics intentionally
   * disagree on three-act sections. Read them together for a complete
   * micro-pattern picture.
   *
   * Always present (never absent on the type) so a downstream consumer
   * can cell-render the object without existence checks. For sections
   * with fewer than three gaps (i.e. fewer than 4 cue fires), every
   * polarity count collapses to 0 and the index lists are empty — the
   * same well-defined "no interior position to be a peak / valley
   * candidate" sentinel the global helper returns. Distinguishable from
   * the 'insufficient' bucket of pacingTrend / pacingHalves / pacingThirds
   * because inflection counting is well-defined for any gap count >= 1
   * (it just collapses to zero when no interior position is a strict
   * local extremum, or when there's no interior position at all).
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * inflection walk, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37
   * / v1.40 / v1.42 / v1.45 / v1.48 / v1.49 invariants for the other
   * gap-derived fields.
   *
   * Math is delegated to {@link pacingInflectionsFromGaps} so the global
   * and per-section inflection helpers produce bit-identical numbers on
   * identical gap pools — a cross-surface consistency invariant pinned
   * down by the v1.50 smoke tests.
   */
  pacingInflections: PacingInflections;
  /**
   * Per-section pacing oscillation index (v1.52) — section-level analog of
   * v1.51's global {@link PacingOscillationIndex}. Normalizes this section's
   * inflection count against the maximum possible for a gap series of its
   * length, producing a 0..1 rate plus a 4-bucket classifier
   * ('monotone' / 'mixed' / 'oscillatory' / 'insufficient').
   *
   * Closes the per-section length-sensitivity gap that v1.50's per-section
   * `pacingInflections` couldn't: a 50-cue VOX section with 8 inflections
   * and a 10-cue BAND section with 5 inflections look comparable on the
   * raw count, but a per-section oscillation index reads them at 0.17
   * (monotone) vs 0.625 (mixed) — visibly distinct, the right read.
   * Mirrors the symmetry pattern v1.42 (per-section trend), v1.45 (per-
   * section halves), v1.48 (per-section streaks), v1.49 (per-section
   * thirds) and v1.50 (per-section inflections) already established
   * against the global pacing-direction metrics.
   *
   * Always present (never absent on the type) so a downstream consumer can
   * cell-render the object without existence checks. Sections with fewer
   * than 4 cue fires (< 3 gaps, no interior position to host a peak / valley
   * candidate) report `direction === 'insufficient'`, `rate === null`, and
   * `maxPossibleInflections === 0` — the same well-defined "no-data"
   * sentinel the global v1.51 row uses.
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * oscillation rate, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37
   * / v1.40 / v1.42 / v1.45 / v1.48 / v1.49 / v1.50 invariants for the
   * other gap-derived fields exactly. The math is delegated to
   * {@link pacingOscillationIndexFromInflections} fed with the per-section
   * `pacingInflections` struct already computed above, so the global and
   * per-section oscillation helpers produce bit-identical numbers on
   * identical inflection inputs — a cross-surface consistency invariant
   * pinned down by the v1.52 smoke tests.
   */
  pacingOscillation: PacingOscillationIndex;
  /**
   * Per-section pacing lag-1 autocorrelation (v1.54) — section-level analog
   * of v1.53's global {@link PacingAutocorrelation}. Pearson serial
   * correlation between consecutive intra-section gaps, in [-1, 1] in the
   * limit, plus a 4-bucket classifier ('alternating' / 'independent' /
   * 'clustering' / 'insufficient').
   *
   * Closes the per-section magnitude-prediction gap that v1.52's per-section
   * oscillation index couldn't: oscillation answers "how often did pacing
   * change direction within this section?", autocorrelation answers "given
   * a gap in this section, how strongly does it predict the next gap?" —
   * orthogonal axes. A VOX section that came in long-after-long, short-
   * after-short runs lands at r > +0.30 (clustering) even when direction
   * changes were rare; a BAND section that came in long-short-long-short
   * lands at r < -0.30 (alternating) — both readings invisible to the
   * v1.52 oscillation rate. Mirrors the symmetry pattern v1.42 (per-section
   * trend), v1.45 (per-section halves), v1.48 (per-section streaks), v1.49
   * (per-section thirds), v1.50 (per-section inflections), and v1.52 (per-
   * section oscillation) already established against the global pacing-
   * direction metrics.
   *
   * Always present (never absent on the type) so a downstream consumer can
   * cell-render the object without existence checks. Sections with fewer
   * than 3 cue fires (< 2 gaps, no consecutive pair available) report
   * `direction === 'insufficient'`, `r === null`, and `pairCount === 0` —
   * the same well-defined "no-data" sentinel the global v1.53 row uses. A
   * flat-pacing section with all-equal intra-section gaps (zero variance)
   * also collapses to `direction === 'insufficient'` / `r === null`,
   * distinct from `r === 0` (which reads as 'independent').
   *
   * Cross-section traffic is correctly excluded from each section's gap
   * pool — a non-VOX cue between two VOX cues doesn't pollute VOX's
   * autocorrelation, mirroring the v1.16 / v1.28 / v1.29 / v1.33 / v1.37 /
   * v1.40 / v1.42 / v1.45 / v1.48 / v1.49 / v1.50 / v1.52 invariants for
   * the other gap-derived fields exactly. The math is delegated to
   * {@link pacingAutocorrelationFromGaps} fed with the per-section gap
   * series we already build for the v1.28 / v1.29 / v1.33 / v1.37 / v1.40
   * stack, so the global and per-section autocorrelation helpers produce
   * bit-identical numbers on identical gap pools — a cross-surface
   * consistency invariant pinned down by the v1.54 smoke tests.
   */
  pacingAutocorrelation: PacingAutocorrelation;
}

/**
 * Build the section breakdown for a show log. Pure helper — same input
 * always returns the same array. The result is sorted by each section's
 * first-fire wall-clock, ascending; ties (which shouldn't happen but might
 * if two log entries have identical timestamps) break by insertion order.
 *
 * Empty / no-cue logs return an empty array. A log with cues but no
 * categories returns a single row labeled {@link UNSECTIONED_BUCKET} —
 * that's still "the show", just with no per-section split, and the UI
 * uses the array length to decide whether to render the breakdown panel
 * at all.
 *
 * Why not memoize inside the function? The caller is a React `useMemo` in
 * ShowSummaryModal that already keys on `log.entries`, so memoizing here
 * would only add overhead without helping. Smoke tests call it directly.
 */
export function sectionStats(log: ShowLog): SectionStat[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];

  // Bucket cue entries by snapshot category. We accumulate fires in a Map so
  // the iteration order matches insertion order — the first cue fire's
  // category determines the section's slot in the eventual sort.
  type Bucket = {
    name: string;
    unsectioned: boolean;
    fires: ShowLogEntry[];
  };
  const buckets: Map<string, Bucket> = new Map();
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind !== 'cue') continue;
    // Trim defensively — a hand-edited persisted entry could have whitespace
    // padding. Empty string collapses into the unsectioned bucket.
    const raw = (e.cueCategory ?? '').trim();
    const key = raw.length > 0 ? raw : UNSECTIONED_BUCKET;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { name: key, unsectioned: raw.length === 0, fires: [] };
      buckets.set(key, bucket);
    }
    bucket.fires.push(e);
  }

  if (buckets.size === 0) return [];

  // Compute per-section stats. Sort each bucket's fires before computing the
  // gap math so out-of-order persisted entries don't produce negative gaps.
  const out: SectionStat[] = [];
  for (const bucket of buckets.values()) {
    const sortedFires = [...bucket.fires].sort((a, b) => a.firedAt - b.firedAt);
    const firstFireAt = sortedFires[0].firedAt;
    const lastFireAt = sortedFires[sortedFires.length - 1].firedAt;
    const runtimeMs = Math.max(0, lastFireAt - firstFireAt);

    let avgGapMs: number | null = null;
    let longestGapMs: number | null = null;
    let medianGapMs: number | null = null;
    let shortestGapMs: number | null = null;
    let stdDevGapMs: number | null = null;
    let coefficientOfVariation: number | null = null;
    let iqrGapMs: number | null = null;
    let madGapMs: number | null = null;
    // v1.42 — per-section pacing trend defaults to the same `insufficient`
    // shape the global v1.41 helper returns for a too-short gap pool.
    // Replaced below when the section has >= 2 cue fires; further refined to
    // a fitted result when the section's gap count clears
    // PACING_TREND_MIN_GAPS. Always present (never absent on the type) so
    // downstream consumers can cell-render without a null guard.
    let pacingTrendOut: PacingTrend = {
      count: 0,
      slopeMsPerCue: null,
      interceptMs: null,
      rSquared: null,
      direction: 'insufficient',
    };
    // v1.45 — per-section pacing halves defaults to the same `insufficient`
    // shape the global v1.44 helper returns for a too-short gap pool.
    // Replaced below when the section has >= 2 cue fires; further refined
    // to a fitted result when the section's gap count clears
    // PACING_HALVES_MIN_GAPS. Always present (never absent on the type) so
    // downstream consumers can cell-render without a null guard.
    let pacingHalvesOut: PacingHalves = {
      count: 0,
      firstHalf: { count: 0, medianGapMs: null },
      secondHalf: { count: 0, medianGapMs: null },
      deltaMs: null,
      direction: 'insufficient',
    };
    // v1.48 — per-section monotonic streaks defaults to the same all-zero
    // / null shape the global v1.46 helper returns for an empty / single-
    // cue log. Replaced below when the section has >= 2 cue fires.
    // Always present (never absent on the type) so downstream consumers
    // can cell-render without a null guard.
    let pacingStreaksOut: PacingMonotonicStreaks = {
      count: 0,
      longestIncreasingGaps: 0,
      longestIncreasingStartIndex: null,
      longestDecreasingGaps: 0,
      longestDecreasingStartIndex: null,
    };
    // v1.49 — per-section pacing thirds defaults to the same `insufficient`
    // shape the global v1.45 helper returns for a too-short gap pool.
    // Replaced below when the section has >= 2 cue fires; further refined
    // to a fitted result when the section's gap count clears
    // PACING_THIRDS_MIN_GAPS. Always present (never absent on the type) so
    // downstream consumers can cell-render without a null guard. Note that
    // the per-third counts may still be populated below threshold (the
    // global helper exposes the slice counts so a UI can render
    // "first: 1 · middle: 1 · last: 1" alongside the "—" delta to make
    // the insufficient state legible) — for the single-fire empty default
    // here, every count collapses to 0.
    let pacingThirdsOut: PacingThirds = {
      count: 0,
      firstThird: { count: 0, medianGapMs: null },
      middleThird: { count: 0, medianGapMs: null },
      lastThird: { count: 0, medianGapMs: null },
      middleDeltaMs: null,
      lastDeltaMs: null,
      deltaMs: null,
      direction: 'insufficient',
    };
    // v1.50 — per-section inflection points defaults to the same all-zero
    // / empty-list shape the global v1.50 helper returns for an empty /
    // single-cue log. Replaced below when the section has >= 2 cue fires
    // (the helper handles the < 3 gaps degenerate case internally —
    // an interior position is required for any peak / valley candidate,
    // so a 2- or 3-fire section legitimately produces zero counts and
    // empty index lists). Always present (never absent on the type) so
    // downstream consumers can cell-render without a null guard.
    let pacingInflectionsOut: PacingInflections = {
      count: 0,
      peakCount: 0,
      valleyCount: 0,
      inflectionCount: 0,
      peakIndices: [],
      valleyIndices: [],
    };
    // v1.52 — per-section pacing oscillation index defaults to the same
    // 'insufficient' shape the global v1.51 helper returns for a too-short
    // gap pool. Replaced below when the section has >= 2 cue fires; further
    // refined to a real rate when the section's gap count clears the
    // 3-gap floor (the same `count >= 3` floor the global v1.51 helper
    // applies). Always present (never absent on the type) so downstream
    // consumers can cell-render without a null guard.
    let pacingOscillationOut: PacingOscillationIndex = {
      count: 0,
      inflectionCount: 0,
      maxPossibleInflections: 0,
      rate: null,
      meanGapsBetweenInflections: null,
      direction: 'insufficient',
    };
    // v1.54 — per-section pacing lag-1 autocorrelation defaults to the same
    // 'insufficient' shape the global v1.53 helper returns for a too-short
    // / flat-pacing gap pool. Replaced below when the section has >= 2 cue
    // fires; further refined to a real `r` reading when the section's gap
    // count clears the >= 2 floor (the same `count >= 2` floor the global
    // v1.53 helper applies). Always present (never absent on the type) so
    // downstream consumers can cell-render without a null guard.
    let pacingAutocorrelationOut: PacingAutocorrelation = {
      count: 0,
      pairCount: 0,
      r: null,
      direction: 'insufficient',
    };
    if (sortedFires.length >= 2) {
      // Collect gaps for the mean / max / min walk *and* the median pick.
      // We need the sorted list for the median anyway, so collecting once
      // is cheaper than walking twice. `Math.max(0, …)` clamps negatives
      // (out-of-order persisted entries already get sorted above, but
      // belt-and-suspenders against a NaN-or-junk firedAt slipping past
      // the upstream filter). The min walk is seeded with the first gap
      // (rather than `Infinity`) so a single-gap section produces a
      // self-consistent shortest === longest === avg === gap reading.
      const gaps: number[] = new Array(sortedFires.length - 1);
      let total = 0;
      let max = 0;
      let min = Math.max(0, sortedFires[1].firedAt - sortedFires[0].firedAt);
      for (let i = 1; i < sortedFires.length; i++) {
        const gap = Math.max(0, sortedFires[i].firedAt - sortedFires[i - 1].firedAt);
        gaps[i - 1] = gap;
        total += gap;
        if (gap > max) max = gap;
        if (gap < min) min = gap;
      }
      avgGapMs = total / gaps.length;
      longestGapMs = max;
      shortestGapMs = min;
      // Lower-middle median (matches `pacingSummary.medianGapMs` exactly:
      // sorted index = floor((n - 1) / 2)). Stable for even-length series
      // and avoids the half-integer-ms values an averaged-pair median
      // would produce — every value returned is an actually observed gap.
      const sortedGaps = [...gaps].sort((a, b) => a - b);
      medianGapMs = sortedGaps[Math.floor((sortedGaps.length - 1) / 2)];

      // v1.33 — population stdDev + CV over the intra-section gap pool.
      // Population formula (divide by N, not N-1): the gap pool IS the
      // entire observed section, no sampling-from-a-larger-population
      // framing where Bessel's correction would apply. Same convention as
      // the global v1.32 stdDevMs so cross-referencing surfaces never has
      // to learn two definitions.
      //
      // Threshold here is the same `>= 2` as the rest of the per-section
      // gap stats — a section needs ≥ 1 gap (≥ 2 fires) to have any gap
      // pool at all. (The global v1.32 stdDev uses `>= 1` because it
      // operates on a flat pool that's already gap-typed; the per-section
      // version reuses the section's own gap pool which only exists once
      // we have ≥ 2 fires.) For a single-gap section, stdDev = 0 and
      // CV = 0 — the degenerate "every observation = the mean" case.
      const mean = avgGapMs;
      let sqSum = 0;
      for (const g of gaps) {
        const d = g - mean;
        sqSum += d * d;
      }
      const variance = sqSum / gaps.length;
      // Math.sqrt of a non-negative finite is non-negative finite. The
      // Math.max(0, …) belt-and-suspenders against a hypothetical NaN
      // slipping past the upstream guards (gaps were already clamped to
      // non-negative above with Math.max(0, …) per-gap, so the variance
      // is non-negative — the clamp costs nothing but pins the contract).
      stdDevGapMs = Math.max(0, Math.sqrt(variance));
      // CV is dimensionless. Guard the division: when mean is zero (every
      // gap was zero — vanishingly unlikely in practice but defended), CV
      // is undefined. Returning null preserves the "null when not
      // meaningful" convention the rest of the per-section gap fields use.
      if (mean > 0) {
        coefficientOfVariation = stdDevGapMs / mean;
      } else {
        // mean === 0 means every observed gap was zero — stdDev is also 0
        // here (every observation = the mean), but CV = 0/0 is undefined.
        // Null is the right call rather than 0 (which would lie about the
        // section having well-defined relative variability).
        coefficientOfVariation = null;
      }

      // v1.37 — per-section IQR (p75 - p25). Standard nearest-rank picker,
      // matching the global v1.27 `gapPercentiles` convention exactly so a
      // reader cross-referencing surfaces never has to learn two percentile
      // definitions. `sortedGaps` is already populated for the median pick
      // above, so we re-use it here without a second sort.
      //
      // Threshold is `>= 2` (≥ 1 gap) — a section with one gap collapses
      // both p25 and p75 onto that single observation, so IQR = 0 in the
      // degenerate single-gap case (the only observation defines its own
      // middle 50%). That matches the "well-defined limit case" convention
      // v1.33's stdDev/CV use for the same edge — a single observation IS
      // a well-defined population with zero dispersion, even though the
      // *spread between percentile picks* is degenerate. Operators reading
      // a one-gap section expect IQR = 0 to mean "there's only one gap to
      // talk about, of course it sits on top of itself", not "missing data".
      const lastIdx = sortedGaps.length - 1;
      // index = ceil((p/100) * n) - 1, clamped to [0, n-1]. p25 → ceil(0.25n) - 1.
      const p25Idx = Math.max(
        0,
        Math.min(lastIdx, Math.ceil(0.25 * sortedGaps.length) - 1),
      );
      const p75Idx = Math.max(
        0,
        Math.min(lastIdx, Math.ceil(0.75 * sortedGaps.length) - 1),
      );
      // Math.max(0, …) is belt-and-suspenders against a degenerate case
      // where rounding could land p25 above p75 — it can't with the
      // standard nearest-rank on a sorted array, but the clamp costs
      // nothing and pins the contract that an IQR is never negative.
      iqrGapMs = Math.max(0, sortedGaps[p75Idx] - sortedGaps[p25Idx]);

      // Per-section MAD — population Median Absolute Deviation over the
      // intra-section gap pool. Section-level analog of the global v1.38
      // `pacingDistribution.madMs`. Most-robust dispersion read on the
      // panel (50% breakdown), pairing with stdDev / CV (sensitive) and
      // IQR (moderately robust) to give the operator a three-tier per-
      // section dispersion fingerprint.
      //
      // Threshold: same `>= 2` (≥ 1 gap) the rest of the per-section gap
      // stats use. The single-gap section produces MAD = 0 (the only
      // observation IS its own median, so its absolute deviation is 0 —
      // well-defined limit case, distinct from "no data" which the null-
      // returning single-fire branch handles).
      //
      // Picker: lower-middle median (sorted-index `floor((n-1)/2)`) of the
      // absolute deviations. Matches `medianGapMs` above, the global
      // v1.38 `madMs`, and the v1.27 p50 picker exactly so cross-
      // referencing surfaces never produces conflicting medians.
      //
      // The intra-section gap median was already computed above (we
      // reuse `medianGapMs` rather than re-sorting). Population formula —
      // no 1.4826 scaling — same convention as the global v1.38 MAD.
      const gapMedian = medianGapMs;
      const absDevs = new Array(gaps.length);
      for (let i = 0; i < gaps.length; i++) {
        // Math.abs is non-negative; gaps are already clamped non-negative
        // upstream, and the median is one of those gaps, so absDevs are
        // always finite non-negative.
        absDevs[i] = Math.abs(gaps[i] - gapMedian);
      }
      absDevs.sort((a, b) => a - b);
      madGapMs = absDevs[Math.floor((absDevs.length - 1) / 2)];

      // v1.42 — per-section pacing trend. Delegate to the shared regression
      // helper so the per-section result is bit-identical to what the global
      // v1.41 helper would produce on the same gap pool. The helper handles
      // the < PACING_TREND_MIN_GAPS branch internally — for a 2- or 3-gap
      // section it returns direction='insufficient' with the gap count
      // exposed (so a UI can render "2 gaps" instead of a bare em-dash).
      //
      // We feed the *unsorted* (chronological) gap series — the regression
      // is a function of (idx → gap), not a function of sorted order. The
      // section's `gaps` array is built in chronological order from the
      // pre-sorted `sortedFires` walk above, which is exactly what the
      // regression expects.
      pacingTrendOut = pacingTrendFromGaps(gaps);

      // v1.45 — per-section pacing halves. Delegate to the shared helper so
      // the per-section result is bit-identical to what the global v1.44
      // helper would produce on the same gap pool. The helper handles the
      // < PACING_HALVES_MIN_GAPS branch internally — for a short gap pool
      // it returns direction='insufficient' with the per-half slice counts
      // exposed (so a UI can render "first half: 2 gaps · second half: 1 gap"
      // alongside the "—" delta to make the insufficient state legible).
      //
      // Halves comparison is index-based (gap-index midpoint), not value-
      // based — feeding the chronological gap series in is the right thing
      // to do, same as pacingTrendFromGaps above. The section's `gaps`
      // array is built in chronological order from the pre-sorted
      // `sortedFires` walk above, which is exactly what the helper expects.
      pacingHalvesOut = pacingHalvesFromGaps(gaps);

      // v1.48 — per-section monotonic streaks. Delegate to the same shared
      // helper the global v1.46 row uses, so the per-section result is
      // bit-identical to what the global helper would produce on the same
      // gap pool. Streak walking is index-based (pairwise comparison of
      // consecutive gaps) — feeding the chronological gap series is
      // exactly what the helper expects, same as pacingTrend / pacingHalves
      // above. The helper handles the < 2 gaps degenerate case internally
      // (returns count=N with both runs 0 — strict monotonicity needs at
      // least two adjacent gaps), so a 2-fire section legitimately produces
      // count=1 / both runs 0 here without any extra guarding.
      pacingStreaksOut = pacingMonotonicStreaksFromGaps(gaps);

      // v1.49 — per-section pacing thirds. Delegate to the shared helper
      // so the per-section result is bit-identical to what the global v1.45
      // helper would produce on the same gap pool. The helper handles the
      // < PACING_THIRDS_MIN_GAPS branch internally — for a short gap pool
      // it returns direction='insufficient' with the per-third slice counts
      // exposed (so a UI can render "first: 1 · middle: 1 · last: 1"
      // alongside the "—" delta to make the insufficient state legible).
      //
      // Thirds split is index-based (gap-index third / two-third points),
      // not value-based — feeding the chronological gap series in is the
      // right thing to do, same as pacingTrend / pacingHalves /
      // pacingMonotonicStreaks above. The section's `gaps` array is built
      // in chronological order from the pre-sorted `sortedFires` walk
      // above, which is exactly what the helper expects. We pass the
      // tolerance positionally (defaulted to PACING_THIRDS_EVEN_TOLERANCE_MS)
      // so the per-section classifier rides the same noise-floor as the
      // global row — a cross-surface consistency invariant the v1.49
      // smoke tests pin down.
      pacingThirdsOut = pacingThirdsFromGaps(gaps);

      // v1.50 — per-section pacing inflections. Delegate to the same shared
      // helper the global v1.50 row uses, so the per-section result is
      // bit-identical to what the global helper would produce on the same
      // gap pool. Inflection walking is index-based (pairwise comparison
      // of each interior gap with both neighbors) — feeding the
      // chronological gap series is exactly what the helper expects, same
      // as pacingTrend / pacingHalves / pacingMonotonicStreaks /
      // pacingThirds above. The helper handles the < 3 gaps degenerate
      // case internally (returns the count but zero polarity counts +
      // empty index lists — an interior position is required for any
      // peak / valley candidate), so a 2- or 3-fire section legitimately
      // produces a non-null count with zero polarity counts here without
      // any extra guarding.
      pacingInflectionsOut = pacingInflectionsFromGaps(gaps);

      // v1.52 — per-section pacing oscillation index. Delegate to the same
      // shared `pacingOscillationIndexFromInflections` helper the global
      // v1.51 row uses, fed with the per-section `pacingInflectionsOut`
      // struct we just computed above. This means the global and per-
      // section oscillation results are bit-identical on identical
      // inflection inputs — a cross-surface consistency invariant pinned
      // by the v1.52 smoke tests. Inflection-driven (not log-driven) so
      // we never re-walk the gap series; the helper handles the < 3 gaps
      // degenerate case internally and reports direction === 'insufficient'
      // with rate === null in that branch, matching the global helper.
      pacingOscillationOut = pacingOscillationIndexFromInflections(
        pacingInflectionsOut,
      );

      // v1.54 — per-section pacing lag-1 autocorrelation. Delegate to the
      // same shared `pacingAutocorrelationFromGaps` helper the global v1.53
      // row uses, fed with the per-section chronological `gaps` array we
      // already built above. This means the global and per-section
      // autocorrelation results are bit-identical on identical gap pools —
      // a cross-surface consistency invariant pinned by the v1.54 smoke
      // tests. The helper handles every degenerate case internally: a
      // section with < 2 gaps (single-fire / two-fire sections) collapses
      // to direction='insufficient' / r=null / pairCount=0, and a section
      // with all-equal intra-section gaps (zero variance) also collapses
      // to direction='insufficient' / r=null — so a 2-fire section
      // legitimately produces an 'insufficient' row here without any
      // extra guarding. Per-section gap series is already filtered (cue-
      // only, junk-firedAt rejected, ascending-sorted) by the upstream
      // section-stat walk, matching the global helper's defensive pre-pass.
      pacingAutocorrelationOut = pacingAutocorrelationFromGaps(gaps);
    }

    out.push({
      name: bucket.name,
      unsectioned: bucket.unsectioned,
      cuesFired: sortedFires.length,
      firstFireAt,
      lastFireAt,
      runtimeMs,
      avgGapMs,
      longestGapMs,
      medianGapMs,
      shortestGapMs,
      stdDevGapMs,
      coefficientOfVariation,
      iqrGapMs,
      madGapMs,
      pacingTrend: pacingTrendOut,
      pacingHalves: pacingHalvesOut,
      pacingMonotonicStreaks: pacingStreaksOut,
      pacingThirds: pacingThirdsOut,
      pacingInflections: pacingInflectionsOut,
      pacingOscillation: pacingOscillationOut,
      pacingAutocorrelation: pacingAutocorrelationOut,
    });
  }

  // Sort by first-fire wall-clock, ascending. This puts the chronologically
  // earliest section at the top of the table, matching the way operators
  // read a debrief.
  out.sort((a, b) => a.firstFireAt - b.firstFireAt);
  return out;
}

export function pacingSummary(bars: PacingBar[]): PacingSummary | null {
  if (!bars || bars.length === 0) return null;
  let min = bars[0].gapMs;
  let max = bars[0].gapMs;
  for (const b of bars) {
    if (b.gapMs < min) min = b.gapMs;
    if (b.gapMs > max) max = b.gapMs;
  }
  // Sort a copy for the median; the input order matters to the caller
  // (it's the playback chronology). Lower-middle pick is stable and avoids
  // half-integer ms values for even-length series.
  const sorted = [...bars].map((b) => b.gapMs).sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  return { minGapMs: min, maxGapMs: max, medianGapMs: median, count: bars.length };
}

// ---------------------------------------------------------------------------
// Section coloring — deterministic palette for cue categories
// ---------------------------------------------------------------------------
//
// The Show Summary's pacing chart is a row of bars, one per inter-cue gap.
// Plain bars tell the operator *how long* each gap was; coloring them by
// section tells them *whose pacing* it was. With section colors, a debrief
// glance turns "the show dragged in the middle" into "the BAND section
// dragged in the middle" — without the operator having to cross-reference
// the table below.
//
// Constraints the palette has to satisfy:
//   - Deterministic: a section named "VOX" should always be the same color
//     across runs, reloads, and machines. Operators learn the colors over
//     a tour; resampling at random would defeat that.
//   - Catch-all neutral: untagged cues and the "(unsectioned)" bucket
//     should NOT receive a vivid hue, otherwise they'd compete with named
//     sections for attention. They get a single muted gray that recedes.
//   - Distinguishable: collisions between two different section names
//     mapping to the same hue are unavoidable with a small palette, but
//     adjacent sections in playback order should usually differ. We use
//     FNV-1a-32 as the hash function — fast, no deps, well-distributed for
//     short string keys.
//   - Dark-theme friendly: every palette entry has enough saturation to
//     read against the modal's near-black background, but not so much that
//     the chart turns into a clown. The longest-gap highlight (an amber
//     stroke painted by PacingChart) stays legible on top of any of these
//     fills because none of them is the same amber.
//
// The palette is exported so the modal's section-pill renderer can match
// — that's the whole point of section colors, that the same hue means the
// same thing across surfaces.

/**
 * Muted neutral gray for untagged / catch-all cues. Same value as the bar
 * fill the chart used before section coloring landed, which keeps the
 * "no sections" baseline visually identical to the historical look — the
 * coloring scheme is purely additive for tagged shows.
 */
export const SECTION_COLOR_NEUTRAL = '#3a4659';

/**
 * Fixed palette used for named sections. Ten muted hues, picked to read
 * against the dark theme without overpowering each other or the amber
 * longest-gap accent. The order is chosen so the first few sections of a
 * show land on visually distant hues (blue, purple, pink, green) before
 * cycling into closer-keyed neighbors. Public for any future surface that
 * wants to mirror the chart's coloring.
 */
export const SECTION_PALETTE: readonly string[] = [
  '#5b8def', // blue
  '#a78bfa', // violet
  '#ec4899', // pink
  '#34d399', // emerald
  '#22d3ee', // cyan
  '#a3e635', // lime
  '#fb923c', // orange
  '#f87171', // soft red
  '#c084fc', // light purple
  '#2dd4bf', // teal
];

// FNV-1a 32-bit hash. Implemented inline so showStats stays dep-free and
// the smoke tests can pin it without importing a hash lib. Math.imul gives
// us proper 32-bit multiplication on V8 without needing to ToUint32 each
// step manually.
function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Map a section / cue-category name to a deterministic palette color. Pure:
 * same input always produces the same hex string. Empty / null / whitespace
 * names and the {@link UNSECTIONED_BUCKET} sentinel collapse to
 * {@link SECTION_COLOR_NEUTRAL} — the neutral gray reserved for "no signal
 * here" so it doesn't compete with named sections.
 *
 * Trim is applied before hashing so " VOX " and "VOX" land in the same
 * bucket — operators sometimes tag with surrounding whitespace by accident
 * and we don't want the chart and the breakdown table to disagree on which
 * color they're.
 *
 * Two distinct names can hash to the same palette index; that's an
 * unavoidable collision for any fixed-size palette. We accept it because
 * (a) most shows have <10 sections so collisions are rare in practice,
 * (b) the section-name label still appears in tooltips and the breakdown
 * table so there's no ambiguity in identifying the section, and (c) the
 * alternative — assigning colors in first-appearance order — would mean
 * the same section gets a different color on different nights, which
 * defeats the whole point of operators learning the colors over a tour.
 */
export function sectionColor(name: string | null | undefined): string {
  if (name == null) return SECTION_COLOR_NEUTRAL;
  const trimmed = String(name).trim();
  if (trimmed.length === 0) return SECTION_COLOR_NEUTRAL;
  if (trimmed === UNSECTIONED_BUCKET) return SECTION_COLOR_NEUTRAL;
  const idx = fnv1a32(trimmed) % SECTION_PALETTE.length;
  return SECTION_PALETTE[idx];
}

/**
 * One legend entry for the pacing chart — a section name paired with the
 * color the chart paints its bars and the bar count for that section. The
 * UI uses this to render a small chip row beneath the chart so the
 * operator can read "blue = VOX, violet = BAND" without hovering a bar.
 *
 * `unsectioned` flips true for the catch-all bucket of untagged cues so
 * the renderer can italicize that chip's label, matching the
 * {@link sectionStats} table convention.
 */
export interface PacingLegendEntry {
  /** Display name. Either the trimmed category snapshot or {@link UNSECTIONED_BUCKET}. */
  name: string;
  /** Hex color matching the bar fill — same value `sectionColor(name)` would return. */
  color: string;
  /** Number of bars in the chart that belong to this section. ≥ 1. */
  count: number;
  /** True for the catch-all "(unsectioned)" bucket — UI italicizes its label. */
  unsectioned: boolean;
}

/**
 * Build the legend rows for a pacing chart given its bar series. Order is
 * *first-occurrence in playback*: the section whose first bar appears
 * earliest comes first. This matches both how the operator read the show
 * unfold and how `sectionStats` sorts the breakdown table, so the legend,
 * the chart, and the table all read in the same direction.
 *
 * Returns an empty array when there are no bars or every bar is untagged
 * (in the latter case the chart would be one neutral color and a legend
 * showing only "(unsectioned)" would just be visual noise — the caller
 * checks `length > 0` to decide whether to render).
 *
 * Why operate on `PacingBar[]` rather than re-walking the show log? The
 * bars are already filtered/sorted exactly the way we need: cue-only,
 * playback-ordered, with the cueCategory snapshot already trimmed and
 * normalized. Re-walking would duplicate that work and risk drift.
 *
 * Pure helper — same input always yields the same output. Safe in tests.
 */
export function pacingLegend(bars: PacingBar[]): PacingLegendEntry[] {
  if (!bars || bars.length === 0) return [];
  // Map keyed by name; iteration order = insertion order in JS Maps, which
  // is the first-occurrence order we want.
  const byName: Map<string, PacingLegendEntry> = new Map();
  let hasAnyTagged = false;
  for (const bar of bars) {
    const name = bar.cueCategory && bar.cueCategory.trim().length > 0
      ? bar.cueCategory.trim()
      : UNSECTIONED_BUCKET;
    const unsectioned = name === UNSECTIONED_BUCKET;
    if (!unsectioned) hasAnyTagged = true;
    const existing = byName.get(name);
    if (existing) {
      existing.count += 1;
    } else {
      byName.set(name, {
        name,
        color: sectionColor(name),
        count: 1,
        unsectioned,
      });
    }
  }
  // If the entire chart is untagged, suppress the legend — a single neutral
  // chip labelled "(unsectioned)" tells the operator nothing they couldn't
  // already see from the bars themselves. The chart still renders; only
  // the legend hides.
  if (!hasAnyTagged) return [];
  return Array.from(byName.values());
}

// ---------------------------------------------------------------------------
// Section CSV export
// ---------------------------------------------------------------------------
//
// The Show Summary modal renders a per-section breakdown table — one row per
// cue category, with cue counts and intra-section pacing. That table is great
// for at-a-glance debrief, but operators also want the same numbers in a CSV
// they can open in a spreadsheet, paste into a director's email, or feed into
// a multi-show pacing comparison. This is the spreadsheet-friendly companion
// to the Show Log CSV (which is per-cue): one row per *section* rather than
// one row per cue, with the same intra-section gap math the modal renders.
//
// The added value over the show-log CSV is `runtimeFraction` — each section's
// runtime as a fraction of total show runtime — which is awkward to compute
// from a per-cue export but is the number a band manager actually asks for
// ("how much of the night was the BAND section?"). It's pre-computed here so
// the spreadsheet doesn't have to re-derive it from a SUMIF over the cue log.
//
// Wall-clock total runtime is `lastFireAt(any) - firstFireAt(any)` — the
// total span of the show, which is what `totalShowDurationMs(log)` returns.
// We use that as the denominator rather than summing per-section runtimes,
// because cross-section "filler" gaps (transitions, applause) are part of the
// show but not part of any section's runtime — so a sum of section fractions
// will typically be < 1.0, and that's the honest answer. A row whose section
// runtime equals total show runtime would only happen in a single-section
// show (one category for the whole evening), and the math collapses to 1.0
// for that single row, which is what an operator expects.
//
// Pure — same log always returns the same string. Smoke-tested for empty
// log → header-only output, single-section / multi-section behavior,
// fraction math, CSV escaping for section names with commas/quotes, and
// untagged-bucket labeling.

/**
 * Serialize the per-section pacing breakdown to CSV. Same shape as the
 * Show Summary modal's "By section" table, plus a `runtimeFraction` column
 * (0..1) so spreadsheets can chart proportional show time without a SUMIF
 * pre-pass. Returns header-only output (one trailing newline) for an empty
 * log so a downstream pipeline that pipes `head -1` always gets the column
 * names regardless of whether any cues fired.
 *
 * Column order is intentional and stable — once shipped, future additions
 * append on the right so saved spreadsheet pivots / formulas keep working:
 *
 *   index, section, cuesFired, runtimeMs, runtimeFraction,
 *   avgGapMs, longestGapMs, firstFireAt, medianGapMs, shortestGapMs
 *
 * `runtimeFraction` is dimensionless (0..1, six-decimal precision so a 1ms
 * span in a 1-hour show doesn't round to zero). `firstFireAt` is ISO-8601
 * for spreadsheet date parsing parity with the show-log CSV. Everything
 * else is integer ms or count.
 *
 * The catch-all "(unsectioned)" bucket appears in the output exactly when
 * `sectionStats` returns it — the CSV doesn't second-guess the aggregator.
 * Section names with commas, quotes, or newlines are RFC-4180 escaped via
 * the same helper used by `formatShowLogCsv`.
 *
 * v1.28 added the `medianGapMs` column to the right edge; v1.29 appended
 * `shortestGapMs` next to it. Append-only so a spreadsheet pivot built on a
 * v1.16–v1.28 export keeps reading the same way; the new columns simply
 * show up as extra cells on the right that older pivots ignore. Same
 * blank-rather-than-zero rule as the avg / longest / median columns —
 * single-fire sections (no inter-cue interval to compute a min over) emit
 * empty rather than 0 so AVG() over the column isn't dragged toward zero
 * by no-data rows.
 */
export function formatSectionStatsCsv(log: ShowLog): string {
  const header =
    'index,section,cuesFired,runtimeMs,runtimeFraction,avgGapMs,longestGapMs,firstFireAt,medianGapMs,shortestGapMs,stdDevGapMs,coefficientOfVariation,iqrGapMs,madGapMs,pacingTrendDirection,pacingTrendSlopeMsPerCue,pacingTrendRSquared,pacingHalvesDirection,pacingHalvesDeltaMs,pacingStreaksLongestIncreasingGaps,pacingStreaksLongestDecreasingGaps,pacingThirdsDirection,pacingThirdsDeltaMs,pacingInflectionPeakCount,pacingInflectionValleyCount,pacingOscillationDirection,pacingOscillationRate,pacingAutocorrelationDirection,pacingAutocorrelationR';

  // No cues fired at all → header-only output. We still emit a trailing
  // newline so downstream `cat`-style concatenation Just Works.
  const sections = sectionStats(log);
  if (sections.length === 0) return header + '\n';

  // Total show span — denominator for runtimeFraction. Falls back to 0 when
  // the log has fewer than two cue fires (totalShowDurationMs returns null
  // in that case). A zero denominator collapses to a fraction of 0 for every
  // single-fire row, which reads honestly as "no measurable runtime span".
  const totalDur = totalShowDurationMs(log) ?? 0;

  const rows: string[] = [header];
  sections.forEach((sec, i) => {
    // Six decimals: enough precision for a 1ms span in a 1-hour show
    // (1 / 3_600_000 ≈ 2.78e-7) without leaking float-arithmetic noise into
    // the CSV. zero denominator yields '0' rather than NaN — defensive.
    const fraction =
      totalDur > 0 ? (sec.runtimeMs / totalDur).toFixed(6) : '0';

    const fields = [
      String(i + 1),
      // Section name — RFC-4180 escape so a hand-typed " VOX, BAND " or
      // a stray quote can't break the row.
      csvEscSection(sec.name),
      String(sec.cuesFired),
      String(sec.runtimeMs),
      fraction,
      // Null gap fields (single-fire sections) emit blank rather than 0 so
      // pivot tables averaging the column can't be misled by synthetic zeros.
      sec.avgGapMs === null ? '' : String(Math.round(sec.avgGapMs)),
      sec.longestGapMs === null ? '' : String(sec.longestGapMs),
      // ISO-8601 — same convention as `firedAt` in the show-log CSV so
      // spreadsheet date parsers don't have to special-case this column.
      Number.isFinite(sec.firstFireAt) ? new Date(sec.firstFireAt).toISOString() : '',
      // medianGapMs — appended in v1.28. Integer (medians of integer-ms
      // wall-clock observations are themselves observed-and-integer), blank
      // for single-fire sections so spreadsheet AVG() pivots aren't poisoned
      // by synthetic zeros — same blank-rather-than-zero rule as avg/longest.
      sec.medianGapMs === null ? '' : String(sec.medianGapMs),
      // shortestGapMs — appended in v1.29. Min of intra-section gaps,
      // integer-ms (literal min over integer observations is itself an
      // integer), blank-not-zero on single-fire sections per the same rule.
      sec.shortestGapMs === null ? '' : String(sec.shortestGapMs),
      // stdDevGapMs — appended in v1.33. Population standard deviation of
      // intra-section gaps. Rounded to integer ms (sub-ms precision is
      // floating-point noise on integer-ms observations); blank-not-zero
      // on single-fire sections so spreadsheet AVG() over the column
      // isn't dragged toward zero by no-data rows.
      sec.stdDevGapMs === null ? '' : String(Math.round(sec.stdDevGapMs)),
      // coefficientOfVariation — appended in v1.33. Dimensionless ratio
      // (stdDev / mean), six-decimal precision so a 0.1234 reads as
      // 0.123400 (matches `runtimeFraction`'s precision convention so a
      // CSV reader doesn't have to learn two precisions). Blank for
      // single-fire sections AND for the rare zero-mean-gap case (CV is
      // undefined when mean is zero).
      sec.coefficientOfVariation === null
        ? ''
        : sec.coefficientOfVariation.toFixed(6),
      // iqrGapMs — appended in v1.37 as column 13. Inter-
      // quartile range (p75 - p25) of intra-section gaps, integer-ms
      // (the IQR is a difference of two observed integer-ms gaps so it's
      // itself an integer). Blank-not-zero on single-fire sections so
      // spreadsheet AVG() over the column isn't dragged toward zero by
      // no-data rows — same blank-rather-than-zero rule as the rest of
      // the per-section gap fields. Single-gap sections legitimately
      // emit `0` (p25 == p75 collapses the IQR to zero), distinguishing
      // them from no-data single-fire sections — a downstream pivot can
      // count "sections with measurable spread" by filtering iqrGapMs > 0.
      sec.iqrGapMs === null ? '' : String(sec.iqrGapMs),
      // madGapMs — appended in v1.40 as column 14 (rightmost). Population
      // Median Absolute Deviation over intra-section gaps. The IQR / MAD
      // are both robust dispersion reads (the IQR ignores outlier tails;
      // the MAD has a 50% breakdown point) — they disagree on outlier-
      // heavy fixtures (six tight 100ms gaps + one 10s outlier produces
      // MAD = 0 but a non-zero IQR is also possible depending on quartile
      // rounding), and reading them together with stdDev/CV in column 11
      // / 12 fingerprints the section's outlier shape. Integer-ms — the
      // MAD is a median of absolute differences of integer-ms gaps, so
      // it's itself an integer. Blank-not-zero on single-fire sections so
      // spreadsheet AVG() over the column isn't dragged toward zero by
      // no-data rows; single-gap sections legitimately emit `0` (the only
      // observation IS its own median, deviation = 0), distinguishing
      // them from no-data single-fire sections.
      sec.madGapMs === null ? '' : String(sec.madGapMs),
      // pacingTrendDirection — appended in v1.42 as column 15. Operator-
      // readable bucket: 'insufficient' | 'steady' | 'accelerating' |
      // 'decelerating'. Always emitted (even on single-fire sections,
      // where direction === 'insufficient') so a downstream pivot can
      // count sections by direction without conditionally guarding the
      // column. Schema is additive — older v1.40 readers ignore the
      // three new trailing columns cleanly.
      sec.pacingTrend.direction,
      // pacingTrendSlopeMsPerCue — appended in v1.42 as column 16. Raw
      // signed slope from the per-section least-squares fit, integer-ms
      // rounded to integer (sub-ms precision is floating-point noise on
      // integer-ms gap observations). Blank when the slope is null
      // (direction === 'insufficient' or the regression was degenerate)
      // — same blank-rather-than-zero rule as the other gap-derived
      // metrics so a spreadsheet AVG() pivot isn't dragged toward zero
      // by no-data rows.
      sec.pacingTrend.slopeMsPerCue === null
        ? ''
        : String(Math.round(sec.pacingTrend.slopeMsPerCue)),
      // pacingTrendRSquared — appended in v1.42 as column 17 (rightmost).
      // Coefficient of determination in [0, 1] for the per-section fit;
      // pairs with the slope so a downstream consumer can filter for
      // sections whose trend is a genuine signal (high r²) vs. noise
      // (low r²). Six-decimal precision matches the v1.33 CV column so
      // a CSV reader doesn't have to learn two ratio precisions. Blank
      // when null (insufficient sample, or zero-variance signal where
      // r² is undefined).
      sec.pacingTrend.rSquared === null
        ? ''
        : sec.pacingTrend.rSquared.toFixed(6),
      // pacingHalvesDirection — appended in v1.45 as column 18. Operator-
      // readable bucket: 'insufficient' | 'even' | 'sped-up' | 'slowed-
      // down'. Always emitted (even on short sections, where direction ===
      // 'insufficient') so a downstream pivot can count sections by
      // halves direction without conditionally guarding the column.
      // Schema is additive — older v1.42 readers ignore the two new
      // trailing columns cleanly.
      sec.pacingHalves.direction,
      // pacingHalvesDeltaMs — appended in v1.45 as column 19 (rightmost).
      // Median delta (secondHalf − firstHalf) in ms. Negative = sped up
      // (second half tighter); positive = slowed down (second half looser).
      // Integer-rounded — sub-ms precision is floating-point noise on
      // integer-ms gap observations. Blank when the delta is null
      // (direction === 'insufficient' — same blank-rather-than-zero rule
      // as the rest of the gap-derived metrics so a spreadsheet AVG()
      // pivot isn't dragged toward zero by no-data rows). A legitimate
      // 'even' result with delta exactly zero emits "0" (distinguishable
      // from blank).
      sec.pacingHalves.deltaMs === null
        ? ''
        : String(Math.round(sec.pacingHalves.deltaMs)),
      // pacingStreaksLongestIncreasingGaps — appended in v1.48 as column
      // 20. Length of the longest strictly-increasing run of consecutive
      // intra-section gaps (sustained deceleration without reversal).
      // Always emitted as an integer >= 0 — a single-fire / two-fire
      // section legitimately reports `0` (no run of length >= 2 is
      // possible), distinguishable from a multi-fire section that
      // genuinely had no monotone push (which also reports `0`). Schema
      // is additive — older v1.45 readers ignore the two new trailing
      // columns cleanly. Length is in gap-units (matches the rest of
      // the showStats vocabulary): a length-3 run involves 3 gaps and 4
      // cues. Strict monotonicity is required (a flat gap-pair ends
      // both polarities), so an all-equal-gap section produces both
      // streak columns = 0.
      String(sec.pacingMonotonicStreaks.longestIncreasingGaps),
      // pacingStreaksLongestDecreasingGaps — appended in v1.48 as
      // column 21 (rightmost). Symmetric counterpart to the increasing
      // column above; surfaces the longest strictly-decreasing run
      // (sustained acceleration without reversal). Same emission rules
      // — always integer >= 0, no blanks, length in gap-units, strict
      // monotonicity. Pairs naturally with the increasing column for a
      // one-glance "did this section have a sustained directional
      // push?" read: high in either column = locally directional;
      // both at 0 = noisy or genuinely steady (cross-reference with
      // the v1.42 trend column at index 15-17 to disambiguate).
      String(sec.pacingMonotonicStreaks.longestDecreasingGaps),
      // pacingThirdsDirection — appended in v1.49 as column 22. Operator-
      // readable bucket: 'insufficient' | 'even' | 'accelerating' |
      // 'decelerating' | 'peak-middle' | 'saggy-middle' | 'mixed'. Always
      // emitted (even on short sections, where direction === 'insufficient')
      // so a downstream pivot can count sections by thirds direction without
      // conditionally guarding the column. Schema is additive — older v1.48
      // readers ignore the two new trailing columns cleanly. Distinct from
      // pacingHalvesDirection at column 18: a tight-loose-tight section
      // reads 'even' on halves but 'saggy-middle' here, which is the design
      // point of having both columns side-by-side.
      sec.pacingThirds.direction,
      // pacingThirdsDeltaMs — appended in v1.49 as column 23 (rightmost).
      // Median delta (lastThird − firstThird) in ms. Negative = section
      // accelerated net (last third tighter than first); positive = section
      // decelerated net (last third looser than first). Integer-rounded —
      // sub-ms precision is floating-point noise on integer-ms gap
      // observations. Blank when the delta is null (direction ===
      // 'insufficient' — same blank-rather-than-zero rule as the rest of
      // the gap-derived metrics so a spreadsheet AVG() pivot isn't dragged
      // toward zero by no-data rows). A legitimate 'even' result with delta
      // exactly zero emits "0" (distinguishable from blank). Note this is
      // the *net* span (first→last); the per-transition deltas
      // (first→middle and middle→last) live in the JSON face for archival
      // pipelines and aren't surfaced as separate CSV columns to avoid
      // breaking spreadsheets that index by column count.
      sec.pacingThirds.deltaMs === null
        ? ''
        : String(Math.round(sec.pacingThirds.deltaMs)),
      // pacingInflectionPeakCount — appended in v1.50 as column 24. Number
      // of strict local maxima in the section's intra-section gap series
      // (gap-indices i where gaps[i-1] < gaps[i] > gaps[i+1]). Always
      // emitted as an integer >= 0 — sections with fewer than 3 gaps
      // legitimately report `0` (no interior position to be a candidate),
      // distinguishable from a multi-fire section that genuinely had no
      // strict local maxima (which also reports `0`). Schema is additive
      // — older v1.49 readers ignore the two new trailing columns
      // cleanly. We emit the *count* (not the index list) in CSV because
      // a variable-width array would break spreadsheet column alignment;
      // the full index list lives in the JSON face for archival pipelines
      // that need to render per-gap markers.
      String(sec.pacingInflections.peakCount),
      // pacingInflectionValleyCount — appended in v1.50 as column 25
      // (rightmost). Symmetric counterpart to the peak column above;
      // surfaces strict local minima (gap-indices i where
      // gaps[i-1] > gaps[i] < gaps[i+1]). Same emission rules — always
      // integer >= 0, no blanks, count not index list. Pairs naturally
      // with the peak column for a one-glance "did this section
      // oscillate?" read: high in either or both columns = the operator
      // changed pacing direction often within the section; both at 0 =
      // section was monotone or held steady (cross-reference with the
      // v1.48 streak columns at index 20-21 to disambiguate which case).
      String(sec.pacingInflections.valleyCount),
      // pacingOscillationDirection — appended in v1.52 as column 26. The
      // 4-bucket classifier ('monotone' / 'mixed' / 'oscillatory' /
      // 'insufficient') from the per-section oscillation index. Always
      // emitted (including the 'insufficient' sentinel for short
      // sections) so a downstream pivot can count sections by
      // oscillation-direction without conditionally guarding the column,
      // mirroring the v1.49 `pacingThirdsDirection` always-emit rule.
      // Schema is additive — older v1.51 readers ignore the two new
      // trailing columns cleanly. Cross-references the v1.50 inflection
      // count columns (24-25) and v1.48 streak columns (20-21) to give
      // the operator three lenses on local pacing direction in a single
      // spreadsheet row.
      sec.pacingOscillation.direction,
      // pacingOscillationRate — appended in v1.52 as column 27 (rightmost).
      // The 0..1 normalized inflection rate from the per-section
      // oscillation index. Emitted with 4-decimal precision (matching the
      // global v1.32 stdDev / v1.41 trend slope rounding convention so
      // cross-surface CSV reads stay aligned) and blank when the rate is
      // null (direction === 'insufficient' — same blank-rather-than-zero
      // rule as the rest of the gap-derived metrics so a spreadsheet AVG()
      // pivot isn't dragged toward zero by no-data rows). A legitimate
      // 'monotone' result with rate exactly 0 emits "0.0000"
      // (distinguishable from blank).
      sec.pacingOscillation.rate === null
        ? ''
        : sec.pacingOscillation.rate.toFixed(4),
      // pacingAutocorrelationDirection — appended in v1.54 as column 28. The
      // 4-bucket classifier ('alternating' / 'independent' / 'clustering' /
      // 'insufficient') from the per-section lag-1 autocorrelation. Always
      // emitted (including the 'insufficient' sentinel for short / flat-
      // pacing sections) so a downstream pivot can count sections by
      // autocorrelation-direction without conditionally guarding the
      // column, mirroring the v1.49 `pacingThirdsDirection` and v1.52
      // `pacingOscillationDirection` always-emit rules. Schema is additive
      // — older v1.52 readers ignore the two new trailing columns cleanly.
      // Cross-references the v1.50 inflection columns (24-25), v1.48 streak
      // columns (20-21), and v1.52 oscillation columns (26-27) to give the
      // operator four lenses on local pacing direction (and now magnitude
      // prediction) in a single spreadsheet row.
      sec.pacingAutocorrelation.direction,
      // pacingAutocorrelationR — appended in v1.54 as column 29 (rightmost).
      // The Pearson lag-1 correlation of the section's intra-section gap
      // series, in [-1, 1] in the limit. Emitted with 4-decimal precision
      // (matching the v1.32 stdDev / v1.41 trend slope / v1.52 oscillation-
      // rate rounding convention so cross-surface CSV reads stay aligned)
      // and blank when null (direction === 'insufficient' — same blank-
      // rather-than-zero rule as the rest of the gap-derived metrics so a
      // spreadsheet AVG() pivot isn't dragged toward zero by no-data rows).
      // A legitimate 'independent' result with r exactly 0 emits "0.0000"
      // (distinguishable from blank). Negative values carry the explicit
      // minus sign (e.g. "-0.7800") — the unsigned `+0.4200` styling that
      // `fmtAutocorrelation` uses for the on-screen modal isn't applied to
      // the CSV column, since spreadsheet number parsers reject leading
      // `+` signs on numeric cells.
      sec.pacingAutocorrelation.r === null
        ? ''
        : sec.pacingAutocorrelation.r.toFixed(4),
    ];
    rows.push(fields.join(','));
  });
  return rows.join('\n') + '\n';
}

/**
 * RFC-4180 minimal CSV field escape. Internal helper for
 * formatSectionStatsCsv — duplicated from `csvEsc` in types/scene.ts so this
 * module stays free of inbound imports back into the type-definitions file
 * (showStats already pulls types *from* there; we don't want a cycle).
 */
function csvEscSection(s: string): string {
  if (s === '') return '';
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

// ---------------------------------------------------------------------------
// Plain-text Show Summary (v1.17)
// ---------------------------------------------------------------------------
//
// The Show Summary modal is the on-screen post-show breakdown. The CSV
// exports are the spreadsheet-pivot view of the same data. This formatter
// produces the *third* face of the same data — a plain-text rendering an
// operator can paste into Slack, an email, or a notes app to share the
// pacing story with the band, manager, or stage manager seconds after the
// last cue fires.
//
// Why text-flavored markdown specifically? Because the most common destinations
// for a post-show recap (Slack, email, Apple Notes, iMessage) all render
// "naive markdown" — bullet lists, leading hashes for headings, `code spans` —
// in a recognizable way without requiring a markdown-aware client. The output
// is also legible as raw text in places that don't render markdown at all
// (a copy-paste into a terminal, a printed page).
//
// Output structure mirrors the modal so the operator's mental model carries
// across surfaces:
//   1. Title + headline numbers
//   2. Longest-gap pull-quote (when applicable)
//   3. Section breakdown table (when there are 2+ sections)
//   4. Cue timeline
//   5. Markers list
//
// All math comes from the same helpers the modal uses (`computeShowStats`,
// `cueTimeline`, `sectionStats`, `totalShowDurationMs`), so the modal and
// the text export can never disagree about a number — they're literally the
// same numbers, formatted differently. Pure-of-log: same input always yields
// the same string. Smoke-tested in `_smoke.ts`.

/**
 * Format a wall-clock ms timestamp into a local time-of-day string for the
 * text summary. Mirrors the ShowSummaryModal's `wallClock` helper but lives
 * here so the formatter is self-contained.
 */
function fmtWallClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  return new Date(ms).toLocaleTimeString();
}

/**
 * Format a wall-clock total-duration like 1:23:45 (no fractional seconds).
 * Used for "Total runtime" in the headline row, where tenths-of-second noise
 * doesn't help anyone and just inflates the line length.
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
 * Resolve a scene-slot index into a human-readable label. Mirrors the
 * sceneLabel helper in ShowSummaryModal but operates on a {slot, name} pair
 * the caller can synthesize from a slot array — keeps showStats free of any
 * dependency on the Scene type's full shape (we only need the name string).
 *
 * `slotNames[i]` is null for empty slots and a string for populated ones.
 * Returns "—" for missing slots and a "NN — name" form for populated ones,
 * matching the modal's convention.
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

/**
 * Public options for {@link formatShowSummaryText}. All fields are optional;
 * callers can pass `{}` to get the modal-equivalent default rendering. Kept
 * as a struct (rather than positional args) so future flags don't churn the
 * call signature.
 */
export interface ShowSummaryTextOptions {
  /**
   * Optional title shown at the top of the summary, e.g. "Saturday — main
   * stage". Defaults to "Show Summary" when absent. Always followed by a
   * blank line so the rest of the document reads cleanly.
   */
  title?: string;
  /**
   * Cap on cue timeline rows included in the output. Long shows (200+ cues)
   * blow past most chat clients' message limits; capping here keeps the paste
   * usable. The summary appends a "(N more cues…)" footer when truncation
   * happens so the reader knows there's more in the modal/CSV. Default is no
   * cap (full timeline). Pass a positive integer to enable.
   */
  maxTimelineRows?: number;
  /**
   * Cap on the v1.23 "Top pacing dips" section. Floored to an integer;
   * values <= 0 suppress the section entirely (useful when the destination
   * already shows the full pacing chart and the bullet list would duplicate
   * info). Defaults to {@link TOP_GAPS_DEFAULT_N} so the markdown export
   * mirrors the on-screen modal by default.
   */
  topGapsN?: number;
  /**
   * Cap on the v1.25 "Top markers used" section. Floored to an integer;
   * values <= 0 suppress the section entirely (useful when the destination
   * already prints the full markers list and the marker-frequency rollup
   * would duplicate info). Defaults to {@link TOP_MARKERS_DEFAULT_N} so the
   * markdown export mirrors the on-screen modal and HTML printout panels
   * by default.
   */
  topMarkersN?: number;
  /**
   * Cap on the v1.26 "Top tight clusters" section — symmetric counterpart
   * to topGapsN. Surfaces the tightest inter-cue intervals so a debrief
   * paste reads the operator's busy-stretches story alongside the slow
   * stretches. Floored to an integer; values <= 0 suppress the section
   * entirely. Defaults to {@link TOP_SHORTEST_GAPS_DEFAULT_N} so the
   * markdown export mirrors the on-screen modal by default.
   *
   * Note: the section is also suppressed when the show has fewer than two
   * inter-cue gaps (so a single-fire show doesn't paint an empty list) —
   * see the rendering site for the suppression rule. The cap controls how
   * many rows make it through *when* the section renders.
   */
  topShortestGapsN?: number;
  /**
   * Override the percentile set for the v1.27 "Pacing distribution" section.
   * Defaults to {@link GAP_PERCENTILES_DEFAULT} (p25/p50/p75/p90/p99) so the
   * markdown export mirrors the on-screen modal by default. Pass a custom
   * list (e.g. `[10, 50, 90]`) for a different shape; pass `[]` to suppress
   * the section entirely. Out-of-range / non-finite / duplicate entries are
   * silently dropped, matching `gapPercentiles`.
   *
   * Note: the section is also suppressed when the show has fewer than two
   * inter-cue gaps — a single observed gap can't tell a distribution story.
   */
  gapPercentiles?: readonly number[];
  /**
   * Bucket width (ms) for the v1.30 "Cue density over time" section. Defaults
   * to {@link CUE_DENSITY_DEFAULT_BUCKET_MS} (5 minutes). Non-positive / non-
   * finite values silently fall back to the default — same defensive posture
   * as the JSON export's `densityBucketMs`. Pass `0` (or any non-positive
   * value) to fall back to the default; the section can be suppressed via
   * {@link suppressCueDensity} for callers who want a clean omit.
   */
  densityBucketMs?: number;
  /**
   * Suppress the v1.30 "Cue density over time" section entirely (the
   * markdown export omits it without rendering a header). Useful for chat
   * destinations where the timeline already conveys density via individual
   * cue rows, or for archival pipelines that consume the JSON `cueDensity`
   * field instead. Defaults to false (the section renders by default,
   * mirroring the on-screen modal).
   */
  suppressCueDensity?: boolean;
  /**
   * Suppress the v1.41 "Pacing trend" section entirely (the markdown export
   * omits it without rendering a header). Useful for chat destinations where
   * the percentile fingerprint above already conveys enough about pacing, or
   * for archival pipelines that consume the JSON `pacingTrend` field instead.
   * Defaults to false (the section renders by default when there are
   * `PACING_TREND_MIN_GAPS` or more inter-cue gaps, mirroring the on-screen
   * modal).
   */
  suppressPacingTrend?: boolean;
  /**
   * Suppress the v1.43 "Pacing trend leaderboard" section entirely (the
   * markdown export omits it without rendering a header). Useful for chat
   * destinations where the per-section table already lists each section's
   * trend and the leaderboard's "most" picks would just restate two of
   * those rows; or for archival pipelines that consume the JSON
   * `pacingTrendLeaderboard` field instead. Defaults to false (the section
   * renders by default when at least one section is eligible for ranking,
   * mirroring the on-screen modal).
   */
  suppressPacingTrendLeaderboard?: boolean;
  /**
   * Suppress the v1.44 "Pacing halves" section entirely (the markdown
   * export omits it without rendering a header). Useful for chat
   * destinations where the v1.41 pacing trend section already conveys
   * direction and the halves comparison's step-vs-slope second opinion
   * would feel like a restatement; or for archival pipelines that consume
   * the JSON `pacingHalves` field instead. Defaults to false (the section
   * renders by default when there are at least
   * {@link PACING_HALVES_MIN_GAPS} gaps, mirroring the on-screen modal).
   */
  suppressPacingHalves?: boolean;
  /**
   * Suppress the v1.45 "Pacing thirds" section entirely (the markdown
   * export omits it without rendering a header). Useful for chat
   * destinations where the v1.41 trend / v1.44 halves sections already
   * convey direction and the thirds three-act resolution would feel like
   * a restatement; or for archival pipelines that consume the JSON
   * `pacingThirds` field instead. Defaults to false (the section renders
   * by default when there are at least {@link PACING_THIRDS_MIN_GAPS}
   * gaps, mirroring the on-screen modal).
   */
  suppressPacingThirds?: boolean;
  /**
   * Suppress the v1.46 "Monotonic pacing streaks" section entirely (the
   * markdown export omits it without rendering a header). Useful for
   * chat destinations where the v1.41 trend / v1.44 halves / v1.45
   * thirds sections already convey direction at the aggregate level
   * and the local-streak callout would feel like a restatement; or for
   * archival pipelines that consume the JSON
   * `pacingMonotonicStreaks` field instead. Defaults to false (the
   * section renders by default when at least one polarity reaches
   * length >= 2, mirroring the on-screen modal).
   */
  suppressPacingMonotonicStreaks?: boolean;
  /**
   * Suppress the v1.50 "Pacing inflections" section entirely (the markdown
   * export omits it without rendering a header). Useful for chat
   * destinations where the v1.46 monotonic streaks section already conveys
   * micro-pattern direction and the inflection count would feel like a
   * restatement; or for archival pipelines that consume the JSON
   * `pacingInflections` field instead. Defaults to false (the section
   * renders by default when `inflectionCount >= 1`, mirroring the on-
   * screen modal).
   */
  suppressPacingInflections?: boolean;
  /**
   * Suppress the v1.51 "Pacing oscillation" section entirely (the markdown
   * export omits it without rendering a header). Useful for chat
   * destinations where the v1.50 inflection-count section already conveys
   * micro-pattern direction and the normalized rate would feel like a
   * restatement; or for archival pipelines that consume the JSON
   * `pacingOscillation` field instead. Defaults to false (the section
   * renders by default when `direction !== 'insufficient'`, mirroring the
   * on-screen modal's threshold for surfacing a measurable rate).
   */
  suppressPacingOscillation?: boolean;
  /**
   * Suppress the v1.53 "Pacing autocorrelation" section entirely (the markdown
   * export omits it without rendering a header). Useful for chat destinations
   * where the v1.51 oscillation section already conveys the pacing-shape
   * read and a second statistical lens would feel redundant; or for archival
   * pipelines that consume the JSON `pacingAutocorrelation` field instead.
   * Defaults to false (the section renders by default when
   * `direction !== 'insufficient'`, mirroring the on-screen modal's
   * threshold for surfacing a measurable correlation).
   */
  suppressPacingAutocorrelation?: boolean;
}

/**
 * Render a plain-text Show Summary suitable for pasting into Slack, email,
 * or notes. Pure — same inputs always produce the same string.
 *
 * @param log        the show log to summarize
 * @param slotNames  scene slot 0..99 → display name, or null for empty slots.
 *                   Use `slots.map(s => s?.meta.name ?? null)` from the caller.
 * @param opts       optional rendering tweaks (title, timeline cap)
 *
 * The output is line-oriented and uses leading `# ` for the title heading,
 * bullet `• ` markers for list items, and aligned `key: value` pairs in the
 * stats block. No raw markdown that would render as bold/italic in casual
 * destinations (so a stray `*` in a cue label doesn't accidentally boldface
 * downstream). Each major section is separated by a blank line.
 *
 * Empty-log handling: returns a short, honest "no data" stub rather than an
 * empty string. The operator can copy-paste it without thinking, and the
 * recipient still gets the show's title (if provided).
 */
export function formatShowSummaryText(
  log: ShowLog,
  slotNames: ReadonlyArray<string | null>,
  opts: ShowSummaryTextOptions = {}
): string {
  const title = (opts.title ?? '').trim() || 'Show Summary';
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push('');

  const stats = computeShowStats(log);
  const totalDur = totalShowDurationMs(log);

  // Empty log: emit a friendly stub. We don't synthesize zeros for the stats
  // (a "0 cues fired" headline reads honest but the rest is misleading), so
  // the body collapses to a single line that says exactly what's true.
  if (log.entries.length === 0 || stats.cuesFired + stats.markersDropped === 0) {
    lines.push('No cues fired or markers dropped yet.');
    return lines.join('\n');
  }

  // ---------- Headline ------------------------------------------------------
  // Order matches the modal's top stats grid for cross-surface familiarity.
  // We intentionally use space-aligned key:value lines rather than a markdown
  // table — most chat clients render tables badly, and the alignment reads
  // fine in plain text.
  const headline: Array<[string, string]> = [
    ['Total runtime', fmtTotalDuration(totalDur)],
    ['Cues fired',    String(stats.cuesFired)],
    ['Markers',       String(stats.markersDropped)],
    ['Avg gap',       fmtGap(stats.avgGapMs)],
    ['Longest gap',   fmtGap(stats.longestGapMs)],
    ['First fire',    stats.firstFireAt === null ? '—' : fmtWallClock(stats.firstFireAt)],
    ['Last fire',     stats.lastFireAt === null ? '—' : fmtWallClock(stats.lastFireAt)],
  ];
  // "Pace" — cues per wall-clock minute, averaged over total runtime. Mirrors
  // the modal's stat. Hidden when there's no measurable runtime (e.g. a
  // single cue fire) so we don't divide by zero.
  if (totalDur !== null && totalDur > 0 && stats.cuesFired > 0) {
    const paceCuesPerMin = stats.cuesFired / Math.max(1, totalDur / 60_000);
    headline.push(['Pace', `${paceCuesPerMin.toFixed(1)} /min`]);
  }
  // Pad keys to a uniform column for legibility. Width is the max key length;
  // we keep this simple because the keys are a fixed small set.
  const keyWidth = Math.max(...headline.map(([k]) => k.length));
  for (const [k, v] of headline) {
    lines.push(`${k.padEnd(keyWidth)}  ${v}`);
  }

  // ---------- Longest-gap pull quote ----------------------------------------
  if (stats.longestGapMs !== null && stats.longestGapEndedAtId !== null) {
    const entry = log.entries.find((e) => e.id === stats.longestGapEndedAtId);
    if (entry) {
      lines.push('');
      // Operator vocabulary: "X of stage time before cue 3.5 — Encore"
      const cueRef = entry.cueNumber ? ` cue ${entry.cueNumber} —` : '';
      const sceneLabel = fmtSceneLabel(entry.sceneSlot, slotNames);
      const sceneSuffix = sceneLabel === '—' ? '' : ` (${sceneLabel})`;
      lines.push(
        `Longest gap: ${fmtGap(stats.longestGapMs)} of stage time before${cueRef} ${entry.label}${sceneSuffix}`
      );
    }
  }

  // ---------- Top pacing dips (v1.23) --------------------------------------
  // Surfaces the worst-N gaps as a quick-scan list. The first row always
  // matches the longest-gap pull-quote above (so the paste reads "Longest
  // gap: …" then "Top pacing dips: 1. …" pointing at the same cue), but the
  // subsequent rows capture the second / third / fourth / fifth-longest
  // stretches an operator might gloss over otherwise. Hidden when the cap
  // is zero or the show has no measurable gaps. We also suppress when there's
  // only one gap to report — the pull-quote already covers it, and a single-
  // row "Top pacing dips" list would just be noise.
  const topGapsCap =
    typeof opts.topGapsN === 'number' && Number.isFinite(opts.topGapsN)
      ? Math.max(0, Math.floor(opts.topGapsN))
      : TOP_GAPS_DEFAULT_N;
  if (topGapsCap > 0) {
    const topGaps = topLongestGaps(log, topGapsCap);
    if (topGaps.length >= 2) {
      lines.push('');
      lines.push(`## Top pacing dips`);
      for (const row of topGaps) {
        const cueRef = row.cueNumber ? ` cue ${row.cueNumber} —` : '';
        const sceneLabel = fmtSceneLabel(row.sceneSlot, slotNames);
        const sceneSuffix = sceneLabel === '—' ? '' : ` (${sceneLabel})`;
        const sectionTag = row.cueCategory ? ` [${row.cueCategory}]` : '';
        lines.push(
          `${row.rank}. ${fmtGap(row.gapMs)} before${cueRef} ${row.label}${sectionTag}${sceneSuffix}`
        );
        // v1.24 — markers that landed inside this gap. Surfaced as a sub-list
        // beneath the row so the operator can read "the 1:25 gap before cue
        // 5.0 had a 'Set break' marker dropped at 0:32 inside it" without
        // cross-referencing the standalone Markers section. Indentation is
        // two leading spaces so naive markdown clients render the lines as a
        // nested bullet under the parent row; clients that don't render
        // markdown still read the indentation as a visual hint.
        for (const m of row.markers) {
          const elapsed =
            m.showElapsed >= 0 ? fmtTotalDuration(m.showElapsed) : '—';
          const noteStr = m.note ? ` — ${m.note}` : '';
          lines.push(`   ↳ marker ${elapsed}  ${m.label}${noteStr}`);
        }
      }
    }
  }

  // ---------- Top markers used (v1.25) -------------------------------------
  // Symmetric to the v1.23 "Top pacing dips" section above: surfaces the
  // operator's most-reached-for marker labels in descending count order. The
  // pairing matters in a debrief paste — pacing dips frame "what dragged",
  // top markers frame "what mattered enough to flag". Reading them
  // back-to-back in chat / email tells a fuller story than either alone.
  // Hidden when no markers were dropped (or every drop had a blank label),
  // since a header with an empty list under it reads as a rendering bug.
  // Single-row output is allowed here (unlike the pacing-dips suppression
  // for single rows): a single recurring label is itself a useful signal —
  // "Set break × 4" tells the reader something even on its own.
  const topMarkersCap =
    typeof opts.topMarkersN === 'number' && Number.isFinite(opts.topMarkersN)
      ? Math.max(0, Math.floor(opts.topMarkersN))
      : TOP_MARKERS_DEFAULT_N;
  if (topMarkersCap > 0) {
    const topMarkers = topMarkerLabels(log, topMarkersCap);
    if (topMarkers.length > 0) {
      lines.push('');
      lines.push('## Top markers used');
      for (const row of topMarkers) {
        // "Set break × 4 — last at 1:23:45 (FOH gain ride note)". Pluralization
        // is implicit in the count cell; the en-dash separator keeps the line
        // readable even when a label runs long.
        const lastWall = fmtWallClock(row.lastFiredAt);
        const noteSuffix =
          row.lastNote && row.lastNote.length > 0 ? ` — ${row.lastNote}` : '';
        lines.push(
          `${row.rank}. ${row.label} × ${row.count} (last ${lastWall}${noteSuffix})`
        );
      }
    }
  }

  // ---------- Top tight clusters (v1.26) -----------------------------------
  // Symmetric counterpart to the v1.23 "Top pacing dips" panel — same shape,
  // ascending sort, "where was I cue-stacking fastest?" framing. The
  // suppression rule mirrors v1.23: a single-row list would just be noise
  // (the show only has one inter-cue interval, and either of the top-N
  // panels alone would tell the reader the same thing), so we require
  // length >= 2 before emitting the section. We do NOT suppress when the
  // tightest gap equals the longest gap — that's a real outcome for shows
  // with metronomic pacing, and it reads informatively as "the show was
  // perfectly even".
  const topShortestCap =
    typeof opts.topShortestGapsN === 'number' && Number.isFinite(opts.topShortestGapsN)
      ? Math.max(0, Math.floor(opts.topShortestGapsN))
      : TOP_SHORTEST_GAPS_DEFAULT_N;
  if (topShortestCap > 0) {
    const tight = topShortestGaps(log, topShortestCap);
    if (tight.length >= 2) {
      lines.push('');
      lines.push('## Top tight clusters');
      for (const row of tight) {
        const cueRef = row.cueNumber ? ` cue ${row.cueNumber} —` : '';
        const sceneLabel = fmtSceneLabel(row.sceneSlot, slotNames);
        const sceneSuffix = sceneLabel === '—' ? '' : ` (${sceneLabel})`;
        const sectionTag = row.cueCategory ? ` [${row.cueCategory}]` : '';
        lines.push(
          `${row.rank}. ${fmtGap(row.gapMs)} before${cueRef} ${row.label}${sectionTag}${sceneSuffix}`
        );
        // Operator markers landing inside a tight cluster are vanishingly
        // rare (a sub-second window between cue fires usually contains no
        // marker drop), but we still surface them when present — the
        // formatter is shape-symmetric with the v1.23 panel for free.
        for (const m of row.markers) {
          const elapsed =
            m.showElapsed >= 0 ? fmtTotalDuration(m.showElapsed) : '—';
          const noteStr = m.note ? ` — ${m.note}` : '';
          lines.push(`   ↳ marker ${elapsed}  ${m.label}${noteStr}`);
        }
      }
    }
  }

  // ---------- Pacing distribution (v1.27) ----------------------------------
  // The headline grid above already gives the operator the *outliers* of the
  // pacing — average and longest gap. The percentile decomposition tells the
  // *shape*: p25 → p50 → p75 reads "how concentrated are the gaps around the
  // median?", p90 / p99 reads "how heavy is the tail of long stretches?".
  // Rendered as a one-line key:value pair when the show has at least two
  // inter-cue gaps (a single observed gap collapses every percentile to that
  // same value, which is uninformative). Suppressed entirely when the caller
  // passed an empty `gapPercentiles` list, mirroring the JSON / HTML export
  // suppression knobs.
  {
    const pcRequested = Array.isArray(opts.gapPercentiles)
      ? opts.gapPercentiles
      : GAP_PERCENTILES_DEFAULT;
    if (pcRequested.length > 0) {
      const dist = gapPercentiles(log, pcRequested);
      if (dist.count >= 2 && dist.rows.length > 0) {
        lines.push('');
        lines.push('## Pacing distribution');
        // Format each row as "p50 22.4s". Number-formatted percentile (so a
        // p99.5 reads "99.5") with the picked gap to its right; spaces are
        // single-width so the row reads like a list of named values rather
        // than an aligned table (chat clients reflow on resize).
        const cells = dist.rows.map((r) => {
          const pStr = Number.isInteger(r.p) ? `p${r.p}` : `p${r.p}`;
          return `${pStr} ${fmtGap(r.gapMs)}`;
        });
        lines.push(`• ${cells.join('  ·  ')}`);
        if (dist.iqrMs !== null) {
          // IQR — single number that compresses "how variable was the
          // pacing?" into a glanceable value. Reads as a sub-line under the
          // percentile cells, styled the same way as a follow-on note.
          lines.push(`  IQR (p75 − p25): ${fmtGap(dist.iqrMs)}`);
        }
        // v1.32 — Std-dev + CV. Pacing variability triple (mean, std-dev,
        // CV) gives a pure-statistics counterpoint to the percentile picks
        // above: where IQR captures the *middle-half* spread, std-dev is
        // sensitive to every observation, and CV is dimensionless so it
        // cross-compares between shows of different overall tempo. We emit
        // both as a single sub-line — same indentation as the IQR line so
        // the panel reads as a vertically-stacked statistical breakdown.
        // Suppressed when std-dev is null (degenerate <2-gap case) since
        // the percentile rows would already be missing in that branch.
        if (dist.stdDevMs !== null) {
          const cvStr = dist.coefficientOfVariation !== null
            ? `CV ${fmtCv(dist.coefficientOfVariation)}`
            : null;
          const variabilityCells = [
            `Std dev: ${fmtGap(dist.stdDevMs)}`,
          ];
          if (cvStr !== null) variabilityCells.push(cvStr);
          lines.push(`  ${variabilityCells.join('  ·  ')}`);
        }
        // v1.38 — MAD (Median Absolute Deviation). Most-robust dispersion
        // measure on the panel (50% breakdown), surfaced as a separate
        // sub-line below the std-dev / CV row so the chat-paste reader
        // sees the panel's "robustness ladder" in vertical order:
        // percentiles (every-observation) → IQR (middle 50%) → std-dev / CV
        // (every-observation, parametric) → MAD (robust median-of-deviations).
        // Suppressed when MAD is null (degenerate <1-gap case where the
        // std-dev row would already be missing).
        if (dist.madMs !== null) {
          lines.push(`  MAD (median |Δ−median|): ${fmtGap(dist.madMs)}`);
        }
      }
    }
  }

  // ---------- Cue density over time (v1.30) --------------------------------
  // The percentile section above tells the *shape* of the show's pacing; this
  // tells the *evolution*. Bucketed cue counts (default 5-minute windows
  // starting at the first cue fire) reveal whether the show was front-loaded,
  // back-loaded, or evenly paced. Hidden when the show had no measurable cue
  // activity (a single fire collapses to a one-row "1 cue in bucket 1" line
  // that's already implicit in the timeline below) or when the caller passed
  // `suppressCueDensity: true`. We emit the section once there are 2+ buckets
  // OR a single multi-cue bucket — either case carries information beyond the
  // headline grid.
  if (!opts.suppressCueDensity) {
    const density = cueDensityBuckets(
      log,
      typeof opts.densityBucketMs === 'number' && Number.isFinite(opts.densityBucketMs) && opts.densityBucketMs > 0
        ? opts.densityBucketMs
        : CUE_DENSITY_DEFAULT_BUCKET_MS
    );
    // Suppress when there's nothing meaningful to show — empty buckets means
    // no cues fired; a single bucket with a single cue is already implicit
    // in the cue timeline below. A single bucket with 2+ cues IS worth
    // surfacing ("18 cues in the first 5 minutes" tells a story even with
    // only one bucket), so we only suppress when count < 2 AND totalCues < 2.
    const worthShowing = density.count >= 2 || density.totalCues >= 2;
    if (worthShowing && density.peakIndex !== null) {
      lines.push('');
      lines.push('## Cue density over time');
      // Headline sub-line: bucket width + peak callout. Reads as one
      // self-contained sentence so a reader who scrolls past the bullet rows
      // still gets the headline.
      const bucketMins = density.bucketMs / 60_000;
      const bucketLabel = Number.isInteger(bucketMins)
        ? `${bucketMins}-min`
        : `${bucketMins.toFixed(1)}-min`;
      const peak = density.buckets[density.peakIndex];
      const meanStr =
        density.meanCuesPerBucket === null
          ? '—'
          : density.meanCuesPerBucket.toFixed(2);
      lines.push(
        `${bucketLabel} buckets · ${density.totalCues} cues across ${density.count} bucket${density.count === 1 ? '' : 's'} · mean ${meanStr}/bucket · peak ${peak.cuesFired} cues in bucket ${peak.index}`
      );
      // v1.31 — sustained-streak callout. The single-bucket peak above can
      // mislead: a 9-cue spike followed by silence is a different story
      // from 3 cues/bucket sustained across 8 buckets. Surface the longest
      // *consecutive non-empty* run and the longest *consecutive empty* run
      // as a second sub-line so a reader of the markdown gets the
      // multi-bucket pacing signal alongside the single-bucket peak. We
      // only emit this line when at least one of the runs spans >= 2
      // buckets — a tightly-packed show with no quiet gaps and no
      // multi-bucket active stretch is already covered by the single-line
      // headline above.
      const runs = densityRunLengths(density);
      const activeWorth = runs.longestActiveRun >= 2;
      const quietWorth = runs.longestQuietRun >= 2;
      if (activeWorth || quietWorth) {
        const parts: string[] = [];
        if (activeWorth) {
          parts.push(
            `longest active stretch ${runs.longestActiveRun} bucket${runs.longestActiveRun === 1 ? '' : 's'} (${runs.longestActiveRunCues} cue${runs.longestActiveRunCues === 1 ? '' : 's'})`
          );
        }
        if (quietWorth) {
          parts.push(
            `longest dead-air ${runs.longestQuietRun} bucket${runs.longestQuietRun === 1 ? '' : 's'}`
          );
        }
        lines.push(parts.join(' · '));
      }
      // One bullet per bucket: "• 1: 18 cues  (10:00:00 – 10:05:00)" so the
      // reader can see the chronological evolution at a glance. Empty buckets
      // get a dash for the count to make zero-activity stretches visually
      // distinct from busy ones. The peak bucket gets a leading "★" so it
      // jumps out of a long list without needing color.
      for (const b of density.buckets) {
        const peakMark = b.isPeak ? '★ ' : '  ';
        const countStr = b.cuesFired === 0 ? '—' : `${b.cuesFired} cue${b.cuesFired === 1 ? '' : 's'}`;
        const startWall = fmtWallClock(b.startFiredAt);
        const endWall = fmtWallClock(b.endFiredAt);
        lines.push(`• ${peakMark}${b.index}: ${countStr}  (${startWall} – ${endWall})`);
      }
    }
  }

  // ---------- Pacing trend (v1.41) -----------------------------------------
  // Linear-regression slope of inter-cue gaps over cue index. Tells the
  // *direction* of the show's pacing — was the show speeding up or slowing
  // down over time? Where the v1.27 percentile section captures pacing
  // *shape* (median, IQR, p99 tail) and the v1.30 cue-density section
  // captures pacing *evolution* (front-loaded vs back-loaded as raw counts),
  // the trend section captures pacing *direction* as a single signed slope.
  // Operator-readable badge ('accelerating' / 'decelerating' / 'steady') so
  // a chat-paste reader gets the headline without parsing a number.
  // Suppressed when the show has fewer than PACING_TREND_MIN_GAPS gaps (the
  // helper returns direction='insufficient' in that branch — no signal worth
  // reporting), and when the caller explicitly opts out via
  // `suppressPacingTrend`.
  if (!opts.suppressPacingTrend) {
    const trend = pacingTrend(log);
    if (trend.direction !== 'insufficient') {
      lines.push('');
      lines.push('## Pacing trend');
      // One-line headline: badge + slope + r² + sample size. The badge is
      // first because that's what an operator looks at first ("did the show
      // speed up or slow down?"); the slope and fit-quality numbers follow
      // for the readers who want the underlying math.
      const badge =
        trend.direction === 'accelerating'
          ? 'Accelerating'
          : trend.direction === 'decelerating'
          ? 'Decelerating'
          : 'Steady';
      const slopeStr = fmtPacingTrend(trend.slopeMsPerCue);
      const rSqStr =
        trend.rSquared === null ? '—' : trend.rSquared.toFixed(2);
      lines.push(
        `${badge} · slope ${slopeStr} · r² ${rSqStr} · ${trend.count} gap${trend.count === 1 ? '' : 's'}`
      );
      // Operator-readable footnote — explains what each direction means in a
      // plain-language way so a band manager or stage manager reading the
      // paste doesn't have to parse "decelerating" from context. Lifted from
      // the showStats header comment so the surfaces stay aligned.
      const explain =
        trend.direction === 'accelerating'
          ? 'Cues fired closer together as the show went on (gaps shrinking).'
          : trend.direction === 'decelerating'
          ? 'Cues fired farther apart as the show went on (gaps growing).'
          : 'No clear directional trend in cue pacing across the show.';
      lines.push(`  ${explain}`);
    }
  }

  // ---------- Section breakdown ---------------------------------------------
  const sections = sectionStats(log);

  // Pacing trend leaderboard (v1.43) — picks the most-accelerating /
  // most-decelerating section out of the per-section trends. Where the
  // global v1.41 trend asks "did the show speed up or slow down?", this
  // tells the operator *which section* drove the show's directional shift
  // most strongly. Suppressed by `suppressPacingTrendLeaderboard`, by an
  // empty section list, and when no sections are eligible for ranking
  // (every section steady or insufficient — the leaderboard would be
  // empty so we omit the section header entirely).
  if (!opts.suppressPacingTrendLeaderboard) {
    const leaderboard = pacingTrendLeaderboard(sections);
    if (
      leaderboard.eligibleSections > 0 &&
      (leaderboard.mostAccelerating !== null ||
        leaderboard.mostDecelerating !== null)
    ) {
      lines.push('');
      lines.push('## Pacing trend leaderboard');
      lines.push(
        `${leaderboard.eligibleSections} eligible section${leaderboard.eligibleSections === 1 ? '' : 's'}`
      );
      // Most-accelerating row. Suppressed when no accelerating section
      // exists (rather than emitting an empty bullet) so a single-direction
      // show reads cleanly.
      if (leaderboard.mostAccelerating !== null) {
        const a = leaderboard.mostAccelerating;
        const slopeStr = fmtPacingTrend(a.slopeMsPerCue);
        const rSqStr = a.rSquared === null ? '—' : a.rSquared.toFixed(2);
        lines.push(
          `• Most accelerating: ${a.sectionName} · slope ${slopeStr} · r² ${rSqStr} · ${a.count} gap${a.count === 1 ? '' : 's'}`
        );
      }
      if (leaderboard.mostDecelerating !== null) {
        const d = leaderboard.mostDecelerating;
        const slopeStr = fmtPacingTrend(d.slopeMsPerCue);
        const rSqStr = d.rSquared === null ? '—' : d.rSquared.toFixed(2);
        lines.push(
          `• Most decelerating: ${d.sectionName} · slope ${slopeStr} · r² ${rSqStr} · ${d.count} gap${d.count === 1 ? '' : 's'}`
        );
      }
    }
  }

  // Pacing halves comparison (v1.44) — splits the inter-cue gap series at
  // the midpoint (by gap index) and compares the median gap of each half.
  // Where the v1.41 trend asks "did the show speed up or slow down?" via a
  // linear-regression slope (assumes smooth drift), the halves comparison
  // answers the same question through a step lens — first-half typical pace
  // vs second-half typical pace, with a single signed delta. The two
  // metrics genuinely disagree on shows with non-linear pacing: a show
  // that sat tight then slowed down sharply after a break can read
  // 'steady' on the trend (the line averages two regimes into a near-zero
  // slope) and 'slowed-down' on the halves comparison (the step is in the
  // medians, not the slope). Suppressed by `suppressPacingHalves`, by an
  // 'insufficient' result (the helper returns direction='insufficient' for
  // shows with fewer than PACING_HALVES_MIN_GAPS gaps — no signal worth
  // surfacing), so a 1-cue show doesn't print an empty section.
  if (!opts.suppressPacingHalves) {
    const halves = pacingHalves(log);
    if (halves.direction !== 'insufficient') {
      lines.push('');
      lines.push('## Pacing halves');
      const badge =
        halves.direction === 'sped-up'
          ? 'Sped up'
          : halves.direction === 'slowed-down'
          ? 'Slowed down'
          : 'Even';
      const firstStr = fmtGap(halves.firstHalf.medianGapMs ?? 0);
      const secondStr = fmtGap(halves.secondHalf.medianGapMs ?? 0);
      const deltaStr = fmtPacingHalvesDelta(halves.deltaMs);
      // One-line headline: badge + per-half medians + delta + sample sizes.
      // The badge is first because that's what an operator looks at first;
      // the medians and delta follow for the readers who want the
      // underlying numbers.
      lines.push(
        `${badge} · first ${firstStr} (${halves.firstHalf.count} gap${halves.firstHalf.count === 1 ? '' : 's'}) · second ${secondStr} (${halves.secondHalf.count} gap${halves.secondHalf.count === 1 ? '' : 's'}) · Δ ${deltaStr}`
      );
      // Operator-readable footnote — explains what each direction means in
      // a plain-language way so a band manager or stage manager reading
      // the paste doesn't have to parse "sped-up" from context.
      const explain =
        halves.direction === 'sped-up'
          ? 'Cues fired closer together in the second half (median gap shrunk).'
          : halves.direction === 'slowed-down'
          ? 'Cues fired farther apart in the second half (median gap grew).'
          : 'Halves were paced indistinguishably (median delta below tolerance).';
      lines.push(`  ${explain}`);
    }
  }

  // Pacing thirds comparison (v1.45) — splits the inter-cue gap series into
  // three equal slices (by gap index) and compares the median gap of each
  // third. Where the v1.44 halves comparison reduces the show to a single
  // before/after step, the thirds comparison resolves three-act structures
  // the halves comparison can't see — a 'peak-middle' show (slow open,
  // busy middle, slow end) reads 'even' on halves but 'peak-middle' on
  // thirds; a 'saggy-middle' show reads 'even' on halves but 'saggy-middle'
  // on thirds. Suppressed by `suppressPacingThirds`, by an 'insufficient'
  // result (the helper returns direction='insufficient' for shows with
  // fewer than PACING_THIRDS_MIN_GAPS gaps — no signal worth surfacing).
  if (!opts.suppressPacingThirds) {
    const thirds = pacingThirds(log);
    if (thirds.direction !== 'insufficient') {
      lines.push('');
      lines.push('## Pacing thirds');
      // Operator-readable badge — same vocabulary as the helper output so a
      // chat reader can match the badge against the JSON / HTML surfaces
      // without translation.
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
      const firstStr = fmtGap(thirds.firstThird.medianGapMs);
      const middleStr = fmtGap(thirds.middleThird.medianGapMs);
      const lastStr = fmtGap(thirds.lastThird.medianGapMs);
      const middleDeltaStr = fmtPacingThirdsDelta(thirds.middleDeltaMs);
      const lastDeltaStr = fmtPacingThirdsDelta(thirds.lastDeltaMs);
      const netDeltaStr = fmtPacingThirdsDelta(thirds.deltaMs);
      // One-line headline: badge + per-third medians (with sample sizes)
      // + the two transition deltas + the net first→last delta. Matches
      // the modal's column order so a reader following both surfaces
      // doesn't have to retrain their eye.
      lines.push(
        `${badge} · first ${firstStr} (${thirds.firstThird.count} gap${thirds.firstThird.count === 1 ? '' : 's'}) · middle ${middleStr} (${thirds.middleThird.count} gap${thirds.middleThird.count === 1 ? '' : 's'}) · last ${lastStr} (${thirds.lastThird.count} gap${thirds.lastThird.count === 1 ? '' : 's'}) · Δ first→middle ${middleDeltaStr} · Δ middle→last ${lastDeltaStr} · net Δ ${netDeltaStr}`
      );
      // Operator-readable footnote — explains what each shape means in
      // plain language so a band manager or stage manager reading the
      // paste doesn't have to parse 'peak-middle' from context.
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
      lines.push(`  ${explain}`);
    }
  }

  // Monotonic pacing streaks (v1.46) — local-pattern complement to the
  // v1.41 trend / v1.44 halves / v1.45 thirds aggregates. Surfaces the
  // longest stretch of cues where pacing pushed in a single direction
  // without reversing. Suppressed by `suppressPacingMonotonicStreaks`,
  // and silently when neither polarity reaches length >= 2 (no
  // monotone run worth callout — the result would just say "no
  // direction held").
  if (!opts.suppressPacingMonotonicStreaks) {
    const streaks = pacingMonotonicStreaks(log);
    const inc = streaks.longestIncreasingGaps;
    const dec = streaks.longestDecreasingGaps;
    if (inc >= 2 || dec >= 2) {
      lines.push('');
      lines.push('## Monotonic pacing streaks');
      // Headline parts — one for each polarity that qualified. A
      // length-3 increasing run involves 3 gaps and 4 cues; we surface
      // both numbers so the operator can read the streak in their
      // preferred unit.
      const parts: string[] = [];
      if (inc >= 2) {
        parts.push(
          `decel ${inc} gap${inc === 1 ? '' : 's'} (${inc + 1} cues)`
        );
      } else {
        parts.push('decel —');
      }
      if (dec >= 2) {
        parts.push(
          `accel ${dec} gap${dec === 1 ? '' : 's'} (${dec + 1} cues)`
        );
      } else {
        parts.push('accel —');
      }
      lines.push(parts.join(' · '));
      // Plain-language footnote — "decel" and "accel" are short labels
      // an operator skimming the chat paste might not parse without a
      // gloss. Spell out the longer streak in words.
      let explain: string;
      if (inc > dec) {
        explain = `Longest sustained slow-down: ${inc} gaps in a row each longer than the previous.`;
      } else if (dec > inc) {
        explain = `Longest sustained speed-up: ${dec} gaps in a row each shorter than the previous.`;
      } else {
        explain = `Longest sustained drift: ${inc} gaps in each direction.`;
      }
      lines.push(`  ${explain}`);
    }
  }

  // Pacing inflection points (v1.50) — count of strict local extrema in
  // the inter-cue gap series. Where the v1.46 streaks above surface the
  // *longest* unbroken push in either direction (one number per polarity),
  // inflections surface *how often* pacing actually shifted — a higher
  // count means the operator changed pacing direction more often.
  // Suppressed by `suppressPacingInflections`, and silently when
  // `inflectionCount === 0` (no direction change worth callout — the
  // result would just say "pacing held").
  if (!opts.suppressPacingInflections) {
    const infl = pacingInflections(log);
    if (infl.inflectionCount >= 1) {
      lines.push('');
      lines.push('## Pacing inflections');
      // Headline parts — one for each polarity. Both are emitted unconditionally
      // here (unlike the v1.46 streaks which only surface a polarity that
      // reached length >= 2) because a count of 0 in one polarity is itself
      // signal: "section had peaks but no valleys" tells a different story
      // from "had both". Keep the operator-friendly singular/plural.
      const peaks = infl.peakCount;
      const valleys = infl.valleyCount;
      lines.push(
        `${infl.inflectionCount} total · peaks ${peaks} · valleys ${valleys}`
      );
      // Plain-language footnote — same gloss-or-die approach as the
      // streaks section above. The most-pronounced category wins the
      // explain line; ties or one-side-only surface a tailored gloss.
      let explain: string;
      if (peaks > 0 && valleys > 0) {
        explain = `Pacing changed direction ${infl.inflectionCount} times — operator shifted gears throughout.`;
      } else if (peaks > valleys) {
        explain = `${peaks} long-breath${peaks === 1 ? '' : 's'} (gap stretched then tightened back) — the operator paused, then picked up again.`;
      } else if (valleys > peaks) {
        explain = `${valleys} quick-burst${valleys === 1 ? '' : 's'} (gap tightened then loosened back) — the operator pushed, then eased off.`;
      } else {
        // peaks === valleys === 0 case is filtered above by inflectionCount >= 1
        // gate; this branch is the symmetric pos-pos case where peaks ===
        // valleys >= 1 (e.g. one peak + one valley = a clean S-curve).
        explain = `${peaks} long-breath${peaks === 1 ? '' : 's'} balanced by ${valleys} quick-burst${valleys === 1 ? '' : 's'}.`;
      }
      lines.push(`  ${explain}`);
    }
  }

  // Pacing oscillation index (v1.51) — normalized rate of inflection points.
  // Built off the v1.50 inflection counts, so the two sections agree on the
  // same fixture. Suppressed by `suppressPacingOscillation`, and silently when
  // `direction === 'insufficient'` (no interior position to host an
  // inflection — the result would just say "too short to measure").
  if (!opts.suppressPacingOscillation) {
    const osc = pacingOscillationIndex(log);
    if (osc.direction !== 'insufficient') {
      lines.push('');
      lines.push('## Pacing oscillation');
      const rateText = fmtOscillationRate(osc.rate);
      // Headline: rate · direction badge · max-possible context. The "of N
      // possible" phrasing makes the normalization explicit so a reader who
      // hasn't seen this metric before doesn't have to guess what the
      // denominator is.
      const dirLabel =
        osc.direction === 'monotone'
          ? 'Monotone'
          : osc.direction === 'oscillatory'
          ? 'Oscillatory'
          : 'Mixed';
      lines.push(
        `${dirLabel} · rate ${rateText} · ${osc.inflectionCount}/${osc.maxPossibleInflections} possible inflections`
      );
      // Plain-language footnote — same gloss-or-die approach as the v1.50
      // inflection section above. Each direction bucket gets a tailored
      // gloss explaining what the rate means in operator vocabulary.
      let explain: string;
      if (osc.direction === 'monotone') {
        const meanGaps = osc.meanGapsBetweenInflections;
        if (meanGaps !== null && meanGaps >= 2) {
          explain = `Pacing held its direction for ~${meanGaps.toFixed(1)} gaps at a stretch on average — a steady, rehearsed-feel show.`;
        } else {
          explain = `Pacing held its direction throughout — a steady, rehearsed-feel show.`;
        }
      } else if (osc.direction === 'oscillatory') {
        explain = `Pacing flipped direction at nearly every gap — operator was reactive throughout.`;
      } else {
        explain = `A mix of held-direction stretches and direction flips — typical mid-show pacing.`;
      }
      lines.push(`  ${explain}`);
    }
  }

  // Pacing lag-1 autocorrelation (v1.53) — Pearson serial correlation of the
  // inter-cue gap series. Complementary to the v1.51 oscillation rate above:
  // oscillation says "how often did pacing change direction?", autocorrelation
  // says "given a gap, how strongly does it predict the next gap?". Suppressed
  // by `suppressPacingAutocorrelation`, and silently when
  // `direction === 'insufficient'` (count < 2 or all gaps equal — the
  // correlation is undefined and the result would just say "too short / too
  // flat to measure").
  if (!opts.suppressPacingAutocorrelation) {
    const auto = pacingAutocorrelation(log);
    if (auto.direction !== 'insufficient') {
      lines.push('');
      lines.push('## Pacing autocorrelation');
      const rText = fmtAutocorrelation(auto.r);
      // Headline: signed coefficient · direction badge · pair-count context
      // ("over N pairs"). The pair-count phrasing makes the sample size
      // explicit so a reader who hasn't seen this metric before doesn't
      // mistake a high-r small-sample read for a high-confidence read.
      const dirLabel =
        auto.direction === 'alternating'
          ? 'Alternating'
          : auto.direction === 'clustering'
          ? 'Clustering'
          : 'Independent';
      lines.push(
        `${dirLabel} · r ${rText} · over ${auto.pairCount} consecutive pair${auto.pairCount === 1 ? '' : 's'}`,
      );
      // Plain-language footnote — same gloss-or-die approach as the v1.51
      // oscillation section above. Each direction bucket gets a tailored
      // gloss explaining what the correlation means in operator vocabulary.
      let explain: string;
      if (auto.direction === 'alternating') {
        explain = `Long gaps tend to follow short ones (and vice-versa) — a regular long-short rhythm.`;
      } else if (auto.direction === 'clustering') {
        explain = `Long gaps cluster together, short gaps cluster together — pacing came in runs.`;
      } else {
        explain = `The previous gap doesn't forecast the next — pacing magnitude was unpredictable.`;
      }
      lines.push(`  ${explain}`);
    }
  }

  if (sections.length >= 2) {
    lines.push('');
    lines.push('## By section');
    // Compact text table: name, cues, runtime, avg, median, tightest, longest.
    // Match the modal's column order so a reader following both surfaces
    // doesn't have to retrain their eye.
    for (const sec of sections) {
      const parts = [
        `${sec.name}`,
        `${sec.cuesFired} cue${sec.cuesFired === 1 ? '' : 's'}`,
        `runtime ${sec.runtimeMs > 0 ? fmtGap(sec.runtimeMs) : '—'}`,
        `avg gap ${fmtGap(sec.avgGapMs)}`,
        // v1.28: per-section median sits next to the avg so a markdown
        // reader can spot mean/median divergence at a glance — when the
        // two diverge wide, an outlier dominates the section's pacing.
        `median ${fmtGap(sec.medianGapMs)}`,
        // v1.29: per-section tightest gap pairs with longest below to give
        // a one-glance dispersion read — a section whose tightest and
        // longest are close together was paced evenly; an order-of-
        // magnitude spread says a single outlier dominated.
        `tightest ${fmtGap(sec.shortestGapMs)}`,
        `longest ${fmtGap(sec.longestGapMs)}`,
        // v1.33: per-section pacing variability. CV is dimensionless so
        // an operator can cross-compare sections whose absolute pacing
        // differs (a fast VOX vs. slow BAND) without normalizing tempo by
        // hand. Position: rightmost so the existing column order (avg →
        // median → tightest → longest) stays stable for readers who
        // memorized it from earlier versions.
        `cv ${fmtCv(sec.coefficientOfVariation)}`,
        // v1.37: per-section IQR (p75 - p25). Robust outlier-immune
        // dispersion read that pairs with the CV — a small IQR + fat CV
        // means "tight middle, one outlier"; a wide IQR + small CV means
        // "evenly spread across the dynamic range". Position is rightmost
        // (after CV) so the existing column order remains stable for
        // readers who memorized it from v1.33 and earlier.
        `iqr ${fmtGap(sec.iqrGapMs)}`,
        // v1.40: per-section MAD (median |Δ−median|). Most-robust
        // dispersion read on the panel (50% breakdown), pairing with the
        // v1.33 stdDev/CV (sensitive) and v1.37 IQR (moderately robust)
        // to give a three-tier per-section dispersion fingerprint. The
        // robust-vs-sensitive metrics genuinely disagree on outlier-heavy
        // fixtures — a section with five tight 100ms gaps and one 10s
        // outlier produces MAD = 0 (median deviation unaffected) while
        // stdDev climbs above 1s — which is the design point of having
        // both per section. Position rightmost (after IQR) so the
        // existing column order remains stable for readers who memorized
        // it from v1.37 and earlier — order continues to read as
        // increasing outlier-robustness left-to-right (CV → IQR → MAD).
        `mad ${fmtGap(sec.madGapMs)}`,
      ];
      // v1.42: per-section pacing trend. We append a single trailing
      // segment ("trend X · slope Y") only when the regression has a
      // signal worth reporting (direction !== 'insufficient'). For
      // insufficient sections (single-fire / 2-fire / 3-fire) we omit
      // the segment entirely rather than emit "trend insufficient" —
      // the dispersion columns to its left already carry enough story
      // for a small section, and adding a noisy "insufficient" tag to
      // every short-section row would crowd a markdown paste meant for
      // chat / email. Sections with a real trend get the badge plus
      // the formatted slope so a reader gets direction + magnitude
      // without parsing r².
      if (sec.pacingTrend.direction !== 'insufficient') {
        const badge =
          sec.pacingTrend.direction === 'accelerating'
            ? 'accel'
            : sec.pacingTrend.direction === 'decelerating'
            ? 'decel'
            : 'steady';
        parts.push(
          `trend ${badge} (${fmtPacingTrend(sec.pacingTrend.slopeMsPerCue)})`,
        );
      }
      // v1.45: per-section pacing halves. Same suppression rule as the
      // v1.42 trend segment above — for short sections (fewer than
      // PACING_HALVES_MIN_GAPS gaps) we omit the segment entirely rather
      // than emit "halves insufficient", since adding a noisy
      // "insufficient" tag to every short-section row would crowd a
      // markdown paste meant for chat / email. Sections with a real
      // halves comparison get the badge plus the formatted delta so a
      // reader gets direction + magnitude without parsing per-half
      // medians (those live in the JSON face for archival pipelines).
      if (sec.pacingHalves.direction !== 'insufficient') {
        const badge =
          sec.pacingHalves.direction === 'sped-up'
            ? 'sped-up'
            : sec.pacingHalves.direction === 'slowed-down'
            ? 'slowed-down'
            : 'even';
        parts.push(
          `halves ${badge} (${fmtPacingHalvesDelta(sec.pacingHalves.deltaMs)})`,
        );
      }
      // v1.48 — per-section monotonic streaks. Same suppression rule as
      // the v1.42 trend / v1.45 halves segments above: omit the segment
      // entirely on sections where neither polarity reached length 2 (a
      // length-1 "run" is a single gap with no neighbor in the same
      // direction and conveys no direction at all, so emitting "streak
      // 0/0" would crowd a chat-paste meant to read at a glance). When
      // at least one polarity has a real streak (>= 2 gaps), surface
      // both numbers so a reader sees the full local-direction picture
      // — a section that ramped up cleanly then ramped down cleanly
      // reads as "streak 4↑/3↓" and the operator immediately knows the
      // section had two directional pushes, not one. Format mirrors
      // the global v1.46 markdown emit (decel / accel arrows) compressed
      // to a per-row token.
      const incStreak = sec.pacingMonotonicStreaks.longestIncreasingGaps;
      const decStreak = sec.pacingMonotonicStreaks.longestDecreasingGaps;
      if (incStreak >= 2 || decStreak >= 2) {
        parts.push(`streak ${incStreak}↑/${decStreak}↓`);
      }
      // v1.49 — per-section pacing thirds. Same suppression rule as the
      // v1.42 trend / v1.45 halves / v1.48 streak segments above: omit
      // the segment entirely on sections where direction === 'insufficient'
      // (fewer than PACING_THIRDS_MIN_GAPS gaps — no signal worth
      // surfacing). Sections with a real thirds classification get the
      // bucket label plus the formatted net delta so a reader sees
      // shape + magnitude on one row without parsing per-third medians
      // (those live in the JSON face for archival pipelines). The badge
      // vocabulary mirrors the global v1.45 thirds emit ('saggy-middle',
      // 'peak-middle', etc.) so a reader cross-referencing the two
      // surfaces never has to learn two vocabularies.
      if (sec.pacingThirds.direction !== 'insufficient') {
        const badge = sec.pacingThirds.direction;
        parts.push(
          `thirds ${badge} (${fmtPacingThirdsDelta(sec.pacingThirds.deltaMs)})`,
        );
      }
      // v1.50 — per-section pacing inflections. Same suppression rule as
      // the v1.42 trend / v1.45 halves / v1.48 streak / v1.49 thirds
      // segments above: omit the segment entirely on sections where
      // `inflectionCount === 0` (the section was monotone or held steady,
      // no direction change worth callout — the row would just read
      // "infl 0/0" and crowd the chat-paste). Sections with at least one
      // strict local extremum get the count plus per-polarity breakdown
      // so a reader sees frequency + shape on one row without parsing
      // the index lists (those live in the JSON face for archival
      // pipelines that need to render per-gap markers). Format mirrors
      // the global v1.50 markdown emit (peaks ↑, valleys ↓ — read at
      // distance under stage lighting) compressed to a per-row token.
      if (sec.pacingInflections.inflectionCount >= 1) {
        const peaks = sec.pacingInflections.peakCount;
        const valleys = sec.pacingInflections.valleyCount;
        parts.push(`infl ${peaks}↑/${valleys}↓`);
      }
      // v1.52 — per-section pacing oscillation index. Same suppression
      // rule as the v1.42 trend / v1.45 halves / v1.48 streak / v1.49
      // thirds / v1.50 inflection segments above: omit the segment
      // entirely on sections where direction === 'insufficient' (fewer
      // than 3 gaps — no interior position to host a peak / valley
      // candidate, no rate worth reporting). Sections with a real
      // oscillation classification get the bucket label plus the
      // formatted rate so a reader sees shape + magnitude on one row
      // without parsing the full inflection / max breakdown (those live
      // in the JSON face for archival pipelines). The badge vocabulary
      // mirrors the global v1.51 oscillation emit ('monotone', 'mixed',
      // 'oscillatory') so a reader cross-referencing the two surfaces
      // never has to learn two vocabularies.
      if (sec.pacingOscillation.direction !== 'insufficient') {
        parts.push(
          `osc ${sec.pacingOscillation.direction} (${fmtOscillationRate(sec.pacingOscillation.rate)})`,
        );
      }
      // v1.54 — per-section pacing lag-1 autocorrelation. Same suppression
      // rule as the v1.42 trend / v1.45 halves / v1.48 streak / v1.49
      // thirds / v1.50 inflection / v1.52 oscillation segments above:
      // omit the segment entirely on sections where direction ===
      // 'insufficient' (fewer than 2 gaps, or a flat-pacing section with
      // zero variance — no `r` worth reporting). Sections with a real
      // autocorrelation classification get the bucket label plus the
      // formatted signed-r token so a reader sees shape + magnitude on
      // one row without parsing the count / pair-count breakdown (those
      // live in the JSON face for archival pipelines). The badge
      // vocabulary mirrors the global v1.53 autocorrelation emit
      // ('alternating', 'independent', 'clustering') so a reader cross-
      // referencing the two surfaces never has to learn two vocabularies.
      if (sec.pacingAutocorrelation.direction !== 'insufficient') {
        parts.push(
          `autocorr ${sec.pacingAutocorrelation.direction} (${fmtAutocorrelation(sec.pacingAutocorrelation.r)})`,
        );
      }
      lines.push(`• ${parts.join(' · ')}`);
    }
  }

  // ---------- Cue timeline --------------------------------------------------
  const timeline = cueTimeline(log);
  if (timeline.length > 0) {
    lines.push('');
    lines.push('## Cue timeline');
    const cap =
      typeof opts.maxTimelineRows === 'number' && opts.maxTimelineRows > 0
        ? Math.floor(opts.maxTimelineRows)
        : timeline.length;
    const shown = Math.min(timeline.length, cap);
    for (let i = 0; i < shown; i++) {
      const row = timeline[i];
      const e = row.entry;
      const cueNum = e.cueNumber ?? '—';
      const sectionTag = e.cueCategory ? ` [${e.cueCategory}]` : '';
      const gapStr = row.gapMs === null ? '—' : `+${fmtGap(row.gapMs)}`;
      const wall = fmtWallClock(e.firedAt);
      const noteStr = e.note ? ` — ${e.note}` : '';
      lines.push(`• ${cueNum}${sectionTag} ${e.label}${noteStr}  (${wall}, gap ${gapStr})`);
    }
    if (timeline.length > shown) {
      const more = timeline.length - shown;
      lines.push(`(${more} more cue${more === 1 ? '' : 's'} not shown — see modal or CSV)`);
    }
  }

  // ---------- Markers list --------------------------------------------------
  const markers = log.entries
    .filter((e) => e.kind === 'marker' && Number.isFinite(e.firedAt) && e.firedAt >= 0)
    .sort((a, b) => a.firedAt - b.firedAt);
  if (markers.length > 0) {
    lines.push('');
    lines.push(`## Markers (${markers.length})`);
    for (const m of markers) {
      const elapsed =
        m.showElapsed >= 0
          ? fmtTotalDuration(m.showElapsed)
          : '—';
      const noteStr = m.note ? ` — ${m.note}` : '';
      lines.push(`• ${elapsed}  ${m.label}${noteStr}  (${fmtWallClock(m.firedAt)})`);
    }
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// v1.18 — Show Summary file-download filename.
//
// Companion to the v1.17 clipboard export. Both surfaces render the same
// `formatShowSummaryText` output, but the file-download path needs a stable
// filename pattern that:
//   - sorts naturally in a folder (ISO timestamp prefix)
//   - never collides with the show-log CSV / sections CSV exports (distinct
//     `-summary` suffix), so all three can land in the same folder
//   - uses a `.md` extension so OS file pickers route the file to a markdown
//     viewer / text editor rather than a generic CSV-aware spreadsheet app
//
// Pure function so smoke tests can pin it down without spinning up Date.now()
// indirection. Defaults to "now" — UI callers don't need to inject anything.
// ---------------------------------------------------------------------------

/**
 * Returns the canonical filename for the Show Summary markdown export, ISO-
 * stamped to match the show-log / sections CSV filename convention. Pure so
 * smoke tests can pin the pattern down with a fixed date.
 *
 * @param now  the date the export was triggered. Defaults to the current
 *             wall clock — production callers don't need to pass anything.
 */
export function showSummaryMarkdownFilename(now: Date = new Date()): string {
  // ISO timestamp without colons or dots (filesystem-hostile on Windows;
  // ugly even on POSIX) — same `[:.] → -` rewrite the show-log / sections
  // CSV exports do, so the filenames sort alongside each other in a folder
  // when an operator dumps all three from a single show.
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `mixme-show-summary-${stamp}.md`;
}

// ---------------------------------------------------------------------------
// v1.19 — Show Summary JSON export.
// ---------------------------------------------------------------------------
//
// The CSV / Markdown / on-screen modal triad covers spreadsheets, chat-paste,
// and at-a-glance debrief. This is the *machine-readable* face of the same
// data — a typed JSON document an integration can consume without re-parsing
// the markdown or stitching multiple CSVs together. Use cases:
//
//   - Tour archival: a single self-describing file per show, with a stable
//     schema version, that an archivist can drop into a folder structure.
//   - Multi-show analytics: a band manager who wants to compare pacing across
//     a tour without writing a CSV joiner. Each file carries its own context
//     (sections, scene names resolved, color palette) so a folder of these
//     files is enough to do cross-show analysis.
//   - Third-party integrations: a future "post the summary to Slack" or
//     "push to a director's notes app" plugin can ship the JSON over the
//     wire without re-deriving anything.
//
// Design choices worth pinning down:
//
//   - Schema is versioned (`schema: 'mixme-show-summary-v1'`). Any backward-
//     incompatible field change must bump the suffix. Additive changes (new
//     optional field) keep `v1` so consumers don't break.
//   - Wall-clock fields use ISO-8601 strings, not epoch ms, because the
//     primary readers are humans and tools that expect dates as strings.
//     Durations stay numeric (ms) because durations don't have a timezone and
//     ISO-8601 durations are unfamiliar in spreadsheet land.
//   - Sections, the cue timeline, the marker list, and the pacing chart's
//     bar series + legend + summary are all surfaced — the same data the
//     modal renders, with no editorial lossy summarization. A consumer that
//     only wants headline numbers can ignore the deeper arrays.
//   - Scene names are pre-resolved via the same `slotNames` lookup the
//     markdown export uses, so a JSON consumer doesn't need access to the
//     scene library to read a cue's scene label.
//   - Section color is included on every section row and pacing bar so
//     downstream UI can match MixMe's palette without re-implementing the
//     FNV-1a hash.
//   - `generatedAt` is included for archival traceability. Defaulted via the
//     opt-in `now` field so smoke tests can pin a fixed timestamp; production
//     callers omit it and get `new Date()`.
//
// The shape mirrors the markdown export's structural layout (headline →
// longest-gap → sections → cues → markers → pacing) so a reviewer can read
// either rendering and recognize the other.

/**
 * Schema discriminator embedded in every JSON export. Any backward-
 * incompatible change to {@link ShowSummaryJsonV1} must bump this string —
 * additive fields keep the same version. Exported so consumers can pin
 * against it in their parser.
 */
export const SHOW_SUMMARY_JSON_SCHEMA = 'mixme-show-summary-v1';

/**
 * Headline stats block for the JSON export. Mirrors {@link ShowStats} but
 * reshapes wall-clock fields to ISO-8601 strings (timezone-unambiguous and
 * spreadsheet-friendly) and adds the convenience fields the markdown header
 * already surfaces (`totalRuntimeMs`, `paceCuesPerMin`).
 */
export interface ShowSummaryStatsJson {
  cuesFired: number;
  markersDropped: number;
  totalEntries: number;
  /** ISO-8601 of the first cue fire; null if no cues. */
  firstFireAt: string | null;
  /** ISO-8601 of the last cue fire; null if no cues. */
  lastFireAt: string | null;
  /** lastFireAt - firstFireAt in ms; null when fewer than two cue fires. */
  totalRuntimeMs: number | null;
  avgGapMs: number | null;
  longestGapMs: number | null;
  /** Show-log entry id of the cue that ended the longest gap; null when none. */
  longestGapEndedAtCueId: string | null;
  /** Cues per wall-clock minute; null when there's no measurable runtime. */
  paceCuesPerMin: number | null;
}

/** Per-section row for the JSON export. */
export interface ShowSummarySectionJson {
  name: string;
  unsectioned: boolean;
  cuesFired: number;
  /** ISO-8601 of the first fire within the section. */
  firstFireAt: string;
  /** ISO-8601 of the last fire within the section. */
  lastFireAt: string;
  runtimeMs: number;
  /** runtimeMs / totalRuntimeMs, or 0 when total is 0. Six-decimal precision. */
  runtimeFraction: number;
  avgGapMs: number | null;
  longestGapMs: number | null;
  /**
   * Median (p50) of intra-section inter-cue gaps, ms. Null when the section
   * has fewer than two cue fires (no inter-cue interval to median over).
   * Added in v1.28 — additive in the v1 schema, so older consumers ignore
   * the field cleanly. Picked nearest-rank with the lower-middle convention,
   * matching `pacingSummary.medianGapMs` and the v1.27 `gapPercentiles` p50
   * picker so a downstream reader cross-referencing JSON / CSV / markdown /
   * HTML never has to learn two median definitions.
   */
  medianGapMs: number | null;
  /**
   * Shortest (tightest) intra-section inter-cue gap, ms. Null when the
   * section has fewer than two cue fires. Added in v1.29 — additive in the
   * v1 schema, so older consumers ignore the field cleanly. Symmetric
   * counterpart to `longestGapMs`; surfaces the section-level analog of
   * v1.26's global "Top tight clusters" panel so a downstream pipeline can
   * spot a section with a sub-second gap (a frequent symptom of a
   * double-fire) without re-aggregating from the per-cue export.
   */
  shortestGapMs: number | null;
  /**
   * Population standard deviation (ms) of intra-section inter-cue gaps.
   * Null when the section has fewer than two cue fires. Added in v1.33 —
   * additive in the v1 schema so older consumers ignore the field cleanly.
   * Section-level analog of the global `pacingDistribution.stdDevMs`;
   * surfaces a per-section variability read so a downstream pipeline can
   * spot which section dominated the show's overall variance.
   */
  stdDevGapMs: number | null;
  /**
   * Coefficient of variation (`stdDevGapMs / avgGapMs`), dimensionless.
   * Null when the section has fewer than two cue fires *or* when the mean
   * gap is zero (CV is undefined for zero mean). Added in v1.33 — additive
   * in the v1 schema so older consumers ignore the field cleanly. Section-
   * level analog of the global `pacingDistribution.coefficientOfVariation`;
   * lets a downstream pipeline cross-compare sections whose absolute pacing
   * differs (a fast VOX section vs. a slow BAND section) without
   * normalizing tempo by hand.
   */
  coefficientOfVariation: number | null;
  /**
   * Inter-quartile range (`p75 - p25`, ms) over the section's intra-section
   * inter-cue gap pool. Null when the section has fewer than two cue fires.
   * Added in v1.37 — additive in the v1 schema so older consumers ignore
   * the field cleanly. Section-level analog of the global
   * `pacingDistribution.iqrMs`; surfaces a robust (outlier-immune) per-
   * section dispersion read that pairs with the v1.33 stdDev/CV (which are
   * sensitive to every observation). A small IQR + fat CV reads as
   * "tight middle, one outlier"; a wide IQR + small CV reads as "evenly
   * spread across the dynamic range" — together they tell the full
   * dispersion story per section. Picker convention is standard nearest-
   * rank, matching the global v1.27 `gapPercentiles` exactly.
   */
  iqrGapMs: number | null;
  /**
   * Population Median Absolute Deviation (`median(|gap_i − median(gaps)|)`,
   * ms) over the section's intra-section inter-cue gap pool. Null when the
   * section has fewer than two cue fires; zero in the degenerate single-
   * gap case (the only observation IS its own median). Added in v1.40 —
   * additive in the v1 schema so older consumers ignore the field cleanly.
   * Section-level analog of the global `pacingDistribution.madMs`;
   * surfaces the *most* robust per-section dispersion read on the panel
   * (50% breakdown point), pairing with the v1.33 stdDev/CV (sensitive to
   * every observation) and the v1.37 IQR (moderately robust) to give the
   * operator a three-tier per-section dispersion fingerprint. The two
   * robust-vs-sensitive metrics genuinely disagree on outlier-heavy
   * fixtures — six tight 100ms gaps + one 10000ms outlier produces MAD = 0
   * while stdDev climbs above 1000ms. No 1.4826 scaling: the raw MAD
   * reads as "the typical absolute deviation in ms", matching the
   * global v1.38 convention exactly.
   */
  madGapMs: number | null;
  /**
   * Per-section pacing trend (v1.42) — least-squares linear fit through the
   * section's intra-section inter-cue gap series, classified into one of the
   * four operator-readable buckets ('insufficient' / 'steady' /
   * 'accelerating' / 'decelerating'). Section-level analog of the global v1.41
   * `pacingTrend` field at the document root; same shape, same null
   * conventions, same gates (the per-section regression goes through
   * `pacingTrendFromGaps` so per-section and global trends produce
   * bit-identical numbers on identical gap pools).
   *
   * Always present (even on single-fire sections, where every numeric is
   * null and direction='insufficient') so a downstream consumer doesn't
   * have to conditionally-guard the field. Additive in the v1 schema —
   * consumers built before v1.42 will simply ignore the field; the schema-
   * version constant stays unchanged.
   */
  pacingTrend: ShowSummaryPacingTrendJson;
  /**
   * Per-section pacing halves (v1.45) — section-level analog of v1.44's
   * global {@link ShowSummaryPacingHalvesJson}. Splits the section's
   * intra-section gap series at the midpoint (by gap index, NOT wall-clock
   * time) and compares the median gap of each half. Same shape, same null
   * conventions, same gates as the global v1.44 row at the document root.
   *
   * Always present (even on short sections where direction === 'insufficient'
   * and both medians + delta are null) so a downstream consumer doesn't
   * have to conditionally-guard the field. Additive in the v1 schema —
   * older consumers ignore the field cleanly; the schema-version constant
   * stays unchanged.
   *
   * Pairs with {@link pacingTrend} the same way the global v1.44 row pairs
   * with the global v1.41 row — the trend is a regression slope (assumes
   * smooth drift), the halves comparison is a step (no smoothness
   * assumption), and the two metrics genuinely disagree on sections with
   * non-linear pacing.
   */
  pacingHalves: ShowSummaryPacingHalvesJson;
  /**
   * Per-section monotonic pacing streaks (v1.48) — section-level analog of
   * v1.46's global {@link ShowSummaryPacingMonotonicStreaksJson}. Walks the
   * section's intra-section gap series pairwise and surfaces the longest
   * strictly-increasing and strictly-decreasing runs (in gap-units). Same
   * shape, same null conventions, same gates as the global v1.46 row.
   *
   * Always present (even on single-fire sections, where every numeric is
   * zero / null) so a downstream consumer doesn't have to conditionally-
   * guard the field. Additive in the v1 schema — older consumers ignore
   * the field cleanly; the schema-version constant stays unchanged.
   *
   * Pairs with {@link pacingTrend} and {@link pacingHalves} the same way
   * the global v1.46 row pairs with the global v1.41 / v1.44 / v1.45 rows
   * — the trend is a regression slope, the halves comparison is a step,
   * and the monotonic streaks are the longest unbroken run in either
   * direction. The three metrics intentionally disagree on sections with
   * non-linear pacing — a section that drifted clean through a steady
   * climb reads roughly steady on aggregates but locally directional
   * here.
   */
  pacingMonotonicStreaks: ShowSummaryPacingMonotonicStreaksJson;
  /**
   * Per-section pacing thirds (v1.49) — section-level analog of v1.45's
   * global {@link ShowSummaryPacingThirdsJson}. Splits the section's
   * intra-section gap series at the third- and two-third points (by gap
   * index, NOT wall-clock time) and reports the per-third median + a
   * 7-bucket shape classifier. Same shape, same null conventions, same
   * gates as the global v1.45 row at the document root.
   *
   * Always present (even on short sections where direction === 'insufficient'
   * and every per-third median + delta is null) so a downstream consumer
   * doesn't have to conditionally-guard the field. Additive in the v1
   * schema — older consumers ignore the field cleanly; the schema-version
   * constant stays unchanged.
   *
   * Pairs with {@link pacingTrend} / {@link pacingHalves} /
   * {@link pacingMonotonicStreaks} the same way the global v1.45 row pairs
   * with the global v1.41 / v1.44 / v1.46 rows — the trend is a regression
   * slope, halves a single before/after step, monotonic streaks the longest
   * unbroken push in either direction, and thirds resolves three-act
   * structure (opener vs middle vs closer pacing pattern). The four
   * metrics intentionally disagree on sections with non-linear pacing —
   * a saggy-middle section reads 'even' on halves but 'saggy-middle' on
   * thirds, which is the design point of having both per section.
   */
  pacingThirds: ShowSummaryPacingThirdsJson;
  /**
   * Per-section pacing inflection points (v1.50) — section-level analog of
   * v1.50's global {@link ShowSummaryPacingInflectionsJson}. Walks the
   * section's intra-section gap series once and counts the strict local
   * extrema (peaks and valleys), with their 0-based gap-indices. Same
   * shape, same null conventions as the global v1.50 row at the document
   * root.
   *
   * Always present (even on short sections where every count is zero and
   * both index lists are empty) so a downstream consumer doesn't have to
   * conditionally-guard the field. Additive in the v1 schema — older
   * consumers ignore the field cleanly; the schema-version constant stays
   * unchanged.
   *
   * Pairs with {@link pacingTrend} / {@link pacingHalves} /
   * {@link pacingMonotonicStreaks} / {@link pacingThirds} the same way
   * the global v1.50 row pairs with the global v1.41 / v1.44 / v1.45 /
   * v1.46 rows. The trend is a regression slope, halves a single before/
   * after step, monotonic streaks the longest unbroken push in either
   * direction, thirds resolves three-act structure, and inflections
   * surfaces the *count* of direction changes — five complementary lenses
   * on the same gap series. The metrics intentionally disagree on
   * sections with non-trivial pacing patterns: a section that holds
   * steady then has one big push can produce a long streak (v1.46) but a
   * tiny `inflectionCount`, and a section that oscillates can produce a
   * high `inflectionCount` but a small streak — which is the design
   * point of having both per section.
   */
  pacingInflections: ShowSummaryPacingInflectionsJson;
  /**
   * Per-section pacing oscillation index (v1.52) — section-level analog of
   * v1.51's global {@link ShowSummaryPacingOscillationJson}. Normalizes the
   * section's inflection count against the maximum possible for a gap
   * series of its length, producing a 0..1 rate plus a 4-bucket classifier.
   * Same shape, same null conventions as the global v1.51 row at the
   * document root.
   *
   * Always present (even on short sections where direction === 'insufficient'
   * and rate is null) so a downstream consumer doesn't have to conditionally-
   * guard the field. Additive in the v1 schema — older consumers ignore the
   * field cleanly; the schema-version constant stays unchanged.
   *
   * Pairs with {@link pacingTrend} / {@link pacingHalves} /
   * {@link pacingMonotonicStreaks} / {@link pacingThirds} /
   * {@link pacingInflections} the same way the global v1.51 row pairs with
   * the global v1.41 / v1.44 / v1.45 / v1.46 / v1.50 rows. The trend is a
   * regression slope, halves a single before/after step, monotonic streaks
   * the longest unbroken push, thirds three-act structure, inflections the
   * raw count of direction changes, and the oscillation index is the
   * length-normalized rate of those direction changes — six complementary
   * lenses on the same gap series. The metrics intentionally disagree on
   * sections with non-trivial pacing patterns: a 50-cue section with 8
   * inflections and a 10-cue section with 5 inflections look comparable on
   * the raw count but read 0.17 (monotone) vs 0.625 (mixed) on the
   * oscillation index, which is the design point of having both per
   * section.
   */
  pacingOscillation: ShowSummaryPacingOscillationJson;
  /**
   * Per-section pacing lag-1 autocorrelation (v1.54) — section-level analog
   * of v1.53's global {@link ShowSummaryPacingAutocorrelationJson}. Pearson
   * serial correlation between consecutive intra-section gaps, in [-1, 1] in
   * the limit, plus a 4-bucket classifier ('alternating' / 'independent' /
   * 'clustering' / 'insufficient'). Same shape, same null conventions as the
   * global v1.53 row at the document root.
   *
   * Always present (even on short / flat-pacing sections where
   * `direction === 'insufficient'` and `r` is null) so a downstream consumer
   * doesn't have to conditionally-guard the field. Additive in the v1
   * schema — older consumers ignore the field cleanly; the schema-version
   * constant stays unchanged.
   *
   * Pairs with {@link pacingTrend} / {@link pacingHalves} /
   * {@link pacingMonotonicStreaks} / {@link pacingThirds} /
   * {@link pacingInflections} / {@link pacingOscillation} the same way the
   * global v1.53 row pairs with the global v1.41 / v1.44 / v1.45 / v1.46 /
   * v1.50 / v1.51 rows. Trend is a regression slope, halves a single
   * before/after step, streaks the longest unbroken push, thirds three-act
   * structure, inflections the raw count of direction changes, oscillation
   * the length-normalized rate of direction changes — and now
   * autocorrelation surfaces *magnitude* prediction (does the previous
   * gap's magnitude forecast the next?), an axis the other six can't
   * answer. Seven complementary lenses on the same intra-section gap
   * series — a section with high oscillation but low |r| reads as "noisy
   * direction-flips with unpredictable magnitudes", while a section with
   * low oscillation and high +r reads as "monotone with same-magnitude
   * runs of gaps", which is the design point of having both per section.
   */
  pacingAutocorrelation: ShowSummaryPacingAutocorrelationJson;
  /** Hex color the modal / chart paints for this section. */
  color: string;
}

/** Cue timeline row for the JSON export. */
export interface ShowSummaryCueJson {
  id: string;
  cueNumber: string | null;
  label: string;
  sceneSlot: number | null;
  /** Resolved via slotNames; null when slot is empty / out of range. */
  sceneName: string | null;
  cueCategory: string | null;
  note: string | null;
  /** ISO-8601 fire time. */
  firedAt: string;
  /** Show-clock elapsed at fire time; null when -1 (no clock context). */
  showElapsedMs: number | null;
  /** Wall-clock gap (ms) from the previous cue fire; null on the first cue. */
  gapFromPrevMs: number | null;
  /** True when this cue closed the longest gap of the show. */
  isLongestGapEnd: boolean;
}

/** Marker entry for the JSON export. */
export interface ShowSummaryMarkerJson {
  id: string;
  label: string;
  note: string | null;
  /** ISO-8601 fire time. */
  firedAt: string;
  /** Show-clock elapsed at fire time; null when -1 (no clock context). */
  showElapsedMs: number | null;
}

/** Pacing chart bar — same data the inline SVG paints. */
export interface ShowSummaryPacingBarJson {
  id: string;
  cueNumber: string | null;
  label: string;
  cueCategory: string | null;
  gapMs: number;
  isLongest: boolean;
  /** Hex color matching the section palette. */
  color: string;
}

/** Pacing chart summary (min/max/median across all bars). */
export interface ShowSummaryPacingSummaryJson {
  minGapMs: number;
  maxGapMs: number;
  medianGapMs: number;
  count: number;
}

/** Pacing chart legend chip. */
export interface ShowSummaryPacingLegendJson {
  name: string;
  color: string;
  count: number;
  unsectioned: boolean;
}

/**
 * One row of the v1.23 "top longest gaps" panel in the JSON export.
 * Mirrors {@link LongestGapRow} but reshapes wall-clock fields to ISO-8601
 * strings (matching the rest of the JSON schema's date convention) and
 * resolves the scene name through the same `slotNames` lookup the markdown
 * export uses, so a JSON consumer doesn't need access to the scene library
 * to read a row.
 */
export interface ShowSummaryTopGapJson {
  /** 1-based rank — 1 is the longest gap, 2 the second-longest, etc. */
  rank: number;
  /** Show-log entry id of the cue that closed this gap. */
  cueId: string;
  /** Wall-clock ms duration of the gap. */
  gapMs: number;
  /** Snapshot cue number at fire time, or null if missing. */
  cueNumber: string | null;
  /** Snapshot cue label at fire time. */
  label: string;
  /** Snapshot category at fire time, or null when untagged. */
  cueCategory: string | null;
  /** Snapshot scene slot at fire time, or null when no scene. */
  sceneSlot: number | null;
  /** Resolved scene name via slotNames; null when slot is empty / out of range. */
  sceneName: string | null;
  /** ISO-8601 of the cue fire that closed this gap. */
  firedAt: string;
  /** Hex color matching the section palette for this row's category. */
  color: string;
  /**
   * Operator markers that landed *strictly* inside this inter-cue gap
   * (v1.24). Sorted by firedAt ascending — the order they were dropped on
   * stage. Empty array when no markers fell inside. The annotation lets a
   * downstream consumer answer "was this long stretch flagged at the time?"
   * without re-parsing the log; a "Set break" marker explains a 3-minute
   * gap, a missing marker doesn't. Additive in the v1 schema — consumers
   * built before v1.24 will simply ignore the field.
   */
  markers: ShowSummaryGapMarkerJson[];
}

/**
 * One marker entry inside a {@link ShowSummaryTopGapJson} row. Mirrors
 * {@link ShowSummaryMarkerJson} except `showElapsedMs` reads the same
 * `null`-when-no-clock convention. Kept as a separate type so a future
 * cross-section marker scanner can target a different shape without
 * disturbing the standalone marker list.
 */
export interface ShowSummaryGapMarkerJson {
  id: string;
  label: string;
  note: string | null;
  firedAt: string;
  showElapsedMs: number | null;
}

/**
 * One row of the v1.25 "top markers used" panel in the JSON export. Mirrors
 * {@link MarkerFrequencyRow} but reshapes wall-clock fields to ISO-8601
 * strings (matching the rest of the JSON schema's date convention) and
 * collapses the raw `-1` show-elapsed sentinel into a nullable ms field
 * (matching the standalone marker list). Additive in the v1 schema —
 * consumers built before v1.25 will simply ignore the field.
 */
export interface ShowSummaryTopMarkerJson {
  /** 1-based rank — 1 is the most-used label. */
  rank: number;
  /** Trimmed marker label — bucketing key. Always non-empty. */
  label: string;
  /** Total drops with this label. */
  count: number;
  /** ISO-8601 of the earliest drop with this label. */
  firstFiredAt: string;
  /** ISO-8601 of the most recent drop with this label. */
  lastFiredAt: string;
  /** Show-clock elapsed at the earliest drop; null when no clock context. */
  firstShowElapsedMs: number | null;
  /** Show-clock elapsed at the most recent drop; null when no clock context. */
  lastShowElapsedMs: number | null;
  /** Most recent non-empty note attached to a drop with this label; null
   *  when no drop carried a note. */
  lastNote: string | null;
}

/**
 * One row of the v1.27 "Pacing distribution" panel in the JSON export.
 * Carries an observed percentile of the inter-cue gap distribution and the
 * gap pool size the percentile was computed over. Mirrors
 * {@link GapPercentileRow} verbatim — no reshaping needed since every field
 * is already a JSON-safe primitive — but kept as a distinct exported type
 * so a future schema-aware consumer can tighten its parser. Additive in the
 * v1 schema — consumers built before v1.27 will simply ignore the field.
 */
export interface ShowSummaryGapPercentileJson {
  /** Percentile in [0, 100]. e.g. 25, 50, 75, 90, 99. */
  p: number;
  /** Observed gap at this percentile, ms (nearest-rank lower-middle). */
  gapMs: number;
  /** Number of inter-cue gaps the percentile was computed over. >= 1. */
  count: number;
}

/**
 * Pacing distribution decomposition (v1.27) — the per-gap percentiles that
 * tell the *shape* of the show's pacing rather than just its outliers.
 * `iqrMs` is p75 - p25 (null when either endpoint isn't in the requested set
 * or there are fewer than 2 gaps to spread across). Empty `rows` when no
 * inter-cue gaps exist.
 */
export interface ShowSummaryGapPercentilesJson {
  /** Total number of inter-cue gaps the percentiles were computed over. */
  count: number;
  /** Percentile decomposition in caller-supplied order. */
  rows: ShowSummaryGapPercentileJson[];
  /** Inter-quartile range (p75 - p25), ms. Null when not computable. */
  iqrMs: number | null;
  /**
   * v1.32 — population standard deviation of the inter-cue gap pool (ms).
   * Null when fewer than two gaps exist. Additive in the v1 schema — older
   * consumers will simply ignore the field; new consumers can read it
   * directly without re-deriving from `rows`. See `GapPercentiles.stdDevMs`
   * for the population-vs-sample rationale.
   */
  stdDevMs: number | null;
  /**
   * v1.32 — coefficient of variation = stdDev / mean, dimensionless. Null
   * when fewer than two gaps exist or the mean is zero. Additive in the v1
   * schema. Reads as a "pacing variability index" — see
   * `GapPercentiles.coefficientOfVariation` for the operator-side
   * interpretation guide.
   */
  coefficientOfVariation: number | null;
  /**
   * v1.32 — arithmetic mean of the inter-cue gap pool (ms). Null when no
   * gaps exist. Equal to `pacingSummary.meanGapMs` for the same log; carried
   * here so the variability triple (mean / std-dev / CV) reads as a
   * self-contained statistical fingerprint without forcing the consumer to
   * cross-reference a second JSON field. Additive in the v1 schema.
   */
  meanGapMs: number | null;
  /**
   * v1.38 — population Median Absolute Deviation (ms) of the inter-cue gap
   * pool. The most-robust dispersion measure on the panel (50% breakdown
   * point), pairing with `iqrMs` (moderately robust) and `stdDevMs`
   * (sensitive to every observation) to fingerprint the show's outlier
   * shape. Null when no gaps exist; zero when exactly one gap exists (the
   * single observation IS its own median, deviation = 0). Additive in the
   * v1 schema — older consumers will simply ignore the field. See
   * `GapPercentiles.madMs` for the longer rationale and the no-1.4826-
   * scaling note.
   */
  madMs: number | null;
}

/**
 * One bucket in the v1.30 cue-density histogram. Mirrors {@link CueDensityBucket}
 * but reshapes wall-clock fields to ISO-8601 strings (matching the rest of the
 * JSON schema's date convention) so a downstream consumer parses bucket
 * boundaries the same way it parses every other timestamp in this document.
 * `firstCueId` / `lastCueId` are nulled on empty buckets, mirroring the source
 * type's contract.
 */
export interface ShowSummaryDensityBucketJson {
  /** 1-based bucket index, ascending in chronological order. */
  index: number;
  /** ISO-8601 of the bucket window start (inclusive). */
  startFiredAt: string;
  /** ISO-8601 of the bucket window end (exclusive). */
  endFiredAt: string;
  /** Cue fires that landed inside this bucket. >= 0. */
  cuesFired: number;
  /** Show-log entry id of the earliest-firing cue inside; null on empty buckets. */
  firstCueId: string | null;
  /** Show-log entry id of the latest-firing cue inside; null on empty buckets. */
  lastCueId: string | null;
  /** True for the single peak bucket — first-occurrence wins on ties. */
  isPeak: boolean;
}

/**
 * Density run-length decomposition reshaped for the JSON export (v1.31).
 * Mirrors {@link DensityRunLengths} verbatim — the wire shape doesn't need
 * any string reshaping (no timestamps, just integer counts and indices).
 * Pulled out as its own type so a downstream JSON consumer can pin the
 * shape without importing the in-process struct. Additive in the v1 schema
 * — consumers built before v1.31 simply ignore the field.
 */
export interface ShowSummaryDensityRunLengthsJson {
  /** Length (in buckets) of the longest consecutive non-empty stretch. >= 0. */
  longestActiveRun: number;
  /**
   * 0-based index into `cueDensity.buckets[]` of the first bucket of the
   * longest active stretch. Null when `longestActiveRun === 0`.
   */
  longestActiveRunStartIndex: number | null;
  /**
   * Sum of `cuesFired` across the longest active stretch. Always `0` when
   * `longestActiveRun === 0`.
   */
  longestActiveRunCues: number;
  /** Length (in buckets) of the longest consecutive empty stretch. >= 0. */
  longestQuietRun: number;
  /**
   * 0-based index into `cueDensity.buckets[]` of the first bucket of the
   * longest quiet stretch. Null when `longestQuietRun === 0`.
   */
  longestQuietRunStartIndex: number | null;
}

/**
 * Aggregate cue-density decomposition for the JSON export (v1.30). Mirrors
 * {@link CueDensity} except the per-bucket timestamps are ISO-8601 strings.
 * `peakIndex` is nulled when the show had no cue fires; `meanCuesPerBucket`
 * is nulled when `count === 0`. Additive in the v1 schema — consumers built
 * before v1.30 will simply ignore the field.
 *
 * v1.31 extension: `runLengths` carries the longest active / quiet bucket
 * runs (sustained-activity and dead-air streak lengths). Always present,
 * even on empty logs (where every field is zero / null) — surfaced as a
 * sibling to `peakIndex` so a consumer can read both single-bucket and
 * multi-bucket pacing signals from the same struct.
 */
export interface ShowSummaryCueDensityJson {
  /** Bucket width used to compute the histogram, ms. Always the *effective*
   *  width — if the caller passed garbage, this is the default that was
   *  substituted, so a downstream consumer can still annotate the chart. */
  bucketMs: number;
  /** Number of buckets in the series. Equals `buckets.length`. */
  count: number;
  /** Total cue fires across all buckets. Equals `stats.cuesFired`. */
  totalCues: number;
  /** Bucket series in chronological order. Empty array for cue-less logs. */
  buckets: ShowSummaryDensityBucketJson[];
  /** Index (0-based) of the peak bucket; null when no cues fired. */
  peakIndex: number | null;
  /** Mean cues per bucket; null when `count === 0`. */
  meanCuesPerBucket: number | null;
  /**
   * v1.31 — longest active / quiet bucket runs. See
   * {@link ShowSummaryDensityRunLengthsJson} for field semantics. Always
   * present (zero-filled on cue-less logs) so consumers don't have to
   * conditionally-guard the field's existence. Additive in the v1 schema —
   * consumers built before v1.31 simply ignore it.
   */
  runLengths: ShowSummaryDensityRunLengthsJson;
}

/**
 * Pacing trend reshaped for the JSON export (v1.41). Mirrors {@link PacingTrend}
 * verbatim — every field is already a JSON-safe primitive — but kept as a
 * distinct exported type so a future schema-aware consumer can tighten its
 * parser. Additive in the v1 schema — consumers built before v1.41 simply
 * ignore the field; the schema-version constant stays unchanged.
 *
 * Field semantics match {@link PacingTrend}:
 *   - `count` is the number of inter-cue gaps the regression saw (>= 0).
 *   - `slopeMsPerCue` / `interceptMs` / `rSquared` are null when count <
 *     {@link PACING_TREND_MIN_GAPS}, OR when the regression is degenerate.
 *   - `direction` is always one of the four {@link PacingTrendDirection}
 *     literals — consumers can switch on the string without parsing the
 *     numeric fields.
 */
export interface ShowSummaryPacingTrendJson {
  /** Number of inter-cue gaps the regression was computed over. >= 0. */
  count: number;
  /**
   * Least-squares slope in ms per cue-index advance. Positive = decelerating
   * (gaps growing); negative = accelerating (gaps shrinking). Null when
   * `count < PACING_TREND_MIN_GAPS` or when the regression is degenerate.
   */
  slopeMsPerCue: number | null;
  /**
   * Y-intercept of the fit line, ms. Pair with `slopeMsPerCue` to reconstruct
   * the per-cue prediction `slope * idx + intercept`. Null follows
   * `slopeMsPerCue`.
   */
  interceptMs: number | null;
  /**
   * Coefficient of determination (r²) in `[0, 1]`. Measures how much of the
   * gap-series variance the linear fit explains. Null when slope is null,
   * and also null in the degenerate all-gaps-identical case (zero variance
   * to explain).
   */
  rSquared: number | null;
  /**
   * Operator-readable classifier. One of `'insufficient'` / `'steady'` /
   * `'accelerating'` / `'decelerating'`. UI consumers map this directly
   * onto a badge label / icon.
   */
  direction: PacingTrendDirection;
}

/**
 * One row of the v1.43 pacing trend leaderboard reshaped for the JSON
 * export. Mirrors {@link PacingTrendLeaderRow} cell-by-cell — every field
 * is already a JSON-safe primitive, no reshaping needed.
 */
export interface ShowSummaryPacingTrendLeaderRowJson {
  /** Section display name, verbatim from {@link SectionStat.name}. */
  sectionName: string;
  /** Direction badge — 'accelerating' on the mostAccelerating pick,
   *  'decelerating' on the mostDecelerating pick. The two other
   *  PacingTrendDirection literals never appear here by construction. */
  direction: PacingTrendDirection;
  /** Picked section's slope, ms per cue-index advance. Negative on the
   *  accelerating pick, positive on the decelerating pick. */
  slopeMsPerCue: number | null;
  /** Picked section's r² in [0, 1]. */
  rSquared: number | null;
  /** Number of intra-section inter-cue gaps used in the regression. */
  count: number;
}

/**
 * Pacing trend leaderboard reshaped for the JSON export (v1.43). Mirrors
 * {@link PacingTrendLeaderboard} cell-by-cell.
 *
 * `eligibleSections` is the count of sections whose per-section pacing
 * trend was either 'accelerating' or 'decelerating' — the only directions
 * that the leaderboard ranks. `mostAccelerating` / `mostDecelerating` are
 * each a single picked section, or null when no eligible section exists in
 * that direction. Always present at the JSON document root (even on logs
 * with zero eligible sections, where both picks are null and the count is
 * 0) so a consumer doesn't have to conditionally-guard the field.
 */
export interface ShowSummaryPacingTrendLeaderboardJson {
  /** Number of sections eligible for ranking. >= 0. */
  eligibleSections: number;
  /** The most-accelerating section, or null when none exists. */
  mostAccelerating: ShowSummaryPacingTrendLeaderRowJson | null;
  /** The most-decelerating section, or null when none exists. */
  mostDecelerating: ShowSummaryPacingTrendLeaderRowJson | null;
}

/**
 * Per-half summary for the JSON export (v1.44). Mirrors
 * {@link PacingHalvesHalf} cell-by-cell — a `count` of inter-cue gaps in
 * this half plus the median gap in ms (null when count is 0 or below
 * threshold).
 */
export interface ShowSummaryPacingHalvesHalfJson {
  count: number;
  medianGapMs: number | null;
}

/**
 * Pacing halves comparison reshaped for the JSON export (v1.44). Mirrors
 * {@link PacingHalves} cell-by-cell. Always present at the JSON document
 * root (even on cue-less logs, where the medians and delta are null and
 * direction='insufficient') so a consumer doesn't have to conditionally-
 * guard the field.
 */
export interface ShowSummaryPacingHalvesJson {
  /** Total inter-cue gaps across both halves. >= 0. */
  count: number;
  firstHalf: ShowSummaryPacingHalvesHalfJson;
  secondHalf: ShowSummaryPacingHalvesHalfJson;
  /** Median delta (secondHalf − firstHalf) in ms, or null when below
   *  threshold. Negative = sped up; positive = slowed down. */
  deltaMs: number | null;
  /** Operator-readable bucket — 'insufficient' / 'even' / 'sped-up' /
   *  'slowed-down'. */
  direction: PacingHalvesDirection;
}

/**
 * Per-third summary for the JSON export (v1.45). Mirrors
 * {@link PacingThirdsThird} cell-by-cell — same shape as
 * {@link ShowSummaryPacingHalvesHalfJson} so a downstream consumer that
 * already handles the v1.44 halves struct reads the thirds row shape
 * without learning a new field set.
 */
export interface ShowSummaryPacingThirdsThirdJson {
  count: number;
  medianGapMs: number | null;
}

/**
 * Pacing thirds comparison reshaped for the JSON export (v1.45). Mirrors
 * {@link PacingThirds} cell-by-cell. Always present at the JSON document
 * root (even on cue-less logs, where the per-third medians and deltas are
 * null and direction='insufficient') so a consumer doesn't have to
 * conditionally-guard the field. The three deltas (`middleDeltaMs`,
 * `lastDeltaMs`, `deltaMs`) parallel the helper output exactly so a
 * downstream reader cross-referencing the in-memory struct doesn't have
 * to learn a new vocabulary.
 */
export interface ShowSummaryPacingThirdsJson {
  /** Total inter-cue gaps across all three thirds. >= 0. */
  count: number;
  firstThird: ShowSummaryPacingThirdsThirdJson;
  middleThird: ShowSummaryPacingThirdsThirdJson;
  lastThird: ShowSummaryPacingThirdsThirdJson;
  /** First → middle median delta (middle − first), in ms. */
  middleDeltaMs: number | null;
  /** Middle → last median delta (last − middle), in ms. */
  lastDeltaMs: number | null;
  /** Net first → last median delta (last − first), in ms. Mirrors
   *  {@link ShowSummaryPacingHalvesJson.deltaMs} so consumers
   *  cross-referencing the two surfaces speak the same vocabulary. */
  deltaMs: number | null;
  /** Operator-readable bucket — 'insufficient' / 'even' / 'accelerating' /
   *  'decelerating' / 'peak-middle' / 'saggy-middle' / 'mixed'. */
  direction: PacingThirdsDirection;
}

/**
 * Monotonic pacing streaks reshaped for the JSON export (v1.46). Mirrors
 * {@link PacingMonotonicStreaks} cell-by-cell. Always present at the JSON
 * document root (even on cue-less logs, where every numeric is zero /
 * null) so a consumer doesn't have to conditionally-guard the field.
 * Run lengths are reported in *gap-units*: a length-3 increasing run
 * spans 3 gaps and 4 cues. The minimum non-trivial run length is 2;
 * lengths of 0 explicitly mean "no monotone run of >= 2 gaps exists in
 * the series", distinguishable from an 'insufficient' bucket because
 * monotonic streaks are always well-defined for any gap count.
 */
export interface ShowSummaryPacingMonotonicStreaksJson {
  /** Total inter-cue gaps in the series. >= 0. */
  count: number;
  /** Length of the longest strictly-increasing run, in gaps. >= 2 when
   *  any monotone run exists, else 0. */
  longestIncreasingGaps: number;
  /** 0-based gap-index where the longest increasing run starts. Null
   *  when `longestIncreasingGaps === 0`. */
  longestIncreasingStartIndex: number | null;
  /** Length of the longest strictly-decreasing run, in gaps. */
  longestDecreasingGaps: number;
  /** 0-based gap-index where the longest decreasing run starts. Null
   *  when `longestDecreasingGaps === 0`. */
  longestDecreasingStartIndex: number | null;
}

/**
 * Pacing inflection points reshaped for the JSON export (v1.50). Mirrors
 * {@link PacingInflections} cell-by-cell. Always present at the JSON
 * document root (even on cue-less logs, where every count is zero and
 * both index lists are empty) so a consumer doesn't have to conditionally-
 * guard the field. Index lists are 0-based gap-indices, sorted ascending.
 * Schema is additive — older v1 consumers ignore the field cleanly.
 */
export interface ShowSummaryPacingInflectionsJson {
  /** Total inter-cue gaps in the series. >= 0. */
  count: number;
  /** Number of strict local maxima — gap-indices i where
   *  gaps[i-1] < gaps[i] > gaps[i+1]. >= 0. */
  peakCount: number;
  /** Number of strict local minima — gap-indices i where
   *  gaps[i-1] > gaps[i] < gaps[i+1]. >= 0. */
  valleyCount: number;
  /** Total = peakCount + valleyCount. */
  inflectionCount: number;
  /** 0-based gap-indices of every peak, sorted ascending. */
  peakIndices: number[];
  /** 0-based gap-indices of every valley, sorted ascending. */
  valleyIndices: number[];
}

/**
 * Pacing oscillation index reshaped for the JSON export (v1.51). Mirrors
 * {@link PacingOscillationIndex} cell-by-cell. Always present at the JSON
 * document root (even on cue-less logs, where every numeric is zero / null
 * and `direction === 'insufficient'`) so a consumer doesn't have to
 * conditionally-guard the field. Schema is additive — older v1 consumers
 * ignore the field cleanly.
 */
export interface ShowSummaryPacingOscillationJson {
  /** Inter-cue gap count. >= 0. */
  count: number;
  /** Total inflections (peaks + valleys). >= 0. */
  inflectionCount: number;
  /** Max possible inflections = max(0, count - 2). 0 when count < 3. */
  maxPossibleInflections: number;
  /** Normalized rate in [0, 1], or null when max is 0. */
  rate: number | null;
  /** count / inflectionCount, or null when no inflections exist. */
  meanGapsBetweenInflections: number | null;
  /** Classification bucket. */
  direction: PacingOscillationDirection;
}

/**
 * JSON shape for the v1.53 lag-1 autocorrelation field. Mirrors
 * {@link PacingAutocorrelation} exactly — the helper's output is already
 * JSON-safe primitives, so the JSON interface is a one-to-one passthrough.
 * Always present at the document root (even on too-short / flat-pacing logs
 * where `r === null` and `direction === 'insufficient'`) so a consumer
 * doesn't have to conditionally-guard the field. Schema is additive — older
 * v1 consumers ignore the field cleanly.
 */
export interface ShowSummaryPacingAutocorrelationJson {
  /** Inter-cue gap count. >= 0. */
  count: number;
  /** Number of consecutive pair contributions: max(0, count - 1). */
  pairCount: number;
  /** Pearson lag-1 correlation in [-1, 1], or null when undefined. */
  r: number | null;
  /** Classification bucket. */
  direction: PacingAutocorrelationDirection;
}

/**
 * Top-level shape of the Show Summary JSON export. Schema is versioned via
 * {@link SHOW_SUMMARY_JSON_SCHEMA}. Additive changes keep `v1`; backward-
 * incompatible changes bump the suffix.
 */
export interface ShowSummaryJsonV1 {
  schema: typeof SHOW_SUMMARY_JSON_SCHEMA;
  /** ISO-8601 of when the export was generated. */
  generatedAt: string;
  /** Operator-supplied title (or default 'Show Summary'). */
  title: string;
  stats: ShowSummaryStatsJson;
  sections: ShowSummarySectionJson[];
  cues: ShowSummaryCueJson[];
  markers: ShowSummaryMarkerJson[];
  pacing: {
    bars: ShowSummaryPacingBarJson[];
    summary: ShowSummaryPacingSummaryJson | null;
    legend: ShowSummaryPacingLegendJson[];
  };
  /**
   * Top longest inter-cue gaps, sorted by gapMs descending. Defaults to the
   * top {@link TOP_GAPS_DEFAULT_N} rows; pass `topGapsN` in the export
   * options to override. Empty array when fewer than two cue fires exist
   * (no gap to measure). Additive in the v1 schema — consumers built before
   * v1.23 will simply ignore the field.
   */
  topGaps: ShowSummaryTopGapJson[];
  /**
   * Top most-used marker labels, sorted by `count` descending. Defaults to
   * the top {@link TOP_MARKERS_DEFAULT_N} rows; pass `topMarkersN` in the
   * export options to override. Empty array when no markers were dropped (or
   * when every dropped marker had a blank label). Additive in the v1 schema
   * — consumers built before v1.25 will simply ignore the field.
   */
  topMarkers: ShowSummaryTopMarkerJson[];
  /**
   * Top tightest inter-cue gaps, sorted by `gapMs` ascending. Defaults to the
   * top {@link TOP_SHORTEST_GAPS_DEFAULT_N} rows; pass `topShortestGapsN` in
   * the export options to override. Empty array when fewer than two cue fires
   * exist (no gap to measure). The row shape mirrors {@link topGaps} exactly
   * — same {@link ShowSummaryTopGapJson} type, same scene resolution, same
   * markers-in-gap annotation — so a consumer that already handles topGaps
   * gets topShortestGaps for free. Additive in the v1 schema; consumers
   * built before v1.26 will simply ignore the field.
   */
  topShortestGaps: ShowSummaryTopGapJson[];
  /**
   * Inter-cue gap distribution percentiles (v1.27). Defaults to the
   * {@link GAP_PERCENTILES_DEFAULT} set (p25/p50/p75/p90/p99); pass
   * `gapPercentiles` in the export options to override the requested set
   * (or pass an empty array to suppress the section). Empty `rows` when no
   * inter-cue gaps exist (logs with fewer than 2 cue fires). Additive in the
   * v1 schema — consumers built before v1.27 will simply ignore the field.
   */
  pacingDistribution: ShowSummaryGapPercentilesJson;
  /**
   * Cue-density histogram over fixed wall-clock windows (v1.30). Tells the
   * *evolution* of the show's pacing — front-loaded vs back-loaded vs even —
   * complementing the v1.27 percentile decomposition that captures the
   * distribution's *shape*. Defaults to the
   * {@link CUE_DENSITY_DEFAULT_BUCKET_MS} bucket width (5 minutes); pass
   * `densityBucketMs` in the export options to override (e.g. 60_000 for a
   * 1-minute resolution on a tight punk set, or 600_000 for a 10-minute
   * resolution on a long arena tour archive). Empty `buckets` when the show
   * had no cue fires. Additive in the v1 schema — consumers built before v1.30
   * will simply ignore the field.
   */
  cueDensity: ShowSummaryCueDensityJson;
  /**
   * Pacing trend (v1.41) — least-squares linear fit through the inter-cue
   * gap series, classified into one of four operator-readable buckets
   * ('insufficient' / 'steady' / 'accelerating' / 'decelerating'). Tells
   * the *direction* of the show's pacing (was the show speeding up or
   * slowing down over time?) — a complementary read to the v1.27 percentile
   * fingerprint (distribution shape) and v1.30 cue density (evolution).
   * Always present (even on cue-less logs, where `direction === 'insufficient'`
   * and every numeric field is null) so a consumer doesn't have to
   * conditionally-guard the field. Additive in the v1 schema — consumers
   * built before v1.41 simply ignore the field; the schema-version constant
   * stays unchanged.
   */
  pacingTrend: ShowSummaryPacingTrendJson;
  /**
   * Pacing trend leaderboard (v1.43) — picks the most-accelerating and
   * most-decelerating sections out of the per-section trends in
   * `sections[]`. Aggregates the same `pacingTrend` field already present
   * on every section row, so the leaderboard can never disagree with the
   * underlying section table. Always present (even on shows with zero
   * eligible sections, where both picks are null and `eligibleSections`
   * is 0) so a consumer doesn't have to conditionally-guard the field.
   * Additive in the v1 schema — consumers built before v1.43 simply
   * ignore the field; the schema-version constant stays unchanged.
   */
  pacingTrendLeaderboard: ShowSummaryPacingTrendLeaderboardJson;
  /**
   * Pacing halves comparison (v1.44) — splits the inter-cue gap series at
   * the midpoint (by gap index, not wall-clock time) and compares the
   * median gap of each half. Captures the same direction question as the
   * v1.41 pacing trend through a different lens: where the trend uses a
   * linear-regression slope (assumes smooth drift), the halves comparison
   * surfaces a step ("first half typical 8s, second half typical 22s, show
   * slowed down by 14s"). The two metrics genuinely disagree on shows with
   * non-linear pacing — a show that sat tight then slowed down sharply
   * after the break can read 'steady' on the regression and 'slowed-down'
   * on the halves comparison, which is the design point. Always present
   * (even on cue-less logs, where every numeric is null and
   * direction='insufficient') so a consumer doesn't have to conditionally-
   * guard the field. Additive in the v1 schema — consumers built before
   * v1.44 simply ignore the field; the schema-version constant stays
   * unchanged.
   */
  pacingHalves: ShowSummaryPacingHalvesJson;
  /**
   * Pacing thirds comparison (v1.45) — splits the inter-cue gap series into
   * three equal slices (by gap index) and compares the median gap of each
   * third, surfacing two transition deltas (first→middle, middle→last) plus
   * a single net first→last delta and a "shape" classifier
   * ('insufficient' / 'even' / 'accelerating' / 'decelerating' /
   * 'peak-middle' / 'saggy-middle' / 'mixed'). Where v1.44 pacingHalves
   * reduces the show to a single before/after step, pacingThirds resolves
   * three-act structures the halves comparison can't see — e.g. a
   * 'peak-middle' show (slow start, busy middle, slow end) reads 'even'
   * on halves but 'peak-middle' on thirds; a 'saggy-middle' show reads
   * 'even' on halves but 'saggy-middle' on thirds. Always present (even on
   * cue-less logs, where every numeric is null and direction='insufficient')
   * so a consumer doesn't have to conditionally-guard the field. Additive
   * in the v1 schema — consumers built before v1.45 simply ignore the
   * field; the schema-version constant stays unchanged.
   */
  pacingThirds: ShowSummaryPacingThirdsJson;
  /**
   * Monotonic pacing streaks (v1.46) — longest strictly-increasing and
   * strictly-decreasing consecutive runs of inter-cue gaps. Captures the
   * *micro-pattern* version of the direction question that the
   * v1.41 trend / v1.44 halves / v1.45 thirds answer at the aggregate
   * level: a show whose gaps go [5,6,7,8,9,10,11,12] reads
   * roughly-steady on aggregate metrics (the regression slope is small
   * relative to the means and the medians per half / third land close
   * together) but is *very* directional locally — eight cues in a row
   * each one notch slower than the previous. The aggregate metrics
   * can't tell that apart from a noisy show; the monotonic-streak
   * metric can. Always present (even on cue-less logs, where every
   * numeric is zero / null) so a consumer doesn't have to conditionally-
   * guard the field. Additive in the v1 schema — consumers built before
   * v1.46 simply ignore the field; the schema-version constant stays
   * unchanged.
   */
  pacingMonotonicStreaks: ShowSummaryPacingMonotonicStreaksJson;
  /**
   * Pacing inflection points (v1.50) — count of strict local extrema
   * (peaks and valleys) in the inter-cue gap series, plus the 0-based
   * gap-indices of each. Captures the *count of direction changes*
   * version of pacing direction: where the v1.46 streaks surface the
   * longest unbroken push in either direction (one number per polarity),
   * inflections surface *how often* pacing actually shifted. A show that
   * constantly oscillates produces a high `inflectionCount` even though
   * its longest streak might be tiny; a show that holds steady for a
   * long stretch and then has one big push can produce a low
   * `inflectionCount` despite a long streak.
   *
   * The two metrics are intentionally complementary, the same way v1.44
   * halves and v1.45 thirds intentionally disagree on three-act shows.
   * Read them together for a complete micro-pattern picture.
   *
   * Always present (even on cue-less logs, where every count is zero
   * and both index lists are empty) so a consumer doesn't have to
   * conditionally-guard the field. Additive in the v1 schema —
   * consumers built before v1.50 simply ignore the field; the
   * schema-version constant stays unchanged.
   */
  pacingInflections: ShowSummaryPacingInflectionsJson;
  /**
   * Pacing oscillation index (v1.51) — normalized 0..1 rate of inflection
   * points relative to the maximum possible for the gap count. Closes the
   * length-sensitivity gap that v1.50's raw `inflectionCount` couldn't:
   * a 50-cue show with 8 inflections and a 10-cue show with 5 inflections
   * look comparable on the raw count, but the oscillation index lands at
   * 0.33 vs 0.625 — visibly distinct, the right read.
   *
   * Reading the buckets:
   *   - 'monotone'     : pacing held its direction throughout (rate < 0.20)
   *   - 'mixed'        : a few direction changes (0.20 <= rate <= 0.70)
   *   - 'oscillatory'  : pacing flipped direction at nearly every gap (rate > 0.70)
   *   - 'insufficient' : gap count < 3 (no interior position to host a peak/valley)
   *
   * Always present (even on cue-less logs, where `direction === 'insufficient'`
   * and every numeric is null) so a consumer doesn't have to conditionally-
   * guard the field. Additive in the v1 schema — consumers built before
   * v1.51 simply ignore the field; the schema-version constant stays
   * unchanged.
   */
  pacingOscillation: ShowSummaryPacingOscillationJson;
  /**
   * Pacing lag-1 autocorrelation (v1.53) — Pearson serial correlation of the
   * inter-cue gap series. Closes the magnitude-prediction gap that v1.51's
   * oscillation index couldn't: oscillation answers "how often did pacing
   * change direction?", autocorrelation answers "given a gap, how strongly
   * does it predict the next gap?" — orthogonal axes.
   *
   * Reading the buckets:
   *   - 'alternating'  : long gaps follow short gaps (and vice-versa). r < -0.30
   *   - 'independent'  : the previous gap doesn't forecast the next. -0.30 <= r <= 0.30
   *   - 'clustering'   : long gaps cluster, short gaps cluster. r > +0.30
   *   - 'insufficient' : count < 2 or all gaps equal (zero variance — undefined)
   *
   * Always present (even on cue-less logs, where `direction === 'insufficient'`
   * and `r` is null) so a consumer doesn't have to conditionally-guard the
   * field. Additive in the v1 schema — consumers built before v1.53 simply
   * ignore the field; the schema-version constant stays unchanged.
   */
  pacingAutocorrelation: ShowSummaryPacingAutocorrelationJson;
}

/**
 * Public options for {@link buildShowSummaryJson} and
 * {@link formatShowSummaryJson}. All fields optional; pass `{}` to get the
 * modal-equivalent default rendering. Kept as a struct (rather than positional
 * args) so future flags don't churn the call signature, mirroring
 * {@link ShowSummaryTextOptions}.
 */
export interface ShowSummaryJsonOptions {
  /** Operator-supplied title; defaults to 'Show Summary'. */
  title?: string;
  /** When the export was generated; defaults to the current wall clock. */
  now?: Date;
  /**
   * Cap on the number of rows in the v1.23 `topGaps` array. Floored to an
   * integer; values <= 0 emit an empty array. Defaults to
   * {@link TOP_GAPS_DEFAULT_N} so the JSON export mirrors the on-screen
   * modal panel by default. Override when an integration needs a deeper
   * pacing-dip view (e.g. a tour-archival pipeline that wants every gap
   * over a threshold) without changing the modal's UX.
   */
  topGapsN?: number;
  /**
   * Cap on the number of rows in the v1.25 `topMarkers` array. Floored to
   * an integer; values <= 0 emit an empty array. Defaults to
   * {@link TOP_MARKERS_DEFAULT_N} so the JSON export mirrors the printout's
   * marker-frequency panel by default. Override when an integration wants
   * the full marker-label histogram (pass a large N) without changing the
   * printout's layout.
   */
  topMarkersN?: number;
  /**
   * Cap on the number of rows in the v1.26 `topShortestGaps` array. Floored
   * to an integer; values <= 0 emit an empty array. Defaults to
   * {@link TOP_SHORTEST_GAPS_DEFAULT_N} so the JSON export mirrors the
   * markdown's "Top tight clusters" panel by default. Override when an
   * integration wants the full ascending-gap distribution (pass a large N)
   * without changing the on-screen surface's layout.
   */
  topShortestGapsN?: number;
  /**
   * Override the percentile set for the v1.27 `pacingDistribution` field.
   * Defaults to {@link GAP_PERCENTILES_DEFAULT} (p25/p50/p75/p90/p99) so the
   * JSON export mirrors the on-screen modal panel. Pass a custom list (e.g.
   * `[10, 50, 90]`, or `[50, 95, 99]`) for archival pipelines that want a
   * different shape; pass `[]` to suppress the percentile rows entirely
   * (the `count` field still reports the gap pool size).
   */
  gapPercentiles?: readonly number[];
  /**
   * Bucket width (ms) for the v1.30 `cueDensity` histogram. Defaults to
   * {@link CUE_DENSITY_DEFAULT_BUCKET_MS} (5 minutes). Non-positive / non-
   * finite values silently fall back to the default — `cueDensity.bucketMs`
   * always reflects the *effective* width that was used. Override when an
   * archival pipeline wants a different time resolution (e.g. 60_000 for a
   * 1-minute resolution on a tight punk set, or 600_000 for a 10-minute
   * resolution on a long arena tour).
   */
  densityBucketMs?: number;
}

/**
 * Build the typed Show Summary JSON object. Pure — same inputs always yield
 * the same object (modulo `now` defaulting). Smoke-tested in `_smoke.ts`.
 *
 * @param log        the show log to summarize
 * @param slotNames  scene slot 0..99 → display name, or null for empty slots.
 *                   Same lookup the markdown export uses.
 * @param opts       optional title and `now` override (for tests)
 */
export function buildShowSummaryJson(
  log: ShowLog,
  slotNames: ReadonlyArray<string | null>,
  opts: ShowSummaryJsonOptions = {}
): ShowSummaryJsonV1 {
  const title = (opts.title ?? '').trim() || 'Show Summary';
  const now = opts.now ?? new Date();
  const generatedAt = Number.isFinite(now.getTime())
    ? now.toISOString()
    : new Date(0).toISOString();

  const stats = computeShowStats(log);
  const totalDur = totalShowDurationMs(log);
  const paceCuesPerMin =
    totalDur !== null && totalDur > 0 && stats.cuesFired > 0
      ? Number((stats.cuesFired / Math.max(1, totalDur / 60_000)).toFixed(2))
      : null;

  const statsJson: ShowSummaryStatsJson = {
    cuesFired: stats.cuesFired,
    markersDropped: stats.markersDropped,
    totalEntries: stats.totalEntries,
    firstFireAt: stats.firstFireAt === null ? null : new Date(stats.firstFireAt).toISOString(),
    lastFireAt: stats.lastFireAt === null ? null : new Date(stats.lastFireAt).toISOString(),
    totalRuntimeMs: totalDur,
    avgGapMs: stats.avgGapMs,
    longestGapMs: stats.longestGapMs,
    longestGapEndedAtCueId: stats.longestGapEndedAtId,
    paceCuesPerMin,
  };

  const sectionRows = sectionStats(log);
  const sectionsJson: ShowSummarySectionJson[] = sectionRows.map((sec) => ({
    name: sec.name,
    unsectioned: sec.unsectioned,
    cuesFired: sec.cuesFired,
    firstFireAt: new Date(sec.firstFireAt).toISOString(),
    lastFireAt: new Date(sec.lastFireAt).toISOString(),
    runtimeMs: sec.runtimeMs,
    // Six-decimal precision: enough for a 1ms span in a 1-hour show
    // without leaking float-arithmetic noise into the JSON. Matches
    // formatSectionStatsCsv's column. Zero denominator → 0.
    runtimeFraction:
      totalDur !== null && totalDur > 0
        ? Number((sec.runtimeMs / totalDur).toFixed(6))
        : 0,
    avgGapMs: sec.avgGapMs,
    longestGapMs: sec.longestGapMs,
    // v1.28 — per-section median gap. Same null convention as avg/longest.
    medianGapMs: sec.medianGapMs,
    // v1.29 — per-section tightest gap (literal min, not interpolated).
    // Symmetric to longestGapMs; same null convention.
    shortestGapMs: sec.shortestGapMs,
    // v1.33 — per-section pacing variability. Section-level analog of the
    // global v1.32 stdDev / CV. Numbers stay numeric (not stringified);
    // null is preserved as null per the rest of the section row's null
    // convention. Schema is additive — the constant stays unchanged.
    stdDevGapMs: sec.stdDevGapMs,
    coefficientOfVariation: sec.coefficientOfVariation,
    // v1.37 — per-section IQR (p75 - p25) of intra-section gaps. Robust
    // dispersion measure that pairs with stdDev/CV. Schema is additive —
    // older v1 consumers ignore the field cleanly; the schema-version
    // constant stays unchanged.
    iqrGapMs: sec.iqrGapMs,
    // v1.40 — per-section MAD (median of absolute deviations). Most-
    // robust dispersion measure on the panel (50% breakdown), pairing
    // with v1.33 stdDev/CV (sensitive) and v1.37 IQR (moderately robust)
    // to give the operator a three-tier per-section dispersion read.
    // Schema is additive — older v1 consumers ignore the field cleanly;
    // the schema-version constant stays unchanged.
    madGapMs: sec.madGapMs,
    // v1.42 — per-section pacing trend. Section-level analog of the
    // global v1.41 `pacingTrend` field at the document root; same shape,
    // same null conventions. The PacingTrend struct already returned by
    // `sectionStats` exposes JSON-safe primitives, so we pass each field
    // through unchanged. Always present (even on single-fire sections,
    // where every numeric is null and direction === 'insufficient') so a
    // downstream consumer doesn't have to conditionally-guard the field.
    // Schema is additive — older v1 consumers ignore the field cleanly;
    // the schema-version constant stays unchanged.
    pacingTrend: {
      count: sec.pacingTrend.count,
      slopeMsPerCue: sec.pacingTrend.slopeMsPerCue,
      interceptMs: sec.pacingTrend.interceptMs,
      rSquared: sec.pacingTrend.rSquared,
      direction: sec.pacingTrend.direction,
    },
    // v1.45 — per-section pacing halves. Section-level analog of the
    // global v1.44 `pacingHalves` field at the document root; same shape,
    // same null conventions. The PacingHalves struct already returned by
    // `sectionStats` exposes JSON-safe primitives, so we pass each field
    // through unchanged. Always present (even on short sections, where
    // direction === 'insufficient' and the medians + delta are null) so a
    // downstream consumer doesn't have to conditionally-guard the field.
    // Schema is additive — older v1 consumers ignore the field cleanly;
    // the schema-version constant stays unchanged.
    pacingHalves: {
      count: sec.pacingHalves.count,
      firstHalf: {
        count: sec.pacingHalves.firstHalf.count,
        medianGapMs: sec.pacingHalves.firstHalf.medianGapMs,
      },
      secondHalf: {
        count: sec.pacingHalves.secondHalf.count,
        medianGapMs: sec.pacingHalves.secondHalf.medianGapMs,
      },
      deltaMs: sec.pacingHalves.deltaMs,
      direction: sec.pacingHalves.direction,
    },
    // v1.48 — per-section monotonic streaks. Section-level analog of the
    // global v1.46 `pacingMonotonicStreaks` field at the document root;
    // same shape, same null conventions. The PacingMonotonicStreaks
    // struct already returned by `sectionStats` exposes JSON-safe
    // primitives, so we pass each field through unchanged. Always present
    // (even on single-fire sections, where every numeric is zero / null)
    // so a downstream consumer doesn't have to conditionally-guard the
    // field. Schema is additive — older v1 consumers ignore the field
    // cleanly; the schema-version constant stays unchanged.
    pacingMonotonicStreaks: {
      count: sec.pacingMonotonicStreaks.count,
      longestIncreasingGaps: sec.pacingMonotonicStreaks.longestIncreasingGaps,
      longestIncreasingStartIndex: sec.pacingMonotonicStreaks.longestIncreasingStartIndex,
      longestDecreasingGaps: sec.pacingMonotonicStreaks.longestDecreasingGaps,
      longestDecreasingStartIndex: sec.pacingMonotonicStreaks.longestDecreasingStartIndex,
    },
    // v1.49 — per-section pacing thirds. Section-level analog of the
    // global v1.45 `pacingThirds` field at the document root; same shape,
    // same null conventions. The PacingThirds struct already returned by
    // `sectionStats` exposes JSON-safe primitives, so we pass each field
    // through unchanged. Always present (even on short sections, where
    // direction === 'insufficient' and every per-third median + delta is
    // null) so a downstream consumer doesn't have to conditionally-guard
    // the field. Schema is additive — older v1 consumers ignore the field
    // cleanly; the schema-version constant stays unchanged.
    pacingThirds: {
      count: sec.pacingThirds.count,
      firstThird: {
        count: sec.pacingThirds.firstThird.count,
        medianGapMs: sec.pacingThirds.firstThird.medianGapMs,
      },
      middleThird: {
        count: sec.pacingThirds.middleThird.count,
        medianGapMs: sec.pacingThirds.middleThird.medianGapMs,
      },
      lastThird: {
        count: sec.pacingThirds.lastThird.count,
        medianGapMs: sec.pacingThirds.lastThird.medianGapMs,
      },
      middleDeltaMs: sec.pacingThirds.middleDeltaMs,
      lastDeltaMs: sec.pacingThirds.lastDeltaMs,
      deltaMs: sec.pacingThirds.deltaMs,
      direction: sec.pacingThirds.direction,
    },
    // v1.50 — per-section pacing inflection points. Section-level analog of
    // the global v1.50 `pacingInflections` field at the document root; same
    // shape, same null conventions. The PacingInflections struct already
    // returned by `sectionStats` exposes JSON-safe primitives, so we pass
    // each field through unchanged. Index lists are copied (via slice) so
    // a downstream JSON consumer mutating the array can't reach back into
    // the SectionStat — defensive copy at the JSON boundary keeps the
    // typed model immutable. Always present (even on short sections where
    // every count is zero and both index lists are empty) so a downstream
    // consumer doesn't have to conditionally-guard the field.
    pacingInflections: {
      count: sec.pacingInflections.count,
      peakCount: sec.pacingInflections.peakCount,
      valleyCount: sec.pacingInflections.valleyCount,
      inflectionCount: sec.pacingInflections.inflectionCount,
      peakIndices: sec.pacingInflections.peakIndices.slice(),
      valleyIndices: sec.pacingInflections.valleyIndices.slice(),
    },
    // v1.52 — per-section pacing oscillation index. Section-level analog
    // of the global v1.51 `pacingOscillation` field at the document root;
    // same shape, same null conventions. The PacingOscillationIndex
    // struct already returned by `sectionStats` exposes JSON-safe
    // primitives, so we pass each field through unchanged. Always present
    // (even on short sections where direction === 'insufficient' and rate
    // is null) so a downstream consumer doesn't have to conditionally-
    // guard the field. Schema is additive — older v1 consumers ignore
    // the field cleanly; the schema-version constant stays unchanged.
    pacingOscillation: {
      count: sec.pacingOscillation.count,
      inflectionCount: sec.pacingOscillation.inflectionCount,
      maxPossibleInflections: sec.pacingOscillation.maxPossibleInflections,
      rate: sec.pacingOscillation.rate,
      meanGapsBetweenInflections: sec.pacingOscillation.meanGapsBetweenInflections,
      direction: sec.pacingOscillation.direction,
    },
    // v1.54 — per-section pacing lag-1 autocorrelation. Section-level analog
    // of the global v1.53 `pacingAutocorrelation` field at the document root;
    // same shape, same null conventions. The PacingAutocorrelation struct
    // already returned by `sectionStats` exposes JSON-safe primitives, so we
    // pass each field through unchanged. Always present (even on short /
    // flat-pacing sections where direction === 'insufficient' and r is
    // null) so a downstream consumer doesn't have to conditionally-guard
    // the field. Schema is additive — older v1 consumers ignore the field
    // cleanly; the schema-version constant stays unchanged.
    pacingAutocorrelation: {
      count: sec.pacingAutocorrelation.count,
      pairCount: sec.pacingAutocorrelation.pairCount,
      r: sec.pacingAutocorrelation.r,
      direction: sec.pacingAutocorrelation.direction,
    },
    color: sectionColor(sec.unsectioned ? null : sec.name),
  }));

  const timeline = cueTimeline(log);
  const cuesJson: ShowSummaryCueJson[] = timeline.map((row) => {
    const e = row.entry;
    const slot = e.sceneSlot;
    const sceneName =
      slot !== undefined && slot >= 0 && slot < slotNames.length
        ? slotNames[slot] ?? null
        : null;
    return {
      id: e.id,
      cueNumber: e.cueNumber ?? null,
      label: e.label,
      sceneSlot: slot !== undefined && slot >= 0 ? slot : null,
      sceneName,
      // Trim defensively — same normalization the section grouping uses.
      cueCategory:
        e.cueCategory && e.cueCategory.trim().length > 0 ? e.cueCategory.trim() : null,
      note: e.note && e.note.length > 0 ? e.note : null,
      firedAt: new Date(e.firedAt).toISOString(),
      showElapsedMs: e.showElapsed >= 0 ? e.showElapsed : null,
      gapFromPrevMs: row.gapMs,
      isLongestGapEnd: e.id === stats.longestGapEndedAtId,
    };
  });

  const markersJson: ShowSummaryMarkerJson[] = log.entries
    .filter(
      (e) => e.kind === 'marker' && Number.isFinite(e.firedAt) && e.firedAt >= 0
    )
    .sort((a, b) => a.firedAt - b.firedAt)
    .map((m) => ({
      id: m.id,
      label: m.label,
      note: m.note && m.note.length > 0 ? m.note : null,
      firedAt: new Date(m.firedAt).toISOString(),
      showElapsedMs: m.showElapsed >= 0 ? m.showElapsed : null,
    }));

  const bars = pacingBars(log);
  const summary = pacingSummary(bars);
  const legend = pacingLegend(bars);

  // Top-N pacing dips (v1.23). Default cap mirrors the on-screen modal so
  // a paste-compare between the JSON file and the modal lines up; an export
  // pipeline that wants deeper rows passes `topGapsN` explicitly.
  const topN =
    typeof opts.topGapsN === 'number' && Number.isFinite(opts.topGapsN)
      ? Math.max(0, Math.floor(opts.topGapsN))
      : TOP_GAPS_DEFAULT_N;
  const topGapRows = topLongestGaps(log, topN);
  const topGapsJson: ShowSummaryTopGapJson[] = topGapRows.map((row) => {
    const slot = row.sceneSlot;
    const sceneName =
      slot !== undefined && slot >= 0 && slot < slotNames.length
        ? slotNames[slot] ?? null
        : null;
    return {
      rank: row.rank,
      cueId: row.entryId,
      gapMs: row.gapMs,
      cueNumber: row.cueNumber ?? null,
      label: row.label,
      cueCategory: row.cueCategory ?? null,
      sceneSlot: slot !== undefined && slot >= 0 ? slot : null,
      sceneName,
      firedAt: new Date(row.firedAt).toISOString(),
      color: sectionColor(row.cueCategory ?? null),
      // v1.24 — markers that landed strictly inside this gap. Reshaped to the
      // JSON convention (ISO firedAt, null-when-no-clock showElapsedMs) so a
      // consumer parses the gap-internal markers the same way it parses the
      // standalone marker list.
      markers: row.markers.map((m) => ({
        id: m.id,
        label: m.label,
        note: m.note && m.note.length > 0 ? m.note : null,
        firedAt: new Date(m.firedAt).toISOString(),
        showElapsedMs: m.showElapsed >= 0 ? m.showElapsed : null,
      })),
    };
  });

  // Top-N marker labels (v1.25). Symmetric to the top-N pacing dips above —
  // operators reading a debrief care about the markers they reached for most
  // (it's the at-the-time annotation of "what mattered tonight"). Default cap
  // mirrors the printout's panel so the JSON export and the HTML printout
  // line up; an integration that wants the full histogram passes
  // `topMarkersN` explicitly.
  const topMarkersN =
    typeof opts.topMarkersN === 'number' && Number.isFinite(opts.topMarkersN)
      ? Math.max(0, Math.floor(opts.topMarkersN))
      : TOP_MARKERS_DEFAULT_N;
  const topMarkerRows = topMarkerLabels(log, topMarkersN);
  const topMarkersJson: ShowSummaryTopMarkerJson[] = topMarkerRows.map((row) => ({
    rank: row.rank,
    label: row.label,
    count: row.count,
    firstFiredAt: new Date(row.firstFiredAt).toISOString(),
    lastFiredAt: new Date(row.lastFiredAt).toISOString(),
    firstShowElapsedMs: row.firstShowElapsed >= 0 ? row.firstShowElapsed : null,
    lastShowElapsedMs: row.lastShowElapsed >= 0 ? row.lastShowElapsed : null,
    lastNote: row.lastNote && row.lastNote.length > 0 ? row.lastNote : null,
  }));

  // Top-N tightest cue clusters (v1.26). Symmetric to the v1.23 panel — same
  // row shape, ascending sort. Reshape to the same JSON face the long-gaps
  // panel uses so a consumer that already handles `topGaps` reads
  // `topShortestGaps` with no new code.
  const topShortestGapsCap =
    typeof opts.topShortestGapsN === 'number' && Number.isFinite(opts.topShortestGapsN)
      ? Math.max(0, Math.floor(opts.topShortestGapsN))
      : TOP_SHORTEST_GAPS_DEFAULT_N;
  const topShortestGapRows = topShortestGaps(log, topShortestGapsCap);
  const topShortestGapsJson: ShowSummaryTopGapJson[] = topShortestGapRows.map((row) => {
    const slot = row.sceneSlot;
    const sceneName =
      slot !== undefined && slot >= 0 && slot < slotNames.length
        ? slotNames[slot] ?? null
        : null;
    return {
      rank: row.rank,
      cueId: row.entryId,
      gapMs: row.gapMs,
      cueNumber: row.cueNumber ?? null,
      label: row.label,
      cueCategory: row.cueCategory ?? null,
      sceneSlot: slot !== undefined && slot >= 0 ? slot : null,
      sceneName,
      firedAt: new Date(row.firedAt).toISOString(),
      color: sectionColor(row.cueCategory ?? null),
      markers: row.markers.map((m) => ({
        id: m.id,
        label: m.label,
        note: m.note && m.note.length > 0 ? m.note : null,
        firedAt: new Date(m.firedAt).toISOString(),
        showElapsedMs: m.showElapsed >= 0 ? m.showElapsed : null,
      })),
    };
  });

  // Pacing distribution (v1.27) — observed-percentile decomposition of the
  // inter-cue gap distribution. Defaults to the operator-facing set; the
  // export option can override (or suppress with an empty array). The
  // returned object's `count` field still reports the gap pool size even
  // when `rows` is empty so a downstream consumer can distinguish "no gaps"
  // from "gaps exist but the caller asked for no percentiles".
  const pacingDistRequested = Array.isArray(opts.gapPercentiles)
    ? opts.gapPercentiles
    : GAP_PERCENTILES_DEFAULT;
  const pacingDist = gapPercentiles(log, pacingDistRequested);
  const pacingDistJson: ShowSummaryGapPercentilesJson = {
    count: pacingDist.count,
    rows: pacingDist.rows.map((r) => ({ p: r.p, gapMs: r.gapMs, count: r.count })),
    iqrMs: pacingDist.iqrMs,
    // v1.32 — variability triple (mean / std-dev / CV). Additive in the v1
    // schema. Always emitted (even when null) so downstream consumers don't
    // have to conditionally-guard the field; absence-of-key is reserved for
    // a future schema rev that drops the field entirely.
    stdDevMs: pacingDist.stdDevMs,
    coefficientOfVariation: pacingDist.coefficientOfVariation,
    meanGapMs: pacingDist.meanGapMs,
    // v1.38 — Median Absolute Deviation (ms). Additive in the v1 schema —
    // older consumers ignore the field cleanly, the schema-version
    // constant stays unchanged. Always emitted (even when null) so a
    // downstream consumer doesn't have to conditionally-guard the field.
    madMs: pacingDist.madMs,
  };

  // Cue-density histogram (v1.30) — fixed-width chronological buckets so a
  // downstream consumer can reconstruct the show's cue activity over time.
  // The helper already substitutes the default for non-positive / non-finite
  // bucketMs and reflects the effective width back via `bucketMs`, so we
  // don't need to defend the option here.
  const density = cueDensityBuckets(log, opts.densityBucketMs ?? CUE_DENSITY_DEFAULT_BUCKET_MS);
  // v1.31 — Run-length decomposition over the bucket series. Pure pass over
  // the histogram we just built. Always present in the JSON, even on a
  // cue-less log (where every field is zero / null), so a consumer doesn't
  // have to conditionally-guard the field. The reshape to JSON is a no-op
  // (no timestamp fields), so we can pass the in-process struct through
  // verbatim.
  const densityRuns = densityRunLengths(density);
  const cueDensityJson: ShowSummaryCueDensityJson = {
    bucketMs: density.bucketMs,
    count: density.count,
    totalCues: density.totalCues,
    buckets: density.buckets.map((b) => ({
      index: b.index,
      startFiredAt: new Date(b.startFiredAt).toISOString(),
      endFiredAt: new Date(b.endFiredAt).toISOString(),
      cuesFired: b.cuesFired,
      firstCueId: b.firstCueId,
      lastCueId: b.lastCueId,
      isPeak: b.isPeak,
    })),
    peakIndex: density.peakIndex,
    meanCuesPerBucket:
      density.meanCuesPerBucket === null
        ? null
        // Round mean to 4 decimals — float-arithmetic noise like 0.6666666666666666
        // doesn't help anyone reading the JSON, and 4 decimals is plenty of
        // resolution for a "cues per bucket" rate.
        : Number(density.meanCuesPerBucket.toFixed(4)),
    runLengths: {
      longestActiveRun: densityRuns.longestActiveRun,
      longestActiveRunStartIndex: densityRuns.longestActiveRunStartIndex,
      longestActiveRunCues: densityRuns.longestActiveRunCues,
      longestQuietRun: densityRuns.longestQuietRun,
      longestQuietRunStartIndex: densityRuns.longestQuietRunStartIndex,
    },
  };

  // Pacing trend (v1.41) — least-squares linear fit through the inter-cue
  // gap series. The helper already runs the same defensive pre-pass
  // `cueDensityBuckets` does (junk firedAt filter, ascending sort by firedAt)
  // so we just call it; the JSON face mirrors the helper's PacingTrend
  // struct verbatim — every field is already a JSON-safe primitive, no
  // reshaping needed. Always emitted (even on cue-less logs, where
  // `direction === 'insufficient'` and every numeric is null) so a consumer
  // doesn't have to conditionally-guard the field.
  const trend = pacingTrend(log);
  const pacingTrendJson: ShowSummaryPacingTrendJson = {
    count: trend.count,
    slopeMsPerCue: trend.slopeMsPerCue,
    interceptMs: trend.interceptMs,
    rSquared: trend.rSquared,
    direction: trend.direction,
  };

  // Pacing trend leaderboard (v1.43) — aggregate over the per-section
  // trends already present in `sectionsJson`. We invoke the helper against
  // the same `sectionRows` SectionStat[] array the per-section JSON rows
  // were derived from so the leaderboard's picks point at the same
  // section data the consumer is already reading from `sections[]`. Pure
  // — same input always returns the same struct.
  const leaderboard = pacingTrendLeaderboard(sectionRows);
  const pacingTrendLeaderboardJson: ShowSummaryPacingTrendLeaderboardJson = {
    eligibleSections: leaderboard.eligibleSections,
    mostAccelerating:
      leaderboard.mostAccelerating === null
        ? null
        : {
            sectionName: leaderboard.mostAccelerating.sectionName,
            direction: leaderboard.mostAccelerating.direction,
            slopeMsPerCue: leaderboard.mostAccelerating.slopeMsPerCue,
            rSquared: leaderboard.mostAccelerating.rSquared,
            count: leaderboard.mostAccelerating.count,
          },
    mostDecelerating:
      leaderboard.mostDecelerating === null
        ? null
        : {
            sectionName: leaderboard.mostDecelerating.sectionName,
            direction: leaderboard.mostDecelerating.direction,
            slopeMsPerCue: leaderboard.mostDecelerating.slopeMsPerCue,
            rSquared: leaderboard.mostDecelerating.rSquared,
            count: leaderboard.mostDecelerating.count,
          },
  };

  // Pacing halves comparison (v1.44) — splits the inter-cue gap series at
  // the midpoint (by gap index) and compares the median gap of each half.
  // Captures the same direction question as the v1.41 trend through a
  // step-not-slope lens; the two metrics genuinely disagree on shows with
  // non-linear pacing, which is the design point. Always emitted (even on
  // cue-less logs, where every numeric is null and direction='insufficient')
  // so a consumer doesn't have to conditionally-guard the field.
  const halves = pacingHalves(log);
  const pacingHalvesJson: ShowSummaryPacingHalvesJson = {
    count: halves.count,
    firstHalf: {
      count: halves.firstHalf.count,
      medianGapMs: halves.firstHalf.medianGapMs,
    },
    secondHalf: {
      count: halves.secondHalf.count,
      medianGapMs: halves.secondHalf.medianGapMs,
    },
    deltaMs: halves.deltaMs,
    direction: halves.direction,
  };

  // Pacing thirds comparison (v1.45) — splits the inter-cue gap series into
  // three equal slices (by gap index) and compares the median gap of each
  // third. Resolves three-act structures the v1.44 halves comparison can't
  // see (peak-middle / saggy-middle). Always emitted (even on cue-less logs,
  // where every numeric is null and direction='insufficient') so a consumer
  // doesn't have to conditionally-guard the field.
  const thirds = pacingThirds(log);
  const pacingThirdsJson: ShowSummaryPacingThirdsJson = {
    count: thirds.count,
    firstThird: {
      count: thirds.firstThird.count,
      medianGapMs: thirds.firstThird.medianGapMs,
    },
    middleThird: {
      count: thirds.middleThird.count,
      medianGapMs: thirds.middleThird.medianGapMs,
    },
    lastThird: {
      count: thirds.lastThird.count,
      medianGapMs: thirds.lastThird.medianGapMs,
    },
    middleDeltaMs: thirds.middleDeltaMs,
    lastDeltaMs: thirds.lastDeltaMs,
    deltaMs: thirds.deltaMs,
    direction: thirds.direction,
  };

  // Monotonic pacing streaks (v1.46) — longest strictly-increasing and
  // strictly-decreasing consecutive runs of inter-cue gaps. Always
  // emitted (even on cue-less logs, where every numeric is zero / null)
  // so a consumer doesn't have to conditionally-guard the field.
  const monotonic = pacingMonotonicStreaks(log);
  const pacingMonotonicStreaksJson: ShowSummaryPacingMonotonicStreaksJson = {
    count: monotonic.count,
    longestIncreasingGaps: monotonic.longestIncreasingGaps,
    longestIncreasingStartIndex: monotonic.longestIncreasingStartIndex,
    longestDecreasingGaps: monotonic.longestDecreasingGaps,
    longestDecreasingStartIndex: monotonic.longestDecreasingStartIndex,
  };

  // Pacing inflection points (v1.50) — count of strict local extrema in the
  // inter-cue gap series, plus the 0-based gap-indices of each peak / valley.
  // Captures the *count of direction changes* version of pacing direction —
  // a complementary read to the v1.46 monotonic streaks that surface only
  // the *longest* unbroken push in either direction. Always emitted (even
  // on cue-less logs, where every count is zero and both index lists are
  // empty) so a consumer doesn't have to conditionally-guard the field.
  // Index lists are copied (via slice) so a downstream JSON consumer
  // mutating the array can't reach back into the helper's working state.
  const inflections = pacingInflections(log);
  const pacingInflectionsJson: ShowSummaryPacingInflectionsJson = {
    count: inflections.count,
    peakCount: inflections.peakCount,
    valleyCount: inflections.valleyCount,
    inflectionCount: inflections.inflectionCount,
    peakIndices: inflections.peakIndices.slice(),
    valleyIndices: inflections.valleyIndices.slice(),
  };

  // Pacing oscillation index (v1.51) — normalized 0..1 rate of inflections
  // relative to the maximum possible for the gap count. Closes the length-
  // sensitivity gap of v1.50's raw inflectionCount: a 50-cue show with 8
  // inflections and a 10-cue show with 5 inflections look comparable on the
  // raw count, but the oscillation index lands at 0.33 vs 0.625 — visibly
  // distinct, the right read. Built off the v1.50 inflection struct above
  // so the two surfaces are bit-equivalent on the same log — the rate is
  // exactly inflections.inflectionCount / floor((count - 1) / 2), or null
  // when count < 3.
  const oscillation = pacingOscillationIndexFromInflections(inflections);
  const pacingOscillationJson: ShowSummaryPacingOscillationJson = {
    count: oscillation.count,
    inflectionCount: oscillation.inflectionCount,
    maxPossibleInflections: oscillation.maxPossibleInflections,
    rate: oscillation.rate,
    meanGapsBetweenInflections: oscillation.meanGapsBetweenInflections,
    direction: oscillation.direction,
  };

  // Pacing lag-1 autocorrelation (v1.53) — Pearson serial correlation of
  // the inter-cue gap series. Complementary to the v1.51 oscillation index:
  // oscillation counts direction changes, autocorrelation measures whether
  // the magnitude of one gap predicts the magnitude of the next. A clustered
  // show (long after long, short after short) lands at r > +0.30 even when
  // direction changes are rare; an alternating show (long after short and
  // vice-versa) lands at r < -0.30. The two metrics are orthogonal axes —
  // a show can be high oscillation + high clustering (rapid direction flips
  // but with predictable magnitude pattern), or low oscillation + low
  // autocorrelation (steady but unpredictable). Always present (even on
  // cue-less logs, where direction='insufficient' and r=null).
  const autocorr = pacingAutocorrelation(log);
  const pacingAutocorrelationJson: ShowSummaryPacingAutocorrelationJson = {
    count: autocorr.count,
    pairCount: autocorr.pairCount,
    r: autocorr.r,
    direction: autocorr.direction,
  };

  return {
    schema: SHOW_SUMMARY_JSON_SCHEMA,
    generatedAt,
    title,
    stats: statsJson,
    sections: sectionsJson,
    cues: cuesJson,
    markers: markersJson,
    pacing: {
      bars: bars.map((b) => ({
        id: b.id,
        cueNumber: b.cueNumber ?? null,
        label: b.label,
        cueCategory: b.cueCategory ?? null,
        gapMs: b.gapMs,
        isLongest: b.isLongest,
        color: sectionColor(b.cueCategory ?? null),
      })),
      summary,
      legend,
    },
    topGaps: topGapsJson,
    topMarkers: topMarkersJson,
    topShortestGaps: topShortestGapsJson,
    pacingDistribution: pacingDistJson,
    cueDensity: cueDensityJson,
    pacingTrend: pacingTrendJson,
    pacingTrendLeaderboard: pacingTrendLeaderboardJson,
    pacingHalves: pacingHalvesJson,
    pacingThirds: pacingThirdsJson,
    pacingMonotonicStreaks: pacingMonotonicStreaksJson,
    pacingInflections: pacingInflectionsJson,
    pacingOscillation: pacingOscillationJson,
    pacingAutocorrelation: pacingAutocorrelationJson,
  };
}

/**
 * Pretty-printed JSON serialization of {@link buildShowSummaryJson}. Two-
 * space indent so a human reading the file can scan it without piping
 * through `jq`. Trailing newline so the file behaves nicely with `cat`-style
 * concatenation, matching the CSV / markdown export conventions. Pure.
 *
 * Use this when you want a string ready to write to disk or post over the
 * wire. Use {@link buildShowSummaryJson} directly when you need the typed
 * object for in-process consumption.
 */
export function formatShowSummaryJson(
  log: ShowLog,
  slotNames: ReadonlyArray<string | null>,
  opts: ShowSummaryJsonOptions = {}
): string {
  return JSON.stringify(buildShowSummaryJson(log, slotNames, opts), null, 2) + '\n';
}

/**
 * Returns the canonical filename for the Show Summary JSON export, ISO-
 * stamped to match the show-log / sections CSV / markdown export convention.
 * Pure so smoke tests can pin the pattern down with a fixed date. Distinct
 * from {@link showSummaryMarkdownFilename} via the `.json` extension and the
 * shared `mixme-show-summary-` prefix is intentional — operators who dump
 * both formats from a single show want them to sort alongside each other in
 * a folder.
 *
 * @param now  the date the export was triggered. Defaults to the current
 *             wall clock — production callers don't need to pass anything.
 */
export function showSummaryJsonFilename(now: Date = new Date()): string {
  // Same `[:.] → -` rewrite as the markdown / CSV exports so the filenames
  // sort alongside each other in a folder when an operator dumps everything
  // from a single show. Only the extension and the trailing 19-char slice
  // change between formats.
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `mixme-show-summary-${stamp}.json`;
}

// ---------------------------------------------------------------------------
// v1.23 — Top-N longest gaps ("pacing dips")
// ---------------------------------------------------------------------------
//
// `computeShowStats` already surfaces *the* longest gap of the show, and the
// modal pulls that into a single amber pull-quote. But operators frequently
// want the *top few* longest gaps, not just the worst — a debrief like "the
// show had three gaps over a minute, all between songs in the second set"
// is a richer story than "the longest gap was 1:25". A top-N panel turns the
// pacing chart's tallest bars into a labeled list so the operator can see at
// a glance which cues closed the worst stretches without hovering each bar
// or scanning the timeline.
//
// Design choices:
//
//   - `n` is bounded — the operator-facing surface caps at 5 by convention,
//     but the helper takes any positive integer for flexibility (export
//     surfaces may want all of them, etc.). `n <= 0` returns []; non-integer
//     `n` is floored.
//   - Sorted by gap *descending* — the worst gap leads, matching how a
//     human reads "top N" lists. Ties on gap break by *first occurrence*,
//     so the earliest-firing of two equal-length gaps lands first. This
//     matches `computeShowStats.longestGapEndedAtId`'s tie-break exactly,
//     so the #1 row of a top-N list always equals the modal's pull-quote.
//   - Markers are filtered out, mirroring `computeShowStats` and
//     `pacingBars`. A marker dropped between two cue fires doesn't split
//     the gap; the inter-cue interval is what we measure.
//   - Each entry carries enough context to render directly: the cue id /
//     number / label / category / scene-slot snapshot at fire time, plus the
//     gap duration. This means the UI can render rows without re-walking the
//     log to resolve cue context — the same defensive shape `pacingBars`
//     already establishes.
//
// Pure — same log + same n always returns the same array. Smoke-tested in
// `_smoke.ts` for empty log, single fire, exactly N gaps, ties, and
// intervening markers.

/**
 * Lightweight marker reference for "what landed inside this inter-cue gap"
 * (v1.24). Carries only the fields a UI surface or export face needs to label
 * the marker — keeping the shape tight means the LongestGapRow stays cheap to
 * compute on every render and the JSON export's `markers` sub-array doesn't
 * bloat with duplicated cue context that already lives on the parent row.
 */
export interface GapMarker {
  /** Stable show-log entry id of the marker. Same id the show-log render uses. */
  id: string;
  /** Marker label captured at drop time. Always set so the UI always has a string. */
  label: string;
  /** Optional free-form note attached when the marker was dropped. */
  note?: string;
  /** Wall-clock ms when the marker was dropped. */
  firedAt: number;
  /** Show-clock elapsed at drop time, or -1 when no clock context existed. */
  showElapsed: number;
}

/**
 * One row in the top-N longest-gaps list. Mirrors the fields a UI / export
 * surface needs to render the entry without re-walking the log:
 *
 *   - `entryId`     stable show-log entry id (the cue that *closed* the gap)
 *   - `gapMs`       wall-clock ms gap leading into this cue from the prior cue
 *   - `cueNumber`   snapshot cue number at fire time (may be undefined)
 *   - `label`       snapshot cue label at fire time
 *   - `cueCategory` snapshot category, normalized (trimmed, undefined if blank)
 *   - `sceneSlot`   snapshot scene slot at fire time (may be undefined)
 *   - `firedAt`     wall-clock ms when the cue fired (closing the gap)
 *   - `prevFiredAt` wall-clock ms when the *previous* cue fired (opening the gap)
 *   - `rank`        1-based position in the top-N list (1 = worst gap)
 *   - `markers`     operator markers (kind='marker') whose firedAt falls
 *                   *strictly* between prevFiredAt and firedAt, sorted by
 *                   firedAt ascending. v1.24: this is the "what explains the
 *                   long gap" annotation operators reach for after seeing a
 *                   pacing dip — a 1:25 stretch with a "Set break" marker in
 *                   it tells a different story than a 1:25 stretch with no
 *                   markers at all. Empty array when no markers landed inside.
 */
export interface LongestGapRow {
  entryId: string;
  gapMs: number;
  cueNumber?: string;
  label: string;
  cueCategory?: string;
  sceneSlot?: number;
  firedAt: number;
  prevFiredAt: number;
  rank: number;
  markers: GapMarker[];
}

/**
 * Build the top-N longest inter-cue gaps for a show log. Pure — same input
 * always yields the same output.
 *
 * @param log  the show log to analyze
 * @param n    cap on the number of rows returned. Floored to an integer; values
 *             <= 0 return an empty array. Defaults to 5 (the operator-facing
 *             panel's convention; explicit so smoke tests can pin the default).
 *
 * Returns rows sorted by `gapMs` descending, with ties broken by *first
 * occurrence* (earliest-firing wins). The first row is always the show's
 * single longest gap — i.e., its `entryId` matches `computeShowStats(log).
 * longestGapEndedAtId`. Logs with fewer than two cue fires return [] (no gap
 * to measure).
 */
export function topLongestGaps(log: ShowLog, n: number = 5): LongestGapRow[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];
  const cap = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (cap === 0) return [];

  // Re-use cueTimeline for the gap-from-previous walk. It already filters
  // junk timestamps, sorts by firedAt, and skips markers, which is exactly
  // the contract we want here.
  const rows = cueTimeline(log);
  // Build the candidate list keyed by *original chronological order*. We need
  // first-occurrence tie-breaking on equal gaps, so we record the index of
  // each row in the timeline alongside its gap; sort by (-gap, index) and
  // take the first N.
  //
  // We also capture each candidate's *previous* cue firedAt (the timestamp
  // that opened the gap) so the v1.24 marker-in-gap annotation can be
  // computed without re-walking the timeline. Storing it here keeps the
  // marker-collection pass downstream a simple log scan.
  const candidates: Array<{
    idx: number;
    gapMs: number;
    entry: ShowLogEntry;
    prevFiredAt: number;
  }> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.gapMs === null) continue; // first cue — no inbound gap to score.
    // Predecessor exists by construction: gapMs is non-null only when i >= 1.
    // Defensive read defends against a hand-edited timeline shape regardless.
    const prev = rows[i - 1]?.entry;
    if (!prev) continue;
    candidates.push({ idx: i, gapMs: row.gapMs, entry: row.entry, prevFiredAt: prev.firedAt });
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    if (b.gapMs !== a.gapMs) return b.gapMs - a.gapMs;
    // Tie on gap → earlier-firing wins (smaller chronological index).
    return a.idx - b.idx;
  });

  const out: LongestGapRow[] = [];
  const limit = Math.min(cap, candidates.length);
  for (let i = 0; i < limit; i++) {
    const c = candidates[i];
    const e = c.entry;
    const rawCat = (e.cueCategory ?? '').trim();
    out.push({
      entryId: e.id,
      gapMs: c.gapMs,
      cueNumber: e.cueNumber,
      label: e.label,
      cueCategory: rawCat.length > 0 ? rawCat : undefined,
      sceneSlot: e.sceneSlot,
      firedAt: e.firedAt,
      prevFiredAt: c.prevFiredAt,
      rank: i + 1,
      markers: markersWithinInterval(log, c.prevFiredAt, e.firedAt),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// v1.24 — Marker-in-gap correlation.
// ---------------------------------------------------------------------------
//
// v1.23 surfaced the top-N longest inter-cue gaps as a panel of "the show's
// worst pacing dips". The natural follow-on question every operator asks
// looking at one of those rows is: "was that gap explained?" A 3-minute gap
// with a "Set break" marker dropped inside it is fine — that's the operator
// recording an expected stretch. A 3-minute gap with no markers is a tech
// issue, an unannounced delay, or a story-time moment from the band that
// nobody flagged. The two read very differently in a debrief.
//
// markersWithinInterval is the pure helper that turns "(start, end] wall-clock
// window" into "operator markers that landed inside that window, sorted by
// fire time". Used by topLongestGaps to populate each row's `markers` array;
// callable directly by future surfaces (e.g. an arbitrary-window marker
// scanner if we ever expose "show me the markers around cue 5").
//
// Boundary semantics: *strictly inside* — markers whose firedAt equals the
// start cue's firedAt or the end cue's firedAt are excluded. This matches
// the "between consecutive cues" framing operators have when they see a
// gap row. A marker that lands at the exact same instant as a cue fire is
// vanishingly unlikely in practice (Date.now() ms resolution + human input
// latency), but if it does happen we'd rather attribute it to the cue
// fire's moment than to the gap that surrounds it.
//
// Markers are sorted by firedAt ascending so the operator reads them in the
// order they were dropped on stage. Junk firedAt values (NaN, negative)
// are silently filtered, matching the rest of showStats.

/**
 * Return all marker entries (kind='marker') in the show log whose firedAt
 * is *strictly* between `startFiredAt` and `endFiredAt`. Sorted by firedAt
 * ascending. Returns [] when:
 *
 *   - the log is empty
 *   - the interval is degenerate (`endFiredAt <= startFiredAt`)
 *   - no markers landed inside
 *
 * Pure — same log + same interval always returns the same rows. Junk
 * firedAt values (NaN, non-finite, negative) are silently filtered, so a
 * hand-edited persisted blob with corrupt timestamps doesn't poison the
 * output. The returned `GapMarker` objects are fresh instances (we don't
 * leak ShowLogEntry references) so downstream callers can mutate them
 * (sort by another field, etc.) without aliasing the live log.
 */
export function markersWithinInterval(
  log: ShowLog,
  startFiredAt: number,
  endFiredAt: number
): GapMarker[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];
  if (!Number.isFinite(startFiredAt) || !Number.isFinite(endFiredAt)) return [];
  if (endFiredAt <= startFiredAt) return [];
  const out: GapMarker[] = [];
  for (const e of log.entries) {
    if (!e || e.kind !== 'marker') continue;
    if (typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    // Strict on both ends — see header comment for rationale.
    if (e.firedAt <= startFiredAt) continue;
    if (e.firedAt >= endFiredAt) continue;
    out.push({
      id: e.id,
      label: e.label,
      note: e.note && e.note.length > 0 ? e.note : undefined,
      firedAt: e.firedAt,
      showElapsed: e.showElapsed,
    });
  }
  out.sort((a, b) => a.firedAt - b.firedAt);
  return out;
}

/** Default cap for the operator-facing "Top pacing dips" panel. Exposed as a
 *  constant so the modal, the markdown / HTML / JSON export surfaces, and the
 *  smoke tests all agree on the same value — bumping it later only requires
 *  changing this one place. Five is the operator-friendly sweet spot: enough
 *  rows to spot a pattern of slow stretches without bloating the panel into
 *  "everything that wasn't the top".
 */
export const TOP_GAPS_DEFAULT_N = 5;

// ---------------------------------------------------------------------------
// v1.25 — Marker frequency aggregator ("Top markers used")
// ---------------------------------------------------------------------------
//
// v1.23 surfaced the show's worst pacing stretches; v1.24 annotated each one
// with the markers that landed inside it. This helper completes the marker
// arc with the symmetric question — *which marker labels did the operator
// reach for most often?* A debrief glance at the top markers tells two
// stories at once: (1) which moments mattered enough to flag (an "audience
// response" label dropped six times says the band knew what was working);
// and (2) which preset chips actually got used (a label that never appears
// hints at a preset to retire).
//
// Design choices that mirror v1.23's topLongestGaps so the two helpers feel
// like a matched pair:
//
//   - `n` is bounded — operator-facing surfaces cap at five by convention,
//     but the helper takes any positive integer for export flexibility.
//     `n <= 0` returns []; non-integer `n` is floored.
//   - Labels are trimmed before bucketing so a stray space doesn't fork
//     "Set break" and "Set break " into separate rows. Empty / blank labels
//     are silently filtered — markers without a meaningful label are
//     invisible to the frequency story regardless of how they got there.
//   - Sort order is by `count` descending, with ties broken by *first
//     occurrence* (the label whose earliest drop fired soonest wins). This
//     matches the v1.23 tie-break and reads naturally on the printout.
//   - Each row carries the snapshot context a UI needs to render directly:
//     count, first/last firedAt, first/last show-clock elapsed (or null if
//     no clock context), an optional `lastNote` (the most recent non-empty
//     note attached to this label — operators often revise their note text
//     during the show, and the latest version is the best summary).
//   - Junk entries (non-finite or negative firedAt) are silently filtered,
//     consistent with the rest of showStats.
//
// Pure — same log + same n always returns the same array. Smoke-tested in
// `_smoke.ts` for empty log, no markers, ties, blank labels, and JSON
// export shape.

/**
 * Default cap for the "Top markers used" panel. Five matches the v1.23 cap
 * so the two top-N panels render at the same height — operators reading a
 * debrief printout side-by-side (longest gaps on the left, most-used markers
 * on the right) get a balanced layout for free.
 */
export const TOP_MARKERS_DEFAULT_N = 5;

/**
 * One row in the top-N marker-frequency list. Mirrors {@link LongestGapRow}'s
 * field-naming where it makes sense (`rank`, `firedAt`-ish ISO strings on the
 * JSON face, etc.) so the two top-N panels share formatters and reviewers can
 * read either at a glance.
 *
 * `firstShowElapsed` / `lastShowElapsed` are *raw* (-1 means "no clock
 * context at drop time"); the JSON face reshapes them into nullable ms. We
 * keep the raw form here so the on-screen surface can decide how to render
 * "no clock" without re-walking the log.
 */
export interface MarkerFrequencyRow {
  /** Trimmed marker label — the bucketing key. Always non-empty. */
  label: string;
  /** Total marker drops with this label. >= 1 (we never emit an empty row). */
  count: number;
  /** Wall-clock ms of the earliest drop with this label. */
  firstFiredAt: number;
  /** Wall-clock ms of the most recent drop with this label. */
  lastFiredAt: number;
  /** Show-clock elapsed at the earliest drop, or -1 when no clock context. */
  firstShowElapsed: number;
  /** Show-clock elapsed at the most recent drop, or -1 when no clock context. */
  lastShowElapsed: number;
  /**
   * The most recent non-empty note attached to a drop with this label, or
   * undefined when no drop carried a note. Operators sometimes revise their
   * note as the show unfolds ("Set break — drum tech swap" → "Set break —
   * 2 min"); the latest revision is usually the best summary, so we surface
   * it instead of an arbitrary first-write.
   */
  lastNote?: string;
  /** 1-based rank — 1 is the most-used label. */
  rank: number;
}

/**
 * Build the top-N most-used marker labels for a show log. Pure — same input
 * always yields the same output.
 *
 * @param log  the show log to analyze
 * @param n    cap on the number of rows returned. Floored to an integer;
 *             values <= 0 return an empty array. Defaults to
 *             {@link TOP_MARKERS_DEFAULT_N} so on-screen and export surfaces
 *             stay in sync without each having to import the cap.
 *
 * Returns rows sorted by `count` descending, with ties broken by *first
 * occurrence* (the label whose earliest drop fired soonest wins). Logs with
 * no marker entries return [] (no labels to rank). Markers with blank labels
 * (after `trim()`) are filtered — they're invisible to the frequency story.
 */
export function topMarkerLabels(
  log: ShowLog,
  n: number = TOP_MARKERS_DEFAULT_N
): MarkerFrequencyRow[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];
  const cap = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (cap === 0) return [];

  // Bucket on trimmed label. We track the bucket's first-fire wall-clock so
  // tie-breaks on count can use it without a second pass over the log.
  type Bucket = {
    label: string;
    count: number;
    firstFiredAt: number;
    lastFiredAt: number;
    firstShowElapsed: number;
    lastShowElapsed: number;
    lastNote?: string;
    /** firedAt of the entry whose note is currently in `lastNote`. We keep
     *  this so a later non-empty note overrides only when it fired *strictly*
     *  later than the one we already captured — out-of-order persisted
     *  entries don't accidentally rewind the lastNote. */
    lastNoteFiredAt: number;
  };
  const buckets = new Map<string, Bucket>();

  for (const e of log.entries) {
    if (!e || e.kind !== 'marker') continue;
    if (typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    const trimmed = (e.label ?? '').trim();
    if (trimmed.length === 0) continue;
    const noteTrimmed = (e.note ?? '').trim();

    let bucket = buckets.get(trimmed);
    if (!bucket) {
      bucket = {
        label: trimmed,
        count: 0,
        firstFiredAt: e.firedAt,
        lastFiredAt: e.firedAt,
        firstShowElapsed: e.showElapsed,
        lastShowElapsed: e.showElapsed,
        lastNote: noteTrimmed.length > 0 ? noteTrimmed : undefined,
        lastNoteFiredAt: noteTrimmed.length > 0 ? e.firedAt : -Infinity,
      };
      buckets.set(trimmed, bucket);
      bucket.count = 1;
      continue;
    }
    bucket.count += 1;
    if (e.firedAt < bucket.firstFiredAt) {
      bucket.firstFiredAt = e.firedAt;
      bucket.firstShowElapsed = e.showElapsed;
    }
    if (e.firedAt > bucket.lastFiredAt) {
      bucket.lastFiredAt = e.firedAt;
      bucket.lastShowElapsed = e.showElapsed;
    }
    // Latest non-empty note wins. We require strictly-later firedAt so
    // out-of-order persistence doesn't rewind the captured note.
    if (noteTrimmed.length > 0 && e.firedAt > bucket.lastNoteFiredAt) {
      bucket.lastNote = noteTrimmed;
      bucket.lastNoteFiredAt = e.firedAt;
    }
  }

  if (buckets.size === 0) return [];

  const ordered = Array.from(buckets.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    // Tie on count → the label whose earliest drop fired soonest wins.
    return a.firstFiredAt - b.firstFiredAt;
  });

  const limit = Math.min(cap, ordered.length);
  const out: MarkerFrequencyRow[] = [];
  for (let i = 0; i < limit; i++) {
    const b = ordered[i];
    out.push({
      label: b.label,
      count: b.count,
      firstFiredAt: b.firstFiredAt,
      lastFiredAt: b.lastFiredAt,
      firstShowElapsed: b.firstShowElapsed,
      lastShowElapsed: b.lastShowElapsed,
      lastNote: b.lastNote,
      rank: i + 1,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// v1.26 — Top-N tightest cue clusters ("rapid stacks")
// ---------------------------------------------------------------------------
//
// v1.23 surfaced the show's worst pacing *dips* — long inter-cue gaps where
// the operator was waiting on stage time. This is the symmetric counterpart:
// the *tightest* inter-cue gaps, where the operator was firing cues in rapid
// succession. Two reasons to care, both pulled directly from operator
// debriefs:
//
//   1. "Where was I working hardest?" The tightest cue clusters are exactly
//      the moments where the operator was on a knife-edge — rapid scene
//      changes during a song bridge, choreography-driven mute group flips,
//      a fade-and-recall combo that has to land in two seconds. Knowing the
//      top-N tight stretches lets the operator review prep notes for those
//      moments specifically.
//   2. "Did I accidentally double-fire?" An accidental double-press of GO is
//      a real failure mode at FOH. A 0.3s gap between cue 7.5 and cue 7.6
//      that was supposed to be a 5s gap is *exactly* the symptom — and a
//      "top tightest gaps" panel is where the operator notices it the morning
//      after, when nobody at the show would have caught it live. The list
//      makes those near-zero outliers visually obvious in the debrief paste.
//
// Design decisions deliberately mirror v1.23 / v1.25 so reviewers reading
// either helper recognize the other:
//
//   - Same `LongestGapRow` row shape — every field that v1.23 carries
//     (rank, gapMs, cueNumber/label/category snapshots, sceneSlot, firedAt
//     / prevFiredAt, plus the v1.24 markers-in-gap annotation) reads the
//     same way for tight gaps. The shape is generic to "top-N gaps with
//     context", not specific to the longest-gaps angle.
//   - `n` is bounded the same way: floored to an integer, n <= 0 returns [],
//     non-finite n returns [].
//   - Sort is by gapMs *ascending* (tightest first), ties broken by *first
//     occurrence* — same tie-break rule as v1.23 / v1.25 so the
//     bookkeeping invariants line up across helpers.
//   - Markers, junk timestamps, and first-cue (no inbound gap) are filtered
//     identically.
//   - Default N is 5, matching v1.23 / v1.25's operator-friendly cap.
//
// Pure — same log + same n always returns the same array. Smoke-tested in
// `_smoke.ts` for empty log, single fire, exactly N gaps, ties, and non-cue
// entries.

/**
 * Default cap for the operator-facing "Top tight clusters" panel. Matches
 * v1.23 / v1.25 so a debrief printout that surfaces longest gaps, tightest
 * gaps, and most-used markers all renders at the same panel height — the
 * three top-N panels read as a balanced row of analytics.
 */
export const TOP_SHORTEST_GAPS_DEFAULT_N = 5;

/**
 * Build the top-N tightest inter-cue gaps for a show log. Pure — same input
 * always yields the same output. Symmetric counterpart to
 * {@link topLongestGaps}: the row shape and tie-break rule are identical;
 * only the sort direction is reversed.
 *
 * @param log  the show log to analyze
 * @param n    cap on the number of rows returned. Floored to an integer;
 *             values <= 0 return an empty array. Defaults to
 *             {@link TOP_SHORTEST_GAPS_DEFAULT_N} so on-screen and export
 *             surfaces stay in sync without each having to import the cap.
 *
 * Returns rows sorted by `gapMs` *ascending* (tightest first), with ties
 * broken by *first occurrence* (earliest-firing wins). Logs with fewer than
 * two cue fires return [] (no gap to measure). Markers and junk-timestamped
 * entries are filtered identically to {@link topLongestGaps}.
 *
 * The `markers` field on each row carries operator markers that landed
 * *strictly* inside the inter-cue interval — same annotation v1.24 supplies
 * to the longest-gaps panel. For tight clusters this is usually empty (a
 * sub-second gap rarely contains a marker drop), but the field stays present
 * for shape parity with topLongestGaps so callers can render the two panels
 * with shared formatters.
 */
export function topShortestGaps(
  log: ShowLog,
  n: number = TOP_SHORTEST_GAPS_DEFAULT_N
): LongestGapRow[] {
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return [];
  const cap = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (cap === 0) return [];

  // Same candidate-collection walk as topLongestGaps — cue-only timeline,
  // each row paired with its predecessor's firedAt. Re-using cueTimeline
  // keeps the two helpers behaviorally identical on filtering / sorting,
  // which matters for invariants like "the entry with the smallest gap in
  // topLongestGaps' tail equals the entry with the largest gap in
  // topShortestGaps' tail when both lists are uncapped".
  const rows = cueTimeline(log);
  const candidates: Array<{
    idx: number;
    gapMs: number;
    entry: ShowLogEntry;
    prevFiredAt: number;
  }> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.gapMs === null) continue; // first cue — no inbound gap to score.
    const prev = rows[i - 1]?.entry;
    if (!prev) continue;
    candidates.push({ idx: i, gapMs: row.gapMs, entry: row.entry, prevFiredAt: prev.firedAt });
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    // Reversed sort: smallest gap first. Tie-break by chronological index
    // (earliest-firing wins) so the rule lines up with v1.23 / v1.25.
    if (a.gapMs !== b.gapMs) return a.gapMs - b.gapMs;
    return a.idx - b.idx;
  });

  const out: LongestGapRow[] = [];
  const limit = Math.min(cap, candidates.length);
  for (let i = 0; i < limit; i++) {
    const c = candidates[i];
    const e = c.entry;
    const rawCat = (e.cueCategory ?? '').trim();
    out.push({
      entryId: e.id,
      gapMs: c.gapMs,
      cueNumber: e.cueNumber,
      label: e.label,
      cueCategory: rawCat.length > 0 ? rawCat : undefined,
      sceneSlot: e.sceneSlot,
      firedAt: e.firedAt,
      prevFiredAt: c.prevFiredAt,
      rank: i + 1,
      markers: markersWithinInterval(log, c.prevFiredAt, e.firedAt),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// v1.27 — Pacing distribution percentiles
// ---------------------------------------------------------------------------
//
// `computeShowStats` already gives the operator the *outliers* of a show's
// pacing — the longest gap, the average gap, and (with v1.23 / v1.26) the
// top few longest and tightest gaps. What it doesn't give is the *shape* of
// the distribution: how clustered the inter-cue intervals were around the
// average, and how tail-heavy the show ran. Two shows can have the same
// average gap and the same longest gap yet feel completely different to
// operate — a metronomic show where every gap sits within ±5s of the median
// reads as a tightly-rehearsed performance, while a show with the same
// headline numbers but a fat right tail of "mostly quick, but occasionally a
// 90-second wait" reads as a dragging set with bursts of activity.
//
// `gapPercentiles` resolves the show's inter-cue gap distribution into a
// small bundle of quantiles: p25, p50 (median), p75, p90, and p99. Reading
// p25 → p50 → p75 in a debrief tells the operator how concentrated the
// pacing was around the median; p90 and p99 surface the tail length without
// having to scan the full timeline. Together with the existing avg / longest
// / shortest stats, the operator gets a statistical fingerprint of the show
// in five numbers.
//
// Why standard nearest-rank? Because every percentile returned is *an
// actually observed gap from the show*, not a synthetic interpolated value.
// Operators reading "p90 was 1:25" should be able to find that gap somewhere
// in the timeline; an interpolated "p90=1:18" wouldn't correspond to any
// real moment in the run. The picker uses `index = ceil((p/100) * n) - 1`
// (clamped to [0, n-1]), which is the textbook nearest-rank convention. p100
// always returns the maximum observed gap; p0 always the minimum. p50 lands
// on the upper-middle for even-length series — close enough to
// `pacingSummary.medianGapMs` (which uses the lower-middle observed value)
// that the modal's pacing-chart reference line and the percentile panel
// stay visually aligned in normal-size shows; and operators don't squint at
// the median, they read the spread.
//
// Pure — same log + same percentile list always returns the same object.
// Smoke-tested for empty logs, single-cue logs, two-cue logs (all percentiles
// collapse to the single observed gap), and out-of-order persisted entries.

/**
 * The default percentile set surfaced by the v1.27 panel. Operators read
 * five numbers comfortably; the spread (25/50/75/90/99) covers the
 * distribution's shape (median, IQR endpoints) plus the tail (p90/p99).
 * Exposed as a constant so the modal, the markdown / HTML / JSON exports,
 * and the smoke tests all agree on the same set without each having to
 * re-declare it.
 */
export const GAP_PERCENTILES_DEFAULT: readonly number[] = [25, 50, 75, 90, 99];

/**
 * One row in the gap-percentile distribution. The percentile is a number
 * in [0, 100] (we don't constrain to integers so callers can ask for, e.g.,
 * p99.9 in archival pipelines), and `gapMs` is the observed gap at that
 * percentile, picked by nearest-rank with a lower-middle tie convention.
 *
 * `count` is the number of inter-cue gaps the percentile was computed over —
 * carried on each row (rather than as a top-level field) so a future export
 * surface can cite it inline ("p90 of 17 gaps was 1:25") without separately
 * looking up the gap count.
 */
export interface GapPercentileRow {
  /** Percentile in [0, 100]. e.g. 25, 50, 75, 90, 99. */
  p: number;
  /**
   * Observed gap at this percentile, ms. Picked by standard nearest-rank
   * (`index = ceil((p/100) * n) - 1`, clamped) so every value is an actual
   * observed gap rather than an interpolated synthetic one.
   */
  gapMs: number;
  /** Number of inter-cue gaps the percentile was computed over. >= 1. */
  count: number;
}

/**
 * Aggregate gap-distribution decomposition for a show log.
 *
 * `count` is the total number of inter-cue gaps the percentiles were computed
 * over (always equal to `cuesFired - 1` for a non-empty log; 0 for empty /
 * single-cue logs). `rows` is the percentile decomposition itself, in the
 * order requested. `iqrMs` is the inter-quartile range (p75 - p25), surfaced
 * as a single-number "concentration" indicator — small IQR means most gaps
 * sit close to the median, large IQR means the show was variable.
 *
 * All ms-typed fields are non-negative or null. The "no data yet" case is
 * represented uniformly: `count = 0`, `rows = []`, `iqrMs = null`.
 */
export interface GapPercentiles {
  /** Number of inter-cue gaps the percentiles were computed over. */
  count: number;
  /** Percentile decomposition, in the order the caller requested. */
  rows: GapPercentileRow[];
  /**
   * Inter-quartile range = p75 - p25 (ms). Null when fewer than two gaps
   * exist or the requested percentile set didn't include both p25 and p75
   * (degenerate cases — the panel typically asks for the default set, so
   * the IQR is virtually always present in practice).
   */
  iqrMs: number | null;
  /**
   * v1.32 — population standard deviation of the inter-cue gap pool (ms).
   * Null when no gaps exist (zero-gap log); zero when exactly one gap
   * exists (a single observation IS the mean by definition, deviation = 0).
   * The IQR (p75 − p25) above gives a percentile-based reading of pacing
   * spread, but the standard deviation is the *pure-statistics* answer to
   * "how variable was this show's pacing?" — sensitive to every observation
   * rather than just the percentile picks. Pairs naturally with
   * `meanGapMs` to form the coefficient of variation
   * (`coefficientOfVariation` field below).
   *
   * Population formula (divide by N, not N-1) is used because the gap pool
   * is the *entire* observed run of inter-cue gaps for this show — there's
   * no sampling-from-a-larger-population framing where Bessel's correction
   * would apply. We're not estimating a parameter of an unobserved
   * distribution; we're describing the show as it ran.
   */
  stdDevMs: number | null;
  /**
   * v1.32 — coefficient of variation = `stdDevMs / meanGapMs`, dimensionless.
   * Null when no gaps exist or the mean is zero (no normalization base).
   * Zero when exactly one gap exists (single-observation degenerate case).
   * Reads as a glanceable "pacing variability index":
   *   - 0.0 — every gap identical (impossible in practice, but the limit)
   *   - 0.2–0.4 — tightly-rehearsed show, gaps cluster near the mean
   *   - 0.5–1.0 — typical variability, mix of quick-stack and slow stretches
   *   - >1.0 — wildly variable pacing (a single long gap can pull this past 1)
   *
   * Why CV and not just the std-dev? Because std-dev is in ms — a 30-second
   * std-dev means very different things in a tight 8-second-paced show
   * versus a slow 60-second-paced one. CV is unitless, so an operator can
   * cross-compare two shows of different overall tempo without normalizing
   * by hand.
   */
  coefficientOfVariation: number | null;
  /**
   * v1.32 — arithmetic mean of the inter-cue gap pool (ms). Null when no
   * gaps exist. Equal to `pacingSummary.meanGapMs` for the same log; carried
   * here so the std-dev / CV row reads as a self-contained statistical
   * triple without forcing the consumer to round-trip through a second
   * helper. Same population definition as `stdDevMs` (sum over all observed
   * gaps divided by N).
   */
  meanGapMs: number | null;
  /**
   * v1.38 — population Median Absolute Deviation (ms) of the inter-cue gap
   * pool. Defined as `median(|gap_i − median(gaps)|)` — the typical
   * absolute distance any single gap sits from the show's median pace.
   * Null when no gaps exist; zero when exactly one gap exists (a single
   * observation IS its own median, deviation = 0).
   *
   * Why both MAD *and* stdDev/IQR per show? They answer different
   * questions about pacing dispersion, with different sensitivities:
   *
   *   - `stdDevMs` (v1.32) is the *least* robust — sensitive to every
   *     observation, so a single 90-second outlier in an otherwise-tight
   *     show pulls it noticeably up. That sensitivity is exactly what an
   *     operator wants when asking "did this show have any pacing
   *     dramas?", but it can read as "wildly variable" when really the
   *     answer is "tight middle, one weird gap".
   *   - `iqrMs` (v1.27) is the *moderately* robust dispersion measure —
   *     the spread of the middle 50% of gaps, immune to the top and
   *     bottom 25% tail. A single outlier can't shift it; two or three
   *     can.
   *   - `madMs` is the *most* robust — 50% breakdown point. You'd need
   *     half the gaps to be outliers before MAD shifted noticeably. The
   *     "what does a typical gap deviation look like?" answer that's
   *     immune to even fairly heavy outlier contamination.
   *
   * Reading the three together fingerprints the show's outlier shape:
   *   - small MAD + small IQR + small stdDev = uniformly tight pacing
   *   - small MAD + small IQR + fat stdDev = tight middle + one big outlier
   *   - small MAD + fat IQR + fat stdDev = a few outliers, tight core
   *   - fat MAD + fat IQR + fat stdDev = genuinely variable throughout
   *
   * Picker convention: literal lower-middle median (sorted-index
   * `floor((n-1)/2)`) of the absolute deviations — every returned value
   * is itself an actually-observed deviation, no interpolated synthetic.
   * Same convention as `pacingSummary.medianGapMs` and the v1.27 p50
   * picker so a reader cross-referencing surfaces never has to learn two
   * median definitions.
   *
   * Why population (no scaling)? We're describing the show as it ran, not
   * estimating a parameter of an unobserved distribution — same rationale
   * as `stdDevMs`'s population formula. The classical 1.4826 scale factor
   * (which makes MAD a consistent estimator of the population stdDev for
   * a normal distribution) is intentionally NOT applied here: cue gaps
   * aren't normally distributed (they have a heavy right tail), and the
   * raw MAD reads more naturally to an operator as "the typical absolute
   * deviation in ms" than as "an asymptotic stdDev estimate". A consumer
   * that wants the scaled value can multiply downstream.
   */
  madMs: number | null;
}

/**
 * Compute pacing-distribution percentiles for a show log. Pure — same log +
 * same percentile list always returns the same object. The percentile picker
 * is *standard nearest-rank* (`index = ceil((p/100) * n) - 1`, clamped to
 * `[0, n-1]`) — every value returned is an actually observed gap, never an
 * interpolated synthetic value. p100 always returns the maximum observed
 * gap; p0 always the minimum.
 *
 * @param log          the show log to analyze
 * @param percentiles  list of percentiles to compute, each in [0, 100].
 *                     Defaults to {@link GAP_PERCENTILES_DEFAULT}. Non-finite
 *                     entries, entries outside [0, 100], and duplicates are
 *                     filtered before the walk; the result preserves the
 *                     caller-supplied order of the surviving entries.
 *
 * Returns:
 *   - `count`: number of inter-cue gaps observed (`cuesFired - 1` for shows
 *     with >= 1 cue, capped at 0 for empty logs).
 *   - `rows`: percentile decomposition in caller-supplied order. Empty when
 *     no gaps exist or the percentile list filtered to nothing.
 *   - `iqrMs`: p75 - p25, or null when either end isn't in the requested set
 *     or there's fewer than 2 gaps to spread across.
 *
 * Markers are filtered out (only cue-cue gaps count, mirroring the rest of
 * showStats). Out-of-order persisted entries are sorted before the gap walk
 * so a hand-edited blob can't make the percentiles negative. Junk firedAt
 * values (NaN, negative) are silently dropped from the candidate pool.
 */
export function gapPercentiles(
  log: ShowLog,
  percentiles: readonly number[] = GAP_PERCENTILES_DEFAULT
): GapPercentiles {
  // Validate / dedupe / filter the percentile list once up front so the
  // candidate-collection walk doesn't re-check on each step. Preserves the
  // caller's order — a future exporter can request [50, 95, 99] and get
  // them back in that order. Non-finite, out-of-range, and duplicate entries
  // are silently dropped (rather than thrown) to mirror showStats's general
  // posture of defending against junk inputs.
  const requested: number[] = [];
  const seen: Set<number> = new Set();
  if (Array.isArray(percentiles)) {
    for (const p of percentiles) {
      if (typeof p !== 'number' || !Number.isFinite(p)) continue;
      if (p < 0 || p > 100) continue;
      if (seen.has(p)) continue;
      seen.add(p);
      requested.push(p);
    }
  }

  // Build the gap pool. Re-uses cueTimeline so the filtering / sorting /
  // junk-firedAt rules stay consistent with the rest of showStats — the
  // first cue carries gapMs=null and is skipped here just as it is for
  // pacingBars.
  const rows = cueTimeline(log);
  const gaps: number[] = [];
  for (const r of rows) {
    if (r.gapMs === null) continue;
    if (!Number.isFinite(r.gapMs) || r.gapMs < 0) continue;
    gaps.push(r.gapMs);
  }

  // Compute mean / std-dev / CV up front — they're independent of the
  // requested percentile list (they describe the gap *pool*, not the
  // percentile picks), so we want them populated even when the caller
  // passed an empty percentile set (a JSON archival pipeline that wants
  // only the variability triple should still get usable numbers).
  //
  // Threshold is `gaps.length >= 1` (not `>= 2`) because a single observed
  // gap IS a well-defined population: mean = the gap, stdDev = 0 (the only
  // observation equals the mean by definition), CV = 0. The IQR sub-line
  // above uses the >=2 threshold because the *spread between percentiles*
  // is undefined for a single observation, but mean / std-dev / CV are
  // well-defined as the degenerate "every observation = the mean" case.
  let meanGapMs: number | null = null;
  let stdDevMs: number | null = null;
  let coefficientOfVariation: number | null = null;
  let madMs: number | null = null;
  if (gaps.length >= 1) {
    let sum = 0;
    for (const g of gaps) sum += g;
    const mean = sum / gaps.length;
    meanGapMs = mean;
    // Population std-dev: divide by N, not N-1. The gap pool IS the entire
    // observed run for this show — there's no sampling-from-a-larger-pop
    // framing where Bessel's correction would apply. See `stdDevMs`'s
    // doc comment on the GapPercentiles interface for the longer rationale.
    let sqSum = 0;
    for (const g of gaps) {
      const d = g - mean;
      sqSum += d * d;
    }
    const variance = sqSum / gaps.length;
    // Math.sqrt of a non-negative finite is non-negative finite. The Max(0,…)
    // is belt-and-suspenders against a hypothetical NaN slipping past the
    // upstream guards (out-of-order persisted entries are sorted upstream so
    // gaps are already non-negative, but the defensive clamp costs nothing).
    stdDevMs = Math.max(0, Math.sqrt(variance));
    // CV is dimensionless. Guard the division: when the mean is zero
    // (every gap was zero — vanishingly unlikely in practice but possible
    // with a hand-edited log of identical timestamps), CV is undefined.
    // Returning null preserves the "null when not meaningful" convention
    // the rest of GapPercentiles already uses.
    if (mean > 0) {
      coefficientOfVariation = stdDevMs / mean;
    }

    // v1.38 — Median Absolute Deviation. Population MAD = median of the
    // absolute deviations from the gap-pool's own median. The most-robust
    // dispersion measure on the panel: 50% breakdown point (you'd need
    // half the gaps to be outliers before MAD shifted noticeably). Pairs
    // with stdDev (sensitive to every observation) and IQR (moderately
    // robust, middle-50% spread) to give the operator a three-tier
    // dispersion read.
    //
    // Threshold matches `stdDevMs` (`gaps.length >= 1`): a single observed
    // gap IS its own median, so the deviation list is `[0]` and the MAD
    // is 0 — the well-defined degenerate case where dispersion is
    // genuinely zero. The IQR uses the >=2 threshold instead because the
    // *spread between percentile picks* is undefined for a single
    // observation, but the median-of-absolute-deviations is well-defined.
    //
    // Picker convention: lower-middle median (sorted-index
    // `floor((n-1)/2)`), matching `pacingSummary.medianGapMs` and the
    // v1.27 p50 picker exactly so a reader cross-referencing surfaces
    // never has to learn two median definitions. Every returned value is
    // an actually-observed |deviation| from the gap pool — no
    // interpolation, no linear average between adjacent values.
    //
    // We compute the gap-pool median fresh here from a sort of `gaps`
    // (rather than reusing the percentile-table p50 pick) so the
    // computation works even when the caller passed an empty `percentiles`
    // list — MAD describes the gap pool itself, independent of which
    // percentiles were requested for the percentile-table rows.
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const gapMedian = sortedGaps[Math.floor((sortedGaps.length - 1) / 2)];
    const absDevs = new Array(gaps.length);
    for (let i = 0; i < gaps.length; i++) {
      // Math.abs is non-negative; the upstream gap filter already
      // dropped non-finite / negative values, so absDevs are always
      // finite non-negative.
      absDevs[i] = Math.abs(gaps[i] - gapMedian);
    }
    absDevs.sort((a, b) => a - b);
    madMs = absDevs[Math.floor((absDevs.length - 1) / 2)];
  }

  if (gaps.length === 0 || requested.length === 0) {
    return {
      count: gaps.length,
      rows: [],
      iqrMs: null,
      stdDevMs,
      coefficientOfVariation,
      meanGapMs,
      madMs,
    };
  }

  // Sort the gap pool ascending so percentile picks are O(1) lookups.
  // We sort a copy to avoid mutating any aliased upstream array (cueTimeline
  // returns fresh arrays today, but we don't want to depend on that).
  const sorted = [...gaps].sort((a, b) => a - b);

  // Standard nearest-rank: index (0-based) = ceil(p/100 * n) - 1, clamped
  // to [0, n-1]. p=0 special-cases to index 0 (the smallest gap); p=100
  // returns the maximum gap. Every returned value is a real observed gap.
  function pick(p: number): number {
    if (p <= 0) return sorted[0];
    if (p >= 100) return sorted[sorted.length - 1];
    const rawIdx = Math.ceil((p / 100) * sorted.length) - 1;
    const idx = Math.max(0, Math.min(sorted.length - 1, rawIdx));
    return sorted[idx];
  }

  const out: GapPercentileRow[] = requested.map((p) => ({
    p,
    gapMs: pick(p),
    count: gaps.length,
  }));

  // IQR is meaningful only when both p25 and p75 are present and there are
  // at least two gaps to spread across. Otherwise null.
  let iqrMs: number | null = null;
  if (gaps.length >= 2 && seen.has(25) && seen.has(75)) {
    iqrMs = Math.max(0, pick(75) - pick(25));
  }

  return {
    count: gaps.length,
    rows: out,
    iqrMs,
    stdDevMs,
    coefficientOfVariation,
    meanGapMs,
    madMs,
  };
}

/**
 * Format a coefficient of variation for compact display. Pure render helper.
 *
 * The CV is dimensionless (`stdDevMs / meanGapMs`); operators read it as a
 * "pacing variability index" — 0.32 means tightly-rehearsed, 1.10 means
 * wildly variable. We render it with two decimals (single-decimal would
 * collapse 0.27 / 0.32 / 0.34 into one display value, three decimals adds
 * noise an operator doesn't read), and pad with a leading zero so values
 * align in a vertical column.
 *
 * Null / non-finite / negative input renders as an em-dash so empty cells
 * stay visually quiet (matches `fmtGap`'s convention).
 *
 * Examples:
 *   null   → "—"
 *   0      → "0.00"
 *   0.324  → "0.32"
 *   1.105  → "1.11"
 */
export function fmtCv(cv: number | null | undefined): string {
  if (cv === null || cv === undefined) return '—';
  if (!Number.isFinite(cv) || cv < 0) return '—';
  return cv.toFixed(2);
}

// ---------------------------------------------------------------------------
// v1.30 — Cue density buckets (chronological pacing histogram)
// ---------------------------------------------------------------------------
//
// The v1.27 percentile decomposition tells the *shape* of a show's pacing —
// how concentrated gaps are around the median, how heavy the tail is. What
// it doesn't tell is the *evolution*: did the operator front-load most of
// the cues into the opener and coast through the rest, or pace evenly and
// stack into the encore? Two shows can have identical percentile fingerprints
// and feel completely different on stage.
//
// `cueDensityBuckets` resolves a show's cue fires into fixed-width time
// windows ("the first five minutes saw 18 cues, the next five saw 4, …"),
// surfacing the *chronological* density of cue activity. The peak bucket is
// the show's busiest stretch in absolute terms; reading the count series
// left-to-right tells the operator how the show's pacing energy evolved.
//
// Why fixed-width buckets and not variable ones (e.g. between-section
// boundaries)? Because the section breakdown already covers the variable-
// boundary cut. Fixed-width windows are the complementary cut: they let an
// operator answer "what was the cue rate per N-minute slice of stage time?"
// without needing categories at all. A show without sections still has a
// meaningful density-over-time story.
//
// Design choices (mirroring the rest of the v1.2x family for shape-parity):
//
//   - The bucket width is operator-supplied with a 5-minute default. Five
//     minutes is the operator-friendly sweet spot: short enough that a
//     90-minute show fits in ~18 bars (legible in a chart), long enough
//     that a brisk segment doesn't drown its bucket in noise. The default is
//     exposed as a constant ({@link CUE_DENSITY_DEFAULT_BUCKET_MS}) so the
//     export surfaces, the tests, and any future on-screen panel agree on the
//     same value without each having to redeclare it.
//   - Buckets start at the first cue fire (not at midnight, not at show-
//     clock zero) so a show that started 12 minutes after the operator hit
//     play doesn't have its leading buckets inflated with empty "pre-show"
//     time. The first fire defines bucket 1's start; bucket N spans
//     `[firstFire + (N-1)*bucketMs, firstFire + N*bucketMs)`.
//   - Empty intermediate buckets ARE included in the result. A bucket of
//     zero cues between two busy buckets is itself a story ("the show went
//     dead at minute 23"); skipping it would lose that signal. Trailing
//     empty buckets after the last fire are NOT included — the series
//     stops at the bucket containing the last fire.
//   - Peak detection uses *first occurrence* tie-break — when two buckets
//     share the maximum count, the earlier-firing bucket wins. Same rule
//     as v1.23 / v1.25 / v1.26 / v1.28's longestGap selection so all the
//     "top" picks across the analytics surfaces feel consistent.
//   - Markers are filtered (cue-density only, mirroring the rest of
//     showStats). Junk timestamps (NaN / negative firedAt) are silently
//     dropped from the candidate pool.
//
// Pure — same log + same bucketMs always returns the same object. Smoke-
// tested for empty logs, single-cue logs, marker-only logs, all-in-one-bucket
// logs, gap-with-empty-buckets-in-the-middle logs, exact-boundary cue fires,
// and ties on peak.

/**
 * Default bucket width for the v1.30 cue-density histogram, in ms. Five
 * minutes (300_000ms) is the operator-friendly sweet spot — short enough
 * that a 90-minute show resolves into ~18 buckets (legible in a chart),
 * long enough that a brisk segment isn't drowned in single-cue noise.
 * Exposed so the modal, the export surfaces, and the smoke tests agree on
 * the same value without each having to redeclare it.
 */
export const CUE_DENSITY_DEFAULT_BUCKET_MS = 5 * 60_000;

/**
 * One bucket in the cue-density histogram. Buckets span a fixed wall-clock
 * window starting at the first cue fire of the show; bucket N's window is
 * `[startFiredAt, endFiredAt)` (half-open, so a cue firing at exactly
 * `endFiredAt` lands in bucket N+1, not bucket N).
 *
 * `firstCueId` / `lastCueId` are null on empty buckets (in-show gaps where
 * no cue fired); for non-empty buckets they identify the chronological
 * extremes within the bucket so a UI can label the bar with "from cue X to
 * cue Y" without re-walking the log.
 */
export interface CueDensityBucket {
  /** 1-based bucket index, ascending in chronological order. */
  index: number;
  /** Wall-clock ms of the bucket window start (inclusive). */
  startFiredAt: number;
  /** Wall-clock ms of the bucket window end (exclusive). */
  endFiredAt: number;
  /** Cue fires that landed inside this bucket. >= 0. */
  cuesFired: number;
  /**
   * Show-log entry id of the earliest-firing cue inside the bucket; null
   * when `cuesFired === 0`. Used by UI surfaces to render a "first cue"
   * tooltip / link without re-walking the log.
   */
  firstCueId: string | null;
  /**
   * Show-log entry id of the latest-firing cue inside the bucket; null
   * when `cuesFired === 0`. Equals `firstCueId` for single-fire buckets.
   */
  lastCueId: string | null;
  /**
   * True for the single bucket with the highest `cuesFired` count. Ties
   * are broken by *first occurrence* — the earlier-firing bucket wins.
   * False for every other bucket (and for empty-show buckets, where no
   * peak exists).
   */
  isPeak: boolean;
}

/**
 * Aggregate cue-density decomposition for a show log. Mirrors the
 * "headline + rows" shape of {@link GapPercentiles} so a UI consumer can
 * render the two side-by-side without learning two struct shapes.
 *
 * `count` is the number of buckets in the result (always equal to
 * `buckets.length`); `totalCues` is the sum of `cuesFired` across all
 * buckets and equals the show's `cuesFired` headline stat. `peakIndex`
 * identifies the busiest bucket — null only when the show had no cue fires.
 * `meanCuesPerBucket` is `totalCues / count`, null on empty results.
 */
export interface CueDensity {
  /** Bucket width used to compute the histogram, ms. Always the effective
   *  width — if the caller passed garbage, this is the default that was
   *  substituted, so a downstream consumer can still annotate the chart. */
  bucketMs: number;
  /** Number of buckets in `buckets`. Equals `buckets.length`. */
  count: number;
  /** Total cue fires across all buckets. Equals `computeShowStats(log).cuesFired`. */
  totalCues: number;
  /** Bucket series in chronological order. Empty array for cue-less logs. */
  buckets: CueDensityBucket[];
  /** Index (0-based) of the peak bucket within `buckets`; null when no cues. */
  peakIndex: number | null;
  /** Mean cues per bucket; null when `count === 0`. */
  meanCuesPerBucket: number | null;
}

/**
 * Bucket the show's cue fires into fixed-width time windows starting from
 * the first cue fire. Pure — same log + same bucketMs always returns the
 * same object.
 *
 * @param log       the show log to analyze
 * @param bucketMs  bucket width in ms. Defaults to
 *                  {@link CUE_DENSITY_DEFAULT_BUCKET_MS} (5 minutes).
 *                  Non-positive / non-finite values silently fall back to
 *                  the default — the result's `bucketMs` reflects the
 *                  effective width that was used.
 *
 * Returns:
 *   - `bucketMs`: the effective bucket width (default-substituted on garbage).
 *   - `count`: number of buckets in the series. 0 for cue-less logs;
 *     otherwise spans first-fire bucket through last-fire bucket inclusive
 *     (so empty intermediate buckets are present in the series).
 *   - `totalCues`: sum of `cuesFired` across all buckets.
 *   - `buckets`: chronological series, including empty intermediate buckets
 *     (an empty bucket between two busy ones tells a story; we don't drop
 *     it). Trailing empty buckets after the last fire are NOT emitted.
 *   - `peakIndex`: 0-based index into `buckets` of the highest-count bucket.
 *     Ties broken by first occurrence (earlier-firing wins). Null when no
 *     cues fired.
 *   - `meanCuesPerBucket`: arithmetic mean of `cuesFired` over the bucket
 *     series. Null when `count === 0`.
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → count=0, totalCues=0, buckets=[], peakIndex=null,
 *     meanCuesPerBucket=null.
 *   - Marker-only log → same as empty log (markers don't count toward
 *     density, mirroring the rest of showStats).
 *   - Single cue fire → exactly one bucket with count=1, peakIndex=0,
 *     mean=1, firstCueId=lastCueId=that cue's id.
 *   - All cues within `bucketMs` of the first fire → exactly one bucket
 *     with count=cuesFired.
 *   - Two cues `2*bucketMs` apart → three buckets (busy / empty / busy);
 *     middle bucket has count=0, firstCueId=lastCueId=null.
 *   - A cue at exactly `firstFiredAt + N*bucketMs` lands in bucket N+1
 *     (half-open windows; the boundary belongs to the next bucket).
 *   - Out-of-order persisted entries are sorted before bucketing so a hand-
 *     edited blob can't produce buckets with non-monotone start times.
 *   - Junk firedAt (NaN / non-finite / negative) entries are silently
 *     filtered, mirroring `computeShowStats`.
 *   - `totalCues === computeShowStats(log).cuesFired` — bucketing partitions
 *     the cue pool, no entries are double-counted or dropped (bar junk).
 */
export function cueDensityBuckets(
  log: ShowLog,
  bucketMs: number = CUE_DENSITY_DEFAULT_BUCKET_MS
): CueDensity {
  // Default-substitute on garbage. We surface the effective width back to
  // the caller via the result's `bucketMs` so a downstream chart can label
  // its X-axis correctly even when the caller passed a junk override.
  const effectiveBucket =
    Number.isFinite(bucketMs) && bucketMs > 0 ? bucketMs : CUE_DENSITY_DEFAULT_BUCKET_MS;

  const empty: CueDensity = {
    bucketMs: effectiveBucket,
    count: 0,
    totalCues: 0,
    buckets: [],
    peakIndex: null,
    meanCuesPerBucket: null,
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) return empty;

  // Collect cue-only entries with junk timestamps filtered out, then sort by
  // firedAt ascending. Same defensive pre-pass `computeShowStats` runs — a
  // hand-edited persisted blob with out-of-order entries shouldn't be able
  // to corrupt the bucket walk.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || e.kind !== 'cue') continue;
    if (typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    cues.push(e);
  }
  if (cues.length === 0) return empty;
  cues.sort((a, b) => a.firedAt - b.firedAt);

  const firstFireAt = cues[0].firedAt;
  const lastFireAt = cues[cues.length - 1].firedAt;

  // Number of buckets to emit = floor((lastFire - firstFire) / bucketMs) + 1.
  // This includes the bucket containing the last fire and stops there — we
  // don't pad trailing empty buckets after the show's last fire.
  const span = lastFireAt - firstFireAt;
  const bucketCount = Math.floor(span / effectiveBucket) + 1;

  // Pre-allocate every bucket (including empty ones) so the series is dense
  // and a chart can render the zero-bars between busy stretches. A
  // pathologically tiny `bucketMs` against a wide span could blow up the
  // bucket count; we cap defensively to keep memory bounded.
  const HARD_BUCKET_CAP = 100_000;
  const safeCount = Math.min(bucketCount, HARD_BUCKET_CAP);

  const buckets: CueDensityBucket[] = new Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    buckets[i] = {
      index: i + 1,
      startFiredAt: firstFireAt + i * effectiveBucket,
      endFiredAt: firstFireAt + (i + 1) * effectiveBucket,
      cuesFired: 0,
      firstCueId: null,
      lastCueId: null,
      isPeak: false,
    };
  }

  // Bucket each cue. The half-open window means a cue at exactly the
  // boundary lands in the *next* bucket — this matches the standard
  // histogram convention and avoids the "where does the boundary belong?"
  // ambiguity. We clamp the bucket index defensively against the cap so an
  // out-of-band entry can't index past the array.
  let totalCues = 0;
  for (const e of cues) {
    const offset = e.firedAt - firstFireAt;
    let idx = Math.floor(offset / effectiveBucket);
    if (idx < 0) idx = 0;
    if (idx >= safeCount) idx = safeCount - 1;
    const b = buckets[idx];
    if (b.cuesFired === 0) {
      b.firstCueId = e.id;
    }
    b.lastCueId = e.id;
    b.cuesFired += 1;
    totalCues += 1;
  }

  // Peak pick — first occurrence wins on ties. Walk left-to-right and only
  // overwrite the running max on a strict-greater count, so the earliest
  // bucket with the max count is the one tagged.
  let peakIndex = 0;
  let peakCount = buckets[0].cuesFired;
  for (let i = 1; i < safeCount; i++) {
    if (buckets[i].cuesFired > peakCount) {
      peakCount = buckets[i].cuesFired;
      peakIndex = i;
    }
  }
  buckets[peakIndex].isPeak = true;

  return {
    bucketMs: effectiveBucket,
    count: safeCount,
    totalCues,
    buckets,
    peakIndex,
    meanCuesPerBucket: totalCues / safeCount,
  };
}

// ---------------------------------------------------------------------------
// v1.31 — Density run lengths (longest active / quiet stretch in the
// chronological bucket series).
//
// `cueDensityBuckets` returns the histogram; this helper walks it and pulls
// out two complementary streak metrics:
//
//   - longestActiveRun: the longest stretch of *consecutive non-empty*
//     buckets — the show's busiest sustained chunk. The single-bucket peak
//     answers "what's the busiest 5 minutes?", but a single peak bucket can
//     mislead: a punk set with 3 cues/bucket sustained across 8 buckets is
//     much hotter than a single 9-cue spike followed by silence. The active-
//     run surfaces the sustained stretch.
//
//   - longestQuietRun: the longest stretch of *consecutive empty* buckets
//     — the show's longest dead-air span as measured by the bucket grid.
//     Distinct from `longestGapMs` (which measures the longest *inter-cue*
//     gap in milliseconds): the quiet run is bucket-aligned and only counts
//     when there's at least one full empty bucket between busy ones, which
//     means a 3-second pause inside a single bucket doesn't show up here
//     (it'd be lost inside that bucket's window).
//
// Both metrics tie-break the same way the peak does: first occurrence wins.
// Walk left to right, only overwrite the running max on a strict-greater
// length, so the earliest-firing occurrence of the maximum length is the one
// reported.
//
// Returned indices are 0-based offsets into `density.buckets[]`, mirroring
// `density.peakIndex`'s convention. Both `longestActiveRunStartIndex` and
// `longestQuietRunStartIndex` are nulled when their respective run length is
// zero — i.e. there's nothing to point at.
//
// Pure — same input always yields the same output. Smoke-tested in
// `_smoke.ts`.
// ---------------------------------------------------------------------------

/**
 * Run-length decomposition of a {@link CueDensity} series. Captures both the
 * longest sustained-active and longest sustained-quiet stretch in the bucket
 * series, with start-index pointers for UI tooltips. See the block comment
 * above for the full semantics.
 *
 * On an empty series (cue-less log), every field is zero / null. On a series
 * with no empty buckets (a tightly-packed show), `longestQuietRun` is `0` and
 * its start index is null. On a series whose only buckets are empty (which
 * `cueDensityBuckets` never produces, but the helper defends against
 * hand-rolled inputs), `longestActiveRun` is `0` and its start index is null.
 *
 * `longestActiveRunCues` aggregates the cue fires across the active stretch
 * — useful for callouts like "12 cues in a row across 4 buckets". Always
 * `0` when `longestActiveRun === 0`.
 */
export interface DensityRunLengths {
  /** Length (in buckets) of the longest consecutive non-empty stretch. >= 0. */
  longestActiveRun: number;
  /**
   * 0-based index into `density.buckets[]` of the first bucket of the
   * longest active stretch. Null when `longestActiveRun === 0`.
   */
  longestActiveRunStartIndex: number | null;
  /**
   * Sum of `cuesFired` across the longest active stretch. Always `0` when
   * `longestActiveRun === 0`.
   */
  longestActiveRunCues: number;
  /** Length (in buckets) of the longest consecutive empty stretch. >= 0. */
  longestQuietRun: number;
  /**
   * 0-based index into `density.buckets[]` of the first bucket of the
   * longest quiet stretch. Null when `longestQuietRun === 0`.
   */
  longestQuietRunStartIndex: number | null;
}

/**
 * Compute longest active / quiet bucket runs over a {@link CueDensity}
 * histogram. Pure single-pass walk in O(buckets.length) time and constant
 * space (we maintain only the running and best run for each polarity).
 *
 * @param density  the bucket histogram to summarize. Typically the return
 *                 value of {@link cueDensityBuckets}, but the helper accepts
 *                 any object satisfying the {@link CueDensity} shape so a
 *                 caller can run it on a sliced / filtered series.
 *
 * Returns: a {@link DensityRunLengths} struct. See its docs for field
 * semantics.
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty series (count=0) → every field zero / null.
 *   - All-empty series (no helper produces this, but defended) →
 *     longestActiveRun=0, start=null, cues=0; longestQuietRun=count.
 *   - Tightly-packed series (all buckets non-empty) →
 *     longestActiveRun=count, start=0; longestQuietRun=0, start=null.
 *   - Mixed series → the *first* longest stretch of each polarity wins on
 *     ties, mirroring `cueDensityBuckets`' peak tie-break rule.
 *   - longestActiveRunCues equals the sum of cuesFired across the buckets
 *     in the active run; never includes cues from outside the run.
 *   - longestActiveRun + longestQuietRun ≤ count (they're disjoint stretches
 *     by construction; equality only when count ≤ 2).
 */
export function densityRunLengths(density: CueDensity): DensityRunLengths {
  // Empty series → nothing to walk. Returning constants here keeps the main
  // loop free of zero-bucket edge cases.
  if (!density || !Array.isArray(density.buckets) || density.buckets.length === 0) {
    return {
      longestActiveRun: 0,
      longestActiveRunStartIndex: null,
      longestActiveRunCues: 0,
      longestQuietRun: 0,
      longestQuietRunStartIndex: null,
    };
  }

  // Track the running streak for each polarity (active = cuesFired > 0,
  // quiet = cuesFired === 0). On polarity flip, the run ends — compare it
  // against the running best and reset. We finalize after the loop too, in
  // case the longest run extends to the last bucket.
  let activeBest = 0;
  let activeBestStart: number | null = null;
  let activeBestCues = 0;
  let quietBest = 0;
  let quietBestStart: number | null = null;

  let activeRun = 0;
  let activeRunStart = -1;
  let activeRunCues = 0;
  let quietRun = 0;
  let quietRunStart = -1;

  const buckets = density.buckets;
  for (let i = 0; i < buckets.length; i++) {
    const isActive = buckets[i].cuesFired > 0;
    if (isActive) {
      // Close any open quiet run.
      if (quietRun > quietBest) {
        quietBest = quietRun;
        quietBestStart = quietRunStart;
      }
      quietRun = 0;
      quietRunStart = -1;
      // Extend or open the active run.
      if (activeRun === 0) activeRunStart = i;
      activeRun += 1;
      activeRunCues += buckets[i].cuesFired;
    } else {
      // Close any open active run.
      if (activeRun > activeBest) {
        activeBest = activeRun;
        activeBestStart = activeRunStart;
        activeBestCues = activeRunCues;
      }
      activeRun = 0;
      activeRunStart = -1;
      activeRunCues = 0;
      // Extend or open the quiet run.
      if (quietRun === 0) quietRunStart = i;
      quietRun += 1;
    }
  }
  // Final flush — the last bucket might be the tail of the longest run of
  // either polarity, in which case the in-loop close hasn't run yet.
  if (activeRun > activeBest) {
    activeBest = activeRun;
    activeBestStart = activeRunStart;
    activeBestCues = activeRunCues;
  }
  if (quietRun > quietBest) {
    quietBest = quietRun;
    quietBestStart = quietRunStart;
  }

  return {
    longestActiveRun: activeBest,
    longestActiveRunStartIndex: activeBest === 0 ? null : activeBestStart,
    longestActiveRunCues: activeBest === 0 ? 0 : activeBestCues,
    longestQuietRun: quietBest,
    longestQuietRunStartIndex: quietBest === 0 ? null : quietBestStart,
  };
}

// ---------------------------------------------------------------------------
// v1.41 — Pacing trend (linear regression of inter-cue gap over cue index).
//
// The dispersion family (v1.27 IQR, v1.32 stdDev/CV, v1.38 MAD, plus their
// per-section analogs) tells the operator *how spread out* the gaps were.
// The density family (v1.30 buckets, v1.31 run lengths) tells them *where*
// the busy and quiet stretches lived chronologically. What's still missing
// is the simplest pacing question of all: "did the show speed up or slow
// down as it went on?"
//
// `pacingTrend` answers that with a least-squares line fit through the
// inter-cue gap series:
//   x = the gap's chronological index (0, 1, 2, …, n-2 for n cues)
//   y = the gap's duration in ms
// Slope `b` (ms / cue advance) is the headline number — a positive slope
// says gaps are growing as the show advances (decelerating), a negative
// slope says they're shrinking (accelerating). The intercept `a` (ms at
// gap-index 0) is reported alongside so a downstream UI can draw the
// fit-line through the gap-vs-time scatter without having to redo the
// algebra. r² (coefficient of determination, in [0, 1]) tells the operator
// how *trustworthy* the linear pattern is: a punk set with two gentle
// ramps and a dramatic stack-up in the middle has a nominal slope but
// terrible r²; an orderly evening set whose pacing genuinely slows from
// downbeat to encore reads as a strong slope and high r².
//
// The `direction` classifier collapses (slope, r², count) into a single
// operator-readable bucket:
//   - 'insufficient'  → fewer than the minimum number of gaps for any fit.
//                       The threshold is 3 gaps (4 cue fires): two gaps
//                       always fit a line perfectly with r² = 1, which is
//                       a meaningless "trend" — we'd be reporting the
//                       single line that connects two points. Three gaps
//                       is the smallest sample where r² genuinely measures
//                       fit quality.
//   - 'steady'        → the slope's magnitude is below
//                       PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE (default
//                       250 ms / cue), OR r² is below
//                       PACING_TREND_RSQ_THRESHOLD (default 0.20, which
//                       eliminates noise-fits where the line is just one of
//                       many that would pass through the cloud). The two
//                       gates compose: a tiny slope OR a junk r² collapses
//                       to 'steady'.
//   - 'accelerating'  → meets both gates AND slope < 0. Gaps are shrinking
//                       as the show advances; the operator (or the room)
//                       is picking up the pace.
//   - 'decelerating'  → meets both gates AND slope > 0. Gaps are growing;
//                       the show is winding down or losing momentum.
//
// Why slope per *cue index*, not per ms of wall-clock? Because operators
// reason about pacing in cue-count terms ("by cue 12 we were dragging"),
// not in wall-clock terms ("by minute 23 we were dragging"). The cue-
// index x-axis also makes the slope dimensionally trivial — ms per cue —
// which reads naturally on a cue-list-anchored UI.
//
// All math is pure: same log → same trend object. No Date.now() reads.
// Defends against junk firedAt the same way the rest of showStats does.
// ---------------------------------------------------------------------------

/**
 * Default tolerance (ms per cue advance) below which a non-zero slope
 * collapses to 'steady'. 250 ms = a quarter-second of drift per cue, which
 * sits in the noise floor of operator-perceived pacing change for a
 * typical 5-30s gap show. Smaller than that and the badge would flip
 * 'accelerating'/'decelerating' on every show with a slightly skewed
 * cue distribution. Exposed as a constant so a future preference can
 * tighten or loosen the gate without forking the helper.
 */
export const PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE = 250;

/**
 * Minimum r² for a non-zero slope to escape the 'steady' bucket. 0.20
 * keeps the classifier honest on noisy fixtures: a slope that explains
 * less than 20% of the variance is more likely measuring randomness than
 * a real trend. Operator-friendly threshold — strict enough that 'steady'
 * means "no signal", relaxed enough that a real-world show with some
 * stack-ups still reads as 'decelerating' if the dominant pattern is
 * gap growth.
 */
export const PACING_TREND_RSQ_THRESHOLD = 0.20;

/**
 * Minimum number of inter-cue gaps required to compute a meaningful trend.
 * Three gaps (four cue fires) is the smallest sample where r² genuinely
 * measures fit quality — two gaps trivially fit a perfect line, which is
 * a useless "trend" report. Below this threshold, `pacingTrend` returns
 * `direction: 'insufficient'` and null for every numeric field.
 */
export const PACING_TREND_MIN_GAPS = 3;

/**
 * Operator-readable classifier collapsing (slope, r², count) into one bucket.
 * See the block comment above for the gate semantics. UI consumers map this
 * directly onto a badge label / icon — there's no second decoding step.
 */
export type PacingTrendDirection =
  | 'insufficient'   // fewer than PACING_TREND_MIN_GAPS gaps; no fit attempted
  | 'steady'         // slope below tolerance OR r² below threshold
  | 'accelerating'   // gates passed, slope negative (gaps shrinking)
  | 'decelerating';  // gates passed, slope positive (gaps growing)

/**
 * Output of {@link pacingTrend}. All ms-typed numeric fields are non-negative
 * by direction (slope is signed). Null fields signal "no trend computable" —
 * the count was below {@link PACING_TREND_MIN_GAPS}, which collapses every
 * numeric field at once. The shape stays consistent (no missing properties)
 * so downstream consumers can cell-render the object without existence
 * checks; the `direction === 'insufficient'` branch tells them when to
 * show "—" instead of a number.
 */
export interface PacingTrend {
  /** Number of inter-cue gaps fed into the regression. >= 0. Equals
   *  `cuesFired - 1` for shows with >= 1 cue, capped at 0 for empty logs. */
  count: number;
  /**
   * Least-squares slope, in ms per cue-index advance. Positive → gaps
   * grow as the show advances (decelerating); negative → gaps shrink
   * (accelerating). Null when `count < PACING_TREND_MIN_GAPS` or when
   * every gap-index x-value is identical (degenerate; can't happen with
   * a non-empty gap series since x is `0, 1, 2, …` but defended).
   */
  slopeMsPerCue: number | null;
  /**
   * Y-intercept of the fit line, in ms. The model is `gap = slope*idx +
   * intercept`. A downstream chart rendering "predicted gap at gap-index N"
   * just plugs N in; no second helper needed. Null follows `slopeMsPerCue`.
   */
  interceptMs: number | null;
  /**
   * Coefficient of determination (r²) in `[0, 1]`. Measures how much of
   * the gap-series variance the linear fit explains. 1 = perfect line;
   * 0 = the line explains nothing (gaps look like noise around the mean).
   * Null when slope is null (insufficient data); also null in the
   * degenerate all-gaps-identical case where the mean *is* the data and
   * the variance to be explained is zero (we don't divide by zero, we
   * report the no-signal case as null).
   */
  rSquared: number | null;
  /**
   * One-bucket classifier — see {@link PacingTrendDirection}. The UI
   * picks a badge color / icon off this. 'steady' covers both "no
   * meaningful slope" and "junk r² fit"; 'insufficient' covers "we
   * didn't have enough cues to ask the question".
   */
  direction: PacingTrendDirection;
}

/**
 * Compute the pacing trend for a show log. Pure — same log always returns
 * the same object. The model is a simple least-squares line through the
 * inter-cue gap series; see the block comment above for the design
 * choices and threshold rationale.
 *
 * @param log        the show log to analyze
 * @param tolerance  optional override for the steady-band tolerance, in
 *                   ms / cue. Defaults to
 *                   {@link PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE}.
 *                   Non-positive / non-finite values fall back to the
 *                   default — same defensive posture as the rest of
 *                   showStats. The override is exposed for tests; UI
 *                   surfaces should leave it alone so all consumers agree
 *                   on the same gate.
 * @param rsqThreshold optional override for the r² gate, in `[0, 1]`.
 *                   Defaults to {@link PACING_TREND_RSQ_THRESHOLD}.
 *                   Non-finite / out-of-range values fall back to the
 *                   default. Same exposed-for-tests rationale as
 *                   `tolerance`.
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → count=0, every numeric null, direction='insufficient'.
 *   - Marker-only log → same as empty (markers don't contribute to gaps).
 *   - 1, 2, or 3 cue fires (gaps < 3) → direction='insufficient'.
 *   - 4 cues with monotone-growing gaps → slope > 0, r² = 1, direction
 *     classifier passes both gates → 'decelerating'.
 *   - 4 cues with monotone-shrinking gaps → slope < 0, r² = 1, direction
 *     'accelerating'.
 *   - 4 cues with identical gaps → slope = 0, r² is undefined-by-zero-
 *     variance and reported as null, direction='steady'.
 *   - 4+ cues with a tiny but non-zero slope (within tolerance) →
 *     direction='steady' regardless of r².
 *   - 4+ cues with a strong slope but garbage r² (slope passes tolerance,
 *     r² below threshold) → direction='steady'.
 *   - Out-of-order persisted entries are sorted by firedAt before the
 *     gap walk so a hand-edited blob can't produce negative gaps.
 *   - Junk firedAt (NaN / non-finite / negative) entries are filtered.
 */
export function pacingTrend(
  log: ShowLog,
  tolerance: number = PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE,
  rsqThreshold: number = PACING_TREND_RSQ_THRESHOLD
): PacingTrend {
  // Default-substitute on garbage. Same defensive posture as
  // `cueDensityBuckets`'s bucketMs override.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE;
  const effectiveRsq =
    Number.isFinite(rsqThreshold) && rsqThreshold >= 0 && rsqThreshold <= 1
      ? rsqThreshold
      : PACING_TREND_RSQ_THRESHOLD;

  const empty: PacingTrend = {
    count: 0,
    slopeMsPerCue: null,
    interceptMs: null,
    rSquared: null,
    direction: 'insufficient',
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  // Collect cue-only entries with junk timestamps filtered out, then sort by
  // firedAt ascending — same defensive pre-pass `computeShowStats` and
  // `cueDensityBuckets` run.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) {
    // Zero or one cue → no gaps. Count exposed as 0 so downstream tooltips
    // can render "0 gaps" rather than "—".
    return { ...empty, count: 0 };
  }
  cues.sort((a, b) => a.firedAt - b.firedAt);

  // Build the inter-cue gap series. `Math.max(0, ...)` clamps any residual
  // negatives even though sorting above prevents them in practice
  // (belt-and-suspenders against an identical-firedAt pair sneaking through).
  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  // Delegate the regression math to the shared helper so the per-section
  // version (v1.42 — see {@link pacingTrendFromGaps} below) and the global
  // version produce identical numbers on identical gap pools.
  return pacingTrendFromGaps(gaps, effectiveTolerance, effectiveRsq);
}

/**
 * Pure regression core for {@link pacingTrend}. Takes a gap series directly
 * (not a log) so callers operating on a *subset* of a log — e.g.
 * {@link sectionStats}, which feeds intra-section gaps into the same
 * regression — get bit-identical numbers as the global trend without
 * re-deriving the math.
 *
 * Same gate semantics as {@link pacingTrend}: if the gap series is shorter
 * than {@link PACING_TREND_MIN_GAPS}, the function returns a
 * `direction: 'insufficient'` row with every numeric null. Above the
 * threshold, the function fits a least-squares line through the (idx, gap)
 * series, classifies the result against the tolerance and r² gates, and
 * returns the full {@link PacingTrend} struct.
 *
 * Caller responsibility — this helper does NOT validate the input. It
 * assumes:
 *   - `gaps` is finite-valued and non-negative (per-gap clamping happens
 *     in the upstream gap-builder).
 *   - `tolerance` and `rsqThreshold` have already been default-substituted
 *     against junk (the {@link pacingTrend} wrapper does this; per-section
 *     callers should rely on the defaults).
 *
 * Pure — same gaps + same gates always produce the same struct.
 *
 * @param gaps          intra-segment inter-cue gap series (ms, non-negative)
 * @param tolerance     steady-band tolerance, ms / cue (already validated)
 * @param rsqThreshold  r² gate, in [0, 1] (already validated)
 */
export function pacingTrendFromGaps(
  gaps: number[],
  tolerance: number = PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE,
  rsqThreshold: number = PACING_TREND_RSQ_THRESHOLD
): PacingTrend {
  // Default-substitute on garbage at this seam too — per-section callers
  // pass the defaults positionally, so they get the same `> 0` /
  // `[0, 1]` validation the global wrapper does. Cheap belt-and-suspenders.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_TREND_STEADY_TOLERANCE_MS_PER_CUE;
  const effectiveRsq =
    Number.isFinite(rsqThreshold) && rsqThreshold >= 0 && rsqThreshold <= 1
      ? rsqThreshold
      : PACING_TREND_RSQ_THRESHOLD;

  const empty: PacingTrend = {
    count: 0,
    slopeMsPerCue: null,
    interceptMs: null,
    rSquared: null,
    direction: 'insufficient',
  };

  if (!Array.isArray(gaps) || gaps.length === 0) {
    return empty;
  }

  const n = gaps.length;
  if (n < PACING_TREND_MIN_GAPS) {
    return { ...empty, count: n };
  }

  // Least-squares regression over (x, y) = (gap-index, gap-ms).
  // x ranges 0..n-1, so the x sums are closed-form integers; computing
  // them directly is cheaper and exact compared to looping arithmetic.
  //   Σx       = n*(n-1)/2
  //   Σx²      = (n-1)*n*(2n-1)/6
  //   meanX    = (n-1)/2
  // We still loop once for Σy and Σxy since y depends on the data.
  let sumY = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i++) {
    sumY += gaps[i];
    sumXY += i * gaps[i];
  }
  const meanX = (n - 1) / 2;
  const meanY = sumY / n;
  const sumX2 = (n - 1) * n * (2 * n - 1) / 6;
  // Numerator of slope: Σ(x_i - meanX)*(y_i - meanY) = Σx_i*y_i - n*meanX*meanY
  const numer = sumXY - n * meanX * meanY;
  // Denominator (variance of x, scaled by n): Σ(x_i - meanX)² = Σx² - n*meanX²
  const denomX = sumX2 - n * meanX * meanX;

  // denomX is the sum of squared deviations of x. With x = 0..n-1 and
  // n >= PACING_TREND_MIN_GAPS (>= 3), denomX is strictly positive — but
  // we defend against the unreachable degenerate case anyway so the
  // helper's contract holds for arbitrary inputs (e.g. a future caller
  // passing a synthetic gap series via a sliced log).
  if (!Number.isFinite(denomX) || denomX <= 0) {
    return { ...empty, count: n };
  }

  const slope = numer / denomX;
  const intercept = meanY - slope * meanX;

  // r² = 1 - SSres / SStot, where SStot = Σ(y_i - meanY)² and
  // SSres = Σ(y_i - (slope*x_i + intercept))². If SStot is zero (every
  // gap identical), the linear model perfectly explains a zero-variance
  // signal but r² is genuinely undefined (0/0). We report it as null
  // rather than 0 or 1 because either choice would lie about the fit.
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const yi = gaps[i];
    const dy = yi - meanY;
    ssTot += dy * dy;
    const yhat = slope * i + intercept;
    const dr = yi - yhat;
    ssRes += dr * dr;
  }

  let rSquared: number | null;
  if (!Number.isFinite(ssTot) || ssTot <= 0) {
    rSquared = null;
  } else {
    // Clamp r² into [0, 1] — floating-point round-off can push it a hair
    // negative or over 1 in pathological fixtures, which would confuse a
    // downstream chart.
    const raw = 1 - ssRes / ssTot;
    rSquared = raw < 0 ? 0 : raw > 1 ? 1 : raw;
  }

  // Classifier — see the block comment for gate rationale. 'steady' is
  // the catch-all when *either* gate fails. 'accelerating' / 'decelerating'
  // require both gates passed AND a non-zero slope.
  let direction: PacingTrendDirection;
  const slopeMag = Math.abs(slope);
  if (
    slopeMag < effectiveTolerance ||
    rSquared === null ||
    rSquared < effectiveRsq
  ) {
    direction = 'steady';
  } else if (slope > 0) {
    direction = 'decelerating';
  } else if (slope < 0) {
    direction = 'accelerating';
  } else {
    // Slope exactly zero but somehow passed the tolerance gate (only
    // possible with effectiveTolerance <= 0, which the default-substitute
    // above prevents). Defensive bucket — collapse to 'steady'.
    direction = 'steady';
  }

  return {
    count: n,
    slopeMsPerCue: slope,
    interceptMs: intercept,
    rSquared,
    direction,
  };
}

/**
 * Compact display formatter for a pacing-trend slope. Mirrors the
 * convention of {@link fmtGap} / {@link fmtCv}: null / non-finite renders
 * as an em-dash so empty cells stay visually quiet, otherwise produces a
 * signed ms value with operator-friendly precision.
 *
 * Examples:
 *   null      → "—"
 *   0         → "0 ms/cue"
 *   12.5      → "+13 ms/cue"     (rounded; positive sign explicit so
 *                                 a glance at the column tells direction)
 *   -480.7    → "−481 ms/cue"    (Unicode minus for visual symmetry with
 *                                 the explicit plus on positives)
 *   1234      → "+1.23 s/cue"    (>= 1000 ms rolls into seconds)
 */
export function fmtPacingTrend(slopeMsPerCue: number | null | undefined): string {
  if (slopeMsPerCue === null || slopeMsPerCue === undefined) return '—';
  if (!Number.isFinite(slopeMsPerCue)) return '—';
  if (slopeMsPerCue === 0) return '0 ms/cue';
  const abs = Math.abs(slopeMsPerCue);
  // Use Unicode minus (U+2212) on negatives so the column lines up neatly
  // with explicit ASCII '+' on positives — same visual weight, no jagged
  // negative-number column.
  const sign = slopeMsPerCue > 0 ? '+' : '−';
  if (abs >= 1000) {
    return `${sign}${(abs / 1000).toFixed(2)} s/cue`;
  }
  return `${sign}${Math.round(abs)} ms/cue`;
}

// ---------------------------------------------------------------------------
// v1.43 — Pacing trend leaderboard
// ---------------------------------------------------------------------------
//
// v1.41 told the show's overall pacing direction; v1.42 added a per-section
// trend column so an operator could scan which section moved which way.
// v1.43 closes the loop: of all the sections that produced a non-trivial
// trend (gates passed — slope past tolerance, r² past threshold), which one
// pulled hardest in the accelerating direction (gaps shrinking the fastest)
// and which pulled hardest in the decelerating direction (gaps growing the
// fastest)?
//
// Why a leaderboard rather than just sorting the by-section table? Because
// the by-section table is ordered by first-fire (operators read it
// chronologically). A separate "leaderboard" panel is the place to surface
// the *extremes* — answering the post-show question "which section
// dragged the most? which raced the most?" without making the operator
// scan a six-column table.
//
// Selection rules:
//   - Eligibility: section.pacingTrend.direction === 'accelerating' or
//     'decelerating' (i.e. gates passed). Sections in 'steady' or
//     'insufficient' are ignored — surfacing them as "0 ms/cue" or "—" in
//     a leaderboard would be visual noise.
//   - Most-accelerating pick: section with the most-negative slope (largest
//     absolute slope among accelerating sections). Tie-break: first-fire
//     order (earlier-firing wins) — same convention as the v1.30 cue
//     density peak picker, the v1.23 longest gap picker, and the v1.26
//     tight-cluster picker, so all the "top" picks across the analytics
//     surfaces feel consistent.
//   - Most-decelerating pick: symmetric — largest positive slope among
//     decelerating sections, same tie-break.
//   - Cross-fixture: the same section can NOT be both picks (each section
//     has exactly one direction by classifier definition).

/**
 * One row of the v1.43 pacing trend leaderboard. Mirrors the shape of the
 * relevant fields from {@link SectionStat.pacingTrend} for the picked
 * section, plus the section's display name so a downstream consumer can
 * render the row without joining back to the section table.
 *
 * The numeric fields (`slopeMsPerCue`, `rSquared`, `count`) inherit the
 * non-null guarantee from the eligibility filter — a row only appears when
 * the section's trend passed the gates, which means the regression
 * succeeded and produced finite numbers. Field types still allow null so
 * the type matches {@link PacingTrend} cell-by-cell, but the leaderboard
 * builder will never emit a row with null numerics.
 */
export interface PacingTrendLeaderRow {
  /** Section display name, verbatim from {@link SectionStat.name}. The
   *  {@link UNSECTIONED_BUCKET} sentinel is a valid value here. */
  sectionName: string;
  /** Direction badge: always 'accelerating' on the most-accelerating pick,
   *  'decelerating' on the most-decelerating pick. */
  direction: PacingTrendDirection;
  /** Picked section's slope, ms / cue. Negative on the accelerating pick,
   *  positive on the decelerating pick. Null only in degenerate
   *  edge cases that the eligibility filter excludes. */
  slopeMsPerCue: number | null;
  /** Picked section's fit quality, in [0, 1]. */
  rSquared: number | null;
  /** Number of intra-section inter-cue gaps used in the regression. */
  count: number;
}

/**
 * Output of {@link pacingTrendLeaderboard}. Always present (never absent on
 * the type) so a downstream consumer can guard the picks individually
 * rather than guarding the whole struct. Either pick can be null when no
 * eligible section exists in that direction.
 */
export interface PacingTrendLeaderboard {
  /** Number of sections eligible for ranking — i.e., sections whose
   *  `pacingTrend.direction` is one of 'accelerating' or 'decelerating'.
   *  Steady and insufficient sections are excluded. >= 0. */
  eligibleSections: number;
  /** Section with the largest absolute slope among accelerating sections,
   *  or null when no accelerating sections exist. */
  mostAccelerating: PacingTrendLeaderRow | null;
  /** Section with the largest absolute slope among decelerating sections,
   *  or null when no decelerating sections exist. */
  mostDecelerating: PacingTrendLeaderRow | null;
}

/**
 * Build the v1.43 pacing trend leaderboard from per-section trends.
 *
 * Pure aggregation over {@link sectionStats}'s per-section `pacingTrend`
 * field — same input always returns the same struct. The function takes
 * the already-built {@link SectionStat} array (not a log) so the modal,
 * markdown / clipboard, JSON, and HTML faces of Show Summary all consume
 * the *same* underlying section list and can never disagree about which
 * sections were eligible.
 *
 * Tie-break for both picks: first-fire order (earlier-firing wins). We
 * preserve the input array's order — `sectionStats` already returns
 * sections in first-fire order — and pick the *first* maximum during the
 * walk. Same picker convention as the v1.23 / v1.25 / v1.26 / v1.28 /
 * v1.30 longest-gap / cluster / density-peak selection rules.
 *
 * Edge cases:
 *   - Empty section array → both picks null, eligibleSections 0.
 *   - All sections steady or insufficient → both picks null,
 *     eligibleSections 0.
 *   - Only accelerating sections (no decelerating) → mostDecelerating is
 *     null, mostAccelerating populated. Symmetric for the inverse case.
 *   - Section with `direction: 'accelerating'` but null slope (shouldn't
 *     happen — the gate semantics require a finite slope to classify as
 *     accelerating — but we defend against a hand-edited persisted blob).
 *     Ignored in the picker walk; counts toward eligibleSections only when
 *     the slope is finite, mirroring the same defensive posture
 *     `pacingTrendFromGaps` already takes.
 */
export function pacingTrendLeaderboard(
  sections: readonly SectionStat[]
): PacingTrendLeaderboard {
  const empty: PacingTrendLeaderboard = {
    eligibleSections: 0,
    mostAccelerating: null,
    mostDecelerating: null,
  };
  if (!sections || sections.length === 0) {
    return empty;
  }

  let eligible = 0;
  let bestAccel: { row: PacingTrendLeaderRow; absSlope: number } | null = null;
  let bestDecel: { row: PacingTrendLeaderRow; absSlope: number } | null = null;

  for (const sec of sections) {
    if (!sec || !sec.pacingTrend) continue;
    const t = sec.pacingTrend;
    if (t.direction !== 'accelerating' && t.direction !== 'decelerating') continue;
    // Defensive: a gated direction implies a finite slope, but guard
    // against persisted-blob garbage with a finite-check before counting.
    if (t.slopeMsPerCue === null || !Number.isFinite(t.slopeMsPerCue)) continue;
    eligible++;
    const absSlope = Math.abs(t.slopeMsPerCue);
    const row: PacingTrendLeaderRow = {
      sectionName: sec.name,
      direction: t.direction,
      slopeMsPerCue: t.slopeMsPerCue,
      rSquared: t.rSquared,
      count: t.count,
    };
    if (t.direction === 'accelerating') {
      // Strict > so first-fire order wins on ties (we walk in first-fire
      // order, so the first one to reach a given absSlope holds onto the
      // pick against later equal-absSlope sections).
      if (bestAccel === null || absSlope > bestAccel.absSlope) {
        bestAccel = { row, absSlope };
      }
    } else {
      if (bestDecel === null || absSlope > bestDecel.absSlope) {
        bestDecel = { row, absSlope };
      }
    }
  }

  return {
    eligibleSections: eligible,
    mostAccelerating: bestAccel ? bestAccel.row : null,
    mostDecelerating: bestDecel ? bestDecel.row : null,
  };
}

// ---------------------------------------------------------------------------
// Pacing halves comparison (v1.44)
// ---------------------------------------------------------------------------
//
// Splits a show's inter-cue gap series at the midpoint (by gap index, NOT
// by wall-clock time) and compares the median gap of each half. Where the
// v1.41 pacing trend captures pacing direction as a single signed *slope*
// (a linear-regression assumption that the show drifts smoothly), the
// halves comparison captures the same direction question as a coarser
// "before vs after midpoint" *step*. Two reasons that matters:
//
//   1. A show with an intermission, an encore burst, or any other discrete
//      structural shift looks like noise to a regression — the slope
//      averages a tight first half against a slow second half into a
//      modest "decelerating" reading. The halves comparison surfaces the
//      step directly: "first-half median 8s, second-half median 22s, show
//      slowed down by 14s".
//   2. Operators reason about pacing in halves naturally ("the second
//      half ran longer", "we sped up after the break"). The single-number
//      delta is something a band manager can quote at a debrief without
//      learning what r² means.
//
// Two complementary readings — *direction* (slope vs step) and *evolution*
// (linear-fit vs midpoint-comparison) — feed the same operator decision
// from different angles. The halves comparison's split point is by gap
// INDEX (not wall-clock midpoint) so a show with a long quiet stretch in
// the middle doesn't skew the comparison toward whichever side of the
// quiet stretch most cues happen to land on. Cue-index splits also match
// the v1.41 trend's "ms per cue index" model exactly, so a reader
// cross-referencing the two surfaces is comparing the same x-axis.
//
// Split convention: with N gaps, first half = gaps[0..ceil(N/2)-1],
// second half = gaps[ceil(N/2)..N-1]. For even N the halves are equal
// size; for odd N the first half is one larger. This matches the standard
// "midpoint inclusive in the first half" convention used in median
// computation, and means the boundary gap on odd-count shows lands in the
// first half — symmetric with the cue-index midpoint (cue at the median
// position is "before the midpoint").
//
// The direction classifier collapses (firstMedian, secondMedian, delta)
// into one operator-readable bucket:
//   - 'insufficient'  → fewer than PACING_HALVES_MIN_GAPS gaps (default 4
//                       — i.e. fewer than 5 cue fires). With fewer than
//                       2 gaps in each half the medians collapse onto a
//                       single observation each and the comparison reads
//                       as noise. The threshold is exposed as a constant
//                       so a future preference can tighten or loosen it
//                       without forking the helper.
//   - 'even'          → |delta| < PACING_HALVES_EVEN_TOLERANCE_MS (default
//                       500ms). The two halves were paced indistinguishably
//                       at the operator's resolution — a half-second of
//                       median drift is below the noise floor of "did the
//                       show speed up or slow down?".
//   - 'sped-up'       → second-half median is more than the tolerance band
//                       *below* the first-half median (delta < -tolerance,
//                       since delta = secondMedian - firstMedian). Cues
//                       fired closer together in the second half.
//   - 'slowed-down'   → second-half median is more than the tolerance band
//                       *above* the first-half median (delta > +tolerance).
//                       Cues fired farther apart in the second half.
//
// Why median (not mean) gap per half? Same reason as the rest of the
// pacing-summary picker conventions: a single 90-second outlier in an
// otherwise-tight half pulls the mean noticeably and would make a
// half-vs-half comparison unstable show-to-show. The median is robust to
// outliers and reads as "the typical inter-cue gap in this half" — the
// number an operator would quote at a debrief.
//
// All math is pure: same log → same struct. Defends against junk firedAt
// the same way the rest of showStats does. The halves comparison and the
// pacingTrend (v1.41) regression genuinely DISAGREE on shows with
// non-linear pacing — a show that sat tight then slowed down sharply
// after the break can read 'steady' on the regression (the line averages
// the two regimes into a near-zero slope) and 'slowed-down' on the
// halves comparison (the step is in the median, not the slope). That's
// the design point: the two metrics measure the same question through
// different lenses.
// ---------------------------------------------------------------------------

/**
 * Default tolerance band, in ms, for the halves-comparison "even" bucket.
 * 500 ms = a half-second of median drift between halves, below the noise
 * floor of operator-perceived pacing change for a typical 5-30s gap show.
 * Smaller than that and the badge would flip 'sped-up'/'slowed-down' on
 * any show with even a slightly skewed cue distribution. Exposed as a
 * constant so a future preference can tighten or loosen the gate without
 * forking the helper.
 */
export const PACING_HALVES_EVEN_TOLERANCE_MS = 500;

/**
 * Minimum number of inter-cue gaps required to compute a meaningful halves
 * comparison. Four gaps (five cue fires) is the smallest sample where each
 * half has at least two gaps, so the per-half medians actually summarize
 * a small distribution rather than reporting a single observation.
 * Below this threshold {@link pacingHalves} returns
 * `direction: 'insufficient'` with null medians.
 */
export const PACING_HALVES_MIN_GAPS = 4;

/**
 * Operator-readable classifier for {@link pacingHalves}. UI consumers map
 * this directly onto a badge label — there's no second decoding step. The
 * bucket names parallel the operator's verbal vocabulary ("the second half
 * sped up", "the show slowed down after the break") rather than the
 * regression-flavored 'accelerating' / 'decelerating' that pacingTrend
 * uses, so a reader sees "halves" and "trend" as distinct measurements
 * even though they both classify pacing direction.
 */
export type PacingHalvesDirection =
  | 'insufficient'   // fewer than PACING_HALVES_MIN_GAPS gaps; no comparison
  | 'even'           // |delta| below tolerance — halves paced indistinguishably
  | 'sped-up'        // second-half median below first-half median (gaps shrunk)
  | 'slowed-down';   // second-half median above first-half median (gaps grew)

/**
 * Per-half summary nested inside {@link PacingHalves}. The `count` field
 * tells how many gaps fed the median — useful for downstream UI that
 * wants to render "first half (3 gaps): 8s · second half (4 gaps): 22s".
 */
export interface PacingHalvesHalf {
  /** Number of inter-cue gaps in this half. >= 0. Equals the half's slice
   *  of the gap series — `ceil(N/2)` for the first half, `floor(N/2)` for
   *  the second half (where N is total gap count). */
  count: number;
  /** Median gap across this half's slice, in ms. Null when `count === 0`
   *  (which only happens on the second half of a 1-gap log, but we defend
   *  against it for the 'insufficient' case anyway). */
  medianGapMs: number | null;
}

/**
 * Output of {@link pacingHalves}. Always present (never absent on the
 * type) so downstream consumers can cell-render the object without
 * existence checks. Null fields signal "no comparison computable" — the
 * gap count was below {@link PACING_HALVES_MIN_GAPS}, which collapses
 * every numeric field at once. The shape stays consistent (no missing
 * properties) so a UI consumer can render a "—" cell from the
 * `direction === 'insufficient'` branch without conditionally guarding.
 */
export interface PacingHalves {
  /** Total inter-cue gaps across both halves (equals
   *  `firstHalf.count + secondHalf.count`, equivalently `cuesFired - 1`
   *  for shows with >= 1 cue). >= 0. */
  count: number;
  /** First-half summary (gap-index 0 .. ceil(N/2)-1). */
  firstHalf: PacingHalvesHalf;
  /** Second-half summary (gap-index ceil(N/2) .. N-1). */
  secondHalf: PacingHalvesHalf;
  /**
   * Median delta, in ms — `secondHalf.medianGapMs - firstHalf.medianGapMs`.
   * Negative = sped up (second half tighter); positive = slowed down
   * (second half looser). Null when either median is null
   * (count below threshold).
   */
  deltaMs: number | null;
  /** One-bucket classifier — see {@link PacingHalvesDirection}. */
  direction: PacingHalvesDirection;
}

/**
 * Compute the pacing halves comparison for a show log. Pure — same log
 * always returns the same struct.
 *
 * @param log        the show log to analyze
 * @param tolerance  optional override for the even-band tolerance, in ms.
 *                   Defaults to {@link PACING_HALVES_EVEN_TOLERANCE_MS}.
 *                   Non-positive / non-finite values fall back to the
 *                   default — same defensive posture as
 *                   {@link pacingTrend}.
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → count=0, both halves count=0/median=null, delta=null,
 *     direction='insufficient'.
 *   - Marker-only log → same as empty.
 *   - 1, 2, 3, or 4 cue fires (gaps < PACING_HALVES_MIN_GAPS) →
 *     direction='insufficient'; per-half counts may still be populated
 *     for UI inspection.
 *   - 5 cues with monotone-growing gaps (e.g. [100, 200, 300, 400]) →
 *     first half = [100, 200] median 100, second half = [300, 400]
 *     median 300, delta = +200, direction='slowed-down' (assuming
 *     tolerance < 200).
 *   - 5 cues with monotone-shrinking gaps → opposite, direction='sped-up'.
 *   - 5 cues with identical gaps → both medians equal, delta = 0,
 *     direction='even'.
 *   - 5 cues where halves differ by less than tolerance → direction='even'.
 *   - Out-of-order persisted entries are sorted by firedAt before the
 *     gap walk (matches the rest of showStats).
 *   - Junk firedAt (NaN / non-finite / negative) entries are filtered.
 *   - Odd-gap-count splits put the boundary gap in the FIRST half
 *     (e.g. 5 gaps → first[0..2] (3 gaps), second[3..4] (2 gaps)).
 */
export function pacingHalves(
  log: ShowLog,
  tolerance: number = PACING_HALVES_EVEN_TOLERANCE_MS
): PacingHalves {
  // Default-substitute on garbage. Same defensive posture as
  // `pacingTrend`'s tolerance override.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_HALVES_EVEN_TOLERANCE_MS;

  const empty: PacingHalves = {
    count: 0,
    firstHalf: { count: 0, medianGapMs: null },
    secondHalf: { count: 0, medianGapMs: null },
    deltaMs: null,
    direction: 'insufficient',
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  // Collect cue-only entries with junk timestamps filtered out, then sort
  // by firedAt ascending — same defensive pre-pass `pacingTrend` and
  // `cueDensityBuckets` run.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) {
    return { ...empty, count: 0 };
  }
  cues.sort((a, b) => a.firedAt - b.firedAt);

  // Build the inter-cue gap series. `Math.max(0, ...)` clamps any residual
  // negatives even though sorting above prevents them in practice.
  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  // Delegate the median-pick + classify to the shared helper so the per-
  // section version (v1.45 — see {@link pacingHalvesFromGaps} below) and the
  // global version produce identical numbers on identical gap pools.
  return pacingHalvesFromGaps(gaps, effectiveTolerance);
}

/**
 * Pure halves-comparison core for {@link pacingHalves}. Takes a gap series
 * directly (not a log) so callers operating on a *subset* of a log — e.g.
 * {@link sectionStats}, which feeds intra-section gaps into the same
 * comparison — get bit-identical numbers as the global helper without
 * re-deriving the math.
 *
 * Same gate semantics as {@link pacingHalves}: if the gap series is shorter
 * than {@link PACING_HALVES_MIN_GAPS}, the function returns a
 * `direction: 'insufficient'` row with both medians and the delta null but
 * the per-half slice counts populated for UI inspection. Above the
 * threshold, the function picks the lower-middle median of each half-slice,
 * computes the signed delta, and classifies against the tolerance band.
 *
 * Caller responsibility — this helper does NOT validate the input. It
 * assumes:
 *   - `gaps` is finite-valued and non-negative (per-gap clamping happens
 *     in the upstream gap-builder).
 *   - `tolerance` has already been default-substituted against junk (the
 *     {@link pacingHalves} wrapper does this; per-section callers should
 *     rely on the default and let the helper substitute on garbage).
 *
 * Pure — same gaps + same tolerance always produce the same struct.
 *
 * @param gaps       intra-segment inter-cue gap series (ms, non-negative)
 * @param tolerance  even-band tolerance, ms (already validated, or the
 *                   default-substitute branch below catches garbage)
 */
export function pacingHalvesFromGaps(
  gaps: number[],
  tolerance: number = PACING_HALVES_EVEN_TOLERANCE_MS
): PacingHalves {
  // Default-substitute on garbage at this seam too — per-section callers
  // pass the defaults positionally, so they get the same `> 0` validation
  // the global wrapper does. Cheap belt-and-suspenders.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_HALVES_EVEN_TOLERANCE_MS;

  const empty: PacingHalves = {
    count: 0,
    firstHalf: { count: 0, medianGapMs: null },
    secondHalf: { count: 0, medianGapMs: null },
    deltaMs: null,
    direction: 'insufficient',
  };

  if (!Array.isArray(gaps) || gaps.length === 0) {
    return empty;
  }

  const n = gaps.length;

  // Compute the per-half slices regardless of threshold so the UI can
  // render the per-half counts even on insufficient shows (a downstream
  // consumer might want to render "first half: 1 gap · second half: 1 gap"
  // alongside the "—" delta to make the insufficient state legible).
  const splitIdx = Math.ceil(n / 2);
  const firstSlice = gaps.slice(0, splitIdx);
  const secondSlice = gaps.slice(splitIdx);

  const firstMedian = pickMedianGap(firstSlice);
  const secondMedian = pickMedianGap(secondSlice);

  // Below threshold → insufficient bucket, but still carry the per-half
  // counts so the UI can render them. Null medians, null delta.
  if (n < PACING_HALVES_MIN_GAPS) {
    return {
      count: n,
      firstHalf: { count: firstSlice.length, medianGapMs: null },
      secondHalf: { count: secondSlice.length, medianGapMs: null },
      deltaMs: null,
      direction: 'insufficient',
    };
  }

  // At/above threshold both medians are non-null by construction (each
  // half has >= 2 gaps from the splitIdx math: ceil(4/2)=2, floor(4/2)=2).
  // We defend against the unreachable null case anyway.
  const firstM = firstMedian;
  const secondM = secondMedian;
  if (firstM === null || secondM === null) {
    return {
      count: n,
      firstHalf: { count: firstSlice.length, medianGapMs: firstM },
      secondHalf: { count: secondSlice.length, medianGapMs: secondM },
      deltaMs: null,
      direction: 'insufficient',
    };
  }

  const delta = secondM - firstM;
  let direction: PacingHalvesDirection;
  if (Math.abs(delta) < effectiveTolerance) {
    direction = 'even';
  } else if (delta < 0) {
    direction = 'sped-up';
  } else {
    direction = 'slowed-down';
  }

  return {
    count: n,
    firstHalf: { count: firstSlice.length, medianGapMs: firstM },
    secondHalf: { count: secondSlice.length, medianGapMs: secondM },
    deltaMs: delta,
    direction,
  };
}

/**
 * Lower-middle median picker — `gaps[floor((n-1)/2)]` of the *sorted*
 * slice. Matches the rest of the pacing-summary median conventions
 * (`medianGapMs`, `madMs`, the v1.27 p50 picker) exactly so a reader
 * cross-referencing surfaces never has to learn two median definitions.
 * Returns null on empty input.
 */
function pickMedianGap(slice: number[]): number | null {
  if (!slice || slice.length === 0) return null;
  const sorted = slice.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/**
 * Compact display formatter for a pacing-halves delta. Mirrors the
 * convention of {@link fmtPacingTrend}: null / non-finite renders as an
 * em-dash so empty cells stay visually quiet, otherwise produces a signed
 * ms value with operator-friendly precision.
 *
 * Examples:
 *   null      → "—"
 *   0         → "0 ms"
 *   180       → "+180 ms"        (positive sign explicit so a glance at
 *                                 the column tells direction)
 *   -1500     → "−1.50 s"        (Unicode minus matches fmtPacingTrend;
 *                                 >= 1000 ms rolls into seconds)
 */
export function fmtPacingHalvesDelta(deltaMs: number | null | undefined): string {
  if (deltaMs === null || deltaMs === undefined) return '—';
  if (!Number.isFinite(deltaMs)) return '—';
  if (deltaMs === 0) return '0 ms';
  const abs = Math.abs(deltaMs);
  const sign = deltaMs > 0 ? '+' : '−';
  if (abs >= 1000) {
    return `${sign}${(abs / 1000).toFixed(2)} s`;
  }
  return `${sign}${Math.round(abs)} ms`;
}

// ---------------------------------------------------------------------------
// Pacing thirds comparison (v1.45)
// ---------------------------------------------------------------------------
//
// Splits a show's inter-cue gap series at the third- and two-third points
// (by gap index, NOT by wall-clock time) and reports per-third median gaps
// plus a "shape" classifier. Where {@link pacingHalves} (v1.44) reduces
// the show to a single before/after step, pacingThirds resolves three-act
// structure: opener vs middle vs closer pacing pattern. Operators running
// modern set lists reason about pacing as three acts more naturally than
// two halves.
//
// Three reasons it earns a separate helper instead of folding into halves:
//
//   1. Saggy-middle and peak-middle structures are INVISIBLE to a halves
//      comparison. A show with a tight opener (8s gaps), a slow middle
//      ballad (45s gaps), and a tight closer (8s gaps) reads 'even' on
//      halves — each half averages opener+ballad and ballad+closer to
//      similar medians. Thirds show it directly: m1=8s, m2=45s, m3=8s →
//      saggy-middle, the operator-side warning sign that pacing dragged.
//
//   2. Operators verbalize show shape in three acts. "We came out hot,
//      the middle dragged, we recovered for the encore" maps directly
//      onto a peak-middle vs saggy-middle classification. The single
//      'sped-up'/'slowed-down' axis of halves can't capture the U-shape
//      or inverse-U-shape of a typical set list.
//
//   3. The thirds comparison stays orthogonal to {@link pacingTrend}
//      (regression slope) the same way halves does. A monotone show
//      registers 'accelerating' on both thirds and trend; a U-shaped
//      show registers 'peak-middle' on thirds and ~zero slope on trend.
//      The pair of metrics (thirds + trend) discriminates show shapes
//      that either alone collapses to noise.
//
// Split convention: with N gaps,
//   first third  = gaps[0 .. ceil(N/3) - 1]
//   middle third = gaps[ceil(N/3) .. ceil(2N/3) - 1]
//   last third   = gaps[ceil(2N/3) .. N - 1]
// Cue-index splits, identical to halves' first/second convention. For
// uneven N the boundary gap lands in the EARLIER third (e.g. N=4 gives
// 2/1/1; N=7 gives 3/2/2). Same "midpoint inclusive in the earlier
// section" rule halves uses, mirrored at the second boundary.
//
// Direction classifier — 7 buckets, each requiring tolerance-clearing
// deltas on the relevant transitions so the noise floor stays consistent
// with halves':
//   - 'insufficient'  → fewer than {@link PACING_THIRDS_MIN_GAPS} gaps.
//                       Below this each third has at most one observation
//                       and the comparison is noise.
//   - 'even'          → max(m1,m2,m3) - min(m1,m2,m3) < tolerance. All
//                       three medians indistinguishable at the operator's
//                       resolution.
//   - 'accelerating'  → strictly tightening: m1 - m2 > tolerance AND
//                       m2 - m3 > tolerance. (Both adjacent step deltas
//                       clear the tolerance band; mirrors halves'
//                       'sped-up' but tightened to require the trend on
//                       BOTH adjacent transitions, not just net delta.)
//   - 'decelerating'  → strictly loosening: m2 - m1 > tolerance AND
//                       m3 - m2 > tolerance.
//   - 'peak-middle'   → middle is fastest: m1 - m2 > tolerance AND
//                       m3 - m2 > tolerance. The classic "hard chorus
//                       run between softer verses" shape.
//   - 'saggy-middle'  → middle is slowest: m2 - m1 > tolerance AND
//                       m2 - m3 > tolerance. The operator-side warning
//                       sign that the middle of the show dragged.
//   - 'mixed'         → none of the above (e.g., m1≈m2 within tolerance
//                       but m3 differs, or one transition is tolerance-
//                       clearing and the other isn't). Distinct from
//                       'even' (whole show flat) and from the four
//                       directional buckets (which require deltas to
//                       clear on BOTH adjacent transitions).
//
// All math is pure: same log → same struct. Defends against junk firedAt
// the same way the rest of showStats does.
// ---------------------------------------------------------------------------

/**
 * Default tolerance band, in ms, for the thirds-comparison classifier.
 * Matches {@link PACING_HALVES_EVEN_TOLERANCE_MS} so a reader cross-
 * referencing the two surfaces is comparing classifiers gated on the
 * same noise-floor — 500 ms of median drift is below operator-perceived
 * pacing change for a typical 5–30s gap show. Exposed as a constant so a
 * future preference can tighten or loosen the gate without forking the
 * helper.
 */
export const PACING_THIRDS_EVEN_TOLERANCE_MS = 500;

/**
 * Minimum number of inter-cue gaps required to compute a meaningful
 * thirds comparison. Six gaps (seven cue fires) is the smallest sample
 * where each third has at least two gaps, so the per-third medians
 * actually summarize a small distribution rather than reporting a single
 * observation. Mirrors the parallel rule for halves
 * ({@link PACING_HALVES_MIN_GAPS} = 4 gaps; 2 per half) but scaled for
 * three sections.
 */
export const PACING_THIRDS_MIN_GAPS = 6;

/**
 * Operator-readable classifier for {@link pacingThirds}. UI consumers map
 * this directly onto a badge label without a second decoding step. The
 * bucket names parallel the operator's verbal vocabulary ("the middle
 * sagged", "we peaked in the middle, recovered at the end") rather than
 * the regression-flavored 'accelerating' / 'decelerating' that
 * {@link pacingTrend} uses, so a reader sees "thirds", "halves", and
 * "trend" as distinct measurements even though all three classify
 * pacing direction.
 */
export type PacingThirdsDirection =
  | 'insufficient'   // below PACING_THIRDS_MIN_GAPS — comparison is noise
  | 'even'           // max-min within tolerance — show is flat
  | 'accelerating'   // strictly tightening across both transitions
  | 'decelerating'   // strictly loosening across both transitions
  | 'peak-middle'    // middle fastest (low U-shape) — sandwiched bursts
  | 'saggy-middle'   // middle slowest (high U-shape) — pacing dragged
  | 'mixed';         // adjacent transitions disagree on a clean label

/**
 * Per-third summary nested inside {@link PacingThirds}. Same shape as
 * {@link PacingHalvesHalf} so a UI consumer can render the two metrics
 * with a single helper. The `count` field tells how many gaps fed the
 * median — useful for downstream UI that wants to render
 * "first third (3 gaps): 8s · middle (3 gaps): 45s · last (3 gaps): 8s".
 */
export interface PacingThirdsThird {
  /** Number of inter-cue gaps in this third. >= 0. */
  count: number;
  /** Median gap across this third's slice, in ms. Null when `count === 0`
   *  or when the gap pool is below {@link PACING_THIRDS_MIN_GAPS}. */
  medianGapMs: number | null;
}

/**
 * Output of {@link pacingThirds}. Always present (never absent on the
 * type) so downstream consumers can cell-render the object without
 * existence checks. Null fields signal "no comparison computable" — the
 * gap count was below {@link PACING_THIRDS_MIN_GAPS}, which collapses
 * every numeric field at once.
 */
export interface PacingThirds {
  /** Total inter-cue gaps across all three thirds (equals
   *  `firstThird.count + middleThird.count + lastThird.count`,
   *  equivalently `cuesFired - 1` for shows with >= 1 cue). >= 0. */
  count: number;
  /** First-third summary (gap-index 0 .. ceil(N/3) - 1). */
  firstThird: PacingThirdsThird;
  /** Middle-third summary (gap-index ceil(N/3) .. ceil(2N/3) - 1). */
  middleThird: PacingThirdsThird;
  /** Last-third summary (gap-index ceil(2N/3) .. N - 1). */
  lastThird: PacingThirdsThird;
  /**
   * First → middle median delta, in ms — `middleThird.medianGapMs -
   * firstThird.medianGapMs`. Negative = first→middle accelerated; positive
   * = first→middle decelerated. Null when either median is null.
   */
  middleDeltaMs: number | null;
  /**
   * Middle → last median delta, in ms — `lastThird.medianGapMs -
   * middleThird.medianGapMs`. Negative = middle→last accelerated; positive
   * = middle→last decelerated. Null when either median is null.
   */
  lastDeltaMs: number | null;
  /**
   * Overall span: `lastThird.medianGapMs - firstThird.medianGapMs`. Mirrors
   * {@link PacingHalves.deltaMs} so consumers cross-referencing the two
   * surfaces speak the same vocabulary on the "show's net pacing drift"
   * axis. Null when either median is null.
   */
  deltaMs: number | null;
  /** One-bucket classifier — see {@link PacingThirdsDirection}. */
  direction: PacingThirdsDirection;
}

/**
 * Compute the pacing-thirds comparison for a show log. Pure — same log
 * always returns the same struct.
 *
 * @param log        the show log to analyze
 * @param tolerance  optional override for the even-band tolerance, in ms.
 *                   Defaults to {@link PACING_THIRDS_EVEN_TOLERANCE_MS}.
 *                   Non-positive / non-finite values fall back to the
 *                   default — same defensive posture as {@link pacingTrend}
 *                   and {@link pacingHalves}.
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → count=0, all thirds count=0/median=null, all deltas
 *     null, direction='insufficient'.
 *   - Marker-only log → same as empty.
 *   - 1..6 cue fires (gaps < PACING_THIRDS_MIN_GAPS) → direction=
 *     'insufficient'; per-third counts may still be populated for UI
 *     inspection.
 *   - 7 cues with monotone-growing gaps and tolerance-clearing steps →
 *     direction='decelerating'.
 *   - 7 cues with monotone-shrinking gaps → direction='accelerating'.
 *   - 7 cues with identical gaps → all medians equal, all deltas 0,
 *     direction='even'.
 *   - 7 cues with tight–slow–tight gap shape → direction='saggy-middle'.
 *   - 7 cues with slow–tight–slow gap shape → direction='peak-middle'.
 *   - Out-of-order persisted entries are sorted by firedAt before the
 *     gap walk.
 *   - Junk firedAt (NaN / non-finite / negative) entries are filtered.
 */
export function pacingThirds(
  log: ShowLog,
  tolerance: number = PACING_THIRDS_EVEN_TOLERANCE_MS
): PacingThirds {
  // Default-substitute on garbage. Same defensive posture as pacingHalves'
  // tolerance override.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_THIRDS_EVEN_TOLERANCE_MS;

  const empty: PacingThirds = {
    count: 0,
    firstThird: { count: 0, medianGapMs: null },
    middleThird: { count: 0, medianGapMs: null },
    lastThird: { count: 0, medianGapMs: null },
    middleDeltaMs: null,
    lastDeltaMs: null,
    deltaMs: null,
    direction: 'insufficient',
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  // Collect cue-only entries with junk timestamps filtered out, then sort
  // by firedAt ascending — same defensive pre-pass pacingHalves runs.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) {
    return { ...empty, count: 0 };
  }
  cues.sort((a, b) => a.firedAt - b.firedAt);

  // Build the inter-cue gap series. `Math.max(0, ...)` clamps any residual
  // negatives even though sorting above prevents them in practice.
  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  // Delegate the median-pick + classify to the shared helper so the per-
  // section version (a future v1.46 may want one) and the global version
  // produce identical numbers on identical gap pools.
  return pacingThirdsFromGaps(gaps, effectiveTolerance);
}

/**
 * Per-gap-pool variant of {@link pacingThirds}. Takes a precomputed gap
 * series instead of a {@link ShowLog} so per-section callers (a future
 * extension to {@link sectionStats}) can reuse the same math without
 * rebuilding the cue filter / sort pipeline. The {@link pacingThirds}
 * wrapper above delegates here after its filter/sort pre-pass — both
 * surfaces produce identical numbers on identical gap pools.
 *
 * @param gaps       precomputed inter-cue gap series, in ms. Empty input
 *                   collapses to the same 'insufficient' shape as an
 *                   empty log.
 * @param tolerance  same semantics as the {@link pacingThirds} parameter.
 */
export function pacingThirdsFromGaps(
  gaps: number[],
  tolerance: number = PACING_THIRDS_EVEN_TOLERANCE_MS
): PacingThirds {
  // Default-substitute on garbage at this seam too — per-section callers
  // pass the defaults positionally, so they get the same `> 0` validation
  // the global wrapper does. Cheap belt-and-suspenders.
  const effectiveTolerance =
    Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : PACING_THIRDS_EVEN_TOLERANCE_MS;

  const empty: PacingThirds = {
    count: 0,
    firstThird: { count: 0, medianGapMs: null },
    middleThird: { count: 0, medianGapMs: null },
    lastThird: { count: 0, medianGapMs: null },
    middleDeltaMs: null,
    lastDeltaMs: null,
    deltaMs: null,
    direction: 'insufficient',
  };

  if (!Array.isArray(gaps) || gaps.length === 0) {
    return empty;
  }

  const n = gaps.length;

  // Compute the per-third slices regardless of threshold so the UI can
  // render the per-third counts even on insufficient shows (a downstream
  // consumer may want "first: 1 · middle: 1 · last: 1" alongside the "—"
  // delta to make the insufficient state legible).
  const splitA = Math.ceil(n / 3);
  const splitB = Math.ceil((2 * n) / 3);
  const firstSlice = gaps.slice(0, splitA);
  const middleSlice = gaps.slice(splitA, splitB);
  const lastSlice = gaps.slice(splitB);

  // Below threshold → insufficient bucket, but still carry the per-third
  // counts so the UI can render them. Null medians, null deltas.
  if (n < PACING_THIRDS_MIN_GAPS) {
    return {
      count: n,
      firstThird: { count: firstSlice.length, medianGapMs: null },
      middleThird: { count: middleSlice.length, medianGapMs: null },
      lastThird: { count: lastSlice.length, medianGapMs: null },
      middleDeltaMs: null,
      lastDeltaMs: null,
      deltaMs: null,
      direction: 'insufficient',
    };
  }

  // At/above threshold each third has >= 1 gap, and PACING_THIRDS_MIN_GAPS
  // = 6 ensures the smallest at-threshold show (n=6) gives 2/2/2; the
  // splitA/splitB math guarantees non-empty slices for n >= 3, and we're
  // already gated above 6.
  const firstM = pickMedianGap(firstSlice);
  const middleM = pickMedianGap(middleSlice);
  const lastM = pickMedianGap(lastSlice);

  // Defend against the unreachable null case for parity with pacingHalves.
  if (firstM === null || middleM === null || lastM === null) {
    return {
      count: n,
      firstThird: { count: firstSlice.length, medianGapMs: firstM },
      middleThird: { count: middleSlice.length, medianGapMs: middleM },
      lastThird: { count: lastSlice.length, medianGapMs: lastM },
      middleDeltaMs: null,
      lastDeltaMs: null,
      deltaMs: null,
      direction: 'insufficient',
    };
  }

  const middleDelta = middleM - firstM;
  const lastDelta = lastM - middleM;
  const overallDelta = lastM - firstM;

  // Classify. We compute the "even" gate first against the full span:
  // when max-min < tolerance, every transition is by definition within
  // tolerance and the show reads flat. This avoids the awkward
  // "all three medians within tolerance of each other but no adjacent
  // transition crosses it individually" edge case from collapsing into
  // 'mixed' when 'even' is the more honest label.
  const maxM = Math.max(firstM, middleM, lastM);
  const minM = Math.min(firstM, middleM, lastM);
  let direction: PacingThirdsDirection;
  if (maxM - minM < effectiveTolerance) {
    direction = 'even';
  } else {
    // Each adjacent transition is classified independently against the
    // tolerance band: -1 (tightened by > tol), 0 (within tol), +1
    // (loosened by > tol). The 9 (sign1, sign2) combinations collapse
    // to the 5 directional buckets plus 'mixed'.
    const sign1 = middleDelta > effectiveTolerance ? 1 : middleDelta < -effectiveTolerance ? -1 : 0;
    const sign2 = lastDelta > effectiveTolerance ? 1 : lastDelta < -effectiveTolerance ? -1 : 0;
    if (sign1 === -1 && sign2 === -1) {
      direction = 'accelerating';
    } else if (sign1 === 1 && sign2 === 1) {
      direction = 'decelerating';
    } else if (sign1 === -1 && sign2 === 1) {
      direction = 'peak-middle';
    } else if (sign1 === 1 && sign2 === -1) {
      direction = 'saggy-middle';
    } else {
      // Any combination involving a 0 (within-tolerance transition) where
      // the OTHER transition cleared tolerance: the show drifted on one
      // side but stayed flat on the other. No clean directional label
      // applies — read it as 'mixed'.
      direction = 'mixed';
    }
  }

  return {
    count: n,
    firstThird: { count: firstSlice.length, medianGapMs: firstM },
    middleThird: { count: middleSlice.length, medianGapMs: middleM },
    lastThird: { count: lastSlice.length, medianGapMs: lastM },
    middleDeltaMs: middleDelta,
    lastDeltaMs: lastDelta,
    deltaMs: overallDelta,
    direction,
  };
}

/**
 * Compact display formatter for a pacing-thirds delta. Re-exports the
 * exact same formatting convention as {@link fmtPacingHalvesDelta} so a
 * UI rendering both surfaces side-by-side gets visually identical
 * formatting — null / non-finite renders as an em-dash, zero renders as
 * "0 ms", positive deltas get an explicit "+" sign, negative deltas use
 * the Unicode minus, and >= 1000 ms rolls into seconds at 2-decimal
 * precision.
 *
 * Examples:
 *   null      → "—"
 *   0         → "0 ms"
 *   180       → "+180 ms"
 *   -1500     → "−1.50 s"
 */
export function fmtPacingThirdsDelta(deltaMs: number | null | undefined): string {
  // Identical body to fmtPacingHalvesDelta on purpose — kept as a separate
  // export so consumers can import a name that matches the metric they're
  // displaying. If a future formatting tweak diverges (e.g., thirds wants
  // a different precision for sub-second values) the seam is already there.
  if (deltaMs === null || deltaMs === undefined) return '—';
  if (!Number.isFinite(deltaMs)) return '—';
  if (deltaMs === 0) return '0 ms';
  const abs = Math.abs(deltaMs);
  const sign = deltaMs > 0 ? '+' : '−';
  if (abs >= 1000) {
    return `${sign}${(abs / 1000).toFixed(2)} s`;
  }
  return `${sign}${Math.round(abs)} ms`;
}

// ---------------------------------------------------------------------------
// v1.46 — Monotonic pacing streaks.
//
// The pacing-direction family so far speaks in *aggregates*: pacingTrend
// fits one line through the entire gap series (smooth global drift),
// pacingHalves splits at the midpoint and compares two median pace numbers
// (one before/after step), pacingThirds splits into three and surfaces a
// classifier across two transitions (3-act structure). All three answer
// "what was the show's overall directional shape?"
//
// What's still missing is the *micro-pattern* version of the same question:
// what was the longest stretch of cues where pacing pushed in a single
// direction without reversing? A show whose gaps go [5, 5, 5, 5, 30, 5, 5,
// 5, 5] reads `Even` on halves / thirds and roughly steady on trend (one
// outlier — the show has no real direction), but a show whose gaps go
// [5, 6, 7, 8, 9, 10, 11, 12] also reads steady-ish on aggregate metrics
// and yet is *very* directional locally — eight cues in a row each one
// notch slower than the previous. The aggregate metrics can't tell those
// apart; the monotonic-streak metric can.
//
// `pacingMonotonicStreaks` walks the gap series pairwise and finds:
//   - the longest strictly-increasing run (sustained deceleration —
//     gaps growing without ever reversing)
//   - the longest strictly-decreasing run (sustained acceleration —
//     gaps shrinking without ever reversing)
//
// A "run of length k" here means k consecutive gaps in the same monotone
// direction — so a length-3 increasing run involves three gaps g[i],
// g[i+1], g[i+2] all of which are strictly increasing, requiring
// g[i] < g[i+1] < g[i+2]. Equality (a flat pair) ends both polarities.
// The minimum non-trivial run length is 2 (one strict comparison); a
// length-1 "run" is just any single gap, which says nothing about
// direction, so the helper reports 0 when no run of length >= 2 exists.
//
// Counting in *gap-units* (rather than "number of strict comparisons" or
// "number of cues involved") is deliberate: the rest of showStats reasons
// about gap-counts, and pacingMonotonicStreaks should slot into the same
// vocabulary. A length-3 increasing run involves 3 gaps and 4 cues — the
// gap-count is the most direct number.
//
// Tie-break is first-occurrence (earliest-firing run wins on equal
// length), matching the v1.23 / v1.25 / v1.26 / v1.28 / v1.30 / v1.31 /
// v1.45 picker conventions exactly so all the "top" picks across the
// analytics surfaces feel consistent.
//
// Threshold for surfacing in markdown / HTML: at least one polarity
// reaches length >= 2. JSON always emits the field (with zero / null in
// the no-streak case) so a downstream consumer doesn't have to
// conditionally-guard.
//
// All math is pure: same log → same struct. No Date.now() reads. Defends
// against junk firedAt the same way the rest of showStats does.
// ---------------------------------------------------------------------------

/**
 * Output of {@link pacingMonotonicStreaks}. Always present (never absent
 * on the type) so downstream consumers can cell-render the object without
 * existence checks. Zero / null fields signal "no monotonic run of length
 * >= 2 exists" — distinguishable from the 'insufficient' bucket of
 * pacingTrend / pacingHalves / pacingThirds because monotonic streaks
 * are well-defined for any gap count >= 2 (they just collapse to zero
 * when no two consecutive gaps move in the same direction).
 */
export interface PacingMonotonicStreaks {
  /** Total inter-cue gaps in the series (= cuesFired - 1 for shows with
   *  >= 1 cue, after junk-firedAt filter). >= 0. */
  count: number;
  /** Length of the longest strictly-increasing run, in gaps. >= 2 when
   *  any monotone run exists, else 0. (A length-1 run is just a single
   *  gap and conveys no direction, so we don't report it.) */
  longestIncreasingGaps: number;
  /** 0-based gap-index where the longest increasing run starts. Null
   *  when `longestIncreasingGaps === 0`. */
  longestIncreasingStartIndex: number | null;
  /** Length of the longest strictly-decreasing run, in gaps. Same shape
   *  as `longestIncreasingGaps`. */
  longestDecreasingGaps: number;
  /** 0-based gap-index where the longest decreasing run starts. Null
   *  when `longestDecreasingGaps === 0`. */
  longestDecreasingStartIndex: number | null;
}

/**
 * Compute monotonic pacing streaks for a show log. Pure — same log
 * always returns the same struct.
 *
 * @param log  the show log to analyze
 *
 * Invariants worth pinning down (the smoke tests do):
 *   - Empty log → count=0, both run-lengths 0, both start indices null.
 *   - Marker-only log → same as empty.
 *   - 1 cue → count=0, both runs 0.
 *   - 2 cues → count=1; both runs 0 (a single gap has no neighbor to
 *     compare against — no run of length >= 2 is possible).
 *   - All-equal gaps → both runs 0 (strict monotonicity required).
 *   - Monotone-growing (e.g. [1,2,3,4,5]) → longestIncreasingGaps=5,
 *     longestIncreasingStartIndex=0; longestDecreasingGaps=0.
 *   - Monotone-shrinking → mirror.
 *   - Mixed series: first occurrence wins on ties, mirroring v1.45.
 *   - Out-of-order persisted entries are sorted by firedAt before the
 *     gap walk.
 *   - Junk firedAt (NaN / non-finite / negative) entries are filtered.
 */
export function pacingMonotonicStreaks(log: ShowLog): PacingMonotonicStreaks {
  const empty: PacingMonotonicStreaks = {
    count: 0,
    longestIncreasingGaps: 0,
    longestIncreasingStartIndex: null,
    longestDecreasingGaps: 0,
    longestDecreasingStartIndex: null,
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  // Same defensive pre-pass as pacingThirds: cue-only, junk-firedAt
  // filtered, sorted ascending.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) return empty;
  cues.sort((a, b) => a.firedAt - b.firedAt);

  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  return pacingMonotonicStreaksFromGaps(gaps);
}

/**
 * Per-gap-pool variant of {@link pacingMonotonicStreaks}. Takes a
 * precomputed gap series instead of a {@link ShowLog} so callers can
 * reuse the same math without rebuilding the cue filter / sort
 * pipeline. The {@link pacingMonotonicStreaks} wrapper above delegates
 * here after its filter/sort pre-pass — both surfaces produce identical
 * numbers on identical gap pools.
 */
export function pacingMonotonicStreaksFromGaps(gaps: number[]): PacingMonotonicStreaks {
  const empty: PacingMonotonicStreaks = {
    count: 0,
    longestIncreasingGaps: 0,
    longestIncreasingStartIndex: null,
    longestDecreasingGaps: 0,
    longestDecreasingStartIndex: null,
  };

  if (!Array.isArray(gaps) || gaps.length === 0) return empty;
  const n = gaps.length;
  if (n < 2) {
    // Single-gap series — count=1 but no monotone run is possible.
    return { ...empty, count: n };
  }

  // Walk pairwise. Track the running streak in each polarity (length in
  // gap-units, including the seed gap), the start-index of the running
  // streak, and the best-so-far for each polarity. On a polarity flip
  // (or a flat pair, which ends both), the running streak ends; we
  // compare it against best and reset.
  //
  // Tie-break is first occurrence: we use strict > when comparing a
  // running streak against the running best, so an earlier streak of
  // equal length wins (the later one never overwrites it). Matches
  // densityRunLengths / topLongestGaps / pacingThirds tie-break exactly.
  let incBest = 0;
  let incBestStart: number | null = null;
  let decBest = 0;
  let decBestStart: number | null = null;

  // Running state — a streak's "length" is the number of gaps it
  // includes. Initialize to 1 (the seed gap at index 0); the loop
  // extends from there.
  let incRun = 1;
  let incRunStart = 0;
  let decRun = 1;
  let decRunStart = 0;

  for (let i = 1; i < n; i++) {
    const prev = gaps[i - 1];
    const cur = gaps[i];
    if (cur > prev) {
      // Strictly-increasing pair — extend the increasing run, close +
      // reset the decreasing run.
      incRun += 1;
      if (decRun > decBest) {
        decBest = decRun;
        decBestStart = decRunStart;
      }
      decRun = 1;
      decRunStart = i;
    } else if (cur < prev) {
      // Strictly-decreasing pair — mirror.
      decRun += 1;
      if (incRun > incBest) {
        incBest = incRun;
        incBestStart = incRunStart;
      }
      incRun = 1;
      incRunStart = i;
    } else {
      // Flat pair — ends both polarities. The current gap becomes the
      // seed of new (length-1) runs on both axes; subsequent comparisons
      // will extend whichever direction the next pair takes.
      if (incRun > incBest) {
        incBest = incRun;
        incBestStart = incRunStart;
      }
      if (decRun > decBest) {
        decBest = decRun;
        decBestStart = decRunStart;
      }
      incRun = 1;
      incRunStart = i;
      decRun = 1;
      decRunStart = i;
    }
  }
  // Final flush — the trailing gap might be the tail of the longest run
  // of either polarity, in which case the in-loop close hasn't fired.
  if (incRun > incBest) {
    incBest = incRun;
    incBestStart = incRunStart;
  }
  if (decRun > decBest) {
    decBest = decRun;
    decBestStart = decRunStart;
  }

  // A length-1 "run" is just a single gap with no neighbor in the same
  // direction — it conveys no direction at all, so we only report runs
  // of length >= 2. This collapses the all-flat / all-zero-gap edge
  // case (where every running-best is 1) into clean zeros.
  const incReport = incBest >= 2 ? incBest : 0;
  const decReport = decBest >= 2 ? decBest : 0;

  return {
    count: n,
    longestIncreasingGaps: incReport,
    longestIncreasingStartIndex: incReport === 0 ? null : incBestStart,
    longestDecreasingGaps: decReport,
    longestDecreasingStartIndex: decReport === 0 ? null : decBestStart,
  };
}

// ---------------------------------------------------------------------------
// v1.50 — Pacing inflection points.
//
// The pacing-direction family so far speaks at three resolutions:
//   - aggregate (pacingTrend / pacingHalves / pacingThirds): one or two
//     numbers summarizing the show's overall directional shape.
//   - sustained-run (v1.46 pacingMonotonicStreaks): the longest unbroken
//     push in either direction — captures *one* clean stretch of
//     directional motion.
//
// What's still missing is the *count* of direction changes themselves.
// pacingMonotonicStreaks tells you the longest unbroken run; it doesn't tell
// you how many runs there are. Two shows with identical longest-streak
// numbers can have very different micro-patterns: one might oscillate
// constantly (peak / valley / peak / valley...), the other might hold steady
// for a long stretch and then have one big push. The aggregate metrics blur
// both into similar averages; the streak metric only catches the longest
// push in each direction, not the count of pushes.
//
// `pacingInflections` walks the gap series and counts the local extrema:
//   - a *peak* at gap-index i: gaps[i-1] < gaps[i] > gaps[i+1]
//     (the operator's pacing slowed into i, then sped back up — a "long
//      breath" in the show)
//   - a *valley* at gap-index i: gaps[i-1] > gaps[i] < gaps[i+1]
//     (the operator's pacing tightened into i, then loosened again — a
//      "quick burst" in the show)
//
// Equality (a flat pair) is NOT an inflection — it's a non-direction, the
// same way it ends both polarities of a monotonic streak. This keeps the
// definition consistent with v1.46's strict-monotonicity rule: a series
// like [5, 5, 5, 5] has zero peaks and zero valleys (no direction changes
// at all), and a series like [5, 6, 6, 5] has zero peaks (the equal pair
// in the middle defeats the strict comparison required to call index 1 or
// index 2 a peak). If we softened to non-strict comparisons, every flat
// stretch would become a long sequence of bogus inflections — which is the
// opposite of what an operator wants when scanning for "how often did
// pacing actually shift".
//
// Endpoints (gaps[0] and gaps[n-1]) cannot be peaks or valleys — they only
// have one neighbor each, so the pairwise comparison is undefined. The
// peak/valley count is therefore always over the *interior* gap indices
// (1..n-2), and the maximum possible inflectionCount for a series of n
// gaps is n - 2 (every interior position alternating peak/valley).
//
// Tie-break for index lists is first-occurrence (earliest gap-index wins
// when emitted in order), matching the v1.23 / v1.25 / v1.26 / v1.28 /
// v1.30 / v1.31 / v1.45 / v1.46 picker conventions exactly. The lists are
// emitted sorted ascending so a downstream UI can render the markers in
// chronological order without re-sorting.
//
// All math is pure: same log → same struct. No Date.now() reads. Defends
// against junk firedAt the same way the rest of showStats does.
// ---------------------------------------------------------------------------

/**
 * Output of {@link pacingInflections}. Always present (never absent on the
 * type) so downstream consumers can cell-render the object without existence
 * checks. Zero counts + empty index arrays are the well-defined "no
 * inflection in the series" sentinel — distinguishable from the
 * 'insufficient' bucket of pacingTrend / pacingHalves / pacingThirds because
 * inflection-counting is well-defined for any gap count >= 1 (it just
 * collapses to zero when there's no interior gap to be a candidate, or
 * when no interior gap is a strict local extremum).
 */
export interface PacingInflections {
  /** Total inter-cue gaps in the series (= cuesFired - 1 for shows with
   *  >= 1 cue, after junk-firedAt filter). >= 0. */
  count: number;
  /** Number of strict local maxima — gap-indices i where
   *  gaps[i-1] < gaps[i] > gaps[i+1]. The operator's pacing slowed into i
   *  then sped back up. >= 0; at most floor((count - 1) / 2) (peaks and
   *  valleys must alternate in the strict-inequality regime). */
  peakCount: number;
  /** Number of strict local minima — gap-indices i where
   *  gaps[i-1] > gaps[i] < gaps[i+1]. The operator's pacing tightened into
   *  i then loosened again. >= 0; same alternation bound as peakCount. */
  valleyCount: number;
  /** Total inflections = peakCount + valleyCount. Single number for an
   *  at-a-glance "how often did pacing shift gears?" read; the per-polarity
   *  counts above let a downstream consumer break it down. */
  inflectionCount: number;
  /** 0-based gap-indices of every peak, sorted ascending. Empty when
   *  peakCount === 0. */
  peakIndices: number[];
  /** 0-based gap-indices of every valley, sorted ascending. Empty when
   *  valleyCount === 0. */
  valleyIndices: number[];
}

/**
 * Compute pacing inflection points for a show log. Pure — same log
 * always returns the same struct.
 *
 * @param log  the show log to analyze
 *
 * Invariants worth pinning down (the v1.50 verifier does):
 *   - Empty log → count=0, both polarity counts 0, both index arrays empty.
 *   - Marker-only log → same as empty (markers are filtered out).
 *   - 1 cue → count=0 (no gaps); peak/valley counts 0.
 *   - 2 cues → count=1 (one gap, no interior position); peak/valley 0.
 *   - 3 cues → count=2 (two gaps, no interior position — endpoints don't
 *     count); peak/valley 0.
 *   - 4 cues → count=3 (three gaps, one interior position at index 1);
 *     peak/valley counts up to 1 each, mutually exclusive at a single
 *     interior position.
 *   - All-equal gaps (e.g. [5,5,5,5]) → 0 peaks, 0 valleys (strict
 *     monotonicity ends both polarities at every flat pair).
 *   - Strictly-monotone gaps (e.g. [1,2,3,4,5]) → 0 peaks, 0 valleys
 *     (no direction change anywhere in the interior).
 *   - Pure peak fixture (e.g. [1,5,1]) → 1 peak at index 1, 0 valleys.
 *   - Pure valley fixture (e.g. [5,1,5]) → 0 peaks, 1 valley at index 1.
 *   - Alternating fixture (e.g. [1,5,1,5,1]) → peaks at indices 1,3;
 *     valleys at index 2. Order in the emitted index lists is ascending.
 *   - Out-of-order persisted entries are sorted by firedAt before the
 *     inflection walk.
 *   - Junk firedAt (NaN / non-finite / negative) entries are filtered.
 */
export function pacingInflections(log: ShowLog): PacingInflections {
  const empty: PacingInflections = {
    count: 0,
    peakCount: 0,
    valleyCount: 0,
    inflectionCount: 0,
    peakIndices: [],
    valleyIndices: [],
  };

  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }

  // Same defensive pre-pass as pacingThirds / pacingMonotonicStreaks: cue-
  // only, junk-firedAt filtered, sorted ascending.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) return empty;
  cues.sort((a, b) => a.firedAt - b.firedAt);

  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  return pacingInflectionsFromGaps(gaps);
}

/**
 * Per-gap-pool variant of {@link pacingInflections}. Takes a precomputed
 * gap series instead of a {@link ShowLog} so callers (per-section
 * extension to {@link sectionStats}) can reuse the same math without
 * rebuilding the cue filter / sort pipeline. The {@link pacingInflections}
 * wrapper above delegates here after its filter/sort pre-pass — both
 * surfaces produce identical numbers on identical gap pools.
 */
export function pacingInflectionsFromGaps(gaps: number[]): PacingInflections {
  const empty: PacingInflections = {
    count: 0,
    peakCount: 0,
    valleyCount: 0,
    inflectionCount: 0,
    peakIndices: [],
    valleyIndices: [],
  };

  if (!Array.isArray(gaps) || gaps.length === 0) return empty;
  const n = gaps.length;
  // We need at least one interior position (n >= 3) for any peak / valley
  // to be possible; below that, count is reported but the polarity counts
  // and index lists collapse to zero / empty.
  if (n < 3) {
    return { ...empty, count: n };
  }

  // Walk interior positions (1..n-2) once, classifying each as peak,
  // valley, or neither. Strict comparisons on both sides are required —
  // an equality on either neighbor disqualifies the position (consistent
  // with v1.46 monotonic streaks ending at flat pairs).
  const peakIndices: number[] = [];
  const valleyIndices: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    const prev = gaps[i - 1];
    const cur = gaps[i];
    const next = gaps[i + 1];
    if (prev < cur && cur > next) {
      peakIndices.push(i);
    } else if (prev > cur && cur < next) {
      valleyIndices.push(i);
    }
    // else: monotone-through (prev<cur<next or prev>cur>next), or one
    // side equal — not a strict local extremum. No-op.
  }

  return {
    count: n,
    peakCount: peakIndices.length,
    valleyCount: valleyIndices.length,
    inflectionCount: peakIndices.length + valleyIndices.length,
    // Walk order is ascending by construction, so no sort needed. The
    // arrays are returned freshly-allocated each call so a downstream
    // consumer can mutate them (e.g. slice for top-N) without affecting
    // a future call's output — the helper has no internal cache.
    peakIndices,
    valleyIndices,
  };
}

// ---------------------------------------------------------------------------
// v1.51 — Pacing oscillation index (normalized inflection rate).
//
// v1.50's `pacingInflections` answers "how many times did pacing actually
// change direction?" — a raw integer count of strict local extrema in the
// inter-cue gap series. The raw count is useful, but it's also length-
// sensitive: a 50-cue show with 8 inflections and a 10-cue show with 5
// inflections look comparable on the headline number even though the
// 10-cue show oscillated almost as much as it possibly could and the
// 50-cue show held steady most of the night.
//
// `pacingOscillationIndex` closes that gap with a normalized 0..1 ratio:
// observed inflections divided by the maximum possible inflections for a
// gap series of that length. The math falls naturally out of the strict-
// monotonicity rule from v1.50: peaks and valleys must alternate, but a
// peak CAN sit adjacent to a valley (the strict alternation regime). So
// every one of the (count - 2) interior positions can be an extremum
// simultaneously when the gap series fully alternates — e.g. [1,9,1,9,1]
// has 3 interior positions (1, 2, 3) all of which are strict extrema
// (peak, valley, peak), so max = 3 = count - 2. The formula is therefore
// `max(0, count - 2)` for a series of `count` gaps: 0 for count < 3
// (no interior position), count - 2 for count >= 3.
//
// Reading the index:
//   - 0.00              = pacing held its direction throughout (monotone or flat)
//   - 0.20–0.50         = a few direction changes (mixed pacing)
//   - 0.70–1.00         = pacing flipped direction at nearly every interior gap
//
// Classification gates: the buckets are `monotone` (rate < 0.20),
// `oscillatory` (rate > 0.70), and `mixed` (everything in between), with
// `insufficient` reserved for the no-interior-position case (count < 3,
// where `maxPossibleInflections === 0`). The 0.20 / 0.70 thresholds are
// chosen to give a generous "mostly steady" floor and a generous "mostly
// flipping" ceiling — operators don't reach for this metric to hair-split
// 0.45 vs 0.50, they reach for it to read the pacing's shape at a glance.
//
// Companion field: `meanGapsBetweenInflections` = count / inflectionCount,
// reported as a complementary "average run length between direction
// changes" reading. Null when `inflectionCount === 0` (no inflections to
// average between). A 50-cue show with 4 inflections reads `12.5 gaps
// between direction changes`, which is the operator-friendly reframing of
// "rate = 0.16, monotone".
//
// Pure-of-helper-input: takes the {@link PacingInflections} struct (which
// itself is pure-of-log) so callers that already have the struct from
// v1.50 don't redo the gap walk. The {@link pacingOscillationIndex}
// wrapper takes a log directly for callers that haven't computed
// inflections yet.
// ---------------------------------------------------------------------------

/**
 * Classification bucket for the pacing oscillation index. The buckets are
 * intentionally coarse so an operator reading a single badge can spot the
 * show's micro-pattern shape at a glance — `monotone` means pacing held its
 * direction, `oscillatory` means pacing flipped direction repeatedly, and
 * `mixed` is everywhere in between. `insufficient` covers logs where the
 * gap series is too short to host any inflection (count < 3, so
 * `maxPossibleInflections === 0` and the rate is undefined).
 */
export type PacingOscillationDirection =
  | 'monotone'
  | 'mixed'
  | 'oscillatory'
  | 'insufficient';

/**
 * Output of {@link pacingOscillationIndex} / {@link pacingOscillationIndexFromInflections}.
 * Always present (never absent on the type) so a downstream consumer can
 * cell-render the object without existence checks. Numeric fields collapse
 * to null in the `insufficient` bucket where the rate is undefined; the
 * `direction` bucket is always populated.
 */
export interface PacingOscillationIndex {
  /** Inter-cue gap count (mirrors {@link PacingInflections.count}). >= 0. */
  count: number;
  /** Total inflections (mirrors {@link PacingInflections.inflectionCount}). >= 0. */
  inflectionCount: number;
  /**
   * Theoretical maximum inflections for this gap count: `max(0, count - 2)`.
   * Every interior position (1..count-2) can simultaneously be a strict
   * extremum when the gap series fully alternates. Zero when count < 3.
   */
  maxPossibleInflections: number;
  /**
   * Normalized oscillation rate in [0, 1]: inflectionCount /
   * maxPossibleInflections. Null when `maxPossibleInflections === 0`
   * (rate is undefined for too-short logs).
   */
  rate: number | null;
  /**
   * Average number of inter-cue gaps between consecutive inflections:
   * count / inflectionCount. Null when `inflectionCount === 0` (no
   * inflections to average between). The operator-friendly reframing of
   * a low rate as a "run length" — a 50-cue show with 4 inflections
   * reports 12.5, which reads as "pacing held its direction for ~12 gaps
   * at a stretch on average".
   */
  meanGapsBetweenInflections: number | null;
  /** Classification bucket. See {@link PacingOscillationDirection}. */
  direction: PacingOscillationDirection;
}

/**
 * Threshold below which the oscillation rate classifies as `monotone`.
 * 0.20 chosen as a generous "mostly steady" floor — at this rate, only one
 * out of every five possible inflection positions actually flipped, which
 * an operator scanning the metric reads as "pacing held its direction
 * mostly". Override-able in the helper signature for tests.
 */
export const PACING_OSCILLATION_MONOTONE_RATE = 0.2;

/**
 * Threshold above which the oscillation rate classifies as `oscillatory`.
 * 0.70 chosen as a generous "mostly flipping" ceiling — at this rate,
 * seven out of every ten possible inflection positions actually flipped,
 * which an operator scanning the metric reads as "pacing changed direction
 * almost every gap". Override-able in the helper signature for tests.
 */
export const PACING_OSCILLATION_OSCILLATORY_RATE = 0.7;

/**
 * Compute the oscillation index from a precomputed {@link PacingInflections}
 * struct. Pure — same struct always returns the same result. Companion to
 * the log-based {@link pacingOscillationIndex} wrapper for callers that
 * already have the struct from v1.50 and don't want to redo the gap walk.
 *
 * @param infl  the inflection struct to score
 * @param monotoneRate  override the {@link PACING_OSCILLATION_MONOTONE_RATE}
 *   gate (e.g. for tests). Non-finite / out-of-[0, 1] values fall back to
 *   the default — same defensive posture as the rest of showStats.
 * @param oscillatoryRate  override the {@link PACING_OSCILLATION_OSCILLATORY_RATE}
 *   gate (e.g. for tests). Same fall-back rules as `monotoneRate`. If the
 *   override pair winds up with `oscillatory <= monotone`, both fall back
 *   to defaults — the buckets must be in increasing order to be meaningful.
 *
 * Invariants worth pinning down (the v1.51 verifier does):
 *   - Empty / 0-gap struct → count=0, max=0, rate=null, mean=null,
 *     direction='insufficient'.
 *   - 1-gap struct → count=1, max=0, rate=null, direction='insufficient'.
 *   - 2-gap struct → count=2, max=0, rate=null, direction='insufficient'.
 *   - 3-gap struct, 0 inflections → count=3, max=1, rate=0,
 *     direction='monotone'.
 *   - 3-gap struct, 1 inflection → rate=1, direction='oscillatory'.
 *   - 5-gap struct, 1 inflection → max=2, rate=0.5, direction='mixed'.
 *   - 5-gap struct, 2 inflections → rate=1, direction='oscillatory'.
 *   - 7-gap struct, 1 inflection → max=3, rate≈0.33, direction='mixed'.
 *   - meanGapsBetweenInflections is null iff inflectionCount === 0.
 *   - Threshold overrides clamp to defaults on junk and on
 *     `oscillatory <= monotone` violations.
 */
export function pacingOscillationIndexFromInflections(
  infl: PacingInflections,
  monotoneRate: number = PACING_OSCILLATION_MONOTONE_RATE,
  oscillatoryRate: number = PACING_OSCILLATION_OSCILLATORY_RATE,
): PacingOscillationIndex {
  // Defensive threshold fallback — junk overrides snap back to defaults so
  // a caller passing NaN / Infinity / out-of-[0,1] / inverted gates can't
  // poison the classifier. Same posture as `pacingTrend` /
  // `pacingHalves` / `pacingThirds` parameter handling.
  const monoOk = Number.isFinite(monotoneRate) && monotoneRate >= 0 && monotoneRate <= 1;
  const oscOk = Number.isFinite(oscillatoryRate) && oscillatoryRate >= 0 && oscillatoryRate <= 1;
  const mono = monoOk ? monotoneRate : PACING_OSCILLATION_MONOTONE_RATE;
  const osc = oscOk ? oscillatoryRate : PACING_OSCILLATION_OSCILLATORY_RATE;
  // Inverted-or-equal gates fall back to BOTH defaults so the classifier's
  // bucketing remains coherent.
  const monoFinal = osc > mono ? mono : PACING_OSCILLATION_MONOTONE_RATE;
  const oscFinal = osc > mono ? osc : PACING_OSCILLATION_OSCILLATORY_RATE;

  const count = infl?.count ?? 0;
  const inflectionCount = infl?.inflectionCount ?? 0;
  // Max possible inflections for a gap series of length `count`. Strict
  // alternation rule means every one of the (count - 2) interior positions
  // can simultaneously be an extremum when the series fully alternates
  // (e.g. [1,9,1,9,1] → 3 interior positions, all strict extrema). So
  // max = max(0, count - 2): zero for count < 3 (no interior position),
  // count - 2 otherwise.
  const maxPossible = count >= 3 ? count - 2 : 0;

  if (maxPossible === 0) {
    return {
      count,
      inflectionCount,
      maxPossibleInflections: 0,
      rate: null,
      meanGapsBetweenInflections:
        inflectionCount > 0 ? count / inflectionCount : null,
      direction: 'insufficient',
    };
  }

  const rate = inflectionCount / maxPossible;
  let direction: PacingOscillationDirection;
  if (rate < monoFinal) direction = 'monotone';
  else if (rate > oscFinal) direction = 'oscillatory';
  else direction = 'mixed';

  return {
    count,
    inflectionCount,
    maxPossibleInflections: maxPossible,
    rate,
    meanGapsBetweenInflections:
      inflectionCount > 0 ? count / inflectionCount : null,
    direction,
  };
}

/**
 * Compute the oscillation index for a show log. Convenience wrapper around
 * {@link pacingOscillationIndexFromInflections} for callers that have a
 * raw log rather than a {@link PacingInflections} struct. Pure — same log
 * always returns the same result.
 */
export function pacingOscillationIndex(
  log: ShowLog,
  monotoneRate: number = PACING_OSCILLATION_MONOTONE_RATE,
  oscillatoryRate: number = PACING_OSCILLATION_OSCILLATORY_RATE,
): PacingOscillationIndex {
  return pacingOscillationIndexFromInflections(
    pacingInflections(log),
    monotoneRate,
    oscillatoryRate,
  );
}

/**
 * Companion formatter for the oscillation rate. Renders the [0, 1] ratio
 * as a 2-decimal value, em-dash for null/junk, mirroring `fmtCv`'s
 * vocabulary so a reader sees the same number formatting across both
 * dimensionless ratio surfaces.
 */
export function fmtOscillationRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '—';
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) return '—';
  return rate.toFixed(2);
}

// ---------------------------------------------------------------------------
// v1.53 — Lag-1 autocorrelation of inter-cue gaps.
//
// v1.51's `pacingOscillationIndex` answers "how often did pacing change
// direction?" — a normalized rate of strict local extrema in the gap series.
// What it CANNOT see is *magnitude correlation*: a show where a 30s gap is
// always followed by another long gap (and a 5s gap is always followed by
// another short gap) reads as monotone-or-mixed on oscillation but is
// strongly clustered on lag-1 autocorrelation. Conversely, a show where a
// long gap is always followed by a short gap (long-short-long-short) reads
// as oscillatory on the v1.51 metric, but the lag-1 autocorrelation tells
// us *whether the pattern is regular* — strong negative correlation means
// the alternation is predictable; near-zero means the direction flips are
// independent of magnitude.
//
// This is the linear-statistical complement to the strict-monotonicity
// counting v1.46/v1.50/v1.51 do. Together, the two lenses describe both
// the *shape* of pacing (how many direction changes, how often) and the
// *predictability* of pacing (how strongly does the previous gap forecast
// the next).
//
// Math: standard Pearson lag-1 serial correlation on the inter-cue gap
// series g[0..n-1]:
//
//   mean = (1/n) * Σ g[i]
//   denom = Σ (g[i] - mean)²              for i = 0..n-1
//   numer = Σ (g[i] - mean) * (g[i+1] - mean)   for i = 0..n-2
//   r₁ = numer / denom
//
// Range is [-1, 1] in the limit. r₁ > 0 means consecutive gaps tend to be
// on the same side of the mean (long-after-long, short-after-short =
// "clustering"). r₁ < 0 means they tend to alternate ("alternating"). r₁ ≈ 0
// means the previous gap doesn't forecast the next ("independent").
//
// Defined when:
//   - count >= 2 (need at least two gaps for any pair to exist)
//   - denom > 0 (at least two distinct gap values; a flat-pacing show with
//     all gaps equal has zero variance and the correlation is undefined)
//
// Below either threshold, direction='insufficient' and r=null. Single-gap
// and zero-gap logs collapse trivially; a multi-gap log where every gap is
// identical (a metronomic show) is also classified 'insufficient' rather
// than synthesizing a 0/0 → NaN read.
//
// Classification (the same coarse-bucket philosophy as v1.51):
//   - 'alternating'  : r < -0.30   (long ↔ short alternation pattern)
//   - 'independent'  : -0.30 ≤ r ≤ +0.30   (no meaningful correlation)
//   - 'clustering'   : r > +0.30   (long-cluster, short-cluster pattern)
//   - 'insufficient' : count < 2 or denom === 0
//
// Pure helper (`pacingAutocorrelation(log)`) wraps the gap-extraction
// pipeline with the same cue-only / junk-firedAt / sort-ascending defensive
// pre-pass as `pacingInflections` / `pacingThirds` / `pacingMonotonicStreaks`.
// Companion `pacingAutocorrelationFromGaps(gaps)` lets per-section callers
// reuse the math without redoing the gap walk — same shape as the v1.50
// `pacingInflectionsFromGaps` companion.
// ---------------------------------------------------------------------------

/**
 * Classification bucket for the pacing lag-1 autocorrelation. Buckets are
 * intentionally coarse so an operator reading a single badge can spot the
 * predictability shape of pacing at a glance — `clustering` means long gaps
 * predict more long gaps (and short predict short), `alternating` means a
 * long gap predicts a short gap (and vice-versa), `independent` means the
 * previous gap doesn't predict the next, and `insufficient` covers logs
 * too short or too flat to score.
 */
export type PacingAutocorrelationDirection =
  | 'alternating'
  | 'independent'
  | 'clustering'
  | 'insufficient';

/**
 * Output of {@link pacingAutocorrelation} / {@link pacingAutocorrelationFromGaps}.
 * Always present (never absent on the type) so a downstream consumer can
 * cell-render the object without existence checks. The numeric `r` field is
 * null in the `insufficient` bucket where the correlation is undefined.
 */
export interface PacingAutocorrelation {
  /** Inter-cue gap count. >= 0. */
  count: number;
  /**
   * Number of consecutive gap pairs the correlation is computed over:
   * `max(0, count - 1)`. Zero when count < 2 (no pair exists).
   */
  pairCount: number;
  /**
   * Lag-1 Pearson serial correlation of the gap series, in [-1, 1] in the
   * limit. Null when `count < 2` or `denom === 0` (flat-pacing show with no
   * variance — correlation is undefined).
   */
  r: number | null;
  /** Classification bucket. See {@link PacingAutocorrelationDirection}. */
  direction: PacingAutocorrelationDirection;
}

/**
 * Threshold below which the correlation classifies as `alternating`.
 * -0.30 chosen as a generous "real anti-correlation" floor — at this level,
 * the previous gap is meaningfully informative about the next, and the
 * relationship is consistently oppositional. Override-able in the helper
 * signature for tests.
 */
export const PACING_AUTOCORRELATION_ALTERNATING_R = -0.3;

/**
 * Threshold above which the correlation classifies as `clustering`.
 * +0.30 chosen as a generous "real positive correlation" ceiling — at this
 * level, the previous gap is meaningfully informative about the next, and
 * the relationship is consistently aligned. Override-able in the helper
 * signature for tests.
 */
export const PACING_AUTOCORRELATION_CLUSTERING_R = 0.3;

/**
 * Compute the lag-1 autocorrelation from a precomputed gap series. Pure —
 * same series always returns the same result. Companion to the log-based
 * {@link pacingAutocorrelation} wrapper for callers that already have the
 * gap series.
 *
 * @param gaps  the gap series to score
 * @param alternatingR  override the {@link PACING_AUTOCORRELATION_ALTERNATING_R}
 *   gate (e.g. for tests). Non-finite / out-of-[-1, 0] values fall back to
 *   the default — same defensive posture as the rest of showStats.
 * @param clusteringR  override the {@link PACING_AUTOCORRELATION_CLUSTERING_R}
 *   gate. Non-finite / out-of-[0, 1] values fall back to the default. If the
 *   override pair winds up with `clustering <= alternating` (inverted gates),
 *   both fall back to defaults.
 *
 * Invariants worth pinning down (the v1.53 verifier does):
 *   - Empty gap series → count=0, pairCount=0, r=null,
 *     direction='insufficient'.
 *   - 1-gap series → count=1, pairCount=0, r=null,
 *     direction='insufficient'.
 *   - All-equal gaps (e.g. [5, 5, 5, 5]) → r=null (zero variance),
 *     direction='insufficient'.
 *   - Strictly alternating series with two distinct values
 *     (e.g. [1, 9, 1, 9, 1]) → r near -1, direction='alternating'.
 *   - Strictly clustering series (e.g. [1, 1, 1, 9, 9, 9]) → r > +0.30,
 *     direction='clustering'.
 *   - Independent / random-looking series → |r| < 0.30,
 *     direction='independent'.
 */
export function pacingAutocorrelationFromGaps(
  gaps: number[],
  alternatingR: number = PACING_AUTOCORRELATION_ALTERNATING_R,
  clusteringR: number = PACING_AUTOCORRELATION_CLUSTERING_R,
): PacingAutocorrelation {
  // Defensive threshold fallback — junk overrides snap back to defaults so
  // a caller passing NaN / Infinity / out-of-range / inverted gates can't
  // poison the classifier. Same posture as `pacingOscillationIndexFromInflections`.
  const altOk =
    Number.isFinite(alternatingR) && alternatingR >= -1 && alternatingR <= 0;
  const clusOk =
    Number.isFinite(clusteringR) && clusteringR >= 0 && clusteringR <= 1;
  const altRaw = altOk ? alternatingR : PACING_AUTOCORRELATION_ALTERNATING_R;
  const clusRaw = clusOk ? clusteringR : PACING_AUTOCORRELATION_CLUSTERING_R;
  // Inverted-or-equal gates fall back to BOTH defaults so the classifier's
  // bucketing remains coherent. The intended ordering is alt < 0 < clus.
  const altFinal =
    clusRaw > altRaw ? altRaw : PACING_AUTOCORRELATION_ALTERNATING_R;
  const clusFinal =
    clusRaw > altRaw ? clusRaw : PACING_AUTOCORRELATION_CLUSTERING_R;

  if (!Array.isArray(gaps) || gaps.length === 0) {
    return { count: 0, pairCount: 0, r: null, direction: 'insufficient' };
  }
  const count = gaps.length;
  if (count < 2) {
    return { count, pairCount: 0, r: null, direction: 'insufficient' };
  }
  const pairCount = count - 1;

  // Mean of the gap series.
  let sum = 0;
  for (let i = 0; i < count; i++) sum += gaps[i];
  const mean = sum / count;

  // Pearson lag-1 numerator and denominator. Single pass for the
  // denominator over all i; numerator over consecutive pairs.
  let denom = 0;
  let numer = 0;
  for (let i = 0; i < count; i++) {
    const di = gaps[i] - mean;
    denom += di * di;
    if (i < count - 1) {
      const dj = gaps[i + 1] - mean;
      numer += di * dj;
    }
  }

  // Zero-variance flat-pacing show — correlation is undefined. We classify
  // as 'insufficient' rather than coercing to 0, because "flat" is a
  // distinct phenomenon from "uncorrelated" (which is what r=0 reads as).
  if (denom === 0) {
    return { count, pairCount, r: null, direction: 'insufficient' };
  }

  const r = numer / denom;
  let direction: PacingAutocorrelationDirection;
  if (r < altFinal) direction = 'alternating';
  else if (r > clusFinal) direction = 'clustering';
  else direction = 'independent';

  return { count, pairCount, r, direction };
}

/**
 * Compute the lag-1 autocorrelation of inter-cue gaps for a show log.
 * Convenience wrapper that does the same defensive pre-pass as
 * {@link pacingInflections} (cue-only filter, junk-firedAt rejection,
 * ascending sort) before delegating the math to
 * {@link pacingAutocorrelationFromGaps}. Pure — same log always returns
 * the same result.
 */
export function pacingAutocorrelation(
  log: ShowLog,
  alternatingR: number = PACING_AUTOCORRELATION_ALTERNATING_R,
  clusteringR: number = PACING_AUTOCORRELATION_CLUSTERING_R,
): PacingAutocorrelation {
  const empty: PacingAutocorrelation = {
    count: 0,
    pairCount: 0,
    r: null,
    direction: 'insufficient',
  };
  if (!log || !Array.isArray(log.entries) || log.entries.length === 0) {
    return empty;
  }
  // Same defensive pre-pass as pacingInflections / pacingThirds: cue-only,
  // junk-firedAt filtered, sorted ascending.
  const cues: ShowLogEntry[] = [];
  for (const e of log.entries) {
    if (
      !e ||
      typeof e.firedAt !== 'number' ||
      !Number.isFinite(e.firedAt) ||
      e.firedAt < 0
    ) {
      continue;
    }
    if (e.kind === 'cue') cues.push(e);
  }
  if (cues.length < 2) return empty;
  cues.sort((a, b) => a.firedAt - b.firedAt);

  const n = cues.length - 1;
  const gaps: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    gaps[i] = Math.max(0, cues[i + 1].firedAt - cues[i].firedAt);
  }

  return pacingAutocorrelationFromGaps(gaps, alternatingR, clusteringR);
}

/**
 * Companion formatter for the autocorrelation coefficient. Renders the
 * [-1, 1] correlation as a signed 2-decimal value (e.g. `+0.42`, `-0.78`),
 * em-dash for null/junk. Always emits the explicit sign so a reader doesn't
 * have to second-guess whether `0.42` is positive or unsigned.
 */
export function fmtAutocorrelation(r: number | null | undefined): string {
  if (r === null || r === undefined) return '—';
  if (typeof r !== 'number' || !Number.isFinite(r)) return '—';
  // Clip-display only: the math itself stays unrounded in the typed model.
  // A small +0.00 should render as "+0.00", -0.00 as "+0.00" (we treat the
  // floating-point negative zero as positive in display to avoid the
  // confusing `-0.00` token, but only after the toFixed pass).
  const fixed = r.toFixed(2);
  if (fixed === '-0.00') return '+0.00';
  if (fixed.charAt(0) === '-') return fixed;
  return `+${fixed}`;
}
