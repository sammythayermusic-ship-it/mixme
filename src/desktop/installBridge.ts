// Renderer-side desktop-shell glue.
//
// When MixMe is running inside its Tauri shell, this module installs the
// `window.__mixmeOscBridge` hook that the existing BrowserBridgeTransport
// (in src/core/osc/transport.ts) looks for. It's a thin wrapper around
// Tauri's invoke + event APIs — converts the `BridgeHook` interface
// transport.ts expects into Tauri command calls and `osc://packet` event
// subscriptions.
//
// On a plain browser (no Tauri runtime), this module is a no-op. The OSC
// panel will surface the existing "Desktop shell required" message that
// was already there before the desktop build existed.

interface BridgeHook {
  send(host: string, port: number, packet: Uint8Array): Promise<void>;
  onPacket(cb: (packet: Uint8Array) => void): () => void;
  connect?(host: string, port: number): Promise<void>;
  disconnect?(): Promise<void>;
}

declare global {
  interface Window {
    __mixmeOscBridge?: BridgeHook;
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True when the renderer is hosted inside a Tauri window. We check the
 *  presence of the v2 internals object — robust across Tauri versions
 *  unlike sniffing user-agent strings. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Install the OSC bridge hook on `window`. Safe to call from a plain
 * browser — it's a no-op there. Idempotent: calling twice does nothing
 * the second time. Designed to be invoked from main.tsx so the hook is
 * present before any feature code reaches for it.
 */
export async function installDesktopBridge(): Promise<void> {
  if (!isTauri()) return;
  if (window.__mixmeOscBridge) return; // already installed

  // Lazy-imported so a plain `vite build` (web) doesn't fail when
  // `@tauri-apps/api` isn't installed. This file is harmless in the web
  // bundle because installDesktopBridge() returns early on non-Tauri.
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');

  // The Rust side broadcasts `osc://packet` events with a `bytes: number[]`
  // payload. We convert each one to Uint8Array and dispatch to whichever
  // BridgeHook subscriber is currently registered.
  const packetSubscribers = new Set<(p: Uint8Array) => void>();
  await listen<{ bytes: number[] }>('osc://packet', (e) => {
    const arr = new Uint8Array(e.payload?.bytes ?? []);
    for (const cb of packetSubscribers) cb(arr);
  });

  const hook: BridgeHook = {
    async connect(host, port) {
      await invoke('osc_connect', { host, port });
    },
    async disconnect() {
      await invoke('osc_disconnect');
    },
    async send(_host, _port, packet) {
      // Tauri serializes Uint8Array as a number[] — we have to convert
      // explicitly because the auto-derived serializer wants a plain
      // array.
      await invoke('osc_send', { bytes: Array.from(packet) });
    },
    onPacket(cb) {
      packetSubscribers.add(cb);
      return () => packetSubscribers.delete(cb) as unknown as void;
    },
  };

  window.__mixmeOscBridge = hook;
}
