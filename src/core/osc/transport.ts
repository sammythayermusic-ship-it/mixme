// OSC transport interface + a loopback Mock transport for tests / dry runs.
//
// Why an interface and not a hard dependency on UDP? The browser cannot
// speak UDP — that's the whole reason OSC live-connect is gated on a
// desktop shell (Tauri / Electron). By splitting the protocol layer
// (`protocol.ts`, browser-pure) from the transport, MixMe can:
//
//   1. Run all the OSC code in the browser today: the protocol layer is
//      fully testable, and the UI surface ("Open OSC bridge", connection
//      indicator, fader-edit relay-to-console) can be wired against a
//      MockTransport so the engineer can see what live-connect *will*
//      look like before there's a console attached.
//
//   2. Drop in a real UDP transport later when the desktop shell exists,
//      with no changes to `client.ts` or the React surface — the shell
//      just exposes a small RPC the BrowserBridgeTransport (below)
//      calls into.
//
// State machine (kept in the transport so the UI can render it):
//
//     idle ──connect()─▶ connecting ──ready─▶ connected
//                              │              │
//                              │              ├──disconnect()─▶ closed
//                              │              └──error event──▶ error
//                              └────error event───────────────▶ error
//
// `error` and `closed` are terminal — call `connect()` again to restart.
// Errors carry a human-readable reason via `lastError` so the UI doesn't
// have to listen to a separate event.

export type OscTransportState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'closed'
  | 'error';

export interface OscTransport {
  /** Current connection state — observable so UIs can render a live badge. */
  readonly state: OscTransportState;
  /** Last error message; cleared on connect(). */
  readonly lastError: string | null;
  /** Connect to a host:port. Resolves once `state === 'connected'`. */
  connect(host: string, port: number): Promise<void>;
  /** Disconnect and transition to `closed`. Idempotent. */
  disconnect(): Promise<void>;
  /** Send a pre-encoded OSC packet over the wire. */
  send(packet: Uint8Array): Promise<void>;
  /** Replace the inbound-packet handler. Pass `null` to remove. */
  onPacket(handler: ((packet: Uint8Array) => void) | null): void;
  /** Replace the state-change observer. Called whenever `state` changes. */
  onStateChange(handler: ((state: OscTransportState) => void) | null): void;
}

// ---------------------------------------------------------------------------
// MockTransport — loopback for tests and the in-browser "preview" mode.
// ---------------------------------------------------------------------------
//
// The mock pretends to connect after a short tick, accepts sends into an
// internal `outbox`, and lets test code call `inject()` to simulate
// inbound packets. This is exactly enough to exercise the OscClient's
// keepalive loop and message dispatch without a real socket.

export class MockTransport implements OscTransport {
  state: OscTransportState = 'idle';
  lastError: string | null = null;
  /** Every packet passed to `send()`, in call order. Test-readable. */
  readonly outbox: Uint8Array[] = [];
  private packetHandler: ((packet: Uint8Array) => void) | null = null;
  private stateHandler: ((s: OscTransportState) => void) | null = null;
  /** When set, `connect()` will reject and transition to error. Test-tunable. */
  failOnConnect: string | null = null;

  async connect(_host: string, _port: number): Promise<void> {
    this.lastError = null;
    this.setState('connecting');
    if (this.failOnConnect) {
      this.lastError = this.failOnConnect;
      this.setState('error');
      throw new Error(this.failOnConnect);
    }
    // Yield a microtask so `state === 'connecting'` is observable to a
    // tight loop awaiting the promise — mirrors what a real socket does.
    await Promise.resolve();
    this.setState('connected');
  }

  async disconnect(): Promise<void> {
    if (this.state === 'closed' || this.state === 'idle') return;
    this.setState('closed');
  }

  async send(packet: Uint8Array): Promise<void> {
    if (this.state !== 'connected') {
      throw new Error(`MockTransport.send: not connected (state=${this.state})`);
    }
    // Snapshot the packet so a caller mutating their buffer post-send doesn't
    // corrupt the outbox record.
    this.outbox.push(packet.slice());
  }

  onPacket(handler: ((packet: Uint8Array) => void) | null): void {
    this.packetHandler = handler;
  }

  onStateChange(handler: ((s: OscTransportState) => void) | null): void {
    this.stateHandler = handler;
  }

  /**
   * Test-only: simulate an inbound packet from the "console" by handing it
   * to the registered handler. Throws if no handler is set so a
   * misconfigured test fails loudly instead of silently dropping packets.
   */
  inject(packet: Uint8Array): void {
    if (!this.packetHandler) {
      throw new Error('MockTransport.inject: no packet handler registered');
    }
    this.packetHandler(packet);
  }

  private setState(s: OscTransportState): void {
    this.state = s;
    this.stateHandler?.(s);
  }
}

// ---------------------------------------------------------------------------
// BrowserBridgeTransport — placeholder for the desktop-shell wiring.
// ---------------------------------------------------------------------------
//
// In a Tauri / Electron build the renderer process can't open a UDP socket
// directly, but it can call a small native command on the main process
// that does. This class is the renderer-side stub: it inspects
// `window` for a hook the shell installs (e.g. `window.__mixmeOscBridge`)
// and routes through it. When the hook is missing — i.e., we're running in
// a plain browser — `connect()` rejects loudly so the UI can render a
// "Desktop shell required" banner rather than silently sit in `connecting`.

interface BridgeHook {
  send(host: string, port: number, packet: Uint8Array): Promise<void>;
  onPacket(cb: (packet: Uint8Array) => void): () => void;
  /** Optional: open / close the underlying socket. May be a no-op. */
  connect?(host: string, port: number): Promise<void>;
  disconnect?(): Promise<void>;
}

declare global {
  interface Window {
    __mixmeOscBridge?: BridgeHook;
  }
}

export class BrowserBridgeTransport implements OscTransport {
  state: OscTransportState = 'idle';
  lastError: string | null = null;
  private packetHandler: ((p: Uint8Array) => void) | null = null;
  private stateHandler: ((s: OscTransportState) => void) | null = null;
  private host = '';
  private port = 0;
  private unsub: (() => void) | null = null;

  async connect(host: string, port: number): Promise<void> {
    this.host = host;
    this.port = port;
    this.lastError = null;
    this.setState('connecting');
    const bridge = typeof window !== 'undefined' ? window.__mixmeOscBridge : undefined;
    if (!bridge) {
      this.lastError =
        'Desktop shell not detected. OSC live-connect requires the Tauri/Electron build of MixMe — a plain browser tab cannot open a UDP socket.';
      this.setState('error');
      throw new Error(this.lastError);
    }
    try {
      this.unsub = bridge.onPacket((p) => this.packetHandler?.(p));
      if (bridge.connect) await bridge.connect(host, port);
      this.setState('connected');
    } catch (e: any) {
      this.lastError = e?.message ?? String(e);
      this.setState('error');
      throw e;
    }
  }

  async disconnect(): Promise<void> {
    if (this.state === 'idle' || this.state === 'closed') return;
    const bridge = typeof window !== 'undefined' ? window.__mixmeOscBridge : undefined;
    try {
      this.unsub?.();
      this.unsub = null;
      await bridge?.disconnect?.();
    } finally {
      this.setState('closed');
    }
  }

  async send(packet: Uint8Array): Promise<void> {
    if (this.state !== 'connected') {
      throw new Error(`BrowserBridgeTransport.send: not connected (state=${this.state})`);
    }
    const bridge = typeof window !== 'undefined' ? window.__mixmeOscBridge : undefined;
    if (!bridge) throw new Error('Desktop shell hook is gone');
    await bridge.send(this.host, this.port, packet);
  }

  onPacket(handler: ((p: Uint8Array) => void) | null): void {
    this.packetHandler = handler;
  }
  onStateChange(handler: ((s: OscTransportState) => void) | null): void {
    this.stateHandler = handler;
  }

  private setState(s: OscTransportState): void {
    this.state = s;
    this.stateHandler?.(s);
  }
}
