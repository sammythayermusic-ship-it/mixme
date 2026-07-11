// Recall preview modal — shows the diff a `recallSlot(slot)` would apply,
// taking the active recall filter (safes) into account, with Apply / Cancel
// buttons. Engineer-side safety net: catches "wired the wrong slot to the
// cue" or "this scene would unexpectedly stomp the live mix" *before* the
// recall fires, instead of after.
//
// Reuses the same `previewRecall` helper that smoke tests pin down, so the
// numbers in the modal can never disagree with what `recallSlot` will do.
// Rendering deliberately mirrors the DiffView body (group → table) but
// trimmed: no source pickers (the modal already knows both sides), no
// expand/collapse (small scope), no swap.

import { useEffect, useMemo } from 'react';
import { useStore } from '../../core/store';
import { previewRecall, type DiffKind } from '../../core/diff';

interface RecallPreviewModalProps {
  slot: number | null;
  onClose: () => void;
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

const KIND_ORDER: DiffKind[] = [
  'meta', 'channel', 'auxin', 'fxrtn', 'bus', 'matrix',
  'main', 'dca', 'fx', 'outputs', 'config',
];

export function RecallPreviewModal({ slot, onClose }: RecallPreviewModalProps) {
  const open = slot !== null;
  const library = useStore((s) => s.library);
  const current = useStore((s) => s.current);
  const recallFilter = useStore((s) => s.recallFilter);
  const recallSlot = useStore((s) => s.recallSlot);

  const target = open ? library.slots[slot] : null;

  // Esc closes — same pattern as SanityModal / HelpModal.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const summary = useMemo(() => {
    if (!target || !current) return null;
    return previewRecall(target, current, recallFilter);
  }, [target, current, recallFilter]);

  if (!open || !target || !summary) return null;

  function apply() {
    if (slot === null) return;
    recallSlot(slot);
    onClose();
  }

  const safesActive = recallFilter.enabled;

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#0c0c0d] border border-[#3a4659] rounded-md w-[720px] max-w-full max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-4 py-2.5 border-b border-[#1f2734]">
          <div className="flex items-center gap-3">
            <span
              className="text-[10px] font-bold tracking-[0.2em] uppercase px-2 py-0.5 rounded"
              style={{
                background: summary.identical ? '#3ddc84' : '#22d3ee',
                color: '#0a0c10',
              }}
            >
              {summary.identical ? 'NO-OP' : 'PREVIEW'}
            </span>
            <span className="text-[#e2e6ef] font-bold text-sm tracking-wide">
              Recall preview — Slot {String(slot).padStart(2, '0')} · {target.meta.name || '(unnamed)'}
            </span>
          </div>
          <button
            onClick={onClose}
            className="text-[#8993a6] hover:text-white text-lg leading-none px-2"
            type="button"
          >
            ×
          </button>
        </header>

        <div className="px-4 py-2.5 border-b border-[#1f2734] text-[11px] text-[#8993a6] flex items-center justify-between gap-3 flex-wrap">
          <span>
            {summary.identical
              ? 'This recall would not change the live edit buffer.'
              : `${summary.total} change${summary.total === 1 ? '' : 's'} across ${summary.byCategory.length} group${summary.byCategory.length === 1 ? '' : 's'}.`}
          </span>
          <span className="font-mono opacity-80">
            safes: {safesActive ? 'enabled' : 'bypassed'}
          </span>
        </div>

        <div className="flex-1 overflow-auto">
          {summary.identical ? (
            <div className="text-center py-12 px-4">
              <div className="text-3xl mb-2" style={{ color: '#3ddc84' }}>
                ✓
              </div>
              <p className="text-[13px] text-[#3ddc84] font-bold mb-1">
                Recall is a no-op.
              </p>
              <p className="text-[11px] text-[#8993a6] max-w-md mx-auto">
                Either this slot already matches the live edit buffer, or every
                difference is fully masked by the active recall safes. Applying
                the recall will leave parameters untouched (the slot index and
                meta still update).
              </p>
            </div>
          ) : (
            <div className="px-4 py-3 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] uppercase tracking-widest text-[#5a6577] mr-1">
                  by kind
                </span>
                {KIND_ORDER.map((k) => {
                  const count = summary.byKind[k] ?? 0;
                  if (count === 0) return null;
                  return (
                    <span
                      key={k}
                      className="px-2 py-0.5 text-[10px] uppercase tracking-wider border border-[#1f2734] rounded text-[#8993a6] bg-[#11151c]"
                      title={`${KIND_LABELS[k]}: ${count} change${count === 1 ? '' : 's'}`}
                    >
                      {KIND_LABELS[k]} <span className="font-mono opacity-80">{count}</span>
                    </span>
                  );
                })}
              </div>

              {summary.byCategory.map((group) => (
                <div
                  key={group.category}
                  className="border border-[#1f2734] rounded bg-[#0a0c10]"
                >
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-[#1f2734]">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-widest text-[#5a6577]">
                        {KIND_LABELS[group.kind]}
                      </span>
                      <span className="text-[12px] text-[#e2e6ef]">{group.category}</span>
                    </div>
                    <div className="text-[10px] text-[#5a6577]">
                      {group.entries.length} change{group.entries.length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[12px]">
                      <thead className="bg-[#0e1117] text-[#5a6577]">
                        <tr>
                          <th className="text-left font-normal px-3 py-1 w-1/3">Field</th>
                          <th className="text-left font-normal px-3 py-1 w-1/3">Now</th>
                          <th className="text-left font-normal px-3 py-1 w-1/3">After recall</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.entries.map((e, i) => (
                          <tr
                            key={i}
                            className={i % 2 === 0 ? 'bg-[#0c0e13]' : 'bg-transparent'}
                          >
                            <td className="px-3 py-1 text-[#a8b1c2]">{e.field}</td>
                            <td className="px-3 py-1 font-mono text-amber-300/90">{e.before}</td>
                            <td className="px-3 py-1 font-mono text-emerald-300/90">{e.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <footer className="px-4 py-2.5 border-t border-[#1f2734] flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3 py-1 text-[11px] uppercase tracking-wider bg-[#11151c] hover:bg-[#1a2030] border border-[#1f2734] rounded text-[#a8b1c2]"
            type="button"
          >
            Cancel
          </button>
          <button
            onClick={apply}
            className="px-3 py-1 text-[11px] uppercase tracking-wider bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded"
            type="button"
          >
            Apply Recall
          </button>
        </footer>
      </div>
    </div>
  );
}
