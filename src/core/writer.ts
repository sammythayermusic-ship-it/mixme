// Serialize a Scene back to .scn text in canonical node order.
//
// Order (per the documented X32/M32 OSC scene structure):
//   header
//   /config/*
//   /headamp/000..127
//   /ch/01..32/...
//   /auxin/01..08/...
//   /fxrtn/01..08/...
//   /bus/01..16/...
//   /mtx/01..06/...
//   /main/st/...
//   /main/m/...
//   /dca/1..8/...
//   /fx/1..8/...
//   /outputs/main/01..16
//   /outputs/aux/01..08
//   /outputs/p16/01..16
//   passthrough lines (preserved from original)

import type {
  AuxIn,
  Bus,
  Channel,
  ChannelMix,
  ConfigBlock,
  DCA,
  DynBlock,
  EqBlock,
  FxRack,
  FxReturn,
  MainMono,
  MainStereo,
  Matrix,
  Outputs,
  Scene,
} from '../types/scene';

import {
  fmtBitfield,
  fmtBool,
  fmtFader,
  fmtFloat,
  fmtInt,
  fmtSigned,
  fmtString,
  makeHeader,
} from './oscFormat';
import { DEFAULT_REGISTRY, type FirmwareRegistry } from './firmware/registry';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const pad2 = (n: number) => n.toString().padStart(2, '0');
const pad3 = (n: number) => n.toString().padStart(3, '0');

function joinLine(path: string, ...values: string[]): string {
  return `${path} ${values.join(' ')}`;
}

// ---------------------------------------------------------------------------
// Per-block writers
// ---------------------------------------------------------------------------

function writeConfig(cfg: ConfigBlock): string[] {
  const lines: string[] = [];
  lines.push(joinLine('/config/chlink', fmtBitfield(cfg.chlink)));
  lines.push(joinLine('/config/auxlink', fmtBitfield(cfg.auxlink)));
  lines.push(joinLine('/config/fxlink', fmtBitfield(cfg.fxlink)));
  lines.push(joinLine('/config/buslink', fmtBitfield(cfg.buslink)));
  lines.push(joinLine('/config/mtxlink', fmtBitfield(cfg.mtxlink)));
  cfg.mute.forEach((on, i) => {
    lines.push(joinLine(`/config/mute/${i + 1}`, fmtBool(on)));
  });
  lines.push(
    joinLine(
      '/config/linkcfg',
      fmtBool(cfg.linkcfg.hadly),
      fmtBool(cfg.linkcfg.eq),
      fmtBool(cfg.linkcfg.dyn),
      fmtBool(cfg.linkcfg.fdrmt)
    )
  );
  lines.push(joinLine('/config/mono', cfg.mono.mode, fmtBool(cfg.mono.link)));
  const s = cfg.solo;
  lines.push(joinLine('/config/solo/level', fmtFader(s.level)));
  lines.push(joinLine('/config/solo/source', s.source));
  lines.push(joinLine('/config/solo/sourcetrim', fmtSigned(s.sourcetrim)));
  lines.push(joinLine('/config/solo/chmode', s.chmode));
  lines.push(joinLine('/config/solo/busmode', s.busmode));
  lines.push(joinLine('/config/solo/dcamode', s.dcamode));
  lines.push(joinLine('/config/solo/masterctrl', fmtBool(s.masterctrl)));
  lines.push(joinLine('/config/solo/followsel', fmtBool(s.followsel)));
  lines.push(joinLine('/config/solo/followsolo', fmtBool(s.followsolo)));
  lines.push(joinLine('/config/solo/dim', fmtBool(s.dim)));
  lines.push(joinLine('/config/solo/dimatt', fmtSigned(s.dimatt)));
  lines.push(joinLine('/config/solo/mono', fmtBool(s.mono)));
  lines.push(joinLine('/config/solo/delay', fmtBool(s.delay.on)));
  lines.push(joinLine('/config/solo/delaytime', fmtFloat(s.delay.time, 1)));

  const ta = cfg.talk.a;
  const tb = cfg.talk.b;
  lines.push(joinLine('/config/talk/A/source', fmtInt(ta.source)));
  lines.push(joinLine('/config/talk/A/destmute', fmtBitfield(ta.destmute)));
  lines.push(joinLine('/config/talk/A/level', fmtFader(ta.level)));
  lines.push(joinLine('/config/talk/A/dim', fmtBool(ta.dim)));
  lines.push(joinLine('/config/talk/A/latch', fmtBool(ta.latch)));
  lines.push(joinLine('/config/talk/B/source', fmtInt(tb.source)));
  lines.push(joinLine('/config/talk/B/destmute', fmtBitfield(tb.destmute)));
  lines.push(joinLine('/config/talk/B/level', fmtFader(tb.level)));
  lines.push(joinLine('/config/talk/B/dim', fmtBool(tb.dim)));
  lines.push(joinLine('/config/talk/B/latch', fmtBool(tb.latch)));

  lines.push(joinLine('/config/osc/level', fmtFader(cfg.osc.level)));
  lines.push(joinLine('/config/osc/f1', fmtFloat(cfg.osc.f1, 1)));
  lines.push(joinLine('/config/osc/f2', fmtFloat(cfg.osc.f2, 1)));
  lines.push(joinLine('/config/osc/type', cfg.osc.type));
  lines.push(joinLine('/config/osc/dest', fmtInt(cfg.osc.dest)));

  lines.push(joinLine('/config/userrtn/src', fmtInt(cfg.userrtn.src)));
  lines.push(joinLine('/config/userrtn/trim', fmtSigned(cfg.userrtn.trim)));
  lines.push(joinLine('/config/userrtn/invert', fmtBool(cfg.userrtn.invert)));
  lines.push(joinLine('/config/amixenable', fmtBool(cfg.amixenable)));

  return lines;
}

function writeHeadamps(scene: Scene): string[] {
  return scene.headamps.map((h, i) =>
    joinLine(`/headamp/${pad3(i)}`, fmtSigned(h.gain), fmtBool(h.phantom))
  );
}

function writeEq4(prefix: string, eq: EqBlock): string[] {
  const out: string[] = [];
  out.push(joinLine(`${prefix}/eq/on`, fmtBool(eq.on)));
  eq.bands.forEach((b, i) => {
    const idx = i + 1;
    out.push(
      joinLine(
        `${prefix}/eq/${idx}`,
        b.type,
        fmtFloat(b.f, 1),
        fmtSigned(b.g, 2),
        fmtFloat(b.q, 2)
      )
    );
  });
  return out;
}

function writeDyn(prefix: string, d: DynBlock): string[] {
  const out: string[] = [];
  out.push(joinLine(`${prefix}/dyn`, fmtBool(d.on), d.mode, d.det, d.env));
  out.push(joinLine(`${prefix}/dyn/thr`, fmtSigned(d.thr)));
  out.push(joinLine(`${prefix}/dyn/ratio`, d.ratio));
  out.push(joinLine(`${prefix}/dyn/knee`, fmtFloat(d.knee, 1)));
  out.push(joinLine(`${prefix}/dyn/mgain`, fmtSigned(d.mgain, 1)));
  out.push(joinLine(`${prefix}/dyn/attack`, fmtFloat(d.attack, 1)));
  out.push(joinLine(`${prefix}/dyn/hold`, fmtFloat(d.hold, 2)));
  out.push(joinLine(`${prefix}/dyn/release`, fmtFloat(d.release, 1)));
  out.push(joinLine(`${prefix}/dyn/pos`, d.pos));
  out.push(joinLine(`${prefix}/dyn/keysrc`, fmtInt(d.keysrc)));
  out.push(joinLine(`${prefix}/dyn/mix`, fmtInt(d.mix)));
  out.push(
    joinLine(
      `${prefix}/dyn/filter`,
      fmtBool(d.filter.on),
      d.filter.type,
      fmtFloat(d.filter.f, 1)
    )
  );
  return out;
}

function writeChannelMix(prefix: string, mix: ChannelMix): string[] {
  const out: string[] = [];
  out.push(joinLine(`${prefix}/mix/on`, fmtBool(mix.on)));
  out.push(joinLine(`${prefix}/mix/fader`, fmtFader(mix.fader)));
  out.push(joinLine(`${prefix}/mix/pan`, fmtSigned(mix.pan, 0)));
  out.push(joinLine(`${prefix}/mix/mono`, fmtBool(mix.mono)));
  out.push(joinLine(`${prefix}/mix/mlevel`, fmtFader(mix.mlevel)));
  for (let i = 1; i <= 16; i++) {
    const send = mix.sends[i];
    if (!send) continue;
    out.push(
      joinLine(
        `${prefix}/mix/${pad2(i)}`,
        fmtBool(send.on),
        fmtSigned(faderToDb(send.level), 1),
        fmtSigned(send.pan, 0),
        send.tap,
        fmtBool(send.panFollow)
      )
    );
  }
  return out;
}

function writeChannel(ch: Channel): string[] {
  const prefix = `/ch/${pad2(ch.index)}`;
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(ch.config.name),
      fmtInt(ch.config.icon),
      ch.config.color,
      fmtInt(ch.config.source)
    )
  );
  out.push(joinLine(`${prefix}/delay`, fmtBool(ch.delay.on), fmtFloat(ch.delay.time, 1)));
  out.push(
    joinLine(
      `${prefix}/preamp`,
      fmtSigned(ch.preamp.trim, 1),
      fmtBool(ch.preamp.invert),
      fmtBool(ch.preamp.hpon),
      ch.preamp.hpslope,
      fmtFloat(ch.preamp.hpf, 1)
    )
  );
  out.push(
    joinLine(
      `${prefix}/gate`,
      fmtBool(ch.gate.on),
      ch.gate.mode,
      fmtSigned(ch.gate.thr, 1),
      fmtFloat(ch.gate.range, 1),
      fmtFloat(ch.gate.attack, 2),
      fmtFloat(ch.gate.hold, 2),
      fmtFloat(ch.gate.release, 1),
      fmtInt(ch.gate.keysrc)
    )
  );
  out.push(
    joinLine(
      `${prefix}/gate/filter`,
      fmtBool(ch.gate.filter.on),
      ch.gate.filter.type,
      fmtFloat(ch.gate.filter.f, 1)
    )
  );
  out.push(...writeDyn(prefix, ch.dyn));
  out.push(...writeEq4(prefix, ch.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(ch.insert.on), ch.insert.pos, fmtInt(ch.insert.sel)));
  out.push(...writeChannelMix(prefix, ch.mix));
  out.push(joinLine(`${prefix}/grp`, ch.grp.dca, ch.grp.mute));
  out.push(joinLine(`${prefix}/automix`, ch.automix.group, fmtSigned(ch.automix.weight, 1)));
  return out;
}

function writeAuxIn(a: AuxIn): string[] {
  const prefix = `/auxin/${pad2(a.index)}`;
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(a.config.name),
      fmtInt(a.config.icon),
      a.config.color,
      fmtInt(a.config.source)
    )
  );
  out.push(joinLine(`${prefix}/preamp`, fmtSigned(a.preamp.trim, 1), fmtBool(a.preamp.invert)));
  out.push(...writeEq4(prefix, a.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(a.insert.on), a.insert.pos, fmtInt(a.insert.sel)));
  out.push(...writeChannelMix(prefix, a.mix));
  out.push(joinLine(`${prefix}/grp`, a.grp.dca, a.grp.mute));
  return out;
}

function writeFxReturn(f: FxReturn): string[] {
  const prefix = `/fxrtn/${pad2(f.index)}`;
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(f.config.name),
      fmtInt(f.config.icon),
      f.config.color,
      fmtInt(f.config.source)
    )
  );
  out.push(...writeEq4(prefix, f.eq));
  out.push(...writeChannelMix(prefix, f.mix));
  out.push(joinLine(`${prefix}/grp`, f.grp.dca, f.grp.mute));
  return out;
}

function writeBus(b: Bus): string[] {
  const prefix = `/bus/${pad2(b.index)}`;
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(b.config.name),
      fmtInt(b.config.icon),
      b.config.color,
      fmtInt(b.config.source)
    )
  );
  out.push(...writeDyn(prefix, b.dyn));
  out.push(...writeEq4(prefix, b.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(b.insert.on), b.insert.pos, fmtInt(b.insert.sel)));
  out.push(joinLine(`${prefix}/mix/on`, fmtBool(b.mix.on)));
  out.push(joinLine(`${prefix}/mix/fader`, fmtFader(b.mix.fader)));
  out.push(joinLine(`${prefix}/mix/pan`, fmtSigned(b.mix.pan, 0)));
  out.push(joinLine(`${prefix}/mix/mono`, fmtBool(b.mix.mono)));
  out.push(joinLine(`${prefix}/mix/mlevel`, fmtFader(b.mix.mlevel)));
  for (let i = 1; i <= 6; i++) {
    const send = b.mix.sends[i];
    if (!send) continue;
    out.push(
      joinLine(
        `${prefix}/mix/${pad2(i)}`,
        fmtBool(send.on),
        fmtSigned(faderToDb(send.level), 1),
        send.tap
      )
    );
  }
  out.push(joinLine(`${prefix}/grp`, b.grp.dca, b.grp.mute));
  return out;
}

function writeMatrix(m: Matrix): string[] {
  const prefix = `/mtx/${pad2(m.index)}`;
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(m.config.name),
      fmtInt(m.config.icon),
      m.config.color,
      fmtInt(m.config.source)
    )
  );
  out.push(...writeDyn(prefix, m.dyn));
  out.push(...writeEq4(prefix, m.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(m.insert.on), m.insert.pos, fmtInt(m.insert.sel)));
  out.push(joinLine(`${prefix}/mix/on`, fmtBool(m.mix.on)));
  out.push(joinLine(`${prefix}/mix/fader`, fmtFader(m.mix.fader)));
  out.push(joinLine(`${prefix}/mix/pan`, fmtSigned(m.mix.pan, 0)));
  out.push(joinLine(`${prefix}/mix/mono`, fmtBool(m.mix.mono)));
  out.push(joinLine(`${prefix}/mix/mlevel`, fmtFader(m.mix.mlevel)));
  return out;
}

function writeMainStereo(s: MainStereo): string[] {
  const prefix = '/main/st';
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(s.config.name),
      fmtInt(s.config.icon),
      s.config.color,
      fmtInt(s.config.source)
    )
  );
  out.push(...writeDyn(prefix, s.dyn));
  out.push(...writeEq4(prefix, s.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(s.insert.on), s.insert.pos, fmtInt(s.insert.sel)));
  out.push(joinLine(`${prefix}/mix/on`, fmtBool(s.mix.on)));
  out.push(joinLine(`${prefix}/mix/fader`, fmtFader(s.mix.fader)));
  out.push(joinLine(`${prefix}/mix/pan`, fmtSigned(s.mix.pan, 0)));
  out.push(joinLine(`${prefix}/mix/mono`, fmtBool(s.mix.mono)));
  out.push(joinLine(`${prefix}/mix/mlevel`, fmtFader(s.mix.mlevel)));
  for (let i = 1; i <= 6; i++) {
    const send = s.mix.sends[i];
    if (!send) continue;
    out.push(
      joinLine(
        `${prefix}/mix/${pad2(i)}`,
        fmtBool(send.on),
        fmtSigned(faderToDb(send.level), 1),
        send.tap
      )
    );
  }
  return out;
}

function writeMainMono(m: MainMono): string[] {
  const prefix = '/main/m';
  const out: string[] = [];
  out.push(
    joinLine(
      `${prefix}/config`,
      fmtString(m.config.name),
      fmtInt(m.config.icon),
      m.config.color,
      fmtInt(m.config.source)
    )
  );
  out.push(...writeDyn(prefix, m.dyn));
  out.push(...writeEq4(prefix, m.eq));
  out.push(joinLine(`${prefix}/insert`, fmtBool(m.insert.on), m.insert.pos, fmtInt(m.insert.sel)));
  out.push(joinLine(`${prefix}/mix/on`, fmtBool(m.mix.on)));
  out.push(joinLine(`${prefix}/mix/fader`, fmtFader(m.mix.fader)));
  for (let i = 1; i <= 6; i++) {
    const send = m.mix.sends[i];
    if (!send) continue;
    out.push(
      joinLine(
        `${prefix}/mix/${pad2(i)}`,
        fmtBool(send.on),
        fmtSigned(faderToDb(send.level), 1),
        send.tap
      )
    );
  }
  return out;
}

function writeDca(d: DCA): string[] {
  const prefix = `/dca/${d.index}`;
  return [
    joinLine(`${prefix}/on`, fmtBool(d.on)),
    joinLine(`${prefix}/fader`, fmtFader(d.fader)),
    joinLine(
      `${prefix}/config`,
      fmtString(d.config.name),
      fmtInt(d.config.icon),
      d.config.color
    ),
  ];
}

function writeFx(f: FxRack): string[] {
  const prefix = `/fx/${f.index}`;
  const out: string[] = [];
  out.push(joinLine(`${prefix}/type`, f.type));
  out.push(joinLine(`${prefix}/source`, f.source));
  // Up to 64 raw params, but only emit non-default trailing values.
  let lastNonZero = -1;
  for (let i = 0; i < f.params.length; i++) if (f.params[i] !== 0) lastNonZero = i;
  for (let i = 0; i <= Math.max(lastNonZero, 7); i++) {
    out.push(joinLine(`${prefix}/par/${pad2(i + 1)}`, fmtFloat(f.params[i] ?? 0, 4)));
  }
  return out;
}

function writeOutputs(o: Outputs): string[] {
  const out: string[] = [];
  o.mains.forEach((x, i) => {
    out.push(
      joinLine(
        `/outputs/main/${pad2(i + 1)}`,
        fmtInt(x.src),
        x.pos,
        fmtBool(x.invert)
      )
    );
  });
  o.aux.forEach((x, i) => {
    out.push(
      joinLine(`/outputs/aux/${pad2(i + 1)}`, fmtInt(x.src), x.pos, fmtBool(x.invert))
    );
  });
  o.p16.forEach((x, i) => {
    out.push(
      joinLine(
        `/outputs/p16/${pad2(i + 1)}`,
        fmtInt(x.src),
        x.pos,
        fmtBool(x.invert),
        fmtBool(x.iso)
      )
    );
  });
  return out;
}

// ---------------------------------------------------------------------------
// Fader value <-> dB helpers
// ---------------------------------------------------------------------------

/**
 * The M32R fader range is 0.0 (-inf) to 1.0 (+10 dB).
 * We approximate the documented mapping; the actual console uses a piecewise
 * curve but this approximation is close enough for sends written in dB form.
 */
export function faderToDb(fader: number): number {
  if (fader <= 0) return -90;
  // Approximate piecewise: 0.75 = 0 dB, 1.0 = +10 dB, 0.5 = -10 dB, 0.25 = -30 dB
  // Use linear interpolation across breakpoints.
  const points: Array<[number, number]> = [
    [0.0, -90],
    [0.0625, -60],
    [0.1875, -30],
    [0.375, -20],
    [0.5, -10],
    [0.625, -5],
    [0.75, 0],
    [0.875, 5],
    [1.0, 10],
  ];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (fader <= x2) {
      const t = (fader - x1) / (x2 - x1);
      return y1 + (y2 - y1) * t;
    }
  }
  return 10;
}

export function dbToFader(db: number): number {
  if (db <= -90) return 0;
  const points: Array<[number, number]> = [
    [-90, 0.0],
    [-60, 0.0625],
    [-30, 0.1875],
    [-20, 0.375],
    [-10, 0.5],
    [-5, 0.625],
    [0, 0.75],
    [5, 0.875],
    [10, 1.0],
  ];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    if (db <= x2) {
      const t = (db - x1) / (x2 - x1);
      return y1 + (y2 - y1) * t;
    }
  }
  return 1.0;
}

// ---------------------------------------------------------------------------
// Public writer entry point
// ---------------------------------------------------------------------------

export function writeScene(
  scene: Scene,
  registry: FirmwareRegistry = DEFAULT_REGISTRY
): string {
  const rawLines: string[] = [];
  rawLines.push(makeHeader(scene.meta.name, scene.meta.note, registry.headerVersion));
  rawLines.push(...writeConfig(scene.config));
  rawLines.push(...writeHeadamps(scene));
  for (const ch of scene.channels) rawLines.push(...writeChannel(ch));
  for (const a of scene.auxIns) rawLines.push(...writeAuxIn(a));
  for (const f of scene.fxReturns) rawLines.push(...writeFxReturn(f));
  for (const b of scene.buses) rawLines.push(...writeBus(b));
  for (const m of scene.matrices) rawLines.push(...writeMatrix(m));
  rawLines.push(...writeMainStereo(scene.main.st));
  rawLines.push(...writeMainMono(scene.main.m));
  for (const d of scene.dcas) rawLines.push(...writeDca(d));
  for (const f of scene.fxRacks) rawLines.push(...writeFx(f));
  rawLines.push(...writeOutputs(scene.outputs));

  // Append passthrough lines that the parser stored verbatim — keyed by path
  // for stable ordering.
  const passthroughKeys = Object.keys(scene.passthrough).sort();
  for (const key of passthroughKeys) {
    rawLines.push(scene.passthrough[key]);
  }

  // Apply the firmware registry's emit-skip filter. Header lines (those
  // not starting with '/') are always emitted — only OSC-addressed lines
  // are eligible for omission. This is the seam where a future M32R 3.x
  // registry would prune nodes that the older firmware didn't accept.
  const lines = registry.omitOnEmit
    ? rawLines.filter((line) => {
        if (!line.startsWith('/')) return true;
        const space = line.indexOf(' ');
        const path = space === -1 ? line : line.slice(0, space);
        return !registry.omitOnEmit!(path);
      })
    : rawLines;

  return lines.join('\n') + '\n';
}
