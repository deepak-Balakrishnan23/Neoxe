#!/usr/bin/env bash
# Build the Claude Desktop extension (MCP connector) for this machine's platform:
#
#   $DIST/neoxe-<version>-<platform>-<arch>.mcpb
#
# Double-click the .mcpb (or Claude Desktop > Settings > Extensions > Install Extension). It runs
# `neoxe-cli mcp --live`, which drives the open NeoXe window (it listens on 127.0.0.1:7979).
#
# Usage: packaging/claude/package.sh [--skip-build]
# shortcut: builds for the host platform only; cross-build per target when we ship it in releases.
set -euo pipefail
# shellcheck source=../env.sh
. "$(dirname "${BASH_SOURCE[0]}")/../env.sh"
HERE="$ROOT/packaging/claude"

SKIP_BUILD=0
case "${1:-}" in
  --skip-build) SKIP_BUILD=1 ;;
  -h | --help) sed -n '2,10p' "$0"; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

BIN=neoxe-cli
case "$(uname -s)" in
  Darwin) PLATFORM=darwin ;;
  Linux) PLATFORM=linux ;;
  MINGW* | MSYS* | CYGWIN*) PLATFORM=win32; BIN=neoxe-cli.exe ;;
  *) echo "unsupported platform: $(uname -s)" >&2; exit 1 ;;
esac

if [ "$SKIP_BUILD" = 0 ]; then
  cargo build --release -p neoxe-cli --manifest-path "$ROOT/Cargo.toml"
fi
SRC="$CARGO_TARGET_DIR/release/$BIN"
[ -x "$SRC" ] || { echo "error: $SRC not found (build it or drop --skip-build)" >&2; exit 1; }

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/server"
cp "$SRC" "$STAGE/server/$BIN"
cp "$ROOT/assets/app-icon/hicolor/256x256/apps/com.neoxe.app.png" "$STAGE/icon.png"
copy_docs "$STAGE"
sed -e "s/@VERSION@/$VERSION/g" -e "s/@BIN@/$BIN/g" -e "s/@PLATFORM@/$PLATFORM/g" \
  "$HERE/manifest.json.in" > "$STAGE/manifest.json"

OUT="$DIST/neoxe-$VERSION-$PLATFORM-$(uname -m).mcpb"
rm -f "$OUT"
(cd "$STAGE" && zip -qr -X "$OUT" .)
echo "$OUT"
