// Human-readable summaries for AgentOps. The preview UI renders one of these
// per step, so the text needs to be short, specific, and tell the user
// exactly what's about to change. Pure — no store dependency, takes a Scene
// snapshot for "before" lookups.

import type { Scene, ColorCode } from '../../types/scene';
import type { AgentOp } from './types';
// Canonical fader→dB curve, shared with the writer and the agent's rules
// engine so the preview line reads back the same dB the console will show.
import { faderToDb } from '../writer';

const COLOR_LABEL: Record<ColorCode, string> = {
  OFF: 'off',
  RD: 'red',
  GN: 'green',
  YE: 'yellow',
  BL: 'blue',
  MG: 'magenta',
  CY: 'cyan',
  WH: 'white',
  OFFi: 'off (dim)',
  RDi: 'red (dim)',
  GNi: 'green (dim)',
  YEi: 'yellow (dim)',
  BLi: 'blue (dim)',
  MGi: 'magenta (dim)',
  CYi: 'cyan (dim)',
  WHi: 'white (dim)',
};

function chLabel(scene: Scene, idx: number): string {
  const c = scene.channels[idx - 1];
  const n = c?.config.name ? `"${c.config.name}"` : '';
  return `Ch ${String(idx).padStart(2, '0')}${n ? ` (${n})` : ''}`;
}
function auxLabel(scene: Scene, idx: number): string {
  const a = scene.auxIns[idx - 1];
  const n = a?.config.name ? `"${a.config.name}"` : '';
  return `Aux ${idx}${n ? ` (${n})` : ''}`;
}
function fxrtnLabel(scene: Scene, idx: number): string {
  const f = scene.fxReturns[idx - 1];
  const n = f?.config.name ? `"${f.config.name}"` : '';
  return `FX Rtn ${idx}${n ? ` (${n})` : ''}`;
}
function busLabel(scene: Scene, idx: number): string {
  const b = scene.buses[idx - 1];
  const n = b?.config.name ? `"${b.config.name}"` : '';
  return `Bus ${String(idx).padStart(2, '0')}${n ? ` (${n})` : ''}`;
}
function dcaLabel(scene: Scene, idx: number): string {
  const d = scene.dcas[idx - 1];
  const n = d?.config.name ? `"${d.config.name}"` : '';
  return `DCA ${idx}${n ? ` (${n})` : ''}`;
}

/** Format a pan position (-100..+100) as "L25", "R60", or "C". */
function panLabel(v: number): string {
  const n = Math.round(v);
  if (n === 0) return 'C';
  if (n < 0) return `L${Math.abs(n)}`;
  return `R${n}`;
}

function dbFromFader(v: number): string {
  // Uses the canonical writer/send-matrix breakpoint curve (0.75 = 0 dB,
  // 0.5 = -10 dB, 1.0 = +10 dB) so the preview line matches the dB the
  // console and the editor read back for this fader value.
  if (v <= 0.001) return '-∞';
  return `${faderToDb(v).toFixed(1)} dB`;
}

export function describeOp(op: AgentOp, scene: Scene): string {
  switch (op.op) {
    case 'channel.setName': {
      const before = scene.channels[op.idx - 1]?.config.name ?? '';
      return `${chLabel(scene, op.idx)}: rename → "${op.value}"${before ? ` (was "${before}")` : ''}`;
    }
    case 'channel.setColor': {
      const before = scene.channels[op.idx - 1]?.config.color;
      return `${chLabel(scene, op.idx)}: color → ${COLOR_LABEL[op.value]}` +
        (before && before !== op.value ? ` (was ${COLOR_LABEL[before]})` : '');
    }
    case 'channel.setIcon':
      return `${chLabel(scene, op.idx)}: icon → ${op.value}`;
    case 'channel.setSource': {
      const label = op.value === 0 ? 'OFF' : op.value <= 32
        ? `Local ${op.value}` : `Card ${op.value - 32}`;
      return `${chLabel(scene, op.idx)}: source → ${label}`;
    }
    case 'channel.setMute':
      return `${chLabel(scene, op.idx)}: ${op.value ? 'mute' : 'unmute'}`;
    case 'channel.setFader':
      return `${chLabel(scene, op.idx)}: fader → ${dbFromFader(op.value)}`;
    case 'channel.setMuteGroup':
      return `${chLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} Mute Group ${op.group}`;
    case 'channel.setDca':
      return `${chLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} DCA ${op.dca}`;
    case 'channel.setSendOn':
      return `${chLabel(scene, op.idx)}: send → Bus ${op.bus} ${op.value ? 'on' : 'off'}`;
    case 'channel.setSendLevel':
      return `${chLabel(scene, op.idx)}: send → Bus ${op.bus} @ ${dbFromFader(op.value)}`;
    case 'channel.setPan':
      return `${chLabel(scene, op.idx)}: pan → ${panLabel(op.value)}`;
    case 'channel.setPolarity':
      return `${chLabel(scene, op.idx)}: polarity ${op.value ? 'inverted (Ø)' : 'normal'}`;

    case 'aux.setName': {
      const before = scene.auxIns[op.idx - 1]?.config.name ?? '';
      return `${auxLabel(scene, op.idx)}: rename → "${op.value}"${before ? ` (was "${before}")` : ''}`;
    }
    case 'aux.setColor':
      return `${auxLabel(scene, op.idx)}: color → ${COLOR_LABEL[op.value]}`;
    case 'aux.setMute':
      return `${auxLabel(scene, op.idx)}: ${op.value ? 'mute' : 'unmute'}`;
    case 'aux.setFader':
      return `${auxLabel(scene, op.idx)}: fader → ${dbFromFader(op.value)}`;
    case 'aux.setMuteGroup':
      return `${auxLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} Mute Group ${op.group}`;
    case 'aux.setDca':
      return `${auxLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} DCA ${op.dca}`;
    case 'aux.setSendOn':
      return `${auxLabel(scene, op.idx)}: send → Bus ${op.bus} ${op.value ? 'on' : 'off'}`;
    case 'aux.setSendLevel':
      return `${auxLabel(scene, op.idx)}: send → Bus ${op.bus} @ ${dbFromFader(op.value)}`;
    case 'aux.setPan':
      return `${auxLabel(scene, op.idx)}: pan → ${panLabel(op.value)}`;

    case 'fxrtn.setName': {
      const before = scene.fxReturns[op.idx - 1]?.config.name ?? '';
      return `${fxrtnLabel(scene, op.idx)}: rename → "${op.value}"${before ? ` (was "${before}")` : ''}`;
    }
    case 'fxrtn.setColor':
      return `${fxrtnLabel(scene, op.idx)}: color → ${COLOR_LABEL[op.value]}`;
    case 'fxrtn.setMute':
      return `${fxrtnLabel(scene, op.idx)}: ${op.value ? 'mute' : 'unmute'}`;
    case 'fxrtn.setFader':
      return `${fxrtnLabel(scene, op.idx)}: fader → ${dbFromFader(op.value)}`;
    case 'fxrtn.setMuteGroup':
      return `${fxrtnLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} Mute Group ${op.group}`;
    case 'fxrtn.setDca':
      return `${fxrtnLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} DCA ${op.dca}`;
    case 'fxrtn.setSendOn':
      return `${fxrtnLabel(scene, op.idx)}: send → Bus ${op.bus} ${op.value ? 'on' : 'off'}`;
    case 'fxrtn.setSendLevel':
      return `${fxrtnLabel(scene, op.idx)}: send → Bus ${op.bus} @ ${dbFromFader(op.value)}`;

    case 'bus.setName': {
      const before = scene.buses[op.idx - 1]?.config.name ?? '';
      return `${busLabel(scene, op.idx)}: rename → "${op.value}"${before ? ` (was "${before}")` : ''}`;
    }
    case 'bus.setColor':
      return `${busLabel(scene, op.idx)}: color → ${COLOR_LABEL[op.value]}`;
    case 'bus.setMute':
      return `${busLabel(scene, op.idx)}: ${op.value ? 'mute' : 'unmute'}`;
    case 'bus.setFader':
      return `${busLabel(scene, op.idx)}: fader → ${dbFromFader(op.value)}`;
    case 'bus.setMuteGroup':
      return `${busLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} Mute Group ${op.group}`;
    case 'bus.setDca':
      return `${busLabel(scene, op.idx)}: ${op.value ? 'add to' : 'remove from'} DCA ${op.dca}`;
    case 'bus.setSendOn':
      return `${busLabel(scene, op.idx)}: send → Matrix ${op.matrix} ${op.value ? 'on' : 'off'}` +
        (typeof op.level === 'number' ? ` @ ${dbFromFader(op.level)}` : '');
    case 'bus.setSendLevel':
      return `${busLabel(scene, op.idx)}: send → Matrix ${op.matrix} @ ${dbFromFader(op.value)}`;
    case 'bus.setPan':
      return `${busLabel(scene, op.idx)}: pan → ${panLabel(op.value)}`;

    case 'dca.setName': {
      const before = scene.dcas[op.idx - 1]?.config.name ?? '';
      return `${dcaLabel(scene, op.idx)}: rename → "${op.value}"${before ? ` (was "${before}")` : ''}`;
    }
    case 'dca.setFader':
      return `${dcaLabel(scene, op.idx)}: fader → ${dbFromFader(op.value)}`;
    case 'dca.setMute':
      return `${dcaLabel(scene, op.idx)}: ${op.value ? 'mute' : 'unmute'}`;

    case 'output.setMain':
      return `Main Out ${String(op.idx).padStart(2, '0')}: source → ${op.src}`;
    case 'output.setAux':
      return `Aux Out ${op.idx}: source → ${op.src}`;
    case 'output.setP16':
      return `P16 Out ${String(op.idx).padStart(2, '0')}: source → ${op.src}`;

    case 'fx.setSlotType':
      return `FX Slot ${op.idx}: algorithm → ${op.value}`;
    case 'fx.setSlotSource':
      return `FX Slot ${op.idx}: source → ${op.value}`;

    case 'mutegroup.set':
      return `Mute Group ${op.group}: ${op.value ? 'engaged' : 'released'}`;
    case 'automix.setEnable':
      return `Automix master: ${op.value ? 'enabled' : 'disabled'}`;

    // ---------- Channel processing ----------------------------------------
    case 'channel.setEqOn':
      return `${chLabel(scene, op.idx)}: EQ ${op.value ? 'on' : 'off'}`;
    case 'channel.setEqBand': {
      const parts: string[] = [];
      if (op.type) parts.push(op.type);
      if (typeof op.f === 'number') parts.push(`${op.f.toFixed(0)} Hz`);
      if (typeof op.g === 'number') parts.push(`${op.g >= 0 ? '+' : ''}${op.g.toFixed(1)} dB`);
      if (typeof op.q === 'number') parts.push(`Q ${op.q.toFixed(2)}`);
      return `${chLabel(scene, op.idx)}: EQ band ${op.band} → ${parts.join(', ') || '(no change)'}`;
    }
    case 'channel.setDynOn':
      return `${chLabel(scene, op.idx)}: Dyn ${op.value ? 'on' : 'off'}`;
    case 'channel.setDyn': {
      const parts: string[] = [];
      if (op.mode) parts.push(op.mode);
      if (typeof op.thr === 'number') parts.push(`thr ${op.thr.toFixed(1)} dB`);
      if (op.ratio) parts.push(`ratio ${op.ratio}`);
      if (typeof op.attack === 'number') parts.push(`attack ${op.attack.toFixed(1)} ms`);
      if (typeof op.release === 'number') parts.push(`release ${op.release.toFixed(0)} ms`);
      if (typeof op.mgain === 'number') parts.push(`make-up ${op.mgain.toFixed(1)} dB`);
      return `${chLabel(scene, op.idx)}: Dyn → ${parts.join(', ') || '(no change)'}`;
    }
    case 'channel.setGateOn':
      return `${chLabel(scene, op.idx)}: Gate ${op.value ? 'on' : 'off'}`;
    case 'channel.setGate': {
      const parts: string[] = [];
      if (op.mode) parts.push(op.mode);
      if (typeof op.thr === 'number') parts.push(`thr ${op.thr.toFixed(1)} dB`);
      if (typeof op.range === 'number') parts.push(`range ${op.range.toFixed(0)} dB`);
      if (typeof op.attack === 'number') parts.push(`attack ${op.attack.toFixed(1)} ms`);
      if (typeof op.hold === 'number') parts.push(`hold ${op.hold.toFixed(0)} ms`);
      if (typeof op.release === 'number') parts.push(`release ${op.release.toFixed(0)} ms`);
      return `${chLabel(scene, op.idx)}: Gate → ${parts.join(', ') || '(no change)'}`;
    }
    case 'channel.setHpf':
      return `${chLabel(scene, op.idx)}: HPF ${op.on ? 'on' : 'off'}` +
        (typeof op.freq === 'number' ? ` @ ${op.freq.toFixed(0)} Hz` : '');
    case 'channel.setPhantom':
      return `${chLabel(scene, op.idx)}: +48V ${op.value ? 'on' : 'off'}`;
    case 'channel.setPreampTrim':
      return `${chLabel(scene, op.idx)}: trim → ${op.value >= 0 ? '+' : ''}${op.value.toFixed(1)} dB`;

    // ---------- Bus processing -------------------------------------------
    case 'bus.setEqOn':
      return `${busLabel(scene, op.idx)}: EQ ${op.value ? 'on' : 'off'}`;
    case 'bus.setEqBand': {
      const parts: string[] = [];
      if (op.type) parts.push(op.type);
      if (typeof op.f === 'number') parts.push(`${op.f.toFixed(0)} Hz`);
      if (typeof op.g === 'number') parts.push(`${op.g >= 0 ? '+' : ''}${op.g.toFixed(1)} dB`);
      if (typeof op.q === 'number') parts.push(`Q ${op.q.toFixed(2)}`);
      return `${busLabel(scene, op.idx)}: EQ band ${op.band} → ${parts.join(', ') || '(no change)'}`;
    }

    // ---------- Main / Matrix --------------------------------------------
    case 'main.setStFader':
      return `Main L/R: fader → ${dbFromFader(op.value)}`;
    case 'main.setStMute':
      return `Main L/R: ${op.value ? 'mute' : 'unmute'}`;
    case 'main.setMFader':
      return `Main M/C: fader → ${dbFromFader(op.value)}`;
    case 'main.setMMute':
      return `Main M/C: ${op.value ? 'mute' : 'unmute'}`;
    case 'matrix.setFader':
      return `Matrix ${op.idx}: fader → ${dbFromFader(op.value)}`;
    case 'matrix.setMute':
      return `Matrix ${op.idx}: ${op.value ? 'mute' : 'unmute'}`;
    case 'matrix.setName':
      return `Matrix ${op.idx}: rename → "${op.value}"`;

    // ---------- Library / scene management -------------------------------
    case 'library.saveToSlot':
      return `Save current scene → slot ${String(op.slot).padStart(2, '0')}` +
        (op.name ? ` as "${op.name}"` : '');
    case 'library.recallSlot':
      return `Recall slot ${String(op.slot).padStart(2, '0')}`;
    case 'library.duplicateSlot':
      return `Duplicate slot ${op.from} → slot ${op.to}`;
    case 'library.deleteSlot':
      return `Delete slot ${String(op.slot).padStart(2, '0')}`;
    case 'library.renameSlot':
      return `Slot ${String(op.slot).padStart(2, '0')}: rename → "${op.name}"`;

    // ---------- Cue list -------------------------------------------------
    case 'cue.add':
      return `Add cue${op.number ? ` ${op.number}` : ''}${op.name ? ` "${op.name}"` : ''}` +
        (typeof op.sceneSlot === 'number' && op.sceneSlot >= 0 ? ` → slot ${op.sceneSlot}` : '');
    case 'cue.duplicate':
      return `Duplicate cue ${op.cueId.slice(0, 8)}…`;
    case 'cue.update': {
      const fields: string[] = [];
      if (op.name) fields.push(`name="${op.name}"`);
      if (op.number) fields.push(`number=${op.number}`);
      if (typeof op.sceneSlot === 'number') fields.push(`slot=${op.sceneSlot}`);
      if (typeof op.skip === 'boolean') fields.push(op.skip ? 'skip' : 'unskip');
      return `Update cue ${op.cueId.slice(0, 8)}…: ${fields.join(', ') || '(no fields)'}`;
    }
    case 'cue.delete':
      return `Delete cue ${op.cueId.slice(0, 8)}…`;
    case 'cue.fire':
      return `Fire cue at index ${op.index}`;

    default: {
      const exhaustive: never = op;
      return `unknown op ${JSON.stringify(exhaustive)}`;
    }
  }
}
