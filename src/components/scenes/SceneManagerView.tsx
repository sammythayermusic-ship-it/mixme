import { useRef, useState } from 'react';
import { useStore } from '../../core/store';
import { RecallPreviewModal } from './RecallPreviewModal';

export function SceneManagerView() {
  const library = useStore((s) => s.library);
  const dirty = useStore((s) => s.dirty);
  const recall = useStore((s) => s.recallSlot);
  const save = useStore((s) => s.saveCurrentToSlot);
  const duplicate = useStore((s) => s.duplicateSlot);
  const del = useStore((s) => s.deleteSlot);
  const rename = useStore((s) => s.renameSlot);
  const importScn = useStore((s) => s.importScn);
  const exportSlot = useStore((s) => s.exportSlot);
  const exportProject = useStore((s) => s.exportProject);
  const importProject = useStore((s) => s.importProject);
  const fileRef = useRef<HTMLInputElement>(null);
  const projectFileRef = useRef<HTMLInputElement>(null);
  const [importTarget, setImportTarget] = useState<number | null>(null);
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [previewSlot, setPreviewSlot] = useState<number | null>(null);

  function startRename(slot: number) {
    const t = library.slots[slot];
    if (!t) return;
    setEditingSlot(slot);
    setDraftName(t.meta.name);
    setDraftNote(t.meta.note);
  }

  function commitRename() {
    if (editingSlot === null) return;
    rename(editingSlot, draftName, draftNote);
    setEditingSlot(null);
  }

  function importIntoSlot(slot: number) {
    setImportTarget(slot);
    fileRef.current?.click();
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f || importTarget === null) return;
    const text = await f.text();
    importScn(text, importTarget);
    e.target.value = '';
    setImportTarget(null);
  }

  function exportToFile(slot: number) {
    const t = exportSlot(slot);
    const target = library.slots[slot];
    if (!t || !target) return;
    const blob = new Blob([t], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(slot).padStart(2, '0')}_${target.meta.name || 'scene'}.scn`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportAll() {
    // Concatenate all scenes into a single .show-style file.
    const parts: string[] = [];
    for (let i = 0; i < library.slots.length; i++) {
      const t = library.slots[i];
      if (!t) continue;
      const text = exportSlot(i);
      if (text) {
        parts.push(`# ----- slot ${i}: ${t.meta.name} -----`);
        parts.push(text);
      }
    }
    const blob = new Blob([parts.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mixme_show_${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /**
   * Save the entire project (library + cue list) as a JSON bundle that can
   * be re-imported on this or another machine. Distinct from `exportAll()`
   * which produces concatenated console-readable .scn text.
   */
  function exportProjectBundle() {
    const text = exportProject();
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mixme_project_${new Date().toISOString().slice(0, 10)}.show.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function pickProjectFile() {
    if (
      library.slots.some((s, i) => s !== null && i > 1) ||
      dirty
    ) {
      // Confirm only when there's something to lose. The seed library has
      // slot 0 (init) and slot 1 (demo) — anything past that is user data.
      if (
        !window.confirm(
          'Loading a project replaces your current library, edit buffer, ' +
            'and cue list. Continue?'
        )
      ) {
        return;
      }
    }
    projectFileRef.current?.click();
  }

  async function onProjectFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      const result = importProject(text);
      if ('error' in result) {
        alert(`Could not import ${f.name}:\n${result.error}`);
      } else {
        alert(
          `Loaded ${f.name}\n` +
            `${result.loaded} scene${result.loaded === 1 ? '' : 's'} restored\n` +
            `${result.cues} cue${result.cues === 1 ? '' : 's'} loaded`
        );
      }
    } catch (err) {
      alert(`Could not read ${f.name}: ${(err as Error).message}`);
    } finally {
      e.target.value = '';
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-4">
      <input type="file" ref={fileRef} accept=".scn,text/plain" className="hidden" onChange={onFile} />
      <input
        type="file"
        ref={projectFileRef}
        accept="application/json,.json,.show"
        className="hidden"
        onChange={onProjectFile}
      />

      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-400">Scene Library</div>
          <div className="text-sm text-console-200">
            {library.slots.filter(Boolean).length} of 100 slots in use{dirty ? ' • unsaved edits in current scene' : ''}
          </div>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={pickProjectFile}
            className="px-3 py-1.5 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
            title="Replace library + cue list from a previously saved project bundle"
          >
            Load Project
          </button>
          <button
            onClick={exportProjectBundle}
            className="px-3 py-1.5 text-xs bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded uppercase tracking-wider"
            title="Save the entire library + cue list as a single JSON project bundle"
          >
            Save Project
          </button>
          <button
            onClick={exportAll}
            className="px-3 py-1.5 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
            title="Export a concatenated text dump of every scene — for archival / inspection"
          >
            Export .scn Bundle
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
        {library.slots.map((scene, slot) => {
          const isCurrent = slot === library.currentSlot;
          return (
            <div
              key={slot}
              className={
                'bg-console-900 border rounded p-3 space-y-2 ' +
                (isCurrent ? 'border-accent-blue' : 'border-console-700')
              }
            >
              <div className="flex items-center justify-between">
                <div className="font-mono text-[10px] text-console-400">SLOT {String(slot).padStart(2, '0')}</div>
                {isCurrent && <div className="text-[10px] uppercase text-accent-blue tracking-widest">Active</div>}
              </div>

              {scene ? (
                <>
                  {editingSlot === slot ? (
                    <div className="space-y-1">
                      <input
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="Scene name"
                        className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100"
                      />
                      <input
                        value={draftNote}
                        onChange={(e) => setDraftNote(e.target.value)}
                        placeholder="Note (optional)"
                        className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-xs text-console-100"
                      />
                      <div className="flex gap-1 justify-end">
                        <button
                          onClick={() => setEditingSlot(null)}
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
                      <div className="font-mono text-sm text-console-100 truncate">{scene.meta.name}</div>
                      <div className="text-[11px] text-console-400 line-clamp-2 min-h-[28px]">
                        {scene.meta.note || '(no notes)'}
                      </div>
                      <div className="text-[10px] font-mono text-console-500">
                        {new Date(scene.meta.modifiedAt).toLocaleString()}
                      </div>
                    </>
                  )}

                  <div className="grid grid-cols-2 gap-1">
                    <button onClick={() => recall(slot)} className="px-2 py-1 text-[11px] bg-accent-blue text-white rounded uppercase tracking-wider">Recall</button>
                    <button
                      onClick={() => setPreviewSlot(slot)}
                      title="Preview what would change before recalling — accounts for active safes"
                      className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
                    >
                      Preview
                    </button>
                    <button onClick={() => save(slot, scene.meta.name, scene.meta.note)} className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider">Save Over</button>
                    <button onClick={() => startRename(slot)} className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider">Rename</button>
                    <button onClick={() => exportToFile(slot)} className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider">Export</button>
                    <button
                      onClick={() => {
                        const target = library.slots.findIndex((x, i) => i > 0 && !x);
                        if (target > 0) duplicate(slot, target);
                      }}
                      className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
                    >
                      Duplicate
                    </button>
                    {slot !== 0 && (
                      <button onClick={() => del(slot)} className="col-span-2 px-2 py-1 text-[11px] bg-accent-red/30 hover:bg-accent-red/50 border border-accent-red/50 rounded uppercase tracking-wider">Delete</button>
                    )}
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <div className="text-[11px] text-console-500 italic">empty slot</div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      onClick={() => save(slot, `Scene ${slot}`)}
                      className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
                    >
                      Save Current
                    </button>
                    <button
                      onClick={() => importIntoSlot(slot)}
                      className="px-2 py-1 text-[11px] bg-console-700 hover:bg-console-600 border border-console-600 rounded uppercase tracking-wider"
                    >
                      Import…
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <RecallPreviewModal slot={previewSlot} onClose={() => setPreviewSlot(null)} />
    </div>
  );
}
