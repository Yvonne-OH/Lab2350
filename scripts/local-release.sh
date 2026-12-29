#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export COPYFILE_DISABLE=1
staging=$(mktemp -d)
bundle=Lab2350-1.02-C5
dest="$staging/$bundle"
mkdir -p "$dest"
tar --exclude='*/build' --exclude='*/__pycache__' --exclude='*.map' --exclude='*.elf' --exclude='*.pyc' --exclude='*.DS_Store' --exclude='firmware/native/build.log' -cf - LICENSE README.md package*.json src scripts tests firmware docs/*.md docs/images dist/Lab2350 dist/Lab2350-standalone.html evidence release recovery | tar -xf - -C "$dest"
(cd "$dest" && find . -type f ! -name SHA256SUMS -print0 | xargs -0 shasum -a 256 > SHA256SUMS && shasum -a 256 -c SHA256SUMS >/dev/null)
(cd "$staging" && zip -qr "$bundle.zip" "$bundle")
cp "$staging/$bundle.zip" "dist/$bundle.zip"
unzip -tq "dist/$bundle.zip"
(cd dist && shasum -a 256 "$bundle.zip" > "$bundle.zip.sha256" && cat "$bundle.zip.sha256")
