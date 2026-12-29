#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
tools="$HOME/WorkBuddy/lab2350-native-tools"
export PICO_SDK_PATH="${PICO_SDK_PATH:-$tools/pico-sdk}"
export PATH="$tools/arm-gnu-toolchain-14.3.rel1-darwin-arm64-arm-none-eabi/bin:$PATH"
dir=$(mktemp -d)
mkdir -p release
build(){
 local name=$1
 shift
 cmake -S firmware/native -B "$dir/$name" -G Ninja "$@"
 cmake --build "$dir/$name" -j 6
 cp "$dir/$name/lab2350.uf2" "release/$name.uf2"
}
build safe
build psram-bare -DCONFIRMED_PSRAM_SPI=ON
build dac-isolated -DCONFIRMED_ISOLATED_AD9708=ON
build v441-input -DPSRAM_FITTED=OFF -DCONFIRMED_V441=ON
build v441-dac -DPSRAM_FITTED=OFF -DCONFIRMED_V441=ON -DCONFIRMED_ISOLATED_AD9708=ON
if cmake -S firmware/native -B "$dir/conflict" -G Ninja -DCONFIRMED_V441=ON >"$dir/conflict.log" 2>&1;then exit 1;fi
grep 'GP19 conflict' "$dir/conflict.log"
shasum -a 256 release/*.uf2
