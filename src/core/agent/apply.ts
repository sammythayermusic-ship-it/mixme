// Pure mutator that takes a Scene + an ordered list of AgentSteps and returns
// a *new* Scene with every step applied. Designed to be called from a single
// store action so the entire batch lands as one undo step. Mirrors the
// in-place mutation patterns already used by `withChannel`, `withBus`, etc.,
// but without the per-mutation history push.
//
// Each step is validated at apply time — out-of-range indices, malformed
// values, etc., produce per-step errors that are returned alongside the
// successful mutations rather than throwing. The UI renders these so the user
// can see "applied 14 of 16 steps; channel 33 doesn't exist".

import type { Scene, ColorCode, FxType, EqBand } from '../../types/scene';
import type { AgentOp, AgentStep, AgentApplyResult } from './types';
import { isSceneOp } from './types';

/** Deep clone via JSON — same trick the `withChannel` helpers use. The scene
 *  is fully-typed JSON so this is safe; perf is fine for plans up to ~hundreds
 *  of steps because the clone happens once at the top of apply, not per step. */
function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function setBit(field: string, bit: number, on: boolean, len: number): string {
  const padded = field.padEnd(len, '0').slice(0, len);
  const arr = padded.split('');
  if (bit < 0 || bit >= len) return padded;
  arr[bit] = on ? '1' : '0';
  return arr.join('');
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Pan range on the M32R scene model is -100..+100 (L..R). */
function clampPan(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-100, Math.min(100, Math.round(n)));
}

const VALID_COLORS: ReadonlySet<ColorCode> = new Set<ColorCode>([
  'OFF', 'RD', 'GN', 'YE', 'BL', 'MG', 'CY', 'WH',
  'OFFi', 'RDi', 'GNi', 'YEi', 'BLi', 'MGi', 'CYi', 'WHi',
]);

const VALID_FX_TYPES: ReadonlySet<FxType> = new Set<FxType>([
  'OFF', 'HALL', 'AMBI', 'RPLT', 'ROOM', 'CHAM', 'PLAT', 'VREV', 'VRM', 'GATE',
  'RVRS', 'DLY', 'SDLY', '3TAP', '4TAP', 'CRS', 'FLNG', 'PHAS', 'DIMC', 'FILT',
  'ROTA', 'TREM', 'SUB', 'D/RV', 'CR/R', 'FL/R', 'D/CR', 'D/FL', 'MODD',
  'GEQ2', 'GEQ', 'TEQ2', 'TEQ', 'DES2', 'DES', 'P1A', 'P1A2', 'PQ5', 'PQ5S',
  'WAVD', 'LIM', 'CMB2', 'CMB', 'FAC', 'FAC1M', 'FAC2', 'LEC', 'ULC',
  'ENH2', 'ENH', 'EXC2', 'EXC', 'IMG', 'EDI', 'SON', 'AMP2', 'AMP',
  'DRV2', 'DRV', 'PIT2', 'PIT', 'GEQ2S', 'GEQS', 'XTEC', 'XTC2', 'XQ4', 'XQ4S',
]);

/**
 * Apply a single op to an already-cloned scene in-place. Throws on validation
 * failure — `applyAgentSteps` catches and records the error per step.
 */
function applyOp(scene: Scene, op: AgentOp): void {
  switch (op.op) {
    // ---------- Channels (1..32) -----------------------------------------
    case 'channel.setName': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      // M32R scribble strip is 12 chars max — silently truncate rather than
      // refuse, matching the console's own clamp behavior.
      ch.config.name = String(op.value).slice(0, 12);
      return;
    }
    case 'channel.setColor': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (!VALID_COLORS.has(op.value)) throw new Error(`invalid color ${op.value}`);
      ch.config.color = op.value;
      return;
    }
    case 'channel.setIcon': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.config.icon = Math.max(1, Math.min(74, Math.round(op.value)));
      return;
    }
    case 'channel.setSource': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.config.source = Math.max(0, Math.min(63, Math.round(op.value)));
      return;
    }
    case 'channel.setMute': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      // mix.on is the *unmuted* flag in the M32R model — invert.
      ch.mix.on = !op.value;
      return;
    }
    case 'channel.setFader': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.mix.fader = clamp01(op.value);
      return;
    }
    case 'channel.setMuteGroup': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.group < 1 || op.group > 6) throw new Error(`mute group ${op.group} out of 1..6`);
      ch.grp.mute = setBit(ch.grp.mute, op.group - 1, op.value, 6);
      return;
    }
    case 'channel.setDca': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.dca < 1 || op.dca > 8) throw new Error(`dca ${op.dca} out of 1..8`);
      ch.grp.dca = setBit(ch.grp.dca, op.dca - 1, op.value, 8);
      return;
    }
    case 'channel.setSendOn': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.bus < 1 || op.bus > 16) throw new Error(`bus ${op.bus} out of 1..16`);
      const send = ch.mix.sends[op.bus];
      if (send) send.on = op.value;
      return;
    }
    case 'channel.setSendLevel': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.bus < 1 || op.bus > 16) throw new Error(`bus ${op.bus} out of 1..16`);
      const send = ch.mix.sends[op.bus];
      if (send) send.level = clamp01(op.value);
      return;
    }
    case 'channel.setPan': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.mix.pan = clampPan(op.value);
      return;
    }
    case 'channel.setPolarity': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      // The M32R model's `preamp.invert` is the polarity (Ø) flip on the
      // input head. Same physical button as "phase" on most consoles.
      ch.preamp.invert = op.value;
      return;
    }

    // ---------- Aux (1..8) ------------------------------------------------
    case 'aux.setName': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      a.config.name = String(op.value).slice(0, 12);
      return;
    }
    case 'aux.setColor': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      if (!VALID_COLORS.has(op.value)) throw new Error(`invalid color ${op.value}`);
      a.config.color = op.value;
      return;
    }
    case 'aux.setMute': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      a.mix.on = !op.value;
      return;
    }
    case 'aux.setFader': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      a.mix.fader = clamp01(op.value);
      return;
    }
    case 'aux.setMuteGroup': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      if (op.group < 1 || op.group > 6) throw new Error(`mute group ${op.group} out of 1..6`);
      a.grp.mute = setBit(a.grp.mute, op.group - 1, op.value, 6);
      return;
    }
    case 'aux.setDca': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      if (op.dca < 1 || op.dca > 8) throw new Error(`dca ${op.dca} out of 1..8`);
      a.grp.dca = setBit(a.grp.dca, op.dca - 1, op.value, 8);
      return;
    }
    case 'aux.setSendOn': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      const send = a.mix.sends[op.bus];
      if (send) send.on = op.value;
      return;
    }
    case 'aux.setSendLevel': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      const send = a.mix.sends[op.bus];
      if (send) send.level = clamp01(op.value);
      return;
    }
    case 'aux.setPan': {
      const a = scene.auxIns[op.idx - 1];
      if (!a) throw new Error(`aux ${op.idx} not found`);
      a.mix.pan = clampPan(op.value);
      return;
    }

    // ---------- FX returns (1..8) ----------------------------------------
    case 'fxrtn.setName': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      f.config.name = String(op.value).slice(0, 12);
      return;
    }
    case 'fxrtn.setColor': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      if (!VALID_COLORS.has(op.value)) throw new Error(`invalid color ${op.value}`);
      f.config.color = op.value;
      return;
    }
    case 'fxrtn.setMute': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      f.mix.on = !op.value;
      return;
    }
    case 'fxrtn.setFader': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      f.mix.fader = clamp01(op.value);
      return;
    }
    case 'fxrtn.setMuteGroup': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      if (op.group < 1 || op.group > 6) throw new Error(`mute group ${op.group} out of 1..6`);
      f.grp.mute = setBit(f.grp.mute, op.group - 1, op.value, 6);
      return;
    }
    case 'fxrtn.setDca': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      if (op.dca < 1 || op.dca > 8) throw new Error(`dca ${op.dca} out of 1..8`);
      f.grp.dca = setBit(f.grp.dca, op.dca - 1, op.value, 8);
      return;
    }
    case 'fxrtn.setSendOn': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      const send = f.mix.sends[op.bus];
      if (send) send.on = op.value;
      return;
    }
    case 'fxrtn.setSendLevel': {
      const f = scene.fxReturns[op.idx - 1];
      if (!f) throw new Error(`fx return ${op.idx} not found`);
      const send = f.mix.sends[op.bus];
      if (send) send.level = clamp01(op.value);
      return;
    }

    // ---------- Buses (1..16) ---------------------------------------------
    case 'bus.setName': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      b.config.name = String(op.value).slice(0, 12);
      return;
    }
    case 'bus.setColor': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (!VALID_COLORS.has(op.value)) throw new Error(`invalid color ${op.value}`);
      b.config.color = op.value;
      return;
    }
    case 'bus.setMute': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      b.mix.on = !op.value;
      return;
    }
    case 'bus.setFader': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      b.mix.fader = clamp01(op.value);
      return;
    }
    case 'bus.setMuteGroup': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (op.group < 1 || op.group > 6) throw new Error(`mute group ${op.group} out of 1..6`);
      b.grp.mute = setBit(b.grp.mute, op.group - 1, op.value, 6);
      return;
    }
    case 'bus.setDca': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (op.dca < 1 || op.dca > 8) throw new Error(`dca ${op.dca} out of 1..8`);
      b.grp.dca = setBit(b.grp.dca, op.dca - 1, op.value, 8);
      return;
    }
    case 'bus.setSendOn': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (op.matrix < 1 || op.matrix > 6) throw new Error(`matrix ${op.matrix} out of 1..6`);
      const send = b.mix.sends[op.matrix];
      if (send) {
        send.on = op.value;
        if (typeof op.level === 'number') send.level = clamp01(op.level);
      }
      return;
    }
    case 'bus.setSendLevel': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (op.matrix < 1 || op.matrix > 6) throw new Error(`matrix ${op.matrix} out of 1..6`);
      const send = b.mix.sends[op.matrix];
      if (send) send.level = clamp01(op.value);
      return;
    }
    case 'bus.setPan': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      b.mix.pan = clampPan(op.value);
      return;
    }

    // ---------- DCAs (1..8) -----------------------------------------------
    case 'dca.setName': {
      const d = scene.dcas[op.idx - 1];
      if (!d) throw new Error(`dca ${op.idx} not found`);
      d.config.name = String(op.value).slice(0, 12);
      return;
    }
    case 'dca.setFader': {
      const d = scene.dcas[op.idx - 1];
      if (!d) throw new Error(`dca ${op.idx} not found`);
      d.fader = clamp01(op.value);
      return;
    }
    case 'dca.setMute': {
      const d = scene.dcas[op.idx - 1];
      if (!d) throw new Error(`dca ${op.idx} not found`);
      // DCA `on` follows the channel-strip convention: on = unmuted.
      d.on = !op.value;
      return;
    }

    // ---------- Outputs ---------------------------------------------------
    // Output `src` is a patch-list selector (locals, AES50 A/B, card, buses,
    // …), which on the X/M family runs well past 127 — so clamp to 0..255 to
    // match the grammar, the validator, and the system prompt. (Clamping to
    // 127 here silently mis-patched any legitimate higher source.)
    case 'output.setMain': {
      const o = scene.outputs.mains[op.idx - 1];
      if (!o) throw new Error(`main out ${op.idx} not found`);
      o.src = Math.max(0, Math.min(255, Math.round(op.src)));
      return;
    }
    case 'output.setAux': {
      const o = scene.outputs.aux[op.idx - 1];
      if (!o) throw new Error(`aux out ${op.idx} not found`);
      o.src = Math.max(0, Math.min(255, Math.round(op.src)));
      return;
    }
    case 'output.setP16': {
      const o = scene.outputs.p16[op.idx - 1];
      if (!o) throw new Error(`p16 out ${op.idx} not found`);
      o.src = Math.max(0, Math.min(255, Math.round(op.src)));
      return;
    }

    // ---------- FX rack ---------------------------------------------------
    case 'fx.setSlotType': {
      const slot = scene.fxRacks[op.idx - 1];
      if (!slot) throw new Error(`fx slot ${op.idx} not found`);
      if (!VALID_FX_TYPES.has(op.value as FxType)) {
        throw new Error(`invalid fx type ${op.value}`);
      }
      slot.type = op.value as FxType;
      return;
    }
    case 'fx.setSlotSource': {
      const slot = scene.fxRacks[op.idx - 1];
      if (!slot) throw new Error(`fx slot ${op.idx} not found`);
      slot.source = String(op.value);
      return;
    }

    // ---------- Mute groups + automix master ------------------------------
    case 'mutegroup.set': {
      if (op.group < 1 || op.group > 6) throw new Error(`mute group ${op.group} out of 1..6`);
      scene.config.mute[op.group - 1] = op.value;
      return;
    }
    case 'automix.setEnable': {
      scene.config.amixenable = op.value;
      return;
    }

    // ---------- Channel processing -----------------------------------------
    case 'channel.setEqOn': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.eq.on = op.value;
      return;
    }
    case 'channel.setEqBand': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.band < 1 || op.band > 4) throw new Error(`band ${op.band} out of 1..4`);
      const b: EqBand = ch.eq.bands[op.band - 1];
      if (op.type) b.type = op.type;
      if (typeof op.f === 'number') b.f = Math.max(20, Math.min(20000, op.f));
      if (typeof op.g === 'number') b.g = Math.max(-15, Math.min(15, op.g));
      if (typeof op.q === 'number') b.q = Math.max(0.3, Math.min(10, op.q));
      return;
    }
    case 'channel.setDynOn': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.dyn.on = op.value;
      return;
    }
    case 'channel.setDyn': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.mode) ch.dyn.mode = op.mode;
      if (typeof op.thr === 'number') ch.dyn.thr = Math.max(-60, Math.min(0, op.thr));
      if (op.ratio) ch.dyn.ratio = op.ratio;
      if (typeof op.attack === 'number') ch.dyn.attack = Math.max(0, Math.min(120, op.attack));
      if (typeof op.release === 'number') ch.dyn.release = Math.max(5, Math.min(4000, op.release));
      if (typeof op.mgain === 'number') ch.dyn.mgain = Math.max(0, Math.min(24, op.mgain));
      if (typeof op.knee === 'number') ch.dyn.knee = Math.max(0, Math.min(5, op.knee));
      return;
    }
    case 'channel.setGateOn': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.gate.on = op.value;
      return;
    }
    case 'channel.setGate': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      if (op.mode) ch.gate.mode = op.mode;
      if (typeof op.thr === 'number') ch.gate.thr = Math.max(-80, Math.min(0, op.thr));
      if (typeof op.range === 'number') ch.gate.range = Math.max(3, Math.min(60, op.range));
      if (typeof op.attack === 'number') ch.gate.attack = Math.max(0, Math.min(120, op.attack));
      if (typeof op.hold === 'number') ch.gate.hold = Math.max(0.02, Math.min(2000, op.hold));
      if (typeof op.release === 'number') ch.gate.release = Math.max(5, Math.min(4000, op.release));
      return;
    }
    case 'channel.setHpf': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.preamp.hpon = op.on;
      if (typeof op.freq === 'number') {
        ch.preamp.hpf = Math.max(20, Math.min(400, op.freq));
      }
      return;
    }
    case 'channel.setPhantom': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      // Phantom rides on the head amp keyed by the channel's source. If the
      // source is OFF (0) there's no head amp to flip — silently no-op.
      const haIndex = ch.config.source - 1;
      if (haIndex >= 0 && haIndex < scene.headamps.length) {
        scene.headamps[haIndex].phantom = op.value;
      }
      return;
    }
    case 'channel.setPreampTrim': {
      const ch = scene.channels[op.idx - 1];
      if (!ch) throw new Error(`channel ${op.idx} not found`);
      ch.preamp.trim = Math.max(-18, Math.min(18, op.value));
      return;
    }

    // ---------- Bus processing ---------------------------------------------
    case 'bus.setEqOn': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      b.eq.on = op.value;
      return;
    }
    case 'bus.setEqBand': {
      const b = scene.buses[op.idx - 1];
      if (!b) throw new Error(`bus ${op.idx} not found`);
      if (op.band < 1 || op.band > 4) throw new Error(`band ${op.band} out of 1..4`);
      const band: EqBand = b.eq.bands[op.band - 1];
      if (op.type) band.type = op.type;
      if (typeof op.f === 'number') band.f = Math.max(20, Math.min(20000, op.f));
      if (typeof op.g === 'number') band.g = Math.max(-15, Math.min(15, op.g));
      if (typeof op.q === 'number') band.q = Math.max(0.3, Math.min(10, op.q));
      return;
    }

    // ---------- Main / Matrix ---------------------------------------------
    case 'main.setStFader':
      scene.main.st.mix.fader = clamp01(op.value);
      return;
    case 'main.setStMute':
      scene.main.st.mix.on = !op.value;
      return;
    case 'main.setMFader':
      scene.main.m.mix.fader = clamp01(op.value);
      return;
    case 'main.setMMute':
      scene.main.m.mix.on = !op.value;
      return;
    case 'matrix.setFader': {
      const m = scene.matrices[op.idx - 1];
      if (!m) throw new Error(`matrix ${op.idx} not found`);
      m.mix.fader = clamp01(op.value);
      return;
    }
    case 'matrix.setMute': {
      const m = scene.matrices[op.idx - 1];
      if (!m) throw new Error(`matrix ${op.idx} not found`);
      m.mix.on = !op.value;
      return;
    }
    case 'matrix.setName': {
      const m = scene.matrices[op.idx - 1];
      if (!m) throw new Error(`matrix ${op.idx} not found`);
      m.config.name = String(op.value).slice(0, 12);
      return;
    }

    // ---------- Store-level ops -------------------------------------------
    // These don't mutate the scene; they're dispatched by the store's
    // applyAgentPlan instead. Throwing here would be incorrect — the caller
    // (applyAgentSteps below) skips them. We branch defensively just so the
    // exhaustive switch is satisfied.
    case 'library.saveToSlot':
    case 'library.recallSlot':
    case 'library.duplicateSlot':
    case 'library.deleteSlot':
    case 'library.renameSlot':
    case 'cue.add':
    case 'cue.duplicate':
    case 'cue.update':
    case 'cue.delete':
    case 'cue.fire':
      // Should never reach this branch — applyAgentSteps filters store ops
      // out. Treat reaching here as a programming error.
      throw new Error(`store-level op "${op.op}" cannot be applied as a scene mutation`);

    default: {
      // exhaustive: TypeScript will enforce this when AgentOp grows
      const exhaustive: never = op;
      throw new Error(`unknown op: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/**
 * Apply every *scene-mutating* step in `steps` to a deep clone of `scene`.
 * Library/cue ops are silently ignored here — they're routed to the store
 * action layer by the caller (see `applyAgentPlan` in `core/store.ts`).
 *
 * Returns the new scene plus a per-step error report (indexed by the
 * original `steps` position). Steps that fail validation are skipped;
 * subsequent steps still run. Pure — safe for tests, no store dependency.
 */
export function applyAgentSteps(
  scene: Scene,
  steps: AgentStep[]
): { scene: Scene; result: AgentApplyResult } {
  const next = deepClone(scene);
  const errors: AgentApplyResult['errors'] = [];
  let applied = 0;
  steps.forEach((step, i) => {
    if (!isSceneOp(step.op)) return; // store ops handled elsewhere
    try {
      applyOp(next, step.op);
      applied += 1;
    } catch (err) {
      errors.push({
        stepIndex: i,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
  return { scene: next, result: { applied, errors } };
}
