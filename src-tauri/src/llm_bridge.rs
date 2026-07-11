// Native LLM bridge — the renderer can't run a quantised model the way
// llama.cpp can. WebLLM (WebGPU, in-browser) handles the web build; this
// module handles the Tauri desktop build, where we have native access to
// the file system, CPU/Metal threads, and the operator's full RAM budget.
//
// Architecture parallels osc_bridge.rs deliberately: shared `Mutex`-wrapped
// state managed by Tauri's builder, async commands that wrap synchronous
// `spawn_blocking` work, and progress notifications fanned out to the
// renderer via Tauri events on a `llm://progress` channel. Keeps the
// renderer-side bridge wrapper symmetrical between OSC and LLM and means
// any operator looking at one for an answer can reason about the other.
//
// Four commands are exposed:
//
//   llm_load(path, n_ctx)    — point at a .gguf on disk, allocate the
//                              model + context, and emit progress events
//                              while loading. Idempotent in the strict
//                              sense: a second call replaces the loaded
//                              model (frees the prior one first).
//   llm_unload()             — drop the model + context, freeing host
//                              RAM / Metal pages.
//   llm_status()             — quick snapshot of state for the Setup
//                              panel pill (idle / loading / ready /
//                              error + last error message + path).
//   llm_infer(system, user,  — single-shot completion. Accepts an
//             grammar_gbnf,    optional GBNF grammar string; if provided
//             max_tokens,      we compile it and attach to the sampler
//             temperature)     so the decoder is hard-fenced into the
//                              schema. Returns the assistant string.
//
// Why we cap `max_tokens` server-side: a misconfigured renderer call asking
// for 10k tokens would tie up CPU/Metal for minutes; the ceiling of 2048
// is a guardrail rather than a target. The MixMe plans we generate are
// typically 200-600 tokens.
//
// Feature gating ("native-llm"):
//
// The actual llama.cpp linkage lives behind the `native-llm` Cargo
// feature. Off by default because (a) llama.cpp brings in a CMake + C++
// build step that takes ~5 minutes on first build and we don't want to
// punish web-only builds with that wait, and (b) the v1.60 ship goal is
// to land the *plumbing* — the command surface, the event channel, the
// renderer-side wrapper — and let the user opt into the heavier native
// codepath once they're ready. When the feature is off, the commands
// still exist but return a clean "native LLM support not compiled in"
// error rather than panicking; the renderer surfaces that as a UI banner
// pointing at the build instructions in DESKTOP.md.
//
// What's deliberately not here (v1.62+ candidates):
//   - Streaming inference (token-by-token via events). The current API is
//     single-shot because the grammar-constrained outputs are short and
//     the user-visible win of streaming is marginal in our use case.
//   - KV-cache reuse across calls. Each infer() starts from a fresh
//     prefill; for chat-style use we'd want to keep the system prompt
//     prefilled. Not needed for the plan-once workflow MixMe uses today.
//
// What changed in v1.61:
//
//   Multi-family chat-template auto-detection. v1.60 hardcoded the
//   Llama-3-Instruct chat template at the bridge level — fine for the
//   canonical recommendation but Qwen 2.5 / Phi-3 / Mistral GGUFs use
//   distinct special-token shapes (<|im_start|>, <|user|>, [INST]/[/INST]
//   respectively) and producing the wrong shape in front of them yields
//   the model emitting plausible-looking gibberish that the validator
//   then rejects with no clear signal *why*. v1.61 reads the GGUF
//   metadata at load time, sniffs `tokenizer.chat_template` (the Jinja
//   string the model author baked in) and falls back to
//   `general.architecture` when the template is absent — then dispatches
//   prompt formatting in `format_chat_prompt` on a `ChatTemplate` enum
//   covering Llama-3 / Qwen-2 / Phi-3 / Mistral / Unknown. The detected
//   family flows out through `llm_status` so the renderer's Setup panel
//   can render it ("Detected: Qwen 2.5 family") and a Mistral-arch GGUF
//   now works through the same load+infer path as a Llama-3 GGUF without
//   the operator having to know anything about chat templates. Unknown
//   detection falls back to the Llama-3 formatter so the load still
//   produces *something* the operator can inspect — but the panel
//   surfaces a warning banner so they know to verify the output rather
//   than trust it silently. The detection logic itself (`detect_template`)
//   is a pure function over two optional strings and is covered by unit
//   tests at the bottom of this file.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

// We pull in llama-cpp-2 only when the `native-llm` feature is on. The
// rest of the file compiles either way; the load/infer commands return a
// clean error when the feature is off.
#[cfg(feature = "native-llm")]
use std::path::PathBuf;

/// Status enum surfaced to the renderer through `llm_status`. Mirrors the
/// shape of the WebLLM `LlmStatus` union in llm.ts so the Setup panel can
/// reuse its status-pill rendering between backends.
#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LlmStatus {
    #[default]
    Idle,
    Loading,
    Ready,
    Error,
}

/// Which chat-template family the loaded GGUF speaks. Detected at load
/// time from the model's metadata (see `detect_template`) and surfaced
/// to the renderer through `llm_status` so the Setup panel can render
/// the family + the matching warning when detection failed. Renderer-
/// side type is `'llama-3' | 'qwen-2' | 'phi-3' | 'mistral' | 'unknown'`
/// — the kebab-case rename keeps the JSON wire shape readable.
///
/// Why an enum rather than a free string: forces every code path that
/// constructs a template to pick from the closed set the formatter
/// supports, and forces every code path that *consumes* a template to
/// handle every variant exhaustively at the match site. Adding a fifth
/// family (e.g. Gemma) is then a one-line compiler-driven change rather
/// than a search-the-codebase-for-string-matches change.
#[derive(Default, Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ChatTemplate {
    Llama3,
    Qwen2,
    Phi3,
    Mistral,
    /// Detection failed — either the GGUF carries no `tokenizer.chat_template`
    /// metadata AND no recognisable `general.architecture` value, or the
    /// strings we got didn't match any of our four sniff patterns. The
    /// formatter falls back to the Llama-3 layout when this is the chosen
    /// template (so the load still produces something) but the renderer
    /// surfaces a warning banner pointing the operator at the unknown-
    /// template caveat.
    #[default]
    Unknown,
}

/// What the renderer gets back from `llm_status`. We use a flat struct
/// rather than a tagged enum because the renderer wants to render the
/// status pill + the path + the last error independently regardless of
/// which combination is set. (When status is Ready, modelPath is Some;
/// when status is Error, lastError is Some; etc — but the renderer
/// shouldn't have to encode that combinatorics in its types.)
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStatusReport {
    pub status: LlmStatus,
    pub model_path: Option<String>,
    pub last_error: Option<String>,
    /// Whether the binary was built with the `native-llm` feature on.
    /// Renderer reads this to decide between "Load model" and "Native
    /// LLM not compiled in" affordances.
    pub feature_enabled: bool,
    /// Chat-template family detected from GGUF metadata at load time. `None`
    /// before a model is loaded (or after unload). Renderer reads this to
    /// render "Detected: <family>" in the Setup panel + the unknown-template
    /// warning banner. See `detect_template` for the sniff logic.
    pub chat_template: Option<ChatTemplate>,
}

/// Progress event payload for `llm://progress`. `phase` is a stable
/// machine-readable string ("loading" | "ready" | "error"); `progress` is
/// 0..1 (or NaN before we know — the renderer treats NaN as "unknown").
/// `text` is free-form human-readable detail for the panel's progress
/// row.
#[derive(Clone, Serialize)]
pub struct LlmProgressEvent {
    pub phase: String,
    pub progress: f32,
    pub text: String,
}

/// Shared state managed by the Tauri builder. The Mutex is async because
/// `llm_infer` awaits inside a held lock (we serialise inference calls;
/// llama.cpp contexts are single-threaded). For load/unload we still
/// acquire the lock async-style for symmetry — the underlying heavy work
/// happens on a `spawn_blocking` worker.
#[derive(Default)]
pub struct NativeLlmState {
    inner: Mutex<NativeLlmInner>,
}

#[derive(Default)]
struct NativeLlmInner {
    status: LlmStatus,
    last_error: Option<String>,
    loaded_model_path: Option<String>,
    /// Chat-template family detected from GGUF metadata at load time. Lives
    /// outside the feature-gated `handle` so the status report can surface
    /// it regardless of whether the binary was built with `native-llm` on.
    /// `None` between loads.
    chat_template: Option<ChatTemplate>,

    // Only populated when the `native-llm` feature is on AND a model is
    // loaded. We Box<dyn ...> the held resources to keep the Inner type
    // size stable regardless of feature gating; the actual implementation
    // is in the `native_impl` module below.
    #[cfg(feature = "native-llm")]
    handle: Option<native_impl::Loaded>,
}

// Helpful for tests + introspection — does this build know how to actually
// run a model?
#[cfg(feature = "native-llm")]
const FEATURE_ENABLED: bool = true;
#[cfg(not(feature = "native-llm"))]
const FEATURE_ENABLED: bool = false;

/// Server-side ceiling on `max_tokens`. See file-level comment for why.
const MAX_TOKENS_CEILING: u32 = 2048;

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Load a GGUF model from disk. Emits `llm://progress` events as the load
/// proceeds. Idempotent: calling twice replaces the previously-loaded
/// model. The renderer is expected to call `llm_unload` if it wants to
/// free RAM explicitly.
#[tauri::command]
pub async fn llm_load(
    path: String,
    n_ctx: u32,
    app: AppHandle,
    state: State<'_, NativeLlmState>,
) -> Result<(), String> {
    // Basic shape validation that we want regardless of feature gating —
    // gives the renderer a clear error before we burn time spawning a
    // worker.
    if !path.to_lowercase().ends_with(".gguf") {
        return Err(format!("llm_load: path must end in .gguf (got: {path})"));
    }
    if n_ctx < 512 || n_ctx > 32_768 {
        return Err(format!(
            "llm_load: n_ctx must be in 512..32768 (got: {n_ctx})"
        ));
    }

    // Set status to Loading immediately so the renderer pill updates
    // before any heavy work starts.
    {
        let mut inner = state.inner.lock().await;
        inner.status = LlmStatus::Loading;
        inner.last_error = None;
        inner.loaded_model_path = Some(path.clone());
        inner.chat_template = None;
        #[cfg(feature = "native-llm")]
        {
            inner.handle = None;
        }
    }

    let _ = emit_progress(&app, "loading", 0.0, "starting");

    #[cfg(not(feature = "native-llm"))]
    {
        // Feature off — fail with a clean, actionable message. The
        // renderer's Setup panel surfaces this verbatim; the link to
        // DESKTOP.md tells the user how to rebuild with the feature on.
        let msg = "Native LLM support was not compiled into this build. \
            Rebuild with `cargo build --features native-llm` (see DESKTOP.md). \
            The WebLLM browser-side backend remains available as a fallback."
            .to_string();
        let mut inner = state.inner.lock().await;
        inner.status = LlmStatus::Error;
        inner.last_error = Some(msg.clone());
        let _ = emit_progress(&app, "error", 0.0, &msg);
        // Suppress unused warnings when the feature is off.
        let _ = (path, n_ctx);
        return Err(msg);
    }

    #[cfg(feature = "native-llm")]
    {
        // llama.cpp's API is synchronous and heavy. Run it on a blocking
        // pool so the Tauri event loop stays responsive.
        let path_buf = PathBuf::from(&path);
        let app_for_worker = app.clone();
        let load_res = tokio::task::spawn_blocking(move || {
            native_impl::load_model(&path_buf, n_ctx, move |progress, text| {
                let _ = app_for_worker.emit("llm://progress", LlmProgressEvent {
                    phase: "loading".into(),
                    progress,
                    text: text.to_string(),
                });
            })
        })
        .await
        .map_err(|e| format!("llm_load worker panic: {e}"))?;

        match load_res {
            Ok(loaded) => {
                let mut inner = state.inner.lock().await;
                inner.chat_template = Some(loaded.template);
                inner.handle = Some(loaded);
                inner.status = LlmStatus::Ready;
                inner.last_error = None;
                let _ = emit_progress(&app, "ready", 1.0, "loaded");
                Ok(())
            }
            Err(e) => {
                let msg = format!("llm_load failed: {e}");
                let mut inner = state.inner.lock().await;
                inner.status = LlmStatus::Error;
                inner.last_error = Some(msg.clone());
                inner.chat_template = None;
                inner.handle = None;
                let _ = emit_progress(&app, "error", 0.0, &msg);
                Err(msg)
            }
        }
    }
}

/// Unload the currently-loaded model. Safe to call when nothing is
/// loaded — returns Ok in that case so the renderer can call this from
/// shutdown handlers without a null-check.
#[tauri::command]
pub async fn llm_unload(state: State<'_, NativeLlmState>) -> Result<(), String> {
    let mut inner = state.inner.lock().await;
    #[cfg(feature = "native-llm")]
    {
        inner.handle = None;
    }
    inner.status = LlmStatus::Idle;
    inner.last_error = None;
    inner.loaded_model_path = None;
    inner.chat_template = None;
    Ok(())
}

/// Status snapshot. Cheap — no work, just a lock + clone.
#[tauri::command]
pub async fn llm_status(
    state: State<'_, NativeLlmState>,
) -> Result<LlmStatusReport, String> {
    let inner = state.inner.lock().await;
    Ok(LlmStatusReport {
        status: inner.status.clone(),
        model_path: inner.loaded_model_path.clone(),
        last_error: inner.last_error.clone(),
        feature_enabled: FEATURE_ENABLED,
        chat_template: inner.chat_template,
    })
}

/// Run one inference round. The renderer is expected to assemble the
/// system + user prompts itself (we hardcode the chat template here in
/// Rust — see `format_chat_prompt` below); the renderer also supplies
/// the GBNF grammar when it wants constrained decoding.
///
/// Returns the assistant's reply as a UTF-8 string with the chat template's
/// trailing stop sequence stripped.
#[tauri::command]
pub async fn llm_infer(
    system_prompt: String,
    user_prompt: String,
    grammar_gbnf: Option<String>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    state: State<'_, NativeLlmState>,
) -> Result<String, String> {
    let max_tokens = max_tokens.unwrap_or(1024).min(MAX_TOKENS_CEILING);
    let temperature = temperature.unwrap_or(0.0).clamp(0.0, 2.0);

    // `mut` is needed only on the native-llm path (we re-borrow
    // inner.handle.as_mut() below). Silencing the lint on the feature-off
    // path keeps the warning surface clean without forking the early
    // status-guard code.
    #[cfg_attr(not(feature = "native-llm"), allow(unused_mut))]
    let mut inner = state.inner.lock().await;
    if inner.status != LlmStatus::Ready {
        return Err(format!(
            "llm_infer: model not ready (status: {:?}).",
            inner.status
        ));
    }

    #[cfg(not(feature = "native-llm"))]
    {
        let _ = (system_prompt, user_prompt, grammar_gbnf, max_tokens, temperature);
        return Err("llm_infer: native LLM support not compiled in.".to_string());
    }

    #[cfg(feature = "native-llm")]
    {
        let handle = inner
            .handle
            .as_mut()
            .ok_or_else(|| "llm_infer: model not loaded".to_string())?;

        // The chat template was sniffed from GGUF metadata at load time
        // (see `detect_template` below). For an `Unknown` family the
        // formatter falls back to the Llama-3 layout — the renderer's
        // Setup panel surfaces a warning banner in that case so the
        // operator knows the load happened against a heuristic guess.
        let template = handle.template;
        let prompt = format_chat_prompt(template, &system_prompt, &user_prompt);

        // We don't release the lock during inference — llama.cpp's
        // context is not safe to share across threads, and serialising
        // matches the renderer's expectation of one-call-at-a-time use.
        // The lock is held for the full inference window (usually
        // <2 seconds on a Llama-3-8B-Q4 + Metal).
        native_impl::infer(
            handle,
            &prompt,
            grammar_gbnf.as_deref(),
            max_tokens as usize,
            temperature,
        )
        .map_err(|e| format!("llm_infer failed: {e}"))
    }
}

// ---------------------------------------------------------------------------
// Chat-template detection + dispatch (v1.61).
//
// Background — why we care:
//
//   Every Instruct-tuned LLM is trained against a specific surface form of
//   "this is the system message, this is the user turn, here's where the
//   assistant should write". The shape uses a model-family-specific set of
//   special tokens (Llama-3's <|begin_of_text|> / <|start_header_id|>,
//   Qwen-2's ChatML <|im_start|> / <|im_end|>, Phi-3's <|user|> /
//   <|assistant|> / <|end|>, Mistral's [INST]...[/INST] with no explicit
//   system role). Feed a model the wrong shape and it doesn't fail loudly —
//   it produces plausible-looking text that's drifted off the trained
//   distribution, and downstream JSON parsing / validation rejects the
//   output for reasons that look like "the model is dumb" rather than "we
//   spoke the wrong language at it". v1.60 hardcoded Llama-3 because that
//   was the canonical recommendation; v1.61 widens the surface to the four
//   families a working operator might actually drop into the file picker.
//
// How detection works:
//
//   1. Read `tokenizer.chat_template` from the GGUF's metadata kv store
//      (Jinja string baked in by the model author when they converted
//      the HF model to GGUF). Most modern conversions set this.
//   2. Sniff the string for family-distinguishing special tokens. Match
//      precedence is Llama-3 → Qwen-2 → Phi-3 → Mistral; the order matters
//      because a few GGUFs include the Llama-3 special-token namespace in
//      a comment block at the top, so we leave that path most specific.
//   3. If the chat_template field is missing entirely (older / hand-rolled
//      GGUFs), fall back to `general.architecture` which most GGUFs do
//      have. Map "llama" → Llama-3 (we assume the operator isn't running
//      Llama-2 anymore; both share the arch string but Llama-2's special
//      tokens are a v1.62+ problem if it comes up), "qwen2" → Qwen-2,
//      "phi3" → Phi-3, "mistral" → Mistral.
//   4. If both signals are missing/unrecognised, return `Unknown`. The
//      formatter falls back to the Llama-3 layout for Unknown so the load
//      still produces output — but the renderer surfaces a warning banner
//      so the operator knows the family is a heuristic guess.
//
// `detect_template` is a pure function over two Option<&str>s so it's
// trivially testable without spinning up llama.cpp. See the `tests`
// module at the bottom of this file.
// ---------------------------------------------------------------------------

/// Sniff a `ChatTemplate` family from optional GGUF metadata strings.
///
/// `chat_template_jinja` is the value of the `tokenizer.chat_template`
/// metadata key (a Jinja template string set by the model author when
/// converting HF → GGUF). `architecture` is `general.architecture`
/// (`"llama"` / `"qwen2"` / `"phi3"` / `"mistral"` for the four families
/// we recognise).
///
/// Either argument may be `None` if the GGUF doesn't carry the
/// corresponding key. When both are unavailable (or carry unrecognised
/// values), returns `ChatTemplate::Unknown` — the caller decides whether
/// to refuse the load or fall back to a default formatter.
///
/// `dead_code` is silenced when the `native-llm` feature is off because
/// the only runtime caller (`native_impl::load_model`) is feature-gated
/// out; the tests at the bottom of this file still exercise it.
#[cfg_attr(not(any(feature = "native-llm", test)), allow(dead_code))]
pub fn detect_template(
    chat_template_jinja: Option<&str>,
    architecture: Option<&str>,
) -> ChatTemplate {
    // Primary signal: the Jinja template baked into the GGUF by the
    // model author. We match against the special-token *literals* the
    // four families use; the Jinja control flow ({% if %} / {% for %})
    // doesn't matter for detection, only the surface tokens do.
    if let Some(tpl) = chat_template_jinja {
        // Llama-3 family: <|start_header_id|>role<|end_header_id|> shape.
        // Match precedence first because the Llama-3 special-token set is
        // the most distinctive and (importantly) doesn't collide with
        // the others.
        if tpl.contains("<|start_header_id|>") {
            return ChatTemplate::Llama3;
        }
        // Qwen-2 / ChatML: <|im_start|> + <|im_end|>. Used by every Qwen
        // 2.x release plus a handful of community ChatML conversions of
        // other base models, but our renderer panel labels this "Qwen 2"
        // because that's overwhelmingly the family an operator will be
        // running here.
        if tpl.contains("<|im_start|>") {
            return ChatTemplate::Qwen2;
        }
        // Phi-3: <|user|> + <|assistant|> with <|end|> turn boundaries.
        // We don't sniff <|system|> directly because some Phi-3 templates
        // omit the system role entirely (treating it as a prepended user
        // turn) — assistant + user is the most reliable pair.
        if tpl.contains("<|assistant|>") && tpl.contains("<|user|>") {
            return ChatTemplate::Phi3;
        }
        // Mistral: [INST] ... [/INST] with no special chat tokens at all
        // (Mistral relies on the base [INST] tokens from the tokenizer
        // rather than a separate role-tagged vocabulary). The literal
        // square brackets in the Jinja source are unambiguous.
        if tpl.contains("[INST]") {
            return ChatTemplate::Mistral;
        }
    }

    // Secondary signal: `general.architecture`. Set by every GGUF the
    // standard tools produce, even when chat_template is absent.
    if let Some(arch) = architecture {
        // Lower-cased compare because some converters write "Llama"
        // (capitalised) while others write "llama". Trim because a few
        // older GGUFs include trailing whitespace.
        let a = arch.trim().to_ascii_lowercase();
        match a.as_str() {
            "llama" | "llama3" => return ChatTemplate::Llama3,
            "qwen2" | "qwen" => return ChatTemplate::Qwen2,
            "phi3" | "phi" => return ChatTemplate::Phi3,
            "mistral" => return ChatTemplate::Mistral,
            _ => {}
        }
    }

    ChatTemplate::Unknown
}

/// Render `system` + `user` into the prompt-tape shape the loaded model
/// was trained against. Single-shot only — multi-turn would re-iterate
/// the user / assistant blocks, which is a v1.62+ concern.
///
/// `Unknown` falls back to the Llama-3 layout for the reason in
/// `ChatTemplate::Unknown`'s docstring: producing *something* lets the
/// operator inspect the output and decide what to do next, where
/// producing nothing would just look like the bridge crashed.
#[cfg(feature = "native-llm")]
fn format_chat_prompt(template: ChatTemplate, system: &str, user: &str) -> String {
    match template {
        // Llama-3-Instruct: <|begin_of_text|> then per-turn header
        // wrappers, <|eot_id|> as the end-of-turn marker. llama.cpp
        // recognises <|eot_id|> as an end-of-generation token via the
        // GGUF's tokenizer metadata so the sampler stops correctly.
        ChatTemplate::Llama3 | ChatTemplate::Unknown => format!(
            "<|begin_of_text|>\
<|start_header_id|>system<|end_header_id|>\n\n{system}<|eot_id|>\
<|start_header_id|>user<|end_header_id|>\n\n{user}<|eot_id|>\
<|start_header_id|>assistant<|end_header_id|>\n\n"
        ),
        // Qwen 2.5 / ChatML: <|im_start|>role\n…<|im_end|>\n per turn,
        // open-ended <|im_start|>assistant\n for the model to continue
        // into. No leading BOS; Qwen relies on the implicit BOS that
        // llama.cpp adds when AddBos::Always — but our tokenize call
        // uses AddBos::Never globally and Qwen 2.5 GGUFs tokenize fine
        // without an explicit BOS at the start.
        ChatTemplate::Qwen2 => format!(
            "<|im_start|>system\n{system}<|im_end|>\n\
<|im_start|>user\n{user}<|im_end|>\n\
<|im_start|>assistant\n"
        ),
        // Phi-3-Instruct: <|system|>…<|end|>, <|user|>…<|end|>,
        // <|assistant|>. Phi-3 explicitly carries a system role unlike
        // Mistral. The Jinja template embedded in the official Phi-3
        // GGUFs prepends a leading newline to <|user|>; we match the
        // surface form rather than the cosmetic whitespace.
        ChatTemplate::Phi3 => format!(
            "<|system|>\n{system}<|end|>\n\
<|user|>\n{user}<|end|>\n\
<|assistant|>\n"
        ),
        // Mistral-Instruct: no system role, single [INST]…[/INST] block.
        // We concatenate the system prompt into the user turn with two
        // newlines between them — same pattern HF's chat-template fall-
        // back uses. The leading <s> is the Mistral BOS token; our
        // tokenize path uses parse_special=true so this turns into the
        // BOS token id rather than a literal four-character sequence.
        ChatTemplate::Mistral => format!("<s>[INST] {system}\n\n{user} [/INST]"),
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn emit_progress(
    app: &AppHandle,
    phase: &str,
    progress: f32,
    text: &str,
) -> Result<(), tauri::Error> {
    app.emit(
        "llm://progress",
        LlmProgressEvent {
            phase: phase.to_string(),
            progress,
            text: text.to_string(),
        },
    )
}

// ---------------------------------------------------------------------------
// Native implementation, gated behind `native-llm`.
//
// Pulled into a submodule so the rest of this file compiles cleanly
// regardless of feature state. When the feature is off, none of the
// llama-cpp-2 symbols are referenced anywhere in the crate.
//
// We deliberately keep the surface here narrow: `load_model`, `infer`,
// and an opaque `Loaded` handle. That makes it easy to swap the
// underlying inference backend (e.g. to a direct ggml binding, or to a
// hypothetical Mistral-rs port) without touching the command surface.
// ---------------------------------------------------------------------------

#[cfg(feature = "native-llm")]
mod native_impl {
    // llama-cpp-2 0.1.146 sampler API:
    //   - Old per-call `sample_token_greedy(ctx)` / `sample_temp(ctx, t)` /
    //     `sample_token(ctx)` style on `LlamaTokenDataArray` is gone.
    //   - Sampling is now driven by `LlamaSampler` chains built once per
    //     inference, sampled via `sampler.sample(&ctx, batch_idx)`, and
    //     advanced via `sampler.accept(token)`. Grammar samplers participate
    //     in the chain so a `LlamaSampler::grammar(model, gbnf, "root")`
    //     filters candidates before the chain terminator (greedy or dist)
    //     picks one.
    //   - `ctx.model()` was a method; it's now the public `ctx.model`
    //     field (an `&'a LlamaModel`).
    //   - `token_to_str` is `#[deprecated]` in favor of `token_to_piece`;
    //     we use the new entry point so the build is clean.
    use anyhow::{anyhow, Result};
    use llama_cpp_2::{
        context::params::LlamaContextParams,
        llama_backend::LlamaBackend,
        llama_batch::LlamaBatch,
        model::{params::LlamaModelParams, LlamaModel, AddBos},
        sampling::LlamaSampler,
    };
    use std::num::NonZeroU32;
    use std::path::Path;
    use std::sync::OnceLock;

    /// LlamaBackend::init() must be called exactly once per process. The
    /// llama.cpp library uses static globals (logging, ggml allocator
    /// init) that asserts on a second init — wrapping in OnceLock gives
    /// us idempotent process-wide setup.
    static BACKEND: OnceLock<LlamaBackend> = OnceLock::new();

    /// Owning handle for a loaded model + the context that hangs off it.
    /// The context borrows from the model, so we keep them in the same
    /// struct.
    pub struct Loaded {
        // The model is held in a Box so its address is stable across
        // moves; the context holds a reference into it indirectly.
        _model: Box<LlamaModel>,
        ctx: llama_cpp_2::context::LlamaContext<'static>,
        /// Chat-template family detected from this model's GGUF metadata.
        /// Set once at load time (see `load_model`) and read on every
        /// `infer` call to pick the right `format_chat_prompt` branch.
        /// `pub` (and not the surrounding fields) because the outer
        /// `llm_infer` command reads it directly when picking which
        /// chat template to render with.
        pub template: super::ChatTemplate,
    }

    // SAFETY: We control the lifetime of `_model` and `ctx` together — both
    // are dropped at the same time. The 'static here is a self-reference
    // workaround for the borrow checker; we never expose the context's
    // tied-to-the-model lifetime outside the struct.
    unsafe impl Send for Loaded {}

    pub fn load_model(
        path: &Path,
        n_ctx: u32,
        on_progress: impl Fn(f32, &str) + Send + 'static,
    ) -> Result<Loaded> {
        let backend = BACKEND.get_or_init(|| {
            LlamaBackend::init().expect("LlamaBackend::init failed")
        });

        on_progress(0.05, "reading model file");

        let model_params = LlamaModelParams::default();
        let model = LlamaModel::load_from_file(backend, path, &model_params)
            .map_err(|e| anyhow!("model load failed: {e}"))?;
        let model = Box::new(model);

        // Chat-template detection lives here because we need the model
        // loaded before we can ask it for metadata. `chat_template(None)`
        // returns the default Jinja string (Result::Ok) or an error if
        // the GGUF doesn't carry the field; we treat both Ok/Err the
        // same way — Option<String> in / detect_template figures out
        // which signal to use. Mirror lookup for `general.architecture`.
        on_progress(0.70, "reading metadata");
        let chat_template_jinja: Option<String> = model
            .chat_template(None)
            .ok()
            .and_then(|t| t.to_string().ok());
        let architecture: Option<String> = model
            .meta_val_str("general.architecture")
            .ok();
        let template = super::detect_template(
            chat_template_jinja.as_deref(),
            architecture.as_deref(),
        );

        on_progress(0.75, "allocating context");

        let n_ctx_nz = NonZeroU32::new(n_ctx)
            .ok_or_else(|| anyhow!("n_ctx must be non-zero"))?;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(Some(n_ctx_nz));

        // The context borrows from the model. To get a self-referential
        // struct we transmute the lifetime; safe because we never move
        // the boxed model out from under the context.
        let ctx_ref: &'static LlamaModel = unsafe {
            std::mem::transmute::<&LlamaModel, &'static LlamaModel>(&*model)
        };
        let ctx = ctx_ref
            .new_context(backend, ctx_params)
            .map_err(|e| anyhow!("context creation failed: {e}"))?;

        on_progress(1.0, "ready");
        Ok(Loaded { _model: model, ctx, template })
    }

    pub fn infer(
        loaded: &mut Loaded,
        prompt: &str,
        grammar_gbnf: Option<&str>,
        max_tokens: usize,
        temperature: f32,
    ) -> Result<String> {
        let ctx = &mut loaded.ctx;
        // ctx.model is a public field on the context (an `&LlamaModel`).
        // Held in a local so the model reference stays valid alongside
        // the `&mut ctx` we need for decode calls below.
        let model: &LlamaModel = ctx.model;

        // Tokenize the prompt. AddBos::Never because the chat template
        // already starts with <|begin_of_text|>.
        let tokens = model
            .str_to_token(prompt, AddBos::Never)
            .map_err(|e| anyhow!("tokenize failed: {e}"))?;

        let n_prompt = tokens.len();
        if n_prompt + max_tokens > ctx.n_ctx() as usize {
            return Err(anyhow!(
                "prompt ({n_prompt} tokens) + max_tokens ({max_tokens}) \
                 exceeds context size ({})",
                ctx.n_ctx()
            ));
        }

        // Build the sampler chain once per call.
        //
        // Layout:
        //   [ grammar?, temp?, dist | greedy ]
        //
        // The grammar sampler (when present) filters the candidate set to
        // tokens that don't violate the GBNF; the terminator picks one.
        // For temperature == 0 we use greedy (deterministic); otherwise
        // temp(t) reshapes the logits and dist(seed) draws from the
        // softmax. The chain terminator is REQUIRED — without one the
        // chain returns an unfiltered random pick, which is never what
        // we want.
        let mut chain: Vec<LlamaSampler> = Vec::with_capacity(3);
        if let Some(gbnf) = grammar_gbnf {
            let grammar = LlamaSampler::grammar(model, gbnf, "root")
                .map_err(|e| anyhow!("grammar compile failed: {e:?}"))?;
            chain.push(grammar);
        }
        if temperature > 0.0 {
            chain.push(LlamaSampler::temp(temperature));
            // Use a deterministic seed for the planner — v1.61 candidate
            // to make this user-tunable. Seed=0 is fine here; the temp
            // sampler is doing all the actual randomness shaping.
            chain.push(LlamaSampler::dist(0));
        } else {
            chain.push(LlamaSampler::greedy());
        }
        let mut sampler = LlamaSampler::chain_simple(chain);

        // Prefill batch.
        let mut batch = LlamaBatch::new(n_prompt.max(64), 1);
        let last_pos = (n_prompt - 1) as i32;
        for (i, tok) in tokens.iter().enumerate() {
            batch
                .add(*tok, i as i32, &[0], i as i32 == last_pos)
                .map_err(|e| anyhow!("batch add failed: {e}"))?;
        }
        ctx.decode(&mut batch).map_err(|e| anyhow!("decode failed: {e}"))?;

        // Sampling loop. `sampler.sample(&ctx, idx)` reads logits at
        // batch position `idx`, applies the chain, and returns the
        // chosen token. `sampler.accept(token)` advances grammar state.
        let mut out_tokens: Vec<i32> = Vec::with_capacity(max_tokens);
        let mut cur_pos = n_prompt as i32;

        for _ in 0..max_tokens {
            // Sample from the last position in the current batch.
            let token = sampler.sample(ctx, batch.n_tokens() - 1);
            sampler.accept(token);

            // Stop on EOS / EOT (any end-of-generation token the model
            // declares — includes <|eot_id|> for Llama-3 family).
            if model.is_eog_token(token) {
                break;
            }
            out_tokens.push(token.0);

            // Prepare next prefill — single token at the current
            // position, logits requested.
            batch.clear();
            batch
                .add(token, cur_pos, &[0], true)
                .map_err(|e| anyhow!("batch add failed: {e}"))?;
            ctx.decode(&mut batch).map_err(|e| anyhow!("decode failed: {e}"))?;
            cur_pos += 1;
        }

        // Detokenise. token_to_piece replaces the deprecated
        // token_to_str entry point. `special: false` excludes special-
        // token text from the output so chat-template artefacts like
        // <|eot_id|> never land in the returned string.
        let mut decoder = encoding_rs::UTF_8.new_decoder();
        let mut result = String::new();
        for tok in out_tokens {
            let piece = model
                .token_to_piece(
                    llama_cpp_2::token::LlamaToken(tok),
                    &mut decoder,
                    false,
                    None,
                )
                .map_err(|e| anyhow!("detokenize failed: {e}"))?;
            result.push_str(&piece);
        }
        Ok(result)
    }
}

// ---------------------------------------------------------------------------
// Tests
//
// `detect_template` is a pure function over two Option<&str>s — feeding it
// fixed strings against the expected `ChatTemplate` variant catches the
// only failure mode that matters at this layer: a code path that sniffs a
// known family's chat_template and returns the wrong variant. We do not
// test `format_chat_prompt` here because it's mechanical string assembly
// and any drift would surface immediately in the loaded-model end-to-end
// path (the model would emit gibberish).
//
// Cargo runs these only when invoked as `cargo test`; the `cfg(test)`
// keeps them out of the release binary. No feature gate — the detection
// path is feature-independent.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Minimal slice of the Llama-3-Instruct Jinja template HF ships in
    /// the official Llama-3 GGUFs — enough to exercise the
    /// <|start_header_id|> sniff. Not the whole template (we don't need
    /// the full {% for %} control flow to detect a family).
    const LLAMA3_TPL: &str =
        "{% set loop_messages = messages %}{% for message in loop_messages %}\
         {% set content = '<|start_header_id|>' + message['role'] + '<|end_header_id|>\\n\\n' \
         + message['content'] | trim + '<|eot_id|>' %}{{ content }}{% endfor %}\
         {{ '<|start_header_id|>assistant<|end_header_id|>\\n\\n' }}";

    /// Qwen 2.5 / ChatML template — the <|im_start|> / <|im_end|> pair
    /// is the distinguishing feature.
    const QWEN2_TPL: &str =
        "{% for message in messages %}<|im_start|>{{ message['role'] }}\\n\
         {{ message['content'] }}<|im_end|>\\n{% endfor %}\
         <|im_start|>assistant\\n";

    /// Phi-3-mini-Instruct template uses <|system|> / <|user|> /
    /// <|assistant|> + <|end|> turn boundaries.
    const PHI3_TPL: &str =
        "{% for message in messages %}{% if message['role'] == 'system' %}\
         <|system|>\\n{{ message['content'] }}<|end|>\\n{% elif message['role'] == 'user' %}\
         <|user|>\\n{{ message['content'] }}<|end|>\\n{% endif %}{% endfor %}<|assistant|>\\n";

    /// Mistral-Instruct template — [INST]…[/INST] is the giveaway. We
    /// don't reproduce the multi-turn {% if loop.first %} branches; one
    /// [INST] is enough for the sniff.
    const MISTRAL_TPL: &str =
        "{% for message in messages %}{% if message['role'] == 'user' %}\
         [INST] {{ message['content'] }} [/INST]{% endif %}{% endfor %}";

    #[test]
    fn detects_llama3_from_chat_template() {
        assert_eq!(
            detect_template(Some(LLAMA3_TPL), None),
            ChatTemplate::Llama3,
        );
    }

    #[test]
    fn detects_qwen2_from_chat_template() {
        assert_eq!(
            detect_template(Some(QWEN2_TPL), None),
            ChatTemplate::Qwen2,
        );
    }

    #[test]
    fn detects_phi3_from_chat_template() {
        assert_eq!(
            detect_template(Some(PHI3_TPL), None),
            ChatTemplate::Phi3,
        );
    }

    #[test]
    fn detects_mistral_from_chat_template() {
        assert_eq!(
            detect_template(Some(MISTRAL_TPL), None),
            ChatTemplate::Mistral,
        );
    }

    #[test]
    fn falls_back_to_llama_architecture() {
        // No chat template metadata at all — older / hand-rolled GGUFs.
        // `general.architecture: llama` is the canonical Llama family
        // string in llama.cpp's metadata vocabulary.
        assert_eq!(
            detect_template(None, Some("llama")),
            ChatTemplate::Llama3,
        );
        // Case + whitespace tolerance — some converters emit "Llama"
        // with surrounding whitespace.
        assert_eq!(
            detect_template(None, Some("  Llama  ")),
            ChatTemplate::Llama3,
        );
    }

    #[test]
    fn falls_back_to_qwen2_architecture() {
        assert_eq!(
            detect_template(None, Some("qwen2")),
            ChatTemplate::Qwen2,
        );
        // The legacy "qwen" string maps to the same family — Qwen 2 is
        // the only Qwen release we ever expect to encounter as a GGUF
        // a real operator drops in.
        assert_eq!(
            detect_template(None, Some("qwen")),
            ChatTemplate::Qwen2,
        );
    }

    #[test]
    fn falls_back_to_phi3_architecture() {
        assert_eq!(
            detect_template(None, Some("phi3")),
            ChatTemplate::Phi3,
        );
    }

    #[test]
    fn falls_back_to_mistral_architecture() {
        assert_eq!(
            detect_template(None, Some("mistral")),
            ChatTemplate::Mistral,
        );
    }

    #[test]
    fn unknown_when_both_signals_absent() {
        assert_eq!(detect_template(None, None), ChatTemplate::Unknown);
    }

    #[test]
    fn unknown_when_signals_are_garbage() {
        // Architecture we don't recognise + chat template that doesn't
        // contain any of our four sniff markers.
        assert_eq!(
            detect_template(Some("you are a helpful assistant"), Some("gemma")),
            ChatTemplate::Unknown,
        );
    }

    #[test]
    fn chat_template_outranks_architecture() {
        // A GGUF could in theory carry a Qwen ChatML template against
        // `general.architecture: llama` (community ChatML conversion of
        // a Llama-2 base, for instance). The template string is the
        // higher-fidelity signal so the sniff order should win.
        assert_eq!(
            detect_template(Some(QWEN2_TPL), Some("llama")),
            ChatTemplate::Qwen2,
        );
    }
}
