/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Strings read as numbers, around the short integers that engine change AJ
// (doc/engine-changes.md) reads without js_atod(): the limit of 15 digits,
// int32 or double, -0, and the strings that must keep the path of before
// (fraction, exponent, prefix, separator, BigInt suffix). The expected values
// are Node's.
//
//   qjsx run tests/numbers.test.js
import { equal, report } from "./assert.js";

// ### Number() ###################################################################

// short integers: int32 or double
equal(Number("0"), 0, "Number('0')");
equal(Number("42"), 42, "Number('42')");
equal(Number("-42"), -42, "Number('-42')");
equal(Number("+7"), 7, "Number('+7')");
equal(Number("007"), 7, "Number('007'): leading zeros");
equal(Number(" 12 "), 12, "Number(' 12 '): spaces around");
equal(Number("2147483647"), 2147483647, "Number: INT32_MAX");
equal(Number("2147483648"), 2147483648, "Number: INT32_MAX + 1, a double");
equal(Number("-2147483648"), -2147483648, "Number: INT32_MIN");
equal(Number("-2147483649"), -2147483649, "Number: INT32_MIN - 1, a double");

// -0 stays a double, +0 does not
equal(Number("-0"), -0, "Number('-0') is -0");
equal(Number("+0"), 0, "Number('+0') is +0");

// 15 digits: the last read without js_atod(); 16 and more: the path of before
equal(Number("999999999999999"), 999999999999999, "Number: 15 digits");
equal(Number("-999999999999999"), -999999999999999, "Number: 15 digits, negative");
equal(Number("1000000000000000"), 1000000000000000, "Number: 16 digits");
equal(Number("9007199254740993"), 9007199254740992, "Number: 2^53 + 1 rounded");
equal(Number("12345678901234567890"), 12345678901234567000, "Number: 20 digits");

// not decimal integers: unchanged
equal(Number("1.5"), 1.5, "Number('1.5')");
equal(Number("1e3"), 1000, "Number('1e3')");
equal(Number("0x10"), 16, "Number('0x10')");
equal(Number("1_000"), NaN, "Number('1_000'): no separator");
equal(Number("123n"), NaN, "Number('123n'): no suffix");
equal(Number("12abc"), NaN, "Number('12abc')");
equal(Number(""), 0, "Number('')");
equal(Number("-"), NaN, "Number('-')");

// ### parseInt(), parseFloat(), operators #######################################

equal(parseInt("12abc"), 12, "parseInt('12abc')");
equal(parseInt("-0"), -0, "parseInt('-0') is -0");
equal(parseInt("1e3"), 1, "parseInt('1e3')");
equal(parseInt("123", 10), 123, "parseInt('123', 10)");
equal(parseInt("0x10"), 16, "parseInt('0x10')");
equal(parseInt("1000000000000000"), 1000000000000000, "parseInt: 16 digits");
equal(parseFloat("42"), 42, "parseFloat('42')");
equal(parseFloat("1.5"), 1.5, "parseFloat('1.5')");
equal(+"17" * 2, 34, "+'17' * 2");
equal("5" - 2, 3, "'5' - 2");

// ### JSON.parse() ###############################################################

equal(JSON.parse("0"), 0, "JSON: 0");
equal(JSON.parse("-0"), -0, "JSON: -0");
equal(JSON.parse("42"), 42, "JSON: 42");
equal(JSON.parse("-42"), -42, "JSON: -42");
equal(JSON.parse("2147483648"), 2147483648, "JSON: INT32_MAX + 1");
equal(JSON.parse("999999999999999"), 999999999999999, "JSON: 15 digits");
equal(JSON.parse("9007199254740993"), 9007199254740992, "JSON: 2^53 + 1 rounded");
equal(JSON.parse("1.5"), 1.5, "JSON: 1.5");
equal(JSON.parse("1e3"), 1000, "JSON: 1e3");
equal(JSON.parse("10E-1"), 1, "JSON: 10E-1");
equal(JSON.stringify(JSON.parse("[1,-2,300000]")), "[1,-2,300000]", "JSON: an array of integers");

report("numbers");
