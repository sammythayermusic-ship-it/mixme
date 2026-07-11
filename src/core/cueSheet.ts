// Printable cuesheet renderer.
//
// Generates a self-contained HTML document representing the show running
// order — operator-facing print-out for taping inside the FOH binder, or for
// the stage manager who wants a paper backup of "what's about to happen".
//
// Why HTML and not direct PDF? The browser's print dialog already produces
// excellent PDFs, page numbering and all, so we render an HTML window and
// invoke the OS print pipeline. Operators who specifically want a digital
// PDF still get one through "Save as PDF" in the print dialog. Keeping the
// renderer to plain HTML/CSS also keeps the bundle size small — no PDF
// library dependency for a feature most engineers will use a handful of
// times per show.
//
// The output is intentionally minimal:
//   - Show title block (cue count, generated-at timestamp)
//   - One row per cue: number, color stripe, category, name, follow time,
//     scene target, notes
//   - Skip-flagged cues render with strike-through so they're visually
//     distinguishable but still listed (operators sometimes want to see
//     skipped cues on paper as a "we considered this and chose not to" log)
//
// Pure — exported separately from the React view so smoke tests can target
// it without spinning up a DOM.

import type { ColorCode, Cue, CueList, SceneLibrary } from '../types/scene';
import { colorHex } from '../components/common/colors';

/** HTML-escape a user-supplied string. We don't trust cue names / notes /
 *  categories — operators paste from anywhere — and the cuesheet renders
 *  inside a `document.write` window where an unescaped `<script>` would be
 *  catastrophic. Five entities is enough for HTML body text. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Normalize a cue category for boundary comparison. Trims whitespace and
 * upper-cases so `VOX`, `vox`, and ` Vox ` collapse into the same section
 * key, returning `''` for null / undefined / empty / whitespace-only inputs
 * so untagged cues compare equal to one another.
 *
 * Pure helper — same input always returns the same output. Used by both
 * Show Mode's lookahead dividers and the Cues editor's section dividers,
 * plus the printable cuesheet's section heading rows. The whole point of
 * lifting it into core/ is that all three surfaces have to agree on what
 * counts as "the same section" — otherwise the on-screen and on-paper
 * boundaries drift apart and operators stop trusting them.
 */
export function normalCat(c: string | undefined | null): string {
  if (!c) return '';
  return c.trim().toUpperCase();
}

/**
 * Decide whether to render a section-divider band above the row whose
 * category is `current`, given the previous row's `previous` category.
 *
 * The rule is intentionally narrow:
 *   - The current category must be non-empty (we never label "we just
 *     entered nowhere" — tagged-to-untagged stretches are silent).
 *   - The current category must differ from the previous one, after
 *     normalization (so `VOX` → `vox` is the same section, no divider).
 *   - The previous category may be empty — entering a tagged section from
 *     an unlabeled stretch *does* surface a divider, so picking up an
 *     untagged opening into a labeled section reads naturally.
 *
 * Returns the normalized current label when a divider should be shown,
 * `null` otherwise. Returning the label (rather than a bool) means the
 * caller doesn't have to re-derive the band's text — single source of
 * truth for what the divider actually says.
 *
 * Pure — pinned by smoke tests so the on-screen and on-paper renderings
 * can't drift.
 */
export function categoryDividerLabel(
  previous: string | undefined | null,
  current: string | undefined | null
): string | null {
  const next = normalCat(current);
  if (next === '') return null;
  const prev = normalCat(previous);
  if (next === prev) return null;
  return next;
}

/** Format a follow-time milliseconds value the same way the Cues view does
 *  ("2.5s", "1:30", "1:02:03"). Pure — duplicated rather than imported to
 *  keep this module free of React/component dependencies. */
export function fmtFollow(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/** Resolve the human-friendly label for the scene linked to a cue, mirroring
 *  the convention used elsewhere in the UI (`02 — Verse 1`). Returns an
 *  empty string for note-only cues so the column stays blank rather than
 *  printing "(no scene)" 30 times in a row. */
export function sceneLabel(slot: number, library: SceneLibrary): string {
  if (slot < 0) return '';
  const s = library.slots[slot];
  if (!s) return `slot ${String(slot).padStart(2, '0')} (empty)`;
  return `${String(slot).padStart(2, '0')} — ${s.meta.name || 'unnamed'}`;
}

/** Per-row classification used by the styles. Skip-flagged cues get a
 *  strike-through; cues with no scene target render in a slightly dimmed
 *  variant so the eye glides over the absent column. */
export type CueRowVariant = 'normal' | 'skipped' | 'note-only';

export function classifyCue(cue: Cue): CueRowVariant {
  if (cue.skip) return 'skipped';
  if (cue.sceneSlot < 0) return 'note-only';
  return 'normal';
}

/** Stripe inline style for a cue's color tag. We use a left-edge inset
 *  shadow so the stripe survives in print (browser settings often strip
 *  background colors but keep borders/shadows). Returns an empty string for
 *  un-tagged cues. */
function stripeStyle(color: ColorCode | undefined): string {
  if (!color || color === 'OFF') return '';
  return `box-shadow: inset 5px 0 0 0 ${colorHex(color)};`;
}

export interface CueSheetOptions {
  /** Optional show name — appears in the document header and the print
   *  dialog's default filename. Falls back to "MixMe Show" when empty. */
  showName?: string;
  /** ISO timestamp; defaults to Date.now() — exposed for deterministic tests. */
  generatedAt?: string;
}

/**
 * Render a complete printable cuesheet as a standalone HTML document. The
 * output is self-contained — inline CSS, no external assets — so it can be
 * dropped into a freshly-opened browser window via `document.write` and
 * printed without any network round-trips.
 *
 * Pure: takes the cue list and scene library by value, returns a string.
 * The React side wraps this in a `window.open` call.
 */
export function renderCueSheetHtml(
  cueList: CueList,
  library: SceneLibrary,
  options: CueSheetOptions = {}
): string {
  const showName = options.showName?.trim() || 'MixMe Show';
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const generatedAtFriendly = new Date(generatedAt).toLocaleString();

  const skippedCount = cueList.cues.filter((c) => c.skip).length;
  const totalFollowMs = cueList.cues.reduce(
    (acc, c) => acc + (c.followMs && c.followMs > 0 ? c.followMs : 0),
    0
  );
  const totalFollowFmt = totalFollowMs > 0 ? fmtFollow(totalFollowMs) : '';

  const rows = cueList.cues
    .map((cue) => {
      const variant = classifyCue(cue);
      const stripe = stripeStyle(cue.color);
      const followStr = fmtFollow(cue.followMs);
      const sceneStr = sceneLabel(cue.sceneSlot, library);
      const rowClasses = ['row'];
      if (variant === 'skipped') rowClasses.push('row-skipped');
      if (variant === 'note-only') rowClasses.push('row-note');
      // Skip badge — visually anchored next to the cue number so the operator
      // sees "skip" before they read the rest of the row.
      const skipBadge = cue.skip ? '<span class="badge badge-skip">SKIP</span>' : '';
      const followBadge = followStr
        ? `<span class="badge badge-follow" title="Auto-follow">↻ ${escapeHtml(followStr)}</span>`
        : '';
      const categoryPill = cue.category
        ? `<span class="pill">${escapeHtml(cue.category)}</span>`
        : '';
      return `
        <tr class="${rowClasses.join(' ')}" style="${stripe}">
          <td class="col-num">${escapeHtml(cue.number || '')}</td>
          <td class="col-cat">${categoryPill}</td>
          <td class="col-name">
            <div class="name">${escapeHtml(cue.name || '')}${skipBadge}${followBadge}</div>
            ${cue.notes ? `<div class="notes">${escapeHtml(cue.notes)}</div>` : ''}
          </td>
          <td class="col-scene">${escapeHtml(sceneStr)}</td>
        </tr>`;
    })
    .join('\n');

  // Two-line empty-state message keeps the cuesheet header useful even when
  // an operator clicks Print before they've added any cues, instead of
  // printing a blank page.
  const tableOrEmpty = cueList.cues.length === 0
    ? '<div class="empty">No cues yet — add cues on the Cues tab to populate the printable show running order.</div>'
    : `<table>
        <thead>
          <tr>
            <th class="col-num">#</th>
            <th class="col-cat">Cat</th>
            <th class="col-name">Cue</th>
            <th class="col-scene">Scene</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(showName)} — Cuesheet</title>
  <style>
    /* Print-friendly layout. We size for US Letter / A4 with healthy
       margins; the 9.5pt body keeps a 60-cue show inside ~3 printed
       pages, which is the normal real-world target for a stage binder. */
    @page { size: auto; margin: 14mm; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
      font-size: 9.5pt;
      color: #111;
      line-height: 1.35;
    }
    header.show {
      border-bottom: 2px solid #111;
      padding-bottom: 6px;
      margin-bottom: 10px;
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 16px;
    }
    header.show h1 {
      font-size: 16pt;
      margin: 0;
      letter-spacing: 0.02em;
    }
    header.show .meta {
      font-size: 8.5pt;
      color: #555;
      text-align: right;
      line-height: 1.3;
    }
    .summary {
      display: flex;
      gap: 18px;
      font-size: 8.5pt;
      color: #444;
      margin-bottom: 8px;
    }
    .summary .item strong {
      color: #111;
      font-family: ui-monospace, "SF Mono", Consolas, monospace;
    }
    table { width: 100%; border-collapse: collapse; }
    thead th {
      text-align: left;
      font-size: 8pt;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #555;
      border-bottom: 1px solid #aaa;
      padding: 4px 6px;
      font-weight: 600;
    }
    tbody td {
      padding: 4px 6px;
      vertical-align: top;
      border-bottom: 1px solid #e6e6e6;
    }
    tbody tr {
      page-break-inside: avoid;
    }
    .col-num { width: 56px; font-family: ui-monospace, "SF Mono", Consolas, monospace; font-weight: 600; }
    .col-cat { width: 72px; }
    .col-scene { width: 200px; font-family: ui-monospace, "SF Mono", Consolas, monospace; color: #444; font-size: 8.5pt; }
    .col-name .name { font-weight: 600; }
    .col-name .notes { color: #555; font-style: italic; font-size: 8.5pt; margin-top: 2px; }
    .pill {
      display: inline-block;
      font-family: ui-monospace, "SF Mono", Consolas, monospace;
      font-size: 7.5pt;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      border: 1px solid #888;
      border-radius: 3px;
      padding: 1px 4px;
      color: #333;
      background: #f4f4f4;
    }
    .badge {
      display: inline-block;
      font-family: ui-monospace, "SF Mono", Consolas, monospace;
      font-size: 7pt;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      border-radius: 3px;
      padding: 1px 4px;
      margin-left: 6px;
      vertical-align: 1px;
    }
    .badge-skip { color: #333; border: 1px solid #999; background: repeating-linear-gradient(45deg, #f6f6f6, #f6f6f6 4px, #ececec 4px, #ececec 8px); }
    .badge-follow { color: #6a4400; border: 1px solid #c08a3a; background: #fff4dd; }
    .row-skipped .name, .row-skipped .col-num { text-decoration: line-through; color: #888; }
    .row-skipped .col-scene { color: #999; }
    .row-note .col-scene { color: #aaa; font-style: italic; }
    .empty {
      padding: 20px 0;
      text-align: center;
      color: #888;
      font-style: italic;
      border: 1px dashed #ccc;
      border-radius: 4px;
    }
    /* Print: hide the toolbar entirely and force light theme. */
    @media print {
      .toolbar { display: none !important; }
      thead { display: table-header-group; }
    }
    .toolbar {
      position: sticky;
      top: 0;
      background: #fff;
      padding: 6px 0;
      border-bottom: 1px solid #ddd;
      margin-bottom: 10px;
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .toolbar button {
      font: inherit;
      padding: 4px 10px;
      border: 1px solid #444;
      background: #fff;
      color: #111;
      border-radius: 3px;
      cursor: pointer;
    }
    .toolbar button:hover { background: #eee; }
    .toolbar .hint { color: #555; font-size: 8.5pt; margin-left: auto; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()" type="button">Print / Save as PDF</button>
    <button onclick="window.close()" type="button">Close</button>
    <span class="hint">Tip: in the print dialog, choose “Save as PDF” to archive the running order.</span>
  </div>
  <header class="show">
    <h1>${escapeHtml(showName)} — Cuesheet</h1>
    <div class="meta">
      Generated ${escapeHtml(generatedAtFriendly)}<br />
      ${cueList.cues.length} cue${cueList.cues.length === 1 ? '' : 's'}${
        skippedCount > 0 ? ` (${skippedCount} skipped)` : ''
      }
    </div>
  </header>
  <div class="summary">
    <div class="item">Cues: <strong>${cueList.cues.length}</strong></div>
    ${
      skippedCount > 0
        ? `<div class="item">Skipped: <strong>${skippedCount}</strong></div>`
        : ''
    }
    ${
      totalFollowFmt
        ? `<div class="item">Total follow time: <strong>${escapeHtml(totalFollowFmt)}</strong></div>`
        : ''
    }
  </div>
  ${tableOrEmpty}
</body>
</html>`;
}
