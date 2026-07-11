// Show Mode — operator-facing live-show view.
//
// The Cues tab is the *editor* for the cue list — table layout, in-place
// rename, drag-to-reorder, follow-time inputs. Show Mode is the *runner*:
// during the actual show, the operator wants none of that. They want a
// single high-contrast surface that answers three questions at distance:
//
//   1. What did I just fire?           (last-fired cue, dim)
//   2. What's loaded right now?        (the armed/next cue, OVERSIZED)
//   3. What's after that?              (preview of the cue after armed)
//
// Plus the show clock — big enough to read across a darkened FOH desk —
// and a single GO button you can hit without aiming.
//
// Implementation notes:
//   - Spacebar GO is wired in AppShell (it already handled the Cues tab;
//     we extended the predicate to include 'show').
//   - We hide the docked FaderBank on this tab via AppShell so the layout
//     can stretch corner-to-corner.
//   - All state is read from the existing store — no model changes.
//   - The clock ticks at 10Hz here (fmtClock includes tenths-of-a-second
//     precision) since this is the engineer's primary clock readout.
//   - Auto-follow countdown is computed inline (mirrors CuesView's logic)
//     so the operator can see how long until the next auto-fire without
//     having to flip back to the Cues tab.

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import {
  computeShowElapsed,
  DEFAULT_MARKER_PRESETS,
  MARKER_PRESET_LABEL_MAX,
  MARKER_PRESET_MAX,
  nextNonSkippedCues,
  SHOW_LOOKAHEAD_MAX,
  SHOW_LOOKAHEAD_MIN,
} from '../../types/scene';
import { fmtClock } from '../../core/tempo';
import {
  computeRuntimeBudget,
  computeShowStats,
  fmtBudgetDelta,
  fmtGap,
  timeSinceLastFire,
} from '../../core/showStats';
import { colorHex } from '../common/colors';
import { categoryDividerLabel } from '../../core/cueSheet';
import { ShowSummaryModal } from './ShowSummaryModal';
import { CueJumper } from './CueJumper';
import type { Cue, ShowLogEntry } from '../../types/scene';

/** Inline-style helper for the colored stripe on a cue card. Returns an
 * empty object (no styling) when the cue has no color tag, so cards stay
 * looking identical to the pre-color-tag rendering for un-tagged cues. */
function cueStripe(cue: Cue | null | undefined): React.CSSProperties {
  if (!cue || !cue.color || cue.color === 'OFF') return {};
  return { boxShadow: `inset 5px 0 0 0 ${colorHex(cue.color)}` };
}

/**
 * Compact-ish duration formatter for the auto-follow countdown — same shape
 * as CuesView's fmtDur. Kept local so this view has no inbound dependency on
 * the cues view module (avoids a cycle if either ever imports the other).
 */
function fmtDur(ms: number): string {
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

export function ShowView() {
  const cueList = useStore((s) => s.cueList);
  const library = useStore((s) => s.library);
  const goNext = useStore((s) => s.goNext);
  const goPrev = useStore((s) => s.goPrev);
  const tempoBpm = useStore((s) => s.tempoBpm);
  const showClock = useStore((s) => s.showClock);
  const startShowClock = useStore((s) => s.startShowClock);
  const pauseShowClock = useStore((s) => s.pauseShowClock);
  const resetShowClock = useStore((s) => s.resetShowClock);
  const showLog = useStore((s) => s.showLog);
  const showPrefs = useStore((s) => s.showPrefs);
  const setShowLookahead = useStore((s) => s.setShowLookahead);
  const setShowTargetMs = useStore((s) => s.setShowTargetMs);
  const setMarkerPresets = useStore((s) => s.setMarkerPresets);
  const addShowMarker = useStore((s) => s.addShowMarker);
  const clearShowLog = useStore((s) => s.clearShowLog);
  const exportShowLogCsv = useStore((s) => s.exportShowLogCsv);
  const exportSectionStatsCsv = useStore((s) => s.exportSectionStatsCsv);
  const updateShowLogEntry = useStore((s) => s.updateShowLogEntry);
  const deleteShowLogEntry = useStore((s) => s.deleteShowLogEntry);

  // Show-log panel UI state. We keep it expanded by default during the
  // first show after a refresh — once the operator collapses it, the
  // collapsed state sticks for the rest of the session. The `expanded`
  // flag isn't persisted: a refresh boots back to "open" so the operator
  // immediately sees the run history and can decide whether to keep it.
  const [logExpanded, setLogExpanded] = useState(true);
  // Kind filter — segmented control above the rows. 'all' is the default
  // because the operator's most common ask is "show me everything that
  // happened tonight"; 'cues' / 'markers' are the surgical filters they
  // reach for when prepping a post-show debrief. Local-only state — the
  // filter shouldn't persist across page reloads, since a fresh boot is
  // typically the start of a new show and "everything" is the right view.
  const [logKindFilter, setLogKindFilter] = useState<'all' | 'cue' | 'marker'>('all');
  // Marker compose state — shown inline above the transport row when
  // the operator clicks "+ Marker". A cancel/save pair commits the row.
  const [markerDraft, setMarkerDraft] = useState<string | null>(null);
  // Marker-preset editor state (v1.22). Local-only because it's a UI mode,
  // not show state — refreshing should boot back to the chip row, not the
  // editor. `presetDraft` is a newline-separated buffer the operator types
  // into; on commit we split, clamp, and persist via setMarkerPresets so a
  // raw paste doesn't leave the persisted roster in an unclamped state.
  const [presetEditorOpen, setPresetEditorOpen] = useState(false);
  const [presetDraft, setPresetDraft] = useState<string>('');
  // Show Summary modal — comprehensive post-show breakdown with the cue
  // timeline, marker chronology, and pacing context. Triggered from the
  // Run Stats card so it's discoverable next to the live numbers, but
  // distinct from the inline panel (which is glance-able, not detailed).
  const [summaryOpen, setSummaryOpen] = useState(false);

  // Cue Jumper modal — focused cue-only quick-picker. Opens on the J key
  // or via the bottom-transport "Jump" button; arms a non-adjacent cue
  // without firing (Shift+Enter on a row fires immediately). Distinct from
  // the global Cmd-K palette: scoped to cues so there's no risk of
  // accidentally navigating to a channel mid-show, and one-key reachable
  // so an operator with one hand on the GO button can drive it.
  const [jumperOpen, setJumperOpen] = useState(false);

  // Single-letter operator hotkeys, scoped to the Show tab. We ignore the
  // event while typing in any input/textarea — including the marker compose
  // box that lives within this view — so a literal "m" / "j" in a cue note
  // never accidentally fires a shortcut. Modifier-key combos pass through to
  // the global handler in AppShell (⌘K, ⌘Z, etc.) since those have their own
  // semantics.
  //
  //   J         — open the Cue Jumper (focused cue-only quick-picker).
  //   M         — open the marker compose box. Type a label, Enter saves.
  //   Shift+M   — drop a quick "Marker" entry instantly, no compose step.
  //               Useful when an operator wants to bookmark a moment ("the
  //               crowd cheered HERE") without taking their eyes off the
  //               GO button. The default label can be edited later from
  //               the Show Log row's pencil action.
  useEffect(() => {
    function isEditable(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditable(e.target)) return;
      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setJumperOpen(true);
        return;
      }
      // Shift+M intentionally lands before the bare-M check — KeyboardEvent
      // reports `e.key === 'M'` (capital) when shift is held, but we don't
      // rely on that quirk for routing (key compares are case-insensitive
      // here) and instead read e.shiftKey explicitly so a CapsLock'd "m"
      // doesn't accidentally get routed to the instant-drop path.
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        if (e.shiftKey) {
          // Empty label collapses to "Marker" inside addShowMarker, so we
          // pass an empty string and let the store apply its default. The
          // call goes through useStore.getState() so the effect doesn't
          // need addShowMarker in its dep array — the store ref is stable
          // for the lifetime of the page.
          useStore.getState().addShowMarker('');
        } else {
          // Open the compose box. We don't unconditionally focus its
          // <input> here — React renders the input on the next frame, and
          // the input's autoFocus prop already handles focus on mount.
          setMarkerDraft('');
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function openMarker() {
    setMarkerDraft('');
  }
  function commitMarker() {
    if (markerDraft === null) return;
    addShowMarker(markerDraft);
    setMarkerDraft(null);
  }
  function cancelMarker() {
    setMarkerDraft(null);
  }
  // One-click drop from a preset chip. Distinct from openMarker→type→commit:
  // the operator already curated this label, so we shortcut straight to the
  // store action. We don't open the compose row at all — the panel stays
  // calm. The label travels through addShowMarker, which trims and falls
  // back to "Marker" on empty (won't happen here since the preset list is
  // already non-empty by clamp, but the defense matches everywhere else).
  function dropPresetMarker(label: string) {
    addShowMarker(label);
    // If the operator was mid-compose when they tapped a chip, dismiss the
    // compose row — they've already dropped what they wanted, and leaving
    // the row open invites a second drop they didn't ask for.
    setMarkerDraft(null);
  }
  // Open the preset editor with the persisted roster as the initial draft.
  // Newline-separated so a paste-from-anywhere flow works the same as
  // typing one entry per line.
  function openPresetEditor() {
    setPresetDraft(showPrefs.markerPresets.join('\n'));
    setPresetEditorOpen(true);
  }
  function commitPresetEditor() {
    // Split, push through clampMarkerPresets via the store. The clamp drops
    // empty lines, dedupes case-insensitively, truncates each label, and
    // caps the total count — so even a sloppy paste produces a clean
    // persisted roster. The split tolerates both \n and \r\n.
    const lines = presetDraft.split(/\r?\n/);
    setMarkerPresets(lines);
    setPresetEditorOpen(false);
  }
  function cancelPresetEditor() {
    setPresetEditorOpen(false);
  }
  // "Reset to defaults" affordance — useful when an engineer experimented
  // with a custom roster and wants to get back to the seeded list without
  // hand-typing each entry. Uses an in-place draft replace so the operator
  // can review the defaults before committing (they may want to add a
  // tour-specific label on top of the resets).
  function resetPresetEditorToDefaults() {
    setPresetDraft(DEFAULT_MARKER_PRESETS.join('\n'));
  }
  function exportLogToFile() {
    const text = exportShowLogCsv();
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // Filename with ISO date for sortability — operators often save logs
    // alongside session recordings, and a plain "show-log.csv" is too easy
    // to clobber across multiple performances on the same day.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `mixme-show-log-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  /**
   * Section CSV download — companion to the per-cue show-log export.
   * Emits one row per cue category (plus an "(unsectioned)" catch-all if
   * applicable) with cue counts, intra-section runtime, runtime fraction
   * of the whole show, and inter-cue gap stats. Same ISO-stamped filename
   * pattern as the show-log CSV so a folder of multi-day performance
   * exports stays self-sortable; distinct `-sections` suffix so the two
   * files never collide if both are downloaded back-to-back.
   */
  function exportSectionsToFile() {
    const text = exportSectionStatsCsv();
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `mixme-show-sections-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  function confirmClearLog() {
    if (showLog.entries.length === 0) return;
    if (
      window.confirm(
        `Clear ${showLog.entries.length} show-log ` +
          `entr${showLog.entries.length === 1 ? 'y' : 'ies'}? ` +
          `This is irreversible — export first if you want to keep them.`
      )
    ) {
      clearShowLog();
    }
  }

  // Recent log slice — newest first, capped to a small visible window when
  // the panel is collapsed, full list when expanded. Reversed once here so
  // the JSX doesn't re-do the work on every tick of the 10Hz timer. Filter
  // by kind first (since 'cue' / 'marker' may eliminate the entire visible
  // window) and only then apply the collapsed cap, so the operator always
  // sees the most-recent N items of *the filtered set*.
  const filteredLog = useMemo(() => {
    if (logKindFilter === 'all') return showLog.entries;
    return showLog.entries.filter((e) => e.kind === logKindFilter);
  }, [showLog.entries, logKindFilter]);
  const visibleLog = useMemo(() => {
    const rev = [...filteredLog].reverse();
    return logExpanded ? rev : rev.slice(0, 4);
  }, [filteredLog, logExpanded]);

  // Pre-computed counts power the segmented control's badges. These are
  // tiny linear scans on a bounded list (cap = 500), so memoizing once
  // here is plenty — the row component reads from `visibleLog`, not these.
  const cueCount = useMemo(
    () => showLog.entries.reduce((n, e) => n + (e.kind === 'cue' ? 1 : 0), 0),
    [showLog.entries]
  );
  const markerCount = showLog.entries.length - cueCount;

  // 10 Hz tick — drives both the show-clock tenths-of-second display and
  // the auto-follow countdown. We unconditionally tick while this view is
  // mounted because there's no useful "off" state for show mode: an
  // operator who's looking at this surface wants to see numbers move.
  const [, setNow] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setNow((n) => n + 1), 100);
    return () => window.clearInterval(id);
  }, []);

  const armedIdx = cueList.pointer;
  const armed = armedIdx >= 0 ? cueList.cues[armedIdx] : null;
  const lastFiredIdx = cueList.lastFired;
  const lastFired = lastFiredIdx >= 0 ? cueList.cues[lastFiredIdx] : null;

  // Look ahead past the armed cue for the "next next" preview, skipping
  // over cues marked Skip. Mirrors goNext()'s skip semantics so the
  // operator's mental model lines up with what GO actually fires.
  //
  // We compute one extra cue beyond the operator-configured lookahead
  // count so that the dedicated "On deck" card (which we keep visually
  // distinct from the Coming-Up list) and the lookahead panel below it
  // pull from the same single traversal — fewer chances for them to
  // disagree about skip semantics or off-by-ones.
  const lookaheadN = showPrefs.lookahead;
  const upcoming = useMemo(
    () => nextNonSkippedCues(cueList.cues, armedIdx, 1 + lookaheadN),
    [cueList.cues, armedIdx, lookaheadN]
  );
  const nextAfterArmed = upcoming.length > 0 ? upcoming[0] : null;
  /** Cues to render in the "Coming up" panel, after the on-deck preview. */
  const comingUp = upcoming.slice(1);

  // Auto-follow countdown — only meaningful when the just-fired cue has a
  // pending followMs and the pointer hasn't been advanced manually past it.
  let runningFollow: { remaining: number; total: number } | null = null;
  if (lastFired && lastFired.followMs && lastFired.followMs > 0 && armedIdx >= 0) {
    const firedAt = cueList.lastFiredAt ?? Date.now();
    const remaining = Math.max(0, lastFired.followMs - (Date.now() - firedAt));
    runningFollow = { remaining, total: lastFired.followMs };
  }

  const elapsed = computeShowElapsed(showClock, Date.now());
  const elapsedStr = fmtClock(elapsed);

  // Runtime budget — elapsed-vs-planned-target. Pure helper, recomputed each
  // render (which the 10Hz ticker drives). Returns 'idle' when the operator
  // hasn't set a target, in which case we hide the badge entirely so the
  // top strip doesn't grow visual chrome that doesn't apply to most shows.
  const budget = computeRuntimeBudget(elapsed, showPrefs.targetMs);

  // Target input scratch state — operator types into a "minutes" textbox.
  // We keep the in-progress text local so a half-typed "9" doesn't briefly
  // clamp the persisted target to 9ms before the operator finishes typing
  // "90". Committing on blur / Enter pushes to the store via setShowTargetMs.
  const targetMin = showPrefs.targetMs > 0
    ? Math.round(showPrefs.targetMs / 60_000)
    : 0;
  const [targetDraft, setTargetDraft] = useState<string>(
    targetMin > 0 ? String(targetMin) : ''
  );
  // Re-sync the draft when the persisted value changes from elsewhere
  // (loaded from disk, set via a future command palette action, etc.). We
  // only push the persisted minutes back into the draft when the draft is
  // not actively being edited — heuristic: the parsed draft equals the
  // persisted target. A live typing operator's draft won't match.
  useEffect(() => {
    const parsed = parseInt(targetDraft, 10);
    if (!Number.isFinite(parsed) || parsed !== targetMin) {
      // Only force-overwrite when persisted truly diverged from the visible
      // value (e.g. cleared elsewhere). Avoids stomping a focused input.
      if (document.activeElement?.tagName !== 'INPUT') {
        setTargetDraft(targetMin > 0 ? String(targetMin) : '');
      }
    }
  }, [targetMin]); // intentionally not depending on targetDraft to avoid loops

  function commitTargetDraft() {
    const t = targetDraft.trim();
    if (t === '' || t === '0') {
      setShowTargetMs(0);
      setTargetDraft('');
      return;
    }
    const n = parseFloat(t);
    if (!Number.isFinite(n) || n <= 0) {
      // Garbage input — restore the previous value rather than silently
      // dropping the target to zero, which would surprise an operator who
      // fat-fingered a key while typing.
      setTargetDraft(targetMin > 0 ? String(targetMin) : '');
      return;
    }
    const ms = Math.round(n * 60_000);
    setShowTargetMs(ms);
    // The store's clamp may pull the value to a different minute count
    // (e.g. above the 24h ceiling); reflect it back in the draft.
    const after = Math.round(Math.min(ms, 24 * 60 * 60 * 1000) / 60_000);
    setTargetDraft(String(after));
  }

  /** Tailwind class set for the budget badge, by status. Centralized so the
   *  same color vocabulary applies wherever we render the badge. Idle returns
   *  empty strings — caller hides the badge entirely. */
  function budgetBadgeStyle(status: typeof budget.status): {
    container: string;
    label: string;
    delta: string;
    title: string;
  } {
    switch (status) {
      case 'ahead':
        return {
          container:
            'bg-blue-900/20 border-blue-500/50 text-blue-200',
          label: 'text-blue-300/80',
          delta: 'text-blue-100',
          title: 'Show is running faster than planned',
        };
      case 'on-track':
        return {
          container:
            'bg-emerald-900/20 border-emerald-500/50 text-emerald-200',
          label: 'text-emerald-300/80',
          delta: 'text-emerald-100',
          title: 'Show is hitting the planned mark within tolerance',
        };
      case 'behind':
        return {
          container:
            'bg-amber-900/20 border-amber-500/50 text-amber-200',
          label: 'text-amber-300/80',
          delta: 'text-amber-100',
          title: 'Show is running slow — trending to overrun the planned end',
        };
      case 'over':
        return {
          container:
            'bg-red-900/30 border-red-500/60 text-red-200',
          label: 'text-red-300/80',
          delta: 'text-red-100',
          title: 'Show has run past the planned end',
        };
      default:
        return { container: '', label: '', delta: '', title: '' };
    }
  }
  const budgetStyle = budgetBadgeStyle(budget.status);
  const budgetLabel: Record<typeof budget.status, string> = {
    'idle': '',
    'ahead': 'Ahead',
    'on-track': 'On track',
    'behind': 'Behind',
    'over': 'Over',
  };

  // Run-stats panel — a compact, live-updating summary of pacing for the
  // current performance. Computed on every render (which the 10Hz ticker
  // above guarantees) so the "since last fire" counter stays animated; the
  // underlying numbers come from the persisted Show Log, so a refresh
  // mid-show preserves the running totals. We intentionally read straight
  // from `showLog` rather than memoizing — the entries array changes by
  // reference on every append, and the stats math is cheap (linear in
  // entry count, capped at ~500 by SHOW_LOG_DEFAULT_CAP).
  const stats = computeShowStats(showLog);
  const sinceLastFireMs = timeSinceLastFire(showLog, Date.now());

  // Look up the cue context for the "longest gap" stat — turns a bare
  // duration like "1:25" into "1:25 → 3.5", giving the operator pacing
  // intelligence (which cue ended the longest stretch) without having to
  // scroll the show log. The id refers to a Show Log entry, not a Cue, so
  // we resolve through the log to read its captured cueNumber/label snapshot.
  // We deliberately avoid pinning back to cueList[i].cueNumber: the cue may
  // have been renumbered or deleted post-fire, and the log is the historical
  // record of what actually happened.
  const longestGapEndEntry = useMemo(() => {
    if (!stats.longestGapEndedAtId) return null;
    return showLog.entries.find((e) => e.id === stats.longestGapEndedAtId) ?? null;
  }, [stats.longestGapEndedAtId, showLog.entries]);

  function sceneLabelFor(slot: number): string {
    if (slot < 0) return '(no scene)';
    const s = library.slots[slot];
    if (!s) return `slot ${String(slot).padStart(2, '0')} (empty)`;
    return `${String(slot).padStart(2, '0')} — ${s.meta.name || 'unnamed'}`;
  }

  // Empty-list state — a clean no-op surface that points the operator to
  // the Cues tab. We don't show GO/BACK at all here; they'd be no-ops.
  if (cueList.cues.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-center bg-[#04060a]">
        <div className="max-w-md">
          <div className="text-[10px] uppercase tracking-[0.4em] text-console-500 mb-3">
            Show Mode
          </div>
          <div className="text-3xl font-bold text-console-200 mb-3">No cues yet</div>
          <div className="text-sm text-console-400">
            Build a cue list on the Cues tab and the operator surface will
            appear here. Show Mode is read-only: pure GO / BACK transport.
          </div>
        </div>
      </div>
    );
  }

  // Empty-list-pointer state (every cue skipped, or pointer parked at end).
  // We still render the clock + last-fired so operators see "where we are".
  const goDisabled = armedIdx < 0;
  // BACK only makes sense once we've fired at least once. The empty-cue
  // case is handled by the early-return above so we don't have to consider
  // it here.
  const backDisabled = cueList.lastFired <= 0;

  return (
    <div className="flex-1 overflow-hidden flex flex-col bg-[#04060a]">
      {/* ---------- Top strip: clock + bpm + auto-follow ---------------- */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-console-800">
        <div className="flex items-center gap-6">
          <div>
            <div className="text-[10px] uppercase tracking-[0.4em] text-console-500">
              Show Clock
            </div>
            <div
              className={
                'font-mono font-bold tabular-nums text-5xl ' +
                (showClock.running ? 'text-accent-amber' : 'text-console-200')
              }
              title={
                showClock.running ? 'Show clock running' : 'Show clock paused'
              }
            >
              {elapsedStr}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <button
              onClick={showClock.running ? pauseShowClock : startShowClock}
              className={
                'px-3 py-1.5 text-xs uppercase tracking-widest border rounded ' +
                (showClock.running
                  ? 'bg-amber-900/30 hover:bg-amber-900/50 border-amber-500/50 text-amber-200'
                  : 'bg-console-800 hover:bg-console-700 border-console-600 text-console-200')
              }
              title={showClock.running ? 'Pause clock' : 'Start clock'}
            >
              {showClock.running ? '⏸ Pause' : '▶ Start'}
            </button>
            <button
              onClick={resetShowClock}
              className="px-3 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded"
              title="Reset clock to 00:00:00.0"
            >
              Reset
            </button>
          </div>
          {/* Runtime budget — operator dials in a planned show length and
              we surface a live status badge: AHEAD / ON-TRACK / BEHIND /
              OVER. The input clears the target when emptied (badge hides);
              committing on Enter or blur to avoid pushing every keystroke
              through clampShowTargetMs. */}
          <div className="flex items-center gap-3">
            <div className="flex flex-col gap-0.5">
              <label className="text-[9px] uppercase tracking-[0.4em] text-console-500">
                Target
              </label>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  value={targetDraft}
                  onChange={(e) => setTargetDraft(e.target.value)}
                  onBlur={commitTargetDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      (e.currentTarget as HTMLInputElement).blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setTargetDraft(targetMin > 0 ? String(targetMin) : '');
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  placeholder="—"
                  size={5}
                  className="w-16 px-2 py-1 bg-console-900 border border-console-700 rounded text-console-100 font-mono tabular-nums text-sm focus:outline-none focus:border-accent-blue text-right"
                  title="Planned show length in minutes (Enter to commit, blank to clear)"
                  aria-label="Planned show length in minutes"
                />
                <span className="text-[10px] uppercase tracking-widest text-console-500">
                  min
                </span>
              </div>
            </div>
            {budget.status !== 'idle' && (
              <div
                className={
                  'px-3 py-2 border-2 rounded text-center transition ' +
                  budgetStyle.container
                }
                title={
                  budgetStyle.title +
                  `\n\nElapsed: ${fmtClock(budget.elapsedMs)}` +
                  `\nTarget: ${fmtClock(budget.targetMs)}` +
                  `\nDelta: ${fmtBudgetDelta(budget.deltaMs)}` +
                  `\nProgress: ${(budget.fractionElapsed * 100).toFixed(0)}%`
                }
              >
                <div
                  className={
                    'text-[9px] uppercase tracking-[0.4em] font-bold ' +
                    budgetStyle.label
                  }
                >
                  {budgetLabel[budget.status]}
                </div>
                <div
                  className={
                    'font-mono font-bold tabular-nums text-2xl ' +
                    budgetStyle.delta
                  }
                >
                  {fmtBudgetDelta(budget.deltaMs)}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-4">
          {runningFollow && (
            <div
              className="px-4 py-2 bg-accent-amber/10 border-2 border-accent-amber/60 rounded text-center"
              title="Auto-follow timer is running. The next cue will fire when this hits zero."
            >
              <div className="text-[9px] uppercase tracking-[0.4em] text-accent-amber/80">
                Auto-fire in
              </div>
              <div className="font-mono font-bold tabular-nums text-3xl text-accent-amber">
                {fmtDur(runningFollow.remaining)}
              </div>
            </div>
          )}
          {/* Run-stats card. Hidden until at least one cue has fired — an
              empty stats card next to the show clock would be visual noise
              before the show starts. Once cues start landing, it surfaces
              the four numbers operators ask for most:
                - count fired tonight
                - time since the last fire (live)
                - average inter-cue gap (pacing)
                - longest gap (longest stretch with no cue)
              We deliberately keep this read-only — every field traces back
              to the Show Log via computeShowStats, so the numbers and the
              log can never disagree. */}
          {stats.cuesFired > 0 && (
            <button
              onClick={() => setSummaryOpen(true)}
              type="button"
              className="px-3 py-2 bg-console-900/60 border border-console-800 hover:border-accent-blue/60 hover:bg-console-900/80 rounded text-left transition focus:outline-none focus:border-accent-blue"
              title={
                'Run statistics, computed from the Show Log:\n' +
                `• ${stats.cuesFired} cue fire${stats.cuesFired === 1 ? '' : 's'} tonight\n` +
                `• ${stats.markersDropped} marker${stats.markersDropped === 1 ? '' : 's'} dropped\n` +
                `• Average gap between cue fires: ${fmtGap(stats.avgGapMs)}\n` +
                `• Longest gap so far: ${fmtGap(stats.longestGapMs)}` +
                (longestGapEndEntry
                  ? ` (ended at ${longestGapEndEntry.cueNumber
                      ? `cue ${longestGapEndEntry.cueNumber} — `
                      : ''}${longestGapEndEntry.label})`
                  : '') +
                '\n\nClick to open the full Show Summary.'
              }
            >
              <div className="flex items-center justify-between gap-3 mb-1">
                <div className="text-[9px] uppercase tracking-[0.4em] text-console-500">
                  Run Stats
                </div>
                <div className="text-[8px] uppercase tracking-[0.3em] text-console-500 opacity-70">
                  ⌥ details
                </div>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono tabular-nums text-sm leading-tight">
                <div className="text-console-500 text-[10px] uppercase tracking-widest">
                  Fired
                </div>
                <div className="text-console-100 text-right">{stats.cuesFired}</div>
                <div className="text-console-500 text-[10px] uppercase tracking-widest">
                  Since last
                </div>
                <div className="text-console-100 text-right">
                  {fmtGap(sinceLastFireMs)}
                </div>
                <div className="text-console-500 text-[10px] uppercase tracking-widest">
                  Avg gap
                </div>
                <div className="text-console-300 text-right">
                  {fmtGap(stats.avgGapMs)}
                </div>
                <div className="text-console-500 text-[10px] uppercase tracking-widest">
                  Longest
                </div>
                <div
                  className="text-console-300 text-right"
                  title={
                    longestGapEndEntry
                      ? `Longest gap (${fmtGap(stats.longestGapMs)}) ended at ` +
                        (longestGapEndEntry.cueNumber
                          ? `cue ${longestGapEndEntry.cueNumber} — ${longestGapEndEntry.label}`
                          : longestGapEndEntry.label)
                      : undefined
                  }
                >
                  {fmtGap(stats.longestGapMs)}
                  {longestGapEndEntry && longestGapEndEntry.cueNumber && (
                    <span className="text-console-500 ml-1.5 text-xs">
                      → {longestGapEndEntry.cueNumber}
                    </span>
                  )}
                </div>
              </div>
            </button>
          )}
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-[0.4em] text-console-500">
              Tempo
            </div>
            <div className="font-mono font-bold tabular-nums text-3xl text-accent-blue">
              {tempoBpm.toFixed(tempoBpm < 100 ? 1 : 0)}
              <span className="text-sm text-console-400 ml-2">BPM</span>
            </div>
          </div>
        </div>
      </div>

      {/* ---------- Center stack: last → ARMED → next ----------------- */}
      <div className="flex-1 flex flex-col items-stretch px-6 py-4 gap-4 overflow-y-auto">
        {/* Last fired — dim, small. */}
        <div
          className="bg-console-900/60 border border-console-800 rounded p-3 flex items-baseline gap-4"
          style={cueStripe(lastFired)}
        >
          <div className="text-[9px] uppercase tracking-[0.4em] text-console-500 w-24 shrink-0">
            Last fired
          </div>
          {lastFired ? (
            <>
              <div className="font-mono text-console-300 text-xl tabular-nums w-20 shrink-0">
                {lastFired.number}
              </div>
              {lastFired.category && (
                <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 shrink-0">
                  {lastFired.category}
                </div>
              )}
              <div className="text-console-200 text-lg flex-1 truncate">
                {lastFired.name}
              </div>
              <div className="text-console-500 text-xs font-mono truncate">
                {sceneLabelFor(lastFired.sceneSlot)}
              </div>
            </>
          ) : (
            <div className="text-console-500 italic text-sm">
              (nothing fired yet — press GO to start)
            </div>
          )}
        </div>

        {/* Armed — the moneymaker. Big text, high contrast, amber accent. */}
        <div
          className={
            'rounded-lg p-6 flex flex-col gap-3 border-2 ' +
            (armed
              ? 'bg-accent-amber/10 border-accent-amber/70'
              : 'bg-console-900/40 border-console-800')
          }
          style={cueStripe(armed)}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="text-[10px] uppercase tracking-[0.4em] text-accent-amber font-bold">
              Armed (next GO fires this)
            </div>
            <div className="flex items-center gap-3">
              {armed && armed.category && (
                <div
                  className="px-2 py-0.5 text-[10px] uppercase tracking-widest font-mono bg-accent-amber/20 border border-accent-amber/50 rounded text-accent-amber"
                  title={`Category: ${armed.category}`}
                >
                  {armed.category}
                </div>
              )}
              {armed && armed.followMs && armed.followMs > 0 && (
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent-amber/80">
                  Auto-follow {fmtDur(armed.followMs)}
                </div>
              )}
            </div>
          </div>
          {armed ? (
            <>
              <div className="flex items-baseline gap-6">
                <div
                  className="font-mono font-bold text-accent-amber tabular-nums leading-none"
                  style={{ fontSize: '5rem' }}
                >
                  {armed.number}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-3xl font-bold text-console-100 truncate">
                    {armed.name || <span className="italic text-console-400">(unnamed cue)</span>}
                  </div>
                  <div className="text-sm font-mono text-console-300 mt-1 truncate">
                    → {sceneLabelFor(armed.sceneSlot)}
                  </div>
                </div>
              </div>
              {armed.notes && (
                <div className="text-base text-console-300 italic border-l-2 border-accent-amber/40 pl-3 mt-1">
                  {armed.notes}
                </div>
              )}
            </>
          ) : (
            <div className="text-2xl text-console-400 italic">
              End of list — no cue armed
            </div>
          )}
        </div>

        {/* Next-after-armed preview. Smaller, dim, gives the operator
            visual confirmation of what they'll be looking at after the
            next GO. Hidden when there's nothing on deck. */}
        {nextAfterArmed && (
          <div
            className="bg-console-900/40 border border-console-800 rounded p-3 flex items-baseline gap-4"
            style={cueStripe(nextAfterArmed.cue)}
          >
            <div className="text-[9px] uppercase tracking-[0.4em] text-console-500 w-24 shrink-0">
              On deck
            </div>
            <div className="font-mono text-console-400 text-lg tabular-nums w-20 shrink-0">
              {nextAfterArmed.cue.number}
            </div>
            {nextAfterArmed.cue.category && (
              <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 shrink-0">
                {nextAfterArmed.cue.category}
              </div>
            )}
            <div className="text-console-300 text-base flex-1 truncate">
              {nextAfterArmed.cue.name || <span className="italic text-console-500">(unnamed)</span>}
            </div>
            <div className="text-console-500 text-xs font-mono truncate">
              {sceneLabelFor(nextAfterArmed.cue.sceneSlot)}
            </div>
          </div>
        )}

        {/* ---------- Coming up lookahead panel --------------------------
            A compact list of the next N cues *after* the on-deck preview,
            so the operator can scan upcoming section transitions without
            flipping back to the Cues tab. Skip semantics match GO/On
            Deck — already filtered upstream by `nextNonSkippedCues`.

            We hide the panel entirely when:
              - the operator has set lookahead to 0 (clean armed-cue card)
              - there are no cues past on-deck (end of list approaches)
              - the cue list itself is empty (handled by the early return
                above, but defensively bail here too).

            The header inlines a stepper so the engineer can grow/shrink
            the lookahead from inside Show Mode without context-switching
            to a settings dialog. Persisted across reloads via store. */}
        {lookaheadN > 0 && comingUp.length > 0 && (
          <div className="bg-console-900/40 border border-console-800 rounded">
            <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-console-800">
              <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.4em] text-console-400">
                <span>Coming up</span>
                <span className="text-console-500 normal-case tracking-normal text-[11px]">
                  next {comingUp.length}
                </span>
              </div>
              {/* Stepper. Hidden visually behind a small cluster so the
                  operator's eyes go to the cue rows, not the chrome. */}
              <div
                className="flex items-stretch text-[10px] uppercase tracking-[0.25em] font-semibold rounded overflow-hidden border border-console-700"
                role="group"
                aria-label="Lookahead count"
              >
                <button
                  onClick={() => setShowLookahead(lookaheadN - 1)}
                  disabled={lookaheadN <= SHOW_LOOKAHEAD_MIN}
                  className="px-2 py-1 bg-console-900 hover:bg-console-800 text-console-300 disabled:opacity-30 disabled:cursor-not-allowed border-r border-console-700"
                  title="Show fewer cues in this panel"
                >
                  −
                </button>
                <div className="px-2.5 py-1 bg-console-900 font-mono normal-case tracking-normal text-console-200 tabular-nums">
                  {lookaheadN}
                </div>
                <button
                  onClick={() => setShowLookahead(lookaheadN + 1)}
                  disabled={lookaheadN >= SHOW_LOOKAHEAD_MAX}
                  className="px-2 py-1 bg-console-900 hover:bg-console-800 text-console-300 disabled:opacity-30 disabled:cursor-not-allowed border-l border-console-700"
                  title="Show more cues in this panel"
                >
                  +
                </button>
              </div>
            </div>
            <div className="divide-y divide-console-800">
              {comingUp.map((entry, i) => {
                // Category-boundary divider. We render a thin labeled band
                // *above* a row whenever it has a non-empty category that
                // differs from the previous row's category — telling the
                // operator at a glance "the next cue you'd reach by scrolling
                // crosses into a new section". The "previous row" for index
                // 0 is the on-deck card (nextAfterArmed), so the boundary
                // tracks the visible reading order, not just the lookahead
                // slice. Categories are normalized (trimmed, upper-cased)
                // before comparison so `VOX`/`vox`/` Vox ` are treated as
                // one section. Untagged-to-tagged transitions render a
                // divider; tagged-to-untagged stretches don't (no point
                // calling attention to "we just entered nowhere"). This is
                // a render-time pass with zero data-model impact.
                // Single source of truth for the divider decision lives in
                // core/cueSheet.ts so the lookahead, the Cues editor table,
                // and the printed cuesheet all draw boundaries at the same
                // places. The "previous row" for index 0 is the on-deck card
                // (nextAfterArmed), so the boundary tracks the visible
                // reading order rather than just the lookahead slice.
                const prevCategory =
                  i === 0 ? nextAfterArmed?.cue.category : comingUp[i - 1].cue.category;
                const dividerLabel = categoryDividerLabel(prevCategory, entry.cue.category);
                return (
                  <Fragment key={entry.cue.id}>
                    {dividerLabel && (
                      <div
                        className="flex items-center gap-2 px-3 py-1 bg-console-950/60"
                        title={`Section transition — entering ${dividerLabel}`}
                      >
                        <div className="h-px flex-1 bg-console-700/60" />
                        <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-[0.3em] font-mono bg-console-900 border border-accent-blue/40 rounded text-accent-blue shrink-0">
                          → {dividerLabel}
                        </div>
                        <div className="h-px flex-1 bg-console-700/60" />
                      </div>
                    )}
                    <div
                      className="flex items-baseline gap-4 px-3 py-2"
                      style={cueStripe(entry.cue)}
                      title={
                        entry.cue.followMs && entry.cue.followMs > 0
                          ? `Auto-follow: ${fmtDur(entry.cue.followMs)}`
                          : undefined
                      }
                    >
                      {/* Position indicator. +1 is "the cue right after on
                          deck", +2 is "two past on deck", etc. Helps the
                          operator place the row in their mental list of
                          pending fires. */}
                      <div className="text-[9px] uppercase tracking-[0.4em] text-console-600 w-10 shrink-0 font-mono">
                        +{i + 1}
                      </div>
                      <div className="font-mono text-console-400 text-base tabular-nums w-20 shrink-0">
                        {entry.cue.number}
                      </div>
                      {entry.cue.category && (
                        <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 shrink-0">
                          {entry.cue.category}
                        </div>
                      )}
                      <div className="text-console-300 text-sm flex-1 truncate">
                        {entry.cue.name || (
                          <span className="italic text-console-500">(unnamed)</span>
                        )}
                      </div>
                      {entry.cue.followMs && entry.cue.followMs > 0 && (
                        <div className="text-[9px] uppercase tracking-[0.3em] text-accent-amber/60 font-mono shrink-0">
                          ↻ {fmtDur(entry.cue.followMs)}
                        </div>
                      )}
                      <div className="text-console-600 text-xs font-mono truncate">
                        {sceneLabelFor(entry.cue.sceneSlot)}
                      </div>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        )}

        {/* ---------- Show log panel -------------------------------------
            Operator-side audit trail of cue fires + manual markers. We
            render this *inside* the scrollable middle column so it shares
            the same overflow region as the cue cards above — log + cards
            scroll together as the show grows, instead of fighting for
            vertical space. The panel header is sticky-ish via Tailwind's
            backdrop blur trick (subtle, but enough to keep the controls
            anchored when the operator scrolls to inspect old entries). */}
        <div className="bg-console-900/60 border border-console-800 rounded">
          <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-console-800">
            <button
              onClick={() => setLogExpanded((v) => !v)}
              className="flex items-center gap-2 text-[10px] uppercase tracking-[0.4em] text-console-400 hover:text-console-100"
              title={logExpanded ? 'Collapse log' : 'Expand log'}
            >
              <span className="font-mono text-console-500 w-3 text-center">
                {logExpanded ? '▾' : '▸'}
              </span>
              <span>Show Log</span>
              <span className="text-console-500 normal-case tracking-normal text-[11px]">
                {showLog.entries.length === 0
                  ? '(empty)'
                  : `${showLog.entries.length} entr${showLog.entries.length === 1 ? 'y' : 'ies'}`}
              </span>
            </button>
            {/* Segmented kind filter. Only visible while the panel is
                expanded *and* the log has at least one entry — otherwise
                the control would be three buttons that all show "0". */}
            {logExpanded && showLog.entries.length > 0 && (
              <div
                className="flex items-stretch text-[9px] uppercase tracking-[0.25em] font-semibold rounded overflow-hidden border border-console-700"
                role="group"
                aria-label="Filter show log by kind"
              >
                {(
                  [
                    { id: 'all', label: 'All', n: showLog.entries.length },
                    { id: 'cue', label: 'Cues', n: cueCount },
                    { id: 'marker', label: 'Markers', n: markerCount },
                  ] as const
                ).map((opt) => {
                  const active = logKindFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => setLogKindFilter(opt.id)}
                      className={
                        'px-2.5 py-1 transition border-r border-console-700 last:border-r-0 ' +
                        (active
                          ? 'bg-accent-blue/30 text-accent-blue'
                          : 'bg-console-900 text-console-400 hover:text-console-100 hover:bg-console-800')
                      }
                      title={`Show ${opt.label.toLowerCase()} (${opt.n})`}
                    >
                      {opt.label}
                      <span className="ml-1.5 font-mono normal-case tracking-normal text-[10px] opacity-70">
                        {opt.n}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={openMarker}
                className="px-2 py-1 text-[10px] uppercase tracking-widest font-semibold bg-accent-blue/20 hover:bg-accent-blue/30 border border-accent-blue/60 text-accent-blue rounded"
                title={
                  'Drop a manual marker into the show log (no cue is fired).\n' +
                  'Shortcut: M to compose a label, Shift+M to drop instantly.'
                }
              >
                + Marker
              </button>
              <button
                onClick={exportLogToFile}
                disabled={showLog.entries.length === 0}
                className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                title="Download the show log as CSV"
              >
                Export
              </button>
              {/* Section CSV — distinct download from the show-log export
                  above. The per-cue log is row-per-event; this is
                  row-per-section, with the runtime-fraction column the
                  spreadsheet wants for proportional analysis ("BAND was 60%
                  of the show"). Disabled when no *cues* have fired (markers
                  alone don't produce section rows — sections are derived
                  from cue category snapshots). */}
              <button
                onClick={exportSectionsToFile}
                disabled={cueCount === 0}
                className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                title="Download per-section pacing breakdown as CSV (one row per cue category)"
              >
                Sections
              </button>
              <button
                onClick={confirmClearLog}
                disabled={showLog.entries.length === 0}
                className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                title="Wipe the show log (irreversible)"
              >
                Clear
              </button>
            </div>
          </div>

          {/* Marker compose row — only shown while the operator is mid-edit. */}
          {markerDraft !== null && (
            <div className="flex flex-col gap-2 px-3 py-2 border-b border-console-800 bg-console-900/40">
              <div className="flex items-center gap-2">
                <span className="text-[9px] uppercase tracking-[0.4em] text-accent-blue w-16 shrink-0">
                  Marker
                </span>
                <input
                  autoFocus
                  value={markerDraft}
                  onChange={(e) => setMarkerDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitMarker();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelMarker();
                    }
                  }}
                  placeholder="e.g. set break, encore, FOH gain ride…"
                  className="flex-1 bg-console-950 border border-console-700 rounded px-2 py-1 text-sm text-console-100 placeholder-console-500 focus:outline-none focus:border-accent-blue"
                />
                <button
                  onClick={commitMarker}
                  className="px-2 py-1 text-[10px] uppercase tracking-widest font-semibold bg-accent-blue hover:bg-blue-500 text-white rounded"
                  title="Save marker (Enter)"
                >
                  Save
                </button>
                <button
                  onClick={cancelMarker}
                  className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded"
                  title="Cancel (Esc)"
                >
                  Cancel
                </button>
              </div>
              {/* Preset chip row (v1.22). One-click "fill draft + commit"
                  shortcuts for common operator labels. The "Edit" affordance
                  opens the inline editor below; if the roster is empty the
                  whole row collapses to just the editor opener so the panel
                  doesn't show a confusing empty band. */}
              <div className="flex items-start gap-2">
                <span className="text-[9px] uppercase tracking-[0.4em] text-console-500 w-16 shrink-0 pt-1">
                  Presets
                </span>
                <div className="flex flex-wrap gap-1.5 flex-1">
                  {showPrefs.markerPresets.length === 0 ? (
                    <span className="text-[10px] italic text-console-500 self-center">
                      No presets — add some to drop common labels in one click.
                    </span>
                  ) : (
                    showPrefs.markerPresets.map((label) => (
                      <button
                        key={label}
                        onClick={() => dropPresetMarker(label)}
                        className="px-2 py-0.5 text-[11px] bg-console-800 hover:bg-accent-blue/30 hover:text-accent-blue border border-console-700 hover:border-accent-blue/60 text-console-200 rounded transition-colors"
                        title={`Drop a marker labeled "${label}" (no further confirmation)`}
                      >
                        {label}
                      </button>
                    ))
                  )}
                  <button
                    onClick={openPresetEditor}
                    className="px-2 py-0.5 text-[11px] bg-transparent hover:bg-console-800 border border-console-700 text-console-400 hover:text-console-100 rounded transition-colors"
                    title="Edit preset labels"
                  >
                    Edit…
                  </button>
                </div>
              </div>
              {/* Inline preset editor — newline-separated buffer; commit
                  pushes through clampMarkerPresets so a sloppy paste can't
                  poison the persisted roster. */}
              {presetEditorOpen && (
                <div className="flex flex-col gap-1.5 mt-1 p-2 bg-console-950 border border-console-700 rounded">
                  <div className="flex items-center justify-between text-[9px] uppercase tracking-[0.3em] text-console-400">
                    <span>Edit marker presets</span>
                    <span className="font-mono normal-case tracking-normal text-console-500">
                      one per line · max {MARKER_PRESET_MAX} · {MARKER_PRESET_LABEL_MAX} chars each
                    </span>
                  </div>
                  <textarea
                    value={presetDraft}
                    onChange={(e) => setPresetDraft(e.target.value)}
                    rows={Math.min(8, Math.max(3, presetDraft.split('\n').length + 1))}
                    placeholder={DEFAULT_MARKER_PRESETS.join('\n')}
                    className="bg-console-900 border border-console-700 rounded px-2 py-1 text-xs text-console-100 placeholder-console-600 focus:outline-none focus:border-accent-blue font-mono"
                  />
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      onClick={resetPresetEditorToDefaults}
                      className="px-2 py-0.5 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded"
                      title="Replace draft with the default preset roster"
                    >
                      Defaults
                    </button>
                    <button
                      onClick={cancelPresetEditor}
                      className="px-2 py-0.5 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded"
                      title="Discard changes"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={commitPresetEditor}
                      className="px-2 py-0.5 text-[10px] uppercase tracking-widest font-semibold bg-accent-blue hover:bg-blue-500 text-white rounded"
                      title="Save preset roster"
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Log rows. Newest at the top so the most recent fire is always
              visible; collapsed state shows the most recent 4 only. The
              empty-state copy varies between the unfiltered case ("nothing
              has happened yet") and a filtered no-match ("the filter is
              hiding everything") so the operator isn't confused by an empty
              panel that they themselves caused. */}
          {visibleLog.length === 0 ? (
            <div className="px-3 py-4 text-xs text-console-500 italic text-center">
              {showLog.entries.length === 0
                ? 'No fires or markers yet — Show Log starts when the first cue fires.'
                : `No ${
                    logKindFilter === 'cue'
                      ? 'cue fires'
                      : logKindFilter === 'marker'
                      ? 'markers'
                      : 'entries'
                  } match the current filter.`}
            </div>
          ) : (
            <div className="divide-y divide-console-800">
              {visibleLog.map((e) => (
                <ShowLogRow
                  key={e.id}
                  entry={e}
                  sceneLabelFor={sceneLabelFor}
                  onUpdate={(patch) => updateShowLogEntry(e.id, patch)}
                  onDelete={() => deleteShowLogEntry(e.id)}
                />
              ))}
            </div>
          )}
          {!logExpanded && filteredLog.length > visibleLog.length && (
            <button
              onClick={() => setLogExpanded(true)}
              className="block w-full px-3 py-1.5 text-[10px] uppercase tracking-[0.3em] text-console-500 hover:text-console-200 hover:bg-console-900/60"
            >
              + {filteredLog.length - visibleLog.length} more
            </button>
          )}
        </div>
      </div>

      {/* ---------- Bottom transport ----------------------------------- */}
      <div className="flex items-center justify-center gap-6 px-6 py-5 border-t border-console-800 bg-[#06080d]">
        <button
          onClick={goPrev}
          disabled={backDisabled}
          className="px-6 py-4 text-base uppercase tracking-widest font-bold bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded disabled:opacity-30 disabled:cursor-not-allowed"
          title="Re-fire previous cue"
        >
          ◀ Back
        </button>
        <button
          onClick={goNext}
          disabled={goDisabled}
          className={
            'px-16 py-6 text-3xl uppercase tracking-[0.3em] font-extrabold border-2 rounded ' +
            (goDisabled
              ? 'bg-console-900 border-console-700 text-console-500 cursor-not-allowed'
              : 'bg-accent-green hover:bg-green-400 border-accent-green text-console-950 shadow-lg')
          }
          title="Fire armed cue (Space)"
        >
          ▶ GO
        </button>
        <button
          onClick={openMarker}
          className="px-6 py-4 text-base uppercase tracking-widest font-bold bg-accent-blue/20 hover:bg-accent-blue/30 border border-accent-blue/60 text-accent-blue rounded"
          title={
            'Drop a marker into the show log\n' +
            'M = compose label · Shift+M = instant drop'
          }
        >
          + Marker
        </button>
        <button
          onClick={() => setJumperOpen(true)}
          disabled={cueList.cues.length === 0}
          className="px-4 py-3 text-sm uppercase tracking-widest font-semibold bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded disabled:opacity-30 disabled:cursor-not-allowed"
          title="Jump to any cue (J) — fuzzy search, arms without firing"
        >
          ⤴ Jump
        </button>
        <button
          onClick={() => setSummaryOpen(true)}
          disabled={showLog.entries.length === 0}
          className="px-4 py-3 text-sm uppercase tracking-widest font-semibold bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded disabled:opacity-30 disabled:cursor-not-allowed"
          title="Open the post-show summary — full cue timeline, marker list, and pacing breakdown"
        >
          Summary
        </button>
        <div className="text-[10px] uppercase tracking-[0.4em] text-console-500 leading-tight">
          <div>Space: GO · J: jump</div>
          <div>⌘Z / ⇧⌘Z: undo / redo</div>
          <div>⌘K: command palette</div>
        </div>
      </div>
      <ShowSummaryModal
        open={summaryOpen}
        onClose={() => setSummaryOpen(false)}
        log={showLog}
        slots={library.slots}
      />
      <CueJumper open={jumperOpen} onClose={() => setJumperOpen(false)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Log row — shared between the inline (collapsed) and full (expanded) lists.
//
// Cue rows show: clock-time pill, cue number, label, target scene, wall-clock
// time-of-day. Marker rows look the same but with a [MARKER] badge instead
// of a cue number, and no scene target. Both pull from the same data shape
// so the column layout stays aligned when the two are mixed.
// ---------------------------------------------------------------------------

function ShowLogRow({
  entry,
  sceneLabelFor,
  onUpdate,
  onDelete,
}: {
  entry: ShowLogEntry;
  sceneLabelFor: (slot: number) => string;
  /** Patch the row's editable fields. Returns true if the store accepted
   *  the patch — the row uses this to bail back to view mode. */
  onUpdate: (patch: { label?: string; note?: string }) => boolean;
  /** Remove the row entirely. Confirmed via window.confirm so an
   *  accidental click on the destructive button can't silently nuke a
   *  cue fire that the operator wanted in their post-show CSV. */
  onDelete: () => boolean;
}) {
  const isMarker = entry.kind === 'marker';
  const showStamp = entry.showElapsed >= 0 ? fmtClock(entry.showElapsed).replace(/\.\d$/, '') : '—';
  const wallStamp = new Date(entry.firedAt).toLocaleTimeString();

  // Edit-mode local state. Drafts are kept here so a half-typed edit
  // doesn't propagate into the store on every keystroke (which would
  // pollute the audit trail and re-render the whole list at 100Hz).
  const [editing, setEditing] = useState(false);
  const [labelDraft, setLabelDraft] = useState(entry.label);
  const [noteDraft, setNoteDraft] = useState(entry.note ?? '');

  function beginEdit() {
    setLabelDraft(entry.label);
    setNoteDraft(entry.note ?? '');
    setEditing(true);
  }
  function cancelEdit() {
    setEditing(false);
  }
  function commitEdit() {
    // Empty label is a refuse — the store rejects it anyway, but checking
    // here lets us keep the input focused for the operator to fix instead
    // of silently no-op-ing.
    if (labelDraft.trim().length === 0) return;
    onUpdate({ label: labelDraft, note: noteDraft });
    setEditing(false);
  }
  function confirmDelete() {
    const what = isMarker
      ? `marker "${entry.label}"`
      : `cue ${entry.cueNumber ?? ''} "${entry.label}"`;
    if (window.confirm(`Delete ${what} from the show log?`)) {
      onDelete();
    }
  }

  if (editing) {
    return (
      <div
        className="flex items-center gap-2 px-3 py-2 bg-console-900/80 border-l-2 border-accent-blue"
      >
        <div
          className={
            'font-mono tabular-nums text-xs w-20 shrink-0 ' +
            (isMarker ? 'text-accent-blue' : 'text-console-300')
          }
          title="Show-clock elapsed at fire time (read-only)"
        >
          {showStamp}
        </div>
        {isMarker ? (
          <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-accent-blue/20 border border-accent-blue/50 text-accent-blue rounded shrink-0">
            MARKER
          </div>
        ) : (
          <div className="font-mono tabular-nums text-sm text-console-200 w-14 shrink-0">
            {entry.cueNumber || '—'}
          </div>
        )}
        <input
          autoFocus
          value={labelDraft}
          onChange={(e) => setLabelDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelEdit();
            }
          }}
          placeholder="Label"
          className="flex-1 min-w-0 bg-console-950 border border-console-700 rounded px-2 py-1 text-sm text-console-100 placeholder-console-500 focus:outline-none focus:border-accent-blue"
        />
        <input
          value={noteDraft}
          onChange={(e) => setNoteDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelEdit();
            }
          }}
          placeholder="Note (optional)"
          className="flex-1 min-w-0 bg-console-950 border border-console-700 rounded px-2 py-1 text-xs italic text-console-300 placeholder-console-500 focus:outline-none focus:border-accent-blue"
        />
        <button
          onClick={commitEdit}
          disabled={labelDraft.trim().length === 0}
          className="px-2 py-1 text-[10px] uppercase tracking-widest font-semibold bg-accent-blue hover:bg-blue-500 text-white rounded disabled:opacity-40 disabled:cursor-not-allowed"
          title="Save (Enter)"
        >
          Save
        </button>
        <button
          onClick={cancelEdit}
          className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-300 rounded"
          title="Cancel (Esc)"
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className="group flex items-baseline gap-3 px-3 py-1.5 hover:bg-console-900/80">
      <div
        className={
          'font-mono tabular-nums text-xs w-20 shrink-0 ' +
          (isMarker ? 'text-accent-blue' : 'text-console-300')
        }
        title="Show-clock elapsed at fire time"
      >
        {showStamp}
      </div>
      {isMarker ? (
        <div
          className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-accent-blue/20 border border-accent-blue/50 text-accent-blue rounded shrink-0"
          title="Manual marker — no scene was recalled"
        >
          MARKER
        </div>
      ) : (
        <div className="font-mono tabular-nums text-sm text-console-200 w-14 shrink-0">
          {entry.cueNumber || '—'}
        </div>
      )}
      <div className="text-sm text-console-100 flex-1 truncate">
        {entry.label}
        {entry.note && (
          <span className="text-console-400 italic ml-2 text-xs">— {entry.note}</span>
        )}
      </div>
      {!isMarker && entry.sceneSlot !== undefined && (
        <div
          className="font-mono text-[11px] text-console-500 truncate max-w-[40%]"
          title="Scene recalled by this cue"
        >
          {sceneLabelFor(entry.sceneSlot)}
        </div>
      )}
      <div className="font-mono text-[10px] text-console-500 tabular-nums shrink-0">
        {wallStamp}
      </div>
      {/* Hover-revealed actions. Kept invisible (not display:none) so the
          row layout doesn't reflow as the operator sweeps the cursor down
          the list — important on the small touch-screen FOH machines this
          ships to. The buttons are always tab-reachable for keyboard
          users; the visual hide is a hover affordance, not an a11y gate. */}
      <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
        <button
          onClick={beginEdit}
          className="px-1.5 py-0.5 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 rounded"
          title="Edit label / note"
          aria-label="Edit log entry"
        >
          Edit
        </button>
        <button
          onClick={confirmDelete}
          className="px-1.5 py-0.5 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-red-900/60 hover:text-red-200 hover:border-red-500/60 border border-console-600 text-console-300 rounded"
          title="Delete this log entry"
          aria-label="Delete log entry"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
