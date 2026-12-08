
/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Framing of the device agent protocol, identical on every link (serial, TCP):
//
//   0x00 | COBS( MAGIC | VERSION | CRC-16 | message ) | 0x00
//
//   MAGIC    0xE5
//   VERSION  1
//   CRC-16   CRC-16/CCITT-FALSE of 'message', 2 bytes, big endian
//   message  CBOR (see qjsx:protocol)
//
// COBS removes every 0x00 from the frame, so 0x00 delimits frames and a
// receiver resynchronizes on the next 0x00 after an error. On a serial link
// the agent's frames are mixed with console text (boot messages, logs before
// a session): bytes that do not decode as a valid frame are text.

export const MAGIC = 0xe5;
export const VERSION = 1;

/**
 * CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF.
 * Check value: crc16("123456789") = 0x29B1.
 */
export function crc16(bytes) {
    let crc = 0xffff;

    for (const byte of bytes) {
        // the byte enters the high half, then one shift per bit: when the bit
        // shifted out is set, the polynomial is subtracted (xor); 16 bits kept
        crc ^= byte << 8;

        for (let bit = 0; bit < 8; bit++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }

    return crc;
}

/**
 * Consistent Overhead Byte Stuffing.
 */
export function cobsEncode(data) {
    // worst case: one code byte per 254 data bytes, plus the first one
    const output = new Uint8Array(data.length + Math.ceil(data.length / 254) + 1);
    let codeIndex = 0;
    let write = 1;
    let code = 1;

    for (const byte of data) {
        // a zero ends a block: its code (distance to the zero) goes in the
        // place kept for it, and a new place is kept for the next code
        if (byte === 0) {
            output[codeIndex] = code;
            codeIndex = write++;
            code = 1;
            continue;
        }

        // any other byte is copied
        output[write++] = byte;
        code++;

        // a block of 254 bytes without zero ends with code 0xFF
        if (code === 0xff) {
            output[codeIndex] = code;
            codeIndex = write++;
            code = 1;
        }
    }

    // code of the last block
    output[codeIndex] = code;
    return output.subarray(0, write);
}

/**
 * Returns null if 'data' is not valid COBS.
 */
export function cobsDecode(data) {
    const output = new Uint8Array(data.length);
    let read = 0;
    let write = 0;

    while (read < data.length) {
        // code byte: the block holds code - 1 bytes; 0 or a block past the end is invalid
        const code = data[read++];
        const isInvalid = code === 0 || read + code - 1 > data.length;
        if (isInvalid) {
            return null;
        }

        // copy the block
        for (let i = 1; i < code; i++) {
            output[write++] = data[read++];
        }

        // a block shorter than 254 bytes stood for a zero, except the last one
        const endsWithZero = code !== 0xff && read < data.length;
        if (endsWithZero) {
            output[write++] = 0;
        }
    }

    return output.subarray(0, write);
}

/**
 * message (CBOR bytes) -> frame bytes, delimiters included.
 */
export function encodeFrame(message) {
    // MAGIC, VERSION, CRC (big endian), then the message
    const crc = crc16(message);
    const body = new Uint8Array(4 + message.length);
    body[0] = MAGIC;
    body[1] = VERSION;
    body[2] = crc >> 8;
    body[3] = crc & 0xff;
    body.set(message, 4);

    // COBS, between two 0x00
    const encoded = cobsEncode(body);
    const frame = new Uint8Array(encoded.length + 2);
    frame.set(encoded, 1);   // frame[0] and the last byte stay 0x00
    return frame;
}

// Console text is given by flushText() only after this long without any byte
// received (ms): a frame being received gets bytes all the time, a frame
// arrives in several pieces on a serial link, and its bytes may be 0x0a.
const TEXT_IDLE_MS = 100;

/**
 * Splits a byte stream into messages and text. Feed it the received bytes;
 * it calls onMessage(cborBytes) for each valid frame and onText(bytes) for
 * everything else.
 */
export class FrameParser {
    /**
     * onMessage(cborBytes) and onText(bytes) receive what feed() splits.
     */
    constructor(onMessage, onText) {
        this.onMessage = onMessage;
        this.onText = onText;
        this.pending = [];
        this.lastByteTime = 0;   // Date.now() of the last bytes fed
    }

    /**
     * Gives received bytes; every 0x00 ends a segment. 'now': the time they
     * arrived (Date.now(); given by the tests).
     */
    feed(bytes, now = Date.now()) {
        if (bytes.length > 0) {
            this.lastByteTime = now;
        }

        for (const byte of bytes) {
            if (byte !== 0) {
                this.pending.push(byte);
                continue;
            }

            this.flushSegment();
        }
    }

    /**
     * A segment between two 0x00: a frame if it decodes, text otherwise.
     */
    flushSegment() {
        // nothing between two 0x00 (the end of a frame and the start of the next)
        if (this.pending.length === 0) {
            return;
        }

        // take the pending bytes
        const segment = Uint8Array.from(this.pending);
        this.pending = [];

        // a frame, or text
        const message = decodeFrameBody(segment);
        if (message !== null) {
            this.onMessage(message);
        } else {
            this.onText(segment);
        }
    }

    /**
     * Console text has no final 0x00: call this regularly; once the link has
     * been idle for TEXT_IDLE_MS, the pending bytes are given as text if they
     * end a line. Not before: they may be the first piece of a frame whose
     * last byte so far happens to be 0x0a. 'now': Date.now() (given by the
     * tests).
     */
    flushText(now = Date.now()) {
        const isIdle = now - this.lastByteTime >= TEXT_IDLE_MS;
        const endsLine = this.pending.length > 0 && this.pending[this.pending.length - 1] === 0x0a;
        if (isIdle && endsLine) {
            const segment = Uint8Array.from(this.pending);
            this.pending = [];
            this.onText(segment);
        }
    }
}

/**
 * COBS segment -> message bytes, or null if it is not a valid frame.
 */
export function decodeFrameBody(segment) {
    // COBS, then MAGIC and VERSION
    const body = cobsDecode(segment);
    const isNotFrame = body === null || body.length < 4 || body[0] !== MAGIC || body[1] !== VERSION;
    if (isNotFrame) {
        return null;
    }

    // the CRC must match the message
    const message = body.subarray(4);
    const crc = (body[2] << 8) | body[3];
    const crcMatches = crc16(message) === crc;
    return crcMatches ? message : null;
}
