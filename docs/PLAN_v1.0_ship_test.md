# MixMe v1.0 — Ship-to-Testers Plan

**Goal:** produce an unsigned macOS (Apple Silicon) desktop build of MixMe, with the native llama.cpp LLM backend compiled in, that you can hand to beta testers along with clear "how to open it" instructions.

**Decisions locked for this build:**
- **Target:** macOS desktop app only (Tauri `.dmg` / `.app`, Apple Silicon).
- **Signing:** unsigned — testers open via right-click → Open / quarantine-strip instructions. Signing/notarization is a documented follow-up, not a blocker.
- **Native LLM:** included (`cargo build --features native-llm`).

**Context for whoever picks this up:** the app is functionally mature (internal version trail reaches v1.61 — agent, OSC, cues, safes, FX, native LLM all landed and were verified in prior sessions). The remaining work is *release engineering and polish*, not feature building. The blockers are version drift, a stale known-broken test, build verification on a real machine (the Cowork sandbox has no `cargo` and a flaky virtiofs mount, so nothing below was build-verified here — Claude Code must run every verification step locally), and tester-facing packaging/docs.

---

## Phase 0 — Sanity & cleanup (fast, do first)

1. **Remove sandbox build cruft** (harmless on macOS but should not ship):
   ```sh
   rm -rf node_modules/@esbuild/linux-arm64/
   rm -rf node_modules/vite/node_modules/@esbuild/linux-arm64/
   rm -rf dist/ dist2/
   ```
2. **Delete the accumulated Vite timestamp junk** in the repo root (dozens of `vite.config.ts.timestamp-*.mjs` files) — they're stale temp artifacts:
   ```sh
   rm -f vite.config.ts.timestamp-*.mjs
   ```
3. **Reinstall clean** so the macOS esbuild binary is present:
   ```sh
   rm -rf node_modules package-lock.json
   npm install
   ```

## Phase 1 — Version sync (release blocker)

The three version sources disagree and must all read the chosen release number. Pick **1.0.0** for the public tester release (the 1.x internal trail is dev sequencing; testers should see a clean "1.0.0").

- `package.json` → currently `1.61.0` → set to `1.0.0`.
- `src-tauri/Cargo.toml` → currently `1.12.0` → set to `1.0.0`.
- `src-tauri/tauri.conf.json` → `"version"` currently `1.12.0` → set to `1.0.0`.

Confirm they match (`grep -r '1.0.0' package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json`). The installer filename and the in-app About string derive from these.

> If you'd rather keep the internal trail and ship "1.61.0" to testers, that's fine too — the only hard requirement is that all three agree. Default recommendation is 1.0.0.

## Phase 2 — Resolve the known-broken test

The `src/core/agent/_test.ts` "rename ch 1-4 to Kick Snare HH OH" case has 5 assertions that have failed since ~v1.15 (lives in `rules.ts`). Pick one:

- **Preferred:** fix the rules-engine multi-name-assignment path so the 5 assertions pass. This is a real agent feature gap (assigning a list of names across a channel range), worth closing before testers poke at the agent.
- **Acceptable for a first test round:** explicitly quarantine it — mark those assertions `skip` with a comment + a tracked follow-up — so the test suite is green and a genuinely *new* regression can't hide behind a "known" red.

Do not ship with an ambiguous red suite. Either green or explicitly-skipped.

## Phase 3 — Full local verification gate

Run every check on the real macOS machine (none of this ran in the sandbox). All must pass before packaging:

```sh
npx tsc -b                              # clean (delete tsconfig.tsbuildinfo first if it reports phantom missing files)
npm run test:scn                        # parser/writer round-trip
npm run test:smoke                      # all smoke sections
npx tsx src/core/agent/_test.ts         # agent — green or explicitly-skipped per Phase 2
npx tsx src/core/agent/grammar_test.ts  # GBNF generator (171 assertions)
npx vite build                          # clean web bundle
cd src-tauri && cargo check             # default feature-off path type-checks
cargo build --release --features native-llm   # ~5 min first time; compiles llama.cpp C++
```

If `tsc -b` reports "file not found" for files that exist, delete `tsconfig.tsbuildinfo` and rerun — it's a stale incremental cache, not a code problem (this is what the sandbox hit).

## Phase 4 — Package the macOS app (native LLM on)

```sh
cd src-tauri
cargo tauri build --release -- --features native-llm
```

Output lands in `src-tauri/target/release/bundle/`:
- `dmg/MixMe_1.0.0_aarch64.dmg` — the file you send testers.
- `macos/MixMe.app` — the raw app bundle.

Notes:
- The bundle icon is still the **placeholder SVG-derived icon set** (flagged in DESKTOP.md). Fine for an internal tester round; replace `src-tauri/icons/icon.svg` with real artwork and regenerate (`npx @tauri-apps/cli icon src-tauri/icons/icon.svg`) before any public release.
- This build is **unsigned** — that's expected per the locked decision.

## Phase 5 — Verify the packaged app actually runs

Install from the `.dmg` on a clean-ish account (or at least quit the dev server) and walk the core flows manually:

1. App launches, window opens, no white screen / console errors.
2. **Import** a `.scn` (use a known-good export from the repo or a generated one), edit a channel, **export** it back. Confirm the file writes via the native dialog.
3. Cue list: add cues, GO/BACK, Show Mode renders.
4. **OSC panel** (Setup): confirms it's in desktop mode (not the "Desktop shell required" browser message). Full hardware connect is gated on a real M32R — see Known Limitations.
5. **Native LLM** (Setup → Local Agent → Native): load a Llama-3 / Qwen 2 / Phi-3 / Mistral GGUF, confirm status → ready and a prompt routes through it with the emerald "Native model" badge. Confirm the amber "feature not compiled in" banner is **absent** (proves `--features native-llm` took).
6. Toggle a few agent prompts to confirm rules + LLM paths both respond.

## Phase 6 — Tester onboarding package

Testers can't be handed a bare `.dmg` with no context. Create a short **`TESTERS.md`** (and consider pasting it into the email/DM you send with the build) covering:

- **What it is:** one paragraph — offline M32R scene editor, exports console-compatible `.scn`.
- **Install + open past Gatekeeper** (unsigned app):
  > After dragging MixMe to Applications, the first launch will be blocked ("unidentified developer"). Right-click the app → **Open** → **Open** in the dialog. If that's still blocked on newer macOS, run:
  > ```sh
  > xattr -dr com.apple.quarantine /Applications/MixMe.app
  > ```
  > then open normally.
- **Native LLM is bring-your-own-model:** the build does *not* bundle a multi-GB model. Tell testers either (a) to download a GGUF (recommend `Meta-Llama-3-8B-Instruct.Q4_K_M.gguf`, ~4.6 GB) and load it via Setup → Local Agent → Native, or (b) to just use the rules engine / WebLLM path and treat native LLM as optional. Decide which and say so.
- **What to test / what's known-incomplete:** point them at the Known Limitations below so they don't file bugs for intentional gaps.
- **How to report bugs:** give them a channel (email, a shared doc, GitHub issues if you stand up a repo).

## Phase 7 — Known limitations to communicate (do not try to fix for v1 test)

- **No real-console round-trip validation yet.** The `.scn` writer's byte-for-byte fidelity is theoretically correct but unverified against a physical M32R export — this is the single most valuable thing testers with hardware can help with. Ask any tester with an M32R to export a scene, round-trip it through MixMe's Compat tab, and report the diff verdict.
- **Unsigned build** → Gatekeeper warnings (covered in TESTERS.md).
- **Native LLM:** Apple-silicon + Metal only for accelerated inference; bring-your-own GGUF; Llama-3 / Qwen 2 / Phi-3 / Mistral families supported, others load with a fallback + amber warning.
- **Placeholder app icon** (if not yet replaced).

---

## Post-test follow-ups (explicitly out of scope for this round)

These are real but should not block the tester build:

- **Code signing + notarization** (Apple Developer ID, $99/yr) — turn the scary-warning step into a clean double-click open. This is the natural next step once tester feedback confirms the build is worth polishing.
- **Real artwork icon** before any public/wider release.
- **Windows build** (if you decide to widen the tester pool).
- **Built-in GGUF catalog + downloader**, streaming inference, KV-cache reuse — the v1.62+ items already in the README roadmap.
- **Stand up a git repo + GitHub Actions CI** to produce installer artifacts automatically (this project currently isn't even a git repo — worth initializing before the next build round so changes are tracked and releases are reproducible).

---

## One-glance checklist for Claude Code

- [ ] Phase 0: remove esbuild cruft, vite timestamp junk, dist/; clean `npm install`
- [ ] Phase 1: sync version to 1.0.0 in package.json + Cargo.toml + tauri.conf.json
- [ ] Phase 2: fix or explicitly-skip the 5 `agent/_test.ts` failures
- [ ] Phase 3: green on tsc, test:scn, test:smoke, agent _test, grammar_test, vite build, cargo check, cargo build --features native-llm
- [ ] Phase 4: `cargo tauri build --release -- --features native-llm` → unsigned .dmg
- [ ] Phase 5: install the .dmg and manually verify the 6 core flows
- [ ] Phase 6: write TESTERS.md (open-past-Gatekeeper + BYO-GGUF + bug-report channel)
- [ ] Phase 7: confirm Known Limitations are stated to testers
