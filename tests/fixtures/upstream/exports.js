/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Exports by destructuring (tests/upstream.test.js, engine change AB:
// upstream ef661c3 exported nothing for them).
export const [first, second] = [1, 2];
export const { third } = { third: 3 };
