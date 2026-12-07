/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Fixture of tests/prune.test.js: names imported then re-exported by an
// export clause, and imports this module does not use. The names of the
// import clause nothing uses are left out with the declarations of
// relayed.js (first and last of the clause, one renamed); the default import,
// which cannot be left out, keeps the default export of relayed.js; the
// namespace import needs no export of star.js.
import { firstUnused, relayed, notRelayed, lastUnused as alsoUnused } from "./relayed.js";
import keptDefault from "./relayed.js";
import * as unusedNamespace from "./star.js";

export { relayed, notRelayed };
