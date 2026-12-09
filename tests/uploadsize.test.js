/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// UPLOAD_BEGIN with a size no device can hold (more than 4 GB): refused at
// once, in flash and in RAM, and the agent still answers. On a 32-bit board
// the size was cut to its low 32 bits (2^32 + 100 became 100); the desktop
// agent tried to allocate it. Runs against the desktop agent or a board.
//
//   qjsx run -A tests/uploadsize.test.js <target>
import { sha256 } from "sys/crypto";
import { bytecodeVersion } from "sys/compiler";
import { Device } from "qjsx:device";
import { KIND, KEY } from "qjsx:protocol";
import { check, rejects, report } from "./assert.js";

const TARGET = process.argv[2];
// the low 32 bits of this size are 100: the bytes a 32-bit board expected
const TOO_LARGE = 2 ** 32 + 100;
const bytes = new Uint8Array(100);

// Sends UPLOAD_BEGIN for 'size' bytes (to RAM when 'toRam').
function beginUpload(device, size, toRam) {
    const payload = {
        [KEY.SIZE]: size, [KEY.SHA256]: sha256(bytes), [KEY.BUILD_ID]: "too-large", [KEY.BYTECODE]: bytecodeVersion,
    };
    if (toRam) {
        payload[KEY.VOLATILE] = true;
    }

    return device.request(KIND.UPLOAD_BEGIN, payload, { attempts: 1 });
}

const device = await Device.open(TARGET);
await device.hello();

await rejects(beginUpload(device, TOO_LARGE, false), /too large/, "a size of more than 4 GB is refused (flash)");
await rejects(beginUpload(device, TOO_LARGE, true), /too large/, "a size of more than 4 GB is refused (RAM)");

// nothing was started: the 100 bytes of the cut size are not taken
await rejects(device.request(KIND.UPLOAD_CHUNK, { [KEY.OFFSET]: 0, [KEY.DATA]: bytes }), /no upload in progress/,
              "no upload was started");

const info = await device.request(KIND.INFO);
check(info.size > 0, "the agent still answers");

device.close();
report("uploadsize");
