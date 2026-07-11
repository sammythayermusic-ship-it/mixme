# MixMe v1.60 — Path B: Native LLM in the Tauri shell

**Scope of this run:** ~1 hour of autonomous work, build + verify + version bump + README. Start of the architecturally-right alternative to the WebLLM (WebGPU) path that v1.59 shipped. The WebLLM path stays — Path B is an *additional* backend that becomes preferred when MixMe is running inside the Tauri shell.

**Why Path B exists:** Memory note from v1.15 flagged that the cheap big win was prompt + validation + retry (Path A, shipped). The architecturally right move is llama.cpp + GBNF in the Rust shell because:
- llama.cpp on a modern Mac runs 7B-class models 2–4× faster than WebLLM, and 13B becomes feasible. Quality lift is real.
- GBNF (GGML Backus-Naur Form) constrains the decoder so the model *cannot* emit malformed JSON or invalid `AgentOp` shapes. Eliminates the validator/retry pressure currently absorbing latency on small models.
- Frees us from WebGPU compatibility issues (some Linux Tauri builds, older intel Macs).
- Web build still works — WebLLM remains the in-browser fallback.

---

## Architecture

```
┌─ Renderer (existing React app) ─────────────────────────────┐
│                                                              │
│  core/agent/planner.ts                                       │
│        │                                                     │
│        ├─→ planFromRules()           (unchanged)            │
│        │                                                     │
│        └─→ planFromLocalLlm()                                │
│              │                                               │
│              ├─→ WebLLM backend       (existing, browser)   │
│              │                                               │
│              └─→ Native backend       (NEW)                  │
│                    │                                         │
│                    │  window.__mixmeNativeLlm                │
│                    ▼                                         │
└────────────────────│─────────────────────────────────────────┘
                     │ Tauri invoke + event
                     ▼
┌─ Tauri main (Rust) ──────────────────────────────────────────┐
│  src-tauri/src/llm_bridge.rs                                 │
│       llm_load(path, n_ctx)                                  │
│       llm_unload()                                           │
│       llm_status()                                           │
│       llm_infer(system, user, grammar_gbnf, max_tokens)      │
│       event: llm://progress { phase, progress }              │
│                                                              │
│       depends on llama-cpp-2 crate (Rust bindings → llama.cpp)│
└──────────────────────────────────────────────────────────────┘
```

**Single source of truth for the grammar:** TypeScript generates the GBNF from the same `AgentOp` union shape `validateOp` already covers. Renderer sends the GBNF string with each `llm_infer` call. No duplicated schema in Rust.

---

## File-by-file work list

### 1. `src-tauri/Cargo.toml`
- Bump version `1.12.0` → `1.13.0`.
- Add deps:
  ```toml
  llama-cpp-2 = "0.1"     # Rust bindings to llama.cpp; supports GBNF
  anyhow      = "1"       # Error ergonomics, stays internal
  ```
- Keep release-profile settings as-is.

### 2. `src-tauri/src/llm_bridge.rs` (NEW)
Mirror the OSC bridge's shape — `OscBridgeState` is the template.

- `NativeLlmState { inner: Mutex<NativeLlmInner> }` managed by Tauri builder.
- `NativeLlmInner` holds: `Option<LlamaModel>`, `Option<LlamaContext>`, `LlmStatus` enum, `Option<String>` last_error, `Option<String>` loaded_model_path.
- Commands:
  - `#[tauri::command] async fn llm_load(path: String, n_ctx: u32, app: AppHandle, state: State<NativeLlmState>) -> Result<(), String>`
    - Validate `path` exists and ends in `.gguf`.
    - Spawn a `tokio::task::spawn_blocking` (llama.cpp is sync) that:
      1. Emits `llm://progress { phase: "loading", progress: 0.0 }`.
      2. Calls `LlamaBackend::init()` once (memoize via OnceCell — must only happen once per process).
      3. Loads the model file.
      4. Builds context with `n_ctx`.
      5. Emits `progress: 1.0, phase: "ready"`.
    - Store model + ctx in state. Set status to `Ready`.
    - On error, set status `Error`, stash message, return Err.
  - `#[tauri::command] async fn llm_unload(state: State<NativeLlmState>) -> Result<(), String>`
    - Drop the model + ctx. Status → `Idle`.
  - `#[tauri::command] async fn llm_status(state: State<NativeLlmState>) -> Result<LlmStatusReport, String>`
    - Returns `{ status, modelPath, lastError }`.
  - `#[tauri::command] async fn llm_infer(system_prompt: String, user_prompt: String, grammar_gbnf: Option<String>, max_tokens: u32, temperature: f32, state: State<NativeLlmState>) -> Result<String, String>`
    - Lock state; ensure status == Ready.
    - Build chat template prompt: `"<|system|>\n{system}\n<|user|>\n{user}\n<|assistant|>\n"` (Llama-3-style; correct template is model-dependent — for v1.60 we hardcode Llama-3 chat template since we'll recommend Llama-3-8B-Instruct.gguf as the canonical model. Note in code: future work to parameterize on model family.)
    - If `grammar_gbnf` is provided, compile to llama.cpp grammar and attach to sampler.
    - Generate up to `max_tokens` with greedy or low-temp sampling. Hard cap `max_tokens` server-side at 2048 to prevent runaway.
    - Return the assistant string.
- All commands are `async` for the renderer-facing API but the heavy work runs inside `spawn_blocking` so the event loop stays responsive.

### 3. `src-tauri/src/lib.rs`
- Add `mod llm_bridge;`.
- Add `NativeLlmState::default()` to `.manage(...)` chain.
- Add the four commands to `invoke_handler![]`.

### 4. `src/core/agent/grammar.ts` (NEW)
- Export `buildAgentOpGbnf(): string`.
- Generates a GBNF that constrains the model to emit `{ "note": string, "ops": [<AgentOp>, ...] }`.
- Defines named rules for each op family in the `AgentOp` union (channel-set-name, channel-set-color, channel-set-fader, …).
- Color enum: literal alternation of the 16 valid `ColorCode` strings.
- Numeric ranges: GBNF can't express `1..32` directly; encode as digit patterns (`[1-9]` | `[12][0-9]` | `3[0-2]`). For the common ranges (1..32 channels, 1..16 buses, 1..8 dca/aux/fxrtn, 1..6 matrix, 1..4 eq bands, 0..99 slots) provide pre-built rules: `idx-1-32`, `idx-1-16`, `idx-1-8`, etc.
- Fader values: `0..1` as `0(\\.\\d+)?` or `1(\\.0+)?`. dB values: signed decimal.
- Strings (names, notes): bounded `"[^"]{0,32}"` to stop runaway generation.
- Add a TS smoke test in `src/core/agent/grammar_test.ts` that exercises a few invariants:
  - Generated grammar is non-empty and contains the `root` rule.
  - Each `AgentOp` variant has a corresponding production in the grammar.
  - A spot-check fixture (a hand-written valid JSON plan) is *parseable* by a tiny GBNF parser we ship alongside (or, easier, just regex-check the grammar string for expected substrings — full parser is overkill for v1.60).
  - Total length stays under 16 KB (rough sanity bound on grammar size — bigger grammars hurt sampler throughput).

### 5. `src/desktop/installLlmBridge.ts` (NEW)
Mirror `installBridge.ts` for OSC.

```ts
interface NativeLlmHook {
  load(path: string, nCtx: number): Promise<void>;
  unload(): Promise<void>;
  status(): Promise<{ status: 'idle'|'loading'|'ready'|'error'; modelPath: string|null; lastError: string|null }>;
  infer(args: { systemPrompt: string; userPrompt: string; grammarGbnf?: string; maxTokens?: number; temperature?: number }): Promise<string>;
  onProgress(cb: (e: { phase: string; progress: number }) => void): () => void;
  isAvailable(): boolean;
}

declare global {
  interface Window { __mixmeNativeLlm?: NativeLlmHook }
}

export function installNativeLlmBridge(): void { /* no-op outside Tauri */ }
```

- Wrap `invoke('llm_load' | 'llm_unload' | …)`.
- Subscribe to `llm://progress` via Tauri event.
- `isAvailable()` returns `isTauri()`.
- Call `installNativeLlmBridge()` from `main.tsx` next to the existing OSC bridge install.

### 6. `src/core/agent/llm.ts` (MODIFIED)
- Add a `Backend = 'webllm' | 'native'` selector. Default: `'webllm'` for browser, prefer `'native'` when `window.__mixmeNativeLlm?.isAvailable()` is true *and* a model is loaded.
- New function: `planFromNativeLlm(prompt, scene)` — sibling to `planFromLocalLlm`.
  - Reuses `buildSceneDigest`, `SYSTEM_PROMPT`, `validateOp`, the existing retry loop *signatures*.
  - Calls `window.__mixmeNativeLlm.infer({ systemPrompt, userPrompt, grammarGbnf: buildAgentOpGbnf(), maxTokens: 2048, temperature: 0.0 })`.
  - With grammar-constrained decoding the JSON is structurally guaranteed, so we still run `validateOp` (semantic ranges, color enum membership, ratio snap-set) but typically expect zero retries.
- Refactor `planner.ts` to ask `llm.ts` "what's available" rather than hardcoding the WebLLM path:
  - `getBestLlmBackend(): 'webllm' | 'native' | null`
  - `planFromBestLlm(prompt, scene)` dispatches to whichever is loaded.
- Keep `planFromLocalLlm` exported under that name for backwards-compat with any callers we missed; internally it's now a thin wrapper around `planFromBestLlm`.
- Update `AgentPlan.source` union: `'rules' | 'llm-local' | 'llm-native'`.
- Update `describeOp` source-tag UI in `AgentBar` to render "Native model · llama-3-8b-instruct.Q4_K_M.gguf" with the model filename as the subtitle when `source === 'llm-native'`.

### 7. `src/components/setup/LocalAgentPanel.tsx` (MODIFIED)
- Add a "Native (Tauri) backend" section that's *only* visible when `isTauri()` is true.
  - File-picker button → calls Tauri's dialog plugin → returns absolute path.
  - "Load model" button → `__mixmeNativeLlm.load(path, 4096)`.
  - Progress bar wired to `onProgress`.
  - Status pill mirroring the WebLLM panel's idle/loading/ready/error states.
  - Unload button.
  - Persist last-loaded path in `localStorage` key `mixme.native-llm.last-path` so the user can re-load with one click after a desktop restart.
- Behavior: if both WebLLM and Native are loaded, Native wins (faster, deterministic JSON). Status banner explains that.

### 8. `package.json`
- Bump `"version": "1.59.0"` → `"1.60.0"`.

### 9. `README.md`
- Append a `### Added in v1.60` section at the top of the changelog area, following the established voice (long-form, dense, why-this-tradeoff-and-not-the-other). Include:
  - The new native LLM backend, what it's for, why it sits alongside (not replaces) WebLLM.
  - GBNF-constrained decoding eliminates malformed-JSON retry pressure.
  - The renderer-side detection logic (Native preferred when available).
  - The Setup panel additions.
  - What's *not* done yet: streaming, multi-model chat templates (Llama-3 template hardcoded — Qwen/Phi templates are a v1.61 item), built-in model downloads (operator manually drops a `.gguf` in for now — auto-download is v1.61+).
- Refresh the **Known limitations** section:
  - Strike "No undo" — undo shipped long ago.
  - Strike "Browser file API only" — Tauri shell removed that constraint.
  - Strike "Phase 4 — OSC connectivity" in Roadmap (shipped in v1.10).
  - Strike "Snippets & cues" (shipped).
  - Add: "Native LLM backend currently requires a Llama-3-format GGUF and a manually-chosen path. Auto-download + multi-template support pending."

### 10. `DESKTOP.md`
- Document the new build dep (llama.cpp comes in as a transitive C++ dep via `llama-cpp-2`; first `cargo build` will compile it — ~5 minutes on M-series).
- Note that Metal acceleration is on by default on macOS via the `metal` feature of `llama-cpp-2`.

---

## Verification gate

Before bumping version + writing README:

1. `npx tsc -b` — clean, no new errors.
2. `npm run test:scn` — passes (no changes to writer/parser, but rerun anyway).
3. `npm run test:smoke` — passes (existing 73 sections + new grammar section).
4. `cd src-tauri && cargo check --target aarch64-apple-darwin 2>&1` — clean. Full `cargo build` is *not* required for verification; we just need the crate to type-check and the dep graph to resolve. (Full release build pulls in llama.cpp's CMake step which we don't want eating the sandbox.)
5. `npx vite build` — clean. Bundle size diff: native bridge is tiny (~2 KB), grammar generator ~3 KB. WebLLM chunk size unchanged.
6. Run the standalone agent test: `npx tsx src/core/agent/_test.ts` — all assertions pass.
7. New `src/core/agent/grammar_test.ts` runs via `npx tsx` and passes.

## Risks / things that could go sideways

- **`llama-cpp-2` build complexity.** llama.cpp is a C++ project. `cargo check` should resolve the dep graph without compiling the C++, but if it can't, the run should report and proceed without the full build — `cargo check --no-default-features` is the escape hatch. The Rust API surface is what matters for v1.60; the actual native build can be debugged on real hardware separately.
- **GBNF expressivity.** GBNF doesn't express arbitrary number ranges. The "encode `1..32` as digit patterns" approach works but the resulting grammar is verbose. If grammar size blows past ~20 KB, fall back to looser bounds + post-validation (still better than today because the JSON *structure* is guaranteed).
- **Chat template guessing.** Llama-3 template is hardcoded. If the user happens to drop a Qwen GGUF in, the model will produce gibberish. Document this clearly in the panel UI ("Currently expects a Llama-3-format GGUF") and add a v1.61 todo for template detection / picker.
- **Disk space in the sandbox.** Current `/sessions/` is at 100% usage. The agent should clean `node_modules/.cache` and `dist/` before `cargo check` runs (`cargo check` itself needs ~500 MB of target/ space).

---

## Out of scope (v1.61+ candidates)

- Streaming inference + token-by-token chat UI.
- Per-model chat templates (Llama-2/3, Qwen, Phi, Mistral) with auto-detection from GGUF metadata.
- Auto-download via huggingface-cli equivalent / built-in catalog.
- Speculative decoding.
- Grammar caching (we rebuild GBNF on every infer call today; trivially memoizable).
- KV-cache reuse across calls (huge latency win for chat-style use).
