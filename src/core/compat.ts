// Compatibility Check — line-level diff between a reference .scn and MixMe's
// re-emit of the same scene after parse → write.
//
// Why this exists: until we've fed a real M32R-exported .scn through MixMe and
// seen the round-trip survive, the writer is a hypothesis. The .scn format is
// order-sensitive and value-formatted in ways the published OSC documentation
// only loosely specifies (e.g., does the console emit `0.7500` or `0.75`?
// `+6.5` or `6.5`? `ON` or `1`?). This module turns "I think the writer is
// console-compatible" into a concrete scoreboard the engineer can read.
//
// What it does:
//   1. Parse the reference text through `parseScene`
//   2. Re-emit via `writeScene`
//   3. Walk both texts line-by-line, classify every divergence
//
// What the classifications mean:
//   - `identical`         line is byte-identical and at the same line index
//                         (counted, not emitted as a delta)
//   - `order-mismatch`    same path + value, different line index — usually
//                         passthrough nodes that got moved to the trailer
//   - `numeric-format`    same path, tokens numerically equal, formatted
//                         differently. e.g., `0.7500` vs `0.75`. Functionally
//                         compatible but a sign the writer's number-format
//                         convention disagrees with the console's
//   - `value-mismatch`    same path, tokens disagree on a value. This is a
//                         real round-trip bug — either the parser dropped a
//                         token or the writer is computing the wrong value
//   - `missing-in-reemit` path appears in reference but not in re-emit. The
//                         parser/writer dropped a node. With our permissive
//                         parser this should never happen — if it does it's
//                         a bug
//   - `added-in-reemit`   path appears in re-emit but not in reference. The
//                         writer is emitting a node the source console didn't
//                         produce (could be an MixMe-side default vs. an
//                         omitted-when-default convention on the console)
//   - `header-diff`       a non-OSC line (header `#2.7#`, comment, etc.)
//                         differs. Format-rendering issue, not state-tree
//   - `passthrough-only`  the path was unrecognized by the parser but
//                         preserved into `scene.passthrough` and re-emitted.
//                         This is the design's escape hatch and we surface it
//                         in counts so the engineer can see how much of the
//                         reference scene MixMe didn't fully model
//
// "Byte-identical": no deltas at all (everything's identical or only
// passthrough-only, all in the same line order).
// "Semantically identical": no value mismatches, no missing/added paths —
// only formatting and ordering differences.

import { parseLines, tokenize, type ParsedLine } from './oscFormat';
import { parseScene } from './parser';
import { writeScene } from './writer';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type CompatDeltaKind =
  | 'order-mismatch'
  | 'numeric-format'
  | 'value-mismatch'
  | 'missing-in-reemit'
  | 'added-in-reemit'
  | 'header-diff'
  | 'passthrough-only';

export interface CompatDelta {
  kind: CompatDeltaKind;
  /** OSC path, or null for header / non-OSC lines. */
  path: string | null;
  /** Raw line in the reference file (1-based index, undefined when absent). */
  refLine?: string;
  refIndex?: number;
  /** Raw line in the MixMe re-emit (1-based index, undefined when absent). */
  reemitLine?: string;
  reemitIndex?: number;
  /**
   * Short human-readable explanation. For numeric-format this names the
   * tokens that differed; for order-mismatch it gives the index delta. The
   * UI uses this verbatim under the row.
   */
  note?: string;
}

export interface CompatCounts {
  identical: number;
  'order-mismatch': number;
  'numeric-format': number;
  'value-mismatch': number;
  'missing-in-reemit': number;
  'added-in-reemit': number;
  'header-diff': number;
  'passthrough-only': number;
}

export interface CompatReport {
  refLines: number;
  reemitLines: number;
  /** Lines we kept in `scene.passthrough` because the parser didn't model the path. */
  passthroughCount: number;
  /** Warnings surfaced by the parser. */
  parserWarnings: string[];
  /** All non-identical deltas, in reference-order then re-emit-order. */
  deltas: CompatDelta[];
  counts: CompatCounts;
  /** True when the re-emit matches the reference byte-for-byte. */
  byteIdentical: boolean;
  /**
   * True when the only differences are formatting / ordering / passthrough
   * placement — i.e., the *state* survives a round-trip, even if the bytes
   * don't. This is the practical bar for "the console will load this back".
   */
  semanticallyIdentical: boolean;
}

// ---------------------------------------------------------------------------
// Token equivalence
// ---------------------------------------------------------------------------

/**
 * Two tokens are numerically equivalent when:
 *   - both parse as numbers and are equal within `EPS`, OR
 *   - they are byte-equal otherwise (covers `ON`/`OFF`, enums, quoted strings).
 *
 * The float epsilon mirrors the writer's 4-decimal precision plus a hair of
 * slack so a console-emitted `0.7500` and a MixMe-emitted `0.7501` (e.g. from
 * float-to-dB-and-back) don't trip the value-mismatch classifier.
 */
const EPS = 5e-4;

function tokensNumericallyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  // Strip a leading '+' so `+6.5` and `6.5` parse to the same number string —
  // parseFloat handles it fine, but we want the cheap byte-check above to
  // also catch the no-op case after sign normalization.
  const aNum = parseFloat(a);
  const bNum = parseFloat(b);
  if (!Number.isFinite(aNum) || !Number.isFinite(bNum)) return false;
  // Rebuild the full input as numeric only when the entire token is numeric.
  // `1.0e-3a` would fool `parseFloat`, so guard against trailing garbage.
  if (!isPureNumeric(a) || !isPureNumeric(b)) return false;
  return Math.abs(aNum - bNum) <= EPS;
}

const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
function isPureNumeric(s: string): boolean {
  // Zero-padded digit strings (the `grp`/`mute`/`link` bitfields, e.g.
  // "01000000") are NOT plain numbers for equivalence purposes: two
  // different bit patterns can share a parseFloat value ("01000000" vs
  // "1000000" both → 1000000), which would wrongly read as "formatting
  // only" and hide a genuine DCA/mute assignment difference in the Compat
  // diff. MixMe's value formatters never emit a leading-zero-then-digit
  // *number*, so excluding them is safe and only catches bitfields.
  if (/^[+-]?0\d/.test(s)) return false;
  return NUMERIC_RE.test(s);
}

/**
 * Compare two value-strings (everything after the OSC path on a line) and
 * report whether they're (a) byte-equal, (b) numerically equivalent only,
 * or (c) actually different.
 */
function compareValues(refVal: string, reemitVal: string): 'equal' | 'numeric-only' | 'differ' {
  if (refVal === reemitVal) return 'equal';
  const a = tokenize(refVal);
  const b = tokenize(reemitVal);
  if (a.length !== b.length) return 'differ';
  let allEqualish = true;
  let allByteEqual = true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) allByteEqual = false;
    if (!tokensNumericallyEqual(a[i], b[i])) allEqualish = false;
  }
  if (allByteEqual) return 'equal';
  if (allEqualish) return 'numeric-only';
  return 'differ';
}

// ---------------------------------------------------------------------------
// Line indexing
// ---------------------------------------------------------------------------

interface IndexedLine {
  /** 1-based file index — what the user sees in the diff column. */
  index: number;
  raw: string;
  path: string | null;
  /** Everything after the path; '' for path-only lines. */
  value: string;
}

function indexLines(parsed: ParsedLine[]): IndexedLine[] {
  return parsed.map((p, i) => {
    let value = '';
    if (p.path !== null) {
      const space = p.raw.indexOf(' ');
      value = space === -1 ? '' : p.raw.slice(space + 1);
    }
    return { index: i + 1, raw: p.raw, path: p.path, value };
  });
}

// ---------------------------------------------------------------------------
// Public entrypoint
// ---------------------------------------------------------------------------

/**
 * High-level: load a reference .scn, parse it through MixMe, re-emit, and
 * diff. This is the engineer-facing flow.
 */
export function runCompat(referenceText: string): CompatReport {
  const { scene, warnings, passthroughCount } = parseScene(referenceText);
  const reemitText = writeScene(scene);
  return diffSceneText(referenceText, reemitText, {
    passthroughKeys: new Set(Object.keys(scene.passthrough)),
    parserWarnings: warnings,
    passthroughCount,
  });
}

/**
 * Lower-level: diff two arbitrary `.scn` text blobs. Public so an engineer
 * can compare a MixMe export against the same scene re-saved by a console
 * (load → export → save on M32R → diff) — that's the strongest end-to-end
 * test of console compatibility, but it requires the engineer to own the
 * round-trip on hardware so we don't drive it from `runCompat`. Also lets
 * unit tests construct a synthetic "this should be a value-mismatch" pair
 * without going through parser+writer.
 */
export function diffSceneText(
  referenceText: string,
  reemitText: string,
  opts: {
    passthroughKeys?: Set<string>;
    parserWarnings?: string[];
    passthroughCount?: number;
  } = {}
): CompatReport {
  const refParsed = parseLines(referenceText);
  const refIndexed = indexLines(refParsed);
  const reemitParsed = parseLines(reemitText);
  const reemitIndexed = indexLines(reemitParsed);
  const passthroughKeys = opts.passthroughKeys ?? new Set<string>();
  const warnings = opts.parserWarnings ?? [];
  const passthroughCount = opts.passthroughCount ?? 0;

  // Build path → IndexedLine maps. Real-world .scn lines are unique-per-path;
  // if a future firmware emits a duplicate we keep only the first occurrence
  // and surface the rest as added/missing — better than dropping silently.
  const refByPath = new Map<string, IndexedLine>();
  for (const l of refIndexed) {
    if (l.path && !refByPath.has(l.path)) refByPath.set(l.path, l);
  }
  const reemitByPath = new Map<string, IndexedLine>();
  for (const l of reemitIndexed) {
    if (l.path && !reemitByPath.has(l.path)) reemitByPath.set(l.path, l);
  }

  // Header lines (path === null) — compare in file order, count differences.
  const refHeaders = refIndexed.filter((l) => l.path === null);
  const reemitHeaders = reemitIndexed.filter((l) => l.path === null);

  const deltas: CompatDelta[] = [];
  const counts: CompatCounts = {
    identical: 0,
    'order-mismatch': 0,
    'numeric-format': 0,
    'value-mismatch': 0,
    'missing-in-reemit': 0,
    'added-in-reemit': 0,
    'header-diff': 0,
    'passthrough-only': 0,
  };

  // ---- Headers ----
  const headerMax = Math.max(refHeaders.length, reemitHeaders.length);
  for (let i = 0; i < headerMax; i++) {
    const r = refHeaders[i];
    const e = reemitHeaders[i];
    if (r && e && r.raw === e.raw) {
      counts.identical++;
      continue;
    }
    counts['header-diff']++;
    deltas.push({
      kind: 'header-diff',
      path: null,
      refLine: r?.raw,
      refIndex: r?.index,
      reemitLine: e?.raw,
      reemitIndex: e?.index,
      note: r && e ? 'Header line differs' : r ? 'Reference has extra header' : 'Re-emit has extra header',
    });
  }

  // ---- Path lines, walked in reference order ----
  for (const refLine of refIndexed) {
    if (refLine.path === null) continue;
    const reemitLine = reemitByPath.get(refLine.path);

    if (!reemitLine) {
      // Could still be in passthrough — if so, the writer should have re-emitted
      // it. If it's not in the re-emit at all, the round-trip dropped it.
      const isPassthrough = passthroughKeys.has(refLine.path);
      if (isPassthrough) {
        // Should not happen — passthrough is always re-emitted. Treat as a
        // missing-in-reemit anyway because that's what the bytes show.
        counts['missing-in-reemit']++;
        deltas.push({
          kind: 'missing-in-reemit',
          path: refLine.path,
          refLine: refLine.raw,
          refIndex: refLine.index,
          note: 'Stored in passthrough but writer did not re-emit (writer bug)',
        });
      } else {
        counts['missing-in-reemit']++;
        deltas.push({
          kind: 'missing-in-reemit',
          path: refLine.path,
          refLine: refLine.raw,
          refIndex: refLine.index,
          note: 'Path not in re-emit — parser dropped it or writer omits it as default',
        });
      }
      continue;
    }

    // Both sides have the path.
    const cmp = compareValues(refLine.value, reemitLine.value);
    const isPassthroughPath = passthroughKeys.has(refLine.path);

    if (cmp === 'equal') {
      // Same value. Same line index? Identical. Different index? Order-only.
      if (refLine.index === reemitLine.index) {
        counts.identical++;
        if (isPassthroughPath) counts['passthrough-only']++;
      } else {
        if (isPassthroughPath) {
          counts['passthrough-only']++;
          // Order-mismatch on a passthrough line is expected — the writer
          // appends them to the trailer. We still record it as a delta but
          // with a passthrough-flavored note so the engineer can ignore it.
          counts['order-mismatch']++;
          deltas.push({
            kind: 'order-mismatch',
            path: refLine.path,
            refLine: refLine.raw,
            refIndex: refLine.index,
            reemitLine: reemitLine.raw,
            reemitIndex: reemitLine.index,
            note: `Passthrough — preserved verbatim, moved to trailer (Δ=${reemitLine.index - refLine.index})`,
          });
        } else {
          counts['order-mismatch']++;
          deltas.push({
            kind: 'order-mismatch',
            path: refLine.path,
            refLine: refLine.raw,
            refIndex: refLine.index,
            reemitLine: reemitLine.raw,
            reemitIndex: reemitLine.index,
            note: `Same value, different position (Δ=${reemitLine.index - refLine.index})`,
          });
        }
      }
    } else if (cmp === 'numeric-only') {
      counts['numeric-format']++;
      deltas.push({
        kind: 'numeric-format',
        path: refLine.path,
        refLine: refLine.raw,
        refIndex: refLine.index,
        reemitLine: reemitLine.raw,
        reemitIndex: reemitLine.index,
        note: 'Tokens numerically equal — formatting convention differs',
      });
    } else {
      counts['value-mismatch']++;
      deltas.push({
        kind: 'value-mismatch',
        path: refLine.path,
        refLine: refLine.raw,
        refIndex: refLine.index,
        reemitLine: reemitLine.raw,
        reemitIndex: reemitLine.index,
        note: 'Value differs — round-trip bug or genuine state divergence',
      });
    }
  }

  // ---- Path lines that exist only in re-emit ----
  for (const reemitLine of reemitIndexed) {
    if (reemitLine.path === null) continue;
    if (refByPath.has(reemitLine.path)) continue;
    counts['added-in-reemit']++;
    deltas.push({
      kind: 'added-in-reemit',
      path: reemitLine.path,
      reemitLine: reemitLine.raw,
      reemitIndex: reemitLine.index,
      note: 'Re-emit has a path the reference omitted (likely a default value)',
    });
  }

  const byteIdentical =
    counts['order-mismatch'] === 0 &&
    counts['numeric-format'] === 0 &&
    counts['value-mismatch'] === 0 &&
    counts['missing-in-reemit'] === 0 &&
    counts['added-in-reemit'] === 0 &&
    counts['header-diff'] === 0;

  const semanticallyIdentical =
    counts['value-mismatch'] === 0 &&
    counts['missing-in-reemit'] === 0 &&
    counts['added-in-reemit'] === 0;

  return {
    refLines: refIndexed.length,
    reemitLines: reemitIndexed.length,
    passthroughCount,
    parserWarnings: warnings,
    deltas,
    counts,
    byteIdentical,
    semanticallyIdentical,
  };
}

/**
 * Group a delta list by OSC element prefix so the UI can render a section per
 * affected mixer block. Returns an array of `{ prefix, deltas }` in
 * canonical writer order, with an "Other" bucket for anything that doesn't
 * match a known prefix (headers, passthrough that lives outside the trees).
 */
export function groupDeltasByPrefix(
  deltas: CompatDelta[]
): Array<{ prefix: string; label: string; deltas: CompatDelta[] }> {
  const buckets = new Map<string, CompatDelta[]>();
  for (const d of deltas) {
    const key = bucketFor(d.path);
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(d);
  }
  // Order: header → config → headamp → ch → auxin → fxrtn → bus → mtx → main
  // → dca → fx → outputs → other
  const order = [
    ['header', 'Header'],
    ['/config', 'Config'],
    ['/headamp', 'Head Amp'],
    ['/ch', 'Channels'],
    ['/auxin', 'Aux In'],
    ['/fxrtn', 'FX Returns'],
    ['/bus', 'Buses'],
    ['/mtx', 'Matrix'],
    ['/main', 'Main'],
    ['/dca', 'DCA'],
    ['/fx', 'FX Rack'],
    ['/outputs', 'Outputs'],
    ['other', 'Other'],
  ] as const;
  const out: Array<{ prefix: string; label: string; deltas: CompatDelta[] }> = [];
  for (const [prefix, label] of order) {
    const arr = buckets.get(prefix);
    if (arr && arr.length > 0) out.push({ prefix, label, deltas: arr });
  }
  return out;
}

function bucketFor(path: string | null): string {
  if (path === null) return 'header';
  for (const p of [
    '/config',
    '/headamp',
    '/ch',
    '/auxin',
    '/fxrtn',
    '/bus',
    '/mtx',
    '/main',
    '/dca',
    '/fx',
    '/outputs',
  ]) {
    if (path.startsWith(p + '/') || path === p) return p;
  }
  return 'other';
}
