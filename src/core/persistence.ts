// Local persistence for the scene library, edit buffer, and cue list.
//
// MixMe is fully client-side, so survival across reloads boils down to
// localStorage. We snapshot the parts of the store that represent "user
// work" — the scene library, the in-progress edit buffer, and the cue list
// — and re-hydrate them on next boot. Undo/redo history is intentionally
// excluded: it's expensive to serialize and unnecessary across sessions.
//
// Storage envelope is versioned so we can evolve the schema without
// silently corrupting older data. If the version doesn't match, we ignore
// the saved blob and fall back to defaults.

import type {
  CueList,
  RecallFilter,
  Scene,
  SceneLibrary,
  ShowClock,
  ShowLog,
  ShowLogEntry,
  ShowLogEntryKind,
  ShowPrefs,
  SnippetLibrary,
} from '../types/scene';
import {
  clampLookahead,
  clampMarkerPresets,
  clampShowTargetMs,
  DEFAULT_MARKER_PRESETS,
  emptyRecallFilter,
  emptyShowClock,
  emptyShowLog,
  emptyShowPrefs,
  SHOW_LOG_DEFAULT_CAP,
} from '../types/scene';

/** localStorage key. Bump only when the on-disk schema changes. */
export const PERSIST_KEY = 'mixme.persistence.v1';

/** Schema version embedded in saved blobs. */
const PERSIST_VERSION = 1;

export interface PersistedState {
  library: SceneLibrary;
  current: Scene;
  dirty: boolean;
  cueList: CueList;
  snippetLibrary: SnippetLibrary;
  /** User's preferred BPM (Tempo tab + header badge). Defaults to 120. */
  tempoBpm: number;
  /** Recall safes — operator-side state, not part of the .scn export. */
  recallFilter: RecallFilter;
  /** Show clock — global wall-clock timer surfaced in the header & Tempo tab. */
  showClock: ShowClock;
  /** Show log — operator-side audit trail of cue fires + manual markers. */
  showLog: ShowLog;
  /** Operator preferences — Show Mode lookahead count, etc. */
  showPrefs: ShowPrefs;
}

interface PersistEnvelope {
  version: number;
  savedAt: string;
  library: SceneLibrary;
  current: Scene;
  dirty: boolean;
  cueList: CueList;
  /** Optional — older blobs predate the snippet library. */
  snippetLibrary?: SnippetLibrary;
  /** Optional — older blobs predate the tempo store. */
  tempoBpm?: number;
  /** Optional — older blobs predate the recall filter. */
  recallFilter?: RecallFilter;
  /** Optional — older blobs predate the show clock. */
  showClock?: ShowClock;
  /** Optional — older blobs predate the show log. */
  showLog?: ShowLog;
  /** Optional — older blobs predate the operator-prefs slice. */
  showPrefs?: ShowPrefs;
}

/**
 * Read and validate a previously-saved state blob. Returns null if there is
 * nothing saved, the blob is malformed, or the schema version doesn't match.
 *
 * The validation is intentionally shallow — we trust our own writer not to
 * produce garbage, but we want to fail safe on stale schemas or hand-edited
 * storage.
 */
export function loadPersisted(): PersistedState | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return null;
  }
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(PERSIST_KEY);
  } catch {
    // Some privacy modes throw on access; treat as "nothing saved".
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistEnvelope> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.version !== PERSIST_VERSION) return null;
    if (!parsed.library || !Array.isArray(parsed.library.slots)) return null;
    if (!parsed.current || !parsed.current.meta) return null;
    if (!parsed.cueList || !Array.isArray(parsed.cueList.cues)) return null;
    // The snippet library was added after the v1 envelope was first
    // shipped, so we tolerate its absence and fall back to an empty
    // library for older blobs. Bumping PERSIST_VERSION would force every
    // existing user to lose their work on first load — strictly worse
    // than silently filling in the new field.
    const snippetLibrary: SnippetLibrary =
      parsed.snippetLibrary && Array.isArray(parsed.snippetLibrary.snippets)
        ? (parsed.snippetLibrary as SnippetLibrary)
        : { snippets: [] };
    // Tempo BPM: tolerate missing field for back-compat with older blobs;
    // also clamp to a sane musical range so a hand-edited 0 / NaN doesn't
    // break the delay-time math.
    const rawBpm = typeof parsed.tempoBpm === 'number' ? parsed.tempoBpm : 120;
    const tempoBpm = Number.isFinite(rawBpm) && rawBpm >= 20 && rawBpm <= 400 ? rawBpm : 120;
    // Recall filter was added after the v1 envelope first shipped — same
    // back-compat treatment as the snippet library: tolerate absence and
    // fall back to an empty filter rather than dropping the whole blob.
    const rfRaw = parsed.recallFilter;
    const recallFilter: RecallFilter =
      rfRaw && typeof rfRaw === 'object' && rfRaw.elements && rfRaw.globals
        ? {
            elements: rfRaw.elements,
            globals: rfRaw.globals,
            enabled: typeof rfRaw.enabled === 'boolean' ? rfRaw.enabled : true,
          }
        : emptyRecallFilter();
    // Show clock — same back-compat treatment: tolerate absence and clamp
    // any malformed numeric fields to a safe default. We deliberately allow
    // a "running with non-null startedAt" blob through; the store's
    // initialState() normalizes it to paused so a refresh during a show
    // doesn't double-count.
    const scRaw = parsed.showClock as Partial<ShowClock> | undefined;
    let showClock: ShowClock;
    if (scRaw && typeof scRaw === 'object') {
      const baseElapsed =
        typeof scRaw.baseElapsed === 'number' &&
        Number.isFinite(scRaw.baseElapsed) &&
        scRaw.baseElapsed >= 0
          ? scRaw.baseElapsed
          : 0;
      const startedAt =
        typeof scRaw.startedAt === 'number' && Number.isFinite(scRaw.startedAt)
          ? scRaw.startedAt
          : null;
      showClock = {
        running: !!scRaw.running,
        baseElapsed,
        startedAt,
        autoStartOnGo: scRaw.autoStartOnGo !== false, // default true
      };
    } else {
      showClock = emptyShowClock();
    }
    // Show log — same back-compat treatment. We validate every entry rather
    // than trusting the blob: a hand-edited storage entry with a bogus row
    // shape would crash the renderer if we let it through. Bad rows are
    // dropped silently; a totally malformed log falls back to empty.
    const slRaw = parsed.showLog as Partial<ShowLog> | undefined;
    let showLog: ShowLog;
    if (slRaw && typeof slRaw === 'object' && Array.isArray(slRaw.entries)) {
      const entries: ShowLogEntry[] = [];
      for (const r of slRaw.entries as unknown[]) {
        if (!r || typeof r !== 'object') continue;
        const e = r as Partial<ShowLogEntry>;
        const kind = e.kind as ShowLogEntryKind | undefined;
        if (kind !== 'cue' && kind !== 'marker') continue;
        if (typeof e.id !== 'string' || typeof e.label !== 'string') continue;
        if (typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt)) continue;
        const elapsed =
          typeof e.showElapsed === 'number' && Number.isFinite(e.showElapsed)
            ? e.showElapsed
            : -1;
        const sceneSlot =
          typeof e.sceneSlot === 'number' && Number.isFinite(e.sceneSlot) && e.sceneSlot >= 0
            ? e.sceneSlot
            : undefined;
        // cueCategory is the most recent addition — older blobs lack it
        // entirely, and a hand-edited row could plausibly carry whitespace
        // padding. Trim before persisting so the post-show "by section"
        // breakdown sees the same vocabulary as fresh fires; coerce empty
        // strings to absent so untagged cues collapse into one bucket
        // rather than fragmenting across "" / undefined.
        const cueCategory =
          typeof e.cueCategory === 'string' && e.cueCategory.trim().length > 0
            ? e.cueCategory.trim()
            : undefined;
        entries.push({
          id: e.id,
          firedAt: e.firedAt,
          showElapsed: elapsed,
          kind,
          ...(typeof e.cueNumber === 'string' ? { cueNumber: e.cueNumber } : {}),
          label: e.label,
          ...(sceneSlot !== undefined ? { sceneSlot } : {}),
          ...(cueCategory ? { cueCategory } : {}),
          ...(typeof e.note === 'string' && e.note.length > 0 ? { note: e.note } : {}),
        });
      }
      const cap =
        typeof slRaw.cap === 'number' && Number.isFinite(slRaw.cap) && slRaw.cap > 0
          ? Math.floor(slRaw.cap)
          : SHOW_LOG_DEFAULT_CAP;
      showLog = { entries, cap };
    } else {
      showLog = emptyShowLog();
    }
    // Show prefs — same back-compat treatment. Older blobs lack the field
    // entirely; we tolerate that and fall back to defaults. The lookahead
    // count is run through `clampLookahead` so a hand-edited out-of-range
    // value can't cause the lookahead panel to render an absurd number of
    // rows.
    const spRaw = parsed.showPrefs as Partial<ShowPrefs> | undefined;
    let showPrefs: ShowPrefs;
    if (spRaw && typeof spRaw === 'object') {
      // targetMs was added after the showPrefs slice first shipped, so we
      // tolerate its absence and run the value through `clampShowTargetMs`
      // which falls back to 0 ("no target") for missing or out-of-range
      // inputs. Same pattern as `clampLookahead` above.
      //
      // markerPresets (v1.22) — also added after the slice first shipped.
      // A pre-v1.22 blob lacks the field entirely; we tolerate that and
      // backfill the default roster so the operator gets useful chips on
      // first load after the upgrade rather than a surprising empty row.
      // An explicit empty array is preserved (an operator who wiped the
      // roster shouldn't have it re-appear after a refresh).
      const presets = spRaw.markerPresets === undefined
        ? [...DEFAULT_MARKER_PRESETS]
        : clampMarkerPresets(spRaw.markerPresets);
      showPrefs = {
        lookahead: clampLookahead(spRaw.lookahead),
        targetMs: clampShowTargetMs(spRaw.targetMs),
        markerPresets: presets,
      };
    } else {
      showPrefs = emptyShowPrefs();
    }
    return {
      library: parsed.library as SceneLibrary,
      current: parsed.current as Scene,
      dirty: !!parsed.dirty,
      cueList: parsed.cueList as CueList,
      snippetLibrary,
      tempoBpm,
      recallFilter,
      showClock,
      showLog,
      showPrefs,
    };
  } catch {
    // Corrupt JSON — drop it and start fresh.
    return null;
  }
}

/**
 * Snapshot the persistable subset of the store and write it to
 * localStorage. Quietly swallows quota errors (private mode, full disk) —
 * persistence is best-effort and must not break the app.
 */
export function savePersisted(state: PersistedState): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  const envelope: PersistEnvelope = {
    version: PERSIST_VERSION,
    savedAt: new Date().toISOString(),
    library: state.library,
    current: state.current,
    dirty: state.dirty,
    cueList: state.cueList,
    snippetLibrary: state.snippetLibrary,
    tempoBpm: state.tempoBpm,
    recallFilter: state.recallFilter,
    showClock: state.showClock,
    showLog: state.showLog,
    showPrefs: state.showPrefs,
  };
  try {
    window.localStorage.setItem(PERSIST_KEY, JSON.stringify(envelope));
  } catch {
    // QuotaExceededError or SecurityError — silently fail.
  }
}

/** Wipe the saved blob — used by the "Forget saved data" affordance. */
export function clearPersisted(): void {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(PERSIST_KEY);
  } catch {
    /* noop */
  }
}

/**
 * Returns the timestamp of the last successful save, or null if none.
 * Used by the UI to surface "last saved at …" without triggering a load.
 */
export function lastSavedAt(): string | null {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistEnvelope>;
    return typeof parsed.savedAt === 'string' ? parsed.savedAt : null;
  } catch {
    return null;
  }
}
