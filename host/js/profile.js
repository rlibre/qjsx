/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The profile of a device ("qjsx profile"): the agent samples its JS thread
// (PROFILE_START / PROFILE_STOP, common/agent/profiler.*) and sends the
// distinct stacks it saw with their counts; this module turns them into the
// time of each function, named with the debug files of the package the
// device runs (qjsx:debuginfo).
//
//   self   the samples where the function was running itself (innermost)
//   total  the samples where it was on the stack (itself and what it calls),
//          counted once per sample even when it recurses
// The device keeps 8 frames per sample: a total of a function deeper than
// that is undercounted.
import { KEY } from "qjsx:protocol";

// ### Constants ###############################################################

const NO_MODULE = 0xFFFF;   // module index of a frame whose module the device had no room for

// #############################################################################

/**
 * The answer of PROFILE_STOP as a plain object: { durationMs, intervalMs,
 * samples, idle, overflow, modules, stacks: [{ count, frames }] }.
 */
export function readReport(answer) {
    // each stack comes as [count, frame, frame...]
    const stacks = [];

    for (const stack of answer.get(KEY.STACKS) ?? []) {
        const count = stack[0];
        const frames = stack.slice(1);
        stacks.push({ count, frames });
    }

    // the counters of the answer, 0 when absent
    return {
        durationMs: answer.get(KEY.DURATION) ?? 0,
        intervalMs: answer.get(KEY.INTERVAL) ?? 0,
        samples: answer.get(KEY.SAMPLES) ?? 0,
        idle: answer.get(KEY.IDLE) ?? 0,
        overflow: answer.get(KEY.OVERFLOW) ?? 0,
        modules: answer.get(KEY.MODULES) ?? [],
        stacks,
    };
}

/**
 * Name and place of a frame: { key, name, where }. 'pkg': the DebugPackage
 * the device runs, or undefined (then numbers only).
 */
function describeFrame(frame, report, pkg) {
    // frame = module index << 16 | function number
    const moduleIndex = frame >>> 16;
    const number = frame & 0xFFFF;
    const module = moduleIndex === NO_MODULE ? "(unknown module)" : report.modules[moduleIndex];
    const key = `${module}#${number}`;

    // without debug files: the numbers
    const script = pkg?.script(module);
    if (script === undefined) {
        return { key, name: `function #${number}`, where: module };
    }

    // the name, and the line where the function starts (1-based) when known
    let where = module;
    const info = script.functions[number];
    if (info !== undefined) {
        const line = script.lines.position(info.start).line + 1;
        where = `${module}:${line}`;
    }

    return { key, name: script.functionName(number), where };
}

/**
 * The row of 'frame' in 'rows' (key -> row), made the first time the function
 * is seen: { key, row }.
 */
function rowOf(rows, frame, report, pkg) {
    // made the first time the function is seen, at zero
    const { key, name, where } = describeFrame(frame, report, pkg);
    if (!rows.has(key)) {
        rows.set(key, { name, where, self: 0, total: 0 });
    }

    return { key, row: rows.get(key) };
}

/**
 * Order of two rows: the larger self time first, then the larger total time.
 */
function compareRows(a, b) {
    // different self times: they decide
    if (a.self !== b.self) {
        return b.self - a.self;
    }

    // the same self time: the total decides
    return b.total - a.total;
}

/**
 * The functions of a report, the most costly first: [{ name, where, self,
 * total }], self and total in samples.
 */
export function functionTimes(report, pkg) {
    const rows = new Map();   // key -> row

    for (const stack of report.stacks) {
        // self: the innermost frame
        if (stack.frames.length > 0) {
            rowOf(rows, stack.frames[0], report, pkg).row.self += stack.count;
        }

        // total: each function once per stack
        const counted = new Set();

        for (const frame of stack.frames) {
            const { key, row } = rowOf(rows, frame, report, pkg);
            if (!counted.has(key)) {
                counted.add(key);
                row.total += stack.count;
            }
        }
    }

    // by self time, then by total time
    const sorted = Array.from(rows.values());
    sorted.sort(compareRows);
    return sorted;
}

/**
 * 'count' samples as a share of 'all', in percent with one decimal ("12.5 %").
 */
function shareText(count, all) {
    // no sample at all: nothing to divide by
    if (all === 0) {
        return "0.0 %";
    }

    const percent = (count * 100) / all;
    return `${percent.toFixed(1)} %`;
}

/**
 * The text of a profile: a summary line, then the 'top' most costly
 * functions, shares of all the samples (working and idle).
 */
export function profileText(report, pkg, top = 20) {
    // every sample, working or idle: what the shares are of
    const all = report.samples + report.idle;
    const lines = [];

    // the summary
    const seconds = (report.durationMs / 1000).toFixed(1);
    const busy = shareText(report.samples, all);
    const idle = shareText(report.idle, all);
    lines.push(`JS thread ${busy} busy over ${seconds} s (${all} samples every ${report.intervalMs} ms, idle ${idle})`);

    // samples the device could not keep
    if (report.overflow > 0) {
        lines.push(`(${report.overflow} samples whose stack did not fit in the table of the device: not counted below)`);
    }

    // no debug files: the functions are only numbers
    if (pkg === undefined) {
        lines.push("(no debug files of the package the device runs: functions by number; build it in this project)");
    }

    // the functions
    lines.push("   self    total  function");

    for (const row of functionTimes(report, pkg).slice(0, top)) {
        const self = shareText(row.self, all).padStart(7);
        const total = shareText(row.total, all).padStart(7);
        lines.push(`${self}  ${total}  ${row.name}  ${row.where}`);
    }

    return lines.join("\n");
}
