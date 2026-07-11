// Getting Started — first-run welcome + guided workflows.
//
// MixMe is deep (18 surfaces, an NL agent, OSC/MIDI, cue playback). A first-
// time operator has no map of where to begin. This overlay gives them one:
// a short welcome plus four guided workflows that walk through the common
// jobs and drop them on the right starting tab.
//
// It auto-opens once (gated on a localStorage flag) and is reopenable any
// time from the header's "Guide" button, which dispatches a window event.

import { useEffect, useState } from 'react';
import { useStore, type ViewTab } from '../../core/store';
import { OPEN_AGENT_EVENT } from './AgentBar';

interface Props {
  open: boolean;
  onClose: () => void;
}

export const WELCOME_SEEN_KEY = 'mixme.welcome.seen.v2';
export const OPEN_GUIDE_EVENT = 'mixme:open-guide';

interface Guide {
  id: string;
  title: string;
  subtitle: string;
  accent: string;
  icon: JSX.Element;
  /** Tab to drop the operator on when they start the guide. */
  startTab?: ViewTab;
  /** When true, starting the guide opens the agent chat (⌘J equivalent). */
  startAgent?: boolean;
  startLabel: string;
  steps: Array<{ h: string; b: string }>;
}

const GUIDES: Guide[] = [
  {
    id: 'build',
    title: 'Build a show from scratch',
    subtitle: 'Name inputs, patch sources, dial tone, save the scene',
    accent: '#3b82f6',
    startTab: 'setup',
    startLabel: 'Open Setup → Channel Templates',
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" />
      </svg>
    ),
    steps: [
      { h: 'Name your inputs in one click', b: 'Setup → Channel Templates stamps role-appropriate scribble names and colors onto a channel range (rock band, worship, theatre lavs…). One click, one undo.' },
      { h: 'Patch sources & phantom', b: 'Routing sets each channel’s input source. In the Channels inspector, flip +48V on condenser and active-DI channels.' },
      { h: 'Dial the tone', b: 'Channels tab — preamp gain, HPF, gate, compressor, 4-band EQ with a live curve, and 16 bus sends per channel.' },
      { h: 'Save & export', b: 'Scenes tab → save to a slot. Then Export .scn (top-right) to drop the file on USB for the console.' },
    ],
  },
  {
    id: 'import',
    title: 'Import & validate a console file',
    subtitle: 'Bring in a real .scn and check it round-trips cleanly',
    accent: '#22d3ee',
    startTab: 'compat',
    startLabel: 'Open Compat',
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#22d3ee" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12a9 9 0 1 1-3-6.7" /><polyline points="21 3 21 9 15 9" />
      </svg>
    ),
    steps: [
      { h: 'Import your scene', b: 'Top-right “Import .scn”. Unknown nodes are preserved verbatim, so nothing in your file is silently dropped.' },
      { h: 'Round-trip check', b: 'Compat tab → drop the same file. You get a verdict: byte-identical, semantically-identical, or diverges — with a classified list of every delta.' },
      { h: 'Confirm fidelity', b: 'Header “Verify” exports and re-imports the current scene and confirms every parameter survives the trip.' },
      { h: 'Fix & re-export', b: 'Address any divergences in the inspectors, then Export .scn back to the console.' },
    ],
  },
  {
    id: 'cues',
    title: 'Prep a cue list for the show',
    subtitle: 'Scenes → cues → rehearse in Show Mode → protect with safes',
    accent: '#3ddc84',
    startTab: 'cues',
    startLabel: 'Open Cues',
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#3ddc84" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="6 3 20 12 6 21 6 3" />
      </svg>
    ),
    steps: [
      { h: 'Save your scenes', b: 'Scenes tab — build the looks your show needs and save each to a slot. Cues point at slots.' },
      { h: 'Build the cue list', b: 'Cues tab — add cues, set their scene targets, number them, and add optional Follow times to auto-fire the next cue.' },
      { h: 'Rehearse in Show Mode', b: 'Show tab is a high-contrast live surface. GO / BACK transport; press Space to fire the armed cue; drop markers (set break, encore).' },
      { h: 'Protect the ride', b: 'Safes tab — mark the lead-vocal channel safe (or just its preamp) so a scene recall never stomps the A2’s gain rides.' },
    ],
  },
  {
    id: 'agent',
    title: 'Edit by just describing it',
    subtitle: 'Tell the built-in agent what you want in plain English',
    accent: '#a78bfa',
    startAgent: true,
    startLabel: 'Open the agent (⌘J)',
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
      </svg>
    ),
    steps: [
      { h: 'Open the agent', b: 'Press ⌘J (or click the Agent bubble, bottom-left). Type what you want — no menus, no hunting.' },
      { h: 'Speak naturally', b: '“color drums red”, “boost the lows on bass”, “compress the kick at 4:1”, “send vocals to fx 1 at -6 dB”.' },
      { h: 'Review before it lands', b: 'Every request opens a preview listing each step. Apply commits the whole batch as a single undo; Cancel throws it away.' },
      { h: 'Works offline', b: 'A local rules engine handles common commands instantly. For fuzzier intent you can load an on-device model (Setup → Local Agent) — no cloud, no key.' },
    ],
  },
];

export function WelcomeModal({ open, onClose }: Props) {
  const setView = useStore((s) => s.setView);
  const [selected, setSelected] = useState<Guide | null>(null);

  // Reset to the guide grid whenever the modal (re)opens.
  useEffect(() => {
    if (open) setSelected(null);
  }, [open]);

  // Esc closes; mark seen on any close so the auto-open only fires once.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function markSeen() {
    try { localStorage.setItem(WELCOME_SEEN_KEY, '1'); } catch { /* private mode */ }
  }
  function close() {
    markSeen();
    onClose();
  }
  function startGuide(g: Guide) {
    markSeen();
    if (g.startTab) setView(g.startTab);
    onClose();
    // After the modal unmounts, optionally open the agent chat — deferred so
    // the agent's focus() isn't stolen by the closing modal.
    if (g.startAgent) {
      window.setTimeout(() => window.dispatchEvent(new CustomEvent(OPEN_AGENT_EVENT)), 0);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ background: 'rgba(3,5,8,0.72)', backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)' }}
      onMouseDown={close}
    >
      <div
        className="mm-card w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden"
        style={{ animation: 'agent-slide-up 240ms cubic-bezier(0.2,0.9,0.3,1)' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{ borderBottom: '1px solid #1c2431', background: 'linear-gradient(180deg, rgba(59,130,246,0.10) 0%, transparent 100%)' }}
        >
          <div className="flex items-center gap-3">
            <div
              className="flex items-center justify-center shrink-0"
              style={{ width: 38, height: 38, borderRadius: 10, background: 'linear-gradient(135deg, rgba(59,130,246,0.28), rgba(59,130,246,0.06))', border: '1px solid rgba(59,130,246,0.4)' }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" strokeWidth="2" strokeLinecap="round">
                <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" />
                <line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" />
                <line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" />
                <line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" />
              </svg>
            </div>
            <div>
              <div className="text-lg font-bold leading-tight">
                Welcome to <span className="text-accent-blue">Mix</span>Me
              </div>
              <div className="text-[12px] text-console-400">
                {selected ? selected.subtitle : 'Offline scene editor for the Midas M32R — pick a workflow to get going'}
              </div>
            </div>
          </div>
          <button
            onClick={close}
            className="flex items-center justify-center text-console-400 hover:text-console-100 hover:bg-console-800 rounded transition-colors"
            style={{ width: 30, height: 30, fontSize: 20, lineHeight: 1 }}
            title="Close (Esc)"
            type="button"
          >
            ×
          </button>
        </div>

        {/* Body */}
        {selected ? (
          <GuideDetail guide={selected} onBack={() => setSelected(null)} onStart={() => startGuide(selected)} />
        ) : (
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {GUIDES.map((g) => (
                <button
                  key={g.id}
                  onClick={() => setSelected(g)}
                  className="mm-card mm-card-interactive text-left p-4 flex gap-3.5"
                  type="button"
                >
                  <div
                    className="shrink-0 flex items-center justify-center"
                    style={{ width: 42, height: 42, borderRadius: 10, background: `${g.accent}1f`, border: `1px solid ${g.accent}55` }}
                  >
                    {g.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-console-100 leading-snug">{g.title}</div>
                    <div className="text-[12px] text-console-400 mt-0.5 leading-snug">{g.subtitle}</div>
                    <div className="text-[10px] uppercase tracking-widest mt-2" style={{ color: g.accent }}>
                      {g.steps.length} steps →
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {/* Quick keys */}
            <div className="mt-5 pt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-console-400" style={{ borderTop: '1px solid #161d28' }}>
              <span className="text-[10px] uppercase tracking-widest text-console-500">Handy keys</span>
              <span><Kbd>⌘K</Kbd> command palette — jump anywhere</span>
              <span><Kbd>⌘J</Kbd> talk to the agent</span>
              <span><Kbd>⌘Z</Kbd> undo · <Kbd>⇧⌘Z</Kbd> redo</span>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          className="flex items-center justify-between px-6 py-3"
          style={{ borderTop: '1px solid #1c2431', background: 'rgba(10,12,16,0.5)' }}
        >
          <div className="text-[11px] text-console-500">
            Reopen this any time from <span className="text-console-300">Guide</span> in the top bar.
          </div>
          <button
            onClick={close}
            className="px-3.5 py-1.5 text-[12px] font-semibold rounded uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 text-console-200 transition-colors"
            type="button"
          >
            {selected ? 'Close' : 'Explore on my own'}
          </button>
        </div>
      </div>
    </div>
  );
}

function GuideDetail({ guide, onBack, onStart }: { guide: Guide; onBack: () => void; onStart: () => void }) {
  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <button
        onClick={onBack}
        className="text-[11px] uppercase tracking-widest text-console-400 hover:text-console-200 mb-4 inline-flex items-center gap-1.5 transition-colors"
        type="button"
      >
        <span style={{ fontSize: 14, lineHeight: 1 }}>‹</span> All workflows
      </button>

      <div className="flex items-center gap-3 mb-4">
        <div
          className="shrink-0 flex items-center justify-center"
          style={{ width: 44, height: 44, borderRadius: 11, background: `${guide.accent}1f`, border: `1px solid ${guide.accent}55` }}
        >
          {guide.icon}
        </div>
        <div className="text-[16px] font-bold text-console-100">{guide.title}</div>
      </div>

      <ol className="space-y-2.5">
        {guide.steps.map((s, i) => (
          <li key={i} className="flex gap-3.5 mm-card p-3.5" style={{ borderLeft: `3px solid ${guide.accent}` }}>
            <div
              className="shrink-0 flex items-center justify-center font-bold tabular-nums"
              style={{ width: 24, height: 24, borderRadius: 999, background: `${guide.accent}22`, color: guide.accent, fontSize: 12 }}
            >
              {i + 1}
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-console-100">{s.h}</div>
              <div className="text-[12.5px] text-console-300 mt-0.5 leading-relaxed">{s.b}</div>
            </div>
          </li>
        ))}
      </ol>

      <button
        onClick={onStart}
        className="mt-5 w-full py-2.5 rounded-lg text-[13px] font-semibold uppercase tracking-wider text-white transition-transform hover:-translate-y-0.5"
        style={{ background: `linear-gradient(180deg, ${guide.accent} 0%, ${guide.accent}cc 100%)`, border: `1px solid ${guide.accent}` }}
        type="button"
      >
        {guide.startLabel}
      </button>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <span className="px-1.5 py-0.5 mx-0.5 rounded font-mono text-[11px] bg-console-800 border border-console-700 text-console-300">
      {children}
    </span>
  );
}
