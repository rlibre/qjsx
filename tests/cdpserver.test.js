/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The CDP server (qjsx:cdp) against a fake debug session whose operations
// end when the test says so: the races that left breakpoints on the device
// that VS Code did not know (a client gone during the attach, a breakpoint
// removed while it is bound, a refused breakpoint bound later), and an attach
// that fails once. No device, no socket: the server's commands are called
// directly.
// Run with: bin/Debug/qjsx run -A tests/cdpserver.test.js
import { CdpServer } from "qjsx:cdp";
import { check, equal, rejects, report } from "./assert.js";

const MODULE = "src/main.js";
const URL_REGEX = "main\\.js$";

// A fake DebugSession: attach() and setBreakpoint() wait in 'pending' until
// the test finishes them (finish()); 'log' records what reaches the device.
function fakeSession() {
    const session = {
        log: [],
        pending: [],
        nextId: 1,
        statement: true,   // false: setBreakpoint finds no statement (null)
        failAttach: false, // true: attach() fails at once
        detached: false,   // detach() was called
        package: { scripts: () => [{ module: MODULE, localPath: "main.js" }] },
        attach() {
            if (session.failAttach) {
                return Promise.reject(new Error("no answer from the device"));
            }

            return new Promise(resolve => session.pending.push(() => resolve({ running: false })));
        },
        setBreakpoint(module, line, column) {
            return new Promise(resolve => session.pending.push(() => {
                if (!session.statement) {
                    resolve(null);
                    return;
                }

                const id = session.nextId++;
                session.log.push(`set ${id}`);
                resolve({ id, location: { line, column } });
            }));
        },
        async removeBreakpoint(id) {
            session.log.push(`remove ${id}`);
        },
        breakpointLocation: () => ({ location: { line: 0, column: 0 }, number: 0, pcs: [] }),
        async detach() {
            session.detached = true;
        },
    };
    return session;
}

// Ends the oldest operation waiting, then lets the awaits that follow run.
async function finish(session) {
    session.pending.shift()();
    for (let i = 0; i < 10; i++) {
        await null;
    }
}

// The breakpoints of the session still on the device, from its log.
function onDevice(session) {
    const set = new Set();
    for (const entry of session.log) {
        const [action, id] = entry.split(" ");
        if (action === "set") {
            set.add(id);
        } else {
            set.delete(id);
        }
    }
    return [...set];
}

// A server with a fake client (no socket) and the given session.
function serverWith(session) {
    const server = new CdpServer({ device: {}, index: {}, sourceCache: "build/cdpserver", makeSession: () => session });
    server.client = { send() {}, close() {} };
    return server;
}

// --- 1. the client leaves while its breakpoint waits for the attach: nothing
// is kept for the next client, nothing set on the device
{
    const session = fakeSession();
    const server = serverWith(session);
    const setting = server.handle("Debugger.setBreakpointByUrl", { urlRegex: URL_REGEX, lineNumber: 3 });
    server.endClient(server.client);
    await finish(session);   // the attach ends after the client left
    await rejects(setting, /client/, "a breakpoint of a client gone during the attach is refused");
    equal(server.breakpoints.size, 0, "it is not kept for the next client");
    equal(onDevice(session).join(), "", "nothing is set on the device");
}

// --- 2. a breakpoint removed while it is being bound (a new run binds the
// breakpoints set before the package was known): what was set goes again
{
    const session = fakeSession();
    const server = serverWith(session);
    const noPackage = session.package;
    session.package = undefined;
    const setting = server.handle("Debugger.setBreakpointByUrl", { urlRegex: URL_REGEX, lineNumber: 3 });
    await finish(session);   // attach
    const { breakpointId } = await setting;
    session.package = noPackage;
    server.onStarted();      // binds it in the background: setBreakpoint waits
    await server.handle("Debugger.removeBreakpoint", { breakpointId });
    await finish(session);   // the setBreakpoint of the binding ends
    equal(onDevice(session).join(), "", "a breakpoint removed while it was bound leaves nothing on the device");
}

// --- 3. a refused breakpoint (no statement there) is forgotten: a later run
// where the line has a statement does not bind it
{
    const session = fakeSession();
    const server = serverWith(session);
    const script = session.package.scripts()[0];
    server.scriptsById.set("1", { module: MODULE, script, url: server.urlOf(script) });
    session.statement = false;
    const setting = server.handle("Debugger.setBreakpoint", { location: { scriptId: "1", lineNumber: 9 } });
    await finish(session);   // attach
    await finish(session);   // setBreakpoint: no statement
    await rejects(setting, /no statement/, "a breakpoint where no statement follows is refused");
    session.statement = true;
    server.onStarted();
    check(session.pending.length === 0, "a refused breakpoint is not bound at the next run");
    equal(onDevice(session).join(), "", "and nothing is set on the device");
}

// --- 4. an attach that fails once: that command gets the error, the failed
// session is detached, the next command attaches a new one
{
    const sessions = [];
    const makeSession = () => {
        const session = fakeSession();
        session.failAttach = sessions.length === 0;
        sessions.push(session);
        return session;
    };
    const server = new CdpServer({ device: {}, index: {}, sourceCache: "build/cdpserver", makeSession });
    server.client = { send() {}, close() {} };
    await rejects(server.handle("Debugger.setBreakpointByUrl", { urlRegex: URL_REGEX, lineNumber: 3 }), /no answer/,
        "a command whose attach fails gets its error");
    check(sessions[0].detached, "the session whose attach failed is detached");

    const setting = server.handle("Debugger.setBreakpointByUrl", { urlRegex: URL_REGEX, lineNumber: 3 });
    await finish(sessions[1]);   // attach of a new session
    await finish(sessions[1]);   // its setBreakpoint
    const set = await setting;
    check(set.breakpointId !== undefined, "the next command attaches a new session and works");
    equal(onDevice(sessions[1]).join(), "1", "its breakpoint is on the device");
}

report("cdpserver");
