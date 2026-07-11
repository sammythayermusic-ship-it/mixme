import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import { HelpModal } from './HelpModal';
import { FidelityModal } from './FidelityModal';
import { SanityModal } from './SanityModal';
import { NotesModal } from './NotesModal';
import { countGlobalSafes, countSafedElements } from '../../core/recallFilter';
import { countNotes, subscribeNotesChanged } from '../../core/channelNotes';
import { fmtClock } from '../../core/tempo';
import { computeShowElapsed } from '../../types/scene';
import { openTextFileNative, saveTextFileNative } from '../../desktop/files';
import { isTauri } from '../../desktop/installBridge';
import { OPEN_GUIDE_EVENT } from './WelcomeModal';

export function Header() {
  const fileRef = useRef<HTMLInputElement>(null);
  const projectFileRef = useRef<HTMLInputElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [fidelityOpen, setFidelityOpen] = useState(false);
  const [sanityOpen, setSanityOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  // Notes count badge — re-reads on mount and on cross-tab change. We
  // poll a window timer too because same-tab edits in inspectors don't
  // fire `storage` events; the 4 s cadence is calm enough that it never
  // shows up in profiles.
  const [notesCount, setNotesCount] = useState(0);
  useEffect(() => {
    const refresh = () => setNotesCount(countNotes());
    refresh();
    const id = window.setInterval(refresh, 4000);
    const off = subscribeNotesChanged(refresh);
    return () => {
      window.clearInterval(id);
      off();
    };
  }, []);
  const current = useStore((s) => s.current);
  const dirty = useStore((s) => s.dirty);
  const slot = useStore((s) => s.library.currentSlot);
  const pastLen = useStore((s) => s.past.length);
  const futureLen = useStore((s) => s.future.length);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const importScn = useStore((s) => s.importScn);
  const exportCurrent = useStore((s) => s.exportCurrent);
  const exportProject = useStore((s) => s.exportProject);
  const importProject = useStore((s) => s.importProject);
  const newScene = useStore((s) => s.newScene);
  const tempoBpm = useStore((s) => s.tempoBpm);
  const setView = useStore((s) => s.setView);
  const recallFilter = useStore((s) => s.recallFilter);
  const showClock = useStore((s) => s.showClock);
  const showLog = useStore((s) => s.showLog);

  // Render the Safes badge only when the filter is doing something — avoids
  // adding visual noise to the header for users who never touch safes.
  const safesElems = countSafedElements(recallFilter);
  const safesGlobals = countGlobalSafes(recallFilter);
  const safesActive = safesElems + safesGlobals > 0;
  const safesBypassed = !recallFilter.enabled;

  // Show-clock badge ticks at 2Hz while running. We don't need the full
  // 100ms tenths-of-a-second precision in a glance-able badge — once per
  // half-second is plenty for the operator to know "is this clock alive,
  // is it advancing". The Tempo tab keeps the higher-resolution display.
  const [, tickClock] = useState(0);
  useEffect(() => {
    if (!showClock.running) return;
    const id = window.setInterval(() => tickClock((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [showClock.running]);
  const clockElapsed = computeShowElapsed(showClock, Date.now());
  // Only surface the badge if the clock has done anything — keeps the
  // header tidy on a fresh boot. Once it's running or has accumulated time,
  // the operator wants it visible from any tab.
  const clockVisible = showClock.running || clockElapsed > 0;

  // Native dialog when we're inside the Tauri shell — falls back to the
  // hidden-input flow on the web. We branch up here (in the click handler)
  // rather than inside the input change handler so the OS dialog is the
  // very first thing the user sees on a desktop click — no transient
  // browser file picker that nobody asked for.
  async function onImport() {
    if (isTauri()) {
      const picked = await openTextFileNative([
        { name: 'M32R Scene Files', extensions: ['scn'] },
        { name: 'Text', extensions: ['txt'] },
      ]);
      if (!picked) return;
      const result = importScn(picked.text);
      alert(
        `Imported ${picked.name}\n` +
        `${result.total} OSC nodes parsed\n` +
        `${result.passthrough} unknown nodes preserved verbatim`
      );
      return;
    }
    fileRef.current?.click();
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    const text = await f.text();
    const result = importScn(text);
    alert(
      `Imported ${f.name}\n` +
      `${result.total} OSC nodes parsed\n` +
      `${result.passthrough} unknown nodes preserved verbatim`
    );
    e.target.value = '';
  }

  async function onExport() {
    const text = exportCurrent();
    const filename = `${current.meta.name || 'scene'}.scn`;
    if (isTauri()) {
      const saved = await saveTextFileNative(
        text,
        [{ name: 'M32R Scene Files', extensions: ['scn'] }],
        filename
      );
      if (saved) {
        // No alert — the native save dialog already gave the user
        // confirmation by closing. We could emit a toast here later.
      }
      return;
    }
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ---- Project bundle (.mixme) save/open --------------------------------
  // The Scenes view has a fuller Library Manager UI for these flows, but
  // the Header surfaces them too because operators routinely think "save
  // my whole show config" the same way they think "save the current
  // scene" — a one-click affordance from the global toolbar matches that
  // mental model.
  async function onSaveProject() {
    const text = exportProject();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `mixme-project-${stamp}.mixme.json`;
    if (isTauri()) {
      await saveTextFileNative(
        text,
        [{ name: 'MixMe Project', extensions: ['mixme', 'json'] }],
        filename
      );
      return;
    }
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  async function onOpenProject() {
    if (isTauri()) {
      const picked = await openTextFileNative([
        { name: 'MixMe Project', extensions: ['mixme', 'json'] },
      ]);
      if (!picked) return;
      const result = importProject(picked.text);
      if ('error' in result) {
        alert(`Could not load ${picked.name}:\n${result.error}`);
      } else {
        const skillNote = result.importedSkills
          ? `\n${result.importedSkills} agent skill${result.importedSkills === 1 ? '' : 's'} merged`
          : '';
        const notesNote = result.importedNotes
          ? `\n${result.importedNotes} operator note${result.importedNotes === 1 ? '' : 's'} merged`
          : '';
        alert(
          `Loaded ${picked.name}\n` +
          `${result.loaded} scene slot${result.loaded === 1 ? '' : 's'}\n` +
          `${result.cues} cue${result.cues === 1 ? '' : 's'}` +
          skillNote +
          notesNote
        );
      }
      return;
    }
    projectFileRef.current?.click();
  }
  async function onProjectFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    const text = await f.text();
    const result = importProject(text);
    if ('error' in result) {
      alert(`Could not load project ${f.name}:\n${result.error}`);
    } else {
      const skillNote = result.importedSkills
        ? `\n${result.importedSkills} agent skill${result.importedSkills === 1 ? '' : 's'} merged into your library`
        : '';
      const notesNote = result.importedNotes
        ? `\n${result.importedNotes} operator note${result.importedNotes === 1 ? '' : 's'} merged into your library`
        : '';
      alert(
        `Loaded ${f.name}\n` +
        `${result.loaded} scene slot${result.loaded === 1 ? '' : 's'}\n` +
        `${result.cues} cue${result.cues === 1 ? '' : 's'}` +
        skillNote +
        notesNote
      );
    }
    e.target.value = '';
  }

  return (
    <header className="flex items-center justify-between bg-console-900 border-b border-console-700 px-4 py-2">
      <div className="flex items-center gap-3">
        <div className="font-bold text-lg tracking-wide">
          <span className="text-accent-blue">Mix</span>
          <span className="text-console-100">Me</span>
        </div>
        <div className="text-[10px] uppercase text-console-400 tracking-widest">M32R Offline Editor</div>
        <button
          onClick={() => window.dispatchEvent(new CustomEvent(OPEN_GUIDE_EVENT))}
          className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] uppercase tracking-widest text-console-300 hover:text-white border border-console-700 hover:border-accent-blue/60 bg-console-800/60 hover:bg-console-800 transition-colors"
          title="Getting Started — guided workflows for common jobs"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12" y2="17" />
          </svg>
          Guide
        </button>
      </div>

      <div className="flex items-center gap-3 text-xs">
        <div className="text-console-300">
          <span className="text-console-400 mr-1">slot</span>
          <span className="font-mono text-console-100">{String(slot).padStart(2, '0')}</span>
        </div>
        <div className="text-console-300 max-w-[180px] truncate">
          <span className="text-console-400 mr-1">scene</span>
          <span className="font-mono text-console-100">{current.meta.name || '—'}</span>
          {dirty && <span className="ml-2 text-accent-amber">●</span>}
        </div>
        <button
          onClick={() => setView('tempo')}
          className="flex items-center gap-1 px-2 py-1 bg-console-800 hover:bg-console-700 border border-console-600 rounded text-[11px]"
          title="Open the Tempo tab — tap-tempo, delay calculator, show clock"
        >
          <span className="text-console-400 uppercase tracking-widest text-[9px]">BPM</span>
          <span className="font-mono font-bold text-accent-blue tabular-nums">
            {tempoBpm.toFixed(tempoBpm < 100 ? 1 : 0)}
          </span>
        </button>
        {clockVisible && (
          <button
            onClick={() => setView('tempo')}
            title={
              showClock.running
                ? 'Show clock running — click to open Tempo tab'
                : 'Show clock paused — click to open Tempo tab'
            }
            className={
              'flex items-center gap-1 px-2 py-1 border rounded text-[11px] ' +
              (showClock.running
                ? 'bg-amber-900/30 border-amber-500/50 text-amber-200 hover:bg-amber-900/50'
                : 'bg-console-800 border-console-600 text-console-200 hover:bg-console-700')
            }
          >
            <span className="uppercase tracking-widest text-[9px] opacity-80">
              {showClock.running ? '● Show' : '⏸ Show'}
            </span>
            <span className="font-mono font-bold tabular-nums">
              {fmtClock(clockElapsed).replace(/\.\d$/, '') /* drop tenths in the badge */}
            </span>
          </button>
        )}
        {(safesActive || safesBypassed) && (
          <button
            onClick={() => setView('safes')}
            title={
              safesBypassed
                ? 'Safes bypassed — click to open Safes view'
                : `${safesElems} element${safesElems === 1 ? '' : 's'} + ${safesGlobals} global${safesGlobals === 1 ? '' : 's'} safed`
            }
            className={
              'flex items-center gap-1 px-2 py-1 border rounded text-[11px] ' +
              (safesBypassed
                ? 'bg-red-900/30 border-red-500/50 text-red-200 hover:bg-red-900/50'
                : 'bg-amber-900/30 border-amber-500/50 text-amber-200 hover:bg-amber-900/50')
            }
          >
            <span className="uppercase tracking-widest text-[9px] opacity-80">Safes</span>
            <span className="font-mono font-bold tabular-nums">
              {safesBypassed ? 'BYP' : `${safesElems + safesGlobals}`}
            </span>
          </button>
        )}
        {notesCount > 0 && (
          <button
            onClick={() => setNotesOpen(true)}
            title={`${notesCount} operator note${notesCount === 1 ? '' : 's'} stored on this device — click to browse`}
            className="flex items-center gap-1 px-2 py-1 bg-console-800 hover:bg-console-700 border border-console-600 rounded text-[11px]"
          >
            <span className="uppercase tracking-widest text-[9px] text-console-400">Notes</span>
            <span className="font-mono font-bold tabular-nums text-console-100">
              {notesCount}
            </span>
          </button>
        )}
        {showLog.entries.length > 0 && (() => {
          // The header surfaces the most recent log entry as a one-glance
          // "what did we just fire?" pill. Click jumps to Show mode where
          // the full panel lives. We deliberately don't tick this badge
          // against wall-time — entries are immutable post-creation, so it
          // re-renders on its own when a new fire lands.
          const last = showLog.entries[showLog.entries.length - 1];
          const isMarker = last.kind === 'marker';
          // 12-char clamp so a long cue name doesn't blow out the header.
          const truncated =
            last.label.length > 14 ? last.label.slice(0, 14) + '…' : last.label;
          return (
            <button
              onClick={() => setView('show')}
              title={
                isMarker
                  ? `Marker dropped: ${last.label}${last.note ? ` — ${last.note}` : ''}\nClick to open Show Mode`
                  : `Last fired: cue ${last.cueNumber ?? ''} — ${last.label}\nClick to open Show Mode`
              }
              className={
                'flex items-center gap-1 px-2 py-1 border rounded text-[11px] ' +
                (isMarker
                  ? 'bg-blue-900/30 border-blue-500/50 text-blue-200 hover:bg-blue-900/50'
                  : 'bg-console-800 border-console-600 text-console-200 hover:bg-console-700')
              }
            >
              <span className="uppercase tracking-widest text-[9px] opacity-80">
                {isMarker ? 'Marker' : 'Last'}
              </span>
              {!isMarker && last.cueNumber && (
                <span className="font-mono font-bold tabular-nums">{last.cueNumber}</span>
              )}
              <span className="font-mono">{truncated}</span>
            </button>
          );
        })()}
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={() => setHelpOpen(true)}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          title="About / Help"
        >
          ?
        </button>
        <button
          onClick={() => setSanityOpen(true)}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          title="Pre-flight sanity check — scan the current scene + cue list for show-readiness issues (patch conflicts, dead sends, orphan channels, empty cue targets, …)"
        >
          Pre-Flight
        </button>
        <button
          onClick={() => setNotesOpen(true)}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          title="Browse all operator notes — channel/aux/bus/DCA annotations stored on this device only"
        >
          Notes{notesCount > 0 ? ` · ${notesCount}` : ''}
        </button>
        <button
          onClick={() => setFidelityOpen(true)}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          title="Round-trip fidelity check — verify that exporting this scene and re-importing it preserves every parameter"
        >
          Verify
        </button>
        <button
          onClick={undo}
          disabled={pastLen === 0}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider disabled:opacity-40 disabled:cursor-not-allowed"
          title={`Undo (${pastLen} step${pastLen === 1 ? '' : 's'})  •  ⌘Z`}
        >
          Undo
        </button>
        <button
          onClick={redo}
          disabled={futureLen === 0}
          className="px-2 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider disabled:opacity-40 disabled:cursor-not-allowed"
          title={`Redo (${futureLen} step${futureLen === 1 ? '' : 's'})  •  ⇧⌘Z`}
        >
          Redo
        </button>
        <button
          onClick={newScene}
          className="px-2 py-1 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
        >
          New
        </button>
        <button
          onClick={onImport}
          className="px-2 py-1 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
        >
          Import .scn
        </button>
        <button
          onClick={onExport}
          className="px-2 py-1 text-xs bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded uppercase tracking-wider"
        >
          Export .scn
        </button>
        <div className="w-px h-5 bg-console-700 mx-1" />
        <button
          onClick={onOpenProject}
          className="px-2 py-1 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
          title="Open a .mixme project bundle (library + cues + snippets + safes)"
        >
          Open Project
        </button>
        <button
          onClick={onSaveProject}
          className="px-2 py-1 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
          title="Save the entire show as a portable .mixme bundle"
        >
          Save Project
        </button>
        <input ref={fileRef} type="file" accept=".scn,text/plain" className="hidden" onChange={onFile} />
        <input
          ref={projectFileRef}
          type="file"
          accept=".mixme,.json,application/json"
          className="hidden"
          onChange={onProjectFile}
        />
      </div>
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
      <FidelityModal open={fidelityOpen} onClose={() => setFidelityOpen(false)} />
      <SanityModal open={sanityOpen} onClose={() => setSanityOpen(false)} />
      <NotesModal open={notesOpen} onClose={() => setNotesOpen(false)} />
    </header>
  );
}
