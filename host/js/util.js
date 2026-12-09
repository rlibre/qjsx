/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Small helpers shared by the tool modules.
import * as fs from "sys/fs";
import { dirname } from "stdlib/path";

// ### Constants ###############################################################

const encoder = new TextEncoder();   // text -> UTF-8 bytes
const decoder = new TextDecoder();   // UTF-8 bytes -> text

// #############################################################################

/**
 * Lowercase hexadecimal text of 'bytes', two digits per byte.
 */
export function hex(bytes) {
    let text = "";

    for (const byte of bytes) {
        text += byte.toString(16).padStart(2, "0");
    }

    return text;
}

/**
 * UTF-8 bytes of 'text', as a Uint8Array.
 */
export function encodeText(text) {
    return encoder.encode(text);
}

/**
 * "file:line:column" of a byte offset of a source given as its UTF-8 bytes
 * (line and column from 1, the column in UTF-16 units, as VS Code counts
 * them).
 */
export function placeOf(path, sourceBytes, offset) {
    // the text before the offset: its lines, then the length of its last one
    const before = decoder.decode(sourceBytes.subarray(0, offset));
    const lineStart = before.lastIndexOf("\n") + 1;
    const line = before.split("\n").length;
    const column = before.length - lineStart + 1;
    return `${path}:${line}:${column}`;
}

/**
 * One Uint8Array holding all 'parts' (byte arrays) one after the other.
 */
export function concatBytes(parts) {
    // the size of the whole
    let size = 0;

    for (const part of parts) {
        size += part.length;
    }

    // each part after the previous one
    const result = new Uint8Array(size);
    let offset = 0;

    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }

    return result;
}

/**
 * Writes 'text' to file 'path' unless it holds it already (folders made as
 * needed): a file that does not change keeps its date (VS Code reloads a
 * changed one).
 */
export function writeIfChanged(path, text) {
    // the same text there already: nothing to write
    const same = fs.existsSync(path) && fs.readFileSync(path, "utf8") === text;
    if (same) {
        return;
    }

    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, text);
}

/**
 * The folder of the qjsx executable (process.argv[0] is its full path).
 */
export function executableFolder() {
    return dirname(process.argv[0]);
}

/**
 * The value of a JSONC text: JSON with comments and trailing commas, as
 * jsconfig.json, tsconfig.json and qjsx.json may hold. Outside strings,
 * comments are removed, and so is a comma before '}' or ']'. Throws the
 * SyntaxError of JSON.parse() for anything else that is not JSON.
 */
export function parseJsonc(text) {
    let json = "";
    let index = 0;
    let commaWaiting = false;   // a comma, written only if a value follows it

    while (index < text.length) {
        const character = text[index];
        const next = text[index + 1];

        // a line comment: dropped up to the line end
        if (character === "/" && next === "/") {
            const end = text.indexOf("\n", index);
            index = end < 0 ? text.length : end;
            continue;
        }

        // a block comment: dropped up to its "*/"
        if (character === "/" && next === "*") {
            const end = text.indexOf("*/", index + 2);
            index = end < 0 ? text.length : end + 2;
            continue;
        }

        // blanks: copied, a waiting comma still waits
        const isBlank = character === " " || character === "\t" || character === "\r" || character === "\n";
        if (isBlank) {
            json += character;
            index++;
            continue;
        }

        // the first character after a comma: a trailing comma (before '}' or
        // ']') is dropped, any other is written
        if (commaWaiting) {
            const isTrailing = character === "}" || character === "]";
            if (!isTrailing) {
                json += ",";
            }

            commaWaiting = false;
        }

        // a comma: waits for what follows
        if (character === ",") {
            commaWaiting = true;
            index++;
            continue;
        }

        // a string: copied whole, escapes included
        if (character === "\"") {
            let end = index + 1;

            // a backslash and the character it escapes are skipped together
            while (end < text.length && text[end] !== "\"") {
                end += text[end] === "\\" ? 2 : 1;
            }

            json += text.slice(index, end + 1);
            index = end + 1;
            continue;
        }

        // anything else: copied
        json += character;
        index++;
    }

    return JSON.parse(json);
}
