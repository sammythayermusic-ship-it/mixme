// Notes browser modal — at-a-glance view of every operator note in the
// library, with click-through navigation to the inspector for the noted
// element. Surfaced from the Header's Notes badge.
//
// The modal is read-only here (the editor lives in each inspector's
// embedded panel). What we add on top:
//   - Search across labels + body text
//   - Per-row "Reveal" affordance that selects the element + jumps to the
//     right tab (Channels / Buses / etc.)
//   - "Forget all notes" with a confirm — handy after a tour wraps up
//   - Export / import a JSON bundle so notes can travel between machines
//   - Stamp showing how many notes exist & last edit time
//
// Implementation note: rather than route this through the Zustand store, we
// re-read the localStorage layer on open and after every mutation. The list
// is small (typically <30 notes) so the cost is negligible, and we side-
// step having to widen the store API for a feature that's strictly
// operator-side state.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import {
  clearAllNotes,
  countNotes,
  describeNoteKey,
  fmtUpdatedAt,
  formatNotesBundle,
  loadNotes,
  mergeNotes,
  notesBundleFilename,
  parseNoteKey,
  parseNotesBundle,
  setNote,
  sortNoteKeys,
  type NotesMap,
} from '../../core/channelNotes';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function NotesModal({ open, onClose }: Props) {
  const setView = useStore((s) => s.setView);
  const selectRef = useStore((s) => s.selectRef);
  const channels = useStore((s) => s.current.channels);
  const auxIns = useStore((s) => s.current.auxIns);
  const fxReturns = useStore((s) => s.current.fxReturns);
  const buses = useStore((s) => s.current.buses);
  const matrices = useStore((s) => s.current.matrices);
  const dcas = useStore((s) => s.current.dcas);

  const [notes, setNotes] = useState<NotesMap>({});
  const [query, setQuery] = useState('');
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Re-read on open. We deliberately don't subscribe to storage events
  // here — the embedded panels do that, and re-rendering the modal on
  // every keystroke in another tab would be jumpy.
  useEffect(() => {
    if (!open) return;
    setNotes(loadNotes());
    setConfirmingClear(false);
    setToast(null);
  }, [open]);

  // Esc closes the modal. We handle it locally rather than rely on the
  // backdrop click because the operator commonly tabs through the search
  // field and Esc should clear the *modal*, not just blur the input.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Auto-clear toast after 2.5s — same convention as AgentBar.
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2500);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Resolve the live name of an element so the row can show
  // "Channel 04 – Kick In" instead of just "Channel 04". Lookup is cheap
  // — current scene is already in memory.
  function nameFor(key: string): string {
    const parsed = parseNoteKey(key);
    const base = describeNoteKey(key);
    if (!parsed) return base;
    const idx = parsed.index ?? 0;
    let live: string | undefined;
    switch (parsed.kind) {
      case 'channel': live = channels[idx - 1]?.config.name; break;
      case 'auxin':   live = auxIns[idx - 1]?.config.name; break;
      case 'fxrtn':   live = fxReturns[idx - 1]?.config.name; break;
      case 'bus':     live = buses[idx - 1]?.config.name; break;
      case 'matrix':  live = matrices[idx - 1]?.config.name; break;
      case 'dca':     live = dcas[idx - 1]?.config.name; break;
      default: live = undefined;
    }
    return live ? `${base} – ${live}` : base;
  }

  // Selecting a note row jumps to the right tab and selects the element.
  // Channels / aux / fx returns share the Channels tab; buses / matrices
  // / main / DCAs share the Buses tab. The inspector then shows our notes
  // panel inline.
  function reveal(key: string) {
    const parsed = parseNoteKey(key);
    if (!parsed) return;
    selectRef({ kind: parsed.kind, index: parsed.index });
    if (
      parsed.kind === 'channel' ||
      parsed.kind === 'auxin' ||
      parsed.kind === 'fxrtn'
    ) {
      setView('channels');
    } else {
      setView('buses');
    }
    onClose();
  }

  function deleteOne(key: string) {
    const parsed = parseNoteKey(key);
    if (!parsed) return;
    setNote(parsed.kind, parsed.index, '');
    setNotes(loadNotes());
  }

  function clearAll() {
    clearAllNotes();
    setNotes({});
    setConfirmingClear(false);
    setToast('Cleared every note.');
  }

  function exportBundle() {
    const text = formatNotesBundle(notes);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = notesBundleFilename();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setToast(`Exported ${Object.keys(notes).length} note${Object.keys(notes).length === 1 ? '' : 's'}.`);
  }

  function pickImport() {
    fileInputRef.current?.click();
  }
  async function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = ''; // allow re-import
    if (!f) return;
    try {
      const text = await f.text();
      const parsed = parseNotesBundle(text);
      if ('error' in parsed) {
        setToast(`Import failed: ${parsed.error}`);
        return;
      }
      const result = mergeNotes(loadNotes(), parsed.notes);
      // Persist the merged map directly so we don't lose timestamps. Easiest
      // path is to rewrite each entry through setNote — but setNote stamps
      // a fresh updatedAt, which would clobber the imported timestamps. We
      // instead poke localStorage from here. The API surface stays clean:
      // mergeNotes is the public path; setNote is a per-element editor.
      try {
        window.localStorage.setItem(
          'mixme.channelNotes.v1',
          JSON.stringify(result.merged)
        );
      } catch {
        /* swallow */
      }
      setNotes(result.merged);
      setToast(
        `Imported. Added ${result.added}, replaced ${result.replaced}, kept ${result.kept}.`
      );
    } catch (err) {
      setToast(`Import failed: ${(err as Error).message}`);
    }
  }

  // Search filters labels (resolved name) AND body text. Case-insensitive.
  // We sort the keys with the canonical kind-then-index ordering so the
  // list reads top-down the same way the console does.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = sortNoteKeys(Object.keys(notes));
    if (!q) return sorted;
    return sorted.filter((k) => {
      const name = nameFor(k).toLowerCase();
      const body = (notes[k]?.text ?? '').toLowerCase();
      return name.includes(q) || body.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, query, channels, auxIns, fxReturns, buses, matrices, dcas]);

  if (!open) return null;

  const total = Object.keys(notes).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-console-900 border border-console-700 rounded-lg shadow-2xl w-full max-w-2xl max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-console-700">
          <div className="text-base font-bold text-console-100">Notes</div>
          <span className="text-[10px] uppercase tracking-widest text-console-400">
            {total} stored
          </span>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search labels or body…"
            className="flex-1 ml-2 bg-console-950 border border-console-700 rounded px-2 py-1 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue placeholder:text-console-600"
          />
          <button
            onClick={pickImport}
            className="text-[10px] uppercase tracking-widest text-console-300 hover:text-console-100 hover:underline"
            title="Import a notes bundle (JSON). Newer notes win on collision."
          >
            Import
          </button>
          <button
            onClick={exportBundle}
            disabled={total === 0}
            className="text-[10px] uppercase tracking-widest text-console-300 hover:text-console-100 hover:underline disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
            title="Download a JSON bundle of every note"
          >
            Export
          </button>
          {!confirmingClear && total > 0 && (
            <button
              onClick={() => setConfirmingClear(true)}
              className="text-[10px] uppercase tracking-widest text-console-400 hover:text-red-300 hover:underline"
              title="Delete every note on this device"
            >
              Forget all
            </button>
          )}
          {confirmingClear && (
            <>
              <span className="text-[10px] uppercase tracking-widest text-red-300">
                Sure?
              </span>
              <button
                onClick={clearAll}
                className="text-[10px] uppercase tracking-widest text-red-300 hover:text-red-200"
              >
                Forget {total}
              </button>
              <button
                onClick={() => setConfirmingClear(false)}
                className="text-[10px] uppercase tracking-widest text-console-400 hover:text-console-200"
              >
                Cancel
              </button>
            </>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={onImportFile}
          />
        </div>

        {toast && (
          <div className="px-4 py-2 text-xs text-emerald-300 border-b border-console-800 bg-console-950/60">
            {toast}
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {total === 0 ? (
            <div className="p-6 text-center text-xs text-console-400">
              <div className="text-[11px] uppercase tracking-widest mb-2 text-console-500">
                No notes yet
              </div>
              <div>
                Open any inspector (Channels, Buses, FX returns, …) and the
                Notes panel will let you scribble per-strip annotations that
                stay on this device.
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-6 text-center text-xs text-console-400">
              No notes match <span className="font-mono text-console-200">"{query}"</span>.
            </div>
          ) : (
            <ul className="divide-y divide-console-800">
              {filtered.map((key) => {
                const n = notes[key];
                const stamp = fmtUpdatedAt(n.updatedAt);
                return (
                  <li
                    key={key}
                    className="px-4 py-3 hover:bg-console-800 group flex items-start gap-3"
                  >
                    <button
                      onClick={() => reveal(key)}
                      className="flex-1 text-left min-w-0"
                      title="Reveal in inspector"
                    >
                      <div className="flex items-center gap-2">
                        <div className="text-xs font-bold text-console-100 truncate">
                          {nameFor(key)}
                        </div>
                        {stamp && (
                          <span
                            className="text-[10px] text-console-500 italic shrink-0"
                            title={new Date(n.updatedAt).toLocaleString()}
                          >
                            {stamp}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-console-300 font-mono whitespace-pre-wrap break-words mt-0.5">
                        {n.text}
                      </div>
                    </button>
                    <div className="flex flex-col items-end gap-1 opacity-0 group-hover:opacity-100">
                      <button
                        onClick={() => reveal(key)}
                        className="text-[10px] uppercase tracking-widest text-accent-blue hover:underline"
                        title="Open the inspector for this strip"
                      >
                        Reveal
                      </button>
                      <button
                        onClick={() => deleteOne(key)}
                        className="text-[10px] uppercase tracking-widest text-red-300 hover:text-red-200 hover:underline"
                        title="Delete just this note"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center px-4 py-2 border-t border-console-700 text-[10px] text-console-500 uppercase tracking-widest">
          <span>Notes stay on this device — they don't ship with the .scn export.</span>
          <span className="ml-auto">Esc close</span>
        </div>
      </div>
    </div>
  );
}
