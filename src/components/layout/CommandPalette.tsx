// Global command palette — Cmd/Ctrl+K from anywhere.
//
// Behaviors:
//   - Fuzzy-search across tabs, channels, aux ins, FX returns, buses,
//     matrices, main bus, DCAs, FX racks, scene slots, and cues.
//   - Picking a tab navigates to it. Picking an element navigates to the
//     channels view, sets the inspector selection, and switches the bottom
//     fader bank to the right page so the chosen strip is visible. Picking a
//     scene recalls it. Picking a cue arms it (or fires it on Shift+Enter).
//   - Keyboard nav: ↑ / ↓ to move, Enter to commit, Esc to dismiss. Tab is
//     reserved (the palette doesn't trap it — preserves the user's screen-
//     reader / DOM expectations).
//
// The palette is intentionally a "pull" component — open/close state and the
// keybinding live in AppShell, the palette only renders when `open === true`.
// That keeps the rest of the app oblivious to its existence.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, type Bank, type SelectedRef, type ViewTab } from '../../core/store';
import { buildHighlight, scoreMatch, type HighlightSegment } from '../../core/paletteMatch';
import { colorHex } from '../common/colors';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** A single palette result. The `act` callback owns navigation + selection. */
interface PaletteItem {
  /** Stable id for React keys; also used to remember the selection. */
  id: string;
  /** Group label shown as a section heading and a subtle pill. */
  group:
    | 'Tabs'
    | 'Channels'
    | 'Aux In'
    | 'FX Returns'
    | 'Buses'
    | 'Matrices'
    | 'Main / DCA'
    | 'FX Racks'
    | 'Scenes'
    | 'Cues';
  /** Primary text that the matcher scores against. */
  title: string;
  /** Optional secondary line — not searchable, just shown in the row. */
  subtitle?: string;
  /** Optional searchable hint text — joined with the title for the matcher. */
  hint?: string;
  /** Optional 8-px color swatch (for channels with a scribble color). */
  swatch?: string;
  /** Keyboard hint pill rendered on the right edge (e.g., "ch 05"). */
  rightLabel?: string;
  /** Base priority used as a tiebreaker when two items have the same score. */
  basePriority: number;
  /**
   * Commit the action. `mode` lets the row distinguish Enter from Shift+Enter
   * — currently only used by cues (Enter arms, Shift fires). Most items
   * ignore the flag and just navigate.
   */
  act: (mode: { shift: boolean }) => void;
}

interface ScoredItem {
  item: PaletteItem;
  score: number;
  matchIndices: number[];
}

export function CommandPalette({ open, onClose }: Props) {
  const setView = useStore((s) => s.setView);
  const setBank = useStore((s) => s.setBank);
  const selectRef = useStore((s) => s.selectRef);
  const recallSlot = useStore((s) => s.recallSlot);
  const setCuePointer = useStore((s) => s.setCuePointer);
  const fireCue = useStore((s) => s.fireCue);

  const current = useStore((s) => s.current);
  const cueList = useStore((s) => s.cueList);
  const library = useStore((s) => s.library);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Reset query / selection every time the palette opens. Operators expect a
  // fresh search each invocation; nothing more annoying than reopening the
  // palette and finding yesterday's stale query already typed in.
  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      // Defer focus so the input is mounted before we grab focus.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // Build the master item list once per scene change. The channel/bus/cue
  // counts are bounded (32 + 8 + 8 + 16 + 6 + 2 + 8 + 8 + 100 + N cues), so
  // a single map+flatten is well under any perf threshold.
  const allItems = useMemo<PaletteItem[]>(() => {
    return buildItems({
      current,
      cueList,
      library,
      setView,
      setBank,
      selectRef,
      recallSlot,
      setCuePointer,
      fireCue,
      onClose,
    });
  }, [current, cueList, library, setView, setBank, selectRef, recallSlot, setCuePointer, fireCue, onClose]);

  // Score, filter, sort. Cap at 60 visible rows — a rendered 100-slot scene
  // library plus 32 channels would otherwise scroll forever.
  const scored = useMemo<ScoredItem[]>(() => {
    const q = query.trim();
    const out: ScoredItem[] = [];
    for (const item of allItems) {
      const haystack = item.hint ? `${item.title} ${item.hint}` : item.title;
      const m = scoreMatch(haystack, q);
      if (m.score < 0) continue;
      // The match indices were computed against (title + " " + hint). For the
      // UI highlight we only render `title`, so clip indices to the title
      // length — anything past it is in the hint and gets dropped.
      const titleLen = item.title.length;
      const clipped = q ? m.matchIndices.filter((i) => i < titleLen) : [];
      out.push({ item, score: m.score, matchIndices: clipped });
    }
    out.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Tiebreak on basePriority (lower wins — tabs first, then elements,
      // then cues, then scene slots).
      return a.item.basePriority - b.item.basePriority;
    });
    return out.slice(0, 60);
  }, [allItems, query]);

  // Keep the active index in range whenever results change.
  useEffect(() => {
    if (activeIdx >= scored.length) setActiveIdx(0);
  }, [scored.length, activeIdx]);

  // Scroll the active row into view on arrow nav.
  useEffect(() => {
    if (!listRef.current) return;
    const el = listRef.current.querySelector<HTMLDivElement>(`[data-idx="${activeIdx}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!open) return null;

  function commit(idx: number, shift: boolean) {
    const target = scored[idx];
    if (!target) return;
    target.item.act({ shift });
    onClose();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault();
      setActiveIdx((i) => Math.min(scored.length - 1, i + 1));
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(scored.length - 1, i + 8));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 8));
    } else if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      setActiveIdx(0);
    } else if (e.key === 'End' && e.ctrlKey) {
      e.preventDefault();
      setActiveIdx(scored.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit(activeIdx, e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  // Group results visually by their group label, but keep the active index
  // running across the whole flat list so arrow keys feel natural.
  const grouped: Array<{ group: PaletteItem['group']; entries: ScoredItem[] }> = [];
  for (const s of scored) {
    const last = grouped[grouped.length - 1];
    if (last && last.group === s.item.group) last.entries.push(s);
    else grouped.push({ group: s.item.group, entries: [s] });
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 flex items-start justify-center pt-[10vh] px-4"
      onMouseDown={onClose}
    >
      <div
        className="w-full max-w-xl bg-console-900 border border-console-700 rounded-lg shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 border-b border-console-700 px-3 py-2">
          <span className="text-console-500 text-xs uppercase tracking-widest">⌘K</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="Jump to a tab, channel, bus, cue, scene…"
            className="flex-1 bg-transparent border-none outline-none text-console-100 text-sm placeholder:text-console-500"
          />
          <span className="text-[10px] text-console-500">{scored.length}/{allItems.length}</span>
        </div>

        <div ref={listRef} className="max-h-[60vh] overflow-y-auto">
          {scored.length === 0 ? (
            <div className="px-4 py-6 text-center text-console-500 text-sm">No matches.</div>
          ) : (
            (() => {
              let runningIdx = 0;
              return grouped.map((g) => (
                <div key={g.group}>
                  <div className="px-3 pt-2 pb-1 text-[10px] uppercase tracking-widest text-console-500">
                    {g.group}
                  </div>
                  {g.entries.map((entry) => {
                    const idx = runningIdx++;
                    const isActive = idx === activeIdx;
                    const segs = buildHighlight(entry.item.title, entry.matchIndices);
                    return (
                      <div
                        key={entry.item.id}
                        data-idx={idx}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => commit(idx, false)}
                        className={
                          'flex items-center gap-2 px-3 py-1.5 cursor-pointer text-sm ' +
                          (isActive ? 'bg-accent-blue/20 text-console-100' : 'text-console-200 hover:bg-console-800/60')
                        }
                      >
                        {entry.item.swatch && (
                          <span
                            className="block w-2 h-5 rounded-sm shrink-0"
                            style={{ background: entry.item.swatch }}
                          />
                        )}
                        <div className="flex-1 truncate">
                          <div className="truncate">
                            <Highlight segs={segs} active={isActive} />
                          </div>
                          {entry.item.subtitle && (
                            <div className="text-[11px] text-console-500 truncate">
                              {entry.item.subtitle}
                            </div>
                          )}
                        </div>
                        {entry.item.rightLabel && (
                          <span className="text-[10px] font-mono text-console-500 ml-2 shrink-0">
                            {entry.item.rightLabel}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ));
            })()
          )}
        </div>

        <div className="border-t border-console-700 bg-console-950/60 px-3 py-1.5 flex items-center justify-between text-[10px] text-console-500">
          <div className="flex items-center gap-3">
            <span>↑↓ navigate</span>
            <span>↵ select</span>
            <span>⇧↵ fire cue</span>
            <span>Esc close</span>
          </div>
          <div className="text-[10px]">MixMe</div>
        </div>
      </div>
    </div>
  );
}

function Highlight({ segs, active }: { segs: HighlightSegment[]; active: boolean }) {
  return (
    <>
      {segs.map((s, i) =>
        s.matched ? (
          <span
            key={i}
            className={active ? 'text-accent-amber font-semibold' : 'text-accent-blue font-semibold'}
          >
            {s.text}
          </span>
        ) : (
          <span key={i}>{s.text}</span>
        )
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Item generation — pure-ish (closes over store actions). Split out from the
// component so a smoke test can call it with a synthetic scene and assert
// the resulting count + sample titles.
// ---------------------------------------------------------------------------

interface BuildArgs {
  current: ReturnType<typeof useStore.getState>['current'];
  cueList: ReturnType<typeof useStore.getState>['cueList'];
  library: ReturnType<typeof useStore.getState>['library'];
  setView: (v: ViewTab) => void;
  setBank: (b: Bank) => void;
  selectRef: (r: SelectedRef) => void;
  recallSlot: (slot: number) => void;
  setCuePointer: (idx: number) => void;
  fireCue: (idx: number) => void;
  onClose: () => void;
}

function buildItems(a: BuildArgs): PaletteItem[] {
  const items: PaletteItem[] = [];

  // ---- Tabs --------------------------------------------------------------
  // Order matches TabBar so palette suggestions feel familiar.
  // Full tab coverage — every ViewTab is reachable from the palette. (Show,
  // Sends, and Compat used to be missing here, so ⌘K couldn't jump to them.)
  const tabs: Array<{ id: ViewTab; label: string; hint: string }> = [
    { id: 'console', label: 'Console', hint: 'surface bay strip layout' },
    { id: 'channels', label: 'Channels', hint: 'inspector strip eq dyn gate sends' },
    { id: 'buses', label: 'Buses', hint: 'mix sends matrix' },
    { id: 'fx', label: 'FX', hint: 'rack reverb delay modulation eq dynamics' },
    { id: 'sendmatrix', label: 'Sends', hint: 'send matrix channel to bus grid overview' },
    { id: 'routing', label: 'Routing', hint: 'inputs outputs sources card aes50 ultranet p16' },
    { id: 'groups', label: 'Groups', hint: 'dca mute group membership' },
    { id: 'stage', label: 'Stage', hint: 'layout drums vocals roles instruments cluster' },
    { id: 'scenes', label: 'Scenes', hint: 'library slot save recall bundle' },
    { id: 'cues', label: 'Cues', hint: 'go back fire follow show transport' },
    { id: 'show', label: 'Show', hint: 'show mode live playback go marker log operator' },
    { id: 'snippets', label: 'Snippets', hint: 'capture apply eq strip' },
    { id: 'safes', label: 'Safes', hint: 'recall filter protect' },
    { id: 'tempo', label: 'Tempo', hint: 'tap bpm delay clock' },
    { id: 'sheet', label: 'Sheet', hint: 'patch list overview labels' },
    { id: 'diff', label: 'Diff', hint: 'compare changes scene slot edit' },
    { id: 'compat', label: 'Compat', hint: 'compatibility round trip console scn diff verdict' },
    { id: 'setup', label: 'Setup', hint: 'config link mute mono solo talkback osc templates' },
  ];
  tabs.forEach((t, i) => {
    items.push({
      id: `tab:${t.id}`,
      group: 'Tabs',
      title: `Open ${t.label}`,
      hint: `${t.id} ${t.hint}`,
      basePriority: 0 + i, // tabs win all ties
      act: () => {
        a.setView(t.id);
      },
    });
  });

  // ---- Channels ----------------------------------------------------------
  a.current.channels.forEach((ch) => {
    const idx = ch.index;
    const label = ch.config.name?.trim() || `Channel ${idx}`;
    items.push({
      id: `channel:${idx}`,
      group: 'Channels',
      title: label,
      subtitle: `Ch ${String(idx).padStart(2, '0')} • ${labelForSource(ch.config.source)}`,
      hint: `channel ch ${idx} ${ch.config.icon ?? ''}`,
      swatch: colorHex(ch.config.color),
      rightLabel: `ch ${String(idx).padStart(2, '0')}`,
      basePriority: 100 + idx,
      act: () => navToElement(a, { kind: 'channel', index: idx }),
    });
  });

  // ---- Aux ins -----------------------------------------------------------
  a.current.auxIns.forEach((ax) => {
    const idx = ax.index;
    const label = ax.config.name?.trim() || `Aux ${idx}`;
    items.push({
      id: `aux:${idx}`,
      group: 'Aux In',
      title: label,
      subtitle: `Aux ${idx}`,
      hint: `aux input ${idx}`,
      swatch: colorHex(ax.config.color),
      rightLabel: `aux ${idx}`,
      basePriority: 200 + idx,
      act: () => navToElement(a, { kind: 'auxin', index: idx }),
    });
  });

  // ---- FX returns --------------------------------------------------------
  a.current.fxReturns.forEach((fx) => {
    const idx = fx.index;
    const label = fx.config.name?.trim() || `FX Rtn ${idx}`;
    items.push({
      id: `fxrtn:${idx}`,
      group: 'FX Returns',
      title: label,
      subtitle: `FX Rtn ${idx}`,
      hint: `fx return ${idx}`,
      swatch: colorHex(fx.config.color),
      rightLabel: `fxr ${idx}`,
      basePriority: 300 + idx,
      act: () => navToElement(a, { kind: 'fxrtn', index: idx }),
    });
  });

  // ---- Buses -------------------------------------------------------------
  a.current.buses.forEach((bus) => {
    const idx = bus.index;
    const label = bus.config.name?.trim() || `Bus ${idx}`;
    items.push({
      id: `bus:${idx}`,
      group: 'Buses',
      title: label,
      subtitle: `Bus ${String(idx).padStart(2, '0')}`,
      hint: `bus mix ${idx}`,
      swatch: colorHex(bus.config.color),
      rightLabel: `bus ${String(idx).padStart(2, '0')}`,
      basePriority: 400 + idx,
      act: () => navToElement(a, { kind: 'bus', index: idx }),
    });
  });

  // ---- Matrices ----------------------------------------------------------
  a.current.matrices.forEach((mtx) => {
    const idx = mtx.index;
    const label = mtx.config.name?.trim() || `Matrix ${idx}`;
    items.push({
      id: `matrix:${idx}`,
      group: 'Matrices',
      title: label,
      subtitle: `Matrix ${idx}`,
      hint: `matrix mtx ${idx}`,
      swatch: colorHex(mtx.config.color),
      rightLabel: `mtx ${idx}`,
      basePriority: 500 + idx,
      act: () => navToElement(a, { kind: 'matrix', index: idx }),
    });
  });

  // ---- Main / DCA --------------------------------------------------------
  items.push({
    id: 'main_st',
    group: 'Main / DCA',
    title: a.current.main.st.config.name?.trim() || 'Main LR',
    subtitle: 'Main stereo',
    hint: 'main lr stereo',
    swatch: colorHex(a.current.main.st.config.color),
    rightLabel: 'main',
    basePriority: 600,
    act: () => navToElement(a, { kind: 'main_st' }),
  });
  items.push({
    id: 'main_m',
    group: 'Main / DCA',
    title: a.current.main.m.config.name?.trim() || 'Main M',
    subtitle: 'Main mono / center',
    hint: 'main mono center',
    swatch: colorHex(a.current.main.m.config.color),
    rightLabel: 'mono',
    basePriority: 601,
    act: () => navToElement(a, { kind: 'main_m' }),
  });
  a.current.dcas.forEach((dca) => {
    const label = dca.config.name?.trim() || `DCA ${dca.index}`;
    items.push({
      id: `dca:${dca.index}`,
      group: 'Main / DCA',
      title: label,
      subtitle: `DCA ${dca.index}`,
      hint: `dca ${dca.index}`,
      swatch: colorHex(dca.config.color),
      rightLabel: `dca ${dca.index}`,
      basePriority: 610 + dca.index,
      act: () => navToElement(a, { kind: 'dca', index: dca.index }),
    });
  });

  // ---- FX racks ----------------------------------------------------------
  a.current.fxRacks.forEach((rack) => {
    const idx = rack.index;
    const algo = rack.type;
    items.push({
      id: `fxrack:${idx}`,
      group: 'FX Racks',
      title: `FX Rack ${idx} — ${algo}`,
      subtitle: rack.type === 'OFF' ? 'Empty slot' : `Algorithm ${algo}`,
      hint: `fx rack ${idx} ${algo}`,
      rightLabel: `fx ${idx}`,
      basePriority: 700 + idx,
      act: () => {
        a.setView('fx');
        a.onClose();
      },
    });
  });

  // ---- Scenes ------------------------------------------------------------
  a.library.slots.forEach((scene, i) => {
    if (!scene) return;
    items.push({
      id: `scene:${i}`,
      group: 'Scenes',
      title: scene.meta.name || `Slot ${i}`,
      subtitle: scene.meta.note ? `Slot ${String(i).padStart(2, '0')} — ${scene.meta.note}` : `Slot ${String(i).padStart(2, '0')}`,
      hint: `scene slot ${i} recall ${scene.meta.note ?? ''}`,
      rightLabel: `slot ${String(i).padStart(2, '0')}`,
      basePriority: 800 + i,
      act: () => {
        a.recallSlot(i);
        a.setView('scenes');
      },
    });
  });

  // ---- Cues --------------------------------------------------------------
  a.cueList.cues.forEach((cue, idx) => {
    items.push({
      id: `cue:${cue.id}`,
      group: 'Cues',
      title: `${cue.number} — ${cue.name || '(unnamed)'}`,
      subtitle: cue.notes ? `Cue ${idx + 1} • ${cue.notes}` : `Cue ${idx + 1}`,
      hint: `cue go ${cue.number} ${cue.name} ${cue.notes ?? ''}`,
      rightLabel: cue.skip ? 'skip' : '',
      basePriority: 900 + idx,
      act: ({ shift }) => {
        a.setView('cues');
        if (shift) {
          a.fireCue(idx);
        } else {
          a.setCuePointer(idx);
        }
      },
    });
  });

  return items;
}

/**
 * Navigate to a mixer element: switch to the Channels view, set the
 * inspector ref, and bring the bottom fader bank to a page that contains
 * the chosen strip. Falls back to leaving the bank alone if the element
 * doesn't have a natural bank home.
 */
function navToElement(a: BuildArgs, ref: SelectedRef) {
  a.setView('channels');
  a.selectRef(ref);
  a.setBank(bankForRef(ref));
}

function bankForRef(ref: SelectedRef): Bank {
  switch (ref.kind) {
    case 'channel':
      return ref.index !== undefined && ref.index >= 17 ? 'CH_17_32' : 'CH_1_16';
    case 'auxin':
    case 'fxrtn':
      return 'AUX_FX';
    case 'bus':
      return 'BUS';
    case 'matrix':
      return 'MTX';
    case 'main_st':
    case 'main_m':
    case 'dca':
      return 'MAIN_DCA';
  }
}

/** Friendly source-number label — keeps the channel subtitle honest. */
function labelForSource(src: number): string {
  if (!Number.isFinite(src) || src === 0) return 'OFF';
  if (src >= 1 && src <= 32) return `Local In ${src}`;
  if (src >= 33 && src <= 96) return `Card ${src - 32}`;
  if (src >= 97) return `AES50 ${src - 96}`;
  return `src ${src}`;
}
