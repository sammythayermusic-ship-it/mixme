// OSC live-connect bridge panel.
//
// Surfaces the OscClient's connection state in the Setup tab so the
// engineer can see (a) the wiring exists, (b) what host/port to point at,
// and (c) why a plain browser tab can't actually talk UDP — the panel
// transitions to an explanatory error state when there's no desktop shell
// hook, instead of silently sitting in `connecting` forever.
//
// MockTransport vs BrowserBridgeTransport: the panel defaults to the
// browser bridge so a real desktop build "just works"; toggling Mock mode
// gives the engineer a no-network preview where /info, fader pushes, and
// the keepalive loop can be exercised end-to-end without a console. Useful
// for demoing the workflow ahead of a hardware test.
//
// Today nothing in MixMe automatically pushes parameter changes over OSC —
// wiring the store edits to `client.setFader(…)` is a follow-up. The
// panel exists so the OSC stack ships with a visible, testable affordance
// rather than living as dead code in the bundle.

import { useEffect, useRef, useState } from 'react';
import { OscClient } from '../../core/osc/client';
import {
  BrowserBridgeTransport,
  MockTransport,
  type OscTransport,
  type OscTransportState,
} from '../../core/osc/transport';
import { encodeMessage, sArg } from '../../core/osc/protocol';

type Mode = 'mock' | 'bridge';

const STATE_LABEL: Record<OscTransportState, { text: string; color: string }> = {
  idle:       { text: 'Idle',        color: '#6b7280' },
  connecting: { text: 'Connecting…', color: '#3b82f6' },
  connected:  { text: 'Connected',   color: '#22c55e' },
  closed:     { text: 'Closed',      color: '#6b7280' },
  error:      { text: 'Error',       color: '#ef4444' },
};

export function OscBridgePanel() {
  const [host, setHost] = useState('192.168.1.10');
  const [port, setPort] = useState(10023);
  const [mode, setMode] = useState<Mode>('bridge');
  const [state, setState] = useState<OscTransportState>('idle');
  const [info, setInfo] = useState({ name: '', firmware: '', rx: 0, tx: 0 });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);

  // We use refs (not React state) for the client + transport pair so that
  // re-renders don't re-construct them mid-connection. The Connect button
  // is the only mutation point.
  const clientRef = useRef<OscClient | null>(null);
  const transportRef = useRef<OscTransport | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Tear down on unmount so we don't leak a keepalive timer when the
  // engineer switches tabs away from Setup.
  useEffect(() => {
    return () => {
      tickRef.current && clearInterval(tickRef.current);
      clientRef.current?.disconnect().catch(() => {});
    };
  }, []);

  function buildTransport(m: Mode): OscTransport {
    return m === 'mock' ? new MockTransport() : new BrowserBridgeTransport();
  }

  async function connect() {
    setErrorMsg(null);
    setRecent([]);
    setInfo({ name: '', firmware: '', rx: 0, tx: 0 });
    const t = buildTransport(mode);
    transportRef.current = t;
    const c = new OscClient(t, {
      log: (s) => setRecent((r) => [s, ...r].slice(0, 8)),
    });
    clientRef.current = c;

    // Surface every received message as a one-line entry in the recent log
    // — the engineer wants to see the keepalive responses come back during
    // a live show, not just stare at the rxCount counter.
    c.subscribe('', (m) => {
      setRecent((r) => {
        const next = [`◀ ${m.address}`, ...r];
        return next.slice(0, 8);
      });
    });
    c.transport.onStateChange((s) => {
      setState(s);
      setErrorMsg(s === 'error' ? c.transport.lastError : null);
    });

    // Poll the client's tx/rx counters at 4Hz so the UI shows a live
    // "packets in / out" without us having to lift the counters into
    // observable state every send.
    tickRef.current && clearInterval(tickRef.current);
    tickRef.current = setInterval(() => {
      const ci = c.info;
      setInfo({
        name: ci.consoleName ?? '',
        firmware: ci.firmware ?? '',
        rx: ci.rxCount,
        tx: ci.txCount,
      });
    }, 250);

    try {
      await c.connect(host, port);
    } catch (e: any) {
      setErrorMsg(e?.message ?? String(e));
    }
  }

  async function disconnect() {
    tickRef.current && clearInterval(tickRef.current);
    tickRef.current = null;
    await clientRef.current?.disconnect().catch(() => {});
  }

  // Demo button (mock mode only) — synthesises an /info reply on the fake
  // wire so the engineer can see the round-trip flow even with no console.
  function fireMockInfoReply() {
    const t = transportRef.current;
    if (!(t instanceof MockTransport) || t.state !== 'connected') return;
    t.inject(
      encodeMessage('/info', [
        sArg('192.168.1.10'),
        sArg('mock-console'),
        sArg('M32R'),
        sArg('1.18 (mock)'),
      ])
    );
  }

  const verdict = STATE_LABEL[state];
  const connected = state === 'connected';

  return (
    <div className="bg-console-900 border border-console-700 rounded p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs uppercase tracking-widest text-console-300 font-semibold">
            OSC Live-Connect (preview)
          </div>
          <div className="text-[10px] text-console-500 mt-0.5">
            Talk to a real M32R at <code>UDP 10023</code>. Requires the desktop shell — a plain browser tab can't open UDP sockets.
          </div>
        </div>
        <div
          className="px-2 py-0.5 rounded text-[10px] uppercase tracking-widest font-bold whitespace-nowrap"
          style={{ background: verdict.color + '22', color: verdict.color }}
        >
          {verdict.text}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-end">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Host</div>
          <input
            type="text"
            value={host}
            disabled={connected}
            onChange={(e) => setHost(e.target.value)}
            className="w-full bg-console-800 border border-console-600 rounded px-2 py-1 text-xs font-mono"
            placeholder="192.168.1.10"
          />
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Port</div>
          <input
            type="number"
            value={port}
            disabled={connected}
            onChange={(e) => setPort(Number(e.target.value) || 10023)}
            className="w-20 bg-console-800 border border-console-600 rounded px-2 py-1 text-xs font-mono"
          />
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">Transport</div>
          <select
            value={mode}
            disabled={connected}
            onChange={(e) => setMode(e.target.value as Mode)}
            className="bg-console-800 border border-console-600 rounded px-2 py-1 text-xs"
          >
            <option value="bridge">Desktop bridge</option>
            <option value="mock">Mock (loopback)</option>
          </select>
        </div>
        <div className="flex gap-2">
          {!connected ? (
            <button
              onClick={connect}
              className="px-3 py-1 text-xs bg-accent-blue text-white border border-accent-blue rounded uppercase tracking-wider hover:bg-blue-500"
            >
              Connect
            </button>
          ) : (
            <button
              onClick={disconnect}
              className="px-3 py-1 text-xs bg-console-800 hover:bg-console-700 border border-console-600 rounded uppercase tracking-wider"
            >
              Disconnect
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="text-[11px] text-red-400 border border-red-900/50 bg-red-950/20 rounded p-2">
          {errorMsg}
        </div>
      )}

      {(connected || info.tx > 0) && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <Stat label="Console" value={info.name || '—'} />
          <Stat label="Firmware" value={info.firmware || '—'} />
          <Stat label="RX" value={String(info.rx)} mono />
          <Stat label="TX" value={String(info.tx)} mono />
        </div>
      )}

      {connected && mode === 'mock' && (
        <div className="flex items-center justify-between gap-2 text-[10px] text-console-400">
          <span>
            Mock mode — no real socket. Inject a fake /info reply to exercise the dispatch path:
          </span>
          <button
            onClick={fireMockInfoReply}
            className="px-2 py-0.5 text-[10px] bg-console-800 hover:bg-console-700 border border-console-600 rounded"
          >
            Inject /info
          </button>
        </div>
      )}

      {recent.length > 0 && (
        <div className="border-t border-console-700 pt-2">
          <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
            Recent traffic
          </div>
          <ul className="font-mono text-[10.5px] space-y-0.5 text-console-300 max-h-24 overflow-y-auto">
            {recent.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="border border-console-700 bg-console-800 rounded px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-widest text-console-400">{label}</div>
      <div className={'text-xs ' + (mono ? 'font-mono' : '') + ' text-console-100'}>{value}</div>
    </div>
  );
}
