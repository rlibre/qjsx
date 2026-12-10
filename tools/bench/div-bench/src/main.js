/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The division of two integers (engine change AL): divisions that fall exact,
// divisions that do not, and for each the same loop without the division (its
// control). The remainder of two integers (engine change AM): a positive and
// a negative dividend, and their control. Three rounds, the time of each test.
//
// On a board the default count of turns takes a fraction of a second a test.
// On a PC give more turns: TURNS=20000000 qjsx run src/main.js

// ### Constants ##################################################################

// turns of each loop
const TURNS = Number(process.env.TURNS ?? 200000);

// rounds of the whole set of tests
const ROUNDS = 3;

// ### Tests ######################################################################

/**
 * Control of exact(): the same loop, the multiplication without the division.
 */
function exactControl() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = i * 4;
    }

    return last;
}

/**
 * Divisions that fall exact: (i * 4) / 4 is i.
 */
function exact() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = (i * 4) / 4;
    }

    return last;
}

/**
 * Control of inexact(): the same loop, without the division.
 */
function inexactControl() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = i * 4 + 1;
    }

    return last;
}

/**
 * Divisions that do not fall exact: (i * 4 + 1) / 4 is i + 0.25.
 */
function inexact() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = (i * 4 + 1) / 4;
    }

    return last;
}

/**
 * Control of the remainders: the same loop, the subtraction without the remainder.
 */
function remainderControl() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = 7 - i;
    }

    return last;
}

/**
 * Remainders of a positive dividend: (i + 7) % 7.
 */
function remainderPositive() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = (i + 7) % 7;
    }

    return last;
}

/**
 * Remainders of a negative dividend: (7 - i) % 7, negative from i = 8.
 */
function remainderNegative() {
    let last = 0;

    for (let i = 1; i <= TURNS; i++) {
        last = (7 - i) % 7;
    }

    return last;
}

// ### Measure ####################################################################

/**
 * Runs 'run' once and prints its time and its result.
 */
function timeIt(name, run) {
    const start = Date.now();
    const result = run();
    const ms = Date.now() - start;

    console.log(`${name}: ${ms} ms (${result})`);
}

console.log(`div-bench: ${TURNS} turns a test`);

for (let round = 1; round <= ROUNDS; round++) {
    console.log(`round ${round}`);
    timeIt("exact, control", exactControl);
    timeIt("exact", exact);
    timeIt("inexact, control", inexactControl);
    timeIt("inexact", inexact);
    timeIt("remainder, control", remainderControl);
    timeIt("remainder, positive", remainderPositive);
    timeIt("remainder, negative", remainderNegative);
}

console.log("div-bench: done");
