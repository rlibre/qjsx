/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Path names as text: no access to the disk. Paths use '/' separators (the
// rule of the project: files::useSlashes on Windows). Names after Node's
// path module (join, basename, extname, dirname). Any thread.
#pragma once

#include <stddef.h>

namespace paths {

/**
 * "<folder>/<name>" (memory::, freed by the caller); no '/' added when
 * 'folder' already ends with one ("C:/", "/").
 */
char       *join(const char *folder, const char *name);

/**
 * The last component of 'path': the text after its last '/' (a pointer into
 * 'path'); "" when 'path' ends with '/'.
 */
const char *baseName(const char *path);

/**
 * The extension of the last component of 'path', dot included (a pointer
 * into 'path'): ".json" for "boards/yd.json", "" for "Makefile", ".bashrc",
 * "." or "..". As Node's path.extname.
 */
const char *extension(const char *path);

/**
 * True if the extension of 'path' is 'extension' (dot included), case
 * sensitive as Node: "a.JSON" has not ".json".
 */
bool        hasExtension(const char *path, const char *extension);

/**
 * The folder that holds 'path' (memory::, freed by the caller), as Node's
 * path.dirname: "a/b/c" -> "a/b", "/x" -> "/", "C:/x" -> "C:/", "x" -> ".";
 * a root stays itself; trailing '/' are ignored ("a/b/" -> "a").
 */
char       *folder(const char *path);

} // namespace paths
