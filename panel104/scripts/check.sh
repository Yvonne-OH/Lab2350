#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
cc -std=c11 -Itests/hal -Ifirmware/include -DAFE=0 -DDAC_BOARD=0 -DSPOTPEAR_PSRAM_FITTED=1 -DC5_BRIDGE=1 -DLINK_TEST=1 -c tests/board.c -o build/board.o
cc -Ifirmware/include -c firmware/src/lab2350_protocol.c -o build/proto.o
c++ -std=c++17 -Ifirmware/c5_link tests/check.cpp build/board.o build/proto.o -o build/check
build/check
