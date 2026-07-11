// High-level OSC client for the M32R / X32 dialect.
//
// Sits on top of an `OscTransport`. Owns:
//   - `/xremote` keepalive — the X32 stops streaming parameter changes if it
//     hasn't seen an `/xremote` packet from us in the last ~10 seconds. We
//     resend every 8s while connected (well under the threshold so a packet
//     drop won't kill the subscription).
//   - Inbound message dispatch — every received `/path …` is offered to the
//     registered subscribers; subscribers register against a path or a
//     prefix. This keeps app code free of binary-decode logic.
//   - High-level helpers — `setFader`, `pullShowdump`, `setNodeText`. These
//     are convenience wrappers over `transport.send(encodeMessage(...))`.
//
// Pure logic — never depends on React or the Zustand store. The UI subscribes
// to `state` changes and lifts incoming /path values into the store; the
// store separately calls `setFader` etc. on user edits while connected.

import {
  decodePacket,
  encodeMessage,
  fArg,
  iArg,
  sArg,
  type OscArg,
  type OscBundle,
  type OscMessage,
  type OscPacket,
} from './protocol';
import {
  type OscTransport,
  type OscTransportState,
} from './transport';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type Subscriber = (msg: OscMessage) => void;

export interface OscClientOptions {
  /** Override the keepalive interval. Default: 8000ms. */
  keepaliveMs?: number;
  /** When false, suppresses the keepalive loop entirely (test-only). */
  enableKeepalive?: boolean;
  /** Logger sink for diagnostics — surfaced in the UI's connection panel. */
  log?: (msg: string) => void;
}

export interface OscConnectionInfo {
  /** Console name returned by the most recent `/info` reply, or null. */
  consoleName: string | null;
  /** Firmware version returned by `/info`, or null. */
  firmware: string | null;
  /** Number of packets received since connect. */
  rxCount: number;
  /** Number of packets transmitted since connect. */
  txCount: number;
  /** ISO timestamp of the most recent received packet. */
  lastRx: string | null;
}

// ---------------------------------------------------------------------------
// OscClient
// ---------------------------------------------------------------------------

export class OscClient {
  private subscribers: Array<{ prefix: string; cb: Subscriber }> = [];
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private opts: Required<OscClientOptions>;
  info: OscConnectionInfo = {
    consoleName: null,
    firmware: null,
    rxCount: 0,
    txCount: 0,
    lastRx: null,
  };

  constructor(public readonly transport: OscTransport, options: OscClientOptions = {}) {
    this.opts = {
      keepaliveMs: options.keepaliveMs ?? 8000,
      enableKeepalive: options.enableKeepalive ?? true,
      log: options.log ?? (() => {}),
    };
    transport.onPacket((p) => this.handleInbound(p));
    transport.onStateChange((s) => this.handleStateChange(s));
  }

  /** Convenience getter; the transport is the source of truth. */
  get state(): OscTransportState {
    return this.transport.state;
  }

  async connect(host: string, port: number): Promise<void> {
    await this.transport.connect(host, port);
    // Probe the console immediately on connect so the UI can render a
    // "found M32R 1.18 Console" banner without the engineer having to
    // wait for a parameter change to confirm the link is live.
    await this.send('/info');
    if (this.opts.enableKeepalive) this.startKeepalive();
  }

  async disconnect(): Promise<void> {
    this.stopKeepalive();
    await this.transport.disconnect();
  }

  // -------------------------------------------------------------------------
  // High-level helpers — typed wrappers around `send` for the common cases.
  // -------------------------------------------------------------------------

  /** Send a raw OSC message. Mostly internal; prefer the typed helpers below. */
  async send(address: string, args: OscArg[] = []): Promise<void> {
    const packet = encodeMessage(address, args);
    await this.transport.send(packet);
    this.info.txCount++;
  }

  /** Set a channel's mix fader (1..32). Value is 0..1, matching the .scn convention. */
  async setFader(ch: number, value: number): Promise<void> {
    return this.send(`/ch/${pad2(ch)}/mix/fader`, [fArg(value)]);
  }

  /** Toggle a channel's mute (1..32). */
  async setMute(ch: number, on: boolean): Promise<void> {
    return this.send(`/ch/${pad2(ch)}/mix/on`, [iArg(on ? 1 : 0)]);
  }

  /** Set a channel's scribble-strip name. */
  async setName(ch: number, name: string): Promise<void> {
    return this.send(`/ch/${pad2(ch)}/config/name`, [sArg(name)]);
  }

  /**
   * Ask the console to emit its full state. The reply arrives as a stream
   * of individual parameter messages — subscribers see them as normal
   * inbound traffic. The ~3000-line dump arrives in a few seconds on a
   * reasonably idle network.
   */
  async pullShowdump(): Promise<void> {
    return this.send('/showdump');
  }

  // -------------------------------------------------------------------------
  // Subscription
  // -------------------------------------------------------------------------

  /**
   * Register a callback fired for every inbound message whose address
   * starts with `prefix`. Pass an empty string to subscribe to everything.
   * Returns an unsubscribe function — typical React usage:
   *
   *     useEffect(() => client.subscribe('/ch/01', cb), [client])
   *
   * Subscribers are invoked synchronously in registration order. An
   * exception in a subscriber is logged but does NOT abort the dispatch
   * loop — one buggy subscriber should not freeze the live link.
   */
  subscribe(prefix: string, cb: Subscriber): () => void {
    const entry = { prefix, cb };
    this.subscribers.push(entry);
    return () => {
      const idx = this.subscribers.indexOf(entry);
      if (idx >= 0) this.subscribers.splice(idx, 1);
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private handleInbound(packet: Uint8Array): void {
    let decoded: OscPacket;
    try {
      decoded = decodePacket(packet);
    } catch (e: any) {
      this.opts.log(`OSC decode error: ${e?.message ?? e}`);
      return;
    }
    this.info.rxCount++;
    this.info.lastRx = new Date().toISOString();
    this.dispatchPacket(decoded);
  }

  private dispatchPacket(p: OscPacket): void {
    if ((p as OscBundle).bundle) {
      for (const e of (p as OscBundle).elements) this.dispatchPacket(e);
      return;
    }
    const msg = p as OscMessage;
    // Snoop /info replies — they carry "M32R" "1.18" "engine" "ip" etc.
    if (msg.address === '/info') {
      const args = msg.args;
      // The X32 reply is `,ssss <ip> <name> <model> <firmware>`. Copying the
      // model + firmware into our info struct makes the UI's "connected"
      // banner immediately useful.
      const model = args[2]?.type === 's' ? args[2].value : null;
      const fw = args[3]?.type === 's' ? args[3].value : null;
      if (model) this.info.consoleName = model;
      if (fw) this.info.firmware = fw;
    }
    for (const s of this.subscribers) {
      if (s.prefix === '' || msg.address === s.prefix || msg.address.startsWith(s.prefix + '/')) {
        try {
          s.cb(msg);
        } catch (e: any) {
          this.opts.log(`subscriber threw: ${e?.message ?? e}`);
        }
      }
    }
  }

  private handleStateChange(s: OscTransportState): void {
    if (s === 'connected') {
      // No-op — keepalive is started by `connect()` after `/info` succeeds.
    } else {
      this.stopKeepalive();
      // Only zero out info on a hard close. A transient `connecting` -> `error`
      // round-trip should preserve whatever was learned in the last session.
      if (s === 'closed') {
        this.info.consoleName = null;
        this.info.firmware = null;
      }
    }
  }

  private startKeepalive(): void {
    if (this.keepaliveTimer !== null) return;
    this.keepaliveTimer = setInterval(() => {
      if (this.transport.state !== 'connected') return;
      // Fire-and-forget — if the network blip eats this packet, the next one
      // (8s later) catches the console well before its ~10s timeout.
      this.send('/xremote').catch(() => {});
    }, this.opts.keepaliveMs);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer === null) return;
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
