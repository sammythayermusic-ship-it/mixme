// Centralized application state — Zustand store.
//
// The store holds:
//   - scene library (100 slots, slot 0 = init)
//   - the "current" scene being edited (cloned from a slot or built fresh)
//   - UI state (active view, selected channel/bus, fader bank)
//   - typed setters for every editable parameter
//
// Components subscribe to slices of the store; actions are pure (clone-and-set).

import { create } from 'zustand';
import type {
  AuxIn,
  Bus,
  Channel,
  ChannelMixSend,
  ColorCode,
  Cue,
  CueList,
  EqBand,
  EqBlock,
  FaderValue,
  FxRack,
  FxReturn,
  Matrix,
  RecallFilter,
  SafeElementKind,
  SafeFlags,
  SafeGlobals,
  Scene,
  SceneLibrary,
  ShowClock,
  ShowLog,
  ShowLogEntry,
  ShowPrefs,
  Snippet,
  SnippetKind,
  SnippetLibrary,
  SnippetSource,
} from '../types/scene';
import {
  clampLookahead,
  clampMarkerPresets,
  clampShowTargetMs,
  computeShowElapsed,
  emptyRecallFilter,
  emptyShowClock,
  emptyShowLog,
  emptyShowPrefs,
  formatShowLogCsv,
  safeKey,
} from '../types/scene';
import { findTemplate } from './channelTemplates';
import { cloneScene, createDefaultScene } from './defaultScene';
import { createDemoScene } from './demoScene';
import { parseScene } from './parser';
import { writeScene } from './writer';
import { getActiveRegistry } from './firmware/active';
import { clearPersisted, loadPersisted, savePersisted } from './persistence';
import { applyRecallFilter } from './recallFilter';
import {
  formatSectionStatsCsv,
  formatShowSummaryJson,
  formatShowSummaryText,
} from './showStats';
import { applyAgentSteps } from './agent/apply';
import { loadSkills as loadAgentSkills } from './agent/skills';
import {
  loadNotes as loadChannelNotes,
  mergeNotes as mergeChannelNotes,
  parseNoteKey,
  type NotesMap,
} from './channelNotes';

// ---------------------------------------------------------------------------
// View / selection state
// ---------------------------------------------------------------------------

export type ViewTab =
  | 'console'
  | 'channels'
  | 'buses'
  | 'fx'
  | 'routing'
  | 'groups'
  | 'safes'
  | 'scenes'
  | 'cues'
  | 'show'
  | 'snippets'
  | 'tempo'
  | 'sheet'
  | 'stage'
  | 'sendmatrix'
  | 'diff'
  | 'compat'
  | 'setup';

export type Bank =
  | 'CH_1_16'
  | 'CH_17_32'
  | 'AUX_FX'
  | 'BUS'
  | 'MTX'
  | 'MAIN_DCA';

/**
 * Which page the M32R touchscreen is currently showing. Driven by the
 * soft-keys flanking the screen on the Console view. The page IDs match the
 * physical button labels so the wiring is obvious.
 */
export type ConsoleScreen =
  | 'home'
  | 'eq'
  | 'dyn'
  | 'sends'
  | 'meters'
  | 'routing'
  | 'library'
  | 'effects'
  | 'setup'
  | 'monitor'
  | 'scenes'
  | 'mutegrp'
  | 'utility';

export interface SelectedRef {
  /** Element kind currently in the inspector. */
  kind: 'channel' | 'auxin' | 'fxrtn' | 'bus' | 'matrix' | 'main_st' | 'main_m' | 'dca';
  /** 1-based index for indexed kinds; ignored for main_st / main_m. */
  index?: number;
}

// ---------------------------------------------------------------------------
// Store shape
// ---------------------------------------------------------------------------

interface StoreState {
  library: SceneLibrary;
  current: Scene; // active edit buffer
  dirty: boolean; // true when current diverges from its slot
  /** Past `current` snapshots, oldest first; capped at HISTORY_LIMIT entries. */
  past: Scene[];
  /** Forward stack, populated by undo() and consumed by redo(). */
  future: Scene[];
  view: ViewTab;
  bank: Bank;
  /** Which page the console-view touchscreen is showing. */
  consoleScreen: ConsoleScreen;
  /**
   * Which EQ band (0..3) the EqualiserPanel is currently editing. Lives in
   * the store so the central display's EQ screen can stay in sync — both
   * surfaces target the same band. 0 = Low, 1 = Lo Mid, 2 = Hi Mid, 3 = High.
   */
  activeEqBand: number;
  selected: SelectedRef;
  /** Live show cue list — independent of scene library; cues reference slots. */
  cueList: CueList;
  /** User-saved partial-scene captures — channel strips, EQ curves, etc. */
  snippetLibrary: SnippetLibrary;
  /**
   * Recall filter — channel and global "safes" that protect the live edit
   * buffer from being overwritten by `recallSlot`. Operator-side state, not
   * part of any .scn export. See {@link RecallFilter}.
   */
  recallFilter: RecallFilter;
  /**
   * Live BPM for the show. Lives outside the scene model because BPM is a
   * tool-level setting (the operator's tap tempo) not a per-scene mixer
   * parameter. Persisted across reloads so the engineer doesn't have to
   * re-tap after a refresh.
   */
  tempoBpm: number;
  /**
   * Wall-clock show timer. Lives at the store level so it survives view
   * switches and (via persistence) page reloads. Auto-starts when the first
   * cue fires on an idle clock, unless `autoStartOnGo` is disabled. See
   * {@link ShowClock} for the state shape and read semantics.
   */
  showClock: ShowClock;
  /**
   * Operator-side audit trail — every cue fire and every manual marker the
   * operator drops during a show is appended here. Read by the Show Log
   * panel in ShowView for live monitoring, and exportable to CSV for
   * post-show review. Bounded ring buffer; oldest entries are dropped past
   * `cap`. See {@link ShowLog}.
   */
  showLog: ShowLog;
  /**
   * View-shaping operator preferences for Show Mode (and any adjacent
   * surfaces that grow them later). Currently just the "Coming up"
   * lookahead count; modeled as its own struct so future ones don't get
   * tacked onto the show clock by accident. Persisted with the rest.
   */
  showPrefs: ShowPrefs;

  // ----- View / selection ----------------------------------------------------
  setView: (v: ViewTab) => void;
  setBank: (b: Bank) => void;
  setConsoleScreen: (s: ConsoleScreen) => void;
  /** Switch the active EQ band (clamped to 0..3 — bands array is fixed-length 4). */
  setActiveEqBand: (i: number) => void;
  selectRef: (r: SelectedRef) => void;
  /** Update the live BPM (clamped to a musically-reasonable range). */
  setTempoBpm: (bpm: number) => void;
  /** Begin counting up. No-op if already running. */
  startShowClock: () => void;
  /** Stop counting; `baseElapsed` retains the accumulated total. */
  pauseShowClock: () => void;
  /** Reset elapsed to zero. Continues running if it was running. */
  resetShowClock: () => void;
  /** Toggle the auto-start-on-first-cue policy. */
  setShowClockAutoStart: (on: boolean) => void;
  /** Read the displayed elapsed ms at `Date.now()`. Use this in render code. */
  getShowElapsed: () => number;
  /** Update Show Mode's "Coming up" lookahead count. Clamped to a sane range. */
  setShowLookahead: (n: number) => void;
  /**
   * Update Show Mode's planned overall show duration, in ms. Pass `0` to
   * clear the target (the budget badge then hides itself). Hand-edited or
   * out-of-range values are silently clamped via {@link clampShowTargetMs}
   * so no caller has to do its own range check.
   */
  setShowTargetMs: (ms: number) => void;
  /**
   * Replace the operator's marker-label preset list. Garbage / over-cap
   * input is silently shaped via {@link clampMarkerPresets}, so the UI
   * can pass whatever the editor produced without pre-cleaning. Pass `[]`
   * to wipe the chip row.
   */
  setMarkerPresets: (next: string[]) => void;

  // ----- Undo / redo ---------------------------------------------------------
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;

  // ----- Scene library -------------------------------------------------------
  saveCurrentToSlot: (slot: number, name?: string, note?: string) => void;
  recallSlot: (slot: number) => void;
  duplicateSlot: (from: number, to: number) => void;
  deleteSlot: (slot: number) => void;
  renameSlot: (slot: number, name: string, note?: string) => void;
  newScene: () => void;

  // ----- File I/O ------------------------------------------------------------
  importScn: (text: string, slot?: number) => { passthrough: number; total: number };
  exportCurrent: () => string;
  exportSlot: (slot: number) => string | null;

  // ----- Channel edits -------------------------------------------------------
  setChannelFader: (idx: number, v: FaderValue) => void;
  setChannelMute: (idx: number, on: boolean) => void;
  setChannelPan: (idx: number, pan: number) => void;
  setChannelName: (idx: number, name: string) => void;
  setChannelColor: (idx: number, color: ColorCode) => void;
  setChannelIcon: (idx: number, icon: number) => void;
  setChannelPreampTrim: (idx: number, trim: number) => void;
  setChannelPreampInvert: (idx: number, on: boolean) => void;
  setChannelPhantom: (idx: number, on: boolean) => void; // through headamp index = source
  setHeadampGain: (haIndex: number, gain: number) => void;
  setChannelHpf: (idx: number, on: boolean, freq: number) => void;
  setChannelHpSlope: (idx: number, slope: 'OFF' | '12' | '18' | '24') => void;
  setChannelDelay: (idx: number, on: boolean, time: number) => void;
  setChannelInsert: (idx: number, on: boolean, pos: 'PRE' | 'POST', sel: number) => void;
  setChannelEqBand: (idx: number, band: number, b: EqBand) => void;
  setChannelEqOn: (idx: number, on: boolean) => void;
  setChannelDynOn: (idx: number, on: boolean) => void;
  setChannelDynParam: <K extends keyof Channel['dyn']>(idx: number, key: K, value: Channel['dyn'][K]) => void;
  setChannelGateOn: (idx: number, on: boolean) => void;
  setChannelGateParam: <K extends keyof Channel['gate']>(idx: number, key: K, value: Channel['gate'][K]) => void;
  setChannelSend: (idx: number, busIdx: number, send: Partial<ChannelMixSend>) => void;
  setChannelAutomix: (idx: number, group: 'OFF' | 'X' | 'Y', weight: number) => void;
  setDcaAssign: (idx: number, dca: number, on: boolean) => void;
  setMuteAssign: (idx: number, mg: number, on: boolean) => void;
  /** Assign an aux input (1..8) to a DCA (1..8). */
  setAuxDcaAssign: (idx: number, dca: number, on: boolean) => void;
  /** Assign an aux input (1..8) to a mute group (1..6). */
  setAuxMuteAssign: (idx: number, mg: number, on: boolean) => void;
  /** Assign an FX return (1..8) to a DCA (1..8). */
  setFxRtnDcaAssign: (idx: number, dca: number, on: boolean) => void;
  /** Assign an FX return (1..8) to a mute group (1..6). */
  setFxRtnMuteAssign: (idx: number, mg: number, on: boolean) => void;
  /** Assign a bus (1..16) to a DCA (1..8). */
  setBusDcaAssign: (idx: number, dca: number, on: boolean) => void;
  /** Assign a bus (1..16) to a mute group (1..6). */
  setBusMuteAssign: (idx: number, mg: number, on: boolean) => void;
  setAutomixEnable: (on: boolean) => void;

  // ----- Aux input edits -----------------------------------------------------
  setAuxFader: (idx: number, v: FaderValue) => void;
  setAuxMute: (idx: number, on: boolean) => void;
  setAuxPan: (idx: number, pan: number) => void;
  setAuxName: (idx: number, name: string) => void;
  setAuxColor: (idx: number, color: ColorCode) => void;
  setAuxEqBand: (idx: number, band: number, b: EqBand) => void;
  setAuxEqOn: (idx: number, on: boolean) => void;
  setAuxSend: (idx: number, busIdx: number, send: Partial<ChannelMixSend>) => void;

  // ----- FX return edits ----------------------------------------------------
  setFxRtnFader: (idx: number, v: FaderValue) => void;
  setFxRtnMute: (idx: number, on: boolean) => void;
  setFxRtnPan: (idx: number, pan: number) => void;
  setFxRtnName: (idx: number, name: string) => void;
  setFxRtnColor: (idx: number, color: ColorCode) => void;
  setFxRtnSend: (idx: number, busIdx: number, send: Partial<ChannelMixSend>) => void;
  setFxRtnEqBand: (idx: number, band: number, b: EqBand) => void;
  setFxRtnEqOn: (idx: number, on: boolean) => void;

  // ----- Bus / matrix / main / DCA -------------------------------------------
  setBusFader: (idx: number, v: FaderValue) => void;
  setBusMute: (idx: number, on: boolean) => void;
  setBusName: (idx: number, name: string) => void;
  setBusColor: (idx: number, color: ColorCode) => void;
  setBusEqBand: (idx: number, band: number, b: EqBand) => void;
  setBusEqOn: (idx: number, on: boolean) => void;
  setBusSend: (idx: number, mtxIdx: number, on: boolean, level: number) => void;

  setMatrixFader: (idx: number, v: FaderValue) => void;
  setMatrixMute: (idx: number, on: boolean) => void;
  setMatrixName: (idx: number, name: string) => void;
  setMatrixEqBand: (idx: number, band: number, b: EqBand) => void;
  setMatrixEqOn: (idx: number, on: boolean) => void;

  setMainStFader: (v: FaderValue) => void;
  setMainStMute: (on: boolean) => void;
  setMainStEqBand: (band: number, b: EqBand) => void;
  setMainStEqOn: (on: boolean) => void;
  setMainMFader: (v: FaderValue) => void;
  setMainMMute: (on: boolean) => void;
  setMainMEqBand: (band: number, b: EqBand) => void;
  setMainMEqOn: (on: boolean) => void;

  setDcaFader: (idx: number, v: FaderValue) => void;
  setDcaMute: (idx: number, on: boolean) => void;
  setDcaName: (idx: number, name: string) => void;

  // ----- FX rack ------------------------------------------------------------
  setFxRackType: (idx: number, type: import('../types/scene').FxType) => void;
  setFxRackSource: (idx: number, source: string) => void;
  setFxRackParam: (idx: number, paramIdx: number, value: number) => void;

  // ----- Outputs / config ---------------------------------------------------
  setOutputMain: (idx: number, src: number) => void;
  setOutputMainPos: (idx: number, pos: 'PRE' | 'POST') => void;
  setOutputMainInvert: (idx: number, invert: boolean) => void;
  setOutputAux: (idx: number, src: number) => void;
  setOutputAuxPos: (idx: number, pos: 'PRE' | 'POST') => void;
  setOutputAuxInvert: (idx: number, invert: boolean) => void;
  setOutputP16: (idx: number, src: number) => void;
  setOutputP16Pos: (idx: number, pos: 'PRE' | 'POST') => void;
  setOutputP16Invert: (idx: number, invert: boolean) => void;
  setOutputP16Iso: (idx: number, iso: boolean) => void;
  setMuteGroup: (mg: number, on: boolean) => void;

  // Channel input source (the head-amp / AES50 patch point).
  setChannelSource: (idx: number, source: number) => void;

  // Mono / center bus configuration.
  setMonoMode: (mode: 'LR+M' | 'LR' | 'M') => void;
  setMonoLink: (link: boolean) => void;

  // Solo bus configuration.
  setSoloSource: (source: 'INPUT' | 'AFL' | 'PFL' | 'BUS' | 'AUX' | 'OSC') => void;
  setSoloChMode: (mode: 'AFL' | 'PFL') => void;
  setSoloBusMode: (mode: 'AFL' | 'PFL') => void;
  setSoloDcaMode: (mode: 'AFL' | 'PFL' | 'AFL+') => void;
  setSoloMasterCtrl: (on: boolean) => void;
  setSoloDim: (on: boolean) => void;
  setSoloDimAtt: (db: number) => void;
  setSoloMono: (on: boolean) => void;
  /** Monitor / phones master output level (0..1, 0.75 = 0 dB). */
  setSoloLevel: (level: FaderValue) => void;
  setSoloDelay: (on: boolean, time: number) => void;

  // Oscillator configuration.
  setOscType: (type: 'SINE' | 'PINK' | 'WHITE') => void;
  setOscDest: (dest: number) => void;
  setOscFreq: (which: 'f1' | 'f2', hz: number) => void;
  setOscLevel: (level: FaderValue) => void;

  // Channel / aux / fx / bus / matrix stereo link bitfields.
  setLinkPair: (
    kind: 'chlink' | 'auxlink' | 'fxlink' | 'buslink' | 'mtxlink',
    pairIdx: number,
    on: boolean
  ) => void;
  setLinkConfig: (key: 'hadly' | 'eq' | 'dyn' | 'fdrmt', on: boolean) => void;

  // Talkback configuration.
  setTalkLatch: (which: 'a' | 'b', latch: boolean) => void;
  setTalkDim: (which: 'a' | 'b', dim: boolean) => void;
  setTalkSource: (which: 'a' | 'b', source: number) => void;
  /** Talkback mic level for A or B (0..1). */
  setTalkLevel: (which: 'a' | 'b', level: FaderValue) => void;

  // ----- Channel templates --------------------------------------------------
  /**
   * Apply a curated channel-labeling template to a contiguous range of input
   * channels starting at `startIndex` (1..32). Only touches scribble strip
   * fields — name, color, and (when specified) icon — leaving fader, EQ,
   * dynamics, gates, sends, and routing untouched. Slots that fall past
   * channel 32 are clipped silently. Single undo step. Returns the count of
   * channels actually written.
   */
  applyChannelTemplate: (templateId: string, startIndex: number) => number;

  // ----- Smart agent --------------------------------------------------------
  /**
   * Apply a smart-agent plan in a single transaction — all the steps land as
   * one undo entry. Each step is validated at apply time; bad ones are
   * skipped and reported in the result rather than aborting the batch.
   *
   * The agent UI calls this only after the user clicks Apply on the preview,
   * so by the time we're here the plan is already user-approved. See
   * src/core/agent/* for the planner / providers / op shape.
   */
  applyAgentPlan: (
    steps: import('./agent/types').AgentStep[]
  ) => import('./agent/types').AgentApplyResult;

  // ----- Cue list -----------------------------------------------------------
  addCue: (cue?: Partial<Omit<Cue, 'id'>>) => string;
  /**
   * Insert a copy of an existing cue immediately after it, with a fresh id and
   * a bumped number. Returns the new cue's id, or null if `id` was not found.
   */
  duplicateCue: (id: string) => string | null;
  /**
   * Insert a fresh, blank cue immediately after `id`, with a number chosen
   * via the same midpoint heuristic as duplicateCue (e.g. 3.0 / 4.0 → 3.5).
   * Unlike duplicateCue, the new cue does NOT inherit the source's name,
   * notes, scene target, follow time, color, or category — it's a clean
   * slate. Returns the new cue's id, or null if `id` was not found.
   */
  insertCueAfter: (id: string, partial?: Partial<Omit<Cue, 'id'>>) => string | null;
  /**
   * Insert a fresh, blank cue immediately before `id`. The new cue's number
   * is chosen by bisecting between the previous cue's number and `id`'s — or
   * stepping down by 0.1 from `id`'s if there's no room. Returns the new
   * cue's id, or null if `id` was not found.
   */
  insertCueBefore: (id: string, partial?: Partial<Omit<Cue, 'id'>>) => string | null;
  updateCue: (id: string, patch: Partial<Omit<Cue, 'id'>>) => void;
  deleteCue: (id: string) => void;
  moveCue: (id: string, direction: -1 | 1) => void;
  setCuePointer: (idx: number) => void;
  fireCue: (idx: number) => void;
  goNext: () => void;
  goPrev: () => void;
  resetCues: () => void;
  /** Replace the cue list entirely (used for clear / load). */
  setCueList: (next: CueList) => void;
  /**
   * Apply a partial patch to many cues at once. Single store update so
   * subscribers re-render once. Unknown / missing ids are skipped silently —
   * callers don't need to pre-filter the selection set. Returns the number
   * of cues actually patched. Patching the `number` field across multiple
   * cues is allowed but not recommended (collisions are the caller's
   * problem); the typical use is to bulk-set color, category, or skip.
   */
  bulkUpdateCues: (ids: string[], patch: Partial<Omit<Cue, 'id'>>) => number;
  /**
   * Delete many cues in one shot. Re-anchors the pointer/lastFired around
   * every removal so a bulk delete that includes the armed cue still leaves
   * the operator pointed at a sensible next cue. Returns the count actually
   * removed (unknown ids skipped).
   */
  bulkDeleteCues: (ids: string[]) => number;
  /**
   * Re-number cues sequentially from 1.0, 2.0, 3.0, … A pure cleanup pass
   * for shows where the operator's been bisecting (3.5, 3.6, …) during
   * rehearsal and wants a tidy final list. Optionally restricts to a subset
   * of cue ids — when omitted, every cue is re-numbered. The renumber pass
   * preserves list order; only the `number` strings change.
   */
  renumberCues: (ids?: string[]) => void;

  // ----- Show log ----------------------------------------------------------
  /**
   * Drop a manual marker into the show log. Useful for "set break", "encore
   * starts here", or "FOH gain ride at this moment" annotations that don't
   * correspond to any cue fire. The label is required; the note is optional.
   * Returns the new entry's id.
   */
  addShowMarker: (label: string, note?: string) => string;
  /**
   * Patch an existing show-log entry (label / note). Live shows produce
   * typos: an operator hammers in "set bbreak" while looking at the cue
   * card, not the keyboard, and wants to fix it without re-exporting the
   * CSV by hand. Patching cue entries is allowed too — the same mistake
   * happens when a cue's name was mid-edit at fire time, leaving a stale
   * label in the log. Unknown ids are no-ops (cheap to call from a stale
   * row that just got auto-trimmed by the ring buffer). The `firedAt`,
   * `showElapsed`, `kind`, `cueNumber`, and `sceneSlot` fields are NOT
   * patchable: they're forensic metadata captured at the moment of fire,
   * and editing them would defeat the audit-trail purpose. Returns true
   * on success, false on no-op.
   */
  updateShowLogEntry: (
    id: string,
    patch: { label?: string; note?: string }
  ) => boolean;
  /**
   * Remove a single show-log entry by id. Used by the per-row delete
   * affordance — operators occasionally drop a marker in the wrong cue
   * gap, or fire a phantom cue during a sound check that they don't want
   * polluting the post-show CSV. Unknown ids are silent no-ops. Returns
   * true on success.
   */
  deleteShowLogEntry: (id: string) => boolean;
  /**
   * Wipe the show log. Operators run this between performances when they
   * want a clean slate; we don't auto-clear on cue list edits because the
   * log is *playback* history, not a derived view of the plan.
   */
  clearShowLog: () => void;
  /** Serialize the show log as CSV — used by the "Export log" button. */
  exportShowLogCsv: () => string;
  /**
   * Serialize the per-section pacing breakdown as CSV — used by the
   * "Sections" button alongside the show-log export. One row per cue
   * category (plus an "(unsectioned)" catch-all when applicable), with
   * cue counts, intra-section runtime, runtime fraction of the whole show,
   * and inter-cue gap stats. Header-only output when no cues have fired.
   * Mirrors the data shown in the Show Summary modal's "By section" table.
   */
  exportSectionStatsCsv: () => string;
  /**
   * Render the Show Summary as plain text (markdown-flavored) — used by the
   * "Copy" button in the Show Summary modal. The output is paste-ready for
   * Slack, email, notes, or iMessage and mirrors the modal's structure
   * (headline numbers, longest-gap pull quote, section breakdown, cue
   * timeline, markers list). Pure-of-log: same input always produces the
   * same string, so smoke tests can pin down the format.
   */
  exportShowSummaryText: () => string;
  /**
   * Render the Show Summary as a versioned JSON document — the machine-
   * readable companion to the markdown / CSV exports. Used by the "Download
   * .json" button in the Show Summary modal. The output is a self-describing
   * archival file (ISO timestamps, resolved scene names, section colors,
   * pacing chart bar series + legend + summary) suitable for tour archival
   * and third-party post-show analytics. Pure-of-log modulo the
   * `generatedAt` timestamp; smoke tests pin a fixed `now` to make the
   * round-trip deterministic.
   */
  exportShowSummaryJson: () => string;

  // ----- Snippets ----------------------------------------------------------
  /**
   * Capture a partial-scene snippet from the current edit buffer.
   * Returns the new snippet's id, or null if the source isn't valid for
   * the requested kind (e.g. capturing channel-eq from a DCA).
   */
  captureSnippet: (
    kind: SnippetKind,
    source: SnippetSource,
    name?: string,
    note?: string
  ) => string | null;
  /**
   * Apply a snippet to a target. Returns true on success, false if the
   * snippet kind isn't compatible with the target.
   */
  applySnippet: (id: string, target: SnippetSource) => boolean;
  renameSnippet: (id: string, name: string, note?: string) => void;
  deleteSnippet: (id: string) => void;
  /** Import a JSON-encoded SnippetLibrary, merging by id (replace on collision). */
  importSnippets: (text: string) => { added: number; replaced: number } | { error: string };
  /** Serialize the snippet library to JSON for download. */
  exportSnippets: () => string;
  /** Wipe all snippets — used by tests and the "Forget saved data" affordance. */
  clearSnippets: () => void;

  // ----- Recall safes ------------------------------------------------------
  /**
   * Toggle a single per-element safe flag. `kind` + `index` identifies the
   * element (e.g. channel 5); `flag` names which subblock — set
   * `flag: 'whole'` for whole-element safe.
   */
  toggleSafe: (kind: SafeElementKind, index: number, flag: keyof SafeFlags) => void;
  /** Replace the safe flags for a single element wholesale (or remove them). */
  setSafeFlags: (kind: SafeElementKind, index: number, flags: SafeFlags) => void;
  /** Toggle a global safe (e.g., DCA assignments, routing). */
  toggleGlobalSafe: (flag: keyof SafeGlobals) => void;
  /** Master enable/disable — disabled means recallSlot ignores all safes. */
  setSafesEnabled: (on: boolean) => void;
  /** Wipe every safe. */
  clearSafes: () => void;

  // ----- Persistence -------------------------------------------------------
  /**
   * Wipe the locally-saved snapshot AND reset the store back to fresh-boot
   * defaults. Useful when the user wants a clean slate or hits a corrupt
   * persisted state.
   */
  forgetPersisted: () => void;

  // ----- Project / show bundle --------------------------------------------
  /**
   * Serialize the entire scene library + cue list to a versioned JSON
   * blob suitable for "Save project" / round-tripping between machines.
   */
  exportProject: () => string;
  /**
   * Replace the library and cue list from a previously exported project
   * blob. Returns a result describing what was loaded, or a string error.
   */
  importProject: (text: string) =>
    | { loaded: number; cues: number; importedSkills?: number; importedNotes?: number }
    | { error: string };
}

/** Maximum number of undo entries to retain. */
const HISTORY_LIMIT = 50;

/**
 * Build a `past`/`future` history update: append the previous `current` to
 * past (capped) and clear future. Use this in any setter that mutates current.
 */
function pushHistory(state: StoreState): { past: Scene[]; future: Scene[] } {
  const past = state.past.length >= HISTORY_LIMIT
    ? [...state.past.slice(state.past.length - HISTORY_LIMIT + 1), state.current]
    : [...state.past, state.current];
  return { past, future: [] };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptyLibrary(): SceneLibrary {
  const slots: (Scene | null)[] = new Array(100).fill(null);
  slots[0] = createDefaultScene(0, 'init', 'Default init scene');
  // Seed slot 1 with a representative demo so first-time users boot into
  // something interesting rather than an empty board.
  slots[1] = createDemoScene(1);
  return { slots, currentSlot: 1 };
}

/** Minimal-collision id generator — we don't need cryptographic uniqueness. */
let cueIdCounter = 0;
function makeCueId(): string {
  cueIdCounter += 1;
  return `cue_${Date.now().toString(36)}_${cueIdCounter.toString(36)}`;
}

/**
 * Show-log entries get their own counter so cue and log ids never collide
 * even if the same wall-clock millisecond produces both. Persists across
 * cycles via Date.now() in the prefix.
 */
let logIdCounter = 0;
function makeLogId(): string {
  logIdCounter += 1;
  return `log_${Date.now().toString(36)}_${logIdCounter.toString(36)}`;
}

/**
 * Append an entry to a show log, enforcing the cap by dropping oldest
 * entries when needed. Pure — returns a new log object so the existing one
 * stays referentially stable for components that subscribed to it. Exported
 * for unit tests; the store wraps it.
 */
export function appendShowLogEntry(log: ShowLog, entry: ShowLogEntry): ShowLog {
  const cap = log.cap > 0 ? log.cap : 1;
  const next = [...log.entries, entry];
  // Drop from the front until we're at or under cap. Single-shot append, so
  // splice is overkill — slice from the tail.
  const trimmed = next.length > cap ? next.slice(next.length - cap) : next;
  return { ...log, entries: trimmed };
}

function emptyCueList(): CueList {
  // Seed with a friendly first cue so new users see the structure rather than
  // a blank table. Cue 1.0 fires the demo scene that boots in slot 1.
  const first: Cue = {
    id: makeCueId(),
    number: '1.0',
    name: 'Top of show',
    sceneSlot: 1,
    skip: false,
    notes: 'Recall the demo scene as the show opens.',
  };
  return { cues: [first], pointer: 0, lastFired: -1 };
}

/**
 * True if the recall filter would actually do anything on a recall — at least
 * one element-level flag is set or one global is enabled. Used by recallSlot
 * to decide whether to mark the resulting edit buffer dirty.
 */
function hasAnySafes(rf: RecallFilter): boolean {
  for (const key in rf.elements) {
    const f = rf.elements[key];
    if (f.whole || f.preamp || f.gate || f.dyn || f.eq || f.insert ||
        f.sends || f.fader || f.mute || f.mix || f.config) {
      return true;
    }
  }
  const g = rf.globals;
  return !!(g.dcaAssignments || g.muteGroupAssignments || g.routing ||
            g.config || g.fxAlgorithms);
}

function setBitInBitfield(field: string, bit: number, on: boolean): string {
  const arr = field.split('');
  while (arr.length <= bit) arr.push('0');
  arr[bit] = on ? '1' : '0';
  return arr.join('');
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Pull persisted state out of localStorage if any, falling back to the
 * fresh-boot defaults. We hydrate the library, edit buffer, dirty flag,
 * and cue list — everything else (undo history, transient view state) is
 * deliberately reset on each load.
 */
function initialState(): {
  library: SceneLibrary;
  current: Scene;
  dirty: boolean;
  cueList: CueList;
  snippetLibrary: SnippetLibrary;
  tempoBpm: number;
  recallFilter: RecallFilter;
  showClock: ShowClock;
  showLog: ShowLog;
  showPrefs: ShowPrefs;
} {
  const persisted = loadPersisted();
  if (persisted) {
    // Show-clock back-compat: if the persisted blob is one running
    // (`startedAt` non-null), normalize it to a paused clock at its current
    // baseline elapsed. Otherwise a refresh during a running show would
    // double-count by starting a fresh `startedAt` window. Operators can
    // resume manually if they want — auto-resume after a refresh is too
    // surprising for a show timer.
    let showClock = persisted.showClock ?? emptyShowClock();
    if (showClock.running && showClock.startedAt !== null) {
      const elapsed = computeShowElapsed(showClock, Date.now());
      showClock = {
        ...showClock,
        running: false,
        baseElapsed: elapsed,
        startedAt: null,
      };
    }
    return {
      library: persisted.library,
      current: persisted.current,
      dirty: persisted.dirty,
      cueList: persisted.cueList,
      snippetLibrary: persisted.snippetLibrary,
      tempoBpm: persisted.tempoBpm,
      recallFilter: persisted.recallFilter ?? emptyRecallFilter(),
      showClock,
      showLog: persisted.showLog ?? emptyShowLog(),
      showPrefs: persisted.showPrefs ?? emptyShowPrefs(),
    };
  }
  return {
    library: emptyLibrary(),
    current: cloneScene(createDemoScene(1)),
    dirty: false,
    cueList: emptyCueList(),
    snippetLibrary: { snippets: [] },
    tempoBpm: 120,
    recallFilter: emptyRecallFilter(),
    showClock: emptyShowClock(),
    showLog: emptyShowLog(),
    showPrefs: emptyShowPrefs(),
  };
}

const _initial = initialState();

export const useStore = create<StoreState>((set, get) => ({
  library: _initial.library,
  // Boot into the demo scene by default — readable for first-time users —
  // unless a persisted edit buffer was rehydrated above.
  current: _initial.current,
  dirty: _initial.dirty,
  past: [],
  future: [],
  view: 'console',
  bank: 'CH_1_16',
  consoleScreen: 'home',
  activeEqBand: 2,
  selected: { kind: 'channel', index: 1 },
  cueList: _initial.cueList,
  snippetLibrary: _initial.snippetLibrary,
  tempoBpm: _initial.tempoBpm,
  recallFilter: _initial.recallFilter,
  showClock: _initial.showClock,
  showLog: _initial.showLog,
  showPrefs: _initial.showPrefs,

  // ---- View / selection ----------------------------------------------------
  setView: (view) => set({ view }),
  setBank: (bank) => set({ bank }),
  setConsoleScreen: (consoleScreen) => set({ consoleScreen }),
  setActiveEqBand: (i) => set({ activeEqBand: Math.max(0, Math.min(3, Math.round(i))) }),
  selectRef: (selected) => set({ selected }),
  setTempoBpm: (bpm) => {
    if (!Number.isFinite(bpm)) return;
    const clamped = Math.max(20, Math.min(400, bpm));
    set({ tempoBpm: clamped });
  },

  // ---- Show clock ----------------------------------------------------------
  // The clock decomposes into baseElapsed + an optional running window so we
  // never have to update the store on every frame; the UI computes the
  // displayed value from these fields. See {@link ShowClock} for details.
  startShowClock: () => set((s) => {
    if (s.showClock.running) return s;
    return {
      showClock: { ...s.showClock, running: true, startedAt: Date.now() },
    };
  }),
  pauseShowClock: () => set((s) => {
    if (!s.showClock.running) return s;
    const now = Date.now();
    const startedAt = s.showClock.startedAt ?? now;
    return {
      showClock: {
        ...s.showClock,
        running: false,
        baseElapsed: s.showClock.baseElapsed + Math.max(0, now - startedAt),
        startedAt: null,
      },
    };
  }),
  resetShowClock: () => set((s) => ({
    showClock: {
      ...s.showClock,
      baseElapsed: 0,
      // If it's running, slide the window's anchor to "now" so elapsed
      // reads zero immediately and continues from there.
      startedAt: s.showClock.running ? Date.now() : null,
    },
  })),
  setShowClockAutoStart: (on) => set((s) => ({
    showClock: { ...s.showClock, autoStartOnGo: on },
  })),
  getShowElapsed: () => computeShowElapsed(get().showClock, Date.now()),
  setShowLookahead: (n) => set((s) => {
    const next = clampLookahead(n);
    if (next === s.showPrefs.lookahead) return s;
    return { showPrefs: { ...s.showPrefs, lookahead: next } };
  }),
  setShowTargetMs: (ms) => set((s) => {
    const next = clampShowTargetMs(ms);
    if (next === s.showPrefs.targetMs) return s;
    return { showPrefs: { ...s.showPrefs, targetMs: next } };
  }),
  // Marker label presets — the operator-curated chip row in Show Mode's
  // marker compose box. Always store the clamped list; if the clamp is
  // a no-op (same array, same order, same casing) we return identity so
  // the persistence layer doesn't churn the disk on a no-op write.
  setMarkerPresets: (next) => set((s) => {
    const cleaned = clampMarkerPresets(next);
    const cur = s.showPrefs.markerPresets;
    if (cleaned.length === cur.length && cleaned.every((v, i) => v === cur[i])) {
      return s;
    }
    return { showPrefs: { ...s.showPrefs, markerPresets: cleaned } };
  }),

  // ---- Undo / redo ---------------------------------------------------------
  undo: () => set((s) => {
    if (s.past.length === 0) return s;
    const past = s.past.slice();
    const previous = past.pop()!;
    return {
      past,
      future: [...s.future, s.current],
      current: previous,
      dirty: true,
    };
  }),
  redo: () => set((s) => {
    if (s.future.length === 0) return s;
    const future = s.future.slice();
    const next = future.pop()!;
    return {
      past: [...s.past, s.current],
      future,
      current: next,
      dirty: true,
    };
  }),
  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,

  // ---- Scene library -------------------------------------------------------
  saveCurrentToSlot: (slot, name, note) => {
    const { current, library } = get();
    const updated = cloneScene(current, {
      slot,
      name: name ?? current.meta.name,
      note: note ?? current.meta.note,
    });
    const slots = [...library.slots];
    slots[slot] = updated;
    set({
      library: { ...library, slots, currentSlot: slot },
      current: cloneScene(updated),
      dirty: false,
      past: [],
      future: [],
    });
  },

  recallSlot: (slot) => {
    const { library, current, recallFilter } = get();
    const target = library.slots[slot];
    if (!target) return;
    // Apply recall safes — any element/block flagged safe is preserved
    // from the live edit buffer rather than overwritten by the recalled
    // scene. Filter is bypassed entirely if `enabled` is false.
    const merged = applyRecallFilter(target, current, recallFilter);
    // Stamp the recalled scene's meta onto the merged result so the slot
    // identity (name + slot index) reflects the recalled scene rather than
    // the previously-edited one. Otherwise a "whole console safe + recall
    // slot 4" leaves you on slot 4 but with slot 3's name in the header.
    merged.meta = { ...target.meta };
    set({
      library: { ...library, currentSlot: slot },
      current: merged,
      // If any safes fired, the scene-as-loaded differs from the slot —
      // mark dirty so the operator sees the asymmetry. If the filter was
      // disabled or nothing was safed, the recall is clean.
      dirty: recallFilter.enabled && hasAnySafes(recallFilter),
      past: [],
      future: [],
    });
  },

  duplicateSlot: (from, to) => {
    const { library } = get();
    const src = library.slots[from];
    if (!src) return;
    const slots = [...library.slots];
    slots[to] = cloneScene(src, { slot: to, name: `${src.meta.name} copy` });
    set({ library: { ...library, slots } });
  },

  deleteSlot: (slot) => {
    if (slot === 0) return; // protect init
    const { library } = get();
    const slots = [...library.slots];
    slots[slot] = null;
    set({ library: { ...library, slots } });
  },

  renameSlot: (slot, name, note) => {
    const { library } = get();
    const target = library.slots[slot];
    if (!target) return;
    const updated = cloneScene(target, { name, note: note ?? target.meta.note });
    const slots = [...library.slots];
    slots[slot] = updated;
    set({ library: { ...library, slots } });
    if (library.currentSlot === slot) {
      set({ current: cloneScene(updated) });
    }
  },

  newScene: () => {
    const fresh = createDefaultScene(0, 'init');
    set({ current: fresh, dirty: false, past: [], future: [] });
  },

  // ---- File I/O ------------------------------------------------------------
  importScn: (text, slot) => {
    const targetSlot = slot ?? get().library.currentSlot;
    // Thread the active firmware registry through parse so a non-default
    // firmware target can suppress its known-quirk warnings on a real
    // export from that console.
    const result = parseScene(text, targetSlot, getActiveRegistry());
    const { library } = get();
    const slots = [...library.slots];
    slots[targetSlot] = result.scene;
    set({
      library: { ...library, slots, currentSlot: targetSlot },
      current: cloneScene(result.scene),
      dirty: false,
      past: [],
      future: [],
    });
    return { passthrough: result.passthroughCount, total: result.totalLines };
  },

  exportCurrent: () => writeScene(get().current, getActiveRegistry()),
  exportSlot: (slot) => {
    const target = get().library.slots[slot];
    return target ? writeScene(target, getActiveRegistry()) : null;
  },

  // ---- Helpers for mutation ------------------------------------------------
  // (Each setter clones what it touches and marks dirty.)
  setChannelFader: (idx, v) => set((s) => withChannel(s, idx, (c) => { c.mix.fader = v; })),
  setChannelMute: (idx, on) => set((s) => withChannel(s, idx, (c) => { c.mix.on = !on; })),
  setChannelPan: (idx, pan) => set((s) => withChannel(s, idx, (c) => { c.mix.pan = pan; })),
  setChannelName: (idx, name) => set((s) => withChannel(s, idx, (c) => { c.config.name = name; })),
  setChannelColor: (idx, color) => set((s) => withChannel(s, idx, (c) => { c.config.color = color; })),
  setChannelIcon: (idx, icon) => set((s) => withChannel(s, idx, (c) => {
    c.config.icon = Math.max(1, Math.min(74, Math.round(icon)));
  })),
  setChannelPreampTrim: (idx, trim) => set((s) => withChannel(s, idx, (c) => { c.preamp.trim = trim; })),
  setChannelPreampInvert: (idx, on) => set((s) => withChannel(s, idx, (c) => { c.preamp.invert = on; })),
  setHeadampGain: (haIndex, gain) => set((s) => {
    if (haIndex < 0 || haIndex >= s.current.headamps.length) return s;
    const cur = cloneSceneShallow(s.current);
    cur.headamps[haIndex] = { ...cur.headamps[haIndex], gain };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setChannelHpSlope: (idx, slope) => set((s) => withChannel(s, idx, (c) => { c.preamp.hpslope = slope; })),
  setChannelDelay: (idx, on, time) => set((s) => withChannel(s, idx, (c) => {
    c.delay = { on, time };
  })),
  setChannelInsert: (idx, on, pos, sel) => set((s) => withChannel(s, idx, (c) => {
    c.insert = { on, pos, sel };
  })),

  setChannelPhantom: (idx, on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const ch = cur.channels[idx - 1];
    if (!ch) return s;
    const haIndex = ch.config.source;
    if (haIndex >= 0 && haIndex < cur.headamps.length) {
      cur.headamps[haIndex] = { ...cur.headamps[haIndex], phantom: on };
    }
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),

  setChannelHpf: (idx, on, freq) => set((s) => withChannel(s, idx, (c) => {
    c.preamp.hpon = on;
    c.preamp.hpf = freq;
  })),

  setChannelEqBand: (idx, band, b) => set((s) => withChannel(s, idx, (c) => {
    if (band >= 0 && band < c.eq.bands.length) c.eq.bands[band] = b;
  })),
  setChannelEqOn: (idx, on) => set((s) => withChannel(s, idx, (c) => { c.eq.on = on; })),
  setChannelDynOn: (idx, on) => set((s) => withChannel(s, idx, (c) => { c.dyn.on = on; })),
  setChannelDynParam: (idx, key, value) =>
    set((s) => withChannel(s, idx, (c) => { (c.dyn as any)[key] = value; })),
  setChannelGateOn: (idx, on) => set((s) => withChannel(s, idx, (c) => { c.gate.on = on; })),
  setChannelGateParam: (idx, key, value) =>
    set((s) => withChannel(s, idx, (c) => { (c.gate as any)[key] = value; })),
  setChannelSend: (idx, busIdx, send) => set((s) => withChannel(s, idx, (c) => {
    if (busIdx < 1 || busIdx > 16) return;
    const cur = c.mix.sends[busIdx] ?? { on: false, level: 0, pan: 0, tap: 'POST', panFollow: false };
    c.mix.sends[busIdx] = { ...cur, ...send };
  })),
  setDcaAssign: (idx, dca, on) => set((s) => withChannel(s, idx, (c) => {
    c.grp.dca = setBitInBitfield(c.grp.dca.padEnd(8, '0'), dca - 1, on);
  })),
  setMuteAssign: (idx, mg, on) => set((s) => withChannel(s, idx, (c) => {
    c.grp.mute = setBitInBitfield(c.grp.mute.padEnd(6, '0'), mg - 1, on);
  })),
  setAuxDcaAssign: (idx, dca, on) => set((s) => withAux(s, idx, (a) => {
    a.grp.dca = setBitInBitfield(a.grp.dca.padEnd(8, '0'), dca - 1, on);
  })),
  setAuxMuteAssign: (idx, mg, on) => set((s) => withAux(s, idx, (a) => {
    a.grp.mute = setBitInBitfield(a.grp.mute.padEnd(6, '0'), mg - 1, on);
  })),
  setFxRtnDcaAssign: (idx, dca, on) => set((s) => withFxRtn(s, idx, (f) => {
    f.grp.dca = setBitInBitfield(f.grp.dca.padEnd(8, '0'), dca - 1, on);
  })),
  setFxRtnMuteAssign: (idx, mg, on) => set((s) => withFxRtn(s, idx, (f) => {
    f.grp.mute = setBitInBitfield(f.grp.mute.padEnd(6, '0'), mg - 1, on);
  })),
  setBusDcaAssign: (idx, dca, on) => set((s) => withBus(s, idx, (b) => {
    b.grp.dca = setBitInBitfield(b.grp.dca.padEnd(8, '0'), dca - 1, on);
  })),
  setBusMuteAssign: (idx, mg, on) => set((s) => withBus(s, idx, (b) => {
    b.grp.mute = setBitInBitfield(b.grp.mute.padEnd(6, '0'), mg - 1, on);
  })),
  setChannelAutomix: (idx, group, weight) => set((s) => withChannel(s, idx, (c) => {
    c.automix = { group, weight };
  })),
  setAutomixEnable: (on) => set((s) => withConfig(s, (cfg) => { cfg.amixenable = on; })),

  // ---- Aux input setters ---------------------------------------------------
  setAuxFader: (idx, v) => set((s) => withAux(s, idx, (a) => { a.mix.fader = v; })),
  setAuxMute: (idx, on) => set((s) => withAux(s, idx, (a) => { a.mix.on = !on; })),
  setAuxPan: (idx, pan) => set((s) => withAux(s, idx, (a) => { a.mix.pan = pan; })),
  setAuxName: (idx, name) => set((s) => withAux(s, idx, (a) => { a.config.name = name; })),
  setAuxColor: (idx, color) => set((s) => withAux(s, idx, (a) => { a.config.color = color; })),
  setAuxEqBand: (idx, band, eb) => set((s) => withAux(s, idx, (a) => {
    if (band >= 0 && band < a.eq.bands.length) a.eq.bands[band] = eb;
  })),
  setAuxEqOn: (idx, on) => set((s) => withAux(s, idx, (a) => { a.eq.on = on; })),
  setAuxSend: (idx, busIdx, send) => set((s) => withAux(s, idx, (a) => {
    if (busIdx < 1 || busIdx > 16) return;
    const cur = a.mix.sends[busIdx] ?? { on: false, level: 0, pan: 0, tap: 'POST', panFollow: false };
    a.mix.sends[busIdx] = { ...cur, ...send };
  })),

  // ---- FX return setters ---------------------------------------------------
  setFxRtnFader: (idx, v) => set((s) => withFxRtn(s, idx, (f) => { f.mix.fader = v; })),
  setFxRtnMute: (idx, on) => set((s) => withFxRtn(s, idx, (f) => { f.mix.on = !on; })),
  setFxRtnPan: (idx, pan) => set((s) => withFxRtn(s, idx, (f) => { f.mix.pan = pan; })),
  setFxRtnName: (idx, name) => set((s) => withFxRtn(s, idx, (f) => { f.config.name = name; })),
  setFxRtnColor: (idx, color) => set((s) => withFxRtn(s, idx, (f) => { f.config.color = color; })),
  setFxRtnEqBand: (idx, band, eb) => set((s) => withFxRtn(s, idx, (f) => {
    if (band >= 0 && band < f.eq.bands.length) f.eq.bands[band] = eb;
  })),
  setFxRtnEqOn: (idx, on) => set((s) => withFxRtn(s, idx, (f) => { f.eq.on = on; })),
  setFxRtnSend: (idx, busIdx, send) => set((s) => withFxRtn(s, idx, (f) => {
    if (busIdx < 1 || busIdx > 16) return;
    const cur = f.mix.sends[busIdx] ?? { on: false, level: 0, pan: 0, tap: 'POST', panFollow: false };
    f.mix.sends[busIdx] = { ...cur, ...send };
  })),

  // ---- Bus / matrix / main / DCA setters -----------------------------------
  setBusFader: (idx, v) => set((s) => withBus(s, idx, (b) => { b.mix.fader = v; })),
  setBusMute: (idx, on) => set((s) => withBus(s, idx, (b) => { b.mix.on = !on; })),
  setBusName: (idx, name) => set((s) => withBus(s, idx, (b) => { b.config.name = name; })),
  setBusColor: (idx, color) => set((s) => withBus(s, idx, (b) => { b.config.color = color; })),
  setBusEqBand: (idx, band, eb) => set((s) => withBus(s, idx, (b) => {
    if (band >= 0 && band < b.eq.bands.length) b.eq.bands[band] = eb;
  })),
  setBusEqOn: (idx, on) => set((s) => withBus(s, idx, (b) => { b.eq.on = on; })),
  setBusSend: (idx, mtxIdx, on, level) => set((s) => withBus(s, idx, (b) => {
    if (mtxIdx < 1 || mtxIdx > 6) return;
    b.mix.sends[mtxIdx] = { on, level, tap: b.mix.sends[mtxIdx]?.tap ?? 'POST' };
  })),

  setMatrixFader: (idx, v) => set((s) => withMatrix(s, idx, (m) => { m.mix.fader = v; })),
  setMatrixMute: (idx, on) => set((s) => withMatrix(s, idx, (m) => { m.mix.on = !on; })),
  setMatrixName: (idx, name) => set((s) => withMatrix(s, idx, (m) => { m.config.name = name; })),
  setMatrixEqBand: (idx, band, eb) => set((s) => withMatrix(s, idx, (m) => {
    if (band >= 0 && band < m.eq.bands.length) m.eq.bands[band] = eb;
  })),
  setMatrixEqOn: (idx, on) => set((s) => withMatrix(s, idx, (m) => { m.eq.on = on; })),

  setMainStFader: (v) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    cur.main.st.mix.fader = v;
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainStMute: (on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    cur.main.st.mix.on = !on;
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainStEqBand: (band, eb) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const next = JSON.parse(JSON.stringify(cur.main.st)) as typeof cur.main.st;
    if (band >= 0 && band < next.eq.bands.length) next.eq.bands[band] = eb;
    cur.main = { ...cur.main, st: next };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainStEqOn: (on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const next = JSON.parse(JSON.stringify(cur.main.st)) as typeof cur.main.st;
    next.eq.on = on;
    cur.main = { ...cur.main, st: next };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainMFader: (v) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    cur.main.m.mix.fader = v;
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainMMute: (on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    cur.main.m.mix.on = !on;
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainMEqBand: (band, eb) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const next = JSON.parse(JSON.stringify(cur.main.m)) as typeof cur.main.m;
    if (band >= 0 && band < next.eq.bands.length) next.eq.bands[band] = eb;
    cur.main = { ...cur.main, m: next };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setMainMEqOn: (on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const next = JSON.parse(JSON.stringify(cur.main.m)) as typeof cur.main.m;
    next.eq.on = on;
    cur.main = { ...cur.main, m: next };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),

  setDcaFader: (idx, v) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    if (cur.dcas[idx - 1]) cur.dcas[idx - 1] = { ...cur.dcas[idx - 1], fader: v };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setDcaMute: (idx, on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    if (cur.dcas[idx - 1]) cur.dcas[idx - 1] = { ...cur.dcas[idx - 1], on: !on };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setDcaName: (idx, name) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    if (cur.dcas[idx - 1]) {
      cur.dcas[idx - 1] = {
        ...cur.dcas[idx - 1],
        config: { ...cur.dcas[idx - 1].config, name },
      };
    }
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),

  // ---- FX rack ------------------------------------------------------------
  setFxRackType: (idx, type) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const rack = cur.fxRacks[idx - 1];
    if (!rack) return s;
    cur.fxRacks[idx - 1] = { ...rack, type };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setFxRackSource: (idx, source) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const rack = cur.fxRacks[idx - 1];
    if (!rack) return s;
    cur.fxRacks[idx - 1] = { ...rack, source };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setFxRackParam: (idx, paramIdx, value) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    const rack = cur.fxRacks[idx - 1];
    if (!rack) return s;
    const params = rack.params.slice();
    while (params.length <= paramIdx) params.push(0);
    params[paramIdx] = value;
    cur.fxRacks[idx - 1] = { ...rack, params };
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),

  setOutputMain: (idx, src) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    if (cur.outputs.mains[idx - 1]) {
      cur.outputs.mains[idx - 1] = { ...cur.outputs.mains[idx - 1], src };
    }
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),
  setOutputMainPos: (idx, pos) => set((s) => withMain(s, idx, (o) => ({ ...o, pos }))),
  setOutputMainInvert: (idx, invert) => set((s) => withMain(s, idx, (o) => ({ ...o, invert }))),

  setOutputAux: (idx, src) => set((s) => withAuxOut(s, idx, (o) => ({ ...o, src }))),
  setOutputAuxPos: (idx, pos) => set((s) => withAuxOut(s, idx, (o) => ({ ...o, pos }))),
  setOutputAuxInvert: (idx, invert) => set((s) => withAuxOut(s, idx, (o) => ({ ...o, invert }))),

  setOutputP16: (idx, src) => set((s) => withP16(s, idx, (o) => ({ ...o, src }))),
  setOutputP16Pos: (idx, pos) => set((s) => withP16(s, idx, (o) => ({ ...o, pos }))),
  setOutputP16Invert: (idx, invert) => set((s) => withP16(s, idx, (o) => ({ ...o, invert }))),
  setOutputP16Iso: (idx, iso) => set((s) => withP16(s, idx, (o) => ({ ...o, iso }))),

  setMuteGroup: (mg, on) => set((s) => {
    const cur = cloneSceneShallow(s.current);
    cur.config = { ...cur.config, mute: [...cur.config.mute] as ConfigBlockMuteTuple };
    cur.config.mute[mg - 1] = on;
    return { current: cur, dirty: true, ...pushHistory(s) };
  }),

  // ---- Channel templates --------------------------------------------------
  // Applies a curated set of scribble-strip labels (name + color, optional
  // icon) to a contiguous range of channels in a single batched mutation.
  // Slots whose target channel exceeds 32 are clipped silently — the caller
  // (the picker UI) constrains startIndex via maxStartFor() but we double-
  // check here so a stale numeric input can't overflow the channels array.
  applyChannelTemplate: (templateId, startIndex) => {
    const tmpl = findTemplate(templateId);
    if (!tmpl) return 0;
    let written = 0;
    set((s) => {
      const cur = cloneSceneShallow(s.current);
      // Deep-clone every channel we're going to touch so the originals in
      // history (s.current.channels[i-1]) remain immutable for undo.
      for (const slot of tmpl.slots) {
        const idx = startIndex + slot.offset;
        if (idx < 1 || idx > 32) continue;
        const old = cur.channels[idx - 1];
        if (!old) continue;
        const next: Channel = JSON.parse(JSON.stringify(old));
        next.config.name = slot.name;
        next.config.color = slot.color;
        if (typeof slot.icon === 'number') {
          next.config.icon = Math.max(1, Math.min(74, Math.round(slot.icon)));
        }
        cur.channels[idx - 1] = next;
        written += 1;
      }
      if (written === 0) return s;
      return { current: cur, dirty: true, ...pushHistory(s) };
    });
    return written;
  },

  // ---- Smart agent --------------------------------------------------------
  // Single-transaction apply for agent plans. The dry-run lives in
  // src/core/agent/apply.ts; we just call into it, push history once, and
  // hand the per-step error report back to the caller (the AgentBar UI
  // surfaces failed steps inline). When every step is invalid we deliberately
  // still push a history entry — the user pressed Apply, so they expect Undo
  // to dismiss it cleanly even in the no-op case.
  applyAgentPlan: (steps) => {
    let aggregate: import('./agent/types').AgentApplyResult = { applied: 0, errors: [] };

    // Phase 1 — scene mutations. applyAgentSteps filters out store-ops
    // automatically, runs every scene-op against a single deep clone, and
    // pushes ONE history entry. This keeps the per-scene-op contract: the
    // user gets exactly one undo step for every scene change in the plan.
    set((s) => {
      const { scene, result } = applyAgentSteps(s.current, steps);
      aggregate.applied += result.applied;
      aggregate.errors.push(...result.errors);
      if (result.applied === 0) return s;
      return { current: scene, dirty: true, ...pushHistory(s) };
    });

    // Phase 2 — store-level mutations (library / cue list). These don't
    // share the scene-undo model: library ops reset the scene history (same
    // as recallSlot / saveCurrentToSlot do today) and cue ops live outside
    // history entirely. We dispatch them in order so a chain like
    // "duplicate slot 1 → 5, then rename slot 5" produces the right result.
    const api = get();
    steps.forEach((step, i) => {
      const op = step.op;
      try {
        switch (op.op) {
          case 'library.saveToSlot':
            api.saveCurrentToSlot(op.slot, op.name, op.note);
            aggregate.applied += 1;
            break;
          case 'library.recallSlot':
            api.recallSlot(op.slot);
            aggregate.applied += 1;
            break;
          case 'library.duplicateSlot':
            api.duplicateSlot(op.from, op.to);
            aggregate.applied += 1;
            break;
          case 'library.deleteSlot':
            api.deleteSlot(op.slot);
            aggregate.applied += 1;
            break;
          case 'library.renameSlot':
            api.renameSlot(op.slot, op.name, op.note);
            aggregate.applied += 1;
            break;
          case 'cue.add':
            api.addCue({
              number: op.number,
              name: op.name,
              sceneSlot: op.sceneSlot ?? -1,
              notes: op.notes,
            });
            aggregate.applied += 1;
            break;
          case 'cue.duplicate': {
            const newId = api.duplicateCue(op.cueId);
            if (!newId) {
              aggregate.errors.push({ stepIndex: i, message: `cue ${op.cueId} not found` });
            } else {
              aggregate.applied += 1;
            }
            break;
          }
          case 'cue.update':
            api.updateCue(op.cueId, {
              ...(op.name      !== undefined ? { name: op.name } : {}),
              ...(op.number    !== undefined ? { number: op.number } : {}),
              ...(op.sceneSlot !== undefined ? { sceneSlot: op.sceneSlot } : {}),
              ...(op.notes     !== undefined ? { notes: op.notes } : {}),
              ...(op.skip      !== undefined ? { skip: op.skip } : {}),
            });
            aggregate.applied += 1;
            break;
          case 'cue.delete':
            api.deleteCue(op.cueId);
            aggregate.applied += 1;
            break;
          case 'cue.fire':
            api.fireCue(op.index);
            aggregate.applied += 1;
            break;
          default:
            // Scene op — already handled in phase 1, ignore here.
            break;
        }
      } catch (err) {
        aggregate.errors.push({
          stepIndex: i,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });
    return aggregate;
  },

  // ---- Stereo link bitfields ----------------------------------------------
  setLinkPair: (kind, pairIdx, on) => set((s) => withConfig(s, (cfg) => {
    const len = (cfg as any)[kind].length as number;
    const idx = pairIdx - 1;
    if (idx < 0 || idx >= len) return;
    (cfg as any)[kind] = setBitInBitfield(((cfg as any)[kind] as string).padEnd(len, '0'), idx, on);
  })),
  setLinkConfig: (key, on) => set((s) => withConfig(s, (cfg) => {
    cfg.linkcfg = { ...cfg.linkcfg, [key]: on };
  })),

  // ---- Channel source patching --------------------------------------------
  setChannelSource: (idx, source) => set((s) => withChannel(s, idx, (c) => { c.config.source = source; })),

  // ---- Mono / center -------------------------------------------------------
  setMonoMode: (mode) => set((s) => withConfig(s, (cfg) => { cfg.mono = { ...cfg.mono, mode }; })),
  setMonoLink: (link) => set((s) => withConfig(s, (cfg) => { cfg.mono = { ...cfg.mono, link }; })),

  // ---- Solo ----------------------------------------------------------------
  setSoloSource: (source) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, source }; })),
  setSoloChMode: (chmode) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, chmode }; })),
  setSoloBusMode: (busmode) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, busmode }; })),
  setSoloDcaMode: (dcamode) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, dcamode }; })),
  setSoloMasterCtrl: (masterctrl) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, masterctrl }; })),
  setSoloDim: (dim) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, dim }; })),
  setSoloDimAtt: (dimatt) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, dimatt }; })),
  setSoloMono: (mono) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, mono }; })),
  setSoloLevel: (level) => set((s) => withConfig(s, (cfg) => { cfg.solo = { ...cfg.solo, level }; })),
  setSoloDelay: (on, time) => set((s) => withConfig(s, (cfg) => {
    cfg.solo = { ...cfg.solo, delay: { on, time } };
  })),

  // ---- Oscillator ----------------------------------------------------------
  setOscType: (type) => set((s) => withConfig(s, (cfg) => { cfg.osc = { ...cfg.osc, type }; })),
  setOscDest: (dest) => set((s) => withConfig(s, (cfg) => { cfg.osc = { ...cfg.osc, dest }; })),
  setOscFreq: (which, hz) => set((s) => withConfig(s, (cfg) => {
    cfg.osc = { ...cfg.osc, [which]: hz };
  })),
  setOscLevel: (level) => set((s) => withConfig(s, (cfg) => { cfg.osc = { ...cfg.osc, level }; })),

  // ---- Talkback ------------------------------------------------------------
  setTalkLevel: (which, level) => set((s) => withConfig(s, (cfg) => {
    cfg.talk = { ...cfg.talk, [which]: { ...cfg.talk[which], level } };
  })),
  setTalkLatch: (which, latch) => set((s) => withConfig(s, (cfg) => {
    cfg.talk = { ...cfg.talk, [which]: { ...cfg.talk[which], latch } };
  })),
  setTalkDim: (which, dim) => set((s) => withConfig(s, (cfg) => {
    cfg.talk = { ...cfg.talk, [which]: { ...cfg.talk[which], dim } };
  })),
  setTalkSource: (which, source) => set((s) => withConfig(s, (cfg) => {
    cfg.talk = { ...cfg.talk, [which]: { ...cfg.talk[which], source } };
  })),

  // ---- Cue list -----------------------------------------------------------
  // Cues live outside the undo history — operators want stable show data even
  // when they undo channel-level edits. Each cue references a scene slot;
  // firing a cue just delegates to recallSlot.
  addCue: (partial) => {
    const id = makeCueId();
    set((s) => {
      const existing = s.cueList.cues;
      const nextNumber = partial?.number ?? defaultCueNumber(existing);
      const cue: Cue = {
        id,
        number: nextNumber,
        name: partial?.name ?? 'New cue',
        sceneSlot: partial?.sceneSlot ?? -1,
        skip: partial?.skip ?? false,
        notes: partial?.notes ?? '',
        // Only persist followMs when explicitly set — keeps the export shape
        // tidy for the common case (manual cues).
        ...(partial?.followMs && partial.followMs > 0 ? { followMs: partial.followMs } : {}),
        // Same conditional shape for the optional color / category tags so a
        // cue without either remains a tight JSON object.
        ...(partial?.color && partial.color !== 'OFF' ? { color: partial.color } : {}),
        ...(partial?.category && partial.category.length > 0 ? { category: partial.category } : {}),
      };
      const cues = [...existing, cue];
      return {
        cueList: {
          ...s.cueList,
          cues,
          // If the pointer was at end-of-list, keep it pointing at the new cue
          // so the operator can immediately fire it.
          pointer: s.cueList.pointer === -1 ? cues.length - 1 : s.cueList.pointer,
        },
      };
    });
    return id;
  },

  // Insert a copy of `id` immediately after it. New cue gets a bumped number
  // (e.g. "3.0" -> "3.1") so it sits between this cue and the next without
  // colliding. All other settings — name, scene target, follow time, notes,
  // skip flag — are preserved verbatim. Useful when scripting a series of
  // similar transitions.
  duplicateCue: (id) => {
    const newId = makeCueId();
    let inserted = false;
    set((s) => {
      const idx = s.cueList.cues.findIndex((c) => c.id === id);
      if (idx === -1) return s;
      const src = s.cueList.cues[idx];
      const next = s.cueList.cues[idx + 1];
      const copy: Cue = {
        ...src,
        id: newId,
        number: bumpCueNumber(src.number, next?.number),
        name: src.name ? `${src.name} copy` : src.name,
      };
      const cues = [...s.cueList.cues];
      cues.splice(idx + 1, 0, copy);
      // Re-anchor pointer/lastFired around the inserted index so existing
      // arming/last-fired indicators stay on the same cue.
      let { pointer, lastFired } = s.cueList;
      if (pointer > idx) pointer += 1;
      if (lastFired > idx) lastFired += 1;
      inserted = true;
      return { cueList: { ...s.cueList, cues, pointer, lastFired } };
    });
    return inserted ? newId : null;
  },

  // Insert a clean cue immediately after `id`. Same numbering heuristic as
  // duplicateCue (bisect between this and next; bump 0.1 if there's no
  // room) but with default values for everything else — fresh slate, not a
  // copy. Real-world workflow: an engineer realizes during rehearsal they
  // need a cue between 3.0 and 4.0 that's structurally different from the
  // surrounding cues; "Insert after" gives them an empty placeholder
  // numbered 3.5 with no inherited baggage.
  insertCueAfter: (id, partial) => {
    const newId = makeCueId();
    let inserted = false;
    set((s) => {
      const idx = s.cueList.cues.findIndex((c) => c.id === id);
      if (idx === -1) return s;
      const src = s.cueList.cues[idx];
      const next = s.cueList.cues[idx + 1];
      const cue: Cue = {
        id: newId,
        number: partial?.number ?? bumpCueNumber(src.number, next?.number),
        name: partial?.name ?? 'New cue',
        sceneSlot: partial?.sceneSlot ?? -1,
        skip: partial?.skip ?? false,
        notes: partial?.notes ?? '',
        ...(partial?.followMs && partial.followMs > 0 ? { followMs: partial.followMs } : {}),
        ...(partial?.color && partial.color !== 'OFF' ? { color: partial.color } : {}),
        ...(partial?.category && partial.category.length > 0 ? { category: partial.category } : {}),
      };
      const cues = [...s.cueList.cues];
      cues.splice(idx + 1, 0, cue);
      let { pointer, lastFired } = s.cueList;
      if (pointer > idx) pointer += 1;
      if (lastFired > idx) lastFired += 1;
      inserted = true;
      return { cueList: { ...s.cueList, cues, pointer, lastFired } };
    });
    return inserted ? newId : null;
  },

  // Mirror of insertCueAfter: a clean cue placed immediately before `id`.
  // Numbering bisects between the previous cue and `id`; if there's no
  // previous cue (i.e. inserting at the top of the list), step down by 0.1
  // from `id`'s number so the new cue still sorts ahead. Falls back to "0.5"
  // if neither number parses.
  insertCueBefore: (id, partial) => {
    const newId = makeCueId();
    let inserted = false;
    set((s) => {
      const idx = s.cueList.cues.findIndex((c) => c.id === id);
      if (idx === -1) return s;
      const target = s.cueList.cues[idx];
      const prev = idx > 0 ? s.cueList.cues[idx - 1] : undefined;
      // Pick a number that fits before the target. If prev exists, bisect.
      // If not, step down by 0.1 from the target — or fall back to 0.5 if
      // the target's number isn't parseable.
      let chosen: string;
      if (partial?.number !== undefined) {
        chosen = partial.number;
      } else if (prev) {
        chosen = bumpCueNumber(prev.number, target.number);
      } else {
        const t = parseFloat(target.number);
        if (!Number.isNaN(t) && t > 0.1) {
          chosen = (t - 0.1).toFixed(1);
        } else {
          chosen = '0.5';
        }
      }
      const cue: Cue = {
        id: newId,
        number: chosen,
        name: partial?.name ?? 'New cue',
        sceneSlot: partial?.sceneSlot ?? -1,
        skip: partial?.skip ?? false,
        notes: partial?.notes ?? '',
        ...(partial?.followMs && partial.followMs > 0 ? { followMs: partial.followMs } : {}),
        ...(partial?.color && partial.color !== 'OFF' ? { color: partial.color } : {}),
        ...(partial?.category && partial.category.length > 0 ? { category: partial.category } : {}),
      };
      const cues = [...s.cueList.cues];
      cues.splice(idx, 0, cue);
      // Re-anchor pointer/lastFired around the inserted index. Anything at
      // or after `idx` shifts by one because we inserted at `idx`.
      let { pointer, lastFired } = s.cueList;
      if (pointer >= idx) pointer += 1;
      if (lastFired >= idx) lastFired += 1;
      inserted = true;
      return { cueList: { ...s.cueList, cues, pointer, lastFired } };
    });
    return inserted ? newId : null;
  },

  updateCue: (id, patch) => set((s) => {
    const cues = s.cueList.cues.map((c) => (c.id === id ? { ...c, ...patch } : c));
    return { cueList: { ...s.cueList, cues } };
  }),

  deleteCue: (id) => set((s) => {
    const idx = s.cueList.cues.findIndex((c) => c.id === id);
    if (idx === -1) return s;
    const cues = s.cueList.cues.filter((c) => c.id !== id);
    let { pointer, lastFired } = s.cueList;
    // Re-anchor pointer/lastFired around the deleted index.
    if (pointer > idx) pointer -= 1;
    else if (pointer === idx) pointer = cues.length === 0 ? -1 : Math.min(idx, cues.length - 1);
    if (lastFired > idx) lastFired -= 1;
    else if (lastFired === idx) lastFired = -1;
    return { cueList: { cues, pointer, lastFired } };
  }),

  moveCue: (id, direction) => set((s) => {
    const idx = s.cueList.cues.findIndex((c) => c.id === id);
    if (idx === -1) return s;
    const target = idx + direction;
    if (target < 0 || target >= s.cueList.cues.length) return s;
    const cues = [...s.cueList.cues];
    const [item] = cues.splice(idx, 1);
    cues.splice(target, 0, item);
    // Pointer should follow the moved cue if it WAS the cue being moved, so
    // a re-order of the armed cue keeps it armed.
    let pointer = s.cueList.pointer;
    if (pointer === idx) pointer = target;
    else if (direction === 1 && pointer === idx + 1) pointer = idx;
    else if (direction === -1 && pointer === idx - 1) pointer = idx;
    return { cueList: { ...s.cueList, cues, pointer } };
  }),

  // ---- Bulk cue mutations (v1.8) ------------------------------------------
  // These operate on a set of ids in one store update so subscribers
  // re-render once. They were added because rehearsal-flow operations like
  // "tag every VOX cue blue" or "delete this whole stale section of cues"
  // were getting tedious one-row-at-a-time.
  bulkUpdateCues: (ids, patch) => {
    if (ids.length === 0) return 0;
    let count = 0;
    const idSet = new Set(ids);
    set((s) => {
      const cues = s.cueList.cues.map((c) => {
        if (!idSet.has(c.id)) return c;
        count += 1;
        // Honor the same conditional-shape rules addCue uses so a bulk
        // "set color" with the OFF sentinel actually unsets the color
        // rather than persisting an empty string. Same for category.
        const next: Cue = { ...c, ...patch };
        if (patch.color !== undefined) {
          if (patch.color === 'OFF' || !patch.color) {
            delete next.color;
          } else {
            next.color = patch.color;
          }
        }
        if (patch.category !== undefined) {
          if (!patch.category || patch.category.trim().length === 0) {
            delete next.category;
          } else {
            next.category = patch.category;
          }
        }
        if (patch.followMs !== undefined) {
          if (!patch.followMs || patch.followMs <= 0) {
            delete next.followMs;
          } else {
            next.followMs = patch.followMs;
          }
        }
        return next;
      });
      return { cueList: { ...s.cueList, cues } };
    });
    return count;
  },

  bulkDeleteCues: (ids) => {
    if (ids.length === 0) return 0;
    let removed = 0;
    set((s) => {
      const drop = new Set(ids.filter((id) => s.cueList.cues.some((c) => c.id === id)));
      if (drop.size === 0) return s;
      removed = drop.size;
      // Walk the original list once. For every kept cue, remember its old
      // index so we can re-anchor pointer/lastFired afterwards. The new
      // index of the cue at original index `i` is `keptBefore[i]`, or -1
      // if it was deleted.
      const cues: Cue[] = [];
      const newIndexOf: number[] = new Array(s.cueList.cues.length).fill(-1);
      for (let i = 0; i < s.cueList.cues.length; i++) {
        const c = s.cueList.cues[i];
        if (drop.has(c.id)) continue;
        newIndexOf[i] = cues.length;
        cues.push(c);
      }
      // Pointer: try the original cell, then walk forward to the next
      // surviving cue, then fall back to end-of-list. This mirrors the
      // single-cue deleteCue behavior.
      function survivorAtOrAfter(start: number): number {
        for (let i = Math.max(0, start); i < newIndexOf.length; i++) {
          if (newIndexOf[i] !== -1) return newIndexOf[i];
        }
        return cues.length === 0 ? -1 : cues.length; // end-of-list sentinel
      }
      let pointer = s.cueList.pointer;
      if (pointer >= 0) {
        if (pointer < newIndexOf.length && newIndexOf[pointer] !== -1) {
          pointer = newIndexOf[pointer];
        } else {
          const nextIdx = survivorAtOrAfter(pointer + 1);
          pointer = nextIdx >= cues.length ? -1 : nextIdx;
        }
      }
      // lastFired stays anchored if its cue survived; otherwise it clears.
      // We don't try to "promote" it to a neighbor — lastFired is a record
      // of what fired, and the row is gone, so the honest answer is none.
      let lastFired = s.cueList.lastFired;
      if (lastFired >= 0) {
        if (lastFired < newIndexOf.length && newIndexOf[lastFired] !== -1) {
          lastFired = newIndexOf[lastFired];
        } else {
          lastFired = -1;
        }
      }
      // If lastFired cleared, drop the timestamp too — no point keeping a
      // stale "fired at" pointing at a deleted row.
      const nextList: CueList = { cues, pointer, lastFired };
      if (s.cueList.lastFiredAt !== undefined && lastFired >= 0) {
        nextList.lastFiredAt = s.cueList.lastFiredAt;
      }
      return { cueList: nextList };
    });
    return removed;
  },

  renumberCues: (ids) => set((s) => {
    if (s.cueList.cues.length === 0) return s;
    const allowed = ids ? new Set(ids) : null;
    // Single-pass: assign the next sequential integer-leading "N.0" to every
    // selected cue in list order. Unselected cues keep their existing number.
    let n = 1;
    const cues = s.cueList.cues.map((c) => {
      if (allowed && !allowed.has(c.id)) return c;
      const number = `${n}.0`;
      n += 1;
      return c.number === number ? c : { ...c, number };
    });
    return { cueList: { ...s.cueList, cues } };
  }),

  setCuePointer: (idx) => set((s) => ({
    cueList: { ...s.cueList, pointer: clampPointer(idx, s.cueList.cues.length) },
  })),

  fireCue: (idx) => {
    const { cueList, library, recallSlot } = get();
    const cue = cueList.cues[idx];
    if (!cue) return;
    if (cue.sceneSlot >= 0 && library.slots[cue.sceneSlot]) {
      recallSlot(cue.sceneSlot);
    }
    set((s) => {
      // Auto-start the show clock on the first fire of an idle clock.
      // Idle = !running and zero baseElapsed: the operator hasn't manually
      // paused or accumulated time yet. We don't auto-resume a paused clock
      // because that's almost always not what the operator wants — pausing
      // is a deliberate "the clock should not advance through this".
      const sc = s.showClock;
      const isIdle = !sc.running && sc.baseElapsed === 0;
      const firedAt = Date.now();
      const nextShowClock: ShowClock =
        sc.autoStartOnGo && isIdle
          ? { ...sc, running: true, startedAt: firedAt }
          : sc;
      // Stamp the show-log entry against the *post-update* clock so a
      // first-fire-on-idle row reads showElapsed=0 rather than -1. We
      // compute against `nextShowClock` deliberately for that reason.
      const elapsed = computeShowElapsed(nextShowClock, firedAt);
      // Snapshot the cue's category onto the log entry. We trim and treat
      // empty / OFF-style values as absent so the post-show "by section"
      // breakdown sees a consistent shape (untagged cues become a single
      // bucket, instead of fragmenting across "" / undefined / "OFF"). If the
      // cue is renamed or recategorized after the fire, the log row's
      // snapshot stays put — the show log is *what happened*, not a live
      // view of *the plan*.
      const rawCat = (cue.category ?? '').trim();
      const cueCategory = rawCat.length > 0 ? rawCat : undefined;
      const entry: ShowLogEntry = {
        id: makeLogId(),
        firedAt,
        // If the clock has never been used (idle, no autoStart), fall back
        // to -1 so the UI shows "—" instead of a misleading "00:00:00.0".
        showElapsed: nextShowClock.running || nextShowClock.baseElapsed > 0 ? elapsed : -1,
        kind: 'cue',
        cueNumber: cue.number,
        label: cue.name || '(unnamed cue)',
        sceneSlot: cue.sceneSlot >= 0 ? cue.sceneSlot : undefined,
        ...(cueCategory ? { cueCategory } : {}),
        ...(cue.notes ? { note: cue.notes } : {}),
      };
      return {
        cueList: {
          ...s.cueList,
          lastFired: idx,
          // Record fire wall-clock — drives follow-time countdowns and the
          // "running" badge in the cue list. Date.now() is fine; we never
          // serialize this field across machines.
          lastFiredAt: firedAt,
          pointer: clampPointer(idx + 1, s.cueList.cues.length),
        },
        showClock: nextShowClock,
        showLog: appendShowLogEntry(s.showLog, entry),
      };
    });
  },

  goNext: () => {
    const { cueList, fireCue } = get();
    // Skip past any cues marked as "skip"; if everything is skipped, do nothing.
    let cursor = cueList.pointer;
    while (cursor >= 0 && cursor < cueList.cues.length && cueList.cues[cursor].skip) {
      cursor += 1;
    }
    if (cursor < 0 || cursor >= cueList.cues.length) {
      // Nothing valid to fire — park pointer at end-of-list.
      set((s) => ({ cueList: { ...s.cueList, pointer: -1 } }));
      return;
    }
    fireCue(cursor);
  },

  goPrev: () => {
    const { cueList, fireCue } = get();
    // Walk backwards to the previous non-skip cue at or before lastFired-1.
    const start = cueList.lastFired >= 0 ? cueList.lastFired - 1 : cueList.cues.length - 1;
    let cursor = start;
    while (cursor >= 0 && cueList.cues[cursor].skip) cursor -= 1;
    if (cursor < 0) return;
    fireCue(cursor);
  },

  resetCues: () => set((s) => ({
    cueList: {
      ...s.cueList,
      pointer: s.cueList.cues.length > 0 ? 0 : -1,
      lastFired: -1,
      // Clear the fire timestamp too — a follow-time scheduler watching this
      // field interprets a missing/old timestamp as "no fire is in flight".
      lastFiredAt: undefined,
    },
  })),

  setCueList: (next) => set({ cueList: next }),

  // ---- Show log -----------------------------------------------------------
  // Markers are drop-anywhere annotations — they don't recall a scene, don't
  // advance the cue pointer, don't disturb the cue list at all. They just
  // append a row to the show log so the operator can capture "we hit this
  // moment at this time" for post-show review. Empty labels are coerced to
  // a generic placeholder so the UI never has to render a blank pill.
  addShowMarker: (label, note) => {
    const cleanLabel = (label ?? '').trim() || 'Marker';
    const id = makeLogId();
    set((s) => {
      const firedAt = Date.now();
      const elapsed = computeShowElapsed(s.showClock, firedAt);
      const hasClockContext = s.showClock.running || s.showClock.baseElapsed > 0;
      const entry: ShowLogEntry = {
        id,
        firedAt,
        showElapsed: hasClockContext ? elapsed : -1,
        kind: 'marker',
        label: cleanLabel,
        ...(note && note.trim() ? { note: note.trim() } : {}),
      };
      return { showLog: appendShowLogEntry(s.showLog, entry) };
    });
    return id;
  },

  // Patching is intentionally narrow: we only let label / note change
  // because everything else (timestamps, kind, scene target, cue number)
  // is forensic metadata. Empty / whitespace label is rejected — the UI
  // never wants to render a blank row, and a deletion should go through
  // deleteShowLogEntry. Setting note to empty string clears the note.
  updateShowLogEntry: (id, patch) => {
    let changed = false;
    set((s) => {
      const idx = s.showLog.entries.findIndex((e) => e.id === id);
      if (idx < 0) return {};
      const current = s.showLog.entries[idx];
      const next: ShowLogEntry = { ...current };
      if (patch.label !== undefined) {
        const cleaned = patch.label.trim();
        if (cleaned.length === 0) return {}; // refuse blank label
        if (cleaned !== current.label) {
          next.label = cleaned;
        }
      }
      if (patch.note !== undefined) {
        const cleaned = patch.note.trim();
        if (cleaned.length === 0) {
          // Clearing — drop the field entirely so re-saved JSON stays tidy.
          if (current.note !== undefined) {
            delete next.note;
          }
        } else if (cleaned !== current.note) {
          next.note = cleaned;
        }
      }
      // Bail out cleanly if nothing actually changed (avoids a needless
      // re-render when the operator opens the editor and presses Enter
      // without typing). JSON-stringify is cheap for these small objects
      // and saves us from manually comparing every patched field.
      if (JSON.stringify(next) === JSON.stringify(current)) return {};
      const entries = s.showLog.entries.slice();
      entries[idx] = next;
      changed = true;
      return { showLog: { ...s.showLog, entries } };
    });
    return changed;
  },

  deleteShowLogEntry: (id) => {
    let removed = false;
    set((s) => {
      const idx = s.showLog.entries.findIndex((e) => e.id === id);
      if (idx < 0) return {};
      const entries = s.showLog.entries.slice();
      entries.splice(idx, 1);
      removed = true;
      return { showLog: { ...s.showLog, entries } };
    });
    return removed;
  },

  clearShowLog: () => set({ showLog: emptyShowLog() }),

  exportShowLogCsv: () => formatShowLogCsv(get().showLog),

  exportSectionStatsCsv: () => formatSectionStatsCsv(get().showLog),

  exportShowSummaryText: () => {
    // Render scene-slot names from the current library so the formatter can
    // resolve cue→scene labels without us re-implementing the lookup. Empty
    // slots collapse to null; the formatter prints "slot NN" in that case.
    const slotNames = get().library.slots.map((s) => (s ? s.meta.name || 'unnamed' : null));
    return formatShowSummaryText(get().showLog, slotNames);
  },

  exportShowSummaryJson: () => {
    // Same scene-slot resolution as the markdown export — the JSON consumer
    // gets a fully resolved sceneName on each cue row and never has to walk
    // back into the library file. `now` is omitted so the formatter stamps
    // the export with the current wall clock; smoke tests call the formatter
    // directly with a fixed `now` to pin a deterministic round-trip.
    const slotNames = get().library.slots.map((s) => (s ? s.meta.name || 'unnamed' : null));
    return formatShowSummaryJson(get().showLog, slotNames);
  },

  // ---- Snippets -----------------------------------------------------------
  // Snippets are partial-scene captures (a single channel's full state, an
  // EQ curve, a gate setting, a bus mix, an FX rack). They're stored in
  // their own library so their lifecycle is independent of the scene
  // library — a snippet survives recall/save of the parent scene.
  //
  // Capture clones the relevant piece of `current`. Apply uses the same
  // mutators that drive the inspector UIs (`withChannel` etc.), keeping
  // history / dirty handling consistent.
  captureSnippet: (kind, source, name, note) => {
    const snip = captureSnippetFromScene(get().current, kind, source, name, note);
    if (!snip) return null;
    set((s) => ({
      snippetLibrary: { snippets: [...s.snippetLibrary.snippets, snip] },
    }));
    return snip.id;
  },

  applySnippet: (id, target) => {
    const snip = get().snippetLibrary.snippets.find((x) => x.id === id);
    if (!snip) return false;
    let ok = false;
    set((state) => {
      const result = applySnippetToScene(state, snip, target);
      if (!result) return state;
      ok = true;
      return result;
    });
    return ok;
  },

  renameSnippet: (id, name, note) => set((s) => ({
    snippetLibrary: {
      snippets: s.snippetLibrary.snippets.map((x) =>
        x.id === id ? { ...x, name, ...(note !== undefined ? { note } : {}) } : x
      ),
    },
  })),

  deleteSnippet: (id) => set((s) => ({
    snippetLibrary: {
      snippets: s.snippetLibrary.snippets.filter((x) => x.id !== id),
    },
  })),

  importSnippets: (text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { error: `Not valid JSON: ${(err as Error).message}` };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'Not a snippet bundle (top-level is not an object).' };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.format !== 'mixme.snippets') {
      return { error: `Unrecognized format: ${String(obj.format ?? '(missing)')}` };
    }
    if (obj.version !== SNIPPET_FILE_VERSION) {
      return {
        error: `Unsupported snippet version ${String(obj.version)} (this build expects ${SNIPPET_FILE_VERSION}).`,
      };
    }
    const incoming = obj.snippets;
    if (!Array.isArray(incoming)) return { error: 'Missing or malformed snippets array.' };
    let added = 0;
    let replaced = 0;
    set((s) => {
      const byId = new Map(s.snippetLibrary.snippets.map((x) => [x.id, x] as const));
      for (const raw of incoming) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        // Shallow validation — reject anything missing the load-bearing fields.
        if (
          typeof r.id !== 'string' ||
          typeof r.kind !== 'string' ||
          typeof r.name !== 'string' ||
          typeof r.note !== 'string' ||
          typeof r.createdAt !== 'string' ||
          !r.source ||
          !('payload' in r)
        ) continue;
        const snip = raw as Snippet;
        if (byId.has(snip.id)) replaced += 1;
        else added += 1;
        byId.set(snip.id, snip);
      }
      return { snippetLibrary: { snippets: [...byId.values()] } };
    });
    return { added, replaced };
  },

  exportSnippets: () => {
    const payload = {
      format: 'mixme.snippets' as const,
      version: SNIPPET_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      snippets: get().snippetLibrary.snippets,
    };
    return JSON.stringify(payload, null, 2);
  },

  clearSnippets: () => set({ snippetLibrary: { snippets: [] } }),

  // ---- Recall safes -------------------------------------------------------
  // The recall filter mutations are tiny structural edits to the elements
  // map and globals object. We intentionally don't push these onto the
  // undo stack — safes are operator-side prep work, not part of the scene
  // edit history; a stray ⌘Z while soundchecking shouldn't suddenly
  // un-safe a channel.
  toggleSafe: (kind, index, flag) => {
    const k = safeKey(kind, index);
    set((s) => {
      const next = { ...s.recallFilter, elements: { ...s.recallFilter.elements } };
      const existing: SafeFlags = { ...(next.elements[k] ?? {}) };
      existing[flag] = !existing[flag];
      // If every flag is off, remove the entry entirely so the elements
      // map stays sparse — no ghost rows in the UI or persisted blob.
      const empty = !existing.whole && !existing.preamp && !existing.gate &&
        !existing.dyn && !existing.eq && !existing.insert && !existing.sends &&
        !existing.fader && !existing.mute && !existing.mix && !existing.config;
      if (empty) {
        delete next.elements[k];
      } else {
        next.elements[k] = existing;
      }
      return { recallFilter: next };
    });
  },
  setSafeFlags: (kind, index, flags) => {
    const k = safeKey(kind, index);
    set((s) => {
      const next = { ...s.recallFilter, elements: { ...s.recallFilter.elements } };
      const empty = !flags.whole && !flags.preamp && !flags.gate &&
        !flags.dyn && !flags.eq && !flags.insert && !flags.sends &&
        !flags.fader && !flags.mute && !flags.mix && !flags.config;
      if (empty) {
        delete next.elements[k];
      } else {
        next.elements[k] = { ...flags };
      }
      return { recallFilter: next };
    });
  },
  toggleGlobalSafe: (flag) => {
    set((s) => {
      const next = { ...s.recallFilter, globals: { ...s.recallFilter.globals } };
      next.globals[flag] = !next.globals[flag];
      // Strip false entries so the persisted shape is minimal.
      if (!next.globals[flag]) delete next.globals[flag];
      return { recallFilter: next };
    });
  },
  setSafesEnabled: (on) => {
    set((s) => ({ recallFilter: { ...s.recallFilter, enabled: on } }));
  },
  clearSafes: () => {
    set({ recallFilter: emptyRecallFilter() });
  },

  forgetPersisted: () => {
    clearPersisted();
    set({
      library: emptyLibrary(),
      current: cloneScene(createDemoScene(1)),
      dirty: false,
      past: [],
      future: [],
      cueList: emptyCueList(),
      snippetLibrary: { snippets: [] },
      selected: { kind: 'channel', index: 1 },
      tempoBpm: 120,
      recallFilter: emptyRecallFilter(),
      // The show log is "what happened in the last show" — wiping persisted
      // state is the operator's one-shot reset, so the log goes too. If we
      // left it behind, a fresh "new project" boot would show ghost entries
      // from the previous show in the log panel.
      showLog: emptyShowLog(),
    });
  },

  // ---- Project / show bundle ----------------------------------------------
  // The show-bundle format wraps the library and cue list in a versioned
  // envelope so two MixMe sessions on different machines can exchange
  // entire projects (not just individual .scn scenes). The console's
  // USB-friendly text export remains a separate flow.
  exportProject: () => {
    const s = get();
    const payload = {
      format: 'mixme.project' as const,
      version: PROJECT_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      library: s.library,
      cueList: s.cueList,
      snippetLibrary: s.snippetLibrary,
      // Recall filter travels with the project so a show config (cues +
      // safes + scene library) is portable. Older projects without this
      // field are tolerated on import.
      recallFilter: s.recallFilter,
      // v2 additions — operator-side context that makes a portable bundle
      // actually portable. We deliberately leave API keys *out* of the
      // bundle (they're machine-private) but include the saved skills so
      // the engineer's prompt library travels with the show.
      tempoBpm: s.tempoBpm,
      showLog: s.showLog,
      showPrefs: s.showPrefs,
      agentSkills: loadAgentSkills(),
      // v3 — operator notes per channel/aux/bus/DCA. Travels with the
      // project so a backup engineer or a second machine sees the same
      // strip annotations. Validated on import; older bundles simply
      // don't carry the field.
      channelNotes: loadChannelNotes(),
    };
    return JSON.stringify(payload, null, 2);
  },
  importProject: (text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { error: `Not valid JSON: ${(err as Error).message}` };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'Not a project file (top-level is not an object).' };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.format !== 'mixme.project') {
      return { error: `Unrecognized format: ${String(obj.format ?? '(missing)')}` };
    }
    const version = typeof obj.version === 'number' ? obj.version : 0;
    if (version < PROJECT_FILE_MIN_VERSION || version > PROJECT_FILE_VERSION) {
      return {
        error: `Unsupported project version ${String(obj.version)} ` +
          `(this build supports v${PROJECT_FILE_MIN_VERSION}…v${PROJECT_FILE_VERSION}).`,
      };
    }
    const lib = obj.library as Partial<SceneLibrary> | undefined;
    if (!lib || !Array.isArray(lib.slots)) {
      return { error: 'Missing or malformed library.' };
    }
    const cl = obj.cueList as Partial<CueList> | undefined;
    if (!cl || !Array.isArray(cl.cues)) {
      return { error: 'Missing or malformed cue list.' };
    }
    // Pin slot count to the model's fixed width of 100. Pad short
    // libraries with nulls; truncate long ones defensively.
    const rawSlots = lib.slots as (Scene | null)[];
    const slots: (Scene | null)[] = rawSlots.slice(0, 100);
    while (slots.length < 100) slots.push(null);
    const currentSlotCandidate = typeof lib.currentSlot === 'number' ? lib.currentSlot : -1;
    const currentSlot =
      currentSlotCandidate >= 0 && currentSlotCandidate < 100 && slots[currentSlotCandidate]
        ? currentSlotCandidate
        : Math.max(0, slots.findIndex((x) => x !== null));
    const restored: SceneLibrary = { slots, currentSlot };
    const activeScene = restored.slots[restored.currentSlot];
    // Snippets are optional in the project envelope — older bundles
    // pre-date the feature. Fall back to an empty library when absent.
    const sl = obj.snippetLibrary as Partial<SnippetLibrary> | undefined;
    const restoredSnippets: SnippetLibrary =
      sl && Array.isArray(sl.snippets)
        ? { snippets: sl.snippets as Snippet[] }
        : { snippets: [] };
    // Optional recall filter — older bundles predate the feature.
    const rf = obj.recallFilter as Partial<RecallFilter> | undefined;
    const restoredFilter: RecallFilter =
      rf && typeof rf === 'object'
        ? {
            elements: (rf.elements as RecallFilter['elements']) ?? {},
            globals: (rf.globals as SafeGlobals) ?? {},
            enabled: typeof rf.enabled === 'boolean' ? rf.enabled : true,
          }
        : emptyRecallFilter();
    // ---- v2 optional fields ------------------------------------------
    // None of these are required — v1 bundles simply don't carry them, and
    // we keep whatever defaults the boot already chose (or current state).
    const cur = get();
    const tempoBpm = typeof obj.tempoBpm === 'number' && Number.isFinite(obj.tempoBpm)
      ? Math.max(20, Math.min(400, obj.tempoBpm))
      : cur.tempoBpm;
    const showLog = (obj.showLog && typeof obj.showLog === 'object' &&
                     Array.isArray((obj.showLog as ShowLog).entries))
      ? obj.showLog as ShowLog
      : cur.showLog;
    const showPrefs = (obj.showPrefs && typeof obj.showPrefs === 'object')
      ? {
          lookahead: clampLookahead((obj.showPrefs as ShowPrefs).lookahead),
          targetMs: clampShowTargetMs((obj.showPrefs as ShowPrefs).targetMs),
          // markerPresets is v1.22; older project bundles don't carry it.
          // If absent, preserve whatever roster the active session already
          // had (cur.showPrefs.markerPresets) rather than backfilling
          // defaults — a project bundle is an incoming snapshot for *this*
          // performance, and silently re-introducing default chips would
          // surprise an operator who curated their roster locally. Explicit
          // empty array still imports as empty.
          markerPresets: (obj.showPrefs as ShowPrefs).markerPresets === undefined
            ? cur.showPrefs.markerPresets
            : clampMarkerPresets((obj.showPrefs as ShowPrefs).markerPresets),
        }
      : cur.showPrefs;
    // Agent skills get merged into the local skills library rather than
    // overwriting it. The bundle is bringing skills the engineer wants for
    // this show; trampling existing skills the user built up locally would
    // be a hostile import. We dedupe by id, then by label+prompt.
    // ---- v3: channel notes -------------------------------------------
    // Notes are persisted in their own localStorage key (mixme.channelNotes.v1),
    // not in the store. We merge incoming notes against the local map using
    // the same "newer-wins" policy as the standalone Notes import path so
    // a project bundle never trampees an unsaved note an operator just
    // typed locally.
    let importedNotesCount = 0;
    if (obj.channelNotes && typeof obj.channelNotes === 'object') {
      try {
        const incoming = obj.channelNotes as Record<string, unknown>;
        const sanitized: NotesMap = {};
        for (const [k, v] of Object.entries(incoming)) {
          if (!parseNoteKey(k)) continue;
          if (!v || typeof v !== 'object') continue;
          const n = v as { text?: unknown; updatedAt?: unknown };
          if (typeof n.text !== 'string' || n.text.trim().length === 0) continue;
          const ts = typeof n.updatedAt === 'number' && Number.isFinite(n.updatedAt)
            ? n.updatedAt
            : 0;
          sanitized[k] = { text: n.text, updatedAt: ts };
        }
        const existing = loadChannelNotes();
        const merged = mergeChannelNotes(existing, sanitized);
        importedNotesCount = merged.added + merged.replaced;
        if (importedNotesCount > 0) {
          window.localStorage?.setItem(
            'mixme.channelNotes.v1',
            JSON.stringify(merged.merged)
          );
        }
      } catch {
        // Notes merge is best-effort; never block project import on it.
      }
    }
    let importedSkillCount = 0;
    if (Array.isArray(obj.agentSkills)) {
      try {
        const existing = loadAgentSkills();
        const seenIds = new Set(existing.map((s) => s.id));
        const seenSig = new Set(existing.map((s) => `${s.label}::${s.prompt}`));
        const incoming = (obj.agentSkills as Array<{
          id?: string; label?: string; prompt?: string; createdAt?: string;
        }>)
          .filter((s) => s && typeof s.label === 'string' && typeof s.prompt === 'string')
          .filter((s) => {
            if (s.id && seenIds.has(s.id)) return false;
            const sig = `${s.label}::${s.prompt}`;
            if (seenSig.has(sig)) return false;
            seenSig.add(sig);
            return true;
          })
          .map((s) => ({
            id: s.id || `skill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
            label: String(s.label),
            prompt: String(s.prompt),
            createdAt: s.createdAt || new Date().toISOString(),
          }));
        importedSkillCount = incoming.length;
        if (importedSkillCount > 0) {
          // Persist directly through the skills storage helper.
          // We can't import addSkill at the top because that would create
          // a circular reference; the localStorage write is fine to do
          // inline.
          window.localStorage?.setItem(
            'mixme.agent.skills.v1',
            JSON.stringify([...incoming, ...existing])
          );
        }
      } catch {
        // Skill merge is best-effort; never block project import on it.
      }
    }

    set({
      library: restored,
      current: activeScene ? cloneScene(activeScene) : cloneScene(createDefaultScene(0, 'init')),
      dirty: false,
      past: [],
      future: [],
      cueList: {
        cues: cl.cues as CueList['cues'],
        pointer: typeof cl.pointer === 'number' ? cl.pointer : -1,
        lastFired: typeof cl.lastFired === 'number' ? cl.lastFired : -1,
      },
      snippetLibrary: restoredSnippets,
      recallFilter: restoredFilter,
      tempoBpm,
      showLog,
      showPrefs,
      selected: { kind: 'channel', index: 1 },
    });
    return {
      loaded: slots.filter(Boolean).length,
      cues: (cl.cues as CueList['cues']).length,
      importedSkills: importedSkillCount,
      importedNotes: importedNotesCount,
    };
  },
}));

/**
 * On-disk schema version for project bundles. Bump on incompatible changes.
 * v1: library + cueList + snippetLibrary + recallFilter
 * v2: + tempoBpm + showLog + showPrefs + agentSkills (portable, no API keys)
 * v3: + channelNotes (per-strip operator annotations, merged newer-wins)
 *
 * Imports accept v1, v2, and v3; exports always emit the current version.
 * The min-version stays at 1 because every additive field is optional.
 */
const PROJECT_FILE_VERSION = 3;
const PROJECT_FILE_MIN_VERSION = 1;

/** On-disk schema version for snippet bundles. Bump on incompatible changes. */
const SNIPPET_FILE_VERSION = 1;

/** Counter for snippet ids — same lightweight scheme as cues. */
let snippetIdCounter = 0;
function makeSnippetId(): string {
  snippetIdCounter += 1;
  return `snip_${Date.now().toString(36)}_${snippetIdCounter.toString(36)}`;
}

// ---------------------------------------------------------------------------
// Auto-save subscription
// ---------------------------------------------------------------------------
//
// Every meaningful state change schedules a debounced save to localStorage.
// Debounce is short enough to feel "instant" (the user can refresh after a
// half-second pause and not lose work) but long enough to coalesce knob
// drags and rapid keypresses into a single write.

const PERSIST_DEBOUNCE_MS = 400;

if (typeof window !== 'undefined') {
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  function schedulePersist() {
    if (persistTimer != null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const s = useStore.getState();
      // Always persist when the debounce fires. A previous "cheap
      // dirty-detection" guard keyed only on currentSlot | cue count |
      // pointer | snippet count | dirty, then skipped the write when that
      // tuple was unchanged. That silently dropped every edit that doesn't
      // move those five values — cue renames/renumbers/notes, recall-safe
      // toggles, tap tempo, show-log entries, and show prefs — none of which
      // set `dirty` (which tracks only the scene edit buffer). For a
      // live-show tool, losing a cue rename or a recall safe on refresh is a
      // real bug. The 400 ms debounce already coalesces noisy updates and
      // savePersisted swallows quota errors, so an unconditional write here
      // is both cheap and correct.
      savePersisted({
        library: s.library,
        current: s.current,
        dirty: s.dirty,
        cueList: s.cueList,
        snippetLibrary: s.snippetLibrary,
        tempoBpm: s.tempoBpm,
        recallFilter: s.recallFilter,
        showClock: s.showClock,
        showLog: s.showLog,
        showPrefs: s.showPrefs,
      });
    }, PERSIST_DEBOUNCE_MS);
  }

  // Subscribe to ALL store changes; the debounced save coalesces noisy
  // updates. We deliberately don't subscribe to a slice — view/bank/
  // selected changes are also worth persisting through a refresh from a
  // UX standpoint, except we don't actually persist them (initialState()
  // ignores those keys), so the cost is just an extra debounced call.
  useStore.subscribe(schedulePersist);

  // Also save on window unload as a belt-and-braces measure for the
  // case where the user closes the tab during the debounce window.
  window.addEventListener('beforeunload', () => {
    const s = useStore.getState();
    savePersisted({
      library: s.library,
      current: s.current,
      dirty: s.dirty,
      cueList: s.cueList,
      snippetLibrary: s.snippetLibrary,
      tempoBpm: s.tempoBpm,
      recallFilter: s.recallFilter,
      showClock: s.showClock,
      showLog: s.showLog,
      showPrefs: s.showPrefs,
    });
  });
}

/**
 * Pick a sensible "next" cue number for new entries: increment the highest
 * existing integer prefix by 1.0, falling back to "1.0" if the list is empty
 * or all entries fail to parse.
 */
function defaultCueNumber(existing: Cue[]): string {
  let max = 0;
  for (const c of existing) {
    const parsed = parseFloat(c.number);
    if (!Number.isNaN(parsed) && parsed > max) max = parsed;
  }
  if (max === 0) return existing.length === 0 ? '1.0' : (existing.length + 1).toFixed(1);
  // Bump to the next integer cue number, e.g. 3.5 -> 4.0
  return (Math.floor(max) + 1).toFixed(1);
}

/**
 * Pick a cue number for a duplicated entry: insert between `src` and `next`.
 * Strategy:
 *   - If both numbers parse cleanly and there's room between them, use the
 *     midpoint (e.g. 3.0 / 4.0 -> 3.5).
 *   - If they're already too close (or there's no `next`), bump src by 0.1.
 *   - Falls back to appending " copy" to the original number if nothing
 *     numeric makes sense (e.g. "intro").
 */
function bumpCueNumber(src: string, next: string | undefined): string {
  const a = parseFloat(src);
  if (Number.isNaN(a)) return `${src} copy`;
  const b = next !== undefined ? parseFloat(next) : NaN;
  if (!Number.isNaN(b) && b - a > 0.11) {
    // Halfway point, rounded to one decimal. e.g. 3.0/4.0 -> 3.5; 3.0/3.5 -> 3.2.
    const mid = (a + b) / 2;
    return mid.toFixed(1);
  }
  // No room to bisect — bump by 0.1 and let any clash be sorted by the user.
  return (a + 0.1).toFixed(1);
}

function clampPointer(idx: number, len: number): number {
  if (len === 0) return -1;
  if (idx < 0) return 0;
  if (idx >= len) return -1;
  return idx;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

type ConfigBlockMuteTuple = [boolean, boolean, boolean, boolean, boolean, boolean];

function cloneSceneShallow(s: Scene): Scene {
  return {
    ...s,
    config: { ...s.config },
    channels: [...s.channels],
    auxIns: [...s.auxIns],
    fxReturns: [...s.fxReturns],
    buses: [...s.buses],
    matrices: [...s.matrices],
    main: { st: { ...s.main.st, mix: { ...s.main.st.mix, sends: [...s.main.st.mix.sends] } }, m: { ...s.main.m, mix: { ...s.main.m.mix, sends: [...s.main.m.mix.sends] } } },
    dcas: [...s.dcas],
    fxRacks: [...s.fxRacks],
    outputs: {
      mains: [...s.outputs.mains],
      aux: [...s.outputs.aux],
      p16: [...s.outputs.p16],
    },
    headamps: [...s.headamps],
    passthrough: { ...s.passthrough },
  };
}

function withChannel(state: StoreState, idx: number, mut: (c: Channel) => void) {
  if (idx < 1 || idx > 32) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.channels[idx - 1];
  if (!old) return state;
  const ch: Channel = JSON.parse(JSON.stringify(old));
  mut(ch);
  cur.channels[idx - 1] = ch;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withBus(state: StoreState, idx: number, mut: (b: Bus) => void) {
  if (idx < 1 || idx > 16) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.buses[idx - 1];
  if (!old) return state;
  const b: Bus = JSON.parse(JSON.stringify(old));
  mut(b);
  cur.buses[idx - 1] = b;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withAux(state: StoreState, idx: number, mut: (a: AuxIn) => void) {
  if (idx < 1 || idx > 8) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.auxIns[idx - 1];
  if (!old) return state;
  const a: AuxIn = JSON.parse(JSON.stringify(old));
  mut(a);
  cur.auxIns[idx - 1] = a;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withFxRtn(state: StoreState, idx: number, mut: (f: FxReturn) => void) {
  if (idx < 1 || idx > 8) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.fxReturns[idx - 1];
  if (!old) return state;
  const f: FxReturn = JSON.parse(JSON.stringify(old));
  mut(f);
  cur.fxReturns[idx - 1] = f;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withMatrix(state: StoreState, idx: number, mut: (m: Matrix) => void) {
  if (idx < 1 || idx > 6) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.matrices[idx - 1];
  if (!old) return state;
  const m: Matrix = JSON.parse(JSON.stringify(old));
  mut(m);
  cur.matrices[idx - 1] = m;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

/**
 * Apply a mutation to the scene's config block and push history. Mutator
 * receives a deep-cloned config and may freely mutate it in place.
 */
function withConfig(
  state: StoreState,
  mut: (cfg: import('../types/scene').ConfigBlock) => void
) {
  const cur = cloneSceneShallow(state.current);
  const cfg: import('../types/scene').ConfigBlock = JSON.parse(JSON.stringify(cur.config));
  mut(cfg);
  cur.config = cfg;
  return { current: cur, dirty: true, ...pushHistory(state) };
}

type MainOut = import('../types/scene').Outputs['mains'][number];
type AuxOut = import('../types/scene').Outputs['aux'][number];
type P16Out = import('../types/scene').Outputs['p16'][number];

function withMain(state: StoreState, idx: number, mut: (o: MainOut) => MainOut) {
  if (idx < 1 || idx > 16) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.outputs.mains[idx - 1];
  if (!old) return state;
  cur.outputs.mains[idx - 1] = mut({ ...old });
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withAuxOut(state: StoreState, idx: number, mut: (o: AuxOut) => AuxOut) {
  if (idx < 1 || idx > 8) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.outputs.aux[idx - 1];
  if (!old) return state;
  cur.outputs.aux[idx - 1] = mut({ ...old });
  return { current: cur, dirty: true, ...pushHistory(state) };
}

function withP16(state: StoreState, idx: number, mut: (o: P16Out) => P16Out) {
  if (idx < 1 || idx > 16) return state;
  const cur = cloneSceneShallow(state.current);
  const old = cur.outputs.p16[idx - 1];
  if (!old) return state;
  cur.outputs.p16[idx - 1] = mut({ ...old });
  return { current: cur, dirty: true, ...pushHistory(state) };
}

// ---------------------------------------------------------------------------
// Snippet capture / apply
// ---------------------------------------------------------------------------
//
// Capture pulls a deep clone of a payload out of the active scene, paired
// with a `kind` tag that names what the payload represents. Apply walks
// the tag and writes the payload back onto the requested target via the
// same shallow-clone path the inspector mutators use, so undo / dirty /
// persistence all behave normally.
//
// The kind/source/target pairing is checked at apply time; we deliberately
// allow capturing an EQ from a channel and pasting it onto a bus, since
// EqBlock is structurally identical across element kinds.

/**
 * Read the appropriate slice of a Scene given a kind+source descriptor.
 * Returns null if the descriptor doesn't match a real element (e.g. trying
 * to read FX rack 9, or channel-eq from a DCA).
 */
function readSnippetPayload(
  scene: Scene,
  kind: SnippetKind,
  source: SnippetSource
): unknown | null {
  // Helpers to cover the channel/aux/fxrtn/bus family with one switch.
  const idx = source.index ?? 0;
  switch (kind) {
    case 'channel-full': {
      if (source.kind === 'channel') {
        const ch = scene.channels[idx - 1];
        return ch ? JSON.parse(JSON.stringify(ch)) : null;
      }
      return null;
    }
    case 'eq': {
      let block: EqBlock | undefined;
      if (source.kind === 'channel') block = scene.channels[idx - 1]?.eq;
      else if (source.kind === 'auxin') block = scene.auxIns[idx - 1]?.eq;
      else if (source.kind === 'fxrtn') block = scene.fxReturns[idx - 1]?.eq;
      else if (source.kind === 'bus') block = scene.buses[idx - 1]?.eq;
      else if (source.kind === 'matrix') block = scene.matrices[idx - 1]?.eq;
      else if (source.kind === 'main_st') block = scene.main.st.eq;
      else if (source.kind === 'main_m') block = scene.main.m.eq;
      return block ? JSON.parse(JSON.stringify(block)) : null;
    }
    case 'dyn': {
      if (source.kind === 'channel') return clonePayload(scene.channels[idx - 1]?.dyn);
      if (source.kind === 'bus') return clonePayload(scene.buses[idx - 1]?.dyn);
      if (source.kind === 'matrix') return clonePayload(scene.matrices[idx - 1]?.dyn);
      if (source.kind === 'main_st') return clonePayload(scene.main.st.dyn);
      if (source.kind === 'main_m') return clonePayload(scene.main.m.dyn);
      return null;
    }
    case 'gate': {
      if (source.kind === 'channel') return clonePayload(scene.channels[idx - 1]?.gate);
      return null;
    }
    case 'sends': {
      if (source.kind === 'channel') return clonePayload(scene.channels[idx - 1]?.mix.sends);
      if (source.kind === 'auxin') return clonePayload(scene.auxIns[idx - 1]?.mix.sends);
      if (source.kind === 'fxrtn') return clonePayload(scene.fxReturns[idx - 1]?.mix.sends);
      return null;
    }
    case 'bus-full': {
      if (source.kind === 'bus') return clonePayload(scene.buses[idx - 1]);
      return null;
    }
    case 'fx-rack': {
      if (source.kind === 'fx') return clonePayload(scene.fxRacks[idx - 1]);
      return null;
    }
  }
}

function clonePayload<T>(value: T | undefined): T | null {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Build a default snippet name describing source + kind, e.g. "EQ — Ch 03"
 * or "Strip — Ch 12 Lead Vox".
 */
function defaultSnippetName(scene: Scene, kind: SnippetKind, source: SnippetSource): string {
  const idx = source.index ?? 0;
  let label = '';
  if (source.kind === 'channel') {
    const ch = scene.channels[idx - 1];
    label = ch ? `Ch ${String(idx).padStart(2, '0')}${ch.config.name ? ' ' + ch.config.name : ''}` : `Ch ${idx}`;
  } else if (source.kind === 'auxin') {
    const a = scene.auxIns[idx - 1];
    label = a ? `Aux ${idx}${a.config.name ? ' ' + a.config.name : ''}` : `Aux ${idx}`;
  } else if (source.kind === 'fxrtn') {
    const f = scene.fxReturns[idx - 1];
    const sub = `FX ${Math.ceil(idx / 2)}${idx % 2 === 1 ? 'L' : 'R'}`;
    label = f ? `${sub}${f.config.name ? ' ' + f.config.name : ''}` : sub;
  } else if (source.kind === 'bus') {
    const b = scene.buses[idx - 1];
    label = b ? `Bus ${String(idx).padStart(2, '0')}${b.config.name ? ' ' + b.config.name : ''}` : `Bus ${idx}`;
  } else if (source.kind === 'matrix') {
    const m = scene.matrices[idx - 1];
    label = m ? `Mtx ${idx}${m.config.name ? ' ' + m.config.name : ''}` : `Mtx ${idx}`;
  } else if (source.kind === 'main_st') {
    label = 'Main L/R';
  } else if (source.kind === 'main_m') {
    label = 'Main M/C';
  } else if (source.kind === 'fx') {
    const r = scene.fxRacks[idx - 1];
    label = r ? `FX Rack ${idx} (${r.type})` : `FX Rack ${idx}`;
  }
  const head = SNIPPET_KIND_LABEL[kind];
  return `${head} — ${label}`;
}

const SNIPPET_KIND_LABEL: Record<SnippetKind, string> = {
  'channel-full': 'Strip',
  eq: 'EQ',
  dyn: 'Dyn',
  gate: 'Gate',
  sends: 'Sends',
  'bus-full': 'Bus Strip',
  'fx-rack': 'FX Rack',
};

/** Top-level capture entrypoint used by the store action. */
function captureSnippetFromScene(
  scene: Scene,
  kind: SnippetKind,
  source: SnippetSource,
  name?: string,
  note?: string
): Snippet | null {
  const payload = readSnippetPayload(scene, kind, source);
  if (payload === null) return null;
  return {
    id: makeSnippetId(),
    kind,
    name: name?.trim() || defaultSnippetName(scene, kind, source),
    note: note ?? '',
    createdAt: new Date().toISOString(),
    source: { ...source, label: defaultSnippetName(scene, kind, source) },
    payload,
  };
}

/** Apply a snippet to a target slice of the current scene. */
function applySnippetToScene(
  state: StoreState,
  snip: Snippet,
  target: SnippetSource
): Partial<StoreState> | null {
  const idx = target.index ?? 0;
  switch (snip.kind) {
    case 'channel-full': {
      if (target.kind !== 'channel') return null;
      return withChannel(state, idx, (c) => {
        const p = snip.payload as Channel;
        // Preserve target's index / scribble identity — operators expect the
        // pasted strip to keep its slot number, name, and color so it doesn't
        // jump labels in the fader bank. They can rename afterward if needed.
        c.delay = JSON.parse(JSON.stringify(p.delay));
        c.preamp = JSON.parse(JSON.stringify(p.preamp));
        c.gate = JSON.parse(JSON.stringify(p.gate));
        c.dyn = JSON.parse(JSON.stringify(p.dyn));
        c.eq = JSON.parse(JSON.stringify(p.eq));
        c.insert = JSON.parse(JSON.stringify(p.insert));
        // Mix: preserve fader/on so the apply doesn't unmute or re-level a
        // live channel, but copy over pan / mono / sends / mlevel.
        c.mix = {
          ...c.mix,
          pan: p.mix.pan,
          mono: p.mix.mono,
          mlevel: p.mix.mlevel,
          sends: JSON.parse(JSON.stringify(p.mix.sends)),
        };
        c.automix = JSON.parse(JSON.stringify(p.automix));
      });
    }
    case 'eq': {
      const payload = snip.payload as EqBlock;
      const eq: EqBlock = JSON.parse(JSON.stringify(payload));
      if (target.kind === 'channel') return withChannel(state, idx, (c) => { c.eq = eq; });
      if (target.kind === 'auxin') return withAux(state, idx, (a) => { a.eq = eq; });
      if (target.kind === 'fxrtn') return withFxRtn(state, idx, (f) => { f.eq = eq; });
      if (target.kind === 'bus') return withBus(state, idx, (b) => { b.eq = eq; });
      if (target.kind === 'matrix') return withMatrix(state, idx, (m) => { m.eq = eq; });
      if (target.kind === 'main_st') {
        const cur = cloneSceneShallow(state.current);
        cur.main = {
          ...cur.main,
          st: { ...cur.main.st, eq },
        };
        return { current: cur, dirty: true, ...pushHistory(state) };
      }
      if (target.kind === 'main_m') {
        const cur = cloneSceneShallow(state.current);
        cur.main = {
          ...cur.main,
          m: { ...cur.main.m, eq },
        };
        return { current: cur, dirty: true, ...pushHistory(state) };
      }
      return null;
    }
    case 'dyn': {
      const dyn = JSON.parse(JSON.stringify(snip.payload));
      if (target.kind === 'channel') return withChannel(state, idx, (c) => { c.dyn = dyn; });
      if (target.kind === 'bus') return withBus(state, idx, (b) => { b.dyn = dyn; });
      if (target.kind === 'matrix') return withMatrix(state, idx, (m) => { m.dyn = dyn; });
      if (target.kind === 'main_st') {
        const cur = cloneSceneShallow(state.current);
        cur.main = { ...cur.main, st: { ...cur.main.st, dyn } };
        return { current: cur, dirty: true, ...pushHistory(state) };
      }
      if (target.kind === 'main_m') {
        const cur = cloneSceneShallow(state.current);
        cur.main = { ...cur.main, m: { ...cur.main.m, dyn } };
        return { current: cur, dirty: true, ...pushHistory(state) };
      }
      return null;
    }
    case 'gate': {
      if (target.kind !== 'channel') return null;
      const gate = JSON.parse(JSON.stringify(snip.payload));
      return withChannel(state, idx, (c) => { c.gate = gate; });
    }
    case 'sends': {
      const sends = JSON.parse(JSON.stringify(snip.payload));
      if (target.kind === 'channel') return withChannel(state, idx, (c) => { c.mix.sends = sends; });
      if (target.kind === 'auxin') return withAux(state, idx, (a) => { a.mix.sends = sends; });
      if (target.kind === 'fxrtn') return withFxRtn(state, idx, (f) => { f.mix.sends = sends; });
      return null;
    }
    case 'bus-full': {
      if (target.kind !== 'bus') return null;
      return withBus(state, idx, (b) => {
        const p = snip.payload as Bus;
        b.dyn = JSON.parse(JSON.stringify(p.dyn));
        b.eq = JSON.parse(JSON.stringify(p.eq));
        b.insert = JSON.parse(JSON.stringify(p.insert));
        b.mix = {
          ...b.mix,
          pan: p.mix.pan,
          mono: p.mix.mono,
          mlevel: p.mix.mlevel,
          sends: JSON.parse(JSON.stringify(p.mix.sends)),
        };
      });
    }
    case 'fx-rack': {
      if (target.kind !== 'fx') return null;
      if (idx < 1 || idx > 8) return null;
      const cur = cloneSceneShallow(state.current);
      const old = cur.fxRacks[idx - 1];
      if (!old) return null;
      const p = snip.payload as FxRack;
      cur.fxRacks[idx - 1] = {
        ...old,
        type: p.type,
        source: p.source,
        params: [...p.params],
      };
      return { current: cur, dirty: true, ...pushHistory(state) };
    }
  }
}

/**
 * Map a snippet kind to the set of element kinds it can be applied to.
 * Used by the Snippets view to gate the target picker.
 */
export const SNIPPET_TARGETS: Record<SnippetKind, Array<SnippetSource['kind']>> = {
  'channel-full': ['channel'],
  eq: ['channel', 'auxin', 'fxrtn', 'bus', 'matrix', 'main_st', 'main_m'],
  dyn: ['channel', 'bus', 'matrix', 'main_st', 'main_m'],
  gate: ['channel'],
  sends: ['channel', 'auxin', 'fxrtn'],
  'bus-full': ['bus'],
  'fx-rack': ['fx'],
};

export const SNIPPET_KIND_DISPLAY: Record<SnippetKind, string> = SNIPPET_KIND_LABEL;
