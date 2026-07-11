// Groups view — DCA + mute-group membership editor.
//
// On the M32R every channel, aux input, FX return, and bus carries two
// bitfields: `grp.dca` (8 DCA assignments) and `grp.mute` (6 mute group
// assignments). The store already preserves these via the .scn parser /
// writer, but until now there was no UI to edit them.
//
// This view renders a simple checkbox matrix:
//   rows    = mixer elements (channels 1..32, aux 1..8, fx returns 1..8, buses 1..16)
//   columns = group slots (1..8 for DCA mode, 1..6 for mute mode)
// A click on a cell toggles membership; the column header lets the operator
// also rename DCAs / fire each mute group from one place.
//
// The view is single-source-of-truth: it only reads and writes through the
// existing store actions (setDcaAssign + setBusDcaAssign + …), so undo /
// redo / persistence all work for free.

import { useState } from 'react';
import { useStore } from '../../core/store';

type GroupMode = 'dca' | 'mute';

interface RowSpec {
  /** Display label, e.g. "Ch 03" or "Bus 12". */
  label: string;
  /** Configured scribble-strip name, may be empty. */
  name: string;
  /** Bitfield string read from the scene (`grp.dca` or `grp.mute`). */
  field: string;
  /** Toggle membership: `(slotIdx 1..N, on) => void`. */
  setAssign: (slot: number, on: boolean) => void;
  /** A subtle color tag to differentiate row groups in the table. */
  category: 'channel' | 'aux' | 'fxrtn' | 'bus';
}

/** Read one bit from a "0011001…" bitfield (idx 0 = leftmost). */
function bitOn(field: string, idx: number): boolean {
  return field.charAt(idx) === '1';
}

const CATEGORY_BADGE: Record<RowSpec['category'], string> = {
  channel: 'bg-console-700 text-console-200',
  aux: 'bg-blue-900/60 text-blue-200',
  fxrtn: 'bg-purple-900/60 text-purple-200',
  bus: 'bg-amber-900/60 text-amber-200',
};

export function GroupsView() {
  const channels = useStore((s) => s.current.channels);
  const auxIns = useStore((s) => s.current.auxIns);
  const fxReturns = useStore((s) => s.current.fxReturns);
  const buses = useStore((s) => s.current.buses);
  const dcas = useStore((s) => s.current.dcas);

  const setDcaAssign = useStore((s) => s.setDcaAssign);
  const setMuteAssign = useStore((s) => s.setMuteAssign);
  const setAuxDcaAssign = useStore((s) => s.setAuxDcaAssign);
  const setAuxMuteAssign = useStore((s) => s.setAuxMuteAssign);
  const setFxRtnDcaAssign = useStore((s) => s.setFxRtnDcaAssign);
  const setFxRtnMuteAssign = useStore((s) => s.setFxRtnMuteAssign);
  const setBusDcaAssign = useStore((s) => s.setBusDcaAssign);
  const setBusMuteAssign = useStore((s) => s.setBusMuteAssign);
  const setDcaName = useStore((s) => s.setDcaName);

  const muteGroups = useStore((s) => s.current.config.mute);
  const setMuteGroup = useStore((s) => s.setMuteGroup);

  const [mode, setMode] = useState<GroupMode>('dca');

  // Build the row specs. Picking which assigner to call is an O(1) lookup —
  // the indirection lets the table renderer stay generic.
  const rows: RowSpec[] = [];
  for (const c of channels) {
    rows.push({
      label: `Ch ${String(c.index).padStart(2, '0')}`,
      name: c.config.name,
      field: mode === 'dca' ? c.grp.dca : c.grp.mute,
      setAssign: (slot, on) =>
        mode === 'dca' ? setDcaAssign(c.index, slot, on) : setMuteAssign(c.index, slot, on),
      category: 'channel',
    });
  }
  for (const a of auxIns) {
    rows.push({
      label: `Aux ${a.index}`,
      name: a.config.name,
      field: mode === 'dca' ? a.grp.dca : a.grp.mute,
      setAssign: (slot, on) =>
        mode === 'dca' ? setAuxDcaAssign(a.index, slot, on) : setAuxMuteAssign(a.index, slot, on),
      category: 'aux',
    });
  }
  for (const f of fxReturns) {
    rows.push({
      label: `FX ${Math.ceil(f.index / 2)}${f.index % 2 === 1 ? 'L' : 'R'}`,
      name: f.config.name,
      field: mode === 'dca' ? f.grp.dca : f.grp.mute,
      setAssign: (slot, on) =>
        mode === 'dca' ? setFxRtnDcaAssign(f.index, slot, on) : setFxRtnMuteAssign(f.index, slot, on),
      category: 'fxrtn',
    });
  }
  for (const b of buses) {
    rows.push({
      label: `Bus ${String(b.index).padStart(2, '0')}`,
      name: b.config.name,
      field: mode === 'dca' ? b.grp.dca : b.grp.mute,
      setAssign: (slot, on) =>
        mode === 'dca' ? setBusDcaAssign(b.index, slot, on) : setBusMuteAssign(b.index, slot, on),
      category: 'bus',
    });
  }

  const slotCount = mode === 'dca' ? 8 : 6;

  // Membership counts per column — useful for showing "DCA 3: 4 members" at
  // a glance so the user can verify the assignment.
  const counts = new Array<number>(slotCount).fill(0);
  for (const r of rows) {
    for (let i = 0; i < slotCount; i++) {
      if (bitOn(r.field, i)) counts[i] += 1;
    }
  }

  /** Reset the entire current column (DCA or mute group) — handy after a mistake. */
  function clearGroup(slot: number) {
    if (
      !window.confirm(
        `Clear all ${mode === 'dca' ? 'DCA' : 'mute group'} ${slot} assignments?`
      )
    ) {
      return;
    }
    for (const r of rows) {
      if (bitOn(r.field, slot - 1)) r.setAssign(slot, false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* Mode toggle ----------------------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-widest text-console-400 mr-2">
            Membership
          </span>
          <button
            onClick={() => setMode('dca')}
            className={
              'px-3 py-1.5 text-xs uppercase tracking-widest border rounded ' +
              (mode === 'dca'
                ? 'bg-accent-blue text-white border-accent-blue'
                : 'bg-console-700 text-console-200 border-console-600 hover:bg-console-600')
            }
          >
            DCA Groups
          </button>
          <button
            onClick={() => setMode('mute')}
            className={
              'px-3 py-1.5 text-xs uppercase tracking-widest border rounded ' +
              (mode === 'mute'
                ? 'bg-accent-blue text-white border-accent-blue'
                : 'bg-console-700 text-console-200 border-console-600 hover:bg-console-600')
            }
          >
            Mute Groups
          </button>
        </div>
        <div className="text-[10px] text-console-500">
          {mode === 'dca'
            ? 'Click a cell to add or remove a member of the DCA group. Header rename updates the DCA scribble strip.'
            : 'Click a cell to add or remove a member of the mute group. Header toggle activates / deactivates the entire group.'}
        </div>
      </div>

      {/* Membership matrix ----------------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-console-800 sticky top-0">
              <tr>
                <th className="px-2 py-2 text-left w-24 text-console-400 uppercase tracking-widest text-[10px]">
                  Source
                </th>
                <th className="px-2 py-2 text-left text-console-400 uppercase tracking-widest text-[10px]">
                  Name
                </th>
                {Array.from({ length: slotCount }, (_, i) => i + 1).map((slot) => (
                  <th
                    key={slot}
                    className="px-1 py-1 text-center text-[10px] uppercase tracking-widest text-console-300 border-l border-console-700"
                    style={{ minWidth: 96 }}
                  >
                    {mode === 'dca' ? (
                      <div className="flex flex-col items-center gap-1 px-1">
                        <span className="text-accent-blue font-bold">DCA {slot}</span>
                        <input
                          type="text"
                          value={dcas[slot - 1]?.config.name ?? ''}
                          onChange={(e) => setDcaName(slot, e.target.value.slice(0, 12))}
                          placeholder="(name)"
                          className="w-full bg-console-900 text-console-100 text-[10px] px-1 py-0.5 border border-console-700 rounded text-center font-mono normal-case tracking-normal"
                        />
                        <div className="text-[9px] text-console-500">{counts[slot - 1]} members</div>
                        <button
                          onClick={() => clearGroup(slot)}
                          disabled={counts[slot - 1] === 0}
                          className="text-[9px] text-console-400 hover:text-accent-amber disabled:opacity-30 disabled:cursor-not-allowed"
                          title="Clear all assignments for this DCA"
                        >
                          clear
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-1 px-1">
                        <span
                          className={
                            (muteGroups[slot - 1] ? 'text-accent-amber' : 'text-console-300') +
                            ' font-bold'
                          }
                        >
                          MG {slot}
                        </span>
                        <button
                          onClick={() => setMuteGroup(slot - 1, !muteGroups[slot - 1])}
                          className={
                            'px-2 py-0.5 text-[10px] uppercase tracking-wider rounded border ' +
                            (muteGroups[slot - 1]
                              ? 'bg-accent-amber/30 border-accent-amber text-accent-amber'
                              : 'bg-console-700 border-console-600 text-console-300 hover:bg-console-600')
                          }
                        >
                          {muteGroups[slot - 1] ? 'ACTIVE' : 'off'}
                        </button>
                        <div className="text-[9px] text-console-500">{counts[slot - 1]} members</div>
                        <button
                          onClick={() => clearGroup(slot)}
                          disabled={counts[slot - 1] === 0}
                          className="text-[9px] text-console-400 hover:text-accent-amber disabled:opacity-30 disabled:cursor-not-allowed"
                          title="Clear all assignments for this mute group"
                        >
                          clear
                        </button>
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ridx) => {
                // Detect a category boundary so we can draw a thin divider —
                // the eye relaxes when channels stop and aux inputs begin.
                const prevCat = ridx > 0 ? rows[ridx - 1].category : null;
                const boundary = prevCat !== null && prevCat !== r.category;
                return (
                  <tr
                    key={`${r.category}-${r.label}`}
                    className={
                      'border-t border-console-800 hover:bg-console-800/40 ' +
                      (boundary ? 'border-t-2 border-t-console-600' : '')
                    }
                  >
                    <td className="px-2 py-1 align-middle">
                      <span
                        className={
                          'inline-block px-1.5 py-0.5 rounded text-[10px] font-mono ' +
                          CATEGORY_BADGE[r.category]
                        }
                      >
                        {r.label}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-console-200 truncate max-w-[180px]">
                      {r.name || <span className="text-console-500 italic">unnamed</span>}
                    </td>
                    {Array.from({ length: slotCount }, (_, i) => i + 1).map((slot) => {
                      const on = bitOn(r.field, slot - 1);
                      return (
                        <td
                          key={slot}
                          className="text-center border-l border-console-800 p-0"
                        >
                          <button
                            onClick={() => r.setAssign(slot, !on)}
                            className={
                              'w-full h-full py-1.5 transition ' +
                              (on
                                ? mode === 'dca'
                                  ? 'bg-accent-blue/80 hover:bg-accent-blue text-white'
                                  : 'bg-accent-amber/80 hover:bg-accent-amber text-console-950'
                                : 'hover:bg-console-700 text-console-500')
                            }
                            title={`${r.label}${r.name ? ` — ${r.name}` : ''} ${on ? 'in' : 'out of'} ${
                              mode === 'dca' ? `DCA ${slot}` : `MG ${slot}`
                            }`}
                          >
                            {on ? '●' : '○'}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Hint footer ----------------------------------------------------- */}
      <div className="text-[10px] text-console-500 leading-relaxed">
        Channels, aux inputs, FX returns, and buses can each belong to multiple
        DCA and mute groups. Assignments are stored per-scene, so they recall
        with their scene. Mute group activation is a global console state
        rather than a per-channel toggle — the header switch above mirrors the
        physical M32R MGRP buttons.
      </div>
    </div>
  );
}
