/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * Hash functions: SHA-256, and SHA-1 for the protocols that impose it; random
 * bytes; checksums: CRC-32 and CRC-16/CCITT-FALSE.
 *
 * Not Node's `crypto`: plain functions that return the digest as bytes.
 * Base64 is not here: the engine has the standard
 * `Uint8Array.prototype.toBase64()`, `toHex()` and `Uint8Array.fromBase64()`.
 *
 * @example
 * import { sha256 } from "sys/crypto";
 * const hex = sha256("hello").toHex();
 *
 * @compatibility
 * | PC | ESP32 | RP2350 | i.MX RT1062 | Twin |
 * |---|---|---|---|---|
 * | ✓ | ✓ | ✓ | ✓ | ✓ |
 *
 * @module sys/crypto
 */
declare module "sys/crypto" {
    /**
     * Data to hash: a string (hashed as its UTF-8 bytes), any typed array (its
     * own bytes) or an ArrayBuffer. A DataView or an array of numbers is
     * refused.
     */
    export type HashData = string | ArrayBuffer | Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float16Array | Float32Array | Float64Array | BigInt64Array | BigUint64Array;

    /**
     * The SHA-256 digest of `data`, in a new 32-byte Uint8Array.
     *
     * @throws TypeError if `data` is neither a string nor bytes.
     */
    export function sha256(data: HashData): Uint8Array;

    /**
     * The SHA-1 digest of `data`, in a new 20-byte Uint8Array. SHA-1 is
     * broken: use it only where a protocol requires it (the WebSocket
     * handshake...), else {@link sha256}.
     *
     * @throws TypeError if `data` is neither a string nor bytes.
     */
    export function sha1(data: HashData): Uint8Array;

    /**
     * A new Uint8Array of `size` random bytes, as Node's `crypto.randomBytes`
     * but synchronous only (no callback). Same source as the global
     * `crypto.getRandomValues()`: cryptographic quality, except in a digital
     * twin with `"randomSeed"`, where the sequence is reproducible.
     *
     * @param size the number of bytes, 0 to 2147483647.
     * @throws RangeError for a size out of that range; a size too large for
     *   the memory throws as any allocation does.
     */
    export function randomBytes(size: number): Uint8Array;

    /**
     * The CRC-32 of `data`, as zip, PNG and Node's `zlib.crc32()` compute it:
     * an unsigned 32-bit number. Check value: `crc32("123456789")` is
     * `0xcbf43926`.
     *
     * @param value a previous result, to go on over more bytes:
     *   `crc32(b, crc32(a))` equals the CRC of `a` followed by `b`. Absent: a
     *   new CRC.
     * @throws TypeError if `data` is neither a string nor bytes.
     * @throws RangeError if `value` is not an integer of 0 to 0xffffffff.
     */
    export function crc32(data: HashData, value?: number): number;

    /**
     * The CRC-16/CCITT-FALSE of `data` (polynomial 0x1021, initial value
     * 0xffff, not reflected, no final xor), an unsigned 16-bit number. Check
     * value: `crc16ccitt("123456789")` is `0x29b1`. Other CRC-16 (Modbus,
     * XMODEM, X.25...) give other values.
     *
     * @param value a previous result, to go on over more bytes:
     *   `crc16ccitt(b, crc16ccitt(a))` equals the CRC of `a` followed by
     *   `b`. Absent: a new CRC.
     * @throws TypeError if `data` is neither a string nor bytes.
     * @throws RangeError if `value` is not an integer of 0 to 0xffff.
     */
    export function crc16ccitt(data: HashData, value?: number): number;
}
