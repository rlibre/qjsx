/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Images of the displays (user, 2026-11-18): a PNG file of the project,
//
//   import logo from "./logo.png" with { type: "image" };
//
// is converted on the PC, by 'qjsx build' (qjsx:bytes) or by 'qjsx run
// script.js' (host/host.cpp), into the format the renderer of the displays
// reads in place (common/draw/image.h, which describes it): rows of runs,
// pixels of 16 bits (5 of red, 6 of green, 5 of blue, high byte first, as
// the display controllers take them), an alpha of 8 bits on the edges only.
//
// The PNG decoder is ours (no dependency, user): zlib / deflate (RFC 1950,
// 1951, qjsx:inflate), the chunks and their CRC, the five row filters, every color type
// (grey, RGB, palette, grey + alpha, RGB + alpha) in every bit depth, the
// transparency of the 'tRNS' chunk. Interlaced images are refused. Ancillary
// chunks (gamma, color profile, text...) are ignored.
//
// The colors are dithered on their way to 16 bits (Floyd-Steinberg, user:
// always): a gradient shows no bands, at no cost on the device.
//
// Nothing here reads or writes a file: bytes in, bytes out.
import { crc32 } from "sys/crypto";   // the CRC-32 of the chunks: the same as zip's
import { concatBytes } from "qjsx:util";
import { inflate } from "qjsx:inflate";

// ### Constants ###############################################################

// PNG.

// The 8 bytes a PNG file starts with.
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

// The bytes of the data of the header chunk (IHDR).
const IHDR_BYTES = 13;

// The critical chunks the decoder reads; any other one is refused.
const KNOWN_CRITICAL_CHUNKS = ["IHDR", "PLTE", "IDAT", "IEND"];

// The largest image converted: wider than any display, small enough for the
// memory of the tool.
const MAX_SIDE = 4096;

// Color types of a PNG.
const GREY = 0;                    // one grey sample
const RGB = 2;                     // red, green, blue samples
const PALETTE = 3;                 // an index in the palette (PLTE)
const GREY_ALPHA = 4;              // grey, then alpha
const RGB_ALPHA = 6;               // red, green, blue, then alpha

// The channels and the allowed bit depths of each color type.
const COLOR_TYPES = {
    [GREY]: { channels: 1, depths: [1, 2, 4, 8, 16] },
    [RGB]: { channels: 3, depths: [8, 16] },
    [PALETTE]: { channels: 1, depths: [1, 2, 4, 8] },
    [GREY_ALPHA]: { channels: 2, depths: [8, 16] },
    [RGB_ALPHA]: { channels: 4, depths: [8, 16] },
};

// The row filters (PNG 9.2): what each byte is predicted from.
const FILTER_NONE = 0;             // nothing
const FILTER_SUB = 1;              // the byte on the left
const FILTER_UP = 2;               // the byte above
const FILTER_AVERAGE = 3;          // the mean of left and above
const FILTER_PAETH = 4;            // the closest of left, above, above-left

// Dithering: the bits of each channel of a 16-bit pixel.
const RED_BITS = 5;                // the 5 high bits
const GREEN_BITS = 6;              // the 6 middle bits
const BLUE_BITS = 5;               // the 5 low bits

// The format of the renderer (common/draw/image.h describes it; both sides
// must agree).
const IMAGE_MAGIC = [0x51, 0x49, 0x4d, 0x47];   // "QIMG", at the start of the file
const IMAGE_VERSION = 1;                        // the version of the format
const IMAGE_HEADER_BYTES = 12;                  // the header, before the row offsets
const ROW_OFFSET_BYTES = 4;                     // the offset of one row

// The kinds of runs (the 2 high bits of a run's first byte; the 6 low ones
// are its length less one).
const RUN_SKIP = 0;          // transparent pixels: nothing follows
const RUN_OPAQUE = 1;        // pixels that cover: 2 bytes each follow
const RUN_BLENDED = 2;       // pixels partly transparent: 2 bytes and an alpha each
const RUN_REPEAT = 3;        // one pixel that covers, repeated: its 2 bytes follow
const RUN_MAX = 64;          // the longest run

// The shortest repeat worth a run of its own (3 bytes instead of 2 a pixel).
const REPEAT_MIN = 3;

// #############################################################################

// ### PNG #####################################################################

/**
 * True if 'bytes' start with the signature of a PNG file.
 */
function hasPngSignature(bytes) {
    // too short to hold it
    if (bytes.length < PNG_SIGNATURE.length) {
        return false;
    }

    for (let index = 0; index < PNG_SIGNATURE.length; index++) {
        // one byte differs: not a PNG file
        if (bytes[index] !== PNG_SIGNATURE[index]) {
            return false;
        }
    }

    return true;
}

/**
 * The chunks of a PNG file, checked: [{ type, data }], from IHDR to IEND.
 */
function readChunks(bytes) {
    // the signature
    if (!hasPngSignature(bytes)) {
        throw new Error("not a PNG file");
    }

    // each chunk: length (4 bytes), type (4), data, CRC of type and data (4)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [];
    let position = PNG_SIGNATURE.length;

    for (;;) {
        // room for its length, its type and its CRC
        if (position + 12 > bytes.length) {
            throw new Error("the PNG file ends too early");
        }

        // its length, then room for its data
        const length = view.getUint32(position);
        const end = position + 8 + length;
        if (end + 4 > bytes.length) {
            throw new Error("the PNG file ends too early");
        }

        // its CRC
        const typeAndData = bytes.subarray(position + 4, end);
        const isIntact = crc32(typeAndData) === view.getUint32(end);
        if (!isIntact) {
            throw new Error("the PNG file is damaged (CRC of a chunk)");
        }

        // kept, then the next one
        const type = String.fromCharCode(...typeAndData.subarray(0, 4));
        chunks.push({ type, data: bytes.subarray(position + 8, end) });
        position = end + 4;

        // the last chunk: what may follow it is ignored
        if (type === "IEND") {
            return chunks;
        }
    }
}

/**
 * The first chunk of type 'type', or undefined.
 */
function chunkOf(chunks, type) {
    for (const chunk of chunks) {
        // the first one found
        if (chunk.type === type) {
            return chunk;
        }
    }

    return undefined;
}

/**
 * The header of a PNG (IHDR), checked: { width, height, depth, colorType,
 * channels }.
 */
function readHeader(chunk) {
    // the first chunk, of its size
    const isHeader = chunk.type === "IHDR" && chunk.data.length === IHDR_BYTES;
    if (!isHeader) {
        throw new Error("the PNG file does not start with its header");
    }

    // its fields, high byte first
    const view = new DataView(chunk.data.buffer, chunk.data.byteOffset, IHDR_BYTES);

    // the size, the bits of a sample, the color type
    const header = {
        width: view.getUint32(0),
        height: view.getUint32(4),
        depth: chunk.data[8],
        colorType: chunk.data[9],
    };

    // a size the tool converts
    const isWidthOk = header.width >= 1 && header.width <= MAX_SIDE;
    const isHeightOk = header.height >= 1 && header.height <= MAX_SIDE;
    if (!isWidthOk || !isHeightOk) {
        throw new Error(`the image is ${header.width} x ${header.height} pixels: from 1 to ${MAX_SIDE} on each side`);
    }

    // a known color type, in one of its depths
    const colorType = COLOR_TYPES[header.colorType];
    const isKnown = colorType !== undefined && colorType.depths.includes(header.depth);
    if (!isKnown) {
        throw new Error(`the PNG file has an unknown color type ${header.colorType} with ${header.depth} bits`);
    }

    header.channels = colorType.channels;

    // compression and filters of PNG 1.2
    const isStandard = chunk.data[10] === 0 && chunk.data[11] === 0;
    if (!isStandard) {
        throw new Error("the PNG file uses an unknown compression or filter method");
    }

    // no interlacing
    const isInterlaced = chunk.data[12] !== 0;
    if (isInterlaced) {
        throw new Error("interlaced PNG files are not supported: save the image without interlacing");
    }

    return header;
}

/**
 * Refuses a critical chunk the decoder does not know: the image cannot be
 * read right without it.
 */
function checkCriticalChunks(chunks) {
    for (const chunk of chunks) {
        // a critical chunk has a type that starts with an upper case letter
        // (below 'a', 0x61)
        const isCritical = chunk.type.charCodeAt(0) < 0x61;
        const isKnown = KNOWN_CRITICAL_CHUNKS.includes(chunk.type);
        if (isCritical && !isKnown) {
            throw new Error(`the PNG file has an unknown critical chunk '${chunk.type}'`);
        }
    }
}

/**
 * The Paeth predictor (PNG 9.4): of the bytes on the left, above and above
 * left, the one closest to left + above - aboveLeft.
 */
function paeth(left, above, aboveLeft) {
    // how far each one is from the estimate
    const estimate = left + above - aboveLeft;
    const toLeft = Math.abs(estimate - left);
    const toAbove = Math.abs(estimate - above);
    const toAboveLeft = Math.abs(estimate - aboveLeft);

    // the closest; on a tie, left first, then above
    let closest = 0;

    if (toLeft <= toAbove && toLeft <= toAboveLeft) {
        closest = left;
    } else if (toAbove <= toAboveLeft) {
        closest = above;
    } else {
        closest = aboveLeft;
    }

    return closest;
}

/**
 * What a row filter predicts a byte to be, from its neighbours.
 */
function predictionOf(filter, left, above, aboveLeft) {
    let predicted = 0;

    if (filter === FILTER_NONE) {
        predicted = 0;
    } else if (filter === FILTER_SUB) {
        predicted = left;
    } else if (filter === FILTER_UP) {
        predicted = above;
    } else if (filter === FILTER_AVERAGE) {
        predicted = Math.floor((left + above) / 2);
    } else if (filter === FILTER_PAETH) {
        predicted = paeth(left, above, aboveLeft);
    } else {
        throw new Error(`the PNG file uses an unknown row filter ${filter}`);
    }

    return predicted;
}

/**
 * Undoes the filters of the rows: 'data' is the inflated image, each row its
 * filter byte then 'rowBytes' bytes. Returns the rows without their filter
 * bytes, in a new array.
 */
function unfilter(data, height, rowBytes, pixelBytes) {
    // the rows, one after the other
    const rows = new Uint8Array(height * rowBytes);

    for (let row = 0; row < height; row++) {
        // its filter byte, then its filtered bytes
        const lineStart = row * (rowBytes + 1);
        const filter = data[lineStart];
        const source = data.subarray(lineStart + 1, lineStart + 1 + rowBytes);

        // where it goes in 'rows', and the row above it (none for the first)
        const at = row * rowBytes;
        const previous = at - rowBytes;
        const hasAbove = row > 0;

        for (let index = 0; index < rowBytes; index++) {
            // the bytes left, above and above-left of this one (0 outside)
            const hasLeft = index >= pixelBytes;
            const hasAboveLeft = hasAbove && hasLeft;
            const left = hasLeft ? rows[at + index - pixelBytes] : 0;
            const above = hasAbove ? rows[previous + index] : 0;
            const aboveLeft = hasAboveLeft ? rows[previous + index - pixelBytes] : 0;

            // the byte plus what the filter predicted, modulo 256 (a byte)
            const predicted = predictionOf(filter, left, above, aboveLeft);
            rows[at + index] = (source[index] + predicted) % 256;
        }
    }

    return rows;
}

/**
 * Sample 'index' of a row of samples of 'depth' bits (1, 2, 4, 8 or 16).
 */
function sampleOf(row, index, depth) {
    // 16 bits: two bytes, high first
    if (depth === 16) {
        return (row[index * 2] << 8) | row[index * 2 + 1];
    }

    // 8 bits: one byte
    if (depth === 8) {
        return row[index];
    }

    // several samples in a byte, the first one in its highest bits
    const firstBit = index * depth;
    const byte = row[Math.floor(firstBit / 8)];
    const shift = 8 - depth - (firstBit % 8);
    const mask = (1 << depth) - 1;
    return (byte >> shift) & mask;
}

/**
 * A sample of 'depth' bits as 8 bits.
 */
function to8Bits(sample, depth) {
    // 16 bits: its high byte
    if (depth === 16) {
        return sample >> 8;
    }

    // fewer bits: from 0..largest to 0..255
    const largest = 2 ** depth - 1;
    return Math.round((sample * 255) / largest);
}

/**
 * The palette (PLTE) with the alpha of its entries (tRNS), as RGBA
 * quadruples; null without a PLTE chunk.
 */
function readPalette(chunks) {
    // no PLTE chunk: no palette
    const paletteChunk = chunkOf(chunks, "PLTE");
    if (paletteChunk === undefined) {
        return null;
    }

    // RGB of each entry, opaque
    const count = Math.floor(paletteChunk.data.length / 3);
    const colors = new Uint8Array(count * 4);

    for (let entry = 0; entry < count; entry++) {
        colors.set(paletteChunk.data.subarray(entry * 3, entry * 3 + 3), entry * 4);
        colors[entry * 4 + 3] = 255;
    }

    // the alpha of the first entries, when tRNS gives them
    const alphaChunk = chunkOf(chunks, "tRNS");
    if (alphaChunk !== undefined) {
        const alphaCount = Math.min(count, alphaChunk.data.length);

        for (let entry = 0; entry < alphaCount; entry++) {
            colors[entry * 4 + 3] = alphaChunk.data[entry];
        }
    }

    return colors;
}

/**
 * The transparent sample values of a grey or RGB image (tRNS: one value of
 * 16 bits per channel), or null.
 */
function readTransparentColor(chunks, channels) {
    // no tRNS chunk, or too short: no transparent color
    const alphaChunk = chunkOf(chunks, "tRNS");
    const hasColor = alphaChunk !== undefined && alphaChunk.data.length >= channels * 2;
    if (!hasColor) {
        return null;
    }

    // one value of each channel, high byte first
    const values = [];

    for (let channel = 0; channel < channels; channel++) {
        values.push((alphaChunk.data[channel * 2] << 8) | alphaChunk.data[channel * 2 + 1]);
    }

    return values;
}

/**
 * True if 'samples' are the transparent color 'transparent' (null: none).
 */
function isTransparentColor(transparent, samples) {
    // no transparent color: every pixel is opaque
    if (transparent === null) {
        return false;
    }

    for (let channel = 0; channel < transparent.length; channel++) {
        // one channel differs: another color
        if (transparent[channel] !== samples[channel]) {
            return false;
        }
    }

    return true;
}

/**
 * The RGBA pixels of a palette image: each sample an entry of 'palette'
 * (RGBA quadruples).
 */
function paletteToRgba(header, rows, rowBytes, palette) {
    // the image, black and transparent until an entry is set
    const { width, height, depth } = header;
    const rgba = new Uint8Array(width * height * 4);

    for (let y = 0; y < height; y++) {
        // its bytes
        const row = rows.subarray(y * rowBytes, (y + 1) * rowBytes);

        for (let x = 0; x < width; x++) {
            // its entry; one past the palette stays black, transparent
            const entry = sampleOf(row, x, depth);
            const isInPalette = entry * 4 < palette.length;
            if (isInPalette) {
                const out = (y * width + x) * 4;
                rgba.set(palette.subarray(entry * 4, entry * 4 + 4), out);
            }
        }
    }

    return rgba;
}

/**
 * The RGBA pixels of a grey or RGB image, with or without an alpha channel;
 * 'transparent' is the transparent color of tRNS, or null.
 */
function samplesToRgba(header, rows, rowBytes, transparent) {
    // the image, and whether its color is one grey sample
    const { width, height, depth, colorType, channels } = header;
    const rgba = new Uint8Array(width * height * 4);
    const isGrey = colorType === GREY || colorType === GREY_ALPHA;

    for (let y = 0; y < height; y++) {
        // its bytes
        const row = rows.subarray(y * rowBytes, (y + 1) * rowBytes);

        for (let x = 0; x < width; x++) {
            // its samples
            const first = x * channels;
            const samples = [];

            for (let channel = 0; channel < channels; channel++) {
                samples.push(sampleOf(row, first + channel, depth));
            }

            // red, green and blue as 8 bits (the grey sample for the three)
            const out = (y * width + x) * 4;
            const red = samples[0];
            const green = isGrey ? samples[0] : samples[1];
            const blue = isGrey ? samples[0] : samples[2];
            rgba[out] = to8Bits(red, depth);
            rgba[out + 1] = to8Bits(green, depth);
            rgba[out + 2] = to8Bits(blue, depth);

            // alpha: its channel, or the transparent color of tRNS
            if (colorType === GREY_ALPHA) {
                rgba[out + 3] = to8Bits(samples[1], depth);
            } else if (colorType === RGB_ALPHA) {
                rgba[out + 3] = to8Bits(samples[3], depth);
            } else {
                const isTransparent = isTransparentColor(transparent, samples);
                rgba[out + 3] = isTransparent ? 0 : 255;
            }
        }
    }

    return rgba;
}

/**
 * Decodes a PNG file: { width, height, rgba }, 'rgba' 4 bytes per pixel,
 * row by row. Throws an Error that says why it cannot.
 */
export function decodePng(bytes) {
    // the chunks: the header first; an unknown critical chunk is refused
    const chunks = readChunks(bytes);
    const header = readHeader(chunks[0]);
    checkCriticalChunks(chunks);

    // the image data: every IDAT, one zlib stream
    const parts = [];

    for (const chunk of chunks) {
        if (chunk.type === "IDAT") {
            parts.push(chunk.data);
        }
    }

    const compressed = concatBytes(parts);

    // its rows, inflated then unfiltered (the filters see at least a byte
    // as a pixel)
    const { width, height, depth, colorType, channels } = header;
    const rowBytes = Math.ceil((width * channels * depth) / 8);
    const pixelBytes = Math.max(1, Math.floor((channels * depth) / 8));
    const data = inflate(compressed, height * (rowBytes + 1));
    const rows = unfilter(data, height, rowBytes, pixelBytes);

    // each pixel as RGBA, 8 bits a channel: from the palette, or from the
    // samples (a grey or RGB image may name one transparent color)
    let rgba = null;

    if (colorType === PALETTE) {
        const palette = readPalette(chunks);
        if (palette === null) {
            throw new Error("the PNG file has a palette image without its palette");
        }

        rgba = paletteToRgba(header, rows, rowBytes, palette);
    } else {
        const mayHaveColor = colorType === GREY || colorType === RGB;
        const transparent = mayHaveColor ? readTransparentColor(chunks, channels) : null;
        rgba = samplesToRgba(header, rows, rowBytes, transparent);
    }

    return { width, height, rgba };
}

// ### The format of the renderer ##############################################

// The errors of one channel while it is dithered: those to add to the
// pixels of the current row and of the next one (one more column on each
// side: no test at the borders).
class DitherErrors {
    current;             // Float32Array: errors of the current row
    next;                // Float32Array: errors of the row below

    /**
     * No error yet, for rows of 'width' pixels.
     */
    constructor(width) {
        this.current = new Float32Array(width + 2);
        this.next = new Float32Array(width + 2);
    }

    /**
     * Moves down a row: the next row's errors become the current ones.
     */
    nextRow() {
        // the two rows swapped
        const done = this.current;
        this.current = this.next;
        this.next = done;

        // the new next row starts without error
        this.next.fill(0);
    }
}

/**
 * One channel of the pixel at column 'x' dithered to 'bits' bits: returns
 * the level closest to its value plus the error it received, and spreads
 * the new error over 'errors' (Floyd-Steinberg).
 */
function ditherChannel(value, bits, errors, x) {
    // the level closest to the value and its error
    const highest = 2 ** bits - 1;
    const wanted = value + errors.current[x + 1];
    const nearest = Math.round((wanted * highest) / 255);
    const level = Math.max(0, Math.min(highest, nearest));

    // the value the level stands for: its bits repeated, as the display
    // widens them
    const shown = (level << (8 - bits)) | (level >> (2 * bits - 8));

    // the error spread: 7/16 to the next pixel, 3/16, 5/16 and 1/16 to the
    // three below
    const error = wanted - shown;
    errors.current[x + 2] += (error * 7) / 16;
    errors.next[x] += (error * 3) / 16;
    errors.next[x + 1] += (error * 5) / 16;
    errors.next[x + 2] += error / 16;
    return level;
}

/**
 * Dithers the colors to 16 bits (5 of red, 6 of green, 5 of blue) with
 * Floyd-Steinberg: the error of each pixel is spread over the next pixel
 * (7/16) and over the three below (3/16, 5/16, 1/16). Transparent pixels are
 * not drawn: they take no error and spread none. Returns the pixels, 16 bits
 * each.
 */
function ditherTo16Bits(width, height, rgba) {
    // the pixels; a transparent one stays 0
    const pixels = new Uint16Array(width * height);

    // the errors of each channel
    const redErrors = new DitherErrors(width);
    const greenErrors = new DitherErrors(width);
    const blueErrors = new DitherErrors(width);

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            // a transparent pixel: not drawn, no error taken nor spread
            const at = (y * width + x) * 4;
            const isTransparent = rgba[at + 3] === 0;
            if (isTransparent) {
                continue;
            }

            // each channel: its closest level, its error spread
            const red = ditherChannel(rgba[at], RED_BITS, redErrors, x);
            const green = ditherChannel(rgba[at + 1], GREEN_BITS, greenErrors, x);
            const blue = ditherChannel(rgba[at + 2], BLUE_BITS, blueErrors, x);

            // the pixel: red in the high bits, then green, then blue
            pixels[y * width + x] = (red << 11) | (green << 5) | blue;
        }

        // the next row's errors become the current ones
        redErrors.nextRow();
        greenErrors.nextRow();
        blueErrors.nextRow();
    }

    return pixels;
}

/**
 * How many pixels from 'from' are the same as it, opaque, at most RUN_MAX;
 * 0 when it is not opaque.
 */
function repeatCount(pixels, alphas, from) {
    // the pixel repeated, and the longest run from it
    const pixel = pixels[from];
    const longest = Math.min(RUN_MAX, pixels.length - from);
    let count = 0;

    while (count < longest) {
        // a pixel not opaque or of another color: the repeat ends before it
        const isSame = alphas[from + count] === 255 && pixels[from + count] === pixel;
        if (!isSame) {
            break;
        }

        count++;
    }

    return count;
}

/**
 * How many opaque pixels from 'from' make one run of opaque pixels: at
 * least 1, at most 'longest'.
 */
function opaqueCount(pixels, alphas, from, longest) {
    // the first pixel, then the next ones while they fit
    let count = 1;

    while (count < longest) {
        // a pixel not opaque, or a repeat worth a run of its own: the run
        // ends before it
        const isOpaque = alphas[from + count] === 255;
        const startsRepeat = isOpaque && repeatCount(pixels, alphas, from + count) >= REPEAT_MIN;
        if (!isOpaque || startsRepeat) {
            break;
        }

        count++;
    }

    return count;
}

/**
 * Appends the 2 bytes of a pixel to 'out', high byte first.
 */
function pushPixel(out, pixel) {
    out.push(pixel >> 8, pixel & 0xff);
}

/**
 * The runs of one row, appended to 'out' (an array of bytes).
 */
function encodeRow(pixels, alphas, out) {
    // one run after the other, from the left
    const width = pixels.length;
    let x = 0;

    while (x < width) {
        // the longest run from here, how often this pixel repeats (0 when
        // it is not opaque)
        const longest = Math.min(RUN_MAX, width - x);
        const repeats = repeatCount(pixels, alphas, x);
        const alpha = alphas[x];
        let kind = RUN_SKIP;
        let count = 1;

        // the kind of the run, and how many pixels it takes
        if (alpha === 0) {
            // transparent pixels
            while (count < longest && alphas[x + count] === 0) {
                count++;
            }
        } else if (alpha < 255) {
            // pixels partly transparent
            kind = RUN_BLENDED;

            while (count < longest && alphas[x + count] > 0 && alphas[x + count] < 255) {
                count++;
            }
        } else if (repeats >= REPEAT_MIN) {
            // one opaque pixel repeated
            kind = RUN_REPEAT;
            count = repeats;
        } else {
            // opaque pixels that change
            kind = RUN_OPAQUE;
            count = opaqueCount(pixels, alphas, x, longest);
        }

        // the run: its kind and its length less one
        out.push((kind << 6) | (count - 1));

        // then what it carries
        if (kind === RUN_REPEAT) {
            pushPixel(out, pixels[x]);
        } else if (kind === RUN_OPAQUE) {
            for (let index = x; index < x + count; index++) {
                pushPixel(out, pixels[index]);
            }
        } else if (kind === RUN_BLENDED) {
            for (let index = x; index < x + count; index++) {
                pushPixel(out, pixels[index]);
                out.push(alphas[index]);
            }
        }

        // the pixels after it
        x += count;
    }
}

/**
 * The image in the format of the renderer (see common/draw/image.h): its
 * header, the offset of each row, then the runs of the rows.
 */
export function encodeImage(width, height, rgba) {
    // the pixels, 16 bits each
    const pixels = ditherTo16Bits(width, height, rgba);

    // the alpha of each pixel, row by row
    const alphas = new Uint8Array(width * height);

    for (let index = 0; index < alphas.length; index++) {
        alphas[index] = rgba[index * 4 + 3];
    }

    // the runs of each row, and where each row starts
    const runs = [];
    const rowStarts = [];
    const dataStart = IMAGE_HEADER_BYTES + height * ROW_OFFSET_BYTES;

    for (let y = 0; y < height; y++) {
        // its pixels and their alphas, then its runs
        const rowPixels = pixels.subarray(y * width, (y + 1) * width);
        const rowAlphas = alphas.subarray(y * width, (y + 1) * width);
        rowStarts.push(dataStart + runs.length);
        encodeRow(rowPixels, rowAlphas, runs);
    }

    // the header, little endian: magic, version (byte 4), width (6), height (8)
    const image = new Uint8Array(dataStart + runs.length);
    const view = new DataView(image.buffer);
    image.set(IMAGE_MAGIC, 0);
    image[4] = IMAGE_VERSION;
    view.setUint16(6, width, true);
    view.setUint16(8, height, true);

    // the offset of each row
    for (let row = 0; row < rowStarts.length; row++) {
        view.setUint32(IMAGE_HEADER_BYTES + row * ROW_OFFSET_BYTES, rowStarts[row], true);
    }

    // then the runs
    image.set(runs, dataStart);
    return image;
}

/**
 * A PNG file converted for the renderer of the displays. Throws an Error
 * that says why it cannot; the message does not name the file.
 */
export function imageFromPng(bytes) {
    const { width, height, rgba } = decodePng(bytes);
    return encodeImage(width, height, rgba);
}
