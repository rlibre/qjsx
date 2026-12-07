/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of the clip command of the renderer (common/draw/draw.cpp,
// KIND_CLIP, through the module draw_test): each kind of drawing, cut to a
// rectangle, gives inside it the same pixels as drawn whole, and the
// background outside (a wrong row length in memory would shift the rows);
// a clip across the edge of a band, outside it, and lifted again. Also the
// polyline (KIND_POLYLINE): the pixels of its lines, its offset, one point,
// the command after it read at the right place.
// Run with: bin/Debug/qjsx-tests run -A tests/clip.test.js
import { encodeImage } from "qjsx:image";
import { renderList } from "draw_test";
import { check, report } from "./assert.js";

// The commands of sys/draw (draw.h).
const FILL_RECT = 0;
const LINE = 1;
const ARC = 3;
const ROUND_RECT = 4;
const IMAGE = 5;
const CLIP = 6;
const POLYLINE = 7;

const WIDTH = 40;
const HEIGHT = 30;
const BACKGROUND = 0x0841;
const RED = 0xf800;
const BLUE = 0x001f;

// An image of 12 x 10: opaque green, a transparent column, an edge half covered.
const IMAGE_BYTES = encodeImage(12, 10, (() => {
    const rgba = new Uint8Array(12 * 10 * 4);
    for (let i = 0; i < 12 * 10; i++) {
        const column = i % 12;
        const alpha = column === 3 ? 0 : column === 11 ? 128 : 255;
        rgba.set([0, 200, 0, alpha], i * 4);
    }
    return rgba;
})());

// The drawings each tried whole and clipped: commands of 6 items, plus their extra items.
const DRAWINGS = {
    "a filled rectangle": [FILL_RECT, RED, 3, 4, 30, 20],
    "a line": [LINE, RED, 0, 0, 39, 29],
    "a ring (arc)": [ARC, RED, 20, 15, 13, 4, 0, 3600],
    "a sector (arc)": [ARC, RED, 20, 15, 13, 14, 300, 2100],
    "a filled rounded rectangle": [ROUND_RECT, RED, 2, 3, 34, 22, 6, 0],
    "a rounded outline": [ROUND_RECT, RED, 2, 3, 34, 22, 6, 3],
    "an image": [IMAGE, 0, 10, 8, 0, 0],
    "a polyline": [POLYLINE, RED, 1, 2, 4, 0, 0, 0, 30, 5, 10, 25, 38, 27],
};

// The pixel at (x, y) of rendered bytes, as its 16 bits.
function pixelAt(bytes, width, x, y) {
    const at = (y * width + x) * 2;
    return (bytes[at] << 8) | bytes[at + 1];
}

// Renders 'commands' (arrays of items) into a target of width x height at (originX, originY).
function render(commands, width = WIDTH, height = HEIGHT, originX = 0, originY = 0) {
    const items = new Int16Array(commands.flat());
    return renderList(items, [IMAGE_BYTES], width, height, BACKGROUND, originX, originY);
}

// True when 'clipped' holds the pixels of 'whole' inside the rectangle and the background outside.
function isCutTo(whole, clipped, left, top, right, bottom) {
    for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
            const isInside = x >= left && x < right && y >= top && y < bottom;
            const expected = isInside ? pixelAt(whole, WIDTH, x, y) : BACKGROUND;
            if (pixelAt(clipped, WIDTH, x, y) !== expected) {
                console.log(`  (${x}, ${y}): ${pixelAt(clipped, WIDTH, x, y).toString(16)}, expected ${expected.toString(16)}`);
                return false;
            }
        }
    }
    return true;
}

// 1. each drawing, clipped to a rectangle inside the target
for (const [name, drawing] of Object.entries(DRAWINGS)) {
    const whole = render([drawing]);
    const clipped = render([[CLIP, 0, 7, 5, 19, 13], drawing]);
    check(isCutTo(whole, clipped, 7, 5, 26, 18), `${name}, clipped: the same pixels inside, the background outside`);
}

// 2. a clip crossing the edge of a band: the target is rows 10..19 of the
// drawing (a band), the clip rows 6..13; the rows of the band below row 14
// keep the background
{
    const band = 10;
    const bytes = render([[CLIP, 0, 5, 6, 20, 8], [FILL_RECT, BLUE, 0, 0, 40, 30]], WIDTH, 10, 0, band);
    let isRight = true;
    for (let row = 0; row < 10; row++) {
        for (let x = 0; x < WIDTH; x++) {
            const isInside = x >= 5 && x < 25 && row + band < 14;
            const expected = isInside ? BLUE : BACKGROUND;
            isRight = isRight && pixelAt(bytes, WIDTH, x, row) === expected;
        }
    }
    check(isRight, "a clip across the top of a band: only its rows in the band are drawn");
}

// 3. a clip outside the target draws nothing; the clip lifted (width below
// 0), the next commands draw everywhere again
{
    const bytes = render([
        [CLIP, 0, 100, 100, 10, 10],
        [FILL_RECT, RED, 0, 0, 40, 30],
        [CLIP, 0, 0, 0, -1, -1],
        [FILL_RECT, BLUE, 0, 0, 4, 4],
    ]);
    check(pixelAt(bytes, WIDTH, 20, 20) === BACKGROUND, "a clip outside the target: nothing drawn");
    check(pixelAt(bytes, WIDTH, 2, 2) === BLUE, "the clip lifted: drawn again");
}

// 4. a second clip replaces the first (it is not their intersection)
{
    const bytes = render([
        [CLIP, 0, 0, 0, 10, 10],
        [CLIP, 0, 20, 20, 10, 10],
        [FILL_RECT, RED, 0, 0, 40, 30],
    ]);
    check(pixelAt(bytes, WIDTH, 5, 5) === BACKGROUND && pixelAt(bytes, WIDTH, 25, 25) === RED,
        "a second clip replaces the first");
}

// 5. a polyline: the pixels of a line() from each point to the next, moved
// by its offset; one point is its pixel; the command after its points is
// read at the right place
{
    const points = [0, 0, 30, 5, 10, 25, 38, 27];
    const lines = [];
    for (let at = 2; at < points.length; at += 2) {
        lines.push([LINE, RED, points[at - 2] + 1, points[at - 1] + 2, points[at] + 1, points[at + 1] + 2]);
    }
    const byLines = render(lines);
    const byPolyline = render([[POLYLINE, RED, 1, 2, 4, 0, ...points]]);
    check(isCutTo(byLines, byPolyline, 0, 0, WIDTH, HEIGHT), "a polyline: the pixels of its lines, moved by its offset");

    const single = render([[POLYLINE, RED, 5, 6, 1, 0, 3, 4], [FILL_RECT, BLUE, 30, 20, 2, 2]]);
    check(pixelAt(single, WIDTH, 8, 10) === RED, "a polyline of one point: its pixel");
    check(pixelAt(single, WIDTH, 31, 21) === BLUE, "the command after a polyline is read after its points");
}

report("clip");
