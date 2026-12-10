/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Drives the twin's page like a browser. Keeps the glass of the
// screen part from what it publishes, writes it as a BMP turned upright
// (rotation 90 of the program: 480 x 320), and plays fingers on the touch
// part in the PROGRAM's coordinates.
//   qjsx run -A tools/bench/twinshot.js <page port> <out prefix> step...
//   steps: shot:<name>  tap:<x>,<y>  drag:<x1>,<y1>,<x2>,<y2>  wait:<ms>
import * as fs from "sys/fs";
import { connect } from "qjsx:websocket";

// optional first argument "--glass=<width>x<height>" (default 320x480)
const glassArgument = process.argv[2].startsWith("--glass=") ? process.argv[2].slice(8).split("x").map(Number) : null;
const first = glassArgument === null ? 2 : 3;
const PORT = Number(process.argv[first]);
const PREFIX = process.argv[first + 1];
const STEPS = process.argv.slice(first + 2);
const GLASS_WIDTH = glassArgument?.[0] ?? 320;
const GLASS_HEIGHT = glassArgument?.[1] ?? 480;

const glass = new Uint8Array(GLASS_WIDTH * GLASS_HEIGHT * 2);

const socket = await connect({ port: PORT, path: "/ws", protocol: "messaging" });
socket.onMessage(text => {
    const message = JSON.parse(text);
    if (message.msg !== "twin.part.state" || message.params.id !== "screen") {
        return;
    }
    for (const rect of message.params.state.rects) {
        const pixels = Uint8Array.fromBase64(rect.pixels);
        for (let row = 0; row < rect.height; row++) {
            const from = row * rect.width * 2;
            glass.set(pixels.subarray(from, from + rect.width * 2), ((rect.y + row) * GLASS_WIDTH + rect.x) * 2);
        }
    }
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function send(msg, params) {
    socket.send(JSON.stringify({ msg, params }));
}

// program point (rotation 90) -> glass point
function toGlass(x, y) {
    return { x: GLASS_WIDTH - 1 - y, y: x, width: GLASS_WIDTH, height: GLASS_HEIGHT };
}

function touch(action, x, y) {
    send("twin.part.action", { id: "touch", action, args: x === undefined ? undefined : toGlass(x, y) });
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
});

function crc32(bytes) {
    let c = 0xffffffff;
    for (const byte of bytes) {
        c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) {
        out[4 + i] = type.charCodeAt(i);
    }
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

function writeBmp(name) {
    const width = GLASS_HEIGHT;
    const height = GLASS_WIDTH;
    const raw = new Uint8Array((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const out = y * (width * 3 + 1);
        raw[out] = 0;
        for (let x = 0; x < width; x++) {
            const g = toGlass(x, y);
            const offset = (g.y * GLASS_WIDTH + g.x) * 2;
            const pixel = (glass[offset] << 8) | glass[offset + 1];
            const r = (pixel >> 11) & 0x1f;
            const gr = (pixel >> 5) & 0x3f;
            const b = pixel & 0x1f;
            raw[out + 1 + x * 3] = (r << 3) | (r >> 2);
            raw[out + 2 + x * 3] = (gr << 2) | (gr >> 4);
            raw[out + 3 + x * 3] = (b << 3) | (b >> 2);
        }
    }

    // zlib, stored blocks
    const blocks = Math.ceil(raw.length / 65535);
    const zlib = new Uint8Array(2 + raw.length + blocks * 5 + 4);
    zlib[0] = 0x78;
    zlib[1] = 0x01;
    let at = 2;
    for (let i = 0; i < blocks; i++) {
        const piece = raw.subarray(i * 65535, Math.min(raw.length, (i + 1) * 65535));
        zlib[at] = i === blocks - 1 ? 1 : 0;
        zlib[at + 1] = piece.length & 0xff;
        zlib[at + 2] = piece.length >> 8;
        zlib[at + 3] = ~piece.length & 0xff;
        zlib[at + 4] = (~piece.length >> 8) & 0xff;
        zlib.set(piece, at + 5);
        at += 5 + piece.length;
    }
    let a = 1;
    let b = 0;
    for (const byte of raw) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
    }
    new DataView(zlib.buffer).setUint32(at, ((b << 16) | a) >>> 0);

    const header = new Uint8Array(13);
    const hv = new DataView(header.buffer);
    hv.setUint32(0, width);
    hv.setUint32(4, height);
    header[8] = 8;
    header[9] = 2;
    const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const parts = [signature, chunk("IHDR", header), chunk("IDAT", zlib), chunk("IEND", new Uint8Array(0))];
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const file = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        file.set(part, offset);
        offset += part.length;
    }
    fs.writeFileSync(`${PREFIX}${name}.png`, file);
}

await sleep(300);
send("twin.part.action", { id: "screen", action: "refresh" });
await sleep(600);

for (const step of STEPS) {
    const [kind, value = ""] = step.split(":");
    const numbers = value.split(",").map(Number);
    switch (kind) {
        case "shot": {
            await sleep(400);
            writeBmp(value);
            console.log(`shot ${value}`);
            break;
        }
        case "tap": {
            touch("press", numbers[0], numbers[1]);
            await sleep(150);
            touch("release");
            await sleep(300);
            break;
        }
        case "drag": {
            const [x1, y1, x2, y2] = numbers;
            touch("press", x1, y1);
            await sleep(80);
            for (let i = 1; i <= 10; i++) {
                touch("move", Math.round(x1 + (x2 - x1) * i / 10), Math.round(y1 + (y2 - y1) * i / 10));
                await sleep(40);
            }
            touch("release");
            await sleep(300);
            break;
        }
        case "wait": {
            await sleep(numbers[0]);
            break;
        }
    }
}

socket.close?.();
process.exit(0);
