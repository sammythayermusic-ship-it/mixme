// Offline LLM provider — drives a local quantized model in the Tauri webview
// via WebLLM (WebGPU). Used as the fallback for prompts the deterministic
// rules engine in `rules.ts` couldn't translate.
//
// Privacy + offline guarantees:
//   - Model runs entirely in the WebGPU sandbox of the renderer process. No
//     network calls during inference.
//   - First-run downloads the model weights into IndexedDB (the browser's
//     persistent storage). Subsequent loads are local-only.
//   - We never POST anything to a remote server. No telemetry.
//
// Why a separate file from `rules.ts`:
//   - The WebLLM bundle is heavy (>5 MB of runtime + worker code) so we
//     load it lazily — vite splits this into its own chunk and we never
//     pay the cost unless the operator opts in.
//   - The plan-from-LLM path is async + stateful (engine warm-up, model
//     id selection, progress callbacks). Keeping it isolated keeps
//     `rules.ts` synchronous and easy to reason about.
//
// Model menu rationale (v1.15.1 — speed-first reorder after 7B compile-time
// pain on real M-series hardware):
//   - Llama 3.2 3B is the default again. ~1.7 GB, compiles WebGPU shaders
//     in ~5-15 seconds (vs 30-90 seconds for 7B), and still benefits from
//     the v1.15 system prompt + scene digest + validator improvements.
//     The 7B option produces noticeably better plans on hard prompts but
//     the load-time cost made it feel broken on first run.
//   - Qwen 2.5 7B is now tagged "best quality" and remains opt-in for
//     users who specifically want better fuzzy-prompt understanding and
//     don't mind the longer first-load + slower inference.
//   - Llama 3.1 8B is also "best quality" tier — pick whichever the
//     operator's hardware happens to like.
//   - Phi 3.5 mini sits in the middle as a third-party alternative.
//   - Llama 3.2 1B is "fastest" — only useful on older hardware. Plan
//     quality at 1B is rough; rules engine carries most of the load.
// Note: the system prompt is tuned to run acceptably on 3B-class models.
// Going larger gives quality lift on edge cases; going smaller (1B) needs
// the rules engine to carry more weight.

import type { Scene } from '../../types/scene';
import type { AgentOp, AgentPlan, AgentStep } from './types';
import { describeOp } from './describe';
import { buildAgentOpGbnf } from './grammar';

// We type-import-only here, then dynamic-import at runtime, so the WebLLM
// bundle doesn't get pulled into the main app chunk.
import type { MLCEngine, InitProgressReport } from '@mlc-ai/web-llm';

export interface ModelOption {
  id: string;
  label: string;
  /** Approximate on-disk size after download — surfaced in the picker so
   *  the operator knows what they're committing to. */
  sizeGb: number;
  /** Short positioning ("recommended", "fastest", "best quality"). */
  tag?: string;
}

export const AVAILABLE_MODELS: ReadonlyArray<ModelOption> = [
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 3B',
    sizeGb: 1.7,
    tag: 'recommended',
  },
  {
    id: 'Qwen2.5-7B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 7B',
    sizeGb: 4.3,
    tag: 'best quality',
  },
  {
    id: 'Llama-3.1-8B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.1 8B',
    sizeGb: 4.6,
    tag: 'best quality',
  },
  {
    id: 'Phi-3.5-mini-instruct-q4f16_1-MLC',
    label: 'Phi 3.5 mini',
    sizeGb: 2.3,
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 1B',
    sizeGb: 0.7,
    tag: 'fastest',
  },
];

export const DEFAULT_MODEL_ID = AVAILABLE_MODELS[0].id;

export type LlmStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface LlmProgress {
  /** 0..1, derived from the WebLLM init report. NaN before the download
   *  starts. */
  progress: number;
  /** Free-text status from WebLLM — "downloading", "compiling", etc. */
  text: string;
}

// ---------------------------------------------------------------------------
// Engine state — module-scoped because we want a single warm engine per
// session. Loading the same model twice is wasteful and WebGPU has finite
// device memory. Callers go through the public API below.
// ---------------------------------------------------------------------------

let engine: MLCEngine | null = null;
let currentModelId: string | null = null;
let currentStatus: LlmStatus = 'idle';
let lastError: string | null = null;
const statusListeners = new Set<() => void>();

function emit() {
  for (const cb of statusListeners) cb();
}

export function subscribeLlmStatus(cb: () => void): () => void {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}

export function getLlmStatus(): LlmStatus {
  return currentStatus;
}

export function getCurrentModelId(): string | null {
  return currentModelId;
}

export function getLastLlmError(): string | null {
  return lastError;
}

/** WebGPU is required for WebLLM. Old Tauri builds + Linux Tauri ports
 *  may not expose it; we surface this so the UI can guide the operator
 *  toward the rules-only path instead of a confusing crash. */
export function isWebGpuAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  // The TS lib doesn't include `gpu` on Navigator yet in older targets,
  // so we cast — this is a runtime feature check, not a typed API.
  return 'gpu' in (navigator as unknown as { gpu?: unknown });
}

// ---------------------------------------------------------------------------
// Load + unload
// ---------------------------------------------------------------------------

/**
 * Download (if needed) + warm up the chosen model. Idempotent: calling
 * twice with the same model id resolves immediately on the second call.
 * Calling with a different model id swaps engines, which means a new
 * download if that model wasn't cached yet.
 */
export async function loadLocalLlm(
  modelId: string,
  onProgress: (p: LlmProgress) => void
): Promise<void> {
  if (currentStatus === 'ready' && currentModelId === modelId) return;
  if (!isWebGpuAvailable()) {
    lastError = 'WebGPU not available — local model needs WebGPU support.';
    currentStatus = 'error';
    emit();
    throw new Error(lastError);
  }

  // If a different model is currently loaded, drop it first to free GPU
  // memory before pulling in the new one.
  if (engine && currentModelId !== modelId) {
    try { await engine.unload(); } catch { /* swallow — we're swapping */ }
    engine = null;
    currentModelId = null;
  }

  currentStatus = 'loading';
  lastError = null;
  emit();

  try {
    const { CreateMLCEngine } = await import('@mlc-ai/web-llm');
    engine = await CreateMLCEngine(modelId, {
      initProgressCallback: (report: InitProgressReport) => {
        onProgress({
          progress: typeof report.progress === 'number' ? report.progress : 0,
          text: report.text ?? '',
        });
      },
    });
    currentModelId = modelId;
    currentStatus = 'ready';
    lastError = null;
    emit();
  } catch (e) {
    engine = null;
    currentModelId = null;
    currentStatus = 'error';
    lastError = e instanceof Error ? e.message : String(e);
    emit();
    throw e;
  }
}

export async function unloadLocalLlm(): Promise<void> {
  if (engine) {
    try { await engine.unload(); } catch { /* swallow */ }
    engine = null;
  }
  currentModelId = null;
  currentStatus = 'idle';
  lastError = null;
  emit();
}

// ---------------------------------------------------------------------------
// Domain glossary — keyword → audio-engineering hint.
//
// Injected into the prompt only when the keyword appears, so we pay zero
// tokens for the 99% of prompts that don't need any of this. The hints are
// tiny on purpose — a 7B model already knows what a comp ratio is; the goal
// is to ANCHOR the fuzzy verb to a specific concrete recipe so the model
// commits to one interpretation instead of hedging across three.
//
// Add keyword → hint pairs as engineers report fuzzy verbs the agent
// stumbles on. Keep hints to one short sentence. Do NOT cite specific Hz /
// dB numbers as the only way; the model will pattern-match against the
// numbers in examples #6 + #7 above and use them verbatim if the prompt
// is unclear, which is fine.
// ---------------------------------------------------------------------------

const DOMAIN_GLOSSARY: ReadonlyArray<{ pattern: RegExp; hint: string }> = [
  { pattern: /\bpunch(?:y|ier)?\b/i,                hint: 'PUNCHY: boost low-mids ~80-100 Hz +2-4 dB, 3:1 comp with fast attack 10ms, release 100ms.' },
  { pattern: /\btight(?:en|er)?\b/i,                hint: 'TIGHT: HPF higher (80-120 Hz), 4:1 comp, fast release ~80 ms.' },
  { pattern: /\bwarm(?:th|er)?\b/i,                 hint: 'WARM: lows +2-3 dB at ~150 Hz, gentle hi-cut around 10 kHz.' },
  { pattern: /\b(?:airy|air)\b/i,                   hint: 'AIRY: highs +2-3 dB at 12-15 kHz with wide Q (~1.0).' },
  { pattern: /\b(?:crisp(?:y|er)?|bright(?:er)?)\b/i, hint: 'CRISP/BRIGHT: +2-4 dB at 5-8 kHz.' },
  { pattern: /\bmuddy?\b/i,                         hint: 'MUDDY (cut): -2-4 dB at 200-400 Hz.' },
  { pattern: /\b(?:harsh|sibilant|sibilance)\b/i,   hint: 'HARSH/SIBILANT (cut): -2-4 dB at 4-7 kHz, or set up a de-esser via dynamics.' },
  { pattern: /\b(?:in[- ]?ear|iem|monitor mix)\b/i, hint: 'IEM/MONITOR MIX: typically uses buses 13-16 at PRE tap so monitor levels are independent of FOH fader rides.' },
  { pattern: /\b(?:submix|stem)\b/i,                hint: 'SUBMIX/STEM: route source channels to a bus, name the bus, and assign the same channels to a DCA for level control.' },
];

/** Build the domain-hints block for a single prompt. Returns "" when no
 *  glossary keywords matched, so we don't emit a dangling header. */
function domainHintsFor(prompt: string): string {
  const hits: string[] = [];
  for (const { pattern, hint } of DOMAIN_GLOSSARY) {
    if (pattern.test(prompt)) hits.push(hint);
  }
  return hits.length === 0 ? '' : `\n\nDomain hints for this prompt:\n- ${hits.join('\n- ')}`;
}

// ---------------------------------------------------------------------------
// System prompt — structured + few-shot.
//
// Shape:
//   1. Role + output contract (short, top of context — what most-recent
//      research says small models pay attention to most reliably).
//   2. Op shape reference grouped by domain (channels / buses / outputs /
//      cues) so a 7B can locate the right schema by scanning forward.
//   3. Color + fader conventions — small bit of domain knowledge that
//      otherwise has to be re-derived per prompt.
//   4. Fader-value cheat sheet so "set the lead vox to 0 dB" → 0.75.
//   5. Worked examples — each one a complete prompt → complete plan, not
//      just a snippet. Demonstrates compound prompts, pronoun resolution,
//      role-tagging multi-channel patterns, fuzzy verb resolution, and
//      cue/library ops.
//
// Why this shape: small instruct-tuned models (Qwen 2.5 7B, Llama 3.x 8B)
// pattern-match few-shot examples far more reliably than they follow
// abstract schema descriptions. With 8-12 worked examples covering each
// op family, the model defaults to "do the same shape" rather than
// inventing op names. Add a new example for any op family that's
// consistently mis-emitted in real use.
//
// The {{SCENE_DIGEST}} and {{DOMAIN_HINTS}} placeholders are filled per-
// request by buildPromptContext() — keeps the constant prompt body
// cacheable in the model's KV cache across requests.
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = `You translate ONE Midas M32R mixing-console request into a JSON plan.

OUTPUT: ONLY a JSON object — no prose, no markdown fences:
  {"ops":[...],"note":"<one short sentence>"}
Can't translate? Return {"ops":[],"note":"<why>"}. Never invent op names.

═══ OPS ═══

Channels (idx 1-32):
  channel.setName     {idx,value:STR(<=12)}
  channel.setColor    {idx,value:COLOR}
  channel.setMute     {idx,value:BOOL}        true=muted
  channel.setFader    {idx,value:0..1}        see fader chart
  channel.setPan      {idx,value:-100..100}
  channel.setPolarity {idx,value:BOOL}
  channel.setPhantom  {idx,value:BOOL}
  channel.setPreampTrim {idx,value:-18..18}
  channel.setHpf      {idx,on:BOOL,freq:20-400}
  channel.setMuteGroup {idx,group:1-6,value:BOOL}
  channel.setDca      {idx,dca:1-8,value:BOOL}
  channel.setSendOn   {idx,bus:1-16,value:BOOL}
  channel.setSendLevel {idx,bus:1-16,value:0..1}
  channel.setSource   {idx,value:0-63}        0=OFF, 1-32=local in
  channel.setEqOn     {idx,value:BOOL}
  channel.setEqBand   {idx,band:1-4,type:EQTYPE,f:20-20000,g:-15..15,q:0.3-10}
                       band 1=low 2=lo-mid 3=hi-mid 4=high
  channel.setDynOn    {idx,value:BOOL}
  channel.setDyn      {idx,mode:"COMP"|"EXP",thr:dB,ratio:RATIO,attack:0-120,release:5-4000,mgain:0-24}
  channel.setGateOn   {idx,value:BOOL}
  channel.setGate     {idx,mode:GATEMODE,thr:dB,range:3-60,attack:0-120,hold:MS,release:MS}

Aux ins (idx 1-8, prefix "aux.") + FX returns (idx 1-8, prefix "fxrtn.") use the
same shapes as channel.* for: setName, setColor, setMute, setFader, setMuteGroup,
setDca, setSendOn, setSendLevel. (aux. also has setPan.)

Buses (idx 1-16):
  bus.setName, setColor, setMute, setFader, setMuteGroup, setDca, setPan, setEqOn — same shapes
  bus.setSendOn   {idx,matrix:1-6,value:BOOL}    NOTE: buses send to MATRICES, use "matrix" NOT "bus"
  bus.setSendLevel {idx,matrix:1-6,value:0..1}
  bus.setEqBand   {idx,band:1-4,type,f,g,q}      same as channel.setEqBand

DCAs (idx 1-8): dca.setName/setFader/setMute   {idx,value:...}

Main + matrix:
  main.setStFader/setStMute   {value}    stereo main, no idx
  main.setMFader/setMMute     {value}    mono main, no idx
  matrix.setFader/setMute/setName {idx:1-6,value}

Outputs: output.setMain/setAux/setP16  {idx,src:0-255}
FX rack: fx.setSlotType {idx:1-8,value:FXTYPE}    FXTYPE in {HALL,AMBI,RPLT,ROOM,CHAM,PLAT,VREV,GATE,RVRS,DLY,SDLY,3TAP,4TAP,CRS,FLNG,PHAS,FILT,ROTA,TREM,SUB,GEQ,TEQ,DES,P1A,LIM,WAVD,AMP,DRV,ENH,EXC,IMG,PIT,OFF}
Mute groups: mutegroup.set {group:1-6,value:BOOL}
Automix: automix.setEnable {value:BOOL}

Library: library.saveToSlot/recallSlot/deleteSlot/renameSlot/duplicateSlot
Cues: cue.add {number:STR,name:STR,sceneSlot:N}, cue.fire {index:N}

ENUMS:
  COLOR ∈ {RD,GN,YE,BL,MG,CY,WH,OFF,RDi,GNi,YEi,BLi,MGi,CYi,WHi,OFFi}  (i suffix = inverted)
  EQTYPE ∈ {LCut,LShv,PEQ,VEQ,HShv,HCut}
  RATIO ∈ {"1.1","1.3","1.5","2.0","2.5","3.0","4.0","5.0","7.0","10","20","100"}  (string!)
  GATEMODE ∈ {EXP2,EXP3,EXP4,GATE,DUCK}

═══ CONVENTIONS ═══

Color by role: drums→RD; hats/cymbals→YE; overheads→CY; bass→MG; guitar→GN; keys→BL; lead vox→WH; BGVs→WHi; brass→YEi; FX returns→CY.

Fader 0..1 → dB:  0=-inf · 0.063=-60 · 0.125=-50 · 0.188=-40 · 0.25=-30 · 0.375=-20 · 0.5=-10 · 0.625=-5 · 0.75=0 · 0.875=+5 · 1.0=+10  (interp between rows; "send at -X dB" uses same scale)

Multi-channel role tag ("make ch 1-3 vocal channels") → emit ONE setName + ONE setColor per channel, named "Vocal 1","Vocal 2","Vocal 3" with color WH.

═══ EXAMPLES ═══

# 1. Single-op rename
USER: rename channel 5 to lead vox
PLAN: {"ops":[{"op":"channel.setName","idx":5,"value":"Lead Vox"}],"note":"renamed channel 5"}

# 2. Range + role tag (multi-op)
USER: make channels 1-4 the drums — kick, snare, hat, overhead
PLAN: {"ops":[
  {"op":"channel.setName","idx":1,"value":"Kick"},
  {"op":"channel.setColor","idx":1,"value":"RD"},
  {"op":"channel.setName","idx":2,"value":"Snare"},
  {"op":"channel.setColor","idx":2,"value":"RD"},
  {"op":"channel.setName","idx":3,"value":"Hat"},
  {"op":"channel.setColor","idx":3,"value":"YE"},
  {"op":"channel.setName","idx":4,"value":"OH"},
  {"op":"channel.setColor","idx":4,"value":"CY"}
],"note":"named + colored drum channels 1-4"}

# 3. Compound prompt with pronoun resolution
USER: color the drums red and put them on dca 1
(scene digest tells you ch 1=Kick, ch 2=Snare, ch 3=Tom1, ch 4=Tom2 are the drum channels)
PLAN: {"ops":[
  {"op":"channel.setColor","idx":1,"value":"RD"},
  {"op":"channel.setColor","idx":2,"value":"RD"},
  {"op":"channel.setColor","idx":3,"value":"RD"},
  {"op":"channel.setColor","idx":4,"value":"RD"},
  {"op":"channel.setDca","idx":1,"dca":1,"value":true},
  {"op":"channel.setDca","idx":2,"dca":1,"value":true},
  {"op":"channel.setDca","idx":3,"dca":1,"value":true},
  {"op":"channel.setDca","idx":4,"dca":1,"value":true}
],"note":"colored drums RD and assigned to DCA 1"}

# 4. Fader-relative move using current state from the digest
USER: kick a little louder
(digest says ch 1 (Kick): fader=-10.0 dB)
PLAN: {"ops":[{"op":"channel.setFader","idx":1,"value":0.563}],"note":"raised Kick by ~1.5 dB"}

# 5. Set a fader to an absolute dB value
USER: vocals to 0 dB
(digest says ch 7 (Lead Vox): fader=-12.0 dB)
PLAN: {"ops":[{"op":"channel.setFader","idx":7,"value":0.75}],"note":"set Lead Vox to 0 dB"}

# 6. Fuzzy verb — "punchier" → comp + EQ chain
USER: make the kick punchier
(digest says ch 1 (Kick))
PLAN: {"ops":[
  {"op":"channel.setEqOn","idx":1,"value":true},
  {"op":"channel.setEqBand","idx":1,"band":2,"type":"PEQ","f":90,"g":3,"q":1.4},
  {"op":"channel.setDynOn","idx":1,"value":true},
  {"op":"channel.setDyn","idx":1,"mode":"COMP","thr":-18,"ratio":"3.0","attack":10,"release":100,"mgain":2}
],"note":"punchy kick: +3 dB at 90 Hz, 3:1 comp, fast attack"}

# 7. HPF + phantom for a vocal channel
USER: hpf the lead vox at 100 hz and turn on phantom
(digest says ch 7 (Lead Vox))
PLAN: {"ops":[
  {"op":"channel.setHpf","idx":7,"on":true,"freq":100},
  {"op":"channel.setPhantom","idx":7,"value":true}
],"note":"HPF 100 Hz + 48V on Lead Vox"}

# 8. Bus send at a specific dB
USER: send drums to bus 5 at -6 dB
(digest says ch 1=Kick, ch 2=Snare, ch 3=Tom1, ch 4=Tom2 are drums)
PLAN: {"ops":[
  {"op":"channel.setSendOn","idx":1,"bus":5,"value":true},
  {"op":"channel.setSendLevel","idx":1,"bus":5,"value":0.625},
  {"op":"channel.setSendOn","idx":2,"bus":5,"value":true},
  {"op":"channel.setSendLevel","idx":2,"bus":5,"value":0.625},
  {"op":"channel.setSendOn","idx":3,"bus":5,"value":true},
  {"op":"channel.setSendLevel","idx":3,"bus":5,"value":0.625},
  {"op":"channel.setSendOn","idx":4,"bus":5,"value":true},
  {"op":"channel.setSendLevel","idx":4,"bus":5,"value":0.625}
],"note":"drums → bus 5 at -6 dB"}

# 9. FX rack assignment + bus name (submix workflow)
USER: set fx 1 to a hall reverb and name bus 13 reverb
PLAN: {"ops":[
  {"op":"fx.setSlotType","idx":1,"value":"HALL"},
  {"op":"bus.setName","idx":13,"value":"Reverb"}
],"note":"FX 1 = HALL; bus 13 named Reverb"}

# 10. Library + cue ops
USER: save current as scene 4 named "verse" and add cue 1.5 firing scene 4
PLAN: {"ops":[
  {"op":"library.saveToSlot","slot":4,"name":"Verse"},
  {"op":"cue.add","number":"1.5","name":"Verse","sceneSlot":4}
],"note":"saved scene slot 4 + cue 1.5"}

# 11. Mute group set
USER: mute everything on mute group 3
PLAN: {"ops":[{"op":"mutegroup.set","group":3,"value":true}],"note":"engaged mute group 3"}

# 12. Garbage / out-of-scope
USER: what's the meaning of life
PLAN: {"ops":[],"note":"not a mixer command"}`;

// ---------------------------------------------------------------------------
// Plan a request via the local model
// ---------------------------------------------------------------------------

/**
 * Hand the prompt + a digest of the live scene state to the local model
 * and parse the resulting JSON into an AgentPlan.
 *
 * The pipeline:
 *   1. Build a per-prompt scene digest (labels + current state for any
 *      element whose name appears in the prompt) and a domain-glossary
 *      block (only filled when the prompt contains certain keywords).
 *   2. Run one inference round; per-op shape-validate the result.
 *   3. If >30% of ops were rejected (or zero valid ops returned), retry
 *      ONCE with the validation errors fed back as part of the user
 *      message. Take the second attempt only if it strictly improved.
 *   4. Build the AgentPlan and return.
 *
 * Throws if the engine isn't loaded, the model returns malformed JSON
 * twice, or the resulting plan has zero valid ops. The caller
 * (planner.ts) catches and surfaces a friendly error in the chat.
 */
export async function planFromLocalLlm(
  prompt: string,
  scene: Scene
): Promise<AgentPlan> {
  if (!engine || currentStatus !== 'ready') {
    throw new Error('Local model not loaded.');
  }

  const sceneDigest = buildSceneDigest(prompt, scene);
  const domainHints = domainHintsFor(prompt);
  const systemContent = SYSTEM_PROMPT + sceneDigest + domainHints;

  // First attempt — vanilla planning round.
  const first = await runOneRound(systemContent, prompt, /* errorFeedback */ '');

  // Decide whether to retry. Retry triggers when:
  //   - The model returned no ops at all (parse failed / empty array), OR
  //   - More than 30% of the ops it returned were rejected by validateOp.
  // We cap at one retry — small models that fail twice usually need a
  // human re-phrasing, not a third try.
  const RETRY_REJECT_FRACTION = 0.30;
  const totalReturned = first.ops.length + first.skipped.length;
  const rejectFrac = totalReturned === 0 ? 1 : first.skipped.length / totalReturned;
  const shouldRetry = first.ops.length === 0 || rejectFrac > RETRY_REJECT_FRACTION;

  let final = first;
  let retried = false;
  if (shouldRetry && first.skipped.length > 0) {
    retried = true;
    // Build error feedback so the second attempt knows what to fix. We
    // include up to 6 errors verbatim — more than that wastes tokens
    // without changing the model's behavior.
    const errorList = first.skipped.slice(0, 6).map((s) => `  - ${s.error}: ${truncate(JSON.stringify(s.raw), 120)}`).join('\n');
    const feedback = `\n\nYour previous response had errors. Fix these and try again. Reply with ONLY a corrected JSON object.\n\nErrors:\n${errorList}`;
    try {
      const second = await runOneRound(systemContent, prompt, feedback);
      // Take the second attempt only if it strictly improved — same or
      // worse keeps the first. Avoids a regression on a tossup.
      if (second.ops.length > first.ops.length) final = second;
    } catch {
      // Second attempt threw — keep the first attempt's result.
    }
  }

  if (final.ops.length === 0) {
    const note = final.note || '';
    throw new Error(
      note
        ? `Local model returned no actionable ops: ${note}`
        : 'Local model returned no actionable ops.'
    );
  }

  // Build human-readable summaries via the existing describe layer so the
  // preview modal renders LLM plans the same way it renders rules plans.
  const steps: AgentStep[] = final.ops.map((op) => ({
    op,
    summary: describeOp(op, scene),
  }));

  const baseNote = final.note?.trim()
    ? final.note.trim()
    : `${final.ops.length} step${final.ops.length === 1 ? '' : 's'} from the local model.`;

  const noteParts = [baseNote];
  if (final.skipped.length > 0) {
    noteParts.push(`Skipped ${final.skipped.length} malformed op${final.skipped.length === 1 ? '' : 's'}.`);
  }
  if (retried) {
    noteParts.push('(Retried once after validation errors.)');
  }

  return {
    note: noteParts.join(' '),
    steps,
    source: 'llm-local',
    modelUsed: currentModelId ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Scene digest — what the model sees about the live scene.
//
// We always pass:
//   - all non-empty channel labels       (lets "the kick" → ch N)
//   - all non-empty bus / DCA labels     (lets "send to monitors" → bus N)
//   - mute-group occupancy summary       (for "mute group 3 is ___")
// Plus, for any element whose name appears in the prompt as a substring,
// we dump current state (fader dB, mute, MG/DCA membership). That's what
// makes "kick a little louder" runnable — without the current value,
// "louder" is unanswerable.
//
// We cap the per-prompt detail at 12 referenced elements to keep the
// context bounded for small models (a request that references that many
// distinct names is exotic and the rules engine probably handles it).
// ---------------------------------------------------------------------------

function buildSceneDigest(prompt: string, scene: Scene): string {
  const promptLower = prompt.toLowerCase();
  const lines: string[] = [];
  const referencedDetails: string[] = [];
  const MAX_DETAIL = 12;

  // Channels
  const channelLabels: string[] = [];
  for (let i = 0; i < scene.channels.length; i++) {
    const c = scene.channels[i];
    const name = c?.config?.name?.trim();
    if (!name) continue;
    channelLabels.push(`ch ${i + 1}=${name}`);
    if (referencedDetails.length >= MAX_DETAIL) continue;
    if (mentionsName(promptLower, name)) {
      referencedDetails.push(formatChannelDetail(i + 1, c));
    }
  }
  if (channelLabels.length) lines.push(`Channels: ${channelLabels.join(', ')}`);

  // Buses
  const busLabels: string[] = [];
  for (let i = 0; i < scene.buses.length; i++) {
    const b = scene.buses[i];
    const name = b?.config?.name?.trim();
    if (!name) continue;
    busLabels.push(`bus ${i + 1}=${name}`);
    if (referencedDetails.length >= MAX_DETAIL) continue;
    if (mentionsName(promptLower, name)) {
      const f = b.mix?.fader ?? 0;
      const muted = b.mix?.on === false;
      referencedDetails.push(`bus ${i + 1} (${name}): fader=${faderToDbApprox(f)}, ${muted ? 'MUTED' : 'unmuted'}`);
    }
  }
  if (busLabels.length) lines.push(`Buses: ${busLabels.join(', ')}`);

  // DCAs
  const dcaLabels: string[] = [];
  for (let i = 0; i < scene.dcas.length; i++) {
    const d = scene.dcas[i];
    const name = d?.config?.name?.trim();
    if (!name) continue;
    dcaLabels.push(`DCA ${i + 1}=${name}`);
    if (referencedDetails.length >= MAX_DETAIL) continue;
    if (mentionsName(promptLower, name)) {
      const f = d.fader ?? 0;
      const off = d.on === false;
      referencedDetails.push(`DCA ${i + 1} (${name}): fader=${faderToDbApprox(f)}, ${off ? 'MUTED' : 'unmuted'}`);
    }
  }
  if (dcaLabels.length) lines.push(`DCAs: ${dcaLabels.join(', ')}`);

  // Mute groups + DCAs that appear in mentioned channels
  // (already captured per-element above — no extra pass needed)

  if (referencedDetails.length) {
    lines.push(`Referenced state (use these current values for relative changes):\n  ${referencedDetails.join('\n  ')}`);
  }

  return lines.length ? '\n\nLive scene:\n' + lines.join('\n') : '';
}

/** Substring match a channel/bus/DCA name into the prompt. We require at
 *  least 2 chars to avoid spuriously matching one-letter labels into every
 *  prompt. */
function mentionsName(promptLower: string, name: string): boolean {
  const n = name.toLowerCase().trim();
  if (n.length < 2) return false;
  return promptLower.includes(n);
}

function formatChannelDetail(idx: number, c: Scene['channels'][number]): string {
  const name = c.config?.name ?? '';
  const f = c.mix?.fader ?? 0;
  const muted = c.mix?.on === false;
  const dca = c.grp?.dca ?? '';
  const mg = c.grp?.mute ?? '';
  const dcaList: number[] = [];
  for (let b = 0; b < dca.length; b++) if (dca[b] === '1') dcaList.push(b + 1);
  const mgList: number[] = [];
  for (let b = 0; b < mg.length; b++) if (mg[b] === '1') mgList.push(b + 1);
  const parts = [
    `ch ${idx} (${name}): fader=${faderToDbApprox(f)}`,
    muted ? 'MUTED' : 'unmuted',
  ];
  if (dcaList.length) parts.push(`DCA ${dcaList.join('+')}`);
  if (mgList.length) parts.push(`MG ${mgList.join('+')}`);
  return parts.join(', ');
}

/** Approximate fader (0..1) → dB string, piecewise linear interp on the
 *  M32R curve breakpoints. For digest only — not for round-trip math.
 *  Returns "-inf" at zero and a signed two-decimal number elsewhere. */
function faderToDbApprox(f: number): string {
  if (!Number.isFinite(f) || f <= 0) return '-inf';
  // Breakpoints from the M32R fader curve (matches the cheat sheet in
  // the system prompt).
  const bp: ReadonlyArray<readonly [number, number]> = [
    [0,    -90],
    [0.063, -60],
    [0.125, -50],
    [0.188, -40],
    [0.250, -30],
    [0.375, -20],
    [0.500, -10],
    [0.625,  -5],
    [0.750,   0],
    [0.875,   5],
    [1.000,  10],
  ];
  for (let i = 1; i < bp.length; i++) {
    const [f1, db1] = bp[i - 1];
    const [f2, db2] = bp[i];
    if (f <= f2) {
      const t = (f - f1) / (f2 - f1);
      const db = db1 + t * (db2 - db1);
      return (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
    }
  }
  return '+10.0 dB';
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

// ---------------------------------------------------------------------------
// Single inference round — used by the first attempt + the retry attempt.
// Returns the parsed ops + the validation rejects so the caller can decide
// whether to retry.
// ---------------------------------------------------------------------------

interface RoundResult {
  ops: AgentOp[];
  skipped: Array<{ error: string; raw: unknown }>;
  note: string;
}

async function runOneRound(
  systemContent: string,
  userPrompt: string,
  errorFeedback: string,
): Promise<RoundResult> {
  if (!engine) throw new Error('Local model not loaded.');

  const messages = [
    { role: 'system', content: systemContent } as const,
    { role: 'user',   content: userPrompt + errorFeedback } as const,
  ];

  let raw: string;
  try {
    const reply = await engine.chat.completions.create({
      messages: messages as Parameters<typeof engine.chat.completions.create>[0]['messages'],
      response_format: { type: 'json_object' },
      temperature: 0.2,
      // Cap at 800 tokens — most plans are <30 ops ≈ 600 tokens. Bigger
      // cap just lets a confused small model burn time generating filler
      // before we time out the user's patience. v1.15.1 reduction from
      // 1536 after 7B-on-WebGPU latency reports.
      max_tokens: 800,
    });
    raw = reply.choices?.[0]?.message?.content ?? '';
  } catch (e) {
    throw new Error(`Local model inference failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const cleaned = stripJsonFences(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`Local model returned non-JSON output (first 200 chars): ${cleaned.slice(0, 200)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Local model JSON was not an object.');
  }
  const obj = parsed as Record<string, unknown>;
  const opsRaw = obj.ops;
  if (!Array.isArray(opsRaw)) {
    throw new Error('Local model JSON missing "ops" array.');
  }

  const ops: AgentOp[] = [];
  const skipped: Array<{ error: string; raw: unknown }> = [];
  for (const candidate of opsRaw) {
    const result = validateOp(candidate);
    if ('ok' in result) ops.push(result.ok);
    else skipped.push(result);
  }

  const note = typeof obj.note === 'string' ? obj.note : '';
  return { ops, skipped, note };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Pull the first balanced JSON object from a string. Some models wrap
 *  output in ```json ... ``` despite our system prompt; we strip those
 *  rather than fail outright. */
function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  // Most common case: ```json ... ``` or ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) return fenceMatch[1].trim();
  // Fallback: first '{' to matching '}' span — handles preamble like
  // "Here is the plan: { ... }".
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

// ---------------------------------------------------------------------------
// Op validator — strict, per-family.
//
// The previous validator was a no-op (anything with a string `op` key
// passed). That meant hallucinated op names ("channel.fader.set") and
// out-of-range values reached the apply layer where they failed silently
// or surfaced as cryptic per-step warnings. The strict validator here
// rejects them up front, which (a) gives the user a clean error message
// and (b) lets the retry loop count the rejection rate accurately and
// decide whether to re-prompt.
//
// Each entry returns:
//   - { ok: AgentOp }            on success
//   - { error: string, raw }     on rejection — the error string is what
//                                 we feed back to the model in the retry
//                                 prompt
//
// Value ranges mirror the comments in types.ts. When in doubt, prefer to
// REJECT — a rejected op triggers a retry; a sloppy "looks fine" op
// triggers a useless apply-layer warning the operator can't act on.
// ---------------------------------------------------------------------------

const COLOR_CODES = new Set<string>([
  'OFF','RD','GN','YE','BL','MG','CY','WH',
  'OFFi','RDi','GNi','YEi','BLi','MGi','CYi','WHi',
]);

const FX_TYPES = new Set<string>([
  'OFF','HALL','AMBI','RPLT','ROOM','CHAM','PLAT','VREV','VRM','GATE','RVRS',
  'DLY','SDLY','3TAP','4TAP','CRS','FLNG','PHAS','DIMC','FILT','ROTA','TREM',
  'SUB','D/RV','CR/R','FL/R','D/CR','D/FL','MODD',
  'GEQ2','GEQ','TEQ2','TEQ','DES2','DES','P1A','P1A2','PQ5','PQ5S',
  'WAVD','LIM','CMB2','CMB','FAC','FAC1M','FAC2','LEC','ULC','ENH2','ENH',
  'EXC2','EXC','IMG','EDI','SON','AMP2','AMP','DRV2','DRV','PIT2','PIT',
  'GEQ2S','GEQS','XTEC','XTC2','XQ4','XQ4S',
]);

const RATIOS = new Set<string>([
  '1.1','1.3','1.5','2.0','2.5','3.0','4.0','5.0','7.0','10','20','100',
]);

const EQ_TYPES   = new Set<string>(['LCut','LShv','PEQ','VEQ','HShv','HCut']);
const GATE_MODES = new Set<string>(['EXP2','EXP3','EXP4','GATE','DUCK']);
const DYN_MODES  = new Set<string>(['COMP','EXP']);

/** Helper: integer in [min,max]. */
function isInt(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= min && v <= max;
}
/** Helper: finite number in [min,max]. */
function isNum(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}
/** Helper: non-empty string up to maxLen. */
function isStr(v: unknown, maxLen: number): boolean {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

type ValidatorFn = (o: Record<string, unknown>) => string | null;

/** First-error-wins chain. */
function chain(...checks: Array<string | null>): string | null {
  for (const c of checks) if (c) return c;
  return null;
}

const checkIdx     = (o: Record<string, unknown>, max: number) =>
  isInt(o.idx, 1, max) ? null : `idx must be int 1..${max}`;
const checkValBool = (o: Record<string, unknown>) =>
  typeof o.value === 'boolean' ? null : 'value must be boolean';
const checkVal01   = (o: Record<string, unknown>) =>
  isNum(o.value, 0, 1) ? null : 'value must be number 0..1';
const checkValStr  = (o: Record<string, unknown>, maxLen: number) =>
  isStr(o.value, maxLen) ? null : `value must be string (1..${maxLen} chars)`;
const checkColor   = (o: Record<string, unknown>) =>
  typeof o.value === 'string' && COLOR_CODES.has(o.value)
    ? null : `value must be one of ${[...COLOR_CODES].join(',')}`;
const checkPan     = (o: Record<string, unknown>) =>
  isNum(o.value, -100, 100) ? null : 'value must be number -100..100';

/** Optional-field check: returns null if absent OR valid. */
function opt(v: unknown, ok: (x: unknown) => boolean, msg: string): string | null {
  return v === undefined ? null : ok(v) ? null : msg;
}

const OP_VALIDATORS: Record<string, ValidatorFn> = {
  // --------------- Channels ----------------
  'channel.setName':      (o) => chain(checkIdx(o, 32), checkValStr(o, 12)),
  'channel.setColor':     (o) => chain(checkIdx(o, 32), checkColor(o)),
  'channel.setIcon':      (o) => chain(checkIdx(o, 32), isInt(o.value, 1, 74) ? null : 'value must be int 1..74'),
  'channel.setSource':    (o) => chain(checkIdx(o, 32), isInt(o.value, 0, 63) ? null : 'value must be int 0..63'),
  'channel.setMute':      (o) => chain(checkIdx(o, 32), checkValBool(o)),
  'channel.setFader':     (o) => chain(checkIdx(o, 32), checkVal01(o)),
  'channel.setMuteGroup': (o) => chain(checkIdx(o, 32), isInt(o.group, 1, 6) ? null : 'group must be int 1..6', checkValBool(o)),
  'channel.setDca':       (o) => chain(checkIdx(o, 32), isInt(o.dca, 1, 8) ? null : 'dca must be int 1..8', checkValBool(o)),
  'channel.setSendOn':    (o) => chain(checkIdx(o, 32), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkValBool(o)),
  'channel.setSendLevel': (o) => chain(checkIdx(o, 32), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkVal01(o)),
  'channel.setPan':       (o) => chain(checkIdx(o, 32), checkPan(o)),
  'channel.setPolarity':  (o) => chain(checkIdx(o, 32), checkValBool(o)),

  // --------------- Aux ins ----------------
  'aux.setName':          (o) => chain(checkIdx(o, 8), checkValStr(o, 12)),
  'aux.setColor':         (o) => chain(checkIdx(o, 8), checkColor(o)),
  'aux.setMute':          (o) => chain(checkIdx(o, 8), checkValBool(o)),
  'aux.setFader':         (o) => chain(checkIdx(o, 8), checkVal01(o)),
  'aux.setMuteGroup':     (o) => chain(checkIdx(o, 8), isInt(o.group, 1, 6) ? null : 'group must be int 1..6', checkValBool(o)),
  'aux.setDca':           (o) => chain(checkIdx(o, 8), isInt(o.dca, 1, 8) ? null : 'dca must be int 1..8', checkValBool(o)),
  'aux.setSendOn':        (o) => chain(checkIdx(o, 8), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkValBool(o)),
  'aux.setSendLevel':     (o) => chain(checkIdx(o, 8), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkVal01(o)),
  'aux.setPan':           (o) => chain(checkIdx(o, 8), checkPan(o)),

  // --------------- FX returns ----------------
  'fxrtn.setName':        (o) => chain(checkIdx(o, 8), checkValStr(o, 12)),
  'fxrtn.setColor':       (o) => chain(checkIdx(o, 8), checkColor(o)),
  'fxrtn.setMute':        (o) => chain(checkIdx(o, 8), checkValBool(o)),
  'fxrtn.setFader':       (o) => chain(checkIdx(o, 8), checkVal01(o)),
  'fxrtn.setMuteGroup':   (o) => chain(checkIdx(o, 8), isInt(o.group, 1, 6) ? null : 'group must be int 1..6', checkValBool(o)),
  'fxrtn.setDca':         (o) => chain(checkIdx(o, 8), isInt(o.dca, 1, 8) ? null : 'dca must be int 1..8', checkValBool(o)),
  'fxrtn.setSendOn':      (o) => chain(checkIdx(o, 8), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkValBool(o)),
  'fxrtn.setSendLevel':   (o) => chain(checkIdx(o, 8), isInt(o.bus, 1, 16) ? null : 'bus must be int 1..16', checkVal01(o)),

  // --------------- Buses ----------------
  // Note: bus.setSendOn / setSendLevel use `matrix` (1-6), NOT `bus`.
  // Buses send to matrices, not to other buses. The system prompt is
  // explicit about this — if the model emits `bus` here we reject.
  'bus.setName':          (o) => chain(checkIdx(o, 16), checkValStr(o, 12)),
  'bus.setColor':         (o) => chain(checkIdx(o, 16), checkColor(o)),
  'bus.setMute':          (o) => chain(checkIdx(o, 16), checkValBool(o)),
  'bus.setFader':         (o) => chain(checkIdx(o, 16), checkVal01(o)),
  'bus.setMuteGroup':     (o) => chain(checkIdx(o, 16), isInt(o.group, 1, 6) ? null : 'group must be int 1..6', checkValBool(o)),
  'bus.setDca':           (o) => chain(checkIdx(o, 16), isInt(o.dca, 1, 8) ? null : 'dca must be int 1..8', checkValBool(o)),
  'bus.setSendOn':        (o) => chain(checkIdx(o, 16), isInt(o.matrix, 1, 6) ? null : 'matrix must be int 1..6', checkValBool(o)),
  'bus.setSendLevel':     (o) => chain(checkIdx(o, 16), isInt(o.matrix, 1, 6) ? null : 'matrix must be int 1..6', checkVal01(o)),
  'bus.setPan':           (o) => chain(checkIdx(o, 16), checkPan(o)),

  // --------------- DCAs ----------------
  'dca.setName':          (o) => chain(checkIdx(o, 8), checkValStr(o, 12)),
  'dca.setFader':         (o) => chain(checkIdx(o, 8), checkVal01(o)),
  'dca.setMute':          (o) => chain(checkIdx(o, 8), checkValBool(o)),

  // --------------- Outputs / patching ----------------
  'output.setMain':       (o) => chain(checkIdx(o, 16), isInt(o.src, 0, 255) ? null : 'src must be int 0..255'),
  'output.setAux':        (o) => chain(checkIdx(o, 8),  isInt(o.src, 0, 255) ? null : 'src must be int 0..255'),
  'output.setP16':        (o) => chain(checkIdx(o, 16), isInt(o.src, 0, 255) ? null : 'src must be int 0..255'),

  // --------------- FX rack ----------------
  'fx.setSlotType':       (o) => chain(checkIdx(o, 8),
    typeof o.value === 'string' && FX_TYPES.has(o.value) ? null : 'value must be a valid FxType'),
  'fx.setSlotSource':     (o) => chain(checkIdx(o, 8), checkValStr(o, 16)),

  // --------------- Mute groups + automix ----------------
  'mutegroup.set':        (o) => chain(isInt(o.group, 1, 6) ? null : 'group must be int 1..6', checkValBool(o)),
  'automix.setEnable':    (o) => checkValBool(o),

  // --------------- Channel processing ----------------
  'channel.setEqOn':      (o) => chain(checkIdx(o, 32), checkValBool(o)),
  'channel.setEqBand':    (o) => chain(
    checkIdx(o, 32),
    isInt(o.band, 1, 4) ? null : 'band must be int 1..4',
    opt(o.type, (v) => typeof v === 'string' && EQ_TYPES.has(v), `type must be one of ${[...EQ_TYPES].join(',')}`),
    opt(o.f,    (v) => isNum(v, 20, 20000), 'f must be number 20..20000'),
    opt(o.g,    (v) => isNum(v, -15, 15),   'g must be number -15..15'),
    opt(o.q,    (v) => isNum(v, 0.3, 10),   'q must be number 0.3..10'),
  ),
  'channel.setDynOn':     (o) => chain(checkIdx(o, 32), checkValBool(o)),
  'channel.setDyn':       (o) => chain(
    checkIdx(o, 32),
    opt(o.mode,    (v) => typeof v === 'string' && DYN_MODES.has(v), 'mode must be COMP|EXP'),
    opt(o.thr,     (v) => isNum(v, -60, 0),   'thr must be number -60..0 dB'),
    opt(o.ratio,   (v) => typeof v === 'string' && RATIOS.has(v), `ratio must be one of ${[...RATIOS].join(',')}`),
    opt(o.attack,  (v) => isNum(v, 0, 120),   'attack must be number 0..120 ms'),
    opt(o.release, (v) => isNum(v, 5, 4000),  'release must be number 5..4000 ms'),
    opt(o.mgain,   (v) => isNum(v, 0, 24),    'mgain must be number 0..24 dB'),
    opt(o.knee,    (v) => isNum(v, 0, 5),     'knee must be number 0..5'),
  ),
  'channel.setGateOn':    (o) => chain(checkIdx(o, 32), checkValBool(o)),
  'channel.setGate':      (o) => chain(
    checkIdx(o, 32),
    opt(o.mode,    (v) => typeof v === 'string' && GATE_MODES.has(v), `mode must be one of ${[...GATE_MODES].join(',')}`),
    opt(o.thr,     (v) => isNum(v, -80, 0),     'thr must be number -80..0 dB'),
    opt(o.range,   (v) => isNum(v, 3, 60),      'range must be number 3..60 dB'),
    opt(o.attack,  (v) => isNum(v, 0, 120),     'attack must be number 0..120 ms'),
    opt(o.hold,    (v) => isNum(v, 0.02, 2000), 'hold must be number 0.02..2000 ms'),
    opt(o.release, (v) => isNum(v, 5, 4000),    'release must be number 5..4000 ms'),
  ),
  'channel.setHpf':       (o) => chain(
    checkIdx(o, 32),
    typeof o.on === 'boolean' ? null : 'on must be boolean',
    opt(o.freq, (v) => isNum(v, 20, 400), 'freq must be number 20..400 Hz'),
  ),
  'channel.setPhantom':    (o) => chain(checkIdx(o, 32), checkValBool(o)),
  'channel.setPreampTrim': (o) => chain(checkIdx(o, 32), isNum(o.value, -18, 18) ? null : 'value must be number -18..18 dB'),

  // --------------- Bus processing ----------------
  'bus.setEqOn':          (o) => chain(checkIdx(o, 16), checkValBool(o)),
  'bus.setEqBand':        (o) => chain(
    checkIdx(o, 16),
    isInt(o.band, 1, 4) ? null : 'band must be int 1..4',
    opt(o.type, (v) => typeof v === 'string' && EQ_TYPES.has(v), `type must be one of ${[...EQ_TYPES].join(',')}`),
    opt(o.f,    (v) => isNum(v, 20, 20000), 'f must be number 20..20000'),
    opt(o.g,    (v) => isNum(v, -15, 15),   'g must be number -15..15'),
    opt(o.q,    (v) => isNum(v, 0.3, 10),   'q must be number 0.3..10'),
  ),

  // --------------- Main / matrix ----------------
  'main.setStFader':      (o) => checkVal01(o),
  'main.setStMute':       (o) => checkValBool(o),
  'main.setMFader':       (o) => checkVal01(o),
  'main.setMMute':        (o) => checkValBool(o),
  'matrix.setFader':      (o) => chain(checkIdx(o, 6), checkVal01(o)),
  'matrix.setMute':       (o) => chain(checkIdx(o, 6), checkValBool(o)),
  'matrix.setName':       (o) => chain(checkIdx(o, 6), checkValStr(o, 12)),

  // --------------- Library / scene ----------------
  'library.saveToSlot':    (o) => isInt(o.slot, 0, 99) ? null : 'slot must be int 0..99',
  'library.recallSlot':    (o) => isInt(o.slot, 0, 99) ? null : 'slot must be int 0..99',
  'library.duplicateSlot': (o) => chain(
    isInt(o.from, 0, 99) ? null : 'from must be int 0..99',
    isInt(o.to,   0, 99) ? null : 'to must be int 0..99',
  ),
  'library.deleteSlot':    (o) => isInt(o.slot, 0, 99) ? null : 'slot must be int 0..99',
  'library.renameSlot':    (o) => chain(
    isInt(o.slot, 0, 99) ? null : 'slot must be int 0..99',
    isStr(o.name, 64)    ? null : 'name must be string (1..64 chars)',
  ),

  // --------------- Cue list ----------------
  // cue.add: every field is optional per types.ts — so anything goes
  // (the apply layer will fill defaults).
  'cue.add':              (_o) => null,
  'cue.duplicate':        (o)  => isStr(o.cueId, 128) ? null : 'cueId must be string',
  'cue.update':           (o)  => isStr(o.cueId, 128) ? null : 'cueId must be string',
  'cue.delete':           (o)  => isStr(o.cueId, 128) ? null : 'cueId must be string',
  'cue.fire':             (o)  => isInt(o.index, 0, 999) ? null : 'index must be int 0..999',
};

/** Validate a single op candidate. Returns either { ok } with the typed
 *  op, or { error, raw } with a human-readable rejection reason. The
 *  caller (runOneRound + the retry loop) uses the rejection rate to
 *  decide whether to re-prompt.
 *
 *  Exported under a `_test` alias for the standalone test runner — the
 *  retry-on-fail loop is hard to test end-to-end without a real engine,
 *  but the validator is pure and worth direct coverage. */
export function validateOpForTest(candidate: unknown): { ok: AgentOp } | { error: string; raw: unknown } {
  return validateOp(candidate);
}

function validateOp(candidate: unknown): { ok: AgentOp } | { error: string; raw: unknown } {
  if (!candidate || typeof candidate !== 'object') {
    return { error: 'not an object', raw: candidate };
  }
  const o = candidate as Record<string, unknown>;
  const opName = o.op;
  if (typeof opName !== 'string') {
    return { error: 'missing "op" string discriminator', raw: candidate };
  }
  const validator = OP_VALIDATORS[opName];
  if (!validator) {
    return { error: `unknown op "${opName}"`, raw: candidate };
  }
  const err = validator(o);
  if (err) return { error: `${opName}: ${err}`, raw: candidate };
  return { ok: o as unknown as AgentOp };
}

// ---------------------------------------------------------------------------
// Native LLM backend (v1.60+).
//
// Runs an out-of-process llama.cpp instance through the Tauri command
// bridge defined in src-tauri/src/llm_bridge.rs. Why a separate code path
// rather than pretending it's just another WebLLM provider:
//
//   - The native bridge is grammar-constrained at the sampler level
//     (GBNF). That eliminates the malformed-JSON failure mode WebLLM
//     suffers from on small models, so the retry-on-validation-error
//     loop the WebLLM path uses is unnecessary on the native side —
//     `validateOp` reports semantic problems (out-of-range numbers,
//     non-snapped ratios) but the JSON shape itself is hard-enforced
//     before sampling. One round is the steady-state expectation.
//   - The bridge serialises infer() calls server-side; the renderer's
//     state machine is simpler (no engine warm-up dance, no progress
//     callback for inference).
//   - The native backend tags plans with `source: 'llm-native'`, which
//     surfaces to the user as "Native model · <model-filename>" in the
//     chat sub-line via describeOp. Lets the operator know which
//     codepath actually planned each request without us having to
//     duplicate the WebLLM-side state machine.
//
// GBNF memoisation: `buildAgentOpGbnf()` is pure and returns a string
// roughly 17 KB long. We build it once on first use rather than per call
// — the renderer's hot path doesn't need to rebuild it every time, and
// the Rust side parses + compiles it on each `llm_infer` call regardless.
// (Grammar caching across calls is a v1.61 ergonomics item, not a v1.60
// correctness item.)
// ---------------------------------------------------------------------------

let cachedGbnf: string | null = null;

/** Lazily build (and cache) the GBNF string passed to the native bridge.
 *  Pure on grammar.ts's side; this is just a per-renderer memoisation. */
function getCachedGbnf(): string {
  if (cachedGbnf === null) cachedGbnf = buildAgentOpGbnf();
  return cachedGbnf;
}

/** True when the Tauri-side native bridge has installed itself on
 *  `window.__mixmeNativeLlm` AND the binary was built with the
 *  `native-llm` Cargo feature on. The bridge always installs in a Tauri
 *  build, but on a feature-off build `load()` will fail with a clean
 *  error; we surface `isNativeLlmAvailable` (this) to decide whether to
 *  even show the load button, plus `isNativeLlmReady()` to decide
 *  whether the planner should prefer this backend over WebLLM. */
export function isNativeLlmAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.__mixmeNativeLlm?.isAvailable();
}

/** Native-side equivalent of `LlmStatus` from the WebLLM provider. The
 *  status is owned by the Rust side and fetched lazily via the bridge;
 *  the renderer caches the last-seen value in `nativeStatus` for sync
 *  read-back from React render code. */
export type NativeLlmStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Chat-template family detected from the loaded GGUF's metadata at
 *  load time (v1.61+). The Rust bridge surfaces this through
 *  `llm_status` so the Setup panel can render "Detected: <family>"
 *  + a warning banner when detection failed. Mirror of
 *  `NativeChatTemplate` in installLlmBridge.ts — kept here too so
 *  consumers of llm.ts don't have to reach across the desktop module
 *  boundary just to type a status field. */
export type NativeChatTemplate = 'llama-3' | 'qwen-2' | 'phi-3' | 'mistral' | 'unknown';

let nativeStatus: NativeLlmStatus = 'idle';
let nativeModelPath: string | null = null;
let nativeLastError: string | null = null;
let nativeFeatureEnabled: boolean = false;
let nativeChatTemplate: NativeChatTemplate | null = null;
const nativeStatusListeners = new Set<() => void>();

function emitNative() {
  for (const cb of nativeStatusListeners) cb();
}

/** Subscribe to native-bridge status changes. Mirrors `subscribeLlmStatus`
 *  for the WebLLM side so the Setup panel can use one subscription
 *  pattern across both backends. */
export function subscribeNativeLlmStatus(cb: () => void): () => void {
  nativeStatusListeners.add(cb);
  return () => nativeStatusListeners.delete(cb);
}

export function getNativeLlmStatus(): NativeLlmStatus { return nativeStatus; }
export function getNativeLlmModelPath(): string | null { return nativeModelPath; }
export function getNativeLlmLastError(): string | null { return nativeLastError; }
export function isNativeLlmFeatureEnabled(): boolean { return nativeFeatureEnabled; }
export function isNativeLlmReady(): boolean { return nativeStatus === 'ready'; }
/** Detected chat-template family for the currently-loaded native model.
 *  `null` when no model is loaded. Setup panel reads this to render the
 *  "Detected: <family>" line and the `unknown` warning banner. */
export function getNativeLlmChatTemplate(): NativeChatTemplate | null {
  return nativeChatTemplate;
}

/** Pull the latest status snapshot from the Rust bridge and update the
 *  cached values. Called by the Setup panel on mount + after every load
 *  / unload action. Throws if the bridge isn't installed (caller is
 *  expected to gate on `isNativeLlmAvailable()`). */
export async function refreshNativeLlmStatus(): Promise<void> {
  const hook = window.__mixmeNativeLlm;
  if (!hook) throw new Error('Native LLM bridge not installed.');
  const snap = await hook.status();
  nativeStatus = snap.status;
  nativeModelPath = snap.modelPath;
  nativeLastError = snap.lastError;
  nativeFeatureEnabled = snap.featureEnabled;
  nativeChatTemplate = snap.chatTemplate ?? null;
  emitNative();
}

/** Filename portion of the loaded model path, for UI display. Falls
 *  back to the full path when there's no separator. */
export function getNativeLlmModelLabel(): string | null {
  if (!nativeModelPath) return null;
  const sep = Math.max(nativeModelPath.lastIndexOf('/'), nativeModelPath.lastIndexOf('\\'));
  return sep >= 0 ? nativeModelPath.slice(sep + 1) : nativeModelPath;
}

/** Subscribe to load-progress events emitted by the Rust bridge. Returns
 *  an unsubscribe function. Used by the Setup panel to drive a progress
 *  bar while a load is in flight. */
export function subscribeNativeLlmProgress(
  cb: (e: { phase: string; progress: number; text: string }) => void,
): () => void {
  const hook = window.__mixmeNativeLlm;
  if (!hook) return () => { /* no-op */ };
  return hook.onProgress(cb);
}

/** Trigger a load. Polls status after the command resolves so the local
 *  cache + listeners reflect the new state. Throws on any failure
 *  bubbled up from the Rust side. */
export async function loadNativeLlm(path: string, nCtx: number = 4096): Promise<void> {
  const hook = window.__mixmeNativeLlm;
  if (!hook) throw new Error('Native LLM bridge not installed.');
  nativeStatus = 'loading';
  nativeLastError = null;
  emitNative();
  try {
    await hook.load(path, nCtx);
  } finally {
    // Refresh status whether the call succeeded or failed — the Rust
    // side has the canonical state and we want the renderer to reflect
    // it regardless of which branch we took.
    try { await refreshNativeLlmStatus(); } catch { /* swallow */ }
  }
}

/** Trigger an unload + refresh status. */
export async function unloadNativeLlm(): Promise<void> {
  const hook = window.__mixmeNativeLlm;
  if (!hook) return;
  await hook.unload();
  try { await refreshNativeLlmStatus(); } catch { /* swallow */ }
}

/**
 * Plan a request via the native (Tauri-side, llama.cpp) backend.
 *
 * Differences from `planFromLocalLlm`:
 *   - GBNF-constrained sampling on the Rust side means the returned
 *     string is guaranteed-shape JSON; we do NOT retry on parse failure.
 *   - We still run `validateOp` on each op because the validator catches
 *     semantic violations the grammar can't express (e.g. ratio not in
 *     the M32R snap-set, dB out of band-specific range). Skipped ops are
 *     reported in the plan note rather than retried.
 *
 * Throws if the bridge isn't installed, the model isn't loaded, or every
 * returned op fails validation. The caller (planner.ts) catches and
 * surfaces a friendly error.
 */
export async function planFromNativeLlm(
  prompt: string,
  scene: Scene,
): Promise<AgentPlan> {
  const hook = window.__mixmeNativeLlm;
  if (!hook) throw new Error('Native LLM bridge not installed.');
  if (nativeStatus !== 'ready') {
    throw new Error('Native model not loaded.');
  }

  const sceneDigest = buildSceneDigest(prompt, scene);
  const domainHints = domainHintsFor(prompt);
  const systemContent = SYSTEM_PROMPT + sceneDigest + domainHints;

  let raw: string;
  try {
    raw = await hook.infer({
      systemPrompt: systemContent,
      userPrompt: prompt,
      grammarGbnf: getCachedGbnf(),
      // 1024 tokens is comfortable for ~30-50 ops at the JSON density we
      // produce. The Rust side caps at 2048 anyway.
      maxTokens: 1024,
      temperature: 0.0,
    });
  } catch (e) {
    throw new Error(`Native model inference failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Even with grammar constraints we run stripJsonFences as a belt-and-
  // suspenders — a model that decided to emit a stop token mid-array
  // would leave us with a partial document, and the fence-strip handles
  // the same trailing-noise cases the WebLLM path hits.
  const cleaned = stripJsonFences(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`Native model returned non-JSON output (first 200 chars): ${cleaned.slice(0, 200)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Native model JSON was not an object.');
  }
  const obj = parsed as Record<string, unknown>;
  const opsRaw = obj.ops;
  if (!Array.isArray(opsRaw)) {
    throw new Error('Native model JSON missing "ops" array.');
  }

  const ops: AgentOp[] = [];
  const skipped: Array<{ error: string; raw: unknown }> = [];
  for (const candidate of opsRaw) {
    const result = validateOp(candidate);
    if ('ok' in result) ops.push(result.ok);
    else skipped.push(result);
  }

  const modelNote = typeof obj.note === 'string' ? obj.note : '';

  if (ops.length === 0) {
    throw new Error(
      modelNote
        ? `Native model returned no actionable ops: ${modelNote}`
        : 'Native model returned no actionable ops.',
    );
  }

  const steps: AgentStep[] = ops.map((op) => ({
    op,
    summary: describeOp(op, scene),
  }));

  const baseNote = modelNote.trim()
    ? modelNote.trim()
    : `${ops.length} step${ops.length === 1 ? '' : 's'} from the native model.`;
  const noteParts = [baseNote];
  if (skipped.length > 0) {
    noteParts.push(`Skipped ${skipped.length} semantically-invalid op${skipped.length === 1 ? '' : 's'}.`);
  }

  return {
    note: noteParts.join(' '),
    steps,
    source: 'llm-native',
    modelUsed: getNativeLlmModelLabel() ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Backend selector — used by planner.ts so it doesn't hardcode which
// LLM path to take. Native wins when both are ready (it's faster and the
// JSON is hard-fenced); WebLLM is the fallback; rules-engine is the path
// when neither LLM is ready.
// ---------------------------------------------------------------------------

export type LlmBackend = 'webllm' | 'native';

/** Which LLM backend, if any, is ready right now. Returns null when the
 *  operator hasn't loaded a model in either backend. Prefers the native
 *  backend over WebLLM because it's both faster (llama.cpp with Metal
 *  on M-series Macs ~2-4× WebGPU on the same 7B class) and produces
 *  syntactically-guaranteed JSON via grammar constraint. */
export function getBestLlmBackend(): LlmBackend | null {
  if (isNativeLlmReady()) return 'native';
  if (currentStatus === 'ready') return 'webllm';
  return null;
}

/** Plan via whichever backend `getBestLlmBackend()` returns. Throws if
 *  neither is ready — caller is expected to gate on `getBestLlmBackend()`
 *  returning non-null. */
export async function planFromBestLlm(prompt: string, scene: Scene): Promise<AgentPlan> {
  const backend = getBestLlmBackend();
  if (backend === 'native') return planFromNativeLlm(prompt, scene);
  if (backend === 'webllm') return planFromLocalLlm(prompt, scene);
  throw new Error('No LLM backend is ready.');
}
