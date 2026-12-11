#!/bin/bash
#          _
#  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
# / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
# \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
#    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)

# Makes the font files of the patient monitor demo (src/*.bin), in LVGL's
# binary font format, 4 bits per pixel, without compression nor kerning, with
# lv_font_conv (installed in tools/fonts):
#   - from Inter Bold 4.1 (tools/fonts/inter/Inter-Bold.ttf, SIL Open Font
#     License 1.1): the large readings, the values, the titles;
#   - from Phosphor Bold 2.1.2 (tools/fonts/phosphor/Phosphor-Bold.ttf, MIT):
#     the icons.
# The regular text comes from the standard library (stdlib/fonts/inter24).
# Each font holds only the characters the demo shows.
# Usage: demos/tab5-monitor/make-fonts.sh
set -e

DEMO="$(cd "$(dirname "$0")" && pwd)"
TOOLS="$DEMO/../../tools/fonts"
INTER_BOLD="$TOOLS/inter/Inter-Bold.ttf"
PHOSPHOR="$TOOLS/phosphor/Phosphor-Bold.ttf"
OUTPUT="$DEMO/src"

# Character sets
ASCII="0x20-0x7E"
DIGITS="0x30-0x39,0x2D"             # 0 to 9 and "-" (a reading not known yet)
DECIMALS="0x30-0x39,0x2D,0x2E"      # the same and the decimal point

# The icons: phone, phone-call, heartbeat (their code points in Phosphor,
# the same in src/main.js)
ICONS="0xE3B8,0xE3BA,0xE2AC"

# One font file: make <font> <size> <file name> <ranges...>
make() {
    local font="$1"
    local size="$2"
    local name="$3"
    shift 3

    local ranges=()
    for range in "$@"; do
        ranges+=(-r "$range")
    done

    (cd "$TOOLS" && npx --no-install lv_font_conv --font "$font" --size "$size" --bpp 4 --format bin \
        --no-compress --no-kerning "${ranges[@]}" -o "$OUTPUT/$name")
    echo "$name: $(wc -c < "$OUTPUT/$name") bytes"
}

# the large readings (pressure, SpO2, heart rate)
make "$INTER_BOLD" 100 vitals100.bin "$DIGITS"

# the values of the insulin pump and of the spirometry
make "$INTER_BOLD" 48 values48.bin "$DECIMALS"

# the titles, the patient's name, the units of the large readings
make "$INTER_BOLD" 28 bold28.bin "$ASCII"

# the icons
make "$PHOSPHOR" 40 icons40.bin "$ICONS"
