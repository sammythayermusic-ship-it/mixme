// MixMe Tauri library — wires up plugins, the OSC bridge command surface,
// the native LLM bridge (v1.60+), the application menu, and runs the
// event loop. Shared between the `mixme` desktop binary (in main.rs) and
// any future mobile entry points.

mod osc_bridge;
mod llm_bridge;

use osc_bridge::{osc_connect, osc_disconnect, osc_send, OscBridgeState};
use llm_bridge::{llm_infer, llm_load, llm_status, llm_unload, NativeLlmState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // ---- Plugins -----------------------------------------------------
        // The dialog plugin powers the native Open/Save modals the
        // renderer reaches for via Tauri's IPC. The fs plugin lets the
        // renderer read/write the user-chosen path without re-uploading
        // through the file <input> route the browser fallback uses.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // ---- Shared state ------------------------------------------------
        // OSC bridge state — owns the UDP socket and the recv-loop handle.
        // Wrapped in `Mutex` because Tauri commands run on a thread pool
        // and the bridge is single-writer.
        .manage(OscBridgeState::default())
        // Native LLM bridge state — owns the loaded model + context. The
        // commands serialise inference calls through an async Mutex; only
        // one infer() can be in flight at a time per process, which
        // matches both llama.cpp's threading model and the renderer's
        // one-prompt-at-a-time UX.
        .manage(NativeLlmState::default())
        // ---- Commands ----------------------------------------------------
        .invoke_handler(tauri::generate_handler![
            osc_connect,
            osc_disconnect,
            osc_send,
            llm_load,
            llm_unload,
            llm_status,
            llm_infer,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MixMe shell");
}
