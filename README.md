# MixMe

**An offline scene editor and show-prep tool for the Midas M32R digital mixing console.**

MixMe lets front-of-house engineers build, edit, and validate complete console scenes away from the venue — then export byte-accurate `.scn` files for USB transfer to the real desk. It runs entirely offline: in the browser, or as a native desktop app.

Built with React, TypeScript, and a Rust/Tauri desktop shell. ~57,000 lines of application TypeScript, ~19,000 lines of tests, 1,200 lines of Rust.

![MixMe console view — channel strip editor, EQ curve, and fader bank](docs/screenshot.png)

## Why

Editing an M32R scene normally requires standing at the console. MixMe recreates the console's full parameter model in software with a lossless `.scn` parser/writer, so a show can be programmed on a laptop — channel names, gates, compressors, EQ curves, mix sends, cues, mute groups — and loaded onto the desk exactly as written.

## Highlights

**Full console model.** 32 input channels, 8 aux ins, 8 FX returns, 16 mix buses, 6 matrices, main LCR, 8 DCAs, 8 FX slots, headamps, and console config — every parameter editable through purpose-built UI (channel strips, EQ curve editor with live preview, send matrix, routing grid).

**Lossless `.scn` round-trip.** The parser is permissive (unknown/out-of-range nodes are preserved as passthrough rather than dropped); the writer emits canonical node ordering. A self-test suite round-trips scenes through parse → write → parse and asserts zero parameter loss, including string-escaping edge cases.

**Natural-language agent — fully offline.** Type "gate the kick at -45 and pan toms hard left/right" and MixMe plans and applies the edits. Three backends, best-available wins:
- a deterministic rules engine (no model needed),
- an in-browser local LLM (WebLLM / WebGPU),
- a native llama.cpp backend in the desktop shell with **GBNF grammar-constrained sampling** — the sampler physically cannot emit JSON that violates the ~70-variant op schema, so structured-output retries drop to zero. Chat templates are auto-detected from GGUF metadata (Llama-3, Qwen 2, Phi-3, Mistral).

No cloud calls, ever. Every plan is validated against the console's real value ranges before it touches state.

**Show workflow.** 100-slot scene library, cue lists with GO transport, snippets, recall-safes, tap tempo, stage layout, and a documentation sheet view.

**Hardware compatibility checking.** A Compat tab diffs MixMe output against console-exported scene text and classifies divergences (value mismatch vs. benign numeric formatting) for hardware round-trip validation.

**Desktop shell.** Tauri app with native file dialogs, an OSC bridge for live console connection (groundwork), and the native LLM bridge behind an opt-in Cargo feature so web builds stay lightweight.

## Running it

```bash
npm install
npm run dev          # browser dev server
npm run build        # production build (tsc + vite)

npm run tauri:dev    # desktop shell (requires Rust toolchain)
npm run tauri:build  # desktop installer
# native LLM backend (optional, slower first build):
#   cd src-tauri && cargo build --release --features native-llm
```

## Tests

```bash
npm run test:scn                     # .scn parse/write round-trip self-tests
npm run test:smoke                   # scene-model smoke checks
npx tsx src/core/agent/_test.ts      # agent planner: 264 assertions
npx tsx src/core/agent/grammar_test.ts  # GBNF grammar: 171 assertions
```

All suites pass on the current build (verified 2026-07-09: `tsc` clean, build clean, 4/4 scn, smoke green, 264/264 agent, 171/171 grammar).

## Architecture notes

- `src/core/` — console model, `.scn` parser/writer, scene store (Zustand), agent (rules engine, LLM planners, validator, GBNF generator), OSC/MIDI layers
- `src/components/` — 20 view modules over an 18-tab UI, organized into 5 task groups (Mix / Routing / Show / Tools / Setup) with a ⌘K command palette
- `src-tauri/` — Rust shell: OSC bridge, native llama.cpp LLM bridge (`llm_load/unload/status/infer`), file system integration
- The GBNF grammar, TypeScript validator, and LLM prompt are all generated from one source of truth (`src/core/agent/grammar.ts`) so the schema can't drift

Full version-by-version engineering log: [docs/CHANGELOG.md](docs/CHANGELOG.md).

## Status

v2.0. Core editing, scene I/O, agent, and show workflow are complete and test-covered. Hardware round-trip validation against a physical M32R and OSC live-connect are the active next phase.

## License

MIT — see [LICENSE](LICENSE).
