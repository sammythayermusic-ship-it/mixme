// Firmware-target picker.
//
// Surfaces the firmware registry MixMe will use when emitting (and
// parsing) .scn files. Today the registry only differs in the file-header
// version token, but the abstraction is wired through both directions so
// when concrete fw 3.x divergence shows up we can populate it without a
// re-architect.
//
// Persistence: the selection lives in localStorage under a dedicated key
// rather than the main persistence blob — the firmware target is an
// operator-side preference (which console you're sending the file to), not
// a property of any individual scene. Surviving page reloads matters
// because most engineers run one console per show; needing to re-pick the
// firmware on every page reload would be its own mild annoyance.
//
// IMPORTANT: this picker drives a global lookup the writer / parser pair
// reads via `getActiveRegistry()`. Components calling writeScene/parseScene
// directly continue to default to M32R_2_7 unless they opt in. The wiring
// in core/store.ts (file import / export) is what closes the loop.

import { useEffect, useState } from 'react';
import { REGISTRIES, getRegistry, M32R_2_7 } from '../../core/firmware/registry';
import {
  getActiveRegistryId,
  setActiveRegistryId,
  subscribeActiveRegistry,
} from '../../core/firmware/active';

export function FirmwarePicker() {
  const [activeId, setActive] = useState<string>(getActiveRegistryId());

  useEffect(() => {
    const unsub = subscribeActiveRegistry((id) => setActive(id));
    return unsub;
  }, []);

  const reg = getRegistry(activeId);

  function onPick(id: string) {
    setActiveRegistryId(id);
  }

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Firmware target
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            Affects the <code>.scn</code> header version and any firmware-specific
            emit / parse rules. The console will refuse a file whose header
            doesn't match its running firmware.
          </div>
        </div>
        <div className="text-[10px] font-mono text-console-400">{reg.headerVersion}</div>
      </div>
      <div className="flex flex-wrap gap-2">
        {REGISTRIES.map((r) => {
          const selected = r.id === activeId;
          return (
            <button
              key={r.id}
              onClick={() => onPick(r.id)}
              className={
                'px-3 py-1 text-[11px] rounded border ' +
                (selected
                  ? 'border-accent-blue bg-accent-blue/20 text-white'
                  : 'border-console-600 bg-console-800 text-console-200 hover:border-console-500')
              }
              title={r.label}
            >
              <span className="font-mono mr-1">{r.headerVersion}</span>
              <span>{r.label.replace(/^Midas /, '')}</span>
            </button>
          );
        })}
      </div>
      {reg.id !== M32R_2_7.id && (
        <div className="text-[10px] text-amber-400 leading-relaxed">
          Non-default firmware target — provisional. The registry currently only
          changes the header version; concrete emit / parse rules for this
          firmware will be added once a real <code>.scn</code> export is run
          through the Compat tab and the divergences are mapped.
        </div>
      )}
    </div>
  );
}
