# MixMe v1.0.0 — Beta Tester Guide (macOS)

Thanks for helping test **MixMe**. This is an early, unsigned build for a small
group — please read the **"Opening it the first time"** section below before you
double-click anything, or macOS will tell you the app is damaged/untrusted.

---

## What it is

MixMe is an **offline scene editor for the Midas M32R** digital mixer. Build,
rehearse, and validate your show files at your desk — no console required. It
imports and exports **console-compatible `.scn` files**, hosts a full **cue
list** with recall-safes, prints rig-check sheets, and includes a natural-
language **agent** ("color drums red", "rename ch 1-4 to Kick Snare HH OH"). The
desktop build also live-connects to a real M32R over **OSC** for monitoring and
remote control.

This round is about finding what breaks and what feels wrong. See **What to
test** and **Known limitations** so you don't burn time on intentional gaps.

---

## Requirements

- **Apple Silicon Mac** (M1/M2/M3/M4). This build is `aarch64` only — it will not
  run on an Intel Mac.
- A recent macOS (Big Sur 11 or newer).
- ~150 MB free for the app. (The optional AI model is a separate, larger download
  — see below.)

---

## Installing + opening it the first time (important)

This build is **not code-signed yet** (that's a deliberate, documented follow-up,
not a bug). So macOS Gatekeeper will block the first launch. Here's the clean way
through it:

1. Open the `.dmg` and **drag `MixMe` into your Applications folder.**
2. **Do not double-click it.** Instead, go to Applications, **right-click (or
   Control-click) `MixMe` → Open.**
3. A dialog warns about an "unidentified developer." Click **Open**. macOS
   remembers this choice — from now on it opens normally with a double-click.

### If that still won't open it

Newer macOS sometimes hides the right-click → Open path (you may see *"MixMe is
damaged and can't be opened"* — that's the quarantine flag on an unsigned
download, not actual damage). Open **Terminal** and run:

```sh
xattr -dr com.apple.quarantine /Applications/MixMe.app
```

Then open MixMe normally. (This command just strips the "downloaded from the
internet" quarantine attribute from the app.)

---

## Quick start (5 minutes)

1. Launch MixMe — you should get the editor window, no blank/white screen.
2. **Import a scene:** load any `.scn` you've exported from an M32R (or use one
   from another MixMe user). Edit a channel name/color/fader.
3. **Export it back** via the native Save dialog and confirm the file writes.
4. **Cue list:** add a couple of cues, hit **GO** / **BACK**, and try **Show
   Mode**.
5. **Setup → Local Agent:** try the agent with a prompt or two (e.g. *"color ch
   1-8 red"*, *"mute all fx returns"*). The rules engine works with no setup.

---

## Optional: the native AI agent (bring your own model)

The agent works three ways, in increasing power:

- **Rules engine** — built in, instant, no download. Handles most mixing commands.
- **WebLLM** — in-app, runs a small model on your GPU. No download management.
- **Native (llama.cpp)** — fastest + smartest, **Apple-silicon + Metal
  accelerated.** This build includes the native backend, but it does **not**
  bundle a model (those are multiple GB) — you bring your own GGUF file.

**Native is optional for this round.** If you want to try it:

1. Download a GGUF model. Recommended:
   **`Meta-Llama-3-8B-Instruct.Q4_K_M.gguf`** (~4.6 GB) — search that filename on
   Hugging Face. (Smaller quants and Qwen 2 / Phi-3 / Mistral GGUFs also work;
   the loader auto-detects the chat template. Anything unrecognized loads with a
   best-effort fallback + an amber warning.)
2. In MixMe: **Setup → Local Agent → "Local Agent — Native (Tauri)" → Choose
   GGUF + load**, and point it at the file.
3. Wait for status to flip to **`ready`** (a few seconds). Now prompts that fall
   past the rules engine route through it — you'll see an emerald **"Native model
   · &lt;filename&gt;"** badge under the chat line.

If you ever see an **amber "native LLM support not compiled in"** banner in that
panel, something's wrong with the build — please report it (it means the native
backend didn't make it into your copy).

If you'd rather not download a model, just use the rules engine / WebLLM — the
app is fully usable without the native backend.

---

## What to test

- **`.scn` import → edit → export** round-trips. Does everything you changed come
  back correctly? Does anything you *didn't* touch get altered?
- **Cue list / Show Mode** — GO/BACK ordering, recall-safes, anything that feels
  off in a live-ish run.
- **The agent** — throw real mixing instructions at it (rules + native if you
  loaded a model). Note prompts it misunderstands.
- **General feel** — sluggishness, layout glitches, confusing labels, crashes.
- **🎚️ If you have an actual M32R** — this is the most valuable thing you can do.
  See the first item under Known limitations.

---

## Known limitations (intentional — please don't file these as bugs)

- **No real-console round-trip validation yet.** MixMe's `.scn` writer is
  *theoretically* byte-faithful but has **not** been verified against a file
  exported by a physical M32R. **If you have an M32R:** export a scene from the
  console, import it into MixMe, run it through the **Compat** tab, and tell us
  the diff verdict — and/or export from MixMe and try loading it on the console.
  This is the single most useful thing a hardware-owning tester can report.
- **Unsigned build → Gatekeeper warnings** on first open (covered above). A
  signed/notarized build is the planned next step.
- **Native AI is Apple-silicon + Metal only**, bring-your-own GGUF. No streaming
  output yet (it plans in one shot — fine for how MixMe uses it).
- **Placeholder app icon.** The icon art isn't final.

---

## How to report bugs

Reply to the email/DM I sent with this build. <!-- TODO(Sam): replace with your
actual contact, e.g. you@example.com, before sending -->

Helpful to include:

- **What you did**, what you **expected**, what **happened**.
- Your **macOS version** and **Mac model** (e.g. "macOS 14.5, M2 Air").
- For agent issues: the **exact prompt** you typed.
- For `.scn` issues: attach the file if you can (or a screenshot of the diff).
- Screenshots/screen recordings are gold.

Thank you! 🎛️
