#!/bin/bash
#          _
#  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
# / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
# \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
#    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)

# Names the samples of the native profiler of the desktop (measure build
# 'premake5 ... --native-profiler', globals __nativeProfileStart /
# __nativeProfileStop): a program prints them between a line "PROFILE begin
# ..." and a line "PROFILE end", one line "sample <hex offset> <count>" per
# address (offset from the executable's base; ffffff.. markers: not an
# address). Prints how many samples found the JS thread waiting (in a system
# library), then, as shares of the work (the executable and the C library,
# waits left out), the C library, each source file, then each function (the
# innermost one when code was inlined).
#   bash tools/profile/native-profile.sh <output of the program> [executable] [lines]
# The executable is the one that ran the program (default
# bin/profiler/Profile/qjsx.exe: the Profile configuration has the debug info).
set -e
RAW=$1
EXE=${2:-bin/profiler/Profile/qjsx.exe}
TOP=${3:-25}
WORK=build/native-profile
mkdir -p "$WORK"

# the sample lines of the profile, and the line that starts it
awk '/^PROFILE begin/ { inside = 1; print > "/dev/stderr"; next }
     /^PROFILE end/ { inside = 0 }
     inside && /^sample / { print $2, $3 }' "$RAW" > "$WORK/samples.txt"

# the markers apart, they are no address: ...f2 a system library (waits),
# ...f3 the C library
WAITS=$(awk '$1 == "fffffff2" { total += $2 } END { print total + 0 }' "$WORK/samples.txt")
LIBRARY=$(awk '$1 == "fffffff3" { total += $2 } END { print total + 0 }' "$WORK/samples.txt")
awk '$1 !~ /^ffffff/' "$WORK/samples.txt" > "$WORK/addresses.txt"

# each offset moved to the executable's base, then its function and its
# source file (two lines of addr2line per address)
FILE_BASE=$(objdump -p "$EXE" | awk '$1 == "ImageBase" { print $2 }')
while read -r offset count; do
    printf '0x%x\n' $((0x$offset + 0x$FILE_BASE))
done < "$WORK/addresses.txt" | addr2line -f -C -e "$EXE" > "$WORK/names.txt"

awk 'NR % 2 == 1' "$WORK/names.txt" > "$WORK/functions.txt"
awk 'NR % 2 == 0 { sub(/:[0-9?]+.*$/, ""); sub(/^.*\/qjsx\//, ""); print }' "$WORK/names.txt" > "$WORK/files.txt"

# the work: the executable and the C library
TOTAL=$(awk -v library="$LIBRARY" '{ total += $2 } END { print total + library }' "$WORK/addresses.txt")
echo "samples of work: $TOTAL; waiting (system libraries): $WAITS"
echo "C library (malloc, free, memcpy...): $(awk -v l="$LIBRARY" -v t="$TOTAL" 'BEGIN { printf "%.1f", 100 * l / t }') % of the work"

# 1. by source file
echo
echo "== by source file (share of the work)"
paste -d' ' "$WORK/addresses.txt" "$WORK/files.txt" | awk -v total="$TOTAL" '
    { count = $2; $1 = ""; $2 = ""; sub(/^  /, ""); byFile[$0] += count }
    END { for (file in byFile) printf "%6.1f %%  %s\n", 100 * byFile[file] / total, file }
' | sort -rn | head -n "$TOP"

# 2. by function
echo
echo "== by function (share of the work)"
paste -d' ' "$WORK/addresses.txt" "$WORK/functions.txt" | awk -v total="$TOTAL" '
    { count = $2; $1 = ""; $2 = ""; sub(/^  /, ""); byName[$0] += count }
    END { for (name in byName) printf "%6.1f %%  %s\n", 100 * byName[name] / total, name }
' | sort -rn | head -n "$TOP"
