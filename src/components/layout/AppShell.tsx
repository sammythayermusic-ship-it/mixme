import { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from '../../core/store';
import { AgentBar } from './AgentBar';
import { CommandPalette } from './CommandPalette';
import { Header } from './Header';
import { TabBar } from './TabBar';
import { WelcomeModal, WELCOME_SEEN_KEY, OPEN_GUIDE_EVENT } from './WelcomeModal';
// Frequently-used surfaces are imported eagerly so the boot path is
// instant. Console is the default landing tab; Channels and Buses are the
// most-used edit surfaces.
import { ConsoleView } from '../console/ConsoleView';
import { ChannelsView } from '../channels/ChannelsView';
import { BusesView } from '../buses/BusesView';
import { FaderBank } from '../channels/FaderBank';

// Heavier or less-used tabs are code-split. React.lazy + Suspense splits
// each import out into its own chunk, so first paint doesn't pay for code
// the operator hasn't asked to render yet. The fallback is a small loader
// — these chunks are usually <100 KB so the wait is barely perceptible on
// a fresh tab switch.
const FxView           = lazy(() => import('../fx/FxView').then(m => ({ default: m.FxView })));
const RoutingView      = lazy(() => import('../routing/RoutingView').then(m => ({ default: m.RoutingView })));
const SceneManagerView = lazy(() => import('../scenes/SceneManagerView').then(m => ({ default: m.SceneManagerView })));
const CuesView         = lazy(() => import('../cues/CuesView').then(m => ({ default: m.CuesView })));
const ShowView         = lazy(() => import('../show/ShowView').then(m => ({ default: m.ShowView })));
const GroupsView       = lazy(() => import('../groups/GroupsView').then(m => ({ default: m.GroupsView })));
const SafesView        = lazy(() => import('../safes/SafesView').then(m => ({ default: m.SafesView })));
const SheetView        = lazy(() => import('../sheet/SheetView').then(m => ({ default: m.SheetView })));
const StageView        = lazy(() => import('../stage/StageView').then(m => ({ default: m.StageView })));
const SendMatrixView   = lazy(() => import('../sends/SendMatrixView').then(m => ({ default: m.SendMatrixView })));
const SetupView        = lazy(() => import('../setup/SetupView').then(m => ({ default: m.SetupView })));
const SnippetsView     = lazy(() => import('../snippets/SnippetsView').then(m => ({ default: m.SnippetsView })));
const TempoView        = lazy(() => import('../tempo/TempoView').then(m => ({ default: m.TempoView })));
const DiffView         = lazy(() => import('../diff/DiffView').then(m => ({ default: m.DiffView })));
const CompatView       = lazy(() => import('../compat/CompatView').then(m => ({ default: m.CompatView })));

export function AppShell() {
  const view = useStore((s) => s.view);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const goNext = useStore((s) => s.goNext);

  // Command palette open state. We toggle on Cmd/Ctrl+K from anywhere — the
  // palette itself is responsible for closing.
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Getting Started overlay. Auto-opens once for a fresh install (gated on a
  // localStorage flag) and is reopenable any time via the OPEN_GUIDE_EVENT
  // window event that the header's "Guide" button dispatches.
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  useEffect(() => {
    let seen = false;
    try { seen = localStorage.getItem(WELCOME_SEEN_KEY) === '1'; } catch { /* private mode */ }
    if (!seen) setWelcomeOpen(true);
    const open = () => setWelcomeOpen(true);
    window.addEventListener(OPEN_GUIDE_EVENT, open);
    return () => window.removeEventListener(OPEN_GUIDE_EVENT, open);
  }, []);

  // Global keyboard shortcuts:
  //   Cmd/Ctrl+K   open command palette (always — even from inputs, because
  //                operators expect ⌘K to be a true global)
  //   Cmd/Ctrl+Z   undo
  //   Shift+Cmd/Ctrl+Z, Cmd/Ctrl+Y   redo
  //   Space        GO (fire armed cue) — only on the Cues and Show views
  useEffect(() => {
    function isEditable(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }
    function onKeyDown(e: KeyboardEvent) {
      // ⌘K runs unconditionally — even while typing in an input, because
      // engineers reach for this from anywhere. We don't preventDefault for
      // text-area / input-internal shortcuts unless we're actually claiming
      // the key.
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (isEditable(e.target)) return;
      if (
        e.code === 'Space' &&
        (view === 'cues' || view === 'show') &&
        !e.metaKey && !e.ctrlKey && !e.altKey
      ) {
        e.preventDefault();
        goNext();
        return;
      }
      if (!mod) return;
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        redo();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, goNext, view]);

  // The Console tab brings its own fader bay (the surface bottom half), so
  // we suppress the docked FaderBank when it's active. The Show tab is the
  // operator's live-show focus surface — backstage and dim, with no need for
  // a fader strip — so we hide the dock there too. On every other tab the
  // dockable FaderBank stays put: engineers expect to control levels from
  // anywhere in the app.
  const showDockedFaders = view !== 'console' && view !== 'show';

  return (
    <div className="flex flex-col h-full hw-chassis">
      <Header />
      <AgentBar />
      <TabBar />
      <main className="flex-1 overflow-hidden flex">
        {view === 'console' && <ConsoleView />}
        {view === 'channels' && <ChannelsView />}
        {view === 'buses' && <BusesView />}
        {/* Lazy-loaded tabs share a single Suspense boundary so the loader
            never appears mid-render of an already-mounted view. */}
        <Suspense fallback={<TabLoading />}>
          {view === 'fx' && <FxView />}
          {view === 'routing' && <RoutingView />}
          {view === 'groups' && <GroupsView />}
          {view === 'safes' && <SafesView />}
          {view === 'scenes' && <SceneManagerView />}
          {view === 'cues' && <CuesView />}
          {view === 'show' && <ShowView />}
          {view === 'snippets' && <SnippetsView />}
          {view === 'tempo' && <TempoView />}
          {view === 'sheet' && <SheetView />}
          {view === 'stage' && <StageView />}
          {view === 'sendmatrix' && <SendMatrixView />}
          {view === 'diff' && <DiffView />}
          {view === 'compat' && <CompatView />}
          {view === 'setup' && <SetupView />}
        </Suspense>
      </main>
      {showDockedFaders && <FaderBank />}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <WelcomeModal open={welcomeOpen} onClose={() => setWelcomeOpen(false)} />
    </div>
  );
}

/** Suspense fallback for code-split tabs. Sized to fill the main pane so the
 *  layout doesn't jump while the chunk arrives. */
function TabLoading() {
  return (
    <div className="flex-1 flex items-center justify-center text-console-500 text-xs uppercase tracking-widest">
      Loading…
    </div>
  );
}
