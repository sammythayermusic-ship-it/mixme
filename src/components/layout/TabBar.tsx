import { useEffect, useRef } from 'react';
import { useStore, type ViewTab } from '../../core/store';

// ---------------------------------------------------------------------------
// Two-tier grouped navigation.
//
// The old nav was a single flat row of 18 tabs — accurate but overwhelming,
// especially for a first-time operator who has no map of where anything lives.
// v2 groups the tabs into five task-oriented sections (Mix / Routing / Show /
// Tools / Setup). The PRIMARY row shows the five groups; the SECONDARY row
// shows just the sub-tabs of whichever group the current view belongs to.
//
// The result: five obvious choices instead of eighteen, and the sub-tabs you
// see are always the ones relevant to what you're doing right now.
//
// Group membership is derived from the live `view`, so the nav stays in sync
// no matter who changes the view (command palette, header badges, agent). A
// small per-group memory means clicking back to a group returns you to the
// last sub-tab you had open there rather than snapping to the first.
// ---------------------------------------------------------------------------

type GroupId = 'mix' | 'route' | 'show' | 'tools' | 'setup';

interface Group {
  id: GroupId;
  label: string;
  icon: (active: boolean) => JSX.Element;
  tabs: ViewTab[];
}

/** Human labels for tabs whose id doesn't read well on its own. */
const TAB_LABEL: Partial<Record<ViewTab, string>> = {
  sendmatrix: 'Sends',
  fx: 'FX',
};

function labelFor(id: ViewTab): string {
  return TAB_LABEL[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** One-line "what is this for" caption shown under each sub-tab's tooltip. */
const TAB_HINT: Record<ViewTab, string> = {
  console: 'The mixing surface — fader bays, channel strips, meters',
  channels: 'Channel inspector — preamp, gate, comp, EQ, sends',
  buses: 'Bus / matrix / main inspectors',
  fx: 'FX rack — 50+ algorithms with curated knob layouts',
  sendmatrix: 'Send matrix — every channel-to-bus send at a glance',
  routing: 'Input sources and rear-panel output patching',
  groups: 'DCA & mute-group membership matrix',
  stage: 'Stage layout — arrange inputs by role & position',
  scenes: 'Scene library — save / recall / organize your show',
  cues: 'Cue list — GO / BACK transport, follows, targets',
  show: 'Show Mode — high-contrast live playback surface',
  snippets: 'Capture & re-apply slices of a scene',
  safes: 'Recall safes — protect elements from scene recall',
  tempo: 'Tap tempo, delay calculator, show clock',
  sheet: 'Printable patch & input lists',
  diff: 'Compare any two scenes, parameter by parameter',
  compat: 'Round-trip a console .scn to check compatibility',
  setup: 'Links, mute groups, talkback, oscillator, templates, agent',
};

const stroke = (active: boolean) => (active ? '#e8ecf5' : '#7b8698');

const GROUPS: Group[] = [
  {
    id: 'mix',
    label: 'Mix',
    icon: (a) => (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke(a)} strokeWidth="2" strokeLinecap="round">
        <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" />
      </svg>
    ),
    tabs: ['console', 'channels', 'buses', 'fx', 'sendmatrix'],
  },
  {
    id: 'route',
    label: 'Routing',
    icon: (a) => (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke(a)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" />
        <path d="M6 16V9a4 4 0 0 1 4-4h5" /><path d="M15 5l3-3M15 5l3 3" />
      </svg>
    ),
    tabs: ['routing', 'groups', 'stage'],
  },
  {
    id: 'show',
    label: 'Show',
    icon: (a) => (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke(a)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="6 3 20 12 6 21 6 3" fill={a ? 'rgba(59,130,246,0.25)' : 'none'} />
      </svg>
    ),
    tabs: ['scenes', 'cues', 'show', 'snippets', 'safes'],
  },
  {
    id: 'tools',
    label: 'Tools',
    icon: (a) => (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke(a)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" />
      </svg>
    ),
    tabs: ['tempo', 'sheet', 'diff', 'compat'],
  },
  {
    id: 'setup',
    label: 'Setup',
    icon: (a) => (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke(a)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H1a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 2.6 7a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H7a1.6 1.6 0 0 0 1-1.5V1a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V7a1.6 1.6 0 0 0 1.5 1H23a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" />
      </svg>
    ),
    tabs: ['setup'],
  },
];

/** Reverse index: which group owns a given view. */
const GROUP_OF: Record<ViewTab, GroupId> = (() => {
  const m = {} as Record<ViewTab, GroupId>;
  for (const g of GROUPS) for (const t of g.tabs) m[t] = g.id;
  return m;
})();

export function TabBar() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);

  const activeGroup = GROUP_OF[view] ?? 'mix';
  const group = GROUPS.find((g) => g.id === activeGroup) ?? GROUPS[0];

  // Per-group memory of the last sub-tab visited, so jumping between groups
  // feels like returning to where you left off rather than a hard reset.
  const lastTab = useRef<Record<GroupId, ViewTab>>({
    mix: 'console', route: 'routing', show: 'cues', tools: 'tempo', setup: 'setup',
  });
  useEffect(() => {
    lastTab.current[activeGroup] = view;
  }, [view, activeGroup]);

  function openGroup(g: Group) {
    if (g.id === activeGroup) return;
    setView(lastTab.current[g.id] ?? g.tabs[0]);
  }

  return (
    <nav className="mm-nav select-none">
      {/* Primary row — five task groups */}
      <div className="mm-nav-primary">
        {GROUPS.map((g) => {
          const on = g.id === activeGroup;
          return (
            <button
              key={g.id}
              onClick={() => openGroup(g)}
              className={'mm-group' + (on ? ' mm-group-on' : '')}
              title={`${g.label} — ${g.tabs.map(labelFor).join(', ')}`}
              type="button"
            >
              <span className="mm-group-icon">{g.icon(on)}</span>
              <span>{g.label}</span>
            </button>
          );
        })}
      </div>

      {/* Secondary row — sub-tabs of the active group */}
      <div className="mm-nav-secondary">
        {group.tabs.map((id) => {
          const on = view === id;
          return (
            <button
              key={id}
              onClick={() => setView(id)}
              className={'mm-subtab' + (on ? ' mm-subtab-on' : '')}
              title={TAB_HINT[id]}
              type="button"
            >
              {labelFor(id)}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
