/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// How packages are named and what a command needs to know of their content,
// for the commands that make one (qjsx:build), send one (qjsx:deploy) or look
// for the latest one (qjsx:cli). No compiler here: qjsx:deploy uses it.
//
// The packages of a project are the files <name>-<start of the build id>.qjspkg
// of its output folder.
import * as fs from "sys/fs";
import { join } from "stdlib/path";
import { readZip } from "qjsx:zip";

// ### Constants ###############################################################

// Hex digits of a build id in the file name of a package and in messages.
const SHORT_ID_LENGTH = 12;

// Entry of the names of a package (see linkModules of qjsx:build), and its
// alignment in the archive: the engine uses it where the package lies.
export const NAMES_ENTRY = "names.bin";
export const NAMES_ALIGNMENT = 8;

// Alignment of the bytecode of a module in the archive: the engine reads the
// tables of variables of its functions where the package lies, at a multiple
// of 4 bytes from the start of the bytecode (BC_TABLE_ALIGNMENT of the
// engine); 4 bytes in the archive keep them there.
export const BYTECODE_ALIGNMENT = 4;

// #############################################################################

/**
 * The start of a build id: what names its package and what the user is shown.
 */
export function shortBuildId(buildId) {
    return buildId.slice(0, SHORT_ID_LENGTH);
}

/**
 * The packages of project 'name' in 'folder' (their paths), the newest first;
 * [] when the folder does not exist.
 */
export function projectPackages(folder, name) {
    // no folder: nothing built yet
    if (!fs.existsSync(folder)) {
        return [];
    }

    // their file names: <name>-<SHORT_ID_LENGTH hex digits>.qjspkg (a '.' of
    // the name is a dot, not "any character")
    const escapedName = name.replace(/[.]/g, "\\.");
    const pattern = new RegExp(`^${escapedName}-[0-9a-f]{${SHORT_ID_LENGTH}}\\.qjspkg$`);

    // each package of the folder, with the time it was written
    const packages = [];

    for (const file of fs.readdirSync(folder)) {
        // another file: not a package of the project
        const isPackage = pattern.test(file);
        if (!isPackage) {
            continue;
        }

        const path = join(folder, file);
        packages.push({ path, time: fs.statSync(path).mtimeMs });
    }

    // the newest first
    packages.sort((a, b) => {
        return b.time - a.time;
    });

    // their paths
    const paths = [];

    for (const entry of packages) {
        paths.push(entry.path);
    }

    return paths;
}

/**
 * The most recent package of project 'name' in 'folder', or undefined.
 */
export function latestPackage(folder, name) {
    return projectPackages(folder, name)[0];
}

/**
 * The manifest of a package (its manifest.json, parsed).
 */
export function packageManifest(packageBytes) {
    // a zip without a manifest is not a package
    const manifest = readZip(packageBytes).get("manifest.json");
    if (manifest === undefined) {
        throw new Error("not a package: no manifest.json");
    }

    return JSON.parse(new TextDecoder().decode(manifest));
}
