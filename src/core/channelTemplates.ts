// Channel templates — curated, role-based scribble-strip presets.
//
// Live-sound engineers repeatedly stand up similar channel layouts: a rock
// band patch (kick / snare / hat / toms / OH / bass / guitar / keys / vox),
// a worship-band layout, a speaker/podium rig, theatre body packs, and so
// on. Without templates, every show starts the same way — manually typing
// "Kick In" into channel 1, picking red, hitting tab, typing "Kick Out",
// picking red again… Templates collapse that into a single click.
//
// Scope of a template:
//   - scribble strip ONLY: name + color (and optionally icon)
//   - never touches fader, EQ, dynamics, gates, sends, etc.
//
// That bound is deliberate. EQ and dynamics belong in the *snippet* library
// where the operator captures their own signature settings; templates
// generically label "channel 1 is the kick drum" without making any
// audio-shaping choices for the engineer.
//
// Templates are pure data — no React, no store coupling — so they're easy
// to extend with a new preset by appending another entry below.

import type { ColorCode } from '../types/scene';

/** A single channel slot within a template. Offset is 0-based from startIndex. */
export interface ChannelTemplateSlot {
  /** 0-based offset from the template's starting channel. */
  offset: number;
  /** Up-to-12-char scribble strip label. */
  name: string;
  /** Channel color (matches the M32R color palette). */
  color: ColorCode;
  /** Optional M32R channel icon index (1..74). Omit to leave the icon untouched. */
  icon?: number;
}

export interface ChannelTemplate {
  /** Stable id used by the store action and the picker UI. */
  id: string;
  /** Short, glanceable label shown in the picker. */
  name: string;
  /** One-line description of the use case. */
  description: string;
  /** Suggested starting channel (1..32). The picker pre-populates this; user can override. */
  defaultStart: number;
  /** Total span (count of channels covered). Used to validate startIndex. */
  span: number;
  /** Ordered slot list. `offset` should run 0..span-1 with no gaps. */
  slots: ChannelTemplateSlot[];
}

// ---------------------------------------------------------------------------
// Built-in template library
// ---------------------------------------------------------------------------
//
// Color conventions follow common live-sound tradition:
//   RD  drums (heavy hits — kick, snare, toms)
//   YE  cymbals / hi-hat / OH percussion
//   CY  overheads / room mics
//   MG  bass guitar / low end
//   GN  guitars (acoustic + electric)
//   BL  keyboards / synths / podium / lavs
//   WH  lead vocals / featured mics
//   WHi backing vocals / tracks (lighter intensity)
//
// Icons are deliberately omitted for now — leaving them at the channel's
// existing value preserves whatever the engineer has configured. A future
// pass can add curated icon picks once we have a labeled M32R icon table.

const ROCK_BAND: ChannelTemplate = {
  id: 'rock-band',
  name: 'Rock Band (16 ch)',
  description: 'Full kit + bass + 2 guitars + stereo keys.',
  defaultStart: 1,
  span: 16,
  slots: [
    { offset: 0, name: 'Kick In', color: 'RD' },
    { offset: 1, name: 'Kick Out', color: 'RD' },
    { offset: 2, name: 'Snare T', color: 'RD' },
    { offset: 3, name: 'Snare B', color: 'RD' },
    { offset: 4, name: 'Hat', color: 'YE' },
    { offset: 5, name: 'Tom 1', color: 'YE' },
    { offset: 6, name: 'Tom 2', color: 'YE' },
    { offset: 7, name: 'Floor', color: 'YE' },
    { offset: 8, name: 'OH L', color: 'CY' },
    { offset: 9, name: 'OH R', color: 'CY' },
    { offset: 10, name: 'Bass DI', color: 'MG' },
    { offset: 11, name: 'Bass Mic', color: 'MG' },
    { offset: 12, name: 'Gtr 1', color: 'GN' },
    { offset: 13, name: 'Gtr 2', color: 'GN' },
    { offset: 14, name: 'Keys L', color: 'BL' },
    { offset: 15, name: 'Keys R', color: 'BL' },
  ],
};

const WORSHIP_BAND: ChannelTemplate = {
  id: 'worship-band',
  name: 'Worship Band (24 ch)',
  description: 'Drums + rhythm section + tracks + 5 vocals.',
  defaultStart: 1,
  span: 24,
  slots: [
    { offset: 0, name: 'Kick', color: 'RD' },
    { offset: 1, name: 'Snare', color: 'RD' },
    { offset: 2, name: 'Hat', color: 'YE' },
    { offset: 3, name: 'Tom', color: 'YE' },
    { offset: 4, name: 'OH L', color: 'CY' },
    { offset: 5, name: 'OH R', color: 'CY' },
    { offset: 6, name: 'Bass', color: 'MG' },
    { offset: 7, name: 'AcGtr', color: 'GN' },
    { offset: 8, name: 'ElecGtr', color: 'GN' },
    { offset: 9, name: 'Keys L', color: 'BL' },
    { offset: 10, name: 'Keys R', color: 'BL' },
    { offset: 11, name: 'Click', color: 'WHi' },
    { offset: 12, name: 'Tracks L', color: 'WH' },
    { offset: 13, name: 'Tracks R', color: 'WH' },
    { offset: 14, name: 'V Lead', color: 'WH' },
    { offset: 15, name: 'V Lead 2', color: 'WH' },
    { offset: 16, name: 'BGV 1', color: 'WHi' },
    { offset: 17, name: 'BGV 2', color: 'WHi' },
    { offset: 18, name: 'BGV 3', color: 'WHi' },
    { offset: 19, name: 'Pastor', color: 'BL' },
    { offset: 20, name: 'Wireless', color: 'CY' },
    { offset: 21, name: 'Aux In', color: 'OFFi' },
    { offset: 22, name: 'Tlk Mic', color: 'OFFi' },
    { offset: 23, name: 'Spare', color: 'OFFi' },
  ],
};

const ACOUSTIC_TRIO: ChannelTemplate = {
  id: 'acoustic-trio',
  name: 'Acoustic Trio (8 ch)',
  description: 'Vox + BGV + acoustic + cajon + bass + click + stereo tracks.',
  defaultStart: 1,
  span: 8,
  slots: [
    { offset: 0, name: 'Lead Vox', color: 'WH' },
    { offset: 1, name: 'BGV', color: 'WH' },
    { offset: 2, name: 'Acoustic', color: 'GN' },
    { offset: 3, name: 'Cajon', color: 'RD' },
    { offset: 4, name: 'Bass', color: 'MG' },
    { offset: 5, name: 'Click', color: 'WHi' },
    { offset: 6, name: 'Tracks L', color: 'BL' },
    { offset: 7, name: 'Tracks R', color: 'BL' },
  ],
};

const SPEAKER_PODIUM: ChannelTemplate = {
  id: 'speaker-podium',
  name: 'Speaker / Podium (4 ch)',
  description: 'Pulpit mic + lapel + 2 hand-held wireless.',
  defaultStart: 1,
  span: 4,
  slots: [
    { offset: 0, name: 'Pulpit', color: 'BL' },
    { offset: 1, name: 'Lapel', color: 'BL' },
    { offset: 2, name: 'Wireless 1', color: 'CY' },
    { offset: 3, name: 'Wireless 2', color: 'CY' },
  ],
};

const THEATRE_LAVS: ChannelTemplate = {
  id: 'theatre-lavs',
  name: 'Theatre Lavs (16 ch)',
  description: '16 wireless body-pack channels, alternating CY / WH.',
  defaultStart: 1,
  span: 16,
  slots: Array.from({ length: 16 }, (_, i) => ({
    offset: i,
    name: `Lav ${String(i + 1).padStart(2, '0')}`,
    color: (i % 2 === 0 ? 'CY' : 'WH') as ColorCode,
  })),
};

const DJ_SET: ChannelTemplate = {
  id: 'dj-set',
  name: 'DJ Set (4 ch)',
  description: 'Stereo DJ feed + 2 hand-held mics.',
  defaultStart: 1,
  span: 4,
  slots: [
    { offset: 0, name: 'DJ L', color: 'BL' },
    { offset: 1, name: 'DJ R', color: 'BL' },
    { offset: 2, name: 'Mic 1', color: 'RD' },
    { offset: 3, name: 'Mic 2', color: 'RD' },
  ],
};

const RESET_CLEAR: ChannelTemplate = {
  id: 'reset-clear',
  name: 'Clear Labels (32 ch)',
  description: 'Wipe scribble strip names and color back to OFF — useful when starting fresh.',
  defaultStart: 1,
  span: 32,
  slots: Array.from({ length: 32 }, (_, i) => ({
    offset: i,
    name: '',
    color: 'OFF' as ColorCode,
  })),
};

/** Ordered list of built-in templates surfaced in the picker. */
export const CHANNEL_TEMPLATES: ChannelTemplate[] = [
  ROCK_BAND,
  WORSHIP_BAND,
  ACOUSTIC_TRIO,
  SPEAKER_PODIUM,
  THEATRE_LAVS,
  DJ_SET,
  RESET_CLEAR,
];

/** Look up a template by id; returns undefined if not found. */
export function findTemplate(id: string): ChannelTemplate | undefined {
  return CHANNEL_TEMPLATES.find((t) => t.id === id);
}

/**
 * Maximum legal start index for a template — past this, the template would
 * overrun channel 32 and the trailing slots would be silently dropped.
 * Returns 1 if the template is wider than 32 channels (it'd never fit).
 */
export function maxStartFor(template: ChannelTemplate): number {
  return Math.max(1, 32 - template.span + 1);
}
