/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// BigInt.asUintN and BigInt.asIntN (engine change AA): each compared with
// the modular arithmetic they are defined by, for short and long values,
// positive and negative, at widths around the limbs (32 and 64 bits: a
// device has limbs of 32 bits, the PC of 64), plus the cases of upstream
// issue #557 and a width past the largest BigInt.
//
//   qjsx run tests/bigint.test.js
import { check, equal, throws, report } from "./assert.js";

/** asUintN by definition: a modulo 2^bits, in 0 .. 2^bits - 1. */
function unsignedOf(bits, value) {
    const span = 1n << BigInt(bits);
    return ((value % span) + span) % span;
}

/** asIntN by definition: the same, then the upper half taken as negative. */
function signedOf(bits, value) {
    const span = 1n << BigInt(bits);
    const unsigned = unsignedOf(bits, value);
    return unsigned >= span / 2n ? unsigned - span : unsigned;
}

// the values: around 0, the limbs, and long ones of both signs
const VALUES = [0n, 1n, -1n, 2n, -2n, 255n, -256n, 1n << 31n, -(1n << 31n), (1n << 32n) - 1n, 1n << 32n,
    -(1n << 32n), 1n << 63n, -(1n << 63n), (1n << 64n) - 1n, 1n << 64n, -(1n << 64n), (1n << 64n) + (1n << 63n),
    -((1n << 100n) + 12345n), (1n << 130n) - 7n, -(1n << 130n), 0x123456789abcdef0123456789abcdefn];
const WIDTHS = [1, 7, 8, 31, 32, 33, 63, 64, 65, 96, 127, 128, 129, 200];

// every value at every width, against the definitions
let wrongUnsigned = 0;
let wrongSigned = 0;
for (const value of VALUES) {
    for (const bits of WIDTHS) {
        if (BigInt.asUintN(bits, value) !== unsignedOf(bits, value)) {
            wrongUnsigned++;
            console.log(`asUintN(${bits}, ${value}) = ${BigInt.asUintN(bits, value)}, expected ${unsignedOf(bits, value)}`);
        }
        if (BigInt.asIntN(bits, value) !== signedOf(bits, value)) {
            wrongSigned++;
            console.log(`asIntN(${bits}, ${value}) = ${BigInt.asIntN(bits, value)}, expected ${signedOf(bits, value)}`);
        }
    }
}
const cases = VALUES.length * WIDTHS.length;
equal(wrongUnsigned, 0, `asUintN: ${cases} values and widths as the modular arithmetic`);
equal(wrongSigned, 0, `asIntN: ${cases} values and widths as the modular arithmetic`);

// the cases of upstream issue #557
equal(BigInt.asUintN(64, -1n), 18446744073709551615n, "asUintN(64, -1n) is 2^64 - 1 (was -1n)");
equal(BigInt.asUintN(64, 2n ** 63n), 9223372036854775808n, "asUintN(64, 2^63) is 2^63");
equal(BigInt.asUintN(64, 2n ** 64n - 1n), 18446744073709551615n, "asUintN(64, 2^64 - 1) is itself");
equal(BigInt.asUintN(64, -(1n << 64n)), 0n, "asUintN(64, -2^64) is 0");

// width 0, and a width past the largest BigInt for a negative value
equal(BigInt.asUintN(0, -5n), 0n, "asUintN(0, x) is 0");
equal(BigInt.asIntN(0, 5n), 0n, "asIntN(0, x) is 0");
equal(BigInt.asIntN(1 << 30, -5n), -5n, "asIntN at a huge width: the value itself");
equal(BigInt.asUintN(1 << 30, 5n), 5n, "asUintN at a huge width of a positive value: itself");
throws(() => BigInt.asUintN(1 << 30, -5n), /too large/, "asUintN at a huge width of a negative value: a RangeError, not a crash");

check(typeof BigInt.asUintN(8, 300n) === "bigint", "the result is a BigInt");

report("bigint");
