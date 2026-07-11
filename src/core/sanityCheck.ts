// Pre-show sanity check.
//
// Real-world workflow: thirty minutes before doors, the engineer wants a
// quick "is this scene sane" pass before committing it as the show's opener.
// The Verify button tells them whether the file round-trips — that's a
// .scn integrity check. This module answers the *show-readiness* question:
//   - Are any inputs double-patched to the same source?
//   - Are sends turned ON but pinned at -∞?  (the classic "no audio" trap)
//   - Are there channels with nothing to do — no DCA, no mute group, all
//     sends off, fader > -∞? Those are usually a forgotten patch.
//   - Does any cue point to an empty slot? Hitting GO on it would be a
//     no-op mid-show.
//   - Are any cue numbers duplicated? Operators jump by number — duplicates
//     turn the cue list into a guessing game.
//   - Are FX racks routed but configured as OFF, or non-OFF but no bus
//     sends them anything?
//   - Phantom power on inputs that look like line-level (DI keyboards,
//     stereo aux returns)?
//
// All checks are pure: take Scene + CueList, return a list of issues with
// severity, category, and a one-line message. The view layer renders them
// grouped by severity and offers a one-click jump to the offending element.
//
// Severities:
//   error    — would noticeably break the show (cue points at empty slot)
//   warning  — likely a mistake; engineer should look (send on but at -∞)
//   info     — benign observation worth knowing (channel has no destination)

import type { Cue, CueList, Scene, SceneLibrary } from '../types/scene';
import { faderToDb } from './writer';

// ---------------------------------------------------------------------------
// Issue model
// ---------------------------------------------------------------------------

export type IssueSeverity = 'error' | 'warning' | 'info';

export type IssueCategory =
  | 'patch'
  | 'sends'
  | 'routing'
  | 'cues'
  | 'fx'
  | 'preamp'
  | 'naming'
  | 'mutes';

/** A pointer back to the offending element so the UI can offer "jump to". */
export interface IssueTarget {
  kind:
    | 'channel'
    | 'aux'
    | 'fxrtn'
    | 'bus'
    | 'matrix'
    | 'fxrack'
    | 'main_st'
    | 'main_m'
    | 'dca'
    | 'cue'
    | 'scene';
  index?: number;
  /** Free-form id when index isn't enough (e.g. cue.id, scene slot). */
  id?: string;
}

export interface Issue {
  severity: IssueSeverity;
  category: IssueCategory;
  /** Short single-line summary, suitable for a list item. */
  message: string;
  /** Stable code so callers can suppress / filter / unit-test by category. */
  code: string;
  target?: IssueTarget;
}

export interface SanityReport {
  /** All issues, sorted error → warning → info, then category, then message. */
  issues: Issue[];
  /** Counts by severity, for the badge in the header / modal. */
  counts: {
    error: number;
    warning: number;
    info: number;
    total: number;
  };
  /** ISO timestamp the report was generated. */
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** True when a fader is effectively at the bottom of the scale (≤ -89.5 dB). */
function isInfDb(fader: number): boolean {
  if (fader <= 0.001) return true;
  const db = faderToDb(fader);
  return !Number.isFinite(db) || db <= -89.5;
}

/** Does this bitfield string have any "1" inside the leading `len` slots? */
function hasAnyBit(bits: string, len: number): boolean {
  for (let i = 0; i < len; i++) if (bits.charAt(i) === '1') return true;
  return false;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Friendly name fallback when an element has no scribble strip. */
function chLabel(idx: number, name: string): string {
  if (name && name.trim().length > 0) return `Ch ${pad2(idx)} "${name.trim()}"`;
  return `Ch ${pad2(idx)}`;
}
function auxLabel(idx: number, name: string): string {
  if (name && name.trim().length > 0) return `Aux ${idx} "${name.trim()}"`;
  return `Aux ${idx}`;
}
function fxRtnLabel(idx: number, name: string): string {
  if (name && name.trim().length > 0) return `FX Rtn ${idx} "${name.trim()}"`;
  return `FX Rtn ${idx}`;
}
function busLabel(idx: number, name: string): string {
  if (name && name.trim().length > 0) return `Bus ${idx} "${name.trim()}"`;
  return `Bus ${idx}`;
}

// ---------------------------------------------------------------------------
// Individual checks — each returns 0..N issues so they compose cleanly.
// ---------------------------------------------------------------------------

/**
 * Detect inputs assigned to the same physical source. Two channels patched
 * to Local 04 is almost always a copy-paste oversight (and an AES50 input
 * shared across two channels is a touring engineer's "double bus" trick —
 * we flag it as info, not warning, because it's intentional often enough).
 *
 * Source 0 (OFF) is excluded.
 */
function checkPatchConflicts(scene: Scene): Issue[] {
  const out: Issue[] = [];
  // Map: sourceId -> list of "labels" that reference it. We treat channels
  // and aux inputs as the same patch space (they share the headamp pool
  // for sources 33..40).
  const map = new Map<number, string[]>();
  for (const ch of scene.channels) {
    const src = ch.config.source;
    if (src <= 0) continue;
    const list = map.get(src) ?? [];
    list.push(chLabel(ch.index, ch.config.name));
    map.set(src, list);
  }
  for (const aux of scene.auxIns) {
    const src = aux.config.source;
    if (src <= 0) continue;
    const list = map.get(src) ?? [];
    list.push(auxLabel(aux.index, aux.config.name));
    map.set(src, list);
  }
  for (const [src, labels] of map.entries()) {
    if (labels.length < 2) continue;
    // Local mics being shared is a hard error; other source types (AES50,
    // card) are sometimes shared on purpose, so flag those as warnings.
    const severity: IssueSeverity = src >= 1 && src <= 32 ? 'error' : 'warning';
    out.push({
      severity,
      category: 'patch',
      code: 'patch.duplicate',
      message: `Source #${src} patched to ${labels.length} inputs: ${labels.join(', ')}`,
    });
  }
  return out;
}

/**
 * Inputs whose name has been edited but source is OFF — common after a
 * scribble-strip rename without remembering to assign the input.
 */
function checkNamedButUnpatched(scene: Scene): Issue[] {
  const out: Issue[] = [];
  for (const ch of scene.channels) {
    const name = ch.config.name.trim();
    if (name.length > 0 && ch.config.source === 0) {
      out.push({
        severity: 'warning',
        category: 'patch',
        code: 'patch.named-unpatched',
        message: `${chLabel(ch.index, ch.config.name)} is named but source = OFF`,
        target: { kind: 'channel', index: ch.index },
      });
    }
  }
  for (const aux of scene.auxIns) {
    const name = aux.config.name.trim();
    if (name.length > 0 && aux.config.source === 0) {
      out.push({
        severity: 'info',
        category: 'patch',
        code: 'patch.named-unpatched',
        message: `${auxLabel(aux.index, aux.config.name)} is named but source = OFF`,
        target: { kind: 'aux', index: aux.index },
      });
    }
  }
  return out;
}

/**
 * Channel sends turned ON but pinned at -∞ — the classic "I switched the
 * send on but never pulled the level up" trap. Same idea for the channel
 * fader itself when the channel is unmuted.
 */
function checkSilentEnableSends(scene: Scene): Issue[] {
  const out: Issue[] = [];
  for (const ch of scene.channels) {
    if (ch.config.source === 0 && ch.config.name.trim() === '') continue;
    for (let b = 1; b <= 16; b++) {
      const send = ch.mix.sends[b];
      if (!send) continue;
      if (send.on && isInfDb(send.level)) {
        const bus = scene.buses[b - 1];
        out.push({
          severity: 'warning',
          category: 'sends',
          code: 'sends.on-but-inf',
          message: `${chLabel(ch.index, ch.config.name)} → ${busLabel(b, bus?.config.name ?? '')} is ON but at -∞`,
          target: { kind: 'channel', index: ch.index },
        });
      }
    }
  }
  for (const aux of scene.auxIns) {
    if (aux.config.source === 0 && aux.config.name.trim() === '') continue;
    for (let b = 1; b <= 16; b++) {
      const send = aux.mix.sends[b];
      if (!send) continue;
      if (send.on && isInfDb(send.level)) {
        const bus = scene.buses[b - 1];
        out.push({
          severity: 'warning',
          category: 'sends',
          code: 'sends.on-but-inf',
          message: `${auxLabel(aux.index, aux.config.name)} → ${busLabel(b, bus?.config.name ?? '')} is ON but at -∞`,
          target: { kind: 'aux', index: aux.index },
        });
      }
    }
  }
  return out;
}

/**
 * Active channels (source assigned, fader > -∞, not muted) that have no
 * destination — no DCA membership, no mute-group membership, and every bus
 * send is OFF or -∞. The engineer set up an input then forgot to route it.
 *
 * We exclude channels without a source — those are intentionally idle. We
 * also exclude channels assigned to a mute group that's currently muted,
 * because the operator might still be wiring the show.
 */
function checkOrphanedActiveChannels(scene: Scene): Issue[] {
  const out: Issue[] = [];
  for (const ch of scene.channels) {
    if (ch.config.source === 0) continue;
    if (!ch.mix.on) continue; // muted — operator probably knows
    if (isInfDb(ch.mix.fader)) continue; // pulled down — same
    // Init-scene defense: every fresh M32R scene has 32 unnamed channels
    // patched 1:1 with no DCA / no MG / no sends. That's not an "orphan",
    // it's the starting position — the engineer hasn't done anything yet.
    // We only flag channels with a scribble strip, which proves intent.
    if (ch.config.name.trim().length === 0) continue;
    const onDca = hasAnyBit(ch.grp.dca, 8);
    const onMg = hasAnyBit(ch.grp.mute, 6);
    let liveSend = false;
    for (let b = 1; b <= 16; b++) {
      const s = ch.mix.sends[b];
      if (s && s.on && !isInfDb(s.level)) {
        liveSend = true;
        break;
      }
    }
    // The Main LR is implicitly the output for unmuted channels with fader
    // up. So a channel "going to mains only" is fine. The check fires only
    // when the engineer pulled the channel out of mains via a DCA-only
    // configuration that's missing membership AND there are no sends.
    // Practically: this catches "patched the input, forgot everything else"
    // when the engineer's workflow is bus-first (IEMs / monitor world).
    if (!onDca && !liveSend && !onMg) {
      out.push({
        severity: 'info',
        category: 'routing',
        code: 'routing.no-destination',
        message: `${chLabel(ch.index, ch.config.name)} is active but has no DCA, mute group, or live send`,
        target: { kind: 'channel', index: ch.index },
      });
    }
  }
  return out;
}

/**
 * Cues that point to an empty / missing scene slot. Hitting GO on these
 * mid-show is a silent no-op.
 */
function checkCuesPointToEmptySlots(library: SceneLibrary, cueList: CueList): Issue[] {
  const out: Issue[] = [];
  for (let i = 0; i < cueList.cues.length; i++) {
    const cue = cueList.cues[i];
    if (cue.skip) continue;
    if (cue.sceneSlot < 0) continue; // note-only cues are intentional
    const slot = library.slots[cue.sceneSlot];
    if (!slot) {
      out.push({
        severity: 'error',
        category: 'cues',
        code: 'cues.empty-target',
        message: `Cue ${cue.number || `#${i + 1}`} "${cue.name || 'untitled'}" → slot ${pad2(cue.sceneSlot)} is empty`,
        target: { kind: 'cue', id: cue.id },
      });
    }
  }
  return out;
}

/**
 * Duplicate cue numbers. Operators jump by number — duplicates make the
 * cue list ambiguous. Empty numbers are not duplicates of each other (they're
 * a different convention, "this cue has no number yet").
 */
function checkDuplicateCueNumbers(cueList: CueList): Issue[] {
  const out: Issue[] = [];
  const map = new Map<string, Cue[]>();
  for (const cue of cueList.cues) {
    const num = cue.number.trim();
    if (num.length === 0) continue;
    const list = map.get(num) ?? [];
    list.push(cue);
    map.set(num, list);
  }
  for (const [num, cues] of map.entries()) {
    if (cues.length < 2) continue;
    const names = cues
      .map((c) => `"${c.name || 'untitled'}"`)
      .slice(0, 3)
      .join(', ');
    const more = cues.length > 3 ? `, +${cues.length - 3} more` : '';
    out.push({
      severity: 'warning',
      category: 'cues',
      code: 'cues.duplicate-number',
      message: `Cue number ${num} is used ${cues.length}× (${names}${more})`,
      target: { kind: 'cue', id: cues[0].id },
    });
  }
  return out;
}

/**
 * FX racks whose type is non-OFF but no bus send routes anything to their
 * source. The rack is wired up but has no input → it's wasting a slot.
 *
 * Source convention varies — racks can be inserted on a channel ("INS")
 * or fed from buses 13..16 by name. We do a coarse text match on the
 * source string and the bus output map.
 */
function checkFxRacksWithoutInput(scene: Scene): Issue[] {
  const out: Issue[] = [];
  for (const rack of scene.fxRacks) {
    if (rack.type === 'OFF') continue;
    const src = String(rack.source).toUpperCase();
    if (src.startsWith('INS')) {
      // Insert-mode FX get input from whatever channel inserts them — we
      // don't validate that here (the channel inspector enforces it).
      continue;
    }
    // Bus-fed FX: look at buses 13..16 (the conventional FX-feed buses on
    // an M32R). If none of those buses have any channel send turned on,
    // the rack is dead.
    const fxBuses = [13, 14, 15, 16];
    let anyFeed = false;
    for (const b of fxBuses) {
      for (const ch of scene.channels) {
        const s = ch.mix.sends[b];
        if (s && s.on && !isInfDb(s.level)) {
          anyFeed = true;
          break;
        }
      }
      if (anyFeed) break;
      for (const aux of scene.auxIns) {
        const s = aux.mix.sends[b];
        if (s && s.on && !isInfDb(s.level)) {
          anyFeed = true;
          break;
        }
      }
      if (anyFeed) break;
    }
    if (!anyFeed) {
      out.push({
        severity: 'info',
        category: 'fx',
        code: 'fx.no-feed',
        message: `FX rack ${rack.index} (${rack.type}) has no channel sends to FX buses 13–16`,
        target: { kind: 'fxrack', index: rack.index },
      });
    }
  }
  return out;
}

/**
 * Phantom power lit on a source that almost certainly doesn't want it —
 * common after copying a vocal channel onto a DI/keys input without
 * clearing +48V. Heuristic: name contains DI / keys / synth / amp / bass
 * (passive bass) / piano / cable / line. Cheap but catches a lot.
 *
 * This is informational; the engineer might be using a +48V-tolerant DI,
 * or might be intentionally powering an active DI.
 */
function checkSuspiciousPhantom(scene: Scene): Issue[] {
  const out: Issue[] = [];
  const lineRe = /\b(di|keys?|synth|piano|line|amp|bass\s*amp|guitar\s*amp|laptop|cable|playback|trk|track)\b/i;
  for (const ch of scene.channels) {
    const src = ch.config.source;
    if (src < 1 || src > 32) continue;
    const ha = scene.headamps[src - 1];
    if (!ha || !ha.phantom) continue;
    const name = ch.config.name.trim();
    if (!name) continue;
    if (lineRe.test(name)) {
      out.push({
        severity: 'info',
        category: 'preamp',
        code: 'preamp.phantom-on-line',
        message: `+48V is ON for ${chLabel(ch.index, ch.config.name)} — name suggests a line-level source`,
        target: { kind: 'channel', index: ch.index },
      });
    }
  }
  return out;
}

/**
 * Channels that are members of mute groups that are currently active —
 * "phantom-muted" channels. The operator might have wanted them up but
 * the MG is suppressing them. Worth surfacing right at show time.
 */
function checkPhantomMutedChannels(scene: Scene): Issue[] {
  const out: Issue[] = [];
  const activeMgs: number[] = [];
  for (let i = 0; i < scene.config.mute.length; i++) {
    if (scene.config.mute[i]) activeMgs.push(i + 1);
  }
  if (activeMgs.length === 0) return out;
  for (const ch of scene.channels) {
    if (ch.config.source === 0) continue;
    if (!ch.mix.on) continue; // already explicitly muted
    if (isInfDb(ch.mix.fader)) continue;
    for (const mg of activeMgs) {
      if (ch.grp.mute.charAt(mg - 1) === '1') {
        out.push({
          severity: 'warning',
          category: 'mutes',
          code: 'mutes.phantom-muted',
          message: `${chLabel(ch.index, ch.config.name)} is suppressed by active Mute Group ${mg}`,
          target: { kind: 'channel', index: ch.index },
        });
        break;
      }
    }
  }
  return out;
}

/**
 * DCAs assigned to channels but with the DCA fader pinned at -∞. Same trap
 * as send-on-at-inf — the routing implies sound, the level says no.
 */
function checkDcaPulledDown(scene: Scene): Issue[] {
  const out: Issue[] = [];
  for (const dca of scene.dcas) {
    if (!dca.on) continue; // muted DCA — operator's call
    if (!isInfDb(dca.fader)) continue;
    // Look for any channel/bus assigned to this DCA.
    let assigned = 0;
    const idx = dca.index;
    for (const ch of scene.channels) {
      if (ch.grp.dca.charAt(idx - 1) === '1') assigned++;
    }
    for (const aux of scene.auxIns) {
      if (aux.grp.dca.charAt(idx - 1) === '1') assigned++;
    }
    for (const bus of scene.buses) {
      if (bus.grp.dca.charAt(idx - 1) === '1') assigned++;
    }
    if (assigned > 0) {
      out.push({
        severity: 'warning',
        category: 'routing',
        code: 'routing.dca-inf',
        message: `DCA ${idx} (${dca.config.name || 'unnamed'}) is at -∞ but has ${assigned} member${assigned === 1 ? '' : 's'}`,
        target: { kind: 'dca', index: idx },
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aggregator
// ---------------------------------------------------------------------------

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

const CATEGORY_ORDER: Record<IssueCategory, number> = {
  patch: 0,
  routing: 1,
  sends: 2,
  mutes: 3,
  preamp: 4,
  fx: 5,
  cues: 6,
  naming: 7,
};

/**
 * Run every check on the current scene, library, and cue list. Returns a
 * deterministic report — same inputs always produce the same ordering, so
 * snapshot tests are stable.
 */
export function runSanityCheck(
  scene: Scene,
  library: SceneLibrary,
  cueList: CueList
): SanityReport {
  const issues: Issue[] = [
    ...checkPatchConflicts(scene),
    ...checkNamedButUnpatched(scene),
    ...checkSilentEnableSends(scene),
    ...checkOrphanedActiveChannels(scene),
    ...checkPhantomMutedChannels(scene),
    ...checkDcaPulledDown(scene),
    ...checkSuspiciousPhantom(scene),
    ...checkFxRacksWithoutInput(scene),
    ...checkCuesPointToEmptySlots(library, cueList),
    ...checkDuplicateCueNumbers(cueList),
  ];

  issues.sort((a, b) => {
    const sd = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sd !== 0) return sd;
    const cd = CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category];
    if (cd !== 0) return cd;
    return a.message.localeCompare(b.message);
  });

  const counts = { error: 0, warning: 0, info: 0, total: issues.length };
  for (const iss of issues) counts[iss.severity]++;

  return { issues, counts, generatedAt: new Date().toISOString() };
}

/**
 * Group issues by category. Preserves the order produced by `runSanityCheck`
 * within each group. Useful for the modal UI which renders one section per
 * category.
 */
export function groupByCategory(issues: Issue[]): Map<IssueCategory, Issue[]> {
  const out = new Map<IssueCategory, Issue[]>();
  for (const iss of issues) {
    const list = out.get(iss.category) ?? [];
    list.push(iss);
    out.set(iss.category, list);
  }
  return out;
}

/**
 * Friendly name for an issue category — used as the section header in the
 * modal. Plain English, lowercase except for proper nouns.
 */
export function categoryLabel(cat: IssueCategory): string {
  switch (cat) {
    case 'patch':   return 'Input patch';
    case 'sends':   return 'Bus sends';
    case 'routing': return 'Routing & DCAs';
    case 'cues':    return 'Cue list';
    case 'fx':      return 'FX rack';
    case 'preamp':  return 'Preamp';
    case 'naming':  return 'Naming';
    case 'mutes':   return 'Mute groups';
  }
}
