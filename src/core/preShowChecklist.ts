// Pre-show checklist — a personal, persistent walk-through the engineer ticks
// off before doors. Sits alongside rigCheck (auto verification) and
// sanityCheck (auto warnings) as the *manual* preflight: the human-only items
// like "talkback tested with monitor engineer", "house lights confirmed", or
// "spare 9V tested" that no algorithm can know about.
//
// Design goals:
//   - Persistent across sessions (localStorage), independent of scene state.
//   - Sane defaults that a working FOH/monitor engineer would actually use,
//     so a fresh install is immediately useful — but every item is editable
//     and the list itself is rebuildable.
//   - "Reset all" is a single action — between back-to-back shows the
//     engineer wants the ticks cleared without losing the items themselves.
//   - Items have an ordering. Drag isn't required; up/down arrows in the UI
//     are perfectly fine.
//   - Each item carries a small category tag so the panel can group them
//     visually ("rig", "stage", "console", "show"). Categories are
//     non-exhaustive — engineers add their own labels and the UI just renders
//     whatever categories exist.
//
// We keep the schema versioned (v1) so future shape changes can migrate
// cleanly without trashing the user's saved list.

const STORAGE_KEY = 'mixme.preshow.checklist.v1';

/** Open-ended tag the panel groups by. New strings are accepted; the UI just
 *  shows them in the order they appear. */
export type ChecklistCategory = string;

export interface ChecklistItem {
  id: string;
  /** Short, glanceable label. Up to ~80 chars renders cleanly in the panel. */
  label: string;
  /** Optional one-line clarifier rendered below the label in muted text. */
  hint?: string;
  /** Free-form group tag. Empty string is treated as "uncategorized". */
  category: ChecklistCategory;
  /** Tick state. Reset by clearChecks(). */
  done: boolean;
}

export interface ChecklistState {
  items: ChecklistItem[];
  /** Wall-clock ms when clearChecks() last ran; null = never. Surfaces in the
   *  panel header as "Last reset: 14:23" so the operator can confirm they're
   *  starting from a clean slate for tonight's show. */
  lastResetAt: number | null;
}

let _idCounter = 0;
function makeId(): string {
  _idCounter += 1;
  return `chk_${Date.now().toString(36)}_${_idCounter.toString(36)}`;
}

// ---------------------------------------------------------------------------
// Defaults — a curated starter set. These are what a working FOH/monitor
// engineer would tick before doors at a typical small-venue show; the labels
// stay generic enough to apply across rock band, theatre, conference, and
// worship contexts without being prescriptive about gear or band size.
// ---------------------------------------------------------------------------

function makeDefaultItems(): ChecklistItem[] {
  const seed: Array<Omit<ChecklistItem, 'id' | 'done'>> = [
    // Rig — pre-stage signal-path verification.
    { category: 'rig',     label: 'Power conditioner & UPS reachable',         hint: 'No tripped breakers, fans audible.' },
    { category: 'rig',     label: 'Stagebox locked and patched',               hint: 'AES50 cable seated, lock screws snug.' },
    { category: 'rig',     label: 'Phantom power on condensers only',          hint: 'Audit headamp tab — DI/dynamic mics off.' },
    { category: 'rig',     label: 'No clipping on input meters at line check', hint: 'Pull trim before pads kick in.' },

    // Stage — physical / talent-side checks the operator personally confirms.
    { category: 'stage',   label: 'IEM packs charged & assigned',              hint: 'Battery fresh; channel matches musician.' },
    { category: 'stage',   label: 'Wedges placed & polarity-checked',          hint: 'No phase doubles between drum & vocal mic.' },
    { category: 'stage',   label: 'Cable runs taped or matted',                hint: 'No trip hazards in audience traffic lanes.' },
    { category: 'stage',   label: 'Spare mics, batteries, cables in rack',     hint: '1 each: SM58, XLR-XLR, 9V, AA × 2.' },

    // Console — scene/cue sanity at the operator's seat.
    { category: 'console', label: 'Show file saved with tonight\'s date',       hint: 'Filename ends with YYYY-MM-DD.' },
    { category: 'console', label: 'Cue list reviewed end-to-end',              hint: 'Numbers are sequential, no orphan slots.' },
    { category: 'console', label: 'Mute groups assigned & tested',             hint: 'MG1 = all mics, MG2 = playback, etc.' },
    { category: 'console', label: 'Talkback A/B routed to monitor world',      hint: 'Latch off, dim attenuation set.' },

    // Show — final readiness gates.
    { category: 'show',    label: 'Walk-in music ready & faded up',            hint: 'Levels matched to pre-show ambience.' },
    { category: 'show',    label: 'House confirms doors / call time',          hint: 'Time check synced with stage manager.' },
    { category: 'show',    label: 'Spotlight & house lights briefed',          hint: 'LX op knows top-of-show cue.' },
    { category: 'show',    label: 'GO finger test — first cue armed',          hint: 'Pointer at cue 1.0, scene preview matches.' },
  ];
  return seed.map((s) => ({ ...s, id: makeId(), done: false }));
}

const DEFAULT_STATE: ChecklistState = {
  items: makeDefaultItems(),
  lastResetAt: null,
};

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** Best-effort load from localStorage. Falls back to the curated default
 *  list when the blob is missing, malformed, or off-version. We deliberately
 *  re-seed defaults instead of returning an empty list so a corrupted file
 *  doesn't punish the operator with a blank panel. */
export function loadChecklist(): ChecklistState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return cloneState(DEFAULT_STATE);
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneState(DEFAULT_STATE);
    const parsed = JSON.parse(raw) as Partial<ChecklistState>;
    if (!parsed || !Array.isArray(parsed.items)) return cloneState(DEFAULT_STATE);
    const items: ChecklistItem[] = [];
    for (const it of parsed.items) {
      if (!it || typeof it !== 'object') continue;
      const id = typeof it.id === 'string' && it.id ? it.id : makeId();
      const label = typeof it.label === 'string' ? it.label : '';
      if (!label.trim()) continue;
      items.push({
        id,
        label,
        hint: typeof it.hint === 'string' && it.hint ? it.hint : undefined,
        category: typeof it.category === 'string' ? it.category : '',
        done: !!it.done,
      });
    }
    const lastResetAt =
      typeof parsed.lastResetAt === 'number' && Number.isFinite(parsed.lastResetAt)
        ? parsed.lastResetAt
        : null;
    return { items, lastResetAt };
  } catch {
    return cloneState(DEFAULT_STATE);
  }
}

export function saveChecklist(state: ChecklistState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota / disabled storage — silently fail (same as agent/settings.ts).
  }
}

export function resetToDefaults(): ChecklistState {
  const next: ChecklistState = { items: makeDefaultItems(), lastResetAt: null };
  saveChecklist(next);
  return next;
}

// ---------------------------------------------------------------------------
// Pure mutators — operate on ChecklistState and return a new value. The
// panel calls these and writes the result through saveChecklist.
// ---------------------------------------------------------------------------

function cloneState(s: ChecklistState): ChecklistState {
  return { items: s.items.map((i) => ({ ...i })), lastResetAt: s.lastResetAt };
}

export function toggleItem(state: ChecklistState, id: string): ChecklistState {
  const items = state.items.map((it) => (it.id === id ? { ...it, done: !it.done } : it));
  return { ...state, items };
}

export function addItem(
  state: ChecklistState,
  label: string,
  category: ChecklistCategory = '',
  hint?: string,
): ChecklistState {
  const trimmed = label.trim();
  if (!trimmed) return state;
  const next: ChecklistItem = {
    id: makeId(),
    label: trimmed,
    hint: hint?.trim() || undefined,
    category: category.trim(),
    done: false,
  };
  return { ...state, items: [...state.items, next] };
}

export function updateItem(
  state: ChecklistState,
  id: string,
  patch: Partial<Pick<ChecklistItem, 'label' | 'hint' | 'category'>>,
): ChecklistState {
  const items = state.items.map((it) => {
    if (it.id !== id) return it;
    const out: ChecklistItem = { ...it };
    if (typeof patch.label === 'string' && patch.label.trim()) out.label = patch.label.trim();
    if (typeof patch.hint === 'string') out.hint = patch.hint.trim() || undefined;
    if (typeof patch.category === 'string') out.category = patch.category.trim();
    return out;
  });
  return { ...state, items };
}

export function deleteItem(state: ChecklistState, id: string): ChecklistState {
  return { ...state, items: state.items.filter((it) => it.id !== id) };
}

/** Move an item up (delta = -1) or down (delta = +1). No-op at the edges. */
export function moveItem(state: ChecklistState, id: string, delta: -1 | 1): ChecklistState {
  const idx = state.items.findIndex((it) => it.id === id);
  if (idx < 0) return state;
  const target = idx + delta;
  if (target < 0 || target >= state.items.length) return state;
  const items = state.items.slice();
  const [taken] = items.splice(idx, 1);
  items.splice(target, 0, taken);
  return { ...state, items };
}

/** Clear every tick and stamp the reset time. Items themselves are
 *  preserved — this is the "starting tonight's show" button, not "wipe my
 *  checklist". */
export function clearChecks(state: ChecklistState, now: number = Date.now()): ChecklistState {
  return {
    items: state.items.map((it) => ({ ...it, done: false })),
    lastResetAt: now,
  };
}

// ---------------------------------------------------------------------------
// Selectors / derived stats
// ---------------------------------------------------------------------------

export interface ChecklistProgress {
  total: number;
  done: number;
  /** done / total, 0..1; 0 when total = 0. */
  fraction: number;
  /** True when total > 0 and every item is ticked. */
  complete: boolean;
}

export function progress(state: ChecklistState): ChecklistProgress {
  const total = state.items.length;
  const done = state.items.filter((it) => it.done).length;
  return {
    total,
    done,
    fraction: total > 0 ? done / total : 0,
    complete: total > 0 && done === total,
  };
}

/** Group items by category in first-seen order. Items with empty category go
 *  under the "" key, which the UI renders as "Other". */
export function groupByCategory(
  state: ChecklistState,
): Array<{ category: ChecklistCategory; items: ChecklistItem[] }> {
  const order: ChecklistCategory[] = [];
  const buckets = new Map<ChecklistCategory, ChecklistItem[]>();
  for (const it of state.items) {
    if (!buckets.has(it.category)) {
      buckets.set(it.category, []);
      order.push(it.category);
    }
    buckets.get(it.category)!.push(it);
  }
  return order.map((category) => ({ category, items: buckets.get(category)! }));
}

/** Format `lastResetAt` as a short HH:MM[:SS] local-time stamp. Null in →
 *  "never". This is the "started fresh at 14:23" header line. */
export function formatLastReset(ms: number | null, now: number = Date.now()): string {
  if (ms === null || !Number.isFinite(ms)) return 'never';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  // If reset happened earlier today, show "HH:MM today"; otherwise include
  // a short date so a stale reset from yesterday doesn't masquerade as fresh.
  const today = new Date(now);
  const sameDay =
    today.getFullYear() === d.getFullYear() &&
    today.getMonth() === d.getMonth() &&
    today.getDate() === d.getDate();
  if (sameDay) return `${hh}:${mm} today`;
  const yyyy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mo}-${da} ${hh}:${mm}`;
}
