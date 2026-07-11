// CENTRAL DISPLAY — touchscreen + soft-keys + encoders + nav cluster.
//
// The soft-keys around the screen now drive the screen's *content* (via
// `consoleScreen` in the store) rather than navigating to other tabs in the
// app. That matches the real M32R workflow: you stay on the surface, and
// pressing METERS / ROUTING / EFFECTS / etc. swaps the page on the LCD.

import { useStore, type ConsoleScreen } from '../../../core/store';
import { HwButton } from '../hw/HwButton';
import { HwKnob } from '../hw/HwKnob';
import { HomeScreen } from './screens/HomeScreen';
import { MetersScreen } from './screens/MetersScreen';
import { RoutingScreen } from './screens/RoutingScreen';
import { EffectsScreen } from './screens/EffectsScreen';
import { EqScreen, DynScreen, SendsScreen } from './screens/HomeGroupScreens';
import {
  LibraryScreen,
  ScenesScreen,
  MuteGroupScreen,
  MonitorScreen,
  SetupScreen,
  UtilityScreen,
} from './screens/SimpleScreens';

interface SoftKey { label: string; screen: ConsoleScreen; }

const LEFT_KEYS: SoftKey[] = [
  { label: 'Home',    screen: 'home' },
  { label: 'Meters',  screen: 'meters' },
  { label: 'Routing', screen: 'routing' },
  { label: 'Library', screen: 'library' },
  { label: 'Effects', screen: 'effects' },
];
const RIGHT_KEYS: SoftKey[] = [
  { label: 'Setup',    screen: 'setup' },
  { label: 'Monitor',  screen: 'monitor' },
  { label: 'Scenes',   screen: 'scenes' },
  { label: 'Mute Grp', screen: 'mutegrp' },
  { label: 'Utility',  screen: 'utility' },
];

// Right-side LR meter ladder (separate physical strip on the real board)
function LrMeter() {
  const segments = [
    { c: '#e63946' }, { c: '#e63946' },
    { c: '#f3a712' }, { c: '#f3a712' },
    { c: '#3ddc84' }, { c: '#3ddc84' },
    { c: '#3ddc84' }, { c: '#3ddc84' }, { c: '#3ddc84' },
  ];
  function Bar({ level }: { level: number }) {
    return (
      <div className="flex flex-col gap-[1px] w-1.5 h-full">
        {segments.map((s, i) => {
          const lit = level >= (segments.length - i) / segments.length;
          return (
            <div key={i} className="flex-1 rounded-[1px]" style={{
              background: lit ? s.c : '#0a0c10',
              boxShadow: lit ? `0 0 3px ${s.c}` : 'inset 0 0 0 1px #1a1d22',
              minHeight: 5,
            }} />
          );
        })}
      </div>
    );
  }
  const labels = ['CLP', '0', '-3', '-6', '-10', '-20', '-30', '-40', '-50'];
  return (
    <div className="flex items-stretch gap-1 h-full px-1 py-1">
      <Bar level={0.85} />
      <Bar level={0.78} />
      <div className="flex flex-col justify-between text-[6px] font-mono text-[#5a6577] leading-none py-0.5">
        {labels.map((l) => <span key={l}>{l}</span>)}
      </div>
    </div>
  );
}

// The 6 encoders below the screen are context-sensitive. The mapping
// changes with the active touchscreen page so the surface always exposes
// something useful for the page the operator is looking at:
//
//   home    — Fader, Pan, Bus 1..4 sends for the selected channel
//   meters  — LR & Mono masters, plus the first four DCA faders
//   routing — selected channel input source + its fader/pan
//   library — scene slot picker (E1 scrubs `currentSlot`)
//   effects — first 6 raw params of FX rack 1
//   monitor — Solo level, Solo dim att, Talk A/B, Osc level + f1
//   scenes  — cue pointer (E1) + armed cue follow time (E2)
//   mutegrp — DCA 1..6 faders (parallels the real M32R "VCA group" mode)
//   setup   — tempo BPM
//   utility — read-only placeholders
//
// Each screen builder returns up to 6 EncoderSpecs; missing slots fall back
// to a dim "—" placeholder so the layout stays stable and the user sees a
// clear visual cue that the encoder is inert.
function ScreenEncoders() {
  const screen = useStore((s) => s.consoleScreen);
  const selected = useStore((s) => s.selected);
  const scene = useStore((s) => s.current);

  // Channel-edit setters (home / routing screens)
  const setChFader = useStore((s) => s.setChannelFader);
  const setChPan = useStore((s) => s.setChannelPan);
  const setChSend = useStore((s) => s.setChannelSend);
  const setChannelSource = useStore((s) => s.setChannelSource);

  // Master / DCA setters (meters / mutegrp screens)
  const setMainStFader = useStore((s) => s.setMainStFader);
  const setMainMFader = useStore((s) => s.setMainMFader);
  const setDcaFader = useStore((s) => s.setDcaFader);

  // Monitor / talk / osc setters
  const setSoloLevel = useStore((s) => s.setSoloLevel);
  const setSoloDimAtt = useStore((s) => s.setSoloDimAtt);
  const setTalkLevel = useStore((s) => s.setTalkLevel);
  const setOscLevel = useStore((s) => s.setOscLevel);
  const setOscFreq = useStore((s) => s.setOscFreq);

  // FX rack
  const setFxRackParam = useStore((s) => s.setFxRackParam);

  // EQ (eq screen) — band-targeted setters for channel/bus/aux
  const activeEqBand = useStore((s) => s.activeEqBand);
  const setActiveEqBand = useStore((s) => s.setActiveEqBand);
  const setChEqBand = useStore((s) => s.setChannelEqBand);
  const setBusEqBand = useStore((s) => s.setBusEqBand);
  const setAuxEqBand = useStore((s) => s.setAuxEqBand);

  // Dynamics / Gate (dyn screen)
  const setChDynParam = useStore((s) => s.setChannelDynParam);
  const setChGateParam = useStore((s) => s.setChannelGateParam);

  // Library / cues / tempo
  const recallSlot = useStore((s) => s.recallSlot);
  const cueList = useStore((s) => s.cueList);
  const setCuePointer = useStore((s) => s.setCuePointer);
  const updateCue = useStore((s) => s.updateCue);
  const setTempoBpm = useStore((s) => s.setTempoBpm);
  const tempoBpm = useStore((s) => s.tempoBpm);
  const currentSlot = useStore((s) => s.library.currentSlot);

  const ch =
    selected.kind === 'channel' && selected.index
      ? scene.channels[selected.index - 1]
      : null;
  const idx = selected.kind === 'channel' ? selected.index : null;

  type EncoderSpec = {
    label: string;
    value: number;
    min: number;
    max: number;
    bipolar?: boolean;
    arcColor?: string;
    onChange?: (v: number) => void;
    readout?: string;
  };

  const placeholder = (label = '—'): EncoderSpec => ({
    label, value: 0.5, min: 0, max: 1,
  });

  /** Format a fader value as a percentage with no decimals. */
  const fmtPct = (v: number) => `${Math.round(v * 100)}%`;

  function homeEncoders(): EncoderSpec[] {
    if (!ch || !idx) return Array.from({ length: 6 }, () => placeholder());
    const specs: EncoderSpec[] = [
      {
        label: 'Fader',
        value: ch.mix.fader,
        min: 0, max: 1,
        arcColor: '#3ddc84',
        readout: fmtPct(ch.mix.fader),
        onChange: (v) => setChFader(idx, v),
      },
      {
        label: 'Pan',
        value: ch.mix.pan,
        min: -100, max: 100, bipolar: true,
        arcColor: '#22d3ee',
        readout: ch.mix.pan === 0 ? 'C' : (ch.mix.pan > 0 ? `R${ch.mix.pan}` : `L${-ch.mix.pan}`),
        onChange: (v) => setChPan(idx, Math.round(v)),
      },
    ];
    for (let b = 1; b <= 4; b++) {
      const send = ch.mix.sends[b];
      const lvl = send?.level ?? 0;
      specs.push({
        label: `Bus ${b}`,
        value: lvl,
        min: 0, max: 1,
        arcColor: '#a78bfa',
        readout: fmtPct(lvl),
        onChange: (v) => setChSend(idx, b, { level: v }),
      });
    }
    return specs;
  }

  function metersEncoders(): EncoderSpec[] {
    // Master + DCA snapshot — operators want to ride totals from the
    // meters page without having to switch banks.
    const lr = scene.main.st.mix.fader;
    const m = scene.main.m.mix.fader;
    const specs: EncoderSpec[] = [
      {
        label: 'L/R',
        value: lr, min: 0, max: 1,
        arcColor: '#e63946',
        readout: fmtPct(lr),
        onChange: setMainStFader,
      },
      {
        label: 'Mono',
        value: m, min: 0, max: 1,
        arcColor: '#f3a712',
        readout: fmtPct(m),
        onChange: setMainMFader,
      },
    ];
    for (let d = 1; d <= 4; d++) {
      const dca = scene.dcas[d - 1];
      const v = dca?.fader ?? 0;
      specs.push({
        label: `DCA${d}`,
        value: v, min: 0, max: 1,
        arcColor: '#22d3ee',
        readout: fmtPct(v),
        onChange: (val) => setDcaFader(d, val),
      });
    }
    return specs;
  }

  function mutegrpEncoders(): EncoderSpec[] {
    // Six DCA faders, one per encoder. The real M32R doesn't pair DCA
    // levels with the mute-group page, but this is the only screen with
    // exactly 6 console-wide level controls that fit the encoder count.
    const specs: EncoderSpec[] = [];
    for (let d = 1; d <= 6; d++) {
      const dca = scene.dcas[d - 1];
      const v = dca?.fader ?? 0;
      specs.push({
        label: `DCA${d}`,
        value: v, min: 0, max: 1,
        arcColor: '#22d3ee',
        readout: fmtPct(v),
        onChange: (val) => setDcaFader(d, val),
      });
    }
    return specs;
  }

  function routingEncoders(): EncoderSpec[] {
    // Routing page: jog the input patch + the channel's fader/pan. The rest
    // are read-only summaries because there's no good "single-knob" target
    // for routing matrix cells.
    if (!ch || !idx) return Array.from({ length: 6 }, () => placeholder());
    const src = ch.config.source;
    const specs: EncoderSpec[] = [
      {
        label: 'Source',
        value: src,
        min: 0, max: 63,
        arcColor: '#a78bfa',
        // Source 0 = OFF, 1..32 = local in, 33..40 = AES50A in, 41..48 = AES50B in,
        // 49..63 = card. The readout just shows the raw number — full
        // patch labels live in the Routing tab.
        readout: src === 0 ? 'OFF' : `IN${src.toString().padStart(2, '0')}`,
        onChange: (v) => setChannelSource(idx, Math.round(v)),
      },
      {
        label: 'Fader',
        value: ch.mix.fader, min: 0, max: 1,
        arcColor: '#3ddc84',
        readout: fmtPct(ch.mix.fader),
        onChange: (v) => setChFader(idx, v),
      },
      {
        label: 'Pan',
        value: ch.mix.pan, min: -100, max: 100, bipolar: true,
        arcColor: '#22d3ee',
        readout: ch.mix.pan === 0 ? 'C' : (ch.mix.pan > 0 ? `R${ch.mix.pan}` : `L${-ch.mix.pan}`),
        onChange: (v) => setChPan(idx, Math.round(v)),
      },
      placeholder('—'),
      placeholder('—'),
      placeholder('—'),
    ];
    return specs;
  }

  function libraryEncoders(): EncoderSpec[] {
    // E1 jogs through the scene library and recalls on tick. We round to
    // the nearest valid slot index. Slots that are empty are skipped on
    // recall (recallSlot bails out gracefully).
    return [
      {
        label: 'Slot',
        value: currentSlot, min: 0, max: 99,
        arcColor: '#7dd3fc',
        readout: currentSlot.toString().padStart(2, '0'),
        onChange: (v) => recallSlot(Math.max(0, Math.min(99, Math.round(v)))),
      },
      placeholder('—'),
      placeholder('—'),
      placeholder('—'),
      placeholder('—'),
      placeholder('—'),
    ];
  }

  function effectsEncoders(): EncoderSpec[] {
    // First 6 raw params of FX rack 1. We use slot 1 because that's the
    // most common workflow ("dial in FX 1"). Future polish: pull the
    // selected FX rack from a dedicated selection state.
    const rack = scene.fxRacks[0];
    if (!rack) return Array.from({ length: 6 }, () => placeholder());
    const specs: EncoderSpec[] = [];
    for (let p = 0; p < 6; p++) {
      const v = rack.params?.[p] ?? 0;
      specs.push({
        label: `FX1·P${p + 1}`,
        value: v, min: 0, max: 1,
        arcColor: '#f3a712',
        readout: v.toFixed(2),
        // FX rack uses 1-based index in the public API.
        onChange: (val) => setFxRackParam(1, p, val),
      });
    }
    return specs;
  }

  function monitorEncoders(): EncoderSpec[] {
    const cfg = scene.config;
    const solo = cfg.solo;
    const osc = cfg.osc;
    const talkA = cfg.talk.a;
    const talkB = cfg.talk.b;
    return [
      {
        label: 'Phones',
        value: solo.level, min: 0, max: 1,
        arcColor: '#3ddc84',
        readout: fmtPct(solo.level),
        onChange: setSoloLevel,
      },
      {
        label: 'Dim',
        // Dim attenuation is stored as a negative dB offset (-40..0).
        // Surface the absolute value so the encoder reads "0..40" with
        // 0 at the top of the arc, matching the Monitor panel UX.
        value: -solo.dimatt, min: 0, max: 40,
        arcColor: '#e63946',
        readout: `−${(-solo.dimatt).toFixed(0)}dB`,
        onChange: (v) => setSoloDimAtt(-Math.max(0, Math.min(40, Math.round(v)))),
      },
      {
        label: 'Talk A',
        value: talkA.level, min: 0, max: 1,
        arcColor: '#22d3ee',
        readout: fmtPct(talkA.level),
        onChange: (v) => setTalkLevel('a', v),
      },
      {
        label: 'Talk B',
        value: talkB.level, min: 0, max: 1,
        arcColor: '#22d3ee',
        readout: fmtPct(talkB.level),
        onChange: (v) => setTalkLevel('b', v),
      },
      {
        label: 'Osc Lvl',
        value: osc.level, min: 0, max: 1,
        arcColor: '#a78bfa',
        readout: fmtPct(osc.level),
        onChange: setOscLevel,
      },
      {
        label: 'Osc f1',
        // Logarithmic-feeling Hz range; we sweep linearly between 20 Hz
        // and 20 kHz and let the user dial it. 20Hz floor avoids /0 in
        // any consumer.
        value: osc.f1, min: 20, max: 20000,
        arcColor: '#f3a712',
        readout: osc.f1 >= 1000 ? `${(osc.f1 / 1000).toFixed(1)}k` : `${Math.round(osc.f1)}`,
        onChange: (v) => setOscFreq('f1', Math.round(v)),
      },
    ];
  }

  function scenesEncoders(): EncoderSpec[] {
    // Cue navigation. E1 scrolls the armed cue (the 'pointer'); E2 sets the
    // armed cue's auto-follow time in ms. The remaining encoders are
    // read-only summaries — useful at-a-glance, but not knob-shaped
    // parameters in their own right.
    const cues = cueList.cues;
    const ptr = cueList.pointer;
    const armed = ptr >= 0 && ptr < cues.length ? cues[ptr] : null;
    const total = Math.max(cues.length, 1);
    return [
      {
        label: 'Pointer',
        value: ptr < 0 ? 0 : ptr, min: 0, max: Math.max(0, cues.length - 1),
        arcColor: '#7dd3fc',
        readout: armed ? armed.number : '—',
        onChange: (v) => {
          if (cues.length === 0) return;
          const next = Math.max(0, Math.min(cues.length - 1, Math.round(v)));
          setCuePointer(next);
        },
      },
      {
        label: 'Follow',
        value: armed?.followMs ?? 0, min: 0, max: 60000,
        arcColor: '#f3a712',
        readout: armed
          ? (armed.followMs && armed.followMs > 0
              ? `${(armed.followMs / 1000).toFixed(1)}s`
              : 'manual')
          : '—',
        onChange: armed
          ? (v) => updateCue(armed.id, { followMs: Math.max(0, Math.round(v)) })
          : undefined,
      },
      {
        label: 'Cues',
        value: cues.length, min: 0, max: 999,
        arcColor: '#3ddc84',
        readout: `${cues.length}`,
      },
      {
        label: 'Fired',
        value: cueList.lastFired < 0 ? 0 : cueList.lastFired + 1,
        min: 0, max: total,
        arcColor: '#a78bfa',
        readout: cueList.lastFired < 0 ? '—' : `${cueList.lastFired + 1}`,
      },
      placeholder('—'),
      placeholder('—'),
    ];
  }

  function setupEncoders(): EncoderSpec[] {
    return [
      {
        label: 'Tempo',
        value: tempoBpm, min: 20, max: 400,
        arcColor: '#e63946',
        readout: `${Math.round(tempoBpm)}`,
        onChange: (v) => setTempoBpm(Math.round(v)),
      },
      placeholder('Reserved'),
      placeholder('Reserved'),
      placeholder('Reserved'),
      placeholder('Reserved'),
      placeholder('Reserved'),
    ];
  }

  function utilityEncoders(): EncoderSpec[] {
    // Utility page is a passive screen on the M32R — Copy/Paste/Compare
    // are button operations, not knob targets. Show empty placeholders
    // so the layout doesn't jiggle.
    return Array.from({ length: 6 }, () => placeholder());
  }

  /** Resolve the EQ block + a per-band setter for the current selection. */
  function resolveEqTarget(): {
    eq: { on: boolean; bands: import('../../../types/scene').EqBand[] } | null;
    setBand: ((bandIdx: number, patch: Partial<import('../../../types/scene').EqBand>) => void) | null;
  } {
    if (selected.kind === 'channel' && selected.index) {
      const c = scene.channels[selected.index - 1];
      if (!c) return { eq: null, setBand: null };
      const idx = selected.index;
      return {
        eq: c.eq,
        setBand: (b, patch) => setChEqBand(idx, b, { ...c.eq.bands[b], ...patch }),
      };
    }
    if (selected.kind === 'bus' && selected.index) {
      const b = scene.buses[selected.index - 1];
      if (!b) return { eq: null, setBand: null };
      const idx = selected.index;
      return {
        eq: b.eq,
        setBand: (bi, patch) => setBusEqBand(idx, bi, { ...b.eq.bands[bi], ...patch }),
      };
    }
    if (selected.kind === 'auxin' && selected.index) {
      const a = scene.auxIns[selected.index - 1];
      if (!a) return { eq: null, setBand: null };
      const idx = selected.index;
      return {
        eq: a.eq,
        setBand: (bi, patch) => setAuxEqBand(idx, bi, { ...a.eq.bands[bi], ...patch }),
      };
    }
    return { eq: null, setBand: null };
  }

  function eqEncoders(): EncoderSpec[] {
    // E1 jogs the band, E2..E4 are f / g / Q for the active band, E5/E6 stay
    // empty so the layout matches the home group's other sub-screens.
    const { eq, setBand } = resolveEqTarget();
    if (!eq || !setBand) return Array.from({ length: 6 }, () => placeholder());
    const b = eq.bands[activeEqBand];
    return [
      {
        label: 'Band',
        value: activeEqBand, min: 0, max: 3,
        arcColor: '#7dd3fc',
        readout: ['LO', 'LM', 'HM', 'HI'][activeEqBand] ?? '?',
        onChange: (v) => setActiveEqBand(Math.round(v)),
      },
      {
        label: 'Freq',
        value: b.f, min: 20, max: 20000,
        arcColor: '#22d3ee',
        readout: b.f >= 1000 ? `${(b.f / 1000).toFixed(2)}k` : `${b.f.toFixed(0)}`,
        onChange: (v) => setBand(activeEqBand, { f: Math.max(20, Math.min(20000, v)) }),
      },
      {
        label: 'Gain',
        value: b.g, min: -15, max: 15, bipolar: true,
        arcColor: '#a78bfa',
        readout: `${b.g >= 0 ? '+' : ''}${b.g.toFixed(1)}`,
        onChange: (v) => setBand(activeEqBand, { g: Math.max(-15, Math.min(15, v)) }),
      },
      {
        label: 'Q',
        value: b.q, min: 0.3, max: 10,
        arcColor: '#f3a712',
        readout: b.q.toFixed(2),
        onChange: (v) => setBand(activeEqBand, { q: Math.max(0.3, Math.min(10, v)) }),
      },
      placeholder('—'),
      placeholder('—'),
    ];
  }

  function dynEncoders(): EncoderSpec[] {
    // E1..E4 drive the dynamics (comp) block — Thr/Atk/Rel/Mgain — and E5/E6
    // poke at the gate's Thr/Range. Channel-only target for now; bus dyn
    // setters live elsewhere and the dynamics block already mirrors the
    // channel structure.
    if (!ch || !idx) return Array.from({ length: 6 }, () => placeholder());
    return [
      {
        label: 'Cmp Thr',
        value: ch.dyn.thr, min: -60, max: 0,
        arcColor: '#22d3ee',
        readout: `${ch.dyn.thr.toFixed(1)}`,
        onChange: (v) => setChDynParam(idx, 'thr', v),
      },
      {
        label: 'Atk',
        value: ch.dyn.attack, min: 0, max: 120,
        arcColor: '#a78bfa',
        readout: `${ch.dyn.attack.toFixed(1)}ms`,
        onChange: (v) => setChDynParam(idx, 'attack', v),
      },
      {
        label: 'Rel',
        value: ch.dyn.release, min: 5, max: 4000,
        arcColor: '#f3a712',
        readout: `${ch.dyn.release.toFixed(0)}ms`,
        onChange: (v) => setChDynParam(idx, 'release', v),
      },
      {
        label: 'Mgain',
        value: ch.dyn.mgain, min: 0, max: 24,
        arcColor: '#3ddc84',
        readout: `${ch.dyn.mgain.toFixed(1)}dB`,
        onChange: (v) => setChDynParam(idx, 'mgain', v),
      },
      {
        label: 'Gat Thr',
        value: ch.gate.thr, min: -80, max: 0,
        arcColor: '#22d3ee',
        readout: `${ch.gate.thr.toFixed(1)}`,
        onChange: (v) => setChGateParam(idx, 'thr', v),
      },
      {
        label: 'Gat Rng',
        value: ch.gate.range, min: 3, max: 60,
        arcColor: '#e63946',
        readout: `${ch.gate.range.toFixed(0)}dB`,
        onChange: (v) => setChGateParam(idx, 'range', v),
      },
    ];
  }

  function sendsEncoders(): EncoderSpec[] {
    // Show buses 1..6 — same encoder count as homeEncoders (which surfaces
    // 1..4) but biased toward send work. The remaining sends are reachable
    // from the Channels tab's full SendsPanel.
    if (!ch || !idx) return Array.from({ length: 6 }, () => placeholder());
    const specs: EncoderSpec[] = [];
    for (let b = 1; b <= 6; b++) {
      const send = ch.mix.sends[b];
      const lvl = send?.level ?? 0;
      specs.push({
        label: `Bus ${b}`,
        value: lvl, min: 0, max: 1,
        arcColor: '#22d3ee',
        readout: fmtPct(lvl),
        onChange: (v) => setChSend(idx, b, { level: v }),
      });
    }
    return specs;
  }

  const encoders: EncoderSpec[] = (() => {
    switch (screen) {
      case 'home':    return homeEncoders();
      case 'eq':      return eqEncoders();
      case 'dyn':     return dynEncoders();
      case 'sends':   return sendsEncoders();
      case 'meters':  return metersEncoders();
      case 'routing': return routingEncoders();
      case 'library': return libraryEncoders();
      case 'effects': return effectsEncoders();
      case 'monitor': return monitorEncoders();
      case 'scenes':  return scenesEncoders();
      case 'mutegrp': return mutegrpEncoders();
      case 'setup':   return setupEncoders();
      case 'utility': return utilityEncoders();
      default:        return homeEncoders();
    }
  })();

  return (
    <div className="flex items-end gap-2 flex-1 justify-around">
      {encoders.map((e, i) => (
        <HwKnob
          key={i}
          value={e.value}
          min={e.min}
          max={e.max}
          bipolar={e.bipolar}
          arc
          arcColor={e.arcColor || '#f3a712'}
          size={36}
          label={e.label}
          readout={e.readout}
          onChange={e.onChange}
          disabled={!e.onChange}
        />
      ))}
    </div>
  );
}

// HOME-GROUP membership: when the active screen is one of these, the
// breadcrumb tabs stay anchored on the home group and become CLICKABLE
// — a tap on EQ/DYN/SENDS swaps the screen to that view, mirroring the
// real M32R touchscreen's sub-tab navigation.
const HOME_GROUP: ConsoleScreen[] = ['home', 'eq', 'dyn', 'sends', 'setup'];
const HOME_GROUP_TABS: Array<{ label: string; screen: ConsoleScreen }> = [
  { label: 'Home',  screen: 'home' },
  { label: 'EQ',    screen: 'eq' },
  { label: 'Dyn',   screen: 'dyn' },
  { label: 'Sends', screen: 'sends' },
  { label: 'Setup', screen: 'setup' },
];

function ScreenTabs({ active, setScreen }: { active: ConsoleScreen; setScreen: (s: ConsoleScreen) => void }) {
  // Tabs are derived from current screen — show 5 tabs that "belong" with
  // the active one as a visual breadcrumb. The HOME group is interactive;
  // the other groups stay decorative for now.
  const inHomeGroup = HOME_GROUP.includes(active);

  if (inHomeGroup) {
    return (
      <div className="flex items-stretch gap-px bg-[#050810] border-b border-[#1a2230]">
        {HOME_GROUP_TABS.map((t) => {
          const isActive = active === t.screen;
          return (
            <button
              key={t.label}
              type="button"
              onClick={() => setScreen(t.screen)}
              className={
                'flex-1 text-center text-[8.5px] font-bold tracking-[0.18em] uppercase py-1 transition-colors cursor-pointer ' +
                (isActive
                  ? 'bg-[#0e2a4d] text-[#7dd3fc]'
                  : 'bg-[#080c14] text-[#5a6577] hover:text-[#c8ccd6]')
              }
            >
              {t.label}
            </button>
          );
        })}
      </div>
    );
  }

  const groups: Record<ConsoleScreen, string[]> = {
    home:    ['Home', 'EQ', 'Dyn', 'Sends', 'Setup'],
    eq:      ['Home', 'EQ', 'Dyn', 'Sends', 'Setup'],
    dyn:     ['Home', 'EQ', 'Dyn', 'Sends', 'Setup'],
    sends:   ['Home', 'EQ', 'Dyn', 'Sends', 'Setup'],
    meters:  ['Inputs', 'Buses', 'Outputs', 'FX', 'Aux'],
    routing: ['Inputs', 'AES50', 'Card', 'Outputs', 'Aux Out'],
    library: ['Scenes', 'Channel', 'EQ', 'Effects', 'Routing'],
    effects: ['FX 1-4', 'FX 5-8', 'Insert', 'Side-Chain', 'Routing'],
    setup:   ['Global', 'Config', 'Remote', 'Network', 'Card'],
    monitor: ['Source', 'Solo', 'Dim', 'Talk', 'Osc'],
    scenes:  ['Cues', 'Scenes', 'Snippets', 'Show', 'Parameter Safe'],
    mutegrp: ['MG 1-3', 'MG 4-6', 'Assigns', 'Behavior', 'Strip'],
    utility: ['Copy', 'Paste', 'Compare', 'Save', 'Load'],
  };
  const labelsForActive = groups[active] ?? groups.home;
  return (
    <div className="flex items-stretch gap-px bg-[#050810] border-b border-[#1a2230]">
      {labelsForActive.map((t, i) => (
        <div
          key={t}
          className={
            'flex-1 text-center text-[8.5px] font-bold tracking-[0.18em] uppercase py-1 ' +
            (i === 0
              ? 'bg-[#0e2a4d] text-[#7dd3fc]'
              : 'bg-[#080c14] text-[#5a6577]')
          }
        >
          {t}
        </div>
      ))}
    </div>
  );
}

function ScreenBody({ screen }: { screen: ConsoleScreen }) {
  // EQ, Dyn, Sends are the home-group sub-screens — they read their target
  // (EQ band, channel, etc.) from the store and stay reactive.
  switch (screen) {
    case 'home':    return <HomeScreen />;
    case 'eq':      return <EqScreenContainer />;
    case 'dyn':     return <DynScreen />;
    case 'sends':   return <SendsScreen />;
    case 'meters':  return <MetersScreen />;
    case 'routing': return <RoutingScreen />;
    case 'library': return <LibraryScreen />;
    case 'effects': return <EffectsScreen />;
    case 'scenes':  return <ScenesScreen />;
    case 'mutegrp': return <MuteGroupScreen />;
    case 'setup':   return <SetupScreen />;
    case 'monitor': return <MonitorScreen />;
    case 'utility': return <UtilityScreen />;
  }
}

// Thin container that wires EqScreen to the store-backed activeEqBand —
// HomeGroupScreens stays presentation-focused and consumers decide where
// the band selection lives.
function EqScreenContainer() {
  const activeBand = useStore((s) => s.activeEqBand);
  const setActiveBand = useStore((s) => s.setActiveEqBand);
  return <EqScreen activeBand={activeBand} onSelectBand={setActiveBand} />;
}

export function CentralDisplay() {
  const screen = useStore((s) => s.consoleScreen);
  const setScreen = useStore((s) => s.setConsoleScreen);

  return (
    <div className="hw-panel relative">
      <div className="hw-section-label">Display</div>
      <div className="p-2 pt-3 flex gap-2">
        {/* Left soft-keys */}
        <div className="flex flex-col gap-1 w-[68px] flex-shrink-0">
          {LEFT_KEYS.map((k) => (
            <HwButton
              key={k.label}
              variant="soft"
              active={screen === k.screen}
              onClick={() => setScreen(k.screen)}
            >
              {k.label}
            </HwButton>
          ))}
          <HwButton variant="default" className="mt-1">Bus Send · View</HwButton>
        </div>

        {/* Screen */}
        <div className="flex-1 flex gap-1.5">
          <div className="hw-screen rounded-sm flex-1 overflow-hidden flex flex-col" style={{ minHeight: 280 }}>
            <ScreenTabs active={screen} setScreen={setScreen} />
            <div className="flex-1 overflow-hidden">
              <ScreenBody screen={screen} />
            </div>
          </div>

          {/* LR meter strip on the right */}
          <div className="hw-screen rounded-sm w-[40px] flex-shrink-0">
            <LrMeter />
          </div>
        </div>

        {/* Right soft-keys */}
        <div className="flex flex-col gap-1 w-[68px] flex-shrink-0">
          {RIGHT_KEYS.map((k) => (
            <HwButton
              key={k.label}
              variant="soft"
              active={screen === k.screen}
              onClick={() => setScreen(k.screen)}
            >
              {k.label}
            </HwButton>
          ))}
          <HwButton variant="default" className="mt-1">Bus Send · View</HwButton>
        </div>
      </div>

      {/* Encoders + nav cluster, below the screen */}
      <div className="px-2 pb-2 flex items-center gap-3">
        <ScreenEncoders />
        {/* D-pad */}
        <div className="grid grid-cols-3 gap-0.5" style={{ width: 78 }}>
          <div />
          <HwButton variant="default" className="!min-h-[18px] !py-[1px] !px-0">▲</HwButton>
          <div />
          <HwButton variant="default" className="!min-h-[18px] !py-[1px] !px-0">◀</HwButton>
          <HwButton variant="default" className="!min-h-[18px] !py-[1px] !px-0">●</HwButton>
          <HwButton variant="default" className="!min-h-[18px] !py-[1px] !px-0">▶</HwButton>
          <div />
          <HwButton variant="default" className="!min-h-[18px] !py-[1px] !px-0">▼</HwButton>
          <div />
        </div>
      </div>
    </div>
  );
}
