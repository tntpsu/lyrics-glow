#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
curl -fsSL --retry 2 https://raw.githubusercontent.com/tntpsu/Cue/main/KNOWN_QUIRKS.md -o "$tmp"
diff -u "$tmp" KNOWN_QUIRKS.md
