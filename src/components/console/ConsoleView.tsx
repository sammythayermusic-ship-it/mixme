// Top-level layout that mirrors the M32R surface from the photo.
// The whole console sits inside a metallic outer frame with rack ears
// and mounting holes, like a real piece of equipment in a road case.
//
// Scaling: the console design has a natural footprint (~1340×860) chosen
// to match the M32R's physical proportions when viewed at 1:1. Smaller
// windows would otherwise crop or scroll, which destroys the
// looks-like-the-real-board fidelity that motivates this view in the first
// place. Instead we measure the available viewport and apply a uniform
// transform: scale() so the entire surface fits whatever space it has,
// preserving every panel's relative size and position. The user always
// sees the *whole* console, just smaller on smaller windows.

import { useLayoutEffect, useRef, useState } from 'react';
import { TalkbackPanel } from './panels/TalkbackPanel';
import { MonitorPanel, RecPanel } from './panels/MonitorPanel';
import { CentralDisplay } from './panels/CentralDisplay';
import { PreampPanel } from './panels/PreampPanel';
import { EqualiserPanel } from './panels/EqualiserPanel';
import { GatePanel, DynamicsPanel } from './panels/GateDynPanel';
import { AssignPanel } from './panels/AssignPanel';
import { MainBusPanel } from './panels/MainBusPanel';
import { FaderLayerPanel } from './panels/FaderLayerPanel';
import { ConsoleFaderBay } from './ConsoleFaderBay';

/** Compute a uniform scale factor that fits the (measured-natural-size) console
 *  content inside the observed container. Scales BOTH directions — on small
 *  windows we shrink to fit; on larger windows (the FOH-engineer's typical
 *  big external monitor) we grow uniformly so the surface fills the screen
 *  and knobs / faders / text all read at a comfortable size. We cap the
 *  upscaling at MAX_SCALE because beyond that the textures start to read
 *  pixellated — knob bevels and fader caps were drawn against the natural
 *  pixel grid.
 *
 *  We measure the content's natural layout size with `offsetWidth`/
 *  `offsetHeight` rather than hardcoding it, because the panel stack height
 *  drifts every time someone tweaks padding or label sizes — and a hardcoded
 *  number that's even slightly short clips the fader bay off the bottom of
 *  the viewport. */
const MAX_SCALE = 4.0;
function useFitToViewport() {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  // Naturally-laid-out dimensions of the content. Both the visible wrapper's
  // post-scale size AND the scale math depend on these. We seed with sane
  // defaults so the first paint isn't visibly off — the ResizeObserver
  // overrides them within one frame of mount.
  const [naturalW, setNaturalW] = useState(1340);
  const [naturalH, setNaturalH] = useState(1060);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;
    function update() {
      if (!container || !content) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      // offsetWidth/offsetHeight report the layout (pre-transform) size, so
      // they stay honest even after we apply the scale transform below.
      const nw = content.offsetWidth;
      const nh = content.offsetHeight;
      if (cw === 0 || ch === 0 || nw === 0 || nh === 0) return;
      setNaturalW(nw);
      setNaturalH(nh);
      setScale(Math.min(cw / nw, ch / nh, MAX_SCALE));
    }
    update();
    const ro = new ResizeObserver(update);
    ro.observe(container);
    ro.observe(content);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  return { containerRef, contentRef, scale, naturalW, naturalH };
}

function RackEar({ side }: { side: 'left' | 'right' }) {
  return (
    <div className={`hw-rack-holes hw-rack-holes--${side}`}>
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="hw-rack-hole" />
      ))}
    </div>
  );
}

export function ConsoleView() {
  const { containerRef, contentRef, scale, naturalW, naturalH } = useFitToViewport();
  return (
    <div
      ref={containerRef}
      className="hw-frame flex-1 overflow-hidden relative flex items-center justify-center"
    >
      <RackEar side="left" />
      <RackEar side="right" />

      {/* The console chassis is rendered at its natural laid-out size, then
          uniformly scaled so it always fits the viewport. The outer wrapper
          reserves the post-scale footprint so the parent flexbox sees the
          right dimensions and the rack ears frame the chassis tightly; the
          inner div carries the actual transform and is what we measure. */}
      <div
        style={{
          width: naturalW * scale,
          height: naturalH * scale,
          flexShrink: 0,
        }}
      >
        <div
          ref={contentRef}
          className="hw-chassis rounded-[3px] border border-[#000] shadow-inner relative"
          style={{
            // Natural chassis width chosen so the console aspect ratio fills
            // a typical wide FOH-engineer monitor edge-to-edge at scale 1.
            // Panels still cluster around the middle of the chassis (the
            // `max-w-[1500px] mx-auto` below holds the panel stack at its
            // M32R-faithful proportions); the extra chassis width on each
            // side reads as the generous matte-black side bezels of the
            // physical board. Natural height flows from the panel stack +
            // fader bay; transform: scale() shrinks visually without
            // touching the layout box, so offsetWidth/offsetHeight stay
            // honest for the next observer tick.
            width: 2000,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {/* MIDAS brand mark in top-right corner of the chassis — silkscreened
              on the bezel like the real console. */}
          <div className="absolute top-1.5 right-3 z-10 text-right leading-none">
            <div className="hw-brand">MIDAS</div>
            <div className="hw-brand-sub mt-0.5">M32R · Live</div>
          </div>

          {/* Status LEDs in top-left corner — Power / Sync / USB */}
          <div className="absolute top-2 left-3 z-10 flex items-center gap-2">
            <StatusLed label="Pwr"  color="#3ddc84" on />
            <StatusLed label="Sync" color="#22d3ee" on />
            <StatusLed label="USB"  color="#f3a712" />
          </div>

          <div className="mx-auto max-w-[1700px] px-3 pt-7 pb-3 flex flex-col gap-2.5">
            {/* TOP HALF — control surface. */}
            <div className="flex gap-2.5 items-start">
              {/* LEFT — preamp / EQ / dynamics column */}
              <div className="flex flex-col gap-2.5 flex-shrink-0">
                <div className="flex gap-2">
                  <TalkbackPanel />
                  <MonitorPanel />
                  <RecPanel />
                </div>
                <PreampPanel />
                <EqualiserPanel />
                <div className="flex gap-2">
                  <GatePanel />
                  <DynamicsPanel />
                </div>
              </div>

              {/* RIGHT — display + assign/main/layer. The bottom row uses
                  justify-between so the three fixed-width panels distribute
                  across the full right-column width instead of clustering at
                  the left, matching the physical M32R where ASSIGN sits at
                  the left edge of the right area, MAIN BUS in the middle,
                  and FADER LAYER pinned to the right edge. */}
              <div className="flex flex-col gap-2.5 flex-1 min-w-0">
                <CentralDisplay />
                <div className="flex gap-2 justify-between">
                  <AssignPanel />
                  <MainBusPanel />
                  <FaderLayerPanel />
                </div>
              </div>
            </div>

            {/* BOTTOM HALF — fader bay */}
            <ConsoleFaderBay />
          </div>
        </div>
      </div>
    </div>
  );
}

function StatusLed({ label, color, on }: { label: string; color: string; on?: boolean }) {
  return (
    <div className="flex items-center gap-1 leading-none">
      <div
        className="w-1.5 h-1.5 rounded-full"
        style={{
          background: on ? color : '#0a0c10',
          boxShadow: on
            ? `0 0 4px ${color}, inset 0 0 0 1px ${color}`
            : 'inset 0 0 0 1px #1a1d22',
        }}
      />
      <div className="hw-label-sm" style={{ fontSize: 6.5 }}>{label}</div>
    </div>
  );
}
