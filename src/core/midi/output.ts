// WebMIDI output wrapper.
//
// Browsers expose MIDI through the (Chromium-only) WebMIDI API. When it's
// not available — Safari, Firefox, server-side rendering, the test
// environment — we substitute a `MockMidiOutput` so the rest of the code
// (UI panels, store wiring) doesn't have to special-case browser
// support. Tests target the mock; production picks the real port.
//
// Lifecycle:
//   1. `requestMidiAccess()` calls `navigator.requestMIDIAccess()` and
//      caches the result. SysEx access is requested explicitly because
//      MSC packets are SysEx and the browser distinguishes the two
//      permission tiers.
//   2. `listOutputs()` returns the available output ports as a plain
//      object array — no live MIDIOutput references leak to React state.
//   3. `selectOutput(id)` opens the named port; subsequent `send()` calls
//      forward to it. Re-selecting closes the previous port to keep us
//      from accidentally sending the same packet through two outputs.
//
// We deliberately don't subscribe to `statechange` events — the engineer
// hot-plugging a USB-MIDI cable mid-show is a real workflow, but the
// reactive layer is a follow-up. A simple "Refresh" button in the panel
// (which calls `listOutputs()` again) covers the common case.

export interface MidiPortInfo {
  id: string;
  name: string;
  manufacturer: string;
}

export interface MidiOutputBackend {
  listOutputs(): MidiPortInfo[];
  selectOutput(id: string | null): Promise<void>;
  send(packet: Uint8Array): void;
  /** Currently-open output id, or null if none. */
  readonly currentId: string | null;
}

// ---------------------------------------------------------------------------
// MockMidiOutput — for Safari / Node / tests.
// ---------------------------------------------------------------------------

export class MockMidiOutput implements MidiOutputBackend {
  currentId: string | null = null;
  readonly outbox: Uint8Array[] = [];
  private ports: MidiPortInfo[] = [
    { id: 'mock:default', name: 'Mock MIDI Out', manufacturer: 'MixMe' },
  ];

  listOutputs(): MidiPortInfo[] {
    return this.ports.slice();
  }

  async selectOutput(id: string | null): Promise<void> {
    if (id !== null && !this.ports.some((p) => p.id === id)) {
      throw new Error(`MockMidiOutput.selectOutput: unknown id ${id}`);
    }
    this.currentId = id;
  }

  send(packet: Uint8Array): void {
    if (this.currentId === null) {
      throw new Error('MockMidiOutput.send: no output selected');
    }
    // Snapshot to defend against post-call mutation.
    this.outbox.push(packet.slice());
  }
}

// ---------------------------------------------------------------------------
// WebMidiOutput — real browser implementation.
// ---------------------------------------------------------------------------
//
// Lazy: `navigator.requestMIDIAccess` is called on demand the first time
// `listOutputs()` runs after `connect()`. This keeps a fresh page-load
// from triggering the browser permission prompt before the engineer has
// opted into MIDI Show Control.

interface BrowserMidiOutput {
  id: string;
  name: string;
  manufacturer: string;
  send(data: number[] | Uint8Array): void;
  open?(): Promise<unknown>;
  close?(): Promise<unknown>;
}

interface BrowserMidiAccess {
  outputs: { values(): IterableIterator<BrowserMidiOutput> };
}

export class WebMidiOutput implements MidiOutputBackend {
  private access: BrowserMidiAccess | null = null;
  private current: BrowserMidiOutput | null = null;

  get currentId(): string | null {
    return this.current?.id ?? null;
  }

  /**
   * Request SysEx-enabled MIDI access. Resolves to true when granted, or
   * throws with a descriptive message — UI surfaces the error verbatim so
   * the engineer knows whether the issue is browser support, denied
   * permission, or no MIDI devices.
   */
  async connect(): Promise<void> {
    if (this.access) return;
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (!nav || typeof nav.requestMIDIAccess !== 'function') {
      throw new Error(
        'WebMIDI is not available in this browser. MIDI Show Control needs a Chromium-based browser (Chrome, Edge, Brave) on a non-Safari platform.'
      );
    }
    this.access = await nav.requestMIDIAccess({ sysex: true });
  }

  listOutputs(): MidiPortInfo[] {
    if (!this.access) return [];
    const out: MidiPortInfo[] = [];
    for (const port of this.access.outputs.values()) {
      out.push({
        id: port.id,
        name: port.name,
        manufacturer: port.manufacturer,
      });
    }
    return out;
  }

  async selectOutput(id: string | null): Promise<void> {
    if (id === null) {
      this.current && (await this.current.close?.());
      this.current = null;
      return;
    }
    if (!this.access) {
      throw new Error('WebMidiOutput.selectOutput: not connected');
    }
    for (const port of this.access.outputs.values()) {
      if (port.id === id) {
        if (port.open) await port.open();
        this.current = port;
        return;
      }
    }
    throw new Error(`WebMidiOutput.selectOutput: unknown id ${id}`);
  }

  send(packet: Uint8Array): void {
    if (!this.current) {
      throw new Error('WebMidiOutput.send: no output selected');
    }
    this.current.send(packet);
  }
}

// ---------------------------------------------------------------------------
// Factory — pick the right backend for the current environment.
// ---------------------------------------------------------------------------

/**
 * Returns a real WebMidiOutput when WebMIDI is available, falling back to
 * MockMidiOutput otherwise. UI code calls this once at panel-mount time
 * and treats the returned object opaquely.
 */
export function createMidiBackend(): MidiOutputBackend {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
  if (nav && typeof nav.requestMIDIAccess === 'function') {
    return new WebMidiOutput();
  }
  return new MockMidiOutput();
}
