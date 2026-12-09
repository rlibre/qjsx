/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// SHA-1 (FIPS 180-4), for the crypto module. Broken for signatures: only for
// what a protocol imposes (the WebSocket handshake, Sec-WebSocket-Accept).
// Same use as Sha256 (sha256.h): update() any number of times, then finish()
// once.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace crypto {

// One SHA-1 computation (see the top of this file).
struct Sha1 {
    uint32_t        state[5];   // current hash value (H0..H4)
    uint64_t        length;     // bytes processed
    uint8_t         block[64];  // bytes of the block being filled
    size_t          blockSize;  // bytes used in block (< 64)

    /**
     * Initial hash value of FIPS 180-4, nothing processed.
     */
                    Sha1();

    /**
     * 32-bit left rotation (0 < count < 32).
     */
    static uint32_t rotateLeft(uint32_t value, int count);

    /**
     * Processes one 64-byte block into 'state' (FIPS 180-4, 6.1.3: the
     * message schedule kept in 16 words, 64 bytes of stack, not 80).
     */
    void            compress(const uint8_t *data);

    /**
     * Adds bytes to the message. A partial block waits for the next call.
     */
    void            update(const uint8_t *data, size_t size);

    /**
     * Writes the 20-byte digest. Once only: the object is not reset.
     */
    void            finish(uint8_t digest[20]);
};

} // namespace crypto
