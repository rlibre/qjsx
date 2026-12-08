/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The debug session (qjsx:debugsession) against a fake device: what the
// device answers that a real one rarely does. Here a LOAD_FUNCTION refused
// (bytecode of another version, no memory left): evaluate() and
// callFunction() give the device's error as an exception, and a function that
// failed to load is loaded again the next time. And a run that starts while a
// function is being loaded: its handle is gone from the device, the call
// loads the function again once.
// Run with: bin/Debug/qjsx run -A tests/debugsession.test.js
import { DebugSession } from "qjsx:debugsession";
import { KIND, KEY, VALUE, OBJECT_KIND } from "qjsx:protocol";
import { equal, report } from "./assert.js";

const REFUSAL = "SyntaxError: invalid bytecode version";

// A device that refuses every LOAD_FUNCTION with REFUSAL, and counts them.
const device = {
    handlers: {},
    loads: 0,
    async request(kind) {
        if (kind !== KIND.LOAD_FUNCTION) {
            throw new Error(`unexpected request ${kind}`);
        }

        device.loads++;
        const error = [VALUE.OBJECT, 7, OBJECT_KIND.ERROR, "SyntaxError", REFUSAL, -1, null];
        return new Map([[KEY.EXCEPTION, error]]);
    },
};

const session = new DebugSession(device, undefined);

// --- an evaluation (the program running): the device's error
const evaluated = await session.evaluate("1 + 1");
equal(evaluated.exception?.description, REFUSAL, "evaluate(): a function the device cannot load gives its error");

// --- a function of js-debug: the same, and not remembered as loaded
const called = await session.callFunction("function () { return this; }");
equal(called.exception?.description, REFUSAL, "callFunction(): the device's error");
const loadsBefore = device.loads;
await session.callFunction("function () { return this; }");
equal(device.loads, loadsBefore + 1, "a function that failed to load is loaded again the next time");

// --- a run that starts while a function of js-debug is being loaded: the
// device frees the handles of the run that ended, the handle that arrives is
// unknown; the call loads the function again once, and keeps the new handle
const restarting = {
    handlers: {},
    loads: 0,
    failedCalls: 0,
    holdLoad: true,          // the first LOAD_FUNCTION answers when the test says so
    releaseLoad: null,
    nextHandle: 100,
    known: new Set(),        // the handles of the device's current run
    async request(kind, fields) {
        if (kind === KIND.LOAD_FUNCTION) {
            restarting.loads++;
            const handle = restarting.nextHandle++;
            restarting.known.add(handle);
            const answer = new Map([[KEY.VALUE, [VALUE.OBJECT, handle, OBJECT_KIND.FUNCTION, "Function", "function", -1, null]]]);
            if (!restarting.holdLoad) {
                return answer;
            }

            restarting.holdLoad = false;
            return new Promise(resolve => {
                restarting.releaseLoad = () => resolve(answer);
            });
        }

        if (kind === KIND.CALL) {
            if (!restarting.known.has(fields[KEY.FUNCTION][1])) {
                restarting.failedCalls++;
                throw new Error("CALL: invalid FUNCTION");
            }

            return new Map([[KEY.VALUE, 42]]);
        }

        throw new Error(`unexpected request ${kind}`);
    },
};

const index = { find: () => undefined };
const restartSession = new DebugSession(restarting, index);
const calling = restartSession.callFunction("function () { return 42; }");
await new Promise(resolve => setTimeout(resolve, 0));
restarting.handlers.onEvent(KIND.STARTED, new Map([[KEY.BUILD_ID, "next"]]));
restarting.known.clear();   // the run ended: its handles are freed
await new Promise(resolve => setTimeout(resolve, 0));
restarting.releaseLoad();
const result = await calling;
equal(result.value?.value, 42, "a call whose function's handle was freed by a new run loads it again and works");
equal(`${restarting.loads}:${restarting.failedCalls}`, "2:1", "one failed call, one load more");
await restartSession.callFunction("function () { return 42; }");
equal(`${restarting.loads}:${restarting.failedCalls}`, "2:1", "the new handle is kept for the next calls");

report("debugsession");
