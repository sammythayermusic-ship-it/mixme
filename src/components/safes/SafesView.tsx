// Safes view — recall-filter editor.
//
// On the M32R hardware, "channel safes" and "global safes" let an engineer
// nail down portions of the live mix so a scene recall can't stomp them.
// Classic example: the wireless lead-vocal mic. The A2 just rode the gain
// up 6 dB because the singer stepped back, and the next cue must NOT
// rewrite that gain. MixMe stores those flags in a top-level RecallFilter
// alongside the cue list and snippet library — completely separate from
// the .scn scene model — and consults them at recallSlot time.
//
// This view edits the filter directly. Two surfaces:
//
//   1. Per-element matrix (rows = elements, columns = subblocks)
//      ─ "whole" (master), config, preamp, gate, dyn, eq, insert,
//        sends, fader, mute, mix
//      ─ subblock cells go grey when whole-safe is on (it dominates)
//      ─ subblock cells go disabled-grey when the element doesn't have
//        that subblock (e.g., DCAs don't have EQ)
//
//   2. Globals strip — DCA assignments / Mute group assignments / Routing
//      / Setup / FX algorithms.
//
// Plus a master enable switch (so the operator can flip the entire filter
// off without losing the configuration), a clear-all button, and a status
// readout showing what the filter currently does.
//
// All edits route through the existing toggleSafe / toggleGlobalSafe /
// setSafesEnabled / clearSafes actions, so persistence and project-bundle
// round-trips work for free.

import { useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import { countGlobalSafes, countSafedElements } from '../../core/recallFilter';
import type {
  SafeElementKind,
  SafeFlags,
  SafeGlobals,
} from '../../types/scene';
import { safeKey } from '../../types/scene';

// ---------------------------------------------------------------------------
// Column metadata. The column set is the union of every block we know how
// to safe; some elements legitimately don't have a given block (DCAs have
// no EQ, FX racks only support `whole`), so the matrix grays those cells.
// ---------------------------------------------------------------------------

interface ColumnSpec {
  /** Field name on SafeFlags. */
  flag: keyof SafeFlags;
  /** Short header label. */
  label: string;
  /** Hover tip. */
  desc: string;
}

const COLUMNS: ColumnSpec[] = [
  { flag: 'whole',  label: 'All',    desc: 'Whole element — every block preserved on recall.' },
  { flag: 'config', label: 'Cfg',    desc: 'Scribble strip (name, color, icon) + input source.' },
  { flag: 'preamp', label: 'Pre',    desc: 'Preamp / head amp (trim, polarity, HPF).' },
  { flag: 'gate',   label: 'Gate',   desc: 'Gate / expander block.' },
  { flag: 'dyn',    label: 'Dyn',    desc: 'Compressor / dynamics block.' },
  { flag: 'eq',     label: 'EQ',     desc: '4-band parametric EQ block.' },
  { flag: 'insert', label: 'Ins',    desc: 'Insert routing.' },
  { flag: 'sends',  label: 'Sends',  desc: 'Mix sends (to buses / matrices).' },
  { flag: 'fader',  label: 'Fader',  desc: 'Fader value only.' },
  { flag: 'mute',   label: 'Mute',   desc: 'Mute / channel-on state only.' },
  { flag: 'mix',    label: 'Mix',    desc: 'Pan, mono, sub-mix levels.' },
];

// Per-element-kind: which block flags actually apply. The matrix grays
// out cells that aren't applicable so the user doesn't think a click did
// nothing on, e.g., a DCA's EQ.
const APPLICABLE: Record<SafeElementKind, Set<keyof SafeFlags>> = {
  channel:  new Set(['whole', 'config', 'preamp', 'gate', 'dyn', 'eq', 'insert', 'sends', 'fader', 'mute', 'mix']),
  auxin:    new Set(['whole', 'config', 'preamp', 'eq', 'insert', 'sends', 'fader', 'mute', 'mix']),
  fxrtn:    new Set(['whole', 'config', 'eq', 'sends', 'fader', 'mute', 'mix']),
  bus:      new Set(['whole', 'config', 'dyn', 'eq', 'insert', 'sends', 'fader', 'mute', 'mix']),
  matrix:   new Set(['whole', 'config', 'dyn', 'eq', 'insert', 'fader', 'mute', 'mix']),
  main_st:  new Set(['whole', 'config', 'dyn', 'eq', 'insert', 'sends', 'fader', 'mute', 'mix']),
  main_m:   new Set(['whole', 'config', 'dyn', 'eq', 'insert', 'sends', 'fader', 'mute']),
  dca:      new Set(['whole', 'config', 'fader', 'mute']),
  fx:       new Set(['whole']),
};

// ---------------------------------------------------------------------------
// Globals strip metadata.
// ---------------------------------------------------------------------------

interface GlobalSpec {
  flag: keyof SafeGlobals;
  label: string;
  desc: string;
}

const GLOBALS: GlobalSpec[] = [
  {
    flag: 'dcaAssignments',
    label: 'DCA assignments',
    desc: 'Which channels belong to which DCAs — preserved across recalls.',
  },
  {
    flag: 'muteGroupAssignments',
    label: 'Mute group assignments',
    desc: 'Which channels belong to which mute groups — preserved across recalls.',
  },
  {
    flag: 'routing',
    label: 'Routing / sources',
    desc: 'Channel input sources and output card routing.',
  },
  {
    flag: 'config',
    label: 'Setup / Config',
    desc: 'Sample rate, talkback, monitor, link config — the Setup tab.',
  },
  {
    flag: 'fxAlgorithms',
    label: 'FX rack algorithms',
    desc: 'FX slot type assignments (HALL, DLY, etc.) — params still recall.',
  },
];

// ---------------------------------------------------------------------------
// Row builder — flatten every element kind into a single ordered list.
// ---------------------------------------------------------------------------

interface RowSpec {
  kind: SafeElementKind;
  index: number;
  label: string;
  name: string;
  /** A subtle color tag to differentiate row groups in the table. */
  category: 'channel' | 'aux' | 'fxrtn' | 'bus' | 'mtx' | 'main' | 'dca' | 'fx';
}

const CATEGORY_BADGE: Record<RowSpec['category'], string> = {
  channel: 'bg-console-700 text-console-200',
  aux:     'bg-blue-900/60 text-blue-200',
  fxrtn:   'bg-purple-900/60 text-purple-200',
  bus:     'bg-amber-900/60 text-amber-200',
  mtx:     'bg-amber-700/60 text-amber-100',
  main:    'bg-emerald-900/60 text-emerald-200',
  dca:     'bg-fuchsia-900/60 text-fuchsia-200',
  fx:      'bg-cyan-900/60 text-cyan-200',
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type CategoryKey = RowSpec['category'];

const CATEGORY_FILTERS: Array<{ key: CategoryKey; label: string }> = [
  { key: 'channel', label: 'Channels' },
  { key: 'aux',     label: 'Aux' },
  { key: 'fxrtn',   label: 'FX Rtn' },
  { key: 'bus',     label: 'Buses' },
  { key: 'mtx',     label: 'Matrix' },
  { key: 'main',    label: 'Main' },
  { key: 'dca',     label: 'DCA' },
  { key: 'fx',      label: 'FX' },
];

export function SafesView() {
  const channels = useStore((s) => s.current.channels);
  const auxIns = useStore((s) => s.current.auxIns);
  const fxReturns = useStore((s) => s.current.fxReturns);
  const buses = useStore((s) => s.current.buses);
  const matrices = useStore((s) => s.current.matrices);
  const dcas = useStore((s) => s.current.dcas);
  const fxRacks = useStore((s) => s.current.fxRacks);
  const main = useStore((s) => s.current.main);

  const filter = useStore((s) => s.recallFilter);
  const toggleSafe = useStore((s) => s.toggleSafe);
  const setSafeFlags = useStore((s) => s.setSafeFlags);
  const toggleGlobalSafe = useStore((s) => s.toggleGlobalSafe);
  const setSafesEnabled = useStore((s) => s.setSafesEnabled);
  const clearSafes = useStore((s) => s.clearSafes);

  const [activeCats, setActiveCats] = useState<Set<CategoryKey>>(
    new Set(['channel', 'aux', 'fxrtn', 'bus', 'mtx', 'main', 'dca', 'fx'])
  );

  // Build the row list once per render — cheap and keeps render math tidy.
  const rows: RowSpec[] = useMemo(() => {
    const out: RowSpec[] = [];
    for (const c of channels) {
      out.push({ kind: 'channel', index: c.index, label: `Ch ${String(c.index).padStart(2, '0')}`, name: c.config.name, category: 'channel' });
    }
    for (const a of auxIns) {
      out.push({ kind: 'auxin', index: a.index, label: `Aux ${a.index}`, name: a.config.name, category: 'aux' });
    }
    for (const f of fxReturns) {
      const lr = f.index % 2 === 1 ? 'L' : 'R';
      out.push({ kind: 'fxrtn', index: f.index, label: `FX ${Math.ceil(f.index / 2)}${lr}`, name: f.config.name, category: 'fxrtn' });
    }
    for (const b of buses) {
      out.push({ kind: 'bus', index: b.index, label: `Bus ${String(b.index).padStart(2, '0')}`, name: b.config.name, category: 'bus' });
    }
    for (const m of matrices) {
      out.push({ kind: 'matrix', index: m.index, label: `Mtx ${m.index}`, name: m.config.name, category: 'mtx' });
    }
    out.push({ kind: 'main_st', index: 1, label: 'Main LR', name: main.st.config.name, category: 'main' });
    out.push({ kind: 'main_m',  index: 1, label: 'Main M',  name: main.m.config.name,  category: 'main' });
    for (const d of dcas) {
      out.push({ kind: 'dca', index: d.index, label: `DCA ${d.index}`, name: d.config.name, category: 'dca' });
    }
    for (const r of fxRacks) {
      out.push({ kind: 'fx', index: r.index, label: `FX ${r.index}`, name: r.type, category: 'fx' });
    }
    return out;
  }, [channels, auxIns, fxReturns, buses, matrices, main.st, main.m, dcas, fxRacks]);

  const visibleRows = rows.filter((r) => activeCats.has(r.category));

  const safedCount = countSafedElements(filter);
  const globalCount = countGlobalSafes(filter);

  function flagsFor(kind: SafeElementKind, index: number): SafeFlags {
    return filter.elements[safeKey(kind, index)] ?? {};
  }

  function isOn(kind: SafeElementKind, index: number, flag: keyof SafeFlags): boolean {
    return !!flagsFor(kind, index)[flag];
  }

  function toggleCategoryWhole(cat: CategoryKey, on: boolean) {
    // Bulk: set or clear the `whole` flag for every row in a category.
    for (const r of rows) {
      if (r.category !== cat) continue;
      if (on) {
        setSafeFlags(r.kind, r.index, { whole: true });
      } else {
        setSafeFlags(r.kind, r.index, {});
      }
    }
  }

  return (
    <div className="flex-1 overflow-auto px-4 py-3 space-y-4 text-sm">
      {/* ---- Header bar ---- */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-console-100">Safes</h1>
          <span className="text-xs text-console-400">
            Recall filter — protect blocks from being overwritten on scene recall.
          </span>
        </div>
        <div className="flex-1" />
        <label className="flex items-center gap-2 text-xs text-console-300">
          <input
            type="checkbox"
            checked={filter.enabled}
            onChange={(e) => setSafesEnabled(e.target.checked)}
            className="accent-amber-500"
          />
          <span className={filter.enabled ? 'text-amber-300' : 'text-console-500'}>
            {filter.enabled ? 'Filter active' : 'Filter bypassed'}
          </span>
        </label>
        <button
          type="button"
          onClick={() => clearSafes()}
          disabled={safedCount === 0 && globalCount === 0}
          className="px-2 py-1 text-xs rounded border border-console-600 text-console-300 hover:bg-console-700 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Clear all
        </button>
      </div>

      {/* ---- Status readout ---- */}
      <div className="flex flex-wrap gap-2 text-xs text-console-400">
        <Pill label="Elements safed" value={`${safedCount}`} tone={safedCount ? 'amber' : 'mute'} />
        <Pill label="Globals" value={`${globalCount}`} tone={globalCount ? 'amber' : 'mute'} />
        <Pill
          label="Effective"
          value={filter.enabled ? (safedCount + globalCount > 0 ? 'YES' : 'no-op') : 'BYPASSED'}
          tone={filter.enabled ? (safedCount + globalCount > 0 ? 'amber' : 'mute') : 'red'}
        />
      </div>

      {/* ---- Globals strip ---- */}
      <section className="rounded-md border border-console-700 bg-console-800/40 p-3 space-y-2">
        <h2 className="text-xs uppercase tracking-wide text-console-400">Global safes</h2>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
          {GLOBALS.map((g) => {
            const on = !!filter.globals[g.flag];
            return (
              <button
                key={g.flag}
                type="button"
                onClick={() => toggleGlobalSafe(g.flag)}
                title={g.desc}
                className={
                  'text-left px-2 py-1.5 rounded border text-xs transition-colors ' +
                  (on
                    ? 'border-amber-500 bg-amber-700/30 text-amber-100'
                    : 'border-console-600 bg-console-900/40 text-console-300 hover:bg-console-700/40')
                }
              >
                <div className="flex items-center gap-2">
                  <span
                    className={
                      'inline-block w-2 h-2 rounded-full ' +
                      (on ? 'bg-amber-400' : 'bg-console-600')
                    }
                  />
                  <span className="font-medium">{g.label}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-console-500 leading-snug">
                  {g.desc}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* ---- Per-element matrix ---- */}
      <section className="rounded-md border border-console-700 bg-console-800/40 overflow-hidden">
        {/* category filter chips */}
        <div className="flex flex-wrap gap-1 px-3 py-2 border-b border-console-700">
          <span className="text-[10px] uppercase text-console-500 mr-1 self-center">Show:</span>
          {CATEGORY_FILTERS.map((c) => {
            const active = activeCats.has(c.key);
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  const next = new Set(activeCats);
                  if (active) next.delete(c.key);
                  else next.add(c.key);
                  setActiveCats(next);
                }}
                className={
                  'px-2 py-0.5 text-[11px] rounded border ' +
                  (active
                    ? 'border-amber-500 bg-amber-700/20 text-amber-100'
                    : 'border-console-600 text-console-400 hover:bg-console-700/40')
                }
              >
                {c.label}
              </button>
            );
          })}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => {
              for (const cat of activeCats) toggleCategoryWhole(cat, true);
            }}
            className="px-2 py-0.5 text-[11px] rounded border border-console-600 text-console-300 hover:bg-console-700/40"
          >
            Safe all visible (Whole)
          </button>
          <button
            type="button"
            onClick={() => {
              for (const cat of activeCats) toggleCategoryWhole(cat, false);
            }}
            className="px-2 py-0.5 text-[11px] rounded border border-console-600 text-console-300 hover:bg-console-700/40"
          >
            Clear visible
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-console-900/60 text-console-400 sticky top-0">
              <tr>
                <th className="text-left px-2 py-1.5 sticky left-0 bg-console-900/80 z-10">Element</th>
                <th className="text-left px-2 py-1.5 sticky left-12 bg-console-900/80 z-10">Name</th>
                {COLUMNS.map((c) => (
                  <th
                    key={c.flag}
                    title={c.desc}
                    className="px-1 py-1.5 text-center font-medium text-[10px] uppercase tracking-wide"
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((r) => {
                const flags = flagsFor(r.kind, r.index);
                const wholeOn = !!flags.whole;
                const rowHasAny = !!(
                  flags.whole || flags.preamp || flags.gate || flags.dyn ||
                  flags.eq || flags.insert || flags.sends || flags.fader ||
                  flags.mute || flags.mix || flags.config
                );
                return (
                  <tr
                    key={`${r.kind}:${r.index}`}
                    className={
                      'border-t border-console-700/50 ' +
                      (rowHasAny ? 'bg-amber-950/20' : 'hover:bg-console-700/20')
                    }
                  >
                    <td className="px-2 py-1 sticky left-0 bg-console-800/80 z-10">
                      <span
                        className={
                          'inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ' +
                          CATEGORY_BADGE[r.category]
                        }
                      >
                        {r.label}
                      </span>
                    </td>
                    <td className="px-2 py-1 sticky left-12 bg-console-800/80 z-10 text-console-300 truncate max-w-[8rem]">
                      {r.name || <span className="text-console-600">—</span>}
                    </td>
                    {COLUMNS.map((c) => {
                      const applies = APPLICABLE[r.kind].has(c.flag);
                      const on = isOn(r.kind, r.index, c.flag);
                      // When `whole` is on, the per-block cells become a
                      // muted echo: visually clear that they're dominated.
                      const dominatedByWhole = wholeOn && c.flag !== 'whole';
                      const cellClass = !applies
                        ? 'bg-console-900/30 text-console-700'
                        : dominatedByWhole
                          ? 'bg-amber-900/20 text-amber-700/50 cursor-not-allowed'
                          : on
                            ? 'bg-amber-500 text-console-900 hover:bg-amber-400'
                            : 'bg-console-900/40 text-console-500 hover:bg-console-700/60';
                      return (
                        <td key={c.flag} className="px-1 py-0.5 text-center">
                          <button
                            type="button"
                            disabled={!applies || dominatedByWhole}
                            onClick={() => toggleSafe(r.kind, r.index, c.flag)}
                            className={'w-7 h-5 rounded text-[10px] font-bold transition-colors ' + cellClass}
                            title={
                              !applies
                                ? `${r.label} has no ${c.label.toLowerCase()} block`
                                : dominatedByWhole
                                  ? 'Dominated by whole-element safe'
                                  : on
                                    ? 'Safe — click to clear'
                                    : 'Not safe — click to set'
                            }
                          >
                            {applies ? (on ? '✓' : '·') : ''}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS.length + 2} className="text-center text-console-500 py-6">
                    No elements visible — toggle a category filter above.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---- Footer help ---- */}
      <div className="text-[11px] text-console-500 leading-relaxed">
        Safes are operator-side and travel with the project bundle, not with
        individual scene files. <kbd className="px-1 rounded bg-console-700 text-console-200">Whole</kbd>{' '}
        wins over per-block flags. Recalling a slot with active safes leaves
        the buffer marked dirty so the asymmetry is visible at a glance.
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tiny pill — used for status readouts in the header.
// ---------------------------------------------------------------------------

function Pill({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'amber' | 'red' | 'mute';
}) {
  const toneClass =
    tone === 'amber'
      ? 'bg-amber-700/30 text-amber-200 border-amber-500/40'
      : tone === 'red'
        ? 'bg-red-900/30 text-red-200 border-red-500/40'
        : 'bg-console-800 text-console-400 border-console-600';
  return (
    <span className={'inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] ' + toneClass}>
      <span className="opacity-70 text-[10px] uppercase">{label}</span>
      <span className="font-mono">{value}</span>
    </span>
  );
}
