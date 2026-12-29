#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
tools="$HOME/WorkBuddy/lab2350-native-tools"
export PICO_SDK_PATH="${PICO_SDK_PATH:-$tools/pico-sdk}"
export PATH="$tools/arm-gnu-toolchain-14.3.rel1-darwin-arm64-arm-none-eabi/bin:$PATH"
dir=$(mktemp -d)
mkdir -p release
cmake -S firmware/native -B "$dir" -G Ninja -DCONFIRMED_V441_C5=ON
cmake --build "$dir" -j 5
cp "$dir/lab2350.uf2" release/c5-link-input.uf2
arduino-cli compile --build-property compiler.c.extra_flags=-DLV_CONF_SKIP --build-property compiler.cpp.extra_flags=-DLV_CONF_SKIP --jobs 5 --fqbn esp32:esp32:waveshare_esp32_c5_zero:PartitionScheme=huge_app --output-dir release/esp32c5 firmware/c5_link
shasum -a 256 release/c5-link-input.uf2 release/esp32c5/*.bin
