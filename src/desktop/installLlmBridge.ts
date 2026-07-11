// Renderer-side desktop-shell glue for the native LLM backend.
//
// When MixMe is running inside its Tauri shell, this module installs a
// `window.__mixmeNativeLlm` hook that the agent layer reaches for. It's
// a thin wrapper around Tauri's invoke + event APIs — converts the
// command surface defined in src-tauri/src/llm_bridge.rs into a
// renderer-friendly TypeScript interface.
//
// Mirrors the shape of installBridge.ts (the OSC bridge installer) so an
// engineer reading one already knows how the other behaves. The four
// commands map 1:1 to Rust handlers, the `llm://progress` event channel
// fans out to all registered listeners, and `isAvailable()` short-
// circuits the rest of the agent code on a plain browser.
//
// Why this lives in a separate file from the WebLLM provider (llm.ts):
//   - llm.ts has been the WebLLM (WebGPU, in-browser) provider since
//     v1.10. Keeping the native backend in its own bridge file keeps the
//     code-split boundary clean — installLlmBridge.ts can be imported
//     unconditionally because it does no work on the web build, while
//     the WebLLM bundle stays a lazy import gated on a "load model"
//     click.
//   - The native bridge is shell-bound (Tauri-only) like the OSC bridge;
//     grouping it under src/desktop/ groups all the Tauri-only modules
//     together for `tsc -b`'s configuration-of-includes pass.
//
// What this file deliberately does NOT do:
//   - It does not import @tauri-apps/api at the top level. The web
//     bundle would fail to resolve that import; we lazy-import inside
//     `installNativeLlmBridge()` which short-circuits on non-Tauri.
//   - It does not own any state about the loaded model. That state
//     lives on the Rust side; the renderer asks for status via
//     `status()` and re-renders accordingly. Keeps the two sides from
//     drifting on which is the source of truth.
//   - It does not build the GBNF grammar — that's grammar.ts's job. The
//     renderer-side planner (llm.ts) calls `buildAgentOpGbnf()` once
//     per planning call and passes the string through here verbatim.

import { isTauri } from './installBridge';

/** Discriminator string for the chat-template family detected at load time
 *  from the GGUF's `tokenizer.chat_template` / `general.architecture`
 *  metadata. `'unknown'` means detection fell off the end of both signals
 *  — the load still produces output (the Rust side falls back to the
 *  Llama-3 layout) but the Setup panel raises a warning. */
export type NativeChatTemplate = 'llama-3' | 'qwen-2' | 'phi-3' | 'mistral' | 'unknown';

/** Status snapshot returned by `__mixmeNativeLlm.status()`. Mirrors the
 *  Rust-side LlmStatusReport struct exactly — Tauri serialises the
 *  serde-camelCase struct to JS, and we keep the renderer-side type in
 *  the same shape so the two sides can be compared in code-review with
 *  a single grep. */
export interface NativeLlmStatusReport {
  status: 'idle' | 'loading' | 'ready' | 'error';
  modelPath: string | null;
  lastError: string | null;
  /** True only when the binary was built with the `native-llm` Cargo
   *  feature. When false the bridge commands still respond but `load`
   *  returns an error — the renderer surfaces "rebuild with
   *  --features native-llm" via the Setup panel. */
  featureEnabled: boolean;
  /** Chat-template family detected from the loaded GGUF's metadata.
   *  Null before any model is loaded (or after unload). Renderer uses
   *  this to surface "Detected: <family>" + the warning banner when the
   *  family came back `'unknown'`. */
  chatTemplate: NativeChatTemplate | null;
}

/** Native LLM bridge hook surface. Designed to be the smallest possible
 *  surface that still lets the agent layer drive load / infer / status
 *  without knowing about Tauri specifics. */
export interface NativeLlmHook {
  /** Load a GGUF model from `path` with a context window of `nCtx`
   *  tokens. Recommended default is 4096; larger costs more RAM and
   *  longer prefill time per call. */
  load(path: string, nCtx: number): Promise<void>;
  /** Drop the loaded model + context, freeing host RAM. Safe to call
   *  when nothing is loaded. */
  unload(): Promise<void>;
  /** Snapshot the bridge's state — what the Setup panel renders. */
  status(): Promise<NativeLlmStatusReport>;
  /** Single-shot completion. The grammar is optional; when present the
   *  decoder is hard-fenced to it (GBNF-constrained sampling). */
  infer(args: {
    systemPrompt: string;
    userPrompt: string;
    grammarGbnf?: string;
    maxTokens?: number;
    temperature?: number;
  }): Promise<string>;
  /** Subscribe to `llm://progress` events emitted from the Rust side
   *  during model load. Returns an unsubscribe function. */
  onProgress(cb: (e: NativeLlmProgressEvent) => void): () => void;
  /** True when the renderer is inside the Tauri shell *and* this bridge
   *  has been installed. Used by llm.ts to decide whether to prefer
   *  the native backend. */
  isAvailable(): boolean;
}

export interface NativeLlmProgressEvent {
  phase: string;
  progress: number;
  text: string;
}

declare global {
  interface Window {
    __mixmeNativeLlm?: NativeLlmHook;
  }
}

/**
 * Install the native LLM bridge hook on `window`. Safe to call from a
 * plain browser — it's a no-op there. Idempotent: calling twice does
 * nothing the second time. Designed to be invoked from main.tsx so the
 * hook is present before any feature code reaches for it.
 *
 * Returns a promise that resolves when the hook is in place; awaitable
 * but main.tsx fires-and-forgets it (the chain costs <1 ms when Tauri's
 * present and is instant otherwise).
 */
export async function installNativeLlmBridge(): Promise<void> {
  if (!isTauri()) return;
  if (window.__mixmeNativeLlm) return; // already installed

  // Lazy-imported so a plain `vite build` (web) doesn't fail when
  // `@tauri-apps/api` isn't installed. This file is harmless in the
  // web bundle because installNativeLlmBridge() returns early on
  // non-Tauri.
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');

  // Set up the progress-event fan-out. The Rust side emits one
  // `llm://progress` event per load-phase tick; we dispatch each event
  // to every subscriber currently registered. The pattern mirrors
  // installBridge.ts's `osc://packet` fan-out for symmetry.
  const progressSubscribers = new Set<(e: NativeLlmProgressEvent) => void>();
  await listen<NativeLlmProgressEvent>('llm://progress', (e) => {
    const payload = e.payload;
    if (!payload) return;
    for (const cb of progressSubscribers) cb(payload);
  });

  const hook: NativeLlmHook = {
    async load(path, nCtx) {
      await invoke('llm_load', { path, nCtx });
    },
    async unload() {
      await invoke('llm_unload');
    },
    async status() {
      return (await invoke('llm_status')) as NativeLlmStatusReport;
    },
    async infer(args) {
      // Tauri command parameters use serde's default camelCase
      // conversion — we keep the renderer-side names aligned so the
      // marshalling is a straight pass-through. The Rust signature
      // expects systemPrompt / userPrompt / grammarGbnf / maxTokens /
      // temperature.
      return (await invoke('llm_infer', {
        systemPrompt: args.systemPrompt,
        userPrompt: args.userPrompt,
        grammarGbnf: args.grammarGbnf,
        maxTokens: args.maxTokens,
        temperature: args.temperature,
      })) as string;
    },
    onProgress(cb) {
      progressSubscribers.add(cb);
      return () => progressSubscribers.delete(cb) as unknown as void;
    },
    isAvailable() {
      return isTauri();
    },
  };

  window.__mixmeNativeLlm = hook;
}
