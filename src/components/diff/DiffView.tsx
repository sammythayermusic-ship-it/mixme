// Diff / Compare view — shows what's different between two scenes.
//
// Real-world workflow: an engineer recalls a scene, tweaks a few things during
// soundcheck, and wants to know "what did I actually change?" before saving
// back. Or wants to see how cue 3 differs from cue 2 to understand the move.
// On the M32R itself there's no answer to either question — you'd have to
// remember. This view answers both.
//
// Side A (the "before") and Side B (the "after") each pick from:
//   - Current edit buffer (the live working scene)
//   - Any populated library slot
// By default we boot into "current edit buffer" vs "the slot it came from"
// so the dirty-bit indicator in the header has a corresponding deep view.
//
// The output is grouped by mixer element with friendly labels, with filter
// chips by element kind and a per-group expand/collapse.

import { useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import type { Scene } from '../../types/scene';
import { diffScenes, type DiffKind, type DiffSummary } from '../../core/diff';

// Special source ID for the live edit buffer — disambiguates from numeric
// slot indexes. Anything 0..99 is a slot index; -1 = edit buffer.
const EDIT_BUFFER = -1;

interface SideSpec {
  source: number; // EDIT_BUFFER or 0..99
  scene: Scene | null;
  label: string;
}

const KIND_LABELS: Record<DiffKind, string> = {
  meta: 'Meta',
  channel: 'Channels',
  auxin: 'Aux In',
  fxrtn: 'FX Rtn',
  bus: 'Buses',
  matrix: 'Matrix',
  main: 'Main',
  dca: 'DCA',
  fx: 'FX Rack',
  outputs: 'Outputs',
  config: 'Setup',
};

/** All kinds in display order. Filter chips are rendered in this order. */
const KIND_ORDER: DiffKind[] = [
  'meta', 'channel', 'auxin', 'fxrtn', 'bus', 'matrix',
  'main', 'dca', 'fx', 'outputs', 'config',
];

export function DiffView() {
  const library = useStore((s) => s.library);
  const current = useStore((s) => s.current);
  const dirty = useStore((s) => s.dirty);

  // ---- side selectors ----
  // Default A = current edit buffer; B = slot the edit buffer was recalled
  // from. This makes "what did I change since save?" the zero-click answer.
  const [aSource, setASource] = useState<number>(EDIT_BUFFER);
  const [bSource, setBSource] = useState<number>(library.currentSlot);

  // Filter state. Empty set = show all kinds.
  const [activeKinds, setActiveKinds] = useState<Set<DiffKind>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  function resolveSide(source: number): SideSpec {
    if (source === EDIT_BUFFER) {
      return {
        source,
        scene: current,
        label: `Edit buffer${dirty ? ' (unsaved)' : ''}`,
      };
    }
    const t = library.slots[source];
    return {
      source,
      scene: t,
      label: t ? `Slot ${String(source).padStart(2, '0')} — ${t.meta.name}` : `Slot ${source} (empty)`,
    };
  }

  const sideA = resolveSide(aSource);
  const sideB = resolveSide(bSource);

  const summary: DiffSummary | null = useMemo(() => {
    if (!sideA.scene || !sideB.scene) return null;
    return diffScenes(sideA.scene, sideB.scene);
  }, [sideA.scene, sideB.scene]);

  function toggleKind(k: DiffKind) {
    setActiveKinds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function toggleGroup(category: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  function expandAll() {
    setCollapsed(new Set());
  }
  function collapseAll() {
    if (!summary) return;
    setCollapsed(new Set(summary.byCategory.map((g) => g.category)));
  }

  function swap() {
    setASource(bSource);
    setBSource(aSource);
  }

  // Build the source dropdown options once: the edit buffer plus every
  // populated slot, sorted by index for predictable ordering.
  const sourceOptions = useMemo(() => {
    const opts: Array<{ value: number; label: string }> = [
      { value: EDIT_BUFFER, label: `Edit buffer${dirty ? ' ●' : ''}` },
    ];
    for (let i = 0; i < library.slots.length; i++) {
      const t = library.slots[i];
      if (!t) continue;
      opts.push({
        value: i,
        label: `${String(i).padStart(2, '0')} — ${t.meta.name || '(unnamed)'}`,
      });
    }
    return opts;
  }, [library.slots, dirty]);

  // Apply kind filter to the visible groups.
  const visibleGroups = summary
    ? activeKinds.size === 0
      ? summary.byCategory
      : summary.byCategory.filter((g) => activeKinds.has(g.kind))
    : [];

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---- Header / picker row ---- */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-400">Compare</div>
          <div className="text-sm text-console-200">
            See exactly what differs between two scenes
          </div>
        </div>
        <div className="text-[11px] text-console-400">
          {summary === null
            ? 'Pick two scenes'
            : summary.identical
            ? 'Scenes are identical (within tolerance)'
            : `${summary.total} difference${summary.total === 1 ? '' : 's'} across ${summary.byCategory.length} group${summary.byCategory.length === 1 ? '' : 's'}`}
        </div>
      </div>

      {/* ---- A vs B selectors ---- */}
      <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-end">
        <SidePicker
          label="A — before"
          source={aSource}
          options={sourceOptions}
          onChange={setASource}
          summary={sideA.label}
          empty={!sideA.scene}
        />
        <button
          onClick={swap}
          className="self-end h-9 px-3 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          title="Swap A and B"
        >
          ⇄ Swap
        </button>
        <SidePicker
          label="B — after"
          source={bSource}
          options={sourceOptions}
          onChange={setBSource}
          summary={sideB.label}
          empty={!sideB.scene}
        />
      </div>

      {/* ---- Filter chips + expand/collapse ---- */}
      {summary && !summary.identical && (
        <div className="flex items-center gap-2 flex-wrap">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mr-1">filter</div>
          {KIND_ORDER.map((k) => {
            const count = summary.byKind[k] ?? 0;
            if (count === 0) return null;
            const active = activeKinds.has(k);
            return (
              <button
                key={k}
                onClick={() => toggleKind(k)}
                className={
                  'px-2 py-0.5 text-[11px] uppercase tracking-wider border rounded ' +
                  (active
                    ? 'bg-accent-blue/20 border-accent-blue text-accent-blue'
                    : 'bg-console-800 border-console-600 text-console-300 hover:bg-console-700')
                }
                title={`${KIND_LABELS[k]}: ${count} change${count === 1 ? '' : 's'}`}
              >
                {KIND_LABELS[k]} <span className="font-mono opacity-70">{count}</span>
              </button>
            );
          })}
          <div className="flex-1" />
          <button
            onClick={expandAll}
            className="px-2 py-0.5 text-[11px] uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 rounded"
          >
            Expand all
          </button>
          <button
            onClick={collapseAll}
            className="px-2 py-0.5 text-[11px] uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 rounded"
          >
            Collapse all
          </button>
        </div>
      )}

      {/* ---- Diff body ---- */}
      {summary === null && (
        <div className="text-center text-console-400 text-sm py-12">
          One side is empty — pick a populated slot or the edit buffer.
        </div>
      )}
      {summary?.identical && (
        <div className="text-center text-console-300 text-sm py-12 border border-dashed border-console-700 rounded">
          ✓ No differences. The two scenes are byte-equivalent (within
          floating-point tolerance).
        </div>
      )}
      {summary && !summary.identical && (
        <div className="space-y-2">
          {visibleGroups.length === 0 && (
            <div className="text-center text-console-400 text-sm py-8">
              No differences match the active filter.
            </div>
          )}
          {visibleGroups.map((group) => {
            const isCollapsed = collapsed.has(group.category);
            return (
              <div
                key={group.category}
                className="border border-console-700 rounded bg-console-900/40"
              >
                <button
                  onClick={() => toggleGroup(group.category)}
                  className="w-full flex items-center justify-between px-3 py-2 hover:bg-console-800/40 text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-console-400 text-xs">{isCollapsed ? '▶' : '▼'}</span>
                    <span className="font-mono text-[10px] uppercase tracking-widest text-console-400">
                      {KIND_LABELS[group.kind]}
                    </span>
                    <span className="text-sm text-console-100">{group.category}</span>
                  </div>
                  <div className="text-[11px] text-console-400">
                    {group.entries.length} change{group.entries.length === 1 ? '' : 's'}
                  </div>
                </button>
                {!isCollapsed && (
                  <div className="border-t border-console-700 overflow-x-auto">
                    <table className="w-full text-[12px]">
                      <thead className="bg-console-900/60 text-console-400">
                        <tr>
                          <th className="text-left font-normal px-3 py-1.5 w-1/3">Field</th>
                          <th className="text-left font-normal px-3 py-1.5 w-1/3">Before (A)</th>
                          <th className="text-left font-normal px-3 py-1.5 w-1/3">After (B)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.entries.map((e, i) => (
                          <tr
                            key={i}
                            className={
                              i % 2 === 0 ? 'bg-console-900/20' : 'bg-transparent'
                            }
                          >
                            <td className="px-3 py-1 text-console-200">{e.field}</td>
                            <td className="px-3 py-1 font-mono text-amber-300/90">{e.before}</td>
                            <td className="px-3 py-1 font-mono text-emerald-300/90">{e.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ---- Legend / help ---- */}
      <div className="text-[11px] text-console-500 pt-4 border-t border-console-800">
        Sends, EQ bands, and FX-rack params are compared with a small floating-point
        tolerance so trivial round-trip noise doesn't surface as a "change". For an
        exhaustive byte-level compare, export both scenes to .scn and diff the files.
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SidePicker — A or B source selector with status line.
// ---------------------------------------------------------------------------

interface SidePickerProps {
  label: string;
  source: number;
  options: Array<{ value: number; label: string }>;
  onChange: (v: number) => void;
  summary: string;
  empty: boolean;
}

function SidePicker({ label, source, options, onChange, summary, empty }: SidePickerProps) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">{label}</div>
      <select
        value={source}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full bg-console-900 border border-console-700 rounded px-2 py-1.5 text-sm font-mono"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <div
        className={
          'text-[11px] mt-1 ' +
          (empty ? 'text-accent-amber' : 'text-console-400')
        }
      >
        {empty ? 'Empty slot — pick a populated source.' : summary}
      </div>
    </div>
  );
}
