// OSC UDP bridge — the renderer-process can't bind a UDP socket directly,
// but Tauri's main process (this Rust crate) can. The renderer's
// `BrowserBridgeTransport` (src/core/osc/transport.ts) speaks to this layer
// over Tauri's command bus.
//
// Three commands are exposed:
//
//   osc_connect(host, port)  — bind a local UDP socket, store the remote
//                              address, and start a background recv loop
//                              that emits every incoming datagram as a
//                              Tauri `osc://packet` event.
//   osc_disconnect()         — abort the recv loop and drop the socket.
//   osc_send(payload: bytes) — encode and send one OSC datagram to the
//                              remote we connected to.
//
// The renderer-side hook (`window.__mixmeOscBridge`) wraps these commands
// + the `osc://packet` event subscription so the rest of the app sees the
// existing BridgeHook interface from transport.ts. This keeps the MixMe
// app code shell-agnostic — swap in a different transport (Electron's
// dgram, WebSerial, etc.) and nothing else changes.

use std::sync::Arc;

use serde::Serialize;
use tauri::{Emitter, State};
use tokio::net::UdpSocket;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

/// Shared state managed by the Tauri builder. Holds the active UDP socket
/// and the handle to the recv loop, both `None` when no connection is open.
#[derive(Default)]
pub struct OscBridgeState {
    inner: Mutex<OscInner>,
}

#[derive(Default)]
struct OscInner {
    /// Bound UDP socket, kept alive for the duration of the connection.
    /// Wrapped in `Arc` so the recv loop can hold a clone while the
    /// command thread still owns the canonical handle.
    socket: Option<Arc<UdpSocket>>,
    /// Last `connect()` target — used by `send` so the renderer can call
    /// the bridge with just a payload after the initial handshake.
    target: Option<String>,
    /// Recv-loop join handle. Dropping it when we disconnect aborts the
    /// task cleanly.
    recv: Option<JoinHandle<()>>,
}

#[derive(Serialize, Clone)]
struct OscPacketEvent {
    /// Bytes of the received datagram. Tauri serializes Vec<u8> as a JSON
    /// array of integers, which the JS bridge converts to a Uint8Array.
    bytes: Vec<u8>,
}

/// Bind a fresh local socket and remember the remote address. Spawns a
/// background recv loop that emits one `osc://packet` event per datagram.
#[tauri::command]
pub async fn osc_connect(
    host: String,
    port: u16,
    app: tauri::AppHandle,
    state: State<'_, OscBridgeState>,
) -> Result<(), String> {
    // Always close any pre-existing connection before binding a new one —
    // the renderer might fire connect() twice if the user toggles the
    // OSC panel rapidly. Idempotency makes that safe.
    let mut inner = state.inner.lock().await;
    if let Some(prev) = inner.recv.take() {
        prev.abort();
    }
    inner.socket = None;

    // Bind to all interfaces on an ephemeral port. The remote-address
    // pinning happens in send() — we deliberately don't `connect()` the
    // socket so the same bridge can later support multi-target broadcasts
    // without re-bind churn. (Today's transport is single-target; this
    // flexibility costs us nothing.)
    let socket = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("failed to bind UDP socket: {e}"))?;
    let socket = Arc::new(socket);
    let target = format!("{host}:{port}");

    // Spawn the recv loop. Owns its own clone of the socket so the lock
    // can be released before we await anything.
    let app_handle = app.clone();
    let recv_socket = socket.clone();
    let recv_handle = tokio::spawn(async move {
        let mut buf = vec![0u8; 65536];
        loop {
            match recv_socket.recv_from(&mut buf).await {
                Ok((n, _from)) => {
                    let event = OscPacketEvent {
                        bytes: buf[..n].to_vec(),
                    };
                    // Best-effort emit. If the window has closed mid-recv
                    // the loop exits on the next iteration when the
                    // task is aborted by disconnect().
                    let _ = app_handle.emit("osc://packet", event);
                }
                Err(e) => {
                    // A real error (not just an aborted task) — log and
                    // exit. The renderer will surface "disconnected"
                    // when its keepalive lapses.
                    eprintln!("osc recv error: {e}");
                    break;
                }
            }
        }
    });

    inner.socket = Some(socket);
    inner.target = Some(target);
    inner.recv = Some(recv_handle);
    Ok(())
}

/// Tear down the active OSC connection. Safe to call when no connection
/// exists — returns Ok in that case so the renderer can call this from
/// disconnect handlers without conditional logic.
#[tauri::command]
pub async fn osc_disconnect(state: State<'_, OscBridgeState>) -> Result<(), String> {
    let mut inner = state.inner.lock().await;
    if let Some(handle) = inner.recv.take() {
        handle.abort();
    }
    inner.socket = None;
    inner.target = None;
    Ok(())
}

/// Send one OSC datagram. The renderer hands us the wire-format bytes
/// (encoded by `core/osc/protocol.ts`); we just stuff them in a UDP
/// datagram and ship them at the target we remembered from connect().
#[tauri::command]
pub async fn osc_send(
    bytes: Vec<u8>,
    state: State<'_, OscBridgeState>,
) -> Result<(), String> {
    let inner = state.inner.lock().await;
    let socket = inner
        .socket
        .as_ref()
        .ok_or_else(|| "osc_send: not connected".to_string())?;
    let target = inner
        .target
        .as_deref()
        .ok_or_else(|| "osc_send: no target address".to_string())?;
    socket
        .send_to(&bytes, target)
        .await
        .map_err(|e| format!("osc_send failed: {e}"))?;
    Ok(())
}
