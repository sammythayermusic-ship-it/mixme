// Snippets view — capture and re-apply slices of a scene.
//
// A "snippet" is a partial-scene capture: the EQ off the lead vocal, the
// gate from the kick channel, an entire channel strip, an FX rack preset.
// Snippets live in their own library (separate from scene slots) so they
// follow the operator across scenes — capture once on Tuesday's rehearsal,
// apply on Friday's show file.
//
// Workflow surface:
//   left column  — capture panel: pick kind + source, optional name/note,
//                  hit "Capture from current scene"
//   right column — snippet library: each card shows kind + label + preview,
//                  Apply opens an inline target picker, plus rename/delete
// Above both, an Import / Export bar handles JSON-bundle round-trips.
//
// All mutations route through the store actions, so undo / dirty / persist
// work without extra wiring here.

import { useRef, useState } from 'react';
import { useStore, SNIPPET_TARGETS, SNIPPET_KIND_DISPLAY } from '../../core/store';
import type {
  ChannelMixSend,
  EqBlock,
  Snippet,
  SnippetKind,
  SnippetSource,
} from '../../types/scene';
import { faderToDb } from '../../core/writer';
import { colorHex } from '../common/colors';

// ---------------------------------------------------------------------------
// Static metadata for the kind picker. Order matches the most-used flows
// (single-channel work first, then per-block surgery, then rack-level).
// ---------------------------------------------------------------------------

const SNIPPET_KIND_OPTIONS: Array<{
  kind: SnippetKind;
  label: string;
  desc: string;
  /** Element kinds that can serve as a *capture source* for this snippet kind. */
  sources: Array<SnippetSource['kind']>;
}> = [
  {
    kind: 'channel-full',
    label: 'Channel Strip',
    desc: 'Entire input channel — preamp, gate, dyn, EQ, sends, automix.',
    sources: ['channel'],
  },
  {
    kind: 'bus-full',
    label: 'Bus Strip',
    desc: 'Full bus — dyn, EQ, insert, sends to matrices.',
    sources: ['bus'],
  },
  {
    kind: 'eq',
    label: 'EQ Curve',
    desc: '4-band parametric EQ from any channel-like element.',
    sources: ['channel', 'auxin', 'fxrtn', 'bus', 'matrix', 'main_st', 'main_m'],
  },
  {
    kind: 'dyn',
    label: 'Dynamics',
    desc: 'Compressor / expander block (channel, bus, matrix, main).',
    sources: ['channel', 'bus', 'matrix', 'main_st', 'main_m'],
  },
  {
    kind: 'gate',
    label: 'Gate',
    desc: 'Noise gate / expander (channels only).',
    sources: ['channel'],
  },
  {
    kind: 'sends',
    label: 'Bus Sends',
    desc: 'All 16 bus sends from a channel / aux / FX return.',
    sources: ['channel', 'auxin', 'fxrtn'],
  },
  {
    kind: 'fx-rack',
    label: 'FX Rack',
    desc: 'FX algorithm + routing + raw parameters.',
    sources: ['fx'],
  },
];

const SOURCE_KIND_LABEL: Record<SnippetSource['kind'], string> = {
  channel: 'Channel',
  auxin: 'Aux Input',
  fxrtn: 'FX Return',
  bus: 'Bus',
  matrix: 'Matrix',
  main_st: 'Main L/R',
  main_m: 'Main M/C',
  fx: 'FX Rack',
};

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function SnippetsView() {
  const snippets = useStore((s) => s.snippetLibrary.snippets);
  const captureSnippet = useStore((s) => s.captureSnippet);
  const applySnippet = useStore((s) => s.applySnippet);
  const renameSnippet = useStore((s) => s.renameSnippet);
  const deleteSnippet = useStore((s) => s.deleteSnippet);
  const importSnippets = useStore((s) => s.importSnippets);
  const exportSnippetsAction = useStore((s) => s.exportSnippets);
  const clearSnippets = useStore((s) => s.clearSnippets);

  const slot = useStore((s) => s.library.currentSlot);

  // Capture-panel local state
  const [kind, setKind] = useState<SnippetKind>('channel-full');
  const [sourceKind, setSourceKind] = useState<SnippetSource['kind']>('channel');
  const [sourceIdx, setSourceIdx] = useState<number>(1);
  const [draftName, setDraftName] = useState('');
  const [draftNote, setDraftNote] = useState('');

  const fileRef = useRef<HTMLInputElement>(null);

  function chosenKindMeta() {
    return SNIPPET_KIND_OPTIONS.find((o) => o.kind === kind)!;
  }

  function onChangeKind(next: SnippetKind) {
    setKind(next);
    const meta = SNIPPET_KIND_OPTIONS.find((o) => o.kind === next)!;
    if (!meta.sources.includes(sourceKind)) {
      setSourceKind(meta.sources[0]);
      setSourceIdx(1);
    }
  }

  function onChangeSourceKind(next: SnippetSource['kind']) {
    setSourceKind(next);
    setSourceIdx(1);
  }

  function onCapture() {
    const source: SnippetSource = {
      kind: sourceKind,
      index: needsIndex(sourceKind) ? sourceIdx : undefined,
      fromSlot: slot,
    };
    const id = captureSnippet(kind, source, draftName.trim() || undefined, draftNote || undefined);
    if (id) {
      setDraftName('');
      setDraftNote('');
    } else {
      alert(
        `Could not capture ${SNIPPET_KIND_DISPLAY[kind]} from ${SOURCE_KIND_LABEL[sourceKind]}` +
          (needsIndex(sourceKind) ? ` ${sourceIdx}` : '') +
          ` — element is empty or unsupported for this kind.`
      );
    }
  }

  function exportToFile() {
    const text = exportSnippetsAction();
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mixme_snippets_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      const result = importSnippets(text);
      if ('error' in result) {
        alert(`Could not import ${f.name}:\n${result.error}`);
      } else {
        alert(
          `Imported ${f.name}\n` +
            `${result.added} added • ${result.replaced} replaced (matching id)`
        );
      }
    } catch (err) {
      alert(`Could not read ${f.name}: ${(err as Error).message}`);
    } finally {
      e.target.value = '';
    }
  }

  function onClearAll() {
    if (snippets.length === 0) return;
    if (
      window.confirm(
        `Delete all ${snippets.length} snippet${snippets.length === 1 ? '' : 's'}? This cannot be undone.`
      )
    ) {
      clearSnippets();
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---------- Toolbar -------------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Snippets
          </div>
          <div className="text-[11px] text-console-400">
            Reusable slices of a scene. Capture once, apply anywhere — channel strips, EQ
            curves, gate settings, FX racks. Library is independent of scene slots and
            survives across recalls.
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={onImport}
          />
          <span className="text-[10px] text-console-500 mr-1">
            {snippets.length} snippet{snippets.length === 1 ? '' : 's'}
          </span>
          <button
            onClick={() => fileRef.current?.click()}
            className="px-3 py-1.5 text-xs uppercase tracking-widest bg-console-700 hover:bg-console-600 border border-console-600 rounded"
            title="Merge a snippet bundle (JSON) into the library"
          >
            Import
          </button>
          <button
            onClick={exportToFile}
            disabled={snippets.length === 0}
            className="px-3 py-1.5 text-xs uppercase tracking-widest bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded disabled:opacity-40 disabled:cursor-not-allowed"
            title="Save the entire library as a JSON bundle"
          >
            Export
          </button>
          <button
            onClick={onClearAll}
            disabled={snippets.length === 0}
            className="px-3 py-1.5 text-xs uppercase tracking-widest bg-accent-red/20 hover:bg-accent-red/40 text-accent-red border border-accent-red/40 rounded disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4">
        {/* ---------- Capture panel ------------------------------------ */}
        <aside className="bg-console-900 border border-console-700 rounded p-3 space-y-3 self-start">
          <div className="text-[10px] uppercase tracking-widest text-accent-blue font-semibold">
            Capture from current scene
          </div>

          <label className="block">
            <FieldLabel>Kind</FieldLabel>
            <select
              value={kind}
              onChange={(e) => onChangeKind(e.target.value as SnippetKind)}
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            >
              {SNIPPET_KIND_OPTIONS.map((o) => (
                <option key={o.kind} value={o.kind}>
                  {o.label}
                </option>
              ))}
            </select>
            <div className="text-[10px] text-console-500 mt-1">{chosenKindMeta().desc}</div>
          </label>

          <label className="block">
            <FieldLabel>Source element</FieldLabel>
            <select
              value={sourceKind}
              onChange={(e) => onChangeSourceKind(e.target.value as SnippetSource['kind'])}
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            >
              {chosenKindMeta().sources.map((sk) => (
                <option key={sk} value={sk}>
                  {SOURCE_KIND_LABEL[sk]}
                </option>
              ))}
            </select>
          </label>

          {needsIndex(sourceKind) && (
            <label className="block">
              <FieldLabel>Index</FieldLabel>
              <select
                value={sourceIdx}
                onChange={(e) => setSourceIdx(parseInt(e.target.value, 10))}
                className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
              >
                {indexOptions(sourceKind).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="block">
            <FieldLabel>Name (optional)</FieldLabel>
            <input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="(auto)"
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm text-console-100 focus:outline-none focus:border-accent-blue"
            />
            <div className="text-[10px] text-console-500 mt-0.5">
              Defaults to e.g. "EQ — Ch 03 LeadVox".
            </div>
          </label>

          <label className="block">
            <FieldLabel>Note (optional)</FieldLabel>
            <input
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              placeholder="show / instrument / context"
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-xs text-console-100 focus:outline-none focus:border-accent-blue"
            />
          </label>

          <button
            onClick={onCapture}
            className="w-full px-3 py-2 text-xs uppercase tracking-widest font-semibold bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded"
          >
            Capture Snippet
          </button>

          <div className="text-[10px] text-console-500 leading-relaxed">
            Captured from active scene{' '}
            <span className="font-mono">slot {String(slot).padStart(2, '0')}</span>. Editing
            the source after capture won't change the snippet — it's a deep copy.
          </div>
        </aside>

        {/* ---------- Library ----------------------------------------- */}
        <div className="space-y-3">
          {snippets.length === 0 ? (
            <div className="bg-console-900 border border-dashed border-console-700 rounded p-8 text-center text-console-400 text-sm">
              <div className="text-console-300 mb-1">No snippets yet.</div>
              <div className="text-xs text-console-500">
                Capture a piece of the active scene from the panel on the left, or import a
                JSON bundle from a previous session.
              </div>
            </div>
          ) : (
            snippets
              .slice()
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((snip) => (
                <SnippetCard
                  key={snip.id}
                  snip={snip}
                  onRename={(name, note) => renameSnippet(snip.id, name, note)}
                  onDelete={() => {
                    if (window.confirm(`Delete snippet "${snip.name}"?`)) {
                      deleteSnippet(snip.id);
                    }
                  }}
                  onApply={(target) => {
                    const ok = applySnippet(snip.id, target);
                    if (!ok) {
                      alert(
                        `Could not apply ${snip.name} to ${SOURCE_KIND_LABEL[target.kind]}` +
                          (target.index ? ` ${target.index}` : '') +
                          ' — element does not match snippet kind.'
                      );
                    }
                  }}
                />
              ))
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Snippet card
// ---------------------------------------------------------------------------

function SnippetCard({
  snip,
  onApply,
  onRename,
  onDelete,
}: {
  snip: Snippet;
  onApply: (target: SnippetSource) => void;
  onRename: (name: string, note?: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(snip.name);
  const [draftNote, setDraftNote] = useState(snip.note);

  // Apply target controls
  const allowedKinds = SNIPPET_TARGETS[snip.kind];
  const [targetKind, setTargetKind] = useState<SnippetSource['kind']>(allowedKinds[0]);
  const [targetIdx, setTargetIdx] = useState<number>(1);

  function commitRename() {
    onRename(draftName.trim() || snip.name, draftNote);
    setEditing(false);
  }

  function fireApply() {
    onApply({
      kind: targetKind,
      index: needsIndex(targetKind) ? targetIdx : undefined,
      fromSlot: -1,
    });
  }

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="px-1.5 py-0.5 rounded bg-accent-blue/30 border border-accent-blue/50 text-accent-blue text-[10px] font-mono uppercase tracking-wider">
              {SNIPPET_KIND_DISPLAY[snip.kind]}
            </span>
            <span className="text-[10px] text-console-500 font-mono">
              {new Date(snip.createdAt).toLocaleString()}
            </span>
            <span className="text-[10px] text-console-500">
              from {SOURCE_KIND_LABEL[snip.source.kind]}
              {snip.source.index !== undefined ? ` ${snip.source.index}` : ''}
              {snip.source.fromSlot >= 0
                ? ` • slot ${String(snip.source.fromSlot).padStart(2, '0')}`
                : ''}
            </span>
          </div>
          {editing ? (
            <div className="space-y-1">
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100"
              />
              <input
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                placeholder="Note"
                className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-xs text-console-100"
              />
              <div className="flex gap-1 justify-end">
                <button
                  onClick={() => {
                    setEditing(false);
                    setDraftName(snip.name);
                    setDraftNote(snip.note);
                  }}
                  className="px-2 py-0.5 text-[11px] bg-console-700 border border-console-600 rounded uppercase tracking-wider"
                >
                  Cancel
                </button>
                <button
                  onClick={commitRename}
                  className="px-2 py-0.5 text-[11px] bg-accent-blue text-white border border-accent-blue rounded uppercase tracking-wider"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="font-mono text-sm text-console-100 truncate">{snip.name}</div>
              {snip.note && (
                <div className="text-[11px] text-console-400 italic">{snip.note}</div>
              )}
            </>
          )}
        </div>

        {!editing && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setEditing(true)}
              className="px-2 py-0.5 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
            >
              Rename
            </button>
            <button
              onClick={onDelete}
              className="px-2 py-0.5 text-[11px] bg-accent-red/20 hover:bg-accent-red/40 text-accent-red border border-accent-red/40 rounded uppercase tracking-wider"
            >
              Delete
            </button>
          </div>
        )}
      </div>

      {/* Preview */}
      <div className="bg-console-800/60 border border-console-700 rounded p-2">
        <SnippetPreview snip={snip} />
      </div>

      {/* Apply controls */}
      <div className="flex items-end gap-2 flex-wrap">
        <div className="text-[10px] uppercase tracking-widest text-console-300 mr-1 self-center">
          Apply to →
        </div>
        <label className="block">
          <FieldLabel>Target</FieldLabel>
          <select
            value={targetKind}
            onChange={(e) => {
              setTargetKind(e.target.value as SnippetSource['kind']);
              setTargetIdx(1);
            }}
            className="bg-console-800 border border-console-700 rounded px-2 py-1 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue"
          >
            {allowedKinds.map((tk) => (
              <option key={tk} value={tk}>
                {SOURCE_KIND_LABEL[tk]}
              </option>
            ))}
          </select>
        </label>
        {needsIndex(targetKind) && (
          <label className="block">
            <FieldLabel>Index</FieldLabel>
            <select
              value={targetIdx}
              onChange={(e) => setTargetIdx(parseInt(e.target.value, 10))}
              className="bg-console-800 border border-console-700 rounded px-2 py-1 text-xs font-mono text-console-100 focus:outline-none focus:border-accent-blue"
            >
              {indexOptions(targetKind).map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          onClick={fireApply}
          className="px-3 py-1.5 text-xs uppercase tracking-widest bg-accent-green hover:bg-green-400 text-console-950 border border-accent-green rounded font-semibold"
        >
          Apply
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Snippet payload preview — keep it text-y so it prints nicely even when
// dozens of snippets are stacked.
// ---------------------------------------------------------------------------

function SnippetPreview({ snip }: { snip: Snippet }) {
  const p = snip.payload as any;
  switch (snip.kind) {
    case 'channel-full': {
      const fader = faderToDb(p.mix?.fader ?? 0);
      const eqOn = !!p.eq?.on;
      const dynOn = !!p.dyn?.on;
      const gateOn = !!p.gate?.on;
      const sendCount = (p.mix?.sends as ChannelMixSend[] | undefined)?.filter((s) => s?.on).length ?? 0;
      return (
        <div className="text-[11px] font-mono text-console-300 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
          <Stat k="Name" v={p.config?.name || '(unnamed)'} colorChip={p.config?.color} />
          <Stat k="Fader" v={fader <= -89 ? '−∞' : `${fader >= 0 ? '+' : ''}${fader.toFixed(1)} dB`} />
          <Stat k="EQ" v={eqOn ? 'on' : 'off'} accent={eqOn} />
          <Stat k="Dyn" v={dynOn ? `${p.dyn.mode} ${p.dyn.ratio}:1` : 'off'} accent={dynOn} />
          <Stat k="Gate" v={gateOn ? p.gate.mode : 'off'} accent={gateOn} />
          <Stat k="HPF" v={p.preamp?.hpon ? `${Math.round(p.preamp.hpf)}Hz` : 'off'} accent={!!p.preamp?.hpon} />
          <Stat k="Pan" v={p.mix?.pan === 0 ? 'C' : (p.mix?.pan > 0 ? 'R' : 'L') + Math.abs(p.mix?.pan ?? 0)} />
          <Stat k="Sends" v={`${sendCount} active`} accent={sendCount > 0} />
        </div>
      );
    }
    case 'eq': {
      return <EqMiniCurve eq={p as EqBlock} />;
    }
    case 'dyn': {
      return (
        <div className="text-[11px] font-mono text-console-300 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
          <Stat k="On" v={p.on ? 'yes' : 'no'} accent={!!p.on} />
          <Stat k="Mode" v={p.mode} />
          <Stat k="Ratio" v={`${p.ratio}:1`} />
          <Stat k="Thr" v={`${p.thr?.toFixed?.(1) ?? p.thr} dB`} />
          <Stat k="Att" v={`${p.attack?.toFixed?.(1) ?? p.attack} ms`} />
          <Stat k="Rel" v={`${p.release?.toFixed?.(0) ?? p.release} ms`} />
          <Stat k="Knee" v={String(p.knee)} />
          <Stat k="Mgain" v={`${p.mgain?.toFixed?.(1) ?? p.mgain} dB`} />
        </div>
      );
    }
    case 'gate': {
      return (
        <div className="text-[11px] font-mono text-console-300 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
          <Stat k="On" v={p.on ? 'yes' : 'no'} accent={!!p.on} />
          <Stat k="Mode" v={p.mode} />
          <Stat k="Thr" v={`${p.thr?.toFixed?.(1) ?? p.thr} dB`} />
          <Stat k="Range" v={`${p.range} dB`} />
          <Stat k="Att" v={`${p.attack?.toFixed?.(1) ?? p.attack} ms`} />
          <Stat k="Hold" v={`${p.hold?.toFixed?.(0) ?? p.hold} ms`} />
          <Stat k="Rel" v={`${p.release?.toFixed?.(0) ?? p.release} ms`} />
          <Stat k="Filter" v={p.filter?.on ? `${p.filter.type} ${Math.round(p.filter.f)}Hz` : 'off'} />
        </div>
      );
    }
    case 'sends': {
      const sends = p as ChannelMixSend[];
      const active = sends
        .map((s, i) => ({ i, s }))
        .filter(({ s }) => s?.on)
        .slice(0, 16);
      return (
        <div className="text-[11px] font-mono text-console-300">
          <div className="mb-1 text-[10px] uppercase tracking-widest text-console-500">
            {active.length} active sends
          </div>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-x-2 gap-y-0.5">
            {active.length === 0 && <div className="col-span-full text-console-500 italic">none</div>}
            {active.map(({ i, s }) => {
              const db = faderToDb(s.level);
              return (
                <div key={i} className="flex justify-between gap-2">
                  <span className="text-console-500">B{String(i).padStart(2, '0')}</span>
                  <span>{db <= -89 ? '−∞' : `${db.toFixed(1)}`}</span>
                </div>
              );
            })}
          </div>
        </div>
      );
    }
    case 'bus-full': {
      const fader = faderToDb(p.mix?.fader ?? 0);
      const eqOn = !!p.eq?.on;
      const dynOn = !!p.dyn?.on;
      return (
        <div className="text-[11px] font-mono text-console-300 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
          <Stat k="Name" v={p.config?.name || '(unnamed)'} colorChip={p.config?.color} />
          <Stat k="Fader" v={fader <= -89 ? '−∞' : `${fader >= 0 ? '+' : ''}${fader.toFixed(1)} dB`} />
          <Stat k="EQ" v={eqOn ? 'on' : 'off'} accent={eqOn} />
          <Stat k="Dyn" v={dynOn ? `${p.dyn.mode} ${p.dyn.ratio}:1` : 'off'} accent={dynOn} />
        </div>
      );
    }
    case 'fx-rack': {
      const nonZero = (p.params as number[] | undefined)?.filter((x) => x !== 0).length ?? 0;
      return (
        <div className="text-[11px] font-mono text-console-300 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-0.5">
          <Stat k="Algo" v={p.type} accent={p.type !== 'OFF'} />
          <Stat k="Source" v={p.source || '—'} />
          <Stat k="Params" v={`${nonZero} non-zero`} />
        </div>
      );
    }
  }
}

function Stat({
  k,
  v,
  accent,
  colorChip,
}: {
  k: string;
  v: string;
  accent?: boolean;
  colorChip?: string;
}) {
  return (
    <div className="flex justify-between items-center gap-2 min-w-0">
      <span className="text-console-500 text-[10px] uppercase tracking-wider">{k}</span>
      <span
        className={
          'text-right truncate ' + (accent ? 'text-accent-blue' : 'text-console-100')
        }
      >
        {colorChip && (
          <span
            className="inline-block w-2 h-2 mr-1 rounded-sm border border-black/30 align-middle"
            style={{ background: colorHex(colorChip as any) }}
          />
        )}
        {v}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tiny EQ curve preview — sketches the magnitude response for the four
// bands as an SVG path. The curve is decorative (we don't run a real
// biquad), but the shape conveys the "sound" of the captured EQ at a glance.
// ---------------------------------------------------------------------------

function EqMiniCurve({ eq }: { eq: EqBlock }) {
  const W = 320;
  const H = 70;
  const fmin = 20;
  const fmax = 20000;
  const dbMin = -16;
  const dbMax = 16;

  function xForFreq(f: number): number {
    const lf = Math.log10(f);
    const lmin = Math.log10(fmin);
    const lmax = Math.log10(fmax);
    return ((lf - lmin) / (lmax - lmin)) * W;
  }
  function yForDb(db: number): number {
    return H - ((db - dbMin) / (dbMax - dbMin)) * H;
  }
  // Sketch each band as a peak using 1/q sigma; sum them for the composite curve.
  function bandGain(f: number): number {
    let total = 0;
    for (const b of eq.bands) {
      // Shelves and cuts treated as PEQ-shaped peaks for the sketch — close
      // enough for a thumbnail, not pretending to be a real plot.
      const sigma = Math.max(0.05, 1 / b.q);
      const lf = Math.log10(f);
      const lc = Math.log10(b.f);
      const dist = (lf - lc) / sigma;
      const val = b.g * Math.exp(-(dist * dist));
      total += val;
    }
    return total;
  }

  const points: string[] = [];
  for (let i = 0; i <= W; i += 4) {
    const f = Math.pow(10, Math.log10(fmin) + (i / W) * (Math.log10(fmax) - Math.log10(fmin)));
    const db = bandGain(f);
    points.push(`${i},${yForDb(db).toFixed(2)}`);
  }
  const path = 'M ' + points.join(' L ');

  return (
    <div className="flex items-center gap-2">
      <svg width={W} height={H} className="bg-console-900 border border-console-800 rounded">
        <line
          x1={0}
          x2={W}
          y1={yForDb(0)}
          y2={yForDb(0)}
          stroke="rgba(120,120,140,0.4)"
          strokeDasharray="2 3"
        />
        {/* Decade gridlines */}
        {[100, 1000, 10000].map((f) => (
          <line
            key={f}
            x1={xForFreq(f)}
            x2={xForFreq(f)}
            y1={0}
            y2={H}
            stroke="rgba(120,120,140,0.2)"
          />
        ))}
        <path
          d={path}
          fill="none"
          stroke={eq.on ? '#3b82f6' : '#6b7280'}
          strokeWidth={1.5}
        />
        {eq.bands.map((b, i) => (
          <circle
            key={i}
            cx={xForFreq(b.f)}
            cy={yForDb(b.g)}
            r={3}
            fill={eq.on ? '#3b82f6' : '#6b7280'}
            opacity={0.7}
          />
        ))}
      </svg>
      <div className="text-[10px] font-mono text-console-300 grid grid-cols-2 gap-x-3 gap-y-0.5 min-w-[160px]">
        <div className="text-console-500 col-span-2">
          {eq.on ? 'EQ on' : 'EQ off'} • {eq.bands.length} bands
        </div>
        {eq.bands.map((b, i) => (
          <div key={i} className="flex justify-between gap-1">
            <span className="text-console-500">B{i + 1}</span>
            <span>
              {b.f >= 1000 ? `${(b.f / 1000).toFixed(1)}k` : `${Math.round(b.f)}`}/
              {b.g >= 0 ? '+' : ''}
              {b.g.toFixed(1)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">{children}</div>
  );
}

function needsIndex(kind: SnippetSource['kind']): boolean {
  return kind !== 'main_st' && kind !== 'main_m';
}

function indexOptions(kind: SnippetSource['kind']): Array<{ id: number; label: string }> {
  switch (kind) {
    case 'channel':
      return Array.from({ length: 32 }, (_, i) => ({
        id: i + 1,
        label: `Ch ${String(i + 1).padStart(2, '0')}`,
      }));
    case 'auxin':
      return Array.from({ length: 8 }, (_, i) => ({ id: i + 1, label: `Aux ${i + 1}` }));
    case 'fxrtn':
      return Array.from({ length: 8 }, (_, i) => ({
        id: i + 1,
        label: `FX ${Math.ceil((i + 1) / 2)}${(i + 1) % 2 === 1 ? 'L' : 'R'}`,
      }));
    case 'bus':
      return Array.from({ length: 16 }, (_, i) => ({
        id: i + 1,
        label: `Bus ${String(i + 1).padStart(2, '0')}`,
      }));
    case 'matrix':
      return Array.from({ length: 6 }, (_, i) => ({ id: i + 1, label: `Mtx ${i + 1}` }));
    case 'fx':
      return Array.from({ length: 8 }, (_, i) => ({ id: i + 1, label: `FX ${i + 1}` }));
    case 'main_st':
    case 'main_m':
      return [];
  }
}
