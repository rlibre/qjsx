/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The fixes of engine change AB (doc/engine-changes.md): defects of QuickJS
// 2026-06-04 fixed upstream until 2026-11-28 or found by PrimJS, each shown
// by the JS that showed it. The ones reached only when memory runs out
// (Promise.withResolvers, build_backtrace, \p{Script}, a jsbind method made
// on first read, the RegExp compiler) are not played here. On a 32-bit
// device (process.platform esp32, rp2350, imxrt1062), the sizes that wrapped
// around are played too: on the PC they would allocate gigabytes.
//
//   qjsx run tests/upstream.test.js
//
// On a board: copy it with assert.js and fixtures/upstream/ into a project
// and `qjsx deploy <package> --ram --monitor --until-exit` (passed on the
// Open Nextion, 2026-12-07). The parser fixes are left out there: no
// compiler on a board (new Function throws).
import { check, equal, throws, report } from "./assert.js";
import { first, second, third } from "./fixtures/upstream/exports.js";

const IS_DEVICE = ["esp32", "rp2350", "imxrt1062"].includes(process.platform);

// Links of the chains that overflow the native stack: 200000 on the PC (a
// stack of megabytes); a board runs out of memory before that, and its stack
// of a few tens of KB overflows far earlier.
const CHAIN = IS_DEVICE ? 20000 : 200000;

// ### memory safety reachable from JS ##########################################

// a length-tracking view of a buffer that shrank: its length of now
{
    const buffer = new ArrayBuffer(4096, { maxByteLength: 4096 });
    const view = new Uint8Array(buffer);
    buffer.resize(16);
    crypto.getRandomValues(view);
    equal(view.length, 16, "a view of a shrunk buffer: crypto.getRandomValues writes its 16 bytes, not 4096");
}

// a chain of built-in iterators: a stack overflow thrown, no crash
{
    let iterator = [1, 2, 3].values();
    for (let i = 0; i < CHAIN; i++) {
        iterator = iterator.drop(0);
    }
    throws(() => iterator.next(), /stack/i, `a chain of ${CHAIN} iterator helpers: a stack overflow error`);
}

// a chain of bound functions in instanceof: an error, no crash
{
    let bound = function () {};
    for (let i = 0; i < CHAIN; i++) {
        bound = bound.bind(null);
        // its name reset: each bind names it "bound " + the name it binds
        Object.defineProperty(bound, "name", { value: "" });
    }
    throws(() => ({}) instanceof bound, /stack/i, `instanceof through ${CHAIN} bound functions: a stack overflow error`);
}

// JSON.stringify with a rope string as its space
{
    const space = "x".repeat(600) + "y".repeat(600);
    equal(JSON.stringify({ a: 1 }, null, space), '{\nxxxxxxxxxx"a": 1\n}', "JSON.stringify: a concatenated space gives its first 10 characters");
}

// a reentrant next() of an array iterator through a Proxy
{
    let isFirst = true;
    let iterator;
    const proxy = new Proxy([], {
        get(target, key) {
            if (key === "length" && isFirst) {
                isFirst = false;
                iterator.next();
            }
            return 0;
        },
    });
    iterator = [].values.call(proxy);
    const result = iterator.next();
    check(result.done === true, "an array iterator ended by a reentrant next(): done, nothing freed in use");
}

// the iterator of a dense array reads it directly (no reference held): the
// same steps as through the guarded path
{
    equal([...["a", "b"].keys()].join(), "0,1", "keys() of a dense array");
    equal(JSON.stringify([...["a", "b"].entries()]), '[[0,"a"],[1,"b"]]', "entries() of a dense array");

    // grows and shrinks while iterated
    const growing = [1, 2];
    const seenGrowing = [];
    for (const value of growing) {
        seenGrowing.push(value);
        if (value < 4) {
            growing.push(value + 2);
        }
    }
    equal(seenGrowing.join(), "1,2,3,4,5", "an array that grows while iterated: the elements added are seen");

    const shrinking = [1, 2, 3, 4];
    const seenShrinking = [];
    for (const value of shrinking) {
        seenShrinking.push(value);
        shrinking.pop();
    }
    equal(seenShrinking.join(), "1,2", "an array that shrinks while iterated: stops at its new end");

    // holes past its elements (a longer length): read through the prototype
    const holes = [1];
    holes.length = 3;
    Object.defineProperty(Array.prototype, 2, { get: () => "from the prototype", configurable: true });
    const seenHoles = [...holes];
    delete Array.prototype[2];
    equal(JSON.stringify(seenHoles), '[1,null,"from the prototype"]', "holes after the elements: undefined, then a getter of the prototype");

    // no longer dense in the middle of the iteration
    const sparse = [1, 2, 3];
    const seenSparse = [];
    for (const value of sparse) {
        seenSparse.push(value);
        if (value === 1) {
            sparse[100] = 4;
            sparse.length = 3;
        }
    }
    equal(seenSparse.join(), "1,2,3", "an array made sparse while iterated: the same elements");
}

// sizes that wrapped around on 32 bits
if (IS_DEVICE) {
    throws(() => Array.prototype.toReversed.call({ length: 2 ** 29 + 1 }), /memory|length/i, "toReversed of a length of 2^29 + 1: out of memory, no heap overflow");
    const keys = new Proxy({}, { ownKeys: () => ({ length: 2 ** 29 + 1 }) });
    throws(() => Object.keys(keys), /memory|length/i, "ownKeys of a length of 2^29 + 1: out of memory, no heap overflow");
}

// ### wrong results #############################################################

// a class element after a line break following get / static (the compiler:
// on the PC only)
if (!IS_DEVICE) {
    const getter = new Function("return class { get\n value() { return 1; } }")();
    equal(new getter().value, 1, "class { get <line break> value() }: a getter");
    const statics = new Function("return class { static\n make() { return 2; } }")();
    equal(statics.make(), 2, "class { static <line break> make() }: a static method");
}

// the spread of a string
equal(JSON.stringify({ ..."ab" }), '{"0":"a","1":"b"}', '{..."ab"} has the characters');

// exports by destructuring
equal(`${first},${second},${third}`, "1,2,3", "export const [a, b] = ... and export const { c } = ... are exported");

// a negative BigInt against a negative float
equal(-0.5 < -1n, false, "-0.5 < -1n is false");
equal(-1n > -0.5, false, "-1n > -0.5 is false");
equal(-2147483648 < -1n, true, "-2147483648 < -1n is true");

// an array of holes truncated, then written past the end
{
    const array = [0, 1, 2, 3, 4, 5, 6, 7];
    array[10] = 1;
    array.length = 0;
    array[10] = 2;
    equal(array.length, 11, "a sparse array truncated then written: its length");
    equal(array.toString(), ",,,,,,,,,,2", "... and its elements");
}

// {length: -1} is an empty array-like
equal(Array.prototype.values.call({ length: -1 }).next().done, true, "the iterator of {length: -1} is empty (was 2^32 - 1 steps)");

// includes / indexOf do not search what fromIndex's valueOf added
{
    let array = [4, 2, null];
    equal(array.indexOf(1.25, { valueOf() { array.push(1.25); return 0; } }), -1, "indexOf: an element added by fromIndex is not found");
    array = [4, 2, null];
    equal(array.includes(1.25, { valueOf() { array.push(1.25); return 0; } }), false, "includes: the same");
}

report("upstream");
