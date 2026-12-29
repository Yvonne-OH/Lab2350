#!/bin/bash
# Only the known instrument. No automatic selection or retries.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$PATH"
serial=0AE6E07B7E8E8256
tools="$HOME/WorkBuddy/lab2350-native-tools"
export PYTHONPATH="$tools/python:${PYTHONPATH:-}"
image=release/safe.uf2
old=recovery/lab2350-1.01.uf2
printf '%s  %s\n' 337be74e8aa6201ba3e5c92de1d26c76600d927264fd522a09465d3d17c6a4e7 "$image" d29cdd3867e6c1824418ba0b5db9c5c177890356fff6be221f32bf3111bd0417 "$old" | shasum -a 256 -c -
python3 -c 'import usb,playwright'
info=$(picotool info -a --ser "$serial" 2>&1) || { printf "%s\n" "$info" >&2; exit 1; }
printf '%s\n' "$info"
for regex in 'chipid: +0x0ae6e07b7e8e8256$' 'package: +QFN80$' 'flash size: +16384K$' 'type: +RP2350$' 'boot type: +bootsel$'; do
  test "$(printf '%s\n' "$info" | grep -icE "$regex")" = 1
done
dir=$(mktemp -d "$tools/pre-102-XXXXXXXX")
printf 'Backup: %s\n' "$dir"
printf '%s\n' "$info" > "$dir/identity.txt"
picotool save -a -v "$dir/current.bin" --ser "$serial" | tee "$dir/save.log"
test "$(stat -f%z "$dir/current.bin")" = 16777216
picotool verify "$dir/current.bin" --ser "$serial" | tee "$dir/verify.log"
(cd "$dir" && shasum -a 256 current.bin > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
picotool verify "$old" --ser "$serial" | tee "$dir/old.log"
picotool load -v "$image" --ser "$serial" | tee "$dir/load.log"
picotool verify "$image" --ser "$serial" | tee "$dir/readback.log"
picotool reboot --ser "$serial" | tee "$dir/reboot.log"
sleep 3
python3 tests/native_usb.py "$serial" "$dir" | tee "$dir/usb.txt"
python3 tests/native_ui.py "$serial" "$dir" | tee "$dir/ui.txt"
