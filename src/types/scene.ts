// MixMe scene state types.
//
// The shape of this tree mirrors the M32R / X32 OSC node hierarchy 1:1, so the
// parser, writer, and UI all speak the same vocabulary. When the writer walks
// the tree it produces lines like:
//   /ch/01/mix/fader 0.7500
// matching the documented .scn format described in the unofficial X32/M32 OSC
// protocol manual.

// ---------------------------------------------------------------------------
// Primitive value types
// ---------------------------------------------------------------------------

/** Scaled fader value: 0.0 = -inf, 0.75 = 0 dB, 1.0 = +10 dB (M32R convention). */
export type FaderValue = number;

/** OSC values that may be encountered in a .scn file. */
export type OscValue = string | number | boolean | OscValue[];

/** Channel scribble strip color codes (M32R supports these named values). */
export type ColorCode =
  | 'OFF'
  | 'RD'
  | 'GN'
  | 'YE'
  | 'BL'
  | 'MG'
  | 'CY'
  | 'WH'
  | 'OFFi'
  | 'RDi'
  | 'GNi'
  | 'YEi'
  | 'BLi'
  | 'MGi'
  | 'CYi'
  | 'WHi';

// ---------------------------------------------------------------------------
// Channel processing blocks
// ---------------------------------------------------------------------------

export interface ChannelConfigBlock {
  /** Up to 12 chars in M32R scribble strips. */
  name: string;
  icon: number; // 1..74
  color: ColorCode;
  source: number; // 0..63 (0 = OFF, 1..32 = local in, 33+ = card/AES50)
}

export interface PreampBlock {
  trim: number; // dB, -18..18
  invert: boolean;
  hpon: boolean;
  hpslope: 'OFF' | '12' | '18' | '24'; // dB/oct
  hpf: number; // Hz, 20..400
}

export interface GateBlock {
  on: boolean;
  mode: 'EXP2' | 'EXP3' | 'EXP4' | 'GATE' | 'DUCK';
  thr: number; // dB, -80..0
  range: number; // dB, 3..60
  attack: number; // ms, 0..120
  hold: number; // ms, 0.02..2000
  release: number; // ms, 5..4000
  keysrc: number; // 0..40
  filter: {
    on: boolean;
    type: 'LC6' | 'LC12' | 'HC6' | 'HC12' | 'BP2' | 'BP4';
    f: number; // Hz, 20..20000
  };
}

export interface DynBlock {
  on: boolean;
  mode: 'COMP' | 'EXP';
  det: 'PEAK' | 'RMS';
  env: 'LIN' | 'LOG';
  thr: number; // dB
  ratio: '1.1' | '1.3' | '1.5' | '2.0' | '2.5' | '3.0' | '4.0' | '5.0' | '7.0' | '10' | '20' | '100';
  knee: number; // 0..5
  mgain: number; // dB, 0..24
  attack: number; // ms
  hold: number; // ms
  release: number; // ms
  pos: 'PRE' | 'POST';
  keysrc: number;
  mix: number; // 0..100 %
  filter: {
    on: boolean;
    type: 'LC6' | 'LC12' | 'HC6' | 'HC12' | 'BP2' | 'BP4';
    f: number;
  };
}

export interface EqBand {
  type: 'LCut' | 'LShv' | 'PEQ' | 'VEQ' | 'HShv' | 'HCut';
  f: number; // Hz, 20..20000
  g: number; // dB, -15..+15
  q: number; // 0.3..10
}

export interface EqBlock {
  on: boolean;
  bands: [EqBand, EqBand, EqBand, EqBand]; // 4 bands
}

export interface ChannelMixSend {
  on: boolean;
  level: FaderValue;
  pan: number; // -100..+100
  tap: 'PRE' | 'POST' | 'GRP' | 'SUBG' | 'INSRT' | 'POSTPAN';
  panFollow: boolean;
}

export interface ChannelMix {
  on: boolean;
  fader: FaderValue;
  pan: number; // -100..+100
  mono: boolean;
  mlevel: FaderValue; // mono level
  /** Sends to buses 1..16 (1-indexed; index 0 unused). */
  sends: ChannelMixSend[];
}

export interface InsertBlock {
  on: boolean;
  pos: 'PRE' | 'POST';
  sel: number; // 0..16 (0 = OFF, FX inserts, etc.)
}

export interface GrpBlock {
  /** Bitfield representation kept as a 6-bit string ("000000"). */
  dca: string;
  mute: string;
}

export interface AutomixBlock {
  group: 'OFF' | 'X' | 'Y';
  weight: number; // dB, -12..12
}

// ---------------------------------------------------------------------------
// Top-level mixer elements
// ---------------------------------------------------------------------------

export interface Channel {
  index: number; // 1..32
  config: ChannelConfigBlock;
  delay: { on: boolean; time: number /* ms */ };
  preamp: PreampBlock;
  gate: GateBlock;
  dyn: DynBlock;
  eq: EqBlock;
  insert: InsertBlock;
  mix: ChannelMix;
  grp: GrpBlock;
  automix: AutomixBlock;
}

export interface AuxIn {
  index: number; // 1..8
  config: ChannelConfigBlock;
  preamp: { trim: number; invert: boolean };
  eq: EqBlock;
  insert: InsertBlock;
  mix: ChannelMix;
  grp: GrpBlock;
}

export interface FxReturn {
  index: number; // 1..8 (representing FX 1L, 1R, 2L, 2R, 3L, 3R, 4L, 4R)
  config: ChannelConfigBlock;
  eq: EqBlock;
  mix: ChannelMix;
  grp: GrpBlock;
}

export interface BusMixSend {
  on: boolean;
  level: FaderValue;
  tap: 'PRE' | 'POST' | 'GRP' | 'POSTPAN';
}

export interface Bus {
  index: number; // 1..16
  config: ChannelConfigBlock;
  dyn: DynBlock;
  eq: EqBlock;
  insert: InsertBlock;
  mix: {
    on: boolean;
    fader: FaderValue;
    pan: number;
    mono: boolean;
    mlevel: FaderValue;
    sends: BusMixSend[]; // sends to matrices 1..6
  };
  grp: GrpBlock;
}

export interface Matrix {
  index: number; // 1..6
  config: ChannelConfigBlock;
  dyn: DynBlock;
  eq: EqBlock;
  insert: InsertBlock;
  mix: {
    on: boolean;
    fader: FaderValue;
    pan: number;
    mono: boolean;
    mlevel: FaderValue;
  };
}

export interface MainStereo {
  config: ChannelConfigBlock;
  dyn: DynBlock;
  eq: EqBlock;
  insert: InsertBlock;
  mix: {
    on: boolean;
    fader: FaderValue;
    pan: number;
    mono: boolean;
    mlevel: FaderValue;
    /** Sends to matrices 1..6. */
    sends: BusMixSend[];
  };
}

export interface MainMono {
  config: ChannelConfigBlock;
  dyn: DynBlock;
  eq: EqBlock; // 6-band on mono
  insert: InsertBlock;
  mix: {
    on: boolean;
    fader: FaderValue;
    sends: BusMixSend[];
  };
}

export interface DCA {
  index: number; // 1..8
  on: boolean;
  fader: FaderValue;
  config: { name: string; icon: number; color: ColorCode };
}

export type FxType =
  | 'OFF'
  | 'HALL'
  | 'AMBI'
  | 'RPLT'
  | 'ROOM'
  | 'CHAM'
  | 'PLAT'
  | 'VREV'
  | 'VRM'
  | 'GATE'
  | 'RVRS'
  | 'DLY'
  | 'SDLY'
  | '3TAP'
  | '4TAP'
  | 'CRS'
  | 'FLNG'
  | 'PHAS'
  | 'DIMC'
  | 'FILT'
  | 'ROTA'
  | 'TREM'
  | 'SUB'
  | 'D/RV'
  | 'CR/R'
  | 'FL/R'
  | 'D/CR'
  | 'D/FL'
  | 'MODD'
  | 'GEQ2'
  | 'GEQ'
  | 'TEQ2'
  | 'TEQ'
  | 'DES2'
  | 'DES'
  | 'P1A'
  | 'P1A2'
  | 'PQ5'
  | 'PQ5S'
  | 'WAVD'
  | 'LIM'
  | 'CMB2'
  | 'CMB'
  | 'FAC'
  | 'FAC1M'
  | 'FAC2'
  | 'LEC'
  | 'ULC'
  | 'ENH2'
  | 'ENH'
  | 'EXC2'
  | 'EXC'
  | 'IMG'
  | 'EDI'
  | 'SON'
  | 'AMP2'
  | 'AMP'
  | 'DRV2'
  | 'DRV'
  | 'PIT2'
  | 'PIT'
  | 'GEQ2S'
  | 'GEQS'
  | 'XTEC'
  | 'XTC2'
  | 'XQ4'
  | 'XQ4S';

export interface FxRack {
  index: number; // 1..8
  type: FxType;
  source: 'INS' | string;
  /** Up to 64 raw parameters per slot; v1 stores them verbatim. */
  params: number[];
}

export interface Outputs {
  /** /outputs/main/01..16 - rear panel main XLR/TRS outs. */
  mains: Array<{ src: number; pos: 'PRE' | 'POST'; invert: boolean }>;
  /** /outputs/aux/01..08 - aux outs. */
  aux: Array<{ src: number; pos: 'PRE' | 'POST'; invert: boolean }>;
  /** /outputs/p16/01..16 - Ultranet outs. */
  p16: Array<{ src: number; pos: 'PRE' | 'POST'; invert: boolean; iso: boolean }>;
}

export interface ConfigBlock {
  chlink: string; // bitfield, "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00"
  auxlink: string;
  fxlink: string;
  buslink: string;
  mtxlink: string;
  mute: [boolean, boolean, boolean, boolean, boolean, boolean]; // 6 mute groups
  linkcfg: { hadly: boolean; eq: boolean; dyn: boolean; fdrmt: boolean };
  mono: { mode: 'LR+M' | 'LR' | 'M'; link: boolean };
  solo: {
    level: FaderValue;
    source: 'INPUT' | 'AFL' | 'PFL' | 'BUS' | 'AUX' | 'OSC';
    sourcetrim: number;
    chmode: 'AFL' | 'PFL';
    busmode: 'AFL' | 'PFL';
    dcamode: 'AFL' | 'PFL' | 'AFL+';
    masterctrl: boolean;
    followsel: boolean;
    followsolo: boolean;
    dim: boolean;
    dimatt: number; // dB, -40..0
    mono: boolean;
    delay: { on: boolean; time: number };
  };
  talk: {
    a: { source: number; destmute: string; level: FaderValue; dim: boolean; latch: boolean };
    b: { source: number; destmute: string; level: FaderValue; dim: boolean; latch: boolean };
  };
  osc: {
    level: FaderValue;
    f1: number;
    f2: number;
    type: 'SINE' | 'PINK' | 'WHITE';
    dest: number;
  };
  userrtn: { src: number; trim: number; invert: boolean };
  amixenable: boolean;
}

export interface PrefsBlock {
  // Cosmetic and operational preferences. Stored verbatim as opaque key/value
  // pairs because they vary between firmware versions.
  raw: Record<string, OscValue>;
}

// ---------------------------------------------------------------------------
// Scene wrapper
// ---------------------------------------------------------------------------

export interface SceneMeta {
  /** Slot 0..99 (0 = init scene, 1..99 = user scenes). */
  slot: number;
  name: string;
  note: string;
  /** ISO timestamp when this scene was last modified. */
  modifiedAt: string;
}

export interface Scene {
  meta: SceneMeta;
  config: ConfigBlock;
  prefs: PrefsBlock;
  /** /headamp/000..127 — head amp gain in dB (-12..60), +48v on/off encoded separately. */
  headamps: Array<{ gain: number; phantom: boolean; src?: number }>;
  channels: Channel[]; // 32 entries
  auxIns: AuxIn[]; // 8 entries
  fxReturns: FxReturn[]; // 8 entries
  buses: Bus[]; // 16 entries
  matrices: Matrix[]; // 6 entries
  main: { st: MainStereo; m: MainMono };
  dcas: DCA[]; // 8 entries
  fxRacks: FxRack[]; // 8 entries
  outputs: Outputs;
  /** Lines parsed but not represented in the typed model — preserved verbatim. */
  passthrough: Record<string, string>;
}

export interface SceneLibrary {
  /** Indexed 0..99; null means slot is empty. */
  slots: (Scene | null)[];
  /** Currently active slot in the editor. */
  currentSlot: number;
}

// ---------------------------------------------------------------------------
// Cue list
// ---------------------------------------------------------------------------
//
// A Cue is an ordered playback entry that points at a scene slot. Operators
// step through the list with GO / BACK during a show — each GO recalls the
// targeted scene into the live editor. Cues live alongside the scene library
// (they reference slots by index) but are themselves a separate ordered
// structure so they can be re-ordered, skipped, or repeated independently of
// scene storage.

export interface Cue {
  /** Stable id (uuid-ish) so list re-ordering doesn't disturb React keys. */
  id: string;
  /** Operator-facing display number, e.g. "1.0", "1.5", "2.0". Free text. */
  number: string;
  /** Cue label, shown in the cue list and operator readout. */
  name: string;
  /** Scene slot to recall when this cue fires; -1 = no target (note-only). */
  sceneSlot: number;
  /** When true, GO advances past this cue without firing it. */
  skip: boolean;
  /** Free-form notes for the operator (lighting cues, talkback hints, etc.). */
  notes: string;
  /**
   * Auto-advance delay in milliseconds. When this cue fires, MixMe schedules
   * a follow-on GO this many ms later. 0 / undefined = manual fire only —
   * the operator must press GO themselves.
   *
   * Real-world workflow: a 3-second pre-roll cue that auto-rolls into the
   * top-of-show cue, or back-to-back set transitions on a click track where
   * the operator pre-builds the timing instead of stabbing GO at every beat.
   */
  followMs?: number;
  /**
   * Optional operator-facing color tag. Reuses the M32R ColorCode palette so
   * a cue stripe matches whatever scribble-strip color a console operator
   * already associates with the section it belongs to (red = downbeat,
   * yellow = MC, green = soft, etc.). Surfaces as a left-edge stripe on the
   * cue row in CuesView and the armed-cue card in Show Mode. Free-form
   * convention — MixMe doesn't enforce semantics, it just renders color.
   * Undefined / 'OFF' = no stripe.
   */
  color?: ColorCode;
  /**
   * Optional category tag — short free-form string for grouping cues by
   * section ("VOX", "BAND", "INTERLUDE"). Renders as a small pill next to
   * the cue number in the table. No taxonomy enforced; the engineer types
   * whatever they want. Empty / undefined = no pill.
   */
  category?: string;
}

export interface CueList {
  /** Ordered cue entries; pointer steps forward via GO. */
  cues: Cue[];
  /** Index of the cue that is currently "armed" — fires on next GO. -1 = end of list. */
  pointer: number;
  /** Index of the cue that was most recently fired; -1 = nothing fired yet. */
  lastFired: number;
  /**
   * Wall-clock timestamp (ms since epoch) when `lastFired` was set. Drives
   * the live follow-time countdown and run-time displays in the Cues view.
   * Optional so it stays back-compat with cue files saved before this field
   * existed; treat undefined as "no fire yet".
   */
  lastFiredAt?: number;
}

/**
 * Compute the upcoming non-skipped cues following a given pointer index. Used
 * by Show Mode's "Coming up" lookahead panel and by goNext()'s preview math.
 *
 * Inputs:
 *   - `cues`     ordered cue list
 *   - `fromIdx`  pointer index — the result starts *after* this index. Pass
 *                the armed-cue pointer to get the cues that come after the
 *                armed one (i.e., everything past the on-deck preview).
 *                Pass -1 to get the next cues from the head of the list.
 *   - `count`    how many non-skipped cues to collect; clamped to >= 0
 *
 * Returns an array of `{ cue, idx }` pairs in list order. Skipped cues are
 * omitted from the result, matching `goNext()`'s skip semantics — what shows
 * up here is exactly what GO will fire next, in order.
 *
 * Pure — safe for unit tests, no store dependency.
 */
export function nextNonSkippedCues(
  cues: Cue[],
  fromIdx: number,
  count: number
): Array<{ cue: Cue; idx: number }> {
  const out: Array<{ cue: Cue; idx: number }> = [];
  if (!Array.isArray(cues) || cues.length === 0) return out;
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return out;
  let i = Math.max(-1, fromIdx) + 1;
  while (i < cues.length && out.length < n) {
    const c = cues[i];
    if (c && !c.skip) out.push({ cue: c, idx: i });
    i += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Snippets
// ---------------------------------------------------------------------------
//
// A Snippet captures a *partial* slice of a scene so it can be re-applied
// somewhere else. Real-world workflow: an engineer dials in a great EQ on
// the lead vocal channel, captures it as a snippet, and stamps that EQ
// onto the BGV mics. Or: the kick-drum gate parameters get reused on every
// scene of the show.
//
// Each snippet kind names a specific shape of payload. We deliberately do
// NOT type the payload field as a discriminated union of mixer blocks —
// the payload is stored verbatim (deep-cloned at capture time), and the
// `kind` tag tells the apply path which target field to overwrite. This
// keeps the storage simple and lets the snippet survive future schema
// extensions to channel/bus blocks (extra EQ band, etc.) without coupling
// the snippet model to every internal field.

export type SnippetKind =
  /** Entire channel strip — preamp, gate, dyn, eq, sends, mix, automix. */
  | 'channel-full'
  /** Just the 4-band EQ block from a channel / aux / bus. */
  | 'eq'
  /** Just the dynamics (compressor / expander) block. */
  | 'dyn'
  /** Just the gate block. */
  | 'gate'
  /** All 16 bus sends from a channel-like source. */
  | 'sends'
  /** Entire bus strip. */
  | 'bus-full'
  /** Entire FX rack slot (algorithm + source + raw params). */
  | 'fx-rack';

/** Where a snippet was captured from — used for friendly UI labels. */
export interface SnippetSource {
  /** Element type at capture time. Same vocabulary as SelectedRef. */
  kind: 'channel' | 'auxin' | 'fxrtn' | 'bus' | 'matrix' | 'main_st' | 'main_m' | 'fx';
  /** 1-based index for indexed kinds. */
  index?: number;
  /** Scene slot the capture came from; -1 = unknown / loose capture. */
  fromSlot: number;
  /** Scribble-strip name at capture time — pure UI hint, ignored on apply. */
  label?: string;
}

export interface Snippet {
  id: string;
  kind: SnippetKind;
  /** User-facing snippet name; defaults to a generated description. */
  name: string;
  /** Free-form note. */
  note: string;
  /** ISO timestamp of capture. */
  createdAt: string;
  source: SnippetSource;
  /** Captured payload, structurally typed by `kind`. Stored verbatim. */
  payload: unknown;
}

export interface SnippetLibrary {
  snippets: Snippet[];
}

// ---------------------------------------------------------------------------
// Recall safes (recall filter)
// ---------------------------------------------------------------------------
//
// On a real M32R, "channel safes" and "global safes" let an engineer protect
// chunks of the live state from being overwritten when a new scene is
// recalled. Classic example: the wireless lead vocal mic. The mic moves on
// stage, gain rides happen, and you do NOT want the gain trim from cue 3 to
// stomp the value the A2 just adjusted when cue 4 fires.
//
// MixMe's safes are operator-side state, not part of the .scn — scene files
// stay pristine snapshots of mixer state. The RecallFilter is its own
// top-level structure (alongside the cue list and snippet library) and is
// consulted at recall time: any blocks marked safe are merged from the live
// edit buffer into the recalled scene before it becomes current.
//
// We model safes as a sparse set of element-id → flag-set entries. The
// element-id encodes both the kind (channel / aux / bus / etc.) and the
// 1-based index. Each entry stores per-block flags — `whole` means the
// entire element strip is safe; the per-block flags let the operator be
// surgical (e.g., "EQ safe on this channel but recall the fader").
//
// Plus a small set of GLOBAL safe flags: assignments that span the whole
// console (e.g., "DCA assignments are safe" — meaning the channel→DCA
// membership matrix is preserved across recalls regardless of which
// channels are individually marked safe).

/** Stable id for an element that can be marked safe. */
export type SafeElementKind =
  | 'channel'   // 1..32
  | 'auxin'     // 1..8
  | 'fxrtn'     // 1..8
  | 'bus'       // 1..16
  | 'matrix'    // 1..6
  | 'main_st'   // index always 1
  | 'main_m'    // index always 1
  | 'dca'       // 1..8
  | 'fx';       // 1..8

/**
 * Flags for a single safed element. `whole` is the master switch — when
 * true, the per-block flags are ignored and the entire element block is
 * preserved on recall. The per-block flags only apply to element kinds
 * that have those blocks (e.g., DCAs and FX racks ignore eq/dyn/gate).
 */
export interface SafeFlags {
  /** Master flag — whole element preserved, ignores other flags. */
  whole?: boolean;
  /** Preamp block (channels & auxins only). */
  preamp?: boolean;
  /** Gate block (channels only). */
  gate?: boolean;
  /** Dynamics block. */
  dyn?: boolean;
  /** EQ block. */
  eq?: boolean;
  /** Insert block. */
  insert?: boolean;
  /** Mix sends to buses + bus sends to matrices. */
  sends?: boolean;
  /** Fader value only. */
  fader?: boolean;
  /** Mute / on state only. */
  mute?: boolean;
  /** Pan, width, mono, mixmode, automix etc. — the "mix" subblock. */
  mix?: boolean;
  /** Scribble strip (name, color, icon, source) only. */
  config?: boolean;
}

/**
 * Composite key used to address an entry in `RecallFilter.elements`.
 * Format: `<kind>:<index>` — e.g., `"channel:5"`, `"main_st:1"`, `"dca:3"`.
 * Kept as a plain string so the map is JSON-serializable.
 */
export type SafeElementKey = string;

export function safeKey(kind: SafeElementKind, index: number): SafeElementKey {
  return `${kind}:${index}`;
}

export function parseSafeKey(key: SafeElementKey): { kind: SafeElementKind; index: number } | null {
  const colon = key.indexOf(':');
  if (colon < 0) return null;
  const kind = key.slice(0, colon) as SafeElementKind;
  const index = Number(key.slice(colon + 1));
  if (!Number.isFinite(index)) return null;
  return { kind, index };
}

/**
 * Global recall-filter flags. These are NOT per-element — they protect
 * whole-console structures from being overwritten on recall.
 */
export interface SafeGlobals {
  /** DCA group assignments (channel → DCA membership). */
  dcaAssignments?: boolean;
  /** Mute group assignments. */
  muteGroupAssignments?: boolean;
  /** Routing matrix (input source assignments + output card routing). */
  routing?: boolean;
  /** Setup / Config block (sample rate, talkback, monitor, etc.). */
  config?: boolean;
  /** FX rack slot algorithms (preserve FX rack types but not necessarily params). */
  fxAlgorithms?: boolean;
}

export interface RecallFilter {
  /** Sparse map: only safed elements appear here. */
  elements: Record<SafeElementKey, SafeFlags>;
  /** Global flags — protect cross-element structures. */
  globals: SafeGlobals;
  /**
   * Master switch — when false, the recall filter is *bypassed*: recalls
   * behave as if no safes were set. Lets an operator quickly disable the
   * whole filter without losing the safe configuration.
   */
  enabled: boolean;
}

export function emptyRecallFilter(): RecallFilter {
  return { elements: {}, globals: {}, enabled: true };
}

// ---------------------------------------------------------------------------
// Show clock
// ---------------------------------------------------------------------------
//
// Operator-side wall-clock timer that the engineer uses to track total show
// length. Lives at the store level (not per-scene) so it survives tab
// switches and page reloads — a real show might run an hour with the
// operator hopping between Channels, FX, and Cues views, and a clock that
// resets on every tab change is worse than no clock at all.
//
// State decomposes into:
//   - `running`    — true while the clock is actively counting up
//   - `baseElapsed` — total ms accumulated *while paused* across all runs
//   - `startedAt`   — wall-clock ms (Date.now()) when the current run began,
//                     or null when paused / idle
//
// The displayed elapsed value is computed at read time:
//   elapsed = baseElapsed + (running ? Date.now() - startedAt : 0)
//
// Storing baseElapsed + startedAt separately (rather than a derived elapsed
// number on a tick) means we don't have to update the store every frame —
// the UI computes elapsed from the stored fields and re-renders on its own
// 10Hz interval. That keeps undo/redo and persistence cheap.
//
// `autoStartOnGo` decides whether the first cue fire of a still-idle show
// auto-starts the clock. The default is true: most operators want the clock
// running from "top of show" without having to remember an extra button.

export interface ShowClock {
  /** True while the clock is actively counting up. */
  running: boolean;
  /** Total ms accumulated while paused, across all start/pause cycles. */
  baseElapsed: number;
  /** Wall-clock ms (Date.now()) when the current run started; null when paused. */
  startedAt: number | null;
  /** When true, the first cue fire on an idle clock auto-starts it. */
  autoStartOnGo: boolean;
}

export function emptyShowClock(): ShowClock {
  return { running: false, baseElapsed: 0, startedAt: null, autoStartOnGo: true };
}

// ---------------------------------------------------------------------------
// Show preferences
// ---------------------------------------------------------------------------
//
// Operator-side, view-shaping preferences that aren't tied to mixer state or
// to a single piece of subsystem state (the way `autoStartOnGo` is part of
// the show clock). Lives at the store root, persisted with the rest of the
// operator-side state, and surfaces in Show Mode (and adjacent operator
// surfaces). Add fields conservatively — when in doubt, find a more specific
// home for the setting.

/** Default count of cues displayed in Show Mode's "Coming up" lookahead panel.
 *  Three is the operator-friendly default: it gives the engineer two cues of
 *  context past the on-deck preview without crowding the armed-cue card on a
 *  17" laptop screen. */
export const SHOW_LOOKAHEAD_DEFAULT = 3;
/** Hard cap on the lookahead count. Beyond ~8 the panel starts to scroll on
 *  most desks, defeating the at-a-glance purpose, so we just don't allow it. */
export const SHOW_LOOKAHEAD_MAX = 8;
/** Minimum is zero (panel hidden) for engineers who prefer a clean armed-cue
 *  card with no future-state distraction. */
export const SHOW_LOOKAHEAD_MIN = 0;

/**
 * Show-runtime-target bounds. The target is a planned overall show duration
 * the operator dials in before downbeat — e.g., a 90-minute set. Show Mode
 * compares the show clock against this number to surface an at-a-glance
 * "AHEAD / ON-TRACK / BEHIND / OVER" badge.
 *
 * - `0` is the canonical "no target set" sentinel: the budget UI hides itself
 *   and the math returns a dedicated `'idle'` status. Storing 0 instead of
 *   `null` keeps the field shape numeric so the persistence loader doesn't
 *   need a separate optional-vs-zero discrimination.
 * - The hard ceiling is 24 hours. Past that we'd be dialing in a multi-day
 *   festival run and the operator should be using a different tool. The
 *   ceiling also keeps the on-disk integer bounded so a hand-edited blob
 *   can't push the input control off-screen.
 */
export const SHOW_TARGET_MIN_MS = 0;
export const SHOW_TARGET_MAX_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Marker label presets (v1.22)
// ---------------------------------------------------------------------------
//
// Operators tend to drop the same handful of marker labels show to show —
// "Set break", "Encore", "FOH gain ride", "Crowd cheer". Without presets they
// retype each one, mid-show, with one hand on the GO button. The preset list
// gives them one-click drop buttons (and powers an autocomplete chip row in
// the marker compose box).
//
// Modeled as a flat string array so the persistence path stays trivial and
// re-ordering is free. Clamping is purposely conservative:
//   - max 12 presets — beyond that the chip row wraps onto a third line and
//     the visual goal (one-glance pick) breaks down. 12 is also enough for
//     the common roster (set/song/encore boundaries) plus a few engineer-
//     specific quirks ("monitor break", "stage left bleed").
//   - max 32 chars per label — a chip with longer text crowds the GO button
//     and operators don't read past the first dozen chars under stage
//     lighting anyway. Truncation is destructive at clamp time so what they
//     see in the editor matches what gets persisted and rendered.
//   - dedupe is case-insensitive ("VOX" and "Vox" collapse to one) but
//     preserves the *first* casing the operator typed, so a careful
//     "Set Break" doesn't get stomped to "set break" by a later careless
//     entry.
//   - whitespace-only entries are dropped silently (a typo on Save
//     shouldn't poison the persisted list).
// ---------------------------------------------------------------------------

/** Maximum number of preset labels persisted in the operator's library. */
export const MARKER_PRESET_MAX = 12;
/** Maximum character length for a single preset label. */
export const MARKER_PRESET_LABEL_MAX = 32;

/**
 * Out-of-the-box preset labels surfaced on a fresh boot. Roster-tested:
 * "Set break" and "Encore" cover the song-list boundary structure most
 * shows need; "FOH gain ride" and "Crowd cheer" capture the operator-
 * driven moments that aren't on the cue list but matter for post-show
 * pacing review. The defaults are intentionally short — operators with
 * specific needs add their own; operators on a fresh install get useful
 * chips out of the box rather than an empty row that looks broken.
 */
export const DEFAULT_MARKER_PRESETS: ReadonlyArray<string> = Object.freeze([
  'Set break',
  'Encore',
  'FOH gain ride',
  'Crowd cheer',
]);

export interface ShowPrefs {
  /**
   * Number of cues to display below the on-deck preview in Show Mode's
   * "Coming up" panel. Zero hides the panel entirely. See the constants
   * above for the bounded range.
   */
  lookahead: number;
  /**
   * Planned overall show duration, in milliseconds. Compared against the
   * show clock to drive the "AHEAD / BEHIND / OVER" budget badge in Show
   * Mode. `0` is the canonical "no target set" — the badge is hidden and
   * `computeRuntimeBudget` returns `'idle'`. Persisted across reloads so an
   * operator who configured "90:00" before downbeat doesn't lose it on a
   * mid-show refresh. Bounds enforced via {@link clampShowTargetMs}.
   */
  targetMs: number;
  /**
   * Operator-curated list of common marker labels. Surfaced as a chip row in
   * Show Mode's marker compose box (one-click fill + drop) and as the seed
   * roster on a fresh install. Bounded to {@link MARKER_PRESET_MAX} entries
   * by {@link clampMarkerPresets} so the chip row never grows unbounded;
   * each label is bounded to {@link MARKER_PRESET_LABEL_MAX} chars so a
   * chip never crowds the surrounding controls. Empty list is honored —
   * an operator who prefers a clean compose box can wipe the roster from
   * the editor and the chip row will hide itself.
   */
  markerPresets: string[];
}

export function emptyShowPrefs(): ShowPrefs {
  return {
    lookahead: SHOW_LOOKAHEAD_DEFAULT,
    targetMs: 0,
    markerPresets: [...DEFAULT_MARKER_PRESETS],
  };
}

/**
 * Clamp a candidate marker-preset list to the allowed shape. Pure — used by
 * both the store setter and the persistence loader so a hand-edited or
 * out-of-range blob can't break the chip row.
 *
 * Pipeline (in order):
 *   1. Coerce non-array inputs to an empty list (a malformed persisted
 *      blob shouldn't strip a fresh install's defaults — that's the
 *      loader's job, not the clamp's).
 *   2. Stringify every entry (defensive against a hand-edited blob with
 *      numeric or boolean entries).
 *   3. Trim whitespace; drop empty / whitespace-only entries.
 *   4. Truncate each label to MARKER_PRESET_LABEL_MAX chars. Truncation is
 *      destructive at clamp time so what the editor renders matches what
 *      gets persisted and what shows up as a chip.
 *   5. Dedupe case-insensitively; first-wins so a careful "Set Break"
 *      isn't stomped by a later careless "set break" entry.
 *   6. Cap at MARKER_PRESET_MAX entries; later entries are dropped from the
 *      tail (operators who exceed the cap presumably have a "core" set up
 *      front and are appending less-essential labels).
 */
export function clampMarkerPresets(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (out.length >= MARKER_PRESET_MAX) break;
    const s = typeof raw === 'string' ? raw : String(raw ?? '');
    const trimmed = s.trim();
    if (trimmed.length === 0) continue;
    const truncated = trimmed.length > MARKER_PRESET_LABEL_MAX
      ? trimmed.slice(0, MARKER_PRESET_LABEL_MAX)
      : trimmed;
    const key = truncated.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(truncated);
  }
  return out;
}

/** Clamp a candidate lookahead value to the allowed [MIN, MAX] integer range.
 *  Pure — used by both the store setter and the persistence loader to keep
 *  hand-edited or out-of-range values from breaking the UI. */
export function clampLookahead(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return SHOW_LOOKAHEAD_DEFAULT;
  const i = Math.floor(n);
  if (i < SHOW_LOOKAHEAD_MIN) return SHOW_LOOKAHEAD_MIN;
  if (i > SHOW_LOOKAHEAD_MAX) return SHOW_LOOKAHEAD_MAX;
  return i;
}

/**
 * Clamp a candidate show-target duration (ms) to the allowed range. Garbage
 * (NaN / non-numeric / negative / above 24h) collapses to `0`, which the
 * runtime-budget math treats as "no target set". Floors to whole milliseconds
 * so the persisted blob stays integer-shaped — operators dial targets at
 * minute granularity, so sub-ms precision is just persistence noise.
 */
export function clampShowTargetMs(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const i = Math.floor(n);
  if (i < SHOW_TARGET_MIN_MS) return 0;
  if (i > SHOW_TARGET_MAX_MS) return SHOW_TARGET_MAX_MS;
  return i;
}

/**
 * Compute the displayed elapsed milliseconds for a clock at a given wall
 * time. Pure — safe for tests. Pass `now = Date.now()` from the UI.
 */
export function computeShowElapsed(clock: ShowClock, now: number): number {
  if (clock.running && clock.startedAt !== null) {
    return clock.baseElapsed + Math.max(0, now - clock.startedAt);
  }
  return clock.baseElapsed;
}

// ---------------------------------------------------------------------------
// Show log
// ---------------------------------------------------------------------------
//
// Operator-side audit trail for live shows: every cue fire and every manual
// marker the operator drops gets a timestamped row appended here. Lives
// alongside the show clock (which it reads to stamp `showElapsed`) — the two
// together let the engineer answer "when did each cue fire during the show"
// and "how long was that gap between songs?" *after* the show.
//
// Why not just look at the cue list? The cue list is the *plan*, not the
// *record*: the cue might have been fired twice, or skipped, or dragged
// out-of-order, or had its name edited mid-show. The log captures what
// actually happened in playback order, with a snapshot of the cue's
// number/name/scene at the moment it fired.
//
// Why not part of the .scn export? Same reason as the recall filter — show
// logs are operator-side state, specific to a single performance, not
// portable mixer state. They survive page reloads via persistence so an
// accidental refresh during a 90-minute set doesn't lose the run history.
//
// We keep the entries in a simple bounded array (ring-buffer semantics: the
// oldest entry is dropped when `cap` is reached). Markers and cue fires
// share the same shape so the UI can render them in a single timeline.

export type ShowLogEntryKind = 'cue' | 'marker';

export interface ShowLogEntry {
  /** Stable id so React keys / dedupe / removals stay correct across reloads. */
  id: string;
  /** Wall-clock ms (Date.now()) when this entry was recorded. */
  firedAt: number;
  /**
   * Show-clock elapsed ms at the moment this entry was recorded. -1 means
   * "no show clock context" (e.g. the operator dropped a marker before the
   * clock was ever started). The UI renders this as "—" rather than a zero
   * timestamp so it doesn't lie about a t=0 fire.
   */
  showElapsed: number;
  /** Entry kind — drives icon/label in the UI. */
  kind: ShowLogEntryKind;
  /** Cue display number, e.g. "1.5" — set on cue entries, omitted on markers. */
  cueNumber?: string;
  /** Cue label or marker title — always set so the UI always has a string. */
  label: string;
  /** Scene slot recalled (cue entries only); undefined / -1 = no scene. */
  sceneSlot?: number;
  /**
   * Section / category tag captured from the cue at fire time. Optional
   * because (a) markers don't have a category, (b) untagged cues won't have
   * one either, and (c) older logs persisted before this field existed
   * shouldn't break on load. Snapshotted on fire so post-show analysis stays
   * accurate even if the operator renames or recategorizes the cue afterward
   * — the show log is the historical record of what actually happened, and
   * editing the cue after the fire shouldn't rewrite that history.
   */
  cueCategory?: string;
  /** Optional free-form note. Markers carry their annotation here. */
  note?: string;
}

export interface ShowLog {
  entries: ShowLogEntry[];
  /** Maximum entries retained — oldest are dropped past this. */
  cap: number;
}

/** Ship-default cap. Picked to comfortably cover a 3-hour stage show with
 *  back-to-back cues + plenty of room for markers. Operators who want more
 *  can hand-edit the persisted blob; we never expose this in the UI because
 *  in practice 500 lines is more than enough run history. */
export const SHOW_LOG_DEFAULT_CAP = 500;

export function emptyShowLog(): ShowLog {
  return { entries: [], cap: SHOW_LOG_DEFAULT_CAP };
}

/**
 * Serialize a show log to CSV — the on-disk format for the "Export log"
 * button. We deliberately use ISO-8601 for `firedAt` and raw ms for
 * `showElapsed` so spreadsheet tools can parse them without locale games.
 *
 * Each cue row also carries a `gapFromPrevMs` column — the wall-clock
 * inter-cue gap leading into that cue, mirroring the pacing chart math in
 * `showStats.ts` (markers are skipped, the first cue has no preceding gap).
 * Marker rows leave it blank because dropping a marker isn't itself a cue
 * fire. Operators get the same numbers in their spreadsheet that the live
 * Run Stats card and Show Summary modal display.
 *
 * Pure — safe to call from tests.
 */
export function formatShowLogCsv(log: ShowLog): string {
  // Column order is intentional and stable: any spreadsheet pivot tables /
  // saved-search rules an operator built against earlier exports keep working
  // when we add a column at the end. New columns go on the right.
  const header =
    'index,kind,cueNumber,label,sceneSlot,firedAt,showElapsedMs,note,cueCategory,gapFromPrevMs';

  // Pre-compute gap-from-previous-cue for every cue id. We sort cue entries by
  // firedAt before walking — out-of-order persistence (a hand-edited blob)
  // shouldn't make the column go negative. Markers are absent from the map.
  // First cue in fire-order maps to undefined so its column renders empty.
  // Same defensive shape as `cueTimeline()` in showStats.ts; we don't import
  // showStats here to keep scene.ts free of inbound deps from other core
  // modules (showStats already imports types from this file).
  const gapById = new Map<string, number>();
  {
    const cues: ShowLogEntry[] = [];
    for (const e of log.entries) {
      if (!e || typeof e.firedAt !== 'number' || !Number.isFinite(e.firedAt) || e.firedAt < 0) {
        continue;
      }
      if (e.kind === 'cue') cues.push(e);
    }
    cues.sort((a, b) => a.firedAt - b.firedAt);
    for (let i = 1; i < cues.length; i++) {
      gapById.set(cues[i].id, Math.max(0, cues[i].firedAt - cues[i - 1].firedAt));
    }
  }

  const rows: string[] = [header];
  log.entries.forEach((e, i) => {
    // Markers and the very first cue (in fire-order) leave gapFromPrevMs
    // blank rather than zero — a zero would imply "back-to-back fires", which
    // is misleading in pivot tables that average the column.
    const gapMs = gapById.get(e.id);
    const fields = [
      String(i + 1),
      e.kind,
      e.cueNumber ?? '',
      csvEsc(e.label),
      e.sceneSlot !== undefined && e.sceneSlot >= 0 ? String(e.sceneSlot) : '',
      Number.isFinite(e.firedAt) ? new Date(e.firedAt).toISOString() : '',
      String(e.showElapsed >= 0 ? e.showElapsed : ''),
      csvEsc(e.note ?? ''),
      csvEsc(e.cueCategory ?? ''),
      gapMs === undefined ? '' : String(gapMs),
    ];
    rows.push(fields.join(','));
  });
  // Trailing newline so the file behaves nicely when concatenated with logs
  // from other shows; spreadsheet importers ignore it. The cost is one byte.
  return rows.join('\n') + '\n';
}

/** RFC-4180 minimal CSV field escape. Internal helper for formatShowLogCsv. */
function csvEsc(s: string): string {
  if (s === '') return '';
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
