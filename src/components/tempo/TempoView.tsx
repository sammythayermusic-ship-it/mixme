// Tempo + Show Clock view.
//
// Two utility surfaces engineers reach for during a show that previously
// lived only in the engineer's head (or on their phone):
//
//   1. Tap-tempo + delay-time calculator. Tap the button or hit `T` to
//      register tap intervals; we average the last N taps (rolling window,
//      dropping outliers >2x median) into a BPM. From BPM we render a grid
//      of note-division delay times in ms — straight, dotted, triplet — for
//      whole through 32nd notes. Engineers use these numbers to dial in
//      tempo-synced delays on a vocal channel ("set FX 1 Time L to the 1/8
//      dotted, 375 ms").
//
//   2. Show clock. A simple count-up timer with start / pause / reset. Live
//      engineers run a clock from "doors open" or "downbeat" so cue notes
//      that say "at 0:32:00 raise the BGV bus 3 dB" line up with reality.
//
//   3. "Stamp into FX delay" affordance. Pick a delay-type FX rack from the
//      rack picker, choose any cell in the delay grid, and press Stamp —
//      the selected rack's Time L / Time R / mid-tap times are written
//      through the same store action as the FX editor, so undo works.
//
// Everything UI-only — no model changes. The view subscribes to fxRacks for
// the stamp picker and otherwise operates on local component state.

import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import { FX_SCHEMAS } from '../../core/fxParams';
import {
  bpmFromTaps,
  DELAY_FX_TYPES,
  fmtClock,
  fmtHz,
  fmtMs,
  NOTE_ROWS,
  previewStamp,
  quarterMs,
} from '../../core/tempo';
import type { FxRack } from '../../types/scene';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TempoView() {
  const fxRacks = useStore((s) => s.current.fxRacks);
  const setFxParam = useStore((s) => s.setFxRackParam);
  const tempoBpm = useStore((s) => s.tempoBpm);
  const setTempoBpm = useStore((s) => s.setTempoBpm);

  // ------- Tap tempo state ------------------------------------------------
  // `taps` and `followTaps` are transient UI state — they capture the user's
  // ongoing tap session. The committed BPM (manual entry or settled tap
  // average) is hoisted to the store so it survives reloads and can show in
  // the header badge.
  const [taps, setTaps] = useState<number[]>([]);
  /** When true, we display the rolling tap average; when false, we trust the stored BPM. */
  const [followTaps, setFollowTaps] = useState(false);
  /** Tap window: drop taps older than ~3 seconds since the last one. */
  const TAP_GAP_MS = 3000;

  function registerTap() {
    setTaps((prev) => {
      const now = performance.now();
      // If the last tap is too old, restart the sequence.
      const fresh = prev.length > 0 && now - prev[prev.length - 1] < TAP_GAP_MS ? prev : [];
      const next = [...fresh, now];
      // Cap to last 8 taps to keep the average responsive.
      return next.length > 8 ? next.slice(-8) : next;
    });
    setFollowTaps(true);
  }

  function clearTaps() {
    setTaps([]);
  }

  // Listen for keyboard 'T' as a tap shortcut, but only while this view is
  // visible. We can't know from here when the user switches tabs so we
  // attach the listener once and rely on the tap window itself to forgive
  // taps from other contexts. Common editable elements are excluded.
  useEffect(() => {
    function isEditable(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }
    function onKey(e: KeyboardEvent) {
      if (isEditable(e.target)) return;
      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        registerTap();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tapBpm = useMemo(() => bpmFromTaps(taps), [taps]);
  // When the user is mid-tap and the rolling average is meaningful, prefer
  // it; otherwise fall back to the stored (manually-set) BPM.
  const liveBpm = followTaps && tapBpm.bpm > 0 ? tapBpm.bpm : tempoBpm;
  const liveQuarter = quarterMs(liveBpm);

  // When tap-following yields a stable estimate (≥4 taps), commit it to the
  // store. Without this, the badge in the header would lag behind taps and
  // a refresh would lose the freshly-tapped BPM.
  useEffect(() => {
    if (followTaps && tapBpm.bpm > 0 && tapBpm.samples >= 4) {
      setTempoBpm(tapBpm.bpm);
    }
  }, [followTaps, tapBpm.bpm, tapBpm.samples, setTempoBpm]);

  // ------- Show clock state -----------------------------------------------
  // The clock itself lives in the Zustand store so the elapsed value
  // survives tab switches, page reloads, and is observable from the header
  // badge. This component only owns a 10Hz tick that drives re-renders of
  // the elapsed digit display. We deliberately don't store the elapsed
  // value in the store — that would force an update every 100ms and
  // pollute the persistence channel.
  const showClock = useStore((s) => s.showClock);
  const startShowClock = useStore((s) => s.startShowClock);
  const pauseShowClock = useStore((s) => s.pauseShowClock);
  const resetShowClock = useStore((s) => s.resetShowClock);
  const setShowClockAutoStart = useStore((s) => s.setShowClockAutoStart);

  const [, tickClock] = useState(0);
  useEffect(() => {
    if (!showClock.running) return;
    const id = window.setInterval(() => tickClock((n) => n + 1), 100);
    return () => window.clearInterval(id);
  }, [showClock.running]);

  // Compute elapsed at render time so it always reflects the latest tick.
  const elapsed = showClock.running && showClock.startedAt !== null
    ? showClock.baseElapsed + Math.max(0, Date.now() - showClock.startedAt)
    : showClock.baseElapsed;
  const running = showClock.running;

  // ------- Stamp-into-FX state --------------------------------------------
  const delayRacks = fxRacks.filter((r) => DELAY_FX_TYPES.includes(r.type));
  const [stampRackIdx, setStampRackIdx] = useState<number | null>(
    delayRacks.length > 0 ? delayRacks[0].index : null
  );
  const [stampMs, setStampMs] = useState<number | null>(null);

  // Re-pick a default rack when the available list changes (e.g. user
  // changes FX 1's algorithm to DLY in another tab).
  useEffect(() => {
    if (stampRackIdx === null && delayRacks.length > 0) {
      setStampRackIdx(delayRacks[0].index);
    }
    if (
      stampRackIdx !== null &&
      !delayRacks.find((r) => r.index === stampRackIdx) &&
      delayRacks.length > 0
    ) {
      setStampRackIdx(delayRacks[0].index);
    }
    if (delayRacks.length === 0) setStampRackIdx(null);
  }, [delayRacks, stampRackIdx]);

  function applyStamp() {
    if (stampRackIdx === null || stampMs === null || stampMs <= 0) return;
    const rack = fxRacks.find((r) => r.index === stampRackIdx);
    if (!rack) return;
    const writes = previewStamp(rack.type, stampMs);
    for (const w of writes) setFxParam(rack.index, w.paramIdx, w.ms);
  }

  // ------- Rendering ------------------------------------------------------

  return (
    <div className="flex-1 overflow-y-auto bg-console-950">
      <div className="max-w-[1100px] mx-auto p-5 space-y-5 text-console-100">
        <header className="border-b-2 border-console-700 pb-2 flex items-end justify-between">
          <div>
            <div className="text-xs uppercase tracking-widest text-console-400">Show Tools</div>
            <h2 className="text-2xl font-bold">
              <span className="text-accent-blue">Tempo</span>
              <span className="text-console-400 font-normal text-base ml-3">
                BPM tap, delay calculator, show clock
              </span>
            </h2>
          </div>
          <div className="text-[11px] text-console-400 leading-snug text-right">
            <div>Press <kbd className="px-1 bg-console-800 border border-console-600 rounded text-console-100 font-mono">T</kbd> anywhere to tap.</div>
            <div>Stamp converts a delay value into FX rack parameters.</div>
          </div>
        </header>

        {/* ------- Top row: tempo + clock side-by-side -------------------- */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <TempoCard
            bpm={liveBpm}
            tapBpm={tapBpm.bpm}
            tapSamples={tapBpm.samples}
            following={followTaps}
            onTap={registerTap}
            onClear={() => {
              clearTaps();
              setFollowTaps(false);
            }}
            manualBpm={tempoBpm}
            onManualBpm={(v) => {
              setTempoBpm(v);
              setFollowTaps(false);
            }}
            onFollowTaps={() => setFollowTaps(true)}
          />
          <ClockCard
            elapsed={elapsed}
            running={running}
            autoStartOnGo={showClock.autoStartOnGo}
            onStart={startShowClock}
            onPause={pauseShowClock}
            onReset={resetShowClock}
            onToggleAutoStart={() => setShowClockAutoStart(!showClock.autoStartOnGo)}
          />
        </div>

        {/* ------- Delay grid -------------------------------------------- */}
        <DelayGrid
          quarterMs={liveQuarter}
          selectedMs={stampMs}
          onSelect={(ms) => setStampMs(ms)}
        />

        {/* ------- Stamp panel ------------------------------------------- */}
        <StampPanel
          racks={delayRacks}
          rackIdx={stampRackIdx}
          onPickRack={setStampRackIdx}
          stampMs={stampMs}
          onStamp={applyStamp}
        />

        <footer className="text-[11px] text-console-500 pt-3 border-t border-console-800">
          Tip: Tap eight times for a stable reading. Click a row in the delay
          grid to select a value, then pick an FX rack and press Stamp to
          write it through to the rack's Time parameters. Stamping respects
          undo (⌘Z).
        </footer>
      </div>
    </div>
  );
}

// ===========================================================================
// Tempo card
// ===========================================================================

function TempoCard({
  bpm,
  tapBpm,
  tapSamples,
  following,
  onTap,
  onClear,
  manualBpm,
  onManualBpm,
  onFollowTaps,
}: {
  bpm: number;
  tapBpm: number;
  tapSamples: number;
  following: boolean;
  onTap: () => void;
  onClear: () => void;
  manualBpm: number;
  onManualBpm: (v: number) => void;
  onFollowTaps: () => void;
}) {
  return (
    <section className="bg-console-900 border border-console-700 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Tempo
        </h3>
        <div className="text-[10px] text-console-500">
          {tapSamples > 0
            ? `${tapSamples} tap${tapSamples === 1 ? '' : 's'} averaged`
            : 'No taps yet'}
        </div>
      </div>

      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400">
            Live BPM
          </div>
          <div
            className={
              'font-mono text-5xl font-bold tabular-nums transition ' +
              (following && tapBpm > 0 ? 'text-accent-blue' : 'text-console-100')
            }
          >
            {bpm > 0 ? bpm.toFixed(1) : '—'}
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            {following && tapBpm > 0 ? 'Following taps' : 'Manual entry'}
          </div>
        </div>

        <div className="flex flex-col gap-2 items-stretch">
          <button
            onClick={onTap}
            className="px-4 py-3 bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded uppercase tracking-wider text-sm font-bold"
            title="Tap to register a beat (or press T)"
          >
            Tap
          </button>
          <button
            onClick={onClear}
            className="px-3 py-1 bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-widest text-[10px]"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="border-t border-console-800 pt-3 flex items-center gap-3">
        <label className="text-[10px] uppercase tracking-widest text-console-400">
          Manual
        </label>
        <input
          type="number"
          min={20}
          max={400}
          step={0.5}
          value={manualBpm}
          onChange={(e) => onManualBpm(Number(e.target.value))}
          className="w-20 bg-console-800 border border-console-600 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
        />
        <span className="text-[10px] text-console-500">BPM</span>
        {!following && tapBpm > 0 && (
          <button
            onClick={onFollowTaps}
            className="ml-auto px-2 py-1 text-[10px] uppercase tracking-widest bg-console-800 hover:bg-console-700 border border-console-600 rounded text-console-300"
          >
            Use {tapBpm.toFixed(1)} from taps
          </button>
        )}
      </div>
    </section>
  );
}

// ===========================================================================
// Show-clock card
// ===========================================================================

function ClockCard({
  elapsed,
  running,
  autoStartOnGo,
  onStart,
  onPause,
  onReset,
  onToggleAutoStart,
}: {
  elapsed: number;
  running: boolean;
  autoStartOnGo: boolean;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onToggleAutoStart: () => void;
}) {
  return (
    <section className="bg-console-900 border border-console-700 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Show Clock
        </h3>
        <div className="text-[10px] text-console-500">
          {running ? 'Running' : elapsed > 0 ? 'Paused' : 'Idle'}
        </div>
      </div>

      <div
        className={
          'font-mono text-5xl font-bold tabular-nums tracking-tight ' +
          (running ? 'text-accent-amber' : elapsed > 0 ? 'text-console-100' : 'text-console-500')
        }
      >
        {fmtClock(elapsed)}
      </div>

      <div className="flex items-center gap-2 pt-1">
        {!running ? (
          <button
            onClick={onStart}
            className="px-4 py-2 bg-accent-green hover:bg-green-500 text-black border border-accent-green rounded uppercase tracking-wider text-xs font-bold"
            style={{ background: '#16a34a', borderColor: '#16a34a', color: '#fff' }}
          >
            Start
          </button>
        ) : (
          <button
            onClick={onPause}
            className="px-4 py-2 bg-accent-amber text-black border border-accent-amber rounded uppercase tracking-wider text-xs font-bold"
            style={{ background: '#d97706', borderColor: '#d97706', color: '#fff' }}
          >
            Pause
          </button>
        )}
        <button
          onClick={onReset}
          className="px-3 py-2 bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider text-[11px]"
        >
          Reset
        </button>
        <div className="ml-auto text-[10px] text-console-500 leading-tight text-right">
          <div>Hours : Minutes : Seconds . Tenths</div>
          <div>Persists across tab switches and reloads</div>
        </div>
      </div>

      {/* Auto-start toggle: when on, the first GO of an idle clock also
          starts the timer, so the operator doesn't have to remember to hit
          Start at top of show. */}
      <label
        className={
          'flex items-center justify-between gap-2 px-2 py-1.5 rounded border ' +
          (autoStartOnGo
            ? 'bg-console-800 border-console-700'
            : 'bg-console-900 border-console-800')
        }
      >
        <div>
          <div className="text-[11px] text-console-200">Auto-start on first GO</div>
          <div className="text-[10px] text-console-500 leading-snug">
            Idle clock + GO ⇒ timer begins. Paused / running clocks are unaffected.
          </div>
        </div>
        <input
          type="checkbox"
          checked={autoStartOnGo}
          onChange={onToggleAutoStart}
          className="h-4 w-4 accent-accent-blue cursor-pointer"
        />
      </label>
    </section>
  );
}

// ===========================================================================
// Delay grid
// ===========================================================================

function DelayGrid({
  quarterMs,
  selectedMs,
  onSelect,
}: {
  quarterMs: number;
  selectedMs: number | null;
  onSelect: (ms: number) => void;
}) {
  return (
    <section className="bg-console-900 border border-console-700 rounded-lg p-4">
      <h3 className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-3">
        Delay Times
      </h3>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[10px] uppercase tracking-widest text-console-400 border-b border-console-700">
              <th className="text-left py-1.5 px-2 font-semibold">Note</th>
              <th className="text-right py-1.5 px-2 font-semibold">Straight</th>
              <th className="text-right py-1.5 px-2 font-semibold">Dotted (×1.5)</th>
              <th className="text-right py-1.5 px-2 font-semibold">Triplet (×⅔)</th>
              <th className="text-right py-1.5 px-2 font-semibold">Hz</th>
            </tr>
          </thead>
          <tbody>
            {NOTE_ROWS.map((row) => {
              const straight = quarterMs * row.factor;
              const dotted = straight * 1.5;
              const triplet = straight * (2 / 3);
              return (
                <tr
                  key={row.label}
                  className={
                    'border-b border-console-800 ' +
                    (row.emphasize ? 'bg-console-900/60' : '')
                  }
                >
                  <td className={'py-1.5 px-2 ' + (row.emphasize ? 'text-console-100 font-medium' : 'text-console-200')}>
                    {row.label}
                  </td>
                  <DelayCell ms={straight} selected={selectedMs} onSelect={onSelect} />
                  <DelayCell ms={dotted} selected={selectedMs} onSelect={onSelect} />
                  <DelayCell ms={triplet} selected={selectedMs} onSelect={onSelect} />
                  <td className="py-1.5 px-2 text-right font-mono text-[11px] text-console-400">
                    {fmtHz(straight)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {selectedMs !== null && (
        <div className="mt-3 text-[11px] text-console-300 border-t border-console-800 pt-2 flex items-center gap-2">
          <span className="text-console-400 uppercase tracking-widest text-[10px]">Selected</span>
          <span className="font-mono text-accent-blue text-base font-bold">{fmtMs(selectedMs)}</span>
          <span className="text-console-500">({fmtHz(selectedMs)})</span>
          <button
            onClick={() => onSelect(0)}
            className="ml-auto px-2 py-0.5 text-[10px] uppercase tracking-widest text-console-400 hover:text-console-200"
            title="Clear selection"
          >
            Clear
          </button>
        </div>
      )}
    </section>
  );
}

function DelayCell({
  ms,
  selected,
  onSelect,
}: {
  ms: number;
  selected: number | null;
  onSelect: (ms: number) => void;
}) {
  const isSelected = selected !== null && Math.abs(selected - ms) < 0.05;
  return (
    <td className="py-0 px-1">
      <button
        onClick={() => onSelect(ms)}
        className={
          'w-full text-right py-1.5 px-2 rounded font-mono text-[12px] tabular-nums transition ' +
          (isSelected
            ? 'bg-accent-blue/30 border border-accent-blue text-console-100'
            : 'border border-transparent hover:bg-console-800 text-console-200')
        }
        title="Click to select this delay time"
      >
        {fmtMs(ms)}
      </button>
    </td>
  );
}

// ===========================================================================
// Stamp panel
// ===========================================================================

function StampPanel({
  racks,
  rackIdx,
  onPickRack,
  stampMs,
  onStamp,
}: {
  racks: FxRack[];
  rackIdx: number | null;
  onPickRack: (idx: number) => void;
  stampMs: number | null;
  onStamp: () => void;
}) {
  const ready = rackIdx !== null && stampMs !== null && stampMs > 0 && racks.length > 0;
  return (
    <section className="bg-console-900 border border-console-700 rounded-lg p-4">
      <h3 className="text-xs uppercase tracking-widest text-console-300 font-semibold mb-3">
        Stamp into FX Delay Rack
      </h3>

      {racks.length === 0 ? (
        <div className="text-[12px] text-console-400 italic">
          No delay-type FX racks loaded. Set an FX rack's algorithm to{' '}
          <span className="font-mono text-accent-blue">DLY</span>,{' '}
          <span className="font-mono text-accent-blue">SDLY</span>,{' '}
          <span className="font-mono text-accent-blue">3TAP</span>, or{' '}
          <span className="font-mono text-accent-blue">4TAP</span> from the FX
          tab to enable stamping.
        </div>
      ) : (
        <div className="flex flex-col md:flex-row md:items-end gap-3">
          <div className="flex-1">
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
              Target rack
            </div>
            <div className="flex flex-wrap gap-1.5">
              {racks.map((r) => {
                const display = FX_SCHEMAS[r.type]?.display ?? r.type;
                const isSel = r.index === rackIdx;
                return (
                  <button
                    key={r.index}
                    onClick={() => onPickRack(r.index)}
                    className={
                      'px-3 py-1.5 rounded border text-xs uppercase tracking-wider transition ' +
                      (isSel
                        ? 'bg-accent-blue/20 border-accent-blue text-accent-blue'
                        : 'bg-console-800 border-console-700 text-console-300 hover:bg-console-700 hover:text-console-100')
                    }
                    title={`FX ${r.index} — ${display}`}
                  >
                    <span className="font-mono">FX {r.index}</span>
                    <span className="ml-2 font-mono text-[10px] opacity-80">{r.type}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-end gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
                Selected
              </div>
              <div className="font-mono text-lg font-bold text-accent-blue tabular-nums w-24 text-right">
                {stampMs !== null && stampMs > 0 ? fmtMs(stampMs) : '—'}
              </div>
            </div>
            <button
              onClick={onStamp}
              disabled={!ready}
              className={
                'px-5 py-2 rounded uppercase tracking-wider text-sm font-bold border ' +
                (ready
                  ? 'bg-accent-blue hover:bg-blue-500 text-white border-accent-blue'
                  : 'bg-console-800 text-console-500 border-console-700 cursor-not-allowed')
              }
              title={ready ? 'Write the selected time into the rack' : 'Pick a delay value and a rack first'}
            >
              Stamp
            </button>
          </div>
        </div>
      )}

      {racks.length > 0 && (
        <div className="mt-3 pt-2 border-t border-console-800 text-[10px] text-console-500 leading-snug">
          DLY / SDLY → writes Time L &amp; Time R. 3TAP / 4TAP → writes Time A
          and proportionally fills mid-tap times so multi-tap delays sit
          rhythmically inside the chosen interval.
        </div>
      )}
    </section>
  );
}
