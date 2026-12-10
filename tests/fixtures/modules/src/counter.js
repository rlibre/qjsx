/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A counter whose module and times.js import each other (a cycle).
import { tenTimes } from "./times.js";

export let counter = 1;

/**
 * Adds one to the counter, returns ten times its new value.
 */
export function bump() {
    counter++;
    return tenTimes();
}
