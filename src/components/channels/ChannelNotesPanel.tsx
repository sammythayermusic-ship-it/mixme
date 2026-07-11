// Inspector-side notes panel.
//
// A self-contained editor that drops into any inspector (channel, aux, bus,
// matrix, main, DCA) and reads/writes against the channelNotes localStorage
// layer. We deliberately don't route this through the Zustand store: notes
// are operator-side state that's far less hot than fader / EQ writes, and
// keeping the data flow here means the panel works whether or not the
// store has been wired with a notes slice.
//
// UX:
//   - Title bar shows the element label and an "edited X ago" stamp.
//   - Textarea is committed on blur (or ⌘↵) — committing on every keystroke
//     would thrash localStorage and mask the operator's revision intent.
//   - "Clear" zeroes the note (which deletes it from storage thanks to the
//     setNote() empty-string contract) but only after a confirm. The confirm
//     is inline (a second click) rather than a modal — this is supposed to
//     be quick.
//   - Esc revives the saved value if the operator was mid-edit.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fmtUpdatedAt,
  getNote,
  setNote,
  subscribeNotesChanged,
  type NotesKind,
} from '../../core/channelNotes';

interface Props {
  kind: NotesKind;
  /** 1-based index for indexed kinds; ignored for main_st / main_m. */
  index?: number;
  /** Human-readable title shown above the editor. e.g. "Channel 04 – Kick In". */
  label: string;
  /** Optional placeholder shown when the textarea is empty. */
  placeholder?: string;
}

export function ChannelNotesPanel({ kind, index, label, placeholder }: Props) {
  // Live-loaded from storage on mount + any cross-tab change. We hold the
  // committed value separately from the in-progress draft so Esc can revert.
  const [committed, setCommitted] = useState<string>('');
  const [updatedAt, setUpdatedAt] = useState<number>(0);
  const [draft, setDraft] = useState<string>('');
  const [confirmingClear, setConfirmingClear] = useState(false);
  // Tick once a minute so the "edited X ago" stamp ages without a write.
  // Cheap — a single setInterval, no per-keystroke work.
  const [, setTick] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Re-read whenever the inspector switches to a different element.
  useEffect(() => {
    const note = getNote(kind, index);
    const t = note?.text ?? '';
    setCommitted(t);
    setDraft(t);
    setUpdatedAt(note?.updatedAt ?? 0);
    setConfirmingClear(false);
  }, [kind, index]);

  // Cross-tab refresh. Same-tab writes call refresh() directly; this only
  // catches a second editor window touching the same key.
  useEffect(() => {
    const refresh = () => {
      const note = getNote(kind, index);
      const t = note?.text ?? '';
      setCommitted((prev) => (prev === t ? prev : t));
      // Only stomp the draft if the operator isn't mid-edit. Otherwise we
      // could clobber what they're typing because of an unrelated cross-tab
      // touch elsewhere in the map.
      setDraft((d) => (d === committed ? t : d));
      setUpdatedAt(note?.updatedAt ?? 0);
    };
    return subscribeNotesChanged(refresh);
  }, [kind, index, committed]);

  // Tick every 30 seconds. We don't need higher resolution — the stamp
  // jumps in 1m increments after the first minute.
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const dirty = draft !== committed;

  const commit = useCallback(() => {
    if (!dirty) return;
    setNote(kind, index, draft);
    const note = getNote(kind, index);
    setCommitted(note?.text ?? '');
    setUpdatedAt(note?.updatedAt ?? 0);
  }, [kind, index, draft, dirty]);

  function revert() {
    setDraft(committed);
  }

  function clearNow() {
    setNote(kind, index, '');
    setDraft('');
    setCommitted('');
    setUpdatedAt(0);
    setConfirmingClear(false);
  }

  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      commit();
      textareaRef.current?.blur();
      return;
    }
    if (e.key === 'Escape' && dirty) {
      e.preventDefault();
      revert();
      textareaRef.current?.blur();
    }
  }

  const stamp = fmtUpdatedAt(updatedAt);

  return (
    <section className="bg-console-900 border border-console-700 rounded p-3">
      <header className="flex items-center gap-2 mb-2">
        <div className="text-[10px] uppercase tracking-widest text-console-400">
          Notes
        </div>
        <div className="text-[11px] text-console-300 font-mono truncate flex-1" title={label}>
          {label}
        </div>
        <div className="flex items-center gap-1.5">
          {stamp && !dirty && (
            <span
              className="text-[10px] text-console-500 italic"
              title={new Date(updatedAt).toLocaleString()}
            >
              edited {stamp}
            </span>
          )}
          {dirty && (
            <span className="text-[10px] uppercase tracking-widest text-amber-300">
              Unsaved
            </span>
          )}
          {dirty && (
            <button
              onClick={revert}
              className="text-[10px] uppercase tracking-widest text-console-300 hover:text-console-100 px-1.5 py-0.5"
              title="Revert to the last saved note (Esc)"
            >
              Revert
            </button>
          )}
          {dirty && (
            <button
              onClick={commit}
              className="text-[10px] uppercase tracking-widest text-accent-blue hover:underline px-1.5 py-0.5"
              title="Save (⌘↵ or blur)"
            >
              Save
            </button>
          )}
          {!dirty && committed.length > 0 && !confirmingClear && (
            <button
              onClick={() => setConfirmingClear(true)}
              className="text-[10px] uppercase tracking-widest text-console-400 hover:text-red-300 px-1.5 py-0.5"
              title="Delete this note"
            >
              Clear
            </button>
          )}
          {confirmingClear && (
            <>
              <span className="text-[10px] uppercase tracking-widest text-red-300">
                Sure?
              </span>
              <button
                onClick={clearNow}
                className="text-[10px] uppercase tracking-widest text-red-300 hover:text-red-200 px-1.5 py-0.5"
              >
                Yes
              </button>
              <button
                onClick={() => setConfirmingClear(false)}
                className="text-[10px] uppercase tracking-widest text-console-400 hover:text-console-200 px-1.5 py-0.5"
              >
                No
              </button>
            </>
          )}
        </div>
      </header>
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={onKey}
        placeholder={
          placeholder ??
          'Operator notes — visible only on this device.\n' +
          'e.g. "mic broken — replace before next show"\n' +
          '⌘↵ to save · Esc to revert'
        }
        spellCheck={false}
        rows={3}
        className="w-full bg-console-950 border border-console-700 rounded px-2 py-1.5 text-[12px] font-mono text-console-100 focus:outline-none focus:border-accent-blue placeholder:text-console-600 resize-y min-h-[3.5rem]"
      />
      <div className="mt-1 flex items-center justify-between text-[10px] text-console-500">
        <span>
          Notes are stored on this device only — they don't ship with the .scn export.
        </span>
        <span className="font-mono">
          {draft.length} char{draft.length === 1 ? '' : 's'}
        </span>
      </div>
    </section>
  );
}
