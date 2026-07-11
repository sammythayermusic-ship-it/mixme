// MIDI Show Control panel — enable, pick output, and dispatch MSC GO on
// every cue fire.
//
// Wiring strategy: this component owns the lifecycle of the MIDI backend
// and the cue-fire subscription. Mounting it (which the Setup view does
// when the user navigates there) calls `requestMIDIAccess` lazily — only
// after the engineer toggles "Enabled". Once enabled, a Zustand
// subscription watches `cueList.lastFired` and fires an MSC GO whenever
// it changes.
//
// MSC config persists in localStorage so the engineer doesn't have to
// re-enable on every reload. It deliberately does NOT live in the
// project bundle / .scn export — the receiving device id is operator-
// side configuration, not part of any specific show file.

import { useEffect, useRef, useState } from 'react';
import {
  buildMscGo,
  buildMscResume,
  buildMscStop,
  CommandFormat,
  type CommandFormatValue,
} from '../../core/midi/msc';
import {
  createMidiBackend,
  MockMidiOutput,
  WebMidiOutput,
  type MidiOutputBackend,
  type MidiPortInfo,
} from '../../core/midi/output';
import { useStore } from '../../core/store';

const STORAGE_KEY = 'mixme.msc.config';
const FORMAT_OPTIONS: Array<{ id: CommandFormatValue; label: string }> = [
  { id: CommandFormat.LIGHTING, label: 'Lighting (0x01)' },
  { id: CommandFormat.SOUND, label: 'Sound (0x10)' },
  { id: CommandFormat.MOVING_LIGHTS, label: 'Moving Lights (0x02)' },
  { id: CommandFormat.VIDEO, label: 'Video (0x30)' },
  { id: CommandFormat.PROJECTION, label: 'Projection (0x40)' },
  { id: CommandFormat.MACHINERY, label: 'Machinery (0x20)' },
  { id: CommandFormat.ALL_TYPES, label: 'All types (0x7F)' },
];

interface MscConfig {
  enabled: boolean;
  outputId: string | null;
  deviceId: number;
  format: CommandFormatValue;
}

function readConfig(): MscConfig {
  try {
    if (typeof localStorage === 'undefined') return defaultConfig();
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultConfig();
    const obj = JSON.parse(raw);
    return {
      enabled: !!obj.enabled,
      outputId: typeof obj.outputId === 'string' ? obj.outputId : null,
      deviceId:
        typeof obj.deviceId === 'number' && obj.deviceId >= 0 && obj.deviceId <= 0x7F
          ? obj.deviceId
          : 0x7F,
      format:
        Object.values(CommandFormat).includes(obj.format) ? obj.format : CommandFormat.LIGHTING,
    };
  } catch {
    return defaultConfig();
  }
}

function defaultConfig(): MscConfig {
  return { enabled: false, outputId: null, deviceId: 0x7F, format: CommandFormat.LIGHTING };
}

function saveConfig(c: MscConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
    }
  } catch {
    // Quota / private mode — selection still active for the lifetime of the tab.
  }
}

export function MscPanel() {
  const [config, setConfig] = useState<MscConfig>(() => readConfig());
  const [ports, setPorts] = useState<MidiPortInfo[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const backendRef = useRef<MidiOutputBackend | null>(null);

  // Persist on every change.
  useEffect(() => {
    saveConfig(config);
  }, [config]);

  // Connect to the MIDI subsystem when enabled. We do this lazily so the
  // browser's MIDI permission prompt isn't fired on every page load —
  // only when the engineer asked for MSC.
  useEffect(() => {
    if (!config.enabled) return;
    let cancelled = false;
    (async () => {
      setErrorMsg(null);
      const backend = backendRef.current ?? createMidiBackend();
      backendRef.current = backend;
      try {
        if (backend instanceof WebMidiOutput) await backend.connect();
        if (cancelled) return;
        const list = backend.listOutputs();
        setPorts(list);
        // Re-select the previously-stored port if it's still attached.
        if (config.outputId && list.some((p) => p.id === config.outputId)) {
          await backend.selectOutput(config.outputId);
          setStatusMsg(`Connected — output: ${config.outputId}`);
        } else if (list.length > 0) {
          setStatusMsg(
            `Connected — ${list.length} output${list.length === 1 ? '' : 's'} available, none selected`
          );
        } else if (backend instanceof MockMidiOutput) {
          setStatusMsg('Mock MIDI mode — no real device. Pick the mock output to verify dispatch.');
        } else {
          setStatusMsg('Connected, but no MIDI outputs are attached.');
        }
      } catch (e: any) {
        if (cancelled) return;
        setErrorMsg(e?.message ?? String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [config.enabled, config.outputId]);

  // Cue-fire subscription. Watches the `lastFiredAt` timestamp because it
  // changes on every fire even when the same cue index re-fires, whereas
  // `lastFired` doesn't tick when the operator presses GO twice in a row
  // on a STOP'd cue.
  useEffect(() => {
    if (!config.enabled) return;
    const unsub = useStore.subscribe((state, prev) => {
      const now = state.cueList.lastFiredAt;
      const before = prev.cueList.lastFiredAt;
      if (now === before || now === undefined) return;
      const idx = state.cueList.lastFired;
      const cue = state.cueList.cues[idx];
      if (!cue) return;
      const backend = backendRef.current;
      if (!backend || backend.currentId === null) return;
      const packet = buildMscGo(config.deviceId, config.format, {
        cueNumber: cue.number,
      });
      try {
        backend.send(packet);
        setRecent((r) =>
          [`▶ MSC GO ${cue.number || '(no number)'} — ${cue.name}`, ...r].slice(0, 8)
        );
      } catch (e: any) {
        setErrorMsg(`MSC send failed: ${e?.message ?? e}`);
      }
    });
    return unsub;
  }, [config.enabled, config.deviceId, config.format]);

  function update(patch: Partial<MscConfig>) {
    setConfig((c) => ({ ...c, ...patch }));
  }

  async function pickPort(id: string) {
    const backend = backendRef.current;
    if (!backend) return;
    try {
      await backend.selectOutput(id);
      update({ outputId: id });
      setStatusMsg(`Output: ${id}`);
      setErrorMsg(null);
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  async function refreshPorts() {
    const backend = backendRef.current;
    if (!backend) return;
    try {
      if (backend instanceof WebMidiOutput) await backend.connect();
      setPorts(backend.listOutputs());
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  function fireTestGo() {
    const backend = backendRef.current;
    if (!backend || backend.currentId === null) {
      setErrorMsg('Pick an output first');
      return;
    }
    const packet = buildMscGo(config.deviceId, config.format, { cueNumber: 'TEST' });
    try {
      backend.send(packet);
      setRecent((r) => ['▶ MSC GO TEST', ...r].slice(0, 8));
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  /**
   * Send a bare MSC STOP. Useful as a panic button when a downstream
   * lighting or playback rig is mid-cue and the operator wants to halt
   * it without disturbing the local cue list. STOP is bodyless — the
   * receiver halts whatever it's currently playing.
   */
  function fireStop() {
    const backend = backendRef.current;
    if (!backend || backend.currentId === null) {
      setErrorMsg('Pick an output first');
      return;
    }
    try {
      backend.send(buildMscStop(config.deviceId, config.format));
      setRecent((r) => ['■ MSC STOP', ...r].slice(0, 8));
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  /**
   * Send a bare MSC RESUME — the inverse of STOP. The receiver is
   * expected to pick up where the most recent STOP'd cue left off. Some
   * playback machines treat RESUME as a no-op when nothing is paused;
   * MixMe doesn't try to track receiver state, so the operator gets the
   * raw packet they asked for.
   */
  function fireResume() {
    const backend = backendRef.current;
    if (!backend || backend.currentId === null) {
      setErrorMsg('Pick an output first');
      return;
    }
    try {
      backend.send(buildMscResume(config.deviceId, config.format));
      setRecent((r) => ['▶ MSC RESUME', ...r].slice(0, 8));
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            MIDI Show Control
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            Send <code>MSC GO</code> packets to a lighting console / playback rig on every
            cue fire. WebMIDI required — Chrome / Edge / Brave only.
          </div>
        </div>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-console-200">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
          />
          Enabled
        </label>
      </div>

      {config.enabled && (
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 items-end">
          <div>
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Output</div>
            <select
              value={config.outputId ?? ''}
              onChange={(e) => pickPort(e.target.value)}
              className="w-full bg-console-800 border border-console-600 rounded px-2 py-1 text-xs"
            >
              <option value="" disabled>
                {ports.length === 0 ? '(no outputs)' : 'Pick an output…'}
              </option>
              {ports.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id} {p.manufacturer ? `· ${p.manufacturer}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Device</div>
            <input
              type="number"
              min={0}
              max={127}
              value={config.deviceId}
              onChange={(e) => update({ deviceId: Number(e.target.value) || 0 })}
              className="w-20 bg-console-800 border border-console-600 rounded px-2 py-1 text-xs font-mono"
              title="0..126 = specific device, 127 = all-call (broadcast)"
            />
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Format</div>
            <select
              value={config.format}
              onChange={(e) => update({ format: Number(e.target.value) as CommandFormatValue })}
              className="bg-console-800 border border-console-600 rounded px-2 py-1 text-xs"
            >
              {FORMAT_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {config.enabled && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              onClick={fireTestGo}
              className="px-3 py-1 text-[11px] bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
              title="Send a bare MSC GO with cue number 'TEST' to the selected output"
            >
              ▶ Test GO
            </button>
            {/* STOP / RESUME — used as a runtime panic / un-panic button.
                Both packets are bodyless and well-formed regardless of the
                receiver's current state, so we don't disable them based on
                anything beyond "an output is selected" (handled inside
                fireStop / fireResume). The visual treatment uses the same
                console-grey vocabulary as Test GO; Stop gets a faint amber
                border because it's the destructive direction of the pair. */}
            <button
              onClick={fireStop}
              className="px-3 py-1 text-[11px] bg-console-800 hover:bg-console-700 border border-amber-500/30 hover:border-amber-500/60 rounded uppercase tracking-wider text-amber-200"
              title="Send a bare MSC STOP — halts whatever the downstream device is currently playing"
            >
              ■ STOP
            </button>
            <button
              onClick={fireResume}
              className="px-3 py-1 text-[11px] bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
              title="Send a bare MSC RESUME — picks up the most recently STOP'd cue"
            >
              ▶ RESUME
            </button>
          </div>
          <button
            onClick={refreshPorts}
            className="px-3 py-1 text-[11px] bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
          >
            Refresh ports
          </button>
        </div>
      )}

      {statusMsg && config.enabled && (
        <div className="text-[10px] text-console-400">{statusMsg}</div>
      )}
      {errorMsg && (
        <div className="text-[11px] text-red-400 border border-red-900/50 bg-red-950/20 rounded p-2">
          {errorMsg}
        </div>
      )}

      {recent.length > 0 && config.enabled && (
        <div className="border-t border-console-700 pt-2">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
            Recent dispatches
          </div>
          <ul className="font-mono text-[10.5px] space-y-0.5 text-console-300 max-h-24 overflow-y-auto">
            {recent.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
