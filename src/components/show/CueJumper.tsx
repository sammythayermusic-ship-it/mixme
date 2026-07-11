// Show Mode "Jump to cue" picker.
//
// Backstage workflow this solves: the band just cut a song from the setlist,
// or the MC's joke is running long, or the headliner walked off three cues
// early — and the operator needs to re-arm a non-adjacent cue *fast*. The
// global Cmd-K palette technically handles this (it can arm a cue), but a
// global palette spanning tabs / channels / scenes / cues is the wrong tool
// in the middle of a live show: too many false matches against a stage
// channel name that happens to share a substring with a cue title, and a
// two-key shortcut (Cmd-K then type) when the operator already has one
// hand on the GO button.
//
// Show-mode cue-jumper instead:
//   - Single key (J) opens it from the Show tab.
//   - Cue-only — no false matches against channels or scene labels.
//   - Sets the pointer (arms) but does NOT fire. Operator still presses GO,
//     so a fat-finger-tap on the wrong row never accidentally recalls a
//     scene mid-song. Hold Shift on Enter to fire immediately, mirroring the
//     command palette's convention so the muscle memory transfers.
//   - Fuzzy-match across cue number, name, category, and scene name. Cue
//     number gets a priority bonus so "7.5" jumps straight to cue 7.5
//     even if a cue's name happens to contain "7.5".
//   - Skipped cues are still listed (the operator may want to un-skip and
//     arm), but rendered dimmer so they're visually distinct from active
//     cues.
//
// Visual posture matches the rest of Show Mode: dark backdrop, oversized
// type, color stripe per row so section affiliation is preserved at a
// glance. Header pinned, list scrolls under it.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import { buildHighlight } from '../../core/paletteMatch';
import { filterAndScoreCues } from '../../core/cueJumperMatch';
import { colorHex } from '../common/colors';
import type { Scene } from '../../types/scene';

interface CueJumperProps {
  open: boolean;
  onClose: () => void;
}

export function CueJumper({ open, onClose }: CueJumperProps) {
  const cueList = useStore((s) => s.cueList);
  const library = useStore((s) => s.library);
  const setCuePointer = useStore((s) => s.setCuePointer);
  const fireCue = useStore((s) => s.fireCue);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Reset query / selection on every open. Operators expect a blank slate
  // each time (mirrors the global command palette's behavior). When the
  // panel reopens after firing, reading yesterday's "verse 3" query would
  // be confusing during a high-tempo show.
  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      // Defer focus so the input is mounted and visible.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // Resolve a scene slot to a display label that's also useful for matching.
  // Inlined as a closure (vs hoisted) because it depends on `library.slots`
  // and we want the scoring memo to invalidate when the scene library
  // changes (e.g., the operator renamed a scene mid-show).
  function sceneLabelFor(slot: number): string {
    if (slot < 0) return '';
    const s: Scene | null = library.slots[slot] ?? null;
    if (!s) return `slot ${String(slot).padStart(2, '0')} (empty)`;
    return `${String(slot).padStart(2, '0')} — ${s.meta.name || 'unnamed'}`;
  }

  const scored = useMemo(
    () => filterAndScoreCues(cueList.cues, sceneLabelFor, query),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cueList.cues, library.slots, query]
  );

  // Clamp the active index whenever the list shrinks/changes. Without this,
  // typing fast can leave activeIdx pointing past the end of the filtered
  // results and Enter does nothing.
  useEffect(() => {
    if (activeIdx >= scored.length) {
      setActiveIdx(Math.max(0, scored.length - 1));
    }
  }, [scored.length, activeIdx]);

  // Keep the active row scrolled into view when keyboard nav moves it past
  // the visible window. Mirrors the command palette pattern.
  useEffect(() => {
    if (!listRef.current) return;
    const active = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    if (active) {
      active.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [activeIdx]);

  if (!open) return null;

  function commit(mode: { shift: boolean }) {
    const row = scored[activeIdx];
    if (!row) return;
    if (mode.shift) {
      // Shift+Enter fires immediately — mirrors the command palette's cue
      // semantics. Useful when the operator KNOWS they need to recall the
      // jumped-to cue right now (band started a song without warning), not
      // just arm it for a future GO press.
      fireCue(row.idx);
    } else {
      setCuePointer(row.idx);
    }
    onClose();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(scored.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit({ shift: e.shiftKey });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIdx(scored.length - 1);
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-start justify-center z-50 pt-24 px-6"
      onClick={onClose}
    >
      <div
        className="bg-[#0c0c0d] border border-[#3a4659] rounded-md w-[680px] max-h-[70vh] flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-4 py-2.5 border-b border-[#1f2734]">
          <div className="flex items-center gap-3">
            <span className="text-[10px] font-bold tracking-[0.2em] uppercase px-2 py-0.5 rounded bg-accent-amber/20 border border-accent-amber/50 text-accent-amber">
              Jump to cue
            </span>
            <span className="text-[#8993a6] text-xs">
              Arms a cue without firing — press GO when ready.
            </span>
          </div>
          <button
            onClick={onClose}
            className="text-[#8993a6] hover:text-white text-lg leading-none px-2"
            type="button"
            aria-label="Close cue jumper"
          >
            ×
          </button>
        </header>

        <div className="px-3 py-2 border-b border-[#1f2734]">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Cue number, name, section, or scene… (Esc to cancel)"
            className="w-full bg-console-950 border border-console-700 rounded px-3 py-2 text-base text-console-100 placeholder-console-500 focus:outline-none focus:border-accent-amber"
          />
        </div>

        <div ref={listRef} className="flex-1 overflow-auto">
          {scored.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-console-500 italic">
              {cueList.cues.length === 0
                ? 'No cues in the list — build one on the Cues tab first.'
                : `No cues match "${query}".`}
            </div>
          ) : (
            scored.map((row, i) => {
              const isActive = i === activeIdx;
              const isArmed = row.idx === cueList.pointer;
              const isLastFired = row.idx === cueList.lastFired;
              const stripe =
                row.cue.color && row.cue.color !== 'OFF'
                  ? { boxShadow: `inset 5px 0 0 0 ${colorHex(row.cue.color)}` }
                  : undefined;
              return (
                <div
                  key={row.cue.id}
                  data-active={isActive ? 'true' : undefined}
                  onMouseEnter={() => setActiveIdx(i)}
                  onClick={() => commit({ shift: false })}
                  style={stripe}
                  className={
                    'flex items-baseline gap-3 px-4 py-2 cursor-pointer ' +
                    (isActive
                      ? 'bg-accent-amber/15 border-l-2 border-accent-amber'
                      : 'hover:bg-console-900 border-l-2 border-transparent') +
                    ' ' +
                    (row.cue.skip ? 'opacity-50' : '')
                  }
                  title={
                    row.cue.skip
                      ? 'This cue is set to Skip — arming it will still let you GO into it.'
                      : undefined
                  }
                >
                  <div className="font-mono tabular-nums text-base text-console-100 w-16 shrink-0">
                    <Highlight text={row.cue.number} indices={row.numberHits} />
                  </div>
                  {row.cue.category && (
                    <div className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 rounded text-console-300 shrink-0">
                      <Highlight
                        text={row.cue.category}
                        indices={row.categoryHits}
                      />
                    </div>
                  )}
                  <div className="text-sm text-console-100 flex-1 truncate">
                    {row.cue.name ? (
                      <Highlight text={row.cue.name} indices={row.nameHits} />
                    ) : (
                      <span className="italic text-console-500">(unnamed)</span>
                    )}
                  </div>
                  {row.sceneLabel && (
                    <div className="font-mono text-[11px] text-console-500 truncate max-w-[40%] shrink-0">
                      <Highlight text={row.sceneLabel} indices={row.sceneHits} />
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isArmed && (
                      <span
                        className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-accent-amber/20 border border-accent-amber/50 text-accent-amber rounded"
                        title="Currently armed"
                      >
                        ARMED
                      </span>
                    )}
                    {isLastFired && !isArmed && (
                      <span
                        className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-600 text-console-400 rounded"
                        title="Most recently fired"
                      >
                        LAST
                      </span>
                    )}
                    {row.cue.skip && (
                      <span
                        className="px-1.5 py-0.5 text-[9px] uppercase tracking-widest font-mono bg-console-800 border border-console-700 text-console-500 rounded"
                        title="Skipped — GO won't auto-fire this cue"
                      >
                        SKIP
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="px-3 py-2 border-t border-[#1f2734] flex items-center justify-between text-[10px] uppercase tracking-[0.25em] text-console-500">
          <div className="flex items-center gap-3">
            <span><kbd className="font-mono text-console-300">↑↓</kbd> navigate</span>
            <span><kbd className="font-mono text-console-300">Enter</kbd> arm</span>
            <span><kbd className="font-mono text-console-300">⇧Enter</kbd> arm + fire</span>
            <span><kbd className="font-mono text-console-300">Esc</kbd> cancel</span>
          </div>
          <div className="font-mono normal-case tracking-normal text-console-500">
            {scored.length} / {cueList.cues.length}
          </div>
        </footer>
      </div>
    </div>
  );
}

function Highlight({ text, indices }: { text: string; indices: number[] }) {
  const segs = buildHighlight(text, indices);
  return (
    <>
      {segs.map((seg, i) =>
        seg.matched ? (
          <mark key={i} className="bg-accent-amber/40 text-console-100 rounded-sm">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  );
}
