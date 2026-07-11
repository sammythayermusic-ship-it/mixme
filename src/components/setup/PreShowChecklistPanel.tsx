// Pre-show checklist panel — manual preflight surface that lives in Setup.
//
// Sits next to AgentSettingsPanel / FirmwarePicker / OscBridgePanel as a
// permanent operator-side configuration block, but unlike those it's a
// *running checklist*: items get ticked, the panel shows a progress bar, and
// "Reset" wipes the ticks for tonight's show without touching the items
// themselves.
//
// All persistence is delegated to core/preShowChecklist.ts. The component
// holds React state mirroring the persisted blob and writes through on every
// mutation — same pattern as AgentSettingsPanel for consistency.

import { useMemo, useState } from 'react';
import {
  addItem,
  clearChecks,
  deleteItem,
  formatLastReset,
  groupByCategory,
  loadChecklist,
  moveItem,
  progress,
  resetToDefaults,
  saveChecklist,
  toggleItem,
  updateItem,
  type ChecklistCategory,
  type ChecklistItem,
  type ChecklistState,
} from '../../core/preShowChecklist';

// Display friendly label for a possibly-empty category. Empty string is the
// sentinel for "uncategorized" — we still want to render it as a section but
// give it a humane heading.
function categoryLabel(c: ChecklistCategory): string {
  return c.trim() ? c.toUpperCase() : 'OTHER';
}

// A tiny progress bar — keeps the same Tailwind palette as the rest of Setup
// so it matches without pulling in a chart library.
function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="flex items-center gap-2">
      <div
        className="flex-1 h-1.5 rounded-full overflow-hidden"
        style={{ background: '#1f2734' }}
      >
        <div
          className="h-full rounded-full transition-[width] duration-200"
          style={{
            width: `${pct}%`,
            background:
              pct >= 100 ? '#22c55e' : pct >= 50 ? '#3b82f6' : '#f59e0b',
          }}
        />
      </div>
      <div className="text-[10px] font-mono text-console-300 w-12 text-right">
        {done}/{total}
      </div>
    </div>
  );
}

// One row in the list. Tap on the checkbox toggles it; the label/hint
// double-clicks to enter inline edit mode. Up/Down/Delete are revealed on
// hover so the resting view stays uncluttered.
function ChecklistRow({
  item,
  onToggle,
  onUpdate,
  onMoveUp,
  onMoveDown,
  onDelete,
  isFirst,
  isLast,
}: {
  item: ChecklistItem;
  onToggle: () => void;
  onUpdate: (patch: Partial<Pick<ChecklistItem, 'label' | 'hint' | 'category'>>) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  isFirst: boolean;
  isLast: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState(item.label);
  const [draftHint, setDraftHint] = useState(item.hint ?? '');
  const [draftCategory, setDraftCategory] = useState(item.category);

  function commit() {
    if (draftLabel.trim()) {
      onUpdate({ label: draftLabel, hint: draftHint, category: draftCategory });
    }
    setEditing(false);
  }
  function cancel() {
    setDraftLabel(item.label);
    setDraftHint(item.hint ?? '');
    setDraftCategory(item.category);
    setEditing(false);
  }

  if (editing) {
    return (
      <div className="bg-console-800 border border-accent-blue/60 rounded p-2 space-y-1.5">
        <input
          autoFocus
          value={draftLabel}
          onChange={(e) => setDraftLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') cancel();
          }}
          placeholder="Item label"
          className="w-full bg-console-900 border border-console-700 rounded px-2 py-1 text-xs text-console-100 focus:outline-none focus:border-accent-blue"
        />
        <input
          value={draftHint}
          onChange={(e) => setDraftHint(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') cancel();
          }}
          placeholder="Hint (optional)"
          className="w-full bg-console-900 border border-console-700 rounded px-2 py-1 text-[11px] text-console-200 focus:outline-none focus:border-accent-blue"
        />
        <div className="flex items-center gap-2">
          <input
            value={draftCategory}
            onChange={(e) => setDraftCategory(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') cancel();
            }}
            placeholder="Category"
            className="flex-1 bg-console-900 border border-console-700 rounded px-2 py-1 text-[11px] text-console-200 focus:outline-none focus:border-accent-blue"
          />
          <button
            onClick={commit}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-accent-blue text-white rounded hover:opacity-90"
          >
            Save
          </button>
          <button
            onClick={cancel}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 text-console-200 rounded hover:bg-console-600"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        'group flex items-start gap-2 px-2 py-1.5 rounded border transition ' +
        (item.done
          ? 'bg-console-800/40 border-transparent'
          : 'bg-console-800 border-console-700 hover:border-console-600')
      }
    >
      <button
        onClick={onToggle}
        aria-pressed={item.done}
        className={
          'mt-0.5 w-4 h-4 rounded border flex items-center justify-center text-[10px] shrink-0 transition ' +
          (item.done
            ? 'bg-accent-green border-accent-green text-console-950'
            : 'bg-console-900 border-console-600 hover:border-accent-blue')
        }
      >
        {item.done ? '✓' : ''}
      </button>
      <div
        className={
          'flex-1 min-w-0 cursor-pointer select-none ' +
          (item.done ? 'text-console-500 line-through' : 'text-console-100')
        }
        onDoubleClick={() => setEditing(true)}
        title="Double-click to edit"
      >
        <div className="text-xs leading-tight">{item.label}</div>
        {item.hint && (
          <div
            className={
              'text-[10px] mt-0.5 leading-tight ' +
              (item.done ? 'text-console-600' : 'text-console-400')
            }
          >
            {item.hint}
          </div>
        )}
      </div>
      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition">
        <button
          onClick={onMoveUp}
          disabled={isFirst}
          aria-label="Move up"
          className="px-1 text-console-400 hover:text-console-100 disabled:opacity-30 disabled:cursor-not-allowed text-xs leading-none"
        >
          ▲
        </button>
        <button
          onClick={onMoveDown}
          disabled={isLast}
          aria-label="Move down"
          className="px-1 text-console-400 hover:text-console-100 disabled:opacity-30 disabled:cursor-not-allowed text-xs leading-none"
        >
          ▼
        </button>
        <button
          onClick={() => setEditing(true)}
          aria-label="Edit"
          className="px-1 text-console-400 hover:text-accent-blue text-[10px] leading-none"
        >
          ✎
        </button>
        <button
          onClick={onDelete}
          aria-label="Delete"
          className="px-1 text-console-400 hover:text-accent-red text-[10px] leading-none"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

// Inline "add new item" form, collapsed to a button until the operator opens
// it. Keeps the panel quiet during normal use.
function AddItemForm({
  onAdd,
  knownCategories,
}: {
  onAdd: (label: string, category: string, hint: string) => void;
  knownCategories: string[];
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [hint, setHint] = useState('');
  const [category, setCategory] = useState(knownCategories[0] ?? '');

  function submit() {
    if (!label.trim()) return;
    onAdd(label, category, hint);
    setLabel('');
    setHint('');
    setOpen(false);
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="w-full text-[10px] uppercase tracking-widest text-console-400 border border-dashed border-console-700 rounded py-1.5 hover:text-console-100 hover:border-console-500 transition"
      >
        + Add item
      </button>
    );
  }
  return (
    <div className="bg-console-800 border border-accent-blue/60 rounded p-2 space-y-1.5">
      <input
        autoFocus
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Item label"
        className="w-full bg-console-900 border border-console-700 rounded px-2 py-1 text-xs text-console-100 focus:outline-none focus:border-accent-blue"
      />
      <input
        value={hint}
        onChange={(e) => setHint(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Hint (optional)"
        className="w-full bg-console-900 border border-console-700 rounded px-2 py-1 text-[11px] text-console-200 focus:outline-none focus:border-accent-blue"
      />
      <div className="flex items-center gap-2">
        <input
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') setOpen(false);
          }}
          placeholder="Category"
          list="preshow-cats"
          className="flex-1 bg-console-900 border border-console-700 rounded px-2 py-1 text-[11px] text-console-200 focus:outline-none focus:border-accent-blue"
        />
        <datalist id="preshow-cats">
          {knownCategories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <button
          onClick={submit}
          className="px-2 py-1 text-[10px] uppercase tracking-widest bg-accent-blue text-white rounded hover:opacity-90"
        >
          Add
        </button>
        <button
          onClick={() => setOpen(false)}
          className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 text-console-200 rounded hover:bg-console-600"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function PreShowChecklistPanel() {
  const [state, setState] = useState<ChecklistState>(() => loadChecklist());

  // Apply any state mutator and persist in one shot. Centralizing this here
  // keeps every action one line in the JSX without scattering save calls.
  function apply(next: ChecklistState) {
    setState(next);
    saveChecklist(next);
  }

  const groups = useMemo(() => groupByCategory(state), [state]);
  const stats = useMemo(() => progress(state), [state]);
  const knownCategories = useMemo(() => {
    const seen: string[] = [];
    for (const it of state.items) {
      if (it.category && !seen.includes(it.category)) seen.push(it.category);
    }
    return seen;
  }, [state]);

  function handleResetToDefaults() {
    if (!window.confirm('Replace your checklist with the default starter list?')) return;
    apply(resetToDefaults());
  }

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Pre-Show Checklist
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            Personal preflight — manual items the auto checks (Verify, Sanity, Rig Check) can't
            see. Tick as you go; reset between shows.
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="text-[10px] text-console-500 font-mono whitespace-nowrap">
            Last reset: {formatLastReset(state.lastResetAt)}
          </div>
          <button
            onClick={() => apply(clearChecks(state))}
            disabled={stats.done === 0}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 text-console-200 rounded hover:bg-console-600 disabled:opacity-40 disabled:cursor-not-allowed"
            title="Untick all items, keep the list"
          >
            Reset Ticks
          </button>
          <button
            onClick={handleResetToDefaults}
            className="px-2 py-1 text-[10px] uppercase tracking-widest bg-console-700 text-console-300 rounded hover:bg-console-600"
            title="Replace items with the curated default starter list"
          >
            Restore Defaults
          </button>
        </div>
      </div>

      <ProgressBar done={stats.done} total={stats.total} />

      {stats.complete && (
        <div className="bg-accent-green/15 border border-accent-green/40 rounded px-2 py-1 text-[11px] text-accent-green tracking-wide">
          ✓ All preflight items ticked — clear to call places.
        </div>
      )}

      {state.items.length === 0 ? (
        <div className="text-[11px] text-console-500 italic px-1">
          Checklist is empty. Add items below or restore the curated defaults.
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map(({ category, items }) => (
            <div key={category} className="space-y-1">
              <div className="text-[9px] uppercase tracking-[0.2em] text-console-500 font-semibold">
                {categoryLabel(category)}
              </div>
              <div className="space-y-1">
                {items.map((it) => {
                  // We need the item's index in the *flat* list to compute
                  // edge-of-list disabling, since moveItem operates on the
                  // global ordering rather than per-category.
                  const flatIdx = state.items.findIndex((x) => x.id === it.id);
                  return (
                    <ChecklistRow
                      key={it.id}
                      item={it}
                      isFirst={flatIdx === 0}
                      isLast={flatIdx === state.items.length - 1}
                      onToggle={() => apply(toggleItem(state, it.id))}
                      onUpdate={(patch) => apply(updateItem(state, it.id, patch))}
                      onMoveUp={() => apply(moveItem(state, it.id, -1))}
                      onMoveDown={() => apply(moveItem(state, it.id, 1))}
                      onDelete={() => apply(deleteItem(state, it.id))}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <AddItemForm
        knownCategories={knownCategories}
        onAdd={(label, category, hint) => apply(addItem(state, label, category, hint))}
      />
    </div>
  );
}
