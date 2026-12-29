#!/bin/bash
set -eu
cd "$(dirname "$0")/../firmware/c5_link"
f=${FONT_DIR:-/tmp/labfonts104}
gen(){ "$f/node_modules/.bin/lv_font_conv" --size "$1" --bpp 4 --format lvgl --no-compress --no-kerning --font "$f/font.otf" --symbols "$3" --lv-include lvgl.h -o "$2.c"; }
SYM_ALL="$(python3 -c 'print("".join(map(chr,range(32,127)))+"".join(sorted(set(c for c in open("ui.h").read() if ord(c)>127))))')"
gen 12 panel_font "$SYM_ALL"
gen 36 digits '0123456789.-'
gen 32 status_font '0123456789.+-/'
gen 20 smallnum 'Lab0123456789.-/'
gen 13 mid "$SYM_ALL"
