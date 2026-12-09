/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of a device with small messages (a board without PSRAM): an agent
// started with "qjsx agent --max-message 4096" must listen at the target.
// A generated program has more statement stops than one message holds, a
// console line longer than a message, an object whose properties do not fit
// in one message, a function whose variables do not fit in one message and a
// recursion whose stack does not, a BigInt longer than a message returned
// and kept in a variable; a request too large is refused by the tool. A
// function whose statement stops do not fit in one message gets none, with
// a warning, and the rest of its module is debugged as usual.
// Run with: bin/Debug/qjsx run -A tests/maxmessage.test.js tcp:127.0.0.1:<port>
import * as fs from "sys/fs";
import { build } from "qjsx:build";
import { Device } from "qjsx:device";
import { upload } from "qjsx:deploy";
import { KIND, KEY } from "qjsx:protocol";
import { PackageIndex } from "qjsx:debuginfo";
import { DebugSession } from "qjsx:debugsession";
import { check, equal, rejects, report } from "./assert.js";

const TARGET = process.argv[2];
const MAX_MESSAGE = 4096;                 // what the agent was started with
const PROJECT = "build/maxmessage-project";
const FUNCTION_COUNT = 40;                // 40 functions of 50 statements: about 8 KB of stops
const STATEMENTS = 50;
const TOO_LONG_STATEMENTS = 1100;        // statements of tooLong(): more stops than a 4 KB message holds
const LONG_STRINGS = 8;                  // strings of 3000 characters in manyLocals()
const NUMBERS = 200;                     // and that many numbers
const DEPTH = 120;                       // calls of deep() at its pause
// the module of deep(): a long name makes each frame of GET_STACK about 70
// bytes, so that DEPTH frames need several 4 KB answers
const DEEP_MODULE = "src/a-module-whose-long-name-fills-the-answers-of-the-stack.js";
const EVENT_TIMEOUT = 5000;

// --- the program: many statements, a long line, an object of long strings
function programSource() {
    const lines = [`import { deep } from "./${DEEP_MODULE.slice("src/".length)}";`];
    for (let f = 0; f < FUNCTION_COUNT; f++) {
        lines.push(`function f${f}() {`);
        lines.push("    let a = 0;");
        for (let s = 0; s < STATEMENTS; s++) {
            lines.push("    a++;");
        }
        lines.push("    return a;");
        lines.push("}");
    }
    // a function too long for its statement stops to fit in one message
    lines.push("function tooLong() {");
    lines.push("    let b = 0;");
    for (let s = 0; s < TOO_LONG_STATEMENTS; s++) {
        lines.push("    b++;");
    }
    lines.push("    return b;");
    lines.push("}");

    // every function stays in the package: 'qjsx build' leaves out what
    // nothing uses
    const names = Array.from({ length: FUNCTION_COUNT }, (unused, f) => `f${f}`);
    names.push("tooLong");
    lines.push(`globalThis.allFunctions = [${names.join(", ")}];`);
    lines.push(`const longLine = "é€😀-".repeat(3000);`);
    lines.push("const big = {};");
    lines.push(`for (const name of "abcdefgh") { big[name] = name.repeat(3000); }`);
    lines.push("big.count = 1;");
    lines.push("console.log(longLine);");
    lines.push("debugger;");
    lines.push(`console.log("last", f${FUNCTION_COUNT - 1}(), big.count);`);

    // a function whose variables do not fit in one message
    lines.push("function manyLocals() {");
    for (let i = 0; i < LONG_STRINGS; i++) {
        lines.push(`    const s${i} = "${"abcdefghij"[i]}".repeat(3000);`);
    }
    for (let i = 0; i < NUMBERS; i++) {
        lines.push(`    const n${i} = ${i};`);
    }
    lines.push("    debugger;");
    lines.push(`    return s0.length + n${NUMBERS - 1};`);
    lines.push("}");
    lines.push("manyLocals();");

    // a recursion whose stack does not fit in one message (deepSource())
    lines.push(`deep(${DEPTH});`);

    // a BigInt longer than a message: the return value of a pause, then a
    // variable
    lines.push("function power() {");
    lines.push("    const result = 2n ** 20000n;");
    lines.push("    return result;");
    lines.push("}");
    lines.push("function usePower() {");
    lines.push("    const huge = power();");
    lines.push("    debugger;");
    lines.push("    return huge > 0n;");
    lines.push("}");
    lines.push("usePower();");
    return lines.join("\n") + "\n";
}

// --- the module of deep(), imported by the program
function deepSource() {
    return [
        "export function deep(count) {",
        "    if (count === 0) {",
        "        debugger;",
        "        return 0;",
        "    }",
        "    return deep(count - 1) + 1;",
        "}",
    ].join("\n") + "\n";
}

fs.rmSync(PROJECT, { recursive: true, force: true });
fs.mkdirSync(`${PROJECT}/src`, { recursive: true });
fs.writeFileSync(`${PROJECT}/qjsx.json`, JSON.stringify({ name: "bigmodule", main: "src/main.js", keep: 1 }));
const source = programSource();
fs.writeFileSync(`${PROJECT}/src/main.js`, source);
fs.writeFileSync(`${PROJECT}/${DEEP_MODULE}`, deepSource());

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
const warnings = [];
let ourRunStarted = false;

// --- the device says its largest message
const projectBuild = build(PROJECT);
const index = new PackageIndex([projectBuild.file], { sourceRoot: PROJECT });
const device = await Device.open(TARGET, { onLog: (stream, text) => output.push(text) });
await device.hello();
equal(device.maxMessage, MAX_MESSAGE, "HELLO gives the largest message of the device");

// --- a request larger than that is refused by the tool
await rejects(device.request(KIND.LOAD_FUNCTION, { [KEY.DATA]: new Uint8Array(MAX_MESSAGE) }), /more than the device takes/,
    "a request larger than the device's messages is refused");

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
    onWarning: text => {
        warnings.push(text);
    },
});
await session.attach();
const main = session.package.script("src/main.js");
check(main.statementStops().reduce((total, entry) => total + 6 + entry.offsets.length * 4, 0) > MAX_MESSAGE,
    "the statement stops of the module do not fit in one message");

// 0-based line of the last line of the script that contains 'text'
function lastLineOf(text) {
    const lines = main.source.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].includes(text)) {
            return i;
        }
    }
    return -1;
}

// --- a breakpoint in the last function: its stops go in the last message
const lastFunction = `f${FUNCTION_COUNT - 1}`;
const returnLine = lastLineOf("return a;");
const breakpoint = await session.setBreakpoint("src/main.js", returnLine);
equal(breakpoint?.location?.line, returnLine, "breakpoint in the last function");
const powerLine = lastLineOf("const result = 2n ** 20000n;");
await session.setBreakpoint("src/main.js", powerLine);

await device.request(KIND.RUN);

// --- 'debugger;': the long line arrived whole before it, in pieces
let pause = await pauses.next();
equal(pause.reason, "debugger", "paused on 'debugger;'");
equal(warnings.length, 1, "one warning for the module loaded");
check(/tooLong/.test(warnings[0] ?? ""), "the warning names the function too long for one message");
const longLine = "é€😀-".repeat(3000);
equal(output.join(""), `${longLine}\n`, "a console line longer than a message arrives whole (UTF-8 kept)");

// --- the properties of 'big': all of them, in several answers; its strings
// cut, with their length
const evaluated = await session.evaluate("big");
const properties = await session.properties(evaluated.value.handle);
const names = properties.properties.map(property => property.name);
equal(names.join(","), "a,b,c,d,e,f,g,h,count", "every property of an object larger than a message");
check(properties.properties.every(property => (property.value?.value?.length ?? 0) <= MAX_MESSAGE / 4),
    "strings are cut to a quarter of a message");
equal(properties.properties[0].value?.length, 3000, "a cut string of a property has its length");
check(properties.internals.some(internal => internal.name === "[[Prototype]]"), "the internals come once, with the first answer");

// --- steps inside the last function (its statement stops arrived)
await session.resume();
pause = await pauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}:${pause.frames[0].line}`, `breakpoint:${lastFunction}:${returnLine}`,
    "paused at the breakpoint of the last function");
await session.stepOver();
pause = await pauses.next();
equal(pause.returnValue?.value, STATEMENTS, "step over to the return of the last function");
await session.resume();

// --- every variable of manyLocals(), in several answers; long strings with
// their length; an evaluation in that frame
pause = await pauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}`, "debugger:manyLocals", "paused in manyLocals()");
const localScopes = await session.scopes(0);
const locals = new Map(localScopes.flatMap(scope => scope.variables.map(variable => [variable.name, variable.value])));
equal(locals.get(`n${NUMBERS - 1}`)?.value, NUMBERS - 1, "the last variable of a frame larger than a message");
equal(`${locals.get(`s${LONG_STRINGS - 1}`)?.truncated}:${locals.get(`s${LONG_STRINGS - 1}`)?.length}`, "true:3000",
    "a long string of that frame: its start and its length");
const sum = await session.evaluate(`s0.length + n${NUMBERS - 1}`);
equal(sum.value?.value, 3000 + NUMBERS - 1, "an evaluation in that frame");
await session.resume();

// --- every frame of a deep recursion, in several answers
pause = await pauses.next();
check(DEPTH * DEEP_MODULE.length > MAX_MESSAGE, "the frames of deep() do not fit in one message");
equal(pause.frames.length, DEPTH + 2, "every frame of a stack larger than a message (deep() and the module)");
equal(`${pause.frames[0].functionName}:${pause.frames[DEPTH + 1]?.functionName}`, "deep:<module>",
    "the innermost and the outermost frames");
await session.resume();

// --- a BigInt of 6021 digits returned: the pause still comes (its event no
// longer fits in a message with the whole number), the value cut with its
// length; then kept in a variable, read and used by an evaluation
const HUGE_DIGITS = (2n ** 20000n).toString().length;
pause = await pauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}`, "breakpoint:power", "paused in power()");
await session.stepOver();
pause = await pauses.next();
await session.stepOver();
pause = await pauses.next();
equal(`${pause.returnValue?.type}:${pause.returnValue?.truncated}:${pause.returnValue?.length}`, `bigint:true:${HUGE_DIGITS}`,
    "a pause at the return of a BigInt longer than a message, its value cut with its length");
await session.resume();

pause = await pauses.next();
equal(`${pause.reason}:${pause.frames[0].functionName}`, "debugger:usePower", "paused in usePower()");
const powerScopes = await session.scopes(0);
const huge = powerScopes.flatMap(scope => scope.variables).find(variable => variable.name === "huge");
equal(`${huge?.value?.type}:${huge?.value?.length}`, `bigint:${HUGE_DIGITS}`, "a variable holding that BigInt");
const lastDigits = await session.evaluate("huge % 1000n");
equal(lastDigits.value?.value, String(2n ** 20000n % 1000n), "an evaluation with the whole BigInt");
await session.resume();

// --- end of the program
const code = await exits.next();
equal(code, 0, "exit code");
check(output.join("").endsWith(`last ${STATEMENTS} 1\n`), "program output");

await session.detach();
device.close();
fs.rmSync(PROJECT, { recursive: true, force: true });
report("maxmessage");
