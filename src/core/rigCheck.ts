// Rig check report — single-document, print-friendly HTML summary of the
// entire show: input list, patch sheet, mute group map, DCA matrix, bus
// list, output patch, FX rack, scene/cue overview.
//
// Real-world workflow: before doors, the engineer wants one document they
// can hand to the systems tech / monitor engineer / stage manager that
// captures the entire current state of the console. The Sheet tab already
// renders the patch grid and the input list separately; this is the
// "everything on one page" companion. Pure renderer, no React deps — the
// Sheet view drops the output into a fresh window for the OS print pipeline.

import type { Scene, SceneLibrary, CueList, ColorCode } from '../types/scene';
import { colorHex } from '../components/common/colors';
import { inputSourceLabel } from './inputSheet';
import { faderToDb } from './writer';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Format a fader value as a dB string. Uses the writer's fader→dB curve so
 *  the printed values match what the .scn export would produce. */
function dbStr(v: number): string {
  if (v <= 0.001) return '−∞';
  const db = faderToDb(v);
  if (!Number.isFinite(db)) return '−∞';
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

function bitArray(bits: string, len: number): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < len; i++) out.push(bits[i] === '1');
  return out;
}

export interface RigCheckOptions {
  /** Override the show / scene name shown in the header. Defaults to the
   *  current scene's meta.name. */
  showName?: string;
  /** Override generation timestamp. Defaults to "now". */
  generatedAt?: string;
}

/**
 * Produce a complete standalone HTML document. Caller writes it to a fresh
 * window/tab and triggers print. Sized for US-Letter portrait; auto-paginates
 * with section breaks.
 */
export function renderRigCheckHtml(
  scene: Scene,
  library: SceneLibrary,
  cueList: CueList,
  opts: RigCheckOptions = {}
): string {
  const showName = opts.showName?.trim() || scene.meta.name?.trim() || 'MixMe Show';
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const generatedAtFriendly = new Date(generatedAt).toLocaleString();

  // ----- Inputs (channels + auxes) ----------------------------------------
  const inputRows = scene.channels.map((c) => {
    const haIdx = c.config.source - 1;
    const ha = haIdx >= 0 && haIdx < scene.headamps.length ? scene.headamps[haIdx] : null;
    const phantom = ha?.phantom ? '+48V' : '—';
    const gain = ha ? `${ha.gain.toFixed(1)}` : '—';
    return `
      <tr style="${c.config.color !== 'OFF' ? `box-shadow:inset 5px 0 0 0 ${colorHex(c.config.color)};` : ''}">
        <td>${String(c.index).padStart(2, '0')}</td>
        <td>${esc(c.config.name) || '<span class="dim">—</span>'}</td>
        <td>${esc(inputSourceLabel(c.config.source))}</td>
        <td>${phantom}</td>
        <td>${c.preamp.hpon ? `${c.preamp.hpf.toFixed(0)} Hz` : '—'}</td>
        <td>${gain}</td>
        <td>${dbStr(c.mix.fader)}</td>
        <td>${c.mix.on ? '' : '<span class="muted">MUTE</span>'}</td>
      </tr>`;
  }).join('\n');

  const auxInputRows = scene.auxIns.map((a) => `
    <tr style="${a.config.color !== 'OFF' ? `box-shadow:inset 5px 0 0 0 ${colorHex(a.config.color)};` : ''}">
      <td>Aux ${a.index}</td>
      <td>${esc(a.config.name) || '<span class="dim">—</span>'}</td>
      <td>${esc(inputSourceLabel(a.config.source))}</td>
      <td colspan="3">${a.preamp.invert ? 'phase ⌽ ' : ''}trim ${a.preamp.trim.toFixed(1)} dB</td>
      <td>${dbStr(a.mix.fader)}</td>
      <td>${a.mix.on ? '' : '<span class="muted">MUTE</span>'}</td>
    </tr>
  `).join('\n');

  // ----- Mute group + DCA matrix -----------------------------------------
  function membershipMatrix(label: string, count: number, members: Array<{ idx: number; name: string; bits: string; color: ColorCode }>) {
    const headerCells = Array.from({ length: count }, (_, i) =>
      `<th>${label.charAt(0)}${i + 1}</th>`
    ).join('');
    const rows = members.filter((m) => bitArray(m.bits, count).some(Boolean)).map((m) => {
      const cells = bitArray(m.bits, count).map((on) =>
        `<td class="${on ? 'on' : ''}">${on ? '●' : ''}</td>`
      ).join('');
      const stripe = m.color !== 'OFF'
        ? `box-shadow:inset 5px 0 0 0 ${colorHex(m.color)};`
        : '';
      return `<tr style="${stripe}">
        <td class="ix">${String(m.idx).padStart(2, '0')}</td>
        <td>${esc(m.name) || '<span class="dim">—</span>'}</td>
        ${cells}
      </tr>`;
    }).join('\n');
    if (!rows) return `<div class="empty">No ${label} assignments.</div>`;
    return `
      <table class="matrix">
        <thead><tr><th>#</th><th>Name</th>${headerCells}</tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  const channelMembers = scene.channels.map((c) => ({
    idx: c.index, name: c.config.name, color: c.config.color, bitsMG: c.grp.mute, bitsDCA: c.grp.dca,
  }));
  const muteGroupMatrix = membershipMatrix(
    'MG', 6,
    channelMembers.map((m) => ({ idx: m.idx, name: m.name, bits: m.bitsMG, color: m.color }))
  );
  const dcaMatrix = membershipMatrix(
    'DCA', 8,
    channelMembers.map((m) => ({ idx: m.idx, name: m.name, bits: m.bitsDCA, color: m.color }))
  );

  // ----- Buses ------------------------------------------------------------
  const busRows = scene.buses.map((b) => `
    <tr style="${b.config.color !== 'OFF' ? `box-shadow:inset 5px 0 0 0 ${colorHex(b.config.color)};` : ''}">
      <td>${String(b.index).padStart(2, '0')}</td>
      <td>${esc(b.config.name) || '<span class="dim">—</span>'}</td>
      <td>${dbStr(b.mix.fader)}</td>
      <td>${b.mix.on ? '' : '<span class="muted">MUTE</span>'}</td>
    </tr>
  `).join('\n');

  // ----- DCAs ------------------------------------------------------------
  const dcaRows = scene.dcas.map((d) => `
    <tr style="${d.config.color !== 'OFF' ? `box-shadow:inset 5px 0 0 0 ${colorHex(d.config.color)};` : ''}">
      <td>${d.index}</td>
      <td>${esc(d.config.name) || '<span class="dim">—</span>'}</td>
      <td>${dbStr(d.fader)}</td>
      <td>${d.on ? '' : '<span class="muted">MUTE</span>'}</td>
    </tr>
  `).join('\n');

  // ----- Output patch ----------------------------------------------------
  function outputRow(prefix: string, idx: number, src: number, pos: 'PRE' | 'POST', invert: boolean, extra?: string) {
    return `<tr><td>${prefix} ${String(idx).padStart(2, '0')}</td><td>${src} (${esc(inputSourceLabel(src))})</td><td>${pos}</td><td>${invert ? '⌽' : ''}</td><td>${extra ?? ''}</td></tr>`;
  }
  const outputMains = scene.outputs.mains.map((o, i) => outputRow('XLR', i + 1, o.src, o.pos, o.invert)).join('\n');
  const outputAux = scene.outputs.aux.map((o, i) => outputRow('Aux Out', i + 1, o.src, o.pos, o.invert)).join('\n');
  const outputP16 = scene.outputs.p16.map((o, i) => outputRow('P16', i + 1, o.src, o.pos, o.invert, o.iso ? 'ISO' : '')).join('\n');

  // ----- FX rack ---------------------------------------------------------
  const fxRows = scene.fxRacks.map((f) =>
    `<tr><td>${f.index}</td><td>${esc(f.type)}</td><td>${esc(f.source)}</td></tr>`
  ).join('\n');

  // ----- Scene library + cues -------------------------------------------
  const sceneRows = library.slots.map((s, i) => {
    if (!s) return '';
    const cur = i === library.currentSlot ? '<span class="badge">CURRENT</span>' : '';
    return `<tr><td>${String(i).padStart(2, '0')}</td><td>${esc(s.meta.name)} ${cur}</td><td class="dim">${esc(s.meta.note ?? '')}</td></tr>`;
  }).filter(Boolean).join('\n');

  const cueRows = cueList.cues.map((c) => {
    const target = c.sceneSlot >= 0 ? `slot ${String(c.sceneSlot).padStart(2, '0')}` : '<span class="dim">—</span>';
    return `<tr>
      <td>${esc(c.number)}</td>
      <td>${esc(c.name)} ${c.skip ? '<span class="badge">SKIP</span>' : ''}</td>
      <td>${target}</td>
      <td class="dim">${esc(c.notes ?? '')}</td>
    </tr>`;
  }).join('\n');

  // ----- Document --------------------------------------------------------
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(showName)} — Rig Check</title>
<style>
  * { box-sizing: border-box; }
  body {
    font: 11px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #111;
    margin: 0;
    background: #fff;
  }
  .page {
    max-width: 8.5in;
    margin: 0 auto;
    padding: 0.5in 0.4in;
  }
  header {
    display: flex; align-items: baseline; justify-content: space-between;
    border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 14px;
  }
  header h1 { font-size: 22px; margin: 0; }
  header .meta { font-size: 10px; color: #555; }
  h2 {
    font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em;
    margin: 22px 0 6px; border-bottom: 1px solid #999; padding-bottom: 3px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 10px; }
  th { text-align: left; background: #f3f3f3; padding: 4px 5px; border-bottom: 1px solid #999; }
  td { padding: 3px 5px; border-bottom: 1px solid #eee; vertical-align: top; }
  td.ix { font-family: ui-monospace, Menlo, monospace; }
  td.on { text-align: center; color: #0a8; font-weight: bold; }
  .matrix th { font-family: ui-monospace, Menlo, monospace; text-align: center; min-width: 22px; }
  .matrix td { text-align: center; }
  .matrix td:nth-child(2) { text-align: left; }
  .dim { color: #999; }
  .muted { color: #b91c1c; font-weight: bold; }
  .badge {
    display: inline-block; padding: 1px 5px; font-size: 9px; font-weight: bold;
    background: #fde68a; border-radius: 3px; margin-left: 4px;
  }
  .sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
  .empty { padding: 8px; color: #888; font-style: italic; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .toolbar {
    position: sticky; top: 0; background: #fff;
    border-bottom: 1px solid #ddd; padding: 8px 16px;
    display: flex; gap: 8px; align-items: center;
  }
  .toolbar button {
    font: inherit; padding: 4px 10px; border: 1px solid #888;
    background: #fafafa; border-radius: 3px; cursor: pointer;
  }
  @media print {
    .toolbar { display: none; }
    h2 { break-after: avoid; }
    table { break-inside: auto; }
    tr { break-inside: avoid; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
    <button onclick="window.close()">Close</button>
    <span class="dim" style="margin-left:auto">${esc(generatedAtFriendly)}</span>
  </div>
  <div class="page">
    <header>
      <div>
        <h1>${esc(showName)}</h1>
        <div class="meta">Rig check · slot ${String(library.currentSlot).padStart(2, '0')} · ${library.slots.filter(Boolean).length} scene${library.slots.filter(Boolean).length === 1 ? '' : 's'} · ${cueList.cues.length} cue${cueList.cues.length === 1 ? '' : 's'}</div>
      </div>
      <div class="meta">${esc(generatedAtFriendly)}</div>
    </header>

    <h2>Channels (32)</h2>
    <table>
      <thead><tr><th>Ch</th><th>Name</th><th>Source</th><th>+48V</th><th>HPF</th><th>Gain (dB)</th><th>Fader</th><th>Mute</th></tr></thead>
      <tbody>${inputRows}</tbody>
    </table>

    <h2>Aux Inputs (8)</h2>
    <table>
      <thead><tr><th>#</th><th>Name</th><th>Source</th><th colspan="3">Trim / Phase</th><th>Fader</th><th>Mute</th></tr></thead>
      <tbody>${auxInputRows}</tbody>
    </table>

    <div class="grid-2">
      <div>
        <h2>Mute Groups</h2>
        ${muteGroupMatrix}
      </div>
      <div>
        <h2>DCA Assignments</h2>
        ${dcaMatrix}
      </div>
    </div>

    <div class="grid-2">
      <div>
        <h2>Buses (16)</h2>
        <table>
          <thead><tr><th>#</th><th>Name</th><th>Fader</th><th>Mute</th></tr></thead>
          <tbody>${busRows}</tbody>
        </table>
      </div>
      <div>
        <h2>DCAs (8)</h2>
        <table>
          <thead><tr><th>#</th><th>Name</th><th>Fader</th><th>Mute</th></tr></thead>
          <tbody>${dcaRows}</tbody>
        </table>
      </div>
    </div>

    <h2>Output Patch — Mains (XLR 1–16)</h2>
    <table><thead><tr><th>Out</th><th>Source</th><th>Tap</th><th>⌽</th><th></th></tr></thead><tbody>${outputMains}</tbody></table>

    <h2>Output Patch — Aux Outs (1–8)</h2>
    <table><thead><tr><th>Out</th><th>Source</th><th>Tap</th><th>⌽</th><th></th></tr></thead><tbody>${outputAux}</tbody></table>

    <h2>Output Patch — Ultranet P16 (1–16)</h2>
    <table><thead><tr><th>Out</th><th>Source</th><th>Tap</th><th>⌽</th><th>ISO</th></tr></thead><tbody>${outputP16}</tbody></table>

    <h2>FX Rack (1–8)</h2>
    <table><thead><tr><th>Slot</th><th>Algorithm</th><th>Source</th></tr></thead><tbody>${fxRows}</tbody></table>

    <h2>Scene Library</h2>
    <table><thead><tr><th>Slot</th><th>Name</th><th>Note</th></tr></thead><tbody>${sceneRows || '<tr><td colspan="3" class="empty">Library is empty.</td></tr>'}</tbody></table>

    <h2>Cue List</h2>
    <table><thead><tr><th>#</th><th>Name</th><th>Target</th><th>Notes</th></tr></thead><tbody>${cueRows || '<tr><td colspan="4" class="empty">No cues.</td></tr>'}</tbody></table>

    <footer style="margin-top:20px;font-size:9px;color:#888;text-align:center;">
      Generated by MixMe — ${esc(generatedAtFriendly)}
    </footer>
  </div>
</body>
</html>`;
}

/** Open the rig check report in a fresh window. The window is sized small
 *  but immediately fills with content. Print is one click away via the
 *  document toolbar. */
export function openRigCheckWindow(
  scene: Scene,
  library: SceneLibrary,
  cueList: CueList,
  opts: RigCheckOptions = {}
): void {
  const html = renderRigCheckHtml(scene, library, cueList, opts);
  const win = window.open('', '_blank', 'width=1024,height=900');
  if (!win) {
    // Pop-up blocker — fall back to a Blob download so the user still gets
    // the file. Better than silently doing nothing.
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mixme-rig-check.html';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
}
