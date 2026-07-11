#!/bin/bash
# Auto-start a tiny HTTP server for the MixMe build so it loads in a browser.
cd "$(dirname "$0")/dist" || exit 1
echo "Serving MixMe on http://localhost:8765 — close this window to stop."
exec /usr/bin/python3 -m http.server 8765
