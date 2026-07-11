// Generate a M32R "init" scene — every parameter set to documented defaults.
//
// This produces a fully-populated Scene object that can be exported to a .scn
// file and used as the editing starting point. Values match the documented
// X32/M32 init scene where possible.

import type {
  AuxIn,
  Bus,
  Channel,
  ChannelConfigBlock,
  ChannelMix,
  ChannelMixSend,
  ColorCode,
  ConfigBlock,
  DCA,
  DynBlock,
  EqBand,
  EqBlock,
  FxRack,
  FxReturn,
  GateBlock,
  MainMono,
  MainStereo,
  Matrix,
  Outputs,
  PreampBlock,
  Scene,
  SceneMeta,
} from '../types/scene';

// ---------------------------------------------------------------------------
// Builders for individual blocks
// ---------------------------------------------------------------------------

const defaultColors: ColorCode[] = ['RD', 'YE', 'GN', 'CY', 'BL', 'MG', 'WH', 'OFF'];

function defaultChannelConfig(name: string, color: ColorCode = 'OFF', source = 0): ChannelConfigBlock {
  return { name, icon: 1, color, source };
}

function defaultPreamp(): PreampBlock {
  return { trim: 0, invert: false, hpon: false, hpslope: '12', hpf: 80 };
}

function defaultGate(): GateBlock {
  return {
    on: false,
    mode: 'EXP2',
    thr: -80,
    range: 60,
    attack: 0.5,
    hold: 0.5,
    release: 250,
    keysrc: 0,
    filter: { on: false, type: 'HC6', f: 3000 },
  };
}

function defaultDyn(): DynBlock {
  return {
    on: false,
    mode: 'COMP',
    det: 'PEAK',
    env: 'LIN',
    thr: -20,
    ratio: '2.0',
    knee: 0,
    mgain: 0,
    attack: 10,
    hold: 0,
    release: 250,
    pos: 'POST',
    keysrc: 0,
    mix: 100,
    filter: { on: false, type: 'BP2', f: 1000 },
  };
}

function defaultEqBand(type: EqBand['type'], f: number): EqBand {
  return { type, f, g: 0, q: 1 };
}

function defaultEq4(): EqBlock {
  return {
    on: false,
    bands: [
      defaultEqBand('LCut', 100),
      defaultEqBand('PEQ', 250),
      defaultEqBand('PEQ', 1000),
      defaultEqBand('HShv', 8000),
    ],
  };
}

function defaultMixSend(): ChannelMixSend {
  return { on: false, level: 0, pan: 0, tap: 'POST', panFollow: false };
}

function defaultChannelMix(): ChannelMix {
  return {
    on: true,
    fader: 0.75,
    pan: 0,
    mono: false,
    mlevel: 0.75,
    sends: Array.from({ length: 17 }, defaultMixSend), // index 0 unused, 1..16 are buses
  };
}

function defaultGrp() {
  return { dca: '00000000', mute: '000000' };
}

function defaultInsert() {
  return { on: false, pos: 'PRE' as const, sel: 0 };
}

function defaultAutomix() {
  return { group: 'OFF' as const, weight: 0 };
}

// ---------------------------------------------------------------------------
// Element factories
// ---------------------------------------------------------------------------

function makeChannel(i: number): Channel {
  return {
    index: i,
    config: defaultChannelConfig('', 'OFF', i),
    delay: { on: false, time: 0.3 },
    preamp: defaultPreamp(),
    gate: defaultGate(),
    dyn: defaultDyn(),
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: defaultChannelMix(),
    grp: defaultGrp(),
    automix: defaultAutomix(),
  };
}

function makeAuxIn(i: number): AuxIn {
  return {
    index: i,
    config: defaultChannelConfig('', 'OFF', 32 + i),
    preamp: { trim: 0, invert: false },
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: defaultChannelMix(),
    grp: defaultGrp(),
  };
}

function makeFxReturn(i: number): FxReturn {
  return {
    index: i,
    config: defaultChannelConfig('', 'OFF', 0),
    eq: defaultEq4(),
    mix: defaultChannelMix(),
    grp: defaultGrp(),
  };
}

function makeBus(i: number): Bus {
  // Bus mix sends route to matrices 1..6 (index 0 unused, 1..6 valid).
  const sends = Array.from({ length: 7 }, () => ({ on: false, level: 0, tap: 'POST' as const }));
  return {
    index: i,
    config: defaultChannelConfig(`MIX ${i.toString().padStart(2, '0')}`, defaultColors[(i - 1) % defaultColors.length]),
    dyn: defaultDyn(),
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: { on: true, fader: 0.75, pan: 0, mono: false, mlevel: 0.75, sends },
    grp: defaultGrp(),
  };
}

function makeMatrix(i: number): Matrix {
  return {
    index: i,
    config: defaultChannelConfig(`MTX ${i.toString().padStart(2, '0')}`, 'WH'),
    dyn: defaultDyn(),
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: { on: true, fader: 0.75, pan: 0, mono: false, mlevel: 0.75 },
  };
}

function makeMainStereo(): MainStereo {
  const sends = Array.from({ length: 7 }, () => ({ on: false, level: 0, tap: 'POST' as const }));
  return {
    config: { name: 'LR', icon: 1, color: 'WH', source: 0 },
    dyn: defaultDyn(),
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: { on: true, fader: 0.75, pan: 0, mono: false, mlevel: 0.75, sends },
  };
}

function makeMainMono(): MainMono {
  // M32R main mono has a 6-band EQ — we re-use 4 bands here for simplicity, the
  // writer treats trailing bands as default if absent.
  const sends = Array.from({ length: 7 }, () => ({ on: false, level: 0, tap: 'POST' as const }));
  return {
    config: { name: 'M/C', icon: 1, color: 'WH', source: 0 },
    dyn: defaultDyn(),
    eq: defaultEq4(),
    insert: defaultInsert(),
    mix: { on: true, fader: 0.75, sends },
  };
}

function makeDca(i: number): DCA {
  return {
    index: i,
    on: true,
    fader: 0.75,
    config: { name: `DCA ${i}`, icon: 1, color: 'WH' },
  };
}

function makeFxRack(i: number): FxRack {
  return {
    index: i,
    type: 'OFF',
    source: 'INS',
    params: Array.from({ length: 64 }, () => 0),
  };
}

function makeOutputs(): Outputs {
  return {
    mains: Array.from({ length: 16 }, () => ({ src: 0, pos: 'POST' as const, invert: false })),
    aux: Array.from({ length: 8 }, () => ({ src: 0, pos: 'POST' as const, invert: false })),
    p16: Array.from({ length: 16 }, () => ({ src: 0, pos: 'POST' as const, invert: false, iso: false })),
  };
}

function makeConfig(): ConfigBlock {
  return {
    chlink: '0000000000000000',
    auxlink: '00000000',
    fxlink: '0000',
    buslink: '00000000',
    mtxlink: '000',
    mute: [false, false, false, false, false, false],
    linkcfg: { hadly: true, eq: true, dyn: true, fdrmt: true },
    mono: { mode: 'LR+M', link: false },
    solo: {
      level: 0.75,
      source: 'INPUT',
      sourcetrim: 0,
      chmode: 'AFL',
      busmode: 'AFL',
      dcamode: 'AFL',
      masterctrl: true,
      followsel: false,
      followsolo: false,
      dim: false,
      dimatt: -10,
      mono: false,
      delay: { on: false, time: 0.3 },
    },
    talk: {
      a: { source: 0, destmute: '0000000000000000000000000', level: 0.75, dim: false, latch: true },
      b: { source: 0, destmute: '0000000000000000000000000', level: 0.75, dim: false, latch: true },
    },
    osc: { level: 0.5, f1: 1000, f2: 1000, type: 'SINE', dest: 0 },
    userrtn: { src: 0, trim: 0, invert: false },
    amixenable: false,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function createDefaultScene(slot = 0, name = 'init', note = ''): Scene {
  const meta: SceneMeta = {
    slot,
    name,
    note,
    modifiedAt: new Date().toISOString(),
  };

  return {
    meta,
    config: makeConfig(),
    prefs: { raw: {} },
    headamps: Array.from({ length: 128 }, () => ({ gain: -12, phantom: false })),
    channels: Array.from({ length: 32 }, (_, i) => makeChannel(i + 1)),
    auxIns: Array.from({ length: 8 }, (_, i) => makeAuxIn(i + 1)),
    fxReturns: Array.from({ length: 8 }, (_, i) => makeFxReturn(i + 1)),
    buses: Array.from({ length: 16 }, (_, i) => makeBus(i + 1)),
    matrices: Array.from({ length: 6 }, (_, i) => makeMatrix(i + 1)),
    main: { st: makeMainStereo(), m: makeMainMono() },
    dcas: Array.from({ length: 8 }, (_, i) => makeDca(i + 1)),
    fxRacks: Array.from({ length: 8 }, (_, i) => makeFxRack(i + 1)),
    outputs: makeOutputs(),
    passthrough: {},
  };
}

/** Clone helper — useful for "save as new scene" actions. */
export function cloneScene(scene: Scene, overrides: Partial<SceneMeta> = {}): Scene {
  const cloned: Scene = JSON.parse(JSON.stringify(scene));
  cloned.meta = {
    ...cloned.meta,
    ...overrides,
    modifiedAt: new Date().toISOString(),
  };
  return cloned;
}
