/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

import { all } from "./many.js";

// time of one run of 'run', printed with its result
function timeIt(name, run) {
    const start = Date.now();
    const result = run();
    const ms = Date.now() - start;
    console.log(`${name}: ${ms} ms (${result})`);
}

// 1. one closure made again and again: its tables stay in the cache
function hot() {
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
        const k = i & 7;
        const add = function (x) {
            return x + k;
        };
        sum += add(1);
    }
    return sum;
}

// 2. a loop whose variable is captured: closed at each turn
function loopLet() {
    let sum = 0;
    for (let round = 0; round < 300; round++) {
        const fns = [];
        for (let i = 0; i < 50; i++) {
            fns.push(function () {
                return i;
            });
        }
        sum += fns[49]();
    }
    return sum;
}

// 3. many different closures: their tables spread in flash
function cold() {
    let sum = 0;
    for (let round = 0; round < 30; round++) {
        for (const make of all) {
            sum += make(round, 1)();
        }
    }
    return sum;
}

// 4. arrays handled with callbacks made in the loop
function callbacks() {
    const values = [];
    for (let i = 0; i < 100; i++) {
        values.push(i);
    }

    let sum = 0;
    for (let round = 0; round < 300; round++) {
        const factor = round & 3;
        const doubled = values.map(function (value) {
            return value * factor;
        });
        const kept = doubled.filter(function (value) {
            return value > 50;
        });
        sum += kept.length;
    }
    return sum;
}

for (let pass = 0; pass < 3; pass++) {
    timeIt("hot", hot);
    timeIt("loopLet", loopLet);
    timeIt("cold", cold);
    timeIt("callbacks", callbacks);
}
