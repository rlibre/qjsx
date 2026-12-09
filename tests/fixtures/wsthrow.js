/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A WebSocket server whose message handler throws: the exception must reach
// the event loop (printed, exit code 1), not be taken for a broken frame
// that closes the connection without a word. Prints "closed" and exits with
// 0 when the connection is closed instead.
// Run with: bin/Debug/qjsx run -A tests/fixtures/wsthrow.js
import { startServer, connect } from "qjsx:websocket";

// Time given to the exception to end the program, in ms.
const WAIT_MS = 3000;

// the server: its handler of messages fails
const server = startServer({
    port: 0,
    acceptsSocket: path => {
        return path === "/fail";
    },
    onSocket: socket => {
        socket.onMessage(() => {
            throw new Error("message handler failed on purpose");
        });
    },
});

// the client: one message, then wait
const socket = await connect({ port: server.port(), path: "/fail" });

socket.onClose(() => {
    console.log("closed");
    process.exit(0);
});

socket.send("hello");

// nothing happened: the test fails too (exit code 0, no message)
setTimeout(() => {
    console.log("nothing happened");
    process.exit(0);
}, WAIT_MS);
