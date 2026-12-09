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
import { crc16ccitt } from "sys/crypto";

// ### Constants ###############################################################

export const MAGIC = 0xe5;   // first byte of a frame's body
export const VERSION = 1;    // version of the framing
const HEADER_SIZE = 4;       // MAGIC, VERSION, CRC-16: before the message

// Console text is given by flushText() only after this long without any byte
// received (ms): a frame being received gets bytes all the time, a frame
// arrives in several pieces on a serial link, and its bytes may be 0x0a.
const TEXT_IDLE_MS = 100;

// #############################################################################

/**
 * 'data' encoded in COBS (Consistent Overhead Byte Stuffing): the same bytes
 * without any 0x00, the 0x00 delimiters not included.
 */
export function cobsEncode(data) {
    // worst case: one code byte per 254 data bytes, plus the first one
    const output = new Uint8Array(data.length + Math.ceil(data.length / 254) + 1);
    let codeIndex = 0;   // where the code of the current block goes
    let write = 1;       // where the next byte goes
    let code = 1;        // 1 + the bytes of the current block so far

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
 * The bytes that 'data' (COBS, without the 0x00 delimiters) encodes; null
 * if it is not valid COBS.
 */
export function cobsDecode(data) {
    const output = new Uint8Array(data.length);
    let read = 0;    // the next byte of 'data'
    let write = 0;   // where the next decoded byte goes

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
    const crc = crc16ccitt(message);
    const body = new Uint8Array(HEADER_SIZE + message.length);
    body[0] = MAGIC;
    body[1] = VERSION;
    body[2] = crc >> 8;
    body[3] = crc & 0xff;
    body.set(message, HEADER_SIZE);

    // COBS, between two 0x00
    const encoded = cobsEncode(body);
    const frame = new Uint8Array(encoded.length + 2);
    frame.set(encoded, 1);   // frame[0] and the last byte stay 0x00
    return frame;
}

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
        this.onMessage = onMessage;   // gets the CBOR bytes of each valid frame
        this.onText = onText;         // gets the bytes that are not a frame
        this.pending = [];            // bytes since the last 0x00
        this.lastByteTime = 0;        // Date.now() of the last bytes fed
    }

    /**
     * Gives received bytes; every 0x00 ends a segment. 'now': the time they
     * arrived (Date.now() by default).
     */
    feed(bytes, now = Date.now()) {
        // the link is not idle any more
        if (bytes.length > 0) {
            this.lastByteTime = now;
        }

        for (const byte of bytes) {
            // a byte of the segment being received
            if (byte !== 0) {
                this.pending.push(byte);
                continue;
            }

            // a 0x00: the segment ends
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
     * last byte so far happens to be 0x0a. 'now': Date.now() by default.
     */
    flushText(now = Date.now()) {
        // idle long enough, and the pending bytes end a line: they are text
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
    const isNotFrame = body === null || body.length < HEADER_SIZE || body[0] !== MAGIC || body[1] !== VERSION;
    if (isNotFrame) {
        return null;
    }

    // the CRC must match the message
    const message = body.subarray(HEADER_SIZE);
    const crc = (body[2] << 8) | body[3];
    const crcMatches = crc16ccitt(message) === crc;
    return crcMatches ? message : null;
}
