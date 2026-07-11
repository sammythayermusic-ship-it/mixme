#!/usr/bin/env bash
# Double-clickable wrapper around setup-desktop.sh.
# macOS opens .command files in Terminal automatically when double-clicked,
# so this gives the user a no-typing setup path.
cd "$(dirname "$0")"
bash ./setup-desktop.sh
echo ""
echo "(You can close this window now.)"
