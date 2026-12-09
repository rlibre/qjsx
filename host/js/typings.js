/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The TypeScript declarations of the JS API (a .d.ts next to each module of
// the repository, embedded as qjsx:types) written in a project, for VS Code.
//
// They go to <project>/.qjsx/types/index.d.ts, a folder of qjsx in the
// project (not node_modules/@types: that is npm's DefinitelyTyped name space,
// and "npm install" removes from node_modules what package.json does not
// list). TypeScript (and so VS Code) loads them whatever the "include" of the
// project's configuration when compilerOptions.types names the folder:
// "types": ["./.qjsx/types"] (TypeScript 6 and later load no types package by
// themselves). Without any jsconfig.json / tsconfig.json, one is written
// with it (ES library only: no DOM names such as window or fetch, which qjsx
// does not have). An existing one is never changed: a warning says what to
// add when its types do not name the folder.
import * as fs from "sys/fs";
import { join } from "stdlib/path";
import { TYPINGS } from "qjsx:types";
import { writeIfChanged, parseJsonc } from "qjsx:util";

// ### Constants ###############################################################

const TYPES_FOLDER = ".qjsx/types";           // in the project
const TYPES_REFERENCE = "./.qjsx/types";      // its entry in compilerOptions.types
const CONFIG_FILES = ["jsconfig.json", "tsconfig.json"];   // the configuration of a project, in VS Code's order

// #############################################################################

/**
 * Order of two typings: the globals first, then the modules by name.
 */
function compareTypings(a, b) {
    // the globals before any module
    const aIsGlobals = a.name === "globals";
    const bIsGlobals = b.name === "globals";
    if (aIsGlobals !== bIsGlobals) {
        return aIsGlobals ? -1 : 1;   // -1: a first
    }

    // then by name
    if (a.name < b.name) {
        return -1;   // a first
    }

    if (a.name > b.name) {
        return 1;    // b first
    }

    return 0;        // the same name
}

/**
 * The index.d.ts of the folder: every declaration file, globals first.
 */
function typingsText() {
    // a first line that says where the file comes from
    const parts = ["// Written by \"qjsx build\" from the typings of qjsx: do not edit.\n"];

    // globals first, then the modules by name
    const ordered = Array.from(TYPINGS);
    ordered.sort(compareTypings);

    // each one under a title line
    for (const typing of ordered) {
        parts.push(`// ### ${typing.name} ###\n`);
        parts.push(typing.text);
    }

    return parts.join("\n");
}

/**
 * The jsconfig.json written when the project has no configuration.
 */
function defaultConfig(output) {
    // ES library only (no DOM names), the typings named, the output left out
    const config = {
        compilerOptions: {
            target: "esnext",
            module: "esnext",
            moduleResolution: "bundler",
            lib: ["esnext"],
            types: [TYPES_REFERENCE],
        },
        exclude: [".qjsx", output],
    };

    return JSON.stringify(config, null, 4) + "\n";
}

/**
 * True when the entry 'entry' of compilerOptions.types names the typings
 * folder (".qjsx/types", "./.qjsx/types/", ".\\.qjsx\\types").
 */
function namesTypesFolder(entry) {
    // '/' separators, without leading "./" nor trailing '/'
    const withSlashes = String(entry).replace(/\\/g, "/");
    const normalized = withSlashes.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    return normalized === TYPES_FOLDER;
}

/**
 * What to add to the configuration 'config' (parsed, from 'file') so that
 * VS Code sees the typings: { warning, fix } (a sentence, and the JSON text
 * to add, to copy as it is), or null when nothing is missing.
 */
function missingSetting(config, file) {
    const options = config.compilerOptions ?? {};

    // no types at all: the whole setting is missing
    if (!Array.isArray(options.types)) {
        return { warning: `add to compilerOptions in ${file}:`, fix: `"types": ["${TYPES_REFERENCE}"]` };
    }

    // types without the folder: its entry is missing
    const namesFolder = options.types.some(namesTypesFolder);
    if (!namesFolder) {
        return { warning: `add to compilerOptions.types in ${file}:`, fix: `"${TYPES_REFERENCE}"` };
    }

    // the folder is named: nothing missing
    return null;
}

/**
 * The configuration file of the project in 'directory' (jsconfig.json, else
 * tsconfig.json), or undefined when it has none.
 */
function existingConfig(directory) {
    for (const name of CONFIG_FILES) {
        // the first one there
        const path = join(directory, name);
        if (fs.existsSync(path)) {
            return path;
        }
    }

    // none
    return undefined;
}

/**
 * Writes the typings in the project in 'directory' (its output folder is
 * 'output', relative). Returns { file, configWritten, warning, fix }:
 *   - file: the index.d.ts written;
 *   - configWritten: the jsconfig.json written, or null when the project
 *     had a configuration;
 *   - warning: a sentence when that configuration hides the typings (also
 *     when it cannot be read: VS Code would not read it either), or null;
 *   - fix: the JSON text to add to it, or null.
 */
export function writeTypings(directory, output) {
    // the declarations, in .qjsx/types
    const folder = join(directory, TYPES_FOLDER);
    const file = join(folder, "index.d.ts");
    writeIfChanged(file, typingsText());

    // the configuration of the project: read it, or write one
    const existing = existingConfig(directory);
    if (existing === undefined) {
        // no configuration: ours is written, it names the typings
        const configFile = join(directory, CONFIG_FILES[0]);
        fs.writeFileSync(configFile, defaultConfig(output));
        return { file, configWritten: configFile, warning: null, fix: null };
    }

    // an existing one must name the folder in its types
    let config;
    try {
        config = parseJsonc(fs.readFileSync(existing, "utf8"));
    } catch (error) {
        // unreadable: told (VS Code cannot read it either)
        return { file, configWritten: null, warning: `${existing} cannot be read (${error.message}).`, fix: null };
    }

    // a warning and its fix when it does not
    const missing = missingSetting(config, existing);
    if (missing === null) {
        // the folder is named: nothing to say
        return { file, configWritten: null, warning: null, fix: null };
    }

    return { file, configWritten: null, warning: missing.warning, fix: missing.fix };
}
