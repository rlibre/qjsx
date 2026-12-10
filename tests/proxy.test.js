/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of the core of the debugger proxy (qjsx:debugsession, qjsx:debuginfo)
// through the desktop agent: builds tests/fixtures/debuggee, installs it and
// debugs it by source lines and variable names, as the CDP server will.
// Run with: bin/Release/qjsx run tests/proxy.test.js tcp:127.0.0.1:<port>
// (an "qjsx agent" must listen there; tests/run-tests.sh starts one). Also
// runs on a board: serial:COM11@921600.
import * as fs from "sys/fs";
import { build } from "qjsx:build";
import { Device } from "qjsx:device";
import { upload } from "qjsx:deploy";
import { KIND, KEY, GROUP, VALUE } from "qjsx:protocol";
import { PackageIndex } from "qjsx:debuginfo";
import { DebugSession } from "qjsx:debugsession";
import { check, equal, rejects, report } from "./assert.js";

const TARGET = process.argv[2];
const PROJECT = "tests/fixtures/debuggee";
const EVENT_TIMEOUT = 5000;

// --- what the session reports, awaited in order
function eventQueue(what) {
    const items = [];
    const waiters = [];
    return {
        push(item) {
            const waiter = waiters.shift();
            if (waiter !== undefined) {
                clearTimeout(waiter.timer);
                waiter.resolve(item);
            } else {
                items.push(item);
            }
        },
        next() {
            if (items.length > 0) {
                return Promise.resolve(items.shift());
            }
            return new Promise((resolve, reject) => {
                const waiter = { resolve, timer: undefined };
                waiter.timer = setTimeout(() => {
                    waiters.splice(waiters.indexOf(waiter), 1);
                    reject(new Error(`no ${what} from the session`));
                }, EVENT_TIMEOUT);
                waiters.push(waiter);
            });
        },
    };
}

const pauses = eventQueue("pause");
const exits = eventQueue("exit");
const output = [];
let ourRunStarted = false;

// --- the package and its lines
const projectBuild = build(PROJECT);
const index = new PackageIndex([projectBuild.file], { sourceRoot: PROJECT });

const device = await Device.open(TARGET, { onLog: (stream, text) => output.push(text) });
await device.hello();
await device.request(KIND.STOP);
await upload(device, fs.readFileSync(projectBuild.file));

const session = new DebugSession(device, index, {
    onPaused: pause => pauses.push(pause),
    onStarted: () => {
        ourRunStarted = true;
    },
    onExited: code => {
        if (ourRunStarted) {
            exits.push(code);
        }
    },
    onError: error => check(false, `session error: ${error.message}`),
});
const attached = await session.attach();
check(attached.package !== undefined, "the package installed on the device is found by its build id");

const main = session.package.script("src/main.js");
const shapes = session.package.script("src/shapes.js");
equal(main.check().length, 0, "main.js: source, sidecar and local file are consistent");

// 0-based line of the first line of a script that contains 'text'
function lineOf(script, text) {
    return script.source.split("\n").findIndex(line => line.includes(text));
}

function where(frame) {
    return `${frame.functionName}:${frame.line}`;
}

// --- breakpoints by line, before the run
const blankLine = lineOf(main, "let keepSpinning = true;") + 1;
const slid = await session.setBreakpoint("src/main.js", blankLine);
equal(slid?.location?.line, lineOf(main, "const box = "), "a breakpoint on an empty line slides to the next statement");
await session.removeBreakpoint(slid.id);

const breakpointLine = lineOf(main, "const result = area(box);");
const breakpoint = await session.setBreakpoint("src/main.js", breakpointLine);
equal(breakpoint?.location?.line, breakpointLine, "breakpoint set on its line");
// "uncaught": the exception of failSoftly() is caught there, it must not pause
await session.setPauseOnExceptions("uncaught");

await device.request(KIND.RUN);

// --- at the breakpoint: stack by names and lines
let pause = await pauses.next();
equal(pause.reason, "breakpoint", "paused at the breakpoint");
equal(where(pause.frames[0]), `compute:${breakpointLine}`, "frame 0 is compute() at the breakpoint line");
equal(where(pause.frames[1]), `<module>:${lineOf(main, "compute(3, 4)")}`, "frame 1 is the module code at the call");

// --- variables by name
const scopes = await session.scopes(0);
const variables = new Map(scopes.flatMap(scope => scope.variables.map(variable => [variable.name, variable.value])));
equal(variables.get("width")?.value, 3, "argument 'width'");
equal(variables.get("box")?.className, "Object", "'box' is an object");
// 'result' is always written before it is read: no dead zone mark (engine
// change AO)
equal(variables.get("result")?.type, "undefined", "'result' before its declaration: undefined");
check(scopes.some(scope => scope.kind === "closure" && scope.variables.some(variable => variable.name === "area")), "the imported 'area' is a closure variable");

const boxProperties = await session.properties(variables.get("box").handle);
equal(boxProperties.properties.map(property => property.name).join(","), "width,height,label", "properties of 'box'");

// --- evaluation in the frame
let evaluated = await session.evaluate("box.width * height");
equal(evaluated.value?.value, 12, "evaluate an expression with the variables of the frame");
evaluated = await session.evaluate("notDefinedAnywhere");
check(evaluated.exception?.description?.startsWith("ReferenceError"), "an evaluation that throws gives the exception");
evaluated = await session.evaluate("1 +");
check(evaluated.exception?.description?.startsWith("SyntaxError"), "a syntax error is reported without reaching the device");
evaluated = await session.evaluate("area", { level: 1 });
equal(evaluated.value?.kind, "function", "evaluate in the calling frame");
// a long string made by '+' is a rope in the engine (left part over 8192
// characters): sent as a string, not as undefined
evaluated = await session.evaluate("\"x\".repeat(9000) + \"y\"");
equal(evaluated.value?.type, "string", "a string made by concatenation (a rope) is a string");
check(evaluated.value?.value?.startsWith("xxxx") === true, "and its text is sent");
// a string longer than a value carries (12000 bytes of UTF-8, made in one
// piece by repeat()): its start, cut between two characters, and its length.
// The byte limit depends on the size of the messages (10000 bytes: inside an
// 'é'; 2048 on a board with 8 KB messages: after an 'é'), so the start may
// end with an 'é' alone
evaluated = await session.evaluate("\"éa\".repeat(4000)");
equal(`${evaluated.value?.type}:${evaluated.value?.truncated}:${evaluated.value?.length}`, "string:true:8000",
    "a long string is sent cut, with its length");
check(/^(éa)*é?$/.test(evaluated.value?.value ?? ""), "cut between two characters");
// the same for a rope, read in place by the device
evaluated = await session.evaluate("\"x\".repeat(9000) + \"é\".repeat(2000)");
equal(`${evaluated.value?.truncated}:${evaluated.value?.length}`, "true:11000", "a long rope is sent cut, with its length");
check(/^x+é*$/.test(evaluated.value?.value ?? ""), "the start of the rope, cut between two characters");

// --- a constant of the module, replaced by its value by the compiler: shown
// from the debug info, usable in an evaluation, not changeable
equal(variables.get("UNIT")?.value, "cm", "a constant of the module is shown with its value");
evaluated = await session.evaluate("UNIT + box.width");
equal(evaluated.value?.value, "cm3", "evaluate with a constant of the module");
let constantError = "";
try {
    await session.setVariable(0, "UNIT", "m");
} catch (error) {
    constantError = error.message;
}
check(constantError.includes("constant"), "a constant of the module cannot be changed");

// --- change a variable
await session.setVariable(0, "height", 10);
evaluated = await session.evaluate("height");
equal(evaluated.value?.value, 10, "setVariable changed 'height'");

// --- steps by lines
await session.stepInto();
pause = await pauses.next();
equal(`${pause.frames[0].module}:${where(pause.frames[0])}`, `src/shapes.js:area:${lineOf(shapes, "const surface")}`, "step into area()");
await session.stepOut();
pause = await pauses.next();
equal(where(pause.frames[0]), `compute:${lineOf(main, "return result;")}`, "step out of area()");
await session.stepOver();
pause = await pauses.next();
equal(pause.returnValue?.value, 12, "step over to the return of compute(): 3 * 4");

// --- pause of the running loop, then end it through a closure variable
await session.resume();
await new Promise(resolve => setTimeout(resolve, 200));
await session.pause();
pause = await pauses.next();
equal(pause.frames[0].functionName, "spin", "paused in spin()");
await session.setVariable(0, "keepSpinning", false);
await session.resume();

// --- 'debugger;' of the module code (the exception of failSoftly(), caught, does not
// pause in "uncaught" mode)
pause = await pauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}`, "debugger:<module>", "paused on 'debugger;' of the module");
await session.resume();

// --- step over the end of first(): the next statement of the module
pause = await pauses.next();
equal(pause.frames[0].functionName, "first", "paused on 'debugger;' in first()");
for (let i = 0; i < 5 && pause.frames[0].functionName === "first"; i++) {
    await session.stepOver();
    pause = await pauses.next();
}
equal(where(pause.frames[0]), `<module>:${lineOf(main, "waitAndCount().then(showTicks);")}`, "step over the end of first()");
await session.resume();

// --- async function: step over the 'await', then out
pause = await pauses.next();
equal(pause.frames[0].functionName, "waitAndCount", "paused in waitAndCount()");
await session.stepOver();
pause = await pauses.next();
equal(where(pause.frames[0]), `waitAndCount:${lineOf(main, "await sleep(20);")}`, "step over to the 'await'");
await session.stepOver();
pause = await pauses.next();
equal(where(pause.frames[0]), `waitAndCount:${lineOf(main, "return ticks;")}`, "step over the 'await'");
await session.stepOut();
pause = await pauses.next();
equal(where(pause.frames[0]), `showTicks:${lineOf(main, "console.log(\"ticks\", count);")}`, "step out of the async function");
await session.resume();

// --- end of the program
const code = await exits.next();
equal(code, 0, "exit code");
equal(output.join(""), "area 12\nspun true\nexpected failure\nsum 3\nticks 1\ndone", "program output");

// --- a client replaced by another (VS Code's Restart): the old session is
// detached while the new one attaches. The new one must get the events, the
// old one must report nothing more
let oldReports = 0;
const countOld = () => {
    oldReports++;
};
session.handlers = { onPaused: countOld, onScriptLoaded: countOld, onStarted: countOld, onExited: countOld };
const detaching = session.detach();
// its onStarted is async and fails: the failure must reach onError, not end
// the program that uses the session (this test, like qjsx debug, stops on an
// unhandled rejection)
const loads = eventQueue("script load");
const secondErrors = [];
const second = new DebugSession(device, index, {
    onScriptLoaded: module => loads.push(module),
    onStarted: async () => {
        throw new Error("handler failure");
    },
    onError: error => secondErrors.push(error.message),
});
await second.attach();
await detaching;
await device.request(KIND.RUN);
equal(await loads.next(), "src/main.js", "the new session gets SCRIPT_LOADED of the main module");
equal(await loads.next(), "src/shapes.js", "and resumes it: the imported module loads");
await device.request(KIND.STOP);
await second.detach();
equal(oldReports, 0, "the detached session reports nothing more");
equal(secondErrors.join("|"), "handler failure", "the failure of an async handler goes to onError");

// --- pause on every exception: shown on the 'throw' of failSoftly(), with
// the variables of its 'try' block (not on the next statement, inside the
// 'catch' clause). A third run: paused in spin(), whose loop is ended, then
// the exception
const thirdPauses = eventQueue("pause of the third run");
const third = new DebugSession(device, index, {
    onPaused: pause => thirdPauses.push(pause),
    onError: error => check(false, `third session error: ${error.message}`),
});
await third.attach();
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, 200));
await third.pause();
pause = await thirdPauses.next();
equal(pause.frames[0].functionName, "spin", "third run: paused in spin()");
await third.setVariable(0, "keepSpinning", false);
await third.setPauseOnExceptions("all");
await third.resume();

pause = await thirdPauses.next();
equal(pause.reason, "exception", "paused on the exception of failSoftly()");
equal(where(pause.frames[0]), `failSoftly:${lineOf(main, "throw new Error(reason);")}`, "the pause is on the 'throw'");
const throwScopes = await third.scopes(0);
const throwVariables = new Map(throwScopes.flatMap(scope => scope.variables.map(variable => [variable.name, variable.value])));
equal(throwVariables.get("reason")?.value, "expected failure", "at the 'throw', the variable of the 'try' block is visible");
check(!throwVariables.has("error"), "at the 'throw', the variable of the 'catch' clause is not visible");
await device.request(KIND.STOP);
await third.detach();

// --- step out of JS code that a caller without breakpoints reached through
// other instructions than the call opcodes (a getter, a spread call, a
// generator resumed by for...of): the step stops in that caller, at its next
// statement. A fourth run: paused in spin(), whose loop is ended, then the
// breakpoints of readSensor()'s callees
const fourthPauses = eventQueue("pause of the fourth run");
const fourth = new DebugSession(device, index, {
    onPaused: pause => fourthPauses.push(pause),
    onError: error => check(false, `fourth session error: ${error.message}`),
});
await fourth.attach();
// the mode of the third run outlives its session on the device
await fourth.setPauseOnExceptions("none");
await fourth.setBreakpoint("src/main.js", lineOf(main, "const raw = 21;"));
await fourth.setBreakpoint("src/main.js", lineOf(main, "const total = a + b + c;"));
await fourth.setBreakpoint("src/main.js", lineOf(main, "yield 1;"));
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, 200));
await fourth.pause();
pause = await fourthPauses.next();
equal(pause.frames[0].functionName, "spin", "fourth run: paused in spin()");
await fourth.setVariable(0, "keepSpinning", false);
await fourth.resume();

pause = await fourthPauses.next();
equal(pause.frames[0].line, lineOf(main, "const raw = 21;"), "paused in the getter");
await fourth.stepOut();
pause = await fourthPauses.next();
equal(where(pause.frames[0]), `readSensor:${lineOf(main, "const doubled = reading * 2;")}`, "step out of a getter: the next statement of its caller");
// a BigInt outside the 64-bit range in the frame: it goes back to the device
// as an argument of every evaluation there
evaluated = await fourth.evaluate("reading + 1");
equal(evaluated.value?.value, 22, "an evaluation in a frame holding a large BigInt");
evaluated = await fourth.evaluate("huge + 1n");
equal(evaluated.value?.value, "1180591620717411303425", "the large BigInt itself, sent back to the device");
// a long string of the frame goes back to the device whole (by its handle),
// not as the cut copy that was shown
evaluated = await fourth.evaluate("texte.length");
equal(evaluated.value?.value, 6000, "an evaluation sees the whole long string of the frame");
await fourth.resume();

pause = await fourthPauses.next();
equal(pause.frames[0].line, lineOf(main, "const total = a + b + c;"), "paused in a function called with ...args");
await fourth.stepOut();
pause = await fourthPauses.next();
equal(where(pause.frames[0]), `readSensor:${lineOf(main, "const after = sum + 1;")}`, "step out of a spread call: the next statement of its caller");
await fourth.resume();

pause = await fourthPauses.next();
equal(pause.frames[0].line, lineOf(main, "yield 1;"), "paused in a generator");
await fourth.stepOut();
pause = await fourthPauses.next();
equal(where(pause.frames[0]), `readSensor:${lineOf(main, "total += item;")}`, "step out of a generator resumed by for...of: the body of the loop");
await device.request(KIND.STOP);
await fourth.detach();

// --- the objects of the debug console (group "console", which js-debug never
// releases): 256 at most, the oldest freed first; all freed when the session
// ends. A fifth run, paused in spin(); the console objects are made by CALLs
// of the console group, as js-debug's evaluations while the program runs
const CONSOLE_HANDLES = 256;
const fifthPauses = eventQueue("pause of the fifth run");
const fifth = new DebugSession(device, index, {
    onPaused: pause => fifthPauses.push(pause),
    onError: error => check(false, `fifth session error: ${error.message}`),
});
await fifth.attach();
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, 200));
await fifth.pause();
pause = await fifthPauses.next();
equal(pause.frames[0].functionName, "spin", "fifth run: paused in spin()");

const makeObject = await fifth.evaluate("() => ({ made: true })");
const consoleHandles = [];
for (let i = 0; i <= CONSOLE_HANDLES; i++) {
    const answer = await device.request(KIND.CALL, {
        [KEY.FUNCTION]: [VALUE.HANDLE, makeObject.value.handle], [KEY.ARGUMENTS]: [], [KEY.GROUP]: GROUP.CONSOLE,
    });
    consoleHandles.push(answer.get(KEY.VALUE)[1]);
}

await rejects(device.request(KIND.GET_PROPERTIES, { [KEY.HANDLE]: consoleHandles[0] }), /unknown handle/,
    "past 256 objects of the console, the oldest is freed");
const newest = await device.request(KIND.GET_PROPERTIES, { [KEY.HANDLE]: consoleHandles[CONSOLE_HANDLES] });
equal(newest.get(KEY.PROPERTIES)[0]?.[0], "made", "the newest object of the console is kept");

// the session ends while the program runs: its objects are freed
await fifth.detach();
const sixthPauses = eventQueue("pause of the sixth session");
const sixth = new DebugSession(device, index, {
    onPaused: pause => sixthPauses.push(pause),
    onError: error => check(false, `sixth session error: ${error.message}`),
});
await sixth.attach();
await sixth.pause();
pause = await sixthPauses.next();
equal(pause.frames[0].functionName, "spin", "a new session pauses the same run in spin()");
await rejects(device.request(KIND.GET_PROPERTIES, { [KEY.HANDLE]: consoleHandles[CONSOLE_HANDLES] }), /unknown handle/,
    "the objects of the console of a session that ended are freed");
await sixth.detach();
await device.request(KIND.STOP);

// --- process.exit() typed in the debug console during a pause: the program
// ends when it goes on (it is paused in spin(), a loop that never gives the
// event loop back: it would spin for ever)
const seventhPauses = eventQueue("pause of the seventh run");
const seventhExits = eventQueue("end of the seventh run");
let seventhStarted = false;
const seventh = new DebugSession(device, index, {
    onPaused: pause => seventhPauses.push(pause),
    onStarted: () => {
        seventhStarted = true;
    },
    onExited: code => {
        if (seventhStarted) {
            seventhExits.push(code);
        }
    },
    onError: error => check(false, `seventh session error: ${error.message}`),
});
await seventh.attach();
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, 200));
await seventh.pause();
pause = await seventhPauses.next();
equal(pause.frames[0].functionName, "spin", "seventh run: paused in spin()");
await seventh.evaluate("process.exit(3)");
await seventh.resume();
equal(await seventhExits.next(), 3, "process.exit() typed during a pause ends the program when it goes on");

// the same during a pause on an exception: the program ends, the exception
// does not reach the 'catch' of failSoftly() (its output would show)
output.length = 0;
await device.request(KIND.RUN);
await new Promise(resolve => setTimeout(resolve, 200));
await seventh.pause();
pause = await seventhPauses.next();
await seventh.setVariable(0, "keepSpinning", false);
await seventh.setPauseOnExceptions("all");
await seventh.resume();
pause = await seventhPauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}`, "exception:failSoftly", "seventh run: paused on the exception");
await seventh.evaluate("process.exit(4)");
await seventh.resume();
equal(await seventhExits.next(), 4, "process.exit() typed during a pause on an exception ends the program");
check(!output.join("").includes("expected failure"), "the exception was not caught after it");
await seventh.setPauseOnExceptions("none");
await seventh.detach();

device.close();
fs.rmSync(`${PROJECT}/build`, { recursive: true, force: true });
report("proxy");
