/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Drawing in memory (draw.h): filled rectangles, lines, strokes, text, arcs, rounded
// rectangles, images, lists of commands.
//
// HOW IT IS MADE FAST (measured on the WT32-SC01, ESP32 at 240 MHz, a band of
// 16 rows of 480 pixels, 2026-11-17):
//
// - Rendering is the bottleneck, not the SPI wire: two gauges (448 x 250
//   pixels) went out in 91 ms for 45 ms of wire at 40 MHz, and asking
//   80 MHz saved 3 ms only (and the ST7796 shows nothing at 80 MHz).
//   Per image, the arcs took 38 ms, the rounded rectangles 37, the text 3.4,
//   the background of the bands 1.4 (counted by temporary code, since
//   removed).
//   After the changes below: arcs 19 ms, rounded rectangles 10, text 3.5,
//   background 1.4; 34 ms of rendering an image instead of 80, the gauges
//   at 15.5 images a second instead of 9.9, shown in 55 ms (45 of wire).
//   What did it: rounded rectangles by spans, -17 ms; arcs in 32-bit
//   integers, -18 ms (a first fixed point version with 64-bit integers
//   gained nothing: on the ESP32 a 64-bit multiply or compare is a library
//   call, as slow as the float it replaced).
//
// - Work only where it matters: an arc skips the hole of its ring (a ring is
//   mostly hole) and scans only the rectangle around its part of the ring
//   (2026-12-07, measured on the M5Stack Tab5: a piece of 6 degrees of a
//   ring of radius 280 took 11 ms, as long as the whole ring; a gauge of 21
//   ticks drawn as arcs, 280 ms an image); a rounded rectangle fills its straight parts as they are
//   and computes a coverage only in its corners; a text is skipped by the
//   bands its line does not reach.
//
// - Fixed point, no float per pixel: coverages are 0 to
//   COVERED (256), distances 24.8 (256 = a pixel), directions 2.14. Reasons:
//   some chips have no floating point unit (ESP32-C3 / C6: every float
//   operation is a call), and on the ESP32 itself square roots, divisions
//   and int <-> float conversions are done in software. Blending divides by
//   256 with a shift instead of dividing by 255.
//
// - Square roots only at the edges: a pixel is classified by its squared
//   distance (exact integers, times 4 so that half pixels stay whole) as
//   outside, fully covered, or on a one pixel wide edge; only the edge
//   pixels need a distance. That one is exact: squareRoot() bit by bit (no
//   float, no division, 32 bits only). Considered and not taken until a measure asks for
//   it: Quake III's fast inverse square root (the 0x5f3759df trick: an
//   approximation of 1 / sqrt on a float, about 0.2 % off after one Newton
//   step; quick with a floating point unit, a software float without one),
//   and an integer Newton step started from the radius (edge pixels are
//   within a pixel of it).
#include "draw.h"

#include <math.h>
#include <string.h>

namespace draw {

namespace {

/**
 * The smaller of two integers.
 */
int lowest(int a, int b) {
    return a < b ? a : b;
}

/**
 * The larger of two integers.
 */
int highest(int a, int b) {
    return a > b ? a : b;
}

/**
 * The absolute value of an integer.
 */
int distance(int value) {
    return value < 0 ? -value : value;
}

/**
 * The code point at units[*index], moved past it: a surrogate pair is one
 * code point, a lone surrogate is itself.
 */
uint32_t nextCodePoint(const uint16_t *units, int count, int *index) {
    uint32_t first = units[*index];
    *index += 1;

    // a high surrogate followed by a low one
    bool isHigh = first >= 0xD800 && first <= 0xDBFF;
    bool hasLow = *index < count && units[*index] >= 0xDC00 && units[*index] <= 0xDFFF;
    if (isHigh && hasLow) {
        uint32_t second = units[*index];
        *index += 1;
        return 0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00);
    }

    return first;
}

// Coverage of a pixel, in fixed point: 0 (nothing) to COVERED (all of it).
// Distances are in 24.8 fixed point (256 = one pixel). No float per pixel:
// some chips have no floating point unit, and the ESP32 computes square
// roots and divisions in software.
const int COVERED = 256;
const int ONE_PIXEL = 256;
const int HALF_PIXEL = 128;

// Directions are unit vectors in 2.14 fixed point.
const int DIRECTION_ONE = 16384;
const int DIRECTION_TO_DISTANCE_SHIFT = 6;   // 2.14 x pixels -> 24.8

/**
 * 'value' kept within 0..COVERED.
 */
int clampCoverage(int value) {
    return value < 0 ? 0 : value > COVERED ? COVERED : value;
}

/**
 * The integer square root of a 32-bit value (rounded down), bit by bit: no
 * float, no division, no 64-bit arithmetic (a library call on the ESP32).
 */
uint32_t squareRoot(uint32_t value) {
    // nothing to do for 0
    if (value == 0) {
        return 0;
    }

    // the highest power of four not above the value, from its highest bit
    int highestBit = 31 - __builtin_clz(value);
    uint32_t bit = (uint32_t)1 << (highestBit & ~1);
    uint32_t root = 0;

    // each bit of the root, from the highest
    while (bit != 0) {
        if (value >= root + bit) {
            value -= root + bit;
            root = (root >> 1) + bit;
        } else {
            root >>= 1;
        }
        bit >>= 2;
    }

    return root;
}

/**
 * The square root, in 24.8 fixed point, of a squared distance with
 * 'fraction' bits of fraction (an even number, at most 16): the root of the
 * value shifted left so that the root has 8 bits of fraction; shifted less
 * (a bit of precision less per 2 bits) when that would not fit in 32 bits.
 */
int rootTo24_8(uint32_t squared, int fraction) {
    // as much of the shift as fits
    int shift = 16 - fraction;
    while (shift > 0 && squared > (0xFFFFFFFFu >> shift)) {
        shift -= 2;
    }

    // the root, then what the shift lacked
    uint32_t root = squareRoot(squared << shift);
    return (int)(root << ((16 - fraction - shift) / 2));
}

/**
 * Pixel 'background' with 'foreground' over it at 'coverage' (0 to
 * COVERED; both 16-bit pixels: 5 bits of red, 6 of green, 5 of blue).
 */
uint16_t blend(uint16_t background, uint16_t foreground, int coverage) {
    // each channel, moved toward the foreground's by the coverage
    int red = (background >> 11) & 0x1F;
    int green = (background >> 5) & 0x3F;
    int blue = background & 0x1F;
    red += ((((foreground >> 11) & 0x1F) - red) * coverage) >> 8;
    green += ((((foreground >> 5) & 0x3F) - green) * coverage) >> 8;
    blue += (((foreground & 0x1F) - blue) * coverage) >> 8;

    return (uint16_t)((red << 11) | (green << 5) | blue);
}

/**
 * Writes 'pixel' over the target's pixel at 'at' with 'coverage' (0 to
 * COVERED).
 */
void putCoverage(uint8_t *at, uint16_t pixel, int coverage) {
    // not covered: nothing
    if (coverage <= 0) {
        return;
    }

    // covered: the color; partly: blended with what is there
    uint16_t under = (uint16_t)((at[0] << 8) | at[1]);
    uint16_t mixed = coverage >= COVERED ? pixel : blend(under, pixel, coverage);
    at[0] = (uint8_t)(mixed >> 8);
    at[1] = (uint8_t)mixed;
}

/**
 * Draws one glyph, the left of its pen at 'penX' and its baseline at
 * 'baseline' (both in the target's own pixels), blended over the target.
 */
void drawGlyph(const Target *target, const Font *font, const Glyph *glyph, int penX, int baseline, uint16_t pixel) {
    // its box in the target
    int left = penX + glyph->x;
    int top = baseline - glyph->y - glyph->height;
    int full = (1 << font->bpp) - 1;

    // the coverage of each value of a glyph's pixel (no division per pixel;
    // 8 bits per pixel: computed, the table would be too large)
    int16_t levels[16];
    bool hasTable = font->bpp <= 4;
    if (hasTable) {
        for (int value = 0; value <= full; value++) {
            levels[value] = (int16_t)(value * COVERED / full);
        }
    }

    // its rows in the target only (a band holds a few)
    int firstRow = highest(0, -top);
    int lastRow = lowest(glyph->height, target->height - top);

    for (int row = firstRow; row < lastRow; row++) {
        uint8_t *line = target->bytes + (size_t)(top + row) * (size_t)target->stride * 2;

        for (int column = 0; column < glyph->width; column++) {
            // a pixel of the target, covered at all
            int x = left + column;
            if (x < 0 || x >= target->width) {
                continue;
            }

            int value = glyphPixel(font, glyph, (uint32_t)(row * glyph->width + column));
            int coverage = hasTable ? levels[value] : value + (value >> 7);
            putCoverage(line + (size_t)x * 2, pixel, coverage);
        }
    }
}

/**
 * The unit vector of an angle in tenths of a degree, 0 at the top,
 * clockwise, in the target's axes (y goes down), in 2.14 fixed point
 * (computed once per arc).
 */
void directionOf(int tenths, int *x, int *y) {
    float radians = (float)tenths * 3.14159265f / 1800.0f;
    *x = (int)lroundf(sinf(radians) * (float)DIRECTION_ONE);
    *y = (int)lroundf(-cosf(radians) * (float)DIRECTION_ONE);
}

// A rectangle around a part of a ring, from its center, in pixels.
struct SweepBox {
    int left;                    // smallest x (negative: left of the center)
    int top;                     // smallest y
    int right;                   // largest x
    int bottom;                  // largest y
};

/**
 * Widens 'box' to hold the point at 'distance' pixels from the center in
 * the direction (directionX, directionY) (2.14).
 */
void holdPoint(SweepBox *box, int directionX, int directionY, int distance) {
    int x = (directionX * distance) / DIRECTION_ONE;
    int y = (directionY * distance) / DIRECTION_ONE;
    box->left = lowest(box->left, x);
    box->top = lowest(box->top, y);
    box->right = highest(box->right, x);
    box->bottom = highest(box->bottom, y);
}

/**
 * The rectangle around the part of a ring from angle 'start' to 'start' +
 * 'sweep' (tenths of a degree, 0 at the top, clockwise; 'sweep' 1 to 3599),
 * between radius 'inner' and 'outer', from the center, widened by a margin
 * for the smoothed edges. An arc piece of a few degrees then scans a few
 * hundred pixels instead of its whole ring (2026-12-07, a gauge of the Tab5:
 * 40 pieces of 6 degrees took 11 ms each, as many as whole rings).
 *
 * The ends of the part (on both radii) are in it, and the outer point of
 * each quarter turn (top, right, bottom, left) the part passes.
 */
SweepBox sweepBox(int start, int sweep, int inner, int outer, int startX, int startY, int endX, int endY) {
    // the ends, on both radii (the center for a disc)
    SweepBox box = { 0, 0, 0, 0 };
    int innerReach = highest(inner, 0);
    box.left = box.right = (startX * innerReach) / DIRECTION_ONE;
    box.top = box.bottom = (startY * innerReach) / DIRECTION_ONE;
    holdPoint(&box, startX, startY, outer);
    holdPoint(&box, endX, endY, innerReach);
    holdPoint(&box, endX, endY, outer);

    // each quarter turn passed: its outer point
    const int QUARTERS[4][3] = {
        { 0, 0, -DIRECTION_ONE },          // top
        { 900, DIRECTION_ONE, 0 },         // right
        { 1800, 0, DIRECTION_ONE },        // bottom
        { 2700, -DIRECTION_ONE, 0 },       // left
    };
    for (const int *quarter : QUARTERS) {
        int after = ((quarter[0] - start) % 3600 + 3600) % 3600;
        if (after <= sweep) {
            holdPoint(&box, quarter[1], quarter[2], outer);
        }
    }

    // the smoothed edges, and the rounding of the points
    const int MARGIN = 2;
    box.left -= MARGIN;
    box.top -= MARGIN;
    box.right += MARGIN;
    box.bottom += MARGIN;
    return box;
}

// A rectangle with rounded corners, in the target's own axes, in 24.8 fixed
// point: the pixel at column c covers c to c + 1.
struct RoundBox {
    int centerX;                 // its center
    int centerY;
    int halfWidth;               // half its size
    int halfHeight;
    int radius;                  // of its corners
};

/**
 * How much of pixel (column, row) a rounded box covers, 0 to COVERED: from
 * the signed distance of the pixel's center to its edge (one pixel of
 * smoothing).
 */
int boxCoverage(const RoundBox *box, int column, int row) {
    // from the center, folded into one corner, past the straight part
    int qx = distance(column * ONE_PIXEL + HALF_PIXEL - box->centerX) - (box->halfWidth - box->radius);
    int qy = distance(row * ONE_PIXEL + HALF_PIXEL - box->centerY) - (box->halfHeight - box->radius);

    // outside the straight part: the distance to the corner's circle (from
    // 24.4 values: the sum of their squares has 8 bits of fraction and fits
    // 32 bits for corners up to 2047 pixels); inside: to the nearer side
    uint32_t outsideX = (uint32_t)highest(qx, 0) >> 4;
    uint32_t outsideY = (uint32_t)highest(qy, 0) >> 4;
    int outside = rootTo24_8(outsideX * outsideX + outsideY * outsideY, 8);
    int signedDistance = outside + lowest(highest(qx, qy), 0) - box->radius;
    return clampCoverage(HALF_PIXEL - signedDistance);
}

/**
 * Writes 'count' pixels 'pixel' (high byte first) from 'at': the first one,
 * then what is written copied after itself, doubling (memcpy moves whole
 * words; byte by byte, the fills were a good part of the drawing time).
 */
void fillPixels(uint8_t *at, size_t count, uint16_t pixel) {
    // nothing to write
    if (count == 0) {
        return;
    }

    // the first pixel
    at[0] = (uint8_t)(pixel >> 8);
    at[1] = (uint8_t)pixel;

    // the rest: copies of what is written, twice as much each time
    size_t bytes = count * 2;
    for (size_t written = 2; written < bytes; written *= 2) {
        size_t more = written < bytes - written ? written : bytes - written;
        memcpy(at + written, at, more);
    }
}

/**
 * Fills columns 'from' to 'to' (excluded) of a row of the target with
 * 'pixel', cut to the target.
 */
void fillRow(const Target *target, int row, int from, int to, uint16_t pixel) {
    int first = highest(from, 0);
    int last = lowest(to, target->width);
    if (last <= first) {
        return;
    }

    uint8_t *at = target->bytes + ((size_t)row * (size_t)target->stride + (size_t)first) * 2;
    fillPixels(at, (size_t)(last - first), pixel);
}

} // namespace

void fillRect(const Target *target, int x, int y, int width, int height, uint16_t pixel) {
    // the part of the rectangle in the target, in the target's own pixels
    int left = highest(0, x - target->originX);
    int top = highest(0, y - target->originY);
    int right = lowest(target->width, x + width - target->originX);
    int bottom = lowest(target->height, y + height - target->originY);
    if (right <= left || bottom <= top) {
        return;
    }

    // its first row
    size_t stride = (size_t)target->stride * 2;
    size_t rowBytes = (size_t)(right - left) * 2;
    uint8_t *first = target->bytes + (size_t)top * stride + (size_t)left * 2;
    fillPixels(first, (size_t)(right - left), pixel);

    // its other rows: copies of the first
    for (int row = top + 1; row < bottom; row++) {
        memcpy(first + (size_t)(row - top) * stride, first, rowBytes);
    }
}

void polyline(const Target *target, int offsetX, int offsetY, const int16_t *points, int count, uint16_t pixel) {
    // one point: its pixel
    if (count == 1) {
        int x = offsetX + points[0];
        int y = offsetY + points[1];
        line(target, x, y, x, y, pixel);
        return;
    }

    // a line from each point to the next (line() skips at once those out
    // of the target: most of them, for a band)
    for (int index = 1; index < count; index++) {
        const int16_t *from = points + 2 * (index - 1);
        const int16_t *to = points + 2 * index;
        line(target, offsetX + from[0], offsetY + from[1], offsetX + to[0], offsetY + to[1], pixel);
    }
}

void line(const Target *target, int x0, int y0, int x1, int y1, uint16_t pixel) {
    // in the target's own pixels
    int x = x0 - target->originX;
    int y = y0 - target->originY;
    int endX = x1 - target->originX;
    int endY = y1 - target->originY;

    // entirely on one side of the target: nothing (most lines, for a band)
    bool isBeside = highest(x, endX) < 0 || lowest(x, endX) >= target->width;
    bool isAboveOrBelow = highest(y, endY) < 0 || lowest(y, endY) >= target->height;
    if (isBeside || isAboveOrBelow) {
        return;
    }

    // how far it goes each way, and in which direction
    int spanX = distance(endX - x);
    int spanY = distance(endY - y);
    int stepX = x < endX ? 1 : -1;
    int stepY = y < endY ? 1 : -1;
    int width = target->width;
    int height = target->height;
    int stride = target->stride;
    uint8_t *bytes = target->bytes;
    uint8_t high = (uint8_t)(pixel >> 8);
    uint8_t low = (uint8_t)pixel;

    // Bresenham: 'error' tells which of x and y moves next
    int error = spanX - spanY;

    for (;;) {
        // this pixel, when in the target
        bool isInside = x >= 0 && x < width && y >= 0 && y < height;
        if (isInside) {
            size_t offset = ((size_t)y * (size_t)stride + (size_t)x) * 2;
            bytes[offset] = high;
            bytes[offset + 1] = low;
        }

        // the end
        if (x == endX && y == endY) {
            break;
        }

        // the next pixel
        int doubled = 2 * error;
        if (doubled > -spanY) {
            error -= spanY;
            x += stepX;
        }

        if (doubled < spanX) {
            error += spanX;
            y += stepY;
        }
    }
}

void text(const Target *target, const Font *font, int x, int y, const uint16_t *units, int count, uint16_t pixel, int flags) {
    // the baseline in the target's own pixels
    int baseline = y + font->ascent - target->originY;

    // no glyph can reach the target's rows: nothing to do (most texts, for
    // a band)
    bool isAbove = baseline - font->minY < 0;
    bool isBelow = baseline - font->maxY >= target->height;
    if (isAbove || isBelow) {
        return;
    }

    // the pen moves in 1/16 px, from the left of the line
    bool tabularDigits = (flags & TEXT_TABULAR_DIGITS) != 0;
    int pen = (x - target->originX) * 16;

    for (int index = 0; index < count;) {
        // the glyph of the next code point; skipped when the font lacks it
        uint32_t codePoint = nextCodePoint(units, count, &index);
        Glyph glyph;
        if (!glyphOf(font, glyphIdOf(font, codePoint), &glyph)) {
            continue;
        }

        // a tabular digit: centered in the widest digit's width
        int advance = glyph.advance;
        int shift = 0;
        bool isDigit = codePoint >= '0' && codePoint <= '9';
        if (tabularDigits && isDigit && font->digitAdvance > 0) {
            shift = (font->digitAdvance - advance) / 2;
            advance = font->digitAdvance;
        }

        // drawn at the pen, which moves on
        drawGlyph(target, font, &glyph, (pen + shift) >> 4, baseline, pixel);
        pen += advance;
    }
}

void arc(const Target *target, int cx, int cy, int radius, int thickness, int start, int end, uint16_t pixel) {
    // an arc at all: some sweep, some radius and thickness
    int sweep = end - start;
    if (sweep <= 0 || radius < 0 || thickness < 1) {
        return;
    }

    // the ring: outer and inner radius (a disc when thick enough)
    int inner = radius - thickness;
    bool isDisc = inner < 0;

    // the whole ring out of the target's rows: nothing (most arcs, for a
    // band), before any sine or cosine
    int centerX = cx - target->originX;
    int centerY = cy - target->originY;
    bool isAbove = centerY + radius < 0;
    bool isBelow = centerY - radius > target->height - 1;
    if (isAbove || isBelow) {
        return;
    }

    // its straight ends: the directions of the start and of the end
    bool isWhole = sweep >= 3600;
    bool isWide = sweep > 1800;
    int startX = 0;
    int startY = 0;
    int endX = 0;
    int endY = 0;
    directionOf(start, &startX, &startY);
    directionOf(end, &endX, &endY);

    // the rectangle the part of the ring lies in (the whole ring: its square)
    SweepBox box = { -radius - 1, -radius - 1, radius + 1, radius + 1 };
    if (!isWhole) {
        box = sweepBox(start, sweep, inner, radius, startX, startY, endX, endY);
    }

    // its rows in the target only (a band holds a few)
    int firstRow = highest(0, centerY + highest(box.top, -radius));
    int lastRow = lowest(target->height - 1, centerY + lowest(box.bottom, radius));
    if (firstRow > lastRow) {
        return;
    }

    // its columns in the rectangle only
    int boxFirstColumn = highest(0, centerX + box.left);
    int boxLastColumn = lowest(target->width - 1, centerX + box.right);

    // squared distances (times 4: half pixels stay whole) that need no
    // square root: from "outside" nothing is covered; between "fullFrom"
    // and "fullTo" the ring covers the pixel entirely (only the one pixel
    // wide edges are smoothed)
    // (32 bits: radii up to about 20,000 pixels)
    int32_t outside = (2 * radius + 1) * (2 * radius + 1);
    int32_t fullTo = radius > 0 ? (2 * radius - 1) * (2 * radius - 1) : 0;
    int32_t fullFrom = isDisc ? 0 : (2 * inner + 1) * (2 * inner + 1);
    int hole = inner - 1;

    for (int row = firstRow; row <= lastRow; row++) {
        // the pixels of the row the outer circle crosses
        int dy = row - centerY;
        int reach = (int)squareRoot((uint32_t)highest(radius * radius - dy * dy, 0));
        int firstColumn = highest(boxFirstColumn, centerX - reach - 1);
        int lastColumn = lowest(boxLastColumn, centerX + reach + 1);
        uint8_t *line = target->bytes + (size_t)row * (size_t)target->stride * 2;

        // the pixels of the row in the hole, which nothing covers: skipped
        // (a ring is mostly hole)
        int holeReach = -1;
        bool crossesHole = !isDisc && hole > distance(dy);
        if (crossesHole) {
            holeReach = (int)squareRoot((uint32_t)(hole * hole - dy * dy));
        }

        for (int column = firstColumn; column <= lastColumn; column++) {
            // in the hole: on to its other side
            int dx = column - centerX;
            if (dx >= -holeReach && dx <= holeReach) {
                column = centerX + holeReach;
                continue;
            }

            // how much of the pixel the ring covers: entirely within its
            // edges, else from the distance to its outer and inner edges
            int32_t squared = dx * dx + dy * dy;
            int32_t squaredTimesFour = squared * 4;
            if (squaredTimesFour >= outside) {
                continue;
            }

            int covered = COVERED;
            bool isFull = squaredTimesFour <= fullTo && squaredTimesFour >= fullFrom;
            if (!isFull) {
                int fromCenter = rootTo24_8((uint32_t)squared, 0);
                covered = clampCoverage(radius * ONE_PIXEL + HALF_PIXEL - fromCenter);
                if (!isDisc) {
                    covered = lowest(covered, clampCoverage(fromCenter - inner * ONE_PIXEL + HALF_PIXEL));
                }
            }

            // and the sweep: the signed distances to the start and end lines
            // (beyond the start, before the end); a sweep over a half turn
            // is the outside of the other part
            if (!isWhole && covered > 0) {
                int afterStart = clampCoverage(((startX * dy - startY * dx) >> DIRECTION_TO_DISTANCE_SHIFT) + HALF_PIXEL);
                int beforeEnd = clampCoverage(((dx * endY - dy * endX) >> DIRECTION_TO_DISTANCE_SHIFT) + HALF_PIXEL);
                int swept = isWide ? highest(afterStart, beforeEnd) : lowest(afterStart, beforeEnd);
                covered = (covered * swept) >> 8;
            }

            // blended over the pixel there
            putCoverage(line + (size_t)column * 2, pixel, covered);
        }
    }
}

/**
 * Draws columns "from" to "to" (excluded) of a row of a rounded rectangle,
 * pixel by pixel: the outer box's coverage, less the inner box's (the hole
 * of an outline; nullptr: filled) in its columns "holeFrom" to "holeTo".
 * Used where an edge is smoothed: in the corners.
 */
void roundEdges(const Target *target, int row, int from, int to, const RoundBox *outer, const RoundBox *inner, int holeFrom, int holeTo, uint16_t pixel) {
    int first = highest(from, 0);
    int last = lowest(to, target->width);
    uint8_t *line = target->bytes + (size_t)row * (size_t)target->stride * 2;

    for (int column = first; column < last; column++) {
        // the outer box, less the hole
        int covered = boxCoverage(outer, column, row);
        bool isHoleColumn = inner != nullptr && column >= holeFrom && column < holeTo;
        if (isHoleColumn && covered > 0) {
            covered = (covered * (COVERED - boxCoverage(inner, column, row))) >> 8;
        }

        putCoverage(line + (size_t)column * 2, pixel, covered);
    }
}

void roundRect(const Target *target, int x, int y, int width, int height, int radius, int thickness, uint16_t pixel) {
    // a rectangle at all; the radius at most half its smaller side
    if (width < 1 || height < 1) {
        return;
    }

    int smaller = lowest(width, height);
    int corner = lowest(highest(radius, 0), smaller / 2);

    // filled when no thickness, or one that reaches the middle
    bool isFilled = thickness <= 0 || thickness * 2 >= smaller;
    int innerCorner = highest(corner - thickness, 0);

    // in the target's own pixels: the outer box, and the hole of an outline
    // (24.8)
    int left = x - target->originX;
    int top = y - target->originY;
    int right = left + width;
    RoundBox outer = { left * ONE_PIXEL + width * HALF_PIXEL, top * ONE_PIXEL + height * HALF_PIXEL,
                       width * HALF_PIXEL, height * HALF_PIXEL, corner * ONE_PIXEL };
    RoundBox inner = { outer.centerX, outer.centerY, outer.halfWidth - thickness * ONE_PIXEL,
                       outer.halfHeight - thickness * ONE_PIXEL, innerCorner * ONE_PIXEL };
    const RoundBox *hole = isFilled ? nullptr : &inner;

    // its rows in the target only
    int firstRow = highest(0, top);
    int lastRow = lowest(target->height, top + height);

    for (int row = firstRow; row < lastRow; row++) {
        // where the row is: in the rows of the outer corners, in the hole
        // of an outline, in the rows of its corners
        bool isOuterCornerRow = row < top + corner || row >= top + height - corner;
        bool isHoleRow = !isFilled && row >= top + thickness && row < top + height - thickness;
        bool isInnerCornerRow = isHoleRow && (row < top + thickness + innerCorner || row >= top + height - thickness - innerCorner);

        // a row with no hole: smoothed in its corners, straight between
        if (!isHoleRow) {
            if (isOuterCornerRow) {
                roundEdges(target, row, left, left + corner, &outer, nullptr, 0, 0, pixel);
                fillRow(target, row, left + corner, right - corner, pixel);
                roundEdges(target, row, right - corner, right, &outer, nullptr, 0, 0, pixel);
            } else {
                fillRow(target, row, left, right, pixel);
            }
            continue;
        }

        // a row of the hole: its two sides only, smoothed where a corner
        // (outer or of the hole) crosses the row
        bool hasCorner = isOuterCornerRow || isInnerCornerRow;
        if (hasCorner) {
            int side = thickness + (isInnerCornerRow ? innerCorner : 0);
            roundEdges(target, row, left, left + side, &outer, hole, left + thickness, right - thickness, pixel);
            roundEdges(target, row, right - side, right, &outer, hole, left + thickness, right - thickness, pixel);
        } else {
            fillRow(target, row, left, left + thickness, pixel);
            fillRow(target, row, right - thickness, right, pixel);
        }
    }
}

namespace {

/**
 * Draws the runs of one row of an image ('at' to 'end', image.h) into the
 * row 'line' of the target ('targetWidth' pixels), the first pixel of the
 * image at column 'left' of the target (negative: cut on the left). Each
 * run is cut to the target: only the pixels inside are read.
 */
void drawImageRow(uint8_t *line, int targetWidth, int left, int imageWidth, const uint8_t *at, const uint8_t *end) {
    int column = 0;   // where the run starts, in the image

    while (column < imageWidth && at < end) {
        // the run: its kind, its length, the bytes it carries
        int kind = at[0] >> 6;
        int count = (at[0] & 0x3F) + 1;
        at++;

        size_t carried = 0;
        if (kind == IMAGE_RUN_OPAQUE) {
            carried = (size_t)count * 2;
        } else if (kind == IMAGE_RUN_BLENDED) {
            carried = (size_t)count * 3;
        } else if (kind == IMAGE_RUN_REPEAT) {
            carried = 2;
        }

        // damaged: the row stops there
        if (carried > (size_t)(end - at)) {
            return;
        }

        // its pixels inside the target, in the image's columns
        int from = highest(column, -left);
        int to = lowest(column + count, targetWidth - left);

        if (to > from) {
            uint8_t *out = line + (size_t)(left + from) * 2;

            switch (kind) {
                case IMAGE_RUN_OPAQUE: {
                    // copied as they are
                    memcpy(out, at + (size_t)(from - column) * 2, (size_t)(to - from) * 2);
                    break;
                }
                case IMAGE_RUN_REPEAT: {
                    // one pixel, again and again
                    for (int index = from; index < to; index++) {
                        out[0] = at[0];
                        out[1] = at[1];
                        out += 2;
                    }
                    break;
                }
                case IMAGE_RUN_BLENDED: {
                    // each one over what is there, by its alpha (0..255 to 0..COVERED)
                    const uint8_t *pixel = at + (size_t)(from - column) * 3;
                    for (int index = from; index < to; index++) {
                        int alpha = pixel[2];
                        putCoverage(out, (uint16_t)((pixel[0] << 8) | pixel[1]), alpha + (alpha >> 7));
                        pixel += 3;
                        out += 2;
                    }
                    break;
                }
                default: {
                    // transparent: nothing
                    break;
                }
            }
        }

        at += carried;
        column += count;
    }
}

} // namespace

void drawImage(const Target *target, const Image *image, int x, int y) {
    // where it is in the target, and its rows inside it (a band holds a few)
    int left = x - target->originX;
    int top = y - target->originY;
    int firstRow = highest(0, -top);
    int lastRow = lowest(image->height, target->height - top);

    // nothing of it in the columns of the target
    if (left >= target->width || left + image->width <= 0) {
        return;
    }

    for (int row = firstRow; row < lastRow; row++) {
        // its runs; a row out of the file is not drawn
        const uint8_t *start = nullptr;
        const uint8_t *end = nullptr;
        if (!imageRow(image, row, &start, &end)) {
            continue;
        }

        uint8_t *line = target->bytes + (size_t)(top + row) * (size_t)target->stride * 2;
        drawImageRow(line, target->width, left, image->width, start, end);
    }
}

int textWidth(const Font *font, const uint16_t *units, int count, int flags) {
    // the advances of its code points, in 1/16 px
    bool tabularDigits = (flags & TEXT_TABULAR_DIGITS) != 0;
    int width = 0;

    for (int index = 0; index < count;) {
        uint32_t codePoint = nextCodePoint(units, count, &index);
        width += advanceOf(font, codePoint, tabularDigits);
    }

    // in whole pixels, rounded up
    return (width + 15) >> 4;
}

// ### Strokes ##################################################################
// A stroke is a smoothed line of some width through points given in
// fractions of a pixel (a curve of a chart, an ECG: 2026-12-11, the patient
// monitor demo of the M5Stack Tab5). Each piece between two points is a
// capsule (a segment with round ends): a pixel's coverage comes from the
// distance of its center to the piece, full within the half width, nothing
// half a pixel past it, smoothed in between (as the edges of an arc). Round
// ends make the joints of the pieces without any join to compute.
//
// The pieces overlap at every joint, and a curve with a point per column is
// covered by several pieces at each of its pixels: blending each piece in
// turn would blend the edges several times (harder, darker edges: the
// smoothing lost). So the pieces write the highest coverage of each pixel
// into the target's coverage (a byte per pixel), and the stroke blends each
// pixel once at its end, setting the coverage back to 0.
//
// Fixed point as the rest of the file, 32 bits only: positions 24.8; the
// products of a position (from the start of a piece) with its direction
// (2.14) use positions in 24.6, which fit because a pixel is never far from
// the piece it is measured to: a piece longer than MOST_PIECE is cut in
// parts (in line: the highest coverage makes them one), and a stroke is at
// most MOST_WIDTH wide. A square root only for the pixels on the edge of a
// round end; one division per piece for its direction.

namespace {

// Coverage of a pixel kept in a byte: 255 stands for COVERED.
const int STORED_COVERED = 255;

// The longest piece (24.8): a longer one is cut in parts.
const int MOST_PIECE = 1024 * ONE_PIXEL;

// The widest stroke, in 1/16 pixel (256 pixels).
const int MOST_WIDTH = 256 * 16;

// A piece shorter than this across its main direction (24.8: 4 pixels) is
// scanned in its whole rectangle; a longer steep one only near its line.
const int STEEP_FROM = 4 * ONE_PIXEL;

// A piece shorter than this (24.8: 1/16 pixel) is a point: its direction
// would be too coarse.
const int SHORTEST_PIECE = ONE_PIXEL / 16;

// The furthest a point of a stroke goes from the target (24.8).
const int STROKE_LIMIT = STROKE_REACH * ONE_PIXEL;

// One piece of a stroke, from a to b, in the target's own pixels (24.8: the
// pixel at column c covers c * 256 to c * 256 + 256).
struct Piece {
    int ax;                      // its start
    int ay;
    int bx;                      // its end
    int by;
    int length;                  // from a to b (24.8); 0: a point
    int ux;                      // the unit vector from a to b (2.14); 0, 0 for a point
    int uy;
};

// The pixels of the target a stroke wrote coverage into (all included;
// empty while left > right).
struct Touched {
    int left;
    int top;
    int right;
    int bottom;
};

/**
 * 'value' kept between -limit and limit.
 */
int within(int value, int limit) {
    return value < -limit ? -limit : value > limit ? limit : value;
}

/**
 * The first pixel whose center is at or after 'position' (24.8).
 */
int firstPixelFrom(int position) {
    return (position - HALF_PIXEL + ONE_PIXEL - 1) >> 8;
}

/**
 * The last pixel whose center is at or before 'position' (24.8).
 */
int lastPixelTo(int position) {
    return (position - HALF_PIXEL) >> 8;
}

/**
 * The piece from (ax, ay) to (bx, by) (24.8, the target's pixels, at most
 * MOST_PIECE apart): its length and direction.
 */
Piece pieceOf(int ax, int ay, int bx, int by) {
    Piece piece = { ax, ay, bx, by, 0, 0, 0 };

    // its length, from 24.4 (squares with 8 bits of fraction, which fit);
    // too short for a direction: a point
    int x = distance(bx - ax) >> 4;
    int y = distance(by - ay) >> 4;
    int length = rootTo24_8((uint32_t)(x * x) + (uint32_t)(y * y), 8);
    if (length < SHORTEST_PIECE) {
        return piece;
    }

    // its direction, 2.14, from 24.6 (MOST_PIECE in 24.6 times 16384 fits)
    int length6 = length >> 2;
    piece.length = length;
    piece.ux = ((bx - ax) >> 2) * DIRECTION_ONE / length6;
    piece.uy = ((by - ay) >> 2) * DIRECTION_ONE / length6;
    return piece;
}

/**
 * The coverage (0 to COVERED) of a pixel whose center is at (px, py) (24.6)
 * from a point, for a stroke of half width 'half' (24.8).
 */
int pointCoverage(int px, int py, int half) {
    // beyond its reach on one axis: nothing (and no square too large)
    int reach6 = (half + HALF_PIXEL) >> 2;
    if (distance(px) >= reach6 || distance(py) >= reach6) {
        return 0;
    }

    // squared (12 bits of fraction): outside, fully covered, or on the edge
    uint32_t squared = (uint32_t)(px * px) + (uint32_t)(py * py);
    if (squared >= (uint32_t)(reach6 * reach6)) {
        return 0;
    }

    int full6 = (half - HALF_PIXEL) >> 2;
    if (full6 > 0 && squared <= (uint32_t)(full6 * full6)) {
        return COVERED;
    }

    // the edge: from the distance
    return clampCoverage(half + HALF_PIXEL - rootTo24_8(squared, 12));
}

/**
 * The coverage (0 to COVERED) of the pixel whose center is at (centerX,
 * centerY) (24.8) by a piece of half width 'half' (24.8): from its distance
 * to the segment, or to the nearer end beyond them.
 */
int pieceCoverage(const Piece *piece, int centerX, int centerY, int half) {
    // from its start (24.6), and how far along it (24.6 x 2.14 >> 12: 24.8)
    int px = (centerX - piece->ax) >> 2;
    int py = (centerY - piece->ay) >> 2;
    int along = (px * piece->ux + py * piece->uy) >> 12;

    // before its start (or a point): around the start
    if (along <= 0 || piece->length == 0) {
        return pointCoverage(px, py, half);
    }

    // past its end: around the end
    if (along >= piece->length) {
        return pointCoverage((centerX - piece->bx) >> 2, (centerY - piece->by) >> 2, half);
    }

    // beside it: from the distance across
    int across = distance((px * piece->uy - py * piece->ux) >> 12);
    return clampCoverage(half + HALF_PIXEL - across);
}

/**
 * Writes the coverage of the piece from (ax, ay) to (bx, by) (24.8, the
 * target's pixels, at most MOST_PIECE apart) into the target's coverage,
 * keeping the highest of each pixel, and widens 'touched' to the pixels it
 * scanned.
 */
void coverPiece(const Target *target, int ax, int ay, int bx, int by, int half, Touched *touched) {
    // its rectangle, widened by its reach, in the target's pixels
    int reach = half + HALF_PIXEL;
    int top = highest(firstPixelFrom(lowest(ay, by) - reach), 0);
    int bottom = lowest(lastPixelTo(highest(ay, by) + reach), target->height - 1);
    int left = highest(firstPixelFrom(lowest(ax, bx) - reach), 0);
    int right = lowest(lastPixelTo(highest(ax, bx) + reach), target->width - 1);
    if (top > bottom || left > right) {
        return;
    }

    // the piece; a steep one: each row scanned near its line only
    Piece piece = pieceOf(ax, ay, bx, by);
    int dx = bx - ax;
    int dy = by - ay;
    bool isSteep = distance(dy) >= STEEP_FROM && distance(dy) > distance(dx);

    // across a row, the line is reach * length / |dy| from its middle, a
    // pixel more for the rounding (24.4 products: they fit, then 24.8)
    int dx4 = dx >> 4;
    int dy4 = dy >> 4;
    int rowReach = 0;
    if (isSteep) {
        rowReach = ((reach >> 4) * (piece.length >> 4)) / distance(dy4) * 16 + ONE_PIXEL;
    }

    for (int row = top; row <= bottom; row++) {
        int centerY = row * ONE_PIXEL + HALF_PIXEL;

        // its columns: the rectangle's, or those near the line of a steep piece
        int first = left;
        int last = right;
        if (isSteep) {
            int lineX = ax + (((centerY - ay) >> 4) * dx4) / dy4 * 16;
            first = highest(left, firstPixelFrom(lineX - rowReach));
            last = lowest(right, lastPixelTo(lineX + rowReach));
        }

        // each pixel: the highest coverage kept
        uint8_t *coverage = target->coverage + (size_t)row * (size_t)target->stride;

        for (int column = first; column <= last; column++) {
            int covered = pieceCoverage(&piece, column * ONE_PIXEL + HALF_PIXEL, centerY, half);
            int stored = covered >= STORED_COVERED ? STORED_COVERED : covered;
            if (stored > coverage[column]) {
                coverage[column] = (uint8_t)stored;
            }
        }
    }

    // the pixels scanned
    touched->left = lowest(touched->left, left);
    touched->top = lowest(touched->top, top);
    touched->right = highest(touched->right, right);
    touched->bottom = highest(touched->bottom, bottom);
}

/**
 * Writes the coverage of the line from (ax, ay) to (bx, by) (24.8, the
 * target's pixels): one piece, or parts of at most MOST_PIECE in line.
 */
void coverLine(const Target *target, int ax, int ay, int bx, int by, int half, Touched *touched) {
    // how many parts: one per MOST_PIECE along its longer axis
    int dx = bx - ax;
    int dy = by - ay;
    int parts = 1 + highest(distance(dx), distance(dy)) / MOST_PIECE;

    // each part, from where the one before ends
    int fromX = ax;
    int fromY = ay;

    for (int part = 1; part <= parts; part++) {
        int toX = ax + dx * part / parts;
        int toY = ay + dy * part / parts;
        coverPiece(target, fromX, fromY, toX, toY, half, touched);
        fromX = toX;
        fromY = toY;
    }
}

/**
 * Blends 'pixel' over each pixel of 'touched' by its coverage, and sets the
 * coverage back to 0.
 */
void blendCoverage(const Target *target, const Touched *touched, uint16_t pixel) {
    for (int row = touched->top; row <= touched->bottom; row++) {
        uint8_t *line = target->bytes + (size_t)row * (size_t)target->stride * 2;
        uint8_t *coverage = target->coverage + (size_t)row * (size_t)target->stride;

        for (int column = touched->left; column <= touched->right; column++) {
            // not covered: nothing
            int stored = coverage[column];
            if (stored == 0) {
                continue;
            }

            // blended, and cleared for the next stroke
            int covered = stored == STORED_COVERED ? COVERED : stored;
            putCoverage(line + (size_t)column * 2, pixel, covered);
            coverage[column] = 0;
        }
    }
}

} // namespace

void stroke(const Target *target, int offsetX, int offsetY, const int16_t *points, int count, int width, int subpixel,
            uint16_t pixel) {
    // a stroke at all, and somewhere to keep its coverage
    bool isDrawn = target->coverage != nullptr && count >= 1 && width >= 1 && subpixel >= 0 && subpixel <= MAX_SUBPIXEL;
    if (!isDrawn) {
        return;
    }

    // its half width (1/16 pixel -> 24.8), MOST_WIDTH at most; a point in the
    // target's own pixels (24.8): its value * scale + move, kept near the target
    int half = lowest(width, MOST_WIDTH) * 8;
    int scale = ONE_PIXEL >> subpixel;
    int moveX = (offsetX - target->originX) * ONE_PIXEL;
    int moveY = (offsetY - target->originY) * ONE_PIXEL;
    Touched touched = { target->width, target->height, -1, -1 };

    // the first point; alone: a disc
    int ax = within(points[0] * scale + moveX, STROKE_LIMIT);
    int ay = within(points[1] * scale + moveY, STROKE_LIMIT);
    if (count == 1) {
        coverPiece(target, ax, ay, ax, ay, half, &touched);
    }

    // each line, from a point to the next
    for (int index = 1; index < count; index++) {
        int bx = within(points[2 * index] * scale + moveX, STROKE_LIMIT);
        int by = within(points[2 * index + 1] * scale + moveY, STROKE_LIMIT);
        coverLine(target, ax, ay, bx, by, half, &touched);
        ax = bx;
        ay = by;
    }

    // each pixel covered blended once
    blendCoverage(target, &touched, pixel);
}

namespace {

/**
 * The part of 'whole' inside the rectangle (x, y, width, height) of the
 * drawing, into 'out' (the same rows in memory, its first pixel moved);
 * false when they do not meet: nothing to draw.
 */
bool clipTarget(const Target *whole, int x, int y, int width, int height, Target *out) {
    // the rectangle and the target, in the drawing
    int left = highest(x, whole->originX);
    int top = highest(y, whole->originY);
    int right = lowest(x + width, whole->originX + whole->width);
    int bottom = lowest(y + height, whole->originY + whole->height);
    if (right <= left || bottom <= top) {
        return false;
    }

    // its first pixel in the target's memory, and its coverage; the rows
    // keep their length
    size_t pixelIndex = (size_t)(top - whole->originY) * (size_t)whole->stride + (size_t)(left - whole->originX);
    uint8_t *coverage = whole->coverage != nullptr ? whole->coverage + pixelIndex : nullptr;
    *out = { whole->bytes + pixelIndex * 2, whole->stride, right - left, bottom - top, left, top, coverage };
    return true;
}

/**
 * The items 'command' takes: its 6, and those that follow it (the
 * characters of a text, the angles of an arc, the points of a polyline...).
 */
int itemsOfCommand(const Command *command) {
    switch (command->kind) {
        case KIND_TEXT: {
            return COMMAND_ITEMS + highest(command->y1, 0);
        }
        case KIND_ARC: {
            return COMMAND_ITEMS + ARC_EXTRA_ITEMS;
        }
        case KIND_ROUND_RECT: {
            return COMMAND_ITEMS + ROUND_RECT_EXTRA_ITEMS;
        }
        case KIND_POLYLINE: {
            return COMMAND_ITEMS + 2 * highest(command->x1, 0);
        }
        case KIND_STROKE: {
            return COMMAND_ITEMS + STROKE_EXTRA_ITEMS + 2 * highest(command->x1, 0);
        }
        default: {
            return COMMAND_ITEMS;
        }
    }
}

} // namespace

bool hasStroke(const int16_t *items, int count) {
    // each command, until the end of the items
    for (int at = 0; at + COMMAND_ITEMS <= count;) {
        const Command *command = (const Command *)(items + at);
        if (command->kind == KIND_STROKE) {
            return true;
        }

        at += itemsOfCommand(command);
    }

    return false;
}

void render(const int16_t *items, int count, const Font *fonts, int fontCount, const Image *images, int imageCount,
            const Target *whole) {
    // where the commands draw: the whole target, or the part a clip command
    // left (nullptr: a clip outside it, nothing drawn until the next one)
    Target clipped;
    const Target *target = whole;

    for (int at = 0; at + COMMAND_ITEMS <= count;) {
        // the next command, and the items it takes
        const Command *command = (const Command *)(items + at);
        int taken = itemsOfCommand(command);

        // cut by the end of the items: the list stops there
        if (taken > count - at) {
            break;
        }

        // a clip: the target for the commands after it
        if (command->kind == KIND_CLIP) {
            if (command->x1 < 0) {
                target = whole;
            } else {
                bool isInside = clipTarget(whole, command->x0, command->y0, command->x1, command->y1, &clipped);
                target = isInside ? &clipped : nullptr;
            }

            at += taken;
            continue;
        }

        // clipped away: nothing until the next clip
        if (target == nullptr) {
            at += taken;
            continue;
        }

        switch (command->kind) {
            case KIND_FILL_RECT: {
                fillRect(target, command->x0, command->y0, command->x1, command->y1, command->pixel);
                break;
            }
            case KIND_LINE: {
                line(target, command->x0, command->y0, command->x1, command->y1, command->pixel);
                break;
            }
            case KIND_TEXT: {
                // its font, given; its characters follow it
                int fontIndex = command->x1 & 0x0F;
                int flags = (command->x1 >> 4) & 0x0FFF;
                const uint16_t *units = (const uint16_t *)(items + at + COMMAND_ITEMS);
                if (fontIndex < fontCount) {
                    text(target, &fonts[fontIndex], command->x0, command->y0, units, taken - COMMAND_ITEMS, command->pixel, flags);
                }
                break;
            }
            case KIND_ARC: {
                // its angles follow it
                const int16_t *angles = items + at + COMMAND_ITEMS;
                arc(target, command->x0, command->y0, command->x1, command->y1, angles[0], angles[1], command->pixel);
                break;
            }
            case KIND_ROUND_RECT: {
                // its radius and thickness follow it
                const int16_t *corner = items + at + COMMAND_ITEMS;
                roundRect(target, command->x0, command->y0, command->x1, command->y1, corner[0], corner[1], command->pixel);
                break;
            }
            case KIND_IMAGE: {
                // its image, given
                int imageIndex = command->x1;
                if (imageIndex >= 0 && imageIndex < imageCount) {
                    drawImage(target, &images[imageIndex], command->x0, command->y0);
                }
                break;
            }
            case KIND_POLYLINE: {
                // its points follow it
                const int16_t *points = items + at + COMMAND_ITEMS;
                polyline(target, command->x0, command->y0, points, command->x1, command->pixel);
                break;
            }
            case KIND_STROKE: {
                // the bits of fraction of its points, then its points
                const int16_t *extra = items + at + COMMAND_ITEMS;
                const int16_t *points = extra + STROKE_EXTRA_ITEMS;
                stroke(target, command->x0, command->y0, points, command->x1, command->y1, extra[0], command->pixel);
                break;
            }
            default: {
                // not a command: nothing
                break;
            }
        }

        at += taken;
    }
}

} // namespace draw
