# MixMe — Desktop Build

The MixMe desktop app is a Tauri shell around the same React renderer that
runs in a browser tab. Tauri gives the app a native window, native file
dialogs, and (the load-bearing reason for the desktop build) a UDP socket
the renderer can use to talk to a real M32R console over OSC.

## Prerequisites

You need three things installed on your machine:

1. **Node 20+ and npm** — same toolchain as the web build.
2. **Rust toolchain** — install via [rustup](https://rustup.rs):
   ```sh
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```
   The installer takes ~5 minutes and uses ~1 GB. After it finishes,
   restart your shell so `cargo` is on your PATH.
3. **Platform build tools** (only the ones you actually run on):
   - **macOS:** Xcode Command Line Tools — `xcode-select --install`
   - **Windows:** the "Desktop development with C++" workload of Visual
     Studio Build Tools, plus WebView2 (preinstalled on Windows 10 21H2+).
   - **Linux:** `webkit2gtk` and `libssl-dev` per
     <https://tauri.app/start/prerequisites/>.

## First run

From the project root:

```sh
npm install            # pulls @tauri-apps/* JS packages too
npm run tauri:dev      # starts vite at :1420 + opens the native window
```

The first build is slow — Cargo downloads + compiles ~150 crates. Plan for
5–10 minutes on a fresh machine. Subsequent runs are incremental and
take a few seconds.

If the build complains about missing icons, generate the PNG/ICO/ICNS set
from the placeholder SVG once:

```sh
npx @tauri-apps/cli@latest icon src-tauri/icons/icon.svg
```

(Replace the SVG with a real artwork before shipping anything public.)

## What the desktop build adds

| Surface | Web | Desktop |
|---|---|---|
| Editing, scene parser/writer, cue list, all UI | ✅ | ✅ |
| OSC live-connect to a real M32R | ❌ | ✅ |
| MIDI Show Control output | ✅ (Chrome/Edge/Brave) | ✅ |
| Native file dialogs for `.scn` and `.mixme` | ❌ (browser download only) | ✅ |
| Local LLM via WebLLM (WebGPU) | ✅ | ✅ |
| Local LLM via llama.cpp (CPU/Metal, native) | ❌ | ✅ (opt-in, see below) |
| Scheduled tasks / always-running shell | ❌ | ✅ (window stays open) |

The renderer detects the Tauri runtime via `window.__TAURI_INTERNALS__`
and lights up the desktop-only paths automatically — same code, two
hosts.

## Project layout

```
src/                  – React renderer, shared with web build
src/desktop/          – tiny shim layer (file dialogs, OSC bridge install)
src-tauri/            – Tauri shell crate
  Cargo.toml
  tauri.conf.json     – window config, bundle metadata
  src/lib.rs          – plugin registration + command surface
  src/osc_bridge.rs   – tokio UDP socket + osc_connect/send/disconnect
  src/llm_bridge.rs   – native LLM (llama.cpp via llama-cpp-2), feature-gated
  capabilities/       – Tauri 2 capability/permission grants
  icons/              – source SVG; PNG/ICO/ICNS generated on demand
```

## Production builds (when you're ready)

```sh
npm run tauri:build
```

Produces unsigned installers in `src-tauri/target/release/bundle/`:
- macOS: `.dmg` + `.app`
- Windows: `.msi` + `.exe`
- Linux: `.deb` + `.AppImage` + `.rpm`

Unsigned binaries trigger OS warnings on first launch ("unidentified
developer", SmartScreen). For public distribution you'll need a signing
identity:

- **macOS:** Apple Developer Program enrollment ($99/year) + a Developer
  ID Application certificate. Configure `signingIdentity` in
  `tauri.conf.json` and notarize via `xcrun notarytool`.
- **Windows:** an EV code-signing certificate from a public CA
  (~$200–500/year). Configure `windows.certificateThumbprint`.
- **Linux:** community trust models vary; AppImage typically isn't signed.

Tauri's docs at <https://tauri.app/distribute/> walk through each.

## OSC bridge architecture

The renderer's `BrowserBridgeTransport` (in `src/core/osc/transport.ts`)
looks for `window.__mixmeOscBridge`. The Tauri build installs that hook
in `src/desktop/installBridge.ts`, which routes:

- `connect(host, port)` → Tauri command `osc_connect`
- `disconnect()` → Tauri command `osc_disconnect`
- `send(host, port, packet)` → Tauri command `osc_send`
- incoming UDP datagrams → Tauri event `osc://packet`

The Rust side binds an ephemeral UDP socket, runs a recv loop on the
tokio runtime, and emits one event per datagram. See
`src-tauri/src/osc_bridge.rs` for the details.

## Native LLM backend (v1.60+, opt-in)

The Tauri shell can host a native llama.cpp inference instance via the
[`llama-cpp-2`](https://crates.io/crates/llama-cpp-2) crate. It runs
2–4× faster than the WebLLM (WebGPU) path on M-series Macs at the same
model size, makes 13B-class models practical on machines with enough
RAM, and uses GBNF grammar-constrained sampling so the JSON output is
syntactically guaranteed — no more retry-on-malformed-JSON loops.

It's **off by default** because llama.cpp is a C++ project and the
first build runs a CMake step that takes ~5 minutes on an M-series Mac
(longer on older hardware). We don't want every desktop-build
contributor to pay that wait, so the `llama-cpp-2` dependency is gated
behind a Cargo feature.

### Building with the native LLM backend on

```sh
cd src-tauri
cargo build --release --features native-llm
```

Or to bundle the whole installer with it:

```sh
cd src-tauri
cargo tauri build --release -- --features native-llm
```

On macOS, llama.cpp's Metal acceleration is enabled by default (the
`llama-cpp-2` crate picks it up via cargo features). On Linux/Windows
you get CPU-only inference unless you separately wire in CUDA / Vulkan
support — for the v1.60 release the recommended workflow is Apple
silicon + Metal.

### Using the native backend at runtime

1. Launch the Tauri app (`npm run tauri:dev` or a built installer).
2. Setup → Local Agent → **Local Agent — Native (Tauri)** section.
3. Click **Choose GGUF + load**. A native file picker opens; point it
   at a Llama-3-Instruct GGUF (canonical recommendation:
   `Meta-Llama-3-8B-Instruct.Q4_K_M.gguf` — about 4.6 GB; smaller
   quants work too).
4. The progress bar shows load phase + percentage. On a modern Mac,
   loading a 4.6 GB model takes ~5–15 seconds.
5. Once status flips to `ready`, prompts that fall past the rules
   engine route through the native backend. The chat sub-line confirms
   with `Native model · <filename>` (emerald badge).

The last-loaded path is remembered in `localStorage` under
`mixme.native-llm.last-path`; after a desktop restart the panel offers
a one-click **Reload last** button.

### What the renderer does when the feature is off

If the Tauri binary was built without `--features native-llm`, the
Setup panel's Native section surfaces a clear amber banner pointing at
this file, the WebLLM section above keeps working, and `llm_load`
returns a clean "native LLM support not compiled in" error rather than
panicking. Operators who don't need the native backend never trip on
it.

### Caveats

- **Llama-3 chat template is hardcoded.** Qwen / Phi / Mistral GGUFs
  use different special-token sequences and will produce gibberish.
  Multi-template auto-detection is a v1.61 target.
- **No streaming yet.** `llm_infer` is single-shot — fine for the
  plan-once workflow MixMe uses today; token-by-token would matter
  more for a chat-style use case.
- **`cargo check` skips the C++ build.** A bare `cargo check` (no
  feature flag) is the fast verification path used in CI / pre-merge
  hooks. Pass `--features native-llm` only when you actually want to
  rebuild llama.cpp's C++ surface.

## Troubleshooting

- **"failed to bind UDP socket: Address already in use"** — another
  instance of MixMe (or some other OSC client) is bound to the port. The
  bridge binds to an ephemeral port so this should be rare; check
  `lsof -i :10023` on macOS or `Get-NetUDPEndpoint` on Windows.
- **Renderer shows "Desktop shell required" even in the Tauri window** —
  the bridge install probably failed early. Open Developer Tools (Help →
  Toggle DevTools, or `Cmd/Ctrl+Option+I`) and check the console for
  errors from `installDesktopBridge`.
- **`tauri:dev` says "icons folder is empty"** — generate the icon set
  with `npx @tauri-apps/cli icon src-tauri/icons/icon.svg`.
