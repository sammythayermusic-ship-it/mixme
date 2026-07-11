// Local pattern-matching parser — runs the agent without any LLM. Handles a
// curated set of structured commands so the feature stays useful when the
// user has no API key (or when they specifically want a deterministic
// offline path). Anything we can't parse confidently returns null, and the
// planner falls through to the LLM (if one is configured).
//
// The phrasebook here intentionally mirrors how an engineer talks at a
// console: "color drums red", "mute all FX returns", "compress the kick at
// 4:1 with a 30 ms attack", "boost the lows on bass", "fire cue 1.5". Add
// patterns as they come up — the shape is small and easy to grow.
//
// Compound prompts are supported: "color drums red and put them on dca 1"
// gets split on "and"/"then"/";" and each clause is parsed independently;
// the matched ops are concatenated into a single plan that lands as one
// undo step.

import type { Scene, ColorCode, CueList, FxType } from '../../types/scene';
import type { AgentOp, AgentStep, AgentPlan } from './types';
import { describeOp } from './describe';
// Canonical dB ⇄ fader-value curve. Shared with the writer (which emits the
// .scn) and the send-matrix view so the value the agent stores for "-10 dB"
// is the same value the console and the UI read back. Previously rules.ts
// carried its own piecewise-linear approximation that disagreed with the
// writer's breakpoint curve (e.g. -10 dB → 0.667 here vs 0.5 there), so every
// absolute-dB command landed at the wrong level. Single source of truth now.
import { dbToFader, faderToDb } from '../writer';

// ===========================================================================
// Vocabulary
// ===========================================================================

/** English color word → console ColorCode. Bright variants only — the dim
 *  "...i" variants are rarely something you'd ask for in plain English. */
const COLOR_WORDS: Record<string, ColorCode> = {
  red: 'RD',
  green: 'GN',
  yellow: 'YE',
  blue: 'BL',
  magenta: 'MG',
  pink: 'MG',
  purple: 'MG',
  cyan: 'CY',
  teal: 'CY',
  white: 'WH',
  off: 'OFF',
  none: 'OFF',
};

/** English number-word → integer. Shows up in phrases like "channels one
 *  through eight" and "fader at minus six dB". */
const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
};

/**
 * Role-name dictionary. Maps a *user-typed phrase* (what an engineer might
 * say in a prompt) to a regex that matches scribble-strip names that "count"
 * as that role. Order matters: more specific phrases ("kick") should appear
 * before broader ones ("drums") so the most precise selection wins.
 *
 * The regex is matched case-insensitively against `channel.config.name`.
 */
const ROLE_PATTERNS: Array<{ word: string; regex: RegExp }> = [
  // ---- Drum kit — specific pieces ------------------------------------------
  { word: 'kick',       regex: /\b(kick|kik|bd|bass\s*drum)\b/i },
  { word: 'kick drum',  regex: /\b(kick|kik|bd|bass\s*drum)\b/i },
  // "snr" appears constantly in scribble strips ("Snr Top", "Snr Bot") so it
  // gets first-class status alongside the more abbreviated "sn" / "sd".
  { word: 'snare',      regex: /\b(snare|snr|sn|sd)\b/i },
  { word: 'snares',     regex: /\b(snare|snr|sn|sd)\b/i },
  { word: 'hat',        regex: /\b(hat|hh|hi.?hat|hihat)\b/i },
  { word: 'hats',       regex: /\b(hat|hh|hi.?hat|hihat)\b/i },
  { word: 'hi-hat',     regex: /\b(hat|hh|hi.?hat|hihat)\b/i },
  { word: 'hihat',      regex: /\b(hat|hh|hi.?hat|hihat)\b/i },
  { word: 'tom',        regex: /\b(tom|t[1-9]|floor.?tom|ft|rack.?tom|rt)\b/i },
  { word: 'toms',       regex: /\b(tom|t[1-9]|floor.?tom|ft|rack.?tom|rt)\b/i },
  { word: 'overhead',   regex: /\b(oh|ohl|ohr|overhead|cymbal)\b/i },
  { word: 'overheads',  regex: /\b(oh|ohl|ohr|overhead|cymbal)\b/i },
  { word: 'cymbals',    regex: /\b(oh|ohl|ohr|overhead|cymbal|ride|crash)\b/i },
  { word: 'ride',       regex: /\bride\b/i },
  { word: 'crash',      regex: /\bcrash\b/i },
  { word: 'percussion', regex: /\b(perc|conga|bongo|tamb|tambourine|shaker|cajon|cowbell|triangle)\b/i },
  { word: 'perc',       regex: /\b(perc|conga|bongo|tamb|tambourine|shaker|cajon|cowbell|triangle)\b/i },

  // ---- Drum kit — group ----------------------------------------------------
  { word: 'drums', regex: /\b(kick|kik|bd|snare|snr|sn|sd|hat|hh|tom|t[1-9]|oh|ohl|ohr|overhead|ride|crash|perc|drum|kit)\b/i },
  { word: 'drum',  regex: /\b(kick|kik|bd|snare|snr|sn|sd|hat|hh|tom|t[1-9]|oh|ohl|ohr|overhead|ride|crash|perc|drum|kit)\b/i },
  { word: 'kit',   regex: /\b(kick|kik|bd|snare|snr|sn|sd|hat|hh|tom|t[1-9]|oh|ohl|ohr|overhead|ride|crash|perc|drum|kit)\b/i },

  // ---- Vocals — specific types ---------------------------------------------
  { word: 'lead vocal',  regex: /\b(lead|lv|lead\s*vox|main\s*vox)\b/i },
  { word: 'lead vocals', regex: /\b(lead|lv|lead\s*vox|main\s*vox)\b/i },
  { word: 'lead vox',    regex: /\b(lead|lv|lead\s*vox|main\s*vox)\b/i },
  { word: 'lead',        regex: /\b(lead|lv|lead\s*vox|main\s*vox)\b/i },
  { word: 'bgv',         regex: /\b(bgv|bg|bgvs?|backing|back\s*vox|backup)\b/i },
  { word: 'bgvs',        regex: /\b(bgv|bg|bgvs?|backing|back\s*vox|backup)\b/i },
  { word: 'backing',     regex: /\b(bgv|bg|bgvs?|backing|back\s*vox|backup)\b/i },
  { word: 'harmony',     regex: /\b(harm|harmony|h[1-9])\b/i },
  { word: 'harmonies',   regex: /\b(harm|harmony|h[1-9])\b/i },
  { word: 'harm',        regex: /\b(harm|harmony|h[1-9])\b/i },
  { word: 'choir',       regex: /\b(choir|chor|ensemble)\b/i },

  // ---- Vocals — group ------------------------------------------------------
  { word: 'vocals', regex: /\b(vox|vocal|vocals|sing|lead|bgv|bg|backing|harm|choir)\b/i },
  { word: 'vocal',  regex: /\b(vox|vocal|vocals|sing|lead|bgv|bg|backing|harm|choir)\b/i },
  { word: 'vox',    regex: /\b(vox|vocal|vocals|sing|lead|bgv|bg|backing|harm|choir)\b/i },
  { word: 'voices', regex: /\b(vox|vocal|vocals|sing|lead|bgv|bg|backing|harm|choir)\b/i },

  // ---- Guitars -------------------------------------------------------------
  { word: 'electric guitar',  regex: /\b(eg|egtr|elec|electric|e\s*gtr)\b/i },
  { word: 'electric guitars', regex: /\b(eg|egtr|elec|electric|e\s*gtr)\b/i },
  { word: 'electric',         regex: /\b(eg|egtr|elec|electric|e\s*gtr)\b/i },
  { word: 'acoustic guitar',  regex: /\b(ag|agtr|acou|acoustic|a\s*gtr|ac)\b/i },
  { word: 'acoustic guitars', regex: /\b(ag|agtr|acou|acoustic|a\s*gtr|ac)\b/i },
  { word: 'acoustic',         regex: /\b(ag|agtr|acou|acoustic|a\s*gtr|ac)\b/i },
  { word: 'guitars',          regex: /\b(gtr|guitar|gtrs|elec|acou|electric|acoustic|eg|ag|ac)\b/i },
  { word: 'guitar',           regex: /\b(gtr|guitar|gtrs|elec|acou|electric|acoustic|eg|ag|ac)\b/i },
  { word: 'gtrs',             regex: /\b(gtr|guitar|gtrs|elec|acou|electric|acoustic|eg|ag|ac)\b/i },

  // ---- Bass ----------------------------------------------------------------
  { word: 'bass', regex: /\b(bass|bs|sub|di\s*bass)\b/i },
  { word: 'sub',  regex: /\b(sub)\b/i },

  // ---- Keys ----------------------------------------------------------------
  { word: 'piano',     regex: /\b(piano|pno|pn|grand)\b/i },
  { word: 'organ',     regex: /\b(organ|b3|hammond)\b/i },
  { word: 'rhodes',    regex: /\b(rhodes|rh|ep|electric\s*piano)\b/i },
  { word: 'wurlitzer', regex: /\b(wurli|wurlitzer)\b/i },
  { word: 'wurli',     regex: /\b(wurli|wurlitzer)\b/i },
  { word: 'synth',     regex: /\b(synth|syn|pad|lead\s*syn)\b/i },
  { word: 'synths',    regex: /\b(synth|syn|pad|lead\s*syn)\b/i },
  { word: 'keys',      regex: /\b(keys?|key|piano|pno|pn|synth|syn|organ|b3|hammond|rhodes|rh|ep|wurli|wurlitzer|pad)\b/i },
  { word: 'keyboards', regex: /\b(keys?|key|piano|pno|pn|synth|syn|organ|b3|hammond|rhodes|rh|ep|wurli|wurlitzer|pad)\b/i },

  // ---- Brass ---------------------------------------------------------------
  { word: 'trumpet',  regex: /\b(trumpet|tpt|tp|tprt)\b/i },
  { word: 'trumpets', regex: /\b(trumpet|tpt|tp|tprt)\b/i },
  { word: 'sax',      regex: /\b(sax|alto|tenor|bari|baritone|soprano|saxophone)\b/i },
  { word: 'saxes',    regex: /\b(sax|alto|tenor|bari|baritone|soprano|saxophone)\b/i },
  { word: 'trombone', regex: /\b(trombone|tbone|tbn|bone)\b/i },
  { word: 'horns',    regex: /\b(horn|sax|trumpet|trombone|brass|tbone|tpt|tbn|french\s*horn|fr\s*horn)\b/i },
  { word: 'horn',     regex: /\b(horn|sax|trumpet|trombone|brass|tbone|tpt|tbn|french\s*horn|fr\s*horn)\b/i },
  { word: 'brass',    regex: /\b(horn|sax|trumpet|trombone|brass|tbone|tpt|tbn|french\s*horn|fr\s*horn)\b/i },

  // ---- Strings -------------------------------------------------------------
  { word: 'violin',  regex: /\b(violin|vln|fiddle)\b/i },
  { word: 'violins', regex: /\b(violin|vln|fiddle)\b/i },
  { word: 'viola',   regex: /\b(viola|vla)\b/i },
  { word: 'cello',   regex: /\b(cello|vc)\b/i },
  { word: 'strings', regex: /\b(string|strings|violin|vln|viola|vla|cello|vc|fiddle)\b/i },
  { word: 'string',  regex: /\b(string|strings|violin|vln|viola|vla|cello|vc|fiddle)\b/i },

  // ---- Mics / DI / wireless -----------------------------------------------
  { word: 'mics',     regex: /\b(mic|sm|km|sennh|shure|condens|d6|421)\b/i },
  { word: 'mic',      regex: /\b(mic|sm|km|sennh|shure|condens|d6|421)\b/i },
  { word: 'wireless', regex: /\b(wl|wireless|wm|hh\s*wl|wlhh)\b/i },
  { word: 'di',       regex: /\b(di|direct)\b/i },
  { word: 'di box',   regex: /\b(di|direct)\b/i },
  { word: 'click',    regex: /\b(click|metronome|cue\s*click)\b/i },
  { word: 'clicks',   regex: /\b(click|metronome|cue\s*click)\b/i },
  { word: 'talk',     regex: /\b(talk|talkback|tb|spoken|speech|mc|sm|host|narrator)\b/i },

  // ---- FX ------------------------------------------------------------------
  { word: 'fx',      regex: /\b(fx|verb|reverb|delay|chorus|effect|effects|hall|plate|room)\b/i },
  { word: 'effects', regex: /\b(fx|verb|reverb|delay|chorus|effect|effects|hall|plate|room)\b/i },
  { word: 'reverb',  regex: /\b(verb|reverb|hall|plate|room|chamber)\b/i },
  { word: 'verb',    regex: /\b(verb|reverb|hall|plate|room|chamber)\b/i },
  { word: 'delay',   regex: /\b(delay|dly|echo)\b/i },
];

// ---------------------------------------------------------------------------
// Number / range parsing
// ---------------------------------------------------------------------------

/**
 * Parse range/list expressions into 1-based indices. Accepts:
 *   "1-8" "1 to 8" "1..8"            → [1..8]
 *   "1,3,5"                          → [1,3,5]
 *   "5"                              → [5]
 *   "one through eight"              → [1..8]
 *   "all" / "every"                  → null (caller decides what "all" means)
 */
function parseRange(text: string, max: number): number[] | null {
  const t = text.trim().toLowerCase();
  if (t === 'all' || t === 'every' || t === '*') return null;

  // Number words: "one through eight" / "two to four"
  const wordRange = t.match(/^([a-z]+)\s+(?:through|thru|to|\.\.|-)\s+([a-z]+)$/);
  if (wordRange) {
    const a = NUMBER_WORDS[wordRange[1]];
    const b = NUMBER_WORDS[wordRange[2]];
    if (typeof a === 'number' && typeof b === 'number' && a <= b) {
      const out: number[] = [];
      for (let i = Math.max(1, a); i <= Math.min(max, b); i++) out.push(i);
      if (out.length) return out;
    }
  }

  // Range "X-Y" / "X to Y" / "X..Y" / "X through Y"
  const range = t.match(/^(\d+)\s*(?:-|to|thru|through|\.\.|\.\.\.)\s*(\d+)$/);
  if (range) {
    let a = Math.max(1, Math.min(max, parseInt(range[1], 10)));
    let b = Math.max(1, Math.min(max, parseInt(range[2], 10)));
    // Tolerate a reversed range ("ch 8-1") by normalizing it to 1-8 rather
    // than falling through to the single-integer path (which would parse
    // "8-1" as just channel 8).
    if (a > b) { const tmp = a; a = b; b = tmp; }
    const out: number[] = [];
    for (let i = a; i <= b; i++) out.push(i);
    return out;
  }
  // Comma-separated list
  if (t.includes(',')) {
    const parts = t.split(/[,\s]+/).filter(Boolean);
    const out: number[] = [];
    for (const p of parts) {
      const n = parseInt(p, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= max) out.push(n);
      else if (NUMBER_WORDS[p] !== undefined) {
        const wn = NUMBER_WORDS[p];
        if (wn >= 1 && wn <= max) out.push(wn);
      }
    }
    if (out.length > 0) return out;
  }
  // Single integer
  const n = parseInt(t, 10);
  if (!Number.isNaN(n) && n >= 1 && n <= max) return [n];
  // Single number word
  if (NUMBER_WORDS[t] !== undefined) {
    const wn = NUMBER_WORDS[t];
    if (wn >= 1 && wn <= max) return [wn];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Compound-prompt clause splitter
// ---------------------------------------------------------------------------

/**
 * Break a compound prompt into independent clauses joined by "and" / "then"
 * / ";". Engineers say things like "color drums red and put them on dca 1" —
 * we want each clause to be parsed independently and have their ops stitched
 * into one plan.
 *
 * Naïve split — we don't attempt to respect quoted strings or other
 * embedded grammar. For the prompts we see in this app, that's plenty.
 */
export function clauseSplit(prompt: string): string[] {
  const parts = prompt
    .split(/\s*(?:;|,\s+(?:then|and)\s+|\bthen\b|\band then\b|\band also\b|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
  // If the splitter produced a single big clause, return the whole prompt as
  // one entry; that way the simple "color ch 1-8 red" case still works.
  return parts.length > 0 ? parts : [prompt.trim()];
}

/**
 * Pull the "subject" (selector phrase) out of a clause so subsequent
 * pronouns can refer back to it. Returns whatever sits between the leading
 * verb and the first preposition / property word, with color/level tokens
 * stripped so "color drums red" yields "drums" rather than "drums red".
 */
function extractSubject(clause: string): string | null {
  // Strip leading verb so the result starts with the noun phrase.
  const verbStripped = clause.replace(
    // Audio-edit verbs come first so the subject for a clause like
    // "pan kick hard left" is reduced to "kick", not "pan kick". The
    // critical case is pronoun bridging: clause 2 of "pan kick left and
    // flip the phase on it" replaces "it" with whatever this function
    // returns from clause 1 — a leaky subject re-injects pan keywords
    // into the polarity matcher's input and shadows it.
    /^(?:set|put|assign|add|make|color|colour|paint|mute|unmute|compress|gate|send|patch|rename|name|trim|fire|go|trigger|recall|load|save|duplicate|engage|bypass|enable|disable|boost|cut|reduce|increase|raise|lower|drop|scoop|turn|pan|center|centre|flip|invert|reverse|toggle|phase|polarity|phantom|hpf|highpass)\b\s*/i,
    ''
  ).trim();
  // Subject ends at the first preposition that introduces a property.
  const cut = verbStripped.match(
    /^(.+?)\s+\b(to|on|in|of|for|with|at|@|->|→|by)\b/i
  );
  let subject = cut ? cut[1] : verbStripped;
  // Drop color words / level magnitude words / pan magnitude words / direction
  // words that snuck into the front. Pan vocabulary is critical for compound
  // prompts that bridge a pan clause and a polarity clause via "it".
  subject = subject
    .replace(/\b(red|green|yellow|blue|magenta|pink|purple|cyan|teal|white|off|none)\b/gi, ' ')
    .replace(/\b(louder|softer|quieter|hotter|up|down|unity|a\s*(?:little|bit|touch|hair)|slightly|way|much)\b/gi, ' ')
    .replace(/\b(hard|full|halfway|all\s+the\s+way|completely|fully|moderate(?:ly)?|partially|dead)\b/gi, ' ')
    .replace(/\b(left|right|cent(?:er|re)(?:ed)?)\b/gi, ' ')
    .replace(/\b[lr]\s*\d+(?:\.\d+)?\b/gi, ' ')
    .replace(/-?\d+(?:\.\d+)?\s*(?:db|hz|ms)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return subject || null;
}

/**
 * Replace pronouns in `clause` with the noun phrase from `lastSubject`. For
 * "color drums red and put them on dca 1", clause 2 gets "them" rewritten
 * to "drums" before it goes through the matchers.
 */
function resolvePronouns(clause: string, lastSubject: string | null): string {
  if (!lastSubject) return clause;
  return clause.replace(
    /\b(them|those|these|it|they|the\s+same|same\s+ones|same\s+channels)\b/gi,
    lastSubject
  );
}

// dB ⇄ fader-value conversion is imported from ../writer (see import note
// above) so the agent, the writer, and the send-matrix view never drift.

// ---------------------------------------------------------------------------
// Element-kind selectors
// ---------------------------------------------------------------------------

interface ChannelSelection {
  kind: 'channel' | 'aux' | 'fxrtn' | 'bus' | 'dca';
  indices: number[];
}

/** Strip articles, qualifiers, and pronouns that don't change the selection
 *  ("the kick", "all the drums", "every channel"). */
function normalizeSelector(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(the|all|all\s+of|every|each|both|those|these|that|this|some|my)\b/gi, ' ')
    .replace(/\b(channel|channels|chs?)\b(?!\s*\d)/gi, '') // drop bare "channel(s)" word; numbered case handled below
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve a phrase like "drum channels", "channels 1-8", "all vocals", "FX
 * returns 1-4", "bus 5", "all buses" into a concrete list of
 * (kind, indices). Returns null if we can't pin down what the user means.
 *
 * Pure function over a snapshot of the current scene — uses scribble-strip
 * names to match role words like "drums" or "vocals".
 */
function selectElements(phrase: string, scene: Scene): ChannelSelection[] | null {
  const raw = phrase.toLowerCase().trim();

  // ---- explicit "ch N-M" / "channel N" -------------------------------------
  const chMatch = raw.match(/(?:^|\b)(?:ch(?:annel)?s?)\s+(.+?)(?:\s*$)/);
  if (chMatch) {
    const idx = parseRange(chMatch[1], 32);
    if (idx) return [{ kind: 'channel', indices: idx }];
    if (/all|every/.test(chMatch[1])) {
      return [{ kind: 'channel', indices: Array.from({ length: 32 }, (_, i) => i + 1) }];
    }
  }

  // ---- "bus N", "buses 1-4", "all buses" -----------------------------------
  const busMatch = raw.match(/(?:^|\b)bus(?:es)?\s+(.+?)$/);
  if (busMatch) {
    const idx = parseRange(busMatch[1], 16);
    if (idx) return [{ kind: 'bus', indices: idx }];
    if (/all|every/.test(busMatch[1])) {
      return [{ kind: 'bus', indices: Array.from({ length: 16 }, (_, i) => i + 1) }];
    }
  }
  if (/^all\s+buses$/.test(raw) || /^buses$/.test(raw)) {
    return [{ kind: 'bus', indices: Array.from({ length: 16 }, (_, i) => i + 1) }];
  }

  // ---- "all FX returns" / "fx returns 1-4" ---------------------------------
  if (/\b(fx\s*(returns?|rtns?))\b/.test(raw)) {
    const after = raw.replace(/.*?(fx\s*(?:returns?|rtns?))/, '').trim();
    const idx = after ? parseRange(after, 8) : null;
    return [{
      kind: 'fxrtn',
      indices: idx ?? Array.from({ length: 8 }, (_, i) => i + 1),
    }];
  }

  // ---- "all aux ins" / "aux 1-4" -------------------------------------------
  if (/\baux(?:es|\s*ins)?\b/.test(raw) && !/auxiliary/.test(raw)) {
    const after = raw.replace(/.*?\baux(?:es|\s*ins)?\b/, '').trim();
    const idx = after ? parseRange(after, 8) : null;
    return [{
      kind: 'aux',
      indices: idx ?? Array.from({ length: 8 }, (_, i) => i + 1),
    }];
  }

  // ---- "DCA N" / "all DCAs" ------------------------------------------------
  const dcaMatch = raw.match(/\bdcas?\s+(.+?)$/);
  if (dcaMatch) {
    const idx = parseRange(dcaMatch[1], 8);
    if (idx) return [{ kind: 'dca', indices: idx }];
  }
  if (/^all\s+dcas$/.test(raw)) {
    return [{ kind: 'dca', indices: Array.from({ length: 8 }, (_, i) => i + 1) }];
  }

  // ---- role words: walk the dictionary against the (article-stripped)
  //                  selector phrase. Roles target channels by default —
  //                  "the lead vocal" / "all guitars" / "drums".
  const stripped = normalizeSelector(raw);
  const matchedIndices = new Set<number>();
  // Also track the longest matching role phrase length so multi-word phrases
  // ("kick drum") aren't shadowed by their constituents ("kick").
  let longestMatch = 0;
  for (const role of ROLE_PATTERNS) {
    if (new RegExp(`\\b${role.word.replace(/\s+/g, '\\s+')}\\b`).test(stripped)) {
      const len = role.word.length;
      if (len < longestMatch) continue; // a longer phrase already won
      // First match at this length (or longer) starts a fresh union.
      if (len > longestMatch) {
        matchedIndices.clear();
        longestMatch = len;
      }
      scene.channels.forEach((ch, i) => {
        if (role.regex.test(ch.config.name)) matchedIndices.add(i + 1);
      });
    }
  }
  if (matchedIndices.size > 0) {
    return [{
      kind: 'channel',
      indices: Array.from(matchedIndices).sort((a, b) => a - b),
    }];
  }

  return null;
}

// ===========================================================================
// Pattern matchers — each returns AgentOps or null
// ===========================================================================

type Matcher = (prompt: string, scene: Scene) => AgentOp[] | null;

// ---------------------------------------------------------------------------
// Color / mute / mute group / DCA / rename / patch
// ---------------------------------------------------------------------------

/** "color the drums red" / "make all vocals blue" / "color ch 1-8 yellow" */
const colorMatcher: Matcher = (prompt, scene) => {
  const colorWordMatch = prompt.match(
    /\b(red|green|yellow|blue|magenta|pink|purple|cyan|teal|white|off|none)\b/i
  );
  if (!colorWordMatch) return null;
  const color = COLOR_WORDS[colorWordMatch[1].toLowerCase()];
  if (!color) return null;

  const target = prompt
    .replace(/\b(color|colour|make|set|paint)\b/gi, '')
    .replace(new RegExp(`\\b${colorWordMatch[1]}\\b`, 'i'), '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;

  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') ops.push({ op: 'channel.setColor', idx, value: color });
      if (sel.kind === 'aux')     ops.push({ op: 'aux.setColor',     idx, value: color });
      if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setColor',   idx, value: color });
      if (sel.kind === 'bus')     ops.push({ op: 'bus.setColor',     idx, value: color });
    }
  }
  return ops.length ? ops : null;
};

/** "mute all FX returns" / "unmute drums" / "mute ch 1-4" */
const muteMatcher: Matcher = (prompt, scene) => {
  const m = prompt.match(/^\s*(mute|unmute)\b\s+(.+?)\s*$/i);
  if (!m) return null;
  const value = m[1].toLowerCase() === 'mute';
  const selections = selectElements(m[2], scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') ops.push({ op: 'channel.setMute', idx, value });
      if (sel.kind === 'aux')     ops.push({ op: 'aux.setMute',     idx, value });
      if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setMute',   idx, value });
      if (sel.kind === 'bus')     ops.push({ op: 'bus.setMute',     idx, value });
      if (sel.kind === 'dca')     ops.push({ op: 'dca.setMute',     idx, value });
    }
  }
  return ops.length ? ops : null;
};

/** "put all vocals on mute group 3" / "assign drums to mute group 1" */
const muteGroupMatcher: Matcher = (prompt, scene) => {
  const m = prompt.match(
    /(?:put|assign|add|set)\s+(.+?)\s+(?:to|on|in)\s+mute\s*group\s*(\d+)/i
  );
  if (!m) return null;
  const group = parseInt(m[2], 10);
  if (group < 1 || group > 6) return null;
  const selections = selectElements(m[1], scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') ops.push({ op: 'channel.setMuteGroup', idx, group, value: true });
      if (sel.kind === 'aux')     ops.push({ op: 'aux.setMuteGroup',     idx, group, value: true });
      if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setMuteGroup',   idx, group, value: true });
      if (sel.kind === 'bus')     ops.push({ op: 'bus.setMuteGroup',     idx, group, value: true });
    }
  }
  return ops.length ? ops : null;
};

/** "put all drums on DCA 1" / "assign vocals to DCA 4" */
const dcaMatcher: Matcher = (prompt, scene) => {
  const m = prompt.match(/(?:put|assign|add|set)\s+(.+?)\s+(?:to|on|in)\s+dca\s*(\d+)/i);
  if (!m) return null;
  const dca = parseInt(m[2], 10);
  if (dca < 1 || dca > 8) return null;
  const selections = selectElements(m[1], scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') ops.push({ op: 'channel.setDca', idx, dca, value: true });
      if (sel.kind === 'aux')     ops.push({ op: 'aux.setDca',     idx, dca, value: true });
      if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setDca',   idx, dca, value: true });
      if (sel.kind === 'bus')     ops.push({ op: 'bus.setDca',     idx, dca, value: true });
    }
  }
  return ops.length ? ops : null;
};

/** Explicit literal name list, one token per channel (no auto-color):
 *  "rename ch 1-4 to Kick Snare HH OH". The "name …" verb forms are
 *  claimed earlier by the role matchers; this owns the "rename … to <list>"
 *  shape. (The role matchers anchor their verbs with \b so they no longer
 *  fire on the "name" embedded inside "rename".) */
const renameMatcher: Matcher = (prompt) => {
  const m = prompt.match(
    /(?:rename|name)\s+(?:channels?|chs?)\s+([\d\s,\-toA]+?)\s+(?:to|as|->)\s+(.+)$/i
  );
  if (!m) return null;
  const indices = parseRange(m[1], 32);
  if (!indices) return null;
  const names = m[2].split(/\s*,\s*|\s+/).filter(Boolean);
  if (names.length === 0) return null;

  const ops: AgentOp[] = [];
  indices.forEach((idx, i) => {
    const name = names[i] ?? names[names.length - 1];
    ops.push({ op: 'channel.setName', idx, value: name });
  });
  return ops;
};

/** "patch local 1-8 to ch 1-8" / "patch ch 1 from local 5" */
const patchMatcher: Matcher = (prompt) => {
  const m = prompt.match(
    /patch\s+(?:local\s+)?(\d+(?:\s*(?:-|to|\.\.)\s*\d+)?)\s+to\s+(?:ch(?:annel)?s?\s+)?(\d+(?:\s*(?:-|to|\.\.)\s*\d+)?)/i
  );
  if (!m) return null;
  const sources = parseRange(m[1], 32);
  const dests = parseRange(m[2], 32);
  if (!sources || !dests) return null;

  const ops: AgentOp[] = [];
  dests.forEach((destIdx, i) => {
    const src = sources[i] ?? sources[sources.length - 1];
    ops.push({ op: 'channel.setSource', idx: destIdx, value: src });
  });
  return ops;
};

// ---------------------------------------------------------------------------
// HPF / phantom / preamp
// ---------------------------------------------------------------------------

/** "set HPF on for ch 1-4" / "engage HPF on drums at 80 hz" */
const hpfMatcher: Matcher = (prompt, scene) => {
  if (!/\bhpf|high\s*pass\b/i.test(prompt)) return null;
  const off = /\b(off|disengage|bypass|disable|deactivate)\b/i.test(prompt);
  const freqMatch = prompt.match(/(?:at|@)\s*(\d+)\s*hz/i);
  const freq = freqMatch ? parseInt(freqMatch[1], 10) : undefined;

  const target = prompt
    .replace(/\b(set|engage|bypass|enable|disable|activate|deactivate)\b/gi, '')
    .replace(/\b(hpf|high\s*pass|filter)\b/gi, '')
    .replace(/\b(on|off|to|all|every|for|at|@)\b/gi, ' ')
    .replace(/\d+\s*hz/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue;
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setHpf', idx, on: !off, ...(freq ? { freq } : {}) });
    }
  }
  return ops.length ? ops : null;
};

/** "+48 on ch 1-4" / "phantom on the kick" / "phantom off vocals" */
const phantomMatcher: Matcher = (prompt, scene) => {
  if (!/\b(phantom|\+\s*48|48\s*v|p48)\b/i.test(prompt)) return null;
  const off = /\b(off|disable|disengage|kill)\b/i.test(prompt);
  const target = prompt
    .replace(/\b(phantom|\+\s*48|48\s*v|p48)\b/gi, '')
    .replace(/\b(set|engage|enable|disable|disengage|kill|on|off|for|to)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue;
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setPhantom', idx, value: !off });
    }
  }
  return ops.length ? ops : null;
};

/** "set preamp trim on the kick to +6 dB" / "trim ch 1 -3" */
const trimMatcher: Matcher = (prompt, scene) => {
  if (!/\b(trim|preamp\s*trim)\b/i.test(prompt)) return null;
  const dbMatch = prompt.match(/(-?\d+(?:\.\d+)?)\s*db?/i);
  if (!dbMatch) return null;
  const value = Math.max(-18, Math.min(18, parseFloat(dbMatch[1])));

  const target = prompt
    .replace(/\b(trim|preamp\s*trim|set|to|the|all|every|by)\b/gi, ' ')
    .replace(/-?\d+(?:\.\d+)?\s*db?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue;
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setPreampTrim', idx, value });
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Pan — "pan kick hard left", "pan ch 5 to 50 right", "center the bass",
//       "pan vocals dead center"
// ---------------------------------------------------------------------------

/**
 * Map a positional phrase ("hard left", "center", "75 right") to a pan value
 * in the M32R range (-100..+100). Returns null if the phrase has no pan
 * keyword we recognize, so the matcher can fall through.
 *
 * We honor a few flavors:
 *   - cardinal magnitudes: "hard left" / "full right" / "all the way left"
 *   - mild magnitudes: "a little left", "slightly right"
 *   - centering: "center", "centered", "dead center", "to center"
 *   - explicit numeric: "50 left", "L25", "to 75 right", "to -40", "+30"
 *
 * The numeric path also accepts "L25" / "R60" shorthand engineers actually
 * type, plus signed magnitudes ("to -50" treated as L50).
 */
/**
 * Both the pan value and the substring of the prompt that produced it.
 * The caller uses `consumed` to strip exactly the right portion of the
 * prompt for selector extraction — this is more surgical than a regex
 * that might eat unrelated tokens (e.g. a channel number directly
 * before "left").
 */
interface PanParse {
  value: number;
  /** Substring of `text` that should be removed before selector parsing. */
  consumed: string;
}

function parsePanValue(text: string): PanParse | null {
  const t = text.toLowerCase();

  // Centering wins over everything else.
  const centerMatch = t.match(/\b((?:dead\s+)?cent(?:er|re)(?:ed)?)\b/);
  if (centerMatch) return { value: 0, consumed: centerMatch[0] };

  // Shorthand: "L25" / "R60" / "L 25" / "R 60". Accept up to 100; >100 clamps.
  const shorthand = t.match(/\b([lr])\s*(\d+(?:\.\d+)?)\b/);
  if (shorthand) {
    const sign = shorthand[1] === 'l' ? -1 : 1;
    const n = Math.min(100, parseFloat(shorthand[2]));
    return { value: sign * n, consumed: shorthand[0] };
  }

  // Explicit "<num> left" / "<num> right" / "<num>% left".
  // The lookbehind protects element selectors: in "pan aux 2 right", "2" is
  // the aux number, not a pan magnitude — without this guard the regex would
  // eat both, the strip would drop the selector index, and the matcher would
  // pan the wrong elements (e.g. all aux ins) or fail to resolve any. It must
  // cover every selector keyword that can be followed by a number, not just
  // "ch". Modern Node supports variable-length lookbehind so we can match the
  // prefix word and the whitespace in one atom.
  const numDir = t.match(/(?<!\b(?:ch|channel|chs|aux|auxes|auxin|auxins|bus|buses|busses|dca|dcas|fx|fxrtn|fxrtns|matrix|matrices|mtx|main)\s+)\b(-?\d+(?:\.\d+)?)\s*%?\s*(left|right)\b/);
  if (numDir) {
    const sign = numDir[2] === 'left' ? -1 : 1;
    const n = Math.min(100, Math.abs(parseFloat(numDir[1])));
    return { value: sign * n, consumed: numDir[0] };
  }

  // Signed numeric ("to -40", "to +30"). Negative = left, positive = right —
  // mirrors the raw scene model representation. The explicit "+" must be
  // accepted (parseFloat handles it) or "pan ch 5 to +30" would fall through
  // and return null.
  const signed = t.match(/\b(?:to|@|at)\s*([+-]?\d+(?:\.\d+)?)\b/);
  if (signed) {
    const n = parseFloat(signed[1]);
    return { value: Math.max(-100, Math.min(100, n)), consumed: signed[0] };
  }

  // Cardinal magnitudes — order matters: longer phrases first so they
  // win against the bare direction word in the same prompt.
  const left = /\bleft\b/.test(t);
  const right = /\bright\b/.test(t);
  if (!left && !right) return null;
  const sign = left ? -1 : 1;
  const dirWord = left ? 'left' : 'right';

  // Try each magnitude qualifier in order; capture the qualifier+direction
  // as the consumed span when one fires, otherwise just the bare direction.
  const qualifiers: Array<{ regex: RegExp; mag: number }> = [
    { regex: new RegExp(`\\b(hard|full|all\\s+the\\s+way|completely|fully)\\s+${dirWord}\\b`, 'i'), mag: 100 },
    { regex: new RegExp(`\\b(a\\s+(?:little|bit|touch|hair)|slightly|mildly)\\s+${dirWord}\\b`, 'i'), mag: 25 },
    { regex: new RegExp(`\\b(halfway|half|moderate(?:ly)?|partially|some)\\s+${dirWord}\\b`, 'i'), mag: 50 },
  ];
  for (const q of qualifiers) {
    const m = t.match(q.regex);
    if (m) return { value: sign * q.mag, consumed: m[0] };
  }
  // Bare "left"/"right" → conventional 75 (matches how engineers describe
  // "panned left/right" without a qualifier — clearly off-center, not extreme).
  return { value: sign * 75, consumed: dirWord };
}

/**
 * "pan the kick hard left" / "pan ch 5 25 right" / "center the bass" /
 * "pan vocals to L25" / "pan drums halfway right".
 *
 * Selectors include channels, aux ins, and buses — pan is meaningful for
 * all three. We don't support FX returns or DCAs (DCAs don't pan; FX returns
 * conceptually do but the M32R FX block is fixed L/R so it's rarely useful).
 */
const panMatcher: Matcher = (prompt, scene) => {
  if (!/\bpan\b|\bcent(?:er|re)\b/i.test(prompt)) return null;

  const parsed = parsePanValue(prompt);
  if (parsed === null) return null;
  const { value, consumed } = parsed;

  // Selector: strip the verb + the EXACT pan-magnitude substring parsePanValue
  // consumed (so a channel number like "ch 8" survives even when the next
  // word is "left"), then knock out any leftover pan-keyword vocabulary.
  // This avoids the classic trap where "ch 8 left" loses its "8" to a greedy
  // numeric strip.
  let target = prompt;
  if (consumed) {
    // Replace the first occurrence of the consumed span (case-insensitive).
    const idx = target.toLowerCase().indexOf(consumed.toLowerCase());
    if (idx >= 0) {
      target = target.slice(0, idx) + ' ' + target.slice(idx + consumed.length);
    }
  }
  target = target
    .replace(/\bpan(?:ned|ning)?\b/gi, ' ')
    // Defensive scrub — anything left over from the magnitude vocabulary that
    // didn't end up inside `consumed` (rare, but possible if the prompt
    // contains the qualifier twice).
    .replace(/\b(hard|full|all\s+the\s+way|completely|fully|halfway|moderate(?:ly)?|partially)\b/gi, ' ')
    .replace(/\b(cent(?:er|re)(?:ed)?)\b/gi, ' ')
    .replace(/\b(left|right)\b/gi, ' ')
    .replace(/\b(to|@|at|towards?|in)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      // DCAs and FX returns intentionally skipped — see comment above.
      if (sel.kind === 'channel') ops.push({ op: 'channel.setPan', idx, value });
      else if (sel.kind === 'aux') ops.push({ op: 'aux.setPan',     idx, value });
      else if (sel.kind === 'bus') ops.push({ op: 'bus.setPan',     idx, value });
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Polarity / phase invert — "flip the phase on the kick", "polarity invert
// snare bottom", "phase normal on ch 4", "Ø ch 5"
// ---------------------------------------------------------------------------

/**
 * Engineers say "phase" all day even though the button is a polarity flip.
 * We accept either word, plus the Ø symbol and the abbreviation "pol".
 *
 * Default verb means *invert*: "phase the kick" / "Ø ch 5" → invert.
 * "phase normal" / "phase off" / "phase out" / "uninvert" → normal.
 */
const polarityMatcher: Matcher = (prompt, scene) => {
  // Trigger words. "phase" and "polarity" cover the common spellings; "pol
  // invert" / "ø" covers the keyboard-friendly shorthands.
  if (!/\b(phase|polarity|pol\b|invert(?:ed)?)\b|ø/i.test(prompt)) return null;

  // "phase normal" / "polarity off" / "uninvert" → set value=false.
  const explicitOff = /\b(?:phase|polarity|pol)\s+(?:normal|off|out|reset|standard)\b/i
    .test(prompt) || /\buninverte?d?\b/i.test(prompt);

  // If only the verb "invert" is present (no phase/polarity context), require
  // it to clearly target a channel — otherwise we'd shadow utterances like
  // "invert the order" that have nothing to do with audio.
  const hasContext =
    /\b(phase|polarity|pol\b)\b/i.test(prompt) || /ø/i.test(prompt);
  if (!hasContext && !/\binvert(?:ed)?\b/i.test(prompt)) return null;

  // Strip phase/polarity vocabulary + verbs to leave just the selector.
  const target = prompt
    .replace(/\b(flip|reverse|toggle|engage|enable|set|invert(?:ed)?|uninverte?d?)\b/gi, ' ')
    .replace(/\b(phase|polarity|pol)\b/gi, ' ')
    .replace(/ø/gi, ' ')
    .replace(/\b(normal|off|out|reset|standard|on)\b/gi, ' ')
    .replace(/\b(the|all|every|to|of|on|for)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue; // polarity lives on the head amp,
                                          // which only the channel strip exposes
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setPolarity', idx, value: !explicitOff });
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Fader (absolute + relative + magnitude phrases)
// ---------------------------------------------------------------------------

/**
 * Magnitude phrases that translate to a delta-dB. Negative deltas go down.
 * Order matters — tier-1 ("way louder", ±10 dB) and tier-3 ("a little
 * louder", ±1.5 dB) must come before the generic tier-2 ("louder", ±3 dB)
 * so the more-specific phrase wins. The regex engine returns the first
 * match against the prompt; by walking this list in order, the right
 * delta is the one we keep.
 */
const MAGNITUDE_PHRASES: Array<{ regex: RegExp; deltaDb: number }> = [
  // Tier 1 — big change (±10 dB)
  { regex: /\b(way|much|a\s+lot|lots)\b.*\b(louder|up|hotter)\b/i,        deltaDb:  10 },
  { regex: /\b(way|much|a\s+lot|lots)\b.*\b(softer|down|quieter|lower)\b/i, deltaDb: -10 },
  // Tier 3 — small change (±1.5 dB), either order of phrasing
  { regex: /\b(a\s+(?:little|bit|touch|hair)|slightly)\b.*\b(louder|up|hotter)\b/i, deltaDb:  1.5 },
  { regex: /\b(louder|up|hotter)\b.*\b(a\s+(?:little|bit|touch|hair)|slightly)\b/i, deltaDb:  1.5 },
  { regex: /\b(a\s+(?:little|bit|touch|hair)|slightly)\b.*\b(softer|down|quieter|lower)\b/i, deltaDb: -1.5 },
  { regex: /\b(softer|down|quieter|lower)\b.*\b(a\s+(?:little|bit|touch|hair)|slightly)\b/i, deltaDb: -1.5 },
  // Tier 2 — generic (±3 dB) — must come last so the qualifiers above win
  { regex: /\b(louder|hotter)\b/i,       deltaDb:  3 },
  { regex: /\b(softer|quieter|lower)\b/i, deltaDb: -3 },
];

/** "set ch 1 fader to 0 db" / "drums to -10 db" / "ch 1 fader unity" /
 *  "kick way down" / "vocals a little louder" / "lead -3" */
const faderMatcher: Matcher = (prompt, scene) => {
  // Recognize:
  //   absolute dB target ("set ... to -10 dB")
  //   "unity" (= 0 dB)
  //   "off" / "all the way down" (= -inf)
  //   relative magnitude phrases ("a little louder")
  const dbMatch = prompt.match(/(-?\d+(?:\.\d+)?)\s*db\b/i);
  const unity = /\bunity\b/i.test(prompt);
  const allOff = /\b(all\s+the\s+way\s+down|fader\s+(?:to\s+)?off|to\s+(?:negative\s+)?infinity)\b/i.test(prompt);

  // Magnitude phrase?
  let magnitude: number | null = null;
  for (const { regex, deltaDb } of MAGNITUDE_PHRASES) {
    if (regex.test(prompt)) {
      magnitude = deltaDb;
      break;
    }
  }

  if (!dbMatch && !unity && !allOff && magnitude === null) return null;

  // Selector phrase = prompt minus the level-related tokens. Be generous —
  // we want "kick a little louder" → "kick".
  const target = prompt
    .replace(/\b(set|to|fader|level|@|at|unity|off|all\s+the\s+way\s+down|infinity|negative\s+infinity)\b/gi, ' ')
    .replace(/\b(louder|softer|quieter|lower|up|down|hotter|way|much|a\s+(?:little|bit|touch|hair)|slightly|lot)\b/gi, ' ')
    .replace(/-?\d+(?:\.\d+)?\s*db?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  // Absolute target wins over magnitude.
  const absoluteDb = allOff ? -Infinity : (unity ? 0 : (dbMatch ? parseFloat(dbMatch[1]) : null));

  function valueFor(currentValue: number): number {
    if (absoluteDb !== null) {
      return absoluteDb === -Infinity ? 0 : dbToFader(absoluteDb);
    }
    // Relative
    return dbToFader(faderToDb(currentValue) + (magnitude ?? 0));
  }

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      // Need the current fader value when applying a relative delta.
      let cur = 0.75;
      if (sel.kind === 'channel') cur = scene.channels[idx - 1]?.mix.fader ?? 0.75;
      else if (sel.kind === 'aux') cur = scene.auxIns[idx - 1]?.mix.fader ?? 0.75;
      else if (sel.kind === 'fxrtn') cur = scene.fxReturns[idx - 1]?.mix.fader ?? 0.75;
      else if (sel.kind === 'bus') cur = scene.buses[idx - 1]?.mix.fader ?? 0.75;
      else if (sel.kind === 'dca') cur = scene.dcas[idx - 1]?.fader ?? 0.75;
      const value = valueFor(cur);

      if (sel.kind === 'channel') ops.push({ op: 'channel.setFader', idx, value });
      if (sel.kind === 'aux')     ops.push({ op: 'aux.setFader',     idx, value });
      if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setFader',   idx, value });
      if (sel.kind === 'bus')     ops.push({ op: 'bus.setFader',     idx, value });
      if (sel.kind === 'dca')     ops.push({ op: 'dca.setFader',     idx, value });
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Sends — "send X to bus N at Y dB" / "send X to fx 1"
// ---------------------------------------------------------------------------

const sendMatcher: Matcher = (prompt, scene) => {
  // "send X to bus N (at Y dB)"
  // "send X to fx N (at Y dB)" — fx 1..4 maps to buses depending on console
  //   convention; we map "fx N" to bus (16 - 4 + N) = buses 13..16, the
  //   convention many engineers use to dedicate the last buses to FX sends.
  const m = prompt.match(
    /send\s+(.+?)\s+to\s+(bus|fx|effect)\s*(\d+)(?:\s+(?:at|@)\s*(-?\d+(?:\.\d+)?)\s*db)?/i
  );
  if (!m) return null;
  const targetKind = m[2].toLowerCase();
  const n = parseInt(m[3], 10);
  const dbStr = m[4];
  const db = dbStr ? parseFloat(dbStr) : null;
  const level = db !== null ? dbToFader(db) : 0.75; // default to unity if not specified

  let busIdx: number;
  if (targetKind === 'bus') {
    if (n < 1 || n > 16) return null;
    busIdx = n;
  } else {
    // fx N → bus 13..16 by convention (many shows route FX to last 4 buses)
    if (n < 1 || n > 4) return null;
    busIdx = 12 + n;
  }
  const selections = selectElements(m[1], scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') {
        ops.push({ op: 'channel.setSendOn', idx, bus: busIdx, value: true });
        ops.push({ op: 'channel.setSendLevel', idx, bus: busIdx, value: level });
      } else if (sel.kind === 'aux') {
        ops.push({ op: 'aux.setSendOn', idx, bus: busIdx, value: true });
        ops.push({ op: 'aux.setSendLevel', idx, bus: busIdx, value: level });
      } else if (sel.kind === 'fxrtn') {
        ops.push({ op: 'fxrtn.setSendOn', idx, bus: busIdx, value: true });
        ops.push({ op: 'fxrtn.setSendLevel', idx, bus: busIdx, value: level });
      }
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Compress / gate
// ---------------------------------------------------------------------------

/** "compress the kick at 4:1" / "compress drums" / "compress lead vocal at 3:1 with a -20 thr 30 ms attack" */
const compressMatcher: Matcher = (prompt, scene) => {
  if (!/\b(compress|comp(?:ress)?)\b/i.test(prompt)) return null;

  const ratioMatch = prompt.match(/\b(\d+(?:\.\d+)?)\s*[:\/]\s*1\b/);
  const thrMatch = prompt.match(/\b(?:thr(?:eshold)?|at|@)\s*(-?\d+(?:\.\d+)?)\s*db\b/i)
    ?? prompt.match(/\b(-?\d+(?:\.\d+)?)\s*db\b/i)
    // db-optional fallbacks (v2). Only consulted when no explicit "<n> dB"
    // threshold was given. Each guards against swallowing a ratio ("4:1") or a
    // time ("200 ms"): thresholds are negative dB and ratios are positive, so
    // requiring a leading "-" after a bare "at" keeps them apart cleanly.
    ?? prompt.match(/\bthr(?:eshold)?\s*(-?\d+(?:\.\d+)?)\b(?!\s*(?:[:/]|ms))/i)
    ?? prompt.match(/(?:^|[^\w.])(-?\d+(?:\.\d+)?)\s*thr(?:eshold)?\b/i)
    ?? prompt.match(/\b(?:at|@)\s*(-\d+(?:\.\d+)?)\b(?!\s*(?:[:/]|ms))/i);
  const attackMatch = prompt.match(/\b(\d+(?:\.\d+)?)\s*ms\s+attack\b/i)
    ?? prompt.match(/\battack\s+(\d+(?:\.\d+)?)\s*ms\b/i);
  const releaseMatch = prompt.match(/\b(\d+(?:\.\d+)?)\s*ms\s+release\b/i)
    ?? prompt.match(/\brelease\s+(\d+(?:\.\d+)?)\s*ms\b/i);

  // Snap ratio to one of the discrete values the M32R supports.
  const validRatios = ['1.1','1.3','1.5','2.0','2.5','3.0','4.0','5.0','7.0','10','20','100'] as const;
  type Ratio = typeof validRatios[number];
  let ratio: Ratio | undefined;
  if (ratioMatch) {
    const r = parseFloat(ratioMatch[1]);
    // Explicit Ratio annotation — `let best = validRatios[0]` would narrow
    // to "1.1" alone and refuse the wider union assignment in the loop.
    let best: Ratio = validRatios[0];
    let bestDist = Math.abs(parseFloat(best) - r);
    for (const v of validRatios) {
      const d = Math.abs(parseFloat(v) - r);
      if (d < bestDist) { bestDist = d; best = v; }
    }
    ratio = best;
  }

  // Selector = prompt minus comp tokens, ratio, attack/release, threshold.
  const target = prompt
    .replace(/\b(compress|comp(?:ress)?)\b/gi, '')
    .replace(/\b(?:thr(?:eshold)?|attack|release|at|@|with|by)\b/gi, ' ')
    .replace(/\d+(?:\.\d+)?\s*[:\/]\s*1/g, '')
    .replace(/-?\d+(?:\.\d+)?\s*(?:db|ms)\b/gi, '')
    // Strip bare negative numbers left over from a unit-less threshold
    // ("... -20 thr" / "... at -45"). A channel index is never negative, so
    // this can't eat a selector like "ch 1-4" (the "-4" there is preceded by
    // a digit, not a boundary).
    .replace(/(?:^|\s)-\d+(?:\.\d+)?(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue;
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setDynOn', idx, value: true });
      const dynArgs: Parameters<typeof asDynOp>[1] = { mode: 'COMP' };
      if (ratio) dynArgs.ratio = ratio;
      if (thrMatch) dynArgs.thr = parseFloat(thrMatch[1]);
      if (attackMatch) dynArgs.attack = parseFloat(attackMatch[1]);
      if (releaseMatch) dynArgs.release = parseFloat(releaseMatch[1]);
      ops.push(asDynOp(idx, dynArgs));
    }
  }
  return ops.length ? ops : null;
};

/** Sugar — TS keeps yelling about object literal narrowing without this. */
function asDynOp(idx: number, p: {
  mode?: 'COMP' | 'EXP'; thr?: number; ratio?: '1.1'|'1.3'|'1.5'|'2.0'|'2.5'|'3.0'|'4.0'|'5.0'|'7.0'|'10'|'20'|'100';
  attack?: number; release?: number; mgain?: number; knee?: number;
}): AgentOp {
  return { op: 'channel.setDyn', idx, ...p };
}

/** "gate the kick at -45" / "gate drums" / "gate ch 1-4 at -50 with 200 ms hold" */
const gateMatcher: Matcher = (prompt, scene) => {
  if (!/\bgate\b/i.test(prompt)) return null;

  const thrMatch = prompt.match(/\b(?:thr(?:eshold)?|at|@)\s*(-?\d+(?:\.\d+)?)\s*db\b/i)
    ?? prompt.match(/\b(-?\d+(?:\.\d+)?)\s*db\b/i)
    // db-optional fallbacks (v2) — mirror the compressor. Only used when no
    // explicit "<n> dB" threshold was given; each avoids eating a time
    // ("200 ms") or the range value, and a bare "at" must be negative.
    ?? prompt.match(/\bthr(?:eshold)?\s*(-?\d+(?:\.\d+)?)\b(?!\s*(?:[:/]|ms))/i)
    ?? prompt.match(/(?:^|[^\w.])(-?\d+(?:\.\d+)?)\s*thr(?:eshold)?\b/i)
    ?? prompt.match(/\b(?:at|@)\s*(-\d+(?:\.\d+)?)\b(?!\s*(?:[:/]|ms))/i);
  const rangeMatch = prompt.match(/\brange\s+(\d+(?:\.\d+)?)\s*db\b/i);
  const attackMatch = prompt.match(/\battack\s+(\d+(?:\.\d+)?)\s*ms\b/i)
    ?? prompt.match(/\b(\d+(?:\.\d+)?)\s*ms\s+attack\b/i);
  const holdMatch = prompt.match(/\bhold\s+(\d+(?:\.\d+)?)\s*ms\b/i)
    ?? prompt.match(/\b(\d+(?:\.\d+)?)\s*ms\s+hold\b/i);
  const releaseMatch = prompt.match(/\brelease\s+(\d+(?:\.\d+)?)\s*ms\b/i)
    ?? prompt.match(/\b(\d+(?:\.\d+)?)\s*ms\s+release\b/i);

  const target = prompt
    .replace(/\bgate\b/gi, '')
    .replace(/\b(?:thr(?:eshold)?|attack|hold|release|range|at|@|with|by)\b/gi, ' ')
    .replace(/-?\d+(?:\.\d+)?\s*(?:db|ms)\b/gi, '')
    // Strip bare negative thresholds ("gate the kick at -45"). Positive range
    // values and channel indices are left intact.
    .replace(/(?:^|\s)-\d+(?:\.\d+)?(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    if (sel.kind !== 'channel') continue;
    for (const idx of sel.indices) {
      ops.push({ op: 'channel.setGateOn', idx, value: true });
      const gateArgs: { mode?: 'EXP2'|'EXP3'|'EXP4'|'GATE'|'DUCK'; thr?: number; range?: number; attack?: number; hold?: number; release?: number } = { mode: 'GATE' };
      if (thrMatch) gateArgs.thr = parseFloat(thrMatch[1]);
      if (rangeMatch) gateArgs.range = parseFloat(rangeMatch[1]);
      if (attackMatch) gateArgs.attack = parseFloat(attackMatch[1]);
      if (holdMatch) gateArgs.hold = parseFloat(holdMatch[1]);
      if (releaseMatch) gateArgs.release = parseFloat(releaseMatch[1]);
      ops.push({ op: 'channel.setGate', idx, ...gateArgs });
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// EQ shape — "boost the lows on X" / "cut the highs on X" / "add air to X" /
//            "scoop mids on X"
// ---------------------------------------------------------------------------

const eqShapeMatcher: Matcher = (prompt, scene) => {
  // Detect direction (boost/cut) and frequency band keyword.
  const boost = /\b(boost|add|increase|raise|more|bring up)\b/i.test(prompt);
  const cut   = /\b(cut|reduce|decrease|lower|less|scoop|take out|drop)\b/i.test(prompt);
  if (!boost && !cut) return null;

  // Frequency band keyword → (band index, frequency Hz, default gain dB,
  // EQ type) plus the specific regex that fired. We strip only that exact
  // keyword from the selector phrase later — otherwise "boost the lows on
  // bass" loses "bass" because it's also a low-band keyword, and the
  // selector ends up empty.
  //
  // Order matters: more-specific phrases ("low mid", "hi mid") must run
  // before the broad ones ("mid", "highs") so they don't get shadowed.
  const bandMatch = (() => {
    if (/\b(low\s*mid|low\s*mids|lo\s*mid|lo-?mids)\b/i.test(prompt))
      return { band: 2, freq: 250, gain: 3, type: 'PEQ' as const,
               strip: /\b(low\s*mid|low\s*mids|lo\s*mid|lo-?mids)\b/gi };
    if (/\b(hi\s*mid|hi\s*mids|high\s*mid|high\s*mids|presence)\b/i.test(prompt))
      return { band: 3, freq: 3000, gain: 3, type: 'PEQ' as const,
               strip: /\b(hi\s*mid|hi\s*mids|high\s*mid|high\s*mids|presence)\b/gi };
    if (/\b(sub|sub-?bass|low\s*end|lows|low|bottom)\b/i.test(prompt))
      // "bass" is intentionally NOT in this regex — when the user says "lows
      // on bass", "bass" should remain in the selector phrase as the target
      // channel name. The bare "bass" keyword falls through to the catch-all
      // below.
      return { band: 1, freq: 80, gain: 4, type: 'LShv' as const,
               strip: /\b(sub|sub-?bass|low\s*end|lows|low|bottom)\b/gi };
    if (/\b(mids|midrange)\b/i.test(prompt))
      return { band: 2, freq: 500, gain: 3, type: 'PEQ' as const,
               strip: /\b(mids|midrange)\b/gi };
    if (/\b(mid)\b/i.test(prompt) && !/\b(bass|guitar|fader)\b/i.test(prompt))
      // "mid" is too short to safely strip when the prompt names a channel
      // role — guard against false positives like "bass mid range".
      return { band: 2, freq: 500, gain: 3, type: 'PEQ' as const,
               strip: /\bmid\b/gi };
    if (/\b(highs?|top|treble|brilliance)\b/i.test(prompt))
      return { band: 4, freq: 8000, gain: 4, type: 'HShv' as const,
               strip: /\b(highs?|top|treble|brilliance)\b/gi };
    if (/\b(air|sparkle|sheen)\b/i.test(prompt))
      return { band: 4, freq: 12000, gain: 3, type: 'HShv' as const,
               strip: /\b(air|sparkle|sheen)\b/gi };
    // Last resort: if the prompt mentions "bass" alone (no other band
    // keyword) and has a boost/cut verb, treat it as boosting the lows but
    // pass through "bass" as the selector. We DON'T strip "bass" — same
    // reason as above.
    if (/\bbass\b/i.test(prompt))
      return { band: 1, freq: 80, gain: 4, type: 'LShv' as const,
               strip: /\bbass(?!\b)/gi /* never matches — preserve "bass" */ };
    return null;
  })();
  if (!bandMatch) return null;

  // Decide gain magnitude — "a little"/"slightly" → smaller move.
  const tiny = /\b(a\s*(?:little|bit|touch|hair)|slightly)\b/i.test(prompt);
  const heavy = /\b(way|a lot|lots of|huge|big|significantly|dramatically)\b/i.test(prompt);
  let gain = bandMatch.gain;
  if (tiny) gain = 1.5;
  if (heavy) gain = 6;
  if (cut) gain = -gain;

  // Selector: strip every EQ-shape verb + the SPECIFIC band keyword that
  // matched + qualifiers, leaving the channel/bus selector phrase. We use
  // bandMatch.strip rather than a global "all band words" regex so a word
  // like "bass" is preserved when the user actually meant the bass
  // channel ("boost the lows on bass" → strip "lows", keep "bass").
  const target = prompt
    .replace(/\b(boost|cut|add|reduce|increase|decrease|raise|lower|bring\s*up|drop|scoop|take\s*out|more|less|some|a\s*little|a\s*bit|a\s*touch|slightly|way|a\s*lot|lots\s*of|big|huge|significantly|dramatically)\b/gi, '')
    .replace(/\b(eq|equaliz(?:e|er))\b/gi, '')
    .replace(bandMatch.strip, '')
    .replace(/\b(on|to|the|all|every|of|for|in)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!target) return null;
  const selections = selectElements(target, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') {
        ops.push({
          op: 'channel.setEqOn', idx, value: true,
        });
        ops.push({
          op: 'channel.setEqBand',
          idx,
          band: bandMatch.band,
          type: bandMatch.type,
          f: bandMatch.freq,
          g: gain,
        });
      } else if (sel.kind === 'bus') {
        ops.push({ op: 'bus.setEqOn', idx, value: true });
        ops.push({
          op: 'bus.setEqBand',
          idx,
          band: bandMatch.band,
          type: bandMatch.type,
          f: bandMatch.freq,
          g: gain,
        });
      }
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Main bus — "main to -3 dB" / "lower the main" / "mute the main" /
//            "main fader unity" / "mono to 0" / "mute the mono bus"
// ---------------------------------------------------------------------------

/**
 * Resolve fader / mute commands for the stereo main (L/R) and the mono
 * (M/C) sum bus. The M32R has both, so we differentiate by whether the
 * prompt mentions "mono" / "M/C" — otherwise we route to the L/R pair.
 *
 * Recognized verbs:
 *   - explicit dB target  ("main to -3 dB", "main fader to unity")
 *   - magnitude phrase    ("lower the main", "main way down")
 *   - "all the way down" / "to negative infinity"
 *   - mute / unmute       ("mute the main", "unmute mono")
 *
 * We're careful NOT to fire on "mute group N" prompts that happen to share
 * the verb "mute": the selector phrase has to actually contain "main" or
 * "mono" (or M/C). The trigger guard at the top filters everything else.
 */
const mainMatcher: Matcher = (prompt, scene) => {
  if (!/\bmain\b|\bmono\b|\bm\/c\b/i.test(prompt)) return null;
  // "mute group N" should not be siphoned by the main-mute clause below — a
  // prompt like "mute group 3" doesn't actually mention the main bus.
  if (/\bmute\s*group\b|\bmg\s*\d/i.test(prompt) && !/\bmain\b/i.test(prompt)) {
    return null;
  }

  // M/C / mono path. We accept the literal "mono" and the M32R-native
  // "M/C" abbreviation. "mono main" reads as a stereo+mono complex but
  // engineers use it interchangeably with "M/C", so it routes here too.
  const isMono = /\bmono\b|\bm\/c\b/i.test(prompt);

  // Mute / unmute. Either at the start ("mute the main") or anywhere
  // ("set the main to mute" — we keep this generic so phrasings vary).
  const muteMatch =
    /^\s*(mute|unmute)\b/i.test(prompt) ||
    /\b(mute|unmute)\s+(?:the\s+)?(?:main(?:s)?|mono|m\/c)\b/i.test(prompt);
  if (muteMatch) {
    const muting = !/\bunmute\b/i.test(prompt);
    return [
      isMono
        ? { op: 'main.setMMute', value: muting }
        : { op: 'main.setStMute', value: muting },
    ];
  }

  // Fader controls — absolute, unity, all-off, or magnitude phrase.
  const dbMatch = prompt.match(/(-?\d+(?:\.\d+)?)\s*db\b/i);
  const unity = /\bunity\b/i.test(prompt);
  const allOff = /\b(all\s+the\s+way\s+down|fader\s+(?:to\s+)?off|to\s+(?:negative\s+)?infinity)\b/i.test(prompt);

  let magnitude: number | null = null;
  for (const { regex, deltaDb } of MAGNITUDE_PHRASES) {
    if (regex.test(prompt)) {
      magnitude = deltaDb;
      break;
    }
  }
  if (!dbMatch && !unity && !allOff && magnitude === null) return null;

  const cur = isMono ? scene.main.m.mix.fader : scene.main.st.mix.fader;
  const absoluteDb = allOff
    ? -Infinity
    : unity
      ? 0
      : dbMatch
        ? parseFloat(dbMatch[1])
        : null;

  let value: number;
  if (absoluteDb !== null) {
    value = absoluteDb === -Infinity ? 0 : dbToFader(absoluteDb);
  } else {
    value = dbToFader(faderToDb(cur) + (magnitude ?? 0));
  }
  return [
    isMono
      ? { op: 'main.setMFader', value }
      : { op: 'main.setStFader', value },
  ];
};

// ---------------------------------------------------------------------------
// Matrix bus — "matrix 1 to 0 dB" / "mute matrix 2" / "name matrix 1 'IEM'"
// ---------------------------------------------------------------------------

/**
 * Matrices are the M32R's six post-bus busses (typically used for IEM
 * sends, recording feeds, broadcast feeds). The matcher locks onto an
 * explicit "matrix N" / "mtx N" mention — without that we don't fire,
 * because the rest of the rules engine has plenty of broad matchers
 * that could otherwise grab an unrelated "1 dB" or "mute".
 */
const matrixMatcher: Matcher = (prompt) => {
  const idxMatch = prompt.match(/\b(?:matrix|mtx)\s+(\d+)\b/i);
  if (!idxMatch) return null;
  const idx = parseInt(idxMatch[1], 10);
  if (idx < 1 || idx > 6) return null;

  // Rename — "name matrix 1 'IEM 1'" / "rename matrix 3 to Drum Sub".
  const renameMatch = prompt.match(
    /(?:re)?name\s+(?:matrix|mtx)\s+\d+\s+(?:to|as)?\s*['"]?([^'"]+?)['"]?\s*$/i
  );
  if (renameMatch) {
    const name = renameMatch[1].trim();
    if (name) return [{ op: 'matrix.setName', idx, value: name }];
  }

  // Mute / unmute — accept either lead position or "mute matrix N".
  if (
    /^\s*(mute|unmute)\b/i.test(prompt) ||
    /\b(mute|unmute)\s+(?:the\s+)?(?:matrix|mtx)\b/i.test(prompt)
  ) {
    const muting = !/\bunmute\b/i.test(prompt);
    return [{ op: 'matrix.setMute', idx, value: muting }];
  }

  // Fader — explicit dB or unity. Magnitude phrases ("matrix 1 way down")
  // are intentionally unsupported here: we'd need to read the current
  // fader value, and the matcher doesn't have the scene at the
  // "post-rename / post-mute" tier of specificity.
  const dbMatch = prompt.match(/(-?\d+(?:\.\d+)?)\s*db\b/i);
  if (dbMatch) {
    const db = parseFloat(dbMatch[1]);
    return [{ op: 'matrix.setFader', idx, value: dbToFader(db) }];
  }
  if (/\bunity\b/i.test(prompt)) {
    return [{ op: 'matrix.setFader', idx, value: dbToFader(0) }];
  }
  return null;
};

// ---------------------------------------------------------------------------
// Automix master — "enable automix" / "automix off" / "turn automix on"
// ---------------------------------------------------------------------------

const automixMatcher: Matcher = (prompt) => {
  if (!/\bautomix\b|\bauto\s*mix\b/i.test(prompt)) return null;
  // Order: explicit "off" wins so "turn off automix" doesn't get pulled
  // toward "on" by a stray "turn" elsewhere.
  const off = /\b(off|disable|kill|stop|deactivate|disengage|bypass)\b/i.test(prompt);
  const on = /\b(on|enable|activate|engage|start|turn\s+on)\b/i.test(prompt);
  if (!off && !on) return null;
  return [{ op: 'automix.setEnable', value: !off && on }];
};

// ---------------------------------------------------------------------------
// Mute-group master toggle — "engage mute group 3" / "release MG 1" /
//                            "kill mute group 3" / "mute group 3 on"
// ---------------------------------------------------------------------------

/**
 * Distinct from `muteGroupMatcher` (which assigns elements TO a mute
 * group). This matcher toggles the master engage/release state of a
 * mute group — i.e. whether the group's "MUTE" button is held.
 *
 * Verb dictionary:
 *   engage / activate / fire / trigger / drop / kill → engaged (true)
 *   release / deactivate / disengage / clear        → released (false)
 *
 * "Kill" reads as "silence the mics on that group" — engaging the mute,
 * which is how stage-language works in practice.
 */
const muteGroupActivateMatcher: Matcher = (prompt) => {
  // Verb-led form: "engage mute group N" / "kill MG 3"
  const verbMatch = prompt.match(
    /\b(engage|release|kill|drop|fire|trigger|activate|deactivate|disengage|clear)\s+(?:mute\s*group|mg)\s*(\d+)\b/i
  );
  // State-trailing form: "mute group 3 on" / "MG 1 off" / "MG 4 engaged"
  const stateMatch = prompt.match(
    /\b(?:mute\s*group|mg)\s*(\d+)\s+(on|off|engaged|released)\b/i
  );

  if (!verbMatch && !stateMatch) return null;

  let group: number;
  let value: boolean;
  if (verbMatch) {
    const verb = verbMatch[1].toLowerCase();
    group = parseInt(verbMatch[2], 10);
    value = /^(engage|kill|drop|fire|trigger|activate)$/i.test(verb);
    // Verbs we can't classify default to release — explicit "release" /
    // "deactivate" / "disengage" / "clear".
    if (!value) value = false;
  } else {
    group = parseInt(stateMatch![1], 10);
    value = /^(on|engaged)$/i.test(stateMatch![2]);
  }
  if (group < 1 || group > 6) return null;
  return [{ op: 'mutegroup.set', group, value }];
};

// ---------------------------------------------------------------------------
// Group unassign — "remove drums from DCA 1" / "unassign vocals from MG 3" /
//                  "take vocals off DCA 4" / "drop bass from mute group 2"
// ---------------------------------------------------------------------------

/**
 * Symmetric to `dcaMatcher` and `muteGroupMatcher`, but emits clearing
 * ops (value:false) instead of asserting ones. Engineers reach for this
 * when reusing a scene as a starting point — "rip the drums off DCA 1
 * before I rebuild the layer".
 *
 * The verb dictionary is intentionally narrow (remove / unassign / take
 * off / drop / pull / get rid of) so it doesn't shadow the "put X on Y"
 * verbs that the assignment matchers own.
 */
const unassignFromGroupMatcher: Matcher = (prompt, scene) => {
  const m = prompt.match(
    /\b(?:remove|unassign|take|drop|pull|get\s+rid\s+of)\s+(.+?)\s+(?:from|off|out\s+of)\s+(dca|mute\s*group|mg)\s*(\d+)\b/i
  );
  if (!m) return null;
  const kind: 'dca' | 'mg' = /^dca/i.test(m[2]) ? 'dca' : 'mg';
  const num = parseInt(m[3], 10);
  if (kind === 'dca' && (num < 1 || num > 8)) return null;
  if (kind === 'mg' && (num < 1 || num > 6)) return null;

  const selections = selectElements(m[1], scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (kind === 'dca') {
        if (sel.kind === 'channel') ops.push({ op: 'channel.setDca', idx, dca: num, value: false });
        if (sel.kind === 'aux')     ops.push({ op: 'aux.setDca',     idx, dca: num, value: false });
        if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setDca',   idx, dca: num, value: false });
        if (sel.kind === 'bus')     ops.push({ op: 'bus.setDca',     idx, dca: num, value: false });
      } else {
        if (sel.kind === 'channel') ops.push({ op: 'channel.setMuteGroup', idx, group: num, value: false });
        if (sel.kind === 'aux')     ops.push({ op: 'aux.setMuteGroup',     idx, group: num, value: false });
        if (sel.kind === 'fxrtn')   ops.push({ op: 'fxrtn.setMuteGroup',   idx, group: num, value: false });
        if (sel.kind === 'bus')     ops.push({ op: 'bus.setMuteGroup',     idx, group: num, value: false });
      }
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// DCA naming — "name DCA 1 'Drums'" / "rename DCA 4 to Vocals"
// ---------------------------------------------------------------------------

/**
 * `renameMatcher` only handles channel renames. DCAs get their own
 * matcher because the verb pattern is identical but the selector is
 * a single integer in the 1..8 range. Optional surrounding quotes get
 * peeled by the regex.
 */
const dcaNameMatcher: Matcher = (prompt) => {
  const m = prompt.match(
    /(?:rename|name)\s+dca\s+(\d+)\s+(?:to|as)?\s*['"]?([^'"]+?)['"]?\s*$/i
  );
  if (!m) return null;
  const idx = parseInt(m[1], 10);
  if (idx < 1 || idx > 8) return null;
  const name = m[2].trim();
  if (!name) return null;
  return [{ op: 'dca.setName', idx, value: name }];
};

// ---------------------------------------------------------------------------
// Cue / scene operations
// ---------------------------------------------------------------------------

/** "fire cue 1.5" / "go cue 2" — fires the cue at the given list index. */
// ---------------------------------------------------------------------------
// Role assignment — "make channels 1-2 vocal channels" / "set ch 5 as kick"
// / "label ch 3 a bass". Maps a single English role word to the same name +
// color conventions used by `channelTemplates.ts` (RD drums, YE cymbals, CY
// overheads, MG bass, GN guitars, BL keys, WH vocals, WHi tracks/BGV).
//
// When the selection covers multiple channels, the role name gets a "1 / 2 /
// …" suffix so you can tell them apart on the scribble strips. A single-
// channel selection lands without a number ("Vocal" not "Vocal 1") to match
// how engineers actually label a one-off.
// ---------------------------------------------------------------------------

interface RoleSpec {
  /** Bare scribble-strip name when one channel is selected. */
  bareName: string;
  /** Stem used when multiple channels are selected (each gets a 1..N suffix). */
  stem: string;
  color: ColorCode;
}

const ROLE_TEMPLATES: Record<string, RoleSpec> = {
  // Vocals
  'vocal':           { bareName: 'Vocal',     stem: 'Vocal',  color: 'WH' },
  'vocals':          { bareName: 'Vocal',     stem: 'Vocal',  color: 'WH' },
  'vox':             { bareName: 'Vox',       stem: 'Vox',    color: 'WH' },
  'lead vocal':      { bareName: 'Lead Vox',  stem: 'Lead',   color: 'WH' },
  'lead vocals':     { bareName: 'Lead Vox',  stem: 'Lead',   color: 'WH' },
  'lead vox':        { bareName: 'Lead Vox',  stem: 'Lead',   color: 'WH' },
  'lead':            { bareName: 'Lead Vox',  stem: 'Lead',   color: 'WH' },
  'backing':         { bareName: 'BGV',       stem: 'BGV',    color: 'WHi' },
  'backing vocal':   { bareName: 'BGV',       stem: 'BGV',    color: 'WHi' },
  'backing vocals':  { bareName: 'BGV',       stem: 'BGV',    color: 'WHi' },
  'bgv':             { bareName: 'BGV',       stem: 'BGV',    color: 'WHi' },
  'bgvs':            { bareName: 'BGV',       stem: 'BGV',    color: 'WHi' },
  'harmony':         { bareName: 'Harm',      stem: 'Harm',   color: 'WHi' },
  'harmonies':       { bareName: 'Harm',      stem: 'Harm',   color: 'WHi' },
  'choir':           { bareName: 'Choir',     stem: 'Choir',  color: 'WH' },
  // Drums — heavy hits
  'kick':            { bareName: 'Kick',      stem: 'Kick',   color: 'RD' },
  'kick drum':       { bareName: 'Kick',      stem: 'Kick',   color: 'RD' },
  'bd':              { bareName: 'Kick',      stem: 'Kick',   color: 'RD' },
  'bass drum':       { bareName: 'Kick',      stem: 'Kick',   color: 'RD' },
  'snare':           { bareName: 'Snare',     stem: 'Snare',  color: 'RD' },
  'snares':          { bareName: 'Snare',     stem: 'Snare',  color: 'RD' },
  'tom':             { bareName: 'Tom',       stem: 'Tom',    color: 'YE' },
  'toms':            { bareName: 'Tom',       stem: 'Tom',    color: 'YE' },
  'floor tom':       { bareName: 'Floor',     stem: 'Floor',  color: 'YE' },
  // Drums — cymbals + percussion
  'hat':             { bareName: 'Hat',       stem: 'Hat',    color: 'YE' },
  'hi-hat':          { bareName: 'Hat',       stem: 'Hat',    color: 'YE' },
  'hihat':           { bareName: 'Hat',       stem: 'Hat',    color: 'YE' },
  'high hat':        { bareName: 'Hat',       stem: 'Hat',    color: 'YE' },
  'hh':              { bareName: 'Hat',       stem: 'Hat',    color: 'YE' },
  'overhead':        { bareName: 'OH',        stem: 'OH',     color: 'CY' },
  'overheads':       { bareName: 'OH',        stem: 'OH',     color: 'CY' },
  'oh':              { bareName: 'OH',        stem: 'OH',     color: 'CY' },
  'ride':            { bareName: 'Ride',      stem: 'Ride',   color: 'YE' },
  'crash':           { bareName: 'Crash',     stem: 'Crash',  color: 'YE' },
  'percussion':      { bareName: 'Perc',      stem: 'Perc',   color: 'YE' },
  'perc':            { bareName: 'Perc',      stem: 'Perc',   color: 'YE' },
  'drums':           { bareName: 'Drums',     stem: 'Drum',   color: 'RD' },
  'drum':            { bareName: 'Drums',     stem: 'Drum',   color: 'RD' },
  // Bass / low end
  'bass':            { bareName: 'Bass',      stem: 'Bass',   color: 'MG' },
  'bass guitar':     { bareName: 'Bass',      stem: 'Bass',   color: 'MG' },
  'bass gtr':        { bareName: 'Bass',      stem: 'Bass',   color: 'MG' },
  'sub':             { bareName: 'Sub',       stem: 'Sub',    color: 'MG' },
  'di':              { bareName: 'DI',        stem: 'DI',     color: 'MG' },
  // Guitars
  'guitar':          { bareName: 'Gtr',       stem: 'Gtr',    color: 'GN' },
  'guitars':         { bareName: 'Gtr',       stem: 'Gtr',    color: 'GN' },
  'gtr':             { bareName: 'Gtr',       stem: 'Gtr',    color: 'GN' },
  'electric guitar': { bareName: 'Elec Gtr',  stem: 'EGtr',   color: 'GN' },
  'electric':        { bareName: 'Elec Gtr',  stem: 'EGtr',   color: 'GN' },
  'eg':              { bareName: 'Elec Gtr',  stem: 'EGtr',   color: 'GN' },
  'acoustic guitar': { bareName: 'Ac Gtr',    stem: 'AGtr',   color: 'GN' },
  'acoustic':        { bareName: 'Ac Gtr',    stem: 'AGtr',   color: 'GN' },
  'ag':              { bareName: 'Ac Gtr',    stem: 'AGtr',   color: 'GN' },
  // Keys
  'keys':            { bareName: 'Keys',      stem: 'Keys',   color: 'BL' },
  'keyboard':        { bareName: 'Keys',      stem: 'Keys',   color: 'BL' },
  'keyboards':       { bareName: 'Keys',      stem: 'Keys',   color: 'BL' },
  'piano':           { bareName: 'Piano',     stem: 'Piano',  color: 'BL' },
  'synth':           { bareName: 'Synth',     stem: 'Synth',  color: 'BL' },
  'synths':          { bareName: 'Synth',     stem: 'Synth',  color: 'BL' },
  'organ':           { bareName: 'Organ',     stem: 'Organ',  color: 'BL' },
  'rhodes':          { bareName: 'Rhodes',    stem: 'Rhodes', color: 'BL' },
  // Brass / strings / etc.
  'sax':             { bareName: 'Sax',       stem: 'Sax',    color: 'YE' },
  'horn':            { bareName: 'Horn',      stem: 'Horn',   color: 'YE' },
  'horns':           { bareName: 'Horn',      stem: 'Horn',   color: 'YE' },
  'brass':           { bareName: 'Brass',     stem: 'Brass',  color: 'YE' },
  'trumpet':         { bareName: 'Trumpet',   stem: 'Tpt',    color: 'YE' },
  'trombone':        { bareName: 'Trombone',  stem: 'Tbn',    color: 'YE' },
  'violin':          { bareName: 'Violin',    stem: 'Vln',    color: 'GN' },
  'strings':         { bareName: 'Strings',   stem: 'Str',    color: 'GN' },
  // Mics / utility
  'mic':             { bareName: 'Mic',       stem: 'Mic',    color: 'CY' },
  'wireless':        { bareName: 'Wireless',  stem: 'WL',     color: 'CY' },
  'lapel':           { bareName: 'Lapel',     stem: 'Lapel',  color: 'CY' },
  'lav':             { bareName: 'Lav',       stem: 'Lav',    color: 'CY' },
  'lavs':            { bareName: 'Lav',       stem: 'Lav',    color: 'CY' },
  'click':           { bareName: 'Click',     stem: 'Click',  color: 'WHi' },
  'tracks':          { bareName: 'Tracks',    stem: 'Trk',    color: 'WHi' },
  'track':           { bareName: 'Tracks',    stem: 'Trk',    color: 'WHi' },
  'talk':            { bareName: 'Talk',      stem: 'Talk',   color: 'OFFi' },
  'talkback':        { bareName: 'Talk',      stem: 'Talk',   color: 'OFFi' },
  'pulpit':          { bareName: 'Pulpit',    stem: 'Pulpit', color: 'BL' },
  'fx':              { bareName: 'FX',        stem: 'FX',     color: 'MG' },
  'spare':           { bareName: 'Spare',     stem: 'Spare',  color: 'OFFi' },
};

/** Resolve "vocal channel(s)" / "kick" / "lead vocals" → RoleSpec. Tries
 *  the longest phrase first so "lead vocal" wins over "lead". */
function lookupRole(raw: string): RoleSpec | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (ROLE_TEMPLATES[key]) return ROLE_TEMPLATES[key];
  // Walk word-by-word, longest prefix first.
  const words = key.split(' ');
  for (let i = words.length; i > 0; i--) {
    const candidate = words.slice(0, i).join(' ');
    if (ROLE_TEMPLATES[candidate]) return ROLE_TEMPLATES[candidate];
  }
  return null;
}

/**
 * Multi-role list assignment — "channels 4-7 should be kick, snare, hat, tom".
 * Each comma-separated role maps positionally to a channel from the range.
 * If the role count is less than the channel count we apply only the first N
 * (the engineer typically forgot a role or over-typed the range); a stronger
 * agent could prompt for clarification, but here we silently truncate to
 * what fits since the rules layer is non-conversational.
 *
 * "high hat" / "lead vocal" / "bass guitar" / etc. survive because each
 * role token is fed through the same lookupRole() the single-role matcher
 * uses, which walks longest-prefix-first.
 *
 * Must run BEFORE the single-role roleAssignMatcher so the comma-list form
 * doesn't get misread as one giant role-name string ("kick, snare, hat, tom"
 * is not a valid role on its own and would silently fail otherwise).
 */
const roleListAssignMatcher: Matcher = (prompt) => {
  // Need at least one comma in the prompt to qualify — otherwise this is
  // the single-role case the next matcher handles.
  if (!/,/.test(prompt)) return null;

  // "channels X-Y (should be|are|is|=) A, B, C, D"
  // "make ch X-Y A, B, C, D"
  const patterns: RegExp[] = [
    /\b(?:make|set|label|tag|mark|name|use|turn)\s+(?:channels?|chs?)\s*([\d\s,\-–]+?)\s+(?:into\s+|as\s+|to\s+(?:be\s+)?|=\s*)?(.+)$/i,
    /(?:channels?|chs?)\s*([\d\s,\-–]+?)\s+(?:should\s+be|are|is|=)\s+(.+)$/i,
  ];

  let idxRange: string | null = null;
  let roleListRaw: string | null = null;
  for (const re of patterns) {
    const m = prompt.match(re);
    if (m) {
      idxRange = m[1];
      roleListRaw = m[2];
      break;
    }
  }
  if (!idxRange || !roleListRaw) return null;

  // Parse the channel range. We only accept a contiguous range / list here
  // since "ch 4-8" is the natural shape; mixed selectors like "drums" don't
  // make sense for positional role assignment.
  const indices = parseRange(idxRange.replace(/\s+/g, ''), 32);
  if (!indices || indices.length === 0) return null;

  // Strip a trailing "channels" / "chs" qualifier (they're decorative).
  const cleanedList = roleListRaw.replace(/\s+(?:channels?|chs?)\s*$/i, '').trim();

  // Comma-split, lookupRole each item. Any item that fails to resolve
  // collapses the whole match — better to surface "I didn't understand"
  // than silently mis-tag a strip.
  const roleTokens = cleanedList.split(/\s*,\s*|\s+(?:and|then)\s+/i).map((s) => s.trim()).filter(Boolean);
  if (roleTokens.length < 2) return null;
  const specs: RoleSpec[] = [];
  for (const tok of roleTokens) {
    const spec = lookupRole(tok);
    if (!spec) return null;
    specs.push(spec);
  }

  // Apply positionally — each role maps to one channel. Stop at the
  // shorter of the two lists.
  const n = Math.min(indices.length, specs.length);
  const ops: AgentOp[] = [];
  for (let i = 0; i < n; i++) {
    const idx = indices[i];
    const spec = specs[i];
    ops.push({ op: 'channel.setName', idx, value: spec.bareName });
    ops.push({ op: 'channel.setColor', idx, value: spec.color });
  }
  return ops.length ? ops : null;
};

const roleAssignMatcher: Matcher = (prompt) => {
  // Patterns we try, in order:
  //   "make channels 1-2 (into) vocal channels"
  //   "set ch 5 as kick"
  //   "label ch 3 a bass"
  //   "channels 1-4 are drums"
  //   "tag ch 7 as backing vocals"
  //   "make ch 5 a vocal channel"
  // We bind the channel index list and the role word into `idxRange` and
  // `roleRaw` and let the lookup decide if the role is one we know.
  const patterns: RegExp[] = [
    // Active verb forms
    /\b(?:make|set|label|tag|mark|use|name|turn)\s+(?:channels?|chs?)\s*([\d\s,\-–]+?)\s+(?:into\s+|as\s+|to\s+(?:be\s+)?|a\s+|an\s+)?([\w\s/-]+?)(?:\s+channels?|\s+chs?)?\s*$/i,
    // "<role> on channels X-Y"
    /\b(?:label|tag|mark|name|use)\s+([\w\s/-]+?)\s+on\s+(?:channels?|chs?)\s*([\d\s,\-–]+?)\s*$/i,
    // Passive form: "channels 1-2 are vocal channels"
    /(?:channels?|chs?)\s*([\d\s,\-–]+?)\s+(?:are|is)\s+(?:a\s+|an\s+)?([\w\s/-]+?)(?:\s+channels?|\s+chs?)?\s*$/i,
  ];

  let idxRange: string;
  let roleRaw: string;

  const m1 = prompt.match(patterns[0]);
  if (m1) { idxRange = m1[1]; roleRaw = m1[2]; }
  else {
    const m2 = prompt.match(patterns[1]);
    if (m2) { idxRange = m2[2]; roleRaw = m2[1]; }
    else {
      const m3 = prompt.match(patterns[2]);
      if (m3) { idxRange = m3[1]; roleRaw = m3[2]; }
      else return null;
    }
  }

  const indices = parseRange(idxRange, 32);
  if (!indices || indices.length === 0) return null;
  const spec = lookupRole(roleRaw);
  if (!spec) return null;

  const ops: AgentOp[] = [];
  if (indices.length === 1) {
    // Single channel — bare name, no numeric suffix. "make ch 5 a kick" -> "Kick".
    const idx = indices[0];
    ops.push({ op: 'channel.setName', idx, value: spec.bareName });
    ops.push({ op: 'channel.setColor', idx, value: spec.color });
  } else {
    // Multi-channel — numbered stems so each strip is distinguishable on
    // the bay.  "make ch 1-3 vocals" -> "Vocal 1", "Vocal 2", "Vocal 3".
    indices.forEach((idx, i) => {
      const n = i + 1;
      ops.push({ op: 'channel.setName', idx, value: `${spec.stem} ${n}` });
      ops.push({ op: 'channel.setColor', idx, value: spec.color });
    });
  }
  return ops;
};

// ---------------------------------------------------------------------------
// FX rack — "set FX 1 to plate" / "load hall reverb in FX 2" / "FX 3: delay"
// ---------------------------------------------------------------------------
//
// Mapping from operator-friendly names to the FxType union in scene.ts. Many
// engineers say "plate" or "hall" or "delay" rather than the four-letter
// console codes ("PLAT", "HALL", "DLY"); we accept both. Unrecognised names
// return null so the caller falls through to a more general matcher.

const FX_NAME_TO_TYPE: Record<string, FxType> = {
  // Reverbs
  'hall':           'HALL',
  'hall reverb':    'HALL',
  'ambience':       'AMBI',
  'ambi':           'AMBI',
  'rich plate':     'RPLT',
  'room':           'ROOM',
  'chamber':        'CHAM',
  'cham':           'CHAM',
  'plate':          'PLAT',
  'plate reverb':   'PLAT',
  'vintage reverb': 'VREV',
  'vintage room':   'VRM',
  'gated reverb':   'GATE',
  'gate reverb':    'GATE',
  'reverse reverb': 'RVRS',
  'reverse':        'RVRS',
  // The plain word "reverb" (no qualifier) defaults to hall — the most
  // common reach-for. Engineers who want a specific algo use a qualifier.
  'reverb':         'HALL',
  'verb':           'HALL',
  // Delays
  'delay':          'DLY',
  'echo':           'DLY',
  'stereo delay':   'SDLY',
  'sdelay':         'SDLY',
  '3-tap delay':    '3TAP',
  '3-tap':          '3TAP',
  '4-tap delay':    '4TAP',
  '4-tap':          '4TAP',
  // Modulation
  'chorus':         'CRS',
  'flanger':        'FLNG',
  'flange':         'FLNG',
  'phaser':         'PHAS',
  'phase':          'PHAS',
  'dimensional':    'DIMC',
  'dimc':           'DIMC',
  'tremolo':        'TREM',
  'rotary':         'ROTA',
  'leslie':         'ROTA',
  // Filters / EQ-as-FX
  'filter':         'FILT',
  'sub generator':  'SUB',
  'sub':            'SUB',
  'graphic eq':     'GEQ',
  'graphic':        'GEQ',
  'geq':            'GEQ',
  'true eq':        'TEQ',
  'teq':            'TEQ',
  'pultec':         'P1A',
  'p1a':            'P1A',
  // Dynamics-as-FX
  'de-esser':       'DES',
  'deesser':        'DES',
  'desser':         'DES',
  'limiter':        'LIM',
  'wave designer':  'WAVD',
  'transient':      'WAVD',
  // Amps / drive
  'amp':            'AMP',
  'amp sim':        'AMP',
  'guitar amp':     'AMP',
  'overdrive':      'DRV',
  'drive':          'DRV',
  'enhancer':       'ENH',
  'exciter':        'EXC',
  'imager':         'IMG',
  'pitch shifter':  'PIT',
  'pitch':          'PIT',
  // Off / clear
  'off':            'OFF',
  'none':           'OFF',
  'clear':          'OFF',
};

/** "set FX 1 to plate" / "load hall reverb in FX 2" / "FX 3: delay" /
 *  "fx slot 4 plate reverb" / "clear FX 5" */
const fxRackMatcher: Matcher = (prompt) => {
  // Try the explicit forms in order — most specific first.
  const patterns: RegExp[] = [
    /(?:set|change|make|put|load|use)\s+fx\s*(?:slot\s*|rack\s*)?(\d+)\s+(?:to|as|=|with|=)\s+([\w\s/-]+?)(?:\s+reverb|\s+delay)?$/i,
    /(?:load|put|use)\s+(?:a\s+|an\s+)?([\w\s/-]+?)\s+(?:reverb|delay|effect|fx)?\s*(?:in|on|to|into)\s+fx\s*(?:slot\s*|rack\s*)?(\d+)/i,
    /^fx\s*(?:slot\s*|rack\s*)?(\d+)\s*[:=]?\s+([\w\s/-]+?)$/i,
    /(?:clear|empty|disable)\s+fx\s*(?:slot\s*|rack\s*)?(\d+)/i,
  ];

  // Pattern 1: "set FX N to <name>" — slot before name
  const m1 = prompt.match(patterns[0]);
  if (m1) {
    const idx = parseInt(m1[1], 10);
    if (idx < 1 || idx > 8) return null;
    const type = lookupFxType(m1[2]);
    if (!type) return null;
    return [{ op: 'fx.setSlotType', idx, value: type }];
  }
  // Pattern 2: "load <name> in FX N" — name before slot
  const m2 = prompt.match(patterns[1]);
  if (m2) {
    const idx = parseInt(m2[2], 10);
    if (idx < 1 || idx > 8) return null;
    const type = lookupFxType(m2[1]);
    if (!type) return null;
    return [{ op: 'fx.setSlotType', idx, value: type }];
  }
  // Pattern 3: "fx N: <name>" — colon-separated
  const m3 = prompt.match(patterns[2]);
  if (m3) {
    const idx = parseInt(m3[1], 10);
    if (idx < 1 || idx > 8) return null;
    const type = lookupFxType(m3[2]);
    if (!type) return null;
    return [{ op: 'fx.setSlotType', idx, value: type }];
  }
  // Pattern 4: "clear FX N" — disable
  const m4 = prompt.match(patterns[3]);
  if (m4) {
    const idx = parseInt(m4[1], 10);
    if (idx < 1 || idx > 8) return null;
    return [{ op: 'fx.setSlotType', idx, value: 'OFF' }];
  }
  return null;
};

function lookupFxType(raw: string): FxType | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (FX_NAME_TO_TYPE[key]) return FX_NAME_TO_TYPE[key];
  // Fuzzier match — try stripping trailing words.
  const words = key.split(' ');
  for (let i = words.length; i > 0; i--) {
    const candidate = words.slice(0, i).join(' ');
    if (FX_NAME_TO_TYPE[candidate]) return FX_NAME_TO_TYPE[candidate];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bus → matrix sends — "send bus 1 to matrix 3 at -10 dB"
// ---------------------------------------------------------------------------
//
// Orthogonal to sendMatcher (which handles channel/aux/fxrtn → bus). Buses
// have their own send block targeting the 6 matrix outputs; the M32R photo
// shows MAIN BUS / MATRIX as a top-level row, so engineers who run a
// theatre or broadcast rig reach for matrix sends regularly.

const busToMatrixMatcher: Matcher = (prompt) => {
  const m = prompt.match(
    /(?:send|route)\s+bus\s*(\d+)\s+to\s+(?:matrix|mtx)\s*(\d+)(?:\s+(?:at|@)\s*(-?\d+(?:\.\d+)?)\s*db)?/i
  );
  if (!m) return null;
  const busIdx = parseInt(m[1], 10);
  const mtxIdx = parseInt(m[2], 10);
  if (busIdx < 1 || busIdx > 16) return null;
  if (mtxIdx < 1 || mtxIdx > 6) return null;
  const dbStr = m[3];
  const level = dbStr ? dbToFader(parseFloat(dbStr)) : 0.75;
  return [
    { op: 'bus.setSendOn', idx: busIdx, matrix: mtxIdx, value: true, level },
    { op: 'bus.setSendLevel', idx: busIdx, matrix: mtxIdx, value: level },
  ];
};

// ---------------------------------------------------------------------------
// EQ / Dyn / Gate bare on/off toggles — "EQ off on ch 5" / "enable comp on
// the kick" / "turn gate off on bass". eqShapeMatcher / compressMatcher /
// gateMatcher handle the parameter forms; these handle the standalone
// enable / disable verb.
// ---------------------------------------------------------------------------

const procToggleMatcher: Matcher = (prompt, scene) => {
  // Match "<verb> <eq|comp|gate> on <selector>" OR "<eq|comp|gate> <on/off>
  // on <selector>". The verb dictionary covers enable/disable/turn on/off/
  // engage/bypass.
  const patterns: Array<{ re: RegExp; on: boolean; proc: 'eq' | 'comp' | 'gate' }> = [
    { re: /(?:enable|engage|turn on|switch on)\s+(eq|comp|compressor|dyn|dynamics|gate)\s+(?:on\s+)?(.+)/i, on: true, proc: 'eq' /* placeholder, fixed below */ },
    { re: /(?:disable|bypass|turn off|switch off)\s+(eq|comp|compressor|dyn|dynamics|gate)\s+(?:on\s+)?(.+)/i, on: false, proc: 'eq' },
    { re: /(eq|comp|compressor|dyn|dynamics|gate)\s+(on|off)\s+(?:on\s+)?(.+)/i, on: true /* fixed below */, proc: 'eq' },
    { re: /(?:turn|switch)\s+(eq|comp|compressor|dyn|dynamics|gate)\s+(on|off)\s+(?:on\s+)?(.+)/i, on: true, proc: 'eq' },
  ];

  let on: boolean;
  let procWord: string;
  let selectorRaw: string;

  const m1 = prompt.match(patterns[0].re);
  const m1b = prompt.match(patterns[1].re);
  const m2 = prompt.match(patterns[2].re);
  const m2b = prompt.match(patterns[3].re);

  if (m1) { on = true; procWord = m1[1]; selectorRaw = m1[2]; }
  else if (m1b) { on = false; procWord = m1b[1]; selectorRaw = m1b[2]; }
  else if (m2) { on = m2[2].toLowerCase() === 'on'; procWord = m2[1]; selectorRaw = m2[3]; }
  else if (m2b) { on = m2b[2].toLowerCase() === 'on'; procWord = m2b[1]; selectorRaw = m2b[3]; }
  else return null;

  // Disambiguate processor from the verb-captured word.
  const proc: 'eq' | 'comp' | 'gate' =
    /^eq$/i.test(procWord) ? 'eq'
    : /^(comp|compressor|dyn|dynamics)$/i.test(procWord) ? 'comp'
    : 'gate';

  const selections = selectElements(selectorRaw, scene);
  if (!selections) return null;

  const ops: AgentOp[] = [];
  for (const sel of selections) {
    for (const idx of sel.indices) {
      if (sel.kind === 'channel') {
        if (proc === 'eq')   ops.push({ op: 'channel.setEqOn',   idx, value: on });
        if (proc === 'comp') ops.push({ op: 'channel.setDynOn',  idx, value: on });
        if (proc === 'gate') ops.push({ op: 'channel.setGateOn', idx, value: on });
      } else if (sel.kind === 'bus' && proc === 'eq') {
        ops.push({ op: 'bus.setEqOn', idx, value: on });
      }
      // aux/fxrtn EQ on/off would need new ops in types.ts; skipped for now.
    }
  }
  return ops.length ? ops : null;
};

// ---------------------------------------------------------------------------
// Library / scene management — "delete scene 5" / "clear slot 7"
// ---------------------------------------------------------------------------

const deleteSlotMatcher: Matcher = (prompt) => {
  const m = prompt.match(/(?:delete|clear|remove|erase)\s+(?:scene|slot)\s*(\d+)/i);
  if (!m) return null;
  const slot = parseInt(m[1], 10);
  if (slot < 1 || slot > 99) return null;  // Slot 0 = init; never delete.
  return [{ op: 'library.deleteSlot', slot }];
};

// ---------------------------------------------------------------------------
// Cue list — add / delete / skip / unskip. Cue.update / cue.delete take a
// string `cueId` that the rules engine doesn't naturally have; we resolve
// cue numbers ("delete cue 1.5") to IDs via the active CueList passed
// through `planFromRules`. The matcher signature is extended below.
// ---------------------------------------------------------------------------

const cueAddMatcher: Matcher = (prompt) => {
  // "add cue 5 'Verse'" / "create cue 1.5 named Bridge" / "add cue 'Outro'"
  // / "add cue at 7 named 'Encore'".
  const m = prompt.match(
    /(?:add|create|insert|new)\s+cue(?:\s+(?:at|number|num|#)?\s*([\d.]+))?(?:\s+(?:named?|called|labeled|labelled|titled|with name|"|')\s*['"]?([^'"]+?)['"]?)?\s*$/i
  );
  if (!m) return null;
  const number = m[1]?.trim();
  const name = m[2]?.trim();
  if (!number && !name) return null;
  return [{ op: 'cue.add', ...(number ? { number } : {}), ...(name ? { name } : {}) }];
};

// ---------------------------------------------------------------------------
// Cue list — by-number ops (delete / skip / unskip / rename). These need
// the live cue list to resolve a number like "1.5" to the cue's stable
// `id` string. We stash the cue list on a module-scoped variable that
// `planFromRules` populates on every call; matchers read it. This is a
// pragmatic approach — the alternative is plumbing context through every
// matcher signature, which would touch all 30+ existing matchers for one
// feature.
// ---------------------------------------------------------------------------

let _activeCueList: CueList | null = null;

function findCueByNumber(numberStr: string): { id: string; idx: number } | null {
  const list = _activeCueList;
  if (!list) return null;
  // Match exact string first (so "1.5" finds "1.5" not "1.50"), then
  // fall back to numeric equivalence so "1.0" finds "1".
  const targetExact = numberStr.trim();
  const targetNum = parseFloat(targetExact);
  for (let i = 0; i < list.cues.length; i++) {
    const c = list.cues[i];
    if (c.number === targetExact) return { id: c.id, idx: i };
  }
  if (Number.isFinite(targetNum)) {
    for (let i = 0; i < list.cues.length; i++) {
      const c = list.cues[i];
      if (parseFloat(c.number) === targetNum) return { id: c.id, idx: i };
    }
  }
  return null;
}

const cueDeleteMatcher: Matcher = (prompt) => {
  const m = prompt.match(/(?:delete|remove|erase)\s+cue\s+([\d.]+)/i);
  if (!m) return null;
  const found = findCueByNumber(m[1]);
  if (!found) return null;
  return [{ op: 'cue.delete', cueId: found.id }];
};

const cueSkipMatcher: Matcher = (prompt) => {
  // "skip cue 5" / "unskip cue 3" / "mark cue 4 as skipped"
  const skipM = prompt.match(/^skip\s+cue\s+([\d.]+)/i)
    ?? prompt.match(/mark\s+cue\s+([\d.]+)\s+(?:as\s+)?skipp?ed/i);
  if (skipM) {
    const found = findCueByNumber(skipM[1]);
    if (!found) return null;
    return [{ op: 'cue.update', cueId: found.id, skip: true }];
  }
  const unskipM = prompt.match(/(?:unskip|enable)\s+cue\s+([\d.]+)/i);
  if (unskipM) {
    const found = findCueByNumber(unskipM[1]);
    if (!found) return null;
    return [{ op: 'cue.update', cueId: found.id, skip: false }];
  }
  return null;
};

const cueRenameMatcher: Matcher = (prompt) => {
  // "rename cue 1.5 to 'Verse'" / "name cue 3 'Outro'" / "label cue 5 Encore"
  const m = prompt.match(
    /(?:rename|name|label|relabel)\s+cue\s+([\d.]+)\s+(?:to\s+|as\s+)?['"]?([^'"]+?)['"]?\s*$/i
  );
  if (!m) return null;
  const found = findCueByNumber(m[1]);
  if (!found) return null;
  return [{ op: 'cue.update', cueId: found.id, name: m[2].trim() }];
};

const cuePointToSceneMatcher: Matcher = (prompt) => {
  // "point cue 1.5 to scene 3" / "set cue 2 to slot 5" / "link cue 4 → scene 8"
  const m = prompt.match(
    /(?:point|set|link|aim|map)\s+cue\s+([\d.]+)\s+(?:to|→|->|at)\s+(?:scene|slot)\s*(\d+)/i
  );
  if (!m) return null;
  const found = findCueByNumber(m[1]);
  if (!found) return null;
  const slot = parseInt(m[2], 10);
  if (slot < 0 || slot > 99) return null;
  return [{ op: 'cue.update', cueId: found.id, sceneSlot: slot }];
};

const fireCueMatcher: Matcher = (prompt, scene) => {
  void scene; // unused — cue ops live outside the scene
  // "fire cue 1.5" / "go cue 3" / "trigger cue 2.5". When the cue list is
  // available, we resolve the typed number to the actual cue's 0-based
  // position so non-integer numbers ("1.5", "2.5") fire the right entry.
  // Falls back to flooring the number as a 1-based ordinal when the list
  // is somehow unavailable (e.g. unit-test invocation without context).
  const m = prompt.match(/\b(?:fire|go|trigger)\s+cue\s+([\d.]+)/i);
  if (!m) return null;
  const found = findCueByNumber(m[1]);
  if (found) return [{ op: 'cue.fire', index: found.idx }];
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  return [{ op: 'cue.fire', index: Math.max(0, Math.floor(n) - 1) }];
};

/** "duplicate scene 1 to slot 5" / "duplicate slot 1 → 5" */
const duplicateSlotMatcher: Matcher = (prompt) => {
  const m = prompt.match(/duplicate\s+(?:scene|slot)\s*(\d+)\s*(?:->|→|to|into)\s*(?:slot\s*)?(\d+)/i);
  if (!m) return null;
  const from = parseInt(m[1], 10);
  const to = parseInt(m[2], 10);
  if (from < 0 || from > 99 || to < 1 || to > 99) return null;
  return [{ op: 'library.duplicateSlot', from, to }];
};

/** "rename scene 5 to Verse 2" / "rename slot 12 'Bridge'" */
const renameSlotMatcher: Matcher = (prompt) => {
  const m = prompt.match(/rename\s+(?:scene|slot)\s*(\d+)\s+(?:to|as)?\s*['"]?([^'"]+?)['"]?\s*$/i);
  if (!m) return null;
  const slot = parseInt(m[1], 10);
  if (slot < 0 || slot > 99) return null;
  return [{ op: 'library.renameSlot', slot, name: m[2].trim() }];
};

/** "recall scene 5" / "load slot 12" / "go to scene 7" */
const recallSlotMatcher: Matcher = (prompt) => {
  const m = prompt.match(/^(?:recall|load|go\s+to)\s+(?:scene|slot)\s*(\d+)\s*$/i);
  if (!m) return null;
  const slot = parseInt(m[1], 10);
  if (slot < 0 || slot > 99) return null;
  return [{ op: 'library.recallSlot', slot }];
};

/** "save current as slot 5" / "save scene as slot 12 'Bridge'" */
const saveSlotMatcher: Matcher = (prompt) => {
  const m = prompt.match(/save\s+(?:current|scene)?\s*(?:as|to)\s+slot\s*(\d+)\s*(?:['"]([^'"]+)['"])?\s*$/i);
  if (!m) return null;
  const slot = parseInt(m[1], 10);
  if (slot < 0 || slot > 99) return null;
  return [{ op: 'library.saveToSlot', slot, ...(m[2] ? { name: m[2] } : {}) }];
};

// ---------------------------------------------------------------------------
// Matcher registry. Order matters — more specific patterns first so they
// don't get shadowed by broader ones (e.g., faderMatcher catches "X to -10
// dB" so the dB-suffix branch in compressMatcher needs to run first).
// ---------------------------------------------------------------------------

const MATCHERS: Matcher[] = [
  // Library + cue ops first — they own dedicated noun ("scene"/"slot"/"cue")
  // verbs, so getting them in early prevents broader matchers (like
  // renameMatcher's quote-suffix pattern) from grabbing the prompt.
  duplicateSlotMatcher,
  deleteSlotMatcher,
  renameSlotMatcher,
  recallSlotMatcher,
  saveSlotMatcher,
  cueAddMatcher,
  cueDeleteMatcher,
  cueSkipMatcher,
  cueRenameMatcher,
  cuePointToSceneMatcher,
  fireCueMatcher,

  // Role assignment ("make ch 1-2 vocal channels") must run BEFORE
  // renameMatcher so it can claim the prompt before the more general
  // "rename ch X to <free text>" pattern grabs it. The role matcher only
  // fires when the trailing word maps to a known role; if it doesn't,
  // renameMatcher gets its turn next.
  //
  // The list form ("channels 4-7 should be kick, snare, hat, tom") MUST
  // come before the single-role form, otherwise the single-role pattern
  // would try to match the entire comma-list as one giant role name and
  // bail out, leaving the prompt unmatched.
  roleListAssignMatcher,
  roleAssignMatcher,

  // FX rack and bus→matrix sends — own their own nouns ("FX 1", "matrix"),
  // so they slot in cleanly here.
  fxRackMatcher,
  busToMatrixMatcher,
  // Bare on/off toggles for EQ/comp/gate — must sit before the corresponding
  // parameter matchers (compressMatcher / gateMatcher / eqShapeMatcher) only
  // if the parameter form would be a strict superset of the toggle form.
  // In practice the toggle pattern is so specific (the verb dictionary
  // explicitly demands "on" / "off") that it doesn't overlap with the
  // parameter forms — the parameter forms always carry numeric tokens.
  procToggleMatcher,

  // Naming surfaces — DCA / Matrix / Main reach for the "name X to Y"
  // pattern that the more-generic channel rename also uses. Run before
  // renameMatcher / faderMatcher so they capture their respective
  // nouns before the broader matchers see the dB / quote-suffix tokens.
  dcaNameMatcher,
  matrixMatcher,
  mainMatcher,

  // Processing — must come before generic fader matcher to avoid the dB
  // suffix in "compress at -20 dB" being interpreted as a fader target.
  compressMatcher,
  gateMatcher,
  eqShapeMatcher,
  hpfMatcher,
  phantomMatcher,
  // Pan + polarity slot in here too — they own the "left/right" and
  // "phase/polarity/Ø" verbs, but "pan ch 5 to 25 right" mentions a number
  // the fader matcher could otherwise grab. Earlier wins.
  panMatcher,
  polarityMatcher,
  trimMatcher,

  // Sends use their own dB → channel send pattern, not the global fader.
  sendMatcher,

  renameMatcher,
  patchMatcher,
  // Group teardown ("remove drums from DCA 1") must precede the assignment
  // matchers so the "remove" verb fires first — otherwise the dca/MG
  // assignment matchers would see "remove drums from DCA 1" and bail out
  // (their "put|assign|add|set" verb dictionary doesn't include "remove",
  // but the trailing "DCA 1" still parses, so a defensive ordering
  // guarantees nothing slips through).
  unassignFromGroupMatcher,
  // Mute-group master toggle ("engage mute group 3") competes with the
  // mute-group assignment matcher for the "mute group N" tail token; run
  // earlier so its verb-pattern wins on intent prompts that don't have a
  // selector clause.
  muteGroupActivateMatcher,
  muteGroupMatcher,
  dcaMatcher,
  // Automix master comes after the routing-ish matchers so it doesn't try
  // to claim sub-clauses of compound prompts that reference automix in
  // passing.
  automixMatcher,
  faderMatcher,
  colorMatcher,
  muteMatcher,
];

// ===========================================================================
// Public entry point
// ===========================================================================

/**
 * Try every matcher in order against every comma/and-separated clause; emit
 * the union of every match as a single plan. Returns null when nothing
 * matched, so callers can surface a friendly "I didn't understand" hint.
 *
 * The optional `cueList` lets cue-by-number matchers (`delete cue 1.5`,
 * `skip cue 3`) resolve the operator-typed number to the cue's stable
 * `id`. We stash it in module scope so the existing per-clause matcher
 * loop doesn't have to thread context through every signature.
 */
export function planFromRules(
  prompt: string,
  scene: Scene,
  cueList?: CueList
): AgentPlan | null {
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  _activeCueList = cueList ?? null;

  const clauses = clauseSplit(trimmed);
  const allOps: AgentOp[] = [];
  // Track the subject of the most recent successful clause so a later
  // clause's pronoun ("them", "those", "it") can refer back to it. This is
  // what makes "color drums red and put them on dca 1" parse correctly.
  let lastSubject: string | null = null;

  for (const clause of clauses) {
    if (!clause) continue;
    const resolved = resolvePronouns(clause, lastSubject);
    for (const m of MATCHERS) {
      const ops = m(resolved, scene);
      if (ops && ops.length > 0) {
        allOps.push(...ops);
        const subject = extractSubject(resolved);
        if (subject) lastSubject = subject;
        break; // one matcher per clause — first hit wins
      }
    }
  }

  if (allOps.length === 0) return null;
  const steps: AgentStep[] = allOps.map((op) => ({ op, summary: describeOp(op, scene) }));
  return {
    note: clauses.length > 1
      ? `Parsed ${clauses.length} clauses with the rules engine — no LLM was called.`
      : 'Parsed locally with the rules engine — no LLM was called.',
    source: 'rules',
    steps,
  };
}
