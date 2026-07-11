// FX rack parameter schemas.
//
// The M32R / X32 stores up to 64 raw float parameters per FX slot, but their
// meaning depends on `fxRack.type`. The console UI presents named, range-aware
// controls per FX type — we mirror that here.
//
// This registry is intentionally non-exhaustive: it covers the FX types the
// average user touches (reverbs, delays, modulations, EQs, dynamics, amp sims).
// Anything not in the registry falls back to generic P1..P8 sliders so we never
// hide data — we just don't pretty-print it.
//
// Param `unit` is for display only; the actual value stored on disk is the
// normalized float as we receive it from the parser. Min/max/step are clamps
// applied in the editor — they don't affect import/export.
//
// References: unofficial X32/M32 OSC protocol manual, M32R user manual.

import type { FxType } from '../types/scene';

export interface FxParamSpec {
  /** Index into FxRack.params (0-based). */
  index: number;
  /** Human-readable label shown in the UI. */
  label: string;
  /** Inclusive lower bound. */
  min: number;
  /** Inclusive upper bound. */
  max: number;
  /** Slider granularity. Defaults to (max - min) / 100. */
  step?: number;
  /** Display unit suffix ("dB", "ms", "%", "Hz"). */
  unit?: string;
  /** Optional list of enum-like labels — when provided, value is rounded to nearest index. */
  choices?: string[];
}

export interface FxSchema {
  /** Display name for the FX category line in the UI. */
  display: string;
  /** Short summary (helps the user recognize what this FX does). */
  desc: string;
  /** Ordered parameter list — usually 6..10 entries. */
  params: FxParamSpec[];
}

// ---------------------------------------------------------------------------
// Common reverb shape — most large/small/plate reverbs share the same first 6
// parameters per the X32 manual. We reuse a builder so adding new reverb
// flavors stays one-liners.
// ---------------------------------------------------------------------------

function reverbSpec(display: string, desc: string): FxSchema {
  return {
    display,
    desc,
    params: [
      { index: 0, label: 'Pre-delay', min: 0, max: 200, step: 1, unit: 'ms' },
      { index: 1, label: 'Decay', min: 0.1, max: 60, step: 0.1, unit: 's' },
      { index: 2, label: 'Size', min: 0, max: 100, step: 1, unit: '%' },
      { index: 3, label: 'Damping', min: 0, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Diffusion', min: 0, max: 100, step: 1, unit: '%' },
      { index: 5, label: 'Low Cut', min: 20, max: 1000, step: 5, unit: 'Hz' },
      { index: 6, label: 'High Cut', min: 1000, max: 20000, step: 100, unit: 'Hz' },
      { index: 7, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  };
}

function delaySpec(display: string, desc: string, taps: number): FxSchema {
  const params: FxParamSpec[] = [
    { index: 0, label: 'Time L', min: 0, max: 3000, step: 1, unit: 'ms' },
    { index: 1, label: 'Time R', min: 0, max: 3000, step: 1, unit: 'ms' },
    { index: 2, label: 'Feedback L', min: 0, max: 100, step: 1, unit: '%' },
    { index: 3, label: 'Feedback R', min: 0, max: 100, step: 1, unit: '%' },
    { index: 4, label: 'Crossfeed', min: 0, max: 100, step: 1, unit: '%' },
    { index: 5, label: 'High Cut', min: 1000, max: 20000, step: 100, unit: 'Hz' },
    { index: 6, label: 'Low Cut', min: 20, max: 1000, step: 5, unit: 'Hz' },
    { index: 7, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
  ];
  if (taps > 2) {
    for (let i = 2; i < taps; i++) {
      params.push({
        index: 7 + i,
        label: `Tap ${i + 1} time`,
        min: 0,
        max: 3000,
        step: 1,
        unit: 'ms',
      });
    }
  }
  return { display, desc, params };
}

// ---------------------------------------------------------------------------
// Schema registry
// ---------------------------------------------------------------------------

export const FX_SCHEMAS: Partial<Record<FxType, FxSchema>> = {
  HALL: reverbSpec('Hall Reverb', 'Lush, large-space reverb. Defaults to a concert hall.'),
  AMBI: reverbSpec('Ambience', 'Short, dense early reflections — adds room without smear.'),
  RPLT: reverbSpec('Rich Plate', 'Bright metal-plate reverb with extended decay.'),
  ROOM: reverbSpec('Room', 'Mid-sized natural room reverb.'),
  CHAM: reverbSpec('Chamber', 'Echo-chamber emulation, smooth and forward.'),
  PLAT: reverbSpec('Plate', 'Classic studio plate — bright, fast diffusion.'),
  VREV: reverbSpec('Vintage Reverb', 'Lexicon-style 1980s reverb — characterful tail.'),
  VRM:  reverbSpec('Vintage Room', 'Classic 1980s digital room reverb.'),
  GATE: {
    display: 'Gated Reverb',
    desc: 'Reverb with abrupt envelope gate — 80s drum sound.',
    params: [
      { index: 0, label: 'Pre-delay', min: 0, max: 200, step: 1, unit: 'ms' },
      { index: 1, label: 'Decay', min: 0.1, max: 4, step: 0.05, unit: 's' },
      { index: 2, label: 'Size', min: 0, max: 100, step: 1, unit: '%' },
      { index: 3, label: 'Gate Time', min: 5, max: 1000, step: 1, unit: 'ms' },
      { index: 4, label: 'Damping', min: 0, max: 100, step: 1, unit: '%' },
      { index: 5, label: 'Diffusion', min: 0, max: 100, step: 1, unit: '%' },
      { index: 6, label: 'High Cut', min: 1000, max: 20000, step: 100, unit: 'Hz' },
      { index: 7, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  RVRS: {
    display: 'Reverse Reverb',
    desc: 'Tail builds backward — useful for risers and effects.',
    params: [
      { index: 0, label: 'Pre-delay', min: 0, max: 200, step: 1, unit: 'ms' },
      { index: 1, label: 'Decay', min: 0.1, max: 4, step: 0.05, unit: 's' },
      { index: 2, label: 'Reverse Time', min: 100, max: 2000, step: 10, unit: 'ms' },
      { index: 3, label: 'Diffusion', min: 0, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Damping', min: 0, max: 100, step: 1, unit: '%' },
      { index: 5, label: 'High Cut', min: 1000, max: 20000, step: 100, unit: 'Hz' },
      { index: 6, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  DLY: delaySpec('Stereo Delay', 'Dual-tap delay with independent L/R times and feedback.', 2),
  SDLY: delaySpec('Sub Delay', 'Mono delay routed pre-fader — stage monitor cue.', 2),
  '3TAP': delaySpec('3-Tap Delay', 'Three independent delay taps with shared feedback.', 3),
  '4TAP': delaySpec('4-Tap Delay', 'Four independent delay taps — rhythmic patterns.', 4),
  CRS: {
    display: 'Stereo Chorus',
    desc: 'Classic chorus with depth and rate per side.',
    params: [
      { index: 0, label: 'Rate', min: 0.05, max: 10, step: 0.05, unit: 'Hz' },
      { index: 1, label: 'Depth', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Pre-delay', min: 0, max: 60, step: 0.5, unit: 'ms' },
      { index: 3, label: 'Phase', min: 0, max: 360, step: 1, unit: '°' },
      { index: 4, label: 'Feedback', min: -100, max: 100, step: 1, unit: '%' },
      { index: 5, label: 'High Cut', min: 1000, max: 20000, step: 100, unit: 'Hz' },
      { index: 6, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  FLNG: {
    display: 'Stereo Flanger',
    desc: 'Through-zero flanger — jet sweep effect.',
    params: [
      { index: 0, label: 'Rate', min: 0.05, max: 10, step: 0.05, unit: 'Hz' },
      { index: 1, label: 'Depth', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Manual', min: 0, max: 100, step: 1, unit: '%' },
      { index: 3, label: 'Feedback', min: -100, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Phase', min: 0, max: 360, step: 1, unit: '°' },
      { index: 5, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  PHAS: {
    display: 'Stereo Phaser',
    desc: 'Multi-stage phaser — sweeping notch filters.',
    params: [
      { index: 0, label: 'Rate', min: 0.05, max: 10, step: 0.05, unit: 'Hz' },
      { index: 1, label: 'Depth', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Stages', min: 4, max: 12, step: 2, unit: '' },
      { index: 3, label: 'Feedback', min: -100, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  TREM: {
    display: 'Tremolo',
    desc: 'Amplitude modulation — vintage amp tremolo.',
    params: [
      { index: 0, label: 'Rate', min: 0.1, max: 12, step: 0.1, unit: 'Hz' },
      { index: 1, label: 'Depth', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Wave',  min: 0, max: 2, step: 1, choices: ['Sine', 'Triangle', 'Square'] },
      { index: 3, label: 'Phase', min: 0, max: 360, step: 1, unit: '°' },
    ],
  },
  ROTA: {
    display: 'Rotary Speaker',
    desc: 'Leslie-style rotating speaker simulation.',
    params: [
      { index: 0, label: 'Speed', min: 0, max: 1, step: 1, choices: ['Slow', 'Fast'] },
      { index: 1, label: 'Slow Rate', min: 0.1, max: 5, step: 0.1, unit: 'Hz' },
      { index: 2, label: 'Fast Rate', min: 1, max: 12, step: 0.1, unit: 'Hz' },
      { index: 3, label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Mic Distance', min: 0, max: 100, step: 1, unit: '%' },
      { index: 5, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  GEQ: {
    display: '31-Band Graphic EQ',
    desc: '1/3-octave graphic EQ — feedback control.',
    params: Array.from({ length: 31 }, (_, i) => {
      // Standard 1/3-octave centers from 20Hz to 20kHz.
      const centers = [
        20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500,
        630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000,
        10000, 12500, 16000, 20000,
      ];
      return {
        index: i,
        label: centers[i] >= 1000 ? `${centers[i] / 1000}k` : `${centers[i]}`,
        min: -15,
        max: 15,
        step: 0.5,
        unit: 'dB',
      };
    }),
  },
  TEQ: {
    display: '6-Band True EQ',
    desc: 'Linear-phase parametric EQ.',
    params: Array.from({ length: 6 }, (_, i) => [
      { index: i * 3,     label: `Band ${i + 1} Freq`, min: 20, max: 20000, step: 1, unit: 'Hz' },
      { index: i * 3 + 1, label: `Band ${i + 1} Gain`, min: -15, max: 15,   step: 0.5, unit: 'dB' },
      { index: i * 3 + 2, label: `Band ${i + 1} Q`,    min: 0.3, max: 10,   step: 0.05, unit: '' },
    ]).flat(),
  },
  DES: {
    display: 'De-Esser',
    desc: 'Frequency-selective compressor for sibilance.',
    params: [
      { index: 0, label: 'Frequency', min: 1000, max: 12000, step: 50, unit: 'Hz' },
      { index: 1, label: 'Threshold', min: -60, max: 0, step: 0.5, unit: 'dB' },
      { index: 2, label: 'Ratio', min: 1, max: 20, step: 0.1, unit: ':1' },
      { index: 3, label: 'Bandwidth', min: 0.1, max: 5, step: 0.05, unit: 'Q' },
      { index: 4, label: 'Mode', min: 0, max: 1, step: 1, choices: ['Wide', 'Split'] },
    ],
  },
  P1A: {
    display: 'Pultec EQP-1A',
    desc: 'Vintage tube program EQ — boost & cut at the same freq.',
    params: [
      { index: 0, label: 'Low Boost', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 1, label: 'Low Atten', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 2, label: 'Low Freq', min: 0, max: 3, step: 1, choices: ['20Hz', '30Hz', '60Hz', '100Hz'] },
      { index: 3, label: 'Hi Boost', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 4, label: 'Hi Bandwidth', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 5, label: 'Hi Freq', min: 0, max: 6, step: 1, choices: ['3k', '4k', '5k', '8k', '10k', '12k', '16k'] },
      { index: 6, label: 'Atten Freq', min: 0, max: 2, step: 1, choices: ['5kHz', '10kHz', '20kHz'] },
      { index: 7, label: 'Atten', min: 0, max: 10, step: 0.1, unit: '' },
    ],
  },
  PQ5: {
    display: 'Pultec MEQ-5',
    desc: 'Vintage tube midrange EQ.',
    params: [
      { index: 0, label: 'Low Mid Boost', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 1, label: 'Low Mid Freq', min: 0, max: 4, step: 1, choices: ['200', '300', '500', '700', '1k'] },
      { index: 2, label: 'Mid Atten', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 3, label: 'Mid Atten Freq', min: 0, max: 5, step: 1, choices: ['200', '300', '500', '700', '1k', '1.5k'] },
      { index: 4, label: 'High Mid Boost', min: 0, max: 10, step: 0.1, unit: '' },
      { index: 5, label: 'High Mid Freq', min: 0, max: 4, step: 1, choices: ['1.5k', '2k', '3k', '4k', '5k'] },
    ],
  },
  LIM: {
    display: 'Wave Designer / Limiter',
    desc: 'Brick-wall transient/limiter.',
    params: [
      { index: 0, label: 'Threshold', min: -30, max: 0, step: 0.1, unit: 'dB' },
      { index: 1, label: 'Attack', min: 0, max: 100, step: 1, unit: 'ms' },
      { index: 2, label: 'Sustain', min: -100, max: 100, step: 1, unit: '%' },
      { index: 3, label: 'Release', min: 5, max: 4000, step: 5, unit: 'ms' },
      { index: 4, label: 'Output', min: -24, max: 24, step: 0.1, unit: 'dB' },
    ],
  },
  AMP: {
    display: 'Guitar Amp',
    desc: 'Tube guitar amp simulation.',
    params: [
      { index: 0, label: 'Amp Model', min: 0, max: 5, step: 1, choices: ['Clean', 'Crunch', 'Brit', 'Recto', 'Lead', 'Metal'] },
      { index: 1, label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Bass', min: -12, max: 12, step: 0.5, unit: 'dB' },
      { index: 3, label: 'Mid', min: -12, max: 12, step: 0.5, unit: 'dB' },
      { index: 4, label: 'Treble', min: -12, max: 12, step: 0.5, unit: 'dB' },
      { index: 5, label: 'Presence', min: -12, max: 12, step: 0.5, unit: 'dB' },
      { index: 6, label: 'Cabinet', min: 0, max: 4, step: 1, choices: ['1x12', '2x12', '4x10', '4x12', 'None'] },
      { index: 7, label: 'Output', min: -24, max: 12, step: 0.5, unit: 'dB' },
    ],
  },
  DRV: {
    display: 'Tube Drive',
    desc: 'Soft-clipping tube saturation.',
    params: [
      { index: 0, label: 'Drive', min: 0, max: 100, step: 1, unit: '%' },
      { index: 1, label: 'Tone', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Bias', min: -100, max: 100, step: 1, unit: '%' },
      { index: 3, label: 'Output', min: -24, max: 12, step: 0.5, unit: 'dB' },
      { index: 4, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  PIT: {
    display: 'Pitch Shifter',
    desc: 'Real-time semitone pitch shift.',
    params: [
      { index: 0, label: 'Semitones', min: -24, max: 24, step: 1, unit: 'st' },
      { index: 1, label: 'Cents', min: -100, max: 100, step: 1, unit: 'c' },
      { index: 2, label: 'Delay', min: 0, max: 500, step: 1, unit: 'ms' },
      { index: 3, label: 'Feedback', min: 0, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  FILT: {
    display: 'Stereo Filter',
    desc: 'Resonant filter sweep — auto-wah and dub-style sweeps.',
    params: [
      { index: 0, label: 'Cutoff', min: 20, max: 20000, step: 10, unit: 'Hz' },
      { index: 1, label: 'Resonance', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'LFO Rate', min: 0.05, max: 10, step: 0.05, unit: 'Hz' },
      { index: 3, label: 'LFO Depth', min: 0, max: 100, step: 1, unit: '%' },
      { index: 4, label: 'Mode', min: 0, max: 2, step: 1, choices: ['Low-pass', 'Band-pass', 'High-pass'] },
      { index: 5, label: 'Mix', min: 0, max: 100, step: 1, unit: '%' },
    ],
  },
  SUB: {
    display: 'Sub-Octaver',
    desc: 'Generates a sine sub one octave below the input.',
    params: [
      { index: 0, label: 'Sub Level', min: 0, max: 100, step: 1, unit: '%' },
      { index: 1, label: 'Direct Level', min: 0, max: 100, step: 1, unit: '%' },
      { index: 2, label: 'Threshold', min: -60, max: 0, step: 0.5, unit: 'dB' },
      { index: 3, label: 'Tone', min: 20, max: 200, step: 1, unit: 'Hz' },
    ],
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the schema for a given FX type. Falls back to a generic 8-slider
 * layout (P1..P8) so unknown FX types still show editable controls.
 */
export function getFxSchema(type: FxType): FxSchema {
  const known = FX_SCHEMAS[type];
  if (known) return known;
  return {
    display: type,
    desc: 'No named-parameter schema for this FX type — raw P1..P8 sliders below.',
    params: Array.from({ length: 8 }, (_, i) => ({
      index: i,
      label: `P${i + 1}`,
      min: 0,
      max: 100,
      step: 1,
      unit: '',
    })),
  };
}

/** Format a parameter value with its display unit, respecting choice lists. */
export function formatFxParam(spec: FxParamSpec, value: number): string {
  if (spec.choices) {
    const idx = Math.max(0, Math.min(spec.choices.length - 1, Math.round(value)));
    return spec.choices[idx];
  }
  const decimals = spec.step && spec.step < 1 ? 2 : 0;
  return value.toFixed(decimals) + (spec.unit ?? '');
}
