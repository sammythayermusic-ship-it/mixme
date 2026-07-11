// Send Matrix — one-screen overview of every input-side send to every bus.
//
// Real-world workflow: monitor engineers (and FOH engineers writing a
// monitor mix) constantly want to see "who's sending to MIX 3 and how
// loud". The per-channel SendsPanel shows one strip's sends across all 16
// buses, but the inverse — a single grid of sources × buses — is the
// document that actually fits on a clipboard or tablet. Touring engineers
// call this the "send sheet" or "monitor matrix".
//
// This module is the pure data layer for that view: walk the scene, pull
// each input source's sends, and produce a render-ready grid. The React
// view (components/sends/SendMatrixView.tsx) is a thin presentation shell
// over this; export helpers below produce paste-ready text and CSV that
// match the same row/column shape the operator sees on screen.
//
// Pure module — no React, no store, no DOM, no Date.now(). Same input
// always yields the same output. Smoke tests pin down the contract.

import type { ChannelMixSend, ColorCode, Scene } from '../types/scene';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Which kind of source a row represents. The rendering / filter UI uses this
 *  to color the row prefix and to drive the "channels only" toggle. */
export type SendMatrixSourceKind = 'channel' | 'auxin' | 'fxrtn';

/**
 * One input-side row in the matrix — one channel / aux input / FX return,
 * with its sends to all 16 buses already extracted. Sends are stored as a
 * fixed-length 16-element array indexed 0..15 (representing buses 1..16) so
 * the renderer can iterate without bounds checks. Missing sends (rare —
 * only happens with hand-edited .scn files) are stuffed with a zero-level
 * inactive entry so the grid never has holes.
 */
export interface SendMatrixRow {
  kind: SendMatrixSourceKind;
  /** 1-based source index. Channel 1..32, Aux 1..8, FX 1..8. */
  index: number;
  /** Display label — matches the scribble strip (or a fallback like "CH 03"). */
  name: string;
  /** Color tag for the source's row prefix. */
  color: ColorCode;
  /** Source fader (0..1) — surfaced in the row header so the engineer can
   *  see the master level next to its sends. */
  fader: number;
  /** True iff the source's main mix is muted. Drives row dimming + sort. */
  muted: boolean;
  /** Sends to buses 1..16, normalized so `sends[i]` is the send to bus i+1. */
  sends: SendMatrixCell[];
  /** How many of `sends` are on AND have a non-floor level. Pre-computed so
   *  the row header can show a "live sends" count without re-walking. */
  activeSendCount: number;
}

/**
 * One cell in the matrix — a single source-to-bus send entry. Mirrors
 * {@link ChannelMixSend} but trimmed to what the matrix renderer needs.
 */
export interface SendMatrixCell {
  /** 1-based bus index this send targets. */
  bus: number;
  /** Whether the send's on-switch is engaged. */
  on: boolean;
  /** Send level as a 0..1 fader value (matches the rest of the app). */
  level: number;
  /** Tap point — POST is the live-sound default, PRE is the monitor default. */
  tap: ChannelMixSend['tap'];
}

/**
 * One column header — a bus's identity, pre-resolved so the renderer
 * doesn't need to look up the bus list. Column index in the matrix is
 * 0-based; bus index is 1-based.
 */
export interface SendMatrixBus {
  /** 1-based bus index (1..16). */
  index: number;
  /** Bus name from its scribble strip; falls back to "MIX <n>" when empty. */
  name: string;
  /** Color tag for the column header. */
  color: ColorCode;
}

/**
 * The full matrix — rows of input sources, columns of buses, plus header
 * counts the UI surfaces in its summary line.
 */
export interface SendMatrix {
  /** All 16 buses in index order — the column header. */
  buses: SendMatrixBus[];
  /** Input-side rows in source-kind order: channels first, then aux ins,
   *  then FX returns. Within a kind, rows are ordered by ascending index. */
  rows: SendMatrixRow[];
  /** Total cells with on=true AND level>0, summed across every row. The
   *  header surfaces this as the "live sends" count. */
  totalActiveSends: number;
  /** Per-bus active-send tally — `busActiveCounts[i]` is the number of
   *  rows whose send to bus `i+1` is on and non-floor. Drives the column
   *  header's small-print count. */
  busActiveCounts: number[];
}

// ---------------------------------------------------------------------------
// dB conversion — local copy of the writer.ts piecewise scale.
// ---------------------------------------------------------------------------
//
// Mirrors core/writer.ts#faderToDb. Inlined here so this module has zero
// internal deps (the writer pulls in the full serializer). The smoke test
// pins both modules to the same anchor points, so a divergence past
// rounding noise gets caught.

const FADER_DB_POINTS: ReadonlyArray<readonly [number, number]> = Object.freeze([
  [0.0, -90],
  [0.0625, -60],
  [0.1875, -30],
  [0.375, -20],
  [0.5, -10],
  [0.625, -5],
  [0.75, 0],
  [0.875, 5],
  [1.0, 10],
]);

/** Convert a 0..1 fader to dB. Internal — exported for smoke tests only. */
export function fader01ToDbApprox(fader: number): number {
  if (!(fader > 0)) return -90;
  for (let i = 1; i < FADER_DB_POINTS.length; i++) {
    const [x1, y1] = FADER_DB_POINTS[i - 1];
    const [x2, y2] = FADER_DB_POINTS[i];
    if (fader <= x2) {
      const t = (fader - x1) / (x2 - x1);
      return y1 + (y2 - y1) * t;
    }
  }
  return 10;
}

// ---------------------------------------------------------------------------
// Matrix construction
// ---------------------------------------------------------------------------

/**
 * Build the full send matrix from a scene snapshot.
 *
 * Pure — same input always yields the same output. Sources are emitted in
 * a deterministic order so the rendered grid (and the CSV export) is
 * stable across runs: channels 1..32 first, then aux ins 1..8, then FX
 * returns 1..8. The bus column header is always 1..16 in index order.
 *
 * Defensive against partially-formed `.scn` imports: the M32R/X32 model
 * stores send arrays 1-indexed (slot 0 unused), but a hand-edited file
 * could be missing entries entirely. We backfill missing cells with a
 * zero-level inactive send rather than throwing, so a sketchy import
 * still renders.
 */
export function buildSendMatrix(scene: Scene): SendMatrix {
  // Column header — pull the 16 buses straight from the scene. Names fall
  // back to "MIX <n>" when the scribble strip is empty so the grid header
  // is never blank.
  const buses: SendMatrixBus[] = [];
  for (let i = 1; i <= 16; i++) {
    const bus = scene.buses[i - 1];
    buses.push({
      index: i,
      name: bus?.config.name?.trim() || `MIX ${i}`,
      color: bus?.config.color ?? 'OFF',
    });
  }

  const rows: SendMatrixRow[] = [];
  const busActiveCounts = new Array<number>(16).fill(0);
  let totalActiveSends = 0;

  function rowFromSends(
    kind: SendMatrixSourceKind,
    index: number,
    name: string,
    color: ColorCode,
    fader: number,
    muted: boolean,
    sends: ReadonlyArray<ChannelMixSend>
  ): SendMatrixRow {
    const cells: SendMatrixCell[] = [];
    let activeSendCount = 0;
    for (let b = 1; b <= 16; b++) {
      const raw = sends[b];
      const cell: SendMatrixCell = {
        bus: b,
        on: Boolean(raw?.on),
        level: typeof raw?.level === 'number' ? raw.level : 0,
        tap: (raw?.tap ?? 'POST') as ChannelMixSend['tap'],
      };
      cells.push(cell);
      // A "live" send needs both on=true AND a non-floor level. Tap point
      // doesn't matter for liveness — a PRE send at unity is just as alive
      // as a POST one.
      if (cell.on && cell.level > 0) {
        activeSendCount += 1;
        busActiveCounts[b - 1] += 1;
        totalActiveSends += 1;
      }
    }
    return {
      kind,
      index,
      name,
      color,
      fader,
      muted,
      sends: cells,
      activeSendCount,
    };
  }

  // Channels 1..32.
  for (const ch of scene.channels) {
    rows.push(
      rowFromSends(
        'channel',
        ch.index,
        ch.config.name?.trim() || `CH ${String(ch.index).padStart(2, '0')}`,
        ch.config.color,
        ch.mix.fader,
        !ch.mix.on,
        ch.mix.sends
      )
    );
  }

  // Aux inputs 1..8.
  for (const aux of scene.auxIns) {
    rows.push(
      rowFromSends(
        'auxin',
        aux.index,
        aux.config.name?.trim() || `AUX ${aux.index}`,
        aux.config.color,
        aux.mix.fader,
        !aux.mix.on,
        aux.mix.sends
      )
    );
  }

  // FX returns 1..8 (FX 1L, 1R, …, 4R).
  for (const fx of scene.fxReturns) {
    rows.push(
      rowFromSends(
        'fxrtn',
        fx.index,
        fx.config.name?.trim() || `FX ${fx.index}`,
        fx.config.color,
        fx.mix.fader,
        !fx.mix.on,
        fx.mix.sends
      )
    );
  }

  return { buses, rows, totalActiveSends, busActiveCounts };
}

// ---------------------------------------------------------------------------
// Filter helpers (pure — used by the view AND the exporters)
// ---------------------------------------------------------------------------

/**
 * Filter knobs for the matrix UI and exporters. Same shape on both sides
 * so a "Copy" button hands the export helpers exactly what the operator is
 * looking at right now.
 */
export interface SendMatrixFilter {
  /** Free-text query — matched against the row name (case-insensitive) and
   *  the row index (so "08" finds channel 8). */
  query?: string;
  /** When true, drop rows whose source is muted OR whose fader is at floor. */
  activeOnly?: boolean;
  /** When true, drop rows whose `activeSendCount === 0`. */
  hasSendsOnly?: boolean;
  /** Optional kind whitelist — pass `['channel']` to hide aux ins + FX returns. */
  kinds?: ReadonlyArray<SendMatrixSourceKind>;
  /** Optional bus whitelist — only retain cells / counts for these buses
   *  (1-based). The bus column header is also filtered to match. Empty /
   *  undefined keeps every bus. */
  buses?: ReadonlyArray<number>;
}

/**
 * Apply UI filters to a matrix and return a new matrix with the same shape.
 * The bus column is preserved in index order even when narrowed; tally
 * counts are recomputed against the filtered rows + columns so what the
 * UI shows in its summary always agrees with what's painted below.
 */
export function applySendMatrixFilters(
  matrix: SendMatrix,
  filter: SendMatrixFilter
): SendMatrix {
  const trimmed = (filter.query ?? '').trim().toLowerCase();
  const numericQuery = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null;
  const kindSet =
    filter.kinds && filter.kinds.length > 0 ? new Set(filter.kinds) : null;
  const busSet =
    filter.buses && filter.buses.length > 0
      ? new Set(filter.buses.filter((b) => b >= 1 && b <= 16))
      : null;

  // Column filter first so row tallies use the same set.
  const buses = busSet
    ? matrix.buses.filter((b) => busSet.has(b.index))
    : matrix.buses;

  const rows: SendMatrixRow[] = [];
  const busActiveCounts = new Array<number>(buses.length).fill(0);
  let totalActiveSends = 0;

  for (const row of matrix.rows) {
    if (kindSet && !kindSet.has(row.kind)) continue;
    if (filter.activeOnly && (row.muted || row.fader <= 0)) continue;
    if (trimmed) {
      const nameHit = row.name.toLowerCase().includes(trimmed);
      const numHit = numericQuery !== null && row.index === numericQuery;
      if (!nameHit && !numHit) continue;
    }
    // Filter cells by bus set, recompute the row's active count against
    // the visible columns only.
    const cells: SendMatrixCell[] = [];
    let activeSendCount = 0;
    for (let i = 0; i < buses.length; i++) {
      const cell = row.sends[buses[i].index - 1];
      cells.push(cell);
      if (cell.on && cell.level > 0) {
        activeSendCount += 1;
        busActiveCounts[i] += 1;
        totalActiveSends += 1;
      }
    }
    if (filter.hasSendsOnly && activeSendCount === 0) continue;
    rows.push({ ...row, sends: cells, activeSendCount });
  }

  return { buses, rows, totalActiveSends, busActiveCounts };
}

// ---------------------------------------------------------------------------
// Export helpers — text + CSV
// ---------------------------------------------------------------------------

/** Format a fader value as a dB cell ("+1.5", "-3.0", "-inf" for floor). */
function fmtDbCell(fader: number): string {
  if (!(fader > 0)) return '-inf';
  const db = fader01ToDbApprox(fader);
  if (db <= -89.5) return '-inf';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

/** RFC-4180 minimal CSV escape — quote when commas, quotes, CR, or LF
 *  appear; double interior quotes. Matches stageLayout / cueSheet. */
function csvEsc(s: string): string {
  if (s === '') return '';
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** Short prefix used by the text exporter to disambiguate row sources. */
function kindPrefix(kind: SendMatrixSourceKind): string {
  switch (kind) {
    case 'channel': return 'CH';
    case 'auxin':   return 'AUX';
    case 'fxrtn':   return 'FX';
  }
}

/**
 * Per-export presentation knobs. Both formats default to the same shape
 * the UI shows; pass overrides only when you want a different style
 * (e.g., "send sheet for the monitor engineer" with `activeOnly`).
 */
export interface SendMatrixExportOptions {
  /** Optional title at the top of the text export. CSV ignores titles. */
  title?: string;
}

/**
 * Render the matrix as a paste-ready text block. One row per source plus
 * a header line listing the bus columns. Sends are written as `MIX:dB`
 * pairs separated by commas; off / floor sends are elided so the line
 * stays readable on a phone screen. Rows with zero sends print as
 * `(none)` so a blank tail isn't confusing.
 *
 *     # Send Matrix
 *     32 channels • 14 sources with sends • 47 live sends
 *
 *     CH 01  Kick     -3.5 dB → MIX 1:0.0, MIX 5:-6.0
 *     CH 02  Snare    -1.5 dB → MIX 1:+1.5, MIX 5:-3.0
 *     AUX 1  Click    -∞ dB   (none)
 *
 * Pure: same input → same output.
 */
export function formatSendMatrixText(
  matrix: SendMatrix,
  options: SendMatrixExportOptions = {}
): string {
  const title = options.title === undefined ? 'Send Matrix' : options.title;
  const lines: string[] = [];
  if (title) lines.push('# ' + title);

  const sourceCount = matrix.rows.length;
  const sourcesWithSends = matrix.rows.filter((r) => r.activeSendCount > 0).length;
  const summaryParts = [
    `${sourceCount} sources`,
    `${sourcesWithSends} with sends`,
    `${matrix.totalActiveSends} live sends`,
  ];
  lines.push(summaryParts.join(' • '));

  if (matrix.rows.length === 0) {
    lines.push('');
    lines.push('(no sources)');
    return lines.join('\n') + '\n';
  }

  // Pick a name column width that fits every row but never blows past a
  // sane terminal column count.
  let nameWidth = 8;
  for (const row of matrix.rows) {
    const len = row.name.length;
    if (len > nameWidth) nameWidth = len;
  }
  if (nameWidth > 24) nameWidth = 24;

  // Bus column reference line — operators reading the export need to know
  // which MIX index is which when names are ambiguous ("Drums" might be
  // MIX 3 in one show and MIX 5 in another).
  lines.push('');
  lines.push(
    '## Bus columns: ' +
      matrix.buses.map((b) => `MIX ${b.index} (${b.name})`).join(', ')
  );

  for (const row of matrix.rows) {
    let name = row.name;
    if (name.length > nameWidth) name = name.slice(0, nameWidth - 1) + '…';
    const namePadded = name.padEnd(nameWidth, ' ');
    const prefix = kindPrefix(row.kind);
    const idx = String(row.index).padStart(2, '0');
    const head = row.muted ? 'MUTE   ' : `${fmtDbCell(row.fader)} dB`;
    const sends: string[] = [];
    for (const cell of row.sends) {
      if (!cell.on || cell.level <= 0) continue;
      sends.push(`MIX ${cell.bus}:${fmtDbCell(cell.level)}`);
    }
    const tail = sends.length === 0 ? '(none)' : sends.join(', ');
    lines.push(`  ${prefix} ${idx}  ${namePadded}  ${head}  →  ${tail}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Render the matrix as RFC-4180 CSV. One row per source + a header. The
 * column order is stable so saved spreadsheet pivot tables keep working
 * across upgrades: `kind,index,name,faderDb,muted,activeSends`, then one
 * `mixN_db` column per visible bus, then one `mixN_on` column per visible
 * bus. (Splitting level + on into separate columns lets analysts
 * distinguish "send is on at unity" from "send is on at -∞" without
 * needing a sentinel string in the dB column.)
 */
export function formatSendMatrixCsv(
  matrix: SendMatrix,
  _options: SendMatrixExportOptions = {}
): string {
  const baseHeader = 'kind,index,name,faderDb,muted,activeSends';
  const dbHeaders = matrix.buses.map((b) => `mix${b.index}_db`).join(',');
  const onHeaders = matrix.buses.map((b) => `mix${b.index}_on`).join(',');
  const header = [baseHeader, dbHeaders, onHeaders].filter((s) => s.length > 0).join(',');
  const rows: string[] = [header];
  for (const row of matrix.rows) {
    const fields: string[] = [
      row.kind,
      String(row.index),
      csvEsc(row.name ?? ''),
      fmtDbCell(row.fader),
      row.muted ? 'true' : 'false',
      String(row.activeSendCount),
    ];
    for (const cell of row.sends) {
      fields.push(cell.on && cell.level > 0 ? fmtDbCell(cell.level) : '-inf');
    }
    for (const cell of row.sends) {
      fields.push(cell.on ? 'true' : 'false');
    }
    rows.push(fields.join(','));
  }
  // Trailing newline mirrors the show-log CSV convention so concatenation
  // produces a clean file.
  return rows.join('\n') + '\n';
}
