/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The other half of the cycle with counter.js.
import { counter } from "./counter.js";

export const NAME = "times";

/**
 * Ten times the counter, read through the live binding.
 */
export function tenTimes() {
    return counter * 10;
}
