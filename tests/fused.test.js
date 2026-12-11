/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The fused opcodes (engine change AP, compiler/fuse.c): the test of an index
// loop ('i < list.length' then a jump) and a comparison followed by a jump
// must give exactly what the instructions they replace gave, on every kind
// of value: arrays, strings, objects with a 'length', getters that throw,
// NaN, -0, loose equality, an array growing inside its loop.
// Run with: bin/Release/qjsx run tests/fused.test.js
import { equal, throws, report } from "./assert.js";

// ### The test of an index loop ###############################################

/**
 * The number of turns of an index loop over 'list' (a parameter: the loop
 * test reads an argument).
 */
function turnsOf(list) {
    let count = 0;

    for (let i = 0; i < list.length; i++) {
        count++;
    }

    return count;
}

/**
 * The same loop over a local variable (the loop test reads a local).
 */
function turnsOfLocal(source) {
    const list = source;
    let count = 0;

    for (let i = 0; i < list.length; i++) {
        count++;
    }

    return count;
}

equal(turnsOf([1, 2, 3]), 3, "array");
equal(turnsOf([]), 0, "empty array");
equal(turnsOfLocal([1, 2, 3, 4]), 4, "array in a local variable");
equal(turnsOf("abcd"), 4, "string");
equal(turnsOf({ length: 2 }), 2, "object with a length");
equal(turnsOf({ length: 2.5 }), 3, "length with a fraction");
equal(turnsOf({ length: "3" }), 3, "length as a string");
equal(turnsOf(new Uint8Array(5)), 5, "typed array");
equal(turnsOf([1, , 3]), 3, "array with a hole");

const sparse = [];
sparse[4] = 1;
equal(turnsOf(sparse), 5, "sparse array");

let reads = 0;
const counted = {
    get length() {
        reads++;
        return 3;
    },
};
equal(turnsOf(counted), 3, "length from a getter");
equal(reads, 4, "the getter read at each test");

throws(() => {
    turnsOf({
        get length() {
            throw new Error("no length");
        },
    });
}, /no length/, "a getter that throws");

throws(() => {
    turnsOf(null);
}, /^TypeError/, "null has no length");

/**
 * An array that grows inside its own loop: the length is read at each turn.
 */
function growing() {
    const list = [1, 2, 3];
    let turns = 0;

    for (let i = 0; i < list.length; i++) {
        if (list.length < 6) {
            list.push(0);
        }
        turns++;
    }

    return turns;
}

equal(growing(), 6, "array growing inside its loop");

// ### A comparison then a jump ################################################

/**
 * Which comparisons of a and b are true, one letter each.
 */
function kinds(a, b) {
    let bits = "";

    if (a < b) {
        bits += "a";
    }
    if (a <= b) {
        bits += "b";
    }
    if (a > b) {
        bits += "c";
    }
    if (a >= b) {
        bits += "d";
    }
    if (a == b) {
        bits += "e";
    }
    if (a != b) {
        bits += "f";
    }
    if (a === b) {
        bits += "g";
    }
    if (a !== b) {
        bits += "h";
    }

    return bits;
}

const object = {};

equal(kinds(1, 2), "abfh", "integers, less");
equal(kinds(2, 2), "bdeg", "integers, equal");
equal(kinds(3, 2), "cdfh", "integers, greater");
equal(kinds(-5, 5), "abfh", "negative integer");
equal(kinds(1.5, 1.25), "cdfh", "floats");
equal(kinds(1, 1.0), "bdeg", "integer and float");
equal(kinds("a", "b"), "abfh", "strings");
equal(kinds(NaN, NaN), "fh", "NaN");
equal(kinds(1, "1"), "bdeh", "loose equality");
equal(kinds(null, undefined), "eh", "null and undefined");
equal(kinds(-0, 0), "bdeg", "-0 and +0");
equal(kinds(object, object), "bdeg", "the same object");
equal(kinds(2147483647, -2147483648), "cdfh", "the largest integers");

throws(() => {
    kinds(1n, Symbol("s"));
}, /^TypeError/, "a symbol cannot be compared");

report();
