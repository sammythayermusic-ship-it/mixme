// Active firmware-target selection — single global so import/export paths
// can read it without the React component tree being involved.
//
// Why a hand-rolled pub/sub instead of pushing this into the Zustand store
// alongside the rest of the operator-side state? Two reasons:
//   1. The store already serializes / loads a chunk of operator state in a
//      single persistence blob. The firmware-target preference is logically
//      adjacent to the persistence mode itself (who's loading / saving the
//      blob), so coupling it into that blob risks chicken-and-egg
//      ordering bugs.
//   2. Keeping it as a 30-line module makes it trivially mockable from
//      tests without spinning up a store.
//
// The id is stored in `localStorage` under a stable key so it survives
// page reloads. Falls back to `DEFAULT_REGISTRY` (M32R 2.7) if nothing is
// stored yet, an unknown id was stored, or `localStorage` is unavailable
// (private-mode Safari, server-side rendering).

import { DEFAULT_REGISTRY, getRegistry, type FirmwareRegistry } from './registry';

const STORAGE_KEY = 'mixme.firmware.id';

let activeId: string = readInitial();
const subscribers = new Set<(id: string) => void>();

function readInitial(): string {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_REGISTRY.id;
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return DEFAULT_REGISTRY.id;
    // Sanity-check that the stored id still maps to a known registry. If
    // a user upgrades MixMe and their previously-selected firmware was
    // removed, fall back rather than emit the wrong header version.
    const r = getRegistry(stored);
    return r.id;
  } catch {
    return DEFAULT_REGISTRY.id;
  }
}

/** Read the currently-active firmware id. */
export function getActiveRegistryId(): string {
  return activeId;
}

/** Resolve the active firmware to its full registry object. */
export function getActiveRegistry(): FirmwareRegistry {
  return getRegistry(activeId);
}

/** Set the active firmware id; persists and notifies subscribers. */
export function setActiveRegistryId(id: string): void {
  const r = getRegistry(id);
  if (r.id === activeId) return;
  activeId = r.id;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, activeId);
    }
  } catch {
    // localStorage write blocked (quota, private mode) — harmless; the
    // selection is still active for the lifetime of this tab.
  }
  for (const cb of subscribers) {
    try {
      cb(activeId);
    } catch {
      // Swallow subscriber errors; one buggy listener shouldn't break the
      // rest of the broadcast.
    }
  }
}

/** Subscribe to active-registry changes. Returns an unsubscribe function. */
export function subscribeActiveRegistry(cb: (id: string) => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

/** Test-only — reset state between cases. Not exported via index. */
export function _resetActiveRegistryForTests(id: string = DEFAULT_REGISTRY.id): void {
  activeId = id;
  subscribers.clear();
}
