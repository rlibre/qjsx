/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Fixture of tests/prune.test.js: imported by relay.js, which re-exports two
// names by an export clause; only 'relayed' reaches the program.
export function relayed() {
    return "relayed";
}

// re-exported by relay.js, imported by nobody: left out
export function notRelayed() {
    return "not relayed";
}

// imported by relay.js, which does not use them: left out
export function firstUnused() {
    return "first";
}

export function lastUnused() {
    return "last";
}

// imported as default by relay.js, unused there: kept (a default import
// cannot be left out)
export default function () {
    return "default of relayed";
}
