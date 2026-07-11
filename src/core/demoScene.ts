// A realistic demo scene that ships pre-loaded into slot 1.
//
// First-time users get a recognizable "live band" setup with named channels,
// shaped EQ, engaged dynamics, FX returns, and DCA assignments. The app boots
// into something that immediately conveys what it can do.

import { createDefaultScene } from './defaultScene';
import { dbToFader } from './writer';
import type { Scene, EqBand, ColorCode } from '../types/scene';

interface ChannelConfig {
  name: string;
  color: ColorCode;
  fader?: number;     // dB
  pan?: number;
  hpf?: number;       // Hz, 0 = off
  eq?: EqBand[];
  comp?: { thr: number; ratio: '2.0' | '3.0' | '4.0' | '5.0'; mgain: number };
  gate?: { thr: number };
  dca?: number[];
  sends?: Array<{ bus: number; db: number }>;
}

const SETUP: ChannelConfig[] = [
  // Drums (DCA 1)
  { name: 'Kick',    color: 'RD', fader: 0,  pan: 0,
    eq: [{ type: 'PEQ', f: 60, g: 4, q: 1.4 }, { type: 'PEQ', f: 400, g: -4, q: 1.5 }, { type: 'PEQ', f: 3500, g: 3, q: 1.6 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    comp: { thr: -20, ratio: '4.0', mgain: 4 },
    gate: { thr: -32 },
    dca: [1] },
  { name: 'Snr Top', color: 'YE', fader: -2, pan: -10, hpf: 120,
    eq: [{ type: 'PEQ', f: 200, g: 2, q: 1.2 }, { type: 'PEQ', f: 800, g: -2, q: 1 }, { type: 'PEQ', f: 4500, g: 4, q: 1.4 }, { type: 'HShv', f: 12000, g: 2, q: 1 }],
    comp: { thr: -18, ratio: '4.0', mgain: 3 },
    gate: { thr: -28 },
    dca: [1] },
  { name: 'Snr Bot', color: 'YEi', fader: -10, pan: -10, hpf: 200,
    eq: [{ type: 'LCut', f: 200, g: 0, q: 1 }, { type: 'PEQ', f: 5500, g: 3, q: 1.4 }, { type: 'PEQ', f: 1000, g: 0, q: 1 }, { type: 'HShv', f: 12000, g: 2, q: 1 }],
    dca: [1] },
  { name: 'Hat',     color: 'CY', fader: -5, pan: 30, hpf: 300,
    eq: [{ type: 'LCut', f: 300, g: 0, q: 1 }, { type: 'PEQ', f: 800, g: -3, q: 1.2 }, { type: 'PEQ', f: 1000, g: 0, q: 1 }, { type: 'HShv', f: 8000, g: 3, q: 1 }],
    dca: [1] },
  { name: 'Tom 1',   color: 'RD', fader: -6, pan: -20, hpf: 80,
    eq: [{ type: 'PEQ', f: 120, g: 3, q: 1.2 }, { type: 'PEQ', f: 500, g: -3, q: 1.5 }, { type: 'PEQ', f: 4000, g: 2, q: 1.4 }, { type: 'HShv', f: 10000, g: 1, q: 1 }],
    gate: { thr: -28 },
    dca: [1] },
  { name: 'Tom 2',   color: 'RDi', fader: -6, pan: 20, hpf: 80,
    eq: [{ type: 'PEQ', f: 100, g: 3, q: 1.2 }, { type: 'PEQ', f: 400, g: -3, q: 1.5 }, { type: 'PEQ', f: 3500, g: 2, q: 1.4 }, { type: 'HShv', f: 10000, g: 1, q: 1 }],
    gate: { thr: -28 },
    dca: [1] },
  { name: 'OH L',    color: 'BL', fader: -8, pan: -50, hpf: 200,
    eq: [{ type: 'LCut', f: 200, g: 0, q: 1 }, { type: 'PEQ', f: 500, g: -2, q: 1 }, { type: 'PEQ', f: 1000, g: 0, q: 1 }, { type: 'HShv', f: 10000, g: 2, q: 1 }],
    dca: [1] },
  { name: 'OH R',    color: 'BL', fader: -8, pan: 50, hpf: 200,
    eq: [{ type: 'LCut', f: 200, g: 0, q: 1 }, { type: 'PEQ', f: 500, g: -2, q: 1 }, { type: 'PEQ', f: 1000, g: 0, q: 1 }, { type: 'HShv', f: 10000, g: 2, q: 1 }],
    dca: [1] },
  // Bass (DCA 2)
  { name: 'Bass DI', color: 'GN', fader: 0, pan: 0,
    eq: [{ type: 'PEQ', f: 80, g: 2, q: 1.2 }, { type: 'PEQ', f: 700, g: 2, q: 1 }, { type: 'PEQ', f: 2500, g: 1, q: 1 }, { type: 'HCut', f: 12000, g: 0, q: 1 }],
    comp: { thr: -16, ratio: '3.0', mgain: 3 },
    dca: [2] },
  { name: 'Bass Mic', color: 'GN', fader: -3, pan: 0, hpf: 50,
    eq: [{ type: 'LCut', f: 50, g: 0, q: 1 }, { type: 'PEQ', f: 250, g: -2, q: 1 }, { type: 'PEQ', f: 1500, g: 1, q: 1 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    dca: [2] },
  // Guitars (DCA 3)
  { name: 'Gtr 1 L', color: 'MG', fader: -2, pan: -40, hpf: 80,
    eq: [{ type: 'LCut', f: 80, g: 0, q: 1 }, { type: 'PEQ', f: 400, g: -2, q: 1 }, { type: 'PEQ', f: 2500, g: 2, q: 1.2 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    dca: [3] },
  { name: 'Gtr 1 R', color: 'MG', fader: -2, pan: 40, hpf: 80,
    eq: [{ type: 'LCut', f: 80, g: 0, q: 1 }, { type: 'PEQ', f: 400, g: -2, q: 1 }, { type: 'PEQ', f: 2500, g: 2, q: 1.2 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    dca: [3] },
  { name: 'Gtr 2 L', color: 'MGi', fader: -3, pan: -25, hpf: 100,
    eq: [{ type: 'LCut', f: 100, g: 0, q: 1 }, { type: 'PEQ', f: 500, g: -2, q: 1 }, { type: 'PEQ', f: 3000, g: 2, q: 1.2 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    dca: [3] },
  { name: 'Gtr 2 R', color: 'MGi', fader: -3, pan: 25, hpf: 100,
    eq: [{ type: 'LCut', f: 100, g: 0, q: 1 }, { type: 'PEQ', f: 500, g: -2, q: 1 }, { type: 'PEQ', f: 3000, g: 2, q: 1.2 }, { type: 'HShv', f: 8000, g: 1, q: 1 }],
    dca: [3] },
  // Keys (DCA 4)
  { name: 'Keys L',  color: 'CY', fader: -3, pan: -35, hpf: 60,
    dca: [4] },
  { name: 'Keys R',  color: 'CY', fader: -3, pan: 35, hpf: 60,
    dca: [4] },
  // Vocals (DCA 5)
  { name: 'Lead Vx', color: 'WH', fader: 1, pan: 0, hpf: 100,
    eq: [{ type: 'LCut', f: 100, g: 0, q: 1 }, { type: 'PEQ', f: 350, g: -2, q: 1.4 }, { type: 'PEQ', f: 3500, g: 3, q: 1.2 }, { type: 'HShv', f: 10000, g: 2, q: 1 }],
    comp: { thr: -16, ratio: '3.0', mgain: 4 },
    sends: [{ bus: 8, db: -10 }], // vocal FX bus
    dca: [5] },
  { name: 'BGV 1',   color: 'WHi', fader: -3, pan: -20, hpf: 120,
    eq: [{ type: 'LCut', f: 120, g: 0, q: 1 }, { type: 'PEQ', f: 350, g: -1, q: 1.2 }, { type: 'PEQ', f: 4000, g: 2, q: 1.2 }, { type: 'HShv', f: 12000, g: 1, q: 1 }],
    comp: { thr: -18, ratio: '3.0', mgain: 3 },
    sends: [{ bus: 8, db: -8 }],
    dca: [5] },
  { name: 'BGV 2',   color: 'WHi', fader: -3, pan: 20, hpf: 120,
    eq: [{ type: 'LCut', f: 120, g: 0, q: 1 }, { type: 'PEQ', f: 350, g: -1, q: 1.2 }, { type: 'PEQ', f: 4000, g: 2, q: 1.2 }, { type: 'HShv', f: 12000, g: 1, q: 1 }],
    comp: { thr: -18, ratio: '3.0', mgain: 3 },
    sends: [{ bus: 8, db: -8 }],
    dca: [5] },
];

function setBit(field: string, bit: number, on: boolean): string {
  const arr = field.split('');
  while (arr.length <= bit) arr.push('0');
  arr[bit] = on ? '1' : '0';
  return arr.join('');
}

const BUS_NAMES: Array<{ name: string; color: ColorCode }> = [
  { name: 'IEM Vox',   color: 'WH' },
  { name: 'IEM Drum',  color: 'YE' },
  { name: 'IEM Bass',  color: 'GN' },
  { name: 'IEM Gtr',   color: 'MG' },
  { name: 'Wedge 1',   color: 'CY' },
  { name: 'Wedge 2',   color: 'CY' },
  { name: 'Drum FX',   color: 'BL' },
  { name: 'Vox FX',    color: 'BL' },
  { name: 'Sub',       color: 'RD' },
  { name: 'Front Fill', color: 'WH' },
  { name: 'Side Fill', color: 'WHi' },
  { name: 'Bcst L',    color: 'GN' },
  { name: 'Bcst R',    color: 'GN' },
  { name: 'Aux 1',     color: 'OFF' },
  { name: 'Aux 2',     color: 'OFF' },
  { name: 'Spare',     color: 'OFF' },
];

const DCA_NAMES = ['Drums', 'Bass', 'Guitars', 'Keys', 'Vocals', 'FX', '', ''];

export function createDemoScene(slot = 1): Scene {
  const scene = createDefaultScene(slot, 'Demo Show', 'Live band — full band on inputs, IEMs on buses, FX wired');

  // Apply per-channel config.
  SETUP.forEach((cfg, i) => {
    const ch = scene.channels[i];
    if (!ch) return;
    ch.config.name = cfg.name;
    ch.config.color = cfg.color;
    if (cfg.fader !== undefined) ch.mix.fader = dbToFader(cfg.fader);
    if (cfg.pan !== undefined) ch.mix.pan = cfg.pan;
    if (cfg.hpf) {
      ch.preamp.hpon = true;
      ch.preamp.hpf = cfg.hpf;
    }
    if (cfg.eq) {
      ch.eq.on = true;
      cfg.eq.forEach((band, idx) => {
        if (idx < ch.eq.bands.length) ch.eq.bands[idx] = band;
      });
    }
    if (cfg.comp) {
      ch.dyn.on = true;
      ch.dyn.thr = cfg.comp.thr;
      ch.dyn.ratio = cfg.comp.ratio;
      ch.dyn.mgain = cfg.comp.mgain;
    }
    if (cfg.gate) {
      ch.gate.on = true;
      ch.gate.thr = cfg.gate.thr;
    }
    if (cfg.dca) {
      cfg.dca.forEach((d) => {
        ch.grp.dca = setBit(ch.grp.dca, d - 1, true);
      });
    }
    if (cfg.sends) {
      cfg.sends.forEach((s) => {
        if (s.bus >= 1 && s.bus <= 16) {
          ch.mix.sends[s.bus] = {
            on: true,
            level: dbToFader(s.db),
            pan: 0,
            tap: 'POST',
            panFollow: false,
          };
        }
      });
    }
  });

  // Buses with helpful names + colors.
  BUS_NAMES.forEach((b, i) => {
    if (scene.buses[i]) {
      scene.buses[i].config.name = b.name;
      scene.buses[i].config.color = b.color;
    }
  });

  // DCAs.
  DCA_NAMES.forEach((name, i) => {
    if (scene.dcas[i] && name) scene.dcas[i].config.name = name;
  });

  // FX racks: HALL on FX1, PLAT on FX2, DLY on FX3.
  scene.fxRacks[0].type = 'HALL';
  scene.fxRacks[1].type = 'PLAT';
  scene.fxRacks[2].type = 'DLY';

  // FX returns named.
  scene.fxReturns[0].config = { name: 'Hall L', color: 'BL', icon: 1, source: 0 };
  scene.fxReturns[1].config = { name: 'Hall R', color: 'BL', icon: 1, source: 0 };
  scene.fxReturns[2].config = { name: 'Plate L', color: 'BL', icon: 1, source: 0 };
  scene.fxReturns[3].config = { name: 'Plate R', color: 'BL', icon: 1, source: 0 };

  // Mute group 1 = "Walk on" (kills BGVs by default, off here).
  return scene;
}
