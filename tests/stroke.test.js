/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of the stroke of the renderer (common/draw/draw.cpp, KIND_STROKE,
// through the module draw_test): a smoothed line of some width through
// points in fractions of a pixel. Its pixels: full along its middle, partly
// covered on its edges, untouched beyond; each pixel blended once however
// many pieces cover it (a line given by many points is the line given by
// two); the same pixels whatever the fraction of its points, drawn whole or
// in bands, clipped; a point is a disc; the command after it is read at the
// right place.
// Run with: bin/Debug/qjsx-tests run -A tests/stroke.test.js
import { renderList } from "draw_test";
import { check, report } from "./assert.js";

// The commands of sys/draw (draw.h).
const FILL_RECT = 0;
const CLIP = 6;
const STROKE = 8;

const WIDTH = 40;
const HEIGHT = 30;
const BACKGROUND = 0x0000;
const RED = 0xf800;
const BLUE = 0x001f;

// The pixel at (x, y) of rendered bytes, as its 16 bits.
function pixelAt(bytes, x, y, width = WIDTH) {
    const at = (y * width + x) * 2;
    return (bytes[at] << 8) | bytes[at + 1];
}

// The red of a pixel, 0 to 31.
function redOf(pixel) {
    return pixel >> 11;
}

// Renders 'commands' (arrays of items) into a target of width x height at (originX, originY).
function render(commands, width = WIDTH, height = HEIGHT, originX = 0, originY = 0) {
    const items = new Int16Array(commands.flat());
    return renderList(items, [], width, height, BACKGROUND, originX, originY);
}

// A stroke command: its origin, its width in pixels, the bits of fraction and its points.
function strokeOf(points, width, subpixel = 0, originX = 0, originY = 0) {
    return [STROKE, RED, originX, originY, points.length / 2, Math.round(width * 16), subpixel, ...points];
}

// True when two renders hold the same pixels.
function isSame(a, b) {
    for (let at = 0; at < a.length; at++) {
        if (a[at] !== b[at]) {
            const pixel = at >> 1;
            console.log(`  (${pixel % WIDTH}, ${Math.floor(pixel / WIDTH)}) differs`);
            return false;
        }
    }
    return true;
}

// True when two renders hold the same pixels within a level of each color.
function isClose(a, b) {
    for (let at = 0; at < a.length; at += 2) {
        const pixelA = (a[at] << 8) | a[at + 1];
        const pixelB = (b[at] << 8) | b[at + 1];
        const red = Math.abs((pixelA >> 11) - (pixelB >> 11));
        const green = Math.abs(((pixelA >> 5) & 0x3f) - ((pixelB >> 5) & 0x3f));
        const blue = Math.abs((pixelA & 0x1f) - (pixelB & 0x1f));
        if (red > 1 || green > 1 || blue > 1) {
            const pixel = at >> 1;
            console.log(`  (${pixel % WIDTH}, ${Math.floor(pixel / WIDTH)}): ${pixelA.toString(16)}, ${pixelB.toString(16)}`);
            return false;
        }
    }
    return true;
}

// 1. a horizontal line 2 pixels wide on the boundary of rows 14 and 15
// (y = 15.0): those two rows full, the rows beside them untouched, its round
// ends smoothed
{
    const bytes = render([strokeOf([5, 15, 35, 15], 2)]);
    check(pixelAt(bytes, 20, 14) === RED && pixelAt(bytes, 20, 15) === RED, "a line 2 pixels wide: its two rows covered");
    check(pixelAt(bytes, 20, 13) === BACKGROUND && pixelAt(bytes, 20, 16) === BACKGROUND, "a line 2 pixels wide: the rows beside it untouched");
    const end = redOf(pixelAt(bytes, 4, 14));
    check(end > 0 && end < 31, "a line: its round end partly covered (smoothed)");
}

// 2. the same line with its middle half a pixel lower (y = 15.5, given in
// 1/16 pixel): the middle row 15 full, rows 14 and 16 half covered
{
    const bytes = render([strokeOf([5 * 16, 15.5 * 16, 35 * 16, 15.5 * 16], 2, 4)]);
    const above = redOf(pixelAt(bytes, 20, 14));
    const below = redOf(pixelAt(bytes, 20, 16));
    check(pixelAt(bytes, 20, 15) === RED, "half a pixel lower: the middle row full");
    check(above >= 14 && above <= 17 && below >= 14 && below <= 17, `half a pixel lower: the rows beside it half covered (${above}, ${below} of 31)`);
}

// 3. a line given by many points (one per pixel) is the line given by two:
// each pixel blended once, the pieces that overlap at the joints change
// nothing (within a level of color: each piece rounds its own direction)
{
    const many = [];
    for (let x = 5; x <= 35; x++) {
        many.push(x * 16, 8 * 16 + (x - 5) * 8);
    }
    const byMany = render([strokeOf(many, 2.5, 4)]);
    const byTwo = render([strokeOf([5 * 16, 8 * 16, 35 * 16, 8 * 16 + 30 * 8], 2.5, 4)]);
    check(isClose(byMany, byTwo), "a line of 31 points: the pixels of the line of its two ends (each pixel blended once)");
}

// 4. the same points with any fraction: the same pixels
{
    const points = [3, 4, 30, 10, 12, 26, 37, 27];
    const whole = render([strokeOf(points, 3)]);
    const inSixteenths = render([strokeOf(points.map(value => value * 16), 3, 4)]);
    const in256ths = render([strokeOf(points.map(value => value * 256 >> 4), 3, 4)]);
    check(isSame(whole, inSixteenths), "points in 1/16 pixel: the same pixels as in pixels");
    check(isSame(whole, in256ths), "points in 1/16 pixel written another way: the same pixels");
}

// 5. drawn in bands of 7 rows: the same pixels as drawn whole (each band
// computes its own coverage), and the origin of the command moves it
{
    const points = [0, 0, 30, 5, 10, 25, 38, 27];
    const whole = render([strokeOf(points, 2.5, 0, 1, 2)]);
    const bands = new Uint8Array(WIDTH * HEIGHT * 2);
    for (let top = 0; top < HEIGHT; top += 7) {
        const rows = Math.min(7, HEIGHT - top);
        const band = render([strokeOf(points, 2.5, 0, 1, 2)], WIDTH, rows, 0, top);
        bands.set(band, top * WIDTH * 2);
    }
    check(isSame(whole, bands), "in bands of 7 rows: the same pixels as drawn whole");

    const moved = render([strokeOf(points, 2.5)]);
    check(pixelAt(whole, 31, 7) === pixelAt(moved, 30, 5), "the origin of the command moves the points");
}

// 6. clipped: the pixels of the whole inside the clip, the background outside
{
    const points = [0, 0, 30, 5, 10, 25, 38, 27];
    const whole = render([strokeOf(points, 3)]);
    const clipped = render([[CLIP, 0, 7, 5, 19, 13], strokeOf(points, 3)]);
    let isCut = true;
    for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
            const isInside = x >= 7 && x < 26 && y >= 5 && y < 18;
            const expected = isInside ? pixelAt(whole, x, y) : BACKGROUND;
            isCut = isCut && pixelAt(clipped, x, y) === expected;
        }
    }
    check(isCut, "a stroke, clipped: the same pixels inside, the background outside");
}

// 7. one point: a disc, as wide as the stroke, the same on every side; the
// command after the stroke is read after its points
{
    const bytes = render([strokeOf([20, 15], 6), [FILL_RECT, BLUE, 1, 1, 2, 2]]);
    check(pixelAt(bytes, 20, 15) === RED && pixelAt(bytes, 19, 14) === RED, "one point: a disc, its middle covered");
    check(pixelAt(bytes, 20, 20) === BACKGROUND && pixelAt(bytes, 25, 15) === BACKGROUND, "one point: nothing beyond its radius");
    const sides = [pixelAt(bytes, 17, 15), pixelAt(bytes, 22, 15), pixelAt(bytes, 20, 12), pixelAt(bytes, 20, 17)];
    check(sides[0] === sides[1] && sides[1] === sides[2] && sides[2] === sides[3], "one point: the same on its four sides");
    check(pixelAt(bytes, 1, 1) === BLUE, "the command after a stroke is read after its points");
}

// 8. a stroke with no width, or with more than 8 bits of fraction, draws nothing
{
    const none = render([strokeOf([5, 15, 35, 15], 0)]);
    const tooFine = render([[STROKE, RED, 0, 0, 2, 32, 9, 5, 15, 35, 15]]);
    const empty = render([]);
    check(isSame(none, empty) && isSame(tooFine, empty), "no width, or 9 bits of fraction: nothing drawn");
}

report("stroke");
