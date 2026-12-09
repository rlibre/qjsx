/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A debugging session with a device, for the debugger proxy (no CDP here:
// the CDP server sits on top of it). It speaks the debugger requests of the
// agent protocol (qjsx:protocol) and gives back names and source lines, read
// in the debug info of the package (qjsx:debuginfo).
//
//   const session = new DebugSession(device, index, { onPaused, onResumed, ... });
//   await session.attach();
//   await session.setBreakpoint("src/main.js", 12);
//   // onPaused({ reason, frames, exception, returnValue })
//   const scopes = await session.scopes(0);
//   const { value } = await session.evaluate("box.width * 2");
//   await session.stepOver();
//
// Lines and columns start at 0 (columns in UTF-16 code units), as in CDP.
//
// What the session does by itself:
//   - SCRIPT_LOADED: sets the statement stops of every function of the module
//     (pause and steps) and the breakpoints kept for it, then RESUME;
//   - STARTED: takes the package of the new build id (redeployed, restarted)
//     and resolves the kept breakpoints again by line;
//   - PAUSED: reads the stack and gives it, resolved, to onPaused; the
//     variables are read on demand (scopes()).
// Device events are handled one at a time, in order; the session takes the
// onEvent handler of the device and passes every event on to the previous
// one.
//
// Values come decoded from the protocol (decodeValue below):
//   { type: "undefined" | "null" | "boolean" | "number" | "string", value }
//   { type: "string", value: its start, truncated: true, length, handle }
//                                  a string longer than a value carries: its
//                                  start (cut between two characters), its
//                                  length in UTF-16 units; the handle gives it
//                                  whole back to the device
//   { type: "bigint", value: decimal text }
//   { type: "bigint", value: its first characters, truncated: true, length, handle }
//                                  a BigInt longer than a value carries
//   { type: "symbol", handle, description }
//   { type: "object", handle, kind, className, description, size, location }
//   { type: "uninitialized" }      a variable in its temporal dead zone
// Objects stay on the device: their handles live in the "pause" group
// (released when the program resumes), or in the "console" group when the
// program is not paused.

import { compile } from "sys/compiler";
import {
    KIND, KEY, VALUE, OBJECT_KIND, STEP_KIND, STOP_KIND, EXCEPTION_MODE, SLOT_KIND, GROUP, PAUSE_REASON,
    PROPERTY, DEFAULT_MAX_MESSAGE, encodeStops, splitStops, stopsSize, nameOf,
} from "qjsx:protocol";
import { VARIABLE_FLAG } from "qjsx:debuginfo";
import { DeviceError } from "qjsx:device";

// ### Constants ###############################################################

// Name of the function compiled for an evaluation or a call, as the compiler
// records it.
const EVALUATION_NAME = "<debugger>";

// Attempts of a call of a function given by its source: the second one loads
// the function again when the device no longer knows its handle.
const CALL_ATTEMPTS = 2;

// The error the device answers to a CALL of a handle it does not know (its
// text in common/agent/debugger.cpp: "CALL: invalid FUNCTION").
const UNKNOWN_FUNCTION = /invalid FUNCTION/;

// Bytes of a SET_STOPS message besides its module name and its DATA.
const SET_STOPS_OVERHEAD = 32;

// Protocol value of each mode of pause on exceptions, by its name.
const EXCEPTION_MODES = {
    none: EXCEPTION_MODE.NONE,
    uncaught: EXCEPTION_MODE.UNCAUGHT,
    all: EXCEPTION_MODE.ALL,
};

// #############################################################################

/**
 * A debugging session with a device (see the top of the file).
 */
export class DebugSession {
    /**
     * device: an opened qjsx:device Device, with a session (hello) done;
     * index: a qjsx:debuginfo PackageIndex;
     * handlers: onPaused(pause), onResumed(), onScriptLoaded(module, script),
     * onStarted(pkg, buildId), onExited(code), onError(error),
     * onWarning(text): something the user should know, the session goes on
     */
    constructor(device, index, handlers = {}) {
        // the device, the packages and the handlers of the user
        this.device = device;                     // the opened Device (qjsx:device)
        this.index = index;                       // the PackageIndex (qjsx:debuginfo)
        this.handlers = handlers;                 // the handlers of the user (see above)

        // the program of the device: its package, its modules, its breakpoints
        this.buildId = undefined;                 // build id of the package of the device
        this.package = undefined;                 // its DebugPackage; undefined if not found
        this.loadedModules = new Set();           // modules the running program has loaded
        this.breakpoints = new Map();             // id -> { id, module, line, column, location, number, pcs }
        this.nextBreakpointId = 1;                // id of the next breakpoint made
        this.appliedStops = new Map();            // module -> Set of the function numbers with breakpoints on the device
        this.paused = null;                       // { reason, frames } while the program is paused
        this.loadedFunctions = new Map();         // "json:" or "value:" + source -> handle of a function loaded in this run

        // the handlers of this session: those of the device, onEvent apart
        const ownHandlers = Object.assign({}, device.handlers);

        // its onEvent: every device event queued here
        ownHandlers.onEvent = (kind, payload) => {
            this.queueEvent(kind, payload);
        };

        // device events: passed on to the previous handler, then handled in
        // order, until detach()
        this.detached = false;                    // true once detach() began: no event handled any more
        this.events = Promise.resolve();          // the last event queued, settled once handled
        this.previousHandlers = device.handlers;  // handlers of the device before this session
        this.ownHandlers = ownHandlers;           // handlers of this session, set on the device
        device.handlers = this.ownHandlers;
    }

    // ### Session #############################################################

    /**
     * Turns debugging on and takes the package installed on the device. A
     * program already running has loaded some modules: their stops are set
     * now. Returns { running, buildId, package }.
     */
    async attach() {
        // debugging on
        await this.device.request(KIND.DEBUG_ATTACH);

        // the installed package: the one running, or the next one to run
        const info = await this.device.request(KIND.INFO);
        const installed = info.get(KEY.BUILD_ID);
        const hasPackage = installed !== null && installed !== undefined;
        if (hasPackage) {
            this.usePackage(installed);
        }

        // the modules already loaded by a running program (none without a
        // program: the device refuses LIST_SCRIPTS then)
        const running = info.get(KEY.RUNNING);
        let scripts = [];
        if (running) {
            scripts = await this.listScripts();
        }

        // each one: its stops set now
        for (const module of scripts) {
            this.loadedModules.add(module);
            await this.setModuleStops(module);
        }

        return { running, buildId: this.buildId, package: this.package };
    }

    /**
     * The modules loaded by the running program; [] if it ended meanwhile.
     */
    async listScripts() {
        try {
            // the modules, as the device lists them
            const answer = await this.device.request(KIND.LIST_SCRIPTS);
            return answer.get(KEY.SCRIPTS);
        } catch (error) {
            // the device refuses when no program runs: no module
            if (error instanceof DeviceError) {
                return [];
            }

            // any other error: thrown on
            throw error;
        }
    }

    /**
     * Gives the device its event handler back, then turns debugging off
     * (stops removed, a paused program resumes).
     */
    async detach() {
        // first, at once: this session handles no more events. Another
        // session may be made while DEBUG_DETACH is on its way (a client
        // that replaces another): it must not lose the events
        this.detached = true;
        this.paused = null;

        // give the handlers back, unless a newer session put its own over
        // ours: ours then only passes the events on (queueEvent)
        const ownAreInstalled = this.device.handlers === this.ownHandlers;
        if (ownAreInstalled) {
            this.device.handlers = this.previousHandlers;
        }

        // then debugging off on the device
        await this.device.request(KIND.DEBUG_DETACH);
    }

    /**
     * Takes the package of 'buildId' and resolves the breakpoints again in it.
     */
    usePackage(buildId) {
        // the package of that build, if the index has it
        this.buildId = buildId;
        this.package = this.index.find(buildId);

        // every kept breakpoint, placed again in it
        for (const breakpoint of this.breakpoints.values()) {
            this.resolveBreakpoint(breakpoint);
        }
    }

    // ### Breakpoints #########################################################

    /**
     * A breakpoint at (line, column) of a module, kept by the session and set
     * again in every run. Returns { id, location }: 'location' is where it
     * really is (a line without statement slides to the next one), null
     * while the module is not in the package known yet. Returns null if the
     * module has no statement from there on.
     */
    async setBreakpoint(module, line, column = 0) {
        // a new id
        const id = this.nextBreakpointId;
        this.nextBreakpointId++;

        // the breakpoint, not placed yet
        const breakpoint = {
            id,
            module,
            line,
            column,
            location: null,
            number: 0,
            pcs: [],
        };

        // where it goes; a known module without statement from there: no
        // breakpoint
        const isResolved = this.resolveBreakpoint(breakpoint);
        const scriptKnown = this.package?.script(module) !== undefined;
        if (scriptKnown && !isResolved) {
            return null;
        }

        // kept, and sent to the device if the module is loaded
        this.breakpoints.set(breakpoint.id, breakpoint);
        await this.applyBreakpoints(module);
        return { id: breakpoint.id, location: breakpoint.location };
    }

    /**
     * Removes a breakpoint (no-op for an unknown id).
     */
    async removeBreakpoint(id) {
        // an unknown id: nothing to remove
        const breakpoint = this.breakpoints.get(id);
        if (breakpoint === undefined) {
            return;
        }

        // forgotten, and the breakpoints of its module sent again
        this.breakpoints.delete(id);
        await this.applyBreakpoints(breakpoint.module);
    }

    /**
     * { module, location, number, pcs } of a kept breakpoint ('location' null
     * and 'pcs' empty while it is not resolved; 'number' the function, 'pcs'
     * its offsets in it), or undefined for an unknown id.
     */
    breakpointLocation(id) {
        // an unknown id: no location
        const breakpoint = this.breakpoints.get(id);
        if (breakpoint === undefined) {
            return undefined;
        }

        // where it is
        return {
            module: breakpoint.module,
            location: breakpoint.location,
            number: breakpoint.number,
            pcs: breakpoint.pcs,
        };
    }

    /**
     * Finds where a breakpoint goes in the current package. False if its
     * module is unknown or has no statement from its line on.
     */
    resolveBreakpoint(breakpoint) {
        // no package, no such module, or no statement from there: not placed
        const script = this.package?.script(breakpoint.module);
        const found = script?.breakpointAt(breakpoint.line, breakpoint.column);
        const isNotFound = found === undefined || found === null;
        if (isNotFound) {
            breakpoint.location = null;
            breakpoint.pcs = [];
            return false;   // not resolved
        }

        // found: its position and its offsets
        breakpoint.location = { line: found.line, column: found.column };
        breakpoint.number = found.number;
        breakpoint.pcs = found.pcs;
        return true;        // resolved
    }

    /**
     * Sends the breakpoints of a loaded module to the device. SET_STOPS
     * replaces the breakpoints of the functions it lists: the functions that
     * had some and have none now are listed too, with no offset.
     */
    async applyBreakpoints(module) {
        // a module not loaded: its breakpoints are sent when it loads
        if (!this.loadedModules.has(module)) {
            return;
        }

        // the offsets per function, from the kept breakpoints of the module
        const offsetsByFunction = new Map();

        for (const breakpoint of this.breakpoints.values()) {
            // another module, or not resolved: nothing to send for it
            const isElsewhere = breakpoint.module !== module || breakpoint.location === null;
            if (isElsewhere) {
                continue;
            }

            // the offsets of its function, made at its first breakpoint
            let offsets = offsetsByFunction.get(breakpoint.number);
            if (offsets === undefined) {
                offsets = new Set();
                offsetsByFunction.set(breakpoint.number, offsets);
            }

            // its own offsets added
            for (const pc of breakpoint.pcs) {
                offsets.add(pc);
            }
        }

        // these functions, and those that had breakpoints before
        const previous = this.appliedStops.get(module) ?? new Set();
        const numbers = new Set(previous);

        for (const number of offsetsByFunction.keys()) {
            numbers.add(number);
        }

        // no function has or had breakpoints: nothing to send
        if (numbers.size === 0) {
            return;
        }

        // one entry per function: its offsets, none for a function that has
        // no breakpoint any more
        const functions = [];

        for (const number of numbers) {
            const hasOffsets = offsetsByFunction.has(number);
            const offsets = hasOffsets ? Array.from(offsetsByFunction.get(number)) : [];
            functions.push({ number, offsets });
        }

        // sent, then remembered
        await this.sendStops(module, STOP_KIND.BREAKPOINTS, functions);
        this.appliedStops.set(module, new Set(offsetsByFunction.keys()));
    }

    /**
     * Sends SET_STOPS of 'kind' for 'functions' of 'module', in as many
     * messages as the device's largest message needs (splitStops).
     */
    async sendStops(module, kind, functions) {
        // room left for DATA in one message
        const moduleBytes = new TextEncoder().encode(module).length;
        const maxMessage = this.device.maxMessage ?? DEFAULT_MAX_MESSAGE;
        const maxData = maxMessage - SET_STOPS_OVERHEAD - moduleBytes;

        // statement stops: a function whose stops do not fit in one message
        // is left without them (about 2000 statements with the 8 KB messages
        // of a board without PSRAM)
        let sent = functions;
        if (kind === STOP_KIND.STATEMENTS) {
            sent = this.withoutTooLong(module, functions, maxData);
        }

        // the functions in groups that fit in a message
        for (const group of splitStops(sent, maxData)) {
            // one message: the stops of the functions of the group
            await this.device.request(KIND.SET_STOPS, {
                [KEY.MODULE]: module,
                [KEY.STOP_KIND]: kind,
                [KEY.DATA]: encodeStops(group),
            });
        }
    }

    /**
     * The functions of 'module' whose stops fit in 'maxBytes'; each one left
     * out is told by onWarning: pauses and steps do not stop in it.
     */
    withoutTooLong(module, functions, maxBytes) {
        // the functions kept, in their order
        const kept = [];

        for (const entry of functions) {
            // fits in one message: kept, nothing to tell
            const fits = stopsSize(entry) <= maxBytes;
            if (fits) {
                kept.push(entry);
                continue;
            }

            // too long: left out, and told
            const script = this.package?.script(module);
            const name = script?.functionName(entry.number) ?? `function ${entry.number}`;
            const stops = entry.offsets.length;
            this.handlers.onWarning?.(`${module}: ${name}() has too many statements (${stops} stops) for one message of the device: pauses and steps will not stop in it`);
        }

        return kept;
    }

    /**
     * Statement stops (pause and steps) and breakpoints of a loaded module.
     * Nothing for a module the package does not know.
     */
    async setModuleStops(module) {
        // a module the package does not know: no stop
        const script = this.package?.script(module);
        if (script === undefined) {
            return;
        }

        // its statements, then its breakpoints
        await this.sendStops(module, STOP_KIND.STATEMENTS, script.statementStops());
        await this.applyBreakpoints(module);
    }

    // ### Execution ###########################################################

    /**
     * When to pause on a thrown value: "none", "uncaught" or "all".
     */
    async setPauseOnExceptions(mode) {
        // the protocol value of the mode; an unknown mode is an error
        const value = EXCEPTION_MODES[mode];
        if (value === undefined) {
            throw new Error(`pause on exceptions: unknown mode '${mode}'`);
        }

        // sent to the device
        await this.device.request(KIND.SET_EXCEPTIONS, { [KEY.MODE]: value });
    }

    /**
     * Pauses the program at its next statement (PAUSED follows).
     */
    async pause() {
        await this.device.request(KIND.PAUSE);
    }

    /**
     * Resumes a paused program.
     */
    async resume() {
        await this.device.request(KIND.RESUME);
    }

    /**
     * Resumes until the next statement, entering the functions called.
     */
    async stepInto() {
        await this.device.request(KIND.STEP, { [KEY.STEP]: STEP_KIND.INTO });
    }

    /**
     * Resumes until the next statement of this frame or of a caller.
     */
    async stepOver() {
        await this.device.request(KIND.STEP, { [KEY.STEP]: STEP_KIND.OVER });
    }

    /**
     * Resumes until the next statement of a caller.
     */
    async stepOut() {
        await this.device.request(KIND.STEP, { [KEY.STEP]: STEP_KIND.OUT });
    }

    // ### Device events #######################################################

    /**
     * Passes the event on to the previous handler, and queues it here (not
     * after detach()).
     */
    queueEvent(kind, payload) {
        // the previous handler first, whatever this session does
        this.previousHandlers.onEvent?.(kind, payload);

        // after detach(): passed on only, not handled here
        if (this.detached) {
            return;
        }

        // handled after the events queued before it; a failure goes to onError
        this.events = this.events.then(() => {
            return this.handleEvent(kind, payload);
        }).catch(error => {
            return this.reportError(error);
        });
    }

    /**
     * Gives an error to the onError handler of the user, if any; returns
     * what that handler returns.
     */
    reportError(error) {
        return this.handlers.onError?.(error);
    }

    /**
     * Calls the handler 'name' of the user, if any, without awaiting it (it
     * may step or resume, which brings the next events). A promise it returns
     * that rejects goes to onError: an event handler that fails must not end
     * the program that uses the session (an unhandled rejection would).
     */
    callHandler(name, ...args) {
        // the handler, if the user gave one
        const result = this.handlers[name]?.(...args);

        // a promise: its rejection goes to onError
        if (result instanceof Promise) {
            result.catch(error => {
                return this.reportError(error);
            });
        }
    }

    /**
     * One device event. The handlers of the user are called through
     * callHandler(), not awaited. An event queued before detach() is not
     * handled.
     */
    async handleEvent(kind, payload) {
        // queued before detach(): no longer for this session
        if (this.detached) {
            return;
        }

        switch (kind) {
            case KIND.SCRIPT_LOADED: {
                // the module is loaded
                const module = payload.get(KEY.MODULE);
                this.loadedModules.add(module);

                // it waits for RESUME: set its stops first (RESUME even if
                // that fails, else the program would wait for ever)
                try {
                    await this.setModuleStops(module);
                } finally {
                    await this.device.request(KIND.RESUME);
                }

                // then the user
                this.callHandler("onScriptLoaded", module, this.package?.script(module));
                break;
            }
            case KIND.STARTED: {
                // a new run: nothing loaded yet, maybe another package
                this.forgetRun();
                this.usePackage(payload.get(KEY.BUILD_ID));
                this.callHandler("onStarted", this.package, this.buildId);
                break;
            }
            case KIND.EXITED: {
                // the run ended: nothing loaded, not paused any more
                this.forgetRun();
                this.paused = null;
                this.callHandler("onExited", payload.get(KEY.CODE));
                break;
            }
            case KIND.PAUSED: {
                // the stack, resolved, and why the program paused
                const frames = await this.readStack();
                const reason = lowerName(PAUSE_REASON, payload.get(KEY.REASON));
                this.paused = { reason, frames };

                // the exception or the return value, when the pause has one
                const pause = { reason, frames };
                if (payload.has(KEY.EXCEPTION)) {
                    pause.exception = decodeValue(payload.get(KEY.EXCEPTION));
                    pause.uncaught = payload.get(KEY.UNCAUGHT) === true;
                }

                if (payload.has(KEY.RETURN_VALUE)) {
                    pause.returnValue = decodeValue(payload.get(KEY.RETURN_VALUE));
                }

                // then the user
                this.callHandler("onPaused", pause);
                break;
            }
            case KIND.RESUMED: {
                // the program runs again: no pause any more, then the user
                this.paused = null;
                this.callHandler("onResumed");
                break;
            }
            default: {
                // any other event: not for the session
                break;
            }
        }
    }

    /**
     * Forgets what belongs to the run of the program: its loaded modules,
     * the breakpoints set in them, its loaded functions.
     */
    forgetRun() {
        this.loadedModules.clear();
        this.appliedStops.clear();
        this.loadedFunctions.clear();
    }

    /**
     * The stack of the pause, level 0 first:
     *   { level, id, native, module, number, pc, functionName, line, column, script }
     * A native frame has native true and no position; a frame of a module
     * the package does not know has no line.
     */
    async readStack() {
        // the frames of the device (in several answers for a deep stack)
        const answer = await this.requestPages(KIND.GET_STACK, {}, [KEY.FRAMES]);
        const frames = answer.get(KEY.FRAMES);
        const resolved = [];

        // each one resolved, level 0 first
        for (let level = 0; level < frames.length; level++) {
            resolved.push(this.resolveFrame(frames[level], level));
        }

        return resolved;
    }

    /**
     * A frame of the device ([id, module, number, pc]) at 'level' of the
     * stack, resolved with the debug info (see readStack()).
     */
    resolveFrame(raw, level) {
        // what the device sends of the frame
        const [id, module, number, pc] = raw;

        // a native frame: no module, no position
        if (module === null) {
            return { level, id, native: true, module: null, functionName: "(native)" };
        }

        // the level 0 stops at its instruction; the others are after a call
        const script = this.package?.script(module);
        const isTop = level === 0;
        const location = script?.location(number, pc, { exact: isTop });
        const functionName = script?.functionName(number) ?? `(function ${number})`;

        // the frame, with its function and its position
        return {
            level,
            id,
            native: false,
            module,
            number,
            pc,
            functionName,
            line: location?.line,
            column: location?.column,
            script,
        };
    }

    // ### Variables ###########################################################

    /**
     * The frame at 'level' of the pause; throws if the program is not paused
     * or the frame has no debug info.
     */
    pausedFrame(level) {
        // not paused: no frame
        if (this.paused === null) {
            throw new Error("the program is not paused");
        }

        // no frame at that level
        const frame = this.paused.frames[level];
        if (frame === undefined) {
            throw new Error(`no frame at level ${level}`);
        }

        // a native frame, or one of a module the package does not know
        const hasNoDebugInfo = frame.native || frame.script === undefined;
        if (hasNoDebugInfo) {
            throw new Error(`no debug info for the frame at level ${level}`);
        }

        return frame;
    }

    /**
     * The scopes of the variables visible in a frame (see
     * ScriptInfo.scopesAt), with the descriptions of the slots.
     */
    scopesOf(frame) {
        return frame.script.scopesAt(frame.number, frame.pc, { exact: frame.level === 0 });
    }

    /**
     * The values of the slots of a frame, as sent by the device (not
     * decoded): { [slotKind]: [value] } for the kinds asked.
     */
    async readSlots(level, slotKinds) {
        // the values by kind of slot
        const values = {};

        // one request (in pages) per kind
        for (const slotKind of slotKinds) {
            const fields = { [KEY.LEVEL]: level, [KEY.SLOT_KIND]: slotKind, [KEY.GROUP]: GROUP.PAUSE };
            const answer = await this.requestPages(KIND.GET_SLOTS, fields, [KEY.VALUES]);
            values[slotKind] = answer.get(KEY.VALUES);
        }

        return values;
    }

    /**
     * The whole arrays 'itemKeys' (a Map key -> items) of a request the device
     * answers in pages (GET_STACK, GET_SLOTS, GET_PROPERTIES: as many items as
     * fit in a message, and NEXT, the item to ask from, while some are left).
     */
    async requestPages(kind, fields, itemKeys) {
        // an empty array per key
        const items = new Map();

        for (const key of itemKeys) {
            items.set(key, []);
        }

        // the pages, from the first item, while the device has more
        let start = 0;

        while (start !== undefined) {
            // this page: the fields, from 'start'
            const pageFields = Object.assign({}, fields);
            pageFields[KEY.START] = start;
            const answer = await this.device.request(kind, pageFields);

            // its items added to the arrays
            for (const key of itemKeys) {
                const received = answer.get(key) ?? [];
                const list = items.get(key);

                for (const item of received) {
                    list.push(item);
                }
            }

            // the next page must start further on: never the same page again
            const next = answer.get(KEY.NEXT);
            const movesBack = next !== undefined && next <= start;
            if (movesBack) {
                throw new Error(`the device answered a page that does not move on (${next} after ${start})`);
            }

            start = next;
        }

        return items;
    }

    /**
     * The variables of a frame of the pause, by scope, innermost first:
     *   [{ kind: "block" | "local" | "closure", variables: [{ name, value }] }]
     */
    async scopes(level) {
        // the frame and its scopes
        const frame = this.pausedFrame(level);
        const scopes = this.scopesOf(frame);

        // every variable, all scopes together
        const all = [];

        for (const scope of scopes) {
            for (const variable of scope.variables) {
                all.push(variable);
            }
        }

        // read the slots of the kinds these variables use (a constant of
        // the module has no slot: its value comes from the debug info)
        const values = await this.readSlots(level, slotKindsOf(all));

        // the scopes with the values of their variables
        const result = [];

        for (const scope of scopes) {
            const variables = [];

            for (const variable of scope.variables) {
                variables.push({ name: variable.name, value: variableValue(variable, values) });
            }

            result.push({ kind: scope.kind, variables });
        }

        return result;
    }

    /**
     * The value of 'this' in a frame of the pause, or undefined when the
     * function has no 'this' slot (QuickJS makes one only when the function
     * uses 'this').
     */
    async thisOf(level) {
        // no 'this' slot: undefined
        const frame = this.pausedFrame(level);
        const slot = frame.script.thisSlot(frame.number);
        if (slot === null) {
            return undefined;
        }

        // its value, read on the device
        const values = await this.readSlots(level, [slot.slotKind]);
        return decodeValue(slotValue(values, slot));
    }

    /**
     * The visible variable 'name' of a frame (the innermost one), or undefined.
     */
    findVariable(frame, name) {
        for (const scope of this.scopesOf(frame)) {
            for (const variable of scope.variables) {
                // the first one of that name, innermost scope first: found
                if (variable.name === name) {
                    return variable;
                }
            }
        }

        // no visible variable of that name
        return undefined;
    }

    /**
     * Changes a variable of a frame of the pause. 'value': a primitive, or a
     * value given by the session (an object by its handle).
     */
    async setVariable(level, name, value) {
        // a visible variable
        const frame = this.pausedFrame(level);
        const variable = this.findVariable(frame, name);
        if (variable === undefined) {
            throw new Error(`no variable '${name}' here`);
        }

        // that is not a constant
        const isConst = variable.flags & VARIABLE_FLAG.CONST;
        if (isConst) {
            throw new Error(`'${name}' is a constant`);
        }

        // its slot on the device
        await this.device.request(KIND.SET_SLOT, {
            [KEY.LEVEL]: level,
            [KEY.SLOT_KIND]: variable.slotKind,
            [KEY.INDEX]: variable.index,
            [KEY.VALUE]: encodeValue(value),
        });
    }

    /**
     * Own properties of an object of the device:
     *   { properties: [{ name, writable, enumerable, configurable, accessor,
     *     value, getter, setter }], internals: [{ name, value }] }
     * 'name' is a text, or a symbol value. Getters are never called.
     */
    async properties(handle) {
        // the handles of the values go to the group of the pause, or of the console
        const fields = { [KEY.HANDLE]: handle, [KEY.GROUP]: this.currentGroup() };
        const answer = await this.requestPages(KIND.GET_PROPERTIES, fields, [KEY.PROPERTIES, KEY.INTERNALS]);

        // the properties, their flags decoded
        const properties = [];

        for (const entry of answer.get(KEY.PROPERTIES)) {
            properties.push(decodeProperty(entry));
        }

        // the internals ([[PrototypeOf]]...)
        const internals = [];

        for (const [name, value] of answer.get(KEY.INTERNALS)) {
            internals.push({ name, value: decodeValue(value) });
        }

        return { properties, internals };
    }

    /**
     * Frees an object of the device kept by its handle (no-op for an unknown
     * one).
     */
    async release(handle) {
        await this.device.request(KIND.RELEASE, { [KEY.HANDLE]: handle });
    }

    /**
     * Frees every object of the device kept for the debug console (the
     * evaluations made while the program runs).
     */
    async releaseConsole() {
        await this.device.request(KIND.RELEASE, { [KEY.GROUP]: GROUP.CONSOLE });
    }

    /**
     * The group of the handles made now: the pause's while the program is
     * paused (released when it resumes), else the console's.
     */
    currentGroup() {
        const isPaused = this.paused !== null;
        return isPaused ? GROUP.PAUSE : GROUP.CONSOLE;
    }

    // ### Evaluation ##########################################################

    /**
     * Evaluates an expression on the device: { value } or { exception }.
     * Paused: in the frame at 'level', which sees the variables of that
     * frame. Wrapped in a function whose parameters are these variables (the
     * innermost of a name), compiled here, loaded and called on the device
     * with their values and 'this'. The parameters are copies: an assignment
     * does not change the variable of the program (setVariable does).
     * Not paused: in the global scope.
     * 'returnByValue': the result comes back as a plain JS value (through
     * JSON on the device: { type, value }), not as a handle.
     */
    async evaluate(expression, { level = 0, returnByValue = false } = {}) {
        // paused: in a frame; else in the global scope
        const isPaused = this.paused !== null;
        const group = this.currentGroup();

        // the variables of the frame and 'this', with their values; none in
        // the global scope
        let parameters = { names: [], argumentValues: [], thisValue: undefined };
        if (isPaused) {
            parameters = await this.frameArguments(level);
        }

        // the wrapper's result: the expression (the line break keeps a
        // trailing '//' comment out of the code)
        const result = returnByValue ? `JSON.stringify((${expression}\n))` : `(${expression}\n)`;

        // compiled here: a syntax error never reaches the device, it is the
        // exception
        const compiled = compileWrapper(parameters.names, result);
        if (compiled.exception !== undefined) {
            return compiled;
        }

        // loaded on the device; refused: its error
        const loaded = await this.loadFunction(compiled.bytecode, group);
        if (loaded.exception !== undefined) {
            return loaded;
        }

        // called with the values
        const answer = await this.callLoaded(loaded.handle, parameters.thisValue, parameters.argumentValues, group);
        return callResult(answer, returnByValue);
    }

    /**
     * The parameters of an evaluation in the frame at 'level' of the pause:
     * { names, argumentValues, thisValue }, the values in the protocol
     * encoding (objects by their handles).
     */
    async frameArguments(level) {
        // the visible variables of the frame, and its 'this' slot
        const frame = this.pausedFrame(level);
        const parameters = this.parametersOf(frame);
        const thisSlot = frame.script.thisSlot(frame.number);

        // read the slots of the variables, and of 'this' if the function has one
        const slotKinds = slotKindsOf(parameters);
        if (thisSlot !== null) {
            slotKinds.add(thisSlot.slotKind);
        }

        // their values, read on the device
        const values = await this.readSlots(level, slotKinds);

        // the variables in slots, with their values
        const names = [];
        const argumentValues = [];

        for (const variable of parameters) {
            // a constant of the module: added after them
            if (isConstant(variable)) {
                continue;
            }

            // a variable in its temporal dead zone cannot be passed
            const raw = slotValue(values, variable);
            if (isUninitialized(raw)) {
                continue;
            }

            names.push(variable.name);
            argumentValues.push(toDevice(raw));
        }

        // the constants of the module, with their values from the debug info
        for (const variable of parameters) {
            // a variable in a slot: added above
            if (!isConstant(variable)) {
                continue;
            }

            names.push(variable.name);
            argumentValues.push(encodeValue(variable.constant));
        }

        // 'this', if the function has one
        let thisValue = undefined;
        if (thisSlot !== null) {
            thisValue = toDevice(slotValue(values, thisSlot));
        }

        return { names, argumentValues, thisValue };
    }

    /**
     * Calls a function given by its source text (a function expression, as
     * in CDP's Runtime.callFunctionOn) on the device: { value } or
     * { exception }. 'thisValue' and 'args': values given by the session, or
     * primitives. The function is compiled and loaded once per source text,
     * and kept (persistent group) until the run ends. 'returnByValue': as in
     * evaluate(). A handle the device no longer knows (a run started while
     * the function was loaded: the device freed it; handle numbers are never
     * used again) makes the function load again, once.
     */
    async callFunction(declaration, { thisValue, args = [], returnByValue = false } = {}) {
        // one function per source text and way of giving its result; the
        // handles of the call in the group of the pause, or of the console
        const mode = returnByValue ? "json" : "value";
        const cacheKey = `${mode}:${declaration}`;
        const group = this.currentGroup();

        for (let attempt = 1; attempt <= CALL_ATTEMPTS; attempt++) {
            // the function on the device; it cannot be: why
            const loaded = await this.loadedFunction(cacheKey, declaration, returnByValue);
            if (loaded.exception !== undefined) {
                return loaded;
            }

            // called: what it gave is the answer; a failure may be a handle
            // the device no longer knows
            try {
                const answer = await this.callLoaded(loaded.handle, encodeValue(thisValue), args.map(encodeValue), group);
                return callResult(answer, returnByValue);
            } catch (error) {
                // no attempt left: thrown on
                const isLastAttempt = attempt === CALL_ATTEMPTS;
                if (isLastAttempt) {
                    throw error;
                }

                // any error but a handle unknown to the device: thrown on
                const isUnknownFunction = UNKNOWN_FUNCTION.test(error.message);
                if (!isUnknownFunction) {
                    throw error;
                }

                // its handle unknown to the device: forgotten, and the next
                // attempt loads it again
                this.loadedFunctions.delete(cacheKey);
            }
        }
    }

    /**
     * A function given by its source text, on the device: { handle } loaded
     * before in this run, or compiled and loaded now (then remembered for the
     * rest of the run), or { exception } when it cannot be compiled or the
     * device refused it.
     */
    async loadedFunction(cacheKey, declaration, returnByValue) {
        // loaded before in this run: its handle
        const known = this.loadedFunctions.get(cacheKey);
        if (known !== undefined) {
            return { handle: known };
        }

        // the wrapper's result: the function applied to the 'this' and the
        // arguments of the wrapper
        const called = `(${declaration}\n).apply(this, arguments)`;
        const result = returnByValue ? `JSON.stringify(${called})` : called;

        // compiled here: a syntax error never reaches the device, it is the
        // exception
        const compiled = compileWrapper([], result);
        if (compiled.exception !== undefined) {
            return compiled;
        }

        // loaded for the rest of the run, and remembered (not when the device
        // refused it: its error)
        const loaded = await this.loadFunction(compiled.bytecode, GROUP.PERSISTENT);
        if (loaded.exception === undefined) {
            this.loadedFunctions.set(cacheKey, loaded.handle);
        }

        return loaded;
    }

    /**
     * LOAD_FUNCTION of host-compiled bytecode whose completion value is a
     * function: { handle } of the function in 'group', or { exception }
     * decoded when the device could not load it (bytecode of another
     * version, no memory left).
     */
    async loadFunction(bytecode, group) {
        // the bytecode, run on the device
        const answer = await this.device.request(KIND.LOAD_FUNCTION, { [KEY.DATA]: bytecode, [KEY.GROUP]: group });

        // refused by the device: its error
        if (answer.has(KEY.EXCEPTION)) {
            return { exception: decodeValue(answer.get(KEY.EXCEPTION)) };
        }

        // the function, as [VALUE.HANDLE, handle]
        const value = answer.get(KEY.VALUE);
        return { handle: value[1] };
    }

    /**
     * CALL of a function loaded on the device: { value } or { exception },
     * decoded.
     */
    async callLoaded(handle, thisValue, argumentValues, group) {
        // the call, by the handle of the function
        const answer = await this.device.request(KIND.CALL, {
            [KEY.FUNCTION]: [VALUE.HANDLE, handle],
            [KEY.THIS]: thisValue,
            [KEY.ARGUMENTS]: argumentValues,
            [KEY.GROUP]: group,
        });

        // it threw: what it threw
        if (answer.has(KEY.EXCEPTION)) {
            return { exception: decodeValue(answer.get(KEY.EXCEPTION)) };
        }

        // what it returned
        return { value: decodeValue(answer.get(KEY.VALUE)) };
    }

    /**
     * The variables visible in a frame, one per name (the innermost scope
     * wins), as parameters of an evaluation.
     */
    parametersOf(frame) {
        // the variables by name; the scopes from the innermost, so the first
        // variable of a name wins
        const byName = new Map();

        for (const scope of this.scopesOf(frame)) {
            for (const variable of scope.variables) {
                if (!byName.has(variable.name)) {
                    byName.set(variable.name, variable);
                }
            }
        }

        return Array.from(byName.values());
    }
}

// ### Variables ###############################################################

/**
 * True for a constant of the module that has no slot on the device (the
 * compiler replaced it by its value, see ScriptInfo.constants).
 */
function isConstant(variable) {
    return variable.constant !== undefined;
}

/**
 * The kinds of the slots that hold 'variables', in their order (a constant
 * of the module has no slot).
 */
function slotKindsOf(variables) {
    const kinds = new Set();

    for (const variable of variables) {
        // a constant of the module: no slot
        if (isConstant(variable)) {
            continue;
        }

        kinds.add(variable.slotKind);
    }

    return kinds;
}

/**
 * The raw value of a slot ({ slotKind, index }: a variable or a 'this'
 * slot) in values read on the device ({ [slotKind]: [value] }).
 */
function slotValue(values, slot) {
    return values[slot.slotKind][slot.index];
}

/**
 * The value of a variable, decoded: its slot in 'values', or the debug info
 * for a constant of the module.
 */
function variableValue(variable, values) {
    // a constant of the module: its value from the debug info
    if (isConstant(variable)) {
        return { type: typeof variable.constant, value: variable.constant };
    }

    // the others: their slot
    return decodeValue(slotValue(values, variable));
}

/**
 * A property as sent by the device ([name, flags, value, getter, setter]),
 * its flags decoded: { name, writable, enumerable, configurable, accessor,
 * value, getter, setter }.
 */
function decodeProperty(entry) {
    // its parts; the ACCESSOR flag tells a getter / setter pair
    const [name, flags, value, getter, setter] = entry;
    const isAccessor = (flags & PROPERTY.ACCESSOR) !== 0;

    // an accessor has a getter and a setter, a data property a value
    return {
        name: propertyName(name),
        writable: (flags & PROPERTY.WRITABLE) !== 0,
        enumerable: (flags & PROPERTY.ENUMERABLE) !== 0,
        configurable: (flags & PROPERTY.CONFIGURABLE) !== 0,
        accessor: isAccessor,
        value: isAccessor ? undefined : decodeValue(value),
        getter: isAccessor ? decodeValue(getter) : undefined,
        setter: isAccessor ? decodeValue(setter) : undefined,
    };
}

// ### Values ##################################################################

/**
 * A value sent by the device (protocol encoding, see qjsx:protocol) as a JS
 * record (see the top of this file).
 */
export function decodeValue(raw) {
    // null: a plain CBOR value
    if (raw === null) {
        return { type: "null", value: null };
    }

    // the other primitives: plain CBOR values
    if (!Array.isArray(raw)) {
        return { type: typeof raw, value: raw };
    }

    // the others: an array starting with a tag
    const tag = raw[0];
    switch (tag) {
        case VALUE.OBJECT: {
            // [OBJECT, handle, kind, className, description, size, location]
            const [, handle, kind, className, description, size, location] = raw;
            const hasSize = size >= 0;
            const hasLocation = Array.isArray(location);

            // the object by its handle, with what describes it
            return {
                type: "object",
                handle,
                kind: lowerName(OBJECT_KIND, kind),
                className,
                description,
                size: hasSize ? size : undefined,
                location: hasLocation ? { module: location[0], number: location[1] } : null,
            };
        }
        case VALUE.SYMBOL: {
            // [SYMBOL, handle, description]
            return { type: "symbol", handle: raw[1], description: raw[2] };
        }
        case VALUE.BIGINT: {
            // a long one: its first characters, its handle and its length
            if (isLongBigInt(raw)) {
                const [, start, handle, length] = raw;
                return { type: "bigint", value: start, truncated: true, length, handle };
            }

            // a short one: its decimal text
            return { type: "bigint", value: raw[1] };
        }
        case VALUE.LONG_STRING: {
            // [LONG_STRING, handle, start, length]
            const [, handle, start, length] = raw;
            return { type: "string", value: start, truncated: true, length, handle };
        }
        case VALUE.UNINITIALIZED: {
            // a variable in its temporal dead zone
            return { type: "uninitialized" };
        }
        default: {
            // a tag this session does not know: the raw value
            return { type: "unknown", value: raw };
        }
    }
}

/**
 * The name of a property as sent by the device: its text, a symbol decoded,
 * a name longer than a value carries as its start and an ellipsis.
 */
function propertyName(name) {
    // a text: as it is
    if (typeof name === "string") {
        return name;
    }

    // a long name: its start and an ellipsis; a symbol: decoded
    const decoded = decodeValue(name);
    const isLongName = decoded.type === "string";
    return isLongName ? `${decoded.value}…` : decoded;
}

/**
 * The name of 'value' in a table of qjsx:protocol (PAUSE_REASON,
 * OBJECT_KIND...), in lower case: "plain", "function", "array"...;
 * "unknown" when no name holds it.
 */
function lowerName(table, value) {
    // no name holds that value
    const name = nameOf(table, value);
    if (name === undefined || name === null) {
        return "unknown";
    }

    return name.toLowerCase();
}

/**
 * True for a raw value of a variable in its temporal dead zone.
 */
function isUninitialized(raw) {
    return Array.isArray(raw) && raw[0] === VALUE.UNINITIALIZED;
}

/**
 * True for a raw BigInt too long for a value:
 * [BIGINT, first characters, handle, length] (a short one is [BIGINT, text]).
 */
function isLongBigInt(raw) {
    return Array.isArray(raw) && raw[0] === VALUE.BIGINT && raw.length === 4;
}

/**
 * A value sent by the device, ready to be sent back: an object, a symbol, a
 * long string or a long BigInt by its handle, the rest as it came.
 */
function toDevice(raw) {
    // an object, a symbol or a long string: by its handle
    const isTagged = Array.isArray(raw);
    const isKept = isTagged && (raw[0] === VALUE.OBJECT || raw[0] === VALUE.SYMBOL || raw[0] === VALUE.LONG_STRING);
    if (isKept) {
        return [VALUE.HANDLE, raw[1]];
    }

    // a long BigInt: by its handle
    if (isLongBigInt(raw)) {
        return [VALUE.HANDLE, raw[2]];
    }

    // the rest: as it came
    return raw;
}

/**
 * A value given by the user of the session, in the protocol encoding: a
 * decoded value (from this session) or a plain primitive.
 */
function encodeValue(value) {
    // a bigint as its decimal text
    if (typeof value === "bigint") {
        return [VALUE.BIGINT, String(value)];
    }

    // a plain primitive as it is
    const isDecoded = value !== null && typeof value === "object" && typeof value.type === "string";
    if (!isDecoded) {
        return value;
    }

    // a decoded value: by its handle when the device keeps it
    switch (value.type) {
        case "object":
        case "symbol": {
            // an object or a symbol by its handle
            return [VALUE.HANDLE, value.handle];
        }
        case "bigint": {
            // a long BigInt by its handle (the device has it whole)
            return value.truncated ? [VALUE.HANDLE, value.handle] : [VALUE.BIGINT, value.value];
        }
        case "string": {
            // a long string by its handle (the device has it whole), else its text
            return value.truncated ? [VALUE.HANDLE, value.handle] : value.value;
        }
        case "uninitialized": {
            // a variable in its temporal dead zone has no value to send
            throw new Error("an uninitialized value cannot be sent");
        }
        default: {
            // the other primitives: their value
            return value.value;
        }
    }
}

// ### Evaluation ##############################################################

/**
 * Compiles here a function whose parameters are 'names' and which returns
 * 'result' (an expression): { bytecode }, or { exception } shaped like an
 * error of the device when it cannot be compiled (a syntax error).
 */
function compileWrapper(names, result) {
    // the line breaks keep a trailing '//' comment of 'result' out of the code
    const source = `(function (${names.join(", ")}) {\nreturn ${result};\n})`;

    try {
        const compiled = compile(source, EVALUATION_NAME, { module: false, strip: "all" });
        return { bytecode: compiled.bytecode };
    } catch (error) {
        // not compiled: the error, as an exception of the device
        return { exception: localError(error) };
    }
}

/**
 * The answer of a call: back to a plain value when its result was made with
 * JSON.stringify ('returnByValue'), else as it is.
 */
function callResult(answer, returnByValue) {
    return returnByValue ? byValue(answer) : answer;
}

/**
 * The answer of a call made with JSON.stringify around the result, back to
 * a plain value: { value: { type, value } }. An exception stays as it is.
 */
function byValue(answer) {
    // an exception: as it is
    if (answer.exception !== undefined) {
        return answer;
    }

    // not a text: JSON.stringify gave undefined (for undefined and functions)
    if (answer.value.type !== "string") {
        return { value: { type: "undefined", value: undefined } };
    }

    // the JSON text, back to a value
    const text = answer.value.value;
    const parsed = JSON.parse(text);
    const type = parsed === null ? "null" : typeof parsed;
    return { value: { type, value: parsed } };
}

/**
 * An error raised here (syntax error of an evaluated expression), shaped like
 * an error object of the device, without handle.
 */
function localError(error) {
    // its class, "Error" when it has no name
    const className = error.name ?? "Error";

    // a decoded object of kind "error", with no handle
    return {
        type: "object",
        handle: undefined,
        kind: "error",
        className,
        description: `${className}: ${error.message}`,
        size: undefined,
        location: null,
    };
}
