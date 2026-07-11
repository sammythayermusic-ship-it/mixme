// Channel Templates picker — apply a curated scribble-strip preset to a
// contiguous range of input channels.
//
// Workflow:
//   1. Engineer picks a template (rock band, worship, theatre lavs, …).
//   2. The card expands to show the channel-by-channel preview and a
//      "starts at channel N" stepper. Default start comes from the
//      template; valid range is clamped so the template never overruns
//      channel 32.
//   3. Hitting Apply runs the store's `applyChannelTemplate` action — a
//      single batched mutation that goes through history, so the operator
//      can undo the whole stamp with one ⌘Z.
//
// What templates do NOT touch: fader, EQ, dynamics, gates, sends, routing,
// safes, FX. Audio shaping belongs in the snippet library where the
// engineer captures and re-applies their own signature settings.

import { useState } from 'react';
import { useStore } from '../../core/store';
import { CHANNEL_TEMPLATES, maxStartFor, type ChannelTemplate } from '../../core/channelTemplates';
import { colorHex } from '../common/colors';

interface PreviewRowProps {
  channelIdx: number;
  name: string;
  colorHex: string;
  /** True when this row would replace a non-empty existing label. */
  overwrites: boolean;
}

function PreviewRow({ channelIdx, name, colorHex: hex, overwrites }: PreviewRowProps) {
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className="font-mono text-console-400 w-7 text-right">
        {String(channelIdx).padStart(2, '0')}
      </span>
      <span
        className="inline-block w-3 h-3 rounded-sm border border-black/40"
        style={{ background: hex }}
      />
      <span className="font-mono text-console-100 truncate flex-1">
        {name || <span className="italic text-console-500">(cleared)</span>}
      </span>
      {overwrites && (
        <span
          title="This channel already has a label — applying will overwrite it."
          className="text-[9px] uppercase tracking-widest text-accent-amber"
        >
          OW
        </span>
      )}
    </div>
  );
}

interface TemplateCardProps {
  tmpl: ChannelTemplate;
  expanded: boolean;
  onExpand: () => void;
  onCollapse: () => void;
}

function TemplateCard({ tmpl, expanded, onExpand, onCollapse }: TemplateCardProps) {
  const channels = useStore((s) => s.current.channels);
  const applyChannelTemplate = useStore((s) => s.applyChannelTemplate);

  const maxStart = maxStartFor(tmpl);
  const [start, setStart] = useState(Math.min(tmpl.defaultStart, maxStart));

  function clampStart(n: number): number {
    if (!Number.isFinite(n)) return 1;
    return Math.max(1, Math.min(maxStart, Math.round(n)));
  }

  function onApply() {
    const written = applyChannelTemplate(tmpl.id, clampStart(start));
    if (written === 0) return;
    onCollapse();
  }

  // Glanceable color strip — first 8 colors in the template, used as a
  // visual signature of the preset on the collapsed card.
  const swatchColors = tmpl.slots.slice(0, 12).map((s) => colorHex(s.color));

  return (
    <div className="bg-console-800 border border-console-700 rounded">
      <button
        onClick={expanded ? onCollapse : onExpand}
        className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left hover:bg-console-700/50 transition rounded"
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm text-console-100">{tmpl.name}</span>
            <span className="text-[10px] text-console-500">{tmpl.span} ch</span>
          </div>
          <div className="text-[11px] text-console-400 truncate">{tmpl.description}</div>
        </div>
        <div className="flex items-center gap-px">
          {swatchColors.map((c, i) => (
            <span
              key={i}
              className="inline-block w-2 h-4 first:rounded-l last:rounded-r border-y border-black/30 first:border-l last:border-r"
              style={{ background: c }}
            />
          ))}
        </div>
        <span className="text-console-400 text-xs ml-2">{expanded ? '▾' : '▸'}</span>
      </button>

      {expanded && (
        <div className="border-t border-console-700 p-3 space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <label className="flex items-center gap-2 text-[11px] text-console-300">
              <span className="uppercase tracking-widest text-console-400">Starts at ch</span>
              <input
                type="number"
                min={1}
                max={maxStart}
                value={start}
                onChange={(e) => setStart(clampStart(parseInt(e.target.value, 10)))}
                className="w-16 bg-console-900 border border-console-700 rounded px-2 py-0.5 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue"
              />
              <span className="text-[10px] text-console-500">
                (1–{maxStart}, covers ch {clampStart(start)}–
                {Math.min(32, clampStart(start) + tmpl.span - 1)})
              </span>
            </label>
            <button
              onClick={onApply}
              className="px-3 py-1 text-xs bg-accent-blue text-white border border-accent-blue rounded uppercase tracking-wider hover:bg-blue-500 ml-auto"
              title="Stamps name + color (and optional icon) onto the targeted channels. Undoable with ⌘Z."
            >
              Apply
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 max-h-72 overflow-y-auto pr-1">
            {tmpl.slots.map((slot) => {
              const idx = clampStart(start) + slot.offset;
              if (idx > 32) return null;
              const existing = channels[idx - 1]?.config.name ?? '';
              const overwrites = existing.trim().length > 0 && existing !== slot.name;
              return (
                <PreviewRow
                  key={slot.offset}
                  channelIdx={idx}
                  name={slot.name}
                  colorHex={colorHex(slot.color)}
                  overwrites={overwrites}
                />
              );
            })}
          </div>

          <div className="text-[10px] text-console-500 leading-snug">
            Templates only touch the scribble strip (name + color). Fader, EQ,
            dynamics, gates, sends, and routing are left alone — capture and
            re-apply those from the Snippets tab.
          </div>
        </div>
      )}
    </div>
  );
}

export function ChannelTemplatesPanel() {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
      <div className="flex items-baseline justify-between">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            Channel Templates
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            One-click scribble strip presets for common live-sound patches.
            Pick a template to preview the labels and starting channel before
            applying.
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        {CHANNEL_TEMPLATES.map((t) => (
          <TemplateCard
            key={t.id}
            tmpl={t}
            expanded={expandedId === t.id}
            onExpand={() => setExpandedId(t.id)}
            onCollapse={() => setExpandedId(null)}
          />
        ))}
      </div>
    </div>
  );
}
