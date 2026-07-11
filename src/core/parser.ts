// Parse a .scn file into a Scene state object.
//
// Strategy: walk every line, match the OSC path against a set of patterns, and
// update the corresponding field. Unknown paths are preserved verbatim in
// scene.passthrough so they survive a round-trip even when the parser doesn't
// understand them — this protects against firmware-version drift.

import type {
  AuxIn,
  Bus,
  Channel,
  ChannelMix,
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
  PreampBlock,
  Scene,
} from '../types/scene';

import {
  parseBoolToken,
  parseFloatToken,
  parseIntToken,
  parseLines,
  type ParsedLine,
} from './oscFormat';

import { createDefaultScene } from './defaultScene';
import { dbToFader } from './writer';

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ParseResult {
  scene: Scene;
  warnings: string[];
  passthroughCount: number;
  totalLines: number;
}

// ---------------------------------------------------------------------------
// Path matchers
// ---------------------------------------------------------------------------

const RE_HEADAMP = /^\/headamp\/(\d{3})$/;
const RE_CH = /^\/ch\/(\d{2})\/(.+)$/;
const RE_AUXIN = /^\/auxin\/(\d{2})\/(.+)$/;
const RE_FXRTN = /^\/fxrtn\/(\d{2})\/(.+)$/;
const RE_BUS = /^\/bus\/(\d{2})\/(.+)$/;
const RE_MTX = /^\/mtx\/(\d{2})\/(.+)$/;
const RE_DCA = /^\/dca\/([1-8])\/(.+)$/;
const RE_FX = /^\/fx\/([1-8])(?:\/(.+))?$/;
const RE_OUT_MAIN = /^\/outputs\/main\/(\d{2})$/;
const RE_OUT_AUX = /^\/outputs\/aux\/(\d{2})$/;
const RE_OUT_P16 = /^\/outputs\/p16\/(\d{2})$/;

const RE_CONFIG_MUTE = /^\/config\/mute\/([1-6])$/;

// ---------------------------------------------------------------------------
// Per-block parsers (mutating)
// ---------------------------------------------------------------------------

function parseColor(tok: string | undefined): ColorCode {
  const valid: ColorCode[] = [
    'OFF', 'RD', 'GN', 'YE', 'BL', 'MG', 'CY', 'WH',
    'OFFi', 'RDi', 'GNi', 'YEi', 'BLi', 'MGi', 'CYi', 'WHi',
  ];
  return (valid as string[]).includes(tok ?? '') ? (tok as ColorCode) : 'OFF';
}

function applyConfig(cfg: ConfigBlock, sub: string, tokens: string[]): boolean {
  switch (sub) {
    case '/config/chlink':
      cfg.chlink = tokens.join('');
      return true;
    case '/config/auxlink':
      cfg.auxlink = tokens.join('');
      return true;
    case '/config/fxlink':
      cfg.fxlink = tokens.join('');
      return true;
    case '/config/buslink':
      cfg.buslink = tokens.join('');
      return true;
    case '/config/mtxlink':
      cfg.mtxlink = tokens.join('');
      return true;
    case '/config/linkcfg':
      cfg.linkcfg = {
        hadly: parseBoolToken(tokens[0]),
        eq: parseBoolToken(tokens[1]),
        dyn: parseBoolToken(tokens[2]),
        fdrmt: parseBoolToken(tokens[3]),
      };
      return true;
    case '/config/mono':
      cfg.mono = {
        mode: (tokens[0] as ConfigBlock['mono']['mode']) ?? 'LR+M',
        link: parseBoolToken(tokens[1]),
      };
      return true;
    case '/config/solo/level':
      cfg.solo.level = parseFloatToken(tokens[0]);
      return true;
    case '/config/solo/source':
      cfg.solo.source = (tokens[0] as ConfigBlock['solo']['source']) ?? 'INPUT';
      return true;
    case '/config/solo/sourcetrim':
      cfg.solo.sourcetrim = parseFloatToken(tokens[0]);
      return true;
    case '/config/solo/chmode':
      cfg.solo.chmode = (tokens[0] as ConfigBlock['solo']['chmode']) ?? 'AFL';
      return true;
    case '/config/solo/busmode':
      cfg.solo.busmode = (tokens[0] as ConfigBlock['solo']['busmode']) ?? 'AFL';
      return true;
    case '/config/solo/dcamode':
      cfg.solo.dcamode = (tokens[0] as ConfigBlock['solo']['dcamode']) ?? 'AFL';
      return true;
    case '/config/solo/masterctrl':
      cfg.solo.masterctrl = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/followsel':
      cfg.solo.followsel = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/followsolo':
      cfg.solo.followsolo = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/dim':
      cfg.solo.dim = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/dimatt':
      cfg.solo.dimatt = parseFloatToken(tokens[0]);
      return true;
    case '/config/solo/mono':
      cfg.solo.mono = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/delay':
      cfg.solo.delay.on = parseBoolToken(tokens[0]);
      return true;
    case '/config/solo/delaytime':
      cfg.solo.delay.time = parseFloatToken(tokens[0]);
      return true;
    case '/config/talk/A/source':
      cfg.talk.a.source = parseIntToken(tokens[0]);
      return true;
    case '/config/talk/A/destmute':
      cfg.talk.a.destmute = tokens.join('');
      return true;
    case '/config/talk/A/level':
      cfg.talk.a.level = parseFloatToken(tokens[0]);
      return true;
    case '/config/talk/A/dim':
      cfg.talk.a.dim = parseBoolToken(tokens[0]);
      return true;
    case '/config/talk/A/latch':
      cfg.talk.a.latch = parseBoolToken(tokens[0]);
      return true;
    case '/config/talk/B/source':
      cfg.talk.b.source = parseIntToken(tokens[0]);
      return true;
    case '/config/talk/B/destmute':
      cfg.talk.b.destmute = tokens.join('');
      return true;
    case '/config/talk/B/level':
      cfg.talk.b.level = parseFloatToken(tokens[0]);
      return true;
    case '/config/talk/B/dim':
      cfg.talk.b.dim = parseBoolToken(tokens[0]);
      return true;
    case '/config/talk/B/latch':
      cfg.talk.b.latch = parseBoolToken(tokens[0]);
      return true;
    case '/config/osc/level':
      cfg.osc.level = parseFloatToken(tokens[0]);
      return true;
    case '/config/osc/f1':
      cfg.osc.f1 = parseFloatToken(tokens[0]);
      return true;
    case '/config/osc/f2':
      cfg.osc.f2 = parseFloatToken(tokens[0]);
      return true;
    case '/config/osc/type':
      cfg.osc.type = (tokens[0] as ConfigBlock['osc']['type']) ?? 'SINE';
      return true;
    case '/config/osc/dest':
      cfg.osc.dest = parseIntToken(tokens[0]);
      return true;
    case '/config/userrtn/src':
      cfg.userrtn.src = parseIntToken(tokens[0]);
      return true;
    case '/config/userrtn/trim':
      cfg.userrtn.trim = parseFloatToken(tokens[0]);
      return true;
    case '/config/userrtn/invert':
      cfg.userrtn.invert = parseBoolToken(tokens[0]);
      return true;
    case '/config/amixenable':
      cfg.amixenable = parseBoolToken(tokens[0]);
      return true;
  }

  const muteMatch = sub.match(RE_CONFIG_MUTE);
  if (muteMatch) {
    const idx = parseInt(muteMatch[1], 10) - 1;
    cfg.mute[idx] = parseBoolToken(tokens[0]);
    return true;
  }

  return false;
}

function applyEq(eq: EqBlock, suffix: string, tokens: string[]): boolean {
  if (suffix === 'eq/on') {
    eq.on = parseBoolToken(tokens[0]);
    return true;
  }
  const m = suffix.match(/^eq\/([1-6])$/);
  if (m) {
    const idx = parseInt(m[1], 10) - 1;
    if (idx >= 0 && idx < eq.bands.length) {
      const band: EqBand = {
        type: (tokens[0] as EqBand['type']) ?? 'PEQ',
        f: parseFloatToken(tokens[1], eq.bands[idx].f),
        g: parseFloatToken(tokens[2], 0),
        q: parseFloatToken(tokens[3], 1),
      };
      eq.bands[idx] = band;
      return true;
    }
    // Out-of-range band — e.g. eq/5 or eq/6 on a bus/matrix/main, which the
    // M32R models as 6-band but EqBlock only carries 4. Fall through to
    // passthrough so the band survives the round-trip verbatim rather than
    // being silently dropped.
    return false;
  }
  return false;
}

function applyDyn(d: DynBlock, suffix: string, tokens: string[]): boolean {
  if (suffix === 'dyn') {
    d.on = parseBoolToken(tokens[0]);
    d.mode = (tokens[1] as DynBlock['mode']) ?? 'COMP';
    d.det = (tokens[2] as DynBlock['det']) ?? 'PEAK';
    d.env = (tokens[3] as DynBlock['env']) ?? 'LIN';
    return true;
  }
  if (suffix.startsWith('dyn/')) {
    const sub = suffix.slice(4);
    switch (sub) {
      case 'thr': d.thr = parseFloatToken(tokens[0]); return true;
      case 'ratio': d.ratio = (tokens[0] as DynBlock['ratio']) ?? '2.0'; return true;
      case 'knee': d.knee = parseFloatToken(tokens[0]); return true;
      case 'mgain': d.mgain = parseFloatToken(tokens[0]); return true;
      case 'attack': d.attack = parseFloatToken(tokens[0]); return true;
      case 'hold': d.hold = parseFloatToken(tokens[0]); return true;
      case 'release': d.release = parseFloatToken(tokens[0]); return true;
      case 'pos': d.pos = (tokens[0] as DynBlock['pos']) ?? 'POST'; return true;
      case 'keysrc': d.keysrc = parseIntToken(tokens[0]); return true;
      case 'mix': d.mix = parseFloatToken(tokens[0]); return true;
      case 'filter':
        d.filter = {
          on: parseBoolToken(tokens[0]),
          type: (tokens[1] as DynBlock['filter']['type']) ?? 'BP2',
          f: parseFloatToken(tokens[2], 1000),
        };
        return true;
    }
  }
  return false;
}

function applyChannelMix(mix: ChannelMix, suffix: string, tokens: string[]): boolean {
  if (suffix === 'mix/on') { mix.on = parseBoolToken(tokens[0]); return true; }
  if (suffix === 'mix/fader') { mix.fader = parseFloatToken(tokens[0]); return true; }
  if (suffix === 'mix/pan') { mix.pan = parseFloatToken(tokens[0]); return true; }
  if (suffix === 'mix/mono') { mix.mono = parseBoolToken(tokens[0]); return true; }
  if (suffix === 'mix/mlevel') { mix.mlevel = parseFloatToken(tokens[0]); return true; }
  const m = suffix.match(/^mix\/(\d{2})$/);
  if (m) {
    const idx = parseInt(m[1], 10);
    if (idx >= 1 && idx <= 16) {
      const send = mix.sends[idx] ?? { on: false, level: 0, pan: 0, tap: 'POST' as const, panFollow: false };
      send.on = parseBoolToken(tokens[0]);
      send.level = dbToFader(parseFloatToken(tokens[1], -90));
      send.pan = parseFloatToken(tokens[2], 0);
      send.tap = (tokens[3] as typeof send.tap) ?? 'POST';
      send.panFollow = parseBoolToken(tokens[4]);
      mix.sends[idx] = send;
      return true;
    }
    // Out-of-range send index → passthrough rather than silent drop.
    return false;
  }
  return false;
}

function applyChannel(ch: Channel, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      ch.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'delay':
      ch.delay = { on: parseBoolToken(tokens[0]), time: parseFloatToken(tokens[1], 0.3) };
      return true;
    case 'preamp':
      ch.preamp = {
        trim: parseFloatToken(tokens[0]),
        invert: parseBoolToken(tokens[1]),
        hpon: parseBoolToken(tokens[2]),
        hpslope: (tokens[3] as PreampBlock['hpslope']) ?? '12',
        hpf: parseFloatToken(tokens[4], 80),
      };
      return true;
    case 'gate': {
      const g: GateBlock = ch.gate;
      g.on = parseBoolToken(tokens[0]);
      g.mode = (tokens[1] as GateBlock['mode']) ?? 'EXP2';
      g.thr = parseFloatToken(tokens[2], -80);
      g.range = parseFloatToken(tokens[3], 60);
      g.attack = parseFloatToken(tokens[4], 0.5);
      g.hold = parseFloatToken(tokens[5], 0.5);
      g.release = parseFloatToken(tokens[6], 250);
      g.keysrc = parseIntToken(tokens[7]);
      return true;
    }
    case 'gate/filter':
      ch.gate.filter = {
        on: parseBoolToken(tokens[0]),
        type: (tokens[1] as GateBlock['filter']['type']) ?? 'HC6',
        f: parseFloatToken(tokens[2], 3000),
      };
      return true;
    case 'insert':
      ch.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'grp':
      ch.grp = { dca: tokens[0] ?? '00000000', mute: tokens[1] ?? '000000' };
      return true;
    case 'automix':
      ch.automix = {
        group: (tokens[0] as 'OFF' | 'X' | 'Y') ?? 'OFF',
        weight: parseFloatToken(tokens[1]),
      };
      return true;
  }
  if (applyEq(ch.eq, suffix, tokens)) return true;
  if (applyDyn(ch.dyn, suffix, tokens)) return true;
  if (applyChannelMix(ch.mix, suffix, tokens)) return true;
  return false;
}

function applyAuxIn(a: AuxIn, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      a.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'preamp':
      a.preamp = { trim: parseFloatToken(tokens[0]), invert: parseBoolToken(tokens[1]) };
      return true;
    case 'insert':
      a.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'grp':
      a.grp = { dca: tokens[0] ?? '00000000', mute: tokens[1] ?? '000000' };
      return true;
  }
  if (applyEq(a.eq, suffix, tokens)) return true;
  if (applyChannelMix(a.mix, suffix, tokens)) return true;
  return false;
}

function applyFxReturn(f: FxReturn, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      f.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'grp':
      f.grp = { dca: tokens[0] ?? '00000000', mute: tokens[1] ?? '000000' };
      return true;
  }
  if (applyEq(f.eq, suffix, tokens)) return true;
  if (applyChannelMix(f.mix, suffix, tokens)) return true;
  return false;
}

function applyBus(b: Bus, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      b.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'insert':
      b.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'mix/on': b.mix.on = parseBoolToken(tokens[0]); return true;
    case 'mix/fader': b.mix.fader = parseFloatToken(tokens[0]); return true;
    case 'mix/pan': b.mix.pan = parseFloatToken(tokens[0]); return true;
    case 'mix/mono': b.mix.mono = parseBoolToken(tokens[0]); return true;
    case 'mix/mlevel': b.mix.mlevel = parseFloatToken(tokens[0]); return true;
    case 'grp':
      b.grp = { dca: tokens[0] ?? '00000000', mute: tokens[1] ?? '000000' };
      return true;
  }
  const m = suffix.match(/^mix\/(\d{2})$/);
  if (m) {
    const idx = parseInt(m[1], 10);
    if (idx >= 1 && idx <= 6) {
      const send = b.mix.sends[idx] ?? { on: false, level: 0, tap: 'POST' as const };
      send.on = parseBoolToken(tokens[0]);
      send.level = dbToFader(parseFloatToken(tokens[1], -90));
      send.tap = (tokens[2] as typeof send.tap) ?? 'POST';
      b.mix.sends[idx] = send;
      return true;
    }
    // Out-of-range send index → passthrough rather than silent drop.
    return false;
  }
  if (applyEq(b.eq, suffix, tokens)) return true;
  if (applyDyn(b.dyn, suffix, tokens)) return true;
  return false;
}

function applyMatrix(m: Matrix, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      m.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'insert':
      m.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'mix/on': m.mix.on = parseBoolToken(tokens[0]); return true;
    case 'mix/fader': m.mix.fader = parseFloatToken(tokens[0]); return true;
    case 'mix/pan': m.mix.pan = parseFloatToken(tokens[0]); return true;
    case 'mix/mono': m.mix.mono = parseBoolToken(tokens[0]); return true;
    case 'mix/mlevel': m.mix.mlevel = parseFloatToken(tokens[0]); return true;
  }
  if (applyEq(m.eq, suffix, tokens)) return true;
  if (applyDyn(m.dyn, suffix, tokens)) return true;
  return false;
}

function applyMainStereo(s: MainStereo, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      s.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'insert':
      s.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'mix/on': s.mix.on = parseBoolToken(tokens[0]); return true;
    case 'mix/fader': s.mix.fader = parseFloatToken(tokens[0]); return true;
    case 'mix/pan': s.mix.pan = parseFloatToken(tokens[0]); return true;
    case 'mix/mono': s.mix.mono = parseBoolToken(tokens[0]); return true;
    case 'mix/mlevel': s.mix.mlevel = parseFloatToken(tokens[0]); return true;
  }
  const m = suffix.match(/^mix\/(\d{2})$/);
  if (m) {
    const idx = parseInt(m[1], 10);
    if (idx >= 1 && idx <= 6) {
      const send = s.mix.sends[idx] ?? { on: false, level: 0, tap: 'POST' as const };
      send.on = parseBoolToken(tokens[0]);
      send.level = dbToFader(parseFloatToken(tokens[1], -90));
      send.tap = (tokens[2] as typeof send.tap) ?? 'POST';
      s.mix.sends[idx] = send;
      return true;
    }
    // Out-of-range send index → passthrough rather than silent drop.
    return false;
  }
  if (applyEq(s.eq, suffix, tokens)) return true;
  if (applyDyn(s.dyn, suffix, tokens)) return true;
  return false;
}

function applyMainMono(mm: MainMono, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'config':
      mm.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
        source: parseIntToken(tokens[3]),
      };
      return true;
    case 'insert':
      mm.insert = {
        on: parseBoolToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'PRE',
        sel: parseIntToken(tokens[2]),
      };
      return true;
    case 'mix/on': mm.mix.on = parseBoolToken(tokens[0]); return true;
    case 'mix/fader': mm.mix.fader = parseFloatToken(tokens[0]); return true;
  }
  const m = suffix.match(/^mix\/(\d{2})$/);
  if (m) {
    const idx = parseInt(m[1], 10);
    if (idx >= 1 && idx <= 6) {
      const send = mm.mix.sends[idx] ?? { on: false, level: 0, tap: 'POST' as const };
      send.on = parseBoolToken(tokens[0]);
      send.level = dbToFader(parseFloatToken(tokens[1], -90));
      send.tap = (tokens[2] as typeof send.tap) ?? 'POST';
      mm.mix.sends[idx] = send;
      return true;
    }
    // Out-of-range send index → passthrough rather than silent drop.
    return false;
  }
  if (applyEq(mm.eq, suffix, tokens)) return true;
  if (applyDyn(mm.dyn, suffix, tokens)) return true;
  return false;
}

function applyDca(d: DCA, suffix: string, tokens: string[]): boolean {
  switch (suffix) {
    case 'on': d.on = parseBoolToken(tokens[0]); return true;
    case 'fader': d.fader = parseFloatToken(tokens[0]); return true;
    case 'config':
      d.config = {
        name: tokens[0] ?? '',
        icon: parseIntToken(tokens[1], 1),
        color: parseColor(tokens[2]),
      };
      return true;
  }
  return false;
}

function applyFx(f: FxRack, suffix: string | undefined, tokens: string[]): boolean {
  if (!suffix) return false;
  if (suffix === 'type') { f.type = (tokens[0] as FxRack['type']) ?? 'OFF'; return true; }
  if (suffix === 'source') { f.source = (tokens[0] as FxRack['source']) ?? 'INS'; return true; }
  const m = suffix.match(/^par\/(\d{2})$/);
  if (m) {
    const idx = parseInt(m[1], 10) - 1;
    if (idx >= 0 && idx < 64) {
      f.params[idx] = parseFloatToken(tokens[0]);
      return true;
    }
    // Out-of-range param index → passthrough rather than silent drop.
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Top-level dispatcher
// ---------------------------------------------------------------------------

function applyLine(scene: Scene, line: ParsedLine, warnings: string[]): boolean {
  const { path, tokens } = line;
  if (!path) return true; // header/comment — ignored

  // /config/...
  if (path.startsWith('/config/')) {
    if (applyConfig(scene.config, path, tokens)) return true;
    return false;
  }

  // /headamp/NNN
  const ha = path.match(RE_HEADAMP);
  if (ha) {
    const idx = parseInt(ha[1], 10);
    if (idx >= 0 && idx < 128) {
      scene.headamps[idx] = {
        gain: parseFloatToken(tokens[0]),
        phantom: parseBoolToken(tokens[1]),
      };
      return true;
    }
    // Out-of-range headamp index → passthrough (matches the other top-level
    // dispatchers below, which return false on out-of-range) rather than
    // silently dropping the line.
    return false;
  }

  // /ch/NN/...
  const ch = path.match(RE_CH);
  if (ch) {
    const idx = parseInt(ch[1], 10) - 1;
    if (idx >= 0 && idx < scene.channels.length) {
      return applyChannel(scene.channels[idx], ch[2], tokens);
    }
    return false;
  }

  // /auxin/NN/...
  const ax = path.match(RE_AUXIN);
  if (ax) {
    const idx = parseInt(ax[1], 10) - 1;
    if (idx >= 0 && idx < scene.auxIns.length) {
      return applyAuxIn(scene.auxIns[idx], ax[2], tokens);
    }
    return false;
  }

  // /fxrtn/NN/...
  const fr = path.match(RE_FXRTN);
  if (fr) {
    const idx = parseInt(fr[1], 10) - 1;
    if (idx >= 0 && idx < scene.fxReturns.length) {
      return applyFxReturn(scene.fxReturns[idx], fr[2], tokens);
    }
    return false;
  }

  // /bus/NN/...
  const bs = path.match(RE_BUS);
  if (bs) {
    const idx = parseInt(bs[1], 10) - 1;
    if (idx >= 0 && idx < scene.buses.length) {
      return applyBus(scene.buses[idx], bs[2], tokens);
    }
    return false;
  }

  // /mtx/NN/...
  const mt = path.match(RE_MTX);
  if (mt) {
    const idx = parseInt(mt[1], 10) - 1;
    if (idx >= 0 && idx < scene.matrices.length) {
      return applyMatrix(scene.matrices[idx], mt[2], tokens);
    }
    return false;
  }

  // /main/st/...
  if (path.startsWith('/main/st/')) {
    return applyMainStereo(scene.main.st, path.slice('/main/st/'.length), tokens);
  }
  if (path === '/main/st/config') {
    return applyMainStereo(scene.main.st, 'config', tokens);
  }
  // /main/m/...
  if (path.startsWith('/main/m/')) {
    return applyMainMono(scene.main.m, path.slice('/main/m/'.length), tokens);
  }

  // /dca/N/...
  const dc = path.match(RE_DCA);
  if (dc) {
    const idx = parseInt(dc[1], 10) - 1;
    if (idx >= 0 && idx < scene.dcas.length) {
      return applyDca(scene.dcas[idx], dc[2], tokens);
    }
    return false;
  }

  // /fx/N/...
  const fx = path.match(RE_FX);
  if (fx) {
    const idx = parseInt(fx[1], 10) - 1;
    if (idx >= 0 && idx < scene.fxRacks.length) {
      return applyFx(scene.fxRacks[idx], fx[2], tokens);
    }
    return false;
  }

  // /outputs/...
  const om = path.match(RE_OUT_MAIN);
  if (om) {
    const idx = parseInt(om[1], 10) - 1;
    if (idx >= 0 && idx < scene.outputs.mains.length) {
      scene.outputs.mains[idx] = {
        src: parseIntToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'POST',
        invert: parseBoolToken(tokens[2]),
      };
      return true;
    }
    return false;
  }
  const oa = path.match(RE_OUT_AUX);
  if (oa) {
    const idx = parseInt(oa[1], 10) - 1;
    if (idx >= 0 && idx < scene.outputs.aux.length) {
      scene.outputs.aux[idx] = {
        src: parseIntToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'POST',
        invert: parseBoolToken(tokens[2]),
      };
      return true;
    }
    return false;
  }
  const op = path.match(RE_OUT_P16);
  if (op) {
    const idx = parseInt(op[1], 10) - 1;
    if (idx >= 0 && idx < scene.outputs.p16.length) {
      scene.outputs.p16[idx] = {
        src: parseIntToken(tokens[0]),
        pos: (tokens[1] as 'PRE' | 'POST') ?? 'POST',
        invert: parseBoolToken(tokens[2]),
        iso: parseBoolToken(tokens[3]),
      };
      return true;
    }
    return false;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

import {
  DEFAULT_REGISTRY,
  type FirmwareRegistry,
} from './firmware/registry';

export function parseScene(
  text: string,
  slot = 0,
  registry: FirmwareRegistry = DEFAULT_REGISTRY
): ParseResult {
  const scene = createDefaultScene(slot);
  scene.passthrough = {};
  const warnings: string[] = [];
  let passthroughCount = 0;

  // Try to extract name/note from the header line.
  const lines = parseLines(text);
  const header = lines.find((l) => l.path === null && l.raw.startsWith('#'));
  if (header) {
    // Parse out two quoted strings from the header.
    const matches = header.raw.match(/"((?:[^"\\]|\\.)*)"/g);
    // Unescape \" → " and \\ → \ (symmetric with fmtString); leave other
    // \x verbatim for back-compat with headers written before backslash
    // escaping. The capturing regex already tokenizes \\-escaped quotes.
    if (matches && matches.length >= 1) {
      scene.meta.name = matches[0].slice(1, -1).replace(/\\([\\"])/g, '$1');
    }
    if (matches && matches.length >= 2) {
      scene.meta.note = matches[1].slice(1, -1).replace(/\\([\\"])/g, '$1');
    }
  }

  let totalLines = 0;
  for (const line of lines) {
    if (line.path === null) continue;
    totalLines++;
    const handled = applyLine(scene, line, warnings);
    if (!handled) {
      // Preserve unknown line verbatim. The registry's `passthroughOnParse`
      // hook lets a firmware variant declare that a path is *expected* to
      // be unmodeled for that firmware — when it returns true we still
      // preserve the line into passthrough but skip the warning we'd
      // otherwise log so the engineer's parser-warnings panel doesn't
      // light up red on every load of a known-quirky firmware revision.
      scene.passthrough[line.path] = line.raw;
      passthroughCount++;
      const expected = registry.passthroughOnParse?.(line.path) ?? false;
      if (!expected) {
        warnings.push(`Unmodeled path preserved into passthrough: ${line.path}`);
      }
    }
  }

  scene.meta.modifiedAt = new Date().toISOString();
  return { scene, warnings, passthroughCount, totalLines };
}
