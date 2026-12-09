/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// CRC-16/CCITT-FALSE (the frames of the agent's link) and CRC-32 (zip, PNG,
// Ethernet), for the frames and the crypto module. Same use as Sha256
// (sha256.h): update() any number of times, then value(). A computation may
// start from a previous value, to go on over more bytes.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace crypto {

// One CRC-16/CCITT-FALSE computation: polynomial 0x1021, initial value 0xffff,
// no reflection, no final xor. Check value: "123456789" gives 0x29b1.
class Crc16Ccitt {
public:
    /**
     * A computation that starts at 'start': 0xffff for a new one, a previous
     * value() to go on.
     */
    explicit Crc16Ccitt(uint16_t start = 0xffff);

    /**
     * Adds 'size' bytes of 'data'.
     */
    void     update(const uint8_t *data, size_t size);

    /**
     * The CRC of the bytes added so far.
     */
    uint16_t value() const;

private:
    uint16_t _crc;   // running value
};

// One CRC-32 computation, as zip, PNG and Node's zlib.crc32() compute it.
// Check value: "123456789" gives 0xcbf43926.
class Crc32 {
public:
    /**
     * A computation that goes on from 'previous': 0 for a new one, a
     * previous value() to go on (as the 'value' argument of zlib.crc32()).
     */
    explicit Crc32(uint32_t previous = 0);

    /**
     * Adds 'size' bytes of 'data'.
     */
    void     update(const uint8_t *data, size_t size);

    /**
     * The CRC of the bytes added so far.
     */
    uint32_t value() const;

private:
    uint32_t _crc;   // running value, inverted (the CRC is value())
};

} // namespace crypto
