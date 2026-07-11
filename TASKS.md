# Tasks

## Active

- [ ] **End-to-end native LLM smoke test** (manual, needs a GUI session + a GGUF) - launch the built app and run a real plan through the native backend
  - Pick a small GGUF (any of Llama-3 / Qwen-2 / Phi-3 / Mistral — chat template now auto-detected from GGUF metadata)
  - Confirm grammar-constrained sampling actually produces zero-retry plans on the native path
  - Confirm AgentBar emerald badge appears for `llm-native` source

## Waiting On

- [ ] **Real M32R-exported `.scn` files** - needed to actually validate the Compat tab end-to-end (Phase 5 unblock)
  - The Compat tab + `diffSceneText` is in place since v1.10 but has no real-console reference to compare against
  - Without these, "byte-identical" verdicts are theoretical

## Someday

### v1.61 candidates (from v1.60 deferred list)

- [ ] **Streaming inference for the native LLM path** - currently blocking until the full plan emits
- [ ] **Auto-detect chat template from GGUF metadata** - v1.60 hardcodes Llama-3-Instruct; Qwen/Phi/Mistral GGUFs produce gibberish
  - Setup → Local Agent panel surfaces the constraint today, but auto-detect would remove the footgun
- [ ] **Multi-family chat template support** - Qwen, Phi, Mistral, etc., once auto-detect lands
- [ ] **Built-in model downloads** - currently the user picks a local GGUF file path themselves
- [ ] **Grammar caching** - the ~17 KB GBNF is regenerated each session
- [ ] **KV-cache reuse across inferences** - cold start on every plan

### Other backlog

- [ ] **Code signing + notarization for the Tauri shell** - punted in v1.13 (needs user's signing identity)
  - macOS notarization, Windows code signing
  - GitHub Actions CI for installer artifacts
- [ ] **OSC live-connect against real hardware** - blocked on the Tauri build being validated (see Active task above)

## Done

- [x] ~~v2.0 verification + polish~~ (2026-07-09). Full gate run in the Cowork sandbox (node 22, fresh Linux `npm ci`): `tsc -b` clean, `vite build` clean, `test:scn` ALL PASS (4), `test:smoke` all pass, agent `_test.ts` 264/264, `grammar_test.ts` 171/171. The v2.0 "needs local verify" flag below is now cleared. Three small additions, re-verified green after:
  - **Agent guide now opens the agent** (`AgentBar.tsx` + `WelcomeModal.tsx`): new `OPEN_AGENT_EVENT` (`mixme:open-agent`) window event listened for in AgentBar alongside ⌘J (same open+focus path); the Getting Started "Edit by just describing it" workflow's start button dispatches it (label now "Open the agent (⌘J)") instead of dead-ending at "press ⌘J".
  - **Stale comment fix** (`AppShell.tsx`): Space=GO comment said Cues-only; code (correctly) handles Cues + Show.
  - Confirmed non-issues while auditing: all 18 `ViewTab`s are covered by the nav groups and ⌘K palette; `@mlc-ai/web-llm` (the 6 MB chunk) is already lazy-loaded via dynamic import, so it only downloads when the local agent is enabled.

- [x] ~~v2.0 UX pass — navigation, onboarding, visual modernization + agent threshold fix~~ (2026-07-08). Verified 2026-07-09 (see above).
  - **Two-tier grouped nav** (`TabBar.tsx` rewrite): 18 flat tabs → 5 task groups (Mix / Routing / Show / Tools / Setup) with a contextual sub-tab row. Group icons, active indicator, per-group last-tab memory. New `.mm-nav*` styles in `index.css`. Self-contained — only depends on `view` / `setView`.
  - **Getting Started overlay** (`WelcomeModal.tsx`, NEW): first-run auto-open (gated on `mixme.welcome.seen.v2`), reopenable via a "Guide" button added to the header that dispatches the `mixme:open-guide` window event (listened for in `AppShell`). Four guided workflows (build a show, import & validate, prep cues, use the agent) each drop the operator on the right starting tab.
  - **Command palette completeness** (`CommandPalette.tsx`): added the three tabs that were unreachable via ⌘K — Show, Sends (sendmatrix), Compat.
  - **Global visual polish** (`index.css`): app-wide `:focus-visible` rings, reusable `.mm-card` / `.mm-chip` surfaces, smoother transitions, `prefers-reduced-motion` guard. Deliberately leaves the skeuomorphic `hw-*` console surfaces untouched.
  - **Agent threshold-without-unit fix** (`rules.ts`, additive): `gate the kick at -45` / `compress … -20 thr` now capture the threshold. Three db-optional fallbacks run only when the existing db-required patterns miss, with negative-lookaheads so ratios (`4:1`) and times (`200 ms`) aren't swallowed; a bare-negative strip keeps the selector clean. 4 new assertions in `_test.ts`; logic unit-verified standalone (10/10 cases incl. non-regression of the dB forms).

- [x] ~~v1.0 ship audit + fixes~~ (2026-06-04) — full verification gate green (tsc, scn round-trip, smoke, agent 255, grammar 171) and a correctness audit of the parser/writer, agent, store/persistence, and OSC/MIDI layers. Fixed 10 real bugs + 1 build blocker:
  - **Build blocker:** `panic = "abort"` in `[profile.release]` failed the actual `cargo tauri build` (muda/cdylib link: "panic runtime panic_unwind not compiled with panic strategy abort"). A bare `cargo build` only links the lib as an rlib so it never surfaced — which is why prior validation missed it. Removed the line; bundle builds clean.
  - **Agent dB curve:** rules.ts/describe.ts carried a linear curve that disagreed with the writer/send-matrix breakpoint curve (-10 dB → 0.667 vs 0.5), so every absolute-dB command landed at the wrong level. Now import the canonical curve from writer.ts.
  - **Persistence autosave:** the debounced save short-circuited on a 5-field key, silently dropping cue renames/renumbers, recall-safe toggles, tap tempo, and show-log edits on refresh. Now always saves.
  - **Parser silent drops:** out-of-range EQ bands (6-band bus/main/matrix), sends, FX params, headamps, and outputs `return true`d without applying — dropped instead of preserved. Now fall through to passthrough (lossless round-trip).
  - **String escaping:** `fmtString` didn't escape backslashes; a name ending in `\` corrupted the round-trip. Now symmetric in fmtString/tokenize + the header parser.
  - **Agent parsing:** pan lost the index for `aux/bus/dca/fx N` selectors; `pan ... to +N` returned null; reversed range `8-1` collapsed to one channel; `fader to off` set color instead of level.
  - **Output src:** apply clamped 0..127 while grammar/validator/prompt said 0..255 (output sources exceed 127 via AES50/card) — aligned to 255.
  - **Compat diff:** bitfield (DCA/mute/link) differences were mislabeled `numeric-format` (benign) instead of `value-mismatch` — under-reporting real divergences in the hardware round-trip check. Now byte-compared.
  - Added regression tests for each (agent `_test.ts`, scn `selftest.ts`).

- [x] ~~Validate native-llm Tauri build locally~~ (2026-05-21) — both `cargo check` and `cargo build --release --features native-llm` (~1m 10s) passed clean; llama-cpp-2 0.1.x symbols in `native_impl::infer` matched without drift. Only nit: unused `Manager` import in `osc_bridge.rs:25`, removed.

<!-- Cleared periodically. Add completed items with date, e.g.:
- [x] ~~Example task~~ (2026-05-13)
-->
