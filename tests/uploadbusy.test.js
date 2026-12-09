/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// An upload to the slot the running program still uses is refused with its
// real reason, not "cannot store a package of this size". A board keeps two
// package slots and runs the installed one in place: a program runs from slot
// A, a "deploy --no-run" installs another package in slot B, the next upload
// needs slot A, still used. BOARD ONLY: the desktop agent and the twin have no
// slots (they accept every upload). Leaves the board with tests/fixtures/forever
// installed, stopped.
//
//   qjsx run -A tests/uploadbusy.test.js <target of a board>
import * as fs from "sys/fs";
import { build } from "qjsx:build";
import { Device } from "qjsx:device";
import { upload } from "qjsx:deploy";
import { KIND, KEY } from "qjsx:protocol";
import { check, equal, rejects, report } from "./assert.js";

const TARGET = process.argv[2];
const FOREVER = "tests/fixtures/forever";
const EXITING = "tests/fixtures/exiting";
const START_DELAY = 500;

// Builds 'project'; returns the bytes of its package.
function packageOf(project) {
    fs.rmSync(`${project}/build`, { recursive: true, force: true });
    return fs.readFileSync(build(project).file);
}

const forever = packageOf(FOREVER);
const exiting = packageOf(EXITING);

const device = await Device.open(TARGET);
await device.hello();
await device.request(KIND.STOP);

// a program that never ends runs from its slot
await upload(device, forever);
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, START_DELAY));
equal((await device.request(KIND.INFO)).get(KEY.RUNNING), true, "the program runs");

// another package installed in the other slot, without running it
await upload(device, exiting);
equal((await device.request(KIND.INFO)).get(KEY.RUNNING), true, "the program still runs after an upload without RUN");

// the next upload needs the slot the program runs from: refused with the reason
await rejects(upload(device, forever), /still runs/, "an upload to the slot of the running program says why it is refused");

// once the program is stopped, the slot is free again
await device.request(KIND.STOP);
await new Promise(resolve => setTimeout(resolve, START_DELAY));
let accepted = true;
try {
    await upload(device, forever);
} catch (error) {
    accepted = false;
}

check(accepted, "after a stop, the same upload is accepted");

device.close();
fs.rmSync(`${FOREVER}/build`, { recursive: true, force: true });
fs.rmSync(`${EXITING}/build`, { recursive: true, force: true });
report("uploadbusy");
