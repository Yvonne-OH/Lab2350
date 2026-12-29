#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
lv=${LVGL:-$HOME/Documents/Arduino/libraries/lvgl}
mkdir -p build
if [ ! -e build/liblvgl.a ]; then
  cmake -S "$lv" -B build/lv -G Ninja -DCMAKE_C_FLAGS="-DLV_CONF_SKIP -O2" -DCMAKE_CXX_FLAGS="-DLV_CONF_SKIP" 
  cmake --build build/lv --target lvgl -j 6
  cp "$(find build/lv -name liblvgl.a|head -1)" build/
fi
for f in panel_font digits status_font mid smallnum; do cc -DLV_CONF_SKIP -I"$lv" -c firmware/c5_link/$f.c -o build/$f.o; done
c++ -std=c++17 -O2 -DLV_CONF_SKIP -I"$lv" -Ifirmware/c5_link tests/host.cpp build/panel_font.o build/digits.o build/status_font.o build/mid.o build/smallnum.o build/liblvgl.a -o build/host
