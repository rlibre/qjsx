/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// CDP server of the debugger (qjsx debug): VS Code's js-debug attaches to it
// as to a Node.js inspector ("type": "node", "request": "attach") and debugs
// the program of a device through a DebugSession (qjsx:debugsession).
//
//   const server = new CdpServer({ device, index, port: 9339, sourceCache });
//   server.start();
//   // device output: server.output(stream, text)
//
// What js-debug does (read in its sources, see doc/architecture.md 3.9):
// GET /json/version and /json/list, then a WebSocket; an error answer to a
// command is almost never fatal (the commands we do not serve get "not
// found"); scripts are file:/// URLs without hash; breakpoints come as
// Debugger.setBreakpointByUrl with a urlRegex; destroying the default
// execution context would close its session, so it is never destroyed (the
// session survives the end of the program and picks up the next run).
//
// One client at a time: a new one replaces the previous one. The device is
// attached (DEBUG_ATTACH) when the client first needs it and detached when
// it leaves (stops removed, a paused program resumes).
//
// Identifiers given to js-debug:
//   scriptId      a number per module and per run ("7")
//   callFrameId   "<pause number>:<level of the device frame>"
//   objectId      "h:<handle>" for an object of the device,
//                 "scope:<pause number>:<level>:<index>" for a scope
//   breakpointId  "bp:<number>"
// A callFrameId or a scope of a pause that is over is refused.
import { resolve } from "stdlib/path";
import { qjsxVersion } from "sys/compiler";
import { startServer } from "qjsx:websocket";
import { DebugSession } from "qjsx:debugsession";
import { KIND } from "qjsx:protocol";
import { writeIfChanged } from "qjsx:util";

// ### Constants ###############################################################

// The port listened on by default (not Node's 9229: a Node debug session may
// use it at the same time).
export const DEFAULT_PORT = 9339;

// The id of the only target (the device), also the path of its WebSocket.
const TARGET_ID = "qjsx";

// The id of the only execution context, the default one of every run.
const CONTEXT_ID = 1;

// JSON-RPC error codes of CDP.
const METHOD_NOT_FOUND = -32601;   // a command not served
const SERVER_ERROR = -32000;       // any other failure

// Object previews (Runtime.getProperties and evaluations with
// generatePreview): at most this many properties, values cut to this length.
const PREVIEW_PROPERTIES = 5;   // properties shown
const PREVIEW_TEXT = 100;       // characters of a value

// The error of an evaluation refused because it must have no side effect
// (throwOnSideEffect), V8's text (sideEffectRefusal).
const SIDE_EFFECT_REFUSAL = "EvalError: Possible side-effect in debug-evaluate";

// Methods accepted and ignored: js-debug sends them, nothing here needs them.
const IGNORED_METHODS = new Set([
    "Profiler.enable",
    "Profiler.disable",
    "NodeWorker.enable",
    "NodeWorker.disable",
    "Debugger.setAsyncCallStackDepth",
    "Runtime.setAsyncCallStackDepth",
    "Debugger.setBlackboxPatterns",
    "Debugger.setBreakpointsActive",
    "Runtime.disable",
    "Debugger.disable",
]);

// CDP subtype of a kind of object of the device (decodeValue of qjsx:debugsession).
const SUBTYPES = {
    array: "array", error: "error", date: "date", regexp: "regexp", map: "map", set: "set",
    weakmap: "weakmap", weakset: "weakset", promise: "promise", proxy: "proxy",
    typed_array: "typedarray", array_buffer: "arraybuffer", dataview: "dataview",
    generator: "generator", iterator: "iterator", weakref: "weakref",
};

// #############################################################################

/**
 * An error answered to a command, with its JSON-RPC code.
 */
class CdpError extends Error {
    /**
     * 'code': a JSON-RPC error code (SERVER_ERROR by default).
     */
    constructor(message, code = SERVER_ERROR) {
        super(message);
        this.code = code;   // JSON-RPC error code of the answer
    }
}

/**
 * The CDP server of a device (see the top of the file).
 */
export class CdpServer {
    /**
     * device: an opened Device (hello done); index: a PackageIndex;
     * host, port: where to listen; title: shown by the debugger;
     * sourceCache: folder where the sources of the library modules are
     * written (js-debug opens files); restart: start the program again when
     * a client is ready (Runtime.runIfWaitingForDebugger, sent by js-debug
     * once its breakpoints are set), so that startup code can be debugged;
     * onStatus(text): messages for the user; makeSession(device, index,
     * handlers): for the tests only, a session of their own (default: a
     * DebugSession)
     */
    constructor({
        device, index, host = "127.0.0.1", port = DEFAULT_PORT, title = "qjsx", sourceCache, restart = false,
        onStatus, makeSession,
    }) {
        // what the server is given
        this.device = device;                               // opened Device (hello done)
        this.index = index;                                 // PackageIndex of the packages of the program
        this.host = host;                                   // address listened on
        this.listenPort = port;                             // port asked (0: any free one)
        this.title = title;                                 // name of the target in the debugger
        this.sourceCache = sourceCache;                     // folder of the copies of the library modules
        this.restart = restart;                             // true: run the program again when a client is ready
        this.onStatus = onStatus ?? (() => {});             // messages for the user
        this.makeSession = makeSession ?? newDebugSession;  // makes the session of a client

        // no server, no client yet
        this.server = null;                                 // the HTTP and WebSocket server, once started
        this.client = null;                                 // WebSocket of the debugger; null: none

        // the members of one client (session, scripts, breakpoints, pause, output)
        this.resetClientState();
    }

    /**
     * What belongs to one client: forgotten when it leaves.
     */
    resetClientState() {
        // its session, and the domains it enabled
        this.session = null;            // DebugSession, made when the client needs the device
        this.sessionReady = null;       // promise of its attach(); null: not made yet
        this.runtimeEnabled = false;    // true: the program output goes to the debug console
        this.debuggerEnabled = false;   // true: the scripts are announced

        // the scripts of the current run
        this.runNumber = 0;             // runs of the program seen by this client
        this.nextScriptId = 1;          // the next scriptId given
        this.scriptIds = new Map();     // module -> scriptId (this run)
        this.scriptsById = new Map();   // scriptId -> { module, script, url }
        this.urls = new Map();          // module -> file:/// URL (this package)

        // its breakpoints
        this.nextBreakpointId = 1;      // number of the next breakpointId
        this.breakpoints = new Map();   // breakpointId -> { id, url, urlRegex, line, column, bindings: Map(module -> session id) }

        // the pause
        this.pauseNumber = 0;           // number of the last pause
        this.pause = null;              // { number, frames, scopes: Map(level -> scopes) } while paused

        // the program output waiting for its line end, by stream
        this.lineBuffers = { 1: "", 2: "" };    // 1: stdout, 2: stderr
    }

    // ### Server ##############################################################

    /**
     * Starts listening; throws if the port is taken.
     */
    start() {
        // the HTTP answers, and the WebSocket of the target
        this.server = startServer({
            host: this.host,
            port: this.listenPort,
            routes: path => {
                return this.route(path);
            },
            acceptsSocket: path => {
                return path === `/${TARGET_ID}`;
            },
            onSocket: socket => {
                this.onSocket(socket);
            },
        });
    }

    /**
     * The port the server listens on (the one chosen when 0 was asked).
     */
    port() {
        return this.server.port();
    }

    /**
     * The URL of the WebSocket of the debugger.
     */
    webSocketUrl() {
        return `ws://${this.host}:${this.port()}/${TARGET_ID}`;
    }

    /**
     * The HTTP answers of the inspector protocol.
     */
    route(path) {
        // the version
        if (path === "/json/version") {
            return { Browser: `qjsx/${qjsxVersion}`, "Protocol-Version": "1.3" };
        }

        // the list of the targets: one, the device
        if (path === "/json/list" || path === "/json") {
            return [{
                description: "qjsx device",
                id: TARGET_ID,
                title: this.title,
                type: "node",
                url: "file://",
                webSocketDebuggerUrl: this.webSocketUrl(),
            }];
        }

        // any other path: not found (404)
        return undefined;
    }

    /**
     * A debugger connects: it replaces the previous one.
     */
    onSocket(socket) {
        // the previous client, if any, is ended
        if (this.client !== null) {
            const previous = this.client;
            this.endClient(previous);
            previous.close();
        }

        // the new one
        this.client = socket;

        // its commands
        socket.onMessage(text => {
            this.onClientMessage(socket, text);
        });

        // its end
        socket.onClose(() => {
            this.endClient(socket);
        });

        // told to the user
        this.onStatus("debugger connected");
    }

    /**
     * The client left (or was replaced): the device goes on without debugger.
     */
    endClient(socket) {
        // a client replaced already: ended when it was replaced
        if (this.client !== socket) {
            return;
        }

        // forget it
        const session = this.session;
        this.client = null;
        this.resetClientState();
        this.onStatus("debugger disconnected");

        // then detach the device, if it was attached (in the background)
        if (session !== null) {
            this.detachInBackground(session);
        }
    }

    /**
     * Detaches a session from the device without waiting; a failure is told
     * to the user.
     */
    detachInBackground(session) {
        session.detach().catch(error => {
            this.onStatus(`detach: ${error.message}`);
        });
    }

    /**
     * Closes the client, then stops listening.
     */
    async close() {
        // the client first
        if (this.client !== null) {
            this.client.close();
        }

        // then the server, if started
        this.server?.close();
    }

    // ### Messages ############################################################

    /**
     * One command of the client: its answer, or an error.
     */
    async onClientMessage(socket, text) {
        // a JSON object; anything else is ignored
        let message;
        try {
            message = JSON.parse(text);
        } catch (error) {
            // not JSON: ignored
            return;
        }

        // not an object: ignored
        const isObject = typeof message === "object" && message !== null && !Array.isArray(message);
        if (!isObject) {
            return;
        }

        // the command, answered with its result or its error
        const { id, method, params } = message;
        try {
            const result = await this.handle(method, params ?? {});
            this.sendTo(socket, { id, result: result ?? {} });
        } catch (error) {
            const code = error instanceof CdpError ? error.code : SERVER_ERROR;
            this.sendTo(socket, { id, error: { code, message: error.message } });
        }
    }

    /**
     * A message to a client, unless it was replaced meanwhile.
     */
    sendTo(socket, message) {
        if (socket === this.client) {
            socket.send(JSON.stringify(message));
        }
    }

    /**
     * An event to the client, if there is one.
     */
    event(method, params) {
        if (this.client !== null) {
            this.client.send(JSON.stringify({ method, params }));
        }
    }

    // ### Program output ######################################################

    /**
     * Output of the program of the device: to the debug console of the
     * client (one message per line), else to this terminal.
     */
    output(stream, text) {
        // the stream: stderr is told apart
        const isError = stream === 2;   // 2: stderr, 1: stdout

        // no debug console: written to this terminal, nothing more to do
        const hasNoConsole = this.client === null || !this.runtimeEnabled;
        if (hasNoConsole) {
            const out = isError ? process.stderr : process.stdout;
            out.write(text);
            return;
        }

        // whole lines only; the rest waits for its end
        const buffered = this.lineBuffers[stream] + text;
        const lines = buffered.split("\n");
        this.lineBuffers[stream] = lines.pop();

        // each line, as an error for stderr
        const type = isError ? "error" : "log";

        for (const line of lines) {
            this.consoleMessage(type, line);
        }
    }

    /**
     * The output of 'stream' (1: stdout, 2: stderr) still waiting for its line
     * end: given to output() with one, and forgotten.
     */
    flushLine(stream) {
        // nothing waits: nothing to show
        const rest = this.lineBuffers[stream];
        if (rest === "") {
            return;
        }

        // forgotten, then shown with its line end
        this.lineBuffers[stream] = "";
        this.output(stream, `${rest}\n`);
    }

    /**
     * A line in the debug console of the client ('type': "log", "error", "info").
     */
    consoleMessage(type, text) {
        // as a call of console.<type> with one string
        this.event("Runtime.consoleAPICalled", {
            type,
            args: [{ type: "string", value: text }],
            executionContextId: CONTEXT_ID,
            timestamp: Date.now(),
        });
    }

    // ### Session #############################################################

    /**
     * The debugging session of the client, attached on first need. An
     * attach that fails (a request timed out, the device restarting) is
     * forgotten: the command that waited gets its error, the next one makes
     * a new session.
     */
    async ensureSession() {
        // made and attached once
        if (this.sessionReady === null) {
            // a new session, its events handled here
            const session = this.makeSession(this.device, this.index, {
                onPaused: pause => {
                    // the promise of the pause given back (its failure is an error of the session)
                    return this.onPaused(pause);
                },
                onResumed: () => {
                    this.onResumed();
                },
                onScriptLoaded: module => {
                    this.announceScript(module);
                },
                onStarted: () => {
                    this.onStarted();
                },
                onExited: code => {
                    this.onExited(code);
                },
                onError: error => {
                    this.onStatus(`debugger: ${error.message}`);
                },
                onWarning: text => {
                    this.onStatus(`debugger: ${text}`);
                },
            });

            // kept
            this.session = session;

            // attached; a failed attach forgets it
            this.sessionReady = session.attach().catch(error => {
                this.forgetFailedSession(session, error);
            });
        }

        // once attached
        await this.sessionReady;
        return this.session;
    }

    /**
     * After a failed attach: the session detached (the device's handlers
     * given back, a DEBUG_ATTACH that went through undone, in the
     * background), forgotten unless the client changed meanwhile, then the
     * error passed on.
     */
    forgetFailedSession(session, error) {
        // detached in the background
        this.detachInBackground(session);

        // forgotten, unless another client made its own meanwhile
        if (this.session === session) {
            this.session = null;
            this.sessionReady = null;
        }

        // the error, for the command that waited
        throw error;
    }

    /**
     * A new run: new scripts, the breakpoints bound again in its package.
     */
    onStarted() {
        // nothing announced in this run yet
        this.runNumber++;
        this.scriptIds.clear();
        this.scriptsById.clear();
        this.urls.clear();
        this.pause = null;

        // the context of the run
        if (this.runtimeEnabled) {
            this.event("Runtime.executionContextsCleared", {});
            this.announceContext();
        }

        // the breakpoints of the client in the package of the run (in the background)
        for (const breakpoint of this.breakpoints.values()) {
            this.bindBreakpoint(breakpoint).catch(error => {
                this.onStatus(`breakpoint: ${error.message}`);
            });
        }
    }

    /**
     * The program ended: told in the debug console and to the user.
     */
    onExited(code) {
        // no pause any more
        this.pause = null;

        // the last output of the program without a line end: shown now, as a
        // line of its own, before the end
        this.flushLine(1);  // stdout
        this.flushLine(2);  // stderr

        // the end, in the debug console
        if (this.runtimeEnabled) {
            this.consoleMessage("info", `qjsx: program ended (code ${code})`);
        }

        // and to the user
        this.onStatus(`program ended (code ${code})`);
    }

    /**
     * Runtime.executionContextCreated: the default context of the run.
     */
    announceContext() {
        // one per run, told apart by its uniqueId
        this.event("Runtime.executionContextCreated", {
            context: {
                id: CONTEXT_ID,
                origin: "",
                name: this.title,
                uniqueId: `qjsx-${this.runNumber}`,
                auxData: { isDefault: true },
            },
        });
    }

    // ### Scripts #############################################################

    /**
     * file:/// URL of a script: its file in the project, or for a library
     * module a copy of its source in the cache folder (js-debug opens files).
     */
    urlOf(script) {
        // made once per package
        const known = this.urls.get(script.module);
        if (known !== undefined) {
            return known;
        }

        // the file of the project, or the copy of a library module
        let path;
        if (script.localPath !== null) {
            path = resolve(script.localPath);
        } else {
            path = resolve(this.sourceCache, `${script.module}.js`);
            writeIfChanged(path, script.source);
        }

        // its URL, kept for the next calls
        const url = fileUrl(path);
        this.urls.set(script.module, url);
        return url;
    }

    /**
     * Debugger.scriptParsed for a loaded module (once per run), then the
     * breakpoints that resolve in it.
     */
    announceScript(module) {
        // only once, and only a module the package knows
        const script = this.session?.package?.script(module);
        const cannotAnnounce = !this.debuggerEnabled || script === undefined || this.scriptIds.has(module);
        if (cannotAnnounce) {
            return;
        }

        // its id, its URL, its line count
        const scriptId = String(this.nextScriptId++);
        const url = this.urlOf(script);
        const lineCount = script.lines.byteStarts.length;
        this.scriptIds.set(module, scriptId);
        this.scriptsById.set(scriptId, { module, script, url });

        // the script
        this.event("Debugger.scriptParsed", {
            scriptId,
            url,
            startLine: 0,
            startColumn: 0,
            endLine: lineCount - 1,
            endColumn: 0,
            executionContextId: CONTEXT_ID,
            hash: "",           // none: js-debug does not check the content
            isModule: true,
            length: script.source.length,
            scriptLanguage: "JavaScript",
            embedderName: url,
            hasSourceURL: false,
        });

        // the breakpoints bound in it
        for (const breakpoint of this.breakpoints.values()) {
            const location = this.locationOf(breakpoint, module);
            if (location !== null) {
                this.event("Debugger.breakpointResolved", { breakpointId: breakpoint.id, location });
            }
        }
    }

    /**
     * The script of a scriptId given by the client.
     */
    scriptOf(scriptId) {
        // a script not announced in this run: refused
        const entry = this.scriptsById.get(scriptId);
        if (entry === undefined) {
            throw new CdpError(`no script ${scriptId}`);
        }

        return entry;
    }

    // ### Breakpoints #########################################################

    /**
     * Sets a breakpoint of the session in every module of the package whose
     * URL the CDP breakpoint matches and that has none yet. Each one is set
     * on the device in turn: when the CDP breakpoint was removed meanwhile,
     * the one just set goes again and the binding stops; when the client
     * left, it stops (its session's detach removed every stop).
     */
    async bindBreakpoint(breakpoint) {
        // no session or no package yet: nothing to bind in
        const session = this.session;
        const pkg = session?.package;
        if (pkg === undefined) {
            return;
        }

        for (const script of pkg.scripts()) {
            // bound already, or another URL
            const isSkipped = breakpoint.bindings.has(script.module) || !matchesUrl(breakpoint, this.urlOf(script));
            if (isSkipped) {
                continue;
            }

            // a breakpoint of the session, if the module has a statement from there
            const set = await session.setBreakpoint(script.module, breakpoint.line, breakpoint.column);

            // the client left meanwhile: nothing more (the device has no stop left)
            if (this.session !== session) {
                return;
            }

            // removed meanwhile: what was just set goes again, and the binding stops
            const isRemoved = this.breakpoints.get(breakpoint.id) !== breakpoint;
            if (isRemoved) {
                if (set !== null) {
                    await session.removeBreakpoint(set.id);
                }

                return;
            }

            // bound, when the module has a statement there
            if (set !== null) {
                breakpoint.bindings.set(script.module, set.id);
            }
        }
    }

    /**
     * Forgets a breakpoint of the client and removes its breakpoints of the
     * session (from the device): removed by the client, or refused.
     */
    async forgetBreakpoint(breakpoint) {
        // forgotten
        this.breakpoints.delete(breakpoint.id);

        // then removed from the device
        for (const sessionId of breakpoint.bindings.values()) {
            await this.session.removeBreakpoint(sessionId);
        }
    }

    /**
     * Where the session resolved a breakpoint of the client in 'module': the
     * answer of its breakpointLocation() ({ location, number, pcs }), or null
     * when it is not bound there or not resolved.
     */
    resolvedBinding(breakpoint, module) {
        // not bound in that module
        const sessionId = breakpoint.bindings.get(module);
        if (sessionId === undefined) {
            return null;
        }

        // bound, but unknown to the session or not resolved
        const found = this.session.breakpointLocation(sessionId);
        const isResolved = found !== undefined && found.location !== null;
        if (!isResolved) {
            return null;
        }

        return found;
    }

    /**
     * CDP location of a breakpoint in a module announced to the client, or null.
     */
    locationOf(breakpoint, module) {
        // resolved in the module, and the module announced
        const scriptId = this.scriptIds.get(module);
        const found = this.resolvedBinding(breakpoint, module);
        const isUnknown = scriptId === undefined || found === null;
        if (isUnknown) {
            return null;
        }

        return { scriptId, lineNumber: found.location.line, columnNumber: found.location.column };
    }

    /**
     * The CDP locations of a breakpoint in every announced module.
     */
    locationsOf(breakpoint) {
        const locations = [];

        for (const module of breakpoint.bindings.keys()) {
            // not resolved, or the module not announced: no location
            const location = this.locationOf(breakpoint, module);
            if (location !== null) {
                locations.push(location);
            }
        }

        return locations;
    }

    /**
     * A breakpoint of the client: refused with a condition (conditional
     * breakpoints and logpoints come with step 4), bound to the modules it
     * matches.
     */
    async addBreakpoint({ url, urlRegex, line, column, condition }) {
        // a condition or a logpoint: refused
        const hasCondition = condition !== undefined && condition !== "";
        if (hasCondition) {
            throw new CdpError("conditional breakpoints and logpoints are not supported yet");
        }

        // the tables of this client: it may leave during the attach
        // (resetClientState makes those of the next one), and its breakpoint
        // must not land in them
        const breakpoints = this.breakpoints;
        await this.ensureSession();
        if (this.breakpoints !== breakpoints) {
            throw new CdpError("the client left");
        }

        // a new breakpoint of the client, bound nowhere yet
        const breakpoint = {
            id: `bp:${this.nextBreakpointId++}`,
            url,
            urlRegex,
            line,
            column,
            bindings: new Map(),
        };

        // kept, then bound
        this.breakpoints.set(breakpoint.id, breakpoint);
        await this.bindBreakpoint(breakpoint);
        return breakpoint;
    }

    /**
     * The breakpoints of the client hit at the pause: those bound at the
     * instruction of the top frame (its function and offset, not only its
     * line: two breakpoints on one line are told apart).
     */
    hitBreakpoints(frame) {
        const hits = [];

        for (const breakpoint of this.breakpoints.values()) {
            // resolved in the module of the frame, at its function and offset
            const found = this.resolvedBinding(breakpoint, frame.module);
            const isHit = found !== null && found.number === frame.number && found.pcs.includes(frame.pc);
            if (isHit) {
                hits.push(breakpoint.id);
            }
        }

        return hits;
    }

    // ### Pauses ##############################################################

    /**
     * The program paused: Debugger.paused with the frames, once their
     * scripts are announced.
     */
    async onPaused(pause) {
        // a new pause number: the ids of the previous pause become invalid;
        // the session of this client (the client may leave during the awaits
        // below: then this.session changes)
        this.pauseNumber++;
        const number = this.pauseNumber;
        const session = this.session;
        this.pause = { number, frames: pause.frames, scopes: new Map() };

        // the scripts of the stack are announced before the pause
        for (const frame of pause.frames) {
            if (!frame.native) {
                this.announceScript(frame.module);
            }
        }

        // the frames shown: those of an announced script, at a known position
        const shown = [];

        for (const frame of pause.frames) {
            const isShown = !frame.native && this.scriptIds.has(frame.module) && frame.line !== undefined;
            if (isShown) {
                shown.push(frame);
            }
        }

        // the frames, with their 'this' read on the device (one request per
        // frame whose function uses 'this')
        const callFrames = [];

        for (const frame of shown) {
            // the program may have gone on meanwhile (the client left, a
            // resume, a stop): nothing to show any more
            if (this.isPauseOver(number, session)) {
                return;
            }

            // the frame, with its 'this'
            const thisValue = await session.thisOf(frame.level);
            callFrames.push(this.callFrame(frame, thisValue));
        }

        // the same after the last request: nothing to show any more
        if (this.isPauseOver(number, session)) {
            return;
        }

        // the return value, shown in the top frame
        const hasReturnValue = callFrames.length > 0 && pause.returnValue !== undefined;
        if (hasReturnValue) {
            callFrames[0].returnValue = remoteObject(pause.returnValue);
        }

        // the reason ("other": a breakpoint, a step, a pause asked)
        const reason = pause.reason === "exception" ? "exception" : "other";
        const params = { callFrames, reason };

        // the exception, told caught or not
        if (pause.exception !== undefined) {
            const data = remoteObject(pause.exception);
            data.uncaught = pause.uncaught === true;
            params.data = data;
        }

        // the breakpoints hit
        const isBreakpointHit = pause.reason === "breakpoint" && pause.frames.length > 0;
        if (isBreakpointHit) {
            params.hitBreakpoints = this.hitBreakpoints(pause.frames[0]);
        }

        // the pause, to the client
        this.event("Debugger.paused", params);
    }

    /**
     * True when 'number' is the number of the current pause.
     */
    isCurrentPause(number) {
        return this.pause !== null && this.pause.number === number;
    }

    /**
     * True when pause 'number' of the client that had 'session' is no longer
     * the current one: the client left (its session changed), or the program
     * resumed or stopped.
     */
    isPauseOver(number, session) {
        const clientLeft = this.session !== session;
        const pauseChanged = !this.isCurrentPause(number);
        return clientLeft || pauseChanged;
    }

    /**
     * The program resumed: Debugger.resumed.
     */
    onResumed() {
        this.pause = null;
        this.event("Debugger.resumed", {});
    }

    /**
     * A frame of the device as a CDP call frame; the scopes are objects whose
     * properties are read on demand (Runtime.getProperties). 'thisValue':
     * undefined when the function has no 'this' slot.
     */
    callFrame(frame, thisValue) {
        // the scopes, as objects known by an id
        const number = this.pause.number;
        const scopes = this.session.scopesOf(frame);
        const scopeChain = [];

        for (let index = 0; index < scopes.length; index++) {
            // the scope of that index (its index is part of its id)
            const scope = scopes[index];

            // a scope object, known by its pause, its frame and its index
            scopeChain.push({
                type: scope.kind,
                object: {
                    type: "object",
                    className: "Object",
                    description: scope.kind,
                    objectId: `scope:${number}:${frame.level}:${index}`,
                },
            });
        }

        // its position
        const location = {
            scriptId: this.scriptIds.get(frame.module),
            lineNumber: frame.line,
            columnNumber: frame.column,
        };

        // its 'this', undefined without a 'this' slot
        const thisObject = thisValue === undefined ? { type: "undefined" } : remoteObject(thisValue);

        // the frame
        return {
            callFrameId: `${number}:${frame.level}`,
            functionName: frame.functionName,
            location,
            url: this.urls.get(frame.module),
            scopeChain,
            this: thisObject,
            canBeRestarted: false,
        };
    }

    /**
     * The device level of a callFrameId of the current pause.
     */
    levelOf(callFrameId) {
        // a frame of another pause: refused
        const [number, level] = String(callFrameId).split(":").map(Number);
        const isOver = !this.isCurrentPause(number);
        if (isOver) {
            throw new CdpError("this call frame belongs to a pause that is over");
        }

        return level;
    }

    /**
     * The variables of a scope object ("scope:<pause>:<level>:<index>").
     */
    async scopeVariables(objectId) {
        // a scope of another pause: refused ("scope" itself skipped)
        const [, number, level, index] = objectId.split(":").map(Number);
        const isOver = !this.isCurrentPause(number);
        if (isOver) {
            throw new CdpError("this scope belongs to a pause that is over");
        }

        // the scopes of the frame, read once per pause
        let scopes = this.pause.scopes.get(level);
        if (scopes === undefined) {
            scopes = await this.session.scopes(level);
            this.pause.scopes.set(level, scopes);
        }

        // its variables; none for an index the frame does not have
        return scopes[index]?.variables ?? [];
    }

    // ### Previews ############################################################

    /**
     * An evaluation result with the preview of its value, when asked.
     */
    async withPreview(result, generatePreview) {
        await this.addPreviews([result.result], generatePreview);
        return result;
    }

    /**
     * Adds a preview to each object of 'remotes' (RemoteObjects), when
     * asked: one request to the device per object, sent together.
     */
    async addPreviews(remotes, generatePreview) {
        // not asked: nothing to add
        if (generatePreview !== true) {
            return;
        }

        // the objects of the device only (not the scopes), asked together
        const requests = [];

        for (const remote of remotes) {
            const isDeviceObject = remote.type === "object" && remote.objectId !== undefined && isHandleId(remote.objectId);
            if (isDeviceObject) {
                requests.push(this.addPreview(remote));
            }
        }

        await Promise.all(requests);
    }

    /**
     * Adds its preview to an object of the device; none when it cannot be
     * read.
     */
    async addPreview(remote) {
        try {
            remote.preview = await this.previewOf(remote);
        } catch (error) {
            // no preview: the description is enough
        }
    }

    /**
     * The CDP ObjectPreview of an object of the device: its first enumerable
     * own properties, each value as a short text (an object by its
     * description); getters are never called.
     */
    async previewOf(remote) {
        // the enumerable properties named by a text
        const { properties } = await this.session.properties(handleOf(remote.objectId));
        const shown = [];

        for (const property of properties) {
            const isShown = property.enumerable && typeof property.name === "string";
            if (isShown) {
                shown.push(property);
            }
        }

        // the first ones
        const entries = [];

        for (const property of shown.slice(0, PREVIEW_PROPERTIES)) {
            entries.push(previewProperty(property));
        }

        // the preview
        const preview = {
            type: remote.type,
            description: remote.description,
            overflow: shown.length > PREVIEW_PROPERTIES,
            properties: entries,
        };

        // its subtype, when it has one
        if (remote.subtype !== undefined) {
            preview.subtype = remote.subtype;
        }

        return preview;
    }

    // ### Commands ############################################################

    /**
     * One CDP command: its result.
     */
    async handle(method, params) {
        // accepted, nothing to do
        if (IGNORED_METHODS.has(method)) {
            return {};
        }

        // a command not served: "not found", which js-debug takes as harmless
        const handler = COMMANDS[method];
        if (handler === undefined) {
            throw new CdpError(`'${method}' wasn't found`, METHOD_NOT_FOUND);
        }

        // the handler of the command, called on this server
        return handler.call(this, params);
    }
}

// ### Handlers of the commands ################################################

// The commands served, by CDP method; each one is called with the server as
// 'this' and the params of the command.
const COMMANDS = {
    /**
     * The program output goes to the debug console from now on.
     */
    "Runtime.enable"() {
        // the output to the debug console
        this.runtimeEnabled = true;

        // the context once the answer is gone: after the current task
        Promise.resolve().then(() => {
            this.announceContext();
        });

        // no result
        return {};
    },

    /**
     * Attaches the device, then announces the modules loaded already.
     */
    async "Debugger.enable"() {
        // scripts announced from now on
        this.debuggerEnabled = true;
        const session = await this.ensureSession();

        for (const module of session.loadedModules) {
            this.announceScript(module);
        }

        // the id of the debugger: the only one
        return { debuggerId: "qjsx" };
    },

    /**
     * A breakpoint by URL (or URL regular expression), in every module that matches.
     */
    async "Debugger.setBreakpointByUrl"({ url, urlRegex, lineNumber, columnNumber, condition }) {
        // kept and bound
        const breakpoint = await this.addBreakpoint({
            url,
            urlRegex,
            line: lineNumber,
            column: columnNumber ?? 0,
            condition,
        });

        // where it resolved
        return { breakpointId: breakpoint.id, locations: this.locationsOf(breakpoint) };
    },

    /**
     * A breakpoint in an announced script: refused where no statement follows.
     */
    async "Debugger.setBreakpoint"({ location, condition }) {
        // kept and bound, by the URL of the script
        const { url } = this.scriptOf(location.scriptId);
        const breakpoint = await this.addBreakpoint({ url, line: location.lineNumber, column: location.columnNumber ?? 0, condition });
        const locations = this.locationsOf(breakpoint);

        // no statement there: refused, and forgotten so that no later run binds it
        if (locations.length === 0) {
            await this.forgetBreakpoint(breakpoint);
            throw new CdpError("no statement there");
        }

        // where it resolved
        return { breakpointId: breakpoint.id, actualLocation: locations[0] };
    },

    /**
     * Removes a breakpoint of the client and its breakpoints of the session.
     */
    async "Debugger.removeBreakpoint"({ breakpointId }) {
        // unknown (removed already, or refused): nothing to remove
        const breakpoint = this.breakpoints.get(breakpointId);
        if (breakpoint === undefined) {
            return {};
        }

        // forgotten, and removed from the device
        await this.forgetBreakpoint(breakpoint);
        return {};
    },

    /**
     * Where breakpoints can be in a range of a script.
     */
    "Debugger.getPossibleBreakpoints"({ start, end }) {
        // the statements of the range
        const { script } = this.scriptOf(start.scriptId);
        const found = script.breakableLocations(start.lineNumber, start.columnNumber ?? 0, end?.lineNumber, end?.columnNumber ?? 0);

        // as CDP locations
        const locations = [];

        for (const { line, column } of found) {
            locations.push({ scriptId: start.scriptId, lineNumber: line, columnNumber: column, type: "break" });
        }

        return { locations };
    },

    /**
     * The source of a script, as in the package.
     */
    "Debugger.getScriptSource"({ scriptId }) {
        return { scriptSource: this.scriptOf(scriptId).script.source };
    },

    /**
     * Pause on exceptions: "none", "uncaught", or "all" (CDP's "caught" too).
     */
    async "Debugger.setPauseOnExceptions"({ state }) {
        // "caught" is "all" for the device
        const session = await this.ensureSession();
        const mode = state === "caught" ? "all" : state;
        await session.setPauseOnExceptions(mode);
        return {};
    },

    /**
     * Pauses the program.
     */
    async "Debugger.pause"() {
        const session = await this.ensureSession();
        await session.pause();
        return {};
    },

    /**
     * Resumes the program.
     */
    async "Debugger.resume"() {
        const session = await this.ensureSession();
        await session.resume();
        return {};
    },

    /**
     * Steps over.
     */
    async "Debugger.stepOver"() {
        const session = await this.ensureSession();
        await session.stepOver();
        return {};
    },

    /**
     * Steps into.
     */
    async "Debugger.stepInto"() {
        const session = await this.ensureSession();
        await session.stepInto();
        return {};
    },

    /**
     * Steps out.
     */
    async "Debugger.stepOut"() {
        const session = await this.ensureSession();
        await session.stepOut();
        return {};
    },

    /**
     * With --restart: the client has set its breakpoints, the program starts
     * again under the debugger (each module waits for its stops when it is
     * loaded). Otherwise nothing to do: the program already runs.
     */
    async "Runtime.runIfWaitingForDebugger"() {
        // without --restart: the program already runs
        if (!this.restart) {
            return {};
        }

        // attached, then the program run again
        await this.ensureSession();
        await this.device.request(KIND.RUN);
        this.onStatus("program started again for the debugger (--restart)");
        return {};
    },

    /**
     * Evaluates an expression in a frame of the pause (refused when it must
     * have no side effect: see SIDE_EFFECT_REFUSAL).
     */
    async "Debugger.evaluateOnCallFrame"({ callFrameId, expression, returnByValue, generatePreview, throwOnSideEffect }) {
        // no side effect allowed: refused at once
        if (throwOnSideEffect === true) {
            return sideEffectRefusal();
        }

        // evaluated on the device, in the frame
        const level = this.levelOf(callFrameId);
        const answer = await this.session.evaluate(expression, { level, returnByValue: returnByValue === true });
        const result = evaluationResult(answer);
        return this.withPreview(result, generatePreview);
    },

    /**
     * Evaluates an expression in the top frame when paused, else in the global scope.
     */
    async "Runtime.evaluate"({ expression, returnByValue, generatePreview, throwOnSideEffect }) {
        // no side effect allowed: refused at once
        if (throwOnSideEffect === true) {
            return sideEffectRefusal();
        }

        // evaluated on the device, at level 0 (the top frame)
        const session = await this.ensureSession();
        const answer = await session.evaluate(expression, { level: 0, returnByValue: returnByValue === true });
        const result = evaluationResult(answer);
        return this.withPreview(result, generatePreview);
    },

    /**
     * Calls a function given by its source on an object of the device (a
     * scope object gives no 'this').
     */
    async "Runtime.callFunctionOn"({
        functionDeclaration, objectId, arguments: callArguments, returnByValue, generatePreview, throwOnSideEffect,
    }) {
        // no side effect allowed: refused at once
        if (throwOnSideEffect === true) {
            return sideEffectRefusal();
        }

        // its 'this' and its arguments, as values of the session
        const session = await this.ensureSession();
        const hasNoThis = objectId === undefined || isScopeId(objectId);
        const thisValue = hasNoThis ? undefined : valueOfObjectId(objectId);
        const args = (callArguments ?? []).map(fromCallArgument);

        // called on the device
        const answer = await session.callFunction(functionDeclaration, { thisValue, args, returnByValue: returnByValue === true });
        const result = evaluationResult(answer);
        return this.withPreview(result, generatePreview);
    },

    /**
     * The properties of an object of the device, or the variables of a scope.
     */
    async "Runtime.getProperties"({ objectId, accessorPropertiesOnly, generatePreview }) {
        // only the accessors asked: none (the own accessors come with the
        // other properties)
        if (accessorPropertiesOnly === true) {
            return { result: [] };
        }

        // a scope: its variables, answered here
        if (isScopeId(objectId)) {
            const variables = await this.scopeVariables(objectId);
            const result = [];
            const values = [];

            for (const variable of variables) {
                // its value
                const value = remoteObject(variable.value);
                values.push(value);

                // the variable as a property of the scope object
                result.push({
                    name: variable.name,
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                    isOwn: true,
                });
            }

            // the previews of the values, when asked
            await this.addPreviews(values, generatePreview);
            return { result };
        }

        // an object of the device: its own properties (getters never called)
        const session = await this.ensureSession();
        const { properties, internals } = await session.properties(handleOf(objectId));
        const result = properties.map(propertyDescriptor);

        // its internal properties
        const internalProperties = [];

        for (const internal of internals) {
            internalProperties.push({ name: internal.name, value: remoteObject(internal.value) });
        }

        // the values of the properties (an accessor has none)
        const values = [];

        for (const descriptor of result) {
            if (descriptor.value !== undefined) {
                values.push(descriptor.value);
            }
        }

        // their previews, when asked
        await this.addPreviews(values, generatePreview);
        return { result, internalProperties };
    },

    /**
     * Frees the objects of a group: "console" is the group of every
     * evaluation of js-debug (which never sends this today); the others are
     * not groups of the device (the pause group is freed at each resume).
     */
    async "Runtime.releaseObjectGroup"({ objectGroup }) {
        const isConsole = objectGroup === "console" && this.session !== null;
        if (isConsole) {
            await this.session.releaseConsole();
        }

        // no result
        return {};
    },

    /**
     * Frees an object of the device kept by its handle.
     */
    async "Runtime.releaseObject"({ objectId }) {
        const isDeviceObject = isHandleId(objectId) && this.session !== null;
        if (isDeviceObject) {
            await this.session.release(handleOf(objectId));
        }

        // no result
        return {};
    },

    /**
     * Changes a variable of a frame of the pause; its scopes are read again.
     */
    async "Debugger.setVariableValue"({ callFrameId, variableName, newValue }) {
        // changed on the device
        const level = this.levelOf(callFrameId);
        await this.session.setVariable(level, variableName, fromCallArgument(newValue));

        // the scopes of the frame read again at the next request
        if (this.pause !== null) {
            this.pause.scopes.delete(level);
        }

        // no result
        return {};
    },
};

// ### Sessions ################################################################

/**
 * The session of a client by default: a DebugSession of qjsx:debugsession.
 */
function newDebugSession(device, index, handlers) {
    return new DebugSession(device, index, handlers);
}

// ### Values ##################################################################

/**
 * A value of the session (decodeValue of qjsx:debugsession) as a CDP
 * RemoteObject.
 */
export function remoteObject(value) {
    switch (value.type) {
        case "undefined": {
            return { type: "undefined" };
        }
        case "null": {
            return { type: "object", subtype: "null", value: null };
        }
        case "number": {
            return numberObject(value.value);
        }
        case "boolean": {
            return { type: value.type, value: value.value };
        }
        case "string": {
            return { type: "string", value: stringText(value) };
        }
        case "bigint": {
            const text = value.truncated ? `${value.value}…n (${value.length} digits)` : `${value.value}n`;
            return { type: "bigint", unserializableValue: text, description: text };
        }
        case "symbol": {
            return { type: "symbol", objectId: handleId(value.handle), description: value.description };
        }
        case "uninitialized": {
            return { type: "undefined", description: "<uninitialized>" };
        }
        case "object": {
            return objectRemote(value);
        }
        default: {
            return { type: "undefined" };
        }
    }
}

/**
 * The text shown for a string: a long one cut by the device as its start, an
 * ellipsis and its length, e.g. "abc… (5000 characters)".
 */
function stringText(value) {
    // whole: as it is
    if (!value.truncated) {
        return value.value;
    }

    return `${value.value}… (${value.length} characters)`;
}

/**
 * A number: NaN, the infinities and -0 cannot be JSON values.
 */
function numberObject(number) {
    // the text of a number JSON cannot hold
    let special;
    if (Number.isNaN(number)) {
        special = "NaN";
    } else if (number === Infinity) {
        special = "Infinity";
    } else if (number === -Infinity) {
        special = "-Infinity";
    } else if (Object.is(number, -0)) {
        special = "-0";
    }

    // such a number: given by its text only
    if (special !== undefined) {
        return { type: "number", unserializableValue: special, description: special };
    }

    // any other: its value
    return { type: "number", value: number, description: String(number) };
}

/**
 * An object: by handle (a function, or an object with a subtype), or by
 * value (returnByValue, or an error made on the host without handle).
 */
function objectRemote(value) {
    // by value: no handle, described here
    if (value.handle === undefined) {
        // its class and description
        const remote = { type: "object", className: value.className, description: value.description };

        // an error is told as one
        if (value.kind === "error") {
            remote.subtype = "error";
        }

        // its value, when it has one
        if ("value" in value) {
            remote.value = value.value;
        }

        return remote;
    }

    // by handle
    const remote = {
        type: value.kind === "function" ? "function" : "object",
        className: value.className,
        description: value.description,
        objectId: handleId(value.handle),
    };

    // with its subtype, if CDP has one
    const subtype = SUBTYPES[value.kind];
    if (subtype !== undefined) {
        remote.subtype = subtype;
    }

    return remote;
}

/**
 * A property of an object preview: an accessor without its value, a value
 * as a short text.
 */
function previewProperty(property) {
    // an accessor: its getter is not called
    if (property.accessor) {
        return { name: property.name, type: "accessor" };
    }

    // the value as a short text
    const value = remoteObject(property.value);
    const entry = { name: property.name, type: value.type, value: previewText(value) };

    // with its subtype, when it has one
    if (value.subtype !== undefined) {
        entry.subtype = value.subtype;
    }

    return entry;
}

/**
 * The text of a value in an object preview: a primitive as text (cut), an
 * object by its description.
 */
function previewText(remote) {
    // the text of the value
    let text;
    if (remote.unserializableValue !== undefined) {
        text = remote.unserializableValue;
    } else if (remote.subtype === "null") {
        text = "null";
    } else if (remote.type === "undefined") {
        text = "undefined";
    } else if (remote.value !== undefined && typeof remote.value !== "object") {
        text = String(remote.value);
    } else {
        text = remote.description ?? "";
    }

    // cut when too long
    const isLong = text.length > PREVIEW_TEXT;
    return isLong ? `${text.slice(0, PREVIEW_TEXT)}…` : text;
}

/**
 * A property of qjsx:debugsession properties() as a CDP PropertyDescriptor.
 */
function propertyDescriptor(property) {
    // a symbol is named by its description
    const isNamed = typeof property.name === "string";
    const name = isNamed ? property.name : property.name.description;

    // what every property has
    const descriptor = {
        name,
        configurable: property.configurable,
        enumerable: property.enumerable,
        isOwn: true,
    };

    // its getter and setter, or its value
    if (property.accessor) {
        descriptor.get = remoteObject(property.getter);
        descriptor.set = remoteObject(property.setter);
    } else {
        descriptor.value = remoteObject(property.value);
        descriptor.writable = property.writable;
    }

    // the symbol itself
    if (!isNamed) {
        descriptor.symbol = remoteObject(property.name);
    }

    return descriptor;
}

/**
 * The result of an evaluation or a call as CDP gives it.
 */
function evaluationResult(answer) {
    // no exception: the value alone
    if (answer.exception === undefined) {
        return { result: remoteObject(answer.value) };
    }

    // an exception: the result, and its details
    const exception = remoteObject(answer.exception);
    return thrownResult(exception);
}

/**
 * The answer of an evaluation that threw 'exception' (a RemoteObject): the
 * exception as its result, and its details.
 */
function thrownResult(exception) {
    return {
        result: exception,
        exceptionDetails: {
            exceptionId: 1,     // the only exception of the answer
            text: "Uncaught",   // V8's text for a thrown exception
            lineNumber: 0,      // no position given
            columnNumber: 0,
            exception,
        },
    };
}

/**
 * The answer to an evaluation that must have no side effect
 * (throwOnSideEffect): refused at once, nothing sent to the device. QuickJS
 * cannot tell whether code has side effects, and js-debug asks it for code
 * that may well have some: the completions after a call ("relay.toggle()."
 * would toggle the relay at each key typed) and helpers of the variables
 * view, which then show the object as it is. V8's error.
 */
function sideEffectRefusal() {
    // the error V8 throws
    const exception = {
        type: "object",
        subtype: "error",
        className: "EvalError",
        description: SIDE_EFFECT_REFUSAL,
    };

    return thrownResult(exception);
}

/**
 * The objectId of the object of the device kept by 'handle': "h:<handle>".
 */
function handleId(handle) {
    return `h:${handle}`;
}

/**
 * True if 'objectId' names an object of the device ("h:<handle>").
 */
function isHandleId(objectId) {
    return objectId.startsWith("h:");
}

/**
 * True if 'objectId' names a scope ("scope:<pause>:<level>:<index>").
 */
function isScopeId(objectId) {
    return objectId.startsWith("scope:");
}

/**
 * The handle of an objectId "h:<handle>".
 */
function handleOf(objectId) {
    // not an object of the device: refused
    if (!isHandleId(objectId)) {
        throw new CdpError(`unknown object ${objectId}`);
    }

    return Number(objectId.slice(2));   // after "h:"
}

/**
 * An object of the device known by its objectId, as a value for the session.
 */
function valueOfObjectId(objectId) {
    return { type: "object", handle: handleOf(objectId) };
}

/**
 * A CDP CallArgument as a value for the session.
 */
function fromCallArgument(argument) {
    // no argument: undefined
    if (argument === undefined) {
        return undefined;
    }

    // an object of the device
    if (argument.objectId !== undefined) {
        return valueOfObjectId(argument.objectId);
    }

    // "123n" is a bigint; "NaN", "Infinity", "-0"... numbers
    if (argument.unserializableValue !== undefined) {
        const text = argument.unserializableValue;
        const isBigInt = text.endsWith("n");
        if (isBigInt) {
            const digits = text.slice(0, -1);   // without its "n"
            return BigInt(digits);
        }

        return Number(text);
    }

    // any other value: as it is
    return argument.value;
}

// ### Files ###################################################################

/**
 * file:/// URL of an absolute path ('/' separators: "C:/x/y.js" or "/x/y.js").
 */
export function fileUrl(path) {
    // "/x/y.js" brings the third slash itself; "C:/x/y.js" does not
    const encoded = encodeURI(path);
    const isRooted = path.startsWith("/");
    return isRooted ? `file://${encoded}` : `file:///${encoded}`;
}

/**
 * True if the URL of a script matches a breakpoint of the client (its url,
 * or its urlRegex, a JS regular expression).
 */
function matchesUrl(breakpoint, url) {
    // a regular expression, when the breakpoint has one
    if (breakpoint.urlRegex !== undefined) {
        return new RegExp(breakpoint.urlRegex).test(url);
    }

    // else the URL itself
    return breakpoint.url === url;
}
