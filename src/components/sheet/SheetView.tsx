// Sheet view — printable "patch sheet" / channel list summary.
//
// Real-world workflow: live-sound engineers print a 1-page summary of every
// channel, bus, FX, and output assignment and tape it to the side of the
// console (or hand a copy to the monitor engineer / stage tech). Until now
// MixMe could export a .scn file that reproduces a scene on hardware, but
// there was no human-readable "what does each channel do" sheet.
//
// This view renders a dense, print-friendly HTML report:
//   - Show / scene header with date + source
//   - Channels table — Ch#, color, name, source (resolved), HPF, EQ/Dyn/Gate
//     active flags, fader (dB), DCAs and mute groups
//   - Aux inputs, FX returns, buses, matrices — one row each
//   - DCA strip and FX rack summary
//   - Print button uses window.print() with a print stylesheet that hides
//     the app shell so what's on screen is what you get on paper
//
// All data is read straight from the Zustand store; the view is read-only,
// so the scene is never mutated by switching tabs or hitting print.

import { useStore } from '../../core/store';
import { faderToDb } from '../../core/writer';
import { colorHex } from '../common/colors';
import { renderInputSheetHtml } from '../../core/inputSheet';
import { openRigCheckWindow } from '../../core/rigCheck';
import type { ColorCode } from '../../types/scene';

// ---------------------------------------------------------------------------
// Source resolution — duplicates the labels used by RoutingView, but kept
// local to this file so the sheet view doesn't take a dependency on a tab
// component. (DRY-ing through a shared module is a fine follow-up.)
// ---------------------------------------------------------------------------

function resolveSource(id: number): string {
  if (id === 0) return 'OFF';
  if (id >= 1 && id <= 32) return `LOC ${String(id).padStart(2, '0')}`;
  if (id >= 33 && id <= 48) return `A50A ${id - 32}`;
  if (id >= 49 && id <= 64) return `A50B ${id - 48}`;
  if (id >= 65 && id <= 96) return `CARD ${id - 64}`;
  return `#${id}`;
}

function resolveOutputSource(id: number): string {
  if (id === 0) return 'OFF';
  if (id >= 1 && id <= 16) return `MIX ${id}`;
  if (id === 17) return 'MAIN L';
  if (id === 18) return 'MAIN R';
  if (id === 19) return 'MAIN M';
  if (id >= 20 && id <= 25) return `MTX ${id - 19}`;
  return `#${id}`;
}

// ---------------------------------------------------------------------------
// Bitfield -> compact pill list, e.g. "1011000…" -> "1, 3, 4"
// ---------------------------------------------------------------------------

function bitsToList(field: string, len: number): string {
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    if (field.charAt(i) === '1') out.push(String(i + 1));
  }
  return out.join(', ');
}

function fmtDb(fader: number): string {
  const db = faderToDb(fader);
  if (db <= -89.5) return '−∞';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

function ColorChip({ color }: { color: ColorCode }) {
  return (
    <span
      className="inline-block w-2.5 h-2.5 rounded-sm border border-black/30"
      style={{ background: colorHex(color) }}
    />
  );
}

// On/Off badge (small pill). `label` is what shows when on; muted-grey when off.
function OnBadge({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      className={
        'inline-block px-1 py-px rounded text-[9px] font-mono font-semibold tracking-wide ' +
        (on
          ? 'bg-accent-blue/30 text-accent-blue border border-accent-blue/50'
          : 'bg-console-800 text-console-500 border border-console-700')
      }
    >
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function SheetView() {
  const current = useStore((s) => s.current);
  const library = useStore((s) => s.library);
  const slot = useStore((s) => s.library.currentSlot);
  const cueList = useStore((s) => s.cueList);

  // Counts for the at-a-glance header banner.
  const namedChannels = current.channels.filter((c) => c.config.name.trim().length > 0).length;
  const liveBuses = current.buses.filter((b) => b.config.name.trim().length > 0).length;
  const armedFx = current.fxRacks.filter((r) => r.type !== 'OFF').length;

  return (
    <div className="flex-1 overflow-y-auto bg-console-950 sheet-root">
      {/* ------- Toolbar (hidden in print) ------------------------------- */}
      <div className="sheet-toolbar sticky top-0 z-10 bg-console-900 border-b border-console-700 px-4 py-2 flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Patch Sheet
        </div>
        <div className="flex items-center gap-2 text-[10px] text-console-400">
          <span>Print landscape, scale 90% for best fit on Letter / A4.</span>
          <button
            onClick={() => {
              // Open the dedicated, single-purpose input list in a new
              // window. Different document from the patch sheet (which
              // covers the entire console state) — this one is just the
              // touring-style input list with engineer-fillable Notes.
              const html = renderInputSheetHtml(current);
              const w = window.open('', '_blank', 'width=900,height=1200');
              if (!w) {
                alert(
                  'Could not open the input list — your browser may be blocking pop-ups for this page.'
                );
                return;
              }
              w.document.open();
              w.document.write(html);
              w.document.close();
            }}
            className="px-3 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
            title="Open a print-optimized input list in a new window"
          >
            Print Input List
          </button>
          <button
            onClick={() => openRigCheckWindow(current, library, cueList)}
            className="px-3 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
            title="Open a single-document show summary — inputs, patches, mute groups, DCAs, FX rack, scenes, cues — print-friendly"
          >
            Rig Check
          </button>
          <button
            onClick={() => window.print()}
            className="px-3 py-1 text-xs bg-accent-blue text-white border border-accent-blue rounded uppercase tracking-wider hover:bg-blue-500"
            title="Print or save as PDF"
          >
            Print / Save PDF
          </button>
        </div>
      </div>

      {/* ------- Printable page surface ---------------------------------- */}
      <div className="sheet-page max-w-[1180px] mx-auto p-6 space-y-5 text-console-100">
        {/* Header banner */}
        <header className="border-b-2 border-console-600 pb-3 flex items-end justify-between gap-4">
          <div>
            <div className="text-2xl font-bold tracking-wide">
              <span className="text-accent-blue">Mix</span>
              <span>Me</span>
              <span className="text-console-400 text-base font-normal ml-3">
                M32R Patch Sheet
              </span>
            </div>
            <div className="mt-1 text-sm">
              <span className="text-console-400 mr-1">Scene:</span>
              <span className="font-mono font-semibold">{current.meta.name || '(unnamed)'}</span>
              <span className="text-console-500 mx-2">•</span>
              <span className="text-console-400 mr-1">Slot:</span>
              <span className="font-mono">{String(slot).padStart(2, '0')}</span>
            </div>
            {current.meta.note && (
              <div className="mt-1 text-xs text-console-300 italic max-w-2xl">
                {current.meta.note}
              </div>
            )}
          </div>
          <div className="text-right text-[11px] text-console-400 leading-snug">
            <div>
              Modified <span className="font-mono">{new Date(current.meta.modifiedAt).toLocaleString()}</span>
            </div>
            <div>
              Printed <span className="font-mono">{new Date().toLocaleString()}</span>
            </div>
            <div className="mt-1 text-console-300">
              {namedChannels}/32 channels named • {liveBuses}/16 buses named • {armedFx}/8 FX armed
            </div>
            {cueList.cues.length > 0 && (
              <div className="text-console-300">
                {cueList.cues.length} cue{cueList.cues.length === 1 ? '' : 's'} in show
              </div>
            )}
          </div>
        </header>

        {/* ------- Channels ------------------------------------------------ */}
        <Section title="Input Channels (1–32)">
          <table className="sheet-table">
            <thead>
              <tr>
                <th className="w-8">#</th>
                <th className="w-4"></th>
                <th>Name</th>
                <th>Source</th>
                <th className="text-right w-12">Fader</th>
                <th className="text-center w-10">Pan</th>
                <th className="text-center">HPF</th>
                <th className="text-center">EQ</th>
                <th className="text-center">DYN</th>
                <th className="text-center">GATE</th>
                <th className="text-center">INS</th>
                <th>DCA</th>
                <th>MG</th>
              </tr>
            </thead>
            <tbody>
              {current.channels.map((c) => (
                <tr key={c.index}>
                  <td className="font-mono">{String(c.index).padStart(2, '0')}</td>
                  <td>
                    <ColorChip color={c.config.color} />
                  </td>
                  <td className="font-medium">
                    {c.config.name || <span className="text-console-500 italic">—</span>}
                  </td>
                  <td className="font-mono text-[11px] text-console-300">
                    {resolveSource(c.config.source)}
                  </td>
                  <td className="font-mono text-right">
                    {c.mix.on ? fmtDb(c.mix.fader) : <span className="text-accent-red">MUTE</span>}
                  </td>
                  <td className="font-mono text-center text-[11px]">
                    {c.mix.pan === 0 ? 'C' : (c.mix.pan > 0 ? 'R' : 'L') + Math.abs(c.mix.pan)}
                  </td>
                  <td className="text-center">
                    <OnBadge
                      on={c.preamp.hpon}
                      label={c.preamp.hpon ? `${Math.round(c.preamp.hpf)}Hz` : 'off'}
                    />
                  </td>
                  <td className="text-center">
                    <OnBadge on={c.eq.on} label={c.eq.on ? 'on' : 'off'} />
                  </td>
                  <td className="text-center">
                    <OnBadge
                      on={c.dyn.on}
                      label={c.dyn.on ? `${c.dyn.mode} ${c.dyn.ratio}:1` : 'off'}
                    />
                  </td>
                  <td className="text-center">
                    <OnBadge on={c.gate.on} label={c.gate.on ? c.gate.mode : 'off'} />
                  </td>
                  <td className="text-center">
                    <OnBadge
                      on={c.insert.on}
                      label={c.insert.on ? `${c.insert.pos}/${c.insert.sel}` : 'off'}
                    />
                  </td>
                  <td className="font-mono text-[11px]">
                    {bitsToList(c.grp.dca, 8) || <span className="text-console-500">—</span>}
                  </td>
                  <td className="font-mono text-[11px]">
                    {bitsToList(c.grp.mute, 6) || <span className="text-console-500">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* ------- Aux + FX returns side-by-side ----------------------- */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Section title="Aux Inputs (1–8)">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-8">#</th>
                  <th className="w-4"></th>
                  <th>Name</th>
                  <th className="text-right w-14">Fader</th>
                  <th>DCA</th>
                  <th>MG</th>
                </tr>
              </thead>
              <tbody>
                {current.auxIns.map((a) => (
                  <tr key={a.index}>
                    <td className="font-mono">{a.index}</td>
                    <td>
                      <ColorChip color={a.config.color} />
                    </td>
                    <td>{a.config.name || <span className="text-console-500 italic">—</span>}</td>
                    <td className="font-mono text-right">
                      {a.mix.on ? fmtDb(a.mix.fader) : <span className="text-accent-red">MUTE</span>}
                    </td>
                    <td className="font-mono text-[11px]">{bitsToList(a.grp.dca, 8) || '—'}</td>
                    <td className="font-mono text-[11px]">{bitsToList(a.grp.mute, 6) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section title="FX Returns (1L–4R)">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-8">#</th>
                  <th className="w-4"></th>
                  <th>Name</th>
                  <th className="text-right w-14">Fader</th>
                  <th>DCA</th>
                  <th>MG</th>
                </tr>
              </thead>
              <tbody>
                {current.fxReturns.map((f) => {
                  const label = `FX ${Math.ceil(f.index / 2)}${f.index % 2 === 1 ? 'L' : 'R'}`;
                  return (
                    <tr key={f.index}>
                      <td className="font-mono">{label}</td>
                      <td>
                        <ColorChip color={f.config.color} />
                      </td>
                      <td>{f.config.name || <span className="text-console-500 italic">—</span>}</td>
                      <td className="font-mono text-right">
                        {f.mix.on ? fmtDb(f.mix.fader) : <span className="text-accent-red">MUTE</span>}
                      </td>
                      <td className="font-mono text-[11px]">{bitsToList(f.grp.dca, 8) || '—'}</td>
                      <td className="font-mono text-[11px]">{bitsToList(f.grp.mute, 6) || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Section>
        </div>

        {/* ------- Buses + Matrices side-by-side ----------------------- */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Section title="Mix Buses (1–16)">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-8">#</th>
                  <th className="w-4"></th>
                  <th>Name</th>
                  <th className="text-right w-14">Fader</th>
                  <th className="text-center">EQ</th>
                  <th className="text-center">DYN</th>
                  <th>DCA</th>
                  <th>MG</th>
                </tr>
              </thead>
              <tbody>
                {current.buses.map((b) => (
                  <tr key={b.index}>
                    <td className="font-mono">{String(b.index).padStart(2, '0')}</td>
                    <td>
                      <ColorChip color={b.config.color} />
                    </td>
                    <td>{b.config.name || <span className="text-console-500 italic">—</span>}</td>
                    <td className="font-mono text-right">
                      {b.mix.on ? fmtDb(b.mix.fader) : <span className="text-accent-red">MUTE</span>}
                    </td>
                    <td className="text-center">
                      <OnBadge on={b.eq.on} label={b.eq.on ? 'on' : 'off'} />
                    </td>
                    <td className="text-center">
                      <OnBadge on={b.dyn.on} label={b.dyn.on ? b.dyn.mode : 'off'} />
                    </td>
                    <td className="font-mono text-[11px]">{bitsToList(b.grp.dca, 8) || '—'}</td>
                    <td className="font-mono text-[11px]">{bitsToList(b.grp.mute, 6) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section title="Matrices (1–6) + Mains">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-8">#</th>
                  <th className="w-4"></th>
                  <th>Name</th>
                  <th className="text-right w-14">Fader</th>
                </tr>
              </thead>
              <tbody>
                {current.matrices.map((m) => (
                  <tr key={m.index}>
                    <td className="font-mono">MTX {m.index}</td>
                    <td>
                      <ColorChip color={m.config.color} />
                    </td>
                    <td>{m.config.name || <span className="text-console-500 italic">—</span>}</td>
                    <td className="font-mono text-right">
                      {m.mix.on ? fmtDb(m.mix.fader) : <span className="text-accent-red">MUTE</span>}
                    </td>
                  </tr>
                ))}
                <tr className="border-t-2 border-console-600">
                  <td className="font-mono">MAIN</td>
                  <td>
                    <ColorChip color={current.main.st.config.color} />
                  </td>
                  <td>
                    {current.main.st.config.name || (
                      <span className="text-console-500 italic">L/R</span>
                    )}
                  </td>
                  <td className="font-mono text-right">
                    {current.main.st.mix.on ? (
                      fmtDb(current.main.st.mix.fader)
                    ) : (
                      <span className="text-accent-red">MUTE</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="font-mono">M / C</td>
                  <td>
                    <ColorChip color={current.main.m.config.color} />
                  </td>
                  <td>
                    {current.main.m.config.name || (
                      <span className="text-console-500 italic">Mono / Center</span>
                    )}
                  </td>
                  <td className="font-mono text-right">
                    {current.main.m.mix.on ? (
                      fmtDb(current.main.m.mix.fader)
                    ) : (
                      <span className="text-accent-red">MUTE</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </Section>
        </div>

        {/* ------- DCA + FX rack ---------------------------------------- */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Section title="DCA Strips">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-8">#</th>
                  <th className="w-4"></th>
                  <th>Name</th>
                  <th className="text-right w-14">Fader</th>
                  <th className="text-center w-12">State</th>
                </tr>
              </thead>
              <tbody>
                {current.dcas.map((d) => (
                  <tr key={d.index}>
                    <td className="font-mono">{d.index}</td>
                    <td>
                      <ColorChip color={d.config.color} />
                    </td>
                    <td>{d.config.name || <span className="text-console-500 italic">—</span>}</td>
                    <td className="font-mono text-right">{fmtDb(d.fader)}</td>
                    <td className="text-center">
                      <OnBadge on={d.on} label={d.on ? 'ON' : 'MUTE'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section title="FX Rack">
            <table className="sheet-table">
              <thead>
                <tr>
                  <th className="w-10">Slot</th>
                  <th className="w-16">Algo</th>
                  <th>Routing / Source</th>
                  <th className="text-right w-12">Active params</th>
                </tr>
              </thead>
              <tbody>
                {current.fxRacks.map((r) => (
                  <tr key={r.index}>
                    <td className="font-mono">FX {r.index}</td>
                    <td className="font-mono">
                      <span
                        className={r.type === 'OFF' ? 'text-console-500' : 'text-accent-blue'}
                      >
                        {r.type}
                      </span>
                    </td>
                    <td className="font-mono text-[11px] text-console-300">
                      {r.source || <span className="text-console-500">—</span>}
                    </td>
                    <td className="font-mono text-right">
                      {r.params.filter((p) => p !== 0).length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        </div>

        {/* ------- Output routing -------------------------------------- */}
        <Section title="Outputs (Rear / Aux / P16)">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <OutputColumn
              title="Rear Mains"
              count={16}
              rows={current.outputs.mains.map((o, i) => ({
                label: `OUT ${String(i + 1).padStart(2, '0')}`,
                src: resolveOutputSource(o.src),
                pos: o.pos,
                invert: o.invert,
              }))}
            />
            <OutputColumn
              title="Aux Outs (TRS)"
              count={8}
              rows={current.outputs.aux.map((o, i) => ({
                label: `AUX ${String(i + 1).padStart(2, '0')}`,
                src: resolveOutputSource(o.src),
                pos: o.pos,
                invert: o.invert,
              }))}
            />
            <OutputColumn
              title="P16 Personal Monitors"
              count={16}
              rows={current.outputs.p16.map((o, i) => ({
                label: `P16 ${String(i + 1).padStart(2, '0')}`,
                src: resolveOutputSource(o.src),
                pos: o.pos,
                invert: o.invert,
                iso: o.iso,
              }))}
            />
          </div>
        </Section>

        {/* ------- Footer ------------------------------------------------ */}
        <footer className="text-[10px] text-console-500 border-t border-console-700 pt-2 leading-snug">
          Generated by MixMe — offline scene editor for the Midas M32R. This
          sheet is a snapshot of the active edit buffer; reload the
          corresponding scene slot before printing if you've made unsaved
          changes you don't want included.
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5 break-inside-avoid">
      <h2 className="text-[10px] uppercase tracking-widest text-accent-blue font-semibold border-b border-console-700 pb-0.5">
        {title}
      </h2>
      <div>{children}</div>
    </section>
  );
}

interface OutputRow {
  label: string;
  src: string;
  pos: 'PRE' | 'POST';
  invert: boolean;
  iso?: boolean;
}

function OutputColumn({
  title,
  rows,
  count,
}: {
  title: string;
  rows: OutputRow[];
  count: number;
}) {
  // Default-empty rows make sure the table is the same height regardless of
  // whether the user has tweaked all 16 P16 rows.
  const padded = rows.slice(0, count);
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-widest text-console-300">{title}</div>
      <table className="sheet-table">
        <thead>
          <tr>
            <th className="w-12">Out</th>
            <th>Source</th>
            <th className="text-center w-10">Tap</th>
            <th className="text-center w-6">Ø</th>
            {rows.some((r) => 'iso' in r) && <th className="text-center w-8">ISO</th>}
          </tr>
        </thead>
        <tbody>
          {padded.map((r) => (
            <tr key={r.label}>
              <td className="font-mono">{r.label}</td>
              <td className="font-mono text-[11px]">{r.src}</td>
              <td className="text-center font-mono text-[10px]">{r.pos}</td>
              <td className="text-center">
                {r.invert ? <span className="text-accent-red font-bold">Ø</span> : ''}
              </td>
              {'iso' in r && (
                <td className="text-center">
                  {r.iso ? <span className="text-accent-blue font-bold">●</span> : ''}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
