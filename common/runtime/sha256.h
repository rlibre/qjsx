/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// SHA-256 (FIPS 180-4), shared by the crypto module and the device agent.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace crypto {

// Use: update() any number of times, then finish() once (the object is not
// reset; make a new one for the next hash).
struct Sha256 {
    uint32_t        state[8];   // current hash value (H0..H7)
    uint64_t        length;     // bytes processed
    uint8_t         block[64];  // bytes of the block being filled
    size_t          blockSize;  // bytes used in block (< 64)

    /**
     * Initial hash value of FIPS 180-4, nothing processed.
     */
                    Sha256();

    /**
     * 32-bit right rotation (0 < count < 32).
     */
    static uint32_t rotateRight(uint32_t value, int count);

    /**
     * Processes one 64-byte block into 'state' (FIPS 180-4, 6.2.2).
     */
    void            compress(const uint8_t *data);

    /**
     * Adds bytes to the message. A partial block waits for the next call.
     */
    void            update(const uint8_t *data, size_t size);

    /**
     * Writes the 32-byte digest. Once only: the object is not reset.
     */
    void            finish(uint8_t digest[32]);
};

} // namespace crypto
