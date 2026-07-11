// Stage Layout — auto-categorize input channels by performer/instrument role.
//
// Engineers walking up to a console want a quick "who's where" cheat sheet:
// drums in one cluster, vocals in another, bass on its own, etc. The .scn
// file doesn't carry that grouping (channels are just numbered 1..32 with
// scribble-strip names like "Kick" or "Lead Vox"), so we infer it at view
// time from the names.
//
// The classifier mirrors the agent rules vocabulary in shape: an ordered
// list of role buckets, each with a regex tested against the (lowercased)
// channel name. First match wins, so more specific roles ("kick") must be
// listed before broader ones ("drums"). Anything we can't classify lands in
// the 'unknown' bucket so it's still surfaced in the UI rather than silently
// dropped.
//
// Pure module — no React, no store, no DOM. Same input always yields the
// same StageLayout. The smoke test pins down the contract.

import type { Channel } from '../types/scene';

// ---------------------------------------------------------------------------
// Role taxonomy
// ---------------------------------------------------------------------------
//
// The role IDs are stable strings used for grouping + display. Sections in
// the UI are presented in this order so the layout reads top-down like a
// stage sheet would: drums first, then bass / guitars / keys, then horns
// and other instruments, then vocals, then anything tracked / spoken, then
// the unknown bucket at the very bottom.
//
// IMPORTANT: when adding a new role, add it to both ROLE_PATTERNS (matcher)
// and SECTION_ORDER (display order) — the smoke test checks that every
// declared role appears in both places.

export type StageRole =
  | 'kick'
  | 'snare'
  | 'tom'
  | 'hat'
  | 'cymbal'
  | 'percussion'
  | 'bass'
  | 'guitar'
  | 'keys'
  | 'horns'
  | 'strings'
  | 'lead-vocal'
  | 'bgv'
  | 'tracks'
  | 'speech'
  | 'unknown';

/** Display label for each role. Title-cased for the UI section header. */
export const ROLE_LABELS: Record<StageRole, string> = {
  kick: 'Kick',
  snare: 'Snare',
  tom: 'Toms',
  hat: 'Hats',
  cymbal: 'Cymbals / OH',
  percussion: 'Percussion',
  bass: 'Bass',
  guitar: 'Guitars',
  keys: 'Keys',
  horns: 'Horns',
  strings: 'Strings',
  'lead-vocal': 'Lead Vocals',
  bgv: 'Backing Vocals',
  tracks: 'Tracks / Click',
  speech: 'Speech / Mics',
  unknown: 'Other / Unassigned',
};

/**
 * Section ordering used by {@link buildStageLayout}. The drum kit comes
 * first because it's typically what an engineer reaches for during a line
 * check; the unknown bucket sits at the bottom so unclassified channels
 * never push the recognized sections off the screen.
 */
export const SECTION_ORDER: ReadonlyArray<StageRole> = Object.freeze([
  'kick',
  'snare',
  'tom',
  'hat',
  'cymbal',
  'percussion',
  'bass',
  'guitar',
  'keys',
  'horns',
  'strings',
  'lead-vocal',
  'bgv',
  'tracks',
  'speech',
  'unknown',
]);

// ---------------------------------------------------------------------------
// Pattern table
// ---------------------------------------------------------------------------
//
// Patterns are tested in order; the first match wins. The patterns are
// drawn from real scribble-strip conventions ("BD", "SN", "OH L", "Bass DI",
// "Gtr 2", "Vox 1", "Lead", "Click", "FX 1") plus the agent rules engine's
// ROLE_PATTERNS so the two stay in lockstep — a name the agent recognizes
// as "drums" should land in a drum bucket here, and vice versa.
//
// All regexes are case-insensitive (we lowercase before matching). \b
// boundaries keep "harmonica" out of the "harm" backing-vocals bucket and
// "snare top" out of the "tom" tom bucket.

interface RolePattern {
  role: StageRole;
  regex: RegExp;
}

const ROLE_PATTERNS: ReadonlyArray<RolePattern> = Object.freeze([
  // ---- Drum kit (most specific first) -------------------------------------
  { role: 'kick',       regex: /\b(kick|kik|bd|bass\s*drum)\b/i },
  // "snr top" / "snr bot" — common multi-mic snare scribble strips.
  { role: 'snare',      regex: /\b(snare|snr|sn|sd)\b/i },
  // Hi-hat — match before the broader "hat" word so "top hat" doesn't bleed
  // into another bucket. The simple "hh" abbreviation is common.
  { role: 'hat',        regex: /\b(hat|hh|hi.?hat|hihat)\b/i },
  // Toms — the M32R typically gets t1/t2/t3 + ft for a 4-piece kit. Match
  // explicit "tom" / "ft" / "rt" abbreviations; a bare "t1" without context
  // is too ambiguous (could be a track) so we require the prefix.
  { role: 'tom',        regex: /\b(tom|tm|floor.?tom|ft|rack.?tom|rt|t[1-9])\b/i },
  // Overheads, crashes, rides, ride bell, etc.
  { role: 'cymbal',     regex: /\b(oh|ohl|ohr|overhead|ride|crash|cymbal|splash|china)\b/i },
  // Aux percussion — congas, bongos, tambourines, shakers, cowbell, claps.
  { role: 'percussion', regex: /\b(perc|conga|bongo|tamb|tambourine|shaker|cajon|cowbell|triangle|clap|woodblock)\b/i },

  // ---- Bass (separate bucket — engineers always pull bass apart from drums)
  { role: 'bass',       regex: /\b(bass|bs|bguitar|bg\s*tr|bass.?gtr|bass.?di|sub|ebass|electric\s*bass|upright)\b/i },

  // ---- Guitars ------------------------------------------------------------
  { role: 'guitar',     regex: /\b(gtr|guitar|gt[1-9]|elec(tric)?\s*gtr|acoust|acu|acu.?gtr|ag|eg|lead\s*gtr|rythm\s*gtr|rhythm\s*gtr|banjo|mandolin|uke|ukulele)\b/i },

  // ---- Keys / piano / organ / synth --------------------------------------
  { role: 'keys',       regex: /\b(key|kbd|keys|piano|pno|organ|org|rhodes|wurli|wurlitzer|synth|moog|nord|leslie|hammond|epiano|ep|clav|harpsichord|accordion)\b/i },

  // ---- Horns / brass / woodwinds -----------------------------------------
  { role: 'horns',      regex: /\b(horn|sax|tpt|trumpet|tbn|trombone|tuba|baritone|trombone|flute|clari|clarinet|oboe|bassoon|piccolo|french\s*horn)\b/i },

  // ---- Strings -----------------------------------------------------------
  { role: 'strings',    regex: /\b(violin|viola|cello|fiddle|harp|sitar|lute|strings?\s*sect)\b/i },

  // ---- Vocals — lead first (most specific) -------------------------------
  // "vox" alone is ambiguous; match it after the more specific lead/bgv
  // patterns so "Lead Vox" hits 'lead-vocal' rather than the catch-all.
  { role: 'lead-vocal', regex: /\b(lead|lv|lead\s*vox|main\s*vox|lead\s*vocal|vox\s*[1l]\b|vocal\s*[1l]\b)\b/i },
  // Backing vocals — explicit BGV / BG / harm / choir.
  { role: 'bgv',        regex: /\b(bgv|bgvs?|backing|back\s*vox|backup|harm|harmony|harmonies|choir|chor|ensemble)\b/i },

  // ---- Tracks / click — playback rigs ------------------------------------
  { role: 'tracks',     regex: /\b(click|track|trk|playback|pb|tape|loops?|stems?)\b/i },

  // ---- Speech / talkback / wireless / IEM mics ---------------------------
  // Catches MC / talkback / handheld wireless mics that aren't a vocal lead.
  { role: 'speech',     regex: /\b(mc|host|announce|talkback|tb|wireless|hh|ie\s*mic|spkr|speaker)\b/i },

  // Bare "vox" / "vocal" with no qualifier — falls through here last so
  // anything more specific still wins.
  { role: 'lead-vocal', regex: /\b(vox|vocal|vocals|sing|voc)\b/i },
]);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Normalize a scribble-strip name for role matching. M32R scribble strips
 * are 12 chars max so engineers cram words together — "SnrBot", "OHL",
 * "BGv1", "GtrAcu" — and a regex with `\b` boundaries would miss those.
 *
 * Two rules, applied in order:
 *   1. Insert a space at lowercase→uppercase transitions, so "SnrBot"
 *      becomes "Snr Bot" and the existing `\bsnr\b` regex hits.
 *   2. Insert a space between letters and adjacent digits so "Tom1" splits
 *      to "Tom 1" — useful for the "tom" / "bgv" patterns that already
 *      accept the bare role word.
 *
 * Pure helper. Idempotent on already-spaced input ("Lead Vox" passes
 * through unchanged). Exposed for the smoke test so the contract is
 * pinnable; not consumed outside this module.
 */
export function normalizeScribble(name: string): string {
  if (!name) return '';
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .trim();
}

/**
 * Classify a single scribble-strip name into a {@link StageRole}. Empty /
 * whitespace-only / off-by-one names land in 'unknown' so callers can
 * still surface them in the layout. Case-insensitive. CamelCase and
 * letters-glued-to-digits are normalized to space-separated tokens before
 * matching, so "SnrTop" / "BGv1" / "Tom2" classify just like their spaced
 * equivalents.
 */
export function classifyChannelName(name: string): StageRole {
  if (!name) return 'unknown';
  const normalized = normalizeScribble(name);
  if (!normalized) return 'unknown';
  for (const { role, regex } of ROLE_PATTERNS) {
    if (regex.test(normalized)) return role;
  }
  return 'unknown';
}

/**
 * One channel's worth of layout state — what the UI needs to render a card,
 * pre-derived so the React render path is dirt cheap. Kept narrow on
 * purpose: this lives in a hot render loop and we don't want to drag the
 * full Channel object through every memo.
 */
export interface StageChannelEntry {
  /** 1..32, identical to Channel.index. Surfaced for sort + click navigation. */
  index: number;
  /** Scribble-strip name (may be empty — UI shows "—" in that case). */
  name: string;
  /** Color tag for the card stripe. */
  color: import('../types/scene').ColorCode;
  /** Current fader value (0..1). UI converts to dB at render time. */
  fader: number;
  /** True iff the channel is currently muted. */
  muted: boolean;
  /** Bus-bound bitfield: '00000000' = no DCA, lit bits = active DCAs. */
  dca: string;
  /** Mute-group bitfield. */
  muteGroup: string;
  /** Categorised role — cached so the renderer doesn't re-classify. */
  role: StageRole;
}

/**
 * One section in the rendered stage view — a role bucket plus the channels
 * inside it. Empty sections are pruned by {@link buildStageLayout} so the
 * UI doesn't paint a row of empty headers.
 */
export interface StageSection {
  role: StageRole;
  /** Display title (already title-cased — see {@link ROLE_LABELS}). */
  label: string;
  /** Channels in this section, sorted by ascending channel number. */
  entries: StageChannelEntry[];
}

/**
 * The full stage layout — one entry per non-empty section, in
 * {@link SECTION_ORDER}. The result is "render-ready": no further
 * classification or sorting is required by the consumer.
 */
export interface StageLayout {
  sections: StageSection[];
  /** Total classified channels (sum of section entries). Drives the header. */
  totalChannels: number;
  /**
   * Total channels that landed in the 'unknown' bucket. UI surfaces this
   * separately so an engineer can spot scribble-strip drift at a glance.
   */
  unknownCount: number;
  /**
   * Total channels that are actively un-muted AND have non-zero fader. A
   * cheap "is this channel making sound right now" heuristic for the
   * header summary; not exposed per-channel because the UI computes its
   * own active state per card.
   */
  activeChannels: number;
}

/**
 * Build a full stage layout from a list of input channels.
 *
 * Pure — same input always yields the same output. Sections appear in
 * {@link SECTION_ORDER}; entries within a section are sorted by ascending
 * channel index. Empty sections are dropped from the result (so a band
 * with no horns simply doesn't get a horns header).
 */
export function buildStageLayout(channels: ReadonlyArray<Channel>): StageLayout {
  // Bucketize first so we don't re-walk channels per section. Uses a Map so
  // unknown roles slot in cheaply if the taxonomy ever grows.
  const buckets = new Map<StageRole, StageChannelEntry[]>();
  let activeChannels = 0;
  for (const ch of channels) {
    const role = classifyChannelName(ch.config.name);
    const isOn = ch.mix.on && ch.mix.fader > 0;
    if (isOn) activeChannels += 1;
    const entry: StageChannelEntry = {
      index: ch.index,
      name: ch.config.name,
      color: ch.config.color,
      fader: ch.mix.fader,
      muted: !ch.mix.on,
      dca: ch.grp.dca,
      muteGroup: ch.grp.mute,
      role,
    };
    const list = buckets.get(role);
    if (list) list.push(entry);
    else buckets.set(role, [entry]);
  }

  // Stable order: walk SECTION_ORDER and pick out non-empty buckets, sorting
  // each by channel index. Sorting at the section level keeps callers free
  // of comparator boilerplate.
  const sections: StageSection[] = [];
  let totalChannels = 0;
  let unknownCount = 0;
  for (const role of SECTION_ORDER) {
    const list = buckets.get(role);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => a.index - b.index);
    sections.push({ role, label: ROLE_LABELS[role], entries: list });
    totalChannels += list.length;
    if (role === 'unknown') unknownCount = list.length;
  }
  return { sections, totalChannels, unknownCount, activeChannels };
}

/**
 * Convenience: count how many channels in `channels` would be classified
 * into each role. Useful for UI surfaces that want a per-role count
 * without rebuilding the full layout (e.g., a sidebar legend). Pure helper
 * — same input always yields the same map.
 *
 * Roles with zero matches are omitted from the result map to keep
 * downstream rendering loops short.
 */
export function tallyRoles(
  channels: ReadonlyArray<Channel>
): Partial<Record<StageRole, number>> {
  const out: Partial<Record<StageRole, number>> = {};
  for (const ch of channels) {
    const role = classifyChannelName(ch.config.name);
    out[role] = (out[role] ?? 0) + 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Export helpers — text + CSV serializers for the Stage Layout cheat sheet
// ---------------------------------------------------------------------------
//
// Two formats:
//
//   * formatStageLayoutText() — paste-ready markdown for Slack / iMessage /
//     a band group chat. Section headers, monospace channel rows. Operators
//     also use this to print a one-page stage sheet for the band before
//     soundcheck.
//
//   * formatStageLayoutCsv()  — spreadsheet-friendly, one row per channel
//     plus a header row. Stable column order so saved spreadsheet pivot
//     tables keep working as the format grows: NEW COLUMNS GO ON THE RIGHT.
//
// Both functions are pure: no React, no store, no Date.now(). Smoke tests
// pin down the contract.

/**
 * The {@link buildStageLayout} consumer doesn't carry dB conversion (it
 * stores raw 0..1 fader values so the UI is free to format however it
 * pleases). The text/CSV exporters need a stable dB string, and we don't
 * want to re-import core/writer here (writer.ts pulls the whole serializer
 * along with it — heavy for a printout helper). So we inline a tiny
 * piecewise table that mirrors writer.ts's `faderToDb`. If they ever
 * diverge by more than rounding, the smoke test will catch it.
 *
 * Internal — exposed only for tests.
 */
export function fader01ToDbApprox(fader: number): number {
  if (!(fader > 0)) return -90;
  const points: ReadonlyArray<readonly [number, number]> = [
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

/** Format a fader value as a dB string ("+1.5", "-3.0", "−∞" for floor). */
function fmtDbCell(fader: number): string {
  if (!(fader > 0)) return '-inf';
  const db = fader01ToDbApprox(fader);
  if (db <= -89.5) return '-inf';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

/** RFC-4180 minimal CSV field escape — quote when commas, quotes, CR, or
 * LF appear; double interior quotes. Matches the convention used by
 * `csvEsc()` in scene.ts so a folder of mixed exports parses uniformly. */
function csvEsc(s: string): string {
  if (s === '') return '';
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** Convert a bitfield ("01010000") to a comma-joined index list ("2, 4"). */
function bitsToIndexList(field: string, len: number): string {
  const out: string[] = [];
  for (let i = 0; i < len && i < field.length; i++) {
    if (field.charAt(i) === '1') out.push(String(i + 1));
  }
  return out.join(', ');
}

/**
 * Optional knobs for the text/CSV exporters. Both formats default to the
 * same shape the UI shows; pass overrides only when you need a different
 * presentation (e.g., a "live cues sheet" that hides muted channels).
 */
export interface StageLayoutExportOptions {
  /**
   * Optional title printed at the top of the text export. CSV ignores this
   * (CSV files don't carry document titles). Defaults to "Stage Layout".
   * Empty string suppresses the title line entirely.
   */
  title?: string;
  /** When true, channels with `muted === true` are dropped from the export. */
  activeOnly?: boolean;
}

/**
 * Render the stage layout as a paste-ready markdown-ish text block. Format:
 *
 *     # Stage Layout
 *     12 channels • 11 live • 2 unclassified
 *
 *     ## Kick (1)
 *       01  Kick                         -3.5 dB
 *
 *     ## Snare (2)
 *       02  Snare Top                    -2.0 dB
 *       03  SnrBot                       MUTE
 *
 * Column widths are dynamic but bounded so even an exotic 32-character
 * scribble strip doesn't push the dB column off the right of a phone
 * screen. Pure: same input → same output.
 */
export function formatStageLayoutText(
  layout: StageLayout,
  options: StageLayoutExportOptions = {}
): string {
  const title = options.title === undefined ? 'Stage Layout' : options.title;
  const lines: string[] = [];
  if (title) {
    lines.push('# ' + title);
  }

  // Filter pass — applied before counts so the summary line agrees with
  // what the operator actually sees in the body.
  const sections = options.activeOnly
    ? layout.sections
        .map((s) => ({
          ...s,
          entries: s.entries.filter((e) => !e.muted && e.fader > 0),
        }))
        .filter((s) => s.entries.length > 0)
    : layout.sections;

  // Recompute counts on the (possibly filtered) view so the header line
  // doesn't lie. We recompute even in the no-filter path — the layout's
  // numbers were derived from the same `sections`, so the result agrees,
  // but a single code path is easier to reason about.
  let totalChannels = 0;
  let activeChannels = 0;
  let unknownCount = 0;
  for (const s of sections) {
    totalChannels += s.entries.length;
    for (const e of s.entries) {
      if (!e.muted && e.fader > 0) activeChannels += 1;
    }
    if (s.role === 'unknown') unknownCount = s.entries.length;
  }

  const summaryParts = [`${totalChannels} channels`, `${activeChannels} live`];
  if (unknownCount > 0) summaryParts.push(`${unknownCount} unclassified`);
  lines.push(summaryParts.join(' • '));

  if (sections.length === 0) {
    lines.push('');
    lines.push('(no channels)');
    return lines.join('\n') + '\n';
  }

  // Pick a name column width that fits every entry but never exceeds the
  // M32R scribble-strip ceiling (12 chars) plus a small cushion for
  // hand-edited names that drifted past the limit.
  let nameWidth = 8;
  for (const s of sections) {
    for (const e of s.entries) {
      const n = e.name || '(unnamed)';
      if (n.length > nameWidth) nameWidth = n.length;
    }
  }
  if (nameWidth > 24) nameWidth = 24;

  for (const section of sections) {
    lines.push('');
    lines.push(`## ${section.label} (${section.entries.length})`);
    for (const e of section.entries) {
      const num = String(e.index).padStart(2, '0');
      let name = e.name || '(unnamed)';
      if (name.length > nameWidth) name = name.slice(0, nameWidth - 1) + '…';
      const namePadded = name.padEnd(nameWidth, ' ');
      const trail = e.muted ? 'MUTE' : `${fmtDbCell(e.fader)} dB`;
      lines.push(`  ${num}  ${namePadded}  ${trail}`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * Render the stage layout as RFC-4180 CSV. One row per channel plus a
 * header. Column order is stable; new columns are appended on the right
 * so saved spreadsheet pivot tables don't break across upgrades.
 *
 *   channel,name,role,roleLabel,faderDb,muted,active,color,dca,muteGroup
 *
 * `faderDb` matches the dB scale used by the rest of the app
 * ({@link fader01ToDbApprox}), with a sentinel "-inf" for floored faders
 * so spreadsheet importers don't choke on an empty number cell. `dca`
 * and `muteGroup` are joined index lists ("1, 3, 4" / "" when empty), not
 * the raw bitfields — operators reading the CSV want human numbers.
 */
export function formatStageLayoutCsv(
  layout: StageLayout,
  options: StageLayoutExportOptions = {}
): string {
  const header = 'channel,name,role,roleLabel,faderDb,muted,active,color,dca,muteGroup';
  const rows: string[] = [header];

  const sections = options.activeOnly
    ? layout.sections
        .map((s) => ({
          ...s,
          entries: s.entries.filter((e) => !e.muted && e.fader > 0),
        }))
        .filter((s) => s.entries.length > 0)
    : layout.sections;

  for (const section of sections) {
    for (const e of section.entries) {
      const isActive = !e.muted && e.fader > 0;
      const fields = [
        String(e.index),
        csvEsc(e.name ?? ''),
        section.role,
        csvEsc(section.label),
        fmtDbCell(e.fader),
        e.muted ? 'true' : 'false',
        isActive ? 'true' : 'false',
        csvEsc(e.color ?? ''),
        csvEsc(bitsToIndexList(e.dca, 8)),
        csvEsc(bitsToIndexList(e.muteGroup, 6)),
      ];
      rows.push(fields.join(','));
    }
  }
  // Trailing newline mirrors the show-log CSV convention so a folder of
  // exports concatenates cleanly into a single file when needed.
  return rows.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// HTML export — print-ready stage sheet
// ---------------------------------------------------------------------------
//
// The text and CSV exports are great for paste-into-Slack and pivot-table
// workflows. They are NOT great for the operator who wants to print one
// piece of paper, hand it to the band before doors, and have the layout be
// readable from across a green room. This serializer produces a fully
// self-contained HTML document — inline CSS, no external assets, browser
// print-stylesheet aware — that the Stage view opens in a new window so the
// user can hit ⌘P / Ctrl+P and walk away with a printable stage sheet.
//
// Why a full document and not a fragment? Two reasons:
//   (1) it lets the operator save the file to disk via "Save as HTML" and
//       email it as a single attachment;
//   (2) it gives us a print stylesheet (@media print) that hides the
//       on-screen toolbar / "open in browser" affordances we add later.
//
// Pure: same input always yields the same output. No Date.now() drift, no
// random ordering, no DOM access. Smoke-tested to pin the contract down.

/**
 * Minimal HTML escape for text injected into the document body / attributes.
 * Handles the five characters that matter for unencoded text inside an
 * element or a double-quoted attribute. Kept narrow on purpose — we never
 * splice user content into URLs, scripts, or CSS, so we don't need a
 * heavier sanitizer here.
 */
function htmlEsc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Map a {@link ColorCode} to the print-friendly hex used in the Stage card
 * stripe. We intentionally do NOT pull in components/common/colors.ts here:
 * that module is React-flavored (lives in the components tree) and dragging
 * it into a pure core module would muddy the boundary. The on-screen card
 * stripe uses the tinted "console-tone" hex; for paper we want flatter,
 * higher-contrast ink that still survives B&W printing — so the table is
 * tuned for a printer rather than a glowing display.
 */
function printColorHex(color: import('../types/scene').ColorCode): string {
  switch (color) {
    case 'RD':   return '#c92d2d';
    case 'GN':   return '#1f7a3d';
    case 'YE':   return '#c69200';
    case 'BL':   return '#205fb0';
    case 'MG':   return '#9a2da0';
    case 'CY':   return '#0f7e8c';
    case 'WH':   return '#444444'; // pure white prints as nothing — use ink
    case 'RDi':  return '#992020';
    case 'GNi':  return '#125a2c';
    case 'YEi':  return '#8c6800';
    case 'BLi':  return '#16447f';
    case 'MGi':  return '#6b1e6f';
    case 'CYi':  return '#0a5a64';
    case 'WHi':  return '#222222';
    case 'OFF':
    default:     return '#cccccc';
  }
}

/**
 * Render the stage layout as a self-contained, print-ready HTML document.
 *
 *   - Inline CSS only (no external fonts / stylesheets) — works offline and
 *     in any browser, and never breaks because a CDN went down.
 *   - Section headers carry a colored stripe matching the on-screen view.
 *   - Each channel row shows index, scribble strip, dB level, DCA + mute
 *     group bitfields rendered as comma-joined index lists.
 *   - A `@media print` block trims the page margins and forces section
 *     breaks before each section so a printer doesn't cut a section header
 *     off the bottom of a page.
 *   - Honors {@link StageLayoutExportOptions.activeOnly} and `title`, with
 *     the same defaulting rules as {@link formatStageLayoutText}.
 *
 * Pure — same input always yields the same output. The smoke test pins the
 * exact substrings the consumer (StageView's "Print" button) depends on.
 */
export function formatStageLayoutHtml(
  layout: StageLayout,
  options: StageLayoutExportOptions = {}
): string {
  const title = options.title === undefined ? 'Stage Layout' : options.title;

  // Apply activeOnly the same way text/CSV do, then recompute counts so the
  // header summary agrees with what's in the body.
  const sections = options.activeOnly
    ? layout.sections
        .map((s) => ({
          ...s,
          entries: s.entries.filter((e) => !e.muted && e.fader > 0),
        }))
        .filter((s) => s.entries.length > 0)
    : layout.sections;

  let totalChannels = 0;
  let activeChannels = 0;
  let unknownCount = 0;
  for (const s of sections) {
    totalChannels += s.entries.length;
    for (const e of s.entries) {
      if (!e.muted && e.fader > 0) activeChannels += 1;
    }
    if (s.role === 'unknown') unknownCount = s.entries.length;
  }

  // Document title — used by the browser tab + the printed page header. We
  // fall back to the generic label when the caller suppresses the on-page
  // title (empty string), so the browser tab never says "untitled".
  const docTitle = title || 'Stage Layout';

  const summaryParts = [`${totalChannels} channels`, `${activeChannels} live`];
  if (unknownCount > 0) summaryParts.push(`${unknownCount} unclassified`);
  const summaryText = summaryParts.join(' • ');

  // ---- CSS ----------------------------------------------------------------
  // Single inline <style> block. Tuned for a typical 8.5×11" or A4 page.
  // The two-column grid only kicks in on screen — print collapses it to a
  // single column so a section never straddles two pages.
  const css = `
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      color: #1a1f2b;
      background: #fafbfc;
      margin: 0;
      padding: 24px;
      font-size: 12px;
      line-height: 1.4;
    }
    header.sheet-header {
      border-bottom: 2px solid #1a1f2b;
      padding-bottom: 8px;
      margin-bottom: 16px;
    }
    header.sheet-header h1 {
      margin: 0 0 4px 0;
      font-size: 20px;
      letter-spacing: 0.04em;
    }
    header.sheet-header .summary {
      margin: 0;
      color: #475569;
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .sections {
      display: grid;
      grid-template-columns: 1fr;
      gap: 14px;
    }
    @media (min-width: 700px) {
      .sections { grid-template-columns: 1fr 1fr; }
    }
    section.role {
      border: 1px solid #cbd5e1;
      border-top-width: 4px;
      border-radius: 4px;
      background: #ffffff;
      padding: 8px 10px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    section.role h2 {
      margin: 0 0 6px 0;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.18em;
      color: #1a1f2b;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
    }
    section.role h2 .count {
      font-size: 10px;
      color: #64748b;
      font-weight: normal;
      letter-spacing: 0.1em;
    }
    table.entries {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    table.entries td {
      padding: 3px 4px;
      border-bottom: 1px dotted #e2e8f0;
      vertical-align: top;
    }
    table.entries tr:last-child td { border-bottom: none; }
    td.idx {
      font-family: "SF Mono", Menlo, Consolas, monospace;
      color: #475569;
      width: 26px;
    }
    td.name { font-weight: 600; }
    td.name .unnamed { color: #94a3b8; font-style: italic; font-weight: normal; }
    td.lvl {
      font-family: "SF Mono", Menlo, Consolas, monospace;
      text-align: right;
      width: 64px;
      white-space: nowrap;
    }
    td.lvl.muted { color: #b91c1c; font-weight: 600; }
    td.lvl.live  { color: #166534; }
    td.grp {
      font-family: "SF Mono", Menlo, Consolas, monospace;
      color: #64748b;
      font-size: 10px;
      white-space: nowrap;
    }
    .stripe {
      display: inline-block;
      width: 6px; height: 12px;
      vertical-align: -1px;
      margin-right: 4px;
      border-radius: 1px;
    }
    .empty {
      padding: 24px;
      text-align: center;
      color: #64748b;
      font-style: italic;
    }
    @media print {
      body { padding: 0; background: #ffffff; }
      .sections { grid-template-columns: 1fr; gap: 8px; }
      section.role { box-shadow: none; }
      header.sheet-header { margin-bottom: 8px; }
    }
  `.trim();

  // ---- Body ---------------------------------------------------------------
  const out: string[] = [];
  out.push('<!DOCTYPE html>');
  out.push('<html lang="en">');
  out.push('<head>');
  out.push('<meta charset="utf-8" />');
  out.push(`<title>${htmlEsc(docTitle)}</title>`);
  out.push(`<style>${css}</style>`);
  out.push('</head>');
  out.push('<body>');

  out.push('<header class="sheet-header">');
  if (title) {
    out.push(`<h1>${htmlEsc(title)}</h1>`);
  }
  out.push(`<p class="summary">${htmlEsc(summaryText)}</p>`);
  out.push('</header>');

  if (sections.length === 0) {
    out.push('<div class="empty">No channels to display.</div>');
  } else {
    out.push('<div class="sections">');
    for (const section of sections) {
      out.push(`<section class="role" data-role="${htmlEsc(section.role)}">`);
      out.push(
        `<h2><span>${htmlEsc(section.label)}</span>` +
          `<span class="count">${section.entries.length}</span></h2>`
      );
      out.push('<table class="entries"><tbody>');
      for (const e of section.entries) {
        const isLive = !e.muted && e.fader > 0;
        const idxCell = String(e.index).padStart(2, '0');
        const dca = bitsToIndexList(e.dca, 8);
        const mg = bitsToIndexList(e.muteGroup, 6);
        const stripeColor = printColorHex(e.color);
        const nameCell = e.name
          ? htmlEsc(e.name)
          : '<span class="unnamed">unnamed</span>';
        const lvlClass = e.muted ? 'lvl muted' : isLive ? 'lvl live' : 'lvl';
        const lvlText = e.muted ? 'MUTE' : `${fmtDbCell(e.fader)} dB`;
        const groupBits: string[] = [];
        if (dca) groupBits.push(`DCA ${dca}`);
        if (mg) groupBits.push(`MG ${mg}`);
        const groupCell = groupBits.length > 0 ? htmlEsc(groupBits.join(' · ')) : '';
        out.push(
          '<tr>' +
            `<td class="idx">${idxCell}</td>` +
            `<td class="name"><span class="stripe" style="background:${stripeColor}"></span>${nameCell}</td>` +
            `<td class="${lvlClass}">${htmlEsc(lvlText)}</td>` +
            `<td class="grp">${groupCell}</td>` +
            '</tr>'
        );
      }
      out.push('</tbody></table>');
      out.push('</section>');
    }
    out.push('</div>');
  }

  out.push('</body>');
  out.push('</html>');
  // Trailing newline so concatenated multi-export blobs stay parseable —
  // mirrors the convention used by the text and CSV exporters.
  return out.join('\n') + '\n';
}
