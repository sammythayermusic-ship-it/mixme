// Stage view — read-only "who's where" cheat sheet.
//
// The Channels and Console tabs are great for editing one channel at a
// time. They're terrible at answering "show me the band layout" — you have
// to scroll a flat list of 32 numbered strips and read every scribble. This
// view fills that gap with a clustered overview: input channels are
// auto-categorized by name (Kick / Snare / Bass / Lead Vocals / …) and
// rendered as compact cards grouped by section.
//
// All classification lives in core/stageLayout.ts (pure module, smoke
// tested). The view is read-only: no parameter is mutated here. Clicking a
// card jumps to the Channels tab with that channel selected, mirroring how
// SanityModal#jumpTo dispatches selection navigation.

import { useMemo, useState } from 'react';
import { useStore } from '../../core/store';
import {
  buildStageLayout,
  formatStageLayoutCsv,
  formatStageLayoutHtml,
  formatStageLayoutText,
  type StageChannelEntry,
  type StageLayout,
  type StageRole,
} from '../../core/stageLayout';
import { faderToDb } from '../../core/writer';
import { colorHex } from '../common/colors';

// ---------------------------------------------------------------------------
// Inline formatting helpers — kept local so this file has no inbound deps
// on Sheet / Channels rendering helpers (avoids cycles if either grows).
// ---------------------------------------------------------------------------

function fmtDb(fader: number): string {
  const db = faderToDb(fader);
  if (db <= -89.5) return '−∞';
  return (db >= 0 ? '+' : '') + db.toFixed(1);
}

/** Convert a 6-bit (or 8-bit) bitfield to a compact "1, 3, 4" list. */
function bitsToList(field: string, len: number): string {
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    if (field.charAt(i) === '1') out.push(String(i + 1));
  }
  return out.join(', ');
}

// Section accent — a subtle colored stripe along the top of each section
// header. Picked to be evocative-but-quiet at a glance: drums warm-red,
// bass amber, guitars green, vocals cyan, etc. Not load-bearing — purely
// to help the engineer's eye land on the right cluster fast.
const SECTION_ACCENT: Record<StageRole, string> = {
  kick:         '#dc2626', // red
  snare:        '#dc2626',
  tom:          '#b91c1c',
  hat:          '#9a3412',
  cymbal:       '#a16207',
  percussion:   '#7c2d12',
  bass:         '#d97706',
  guitar:       '#15803d',
  keys:         '#059669',
  horns:        '#0d9488',
  strings:      '#0891b2',
  'lead-vocal': '#2563eb',
  bgv:          '#4f46e5',
  tracks:       '#a21caf',
  speech:       '#9333ea',
  unknown:      '#475569',
};

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function StageView() {
  const channels = useStore((s) => s.current.channels);
  const selectRef = useStore((s) => s.selectRef);
  const setView = useStore((s) => s.setView);
  // Surface the current scene's name in the export title so a printout
  // looks like "Stage Layout — Verse 1" instead of a generic block. The
  // operator otherwise has to retype it into Slack / their email tool.
  const sceneName = useStore((s) => s.current.meta.name);

  // Build the layout once per channel-list change. The classifier is pure
  // and cheap (32 scribbles × ~20 regexes), but we still memoize so React
  // doesn't re-walk it during unrelated re-renders.
  const layout = useMemo(() => buildStageLayout(channels), [channels]);

  // View-shaping toolbar state — kept local because it doesn't survive a
  // page reload by design (the operator's filter intent is per-session).
  // The `query` is matched against the channel name and the channel index
  // so an operator can both name-search and number-search from the same
  // input ("vox" or "08").
  const [query, setQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  // Most-recent copy / download action — drives the brief "Copied" /
  // "Downloaded" confirmation badge so the operator gets visual feedback
  // that their click did the thing. Cleared after a short delay.
  const [actionToast, setActionToast] = useState<string | null>(null);

  // Apply the toolbar filters BEFORE rendering. We compute `filteredLayout`
  // from `layout` so the export functions see the same shape the operator
  // sees on screen — "Copy text" with a search query produces a filtered
  // text block. Empty sections are pruned so the printout doesn't carry
  // headers with no entries below them.
  const filteredLayout = useMemo(
    () => applyStageFilters(layout, { query, activeOnly }),
    [layout, query, activeOnly]
  );

  function jumpToChannel(idx: number) {
    selectRef({ kind: 'channel', index: idx });
    setView('channels');
  }

  /** Brief toast helper — fires for both copy + download actions. */
  function flashToast(label: string) {
    setActionToast(label);
    // Toast auto-clears after a couple of seconds. We don't bother
    // cancelling on unmount because the setter is a no-op when the
    // component is gone.
    window.setTimeout(() => {
      setActionToast((current) => (current === label ? null : current));
    }, 1800);
  }

  /** Copy the (filtered) stage layout as text to the clipboard. */
  async function copyTextToClipboard() {
    const title = `Stage Layout${sceneName ? ` — ${sceneName}` : ''}`;
    const text = formatStageLayoutText(filteredLayout, { title });
    try {
      await navigator.clipboard.writeText(text);
      flashToast('Copied');
    } catch {
      // Clipboard API can be unavailable in non-https iframes / older
      // browsers. Fall back to a textarea-based copy so the operator
      // isn't stranded.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        flashToast('Copied');
      } catch {
        flashToast('Copy failed');
      }
      document.body.removeChild(ta);
    }
  }

  /** Download the (filtered) stage layout as a CSV file. */
  function downloadCsv() {
    const text = formatStageLayoutCsv(filteredLayout);
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // ISO stamp keeps a folder of multi-day exports self-sortable, just
    // like the show-log CSV pattern.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `mixme-stage-layout-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    flashToast('Downloaded');
  }

  /**
   * Open a print-ready HTML version of the (filtered) stage layout in a new
   * window so the operator can use the browser print dialog. We prefer
   * `window.open` over a download because the typical workflow is "open,
   * tweak, hit Print, hand it to the band" — never "save the file, double
   * click it later". If the popup is blocked (some kiosk configurations
   * suppress new windows), we fall back to a Blob download so the operator
   * can still get the sheet onto disk.
   */
  function printSheet() {
    const title = `Stage Layout${sceneName ? ` — ${sceneName}` : ''}`;
    const html = formatStageLayoutHtml(filteredLayout, { title });
    const win = window.open('', '_blank', 'noopener,noreferrer');
    if (win) {
      // Streaming via document.write keeps the new window's URL as
      // "about:blank" rather than a blob: URL — operators expect the title
      // bar / file save dialog to read like a normal page, not a long
      // generated path.
      win.document.open();
      win.document.write(html);
      win.document.close();
      flashToast('Opened print view');
      return;
    }
    // Popup blocked — fall back to a download so the operator isn't stuck.
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `mixme-stage-layout-${stamp}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    flashToast('Downloaded');
  }

  const queryActive = query.trim().length > 0;
  const filterActive = queryActive || activeOnly;

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-console-900">
      {/* Header — show name, channel counts, classification quality */}
      <header
        className="px-6 py-3 border-b flex items-center gap-6"
        style={{ borderColor: '#1f2734' }}
      >
        <h1 className="text-sm font-bold uppercase tracking-[0.2em] text-console-200">
          Stage Layout
        </h1>
        <div className="flex items-center gap-4 text-[11px] text-console-400">
          <span>
            <strong className="text-console-100 font-mono text-sm mr-1.5">
              {layout.totalChannels}
            </strong>
            channels
          </span>
          <span>
            <strong className="text-emerald-300 font-mono text-sm mr-1.5">
              {layout.activeChannels}
            </strong>
            live
          </span>
          {layout.unknownCount > 0 && (
            <span title="Channels whose scribble strip didn't match any known instrument role.">
              <strong className="text-amber-300 font-mono text-sm mr-1.5">
                {layout.unknownCount}
              </strong>
              unclassified
            </span>
          )}
          {filterActive && (
            <span
              className="text-console-300"
              title="Counts above are for the full scene; the cards below are filtered."
            >
              <strong className="text-console-100 font-mono text-sm mr-1.5">
                {filteredLayout.totalChannels}
              </strong>
              shown
            </span>
          )}
          <span className="ml-auto text-console-500 italic">
            Classified by scribble strip — read-only.
          </span>
        </div>
      </header>

      {/* Toolbar — search, active-only toggle, export buttons. */}
      <div
        className="px-6 py-2 border-b flex items-center gap-3 bg-console-900/60"
        style={{ borderColor: '#1f2734' }}
      >
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or channel #…"
          aria-label="Filter stage layout by channel name or number"
          className={
            'w-64 px-2 py-1 text-[11px] bg-console-800 border rounded ' +
            'text-console-100 placeholder:text-console-500 ' +
            'focus:outline-none focus:border-console-400 ' +
            'border-console-700'
          }
        />
        <label className="flex items-center gap-1.5 text-[11px] text-console-300 cursor-pointer">
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => setActiveOnly(e.target.checked)}
            className="accent-emerald-500"
          />
          Active only
        </label>
        {filterActive && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setActiveOnly(false);
            }}
            className="text-[11px] text-console-400 hover:text-console-100 underline underline-offset-2"
          >
            Clear filters
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {actionToast && (
            <span
              className="text-[11px] text-emerald-300 font-medium"
              role="status"
              aria-live="polite"
            >
              {actionToast}
            </span>
          )}
          <button
            type="button"
            onClick={copyTextToClipboard}
            disabled={filteredLayout.totalChannels === 0}
            title="Copy a paste-ready text block of the visible cards to the clipboard."
            className={
              'px-2.5 py-1 text-[11px] rounded border ' +
              'bg-console-800 border-console-600 text-console-100 ' +
              'hover:bg-console-700 disabled:opacity-50 disabled:cursor-not-allowed'
            }
          >
            Copy text
          </button>
          <button
            type="button"
            onClick={downloadCsv}
            disabled={filteredLayout.totalChannels === 0}
            title="Download a spreadsheet-friendly CSV of the visible cards."
            className={
              'px-2.5 py-1 text-[11px] rounded border ' +
              'bg-console-800 border-console-600 text-console-100 ' +
              'hover:bg-console-700 disabled:opacity-50 disabled:cursor-not-allowed'
            }
          >
            Download CSV
          </button>
          <button
            type="button"
            onClick={printSheet}
            disabled={filteredLayout.totalChannels === 0}
            title="Open a print-ready stage sheet in a new tab — use ⌘P / Ctrl+P to print."
            className={
              'px-2.5 py-1 text-[11px] rounded border ' +
              'bg-console-800 border-console-600 text-console-100 ' +
              'hover:bg-console-700 disabled:opacity-50 disabled:cursor-not-allowed'
            }
          >
            Print
          </button>
        </div>
      </div>

      {/* Sections */}
      <div className="flex-1 overflow-auto p-4">
        {filteredLayout.sections.length === 0 ? (
          filterActive ? <FilteredEmptyState /> : <EmptyState />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredLayout.sections.map((section) => (
              <Section
                key={section.role}
                role={section.role}
                label={section.label}
                entries={section.entries}
                onJump={jumpToChannel}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toolbar filter helpers
// ---------------------------------------------------------------------------

interface StageFilterState {
  query: string;
  activeOnly: boolean;
}

/**
 * Apply the toolbar filters to a {@link StageLayout}, returning a new
 * layout with the same shape (sections, role order). Empty sections are
 * pruned so the rendered grid never paints a header with zero cards
 * underneath. Counts on the returned layout are recomputed from the
 * filtered entries — operators always want "shown" numbers to agree with
 * what they actually see on screen.
 *
 * Pure helper. Same input always yields the same output. Exported as
 * non-export for symmetry with the read-only nature of this view; tests
 * exercise the exporters via filtered layouts they build by hand.
 */
function applyStageFilters(layout: StageLayout, filter: StageFilterState): StageLayout {
  const { query, activeOnly } = filter;
  const trimmed = query.trim().toLowerCase();
  // Numeric query branch: an all-digits search collapses to "match the
  // channel number", with leading zeros tolerated. So "08" finds ch 8 and
  // "8" does too. We keep substring fallback so "01" can match anything
  // with "01" in the name (e.g. "Vox 01") if the channel number doesn't
  // hit.
  const numericQuery = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null;

  let totalChannels = 0;
  let activeChannels = 0;
  let unknownCount = 0;
  const sections = layout.sections
    .map((section) => {
      const entries = section.entries.filter((e) => {
        if (activeOnly && (e.muted || e.fader <= 0)) return false;
        if (!trimmed) return true;
        const nameHit = e.name && e.name.toLowerCase().includes(trimmed);
        const numHit =
          numericQuery !== null && e.index === numericQuery;
        return Boolean(nameHit || numHit);
      });
      return { ...section, entries };
    })
    .filter((s) => s.entries.length > 0);
  for (const s of sections) {
    totalChannels += s.entries.length;
    for (const e of s.entries) {
      if (!e.muted && e.fader > 0) activeChannels += 1;
    }
    if (s.role === 'unknown') unknownCount = s.entries.length;
  }
  return { sections, totalChannels, unknownCount, activeChannels };
}

function FilteredEmptyState() {
  return (
    <div className="flex h-full items-center justify-center text-console-500 text-sm">
      No channels match your filters.
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

function EmptyState() {
  // Fires when the scene has zero input channels (nominally impossible
  // — defaultScene always seeds 32) or every channel has an empty
  // scribble strip and the unknown bucket itself has zero rows.
  return (
    <div className="flex h-full items-center justify-center text-console-500 text-sm">
      No channels to display. Open a scene or load a .scn file to populate the stage.
    </div>
  );
}

interface SectionProps {
  role: StageRole;
  label: string;
  entries: StageChannelEntry[];
  onJump: (idx: number) => void;
}

function Section({ role, label, entries, onJump }: SectionProps) {
  return (
    <section
      className="rounded border bg-console-800/60 overflow-hidden"
      style={{ borderColor: '#1f2734' }}
    >
      <header
        className="px-3 py-2 flex items-center gap-2 border-b"
        style={{ borderColor: '#1f2734', borderTop: `2px solid ${SECTION_ACCENT[role]}` }}
      >
        <span className="text-[10px] uppercase tracking-[0.18em] font-bold text-console-100">
          {label}
        </span>
        <span className="text-[10px] text-console-500 font-mono ml-auto">
          {entries.length}
        </span>
      </header>
      <div className="p-2 grid grid-cols-2 gap-1.5">
        {entries.map((e) => (
          <ChannelCard key={e.index} entry={e} onJump={onJump} />
        ))}
      </div>
    </section>
  );
}

interface ChannelCardProps {
  entry: StageChannelEntry;
  onJump: (idx: number) => void;
}

function ChannelCard({ entry, onJump }: ChannelCardProps) {
  const dcaList = bitsToList(entry.dca, 8);
  const muteGroupList = bitsToList(entry.muteGroup, 6);
  const isLive = !entry.muted && entry.fader > 0;
  return (
    <button
      type="button"
      onClick={() => onJump(entry.index)}
      title={`Jump to channel ${entry.index} in the Channels editor`}
      className={
        'group text-left rounded border transition px-2 py-1.5 ' +
        'bg-console-900/80 hover:bg-console-700/60 ' +
        'border-console-700 hover:border-console-500 ' +
        (entry.muted ? 'opacity-60' : '')
      }
      style={{ boxShadow: `inset 4px 0 0 0 ${colorHex(entry.color)}` }}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[10px] text-console-400">
          {String(entry.index).padStart(2, '0')}
        </span>
        <span className="flex-1 truncate text-[11px] text-console-100 font-medium">
          {entry.name || <em className="text-console-500 italic">unnamed</em>}
        </span>
        {entry.muted && (
          <span className="text-[9px] uppercase font-bold text-rose-400 tracking-wider">
            mute
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 mt-0.5 text-[10px] text-console-400">
        <span
          className={
            'font-mono ' + (isLive ? 'text-emerald-300' : 'text-console-500')
          }
        >
          {fmtDb(entry.fader)} dB
        </span>
        {dcaList && (
          <span className="font-mono" title="DCA assignments">
            DCA {dcaList}
          </span>
        )}
        {muteGroupList && (
          <span className="font-mono" title="Mute groups">
            MG {muteGroupList}
          </span>
        )}
      </div>
    </button>
  );
}
