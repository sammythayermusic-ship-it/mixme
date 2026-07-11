// Catalog of every command pattern the rules engine actually parses. The
// catalog is the single source of truth for the chat composer's live
// autocomplete AND the "What can the agent do?" reference drawer — both
// surfaces read from this file, so the help text and the inline
// suggestions can never drift from what the parser will accept.
//
// Each entry has:
//   - category: bucket label shown in the reference drawer
//   - template: the user-facing prompt with `_` for fillable blanks. The
//     autocomplete drops the literal "_" tokens into the textarea so the
//     engineer can tab/click between them, the same way Logic / Pro Tools
//     templated key commands work.
//   - example: a fully-realized version of the template — what the engineer
//     sees in the reference panel as a "this works as-is" sample.
//   - description: one-line "what this does" tooltip.
//   - keywords: extra tokens to match against during autocomplete that
//     aren't in the template itself ("comp" should match the "compress"
//     entry; "verb" should match "FX rack hall" because "verb" is what
//     engineers say for reverb).
//
// Adding a new matcher to rules.ts? Drop a corresponding entry here so the
// engineer can discover it from the chat. There's no auto-discovery — the
// patterns in rules.ts are too varied (regex, ordering-sensitive) to scrape
// reliably, so the catalog is hand-maintained.

export type CatalogCategory =
  | 'Channels'
  | 'Roles'
  | 'Sends'
  | 'Processing'
  | 'Preamp'
  | 'Routing'
  | 'Groups'
  | 'Main / Matrix / DCA'
  | 'FX Rack'
  | 'Scenes'
  | 'Cues'
  | 'Automix';

export interface CatalogEntry {
  category: CatalogCategory;
  template: string;
  example: string;
  description: string;
  keywords?: string[];
}

export const COMMAND_CATALOG: ReadonlyArray<CatalogEntry> = [
  // ===== Channels — name / color / mute / fader / pan ======================
  {
    category: 'Channels',
    template: 'rename ch _ to _',
    example: 'rename ch 5 to "Lead Vox"',
    description: 'Set a single channel\'s scribble-strip name.',
    keywords: ['name', 'label'],
  },
  {
    category: 'Channels',
    template: 'color _ _',
    example: 'color drums red',
    description: 'Set channel color. Accepts role names (drums, vocals, bass, …) or raw indices (ch 1-8).',
    keywords: ['paint', 'tag', 'stripe'],
  },
  {
    category: 'Channels',
    template: 'mute _',
    example: 'mute channels 17-32',
    description: 'Mute a selection of channels / aux / FX returns / buses.',
    keywords: ['silence', 'kill'],
  },
  {
    category: 'Channels',
    template: 'unmute _',
    example: 'unmute the kick',
    description: 'Un-mute a selection.',
    keywords: ['enable'],
  },
  {
    category: 'Channels',
    template: 'fader on _ to _ dB',
    example: 'fader on bass to -6 dB',
    description: 'Set fader level in dB. -∞ for off, 0 for unity, +10 max.',
    keywords: ['level', 'volume', 'gain', 'fader'],
  },
  {
    category: 'Channels',
    template: 'pan ch _ _ _',
    example: 'pan ch 5 left 30',
    description: 'Pan a channel left / right by a percentage (0-100).',
    keywords: ['pan', 'image', 'spread'],
  },

  // ===== Role assignment — single + list ===================================
  {
    category: 'Roles',
    template: 'make ch _ a _',
    example: 'make ch 5 a kick',
    description: 'Tag a single channel with a role name + matching color.',
    keywords: ['kick', 'snare', 'vocal', 'bass', 'guitar', 'role', 'template'],
  },
  {
    category: 'Roles',
    template: 'make channels _ _ channels',
    example: 'make channels 1-2 vocal channels',
    description: 'Tag multiple channels with the same role (numbers them 1, 2, …).',
    keywords: ['vocal', 'channel', 'group'],
  },
  {
    category: 'Roles',
    template: 'channels _ should be _, _, _, _',
    example: 'channels 4-7 should be kick, snare, hat, tom',
    description: 'Positionally assign different roles to a contiguous range.',
    keywords: ['list', 'multiple', 'kit'],
  },
  {
    category: 'Roles',
    template: 'channels _ are _',
    example: 'channels 5-8 are bgvs',
    description: 'Passive form — same as "make channels _ _".',
  },

  // ===== Sends — channel→bus, bus→matrix, FX ===============================
  {
    category: 'Sends',
    template: 'send _ to bus _ at _ dB',
    example: 'send drums to bus 5 at -10 dB',
    description: 'Enable a send and set its level. Selector can be roles or indices.',
    keywords: ['mix', 'monitor', 'iem', 'send'],
  },
  {
    category: 'Sends',
    template: 'send _ to fx _ at _ dB',
    example: 'send vocals to fx 1 at -6 dB',
    description: 'Send to FX rack — uses the last 4 buses by convention.',
    keywords: ['effect', 'reverb', 'delay'],
  },
  {
    category: 'Sends',
    template: 'send bus _ to matrix _ at _ dB',
    example: 'send bus 1 to matrix 3 at -10 dB',
    description: 'Bus → matrix output sends.',
    keywords: ['matrix', 'mtx', 'output'],
  },

  // ===== Processing — EQ / comp / gate / HPF ===============================
  {
    category: 'Processing',
    template: 'compress _ at _:1',
    example: 'compress the kick at 4:1',
    description: 'Comp ratio — accepts "thr -X dB", "X ms attack", "Y ms release".',
    keywords: ['comp', 'compressor', 'dyn', 'dynamics'],
  },
  {
    category: 'Processing',
    template: 'compress _ at _:1 with _ ms attack',
    example: 'compress lead vocal at 3:1 with 30 ms attack',
    description: 'Compressor with attack time.',
  },
  {
    category: 'Processing',
    template: 'gate _ at _ dB',
    example: 'gate the kick at -45 dB',
    description: 'Gate threshold. Add "X ms attack/hold/release" for time controls.',
    keywords: ['gate', 'noise', 'threshold'],
  },
  {
    category: 'Processing',
    template: 'boost the lows on _',
    example: 'boost the lows on bass',
    description: 'EQ shelf — try "lows", "low mids", "high mids", "highs".',
    keywords: ['eq', 'bass', 'low', 'shelf', 'boost'],
  },
  {
    category: 'Processing',
    template: 'cut the lows on _',
    example: 'cut the lows on guitars',
    description: 'EQ shelf cut.',
    keywords: ['eq', 'cut'],
  },
  {
    category: 'Processing',
    template: 'HPF on _ at _ Hz',
    example: 'HPF on kick at 80 Hz',
    description: 'High-pass filter. "off HPF on _" disables.',
    keywords: ['hpf', 'highpass', 'lowcut', 'rumble'],
  },
  {
    category: 'Processing',
    template: 'turn off EQ on _',
    example: 'turn off EQ on bass',
    description: 'Bypass EQ. Works with comp / gate too.',
    keywords: ['bypass', 'disable', 'off'],
  },
  {
    category: 'Processing',
    template: 'enable comp on _',
    example: 'enable comp on the kick',
    description: 'Engage compressor. Also accepts "engage", "turn on".',
    keywords: ['enable', 'engage', 'on'],
  },

  // ===== Preamp — phantom / polarity / trim ================================
  {
    category: 'Preamp',
    template: 'phantom on _',
    example: 'phantom on ch 1-4',
    description: '+48V phantom power. "phantom off _" disables.',
    keywords: ['48v', 'phantom', 'condenser'],
  },
  {
    category: 'Preamp',
    template: 'flip polarity on _',
    example: 'flip polarity on snare bottom',
    description: 'Polarity invert (Ø). Also "invert phase on _".',
    keywords: ['phase', 'polarity', 'invert', 'ø'],
  },
  {
    category: 'Preamp',
    template: 'trim _ to _ dB',
    example: 'trim ch 5 to +6 dB',
    description: 'Channel trim / preamp gain (-18 to +18 dB).',
    keywords: ['gain', 'trim', 'preamp'],
  },

  // ===== Routing — input source / patch ====================================
  {
    category: 'Routing',
    template: 'patch ch _ to _',
    example: 'patch ch 5 to LOC 12',
    description: 'Set channel input source — LOC 1-32, A50A, A50B, CARD.',
    keywords: ['source', 'patch', 'input', 'route'],
  },

  // ===== Groups — DCA + mute group =========================================
  {
    category: 'Groups',
    template: 'put _ on DCA _',
    example: 'put drums on DCA 1',
    description: 'Assign channels to a DCA. Also "assign", "add".',
    keywords: ['dca', 'group'],
  },
  {
    category: 'Groups',
    template: 'remove _ from DCA _',
    example: 'remove drums from DCA 1',
    description: 'Un-assign from a DCA.',
    keywords: ['dca', 'unassign'],
  },
  {
    category: 'Groups',
    template: 'put _ on mute group _',
    example: 'put vocals on mute group 3',
    description: 'Assign to a mute group (1-6).',
    keywords: ['mute group', 'mg', 'group'],
  },
  {
    category: 'Groups',
    template: 'engage mute group _',
    example: 'engage mute group 3',
    description: 'Activate a mute group master.',
    keywords: ['mute group', 'master'],
  },
  {
    category: 'Groups',
    template: 'name DCA _ _',
    example: 'name DCA 1 "Drums"',
    description: 'Label a DCA.',
    keywords: ['dca', 'name', 'label'],
  },

  // ===== Main / Matrix / DCA ==============================================
  {
    category: 'Main / Matrix / DCA',
    template: 'main fader to _ dB',
    example: 'main fader to 0 dB',
    description: 'Main LR fader.',
    keywords: ['main', 'master', 'lr'],
  },
  {
    category: 'Main / Matrix / DCA',
    template: 'mute main',
    example: 'mute main',
    description: 'Mute the Main LR.',
  },
  {
    category: 'Main / Matrix / DCA',
    template: 'matrix _ fader to _ dB',
    example: 'matrix 1 fader to -3 dB',
    description: 'Matrix output fader.',
    keywords: ['matrix', 'mtx'],
  },
  {
    category: 'Main / Matrix / DCA',
    template: 'DCA _ fader to _ dB',
    example: 'DCA 2 fader to -6 dB',
    description: 'DCA fader.',
    keywords: ['dca'],
  },

  // ===== FX Rack — type / clear ============================================
  {
    category: 'FX Rack',
    template: 'set FX _ to _',
    example: 'set FX 1 to plate',
    description: 'Load an algorithm. Accepts "hall", "plate", "delay", "chorus", "flanger", and more.',
    keywords: ['fx', 'effect', 'algorithm', 'reverb', 'delay'],
  },
  {
    category: 'FX Rack',
    template: 'load _ in FX _',
    example: 'load hall reverb in FX 2',
    description: 'Same as above, name-first form.',
  },
  {
    category: 'FX Rack',
    template: 'clear FX _',
    example: 'clear FX 5',
    description: 'Set the slot to OFF.',
    keywords: ['empty', 'disable'],
  },

  // ===== Scenes / library ==================================================
  {
    category: 'Scenes',
    template: 'save current as slot _',
    example: 'save current as slot 5',
    description: 'Snapshot the live edit buffer to a library slot.',
    keywords: ['save', 'snapshot', 'store'],
  },
  {
    category: 'Scenes',
    template: 'save current as slot _ "_"',
    example: 'save current as slot 5 "Verse"',
    description: 'Snapshot with a name.',
  },
  {
    category: 'Scenes',
    template: 'recall scene _',
    example: 'recall scene 3',
    description: 'Recall a slot into the live buffer (honoring active safes).',
    keywords: ['load', 'restore', 'go to'],
  },
  {
    category: 'Scenes',
    template: 'duplicate scene _ to slot _',
    example: 'duplicate scene 1 to slot 5',
    description: 'Copy a slot to another empty slot.',
    keywords: ['copy', 'dup'],
  },
  {
    category: 'Scenes',
    template: 'rename slot _ "_"',
    example: 'rename slot 4 "Verse"',
    description: 'Change a slot\'s name.',
  },
  {
    category: 'Scenes',
    template: 'delete scene _',
    example: 'delete scene 7',
    description: 'Erase a library slot. Slot 0 (init) is protected.',
    keywords: ['clear', 'remove', 'erase'],
  },

  // ===== Cues =============================================================
  {
    category: 'Cues',
    template: 'add cue _ "_"',
    example: 'add cue 1.5 "Verse"',
    description: 'Append a cue with optional number + name.',
    keywords: ['create', 'new', 'insert'],
  },
  {
    category: 'Cues',
    template: 'rename cue _ to "_"',
    example: 'rename cue 3 to "Outro"',
    description: 'Change a cue label.',
    keywords: ['name', 'label'],
  },
  {
    category: 'Cues',
    template: 'point cue _ to scene _',
    example: 'point cue 2 to scene 5',
    description: 'Re-target a cue\'s bound scene slot.',
    keywords: ['link', 'aim', 'set'],
  },
  {
    category: 'Cues',
    template: 'skip cue _',
    example: 'skip cue 4',
    description: 'Mark a cue skipped — GO will pass over it.',
  },
  {
    category: 'Cues',
    template: 'unskip cue _',
    example: 'unskip cue 4',
    description: 'Re-enable a skipped cue.',
  },
  {
    category: 'Cues',
    template: 'delete cue _',
    example: 'delete cue 1.5',
    description: 'Remove a cue from the list.',
    keywords: ['remove'],
  },
  {
    category: 'Cues',
    template: 'fire cue _',
    example: 'fire cue 2.5',
    description: 'Trigger a cue\'s scene recall right now.',
    keywords: ['go', 'trigger', 'play'],
  },

  // ===== Automix ==========================================================
  {
    category: 'Automix',
    template: 'enable automix',
    example: 'enable automix',
    description: 'Master automix on/off — "disable automix" turns it off.',
    keywords: ['automix', 'amix'],
  },
];

export const CATALOG_CATEGORIES: ReadonlyArray<CatalogCategory> = [
  'Channels',
  'Roles',
  'Sends',
  'Processing',
  'Preamp',
  'Routing',
  'Groups',
  'Main / Matrix / DCA',
  'FX Rack',
  'Scenes',
  'Cues',
  'Automix',
];

/**
 * Score a catalog entry against a free-text query for the autocomplete
 * dropdown. Returns 0 when nothing matches, higher when it's a stronger
 * hit. Pure of side effects so it's straightforward to unit-test if we
 * ever want to.
 *
 * Scoring heuristic:
 *   - Empty query → all entries score 1 (so the dropdown shows EVERYTHING
 *     when the textarea is empty, alphabetised by category in the caller).
 *   - Query is a substring of `template` → +5 (strong)
 *   - Query is a substring of `category` → +3
 *   - Query is a prefix of any keyword → +2
 *   - Query is a substring of `example` → +1
 * Scores stack so a query matching multiple fields ranks higher.
 */
export function scoreCatalogEntry(entry: CatalogEntry, query: string): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 1;
  let score = 0;
  const tpl = entry.template.toLowerCase();
  const cat = entry.category.toLowerCase();
  const ex = entry.example.toLowerCase();
  if (tpl.includes(q)) score += 5;
  if (cat.includes(q)) score += 3;
  if (ex.includes(q)) score += 1;
  if (entry.keywords) {
    for (const k of entry.keywords) {
      if (k.toLowerCase().startsWith(q) || q.startsWith(k.toLowerCase())) {
        score += 2;
        break;
      }
    }
  }
  return score;
}

/**
 * Filter + rank the catalog for live autocomplete. Returns at most `limit`
 * entries scored against `query`, with the highest-scoring first. Equal
 * scores preserve catalog order (so categories cluster naturally).
 */
export function filterCatalog(query: string, limit = 8): CatalogEntry[] {
  const scored = COMMAND_CATALOG.map((entry, idx) => ({
    entry,
    idx,
    score: scoreCatalogEntry(entry, query),
  })).filter((s) => s.score > 0);
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, limit).map((s) => s.entry);
}

/** Group every entry by category for the reference drawer. Categories
 *  appear in CATALOG_CATEGORIES order. */
export function catalogByCategory(): Array<{ category: CatalogCategory; entries: CatalogEntry[] }> {
  return CATALOG_CATEGORIES.map((category) => ({
    category,
    entries: COMMAND_CATALOG.filter((e) => e.category === category),
  })).filter((g) => g.entries.length > 0);
}
