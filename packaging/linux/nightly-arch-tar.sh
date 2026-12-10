#!/usr/bin/env bash
# Stage the NeoXe Nightly-only handoff for the Arch packager.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
source_tree="$1"
work="$2"
destination="$3"
basename="$4"
stage="$work/$basename"

mkdir -p "$work"
cp -R "$source_tree" "$stage"
# package.sh stages bin/neoxe-nightly alongside bin/neoxe for tar/AppImage; remove it from
# the Arch handoff so arch-package.sh can rename bin/neoxe -> bin/neoxe-nightly cleanly.
rm -f "$stage/bin/neoxe-nightly"
mkdir "$stage/bin/.neoxe-nightly"
mv "$stage/bin/neoxe" "$stage/bin/.neoxe-nightly/neoxe"
awk -v real='"$(dirname "$0")/.neoxe-nightly/neoxe"' '{ gsub(/@REAL_BIN@/, real); print }' \
  "$here/nightly-package-launch.sh" >"$stage/bin/neoxe"
chmod 755 "$stage/bin/neoxe"
tar -C "$work" -czf "$destination/$basename.tar.gz" "$basename"
echo "wrote $destination/$basename.tar.gz"
