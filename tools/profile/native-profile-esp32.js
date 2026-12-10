/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Names the samples of the native profiler of an ESP32 firmware (measure
// build idf.py -DQJSX_NATIVE_PROFILER=ON, globals __nativeProfileStart /
// __nativeProfileStop): a program prints them between a line "PROFILE begin
// ..." and a line "PROFILE end", one line "sample <hex address> <count>" per
// address (fffffff0: another task, fffffff1: an interrupt handler).
//
//   qjsx run -A tools/profile/native-profile-esp32.js <program output> <symbols> [<dispatch>]
//
// <symbols>: "objdump -t" of the firmware's qjsx.elf (tools/idf.ps1 objdump,
// its log turned into UTF-8); <dispatch>: "objdump -s" of the interpreter's
// dispatch table (256 handler addresses), to name the opcodes inside
// JS_CallInternal. Prints, for the samples of the JS task:
//   1. the functions, the hottest first, with their size and the size of all
//      the functions down to them (the code the cache must hold);
//   2. inside JS_CallInternal, the opcodes whose handlers are hot;
//   3. the 32-byte cache lines touched: how many hold 90, 95, 99 % of the
//      samples (a floor for the hot code, whatever its order).
import * as fs from "sys/fs";

// ### Constants ##################################################################

const OTHER_TASK = 0xfffffff0;                  // sample marker: another task ran
const INTERRUPT = 0xfffffff1;                   // sample marker: an interrupt handler ran
const CACHE_LINE = 32;                          // bytes of a line of the instruction cache
const FUNCTION_LINES = 40;                      // functions printed
const OPCODE_LINES = 40;                        // opcodes printed
const THRESHOLDS = [0.5, 0.8, 0.9, 0.95, 0.99]; // shares of the samples reported

// ### Reading the files ##########################################################

/**
 * The samples of the program's output: a Map address -> count.
 */
function readSamples(file) {
    const counts = new Map();
    let inside = false;

    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (line.startsWith("PROFILE begin")) {
            console.log(line);
            inside = true;
            continue;
        }

        if (line.startsWith("PROFILE end")) {
            break;
        }

        const words = line.trim().split(" ");
        if (inside && words[0] === "sample") {
            counts.set(parseInt(words[1], 16), Number(words[2]));
        }
    }

    return counts;
}

/**
 * The functions of the symbol table, sorted by address: { address, size, name }.
 */
function readFunctions(file) {
    const functions = [];

    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        // "42019028 g     F .flash.text	00007062 JS_CallInternal"
        const match = /^([0-9a-f]{8}) [^F]*F (\S+)\s+([0-9a-f]{8}) (.+)$/.exec(line);
        if (match === null) {
            continue;
        }

        const size = parseInt(match[3], 16);
        if (size === 0) {
            continue;
        }

        functions.push({ address: parseInt(match[1], 16), size, name: match[4].trim() });
    }

    functions.sort(function (a, b) {
        return a.address - b.address;
    });
    return functions;
}

/**
 * The 256 handler addresses of an "objdump -s" of the dispatch table.
 */
function readDispatch(file) {
    const addresses = [];

    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const match = /^ ([0-9a-f]{8}) ((?:[0-9a-f]{8} ?){1,4})/.exec(line);
        if (match === null) {
            continue;
        }

        // little endian words
        for (const word of match[2].trim().split(" ")) {
            const bytes = word.match(/../g).reverse().join("");
            addresses.push(parseInt(bytes, 16));
        }
    }

    return addresses;
}

/**
 * The opcode names by number: the DEF lines of quickjs-opcode.h, in order.
 */
function readOpcodeNames() {
    const names = [];
    const text = fs.readFileSync("engine/qjsx/quickjs-opcode.h", "utf8");

    for (const line of text.split("\n")) {
        const match = /^\s*DEF\(\s*(\w+)\s*,/.exec(line);
        if (match !== null) {
            names.push(match[1]);
        }
    }

    return names;
}

// ### Finding ####################################################################

/**
 * The item of 'sorted' (by address) that holds 'address': the last one
 * starting at or before it, if the address is inside its size; else null.
 */
function itemAt(sorted, address) {
    let low = 0;
    let high = sorted.length - 1;
    let found = -1;

    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        if (sorted[middle].address <= address) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }

    // before the first one, or past the end of the one found
    if (found < 0) {
        return null;
    }

    const item = sorted[found];
    if (address >= item.address + item.size) {
        return null;
    }

    return item;
}

/**
 * Prints, for a Map name -> { count, size }, the hottest first: share,
 * cumulated share, size and cumulated size.
 */
function printHottest(title, byName, total, lines) {
    const entries = [...byName.entries()];
    entries.sort(function (a, b) {
        return b[1].count - a[1].count;
    });

    console.log(`\n== ${title}`);
    console.log("  share  cumul    size  cumul size  name");
    let cumulative = 0;
    let bytes = 0;
    let shown = 0;
    let threshold = 0;

    for (const [name, entry] of entries) {
        cumulative += entry.count;
        bytes += entry.size;

        if (shown < lines) {
            const share = (100 * entry.count / total).toFixed(2).padStart(6);
            const cumul = (100 * cumulative / total).toFixed(1).padStart(6);
            console.log(`${share} ${cumul} ${String(entry.size).padStart(7)} ${String(bytes).padStart(11)}  ${name}`);
            shown++;
        }

        // the size of the code down to each threshold
        while (threshold < THRESHOLDS.length && cumulative >= THRESHOLDS[threshold] * total) {
            console.log(`        -- ${100 * THRESHOLDS[threshold]} % of the samples: ${bytes} bytes in ${shown} items`);
            threshold++;
        }
    }
}

// ### Main #######################################################################

const [outputFile, symbolsFile, dispatchFile] = process.argv.slice(2);
const samples = readSamples(outputFile);
const functions = readFunctions(symbolsFile);

// the markers apart: the samples of the JS task are the rest
let otherTask = 0;
let interrupt = 0;
let total = 0;

for (const [address, count] of samples) {
    if (address === OTHER_TASK) {
        otherTask += count;
    } else if (address === INTERRUPT) {
        interrupt += count;
    } else {
        total += count;
    }
}

const all = total + otherTask + interrupt;
console.log(`samples: ${all}; JS task ${total}, other task ${otherTask}, interrupt ${interrupt}`);

// 1. by function
const byFunction = new Map();
let unknown = 0;

for (const [address, count] of samples) {
    if (address === OTHER_TASK || address === INTERRUPT) {
        continue;
    }

    const found = itemAt(functions, address);
    if (found === null) {
        unknown += count;
        continue;
    }

    const entry = byFunction.get(found.name) ?? { count: 0, size: found.size };
    entry.count += count;
    byFunction.set(found.name, entry);
}

console.log(`samples outside a known function: ${unknown}`);
printHottest("functions of the JS task (share of its samples)", byFunction, total, FUNCTION_LINES);

// 2. by opcode inside JS_CallInternal
const interpreter = functions.find(function (item) {
    return item.name === "JS_CallInternal";
});

if (dispatchFile !== undefined && interpreter !== undefined) {
    // the handlers, by address; each one up to the next (or the end)
    const names = readOpcodeNames();
    const addresses = readDispatch(dispatchFile);
    const handlers = [];
    const seen = new Map();

    for (let op = 0; op < names.length; op++) {
        const known = seen.get(addresses[op]);
        if (known !== undefined) {
            known.name += `/${names[op]}`;
            continue;
        }

        const handler = { address: addresses[op], size: 0, name: names[op] };
        seen.set(addresses[op], handler);
        handlers.push(handler);
    }

    handlers.sort(function (a, b) {
        return a.address - b.address;
    });

    const end = interpreter.address + interpreter.size;
    for (let i = 0; i < handlers.length; i++) {
        const next = i + 1 < handlers.length ? handlers[i + 1].address : end;
        handlers[i].size = next - handlers[i].address;
    }

    // the samples of the interpreter, by handler (before the first handler:
    // the entry of the function)
    const byOpcode = new Map();
    let interpreterTotal = 0;

    for (const [address, count] of samples) {
        const inside = address >= interpreter.address && address < end;
        if (!inside) {
            continue;
        }

        interpreterTotal += count;
        const handler = itemAt(handlers, address);
        const name = handler === null ? "(entry, exit)" : handler.name;
        const size = handler === null ? 0 : handler.size;
        const entry = byOpcode.get(name) ?? { count: 0, size };
        entry.count += count;
        byOpcode.set(name, entry);
    }

    printHottest(`opcodes in JS_CallInternal (${interpreter.size} bytes; share of its ${interpreterTotal} samples)`, byOpcode, interpreterTotal, OPCODE_LINES);
}

// 3. the cache lines touched
const byLine = new Map();

for (const [address, count] of samples) {
    if (address === OTHER_TASK || address === INTERRUPT) {
        continue;
    }

    const line = Math.floor(address / CACHE_LINE);
    byLine.set(line, (byLine.get(line) ?? 0) + count);
}

const lineCounts = [...byLine.values()].sort(function (a, b) {
    return b - a;
});
console.log(`\n== ${CACHE_LINE}-byte lines touched: ${lineCounts.length} (${lineCounts.length * CACHE_LINE} bytes)`);
let cumulative = 0;
let threshold = 0;

for (let i = 0; i < lineCounts.length; i++) {
    cumulative += lineCounts[i];

    while (threshold < THRESHOLDS.length && cumulative >= THRESHOLDS[threshold] * total) {
        console.log(`   ${100 * THRESHOLDS[threshold]} % of the samples: ${i + 1} lines, ${(i + 1) * CACHE_LINE} bytes`);
        threshold++;
    }
}
