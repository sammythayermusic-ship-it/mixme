// Lightweight screens for the touchscreen pages we don't have rich content
// for yet. They render a clear "what would be here" placeholder so the
// soft-keys all do something and the user can tell which page they're on.

import { useStore } from '../../../../core/store';

// Tiny visual primitives reused across the simple screens. We deliberately
// don't pull anything from the channel/bus inspector components — those are
// designed for full-width edit panels, not 360x150 touchscreen real estate.

/** Status pill: a small ON/OFF chip with subtle glow when active. */
function Pill({
  label,
  on,
  color = '#3ddc84',
}: {
  label: string;
  on: boolean;
  color?: string;
}) {
  return (
    <span
      className="text-[7.5px] font-bold tracking-[0.14em] uppercase px-1 py-[1px] rounded-[2px]"
      style={{
        background: on ? color : '#0a0c10',
        color: on ? '#0a0c10' : '#3a4659',
        border: `1px solid ${on ? color : '#1a1d22'}`,
        boxShadow: on ? `0 0 4px ${color}66` : undefined,
      }}
    >
      {label}
    </span>
  );
}

/** Compact label/value row used inside the screen content. */
function Row({
  label,
  value,
  emphasis,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between text-[8.5px] font-mono py-[2px]">
      <span className="text-[#5a6577] uppercase tracking-[0.12em] text-[7px]">{label}</span>
      <span
        className="tabular-nums truncate ml-2 text-right"
        style={{ color: emphasis ? '#f3a712' : '#c8ccd6' }}
      >
        {value}
      </span>
    </div>
  );
}

/** Section header — uppercase blue-tinted heading bar above each panel. */
function Heading({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mb-1">
      {children}
    </div>
  );
}

export function LibraryScreen() {
  const slots = useStore((s) => s.library.slots);
  const cur = useStore((s) => s.library.currentSlot);
  const recallSlot = useStore((s) => s.recallSlot);
  return (
    <div className="flex flex-col h-full p-1.5">
      <div className="flex items-center justify-between mb-1.5">
        <div className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc]">
          Scene Library
        </div>
        <div className="text-[7px] font-mono text-[#5a6577] tracking-wide">tap to recall</div>
      </div>
      <div className="flex-1 overflow-auto">
        <table className="w-full text-[8.5px] font-mono">
          <thead>
            <tr className="text-[#5a6577] text-[7px] uppercase">
              <th className="text-left py-0.5 px-1 font-normal">Slot</th>
              <th className="text-left py-0.5 px-1 font-normal">Name</th>
              <th className="text-left py-0.5 px-1 font-normal">Note</th>
            </tr>
          </thead>
          <tbody>
            {slots.slice(0, 16).map((s, i) => {
              const slot = i; // slot index
              const active = slot === cur;
              const empty = !s;
              // Empty slots are not actionable — there's nothing to recall.
              // We still render them so the slot index column lines up with
              // the M32R numbering and the operator can see at a glance
              // which slots are populated.
              return (
                <tr
                  key={i}
                  onClick={empty ? undefined : () => recallSlot(slot)}
                  className={empty ? '' : 'cursor-pointer hover:bg-[#0e2a4d]/60 transition-colors'}
                  style={{ background: active ? '#0e2a4d' : 'transparent' }}
                >
                  <td className="text-[#5a6577] tabular-nums py-0.5 px-1">{slot.toString().padStart(2, '0')}</td>
                  <td
                    className="py-0.5 px-1 truncate"
                    style={{ maxWidth: 100, color: empty ? '#3a4659' : '#c8ccd6' }}
                  >
                    {s?.meta.name || '—'}
                  </td>
                  <td className="text-[#8993a6] py-0.5 px-1 truncate" style={{ maxWidth: 160 }}>
                    {s?.meta.note || ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScenesScreen() {
  const cues = useStore((s) => s.cueList.cues);
  const ptr = useStore((s) => s.cueList.pointer);
  const setCuePointer = useStore((s) => s.setCuePointer);
  return (
    <div className="flex flex-col h-full p-1.5">
      <div className="flex items-center justify-between mb-1.5">
        <div className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc]">
          Cues
        </div>
        <div className="text-[7px] font-mono text-[#5a6577] tracking-wide">tap to arm</div>
      </div>
      <div className="flex-1 overflow-auto">
        <table className="w-full text-[8.5px] font-mono">
          <thead>
            <tr className="text-[#5a6577] text-[7px] uppercase">
              <th className="text-left py-0.5 px-1 font-normal">#</th>
              <th className="text-left py-0.5 px-1 font-normal">Name</th>
              <th className="text-left py-0.5 px-1 font-normal">Slot</th>
            </tr>
          </thead>
          <tbody>
            {cues.slice(0, 14).map((c, i) => {
              const armed = i === ptr;
              const skip = c.skip;
              return (
                <tr
                  key={c.id}
                  onClick={() => setCuePointer(i)}
                  className="cursor-pointer hover:bg-[#0e2a4d]/60 transition-colors"
                  style={{ background: armed ? '#0e2a4d' : 'transparent' }}
                >
                  <td className="text-[#5a6577] tabular-nums py-0.5 px-1">{(i + 1).toString().padStart(3, '0')}</td>
                  <td
                    className="py-0.5 px-1 truncate"
                    style={{
                      maxWidth: 150,
                      color: skip ? '#5a6577' : '#c8ccd6',
                      textDecoration: skip ? 'line-through' : 'none',
                    }}
                  >
                    {c.name || '—'}
                  </td>
                  <td className="text-[#8993a6] py-0.5 px-1 tabular-nums">
                    {c.sceneSlot >= 0 ? c.sceneSlot.toString().padStart(2, '0') : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MuteGroupScreen() {
  const groups = useStore((s) => s.current.config.mute ?? []);
  return (
    <div className="flex flex-col h-full p-1.5">
      <div className="text-[8.5px] font-bold tracking-[0.16em] uppercase text-[#7dd3fc] mb-1.5">
        Mute Groups
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {Array.from({ length: 6 }).map((_, i) => {
          const on = !!groups[i];
          return (
            <div
              key={i}
              className="rounded-sm border p-2 flex flex-col items-center justify-center"
              style={{
                borderColor: on ? '#e63946' : '#1a1d22',
                background: on ? 'linear-gradient(180deg, #2a0a0e 0%, #14060a 100%)' : '#080a10',
              }}
            >
              <div className="text-[10px] font-bold tracking-wider"
                style={{ color: on ? '#ff5566' : '#3a4659' }}>
                MG {i + 1}
              </div>
              <div className="text-[7px] font-mono mt-0.5"
                style={{ color: on ? '#dc8088' : '#3a4659' }}>
                {on ? 'ACTIVE' : 'idle'}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PlaceholderScreen({ name }: { name: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-3">
      <div className="text-[10px] font-bold tracking-[0.2em] uppercase text-[#7dd3fc]">
        {name}
      </div>
      <div className="text-[8px] font-mono text-[#5a6577] mt-1.5 max-w-[260px]">
        This page mirrors the M32R's {name.toLowerCase()} screen. Detailed
        layout coming as we wire up the touch parameters.
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MonitorScreen — solo / dim / talkback / oscillator status snapshot.
// ---------------------------------------------------------------------------
//
// On the real M32R the Monitor screen is the operator's mission-control for
// what they're hearing in the booth: solo source mode, phones level, dim
// state, talkback A/B, and the test oscillator. We render those four
// quadrants in a compact 2x2 grid so a glance from across the desk tells
// you what's live without reaching for the Setup tab.

export function MonitorScreen() {
  const cfg = useStore((s) => s.current.config);
  const solo = cfg.solo;
  const osc = cfg.osc;
  const talkA = cfg.talk.a;
  const talkB = cfg.talk.b;

  // The encoder mapping for this screen (defined in CentralDisplay) drives
  // the phones level, dim attenuation, talk A/B levels, and the osc level
  // + first frequency. We surface their current values here so the operator
  // can see the readout at a glance — the encoders just spin them.
  const fmtPct = (v: number) => `${Math.round(v * 100)}%`;
  const fmtHz = (hz: number) =>
    hz >= 1000 ? `${(hz / 1000).toFixed(1)}k` : `${Math.round(hz)}`;

  return (
    <div className="grid grid-cols-2 gap-1.5 p-1.5 h-full text-[#c8ccd6]">
      {/* Solo / phones */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Solo / Phones</Heading>
        <Row label="Source" value={solo.source} />
        <Row label="Phones" value={fmtPct(solo.level)} emphasis />
        <Row label="Dim" value={`${solo.dim ? 'ON' : 'OFF'} · ${solo.dimatt}dB`} />
        <Row label="Mono" value={solo.mono ? 'ON' : 'OFF'} />
        <Row label="Delay" value={solo.delay.on ? `${solo.delay.time.toFixed(0)}ms` : 'OFF'} />
      </div>

      {/* Talkback A/B */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Talkback</Heading>
        <div className="flex items-center justify-between text-[8px] font-mono py-[1px]">
          <span className="text-[#5a6577]">A</span>
          <div className="flex items-center gap-1">
            <Pill label="Latch" on={talkA.latch} color="#22d3ee" />
            <Pill label="Dim" on={talkA.dim} color="#e63946" />
            <span className="tabular-nums text-[#c8ccd6] w-8 text-right">
              {fmtPct(talkA.level)}
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between text-[8px] font-mono py-[1px]">
          <span className="text-[#5a6577]">B</span>
          <div className="flex items-center gap-1">
            <Pill label="Latch" on={talkB.latch} color="#22d3ee" />
            <Pill label="Dim" on={talkB.dim} color="#e63946" />
            <span className="tabular-nums text-[#c8ccd6] w-8 text-right">
              {fmtPct(talkB.level)}
            </span>
          </div>
        </div>
        <Row label="Src A" value={talkA.source.toString().padStart(2, '0')} />
        <Row label="Src B" value={talkB.source.toString().padStart(2, '0')} />
      </div>

      {/* Oscillator */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10] col-span-2">
        <div className="flex items-center justify-between mb-1">
          <Heading>Test Oscillator</Heading>
          <Pill label={osc.type} on color="#a78bfa" />
        </div>
        <div className="grid grid-cols-4 gap-x-3">
          <Row label="Level" value={fmtPct(osc.level)} emphasis />
          <Row label="f1" value={`${fmtHz(osc.f1)}Hz`} />
          <Row label="f2" value={`${fmtHz(osc.f2)}Hz`} />
          <Row label="Dest" value={osc.dest.toString().padStart(2, '0')} />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SetupScreen — global console config: tempo, mono mode, link flags, sync.
// ---------------------------------------------------------------------------
//
// On the real M32R the Setup page exposes per-firmware globals (sample rate,
// sync source, etc.). MixMe doesn't simulate audio engine state, so we use
// the page to surface store-level "global show config" — tempo, mono center
// behavior, channel link config, and a quick stat-strip of mute groups +
// automix enable. Read-only here (the encoder for this screen drives the
// tempo via E1) — operators do the heavy editing in the Setup tab.

export function SetupScreen() {
  const cfg = useStore((s) => s.current.config);
  const tempoBpm = useStore((s) => s.tempoBpm);
  const meta = useStore((s) => s.current.meta);
  const dirty = useStore((s) => s.dirty);

  const mute = cfg.mute ?? [];
  const muteCount = mute.filter(Boolean).length;

  return (
    <div className="grid grid-cols-2 gap-1.5 p-1.5 h-full">
      {/* Show / scene meta */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Show</Heading>
        <Row label="Scene" value={meta.name || '—'} emphasis />
        <Row label="Slot" value={meta.slot.toString().padStart(2, '0')} />
        <Row label="Tempo" value={`${Math.round(tempoBpm)} BPM`} emphasis />
        <Row label="Edit" value={dirty ? 'DIRTY' : 'clean'} />
      </div>

      {/* Mono / center config */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Center</Heading>
        <Row label="Mode" value={cfg.mono.mode} emphasis />
        <Row label="Link" value={cfg.mono.link ? 'ON' : 'OFF'} />
        <Row label="Automix" value={cfg.amixenable ? 'ON' : 'OFF'} />
        <Row label="Mute Grp" value={`${muteCount}/6 active`} />
      </div>

      {/* Link config (channel-pair link semantics) */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10] col-span-2">
        <Heading>Link Config</Heading>
        <div className="flex items-center gap-1.5 mt-0.5">
          <Pill label="HA / Delay" on={cfg.linkcfg.hadly} color="#3ddc84" />
          <Pill label="EQ" on={cfg.linkcfg.eq} color="#22d3ee" />
          <Pill label="Dyn" on={cfg.linkcfg.dyn} color="#a78bfa" />
          <Pill label="Fader / Mute" on={cfg.linkcfg.fdrmt} color="#f3a712" />
        </div>
        <div className="text-[7px] font-mono text-[#5a6577] mt-1.5 leading-tight">
          Channel-link copy rules: each lit pill propagates that block from
          the odd channel to its even partner when the pair is linked.
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// UtilityScreen — operator-side metadata: undo depth, library fill, run state.
// ---------------------------------------------------------------------------
//
// The real M32R's Utility page is a button shelf (Copy / Paste / Compare /
// Save / Load). Those are actions, not knob-shaped state, so the encoder
// row stays empty on this screen. The screen body becomes a status panel
// answering "what state am I in right now?" — undo depth, scene library
// fill, cue list size, show clock state. Useful at-a-glance check before
// hitting GO on the live show.

export function UtilityScreen() {
  const past = useStore((s) => s.past);
  const future = useStore((s) => s.future);
  const slots = useStore((s) => s.library.slots);
  const cueCount = useStore((s) => s.cueList.cues.length);
  const cuePtr = useStore((s) => s.cueList.pointer);
  const lastFired = useStore((s) => s.cueList.lastFired);
  const showRunning = useStore((s) => s.showClock.running);
  const snippetCount = useStore((s) => s.snippetLibrary.snippets.length);

  const filledSlots = slots.filter(Boolean).length;
  const armed = cuePtr >= 0 ? cuePtr + 1 : 0;
  const fired = lastFired >= 0 ? lastFired + 1 : 0;

  return (
    <div className="grid grid-cols-2 gap-1.5 p-1.5 h-full">
      {/* Edit history */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Edit History</Heading>
        <Row label="Undo" value={`${past.length}`} />
        <Row label="Redo" value={`${future.length}`} />
        <div className="text-[7px] font-mono text-[#5a6577] mt-1 leading-tight">
          ⌘Z / ⇧⌘Z step through the history. The history clears on every
          scene save / recall.
        </div>
      </div>

      {/* Library fill */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10]">
        <Heading>Library</Heading>
        <Row label="Scenes" value={`${filledSlots}/100`} emphasis />
        <Row label="Cues" value={`${cueCount}`} />
        <Row label="Snippets" value={`${snippetCount}`} />
      </div>

      {/* Show state */}
      <div className="rounded-sm border border-[#1a2230] p-1.5 bg-[#080a10] col-span-2">
        <div className="flex items-center justify-between mb-1">
          <Heading>Show State</Heading>
          <Pill label={showRunning ? 'Running' : 'Paused'} on={showRunning} color="#3ddc84" />
        </div>
        <div className="grid grid-cols-3 gap-x-3">
          <Row label="Armed" value={armed > 0 ? `Cue ${armed}` : '—'} emphasis />
          <Row label="Fired" value={fired > 0 ? `Cue ${fired}` : '—'} />
          <Row label="Total" value={`${cueCount} cues`} />
        </div>
      </div>
    </div>
  );
}
