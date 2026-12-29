#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
for target in esp32c3 esp32c6; do
  arduino-cli compile --clean --jobs 5 --fqbn "esp32:esp32:$target:CDCOnBoot=cdc" --output-dir "release/$target" firmware/esp32_spectrum
done
