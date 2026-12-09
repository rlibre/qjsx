/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// File matching with glob patterns relative to a root directory:
//   "src/**/*.js"   any .js file under src/
//   "*"             any characters except '/'
//   "?"             one character except '/'
//   "**/"           any number of directories (including none)
import * as fs from "sys/fs";
import { join } from "stdlib/path";

// ### Constants ###############################################################

const SKIPPED_DIRECTORIES = new Set([".git"]);   // folders never walked

// #############################################################################

/**
 * Regular expression matching the whole path for the glob 'pattern'.
 */
export function globToRegExp(pattern) {
    let expression = "";

    // translate the pattern character by character
    for (let i = 0; i < pattern.length; i++) {
        const character = pattern[i];
        const isDoubleStar = character === "*" && pattern[i + 1] === "*";

        if (isDoubleStar) {
            // "**/" matches any number of directories, a bare "**" anything
            const followedBySlash = pattern[i + 2] === "/";
            expression += followedBySlash ? "(?:.*/)?" : ".*";
            i += followedBySlash ? 2 : 1;
        } else if (character === "*") {
            expression += "[^/]*";
        } else if (character === "?") {
            expression += "[^/]";
        } else {
            // any other character matches itself: escape the regexp syntax
            expression += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }

    return new RegExp(`^${expression}$`);
}

/**
 * Every file under 'root', as paths relative to it with '/' separators.
 * 'relative': the sub-folder of 'root' being walked (the recursion gives
 * it), "" for 'root' itself.
 */
export function listFiles(root, relative = "") {
    // the folder walked: 'root' itself or one of its sub-folders
    const hasRelative = relative.length > 0;
    const directory = hasRelative ? join(root, relative) : root;
    const files = [];

    for (const name of fs.readdirSync(directory)) {
        const path = hasRelative ? `${relative}/${name}` : name;
        const isDirectory = fs.statSync(join(root, path)).isDirectory();

        // a sub-folder: its files, unless it is never walked; a file: itself
        if (isDirectory) {
            if (!SKIPPED_DIRECTORIES.has(name)) {
                files.push(...listFiles(root, path));
            }
        } else {
            files.push(path);
        }
    }

    return files;
}

/**
 * True if 'path' matches one of 'patterns' (regular expressions).
 */
function matchesOne(patterns, path) {
    for (const pattern of patterns) {
        // found one
        if (pattern.test(path)) {
            return true;
        }
    }

    // none matches
    return false;
}

/**
 * Files matching one of 'include' and none of 'exclude', sorted.
 */
export function matchFiles(root, include, exclude = []) {
    // the globs as regular expressions
    const included = include.map(globToRegExp);
    const excluded = exclude.map(globToRegExp);

    // the files of the root that one 'include' takes and no 'exclude' leaves out
    const matched = [];

    for (const path of listFiles(root)) {
        const isIncluded = matchesOne(included, path);
        const isExcluded = matchesOne(excluded, path);
        if (isIncluded && !isExcluded) {
            matched.push(path);
        }
    }

    matched.sort();
    return matched;
}
