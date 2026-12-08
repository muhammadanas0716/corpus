#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../src-tauri"

plugin="target/corpus-dock/CorpusDockTile.docktileplugin/Contents"
case "${TAURI_ENV_TARGET_TRIPLE:-$(uname -m)}" in
    universal-apple-darwin) architecture=(-arch arm64 -arch x86_64) ;;
    arm64|aarch64-apple-darwin) architecture=(-arch arm64) ;;
    x86_64|x86_64-apple-darwin) architecture=(-arch x86_64) ;;
    *) printf 'Unsupported Dock tile target: %s\n' "$TAURI_ENV_TARGET_TRIPLE" >&2; exit 1 ;;
esac

mkdir -p "$plugin/MacOS" "$plugin/Resources"
cp dock-tile/Info.plist "$plugin/Info.plist"
cp icons/128x128@2x.png "$plugin/Resources/Book.png"
xcrun clang -bundle -fobjc-arc -O2 -Wall -Wextra -mmacosx-version-min=14.0 \
    "${architecture[@]}" -framework AppKit dock-tile/CorpusDockTile.m -o "$plugin/MacOS/CorpusDockTile"
codesign --force --options runtime --sign "${APPLE_SIGNING_IDENTITY:--}" "${plugin%/Contents}"
