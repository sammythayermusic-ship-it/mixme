// Recall filter — applies channel/global "safes" at scene-recall time.
//
// When a new scene is recalled into the live edit buffer, any block that
// is marked safe in the RecallFilter is preserved from the *current* edit
// buffer rather than overwritten with the recalled scene's value. This is
// the digital-mixer analog of the M32R's hardware "safes" — the operator's
// last-known state for that block stays put.
//
// Design notes:
//
//  - We deep-copy the recalled scene first, then surgically overwrite the
//    safed slices from the current scene. The library slot is never
//    aliased by reference.
//
//  - Per-element safes operate on whole sub-blocks (eq, dyn, gate, etc.).
//    The `whole` flag is the master switch — if set, the entire element
//    block is replaced from the current scene.
//
//  - Global safes apply across all elements at once (DCA assignments,
//    routing, etc.). They run AFTER per-element merges so that, e.g., a
//    user with both "channel 5 whole-safe" and "DCA assignments safe" gets
//    both intents honored — channel 5 keeps everything, AND every other
//    channel's DCA membership stays put.
//
//  - The filter is conservative: when in doubt, recall the incoming value.
//    We only safe what the user explicitly marked safe.

import type {
  Channel,
  AuxIn,
  FxReturn,
  Bus,
  Matrix,
  MainStereo,
  MainMono,
  DCA,
  FxRack,
  RecallFilter,
  SafeFlags,
  Scene,
} from '../types/scene';
import { safeKey } from '../types/scene';
import { cloneScene } from './defaultScene';

// ---------------------------------------------------------------------------
// Block-level merges. Each helper takes (incoming, current, flags) and
// returns a NEW object with the safed fields replaced from `current`.
// `incoming` is the recalled scene's value; `current` is the live edit
// buffer's value. Flags determine which subblocks to keep from current.
// ---------------------------------------------------------------------------

function mergeChannel(
  incoming: Channel,
  current: Channel | undefined,
  flags: SafeFlags
): Channel {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: Channel = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.preamp) out.preamp = cloneDeep(current.preamp);
  if (flags.gate) out.gate = cloneDeep(current.gate);
  if (flags.dyn) out.dyn = cloneDeep(current.dyn);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    // The "mix" subblock minus the fields already covered by other flags.
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
    out.automix = cloneDeep(current.automix);
  }
  return out;
}

function mergeAuxIn(
  incoming: AuxIn,
  current: AuxIn | undefined,
  flags: SafeFlags
): AuxIn {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: AuxIn = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.preamp) out.preamp = cloneDeep(current.preamp);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
  }
  return out;
}

function mergeFxReturn(
  incoming: FxReturn,
  current: FxReturn | undefined,
  flags: SafeFlags
): FxReturn {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: FxReturn = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
  }
  return out;
}

function mergeBus(
  incoming: Bus,
  current: Bus | undefined,
  flags: SafeFlags
): Bus {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: Bus = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.dyn) out.dyn = cloneDeep(current.dyn);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
  }
  return out;
}

function mergeMatrix(
  incoming: Matrix,
  current: Matrix | undefined,
  flags: SafeFlags
): Matrix {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: Matrix = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.dyn) out.dyn = cloneDeep(current.dyn);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
  }
  return out;
}

function mergeMainStereo(
  incoming: MainStereo,
  current: MainStereo | undefined,
  flags: SafeFlags
): MainStereo {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: MainStereo = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.dyn) out.dyn = cloneDeep(current.dyn);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  if (flags.mix) {
    out.mix = {
      ...out.mix,
      pan: current.mix.pan,
      mono: current.mix.mono,
      mlevel: current.mix.mlevel,
    };
  }
  return out;
}

function mergeMainMono(
  incoming: MainMono,
  current: MainMono | undefined,
  flags: SafeFlags
): MainMono {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: MainMono = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.eq) out.eq = cloneDeep(current.eq);
  if (flags.dyn) out.dyn = cloneDeep(current.dyn);
  if (flags.insert) out.insert = cloneDeep(current.insert);
  if (flags.sends) out.mix = { ...out.mix, sends: cloneDeep(current.mix.sends) };
  if (flags.fader) out.mix = { ...out.mix, fader: current.mix.fader };
  if (flags.mute) out.mix = { ...out.mix, on: current.mix.on };
  return out;
}

function mergeDca(
  incoming: DCA,
  current: DCA | undefined,
  flags: SafeFlags
): DCA {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  const out: DCA = { ...incoming };
  if (flags.config) out.config = cloneDeep(current.config);
  if (flags.fader) out.fader = current.fader;
  if (flags.mute) out.on = current.on;
  return out;
}

function mergeFxRack(
  incoming: FxRack,
  current: FxRack | undefined,
  flags: SafeFlags
): FxRack {
  if (!current) return incoming;
  if (flags.whole) return cloneDeep(current);
  // FX racks have no fader/mute/eq — only `whole` is meaningful.
  return incoming;
}

// ---------------------------------------------------------------------------
// Top-level merge: take a recalled scene + the current edit buffer + filter,
// return a new Scene with safed blocks pulled from the current buffer.
// ---------------------------------------------------------------------------

export function applyRecallFilter(
  incoming: Scene,
  current: Scene,
  filter: RecallFilter
): Scene {
  if (!filter.enabled) return cloneScene(incoming);

  // Deep-clone first so we own every nested object — the library slot must
  // not be aliased.
  const out = cloneScene(incoming);

  // ---- per-element safes -------------------------------------------------

  // Channels (1..32)
  for (let i = 0; i < out.channels.length; i++) {
    const flags = filter.elements[safeKey('channel', i + 1)];
    if (flags) {
      out.channels[i] = mergeChannel(out.channels[i], current.channels[i], flags);
    }
  }

  // Aux ins (1..8)
  for (let i = 0; i < out.auxIns.length; i++) {
    const flags = filter.elements[safeKey('auxin', i + 1)];
    if (flags) {
      out.auxIns[i] = mergeAuxIn(out.auxIns[i], current.auxIns[i], flags);
    }
  }

  // FX returns (1..8)
  for (let i = 0; i < out.fxReturns.length; i++) {
    const flags = filter.elements[safeKey('fxrtn', i + 1)];
    if (flags) {
      out.fxReturns[i] = mergeFxReturn(out.fxReturns[i], current.fxReturns[i], flags);
    }
  }

  // Buses (1..16)
  for (let i = 0; i < out.buses.length; i++) {
    const flags = filter.elements[safeKey('bus', i + 1)];
    if (flags) {
      out.buses[i] = mergeBus(out.buses[i], current.buses[i], flags);
    }
  }

  // Matrices (1..6)
  for (let i = 0; i < out.matrices.length; i++) {
    const flags = filter.elements[safeKey('matrix', i + 1)];
    if (flags) {
      out.matrices[i] = mergeMatrix(out.matrices[i], current.matrices[i], flags);
    }
  }

  // Main stereo + mono (single instances each, indexed as 1)
  const mainStFlags = filter.elements[safeKey('main_st', 1)];
  if (mainStFlags) {
    out.main.st = mergeMainStereo(out.main.st, current.main.st, mainStFlags);
  }
  const mainMFlags = filter.elements[safeKey('main_m', 1)];
  if (mainMFlags) {
    out.main.m = mergeMainMono(out.main.m, current.main.m, mainMFlags);
  }

  // DCAs (1..8)
  for (let i = 0; i < out.dcas.length; i++) {
    const flags = filter.elements[safeKey('dca', i + 1)];
    if (flags) {
      out.dcas[i] = mergeDca(out.dcas[i], current.dcas[i], flags);
    }
  }

  // FX racks (1..8)
  for (let i = 0; i < out.fxRacks.length; i++) {
    const flags = filter.elements[safeKey('fx', i + 1)];
    if (flags) {
      out.fxRacks[i] = mergeFxRack(out.fxRacks[i], current.fxRacks[i], flags);
    }
  }

  // ---- global safes ------------------------------------------------------

  // DCA group / mute group memberships live on each element's `grp` block,
  // not on `mix`. Sweep all element kinds that have a grp block.
  if (filter.globals.dcaAssignments) {
    preserveGrpField(out, current, 'dca');
  }
  if (filter.globals.muteGroupAssignments) {
    preserveGrpField(out, current, 'mute');
  }

  if (filter.globals.routing) {
    // Channel sources are addressed via element.config.source.
    for (let i = 0; i < out.channels.length; i++) {
      out.channels[i].config.source = current.channels[i].config.source;
    }
    for (let i = 0; i < out.auxIns.length; i++) {
      out.auxIns[i].config.source = current.auxIns[i].config.source;
    }
    // Outputs routing tree — swap wholesale.
    if (current.outputs) {
      out.outputs = cloneDeep(current.outputs);
    }
  }

  if (filter.globals.config) {
    out.config = cloneDeep(current.config);
  }

  if (filter.globals.fxAlgorithms) {
    for (let i = 0; i < out.fxRacks.length; i++) {
      // Only preserve the type/source pair — params still recall.
      const cur = current.fxRacks[i];
      if (!cur) continue;
      out.fxRacks[i] = {
        ...out.fxRacks[i],
        type: cur.type,
        source: cur.source,
      };
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Global-safe helpers — sweep the named GrpBlock field across all elements
// that carry one (channels, aux ins, FX returns, buses).
// ---------------------------------------------------------------------------

function preserveGrpField(out: Scene, current: Scene, field: 'dca' | 'mute') {
  copyGrpField(out.channels, current.channels, field);
  copyGrpField(out.auxIns, current.auxIns, field);
  copyGrpField(out.fxReturns, current.fxReturns, field);
  copyGrpField(out.buses, current.buses, field);
}

function copyGrpField<T extends { grp: { dca: string; mute: string } }>(
  into: T[],
  from: T[],
  field: 'dca' | 'mute'
) {
  const len = Math.min(into.length, from.length);
  for (let i = 0; i < len; i++) {
    into[i].grp = { ...into[i].grp, [field]: from[i].grp[field] };
  }
}

// ---------------------------------------------------------------------------
// Defensive deep-clone. Built-ins only — the scene tree is plain JSON.
// ---------------------------------------------------------------------------

function cloneDeep<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

// ---------------------------------------------------------------------------
// Counting helpers — used by the UI status badge.
// ---------------------------------------------------------------------------

export function countSafedElements(filter: RecallFilter): number {
  let n = 0;
  for (const key in filter.elements) {
    const flags = filter.elements[key];
    if (anyFlag(flags)) n++;
  }
  return n;
}

export function countGlobalSafes(filter: RecallFilter): number {
  let n = 0;
  if (filter.globals.dcaAssignments) n++;
  if (filter.globals.muteGroupAssignments) n++;
  if (filter.globals.routing) n++;
  if (filter.globals.config) n++;
  if (filter.globals.fxAlgorithms) n++;
  return n;
}

export function anyFlag(flags: SafeFlags | undefined): boolean {
  if (!flags) return false;
  return !!(
    flags.whole ||
    flags.preamp ||
    flags.gate ||
    flags.dyn ||
    flags.eq ||
    flags.insert ||
    flags.sends ||
    flags.fader ||
    flags.mute ||
    flags.mix ||
    flags.config
  );
}
