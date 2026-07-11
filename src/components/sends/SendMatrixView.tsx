// Send Matrix view — every input source's sends to every bus, on one screen.
//
// Real-world workflow: monitor engineers and FOH engineers writing a
// monitor mix want a single grid that answers "who's feeding MIX 3 and at
// what level?" The Channels tab's SendsPanel has the per-source view; the
// inverse — sources × buses — is what fits on a clipboard or tablet for
// soundcheck.
//
// All matrix construction and exporting lives in core/sendMatrix.ts (pure
// module, smoke tested). The view is read-only at the cell level: cells
// don't open inline editors. Clicking a row jumps to the Channels tab
// with that source selected — same dispatch pattern as StageView.

import { useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import {
  applySendMatrixFilters,
  buildSendMatrix,
  fader01ToDbApprox,
  formatSendMatrixCsv,
  formatSendMatrixText,
  type SendMatrix,
  type SendMatrixCell,
  type SendMatrixRow,
  type SendMatrixSourceKind,
} from '../../core/sendMatrix';
import { colorHex } from '../common/colors';

// ---------------------------------------------------------------------------
// Cell rendering helpers
// ---------------------------------------------------------------------------

/**
 * Map a 0..1 fader to a heatmap color. Three tiers:
 *   - level <= 0 (or off)  → empty cell, no fill
 *   - 0 < db < 0           → muted blue (below unity)
 *   - db >= 0              → warmer yellow / amber (at or above unity)
 *
 * The intensity is keyed off the dB value, not the raw fader, so the
 * gradient feels linear to the engineer's ear: −60 dB looks much softer
 * than −20 dB.
 */
function cellColor(level: number, on: boolean): { bg: string; fg: string } {
  if (!on || level <= 0) return { bg: 'transparent', fg: '#475569' };
  const db = fader01ToDbApprox(level);
  // Normalize -90..+10 → 0..1 so we can drive HSL lightness predictably.
  const norm = Math.max(0, Math.min(1, (db + 60) / 70));
  if (db >= 0) {
    // At-or-above unity → amber. Hot-pink for the +5 / +10 ceiling so an
    // accidental over-unity send catches the eye.
    const lightness = db >= 5 ? 56 : 48;
    return { bg: `hsl(40, 90%, ${lightness}%)`, fg: '#0a0c10' };
  }
  // Below unity → blue gradient. Lightness scales with `norm`.
  const lightness = 18 + Math.round(norm * 32);
  return { bg: `hsl(220, 70%, ${lightness}%)`, fg: '#e2e6ef' };
}

/** Compact dB string for matrix cells — fits inside a 36px-wide cell. */
function fmtCellDb(level: number): string {
  if (level <= 0) return '−∞';
  const db = fader01ToDbApprox(level);
  if (db <= -89.5) return '−∞';
  if (db <= -10) return db.toFixed(0);
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

/** Same scale, but for the row's own master fader header. */
function fmtRowDb(fader: number): string {
  if (fader <= 0) return '−∞';
  const db = fader01ToDbApprox(fader);
  if (db <= -89.5) return '−∞';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

const KIND_OPTIONS: ReadonlyArray<{ id: SendMatrixSourceKind; label: string }> = [
  { id: 'channel', label: 'Channels' },
  { id: 'auxin',   label: 'Aux Ins' },
  { id: 'fxrtn',   label: 'FX Rtn' },
];

export function SendMatrixView() {
  const scene = useStore((s) => s.current);
  const selectRef = useStore((s) => s.selectRef);
  const setView = useStore((s) => s.setView);
  const sceneName = useStore((s) => s.current.meta.name);

  // Build the matrix once per scene mutation. The constructor is cheap
  // (~32+16 sources × 16 buses ≈ 768 cells) but we still memoize so an
  // unrelated re-render doesn't repeat the walk.
  const matrix = useMemo(() => buildSendMatrix(scene), [scene]);

  // Toolbar filter state — kept local because the operator's filter is
  // a per-session intent (matches the StageView pattern).
  const [query, setQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [hasSendsOnly, setHasSendsOnly] = useState(false);
  const [enabledKinds, setEnabledKinds] = useState<Record<SendMatrixSourceKind, boolean>>({
    channel: true,
    auxin: true,
    fxrtn: true,
  });
  const [actionToast, setActionToast] = useState<string | null>(null);

  const kinds = useMemo(
    () =>
      (Object.keys(enabledKinds) as SendMatrixSourceKind[]).filter(
        (k) => enabledKinds[k]
      ),
    [enabledKinds]
  );

  const filteredMatrix = useMemo(
    () =>
      applySendMatrixFilters(matrix, {
        query,
        activeOnly,
        hasSendsOnly,
        kinds,
      }),
    [matrix, query, activeOnly, hasSendsOnly, kinds]
  );

  function jumpToRow(row: SendMatrixRow) {
    selectRef({ kind: row.kind, index: row.index });
    setView('channels');
  }

  function flashToast(label: string) {
    setActionToast(label);
    window.setTimeout(() => {
      setActionToast((current) => (current === label ? null : current));
    }, 1800);
  }

  async function copyTextToClipboard() {
    const title = `Send Matrix${sceneName ? ` — ${sceneName}` : ''}`;
    const text = formatSendMatrixText(filteredMatrix, { title });
    try {
      await navigator.clipboard.writeText(text);
      flashToast('Copied');
    } catch {
      // Same fallback as StageView — non-https contexts disable the
      // Clipboard API but execCommand still works.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        flashToast('Copied');
      } catch {
        flashToast('Copy failed');
      }
      document.body.removeChild(ta);
    }
  }

  function downloadCsv() {
    const text = formatSendMatrixCsv(filteredMatrix);
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `mixme-send-matrix-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    flashToast('Downloaded');
  }

  const queryActive = query.trim().length > 0;
  const filterActive =
    queryActive ||
    activeOnly ||
    hasSendsOnly ||
    kinds.length < KIND_OPTIONS.length;

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-console-900">
      {/* Header — show summary counts (totals are unfiltered; filtered count
          is shown only when filters are active). */}
      <header
        className="px-6 py-3 border-b flex items-center gap-6"
        style={{ borderColor: '#1f2734' }}
      >
        <h1 className="text-sm font-bold uppercase tracking-[0.2em] text-console-200">
          Send Matrix
        </h1>
        <div className="flex items-center gap-4 text-[11px] text-console-400">
          <span>
            <strong className="text-console-100 font-mono text-sm mr-1.5">
              {matrix.rows.length}
            </strong>
            sources
          </span>
          <span>
            <strong className="text-emerald-300 font-mono text-sm mr-1.5">
              {matrix.totalActiveSends}
            </strong>
            live sends
          </span>
          {filterActive && (
            <span title="Counts above are for the full scene; the grid below is filtered.">
              <strong className="text-console-100 font-mono text-sm mr-1.5">
                {filteredMatrix.rows.length}
              </strong>
              shown •{' '}
              <strong className="text-console-100 font-mono text-sm mr-1.5">
                {filteredMatrix.totalActiveSends}
              </strong>
              live
            </span>
          )}
          <span className="ml-auto text-console-500 italic">
            Click a row to jump to that source's editor.
          </span>
        </div>
      </header>

      {/* Toolbar — search, source-kind toggles, active filters, exports. */}
      <div
        className="px-6 py-2 border-b flex items-center gap-3 bg-console-900/60 flex-wrap"
        style={{ borderColor: '#1f2734' }}
      >
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or row #…"
          aria-label="Filter send matrix rows by name or index"
          className={
            'w-64 px-2 py-1 text-[11px] bg-console-800 border rounded ' +
            'text-console-100 placeholder:text-console-500 ' +
            'focus:outline-none focus:border-console-400 ' +
            'border-console-700'
          }
        />
        <div className="flex items-center gap-1.5 border border-console-700 bg-console-800 rounded p-0.5">
          {KIND_OPTIONS.map((opt) => {
            const active = enabledKinds[opt.id];
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  setEnabledKinds((prev) => ({ ...prev, [opt.id]: !prev[opt.id] }))
                }
                title={
                  active
                    ? `Hide ${opt.label.toLowerCase()}`
                    : `Show ${opt.label.toLowerCase()}`
                }
                className={
                  'px-2 py-0.5 text-[10px] uppercase tracking-wider rounded transition ' +
                  (active
                    ? 'bg-console-700 text-console-100 font-semibold'
                    : 'bg-transparent text-console-500 hover:text-console-300')
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-console-300 cursor-pointer">
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => setActiveOnly(e.target.checked)}
            className="accent-emerald-500"
          />
          Active sources
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-console-300 cursor-pointer">
          <input
            type="checkbox"
            checked={hasSendsOnly}
            onChange={(e) => setHasSendsOnly(e.target.checked)}
            className="accent-emerald-500"
          />
          Has sends
        </label>
        {filterActive && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setActiveOnly(false);
              setHasSendsOnly(false);
              setEnabledKinds({ channel: true, auxin: true, fxrtn: true });
            }}
            className="text-[11px] text-console-400 hover:text-console-100 underline underline-offset-2"
          >
            Clear filters
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {actionToast && (
            <span
              className="text-[11px] text-emerald-300 font-medium"
              role="status"
              aria-live="polite"
            >
              {actionToast}
            </span>
          )}
          <button
            type="button"
            onClick={copyTextToClipboard}
            disabled={filteredMatrix.rows.length === 0}
            title="Copy a paste-ready text block of the visible rows to the clipboard."
            className={
              'px-2.5 py-1 text-[11px] rounded border ' +
              'bg-console-800 border-console-600 text-console-100 ' +
              'hover:bg-console-700 disabled:opacity-50 disabled:cursor-not-allowed'
            }
          >
            Copy text
          </button>
          <button
            type="button"
            onClick={downloadCsv}
            disabled={filteredMatrix.rows.length === 0}
            title="Download a spreadsheet-friendly CSV of the visible rows."
            className={
              'px-2.5 py-1 text-[11px] rounded border ' +
              'bg-console-800 border-console-600 text-console-100 ' +
              'hover:bg-console-700 disabled:opacity-50 disabled:cursor-not-allowed'
            }
          >
            Download CSV
          </button>
        </div>
      </div>

      {/* Grid */}
      <div className="flex-1 overflow-auto">
        {filteredMatrix.rows.length === 0 ? (
          filterActive ? <FilteredEmptyState /> : <EmptyState />
        ) : (
          <Grid matrix={filteredMatrix} onJump={jumpToRow} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------

interface GridProps {
  matrix: SendMatrix;
  onJump: (row: SendMatrixRow) => void;
}

function Grid({ matrix, onJump }: GridProps) {
  // Sticky-row header for the source label, sticky-column header for the
  // bus list. CSS grid keeps this readable; we don't need a virtual list
  // because the worst case is 48 rows (32 ch + 8 aux + 8 fx) × 16 cols ≈
  // 768 cells.
  const cellWidth = 56;
  const labelWidth = 220;
  const cols = matrix.buses.length;
  const gridTemplate = `${labelWidth}px repeat(${cols}, ${cellWidth}px)`;

  return (
    <div className="p-4">
      <div className="inline-block min-w-full">
        {/* Column header row */}
        <div
          className="grid sticky top-0 z-20"
          style={{
            gridTemplateColumns: gridTemplate,
            background: 'linear-gradient(180deg, #0d1015 0%, #0a0c10 100%)',
          }}
        >
          <div className="px-3 py-2 text-[10px] uppercase tracking-widest text-console-500 font-bold border-b border-r border-console-700">
            Source
          </div>
          {matrix.buses.map((bus, i) => (
            <div
              key={bus.index}
              className="px-1 py-2 text-center border-b border-r border-console-700"
              style={{ borderTop: `2px solid ${colorHex(bus.color)}` }}
              title={`${bus.name} — ${matrix.busActiveCounts[i]} active sends`}
            >
              <div className="text-[10px] uppercase tracking-wider text-console-300 font-bold">
                MIX {bus.index}
              </div>
              <div className="text-[10px] text-console-400 truncate">
                {bus.name}
              </div>
              <div className="text-[9px] font-mono text-console-500 mt-0.5">
                {matrix.busActiveCounts[i]}
              </div>
            </div>
          ))}
        </div>

        {/* Body rows */}
        {matrix.rows.map((row) => (
          <Row key={`${row.kind}-${row.index}`} row={row} onJump={onJump} gridTemplate={gridTemplate} />
        ))}
      </div>
    </div>
  );
}

interface RowProps {
  row: SendMatrixRow;
  onJump: (row: SendMatrixRow) => void;
  gridTemplate: string;
}

function Row({ row, onJump, gridTemplate }: RowProps) {
  const isLive = !row.muted && row.fader > 0;
  return (
    <div
      className="grid border-b border-console-800 hover:bg-console-800/30 transition"
      style={{ gridTemplateColumns: gridTemplate }}
    >
      <button
        type="button"
        onClick={() => onJump(row)}
        title={`Jump to ${kindWordForTitle(row.kind)} ${row.index} editor`}
        className={
          'flex items-center gap-2 px-3 py-1.5 text-left border-r border-console-800 ' +
          'hover:bg-console-700/50 transition ' +
          (row.muted ? 'opacity-60' : '')
        }
        style={{ boxShadow: `inset 4px 0 0 0 ${colorHex(row.color)}` }}
      >
        <span className="font-mono text-[10px] text-console-500 w-12 flex-shrink-0">
          {kindShortLabel(row.kind, row.index)}
        </span>
        <span className="flex-1 truncate text-[11px] text-console-100 font-medium">
          {row.name}
        </span>
        <span
          className={
            'font-mono text-[10px] ' +
            (isLive ? 'text-emerald-300' : 'text-console-500')
          }
          title="Source's master fader level"
        >
          {row.muted ? 'MUTE' : `${fmtRowDb(row.fader)} dB`}
        </span>
        <span
          className="font-mono text-[10px] text-console-500"
          title="Number of live sends from this source"
        >
          ×{row.activeSendCount}
        </span>
      </button>
      {row.sends.map((cell) => (
        <Cell key={cell.bus} cell={cell} />
      ))}
    </div>
  );
}

interface CellProps {
  cell: SendMatrixCell;
}

function Cell({ cell }: CellProps) {
  const live = cell.on && cell.level > 0;
  const { bg, fg } = cellColor(cell.level, cell.on);
  return (
    <div
      className="border-r border-b border-console-800 flex items-center justify-center text-[10px] font-mono"
      style={{ background: bg, color: fg }}
      title={
        cell.on
          ? `MIX ${cell.bus}: ${fmtCellDb(cell.level)} dB (${cell.tap})`
          : `MIX ${cell.bus}: off`
      }
    >
      {!cell.on ? (
        <span className="text-console-700">·</span>
      ) : live ? (
        fmtCellDb(cell.level)
      ) : (
        // On but at floor — operator wired the routing but pulled the
        // level. Surface it as a faint dash so it isn't confused with off.
        <span className="text-console-500">−∞</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

function kindWordForTitle(kind: SendMatrixSourceKind): string {
  switch (kind) {
    case 'channel': return 'channel';
    case 'auxin':   return 'aux input';
    case 'fxrtn':   return 'FX return';
  }
}

function kindShortLabel(kind: SendMatrixSourceKind, index: number): string {
  const idx = String(index).padStart(2, '0');
  switch (kind) {
    case 'channel': return `CH ${idx}`;
    case 'auxin':   return `AUX ${idx}`;
    case 'fxrtn':   return `FX ${idx}`;
  }
}

function EmptyState() {
  return (
    <div className="flex h-full items-center justify-center text-console-500 text-sm p-12">
      No sources to display.
    </div>
  );
}

function FilteredEmptyState() {
  return (
    <div className="flex h-full items-center justify-center text-console-500 text-sm p-12">
      No sources match your filters.
    </div>
  );
}
