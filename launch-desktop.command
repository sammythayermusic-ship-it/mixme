#!/usr/bin/env bash
# Double-clickable launcher for the MixMe desktop app. Runs `npm run tauri:dev`
# from the project directory. First run takes ~5-10 minutes (Cargo compile);
# the native MixMe window pops up when it's ready. Close this Terminal
# window or hit Ctrl+C to stop the dev server.
cd "$(dirname "$0")"

# Make sure cargo is on PATH even if the user hasn't restarted their shell
# since installing rustup. ~/.cargo/env is created by rustup-init.
if [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

npm run tauri:dev
