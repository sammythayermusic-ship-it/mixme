// Domain-aware scene diff.
//
// Produces a human-readable comparison between two Scene objects, grouped by
// mixer element (Channel 3, Bus 5, Main LR, etc.) with friendly field labels
// and decibel / hertz / millisecond formatting where appropriate.
//
// Used by the Diff/Compare view to answer "what did I change?" — the most
// common engineer-side question that the M32R hardware can't answer for you.
//
// Design notes:
//   - We deliberately walk known fields rather than doing a generic deep-diff
//     and translating paths post-hoc. The walk is verbose but the labels are
//     hand-tuned and the output is consistent.
//   - Float tolerance is FLOAT_EPS (1e-3) — both fader values and dB values
//     are stored as floats so a strict `!==` would surface trivial noise.
//   - Sends to buses / matrices are listed only when on/off or level differ
//     to keep output terse on typical compares.

import type {
  AuxIn,
  Bus,
  Channel,
  ChannelMix,
  ChannelMixSend,
  ColorCode,
  ConfigBlock,
  DCA,
  DynBlock,
  EqBlock,
  FxRack,
  FxReturn,
  GateBlock,
  MainMono,
  MainStereo,
  Matrix,
  Outputs,
  RecallFilter,
  Scene,
} from '../types/scene';
import { applyRecallFilter } from './recallFilter';
import { faderToDb } from './writer';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface DiffEntry {
  /** Category bucket the entry belongs to, e.g. "Channel 3 — Kick". */
  category: string;
  /** Element kind, used for filtering: 'channel' | 'auxin' | 'fxrtn' | 'bus' | … */
  kind: DiffKind;
  /** Sort index within a category — preserves canonical ordering. */
  order: number;
  /** Friendly field label, e.g. "Fader", "EQ Band 2 freq". */
  field: string;
  /** Pre-formatted before / after strings (UI-ready). */
  before: string;
  after: string;
}

export type DiffKind =
  | 'meta'
  | 'channel'
  | 'auxin'
  | 'fxrtn'
  | 'bus'
  | 'matrix'
  | 'main'
  | 'dca'
  | 'fx'
  | 'outputs'
  | 'config';

export interface DiffCategoryGroup {
  category: string;
  kind: DiffKind;
  entries: DiffEntry[];
}

export interface DiffSummary {
  identical: boolean;
  total: number;
  byCategory: DiffCategoryGroup[];
  /** Counts per kind — handy for the filter chips in the UI. */
  byKind: Record<DiffKind, number>;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const FLOAT_EPS = 1e-3;

function approxEq(a: number, b: number): boolean {
  return Math.abs(a - b) < FLOAT_EPS;
}

function fmtDb(fader: number): string {
  const db = faderToDb(fader);
  if (db <= -89.5) return '−∞ dB';
  return (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
}

function fmtPan(pan: number): string {
  if (Math.abs(pan) < 0.5) return 'C';
  return (pan > 0 ? 'R' : 'L') + Math.abs(Math.round(pan));
}

function fmtFreq(hz: number): string {
  if (hz >= 1000) return (hz / 1000).toFixed(hz >= 10000 ? 0 : 2) + ' kHz';
  return Math.round(hz) + ' Hz';
}

function fmtMs(ms: number): string {
  if (ms < 10) return ms.toFixed(2) + ' ms';
  if (ms < 100) return ms.toFixed(1) + ' ms';
  return Math.round(ms) + ' ms';
}

function fmtSignedDb(db: number): string {
  return (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
}

function fmtOnOff(on: boolean): string {
  return on ? 'on' : 'off';
}

function fmtMute(mixOn: boolean): string {
  return mixOn ? 'unmuted' : 'muted';
}

function fmtColor(c: ColorCode): string {
  return c;
}

/**
 * Resolve a numeric channel-input source code to the same label used by the
 * Sheet view. Kept local to avoid coupling the diff to UI code.
 */
function fmtSource(id: number): string {
  if (id === 0) return 'OFF';
  if (id >= 1 && id <= 32) return `LOC ${String(id).padStart(2, '0')}`;
  if (id >= 33 && id <= 48) return `A50A ${id - 32}`;
  if (id >= 49 && id <= 64) return `A50B ${id - 48}`;
  if (id >= 65 && id <= 96) return `CARD ${id - 64}`;
  return `#${id}`;
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

class Builder {
  entries: DiffEntry[] = [];
  private orderCounter = 0;

  /** Push if `before` and `after` differ. Strings are compared exactly. */
  push(category: string, kind: DiffKind, field: string, before: string, after: string) {
    if (before === after) return;
    this.entries.push({
      category,
      kind,
      order: this.orderCounter++,
      field,
      before,
      after,
    });
  }

  /** Convenience wrappers for common types. */
  bool(category: string, kind: DiffKind, field: string, a: boolean, b: boolean, on = 'on', off = 'off') {
    if (a !== b) this.push(category, kind, field, a ? on : off, b ? on : off);
  }
  num(category: string, kind: DiffKind, field: string, a: number, b: number, fmt: (n: number) => string) {
    if (!approxEq(a, b)) this.push(category, kind, field, fmt(a), fmt(b));
  }
  str(category: string, kind: DiffKind, field: string, a: string, b: string) {
    if (a !== b) this.push(category, kind, field, a, b);
  }
}

// ---------------------------------------------------------------------------
// Block-level comparators
// ---------------------------------------------------------------------------

function compareEq(b: Builder, cat: string, kind: DiffKind, a: EqBlock, c: EqBlock, prefix = 'EQ') {
  b.bool(cat, kind, prefix, a.on, c.on);
  for (let i = 0; i < 4; i++) {
    const ba = a.bands[i];
    const bb = c.bands[i];
    if (!ba || !bb) continue;
    if (ba.type !== bb.type) b.push(cat, kind, `${prefix} band ${i + 1} type`, ba.type, bb.type);
    if (!approxEq(ba.f, bb.f)) b.push(cat, kind, `${prefix} band ${i + 1} freq`, fmtFreq(ba.f), fmtFreq(bb.f));
    if (!approxEq(ba.g, bb.g)) b.push(cat, kind, `${prefix} band ${i + 1} gain`, fmtSignedDb(ba.g), fmtSignedDb(bb.g));
    if (!approxEq(ba.q, bb.q)) b.push(cat, kind, `${prefix} band ${i + 1} Q`, ba.q.toFixed(2), bb.q.toFixed(2));
  }
}

function compareDyn(b: Builder, cat: string, kind: DiffKind, a: DynBlock, c: DynBlock) {
  b.bool(cat, kind, 'Dyn', a.on, c.on);
  if (a.mode !== c.mode) b.push(cat, kind, 'Dyn mode', a.mode, c.mode);
  if (a.det !== c.det) b.push(cat, kind, 'Dyn detect', a.det, c.det);
  if (a.env !== c.env) b.push(cat, kind, 'Dyn envelope', a.env, c.env);
  if (!approxEq(a.thr, c.thr)) b.push(cat, kind, 'Dyn threshold', fmtSignedDb(a.thr), fmtSignedDb(c.thr));
  if (a.ratio !== c.ratio) b.push(cat, kind, 'Dyn ratio', a.ratio, c.ratio);
  if (!approxEq(a.knee, c.knee)) b.push(cat, kind, 'Dyn knee', a.knee.toFixed(1), c.knee.toFixed(1));
  if (!approxEq(a.mgain, c.mgain)) b.push(cat, kind, 'Dyn makeup', fmtSignedDb(a.mgain), fmtSignedDb(c.mgain));
  if (!approxEq(a.attack, c.attack)) b.push(cat, kind, 'Dyn attack', fmtMs(a.attack), fmtMs(c.attack));
  if (!approxEq(a.hold, c.hold)) b.push(cat, kind, 'Dyn hold', fmtMs(a.hold), fmtMs(c.hold));
  if (!approxEq(a.release, c.release)) b.push(cat, kind, 'Dyn release', fmtMs(a.release), fmtMs(c.release));
  if (a.pos !== c.pos) b.push(cat, kind, 'Dyn position', a.pos, c.pos);
  if (a.keysrc !== c.keysrc) b.push(cat, kind, 'Dyn key src', String(a.keysrc), String(c.keysrc));
  if (!approxEq(a.mix, c.mix)) b.push(cat, kind, 'Dyn mix', a.mix.toFixed(0) + '%', c.mix.toFixed(0) + '%');
  // Side-chain filter — terse: only flag on/off and the freq+type when on.
  if (a.filter.on !== c.filter.on) b.bool(cat, kind, 'Dyn SC filter', a.filter.on, c.filter.on);
  if (a.filter.type !== c.filter.type) b.push(cat, kind, 'Dyn SC type', a.filter.type, c.filter.type);
  if (!approxEq(a.filter.f, c.filter.f)) b.push(cat, kind, 'Dyn SC freq', fmtFreq(a.filter.f), fmtFreq(c.filter.f));
}

function compareGate(b: Builder, cat: string, kind: DiffKind, a: GateBlock, c: GateBlock) {
  b.bool(cat, kind, 'Gate', a.on, c.on);
  if (a.mode !== c.mode) b.push(cat, kind, 'Gate mode', a.mode, c.mode);
  if (!approxEq(a.thr, c.thr)) b.push(cat, kind, 'Gate threshold', fmtSignedDb(a.thr), fmtSignedDb(c.thr));
  if (!approxEq(a.range, c.range)) b.push(cat, kind, 'Gate range', a.range.toFixed(1) + ' dB', c.range.toFixed(1) + ' dB');
  if (!approxEq(a.attack, c.attack)) b.push(cat, kind, 'Gate attack', fmtMs(a.attack), fmtMs(c.attack));
  if (!approxEq(a.hold, c.hold)) b.push(cat, kind, 'Gate hold', fmtMs(a.hold), fmtMs(c.hold));
  if (!approxEq(a.release, c.release)) b.push(cat, kind, 'Gate release', fmtMs(a.release), fmtMs(c.release));
  if (a.keysrc !== c.keysrc) b.push(cat, kind, 'Gate key src', String(a.keysrc), String(c.keysrc));
  if (a.filter.on !== c.filter.on) b.bool(cat, kind, 'Gate SC filter', a.filter.on, c.filter.on);
  if (a.filter.type !== c.filter.type) b.push(cat, kind, 'Gate SC type', a.filter.type, c.filter.type);
  if (!approxEq(a.filter.f, c.filter.f)) b.push(cat, kind, 'Gate SC freq', fmtFreq(a.filter.f), fmtFreq(c.filter.f));
}

function compareSends(
  b: Builder,
  cat: string,
  kind: DiffKind,
  a: ChannelMixSend[],
  c: ChannelMixSend[],
  busLabel: (i: number) => string
) {
  // Sends are 1-indexed in our model with an unused slot 0.
  for (let i = 1; i < Math.max(a.length, c.length); i++) {
    const sa = a[i];
    const sc = c[i];
    if (!sa || !sc) continue;
    const tag = busLabel(i);
    if (sa.on !== sc.on) b.push(cat, kind, `Send ${tag}`, sa.on ? 'on' : 'off', sc.on ? 'on' : 'off');
    if (!approxEq(sa.level, sc.level)) {
      b.push(cat, kind, `Send ${tag} level`, fmtDb(sa.level), fmtDb(sc.level));
    }
    if (!approxEq(sa.pan, sc.pan)) b.push(cat, kind, `Send ${tag} pan`, fmtPan(sa.pan), fmtPan(sc.pan));
    if (sa.tap !== sc.tap) b.push(cat, kind, `Send ${tag} tap`, sa.tap, sc.tap);
    if (sa.panFollow !== sc.panFollow) b.bool(cat, kind, `Send ${tag} pan-follow`, sa.panFollow, sc.panFollow);
  }
}

// ---------------------------------------------------------------------------
// Top-level element comparators
// ---------------------------------------------------------------------------

function categoryForChannel(c: Channel): string {
  const name = c.config.name?.trim();
  return name ? `Channel ${c.index} — ${name}` : `Channel ${c.index}`;
}

function compareChannel(b: Builder, a: Channel, c: Channel) {
  // Use the *after* category label (post-edit) so renames don't fragment the
  // group across two buckets.
  const cat = categoryForChannel(c);
  const kind: DiffKind = 'channel';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.icon !== c.config.icon) b.push(cat, kind, 'Icon', String(a.config.icon), String(c.config.icon));
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', fmtColor(a.config.color), fmtColor(c.config.color));
  if (a.config.source !== c.config.source) b.push(cat, kind, 'Source', fmtSource(a.config.source), fmtSource(c.config.source));
  // Mix
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  if (a.mix.mono !== c.mix.mono) b.bool(cat, kind, 'Mono', a.mix.mono, c.mix.mono);
  if (!approxEq(a.mix.mlevel, c.mix.mlevel)) b.push(cat, kind, 'Mono level', fmtDb(a.mix.mlevel), fmtDb(c.mix.mlevel));
  // Preamp
  if (!approxEq(a.preamp.trim, c.preamp.trim)) b.push(cat, kind, 'Trim', fmtSignedDb(a.preamp.trim), fmtSignedDb(c.preamp.trim));
  if (a.preamp.invert !== c.preamp.invert) b.bool(cat, kind, 'Polarity invert', a.preamp.invert, c.preamp.invert);
  if (a.preamp.hpon !== c.preamp.hpon) b.bool(cat, kind, 'HPF', a.preamp.hpon, c.preamp.hpon);
  if (a.preamp.hpslope !== c.preamp.hpslope) b.push(cat, kind, 'HPF slope', a.preamp.hpslope, c.preamp.hpslope);
  if (!approxEq(a.preamp.hpf, c.preamp.hpf)) b.push(cat, kind, 'HPF freq', fmtFreq(a.preamp.hpf), fmtFreq(c.preamp.hpf));
  // Delay
  if (a.delay.on !== c.delay.on) b.bool(cat, kind, 'Delay', a.delay.on, c.delay.on);
  if (!approxEq(a.delay.time, c.delay.time)) b.push(cat, kind, 'Delay time', fmtMs(a.delay.time), fmtMs(c.delay.time));
  // Insert
  if (a.insert.on !== c.insert.on) b.bool(cat, kind, 'Insert', a.insert.on, c.insert.on);
  if (a.insert.pos !== c.insert.pos) b.push(cat, kind, 'Insert pos', a.insert.pos, c.insert.pos);
  if (a.insert.sel !== c.insert.sel) b.push(cat, kind, 'Insert FX', String(a.insert.sel), String(c.insert.sel));
  // Blocks
  compareGate(b, cat, kind, a.gate, c.gate);
  compareDyn(b, cat, kind, a.dyn, c.dyn);
  compareEq(b, cat, kind, a.eq, c.eq);
  compareSends(b, cat, kind, a.mix.sends, c.mix.sends, (i) => `→ Bus ${i}`);
  // Groups
  if (a.grp.dca !== c.grp.dca) b.push(cat, kind, 'DCA assign', bitsHuman(a.grp.dca, 8), bitsHuman(c.grp.dca, 8));
  if (a.grp.mute !== c.grp.mute) b.push(cat, kind, 'Mute group', bitsHuman(a.grp.mute, 6), bitsHuman(c.grp.mute, 6));
  // Automix
  if (a.automix.group !== c.automix.group) b.push(cat, kind, 'Automix grp', a.automix.group, c.automix.group);
  if (!approxEq(a.automix.weight, c.automix.weight)) b.push(cat, kind, 'Automix weight', fmtSignedDb(a.automix.weight), fmtSignedDb(c.automix.weight));
}

function compareAuxIn(b: Builder, a: AuxIn, c: AuxIn) {
  const cat = c.config.name ? `Aux In ${c.index} — ${c.config.name}` : `Aux In ${c.index}`;
  const kind: DiffKind = 'auxin';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', a.config.color, c.config.color);
  if (a.config.source !== c.config.source) b.push(cat, kind, 'Source', fmtSource(a.config.source), fmtSource(c.config.source));
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  if (!approxEq(a.preamp.trim, c.preamp.trim)) b.push(cat, kind, 'Trim', fmtSignedDb(a.preamp.trim), fmtSignedDb(c.preamp.trim));
  if (a.preamp.invert !== c.preamp.invert) b.bool(cat, kind, 'Polarity invert', a.preamp.invert, c.preamp.invert);
  compareEq(b, cat, kind, a.eq, c.eq);
  compareSends(b, cat, kind, a.mix.sends, c.mix.sends, (i) => `→ Bus ${i}`);
  if (a.grp.dca !== c.grp.dca) b.push(cat, kind, 'DCA assign', bitsHuman(a.grp.dca, 8), bitsHuman(c.grp.dca, 8));
  if (a.grp.mute !== c.grp.mute) b.push(cat, kind, 'Mute group', bitsHuman(a.grp.mute, 6), bitsHuman(c.grp.mute, 6));
}

function compareFxRtn(b: Builder, a: FxReturn, c: FxReturn) {
  const cat = c.config.name ? `FX Rtn ${c.index} — ${c.config.name}` : `FX Rtn ${c.index}`;
  const kind: DiffKind = 'fxrtn';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', a.config.color, c.config.color);
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  compareEq(b, cat, kind, a.eq, c.eq);
  compareSends(b, cat, kind, a.mix.sends, c.mix.sends, (i) => `→ Bus ${i}`);
  if (a.grp.dca !== c.grp.dca) b.push(cat, kind, 'DCA assign', bitsHuman(a.grp.dca, 8), bitsHuman(c.grp.dca, 8));
  if (a.grp.mute !== c.grp.mute) b.push(cat, kind, 'Mute group', bitsHuman(a.grp.mute, 6), bitsHuman(c.grp.mute, 6));
}

function compareBus(b: Builder, a: Bus, c: Bus) {
  const cat = c.config.name ? `Bus ${c.index} — ${c.config.name}` : `Bus ${c.index}`;
  const kind: DiffKind = 'bus';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', a.config.color, c.config.color);
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  compareEq(b, cat, kind, a.eq, c.eq);
  compareDyn(b, cat, kind, a.dyn, c.dyn);
  // Bus → matrix sends.
  for (let i = 1; i < Math.max(a.mix.sends.length, c.mix.sends.length); i++) {
    const sa = a.mix.sends[i];
    const sc = c.mix.sends[i];
    if (!sa || !sc) continue;
    if (sa.on !== sc.on) b.push(cat, kind, `→ MTX ${i}`, sa.on ? 'on' : 'off', sc.on ? 'on' : 'off');
    if (!approxEq(sa.level, sc.level)) b.push(cat, kind, `→ MTX ${i} level`, fmtDb(sa.level), fmtDb(sc.level));
    if (sa.tap !== sc.tap) b.push(cat, kind, `→ MTX ${i} tap`, sa.tap, sc.tap);
  }
  if (a.grp.dca !== c.grp.dca) b.push(cat, kind, 'DCA assign', bitsHuman(a.grp.dca, 8), bitsHuman(c.grp.dca, 8));
  if (a.grp.mute !== c.grp.mute) b.push(cat, kind, 'Mute group', bitsHuman(a.grp.mute, 6), bitsHuman(c.grp.mute, 6));
}

function compareMatrix(b: Builder, a: Matrix, c: Matrix) {
  const cat = c.config.name ? `Matrix ${c.index} — ${c.config.name}` : `Matrix ${c.index}`;
  const kind: DiffKind = 'matrix';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', a.config.color, c.config.color);
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  compareEq(b, cat, kind, a.eq, c.eq);
  compareDyn(b, cat, kind, a.dyn, c.dyn);
}

function compareMainSt(b: Builder, a: MainStereo, c: MainStereo) {
  const cat = 'Main LR';
  const kind: DiffKind = 'main';
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  if (!approxEq(a.mix.pan, c.mix.pan)) b.push(cat, kind, 'Pan', fmtPan(a.mix.pan), fmtPan(c.mix.pan));
  compareEq(b, cat, kind, a.eq, c.eq);
  compareDyn(b, cat, kind, a.dyn, c.dyn);
}

function compareMainM(b: Builder, a: MainMono, c: MainMono) {
  const cat = 'Main Mono';
  const kind: DiffKind = 'main';
  if (a.mix.on !== c.mix.on) b.push(cat, kind, 'Mute', fmtMute(a.mix.on), fmtMute(c.mix.on));
  if (!approxEq(a.mix.fader, c.mix.fader)) b.push(cat, kind, 'Fader', fmtDb(a.mix.fader), fmtDb(c.mix.fader));
  compareEq(b, cat, kind, a.eq, c.eq);
  compareDyn(b, cat, kind, a.dyn, c.dyn);
}

function compareDca(b: Builder, a: DCA, c: DCA) {
  const cat = c.config.name ? `DCA ${c.index} — ${c.config.name}` : `DCA ${c.index}`;
  const kind: DiffKind = 'dca';
  b.str(cat, kind, 'Name', a.config.name, c.config.name);
  if (a.config.color !== c.config.color) b.push(cat, kind, 'Color', a.config.color, c.config.color);
  if (a.on !== c.on) b.bool(cat, kind, 'On', a.on, c.on);
  if (!approxEq(a.fader, c.fader)) b.push(cat, kind, 'Fader', fmtDb(a.fader), fmtDb(c.fader));
}

function compareFx(b: Builder, a: FxRack, c: FxRack) {
  const cat = `FX Rack ${c.index}`;
  const kind: DiffKind = 'fx';
  if (a.type !== c.type) b.push(cat, kind, 'Algorithm', a.type, c.type);
  if (a.source !== c.source) b.push(cat, kind, 'Source', a.source, c.source);
  // Compare params element-by-element with tolerance — common case is a few
  // knobs were tweaked, not the whole array.
  const max = Math.max(a.params.length, c.params.length);
  for (let i = 0; i < max; i++) {
    const va = a.params[i] ?? 0;
    const vb = c.params[i] ?? 0;
    if (!approxEq(va, vb)) b.push(cat, kind, `Param ${i + 1}`, va.toFixed(3), vb.toFixed(3));
  }
}

function compareOutputs(b: Builder, a: Outputs, c: Outputs) {
  const cat = 'Outputs';
  const kind: DiffKind = 'outputs';
  for (let i = 0; i < Math.max(a.mains.length, c.mains.length); i++) {
    const ma = a.mains[i];
    const mc = c.mains[i];
    if (!ma || !mc) continue;
    if (ma.src !== mc.src) b.push(cat, kind, `Main out ${i + 1} src`, fmtSource(ma.src), fmtSource(mc.src));
    if (ma.pos !== mc.pos) b.push(cat, kind, `Main out ${i + 1} tap`, ma.pos, mc.pos);
    if (ma.invert !== mc.invert) b.bool(cat, kind, `Main out ${i + 1} invert`, ma.invert, mc.invert);
  }
  for (let i = 0; i < Math.max(a.aux.length, c.aux.length); i++) {
    const ma = a.aux[i];
    const mc = c.aux[i];
    if (!ma || !mc) continue;
    if (ma.src !== mc.src) b.push(cat, kind, `Aux out ${i + 1} src`, fmtSource(ma.src), fmtSource(mc.src));
    if (ma.pos !== mc.pos) b.push(cat, kind, `Aux out ${i + 1} tap`, ma.pos, mc.pos);
    if (ma.invert !== mc.invert) b.bool(cat, kind, `Aux out ${i + 1} invert`, ma.invert, mc.invert);
  }
  for (let i = 0; i < Math.max(a.p16.length, c.p16.length); i++) {
    const ma = a.p16[i];
    const mc = c.p16[i];
    if (!ma || !mc) continue;
    if (ma.src !== mc.src) b.push(cat, kind, `P16 ${i + 1} src`, fmtSource(ma.src), fmtSource(mc.src));
    if (ma.pos !== mc.pos) b.push(cat, kind, `P16 ${i + 1} tap`, ma.pos, mc.pos);
    if (ma.invert !== mc.invert) b.bool(cat, kind, `P16 ${i + 1} invert`, ma.invert, mc.invert);
    if (ma.iso !== mc.iso) b.bool(cat, kind, `P16 ${i + 1} iso`, ma.iso, mc.iso);
  }
}

function compareConfig(b: Builder, a: ConfigBlock, c: ConfigBlock) {
  const cat = 'Setup / Config';
  const kind: DiffKind = 'config';
  if (a.chlink !== c.chlink) b.push(cat, kind, 'Channel link', a.chlink, c.chlink);
  if (a.auxlink !== c.auxlink) b.push(cat, kind, 'Aux link', a.auxlink, c.auxlink);
  if (a.fxlink !== c.fxlink) b.push(cat, kind, 'FX link', a.fxlink, c.fxlink);
  if (a.buslink !== c.buslink) b.push(cat, kind, 'Bus link', a.buslink, c.buslink);
  if (a.mtxlink !== c.mtxlink) b.push(cat, kind, 'Matrix link', a.mtxlink, c.mtxlink);
  for (let i = 0; i < 6; i++) {
    if (a.mute[i] !== c.mute[i]) b.bool(cat, kind, `Mute group ${i + 1}`, a.mute[i], c.mute[i]);
  }
  if (a.linkcfg.hadly !== c.linkcfg.hadly) b.bool(cat, kind, 'Link: HA + delay', a.linkcfg.hadly, c.linkcfg.hadly);
  if (a.linkcfg.eq !== c.linkcfg.eq) b.bool(cat, kind, 'Link: EQ', a.linkcfg.eq, c.linkcfg.eq);
  if (a.linkcfg.dyn !== c.linkcfg.dyn) b.bool(cat, kind, 'Link: Dyn', a.linkcfg.dyn, c.linkcfg.dyn);
  if (a.linkcfg.fdrmt !== c.linkcfg.fdrmt) b.bool(cat, kind, 'Link: Fader/Mute', a.linkcfg.fdrmt, c.linkcfg.fdrmt);
  if (a.mono.mode !== c.mono.mode) b.push(cat, kind, 'Mono mode', a.mono.mode, c.mono.mode);
  if (a.mono.link !== c.mono.link) b.bool(cat, kind, 'Mono link', a.mono.link, c.mono.link);
  if (a.solo.source !== c.solo.source) b.push(cat, kind, 'Solo source', a.solo.source, c.solo.source);
  if (a.solo.chmode !== c.solo.chmode) b.push(cat, kind, 'Solo ch mode', a.solo.chmode, c.solo.chmode);
  if (a.solo.busmode !== c.solo.busmode) b.push(cat, kind, 'Solo bus mode', a.solo.busmode, c.solo.busmode);
  if (a.solo.dcamode !== c.solo.dcamode) b.push(cat, kind, 'Solo DCA mode', a.solo.dcamode, c.solo.dcamode);
  if (a.solo.dim !== c.solo.dim) b.bool(cat, kind, 'Solo dim', a.solo.dim, c.solo.dim);
  if (!approxEq(a.solo.dimatt, c.solo.dimatt)) b.push(cat, kind, 'Solo dim att', fmtSignedDb(a.solo.dimatt), fmtSignedDb(c.solo.dimatt));
  if (a.solo.mono !== c.solo.mono) b.bool(cat, kind, 'Solo mono', a.solo.mono, c.solo.mono);
  if (a.osc.type !== c.osc.type) b.push(cat, kind, 'Osc type', a.osc.type, c.osc.type);
  if (a.osc.dest !== c.osc.dest) b.push(cat, kind, 'Osc dest', String(a.osc.dest), String(c.osc.dest));
  if (a.amixenable !== c.amixenable) b.bool(cat, kind, 'Automix enable', a.amixenable, c.amixenable);
}

// ---------------------------------------------------------------------------
// Bitfield → human label helper
// ---------------------------------------------------------------------------

function bitsHuman(bits: string, len: number): string {
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    if (bits.charAt(i) === '1') out.push(String(i + 1));
  }
  return out.length ? `{${out.join(',')}}` : '∅';
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Compare two scenes and return a structured diff. The before/after distinction
 * is "scene A as before, scene B as after"; if you want the inverse, swap the
 * arguments at the call site.
 */
export function diffScenes(a: Scene, c: Scene): DiffSummary {
  const b = new Builder();

  // Meta — name and note are operator-visible, so include them.
  b.str('Scene metadata', 'meta', 'Name', a.meta.name, c.meta.name);
  b.str('Scene metadata', 'meta', 'Note', a.meta.note, c.meta.note);
  if (a.meta.slot !== c.meta.slot) b.push('Scene metadata', 'meta', 'Slot', String(a.meta.slot), String(c.meta.slot));

  // Headamps — each entry is { gain, phantom, src }, indexed 0..127.
  for (let i = 0; i < Math.max(a.headamps?.length ?? 0, c.headamps?.length ?? 0); i++) {
    const ha = a.headamps?.[i];
    const hc = c.headamps?.[i];
    if (!ha || !hc) continue;
    const cat = `Headamp ${String(i).padStart(3, '0')}`;
    const kind: DiffKind = 'config';
    if (!approxEq(ha.gain, hc.gain)) b.push(cat, kind, 'Gain', fmtSignedDb(ha.gain), fmtSignedDb(hc.gain));
    if (ha.phantom !== hc.phantom) b.bool(cat, kind, '+48V', ha.phantom, hc.phantom);
  }

  // Channels
  for (let i = 0; i < 32; i++) {
    const ca = a.channels[i];
    const cc = c.channels[i];
    if (!ca || !cc) continue;
    compareChannel(b, ca, cc);
  }
  // Aux ins
  for (let i = 0; i < 8; i++) {
    const ca = a.auxIns[i];
    const cc = c.auxIns[i];
    if (!ca || !cc) continue;
    compareAuxIn(b, ca, cc);
  }
  // FX returns
  for (let i = 0; i < 8; i++) {
    const ca = a.fxReturns[i];
    const cc = c.fxReturns[i];
    if (!ca || !cc) continue;
    compareFxRtn(b, ca, cc);
  }
  // Buses
  for (let i = 0; i < 16; i++) {
    const ca = a.buses[i];
    const cc = c.buses[i];
    if (!ca || !cc) continue;
    compareBus(b, ca, cc);
  }
  // Matrices
  for (let i = 0; i < 6; i++) {
    const ca = a.matrices[i];
    const cc = c.matrices[i];
    if (!ca || !cc) continue;
    compareMatrix(b, ca, cc);
  }
  // Mains
  if (a.main?.st && c.main?.st) compareMainSt(b, a.main.st, c.main.st);
  if (a.main?.m && c.main?.m) compareMainM(b, a.main.m, c.main.m);
  // DCAs
  for (let i = 0; i < 8; i++) {
    const ca = a.dcas[i];
    const cc = c.dcas[i];
    if (!ca || !cc) continue;
    compareDca(b, ca, cc);
  }
  // FX racks
  for (let i = 0; i < 8; i++) {
    const ca = a.fxRacks[i];
    const cc = c.fxRacks[i];
    if (!ca || !cc) continue;
    compareFx(b, ca, cc);
  }
  // Outputs
  if (a.outputs && c.outputs) compareOutputs(b, a.outputs, c.outputs);
  // Setup / config
  if (a.config && c.config) compareConfig(b, a.config, c.config);

  // Group by category, preserving insertion order.
  const groups = new Map<string, DiffCategoryGroup>();
  const byKind: Record<DiffKind, number> = {
    meta: 0, channel: 0, auxin: 0, fxrtn: 0, bus: 0, matrix: 0,
    main: 0, dca: 0, fx: 0, outputs: 0, config: 0,
  };
  for (const e of b.entries) {
    let g = groups.get(e.category);
    if (!g) {
      g = { category: e.category, kind: e.kind, entries: [] };
      groups.set(e.category, g);
    }
    g.entries.push(e);
    byKind[e.kind] += 1;
  }

  return {
    identical: b.entries.length === 0,
    total: b.entries.length,
    byCategory: Array.from(groups.values()),
    byKind,
  };
}

/**
 * Preview what a `recallSlot(target)` would actually change in the live edit
 * buffer, accounting for the current recall filter (safes). The returned
 * DiffSummary uses `before = current edit buffer`, `after = what would replace
 * it after the filter merge`. An `identical` summary means the recall would
 * be a no-op on the live state — every change in `target` was either already
 * matched or fully masked by safes.
 *
 * Pure of `Date.now`, store, and DOM. Composes `applyRecallFilter` and
 * `diffScenes`; the helper exists so callers (and smoke tests) have one
 * stable API to lean on rather than reaching for the composition every time.
 *
 * Note: meta (slot/name/note) is included in the diff because operator-visible
 * fields belong in the preview — recalling a slot does carry its meta forward.
 */
export function previewRecall(
  target: Scene,
  current: Scene,
  filter: RecallFilter
): DiffSummary {
  const merged = applyRecallFilter(target, current, filter);
  // Mirror the meta-stamp the store applies inside recallSlot, so the
  // preview matches what the operator will actually see post-recall.
  merged.meta = { ...target.meta };
  return diffScenes(current, merged);
}
