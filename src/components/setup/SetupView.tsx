// Setup view — exposes editable mute groups, mono/center config, solo bus
// behavior, talkback, and the test oscillator. Heavy text-only blocks have
// been replaced with selects, toggles, and number inputs that pipe through
// the typed setters in core/store.ts so the changes round-trip on export.

import { useStore } from '../../core/store';
import { ToggleButton } from '../common/Toggle';
import { ChannelTemplatesPanel } from './ChannelTemplatesPanel';
import { LocalAgentPanel } from './LocalAgentPanel';
import { OscBridgePanel } from './OscBridgePanel';
import { FirmwarePicker } from './FirmwarePicker';
import { MscPanel } from './MscPanel';
import { PreShowChecklistPanel } from './PreShowChecklistPanel';

const MONO_MODES: Array<'LR+M' | 'LR' | 'M'> = ['LR+M', 'LR', 'M'];
const SOLO_SOURCES: Array<'INPUT' | 'AFL' | 'PFL' | 'BUS' | 'AUX' | 'OSC'> = [
  'INPUT',
  'AFL',
  'PFL',
  'BUS',
  'AUX',
  'OSC',
];
const OSC_TYPES: Array<'SINE' | 'PINK' | 'WHITE'> = ['SINE', 'PINK', 'WHITE'];

const TALK_SOURCES: Array<{ id: number; label: string }> = [
  { id: 0, label: 'Internal Mic' },
  ...Array.from({ length: 32 }, (_, i) => ({ id: i + 1, label: `Channel ${i + 1}` })),
];

const OSC_DESTS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'OFF' },
  ...Array.from({ length: 16 }, (_, i) => ({ id: i + 1, label: `Bus ${i + 1}` })),
  { id: 17, label: 'Main L/R' },
  { id: 18, label: 'Main M/C' },
  ...Array.from({ length: 6 }, (_, i) => ({ id: i + 19, label: `Matrix ${i + 1}` })),
];

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">{children}</div>
  );
}

function Select<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ id: T; label: string } | T>;
  onChange: (v: T) => void;
}) {
  const opts = options.map((o) =>
    typeof o === 'object' ? o : { id: o as T, label: String(o) }
  );
  return (
    <select
      value={value as string | number}
      onChange={(e) => {
        const raw = e.target.value;
        const numeric = Number(raw);
        const isNumber = !Number.isNaN(numeric) && typeof opts[0]?.id === 'number';
        onChange((isNumber ? numeric : raw) as T);
      }}
      className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
    >
      {opts.map((o) => (
        <option key={String(o.id)} value={o.id as string | number}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function SetupView() {
  const cfg = useStore((s) => s.current.config);
  const setMuteGroup = useStore((s) => s.setMuteGroup);
  const setMonoMode = useStore((s) => s.setMonoMode);
  const setMonoLink = useStore((s) => s.setMonoLink);
  const setSoloSource = useStore((s) => s.setSoloSource);
  const setSoloChMode = useStore((s) => s.setSoloChMode);
  const setSoloBusMode = useStore((s) => s.setSoloBusMode);
  const setSoloDcaMode = useStore((s) => s.setSoloDcaMode);
  const setSoloMasterCtrl = useStore((s) => s.setSoloMasterCtrl);
  const setSoloDim = useStore((s) => s.setSoloDim);
  const setSoloDimAtt = useStore((s) => s.setSoloDimAtt);
  const setSoloMono = useStore((s) => s.setSoloMono);
  const setSoloDelay = useStore((s) => s.setSoloDelay);
  const setOscType = useStore((s) => s.setOscType);
  const setOscDest = useStore((s) => s.setOscDest);
  const setOscFreq = useStore((s) => s.setOscFreq);
  const setTalkLatch = useStore((s) => s.setTalkLatch);
  const setTalkDim = useStore((s) => s.setTalkDim);
  const setTalkSource = useStore((s) => s.setTalkSource);
  const setLinkPair = useStore((s) => s.setLinkPair);
  const setLinkConfig = useStore((s) => s.setLinkConfig);
  const setAutomixEnable = useStore((s) => s.setAutomixEnable);

  // ---- Stereo link helper -------------------------------------------------
  function linkRow(
    kind: 'chlink' | 'auxlink' | 'fxlink' | 'buslink' | 'mtxlink',
    label: string,
    pairCount: number,
    naming: (pair: number) => string
  ) {
    const bits = (cfg as any)[kind] as string;
    return (
      <div className="bg-console-800 border border-console-700 rounded p-2">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[10px] uppercase tracking-widest text-console-300 font-semibold">
            {label}
          </div>
          <div className="text-[9px] font-mono text-console-500">
            {bits.replace(/(.{2})/g, '$1 ').trim()}
          </div>
        </div>
        <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
          {Array.from({ length: pairCount }, (_, i) => {
            const on = bits[i] === '1';
            return (
              <ToggleButton
                key={i}
                size="sm"
                variant="on"
                active={on}
                onClick={() => setLinkPair(kind, i + 1, !on)}
              >
                {naming(i + 1)}
              </ToggleButton>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {/* ---------- Local Agent (on-device LLM) ------------------------- */}
      <LocalAgentPanel />

      {/* ---------- Firmware target ------------------------------------- */}
      <FirmwarePicker />

      {/* ---------- OSC live-connect (preview) -------------------------- */}
      <OscBridgePanel />

      {/* ---------- MIDI Show Control ----------------------------------- */}
      <MscPanel />

      {/* ---------- Channel Templates ----------------------------------- */}
      <ChannelTemplatesPanel />

      {/* ---------- Pre-Show Checklist --------------------------------- */}
      <PreShowChecklistPanel />

      {/* ---------- Mute Groups ----------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Mute Groups
        </div>
        <div className="grid grid-cols-6 gap-2">
          {cfg.mute.map((on, i) => (
            <ToggleButton
              key={i}
              variant="mute"
              active={on}
              onClick={() => setMuteGroup(i + 1, !on)}
            >
              MG {i + 1}
            </ToggleButton>
          ))}
        </div>
        <div className="text-[10px] text-console-500">
          Channels are assigned to mute groups via the Channel inspector.
        </div>
      </div>

      {/* ---------- Stereo Links --------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Stereo Links
        </div>
        <div className="text-[10px] text-console-500 -mt-1 mb-2">
          Pair adjacent strips for true-stereo operation. Linked pairs share fader, mute, and pan
          (the right strip mirrors the left).
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {linkRow('chlink', 'Channels (32)', 16, (p) =>
            `${(2 * p - 1).toString().padStart(2, '0')}-${(2 * p).toString().padStart(2, '0')}`
          )}
          {linkRow('buslink', 'Buses (16)', 8, (p) => `${2 * p - 1}-${2 * p}`)}
          {linkRow('auxlink', 'Aux Ins (8)', 4, (p) => `${2 * p - 1}-${2 * p}`)}
          {linkRow('fxlink', 'FX Returns (8)', 4, (p) => `FX${p}L-R`)}
          {linkRow('mtxlink', 'Matrices (6)', 3, (p) => `${2 * p - 1}-${2 * p}`)}
        </div>

        <div className="bg-console-800 border border-console-700 rounded p-2 mt-2">
          <div className="text-[10px] uppercase tracking-widest text-console-300 font-semibold mb-1.5">
            What links carry between paired channels
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {([
              ['hadly', 'Head Amp & Delay'],
              ['eq', 'EQ'],
              ['dyn', 'Dynamics'],
              ['fdrmt', 'Fader & Mute'],
            ] as const).map(([k, label]) => {
              const on = cfg.linkcfg[k];
              return (
                <ToggleButton
                  key={k}
                  variant="on"
                  active={on}
                  onClick={() => setLinkConfig(k, !on)}
                >
                  {label}
                </ToggleButton>
              );
            })}
          </div>
        </div>
      </div>

      {/* ---------- Automix Master ------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
              Automix Master
            </div>
            <div className="text-[10px] text-console-500 mt-0.5">
              Globally enables the automatic mic mixer. Per-channel group (X/Y) and weight live on
              the Channel inspector.
            </div>
          </div>
          <ToggleButton
            variant="on"
            active={cfg.amixenable}
            onClick={() => setAutomixEnable(!cfg.amixenable)}
          >
            {cfg.amixenable ? 'Enabled' : 'Disabled'}
          </ToggleButton>
        </div>
      </div>

      {/* ---------- Mono / Center -------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Mono / Center
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <FieldLabel>Mode</FieldLabel>
            <Select<'LR+M' | 'LR' | 'M'>
              value={cfg.mono.mode}
              options={MONO_MODES.map((m) => ({ id: m, label: m }))}
              onChange={setMonoMode}
            />
          </label>
          <div className="flex flex-col">
            <FieldLabel>Link Main / Mono Fader</FieldLabel>
            <ToggleButton
              variant="on"
              active={cfg.mono.link}
              onClick={() => setMonoLink(!cfg.mono.link)}
            >
              {cfg.mono.link ? 'Linked' : 'Independent'}
            </ToggleButton>
          </div>
        </div>
      </div>

      {/* ---------- Solo Bus ------------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-3">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Solo Bus
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="block">
            <FieldLabel>Source</FieldLabel>
            <Select<'INPUT' | 'AFL' | 'PFL' | 'BUS' | 'AUX' | 'OSC'>
              value={cfg.solo.source}
              options={SOLO_SOURCES.map((s) => ({ id: s, label: s }))}
              onChange={setSoloSource}
            />
          </label>
          <label className="block">
            <FieldLabel>Channel Mode</FieldLabel>
            <Select<'AFL' | 'PFL'>
              value={cfg.solo.chmode}
              options={[
                { id: 'AFL', label: 'AFL (post-fader)' },
                { id: 'PFL', label: 'PFL (pre-fader)' },
              ]}
              onChange={setSoloChMode}
            />
          </label>
          <label className="block">
            <FieldLabel>Bus Mode</FieldLabel>
            <Select<'AFL' | 'PFL'>
              value={cfg.solo.busmode}
              options={[
                { id: 'AFL', label: 'AFL' },
                { id: 'PFL', label: 'PFL' },
              ]}
              onChange={setSoloBusMode}
            />
          </label>
          <label className="block">
            <FieldLabel>DCA Mode</FieldLabel>
            <Select<'AFL' | 'PFL' | 'AFL+'>
              value={cfg.solo.dcamode}
              options={[
                { id: 'AFL', label: 'AFL' },
                { id: 'PFL', label: 'PFL' },
                { id: 'AFL+', label: 'AFL+ (DCA-summed)' },
              ]}
              onChange={setSoloDcaMode}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div className="flex flex-col">
            <FieldLabel>Master Solo Control</FieldLabel>
            <ToggleButton
              variant="on"
              active={cfg.solo.masterctrl}
              onClick={() => setSoloMasterCtrl(!cfg.solo.masterctrl)}
            >
              {cfg.solo.masterctrl ? 'On' : 'Off'}
            </ToggleButton>
          </div>
          <div className="flex flex-col">
            <FieldLabel>Mono Sum</FieldLabel>
            <ToggleButton
              variant="on"
              active={cfg.solo.mono}
              onClick={() => setSoloMono(!cfg.solo.mono)}
            >
              {cfg.solo.mono ? 'On' : 'Off'}
            </ToggleButton>
          </div>
          <div className="flex flex-col">
            <FieldLabel>Dim</FieldLabel>
            <div className="flex items-center gap-2">
              <ToggleButton
                variant="on"
                active={cfg.solo.dim}
                onClick={() => setSoloDim(!cfg.solo.dim)}
              >
                {cfg.solo.dim ? 'On' : 'Off'}
              </ToggleButton>
              <input
                type="number"
                min={-40}
                max={0}
                step={1}
                value={cfg.solo.dimatt}
                onChange={(e) => setSoloDimAtt(parseFloat(e.target.value) || 0)}
                disabled={!cfg.solo.dim}
                className="w-16 bg-console-800 border border-console-700 rounded px-1 py-0.5 text-xs font-mono text-console-100 disabled:opacity-50"
              />
              <span className="text-[10px] text-console-400">dB</span>
            </div>
          </div>
          <div className="flex flex-col">
            <FieldLabel>Solo Delay</FieldLabel>
            <div className="flex items-center gap-2">
              <ToggleButton
                variant="on"
                active={cfg.solo.delay.on}
                onClick={() => setSoloDelay(!cfg.solo.delay.on, cfg.solo.delay.time)}
              >
                {cfg.solo.delay.on ? 'On' : 'Off'}
              </ToggleButton>
              <input
                type="number"
                min={0}
                max={500}
                step={0.5}
                value={cfg.solo.delay.time}
                onChange={(e) => setSoloDelay(cfg.solo.delay.on, parseFloat(e.target.value) || 0)}
                disabled={!cfg.solo.delay.on}
                className="w-16 bg-console-800 border border-console-700 rounded px-1 py-0.5 text-xs font-mono text-console-100 disabled:opacity-50"
              />
              <span className="text-[10px] text-console-400">ms</span>
            </div>
          </div>
        </div>
      </div>

      {/* ---------- Talkback ------------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Talkback
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {(['a', 'b'] as const).map((k) => {
            const t = cfg.talk[k];
            return (
              <div
                key={k}
                className="bg-console-800 border border-console-700 rounded p-2 space-y-2"
              >
                <div className="text-console-400 text-xs uppercase tracking-widest">
                  Talk {k.toUpperCase()}
                </div>
                <label className="block">
                  <FieldLabel>Source</FieldLabel>
                  <Select<number>
                    value={t.source}
                    options={TALK_SOURCES}
                    onChange={(v) => setTalkSource(k, v)}
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <ToggleButton
                    variant="on"
                    active={t.latch}
                    onClick={() => setTalkLatch(k, !t.latch)}
                  >
                    {t.latch ? 'Latch' : 'Momentary'}
                  </ToggleButton>
                  <ToggleButton
                    variant="on"
                    active={t.dim}
                    onClick={() => setTalkDim(k, !t.dim)}
                  >
                    {t.dim ? 'Dim On' : 'Dim Off'}
                  </ToggleButton>
                </div>
                <div className="text-[10px] font-mono text-console-500">
                  destmute = {t.destmute}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ---------- Oscillator ----------------------------------------- */}
      <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
        <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
          Test Oscillator
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="block">
            <FieldLabel>Type</FieldLabel>
            <Select<'SINE' | 'PINK' | 'WHITE'>
              value={cfg.osc.type}
              options={OSC_TYPES.map((t) => ({ id: t, label: t }))}
              onChange={setOscType}
            />
          </label>
          <label className="block">
            <FieldLabel>Destination</FieldLabel>
            <Select<number>
              value={cfg.osc.dest}
              options={OSC_DESTS}
              onChange={setOscDest}
            />
          </label>
          <label className="block">
            <FieldLabel>F1 (Hz)</FieldLabel>
            <input
              type="number"
              min={20}
              max={20000}
              step={1}
              value={cfg.osc.f1}
              onChange={(e) => setOscFreq('f1', parseFloat(e.target.value) || 0)}
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100"
            />
          </label>
          <label className="block">
            <FieldLabel>F2 (Hz)</FieldLabel>
            <input
              type="number"
              min={20}
              max={20000}
              step={1}
              value={cfg.osc.f2}
              onChange={(e) => setOscFreq('f2', parseFloat(e.target.value) || 0)}
              className="w-full bg-console-800 border border-console-700 rounded px-2 py-1 text-sm font-mono text-console-100"
            />
          </label>
        </div>
        <div className="text-[10px] text-console-500">
          F1 / F2 are used for sweep modes. Pink and white noise ignore frequency.
        </div>
      </div>
    </div>
  );
}
