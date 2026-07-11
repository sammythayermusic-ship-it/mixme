#!/usr/bin/env bash
# MixMe desktop setup — run from the project root.
#
# Installs Rust if missing, refreshes JS deps, and generates the app icons.
# Idempotent: safe to re-run. Doesn't start the dev server — that's a
# separate `npm run tauri:dev` command so you can re-run it without
# re-doing the setup work.

set -euo pipefail

cd "$(dirname "$0")"

step() {
  printf '\n\033[1;34m▸ %s\033[0m\n' "$1"
}

# ---------------------------------------------------------------------------
# Xcode Command Line Tools — required for rustup and for any C dependencies
# Cargo pulls in. The installer is a system-modal dialog the user has to
# click through; we can't automate it. Bail with a friendly message and
# point them at the one-liner.
# ---------------------------------------------------------------------------
if ! xcode-select -p >/dev/null 2>&1; then
  echo "Xcode Command Line Tools aren't installed yet."
  echo "Run this in Terminal, click through the system dialog, then re-run me:"
  echo ""
  echo "    xcode-select --install"
  echo ""
  exit 1
fi

# ---------------------------------------------------------------------------
# Rust toolchain. -y picks defaults; --default-toolchain stable pins to the
# stable channel. After install, source ~/.cargo/env so cargo lands on PATH
# for the rest of *this* script (the user's existing shells still need to
# be restarted before they can use cargo elsewhere).
# ---------------------------------------------------------------------------
if ! command -v cargo >/dev/null 2>&1; then
  step "Installing Rust toolchain (this takes ~5 minutes)…"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --default-toolchain stable --profile default
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
else
  step "Rust toolchain already installed: $(cargo --version)"
fi

# ---------------------------------------------------------------------------
# Node deps. The agent ran `npm install` in its sandbox while scaffolding,
# but that environment is separate from your Mac — re-running here ensures
# any platform-specific binaries (notably the @tauri-apps/cli native bin)
# are the macOS build, not the sandbox's Linux build.
# ---------------------------------------------------------------------------
step "Refreshing JS dependencies…"
npm install --no-audit --no-fund

# ---------------------------------------------------------------------------
# App icons. Tauri needs a full set (PNG/ICNS/ICO) under src-tauri/icons.
# The repo only ships the source SVG; we generate the rest now.
# ---------------------------------------------------------------------------
step "Generating app icons from src-tauri/icons/icon.svg…"
npx --yes @tauri-apps/cli@latest icon src-tauri/icons/icon.svg

# ---------------------------------------------------------------------------
# Done — the next thing is `npm run tauri:dev`, which kicks off the first
# Cargo compile (another ~5-10 minutes) and then opens the native window.
# ---------------------------------------------------------------------------
step "Setup complete."
echo ""
echo "Next: launch the desktop app with:"
echo ""
echo "    npm run tauri:dev"
echo ""
echo "(The first run compiles ~150 Rust crates and takes another ~5-10 min."
echo " Subsequent restarts are quick.)"
