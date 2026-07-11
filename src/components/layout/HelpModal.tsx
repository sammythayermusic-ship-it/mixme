import { useEffect, useState } from 'react';
import { useStore } from '../../core/store';
import { lastSavedAt } from '../../core/persistence';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** Format an ISO timestamp as a friendly relative-then-absolute string. */
function formatSavedAt(iso: string | null): string {
  if (!iso) return 'never';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return 'never';
  const diffMs = Date.now() - t.getTime();
  const diffSec = Math.round(diffMs / 1000);
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return t.toLocaleString();
}

export function HelpModal({ open, onClose }: Props) {
  const forgetPersisted = useStore((s) => s.forgetPersisted);
  // Re-read the timestamp every time the modal opens so the "last saved"
  // line is fresh — we don't want to subscribe to localStorage from React.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  useEffect(() => {
    if (open) setSavedAt(lastSavedAt());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  function handleForget() {
    if (
      window.confirm(
        'This will discard the locally saved scene library, edit buffer, ' +
          'and cue list, then reset MixMe to the demo scene. ' +
          'Anything you have already exported is unaffected. Continue?'
      )
    ) {
      forgetPersisted();
      setSavedAt(lastSavedAt());
      onClose();
    }
  }

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-console-900 border border-console-700 rounded-lg max-w-2xl w-full max-h-[85vh] overflow-y-auto p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <div>
            <div className="text-xs uppercase tracking-widest text-console-400">About</div>
            <div className="text-2xl font-bold">
              <span className="text-accent-blue">Mix</span>Me v1
            </div>
            <div className="text-sm text-console-300 mt-1">Offline scene editor for the Midas M32R</div>
          </div>
          <button
            onClick={onClose}
            className="px-2 py-1 text-xs bg-console-700 hover:bg-console-600 border border-console-600 rounded"
          >
            ✕
          </button>
        </div>

        <section className="space-y-4 text-sm text-console-200">
          <div>
            <div className="text-xs uppercase tracking-widest text-console-400 mb-1">What works</div>
            <ul className="list-disc list-inside space-y-0.5 text-[13px]">
              <li>Full M32R parameter model — channels, aux, FX returns, buses, matrices, main LCR, DCAs, FX racks, headamps</li>
              <li>Permissive <span className="font-mono">.scn</span> import that preserves unknown nodes</li>
              <li>Canonical-order <span className="font-mono">.scn</span> export</li>
              <li>100-slot scene library with save / recall / duplicate / rename / delete</li>
              <li>Channel inspector — preamp, gate, comp, 4-band PEQ with live curve, insert routing, 16 bus sends</li>
              <li>Per-channel head amp gain, +48V phantom, polarity invert, HPF (frequency + slope), and channel delay</li>
              <li>Bus, matrix, main, DCA inspectors</li>
              <li>Per-FX-rack editors covering 50+ algorithms with curated knob layouts and a 31-band GEQ strip</li>
              <li>Bank-switched 16-fader strip mirroring the M32R surface</li>
              <li>Undo / redo with a 50-step history (⌘Z, ⇧⌘Z / ⌘Y)</li>
              <li>Cues tab — ordered cue list with GO / BACK transport, scene-slot targets, skip flags, per-cue auto-follow timer with live countdown, duplicate-cue action, in-place rename and reorder; press Space on the Cues view to fire the armed cue. Filter bar above the table narrows what's visible by free-text search, category chip, or color stripe — purely a visual aid, never affects which cue fires.</li>
              <li>Groups tab — DCA &amp; mute-group membership matrix across channels, aux, FX returns, and buses, with per-DCA naming and per-MG activation</li>
              <li>Safes tab — recall filter with per-element block-level safes (whole, EQ, dyn, gate, sends, fader, mute, ...) plus five global safes (DCA assignments, mute-group assignments, routing, setup, FX algorithms); a header badge surfaces the count and a master toggle bypasses the whole filter</li>
              <li>Snippets tab — capture and re-apply slices of a scene (full channel strip, full bus, EQ curve, dynamics, gate, bus sends, FX rack); independent library that survives across scene recalls; JSON import / export</li>
              <li>Tempo tab — tap-tempo BPM, note-division delay calculator (straight / dotted / triplet, whole through 32nd), one-click stamp into FX delay racks, and a high-precision show clock with start / pause / reset</li>
              <li>Show Mode — high-contrast operator surface for live-show playback, with an embedded show log that records every cue fire and operator-dropped marker (set break, encore, FOH ride...) timestamped against both wall clock and show clock; export the log as CSV for post-show review</li>
              <li>Diff tab — domain-aware compare between any two scenes (or current edit buffer vs. saved slot) with friendly dB / Hz / ms labels, kind filters, and per-element grouping</li>
              <li>Save / Load Project — bundle the entire library and cue list into a single JSON file for backup or transfer between machines</li>
              <li>Auto-save to local storage — refresh-safe, with a "Forget saved data" affordance in this dialog</li>
              <li>Editable Setup tab — mute groups, stereo links (channels/buses/aux/FX/matrix), link config, mono, solo, talkback, oscillator</li>
              <li>Channel Templates — one-click scribble strip presets (rock band, worship band, theatre lavs, podium, etc.) with preview, configurable starting channel, and single-undo apply</li>
              <li>Editable Routing — channel sources and rear-panel main / aux / P16 outputs</li>
              <li>Command palette — press <span className="font-mono">⌘K</span> (or <span className="font-mono">Ctrl+K</span>) to fuzzy-jump to any tab, channel by name, bus, FX rack, scene slot, or cue in one keystroke. Shift+Enter on a cue fires it, plain Enter just arms it.</li>
              <li>Round-trip self-test: writer ↔ parser invariant verified across ~2,950 OSC nodes</li>
              <li>Pre-Flight sanity check — header button that scans the current scene + cue list for show-readiness issues (input patch conflicts, sends turned ON but pinned at -∞, channels active with no destination, mute groups suppressing live channels, DCAs at -∞ with members, FX racks with no feed, cues pointing to empty slots, duplicate cue numbers, suspicious +48V on line-level inputs); each row jumps straight to the offending element</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-widest text-console-400 mb-1">Honest caveats</div>
            <ul className="list-disc list-inside space-y-0.5 text-[13px]">
              <li>
                Hardware compatibility is <span className="text-accent-amber">unverified</span>. The writer follows the
                documented OSC node order but byte-for-byte console acceptance needs a real-hardware diff. Best path:
                export a scene from your M32R, import it here, re-export, and compare.
              </li>
              <li>Cue list lives in memory; export it as JSON from the Cues tab to persist between sessions</li>
              <li>OSC live-connect (UDP 10023) is deferred to v2 — the data model is wired for it</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-widest text-console-400 mb-1">Local data</div>
            <div className="text-[13px] text-console-300">
              Your scene library, edit buffer, and cue list are auto-saved to this browser's storage so
              they survive a refresh. Last saved <span className="text-console-100">{formatSavedAt(savedAt)}</span>.
              Exports and downloads are unaffected by clearing.
            </div>
            <div className="mt-2">
              <button
                onClick={handleForget}
                className="px-3 py-1.5 text-[11px] uppercase tracking-widest bg-accent-amber/20 hover:bg-accent-amber/30 border border-accent-amber/60 text-accent-amber rounded"
              >
                Forget saved data
              </button>
            </div>
          </div>

          <div>
            <div className="text-xs uppercase tracking-widest text-console-400 mb-1">Tips</div>
            <ul className="list-disc list-inside space-y-0.5 text-[13px]">
              <li>New here? Hit <span className="text-console-100">Guide</span> in the top-left for step-by-step walkthroughs of the common jobs (build a show, import &amp; validate a console file, prep a cue list)</li>
              <li>The tabs are grouped into <span className="font-mono">Mix · Routing · Show · Tools · Setup</span> — pick a group up top and its sub-tabs appear on the row below</li>
              <li>Click any strip in the bottom fader bank to inspect</li>
              <li>Drag knobs vertically; double-click resets a knob to default; scroll-wheel for fine control</li>
              <li>Use the Scenes tab to organize your show — drag scenes between slots, save state, export to USB</li>
              <li>Build a cue list in the Cues tab to step through your show; the spacebar fires the armed cue while that tab is active. Set a Follow time on a cue to auto-fire the next one after a delay (great for pre-rolls and click-track shows) — pressing GO, BACK, or Reset cancels the timer</li>
              <li>Use the Snippets tab to capture a great-sounding channel strip or EQ once and stamp it onto other channels — undo works on apply</li>
              <li>For a fresh setup, hit the Setup tab and grab a Channel Template — it stamps role-appropriate names + colors onto a contiguous channel range in one click (and one undo step)</li>
              <li>On the Tempo tab, press <span className="font-mono">T</span> to tap a beat from anywhere; click any cell in the delay grid to select a value and Stamp it into a delay-type FX rack</li>
              <li>The Setup tab summarizes mute groups, talkback, solo, and oscillator state from the current scene</li>
              <li>Open the Diff tab whenever the dirty dot lights up to see exactly what you've tweaked since saving</li>
              <li>Use the Safes tab before show time — mark the lead-vocal channel whole-safe (or just its preamp) so the A2's gain rides aren't stomped when the next cue fires; flip the master toggle off to preview a clean recall without losing your safe configuration</li>
              <li>Press <span className="font-mono">⌘K</span> from anywhere to jump to a channel by name, fire a cue, recall a scene, or switch tabs without taking your hands off the keyboard</li>
              <li>In Show Mode: <span className="font-mono">J</span> opens the Cue Jumper to arm a non-adjacent cue without firing; <span className="font-mono">M</span> opens a marker compose box to bookmark the moment with a label; <span className="font-mono">⇧M</span> drops an unlabeled "Marker" instantly so you can keep your eyes on the GO button</li>
              <li>Press Esc to close this dialog</li>
            </ul>
          </div>
        </section>

        <footer className="mt-6 pt-4 border-t border-console-700 flex items-center justify-between text-[11px] text-console-400">
          <div>Built from the project blueprint at MixMe.pdf</div>
          <button
            onClick={onClose}
            className="px-3 py-1 bg-accent-blue hover:bg-blue-500 text-white border border-accent-blue rounded uppercase tracking-wider"
          >
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
