/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of common/runtime/paths (path names as text), through the native
// module "paths_test" of qjsx-tests.
// Run with: bin/Debug/qjsx-tests run -A tests/paths.test.js
import { join, baseName, extension, hasExtension, folder } from "paths_test";
import { check, equal, report } from "./assert.js";

// --- join: one '/' between the folder and the name
equal(join("a/b", "c.js"), "a/b/c.js", "join adds a '/'");
equal(join("C:/", "x"), "C:/x", "join after a drive root adds none");
equal(join("/", "x"), "/x", "join after the root adds none");
equal(join("a/", "b/c"), "a/b/c", "join after a trailing '/' adds none");

// --- baseName: after the last '/'
equal(baseName("a/b/c.json"), "c.json", "baseName of a path");
equal(baseName("c.json"), "c.json", "baseName of a bare name");
equal(baseName("a/b/"), "", "baseName of a path ending with '/'");

// --- extension: as Node's path.extname
equal(extension("boards/yd.json"), ".json", "extension of a file");
equal(extension("archive.tar.gz"), ".gz", "only the last extension");
equal(extension("Makefile"), "", "no extension");
equal(extension(".bashrc"), "", "a leading dot is not an extension");
equal(extension("a.b/c"), "", "a dot of a folder is not an extension");
equal(extension("."), "", "'.' has no extension");
equal(extension(".."), "", "'..' has no extension");
equal(extension("name."), ".", "a final dot is an extension");

// --- hasExtension: case sensitive
check(hasExtension("app.qjspkg", ".qjspkg"), "hasExtension of the right extension");
check(!hasExtension("app.JSON", ".json"), "hasExtension is case sensitive");
check(!hasExtension(".json", ".json"), "'.json' alone is a name, not an extension");
check(!hasExtension("x.json.bak", ".json"), "only the last extension counts");

// --- folder: as Node's path.dirname, roots kept
equal(folder("a/b/c"), "a/b", "folder of a path");
equal(folder("a/b/"), "a", "trailing '/' ignored");
equal(folder("x"), ".", "folder of a bare name");
equal(folder("/x"), "/", "folder right under the root");
equal(folder("/"), "/", "the root stays itself");
equal(folder("C:/x"), "C:/", "folder right under a drive");
equal(folder("C:/"), "C:/", "a drive root stays itself");
equal(folder("C:/a/b.txt"), "C:/a", "folder of a file on a drive");
equal(folder("//server/share/x"), "//server/share/", "folder right under a network share");

report("paths");
