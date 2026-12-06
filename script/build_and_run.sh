#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
mode="${1:-run}"
bundle="$PWD/src-tauri/target/debug/bundle/macos/Corpus.app"
binary="$bundle/Contents/MacOS/corpus"

case "$mode" in
  run|--verify|--debug|--logs) ;;
  *) printf 'Usage: %s [--verify|--debug|--logs]\n' "$0" >&2; exit 2 ;;
esac

if pgrep -f -x "$binary" >/dev/null; then
  /usr/bin/open "$bundle"
  printf 'Corpus is already open. Quit from Corpus before rebuilding to protect any unsaved edits.\n' >&2
  exit 1
fi

npm run tauri -- build --debug --bundles app

case "$mode" in
  --debug) exec lldb -- "$binary" ;;
  --logs) /usr/bin/open "$bundle"; exec /usr/bin/log stream --info --style compact --predicate 'process == "corpus"' ;;
  --verify)
    /usr/bin/open "$bundle"
    for attempt in {1..10}; do
      if pgrep -f -x "$binary" >/dev/null; then exit 0; fi
      sleep 1
    done
    printf 'Corpus did not start.\n' >&2
    exit 1 ;;
  run) /usr/bin/open "$bundle" ;;
esac
