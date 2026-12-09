/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/path" of the standard library (lib/stdlib).
//
// Behaves like Node's path.posix; on Windows it also accepts '\' as a
// separator and drive letters ("C:/dir"). Results always use '/', which
// every Windows API accepts. Differs from Node on Windows, where Node's
// default 'path' produces '\'.

// ### Constants ###############################################################

// The platform: on Windows, '\' is a separator too and a path may start with
// a drive.
const isWindows = process.platform === "win32";

// The separator of the results, and the one of the lists of folders (PATH).
export const sep = "/";
export const delimiter = isWindows ? ";" : ":";

// A drive at the start of a path: "C:", and "C:/" with its separator.
const DRIVE = /^[A-Za-z]:/;
const DRIVE_AND_SLASH = /^[A-Za-z]:\//;

// #############################################################################

// ### Helpers #################################################################

/**
 * Throws a TypeError unless the argument named 'name' is a string (like Node).
 */
function checkString(value, name) {
    if (typeof value !== "string") {
        throw new TypeError(`path: ${name} must be a string`);
    }
}

/**
 * Checks that the path is a string and, on Windows, turns its '\' separators
 * into '/', so that the other functions only deal with '/'. A long path
 * ("\\?\...") or a device path ("\\.\COM10") is left as it is: Windows reads
 * it without normalizing, so it needs its '\'.
 */
function toSlashes(path) {
    // a string
    checkString(path, "path");

    // not on Windows: '\' is an ordinary character, the path is kept as it is
    if (!isWindows) {
        return path;
    }

    // a long or a device path keeps its '\'
    const keepsBackslashes = path.startsWith("\\\\?\\") || path.startsWith("\\\\.\\");
    if (keepsBackslashes) {
        return path;
    }

    // any other path: every '\' becomes '/'
    return path.replace(/\\/g, "/");
}

/**
 * On Windows, true when the path starts with a drive: "C:" (never elsewhere,
 * where "C:" is an ordinary name).
 */
function startsWithDrive(path) {
    return isWindows && DRIVE.test(path);
}

/**
 * On Windows, true when the path starts with a drive and a separator: "C:/"
 * (never elsewhere).
 */
function startsWithDriveAndSlash(path) {
    return isWindows && DRIVE_AND_SLASH.test(path);
}

/**
 * Length of the root: "/" (1), "C:/" (3), "C:" (2, drive-relative) or none (0).
 */
function rootLength(path) {
    // a drive and a separator: "C:/"
    if (startsWithDriveAndSlash(path)) {
        return 3;
    }

    // a drive alone: "C:", relative to the current folder of that drive
    if (startsWithDrive(path)) {
        return 2;
    }

    // a '/', or no root at all
    return path.startsWith("/") ? 1 : 0;
}

/**
 * The end of path[0..end) once its trailing '/' are dropped, never going
 * below 'minimum' (the length of the root, which keeps its '/').
 */
function endWithoutSlashes(path, end, minimum) {
    while (end > minimum && path[end - 1] === "/") {
        end--;
    }

    return end;
}

/**
 * The non-empty segments of a path without its root.
 */
function segments(path) {
    const result = [];

    for (const segment of path.split("/")) {
        if (segment.length > 0) {
            result.push(segment);
        }
    }

    return result;
}

/**
 * Resolves "." and ".." in a path without its root; returns the segments
 * joined by '/' (no leading or trailing '/').
 */
function normalizeSegments(path, allowAboveRoot) {
    const result = [];

    for (const segment of path.split("/")) {
        // empty segments (repeated '/') and "." change nothing: skipped
        const changesNothing = segment === "" || segment === ".";
        if (changesNothing) {
            continue;
        }

        // ".." removes the previous segment; when it cannot, it is kept if
        // allowAboveRoot (relative paths), dropped otherwise ("/.." is "/")
        if (segment === "..") {
            const canGoUp = result.length > 0 && result[result.length - 1] !== "..";
            if (canGoUp) {
                result.pop();
            } else if (allowAboveRoot) {
                result.push("..");
            }

            // ".." done: on to the next segment
            continue;
        }

        // any other segment is kept
        result.push(segment);
    }

    return result.join("/");
}

// #############################################################################

// ### Functions of the module #################################################

/**
 * path.normalize(path), like Node's: resolves "." and "..", collapses
 * repeated separators, keeps a trailing '/'.
 */
export function normalize(path) {
    // with '/' separators
    path = toSlashes(path);

    // an empty path is the current folder: "."
    if (path.length === 0) {
        return ".";
    }

    // keep the root as it is and normalize the rest; after no root or a
    // drive-relative "C:" (2 characters), ".." may go above the start
    const root = path.slice(0, rootLength(path));
    const isRelative = root.length === 0 || root.length === 2;
    let body = normalizeSegments(path.slice(root.length), isRelative);

    // nothing left, and no root: "."
    const isNothingLeft = body.length === 0 && root.length === 0;
    if (isNothingLeft) {
        body = ".";
    }

    // keep a trailing '/'
    const keepsTrailingSlash = body.length > 0 && path.endsWith("/");
    if (keepsTrailingSlash) {
        body += "/";
    }

    return root + body;
}

/**
 * path.isAbsolute(path), like Node's: starts with '/', or on Windows with '\'
 * or with a drive and a separator ("C:/"); "C:dir" is not absolute.
 */
export function isAbsolute(path) {
    path = toSlashes(path);
    return path.startsWith("/") || startsWithDriveAndSlash(path);
}

/**
 * path.join(...paths), like Node's: joins the non-empty parts with '/' and
 * normalizes the result; "." if there is nothing to join.
 */
export function join(...paths) {
    // the parts with '/' separators, the empty ones left out
    const parts = [];

    for (const path of paths) {
        const part = toSlashes(path);
        if (part.length > 0) {
            parts.push(part);
        }
    }

    // nothing to join: the current folder, "."
    if (parts.length === 0) {
        return ".";
    }

    // the parts joined by '/', normalized
    return normalize(parts.join("/"));
}

/**
 * path.resolve(...paths), like Node's: an absolute path without trailing '/'.
 */
export function resolve(...paths) {
    // prepend the parts from right to left (empty parts are skipped)
    let resolved = "";

    for (let i = paths.length - 1; i >= 0; i--) {
        // absolute already: the parts on its left do not count
        if (isAbsolute(resolved)) {
            break;
        }

        // this part before what is resolved, unless it is empty
        const part = toSlashes(paths[i]);
        if (part.length > 0) {
            resolved = resolved.length > 0 ? part + "/" + resolved : part;
        }
    }

    // still relative: start from the current directory
    if (!isAbsolute(resolved)) {
        const current = process.cwd();
        const rest = resolved.length > 0 ? "/" + resolved : "";
        resolved = current + rest;
    }

    // resolve "." and ".." below the root (they cannot go above it)
    const root = resolved.slice(0, rootLength(resolved));
    return root + normalizeSegments(resolved.slice(root.length), false);
}

/**
 * path.dirname(path), like Node's: the path without its last segment.
 */
export function dirname(path) {
    // with '/' separators
    path = toSlashes(path);

    // an empty path: the current folder, "."
    if (path.length === 0) {
        return ".";
    }

    // ignore the trailing '/', never going into the root
    const root = path.slice(0, rootLength(path));
    const end = endWithoutSlashes(path, path.length, root.length);

    // the last '/' before them is inside the root (or there is none): the
    // result is the root, or "." for a relative path
    const slash = path.lastIndexOf("/", end - 1);
    if (slash < root.length) {
        return root.length > 0 ? root : ".";
    }

    // otherwise cut there, without the '/' that precede the cut
    const directoryEnd = endWithoutSlashes(path, slash, root.length);
    return path.slice(0, directoryEnd);
}

/**
 * path.basename(path, extension), like Node's: the last segment, without
 * 'extension' if it ends the name (and is not the whole name).
 */
export function basename(path, extension) {
    // with '/' separators, without the trailing '/'
    path = toSlashes(path);
    const end = endWithoutSlashes(path, path.length, 0);

    // take the last segment, without the drive on Windows ("C:file" gives
    // "file")
    const start = path.lastIndexOf("/", end - 1) + 1;
    let base = path.slice(start, end);
    const isDriveRelative = start === 0 && startsWithDrive(base);
    if (isDriveRelative) {
        base = base.slice(2);
    }

    // remove the extension if it ends the name without being the whole name
    const isWholeName = base === extension;
    const endsWithExtension = extension !== undefined && !isWholeName && base.endsWith(extension);
    if (endsWithExtension) {
        base = base.slice(0, -extension.length);
    }

    return base;
}

/**
 * path.extname(path), like Node's: the last segment from its last '.'; "" if
 * there is no '.' or only a leading one (".bashrc").
 */
export function extname(path) {
    // from the last '.' of the last segment; a leading '.' starts no extension
    const base = basename(path);
    const dot = base.lastIndexOf(".");
    const hasNoExtension = dot <= 0;
    return hasNoExtension ? "" : base.slice(dot);
}

/**
 * path.relative(from, to), like Node's: the path that leads from 'from' to
 * 'to'.
 */
export function relative(from, to) {
    // resolve both to absolute paths
    from = resolve(from);
    to = resolve(to);

    // the same path: "", nothing to go through
    if (from === to) {
        return "";
    }

    // different roots (drives, compared without case) have no relative path:
    // 'to' is returned as it is
    const fromRoot = from.slice(0, rootLength(from));
    const toRoot = to.slice(0, rootLength(to));
    const isSameRoot = fromRoot.toLowerCase() === toRoot.toLowerCase();
    if (!isSameRoot) {
        return to;
    }

    // skip the leading segments they have in common (compared WITH case)
    const fromParts = segments(from.slice(fromRoot.length));
    const toParts = segments(to.slice(toRoot.length));
    const shorter = Math.min(fromParts.length, toParts.length);
    let common = 0;

    while (common < shorter && fromParts[common] === toParts[common]) {
        common++;
    }

    // go up once for each remaining segment of 'from'
    const steps = [];

    for (let i = common; i < fromParts.length; i++) {
        steps.push("..");
    }

    // then down the remaining segments of 'to'
    for (let i = common; i < toParts.length; i++) {
        steps.push(toParts[i]);
    }

    return steps.join("/");
}

// #############################################################################

// The module as one object, like Node's 'path'.
export default {
    sep,
    delimiter,
    normalize,
    isAbsolute,
    join,
    resolve,
    dirname,
    basename,
    extname,
    relative,
};
