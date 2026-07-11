// Per-element operator notes — free-form text that the engineer can attach
// to any channel / aux / FX return / bus / matrix / main / DCA.
//
// Real-world workflow: a touring engineer wants to scribble things like
//   "MIC IS BROKEN — REPLACE BEFORE NEXT SHOW"
//   "vocal compression too hot, drop ratio at next soundcheck"
//   "this DCA is BGV — volunteer engineers, please don't touch"
// onto the strip itself, the way they would with a grease pencil on a
// physical console's scribble strip. None of this travels with the .scn
// file (the M32R has no concept of operator commentary), so we store these
// notes operator-side in localStorage — same envelope/version pattern as
// the agent skills library. They survive reloads, they don't bloat the
// scene export, and they're easy to wipe with a single "Forget notes"
// affordance.
//
// Keys are encoded as `<kind>:<index>` so the storage map is flat and
// trivial to iterate. The encoding is exposed so callers can compose keys
// from a SelectedRef without touching the wire format.
//
// We deliberately keep this module dependency-free: no React, no Zustand,
// no scene-type imports. The panel that uses it is responsible for
// re-reading after writes (or subscribing via the storage event for cross-
// tab updates — handled below).

const STORAGE_KEY = 'mixme.channelNotes.v1';

/** Element kinds that can carry an operator note. Mirrors SelectedRef.kind. */
export type NotesKind =
  | 'channel'
  | 'auxin'
  | 'fxrtn'
  | 'bus'
  | 'matrix'
  | 'main_st'
  | 'main_m'
  | 'dca';

export interface ChannelNote {
  /** Free-form text. Trimmed on save; empty notes are deleted, not stored. */
  text: string;
  /** Wall-clock ms epoch of the last write. Used to render "edited 5m ago". */
  updatedAt: number;
}

export type NotesMap = Record<string, ChannelNote>;

/**
 * Compose the storage key for an element. Kind + index (where applicable).
 * For singletons (main_st, main_m) the index is ignored.
 */
export function noteKey(kind: NotesKind, index?: number): string {
  if (kind === 'main_st' || kind === 'main_m') return kind;
  return `${kind}:${index ?? 0}`;
}

/** Read the entire notes map from storage. Returns {} on first run / errors. */
export function loadNotes(): NotesMap {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: NotesMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const note = v as Partial<ChannelNote>;
      if (typeof note.text !== 'string') continue;
      // Defensive trim — a hand-edited blob could carry whitespace-only
      // notes. We treat those as absent, same as the writer below.
      const text = note.text;
      if (text.trim().length === 0) continue;
      const ts =
        typeof note.updatedAt === 'number' && Number.isFinite(note.updatedAt)
          ? note.updatedAt
          : 0;
      out[k] = { text, updatedAt: ts };
    }
    return out;
  } catch {
    return {};
  }
}

/** Persist the entire notes map. Quota / disabled storage fail silently. */
function saveAll(notes: NotesMap): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
  } catch {
    /* noop */
  }
}

/** Read one note by kind+index. Returns null when absent. */
export function getNote(kind: NotesKind, index?: number): ChannelNote | null {
  const all = loadNotes();
  const k = noteKey(kind, index);
  return all[k] ?? null;
}

/**
 * Write one note. Empty / whitespace-only text deletes the entry rather
 * than storing a blank — the panel should re-render the placeholder in
 * that case. Returns the updated map so callers can avoid an extra read.
 */
export function setNote(kind: NotesKind, index: number | undefined, text: string): NotesMap {
  const all = loadNotes();
  const k = noteKey(kind, index);
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    delete all[k];
  } else {
    all[k] = { text: trimmed, updatedAt: Date.now() };
  }
  saveAll(all);
  return all;
}

/** Erase one note. No-op if it didn't exist. */
export function deleteNote(kind: NotesKind, index?: number): NotesMap {
  const all = loadNotes();
  const k = noteKey(kind, index);
  if (k in all) {
    delete all[k];
    saveAll(all);
  }
  return all;
}

/** Drop everything. Used by the "Forget all notes" affordance. */
export function clearAllNotes(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* noop */
  }
}

/** How many notes are currently stored. Cheap — Object.keys, no parse work. */
export function countNotes(): number {
  return Object.keys(loadNotes()).length;
}

/**
 * Decode a storage key back into its kind/index. Returns null for malformed
 * keys; this is mostly a defensive helper for the export/import paths and
 * the future Notes browser.
 */
export function parseNoteKey(key: string): { kind: NotesKind; index?: number } | null {
  if (key === 'main_st' || key === 'main_m') {
    return { kind: key };
  }
  const i = key.indexOf(':');
  if (i < 0) return null;
  const kind = key.slice(0, i) as NotesKind;
  const idx = Number(key.slice(i + 1));
  if (
    kind !== 'channel' &&
    kind !== 'auxin' &&
    kind !== 'fxrtn' &&
    kind !== 'bus' &&
    kind !== 'matrix' &&
    kind !== 'dca'
  ) {
    return null;
  }
  if (!Number.isFinite(idx) || idx < 0) return null;
  return { kind, index: idx };
}

/**
 * Human-readable label for a note key — e.g. "Channel 04", "Aux In 2",
 * "Bus 16", "Main M". Used by the upcoming Notes browser; kept here so any
 * caller with a key string in hand can render a stable header without
 * pulling in the scene to look up names.
 */
export function describeNoteKey(key: string): string {
  const parsed = parseNoteKey(key);
  if (!parsed) return key;
  const idx = parsed.index ?? 0;
  switch (parsed.kind) {
    case 'channel': return `Channel ${String(idx).padStart(2, '0')}`;
    case 'auxin':   return `Aux In ${idx}`;
    case 'fxrtn':   return `FX Return ${idx}`;
    case 'bus':     return `Bus ${idx}`;
    case 'matrix':  return `Matrix ${idx}`;
    case 'dca':     return `DCA ${idx}`;
    case 'main_st': return 'Main ST';
    case 'main_m':  return 'Main M';
  }
}

/**
 * "5m ago" / "just now" / "2h ago" / "3d ago" helpers for the panel
 * footer. Kept minimal — engineers don't need a Date.toLocaleString here,
 * they want a quick "is this stale" glance. Returns null if the timestamp
 * is missing/zero (legacy notes pre-timestamp).
 */
export function fmtUpdatedAt(ts: number, now: number = Date.now()): string | null {
  if (!ts) return null;
  const diff = Math.max(0, now - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  const yr = Math.floor(mo / 12);
  return `${yr}y ago`;
}

/**
 * Subscribe to cross-tab updates. The browser fires a `storage` event on
 * every other tab whenever localStorage is mutated; this lets the Notes
 * browser refresh itself when the operator edits a note in a second
 * window. Returns an unsubscribe fn.
 *
 * Note: the same-tab writer doesn't fire its own `storage` event (browser
 * spec), so the panel that wrote the note must trigger its own re-read.
 * This subscription only covers the cross-tab case.
 */
export function subscribeNotesChanged(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  function onStorage(e: StorageEvent) {
    if (e.key === null || e.key === STORAGE_KEY) handler();
  }
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/**
 * Bundle the current notes map into a JSON string suitable for sharing or
 * inclusion in a project bundle. Mirrors the agent-skills exporter's shape
 * so future merging logic can live alongside it.
 */
export function formatNotesBundle(notes: NotesMap = loadNotes()): string {
  const envelope = {
    kind: 'mixme.channelNotes',
    version: 1,
    exportedAt: new Date().toISOString(),
    notes,
  };
  return JSON.stringify(envelope, null, 2);
}

/**
 * Parse a bundle produced by `formatNotesBundle`. Returns either the
 * decoded map or a structured error so callers can surface a helpful
 * message instead of a raw exception.
 */
export function parseNotesBundle(text: string): { notes: NotesMap } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { error: `Could not parse JSON: ${(e as Error).message}` };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { error: 'Bundle is not a JSON object.' };
  }
  const env = parsed as { kind?: unknown; version?: unknown; notes?: unknown };
  if (env.kind !== 'mixme.channelNotes') {
    return { error: 'Bundle is not a MixMe notes export.' };
  }
  if (env.version !== 1) {
    return { error: `Unsupported bundle version: ${String(env.version)}` };
  }
  if (!env.notes || typeof env.notes !== 'object') {
    return { error: 'Bundle is missing the notes map.' };
  }
  const out: NotesMap = {};
  for (const [k, v] of Object.entries(env.notes as Record<string, unknown>)) {
    if (!parseNoteKey(k)) continue; // drop unknown keys silently
    if (!v || typeof v !== 'object') continue;
    const n = v as Partial<ChannelNote>;
    if (typeof n.text !== 'string' || n.text.trim().length === 0) continue;
    const ts =
      typeof n.updatedAt === 'number' && Number.isFinite(n.updatedAt) ? n.updatedAt : 0;
    out[k] = { text: n.text, updatedAt: ts };
  }
  return { notes: out };
}

/**
 * Merge an imported notes map onto the existing one. Conflicts (same key
 * present in both) are resolved by `updatedAt` — the newer note wins. Ties
 * keep the existing local note. Returns counts so the importer can surface
 * an "added X, kept Y, replaced Z" toast.
 */
export interface MergeResult {
  merged: NotesMap;
  added: number;
  replaced: number;
  kept: number;
}

export function mergeNotes(existing: NotesMap, incoming: NotesMap): MergeResult {
  const out: NotesMap = { ...existing };
  let added = 0;
  let replaced = 0;
  let kept = 0;
  for (const [k, n] of Object.entries(incoming)) {
    const cur = out[k];
    if (!cur) {
      out[k] = n;
      added += 1;
      continue;
    }
    if (n.updatedAt > cur.updatedAt) {
      out[k] = n;
      replaced += 1;
    } else {
      kept += 1;
    }
  }
  return { merged: out, added, replaced, kept };
}

/** Filename for an exported notes bundle. Timestamped to avoid collisions. */
export function notesBundleFilename(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `mixme-notes-${stamp}.json`;
}

/**
 * Sort-friendly ordering for note keys when listing them in a browser
 * panel. Channels first (numeric), then auxes, FX returns, buses, matrix,
 * main, and DCAs — matches the natural top-down read order of the console.
 */
const KIND_ORDER: Record<NotesKind, number> = {
  channel: 0,
  auxin: 1,
  fxrtn: 2,
  bus: 3,
  matrix: 4,
  main_st: 5,
  main_m: 6,
  dca: 7,
};

export function sortNoteKeys(keys: string[]): string[] {
  return [...keys].sort((a, b) => {
    const pa = parseNoteKey(a);
    const pb = parseNoteKey(b);
    if (!pa && !pb) return a.localeCompare(b);
    if (!pa) return 1;
    if (!pb) return -1;
    if (pa.kind !== pb.kind) return KIND_ORDER[pa.kind] - KIND_ORDER[pb.kind];
    return (pa.index ?? 0) - (pb.index ?? 0);
  });
}
