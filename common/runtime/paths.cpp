/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

#include "paths.h"
#include "files.h"
#include "memory.h"

#include <stdio.h>
#include <string.h>

namespace paths {

/**
 * "<folder>/<name>", one '/' between them.
 */
char *join(const char *folder, const char *name) {
    // a '/' between them, unless the folder ends with one already
    size_t folderLength = strlen(folder);
    bool endsWithSlash = folderLength > 0 && folder[folderLength - 1] == '/';
    const char *separator = endsWithSlash ? "" : "/";

    // "<folder><separator><name>"
    size_t size = folderLength + strlen(separator) + strlen(name) + 1;
    char *joined = (char *)memory::allocate(size);
    snprintf(joined, size, "%s%s%s", folder, separator, name);
    return joined;
}

/**
 * The text after the last '/'.
 */
const char *baseName(const char *path) {
    const char *slash = strrchr(path, '/');
    return slash != nullptr ? slash + 1 : path;
}

/**
 * From the last '.' of the last component; none when that dot starts the
 * name (".bashrc") or the name is "." or "..".
 */
const char *extension(const char *path) {
    // the last component and its end (where "" points)
    const char *name = baseName(path);
    const char *end = name + strlen(name);

    // "." and ".." have no extension
    bool isDots = strcmp(name, ".") == 0 || strcmp(name, "..") == 0;
    if (isDots) {
        return end;
    }

    // the last dot, unless it starts the name
    const char *dot = strrchr(name, '.');
    bool hasExtension = dot != nullptr && dot != name;
    return hasExtension ? dot : end;
}

/**
 * Compares the extension, case sensitive.
 */
bool hasExtension(const char *path, const char *wanted) {
    return strcmp(extension(path), wanted) == 0;
}

/**
 * 1. the root and the end of the path, its trailing '/' left out;
 * 2. the last '/' after the root: the folder ends before it;
 * 3. no '/' after the root: the root itself, or "." for a relative name.
 */
char *folder(const char *path) {
    // the root ("/", "C:/", "//server/share/") and the end without trailing '/'
    size_t root = files::rootLength(path);
    size_t end = strlen(path);

    while (end > root && path[end - 1] == '/') {
        end--;
    }

    // back to the '/' before the last component, never into the root
    size_t position = end;

    while (position > root && path[position - 1] != '/') {
        position--;
    }

    // a '/' found after the root: the folder is what comes before it
    bool hasSlash = position > root;
    if (hasSlash) {
        return memory::copyText(path, position - 1);
    }

    // the last component is right under the root, or the path is relative
    // and has a single component
    if (root > 0) {
        return memory::copyText(path, root);
    }

    return memory::copyText(".", 1);
}

} // namespace paths
