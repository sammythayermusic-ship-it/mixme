// Compatibility Check view.
//
// Real-world workflow: the engineer exports a scene from a real M32R via USB,
// drops the .scn here, and gets a scoreboard answering "would this scene
// survive a round-trip through MixMe?". Until we've run this against a real
// firmware export the writer's console-compatibility is a hypothesis. This
// view is the test bench that converts the hypothesis into a signed-off
// scoreboard plus a punch list of any deltas to investigate.
//
// Self-contained: drag a file in, the report renders below. No store changes,
// no network, no scene library mutation — running compat doesn't touch the
// edit buffer or the library.
//
// Two ways to load a reference:
//   1. Drag-drop / file picker — what an engineer actually does
//   2. "Use current edit buffer as reference" — handy synthetic sanity check
//      that proves the writer is idempotent (write → parse → write should be
//      byte-identical to the first write)
//
// Output is grouped by mixer-block prefix (Header → Config → Channels → …)
// with a colored badge per delta kind. Filter chips along the top let the
// engineer narrow to just the alarming kinds (value-mismatch and missing)
// while ignoring the cosmetic ones (order-mismatch on passthrough lines,
// numeric-format conventions).

import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import {
  groupDeltasByPrefix,
  runCompat,
  type CompatDelta,
  type CompatDeltaKind,
  type CompatReport,
} from '../../core/compat';
import { writeScene } from '../../core/writer';

// Color/label for each delta kind. Keep these as a flat record so the UI can
// iterate the legend without hand-listing kinds twice.
const KIND_META: Record<CompatDeltaKind, { label: string; color: string; severity: number }> = {
  'value-mismatch':    { label: 'Value mismatch',     color: '#ef4444', severity: 3 },
  'missing-in-reemit': { label: 'Missing in re-emit', color: '#f97316', severity: 3 },
  'added-in-reemit':   { label: 'Added in re-emit',   color: '#f59e0b', severity: 2 },
  'numeric-format':    { label: 'Numeric format',     color: '#eab308', severity: 1 },
  'order-mismatch':    { label: 'Order',              color: '#8b5cf6', severity: 1 },
  'header-diff':       { label: 'Header',             color: '#06b6d4', severity: 2 },
  'passthrough-only':  { label: 'Passthrough',        color: '#64748b', severity: 0 },
};

// Filter-chip display order — most-alarming first so the engineer's eye lands
// on what matters before the cosmetic stuff.
const KIND_ORDER: CompatDeltaKind[] = [
  'value-mismatch',
  'missing-in-reemit',
  'added-in-reemit',
  'numeric-format',
  'order-mismatch',
  'header-diff',
  'passthrough-only',
];

export function CompatView() {
  const current = useStore((s) => s.current);

  const [refText, setRefText] = useState<string | null>(null);
  const [refName, setRefName] = useState<string>('');
  const [report, setReport] = useState<CompatReport | null>(null);
  const [activeKinds, setActiveKinds] = useState<Set<CompatDeltaKind>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dragHover, setDragHover] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  function loadFromText(text: string, name: string) {
    setErrorMsg(null);
    try {
      const r = runCompat(text);
      setRefText(text);
      setRefName(name);
      setReport(r);
      // Reset filters so the new report shows everything.
      setActiveKinds(new Set());
      setCollapsed(new Set());
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
      setReport(null);
    }
  }

  async function onFileChosen(file: File | null) {
    if (!file) return;
    const text = await file.text();
    loadFromText(text, file.name);
  }

  function onDrop(ev: React.DragEvent<HTMLDivElement>) {
    ev.preventDefault();
    setDragHover(false);
    const file = ev.dataTransfer.files?.[0];
    if (file) onFileChosen(file);
  }

  function loadFromEditBuffer() {
    const text = writeScene(current);
    loadFromText(text, '⟨edit buffer⟩');
  }

  function clear() {
    setRefText(null);
    setRefName('');
    setReport(null);
    setActiveKinds(new Set());
    setErrorMsg(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  function toggleKind(k: CompatDeltaKind) {
    setActiveKinds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function toggleGroup(prefix: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) next.delete(prefix);
      else next.add(prefix);
      return next;
    });
  }

  // Filter the delta list before grouping so empty groups disappear.
  const filteredDeltas = useMemo(() => {
    if (!report) return [];
    if (activeKinds.size === 0) return report.deltas;
    return report.deltas.filter((d) => activeKinds.has(d.kind));
  }, [report, activeKinds]);

  const groups = useMemo(() => groupDeltasByPrefix(filteredDeltas), [filteredDeltas]);

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---- Header / intro ---- */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-400">
            Compatibility Check
          </div>
          <div className="text-sm text-console-200">
            Round-trip a real M32R-exported <code>.scn</code> through MixMe and
            see what survives byte-for-byte.
          </div>
        </div>
        <div className="text-[11px] text-console-400">
          {report
            ? `${report.refLines} ref line${report.refLines === 1 ? '' : 's'} → ${report.reemitLines} re-emit line${report.reemitLines === 1 ? '' : 's'}`
            : 'Drop a .scn file below'}
        </div>
      </div>

      {/* ---- Reference picker ---- */}
      {!report && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragHover(true);
          }}
          onDragLeave={() => setDragHover(false)}
          onDrop={onDrop}
          className={
            'border-2 border-dashed rounded-md p-8 text-center transition ' +
            (dragHover
              ? 'border-[#3b82f6] bg-[#0f1623]'
              : 'border-[#2a3344] bg-[#0c1018] hover:border-[#3a4759]')
          }
        >
          <div className="text-sm text-console-200 mb-3">
            Drop a <code>.scn</code> file here, or
          </div>
          <div className="flex justify-center gap-2 flex-wrap">
            <button
              onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 text-xs bg-console-700 hover:bg-console-600 border border-console-500 rounded uppercase tracking-wider"
            >
              Browse…
            </button>
            <button
              onClick={loadFromEditBuffer}
              className="px-3 py-1.5 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
              title="Use the current edit buffer as the reference. Round-trip should be byte-identical — a quick sanity check on the parser/writer."
            >
              Use current edit buffer
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".scn,text/plain"
            className="hidden"
            onChange={(e) => onFileChosen(e.target.files?.[0] ?? null)}
          />
          {errorMsg && (
            <div className="mt-3 text-xs text-red-400">Error: {errorMsg}</div>
          )}
        </div>
      )}

      {/* ---- Report ---- */}
      {report && (
        <>
          <ScoreboardCard report={report} refName={refName} onClear={clear} />

          {/* Filter chips */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[10px] uppercase tracking-widest text-console-400 mr-1">
              Filter
            </span>
            {KIND_ORDER.map((k) => {
              const meta = KIND_META[k];
              const n = report.counts[k];
              const active = activeKinds.has(k);
              const dim = n === 0;
              return (
                <button
                  key={k}
                  onClick={() => toggleKind(k)}
                  disabled={dim}
                  className={
                    'px-2 py-0.5 text-[11px] rounded border ' +
                    (active
                      ? 'border-[#3b82f6] bg-[#0f1c2e] text-white'
                      : dim
                      ? 'border-[#1f2734] bg-[#0a0c10] text-[#465064] cursor-default'
                      : 'border-[#2a3344] bg-[#0c1018] text-console-200 hover:border-[#3a4759]')
                  }
                >
                  <span
                    className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle"
                    style={{ background: meta.color, opacity: dim ? 0.3 : 1 }}
                  />
                  {meta.label}
                  <span className="ml-1.5 text-[10px] text-console-400">
                    {n}
                  </span>
                </button>
              );
            })}
            {activeKinds.size > 0 && (
              <button
                onClick={() => setActiveKinds(new Set())}
                className="px-2 py-0.5 text-[11px] rounded border border-[#2a3344] bg-[#0c1018] text-console-300 hover:text-white"
              >
                Clear
              </button>
            )}
            <span className="text-[11px] text-console-400 ml-auto">
              {filteredDeltas.length} of {report.deltas.length} delta
              {report.deltas.length === 1 ? '' : 's'} shown
            </span>
          </div>

          {/* Parser warnings (if any) */}
          {report.parserWarnings.length > 0 && (
            <div className="border border-amber-700/40 bg-amber-950/30 rounded p-3 text-[11px] text-amber-300">
              <div className="uppercase tracking-widest text-[10px] mb-1">
                Parser warnings ({report.parserWarnings.length})
              </div>
              <ul className="space-y-0.5">
                {report.parserWarnings.slice(0, 8).map((w, i) => (
                  <li key={i} className="font-mono">{w}</li>
                ))}
                {report.parserWarnings.length > 8 && (
                  <li className="text-amber-500/70">
                    …and {report.parserWarnings.length - 8} more
                  </li>
                )}
              </ul>
            </div>
          )}

          {/* Grouped delta list */}
          {groups.length === 0 ? (
            <div className="border border-[#1f2734] bg-[#0c1018] rounded p-6 text-center text-sm text-console-300">
              {report.deltas.length === 0
                ? 'No deltas — round-trip is byte-clean.'
                : 'Filter is hiding every delta. Clear filters to see them.'}
            </div>
          ) : (
            <div className="space-y-3">
              {groups.map((g) => {
                const isCollapsed = collapsed.has(g.prefix);
                return (
                  <div key={g.prefix} className="border border-[#1f2734] bg-[#0a0d12] rounded">
                    <button
                      onClick={() => toggleGroup(g.prefix)}
                      className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-[#0f141c]"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-console-400 w-3 inline-block">
                          {isCollapsed ? '▸' : '▾'}
                        </span>
                        <span className="text-xs uppercase tracking-widest text-console-200">
                          {g.label}
                        </span>
                        <span className="text-[10px] text-console-400">
                          ({g.deltas.length})
                        </span>
                      </div>
                      <KindMix deltas={g.deltas} />
                    </button>
                    {!isCollapsed && (
                      <div className="border-t border-[#1f2734]">
                        {g.deltas.map((d, i) => (
                          <DeltaRow key={i} delta={d} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

function ScoreboardCard({
  report,
  refName,
  onClear,
}: {
  report: CompatReport;
  refName: string;
  onClear: () => void;
}) {
  const verdict = report.byteIdentical
    ? { text: 'Byte-identical', color: '#22c55e' }
    : report.semanticallyIdentical
    ? { text: 'Semantically identical', color: '#3b82f6' }
    : { text: 'Round-trip diverges', color: '#ef4444' };

  return (
    <div className="border border-[#1f2734] bg-[#0a0d12] rounded p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className="px-2 py-1 rounded text-[10px] uppercase tracking-widest font-bold"
            style={{ background: verdict.color + '20', color: verdict.color }}
          >
            {verdict.text}
          </div>
          <div className="text-xs text-console-300 font-mono truncate" title={refName}>
            {refName}
          </div>
        </div>
        <button
          onClick={onClear}
          className="px-2 py-1 text-[11px] bg-console-800 hover:bg-console-700 border border-console-600 rounded"
        >
          Load different file
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
        <Stat label="Identical" value={report.counts.identical} color="#22c55e" />
        <Stat
          label="Cosmetic Δ"
          value={report.counts['order-mismatch'] + report.counts['numeric-format']}
          color="#8b5cf6"
        />
        <Stat
          label="State Δ"
          value={
            report.counts['value-mismatch'] +
            report.counts['missing-in-reemit'] +
            report.counts['added-in-reemit']
          }
          color="#ef4444"
        />
        <Stat label="Passthrough" value={report.passthroughCount} color="#64748b" />
      </div>
      <div className="text-[10px] text-console-400 leading-relaxed pt-1 border-t border-[#1f2734]">
        Cosmetic deltas are formatting / ordering — the console will still load the file.
        State deltas are real round-trip bugs and need investigation.
      </div>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="border border-[#1f2734] bg-[#0c1018] rounded px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-widest text-console-400">
        {label}
      </div>
      <div className="text-sm font-mono" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function KindMix({ deltas }: { deltas: CompatDelta[] }) {
  // Tiny stacked-bar of kind colors so the engineer can see at a glance which
  // group has the worst severity without expanding it.
  const counts: Record<CompatDeltaKind, number> = {
    'value-mismatch': 0,
    'missing-in-reemit': 0,
    'added-in-reemit': 0,
    'numeric-format': 0,
    'order-mismatch': 0,
    'header-diff': 0,
    'passthrough-only': 0,
  };
  for (const d of deltas) counts[d.kind]++;
  return (
    <div className="flex items-center gap-1">
      {KIND_ORDER.map((k) => {
        const n = counts[k];
        if (n === 0) return null;
        return (
          <span
            key={k}
            className="text-[10px] px-1 rounded"
            style={{
              background: KIND_META[k].color + '22',
              color: KIND_META[k].color,
            }}
            title={KIND_META[k].label}
          >
            {n}
          </span>
        );
      })}
    </div>
  );
}

function DeltaRow({ delta }: { delta: CompatDelta }) {
  const meta = KIND_META[delta.kind];
  return (
    <div className="px-3 py-2 border-b border-[#0f141c] last:border-0 text-[11px] font-mono space-y-1">
      <div className="flex items-baseline gap-2">
        <span
          className="px-1.5 py-0.5 rounded text-[9px] uppercase tracking-widest font-sans font-bold whitespace-nowrap"
          style={{ background: meta.color + '22', color: meta.color }}
        >
          {meta.label}
        </span>
        <span className="text-console-200 truncate" title={delta.path ?? '(header)'}>
          {delta.path ?? '(header)'}
        </span>
      </div>
      {delta.refLine !== undefined && (
        <div className="flex gap-2">
          <span className="w-12 text-right text-console-500 shrink-0">
            ref:{delta.refIndex}
          </span>
          <span className="text-console-300 whitespace-pre-wrap break-all">
            {delta.refLine}
          </span>
        </div>
      )}
      {delta.reemitLine !== undefined && (
        <div className="flex gap-2">
          <span className="w-12 text-right text-console-500 shrink-0">
            re:{delta.reemitIndex}
          </span>
          <span className="text-console-300 whitespace-pre-wrap break-all">
            {delta.reemitLine}
          </span>
        </div>
      )}
      {delta.note && (
        <div className="text-[10px] text-console-500 font-sans italic pl-14">
          {delta.note}
        </div>
      )}
    </div>
  );
}
