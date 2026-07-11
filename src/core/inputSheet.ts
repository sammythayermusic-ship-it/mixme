// Printable input list / channel sheet renderer.
//
// Real-world workflow: every gigging engineer hands the stage manager (and
// the monitor engineer, and the systems tech, and the assistant) a one-page
// "input list" — the canonical document that says "channel N is mic X for
// instrument Y, with these settings". The Sheet tab already gives a dense
// patch summary across the whole console, but the input list is a different
// document: it focuses on the *inputs* only (Channels 1–32 plus the 8 aux
// inputs), uses the touring-industry column layout (Ch / Source / Name /
// Phantom / HPF / Gain / DCA / Mute / Notes), and is sized for a binder.
//
// Like the cuesheet, this returns a self-contained HTML string the React
// view drops into a fresh window for the OS print pipeline. Keeping the
// renderer pure means smoke tests can pin escaping, format, and ordering
// without spinning up a DOM.

import type { ColorCode, Scene } from '../types/scene';
import { colorHex } from '../components/common/colors';
import { faderToDb } from './writer';

// Re-uses the same escape helper from cueSheet.ts. Local copy so this module
// has zero internal dependencies — easier to reason about, and keeps the
// `import` graph from forming a cycle if cueSheet ever wants to depend on
// inputSheet.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Resolve a numeric M32R input source to a friendly label. Mirrors the
 * mapping used in the routing screen and patch sheet — duplicated rather
 * than imported so this module stays component-free.
 *
 * Source-number convention (per the OSC docs / unofficial X32 manual):
 *   0          OFF
 *   1..32      Local mic/line input
 *   33..40     Aux In 1..8 (the 6 RCA + 2 talkback)
 *   41..48     USB record returns
 *   49..64     AES50 port A
 *   65..96     Card / expansion
 * Anything outside these ranges renders as `#<n>` to avoid lying.
 */
export function inputSourceLabel(src: number): string {
  if (src <= 0) return 'OFF';
  if (src >= 1 && src <= 32) return `Local ${String(src).padStart(2, '0')}`;
  if (src >= 33 && src <= 40) return `Aux ${src - 32}`;
  if (src >= 41 && src <= 48) return `USB ${src - 40}`;
  if (src >= 49 && src <= 64) return `AES50A ${src - 48}`;
  if (src >= 65 && src <= 96) return `Card ${src - 64}`;
  return `#${src}`;
}

/**
 * Format a fader value (0..1) as a dB string with a leading sign. -∞ at the
 * bottom rail. Pure — duplicated rather than imported from the React layer.
 */
function fmtDb(fader: number): string {
  const db = faderToDb(fader);
  if (db <= -89.5) return '−∞';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

/**
 * Format a high-pass-filter setting as either "Off" or a Hz value. Slope is
 * appended when on, since "80 Hz / 12 dB" is the form the engineer uses
 * verbally on stage (always rate + slope, never just rate).
 */
function fmtHpf(on: boolean, hpf: number, slope: 'OFF' | '12' | '18' | '24'): string {
  if (!on) return 'Off';
  const hz = `${Math.round(hpf)} Hz`;
  if (slope === 'OFF') return hz;
  return `${hz} / ${slope} dB`;
}

/**
 * Convert a 6-bit-or-longer bitfield string to a comma-separated list of the
 * 1-based positions where bits are set. `len` caps the read so a stray "1"
 * at position 9 in a 6-bit mute-group bitfield doesn't render. Returns "—"
 * for empty assignments — a paper-friendly empty-state, since "" looks like
 * a missing column whereas "—" reads as "deliberately none".
 */
function bitsToList(field: string, len: number): string {
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    if (field.charAt(i) === '1') out.push(String(i + 1));
  }
  return out.length === 0 ? '—' : out.join(', ');
}

/**
 * For a given input source number, return the head-amp settings that drive
 * it (if any). M32R head-amp slots correspond 1:1 with input source IDs, so
 * source N reads from `headamps[N - 1]`. External sources (AES50, USB) use
 * upstream-device gain that lives outside the .scn — we surface "—" for
 * those rather than printing whatever happens to live at that array index.
 */
function headampForSource(scene: Scene, src: number): { gain: number; phantom: boolean } | null {
  if (src <= 0) return null;
  // Cut off at the local head-amp range; AES50 / USB / Card sources don't
  // have a console-side head amp the engineer can twist on a real M32R, so
  // the values in the corresponding /headamp/NNN slots aren't operationally
  // meaningful from the operator's seat. We treat the local 1..32 range as
  // the only head-amp range that's safe to print.
  if (src > 32) return null;
  const ha = scene.headamps[src - 1];
  if (!ha) return null;
  return { gain: ha.gain, phantom: ha.phantom };
}

export interface InputSheetOptions {
  /** Optional show name — appears in the document header. Falls back to the
   *  scene's name, then to "MixMe Show". */
  showName?: string;
  /** ISO timestamp; defaults to Date.now() — exposed for deterministic tests. */
  generatedAt?: string;
  /** When true, omits channels whose name is empty AND whose source is 0
   *  (i.e., truly unused inputs). Default: false — most engineers want to
   *  see every slot for the patch tech, even unused ones. */
  hideUnused?: boolean;
}

/** A single rendered row, exposed for testing. */
export interface InputRow {
  ch: string;          // "01"
  block: 'CH' | 'AUX'; // visible group label
  name: string;
  color: ColorCode;
  source: string;
  phantom: 'On' | 'Off' | '—';
  hpf: string;
  gain: string;        // "+18.5", "—", or "−∞"
  dca: string;
  mute: string;
  notes: string;       // populated from scene meta.note for now (later: per-channel notes)
}

/**
 * Build the row data without rendering. The HTML renderer below calls this,
 * and smoke tests target it so behavior changes (column order, label
 * formatting, hideUnused semantics) are pinned deterministically.
 */
export function buildInputRows(scene: Scene, options: InputSheetOptions = {}): InputRow[] {
  const hide = options.hideUnused === true;
  const rows: InputRow[] = [];

  for (const ch of scene.channels) {
    const used = ch.config.source > 0 || ch.config.name.trim().length > 0;
    if (hide && !used) continue;
    const ha = headampForSource(scene, ch.config.source);
    rows.push({
      ch: String(ch.index).padStart(2, '0'),
      block: 'CH',
      name: ch.config.name,
      color: ch.config.color,
      source: inputSourceLabel(ch.config.source),
      phantom: ha === null ? '—' : ha.phantom ? 'On' : 'Off',
      hpf: fmtHpf(ch.preamp.hpon, ch.preamp.hpf, ch.preamp.hpslope),
      gain: ha === null ? '—' : (ha.gain >= 0 ? '+' : '') + ha.gain.toFixed(1),
      dca: bitsToList(ch.grp.dca, 8),
      mute: bitsToList(ch.grp.mute, 6),
      notes: '',
    });
  }

  for (const aux of scene.auxIns) {
    const used = aux.config.source > 0 || aux.config.name.trim().length > 0;
    if (hide && !used) continue;
    const ha = headampForSource(scene, aux.config.source);
    rows.push({
      ch: `A${aux.index}`,
      block: 'AUX',
      name: aux.config.name,
      color: aux.config.color,
      source: inputSourceLabel(aux.config.source),
      // Aux inputs don't have an HPF block in the data model (only trim +
      // invert), so we surface "—" rather than fabricating an "Off".
      phantom: ha === null ? '—' : ha.phantom ? 'On' : 'Off',
      hpf: '—',
      gain: ha === null ? '—' : (ha.gain >= 0 ? '+' : '') + ha.gain.toFixed(1),
      dca: bitsToList(aux.grp.dca, 8),
      mute: bitsToList(aux.grp.mute, 6),
      notes: '',
    });
  }

  return rows;
}

/**
 * Render the input list as a complete standalone HTML document. The output
 * has inline CSS, no external assets, and is sized for US-Letter / A4
 * portrait. Includes a Print toolbar that the print stylesheet hides, so
 * "save as PDF" produces a clean archival document.
 */
export function renderInputSheetHtml(
  scene: Scene,
  options: InputSheetOptions = {}
): string {
  const showName =
    options.showName?.trim() ||
    scene.meta.name?.trim() ||
    'MixMe Show';
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const generatedAtFriendly = new Date(generatedAt).toLocaleString();

  const rows = buildInputRows(scene, options);
  const usedCount = rows.filter((r) => r.source !== 'OFF' || r.name.length > 0).length;

  // Stripe the row with the channel color the same way the cuesheet does —
  // an inline left-border via box-shadow so it survives strict-print mode.
  function stripeFor(color: ColorCode): string {
    if (!color || color === 'OFF') return '';
    return `box-shadow: inset 5px 0 0 0 ${colorHex(color)};`;
  }

  function renderRow(r: InputRow): string {
    const stripe = stripeFor(r.color);
    const blockClass = r.block === 'AUX' ? 'row-aux' : '';
    return `
      <tr class="${blockClass}" style="${stripe}">
        <td class="col-ch">${escapeHtml(r.ch)}</td>
        <td class="col-name">${escapeHtml(r.name) || '<span class="dim">—</span>'}</td>
        <td class="col-source">${escapeHtml(r.source)}</td>
        <td class="col-phantom">${escapeHtml(r.phantom)}</td>
        <td class="col-hpf">${escapeHtml(r.hpf)}</td>
        <td class="col-gain">${escapeHtml(r.gain)}</td>
        <td class="col-dca">${escapeHtml(r.dca)}</td>
        <td class="col-mute">${escapeHtml(r.mute)}</td>
        <td class="col-notes"></td>
      </tr>`;
  }

  const channelRows = rows.filter((r) => r.block === 'CH').map(renderRow).join('\n');
  const auxRows = rows.filter((r) => r.block === 'AUX').map(renderRow).join('\n');

  const tableSection =
    rows.length === 0
      ? '<div class="empty">No inputs to render. Set a source on at least one channel to populate the list.</div>'
      : `
      <table>
        <colgroup>
          <col class="c-ch" /><col class="c-name" /><col class="c-source" />
          <col class="c-phantom" /><col class="c-hpf" /><col class="c-gain" />
          <col class="c-dca" /><col class="c-mute" /><col class="c-notes" />
        </colgroup>
        <thead>
          <tr>
            <th>Ch</th><th>Name</th><th>Source</th><th>+48V</th>
            <th>HPF</th><th>Gain</th><th>DCA</th><th>Mute</th><th>Notes</th>
          </tr>
        </thead>
        <tbody>
          ${channelRows ? `<tr class="section-row"><td colspan="9">Channels 1–32</td></tr>${channelRows}` : ''}
          ${auxRows ? `<tr class="section-row"><td colspan="9">Aux Inputs 1–8</td></tr>${auxRows}` : ''}
        </tbody>
      </table>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(showName)} — Input List</title>
  <style>
    @page { size: auto; margin: 12mm; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
      font-size: 9pt;
      color: #111;
      line-height: 1.3;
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
      font-size: 7.5pt;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #555;
      border-bottom: 1px solid #aaa;
      padding: 4px 5px;
      font-weight: 600;
    }
    tbody td {
      padding: 3px 5px;
      vertical-align: top;
      border-bottom: 1px solid #e6e6e6;
    }
    tbody tr { page-break-inside: avoid; }
    .section-row td {
      background: #f4f4f4;
      font-size: 7.5pt;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #444;
      padding: 4px 6px;
      font-weight: 700;
      border-bottom: 1px solid #aaa;
    }
    .col-ch { width: 26px; font-family: ui-monospace, "SF Mono", Consolas, monospace; font-weight: 700; }
    .col-name { font-weight: 600; }
    .col-source { font-family: ui-monospace, "SF Mono", Consolas, monospace; color: #333; width: 78px; }
    .col-phantom { width: 36px; font-family: ui-monospace, "SF Mono", Consolas, monospace; }
    .col-hpf { width: 88px; font-family: ui-monospace, "SF Mono", Consolas, monospace; }
    .col-gain { width: 44px; text-align: right; font-family: ui-monospace, "SF Mono", Consolas, monospace; }
    .col-dca { width: 64px; font-family: ui-monospace, "SF Mono", Consolas, monospace; }
    .col-mute { width: 52px; font-family: ui-monospace, "SF Mono", Consolas, monospace; }
    .col-notes { /* deliberately blank — handwritten on the sheet */ border-left: 1px dashed #ccc; }
    .row-aux .col-ch { color: #6a4400; }
    .dim { color: #aaa; }
    .empty {
      padding: 20px 0;
      text-align: center;
      color: #888;
      font-style: italic;
      border: 1px dashed #ccc;
      border-radius: 4px;
    }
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
    <span class="hint">Tip: print portrait, A4 / Letter — fits in a standard binder sleeve.</span>
  </div>
  <header class="show">
    <h1>${escapeHtml(showName)} — Input List</h1>
    <div class="meta">
      Generated ${escapeHtml(generatedAtFriendly)}<br />
      ${rows.length} row${rows.length === 1 ? '' : 's'} • ${usedCount} active
    </div>
  </header>
  <div class="summary">
    <div class="item">Channels: <strong>${scene.channels.length}</strong></div>
    <div class="item">Aux ins: <strong>${scene.auxIns.length}</strong></div>
    <div class="item">Active inputs: <strong>${usedCount}</strong></div>
  </div>
  ${tableSection}
</body>
</html>`;
}
