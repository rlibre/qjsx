/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */
// Inflate: decompresses zlib data (RFC 1950: a header, deflate blocks of RFC
// 1951, an Adler-32 check). Written for the PNG images (qjsx:image), whose
// pixels are a zlib stream; deflate (compressing) is not here. Ours, no
// dependency (user).
//
//   const bytes = inflate(zlibData, expectedSize);

// ### Constants ###############################################################

// The base length of each length symbol, 257..285.
const LENGTH_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
    131, 163, 195, 227, 258,
];

// The extra bits that follow each length symbol, added to its base.
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

// The base distance of each distance symbol, 0..29.
const DISTANCE_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];

// The extra bits that follow each distance symbol, added to its base.
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

// The order in which a dynamic block gives the lengths of the code lengths.
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const MAX_CODE_BITS = 15;          // the longest Huffman code, bits
const END_OF_BLOCK = 256;          // the symbol that ends a block
const FIRST_LENGTH_SYMBOL = 257;   // the first symbol of a length

// Kinds of blocks (their 2-bit type).
const STORED_BLOCK = 0;            // bytes as they are
const FIXED_BLOCK = 1;             // compressed with the codes of RFC 1951
const DYNAMIC_BLOCK = 2;           // compressed with codes given by the block

// The modulus of the Adler-32 checksum (RFC 1950): the largest prime below 2^16.
const ADLER_MODULUS = 65521;

// #############################################################################

// ### Variables ###############################################################

// The codes of the fixed blocks, made on first use.
let fixedCodes = null;

// ### Inflate (RFC 1951) ######################################################

// Reads a deflate stream bit by bit, least significant bit first.
class BitReader {
    #bytes;              // the stream
    #position;           // the next byte to take
    #buffer = 0;         // bits taken and not read yet, the next one lowest
    #count = 0;          // how many

    /**
     * A reader of 'bytes' from the byte at 'position'.
     */
    constructor(bytes, position) {
        this.#bytes = bytes;
        this.#position = position;
    }

    /**
     * The next 'count' bits (at most 16), the first one lowest.
     */
    bits(count) {
        // enough bits in the buffer, a byte at a time
        while (this.#count < count) {
            // no byte left: the stream is cut
            if (this.#position >= this.#bytes.length) {
                throw new Error("the compressed data ends too early");
            }

            // the next byte, above the bits held
            this.#buffer |= this.#bytes[this.#position] << this.#count;
            this.#position++;
            this.#count += 8;
        }

        // the lowest 'count' of them
        const value = this.#buffer & ((1 << count) - 1);
        this.#buffer >>>= count;
        this.#count -= count;
        return value;
    }

    /**
     * Drops the bits left of the current byte: the next read starts on a
     * byte. Returns where that byte is.
     */
    alignToByte() {
        this.#buffer = 0;
        this.#count = 0;
        return this.#position;
    }

    /**
     * Moves past 'count' bytes, read straight from the stream after
     * alignToByte().
     */
    skipBytes(count) {
        this.#position += count;
    }
}

// A canonical Huffman code, from the code length of each symbol: how many
// codes each length has, and the symbols sorted by code.
class HuffmanCode {
    counts = new Uint16Array(MAX_CODE_BITS + 1);   // codes of each length (0 unused)
    symbols;                                       // the symbols, in the order of their codes

    /**
     * The code whose symbol 'i' has a code of 'lengths[i]' bits (0: no code).
     */
    constructor(lengths) {
        // how many codes of each length
        for (const length of lengths) {
            this.counts[length]++;
        }

        // a length of 0 is no code: not counted
        this.counts[0] = 0;

        // where the symbols of each length start, in code order
        const starts = new Uint16Array(MAX_CODE_BITS + 2);

        for (let length = 1; length <= MAX_CODE_BITS; length++) {
            starts[length + 1] = starts[length] + this.counts[length];
        }

        // the symbols, by length then by value (the canonical order)
        this.symbols = new Uint16Array(lengths.length);

        for (let symbol = 0; symbol < lengths.length; symbol++) {
            // a symbol without a code: not in the table
            const length = lengths[symbol];
            if (length === 0) {
                continue;
            }

            // at the next free place of its length
            this.symbols[starts[length]] = symbol;
            starts[length]++;
        }
    }

    /**
     * Reads one symbol: the code is read a bit at a time, the first bit the
     * highest; the codes of one length are consecutive numbers, the first
     * one twice the number after the last code of the length before.
     */
    decode(reader) {
        let code = 0;          // the bits read, as a number
        let first = 0;         // the first code of the current length
        let index = 0;         // where the symbols of the current length start

        for (let length = 1; length <= MAX_CODE_BITS; length++) {
            // one more bit of the code
            code |= reader.bits(1);

            // a code of this length: its symbol
            const count = this.counts[length];
            const isThisLength = code - first < count;
            if (isThisLength) {
                return this.symbols[index + code - first];
            }

            // else one bit longer
            index += count;
            first = (first + count) * 2;
            code <<= 1;
        }

        // no code is that long
        throw new Error("invalid compressed data (no such code)");
    }
}

/**
 * The literal / length and distance codes of a fixed block (RFC 1951 3.2.6).
 */
function fixedHuffmanCodes() {
    // made already: the same codes for every fixed block
    if (fixedCodes !== null) {
        return fixedCodes;
    }

    // literals and lengths: 8, 9, 7 then 8 bits, by ranges of symbols
    const lengths = new Uint8Array(288);
    lengths.fill(8, 0, 144);
    lengths.fill(9, 144, 256);
    lengths.fill(7, 256, 280);
    lengths.fill(8, 280, 288);

    // distances: 5 bits each
    const distances = new Uint8Array(30).fill(5);

    // kept for the next fixed blocks
    fixedCodes = { literals: new HuffmanCode(lengths), distances: new HuffmanCode(distances) };
    return fixedCodes;
}

/**
 * The codes a dynamic block gives in its header (RFC 1951 3.2.7).
 */
function dynamicHuffmanCodes(reader) {
    // how many of each kind
    const literalCount = reader.bits(5) + 257;
    const distanceCount = reader.bits(5) + 1;
    const codeLengthCount = reader.bits(4) + 4;

    // the code of the code lengths
    const codeLengthLengths = new Uint8Array(19);

    for (let index = 0; index < codeLengthCount; index++) {
        codeLengthLengths[CODE_LENGTH_ORDER[index]] = reader.bits(3);
    }

    const codeLengthCode = new HuffmanCode(codeLengthLengths);

    // the lengths of both codes, in one sequence: 0-15 a length, 16 the
    // previous one again 3-6 times, 17 and 18 zeros 3-10 and 11-138 times
    const lengths = new Uint8Array(literalCount + distanceCount);
    let index = 0;

    while (index < lengths.length) {
        // the next symbol: a length and how many times
        const symbol = codeLengthCode.decode(reader);
        let value = 0;
        let repeat = 1;

        if (symbol < 16) {
            value = symbol;
        } else if (symbol === 16) {
            // nothing before it to repeat
            if (index === 0) {
                throw new Error("invalid compressed data (no length to repeat)");
            }

            value = lengths[index - 1];
            repeat = 3 + reader.bits(2);
        } else if (symbol === 17) {
            repeat = 3 + reader.bits(3);
        } else {
            repeat = 11 + reader.bits(7);
        }

        // written, if it fits in the sequence
        if (index + repeat > lengths.length) {
            throw new Error("invalid compressed data (too many code lengths)");
        }

        lengths.fill(value, index, index + repeat);
        index += repeat;
    }

    // a block must be able to end
    if (lengths[END_OF_BLOCK] === 0) {
        throw new Error("invalid compressed data (no end of block)");
    }

    // the two codes
    return {
        literals: new HuffmanCode(lengths.subarray(0, literalCount)),
        distances: new HuffmanCode(lengths.subarray(literalCount)),
    };
}

// The output of inflate: exactly as many bytes as expected.
class Output {
    bytes;               // the data
    length = 0;          // bytes written

    /**
     * An output of exactly 'size' bytes.
     */
    constructor(size) {
        this.bytes = new Uint8Array(size);
    }

    /**
     * Fails when 'count' more bytes do not fit.
     */
    checkRoom(count) {
        if (this.length + count > this.bytes.length) {
            throw new Error("the image data is longer than its size says");
        }
    }
}

/**
 * Decodes the symbols of a compressed block until its end, with its codes.
 */
function inflateCodes(reader, codes, output) {
    // written straight into the bytes of the output
    const bytes = output.bytes;

    for (;;) {
        // the next symbol: a literal, the end, or a length
        const symbol = codes.literals.decode(reader);

        // a literal byte: written, then the next symbol
        if (symbol < END_OF_BLOCK) {
            output.checkRoom(1);
            bytes[output.length] = symbol;
            output.length++;
            continue;
        }

        // the end of the block: done
        if (symbol === END_OF_BLOCK) {
            return;
        }

        // a copy of earlier bytes: its length
        const lengthIndex = symbol - FIRST_LENGTH_SYMBOL;
        if (lengthIndex >= LENGTH_BASE.length) {
            throw new Error("invalid compressed data (no such length)");
        }

        const length = LENGTH_BASE[lengthIndex] + reader.bits(LENGTH_EXTRA[lengthIndex]);

        // then its distance
        const distanceIndex = codes.distances.decode(reader);
        if (distanceIndex >= DISTANCE_BASE.length) {
            throw new Error("invalid compressed data (no such distance)");
        }

        const distance = DISTANCE_BASE[distanceIndex] + reader.bits(DISTANCE_EXTRA[distanceIndex]);
        if (distance > output.length) {
            throw new Error("invalid compressed data (a copy from before the start)");
        }

        // byte by byte: the copy may overlap what it writes
        output.checkRoom(length);

        for (let index = 0; index < length; index++) {
            bytes[output.length] = bytes[output.length - distance];
            output.length++;
        }
    }
}

/**
 * Copies a stored block (no compression).
 */
function inflateStored(reader, data, output) {
    // its length and the check of it, on a byte, low byte first
    const start = reader.alignToByte();
    if (start + 4 > data.length) {
        throw new Error("the compressed data ends too early");
    }

    const length = data[start] | (data[start + 1] << 8);
    const check = data[start + 2] | (data[start + 3] << 8);

    // the check is the length with every bit inverted
    const isChecked = (length ^ 0xffff) === check;
    if (!isChecked) {
        throw new Error("invalid compressed data (a stored block's length)");
    }

    // its bytes
    const first = start + 4;
    if (first + length > data.length) {
        throw new Error("the compressed data ends too early");
    }

    output.checkRoom(length);
    output.bytes.set(data.subarray(first, first + length), output.length);
    output.length += length;
    reader.skipBytes(4 + length);
}

/**
 * The Adler-32 checksum of 'bytes' (RFC 1950), as an unsigned number.
 */
function adler32(bytes) {
    // the two sums, over every byte
    let low = 1;
    let high = 0;

    for (const byte of bytes) {
        low = (low + byte) % ADLER_MODULUS;
        high = (high + low) % ADLER_MODULUS;
    }

    // high in the upper 16 bits, low in the lower ones (>>> 0: unsigned)
    return ((high << 16) | low) >>> 0;
}

/**
 * Decompresses zlib data (RFC 1950: a header, deflate blocks, an Adler-32
 * check) that must give exactly 'size' bytes.
 */
export function inflate(data, size) {
    // the header: method 8 (deflate) in the low 4 bits of the first byte,
    // both bytes read high first a multiple of 31
    const hasHeader = data.length >= 2;
    const isDeflate = hasHeader && (data[0] & 0x0f) === 8;
    const isChecked = hasHeader && ((data[0] << 8) | data[1]) % 31 === 0;
    if (!isDeflate || !isChecked) {
        throw new Error("the image data is not zlib data");
    }

    // no preset dictionary (bit 5 of the second byte)
    const hasDictionary = (data[1] & 0x20) !== 0;
    if (hasDictionary) {
        throw new Error("the image data uses a preset dictionary");
    }

    // the blocks, until the last one
    const reader = new BitReader(data, 2);
    const output = new Output(size);
    let isLast = false;

    while (!isLast) {
        // its header: last or not, then its type
        isLast = reader.bits(1) === 1;
        const type = reader.bits(2);

        // its data
        if (type === STORED_BLOCK) {
            inflateStored(reader, data, output);
        } else if (type === FIXED_BLOCK) {
            inflateCodes(reader, fixedHuffmanCodes(), output);
        } else if (type === DYNAMIC_BLOCK) {
            inflateCodes(reader, dynamicHuffmanCodes(reader), output);
        } else {
            throw new Error("invalid compressed data (no such block type)");
        }
    }

    // all of it
    if (output.length !== size) {
        throw new Error("the image data is shorter than its size says");
    }

    // its checksum: 4 bytes on a byte, high first (>>> 0: unsigned)
    const end = reader.alignToByte();
    if (end + 4 > data.length) {
        throw new Error("the compressed data ends too early");
    }

    const expected = ((data[end] << 24) | (data[end + 1] << 16) | (data[end + 2] << 8) | data[end + 3]) >>> 0;
    if (adler32(output.bytes) !== expected) {
        throw new Error("the image data is damaged (Adler-32)");
    }

    return output.bytes;
}
