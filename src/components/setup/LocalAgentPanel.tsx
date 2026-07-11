// Setup-tab panel for the on-device language model. Gates the download
// (a 1-5 GB commitment is not the kind of thing we trigger silently) and
// surfaces:
//   - The currently-active model id + status (idle / loading / ready / error).
//   - A picker so an engineer can swap models — defaults to Llama 3.2 3B
//     ("recommended"), with smaller / larger options for different
//     hardware.
//   - A live progress bar while WebLLM is downloading + compiling.
//   - "Load now" / "Unload" buttons that mirror what the chat composer's
//     pill action does, surfaced here for engineers who'd rather not
//     touch the chat surface.
//
// The panel is intentionally explicit about disk + privacy implications
// — the operator should not be surprised by a multi-gigabyte download or
// confused about whether their prompts leave the machine. They don't:
// inference happens entirely in WebGPU.

import { useEffect, useRef, useState } from 'react';
import {
  AVAILABLE_MODELS,
  getCurrentModelId,
  getLastLlmError,
  getLlmStatus,
  isWebGpuAvailable,
  loadLocalLlm,
  subscribeLlmStatus,
  unloadLocalLlm,
  type LlmProgress,
  type LlmStatus,
  // Native (Tauri / llama.cpp) backend — v1.60+. The hooks below mirror
  // the WebLLM-side surface above so this panel can render both backends
  // with the same set of state-pill / progress-bar / load-button pieces.
  getNativeLlmChatTemplate,
  getNativeLlmLastError,
  getNativeLlmModelLabel,
  getNativeLlmModelPath,
  getNativeLlmStatus,
  isNativeLlmAvailable,
  isNativeLlmFeatureEnabled,
  loadNativeLlm,
  refreshNativeLlmStatus,
  subscribeNativeLlmProgress,
  subscribeNativeLlmStatus,
  unloadNativeLlm,
  type NativeChatTemplate,
  type NativeLlmStatus,
} from '../../core/agent/llm';
import {
  loadLocalAgentSettings,
  saveLocalAgentSettings,
} from '../../core/agent/settings';
import { isTauri } from '../../desktop/installBridge';

/** localStorage key for the last-loaded native GGUF path. We persist this
 *  so a desktop restart can offer a one-click reload of the operator's
 *  most-recent model without having to walk the file dialog again. */
const NATIVE_LLM_LAST_PATH_KEY = 'mixme.native-llm.last-path';

export function LocalAgentPanel() {
  const [settings, setSettings] = useState(() => loadLocalAgentSettings());
  const [status, setStatus] = useState<LlmStatus>(getLlmStatus());
  const [activeModelId, setActiveModelId] = useState<string | null>(getCurrentModelId());
  const [progress, setProgress] = useState<LlmProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(getLastLlmError());
  // Wall-clock guard for the "this is taking forever" callout. We flip
  // `loadStuck` to true 60 s after a load starts so the panel can suggest
  // dropping to a smaller model. Cleared on unload / completion / unmount.
  const [loadStuck, setLoadStuck] = useState(false);
  const stuckTimerRef = useRef<number | null>(null);

  // Subscribe to engine state so the panel stays in sync if the chat
  // composer kicks off a load (or vice-versa).
  useEffect(() => {
    return subscribeLlmStatus(() => {
      setStatus(getLlmStatus());
      setActiveModelId(getCurrentModelId());
      setErrorMsg(getLastLlmError());
    });
  }, []);

  // Make sure the stuck-timer doesn't outlive the component.
  useEffect(() => {
    return () => {
      if (stuckTimerRef.current !== null) {
        window.clearTimeout(stuckTimerRef.current);
      }
    };
  }, []);

  function update(patch: Partial<typeof settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveLocalAgentSettings(next);
  }

  function clearStuckTimer() {
    if (stuckTimerRef.current !== null) {
      window.clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
    setLoadStuck(false);
  }

  async function startLoad() {
    update({ enabled: true });
    setErrorMsg(null);
    setProgress({ progress: 0, text: 'starting…' });
    clearStuckTimer();
    stuckTimerRef.current = window.setTimeout(() => setLoadStuck(true), 60_000);
    try {
      await loadLocalLlm(settings.modelId, (p) => setProgress(p));
      setProgress(null);
    } catch (e) {
      setProgress(null);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      clearStuckTimer();
    }
  }

  async function unload() {
    await unloadLocalLlm();
    setProgress(null);
    clearStuckTimer();
  }

  const webgpuAvailable = isWebGpuAvailable();
  const selected = AVAILABLE_MODELS.find((m) => m.id === settings.modelId);
  const isLoading = status === 'loading';
  const isReady = status === 'ready';

  return (
    <div className="space-y-3">
    <section
      className="rounded border p-4 space-y-3"
      style={{ background: '#0c0e13', borderColor: '#1f2734' }}
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-[13px] font-semibold text-console-100 tracking-wide">
            Local Agent — WebLLM
          </h2>
          <p className="text-[11px] text-console-400 mt-0.5">
            Optional on-device language model for prompts the rules engine doesn't recognise. Runs entirely offline via WebGPU — no API keys, no network calls during inference.
          </p>
        </div>
        <span
          className="text-[10px] uppercase tracking-widest px-2 py-0.5 rounded font-bold"
          style={{
            background:
              status === 'ready' ? '#10b98133'
              : status === 'loading' ? '#f59e0b33'
              : status === 'error' ? '#dc262633'
              : '#1f2734',
            color:
              status === 'ready' ? '#6ee7b7'
              : status === 'loading' ? '#fcd34d'
              : status === 'error' ? '#fca5a5'
              : '#94a3b8',
          }}
        >
          {status}
        </span>
      </header>

      {!webgpuAvailable && (
        <div
          className="text-[11px] p-2 rounded leading-relaxed"
          style={{
            background: '#dc262622',
            border: '1px solid #dc262644',
            color: '#fca5a5',
          }}
        >
          WebGPU is not available in this build. The local model needs WebGPU to run — try a recent build of Tauri / Chrome / Edge / Safari Tech Preview. Until then, the rules engine is the only path.
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 items-end">
        <label className="block">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
            Model
          </div>
          <select
            value={settings.modelId}
            onChange={(e) => update({ modelId: e.target.value })}
            disabled={isLoading || !webgpuAvailable}
            className="w-full bg-console-950 border border-console-700 rounded px-2 py-1.5 text-[12px] text-console-100 disabled:opacity-50"
          >
            {AVAILABLE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} — ~{m.sizeGb} GB{m.tag ? ` · ${m.tag}` : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          {!isReady ? (
            <button
              onClick={startLoad}
              disabled={isLoading || !webgpuAvailable}
              className="px-3 py-1.5 text-[11px] uppercase tracking-wider rounded font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                background: 'linear-gradient(180deg, #3b82f6 0%, #2563eb 100%)',
                color: '#fff',
                border: '1px solid #2563eb',
              }}
              type="button"
            >
              {isLoading ? 'Loading…' : 'Load model'}
            </button>
          ) : (
            <button
              onClick={unload}
              className="px-3 py-1.5 text-[11px] uppercase tracking-wider rounded bg-console-700 hover:bg-console-600 border border-console-600 text-console-100 transition-colors"
              type="button"
            >
              Unload
            </button>
          )}
        </div>
      </div>

      {selected && !isReady && (
        <div className="text-[10.5px] text-console-500 leading-relaxed">
          First load downloads ~{selected.sizeGb} GB of model weights into the browser cache. Subsequent loads are local-only and take a few seconds. You can switch models any time from this picker.
        </div>
      )}

      {isLoading && progress && (
        <div className="space-y-1.5">
          <div
            className="h-1.5 rounded overflow-hidden"
            style={{ background: '#1f2734' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, progress.progress * 100))}%`,
                background: 'linear-gradient(90deg, #3b82f6 0%, #60a5fa 100%)',
              }}
            />
          </div>
          <div className="text-[10.5px] text-console-400 font-mono truncate">
            {progress.text || 'preparing…'}
          </div>
          {/* Once the download phase finishes (>= ~95%), WebLLM hands the
              weights to WebGPU for shader compilation. That phase emits no
              progress events, so the bar appears frozen — this hint stops
              the operator from thinking the load hung. Compile time scales
              with model size: 3B ≈ 5-15 s, 7B ≈ 30-90 s, 8B can hit 2 min. */}
          {progress.progress >= 0.95 && (
            <div className="text-[10.5px] text-amber-300 leading-relaxed">
              Download complete — now compiling WebGPU shaders. The bar will look stuck for 30–90 s on first load (longer for 7B / 8B). Don't close the tab; this only happens once per model.
            </div>
          )}
        </div>
      )}

      {/* "Real" stuck warning: 60 s in and we still haven't returned. Most
          common cause is the operator picked a 7B/8B model on hardware
          that's struggling to compile the shader graph. Suggest the
          recommended 3B as an out without forcing it on them. */}
      {isLoading && loadStuck && (
        <div
          className="text-[10.5px] p-2 rounded leading-relaxed"
          style={{
            background: '#f59e0b22',
            border: '1px solid #f59e0b44',
            color: '#fcd34d',
          }}
        >
          This is taking longer than usual. Larger models can take 1–3 minutes on first load while WebGPU compiles the shader graph. If you'd rather not wait, click <strong>Unload</strong>, switch to <strong>Llama 3.2 3B</strong> (the recommended default — compiles in seconds), and load again.
        </div>
      )}

      {isReady && activeModelId && (
        <div className="text-[10.5px] text-emerald-300 leading-relaxed">
          Ready · <span className="font-mono">{activeModelId}</span>. Prompts the rules engine doesn't catch will fall through to the local model.
        </div>
      )}

      {status === 'error' && errorMsg && (
        <div
          className="text-[10.5px] p-2 rounded leading-relaxed font-mono"
          style={{
            background: '#dc262622',
            border: '1px solid #dc262644',
            color: '#fca5a5',
          }}
        >
          {errorMsg}
        </div>
      )}

      <label className="flex items-start gap-2 text-[11px] text-console-300 cursor-pointer">
        <input
          type="checkbox"
          checked={settings.loadOnBoot}
          onChange={(e) => update({ loadOnBoot: e.target.checked })}
          className="mt-0.5"
        />
        <span className="leading-snug">
          Load on app launch
          <span className="block text-[10px] text-console-500 mt-0.5">
            Pre-warm the model when MixMe starts so the first prompt is instant. Off by default — startup time matters more for most operators.
          </span>
        </span>
      </label>
    </section>

    {/* Native (Tauri / llama.cpp) backend — v1.60+. Only renders in the
        desktop shell because there is no native filesystem / native
        threading available in a plain browser. The panel mirrors the
        WebLLM section above (status pill, load / unload buttons, progress
        bar, error block) so an operator who's used one already knows how
        the other behaves. */}
    {isTauri() && <NativeLlmSection />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Native (Tauri / llama.cpp) backend panel section.
//
// Why this is a separate component rather than more JSX in LocalAgentPanel:
//   - The native bridge has its own state machine + listener subscription
//     that should only run when the panel is visible AND we're inside the
//     Tauri shell. Splitting into a component lets the parent gate on
//     `isTauri()` without paying for the effects on the web build.
//   - The native bridge calls a Tauri-only dialog plugin (`@tauri-apps/
//     plugin-dialog`) for the file picker; lazy-importing keeps that out
//     of the web bundle.
//
// What "native LLM not compiled in" means here:
//   The bridge always installs in a Tauri build, but the `native-llm`
//   Cargo feature is OFF by default (it pulls in a 5-minute CMake build).
//   When the feature is off, `load()` fails with a clean error message
//   pointing at DESKTOP.md. We surface that as a banner so the operator
//   isn't left guessing why the load button errored out.
// ---------------------------------------------------------------------------

function NativeLlmSection() {
  const [status, setStatus] = useState<NativeLlmStatus>(getNativeLlmStatus());
  const [modelLabel, setModelLabel] = useState<string | null>(getNativeLlmModelLabel());
  const [modelPath, setModelPath] = useState<string | null>(getNativeLlmModelPath());
  const [errorMsg, setErrorMsg] = useState<string | null>(getNativeLlmLastError());
  const [featureEnabled, setFeatureEnabled] = useState<boolean>(isNativeLlmFeatureEnabled());
  const [chatTemplate, setChatTemplate] = useState<NativeChatTemplate | null>(getNativeLlmChatTemplate());
  const [progress, setProgress] = useState<{ phase: string; progress: number; text: string } | null>(null);
  // Persisted last-loaded path for the one-click reload affordance after a
  // desktop restart. Read once on mount, written whenever a load succeeds.
  const [persistedPath, setPersistedPath] = useState<string | null>(() => {
    try { return window.localStorage.getItem(NATIVE_LLM_LAST_PATH_KEY); }
    catch { return null; }
  });

  // Initial status fetch + subscriptions. We pull the snapshot from the
  // Rust side once on mount so the panel reflects whatever state the
  // bridge is in (e.g. if the user re-opened the Setup tab while the
  // model is still loaded from a previous session).
  useEffect(() => {
    if (!isNativeLlmAvailable()) return;
    refreshNativeLlmStatus().catch(() => { /* surfaced via errorMsg below */ });
    const unsubStatus = subscribeNativeLlmStatus(() => {
      setStatus(getNativeLlmStatus());
      setModelLabel(getNativeLlmModelLabel());
      setModelPath(getNativeLlmModelPath());
      setErrorMsg(getNativeLlmLastError());
      setFeatureEnabled(isNativeLlmFeatureEnabled());
      setChatTemplate(getNativeLlmChatTemplate());
    });
    const unsubProgress = subscribeNativeLlmProgress((e) => {
      setProgress(e);
      // Auto-clear once a non-loading phase arrives. Errors stay on the
      // dedicated error row below.
      if (e.phase !== 'loading') {
        // Defer one tick so the final 100% paints before we hide the bar.
        window.setTimeout(() => setProgress(null), 200);
      }
    });
    return () => {
      unsubStatus();
      unsubProgress();
    };
  }, []);

  async function pickAndLoad() {
    setErrorMsg(null);
    setProgress({ phase: 'loading', progress: 0, text: 'opening file picker…' });
    try {
      // Lazy-import the Tauri dialog plugin so the web build doesn't
      // trip on the missing module.
      const { open } = await import('@tauri-apps/plugin-dialog');
      const result = await open({
        multiple: false,
        directory: false,
        title: 'Choose a GGUF model file',
        filters: [{ name: 'GGUF models', extensions: ['gguf'] }],
      });
      if (typeof result !== 'string') {
        // User cancelled the dialog.
        setProgress(null);
        return;
      }
      await loadNativeLlm(result, 4096);
      // On success, remember the path. We don't trigger an auto-load
      // next session — that's a destructive RAM commitment and should
      // remain operator-driven — but the "Reload last" button lets the
      // operator restore the prior model in one click.
      try { window.localStorage.setItem(NATIVE_LLM_LAST_PATH_KEY, result); }
      catch { /* localStorage may be unavailable in some contexts */ }
      setPersistedPath(result);
    } catch (e) {
      setProgress(null);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  }

  async function reloadLast() {
    if (!persistedPath) return;
    setErrorMsg(null);
    setProgress({ phase: 'loading', progress: 0, text: 'reloading…' });
    try {
      await loadNativeLlm(persistedPath, 4096);
    } catch (e) {
      setProgress(null);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  }

  async function unload() {
    setErrorMsg(null);
    try {
      await unloadNativeLlm();
      setProgress(null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  }

  const isLoading = status === 'loading';
  const isReady = status === 'ready';

  return (
    <section
      className="rounded border p-4 space-y-3"
      style={{ background: '#0c0e13', borderColor: '#1f2734' }}
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-[13px] font-semibold text-console-100 tracking-wide">
            Local Agent — Native (Tauri)
          </h2>
          <p className="text-[11px] text-console-400 mt-0.5">
            llama.cpp-backed local LLM running in the Tauri main process. GBNF grammar constraints make the JSON output syntactically guaranteed — no malformed-plan retries. Preferred over WebLLM when both backends are loaded.
          </p>
        </div>
        <span
          className="text-[10px] uppercase tracking-widest px-2 py-0.5 rounded font-bold"
          style={{
            background:
              status === 'ready' ? '#10b98133'
              : status === 'loading' ? '#f59e0b33'
              : status === 'error' ? '#dc262633'
              : '#1f2734',
            color:
              status === 'ready' ? '#6ee7b7'
              : status === 'loading' ? '#fcd34d'
              : status === 'error' ? '#fca5a5'
              : '#94a3b8',
          }}
        >
          {status}
        </span>
      </header>

      {!featureEnabled && (
        <div
          className="text-[11px] p-2 rounded leading-relaxed"
          style={{
            background: '#f59e0b22',
            border: '1px solid #f59e0b44',
            color: '#fcd34d',
          }}
        >
          The native LLM backend was not compiled into this build. Rebuild from source with <code className="font-mono text-[10.5px]">cargo build --features native-llm</code> (see <strong>DESKTOP.md</strong>). The WebLLM backend above continues to work in the meantime.
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-end">
        {!isReady ? (
          <>
            <button
              onClick={pickAndLoad}
              disabled={isLoading || !featureEnabled}
              className="px-3 py-1.5 text-[11px] uppercase tracking-wider rounded font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                background: 'linear-gradient(180deg, #10b981 0%, #047857 100%)',
                color: '#fff',
                border: '1px solid #047857',
              }}
              type="button"
            >
              {isLoading ? 'Loading…' : 'Choose GGUF + load'}
            </button>
            {persistedPath && !isLoading && featureEnabled && (
              <button
                onClick={reloadLast}
                className="px-3 py-1.5 text-[11px] uppercase tracking-wider rounded bg-console-700 hover:bg-console-600 border border-console-600 text-console-100 transition-colors"
                type="button"
                title={persistedPath}
              >
                Reload last
              </button>
            )}
          </>
        ) : (
          <button
            onClick={unload}
            className="px-3 py-1.5 text-[11px] uppercase tracking-wider rounded bg-console-700 hover:bg-console-600 border border-console-600 text-console-100 transition-colors"
            type="button"
          >
            Unload
          </button>
        )}
      </div>

      {persistedPath && !isReady && (
        <div className="text-[10.5px] text-console-500 leading-relaxed truncate" title={persistedPath}>
          Last loaded: <span className="font-mono">{persistedPath}</span>
        </div>
      )}

      {isLoading && progress && (
        <div className="space-y-1.5">
          <div
            className="h-1.5 rounded overflow-hidden"
            style={{ background: '#1f2734' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${Math.min(100, Math.max(0, progress.progress * 100))}%`,
                background: 'linear-gradient(90deg, #10b981 0%, #34d399 100%)',
              }}
            />
          </div>
          <div className="text-[10.5px] text-console-400 font-mono truncate">
            {progress.text || 'preparing…'}
          </div>
        </div>
      )}

      {isReady && modelLabel && (
        <div className="text-[10.5px] text-emerald-300 leading-relaxed">
          Ready · <span className="font-mono">{modelLabel}</span>{chatTemplate && chatTemplate !== 'unknown' && (
            <> · detected family <span className="font-mono">{CHAT_TEMPLATE_LABELS[chatTemplate]}</span></>
          )}. Prompts that fall past the rules engine are planned by this backend; the WebLLM backend, if also loaded, is held in reserve.
        </div>
      )}

      {/* v1.61 unknown-template warning. The Rust bridge falls back to the
          Llama-3 formatter when detection comes back unknown so the load
          still produces *some* output — but we don't trust it silently.
          The banner sits between the ready-line and the error row so an
          operator who just loaded the model sees it next to the ready
          confirmation. */}
      {isReady && chatTemplate === 'unknown' && (
        <div
          className="text-[10.5px] p-2 rounded leading-relaxed"
          style={{
            background: '#f59e0b22',
            border: '1px solid #f59e0b44',
            color: '#fcd34d',
          }}
        >
          <strong>Chat template not detected.</strong> The loaded GGUF doesn't carry a recognisable <span className="font-mono">tokenizer.chat_template</span> field or <span className="font-mono">general.architecture</span> value (Llama-3 / Qwen 2 / Phi-3 / Mistral). The bridge will use the Llama-3 layout as a fallback, but plans may come back malformed — verify the model output and consider trying a different model.
        </div>
      )}

      {status === 'error' && errorMsg && (
        <div
          className="text-[10.5px] p-2 rounded leading-relaxed font-mono"
          style={{
            background: '#dc262622',
            border: '1px solid #dc262644',
            color: '#fca5a5',
          }}
        >
          {errorMsg}
        </div>
      )}

      <div className="text-[10px] text-console-500 leading-relaxed border-t border-console-800 pt-2">
        <strong className="text-console-400">Supported chat-template families: Llama-3, Qwen 2, Phi-3, Mistral.</strong> The bridge sniffs <span className="font-mono">tokenizer.chat_template</span> from the GGUF metadata at load time and falls back to <span className="font-mono">general.architecture</span> when the template field is absent — so a Qwen 2.5 7B Instruct GGUF works through the same picker as a Llama-3-8B-Instruct GGUF without any manual configuration. Metal acceleration is on by default on macOS.
      </div>
    </section>
  );
}

/** Friendly labels for the chat-template families surfaced by the Rust
 *  side. Kept here next to the renderer because the wire-shape values
 *  are stable kebab-case identifiers, but the operator-facing strings
 *  belong in UI code where copy review happens. */
const CHAT_TEMPLATE_LABELS: Record<Exclude<NativeChatTemplate, 'unknown'>, string> = {
  'llama-3': 'Llama 3',
  'qwen-2': 'Qwen 2',
  'phi-3': 'Phi 3',
  mistral: 'Mistral',
};
