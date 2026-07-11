// Top-level entry point for the agent. Two-tier path:
//
//   1. Try the deterministic rules engine in `rules.ts`. If a clause
//      matches, we use that — fast, free, no model warm-up required.
//   2. If the rules engine returns null AND the operator has opted into
//      the local model AND it's loaded, fall through to the LLM. The
//      model produces a JSON plan that we shape-validate and return.
//   3. If neither path produces a plan, return a friendly outcome with
//      example phrasings the engineer can mimic.
//
// The agent is FULLY OFFLINE in both modes:
//   - Rules engine: pure JS, no I/O.
//   - LLM: runs in the WebGPU sandbox of the renderer process via WebLLM.
//     Once the model weights are cached in IndexedDB, no network calls.
//
// This file deliberately never imports the WebLLM runtime directly — it
// imports the thin wrapper in `./llm.ts` which handles dynamic imports
// for code-splitting. That way the main bundle stays small for users
// who haven't enabled the local model.

import type { Scene, SceneLibrary, CueList } from '../../types/scene';
import type { AgentPlan } from './types';
import { planFromRules } from './rules';
import { getBestLlmBackend, planFromBestLlm } from './llm';

export interface PlanRequest {
  prompt: string;
  scene: Scene;
  /** Currently passed through but unused — reserved for future
   *  library-aware rules. */
  library?: SceneLibrary;
  /** Used by cue-by-number matchers to resolve operator-typed cue numbers
   *  ("1.5") to the cue's stable internal id. */
  cueList?: CueList;
}

export type PlanOutcome =
  | { ok: true; plan: AgentPlan }
  | { ok: false; error: string; hint?: string };

/** Sample prompts the rules engine guarantees to handle. We rotate three
 *  at random per failed attempt so the engineer sees variety and learns
 *  the vocabulary without leaving the chat. */
const EXAMPLE_PROMPTS: ReadonlyArray<string> = [
  'color drums red',
  'mute channels 1-8',
  'fader on bass to -6 dB',
  'compress the kick at 4:1',
  'pan ch 5 left 30',
  'HPF on kick at 80 Hz',
  'route ch 1-8 to DCA 1',
  'send drums to bus 5 at -10 dB',
  'set FX 1 to hall',
  'rename slot 4 "Verse"',
  'recall scene 3',
  'make ch 1-3 vocal channels',
  'channels 4-7 should be kick, snare, hat, tom',
];

export async function planAgentRequest(req: PlanRequest): Promise<PlanOutcome> {
  const prompt = req.prompt.trim();
  if (!prompt) {
    return { ok: false, error: 'Tell the agent what to do.' };
  }

  // 1. Rules-first. Cheap, deterministic, always available.
  const rulesPlan = planFromRules(prompt, req.scene, req.cueList);
  if (rulesPlan) return { ok: true, plan: rulesPlan };

  // 2. LLM fallback — only if the operator has loaded a model in either
  //    backend (WebLLM in-browser or the Tauri-side native llama.cpp
  //    backend introduced in v1.60). We never auto-load: that decision
  //    lives in the Setup tab + the chat panel's "load model"
  //    affordance, where it can show progress. When both backends are
  //    loaded, getBestLlmBackend() prefers native — see llm.ts for the
  //    why (faster + grammar-constrained JSON).
  if (getBestLlmBackend() !== null) {
    try {
      const llmPlan = await planFromBestLlm(prompt, req.scene);
      return { ok: true, plan: llmPlan };
    } catch (e) {
      // LLM failed — fall through to the helpful-error path. The error
      // text from the LLM provider is informative ("returned non-JSON",
      // "no actionable ops") so we surface it as the hint rather than
      // hiding it.
      const msg = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        error: "I couldn't translate that — neither the rules engine nor the local model produced a plan.",
        hint: msg,
      };
    }
  }

  // 3. No LLM available. Return helpful examples.
  const samples = pickThreeExamples();
  return {
    ok: false,
    error:
      "I couldn't translate that with the built-in rules. Try a more concrete phrasing — " +
      "or load the local model from Setup → Local Agent for natural-language understanding.",
    hint: samples.join('\n'),
  };
}

function pickThreeExamples(): string[] {
  const out: string[] = [];
  const pool = [...EXAMPLE_PROMPTS];
  for (let i = 0; i < 3 && pool.length > 0; i++) {
    const idx = Math.floor(Math.random() * pool.length);
    out.push('• ' + pool[idx]);
    pool.splice(idx, 1);
  }
  return out;
}
