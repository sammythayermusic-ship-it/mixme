// Cues view — operator-facing cue list for live-show playback.
//
// A cue is an ordered playback entry that points at a scene slot. The
// operator steps through the list with GO / BACK during a show; each GO
// recalls the targeted scene into the live editor. This view renders the
// list as a table with edit-in-place fields, plus prominent transport
// controls along the top.
//
// Keyboard shortcut (Space = GO) is wired in AppShell so it works regardless
// of which view is active.

import { Fragment, useEffect, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import type { ColorCode, Cue, CueList } from '../../types/scene';
import { colorHex, colorOptions } from '../common/colors';
import { categoryDividerLabel, renderCueSheetHtml } from '../../core/cueSheet';
import { RecallPreviewModal } from '../scenes/RecallPreviewModal';

/** On-disk format version — bump when the schema changes incompatibly. */
const CUE_FILE_VERSION = 1;

interface CueFile {
  version: number;
  /** ISO timestamp written when exported, useful for operator audit. */
  exportedAt: string;
  cueList: CueList;
}

/**
 * Validate an unknown JSON value as a CueFile. Returns the parsed cue list,
 * or a string error message describing why the file was rejected. Strict by
 * design — we'd rather reject a malformed file than silently load corrupt
 * data into a live show.
 *
 * Back-compat note: `followMs` was added in a later release. Files saved
 * before that field existed are still accepted — followMs simply remains
 * undefined, which the rest of the app treats as "manual fire only".
 */
function parseCueFile(raw: unknown): CueList | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Not a JSON object' };
  const obj = raw as Record<string, unknown>;
  if (obj.version !== CUE_FILE_VERSION) {
    return { error: `Unsupported cue file version: ${String(obj.version)}` };
  }
  const cl = obj.cueList as Record<string, unknown> | undefined;
  if (!cl || !Array.isArray(cl.cues)) return { error: 'Missing cueList.cues' };
  const cues: Cue[] = [];
  for (const c of cl.cues as unknown[]) {
    if (!c || typeof c !== 'object') return { error: 'Cue entry is not an object' };
    const r = c as Record<string, unknown>;
    if (
      typeof r.id !== 'string' ||
      typeof r.number !== 'string' ||
      typeof r.name !== 'string' ||
      typeof r.sceneSlot !== 'number' ||
      typeof r.skip !== 'boolean' ||
      typeof r.notes !== 'string'
    ) {
      return { error: 'Cue entry is missing required fields' };
    }
    // Optional, numeric, non-negative. Reject anything weird so a bad file
    // can't auto-fire a phantom cue every 1ms.
    let followMs: number | undefined;
    if (r.followMs !== undefined) {
      if (typeof r.followMs !== 'number' || !Number.isFinite(r.followMs) || r.followMs < 0) {
        return { error: 'Cue followMs must be a non-negative number' };
      }
      if (r.followMs > 0) followMs = r.followMs;
    }
    // Optional color tag. Reject unknown codes so a typo can't propagate
    // through the file format. We do NOT force a known fallback because
    // returning an error gives the operator a clear signal something is off.
    let color: ColorCode | undefined;
    if (r.color !== undefined) {
      if (typeof r.color !== 'string' || !colorOptions.includes(r.color as ColorCode)) {
        return { error: `Cue color is not a valid M32R color code (got ${JSON.stringify(r.color)})` };
      }
      if (r.color !== 'OFF') color = r.color as ColorCode;
    }
    // Optional category — any string. Empty string is treated identically
    // to "absent" so re-saving doesn't bloat the file with empty values.
    let category: string | undefined;
    if (r.category !== undefined) {
      if (typeof r.category !== 'string') {
        return { error: 'Cue category must be a string' };
      }
      if (r.category.length > 0) category = r.category;
    }
    cues.push({
      id: r.id,
      number: r.number,
      name: r.name,
      sceneSlot: r.sceneSlot,
      skip: r.skip,
      notes: r.notes,
      ...(followMs !== undefined ? { followMs } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(category !== undefined ? { category } : {}),
    });
  }
  const pointer = typeof cl.pointer === 'number' ? cl.pointer : -1;
  const lastFired = typeof cl.lastFired === 'number' ? cl.lastFired : -1;
  return { cues, pointer, lastFired };
}

/**
 * Format a millisecond duration as a compact transport readout, e.g.
 *   `0`         -> "—"
 *   `750`       -> "0.8s"
 *   `5000`      -> "5.0s"
 *   `65000`     -> "1:05"
 *   `3700000`   -> "1:01:40"
 *
 * Used in the Follow column and the live countdown; we trade precision for
 * scannability at distance from the FOH desk.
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

/** Parse a follow-time text input. Accepts: empty / "0" → 0, "5" → 5s,
 * "1.5" → 1.5s, "1:05" → 65s, "1:01:40" → 3700s. Returns ms or null on garbage. */
function parseDur(text: string): number | null {
  const t = text.trim();
  if (t === '' || t === '0' || t === '-') return 0;
  if (t.includes(':')) {
    const parts = t.split(':').map((p) => parseFloat(p));
    if (parts.some((p) => Number.isNaN(p) || p < 0)) return null;
    let secs = 0;
    if (parts.length === 2) secs = parts[0] * 60 + parts[1];
    else if (parts.length === 3) secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
    else return null;
    return Math.round(secs * 1000);
  }
  const n = parseFloat(t);
  if (Number.isNaN(n) || n < 0) return null;
  return Math.round(n * 1000);
}

// ---------------------------------------------------------------------------
// Filter shape used by the Cues view's search bar (v1.7).
//
// The filter is read-only — it never mutates the cue list, never blocks GO,
// and never affects which cue is "armed". A filtered-out armed cue still
// fires when the operator presses Space; we surface a banner in that case so
// it's not confusing.
//
// Empty strings / null values mean "don't filter on this dimension". A cue
// matches the filter only if it satisfies every active dimension (logical
// AND across query + color + category).
// ---------------------------------------------------------------------------
interface CueFilter {
  /** Free-text query — case-insensitive substring match across number, name,
   *  notes, category, and the linked scene's display label. */
  query: string;
  /** When non-null, only cues whose `color` matches are kept. The sentinel
   *  `'__none__'` matches cues with no color set, mirroring the swatch the
   *  operator sees in the Tag column. */
  color: ColorCode | '__none__' | null;
  /** When non-null, only cues whose `category` matches (case-insensitive)
   *  are kept. The sentinel `'__none__'` matches cues with no category set. */
  category: string | '__none__' | null;
}

const EMPTY_FILTER: CueFilter = { query: '', color: null, category: null };

function isFilterActive(f: CueFilter): boolean {
  return f.query.trim().length > 0 || f.color !== null || f.category !== null;
}

/**
 * Decide whether a cue passes the active filter. `sceneLabel` is passed in
 * so the search can match the human-readable scene name, not just the slot
 * number — which is what operators actually scan for.
 */
function cueMatchesFilter(cue: Cue, filter: CueFilter, sceneLabel: string): boolean {
  // Color dimension.
  if (filter.color === '__none__') {
    if (cue.color && cue.color !== 'OFF') return false;
  } else if (filter.color !== null) {
    if (cue.color !== filter.color) return false;
  }
  // Category dimension. Case-insensitive equality, since the operator's
  // category strings are short labels (VOX, BAND, etc.) and case-sensitivity
  // would surprise them.
  if (filter.category === '__none__') {
    if (cue.category && cue.category.length > 0) return false;
  } else if (filter.category !== null) {
    const have = (cue.category ?? '').toLowerCase();
    if (have !== filter.category.toLowerCase()) return false;
  }
  // Free-text query. Empty / whitespace-only query is a pass.
  const q = filter.query.trim().toLowerCase();
  if (q === '') return true;
  const haystack = [
    cue.number,
    cue.name,
    cue.notes,
    cue.category ?? '',
    sceneLabel,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export function CuesView() {
  const cueList = useStore((s) => s.cueList);
  const library = useStore((s) => s.library);

  const addCue = useStore((s) => s.addCue);
  const duplicateCue = useStore((s) => s.duplicateCue);
  const insertCueAfter = useStore((s) => s.insertCueAfter);
  const insertCueBefore = useStore((s) => s.insertCueBefore);
  const updateCue = useStore((s) => s.updateCue);
  const deleteCue = useStore((s) => s.deleteCue);
  const moveCue = useStore((s) => s.moveCue);
  const fireCue = useStore((s) => s.fireCue);
  const setCuePointer = useStore((s) => s.setCuePointer);
  const goNext = useStore((s) => s.goNext);
  const goPrev = useStore((s) => s.goPrev);
  const resetCues = useStore((s) => s.resetCues);
  const setCueList = useStore((s) => s.setCueList);
  // v1.8 bulk-edit actions — single-update mutations that re-render the
  // table once even when the operator selects every row.
  const bulkUpdateCues = useStore((s) => s.bulkUpdateCues);
  const bulkDeleteCues = useStore((s) => s.bulkDeleteCues);
  const renumberCues = useStore((s) => s.renumberCues);

  const fileRef = useRef<HTMLInputElement>(null);

  // ---- Auto-follow scheduler ------------------------------------------------
  // When a cue with a non-zero followMs fires, schedule a setTimeout that
  // calls goNext() after the delay. Cancel cleanly if anything changes:
  //   - lastFired moved (operator pressed BACK or fired manually)
  //   - the cue list was edited (pointer/cues changed shape)
  //   - the component unmounts (operator switched tabs)
  //
  // Notably, this is the only stateful side-effect in the cues UI; we keep
  // it confined to a single useEffect to make the lifecycle easy to reason
  // about.
  useEffect(() => {
    if (cueList.lastFired < 0) return;
    const fired = cueList.cues[cueList.lastFired];
    if (!fired || !fired.followMs || fired.followMs <= 0) return;
    if (cueList.pointer < 0) return; // already at end-of-list
    const firedAt = cueList.lastFiredAt ?? Date.now();
    const remaining = fired.followMs - (Date.now() - firedAt);
    if (remaining <= 0) {
      // Already past the deadline — fire immediately on the next tick so we
      // don't recurse synchronously inside a render.
      const id = window.setTimeout(() => goNext(), 0);
      return () => window.clearTimeout(id);
    }
    const id = window.setTimeout(() => goNext(), remaining);
    return () => window.clearTimeout(id);
  }, [cueList.lastFired, cueList.lastFiredAt, cueList.pointer, cueList.cues, goNext]);

  // ---- Live countdown tick --------------------------------------------------
  // The Follow column shows a countdown while a cue is "running" (its
  // followMs is in flight). To animate that countdown without re-rendering
  // every cue on every store change, we keep a local 10Hz tick.
  const [, setNow] = useState(0);
  const [previewSlot, setPreviewSlot] = useState<number | null>(null);
  useEffect(() => {
    if (cueList.lastFired < 0) return;
    const fired = cueList.cues[cueList.lastFired];
    if (!fired || !fired.followMs || fired.followMs <= 0) return;
    const id = window.setInterval(() => setNow((n) => n + 1), 100);
    return () => window.clearInterval(id);
  }, [cueList.lastFired, cueList.lastFiredAt, cueList.cues]);

  // Currently-running follow countdown, if any. Used both in the row UI and
  // the transport bar's "running" indicator.
  const runningFollow = (() => {
    if (cueList.lastFired < 0) return null;
    const fired = cueList.cues[cueList.lastFired];
    if (!fired || !fired.followMs || fired.followMs <= 0) return null;
    if (cueList.pointer < 0) return null;
    const firedAt = cueList.lastFiredAt ?? Date.now();
    const remaining = Math.max(0, fired.followMs - (Date.now() - firedAt));
    return { firedIdx: cueList.lastFired, remaining, total: fired.followMs };
  })();

  // Estimated runtime for the entire show — sum of follow times, treating
  // manual cues as instant. This is just an indicator; we deliberately don't
  // claim the show will take exactly this long, since manual cues block.
  const totalFollowMs = cueList.cues.reduce(
    (acc, c) => acc + (c.followMs && c.followMs > 0 ? c.followMs : 0),
    0
  );
  const autoFollowCount = cueList.cues.filter((c) => c.followMs && c.followMs > 0).length;

  function exportCues() {
    const payload: CueFile = {
      version: CUE_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      cueList,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mixme_cues_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /**
   * Print-friendly cuesheet — opens the show running order in a new window
   * formatted for paper/PDF output and triggers the OS print dialog. The
   * window is self-contained (inline CSS, no external assets) so it survives
   * being saved as a file from the browser's "Save Page As" dialog if the
   * operator wants the HTML instead of a PDF.
   *
   * Why a new window rather than rendering inside the cues tab? Because the
   * normal CuesView layout is dark-themed, has interactive controls, and is
   * sized for screens — a print on that surface would burn through ink and
   * be unreadable. Spinning up a fresh window with print-only CSS keeps the
   * concerns cleanly separated.
   *
   * Pop-up blockers occasionally swallow window.open during a non-trusted
   * gesture, but this runs from a button click so we're inside a user
   * activation. We still defensively handle the null return.
   */
  function printCuesheet() {
    const html = renderCueSheetHtml(cueList, library);
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) {
      alert(
        'Could not open the printable cuesheet — your browser may be blocking pop-ups for this page.'
      );
      return;
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
    // The toolbar inside the rendered window has its own Print button, but
    // most operators want to go straight to the print dialog. We delay the
    // call by a tick so layout has a chance to settle on slow machines.
    setTimeout(() => {
      try {
        w.focus();
        w.print();
      } catch {
        /* user can still print from the toolbar inside the new window */
      }
    }, 200);
  }

  async function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseCueFile(JSON.parse(text));
      if ('error' in parsed) {
        alert(`Could not import ${file.name}:\n${parsed.error}`);
        return;
      }
      setCueList(parsed);
    } catch (err) {
      alert(`Could not parse ${file.name}: ${(err as Error).message}`);
    } finally {
      e.target.value = '';
    }
  }

  // Scene slot dropdown options — show every populated slot plus an
  // "(unassigned)" entry for note-only cues.
  const slotOptions: Array<{ id: number; label: string }> = [
    { id: -1, label: '(unassigned)' },
  ];
  for (let i = 0; i < library.slots.length; i++) {
    const s = library.slots[i];
    if (!s) continue;
    slotOptions.push({ id: i, label: `${String(i).padStart(2, '0')} — ${s.meta.name || `slot ${i}`}` });
  }

  const armedCue = cueList.pointer >= 0 ? cueList.cues[cueList.pointer] : null;

  // ---- Filter state (v1.7) -------------------------------------------------
  // Local to the view by design: the filter is an inspection tool, not a
  // saved show parameter. Bouncing back to the view should reset the filter
  // because operators usually want a clean "show me everything" surface when
  // they return mid-show.
  const [filter, setFilter] = useState<CueFilter>(EMPTY_FILTER);

  // Distinct categories and colors actually present in the cue list, used to
  // build the chip rows. We sort categories alphabetically and dedupe
  // case-insensitively (so "VOX" and "vox" don't both show up). Colors keep
  // the canonical palette order so the chip row matches the swatch picker
  // visually.
  const presentCategories = (() => {
    const seen = new Map<string, string>(); // lowercase → first-seen casing
    for (const c of cueList.cues) {
      const cat = (c.category ?? '').trim();
      if (!cat) continue;
      const key = cat.toLowerCase();
      if (!seen.has(key)) seen.set(key, cat);
    }
    return Array.from(seen.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
  })();
  const hasUntaggedCategory = cueList.cues.some(
    (c) => !c.category || c.category.trim().length === 0
  );
  const presentColors = (() => {
    const seen = new Set<ColorCode>();
    for (const c of cueList.cues) {
      if (c.color && c.color !== 'OFF') seen.add(c.color);
    }
    // Keep the master palette order so the chip row reads the same way the
    // operator's tag picker does.
    return colorOptions.filter((c) => seen.has(c));
  })();
  const hasUntaggedColor = cueList.cues.some((c) => !c.color || c.color === 'OFF');

  // Build a per-cue match flag once. We render every cue but hide
  // non-matching rows when a filter is active; computing this in a single
  // pass keeps the table render straightforward.
  function sceneLabelFor(slot: number): string {
    if (slot < 0) return '(unassigned)';
    const s = library.slots[slot];
    if (!s) return `slot ${slot}`;
    return s.meta.name || `slot ${slot}`;
  }
  const filterActive = isFilterActive(filter);
  const cueMatches = filterActive
    ? cueList.cues.map((c) => cueMatchesFilter(c, filter, sceneLabelFor(c.sceneSlot)))
    : cueList.cues.map(() => true);
  const matchCount = cueMatches.reduce((acc, m) => acc + (m ? 1 : 0), 0);
  const armedHidden =
    filterActive && cueList.pointer >= 0 && !cueMatches[cueList.pointer];

  function clearFilter() {
    setFilter(EMPTY_FILTER);
  }

  // ---- Bulk selection state (v1.8) ----------------------------------------
  // Selection lives in the view, not the store: it's an inspection-time
  // workspace concept, not a saved show parameter, and it should reset on
  // tab switch the same way the filter does.
  //
  // We key by cue id (not list index) so a re-order or insert in the middle
  // of the list doesn't accidentally re-select a different row. When a cue
  // is deleted, it falls out of the list automatically — but we also prune
  // dead ids in a useEffect below so the toolbar's count stays honest.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // Anchor index (in original list order) for shift-click range selection.
  // Reset to null whenever the list shape changes underneath us.
  const [selectAnchor, setSelectAnchor] = useState<string | null>(null);

  // Prune ids that no longer exist (after delete / import / undo). Cheap to
  // run on every render — selection is bounded by cue count.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(cueList.cues.map((c) => c.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (live.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [cueList.cues]);

  function toggleSelect(id: string, ev: React.MouseEvent | { shiftKey?: boolean }) {
    const shift = !!ev.shiftKey;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      // Shift-click extends the selection from the anchor through `id` in
      // list order. Without an anchor, fall back to single-toggle.
      if (shift && selectAnchor && selectAnchor !== id) {
        const aIdx = cueList.cues.findIndex((c) => c.id === selectAnchor);
        const bIdx = cueList.cues.findIndex((c) => c.id === id);
        if (aIdx >= 0 && bIdx >= 0) {
          const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
          for (let i = lo; i <= hi; i++) next.add(cueList.cues[i].id);
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (!shift) setSelectAnchor(id);
  }

  // List of selected cue ids in their original list order — needed by
  // renumber and the count badge. We compute it inline rather than memoize
  // because the cue list is small (typically <100 entries).
  const orderedSelectedIds = cueList.cues
    .filter((c) => selectedIds.has(c.id))
    .map((c) => c.id);

  // The set of currently-visible (filter-passing) ids — selection ops can
  // limit themselves to "what the operator can actually see" so a sloppy
  // bulk-tag pass doesn't reach into hidden rows.
  const visibleIds = cueList.cues
    .filter((_, i) => cueMatches[i])
    .map((c) => c.id);
  const visibleSelectedCount = visibleIds.filter((id) => selectedIds.has(id)).length;
  const allVisibleSelected =
    visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleIds.length;

  function selectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleIds) next.add(id);
      return next;
    });
  }
  function clearSelection() {
    setSelectedIds(new Set());
    setSelectAnchor(null);
  }
  function toggleAllVisible() {
    if (allVisibleSelected) {
      // Remove only the visible ones — preserves any hidden-row selection
      // the operator made before applying a filter. This matters because
      // operators sometimes filter to a category, deselect, then filter to
      // a different category to multi-tag; "clear visible" is the move
      // that keeps that workflow sane.
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of visibleIds) next.delete(id);
        return next;
      });
    } else {
      selectAllVisible();
    }
  }

  // ---- Bulk action handlers ----------------------------------------------
  function bulkSetSkip(skip: boolean) {
    if (orderedSelectedIds.length === 0) return;
    bulkUpdateCues(orderedSelectedIds, { skip });
  }
  function bulkSetColor(color: ColorCode) {
    if (orderedSelectedIds.length === 0) return;
    bulkUpdateCues(orderedSelectedIds, { color });
  }
  function bulkSetCategory(category: string) {
    if (orderedSelectedIds.length === 0) return;
    bulkUpdateCues(orderedSelectedIds, { category });
  }
  function bulkClearTags() {
    if (orderedSelectedIds.length === 0) return;
    bulkUpdateCues(orderedSelectedIds, { color: undefined, category: undefined });
  }
  function bulkDeleteSelected() {
    if (orderedSelectedIds.length === 0) return;
    const n = orderedSelectedIds.length;
    const msg =
      n === 1
        ? 'Delete the selected cue?'
        : `Delete ${n} selected cues? This can't be undone.`;
    if (!window.confirm(msg)) return;
    bulkDeleteCues(orderedSelectedIds);
    clearSelection();
  }
  function renumberSelected() {
    if (orderedSelectedIds.length === 0) return;
    if (!window.confirm(`Renumber ${orderedSelectedIds.length} cue(s) sequentially as 1.0, 2.0, 3.0…?`))
      return;
    renumberCues(orderedSelectedIds);
  }
  function renumberAll() {
    if (cueList.cues.length === 0) return;
    if (!window.confirm(`Renumber ALL ${cueList.cues.length} cues sequentially as 1.0, 2.0, 3.0…?`))
      return;
    renumberCues();
  }

  // Local UI state for the bulk-category text input — we keep the typed
  // value and only apply on Enter or button press, mirroring the
  // FollowCell pattern so partial typing doesn't immediately mass-write.
  const [bulkCategoryDraft, setBulkCategoryDraft] = useState('');

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---------- Transport ----------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <button
              onClick={goPrev}
              disabled={cueList.cues.length === 0 || cueList.lastFired <= 0}
              className="px-3 py-2 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-40 disabled:cursor-not-allowed"
              title="Re-fire previous cue"
            >
              ◀ Back
            </button>
            <button
              onClick={goNext}
              disabled={cueList.cues.length === 0 || cueList.pointer === -1}
              className="px-6 py-2 text-base uppercase tracking-widest font-bold bg-accent-green hover:bg-green-400 text-console-950 border border-accent-green rounded disabled:opacity-40 disabled:cursor-not-allowed"
              title="Fire armed cue (Space)"
            >
              ▶ GO
            </button>
            <button
              onClick={resetCues}
              disabled={cueList.cues.length === 0}
              className="px-3 py-2 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-40 disabled:cursor-not-allowed"
              title="Reset pointer to first cue"
            >
              Reset
            </button>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div>
              <span className="text-console-400 mr-1 uppercase tracking-widest text-[10px]">Armed</span>
              <span className="font-mono text-accent-amber">
                {armedCue ? `${armedCue.number} — ${armedCue.name}` : '(end of list)'}
              </span>
            </div>
            <div>
              <span className="text-console-400 mr-1 uppercase tracking-widest text-[10px]">Last fired</span>
              <span className="font-mono text-console-200">
                {cueList.lastFired >= 0 && cueList.cues[cueList.lastFired]
                  ? `${cueList.cues[cueList.lastFired].number} — ${cueList.cues[cueList.lastFired].name}`
                  : '—'}
              </span>
            </div>
            {runningFollow && (
              <div
                className="flex items-center gap-1 px-2 py-1 bg-accent-amber/10 border border-accent-amber/50 rounded"
                title="Auto-follow timer is running. Press GO, BACK, or Reset to cancel."
              >
                <span className="text-[10px] uppercase tracking-widest text-accent-amber">Auto-fire</span>
                <span className="font-mono font-bold text-accent-amber tabular-nums">
                  {fmtDur(runningFollow.remaining)}
                </span>
              </div>
            )}
            <button
              onClick={() => addCue()}
              className="px-3 py-1.5 text-xs uppercase tracking-widest bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded"
            >
              + Add Cue
            </button>
            <button
              onClick={exportCues}
              disabled={cueList.cues.length === 0}
              className="px-3 py-1.5 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-40 disabled:cursor-not-allowed"
              title="Save cue list as JSON"
            >
              Export
            </button>
            <button
              onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
              title="Replace cue list from JSON file"
            >
              Import
            </button>
            <button
              onClick={printCuesheet}
              disabled={cueList.cues.length === 0}
              className="px-3 py-1.5 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-40 disabled:cursor-not-allowed"
              title="Print the show running order (or save as PDF from the print dialog)"
            >
              Print
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={onImport}
            />
          </div>
        </div>
        <div className="text-[10px] text-console-500 mt-2">
          GO advances and recalls the linked scene • Back re-fires the previous cue •
          Skip flag passes a cue without firing • Press Space anywhere to GO
        </div>
      </div>

      {/* ---------- Filter bar (v1.7) -------------------------------- */}
      {cueList.cues.length > 0 && (
        <div className="bg-console-900 border border-console-700 rounded p-2.5 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[260px]">
            <span
              className="text-[10px] uppercase tracking-widest text-console-400 select-none"
              title="Search across cue number, name, notes, category, and the linked scene's name"
            >
              Filter
            </span>
            <input
              type="search"
              value={filter.query}
              onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
              placeholder="Search number, name, notes, category, scene…"
              className="flex-1 bg-console-800 border border-console-700 rounded px-2 py-1 text-xs text-console-100 placeholder:text-console-500 focus:outline-none focus:border-accent-blue"
            />
            {filterActive && (
              <button
                onClick={clearFilter}
                className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
                title="Clear all filter dimensions"
              >
                Clear
              </button>
            )}
            <span
              className={
                'text-[10px] font-mono whitespace-nowrap ' +
                (filterActive ? 'text-accent-amber' : 'text-console-500')
              }
              title={
                filterActive
                  ? `${matchCount} of ${cueList.cues.length} cues match the filter`
                  : `${cueList.cues.length} cues total`
              }
            >
              {filterActive
                ? `${matchCount} / ${cueList.cues.length}`
                : `${cueList.cues.length}`}
            </span>
          </div>

          {/* Category chips ---------------------------------------- */}
          {(presentCategories.length > 0 || hasUntaggedCategory) && (
            <div className="flex items-center gap-1 flex-wrap">
              <span
                className="text-[10px] uppercase tracking-widest text-console-400 mr-1"
                title="Filter to a single category. Click again to clear."
              >
                Cat
              </span>
              {presentCategories.map((cat) => {
                const active = filter.category?.toLowerCase() === cat.toLowerCase();
                return (
                  <button
                    key={cat}
                    onClick={() =>
                      setFilter((f) => ({
                        ...f,
                        category: active ? null : cat,
                      }))
                    }
                    className={
                      'px-1.5 py-0.5 text-[10px] uppercase tracking-wider rounded border transition ' +
                      (active
                        ? 'bg-accent-amber/20 border-accent-amber text-accent-amber'
                        : 'bg-console-800 border-console-700 text-console-300 hover:bg-console-700')
                    }
                    title={`Show only cues tagged "${cat}"`}
                  >
                    {cat}
                  </button>
                );
              })}
              {hasUntaggedCategory && (
                <button
                  onClick={() =>
                    setFilter((f) => ({
                      ...f,
                      category: f.category === '__none__' ? null : '__none__',
                    }))
                  }
                  className={
                    'px-1.5 py-0.5 text-[10px] uppercase tracking-wider rounded border transition ' +
                    (filter.category === '__none__'
                      ? 'bg-accent-amber/20 border-accent-amber text-accent-amber'
                      : 'bg-console-800 border-console-700 text-console-500 hover:bg-console-700')
                  }
                  title="Show only cues without a category tag"
                >
                  —
                </button>
              )}
            </div>
          )}

          {/* Color chips ------------------------------------------- */}
          {(presentColors.length > 0 || hasUntaggedColor) && (
            <div className="flex items-center gap-1 flex-wrap">
              <span
                className="text-[10px] uppercase tracking-widest text-console-400 mr-1"
                title="Filter by color stripe. Click again to clear."
              >
                Color
              </span>
              {presentColors.map((c) => {
                const active = filter.color === c;
                return (
                  <button
                    key={c}
                    onClick={() =>
                      setFilter((f) => ({ ...f, color: active ? null : c }))
                    }
                    className={
                      'w-5 h-5 rounded-full border transition ' +
                      (active
                        ? 'border-white ring-1 ring-accent-amber'
                        : 'border-console-600 hover:border-console-400')
                    }
                    style={{ background: colorHex(c) }}
                    title={`Show only cues with color tag ${c}`}
                  />
                );
              })}
              {hasUntaggedColor && (
                <button
                  onClick={() =>
                    setFilter((f) => ({
                      ...f,
                      color: f.color === '__none__' ? null : '__none__',
                    }))
                  }
                  className={
                    'w-5 h-5 rounded-full border flex items-center justify-center text-[10px] text-console-400 transition ' +
                    (filter.color === '__none__'
                      ? 'border-white ring-1 ring-accent-amber'
                      : 'border-console-600 hover:border-console-400')
                  }
                  title="Show only cues without a color tag"
                >
                  ∅
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* ---------- Bulk-selection toolbar (v1.8) -------------------- */}
      {/*
        Renders only when the operator has at least one cue selected via
        the per-row checkbox. We deliberately position this between the
        filter bar and the table so a vertical scan reads:
          1. transport (top of stack — never moves),
          2. filter (narrow what's visible),
          3. selection toolbar (act on what's visible),
          4. table.
        That layering matches the operator's mental model — filter, then
        select, then act — without the toolbar reflowing the rows below
        when it appears.
      */}
      {orderedSelectedIds.length > 0 && (
        <div className="bg-accent-blue/10 border border-accent-blue/50 rounded p-2.5 flex flex-wrap items-center gap-2">
          <span
            className="text-[10px] uppercase tracking-widest text-accent-blue font-mono"
            title={`${orderedSelectedIds.length} cue(s) selected`}
          >
            {orderedSelectedIds.length} selected
          </span>
          <button
            onClick={clearSelection}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Clear the selection (does not delete cues)"
          >
            Clear
          </button>
          <button
            onClick={selectAllVisible}
            disabled={allVisibleSelected || visibleIds.length === 0}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-30 disabled:cursor-not-allowed"
            title={
              filterActive
                ? 'Extend selection to every visible (filter-passing) cue'
                : 'Select every cue in the list'
            }
          >
            Select all{filterActive ? ' visible' : ''}
          </button>

          <div className="w-px h-5 bg-accent-blue/30 mx-1" aria-hidden />

          {/* Skip toggle ---------------------------------------------- */}
          <button
            onClick={() => bulkSetSkip(true)}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Mark every selected cue as Skip (GO passes them)"
          >
            Skip on
          </button>
          <button
            onClick={() => bulkSetSkip(false)}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Clear the Skip flag on every selected cue"
          >
            Skip off
          </button>

          <div className="w-px h-5 bg-accent-blue/30 mx-1" aria-hidden />

          {/* Color tag swatch picker ---------------------------------- */}
          <span
            className="text-[10px] uppercase tracking-widest text-console-400"
            title="Apply a color stripe to every selected cue. The slashed swatch clears the stripe."
          >
            Color
          </span>
          {colorOptions
            // Keep the bright palette + a clear sentinel — that matches the
            // per-row TagCell picker so the operator sees the same vocabulary
            // in both places.
            .filter((c) => !c.endsWith('i'))
            .map((c) => (
              <button
                key={c}
                onClick={() => bulkSetColor(c)}
                className={
                  'w-5 h-5 rounded-full border border-console-600 hover:border-white transition relative ' +
                  (c === 'OFF' ? 'flex items-center justify-center' : '')
                }
                style={{ background: colorHex(c) }}
                title={
                  c === 'OFF'
                    ? 'Clear the color stripe on every selected cue'
                    : `Set color stripe to ${c} on every selected cue`
                }
              >
                {c === 'OFF' && (
                  <span className="text-[10px] text-console-400 pointer-events-none">∅</span>
                )}
              </button>
            ))}

          <div className="w-px h-5 bg-accent-blue/30 mx-1" aria-hidden />

          {/* Category text input -------------------------------------- */}
          <span
            className="text-[10px] uppercase tracking-widest text-console-400"
            title="Apply a short category label to every selected cue (e.g. VOX, BAND, MC)."
          >
            Cat
          </span>
          <input
            type="text"
            value={bulkCategoryDraft}
            onChange={(e) => setBulkCategoryDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                bulkSetCategory(bulkCategoryDraft.trim());
                e.preventDefault();
              }
            }}
            placeholder="VOX"
            className="w-20 bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-console-100 placeholder:text-console-500 focus:outline-none focus:border-accent-blue"
            title="Type a label and press Enter or click Apply"
          />
          <button
            onClick={() => bulkSetCategory(bulkCategoryDraft.trim())}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Apply the typed category to every selected cue"
          >
            Apply
          </button>
          <button
            onClick={bulkClearTags}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Strip both the color stripe and the category tag from every selected cue"
          >
            Clear tags
          </button>

          <div className="w-px h-5 bg-accent-blue/30 mx-1" aria-hidden />

          <button
            onClick={renumberSelected}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Re-number selected cues sequentially as 1.0, 2.0, 3.0…"
          >
            Renumber
          </button>

          <div className="flex-1" />

          <button
            onClick={bulkDeleteSelected}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-accent-red/20 hover:bg-accent-red/40 text-accent-red border border-accent-red/50 rounded"
            title="Delete every selected cue (asks for confirmation)"
          >
            Delete {orderedSelectedIds.length}
          </button>
        </div>
      )}

      {/* ---------- Hidden-armed warning ----------------------------- */}
      {armedHidden && (
        <div
          className="bg-accent-amber/10 border border-accent-amber/50 rounded px-3 py-2 text-[11px] text-accent-amber flex items-center justify-between"
          title="The filter is hiding the cue that GO will fire next. Adjust the filter or clear it to see the armed cue."
        >
          <span>
            ⚠ Armed cue (
            <span className="font-mono">
              {armedCue ? `${armedCue.number} — ${armedCue.name}` : '?'}
            </span>
            ) is hidden by the active filter. Space / GO will still fire it.
          </span>
          <button
            onClick={clearFilter}
            className="px-2 py-0.5 text-[10px] uppercase tracking-widest bg-accent-amber/20 hover:bg-accent-amber/40 text-accent-amber border border-accent-amber/50 rounded"
          >
            Clear filter
          </button>
        </div>
      )}

      {/* ---------- Cue list ------------------------------------------ */}
      {cueList.cues.length === 0 ? (
        <div className="bg-console-900 border border-console-700 rounded p-8 text-center text-console-400 text-sm">
          <div className="text-console-300 mb-2">No cues yet.</div>
          <button
            onClick={() => addCue()}
            className="px-3 py-1.5 text-xs uppercase tracking-widest bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded"
          >
            Add your first cue
          </button>
        </div>
      ) : (
        <div className="bg-console-900 border border-console-700 rounded overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-console-800 text-[10px] uppercase tracking-widest text-console-400">
              <tr>
                <th className="px-2 py-2 text-center w-8">
                  {/*
                    Header checkbox toggles selection on the visible (filter-
                    passing) rows. We skip the ":indeterminate" pseudo
                    selector because Tailwind doesn't ship it — instead we
                    drive the indeterminate flag imperatively via a ref
                    callback so the tri-state visual matches reality.
                  */}
                  <input
                    type="checkbox"
                    aria-label={
                      allVisibleSelected
                        ? 'Deselect all visible cues'
                        : 'Select all visible cues'
                    }
                    title={
                      allVisibleSelected
                        ? 'Deselect all visible cues'
                        : someVisibleSelected
                        ? `${visibleSelectedCount} of ${visibleIds.length} visible selected — click to extend to all visible`
                        : 'Select all visible cues'
                    }
                    checked={allVisibleSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someVisibleSelected;
                    }}
                    onChange={toggleAllVisible}
                    className="accent-accent-blue cursor-pointer"
                  />
                </th>
                <th className="px-2 py-2 text-left w-8">#</th>
                <th className="px-2 py-2 text-left w-20">Cue</th>
                <th
                  className="px-1 py-2 text-left w-28"
                  title="Optional color stripe and short category tag (e.g. VOX, BAND, MC)."
                >
                  Tag
                </th>
                <th className="px-2 py-2 text-left">Name</th>
                <th className="px-2 py-2 text-left w-56">Scene</th>
                <th className="px-2 py-2 text-left">Notes</th>
                <th
                  className="px-2 py-2 text-left w-24"
                  title="Auto-advance delay. Empty = manual GO. Accepts seconds (5), decimals (1.5), or M:SS / H:MM:SS."
                >
                  Follow
                </th>
                <th className="px-2 py-2 text-center w-16">Skip</th>
                <th className="px-2 py-2 text-right w-72">Actions</th>
              </tr>
            </thead>
            <tbody>
              {/*
                v1.15 — section dividers in the editor.
                We track the previous *visible* (filter-passing) cue's
                category as we walk the list, then drop a labeled divider
                row above any cue whose category differs. Walking visible-
                only cues keeps the boundaries honest under the v1.7 filter:
                if the operator filtered to a single section, no dividers
                appear; if they're scanning across sections, they line up
                with what's actually on screen rather than what the
                underlying list contains. The decision lives in
                core/cueSheet.ts so Show Mode's lookahead, this editor
                table, and the printable cuesheet all draw boundaries at
                the same places — operators rely on visual continuity
                between the editor and the runner.
              */}
              {(() => {
                let prevVisibleCategory: string | undefined = undefined;
                return cueList.cues.map((cue, idx) => {
                  // v1.7 — filter is purely visual. Skip rendering rows that
                  // don't match, but never alter the underlying pointer or
                  // fire behavior. The armed-hidden banner above tells the
                  // operator if their filter is hiding the armed cue.
                  if (!cueMatches[idx]) return null;
                  const dividerLabel = categoryDividerLabel(
                    prevVisibleCategory,
                    cue.category
                  );
                  // Update the running "previous visible" cursor BEFORE we
                  // return — the next iteration's comparison must reference
                  // this row's category, not the one we last drew a divider
                  // for. (A null divider still updates the cursor: a long
                  // VOX run leaves prev='VOX' so the band only re-draws on
                  // the actual transition out of VOX.)
                  prevVisibleCategory = cue.category;
                  const armed = idx === cueList.pointer;
                  const lastFired = idx === cueList.lastFired;
                  const sceneMissing =
                    cue.sceneSlot >= 0 && !library.slots[cue.sceneSlot];
                  // Render the operator's color tag as a left-edge stripe via
                  // an inline boxShadow inset on the first cell. Using
                  // boxShadow rather than borderLeft avoids shifting the rest
                  // of the table column widths around when a stripe appears.
                  const stripeColor =
                    cue.color && cue.color !== 'OFF' ? colorHex(cue.color) : null;
                  const isSelected = selectedIds.has(cue.id);
                  return (
                    <Fragment key={cue.id}>
                      {dividerLabel && (
                        <tr
                          className="bg-console-950/70"
                          aria-hidden="true"
                          title={`Section transition — entering ${dividerLabel}`}
                        >
                          <td colSpan={10} className="px-3 py-1">
                            <div className="flex items-center gap-2">
                              <div className="h-px flex-1 bg-console-700/60" />
                              <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-[0.3em] font-mono bg-console-900 border border-accent-blue/40 rounded text-accent-blue shrink-0">
                                → {dividerLabel}
                              </div>
                              <div className="h-px flex-1 bg-console-700/60" />
                            </div>
                          </td>
                        </tr>
                      )}
                      <tr
                        className={
                          'border-t border-console-700 ' +
                          (isSelected
                            ? 'bg-accent-blue/10 hover:bg-accent-blue/15'
                            : armed
                            ? 'bg-accent-amber/10'
                            : lastFired
                            ? 'bg-accent-green/5'
                            : 'hover:bg-console-800/50')
                        }
                      >
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Select cue ${cue.number || idx + 1}`}
                        title="Toggle selection. Shift-click another row to select a range."
                        checked={isSelected}
                        // Plain onClick gives us the shift-key flag. We
                        // route both onClick and onChange through the same
                        // toggle so the keyboard (space) path still works
                        // — onChange fires for keyboard, onClick for mouse.
                        onClick={(e) => {
                          // onClick fires before onChange flips the box, so
                          // call toggle here and prevent the change handler
                          // from running a second toggle on the same event.
                          toggleSelect(cue.id, e);
                          e.preventDefault();
                        }}
                        onChange={() => {
                          /* handled in onClick; left intentionally blank */
                        }}
                        className="accent-accent-blue cursor-pointer"
                      />
                    </td>
                    <td
                      className="px-2 py-1.5 font-mono text-[11px] text-console-500 cursor-pointer"
                      onClick={() => setCuePointer(idx)}
                      style={
                        stripeColor
                          ? { boxShadow: `inset 4px 0 0 0 ${stripeColor}` }
                          : undefined
                      }
                      title={
                        stripeColor
                          ? `Click to arm this cue • Tag: ${cue.color}`
                          : 'Click to arm this cue'
                      }
                    >
                      {armed ? (
                        <span className="text-accent-amber">●</span>
                      ) : lastFired ? (
                        <span className="text-accent-green">✓</span>
                      ) : (
                        idx + 1
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={cue.number}
                        onChange={(e) => updateCue(cue.id, { number: e.target.value })}
                        className="w-16 bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue"
                      />
                    </td>
                    <td className="px-1 py-1.5">
                      <TagCell
                        cue={cue}
                        onColorChange={(c) =>
                          updateCue(cue.id, {
                            // Normalize OFF → undefined so we don't carry a
                            // dead value through the JSON exports.
                            color: c === 'OFF' ? undefined : c,
                          })
                        }
                        onCategoryChange={(t) =>
                          updateCue(cue.id, {
                            category: t.length > 0 ? t : undefined,
                          })
                        }
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={cue.name}
                        onChange={(e) => updateCue(cue.id, { name: e.target.value })}
                        placeholder="(unnamed)"
                        className="w-full bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-xs text-console-100 focus:outline-none focus:border-accent-blue"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        value={cue.sceneSlot}
                        onChange={(e) =>
                          updateCue(cue.id, { sceneSlot: parseInt(e.target.value, 10) })
                        }
                        className={
                          'w-full bg-console-800 border rounded px-1.5 py-0.5 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue ' +
                          (sceneMissing ? 'border-accent-red' : 'border-console-700')
                        }
                      >
                        {slotOptions.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                        {/* If the cue references a slot that no longer exists, show
                            a placeholder option so the value remains visible. */}
                        {sceneMissing && (
                          <option value={cue.sceneSlot}>
                            ⚠ slot {String(cue.sceneSlot).padStart(2, '0')} (empty)
                          </option>
                        )}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={cue.notes}
                        onChange={(e) => updateCue(cue.id, { notes: e.target.value })}
                        placeholder="Operator note"
                        className="w-full bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-xs text-console-100 focus:outline-none focus:border-accent-blue"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <FollowCell
                        cue={cue}
                        isRunning={!!runningFollow && runningFollow.firedIdx === idx}
                        running={runningFollow}
                        onChange={(ms) => updateCue(cue.id, { followMs: ms > 0 ? ms : undefined })}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        checked={cue.skip}
                        onChange={(e) => updateCue(cue.id, { skip: e.target.checked })}
                        className="accent-accent-amber"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => moveCue(cue.id, -1)}
                          disabled={idx === 0}
                          className="px-1.5 py-0.5 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-30"
                          title="Move up"
                        >
                          ↑
                        </button>
                        <button
                          onClick={() => moveCue(cue.id, 1)}
                          disabled={idx === cueList.cues.length - 1}
                          className="px-1.5 py-0.5 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-30"
                          title="Move down"
                        >
                          ↓
                        </button>
                        <button
                          onClick={() => insertCueBefore(cue.id)}
                          className="px-1.5 py-0.5 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded"
                          title="Insert a fresh cue ABOVE this one (auto-numbered between previous and this)"
                        >
                          +↑
                        </button>
                        <button
                          onClick={() => insertCueAfter(cue.id)}
                          className="px-1.5 py-0.5 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded"
                          title="Insert a fresh cue BELOW this one (auto-numbered between this and next)"
                        >
                          +↓
                        </button>
                        <button
                          onClick={() => setPreviewSlot(cue.sceneSlot)}
                          disabled={cue.sceneSlot < 0 || sceneMissing}
                          className="px-1.5 py-0.5 text-[11px] uppercase tracking-wider bg-console-700 hover:bg-console-600 border border-console-600 rounded disabled:opacity-30 disabled:cursor-not-allowed"
                          title="Preview what this cue's recall would change in the live edit buffer (no fire)"
                        >
                          Preview
                        </button>
                        <button
                          onClick={() => fireCue(idx)}
                          className="px-1.5 py-0.5 text-[11px] uppercase tracking-wider bg-accent-green/30 hover:bg-accent-green/50 text-accent-green border border-accent-green/50 rounded"
                          title="Fire this cue now"
                        >
                          Fire
                        </button>
                        <button
                          onClick={() => duplicateCue(cue.id)}
                          className="px-1.5 py-0.5 text-[11px] uppercase tracking-wider bg-console-700 hover:bg-console-600 border border-console-600 rounded"
                          title="Insert a copy of this cue immediately after it"
                        >
                          Dup
                        </button>
                        <button
                          onClick={() => deleteCue(cue.id)}
                          className="px-1.5 py-0.5 text-[11px] uppercase tracking-wider bg-accent-red/20 hover:bg-accent-red/40 text-accent-red border border-accent-red/40 rounded"
                          title="Delete this cue"
                        >
                          Del
                        </button>
                      </div>
                      </td>
                    </tr>
                  </Fragment>
                );
                });
              })()}
            </tbody>
          </table>
          {filterActive && matchCount === 0 && (
            <div className="px-4 py-6 text-center text-[12px] text-console-400 border-t border-console-700">
              <div className="text-console-300 mb-1">
                No cues match the current filter.
              </div>
              <button
                onClick={clearFilter}
                className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
              >
                Clear filter
              </button>
            </div>
          )}
        </div>
      )}

      {/* ---------- Totals -------------------------------------------- */}
      {cueList.cues.length > 0 && (
        <div className="bg-console-900 border border-console-700 rounded p-3 flex items-center gap-6 text-[11px] text-console-300 flex-wrap">
          <div>
            <span className="text-[10px] uppercase tracking-widest text-console-400 mr-2">Cues</span>
            <span className="font-mono text-console-100">{cueList.cues.length}</span>
          </div>
          <div>
            <span className="text-[10px] uppercase tracking-widest text-console-400 mr-2">Auto</span>
            <span className="font-mono text-console-100">{autoFollowCount}</span>
          </div>
          {filterActive && (
            <div title="Cues currently shown by the filter (out of total)">
              <span className="text-[10px] uppercase tracking-widest text-console-400 mr-2">Shown</span>
              <span className="font-mono text-accent-amber">
                {matchCount}
              </span>
              <span className="text-console-500"> / {cueList.cues.length}</span>
            </div>
          )}
          <div>
            <span className="text-[10px] uppercase tracking-widest text-console-400 mr-2">Auto run-time</span>
            <span className="font-mono text-console-100" title="Sum of all follow times — manual cues block this estimate.">
              {fmtDur(totalFollowMs)}
            </span>
          </div>
          <div className="flex-1" />
          <button
            onClick={renumberAll}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Re-number every cue sequentially as 1.0, 2.0, 3.0… A cleanup pass for shows where rehearsal-bisecting (3.5, 3.6, …) has left the list looking messy."
          >
            Renumber all
          </button>
        </div>
      )}

      {/* ---------- Help footer --------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 text-[11px] text-console-400 leading-relaxed">
        <div className="text-[10px] uppercase tracking-widest text-console-300 font-semibold mb-1">
          About Cues
        </div>
        Cues let you script a show as an ordered list of scene recalls. Press{' '}
        <span className="font-mono text-accent-amber">GO</span> (or the spacebar) to fire the armed cue —
        MixMe will recall the linked scene into the live editor and advance the pointer to the next cue.
        Use <span className="font-mono">Skip</span> for placeholder cues you want to step past, and the
        <span className="font-mono"> ↑ / ↓</span> arrows to re-order during rehearsal. Set a{' '}
        <span className="font-mono text-accent-amber">Follow</span> time to auto-fire the next cue after a
        delay (great for pre-rolls, scripted transitions, or click-track shows); leave it blank for a
        manual cue. Pressing GO, BACK, or Reset cancels any auto-follow timer in flight. Use the{' '}
        <span className="font-mono">+↑ / +↓</span> buttons to insert a fresh cue above or below an
        existing row (auto-numbered between neighbors), and the <span className="font-mono">Tag</span>{' '}
        column to color-stripe and label cues by section — the stripe and category pill carry through
        to Show Mode for at-a-glance scanning during the show. The{' '}
        <span className="font-mono">Filter</span> bar above the list narrows what's visible by free-text
        search (number, name, notes, category, scene name) plus category and color chips drawn from the
        cues you've actually tagged — purely a visual aid, never affects which cue GO will fire. If a
        filter is hiding the armed cue, a banner above the table calls it out so you don't miss it.
        Tick the per-row checkboxes (or the header checkbox to grab everything visible) to act on many
        cues at once — Skip on/off, color stripe, category, or delete in one shot. Shift-click a checkbox
        to extend the selection from the previous one in list order.{' '}
        <span className="font-mono">Renumber</span> in the bulk toolbar re-numbers just the selected cues
        sequentially; <span className="font-mono">Renumber all</span> in the totals bar tidies the entire
        list — handy for shows where rehearsal-bisecting has left a mess of 3.5 / 3.6 / 3.7 entries.
        Cues survive scene-level undo/redo and reference scenes by slot, so re-saving a slot updates
        every cue that targets it. The per-row <span className="font-mono">Preview</span> button shows
        exactly what the cue's bound scene would change in the live edit buffer (accounting for active
        recall safes) before you ever fire it — engineer-side safety net for catching wrong-slot bindings
        during cue building, distinct from the green Fire button which actually recalls.
      </div>

      <RecallPreviewModal slot={previewSlot} onClose={() => setPreviewSlot(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// FollowCell — editable Follow-time input for a single row.
//
// We keep the text in local state so the operator can mid-type ("1:" while
// composing "1:30") without the parser fighting them. We only commit on
// blur or Enter, snapping the field back to the canonical formatted value.
// While the cue's auto-follow timer is in flight, the cell flips into a
// live countdown view instead of an input.
// ---------------------------------------------------------------------------

interface FollowCellProps {
  cue: Cue;
  isRunning: boolean;
  running: { firedIdx: number; remaining: number; total: number } | null;
  onChange: (ms: number) => void;
}

function FollowCell({ cue, isRunning, running, onChange }: FollowCellProps) {
  const ms = cue.followMs ?? 0;
  // Local draft string so partial typing doesn't snap.
  const [draft, setDraft] = useState<string | null>(null);

  // External writes (e.g. duplicate, import) clear the draft so the new
  // value shows immediately.
  useEffect(() => {
    setDraft(null);
  }, [ms]);

  if (isRunning && running) {
    const pct = running.total > 0 ? Math.max(0, Math.min(100, (running.remaining / running.total) * 100)) : 0;
    return (
      <div
        className="relative w-20 px-1.5 py-0.5 rounded border border-accent-amber/60 bg-accent-amber/10 text-xs font-mono text-accent-amber tabular-nums overflow-hidden"
        title="Counting down to auto-fire of the next cue"
      >
        <div
          className="absolute inset-y-0 left-0 bg-accent-amber/20 pointer-events-none"
          style={{ width: `${pct}%` }}
        />
        <span className="relative">{fmtDur(running.remaining)}</span>
      </div>
    );
  }

  const display = draft ?? (ms > 0 ? fmtDur(ms) : '');

  function commit(text: string) {
    const parsed = parseDur(text);
    if (parsed === null) {
      // Bad input — discard the draft so the cell snaps back.
      setDraft(null);
      return;
    }
    onChange(parsed);
    setDraft(null);
  }

  return (
    <input
      value={display}
      placeholder="manual"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit((e.target as HTMLInputElement).value);
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={
        'w-20 bg-console-800 border rounded px-1.5 py-0.5 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue ' +
        (ms > 0 ? 'border-accent-amber/40' : 'border-console-700')
      }
      title="Auto-advance delay. Examples: 5 (5s), 1.5 (1.5s), 1:05 (65s), 1:01:40 (1h 1m 40s). Empty = manual."
    />
  );
}

// ---------------------------------------------------------------------------
// TagCell — color swatch + free-form category text for a single cue row.
//
// Compressed UI: a clickable color swatch sits to the left, and a small text
// input for the category fills the remaining width. Clicking the swatch
// cycles through the M32R color palette in operator-friendly order
// (OFF → RD → GN → YE → BL → CY → MG → WH → OFF), so a fast operator can
// stamp colors with successive clicks. Right-click pops the full picker via
// a hidden <select> that's overlaid on the swatch — keyboard-accessible too.
// ---------------------------------------------------------------------------

interface TagCellProps {
  cue: Cue;
  onColorChange: (c: ColorCode) => void;
  onCategoryChange: (s: string) => void;
}

// Operator-friendly cycle order: skip the dim "i" variants from the cycle
// because those are mostly used to dim the channel scribble strip on the
// console itself; for cue stripes the bright variants read better from
// across a backstage room. The full picker (right-click) still exposes them.
const CYCLE_ORDER: ColorCode[] = ['OFF', 'RD', 'GN', 'YE', 'BL', 'CY', 'MG', 'WH'];

function nextColor(c: ColorCode | undefined): ColorCode {
  const cur = c ?? 'OFF';
  const i = CYCLE_ORDER.indexOf(cur);
  // Anything not in the cycle (the dim "i" variants) reverts to OFF on click,
  // which is what an operator would expect — "I clicked it, take me back to
  // a known state".
  if (i === -1) return 'OFF';
  return CYCLE_ORDER[(i + 1) % CYCLE_ORDER.length];
}

function TagCell({ cue, onColorChange, onCategoryChange }: TagCellProps) {
  const color = cue.color ?? 'OFF';
  const swatch = colorHex(color);
  // Local draft for the category input — same pattern as FollowCell, so
  // partial typing doesn't snap on every keystroke (commits on blur).
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    setDraft(null);
  }, [cue.category]);

  return (
    <div className="flex items-center gap-1 w-full">
      <div className="relative">
        <button
          type="button"
          onClick={() => onColorChange(nextColor(cue.color))}
          className="w-4 h-4 rounded-full border border-console-600 shrink-0 focus:outline-none focus:ring-1 focus:ring-accent-blue"
          style={{ background: swatch }}
          title={
            color === 'OFF'
              ? 'No color tag — click to cycle through colors. Right-click for full picker.'
              : `Color: ${color} — click to cycle. Right-click for full picker.`
          }
        />
        {/* Hidden full-palette picker overlaid on the swatch. Visually
            invisible but accessible by keyboard navigation and right-click,
            and gives operators an escape hatch to the dim-variant colors
            that the cycle button intentionally skips. */}
        <select
          value={color}
          onChange={(e) => onColorChange(e.target.value as ColorCode)}
          className="absolute inset-0 opacity-0 cursor-pointer"
          title="Pick a color"
        >
          {colorOptions.map((c) => (
            <option key={c} value={c}>
              {c === 'OFF' ? '— no color —' : c}
            </option>
          ))}
        </select>
      </div>
      <input
        value={draft ?? cue.category ?? ''}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          // Trim then commit so trailing whitespace doesn't bloat exports.
          const next = e.target.value.trim();
          onCategoryChange(next);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(null);
            (e.target as HTMLInputElement).blur();
          }
        }}
        placeholder="—"
        className="w-20 bg-console-800 border border-console-700 rounded px-1.5 py-0.5 text-[11px] uppercase tracking-wider text-console-100 focus:outline-none focus:border-accent-blue"
        title="Category tag — short label like VOX, BAND, MC. Free-form."
      />
    </div>
  );
}
