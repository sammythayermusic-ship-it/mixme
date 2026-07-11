// MixMe desktop shell entry point.
//
// Tauri's standard `main` is a one-liner that delegates to the library
// crate's `run()`. Keeping the actual setup in lib.rs lets us also build for
// mobile platforms in the future (where the entry point shape differs),
// without duplicating wiring.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    mixme_lib::run()
}
