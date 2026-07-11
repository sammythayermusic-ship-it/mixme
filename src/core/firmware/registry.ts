// Firmware registry — versioned hooks for the parser/writer so MixMe can
// load and emit .scn files for more than one firmware revision of the
// M32R / X32 family.
//
// Background: the .scn format is order-sensitive and has shifted between
// firmwares. Documented examples:
//   - The X32 firmware 4.x renamed several `/config/automix...` nodes
//   - Some firmware revisions emit a different file-header version string
//     (`#2.7#` vs `#3.0#`) — the console will refuse to load a file whose
//     header doesn't match the running firmware
//   - A handful of nodes were *added* at later firmware levels; loading a
//     newer file on an older console requires those nodes to be omitted
//
// Until MixMe has real `.scn` exports from multiple firmware versions to
// diff, the registry shipped here is **scaffolding** — it defines the
// abstraction, wires the parser and writer through it, and ships exactly
// one concrete registry (the documented M32R fw 2.7 baseline). The intent
// is that when the engineer feeds a fw 3.x export through the
// Compatibility Check view (#1) and we see the actual divergences, we
// instantiate a second registry rather than writing version-conditional
// branches scattered through `parser.ts` and `writer.ts`.
//
// What the registry controls today:
//   - `headerVersion` — the literal token on line 1 (e.g. `#2.7#`)
//   - `omitOnEmit(path)` — paths the writer should not emit for this
//     firmware. Used when a newer canonical model has nodes the older
//     firmware would reject. Caller should treat omitted paths as
//     "console will fill in defaults"
//   - `passthroughOnParse(path)` — paths the parser should NOT classify as
//     unknown even though they're not in the canonical type model. Used
//     to silence "warning: unknown path" log lines for paths a specific
//     firmware emits that we deliberately don't model
//
// What the registry will eventually also control:
//   - `pathRewrite(canonical) -> emitted` and the inverse on parse, for
//     firmware-version-renamed nodes (deferred — needs concrete data)
//   - Per-block formatting overrides (e.g. some firmwares emit
//     `1.000` where others emit `1.0000`) — also deferred
//
// Design note on extensibility: the registry is a plain object literal,
// not a class. That keeps the surface narrow (`headerVersion`, two
// optional predicate hooks) and makes new registries one-liner additions.
// The hooks are predicates rather than sets so a future registry can
// match by pattern (regex, prefix) without listing every channel-indexed
// path explicitly.

// ---------------------------------------------------------------------------
// Public type
// ---------------------------------------------------------------------------

export interface FirmwareRegistry {
  /** Stable id used in persistence and the registry table. */
  readonly id: string;
  /** Human-friendly label for the Setup picker. */
  readonly label: string;
  /**
   * Literal token written on line 1 of the .scn file. The console refuses
   * to load a file whose header doesn't match its own firmware, so getting
   * this right is critical.
   */
  readonly headerVersion: string;
  /**
   * When this returns true for a canonical path, the writer skips it on
   * emit — useful when the running firmware is older than the canonical
   * model and would reject the new node. Defaults to "emit everything".
   */
  readonly omitOnEmit?: (path: string) => boolean;
  /**
   * When this returns true on parse, the unknown path is preserved
   * silently into `scene.passthrough` instead of being logged as a
   * warning. Use this to express "this path is expected to appear in
   * files from this firmware even though the canonical model doesn't
   * cover it". Defaults to "warn on every unknown path".
   */
  readonly passthroughOnParse?: (path: string) => boolean;
}

// ---------------------------------------------------------------------------
// Built-in registries
// ---------------------------------------------------------------------------

/**
 * The M32R 2.7 baseline — what the writer emits today. This is the
 * registry the rest of the codebase implicitly assumed before the
 * scaffolding existed; making it explicit means later firmware-specific
 * registries can override fields surgically rather than re-declaring the
 * full layout.
 */
export const M32R_2_7: FirmwareRegistry = {
  id: 'm32r-2.7',
  label: 'Midas M32R — fw 2.7 (default)',
  headerVersion: '#2.7#',
  // No omits, no warning suppression — we don't yet know any paths that
  // need either treatment for fw 2.7. The compat tool flags them when
  // there's hardware data.
};

/**
 * Forward-compatible M32R 3.x registry — used to demonstrate the
 * scaffolding works end-to-end (header version differs, smoke tests pin
 * the divergence). When real fw 3.x .scn files are available, this
 * stub is the place to add concrete `omitOnEmit` / `passthroughOnParse`
 * hooks rather than touching parser.ts or writer.ts.
 */
export const M32R_3_0_PROVISIONAL: FirmwareRegistry = {
  id: 'm32r-3.0-provisional',
  label: 'Midas M32R — fw 3.0 (provisional, header only)',
  headerVersion: '#3.0#',
  // Placeholder hooks — no-ops today, ready to be filled in once the
  // engineer has a real fw 3.x .scn export to diff against. The point of
  // having them present (even as no-ops) is that the writer/parser are
  // already passing through this registry, so concretizing them is a
  // localized edit not a re-architect.
  omitOnEmit: undefined,
  passthroughOnParse: undefined,
};

/** Index registry. The Setup picker iterates this array. */
export const REGISTRIES: readonly FirmwareRegistry[] = [
  M32R_2_7,
  M32R_3_0_PROVISIONAL,
];

/** Look up a registry by id; falls back to M32R_2_7 for unknown ids. */
export function getRegistry(id: string): FirmwareRegistry {
  return REGISTRIES.find((r) => r.id === id) ?? M32R_2_7;
}

/** Default — the value any code-path uses when no registry is specified. */
export const DEFAULT_REGISTRY: FirmwareRegistry = M32R_2_7;
