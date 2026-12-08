/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of the constant folding of the compiler (engine/qjsx/compiler/fold.c):
// an expression of literals gives what the same expression gives at run time
// (its operands hidden in an array), and its bytecode holds no operator.
// Run with: bin/Debug/qjsx run -A tests/fold.test.js
import { compile } from "sys/compiler";
import { check, equal, report } from "./assert.js";

// --- same value as at run time: the text of each literal expression
const CASES = [
    // numbers
    "5 * 1000", "1 << 4", "7 - 10", "1 + 2 + 3", "10 / 4", "8 / 2", "7 % 3", "-7 % 3", "-4 % 2", "2 ** 10",
    "2 ** 0.5", "1 / 0", "-1 / 0", "0 / 0", "0 * -1", "-0", "- 0 + 0", "1e308 * 10", "2147483647 + 1",
    "-2147483648 - 1", "65536 * 65536", "0.1 + 0.2", "1.5 * 2", "3 * 1.5 - 0.5",
    // shifts and bit operations
    "1 << 31", "1 << 32", "1 << 33", "-1 >>> 0", "-1 >>> 28", "-8 >> 1", "0xff & 0x0f", "0xf0 | 0x0f",
    "0xff ^ 0x0f", "~5", "~-1", "~4294967295", "+5", "- -5", "4294967296 | 0", "2147483648 | 0", "1.9 | 0",
    "-1.9 | 0", "1e20 >> 1", "5 & 1.9",
    // strings
    '"ab" + "cd"', '"qsdqsd" + "qsqsd"', '"v" + 1 + 2', '1 + 2 + "v"', '"a" + 1.5', '"a" + 1e21', '"a" + 0.000001',
    '"a" + 1e-7', '"a" + -0', '"a" + (1 / 0)', '"1" + "2"', '"1" + 2', '1 + "2"', '"" + ""', '"é€" + "ü"',
    '"a" + "\\u0000" + "b"', '"x" + 12 * 2', '"line\\n" + "tab\\t"',
    // '!' on any constant (engine change AC)
    "!0", "!1", "!-0", '!""', '!"a"', '!"0"', "!true", "!false", "!!5", "!(0 / 0)", "!(1 - 1)",
    // comparisons of numbers, strings and booleans (AC)
    "1 < 2", "2 < 1", "1 <= 1", "2 >= 3", "1 > 0.5", "-1 < -0.5", "0 / 0 < 1", "0 / 0 >= 0 / 0",
    '"a" < "b"', '"b" < "a"', '"a" <= "a"', '"Z" < "a"', '"10" < "9"', '"10" < 9', '"abc" < 1', '"é" < "z"',
    '"ab" > "a"', "1 == 1", "1 === 1.0", '1 == "1"', '1 === "1"', '"1" != 1', '"1" !== 1', '"a" == "a"',
    '"" == 0', '" 12 " == 12', '"0x10" == 16', "0 / 0 == 0 / 0", "0 / 0 != 0 / 0", "-0 === 0", "-0 == 0",
    "true == 1", "true === 1", 'true == "1"', "false == 0", 'false == ""', "true < 2", "true > false",
    "true === true", "true !== false", "false != 0", "2 * 3 === 6", '"v" + 1 === "v1"', "!(2 > 1) === false",
    // left to run time, and still right
    '"😀" + "a"', '"\\ud83d" + "\\ude00"', "1n + 2n", "true + 1", "null + 1", '"a" + null', '"a" + undefined',
    '"a" + true', "typeof 1", "null == undefined", "null == 0", "1n < 2", "-true", "true * 2",
];

const LITERAL = /"(?:[^"\\]|\\.)*"|0x[0-9a-f]+|\d+n|\d+(?:\.\d+)?(?:e[-+]?\d+)?|true|false|null|undefined/gi;

/**
 * The value of 'expression' with every literal read from an array, so that
 * nothing is constant for the compiler.
 */
function atRunTime(expression) {
    // each literal becomes L[n]
    const literals = [];
    const text = expression.replace(LITERAL, literal => {
        literals.push(literal);
        return `L[${literals.length - 1}]`;
    });

    // the values of the literals, then the expression on them
    const values = literals.map(literal => new Function(`return ${literal};`)());
    return new Function("L", `return ${text};`)(values);
}

for (const expression of CASES) {
    const folded = new Function(`return ${expression};`)();
    const expected = atRunTime(expression);
    const shown = Object.is(expected, -0) ? "-0" : String(expected);
    check(Object.is(folded, expected) && typeof folded === typeof expected, `${expression} = ${shown}`);
}

// --- the bytecode: the result is there, the operands are not
function bytecodeOf(source) {
    return compile(source, "fold.js", { module: true, strip: "all" }).bytecode;
}

function contains(bytes, text) {
    const needle = new TextEncoder().encode(text);
    for (let i = 0; i + needle.length <= bytes.length; i++) {
        let k = 0;
        while (k < needle.length && bytes[i + k] === needle[k]) {
            k++;
        }
        if (k === needle.length) {
            return true;
        }
    }
    return false;
}

const joined = bytecodeOf('export const text = "qsdqsd" + "zzqsqsd";');
check(contains(joined, "qsdqsdzzqsqsd"), 'the bytecode of "qsdqsd" + "zzqsqsd" holds the joined string');
check(!contains(joined, "\u0007zzqsqsd"), "the right half is no longer a name of the bytecode");
const literal = bytecodeOf("export const delay = 5000;");
const computed = bytecodeOf("export const delay = 5 * 1000;");
equal(computed.length, literal.length, "5 * 1000 compiles to the bytecode of 5000");
const float = bytecodeOf("export const ratio = 0.75;");
const computedFloat = bytecodeOf("export const ratio = 3 / 4;");
equal(computedFloat.length, float.length, "3 / 4 compiles to the bytecode of 0.75");

// --- a test of a folded boolean is removed by the compiler: the dead branch
// leaves the bytecode, a live one keeps its code without the test (AC). The
// branch writes a variable of the module: a global read in dead code (console)
// still leaves its closure variable, and a folded operand that is a constant
// of the pool ("1") its entry
const BRANCH = "{ y = 5; }";
const moduleAlone = bytecodeOf("export let y = 0;");
const moduleWithBranch = bytecodeOf(`export let y = 0; ${BRANCH}`);
for (const test of ["false", "!1", "!true", "1 > 2", '"a" === "b"', "2 * 3 !== 6"]) {
    const compiled = bytecodeOf(`export let y = 0; if (${test}) ${BRANCH}`);
    equal(compiled.length, moduleAlone.length, `if (${test}): the dead branch is not in the bytecode`);
}
for (const test of ["true", "!0", "2 > 1", '"a" < "b"', '2 == "2.0"']) {
    const compiled = bytecodeOf(`export let y = 0; if (${test}) ${BRANCH}`);
    equal(compiled.length, moduleWithBranch.length, `if (${test}): the branch stays, without the test`);
}
const elseBranch = bytecodeOf(`export let y = 0; if (1 < 0) { y = 6; } else ${BRANCH}`);
equal(elseBranch.length, moduleWithBranch.length, "if (1 < 0) ... else: only the else branch stays");

// --- the constants of the pool that only dead code or folded operands used
// leave the bytecode: a function declared in a dead branch, an operand
// (a function declared in a block also declares a variable of the block,
// whose description stays, as for "let helper": compared with that)
const deadFunction = bytecodeOf('export let y = 0; if (false) { function helper() { return "only dead code calls it"; } y = helper(); }');
const deadVariable = bytecodeOf("export let y = 0; if (false) { let helper = 1; y = helper; }");
equal(deadFunction.length, deadVariable.length, "a function declared in a dead branch is not in the bytecode");
const deadArrow = bytecodeOf("export let y = 0; if (false) { y = () => 1; }");
equal(deadArrow.length, moduleAlone.length, "an arrow function of a dead branch is not in the bytecode");
const foldedOperand = bytecodeOf('export let y = 0; y = 1 == "1";');
const foldedLiteral = bytecodeOf("export let y = 0; y = true;");
equal(foldedOperand.length, foldedLiteral.length, '1 == "1" compiles to the bytecode of true (the operand "1" is gone)');
const liveAfterDead = bytecodeOf("export let y = 0; if (false) { y = () => 1; } y = () => 2;");
const liveOnly = bytecodeOf("export let y = 0; y = () => 2;");
equal(liveAfterDead.length, liveOnly.length, "a live function after a removed one: its constant moved down");
equal(new Function("if (false) { var f = () => 1; } var g = () => 2; return g();")(), 2,
    "the moved constant is the right one at run time");

// --- a conditional between constants is not folded across its branches
function pick(flag) {
    return (flag ? 1 : 2) + 3;
}
equal(`${pick(true)},${pick(false)}`, "4,5", "(flag ? 1 : 2) + 3");

function chain(value) {
    return 10 * (value || 2) + 1 * 2;
}
equal(`${chain(0)},${chain(5)}`, "22,52", "10 * (value || 2) + 1 * 2");

function many() {
    return 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9 + 10 + 11 + 12 + 13 + 14 + 15 + 16 + 17 + 18 + 19 + 20;
}
equal(many(), 210, "a long sum");

function list() {
    return [1 + 1, 2 * 2, "a" + "b", 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
        25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36 + 1, 38].join(",");
}
check(list().startsWith("2,4,ab,3,") && list().endsWith(",35,37,38"), "more constants in a row than the pass keeps aside");

// --- an error after a folded expression is still reported
function failing() {
    const size = 2 * 8;
    return undefined.length + size;
}

let message = "";
try {
    failing();
} catch (error) {
    message = error.message;
}
check(message.includes("undefined"), "an error after a folded expression");

report("fold");
