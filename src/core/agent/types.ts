// Shared types for the smart agent layer.
//
// The agent translates a natural-language prompt (or a pattern-matched local
// rule) into a *plan*: an ordered list of typed mutations + a human-readable
// preview. The plan is shown to the user *before* anything is applied, so the
// shape here is deliberately verbose — every step carries a `summary` string
// (and optional `before`/`after` strings) so the preview UI doesn't have to
// re-derive what's about to change. The actual mutation lives in `apply.ts`.

import type { ColorCode } from '../../types/scene';

// ---------------------------------------------------------------------------
// Operation discriminated union
// ---------------------------------------------------------------------------
//
// One AgentOp == one atomic mutation. Keep these granular: a sentence like
// "color all drums red and put them on mute group 3" expands into many ops,
// not one compound op. That keeps the preview readable, the apply path
// uniform, and the tool schema we hand the LLM small.

export type AgentOp =
  // ---------- Channels (input ch 1..32) ------------------------------------
  | { op: 'channel.setName';      idx: number; value: string }
  | { op: 'channel.setColor';     idx: number; value: ColorCode }
  | { op: 'channel.setIcon';      idx: number; value: number /* 1..74 */ }
  | { op: 'channel.setSource';    idx: number; value: number /* 0..63 */ }
  | { op: 'channel.setMute';      idx: number; value: boolean }
  | { op: 'channel.setFader';     idx: number; value: number /* 0..1 fader scaled */ }
  | { op: 'channel.setMuteGroup'; idx: number; group: number /* 1..6 */; value: boolean }
  | { op: 'channel.setDca';       idx: number; dca: number /* 1..8 */; value: boolean }
  | { op: 'channel.setSendOn';    idx: number; bus: number /* 1..16 */; value: boolean }
  | { op: 'channel.setSendLevel'; idx: number; bus: number /* 1..16 */; value: number /* 0..1 */ }
  | { op: 'channel.setPan';       idx: number; value: number /* -100..+100, L..R */ }
  | { op: 'channel.setPolarity';  idx: number; value: boolean /* true = inverted (Ø) */ }

  // ---------- Aux inputs (1..8) ---------------------------------------------
  | { op: 'aux.setName';          idx: number; value: string }
  | { op: 'aux.setColor';         idx: number; value: ColorCode }
  | { op: 'aux.setMute';          idx: number; value: boolean }
  | { op: 'aux.setFader';         idx: number; value: number }
  | { op: 'aux.setMuteGroup';     idx: number; group: number; value: boolean }
  | { op: 'aux.setDca';           idx: number; dca: number; value: boolean }
  | { op: 'aux.setSendOn';        idx: number; bus: number; value: boolean }
  | { op: 'aux.setSendLevel';     idx: number; bus: number; value: number }
  | { op: 'aux.setPan';           idx: number; value: number /* -100..+100 */ }

  // ---------- FX returns (1..8) ---------------------------------------------
  | { op: 'fxrtn.setName';        idx: number; value: string }
  | { op: 'fxrtn.setColor';       idx: number; value: ColorCode }
  | { op: 'fxrtn.setMute';        idx: number; value: boolean }
  | { op: 'fxrtn.setFader';       idx: number; value: number }
  | { op: 'fxrtn.setMuteGroup';   idx: number; group: number; value: boolean }
  | { op: 'fxrtn.setDca';         idx: number; dca: number; value: boolean }
  | { op: 'fxrtn.setSendOn';      idx: number; bus: number; value: boolean }
  | { op: 'fxrtn.setSendLevel';   idx: number; bus: number; value: number }

  // ---------- Buses (1..16) -------------------------------------------------
  | { op: 'bus.setName';          idx: number; value: string }
  | { op: 'bus.setColor';         idx: number; value: ColorCode }
  | { op: 'bus.setMute';          idx: number; value: boolean }
  | { op: 'bus.setFader';         idx: number; value: number }
  | { op: 'bus.setMuteGroup';     idx: number; group: number; value: boolean }
  | { op: 'bus.setDca';           idx: number; dca: number; value: boolean }
  | { op: 'bus.setSendOn';        idx: number; matrix: number /* 1..6 */; value: boolean; level?: number }
  | { op: 'bus.setSendLevel';     idx: number; matrix: number; value: number }
  | { op: 'bus.setPan';           idx: number; value: number /* -100..+100 */ }

  // ---------- DCAs (1..8) ---------------------------------------------------
  | { op: 'dca.setName';          idx: number; value: string }
  | { op: 'dca.setFader';         idx: number; value: number }
  | { op: 'dca.setMute';          idx: number; value: boolean }

  // ---------- Outputs / patching --------------------------------------------
  | { op: 'output.setMain';       idx: number /* 1..16 */; src: number }
  | { op: 'output.setAux';        idx: number /* 1..8 */;  src: number }
  | { op: 'output.setP16';        idx: number /* 1..16 */; src: number }

  // ---------- FX rack (1..8) ------------------------------------------------
  | { op: 'fx.setSlotType';       idx: number; value: string /* FxType */ }
  | { op: 'fx.setSlotSource';     idx: number; value: string }

  // ---------- Mute groups + automix master ----------------------------------
  | { op: 'mutegroup.set';        group: number /* 1..6 */; value: boolean }
  | { op: 'automix.setEnable';    value: boolean }

  // ---------- Channel processing (EQ / dyn / gate / preamp) -----------------
  // The full per-band EQ surface is large; we expose the most-asked-for
  // controls and let the LLM compose multi-step plans for the rest.
  | { op: 'channel.setEqOn';      idx: number; value: boolean }
  | { op: 'channel.setEqBand';
      idx: number;
      band: number /* 1..4: low / lo-mid / hi-mid / high */;
      type?: 'LCut' | 'LShv' | 'PEQ' | 'VEQ' | 'HShv' | 'HCut';
      f?: number /* Hz, 20..20000 */;
      g?: number /* dB, -15..+15 */;
      q?: number /* 0.3..10 */;
    }
  | { op: 'channel.setDynOn';     idx: number; value: boolean }
  | { op: 'channel.setDyn';
      idx: number;
      mode?: 'COMP' | 'EXP';
      thr?: number /* dB */;
      ratio?: '1.1' | '1.3' | '1.5' | '2.0' | '2.5' | '3.0' | '4.0' | '5.0' | '7.0' | '10' | '20' | '100';
      attack?: number /* ms */;
      release?: number /* ms */;
      mgain?: number /* dB, 0..24 */;
      knee?: number /* 0..5 */;
    }
  | { op: 'channel.setGateOn';    idx: number; value: boolean }
  | { op: 'channel.setGate';
      idx: number;
      mode?: 'EXP2' | 'EXP3' | 'EXP4' | 'GATE' | 'DUCK';
      thr?: number /* dB */;
      range?: number /* dB, 3..60 */;
      attack?: number /* ms */;
      hold?: number /* ms */;
      release?: number /* ms */;
    }
  | { op: 'channel.setHpf';       idx: number; on: boolean; freq?: number /* Hz */ }
  | { op: 'channel.setPhantom';   idx: number; value: boolean }
  | { op: 'channel.setPreampTrim'; idx: number; value: number /* dB, -18..18 */ }

  // ---------- Bus processing (EQ / dyn) -------------------------------------
  | { op: 'bus.setEqOn';          idx: number; value: boolean }
  | { op: 'bus.setEqBand';
      idx: number;
      band: number;
      type?: 'LCut' | 'LShv' | 'PEQ' | 'VEQ' | 'HShv' | 'HCut';
      f?: number; g?: number; q?: number;
    }

  // ---------- Main / Matrix faders + mutes ----------------------------------
  | { op: 'main.setStFader';      value: number }
  | { op: 'main.setStMute';       value: boolean }
  | { op: 'main.setMFader';       value: number }
  | { op: 'main.setMMute';        value: boolean }
  | { op: 'matrix.setFader';      idx: number /* 1..6 */; value: number }
  | { op: 'matrix.setMute';       idx: number; value: boolean }
  | { op: 'matrix.setName';       idx: number; value: string }

  // ---------- Library / scene management (store-level) ----------------------
  // These ops mutate the scene library or cue list, NOT the current scene.
  // They're dispatched by `applyAgentPlan` to the corresponding store action
  // rather than running through `applyAgentSteps`. Library mutations clear
  // undo history (matches existing recallSlot / saveCurrentToSlot behavior).
  | { op: 'library.saveToSlot';   slot: number /* 0..99 */; name?: string; note?: string }
  | { op: 'library.recallSlot';   slot: number }
  | { op: 'library.duplicateSlot'; from: number; to: number }
  | { op: 'library.deleteSlot';   slot: number }
  | { op: 'library.renameSlot';   slot: number; name: string; note?: string }

  // ---------- Cue list (store-level, no history push) -----------------------
  | { op: 'cue.add';              number?: string; name?: string; sceneSlot?: number; notes?: string }
  | { op: 'cue.duplicate';        cueId: string }
  | { op: 'cue.update';           cueId: string; name?: string; number?: string; sceneSlot?: number; notes?: string; skip?: boolean }
  | { op: 'cue.delete';           cueId: string }
  | { op: 'cue.fire';             index: number /* 0-based */ };

/** Discriminator helper — true for ops that mutate the in-progress Scene. */
export function isSceneOp(op: AgentOp): boolean {
  return !op.op.startsWith('library.') && !op.op.startsWith('cue.');
}

/** A single planned operation with a human-readable preview. */
export interface AgentStep {
  op: AgentOp;
  /** "Channel 4: rename 'Vox 4' → 'Lead Vox'" — used in the preview UI. */
  summary: string;
}

/** Result of plan() — what the agent intends to do, before it runs. */
export interface AgentPlan {
  /** Free-text explanation from the planner — for LLM plans this is the
   *  model's own note; for rules plans it's a static description. */
  note: string;
  steps: AgentStep[];
  /** Where the plan came from. `'rules'` is the deterministic local
   *  pattern engine. `'llm-local'` is the WebLLM-driven local model
   *  (WebGPU, in-browser, also offline). `'llm-native'` is the
   *  llama.cpp-backed native backend that ships in the Tauri shell
   *  (v1.60+) — faster on a 7B+ model and GBNF-grammar-constrained so
   *  the JSON is syntactically guaranteed. Both LLM sources are
   *  offline and produce the same AgentOp shapes; the distinction is
   *  surfaced to the user only in the chat-message sub-line. */
  source: 'rules' | 'llm-local' | 'llm-native';
  /** For LLM plans: which model produced it, surfaced in the chat sub-line. */
  modelUsed?: string;
}

/** Result of applying a plan. */
export interface AgentApplyResult {
  applied: number;
  errors: Array<{ stepIndex: number; message: string }>;
}
