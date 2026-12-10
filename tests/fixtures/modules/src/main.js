/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Modules linked in every way, run from the sources and from the package:
// the outputs must be the same. A package frees the tables of its modules
// once it has started (engine change AK): what runs later (the timer) must
// still see the bindings. Checked by tests/run-tests.sh.
import * as all from "./all.js";
import { counter, bump } from "./counter.js";
import { late } from "./late.js";

// at the start: a namespace made of export * and a renamed re-export, and a
// module with a top-level await
console.log(all.NAME, Object.keys(all).sort().join(","), late);
console.log(bump(), counter, all.increment(), counter);

// later, once the package has started: the live bindings still work
setTimeout(() => {
    console.log("later", bump(), counter, all.tenTimes());
}, 10);
