/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Modules glued from parts ('qjsx mklib'). A module of a library may be
// written as a source and parts, in qjsx.json:
//   "ui": ["src/ui.js", "src/ui/*.js"]
// Each part is a file written like a module (it imports what it uses from
// the other parts), but the library holds ONE module: the parts glued before
// the source. On a board every module costs RAM once loaded (its function,
// its tables, about 600 bytes), and so does every name imported between
// modules: a module made of 8 parts saves about 3 KB.
//
// How (glueModule):
//   1. every file is compiled alone: a syntax error names its own file, and
//      its outline (qjsx:compile) gives its statements, imports and exports;
//   2. the order: the parts in the order their imports run (as modules, they
//      would run in that order), the source last;
//   3. the checks below: each refusal is an error with its place;
//   4. the text: each part, then the source, below a title line; the imports
//      between the files, and the word 'export' of the declarations of the
//      parts, are replaced by spaces, so that each file keeps its lines; in
//      the source, 'export { X } from "./ui/x"' becomes 'export { X }'. The
//      imports from other modules stay; a relative one is written again from
//      the folder of the source; the same import made by two files is kept
//      once.
// The glued text is then compiled like any module: the library holds it as
// the source of the module, which the debugger shows.
//
// Refused, because the files share one scope once glued:
//   - a name declared by two files (an import from another module counts,
//     unless it is the same import);
//   - an import from a part that renames ('a as b'), takes the default
//     export, or the namespace ('import * as');
//   - in a part: 'export default', a re-export ('export ... from'), an
//     export clause that renames;
//   - in the source: 'export * from' a part;
//   - a cycle between parts, a part nothing imports, an import of a name a
//     part does not declare.
// No other module may import a part (makeLibrary, with partNames).
import * as fs from "sys/fs";
import { join, dirname, relative, normalize } from "stdlib/path";
import { compileModule, normalizeImport } from "qjsx:compile";
import { encodeText, placeOf, concatBytes } from "qjsx:util";
import { matchFiles } from "qjsx:glob";

// ### Constants ###############################################################

const decoder = new TextDecoder();   // UTF-8 bytes -> text

// The bytes written over a range, and those kept.
const SPACE = 0x20;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

// The keyword left out of the declarations of the parts.
const EXPORT_KEYWORD = "export";

// The width of the title line of each file in the glued text.
const TITLE_WIDTH = 80;

// The local name the outline gives an 'export default'.
const DEFAULT_LOCAL = "*default*";

// #############################################################################

/**
 * Glues the module 'name' ("stdlib/ui") of the library project in
 * 'directory' from 'paths', its value in qjsx.json: its source, then the
 * patterns of its parts. Returns { source, warnings, partNames }: the glued
 * text, the warnings of the files (as compileModule gives them, with 'file'),
 * and Map(module name a part would have -> its path), the names no other
 * module may import. Throws on a refusal (see the top of this file).
 */
export function glueModule(directory, name, paths) {
    // the files: the source, then the parts the patterns find
    const mainPath = paths[0];
    const partPaths = matchFiles(directory, paths.slice(1), [mainPath]);
    if (partPaths.length === 0) {
        throw new Error(`module '${name}': no part matches ${paths.slice(1).join(", ")}`);
    }

    // each file read and compiled alone, by the module name it would have
    const files = new Map();   // path -> file record (readFile)
    const partNames = new Map();   // module name of a part -> its path
    files.set(mainPath, readFile(directory, mainPath, name));

    for (const path of partPaths) {
        const partName = partModuleName(name, mainPath, path);
        files.set(path, readFile(directory, path, partName));
        partNames.set(partName, path);
    }

    // what each file imports: a part, or another module
    for (const file of files.values()) {
        resolveRequests(file, partNames);
    }

    // the order the parts run in, the source last; every part reached
    const order = runOrder(files, mainPath);

    for (const path of partPaths) {
        if (!order.includes(path)) {
            throw new Error(`module '${name}': the part ${path} is not imported by the source nor by another part`);
        }
    }

    // what changes in each file (see the top of this file), and the names
    // they declare, which must not meet
    const glue = { files, mainPath, names: new Map(), outsideImports: new Map() };

    for (const path of order) {
        const file = files.get(path);
        planImports(glue, file);
        planExports(glue, file, path === mainPath);
        declareNames(glue, file);
    }

    // the text: a title line per file, its text with the changes
    const pieces = [encodeText(headerText(name, mainPath))];

    for (const path of order) {
        const file = files.get(path);
        pieces.push(encodeText(titleLine(path)));
        pieces.push(applyEdits(file.bytes, file.edits));
        pieces.push(encodeText("\n"));
    }

    // the warnings of every file
    const warnings = [];

    for (const file of files.values()) {
        for (const warning of file.warnings) {
            warnings.push({ file: file.path, ...warning });
        }
    }

    const source = decoder.decode(concatBytes(pieces));
    return { source, warnings, partNames };
}

// ### Files ###################################################################

/**
 * The module name the part 'path' would have as a module of the library:
 * its path from the folder of the source of the module 'name' ('mainPath'),
 * without '.js', from that name ("src/ui/list.js" of "stdlib/ui" in
 * "src/ui.js" is "stdlib/ui/list"): the names the files import each other by.
 */
function partModuleName(name, mainPath, path) {
    const fromSource = relative(dirname(mainPath), path);
    const withoutExtension = fromSource.replace(/\.js$/, "");
    return normalizeImport(name, `./${withoutExtension}`);
}

/**
 * One file of a glued module, compiled alone under 'moduleName': { path,
 * moduleName, bytes (its source as UTF-8: the outline counts in bytes),
 * outline, warnings, requests, edits }. 'requests' and 'edits' are filled
 * later.
 */
function readFile(directory, path, moduleName) {
    // its text; compiled alone, a syntax error names its module
    const source = fs.readFileSync(join(directory, path), "utf8");
    const compiled = compileModule(moduleName, source);

    return {
        path,
        moduleName,
        bytes: encodeText(source),
        outline: compiled.outline,
        warnings: compiled.warnings,
        requests: [],   // { specifier, name, part, position, end } per request
        edits: [],      // { start, end, text }: text null for spaces
    };
}

/**
 * Fills file.requests from its outline: per module it requests, the
 * specifier, the module name it means, the path of the part it is (null for
 * another module) and the place of the string that names it (from its
 * opening quote to after its closing one).
 */
function resolveRequests(file, partNames) {
    for (const request of file.outline.requests) {
        const name = normalizeImport(file.moduleName, request.module);
        const part = partNames.get(name) ?? null;
        const end = stringEnd(file.bytes, request.position);
        file.requests.push({ specifier: request.module, name, part, position: request.position, end });
    }
}

/**
 * The offset after the closing quote of the string whose opening quote is
 * at 'position' in 'bytes'.
 */
function stringEnd(bytes, position) {
    const quote = bytes[position];
    let index = position + 1;

    while (bytes[index] !== quote) {
        index++;
    }

    return index + 1;
}

/**
 * The first request of 'file' for the module written 'specifier' (the
 * outline names it by its text): what it is, a part or not, is the same for
 * every request of the same text.
 */
function requestOf(file, specifier) {
    for (const request of file.requests) {
        if (request.specifier === specifier) {
            return request;
        }
    }

    // the outline names only modules it requests
    throw new Error(`${file.path}: no request of '${specifier}'`);
}

/**
 * The request of 'file' for the module written 'specifier' made by the
 * top-level 'statement' (a file may request a module in two statements).
 */
function requestIn(file, specifier, statement) {
    for (const request of file.requests) {
        const inStatement = request.position >= statement.start && request.position < statement.end;
        if (request.specifier === specifier && inStatement) {
            return request;
        }
    }

    // the outline gives a request for each statement that names a module
    throw new Error(`${placeIn(file, statement.start)}: no request of '${specifier}' in this statement`);
}

/**
 * "path:line:column" of the byte 'offset' of a file.
 */
function placeIn(file, offset) {
    return placeOf(file.path, file.bytes, offset);
}

// ### Order ###################################################################

/**
 * The paths of the files in the order they run as modules: each part after
 * the parts it imports, in the order of the imports; the source last.
 * Throws on a cycle between parts.
 */
function runOrder(files, mainPath) {
    const walk = { files, order: [], open: [] };
    visitFile(walk, mainPath);
    return walk.order;
}

/**
 * Puts the file 'path' in walk.order after the parts it imports. walk.open
 * holds the files being visited: one met again is a cycle.
 */
function visitFile(walk, path) {
    // already placed: nothing more
    if (walk.order.includes(path)) {
        return;
    }

    // being visited: the parts import each other in a cycle
    if (walk.open.includes(path)) {
        const cycle = walk.open.slice(walk.open.indexOf(path));
        cycle.push(path);
        throw new Error(`the parts import each other in a cycle: ${cycle.join(" -> ")}`);
    }

    // the parts it imports first, in their order, then the file
    walk.open.push(path);

    for (const request of walk.files.get(path).requests) {
        if (request.part !== null) {
            visitFile(walk, request.part);
        }
    }

    walk.open.pop();
    walk.order.push(path);
}

// ### Changes #################################################################

/**
 * The edits of the imports of 'file': an import from a part goes (its
 * statement in spaces), an import from another module stays, written again
 * from the folder of the source when relative, kept once when another file
 * made the same.
 */
function planImports(glue, file) {
    const blanked = new Set();   // statements already in spaces

    for (const entry of file.outline.imports) {
        const request = requestOf(file, entry.module);

        // from another module: kept, or left out when made already
        if (request.part === null) {
            planOutsideImport(glue, file, entry, request);
            continue;
        }

        // from a part: a plain name it declares, then the statement goes
        checkPartImport(glue, file, entry, request);
        const statement = statementAt(file.outline, entry.position);
        blankStatement(file, statement, blanked);
    }

    // the specifiers of the other modules, written from the source's folder
    for (const request of file.requests) {
        if (request.part === null) {
            rewriteSpecifier(glue, file, request);
        }
    }
}

/**
 * Checks an import of 'file' from a part: a plain name ('import { a }'), that
 * the part declares.
 */
function checkPartImport(glue, file, entry, request) {
    const place = placeIn(file, entry.position);
    const part = glue.files.get(request.part);

    // the namespace, the default export or a renamed name: refused
    if (entry.imported === "*") {
        throw new Error(`${place}: 'import * as' of the part ${part.path}: import its names`);
    }

    if (entry.imported === "default") {
        throw new Error(`${place}: a default import of the part ${part.path}: parts have no default export`);
    }

    if (entry.imported !== entry.local) {
        throw new Error(`${place}: '${entry.imported} as ${entry.local}' renames a name of the part ${part.path}: parts share one scope`);
    }

    // a name the part declares
    if (!declaredNames(part.outline).has(entry.imported)) {
        throw new Error(`${place}: the part ${part.path} declares no '${entry.imported}'`);
    }
}

/**
 * An import of 'file' from another module: the first of its kind is kept;
 * the same import made again (same module, same name, same local name) is
 * left out: its name of the clause, with its comma, or its whole statement
 * when the import has no clause range (a default import).
 */
function planOutsideImport(glue, file, entry, request) {
    // the first one: kept, and its local name declared
    const key = `${request.name}|${entry.imported}|${entry.local}`;
    if (!glue.outsideImports.has(key)) {
        glue.outsideImports.set(key, placeIn(file, entry.position));
        return;
    }

    // made again, in a clause: that name goes
    const hasRange = entry.end > entry.start;
    if (hasRange) {
        file.edits.push({ start: entry.start, end: entry.end, text: null });
        return;
    }

    // made again without a clause: the statement goes when it has nothing else
    const statement = statementAt(file.outline, entry.position);
    let others = 0;

    for (const other of file.outline.imports) {
        const inStatement = other.position >= statement.start && other.position < statement.end;
        if (other !== entry && inStatement) {
            others++;
        }
    }

    if (others > 0) {
        throw new Error(`${placeIn(file, entry.position)}: '${entry.local}' is imported by another file already: write this import once`);
    }

    file.edits.push({ start: statement.start, end: statement.end, text: null });
}

/**
 * A relative specifier of another module, written again from the folder of
 * the source of the module (the glued text is compiled there): the same
 * file, the same module name.
 */
function rewriteSpecifier(glue, file, request) {
    // a module name, or a file of the folder of the source: nothing to change
    const isRelative = request.specifier.startsWith(".");
    const mainPath = glue.mainPath;
    const sameFolder = dirname(file.path) === dirname(mainPath);
    if (!isRelative || sameFolder) {
        return;
    }

    // the file it names, then the way from the folder of the source
    const target = normalize(join(dirname(file.path), request.specifier));
    const fromSource = relative(dirname(mainPath), target);
    const specifier = fromSource.startsWith(".") ? fromSource : `./${fromSource}`;

    // the text between the quotes
    file.edits.push({ start: request.position + 1, end: request.end - 1, text: specifier });
}

/**
 * The edits of the exports of 'file'. In a part: the word 'export' of a
 * declaration goes, a clause goes; in the source: 'from "<part>"' goes from
 * a re-export of a part.
 */
function planExports(glue, file, isSource) {
    const blanked = new Set();   // statements already changed

    for (const entry of file.outline.exports) {
        // the source: only its re-exports of a part change
        if (isSource) {
            planSourceExport(glue, file, entry, blanked);
            continue;
        }

        // a part: its default export, its re-exports, a renaming refused
        checkPartExport(file, entry);

        // a declaration: its word 'export' goes; a clause: the statement goes
        const isClause = entry.end > entry.start;
        if (isClause) {
            blankStatement(file, statementAt(file.outline, entry.start), blanked);
        } else {
            blankExportKeyword(file, entry);
        }
    }
}

/**
 * Checks an export of a part: no default, no re-export, no renaming.
 */
function checkPartExport(file, entry) {
    // where it is written: its clause name, else the top of the file
    const offset = entry.end > entry.start ? entry.start : 0;
    const place = placeIn(file, offset);

    if (entry.module !== null) {
        throw new Error(`${place}: a part cannot re-export ('export ... from "${entry.module}"'): the source of the module does`);
    }

    if (entry.exported === "default") {
        throw new Error(`${place}: a part cannot have a default export`);
    }

    if (entry.exported !== entry.local) {
        throw new Error(`${place}: 'export { ${entry.local} as ${entry.exported} }': a part cannot rename what it exports`);
    }
}

/**
 * An export of the source: a re-export of a part loses its 'from "<part>"'
 * (the names are in the same scope then); 'export * from' a part is refused;
 * the others stay.
 */
function planSourceExport(glue, file, entry, blanked) {
    // not a re-export, or of another module: unchanged
    const request = entry.module !== null ? requestOf(file, entry.module) : undefined;
    const isPartReexport = request !== undefined && request.part !== null;
    if (!isPartReexport) {
        return;
    }

    // every name of a part: refused, its names must be written
    if (entry.local === "*") {
        throw new Error(`${placeIn(file, request.position)}: 'export * from' the part ${request.part}: write the names it exports`);
    }

    // a name the part declares
    const part = glue.files.get(request.part);
    if (!declaredNames(part.outline).has(entry.local)) {
        throw new Error(`${placeIn(file, entry.start)}: the part ${part.path} declares no '${entry.local}'`);
    }

    // its statement changed once: from after its '}' to after the string
    // (the request of this statement: the file may name the part twice)
    const statement = statementAt(file.outline, entry.start);
    if (blanked.has(statement)) {
        return;
    }

    blanked.add(statement);
    const own = requestIn(file, entry.module, statement);
    const braceEnd = file.bytes.lastIndexOf(0x7d, own.position) + 1;   // '}'
    file.edits.push({ start: braceEnd, end: own.end, text: null });
}

/**
 * Puts the word 'export' of the declaration that declares entry.local in
 * spaces.
 */
function blankExportKeyword(file, entry) {
    // the statement that declares it
    let statement = undefined;

    for (const candidate of file.outline.statements) {
        if (candidate.declared.includes(entry.local)) {
            statement = candidate;
            break;
        }
    }

    // it must start with the keyword (an export clause has a range)
    const start = statement.start;
    const keyword = decoder.decode(file.bytes.subarray(start, start + EXPORT_KEYWORD.length));
    if (keyword !== EXPORT_KEYWORD) {
        throw new Error(`${placeIn(file, start)}: '${entry.local}' is exported in a way the glue does not know`);
    }

    file.edits.push({ start, end: start + EXPORT_KEYWORD.length, text: null });
}

/**
 * Puts a statement in spaces, once ('blanked' holds those done).
 */
function blankStatement(file, statement, blanked) {
    // done already (an import of several names)
    if (blanked.has(statement)) {
        return;
    }

    blanked.add(statement);
    file.edits.push({ start: statement.start, end: statement.end, text: null });
}

// ### Names ###################################################################

/**
 * Records the names 'file' declares at its top level (its declarations and
 * its imports from other modules) in glue.names; a name another file
 * declares already is refused: the files share one scope once glued.
 */
function declareNames(glue, file) {
    // its declarations; its default export is anonymous
    for (const statement of file.outline.statements) {
        for (const name of statement.declared) {
            if (name !== DEFAULT_LOCAL) {
                declareName(glue, name, placeIn(file, statement.start));
            }
        }
    }

    // its imports from other modules, kept or left out as the same import
    for (const entry of file.outline.imports) {
        // a name of a part: the part declares it
        const request = requestOf(file, entry.module);
        if (request.part !== null) {
            continue;
        }

        // the same import as another file: the name is that import's
        const key = `${request.name}|${entry.imported}|${entry.local}`;
        const firstPlace = glue.outsideImports.get(key);
        const place = placeIn(file, entry.position);
        if (firstPlace !== place) {
            continue;
        }

        declareName(glue, entry.local, place);
    }
}

/**
 * Records one name declared at 'place'; refused when it is declared already.
 */
function declareName(glue, name, place) {
    const earlier = glue.names.get(name);
    if (earlier !== undefined) {
        throw new Error(`${place}: '${name}' is declared at ${earlier} too: glued, the files share one scope`);
    }

    glue.names.set(name, place);
}

/**
 * The names an outline declares at its top level.
 */
function declaredNames(outline) {
    const names = new Set();

    for (const statement of outline.statements) {
        for (const name of statement.declared) {
            names.add(name);
        }
    }

    return names;
}

/**
 * The top-level statement of an outline that holds the byte 'offset'.
 */
function statementAt(outline, offset) {
    for (const statement of outline.statements) {
        const holds = statement.start <= offset && offset < statement.end;
        if (holds) {
            return statement;
        }
    }

    // every import and export is inside a statement
    throw new Error(`no statement at byte ${offset}`);
}

// ### Text ####################################################################

/**
 * The first lines of a glued text.
 */
function headerText(name, mainPath) {
    return `// The module ${name}, glued by 'qjsx mklib' from ${mainPath} and its parts\n`
        + "// (qjsx.json): each file keeps its lines below its title line.\n";
}

/**
 * The title line of a file in a glued text: "// ### path ####...".
 */
function titleLine(path) {
    const title = `// ### ${path} `;
    const fill = "#".repeat(Math.max(TITLE_WIDTH - title.length, 4));
    return `${title}${fill}\n`;
}

/**
 * The bytes of a file with its edits: each range replaced by 'text', or by
 * spaces when 'text' is null (line ends kept, so the lines stay).
 */
function applyEdits(bytes, edits) {
    // from the last edit to the first: the offsets before stay valid
    const sorted = edits.slice().sort(function (a, b) {
        return b.start - a.start;
    });

    let result = bytes.slice();

    for (const edit of sorted) {
        // spaces over the range, but its line ends
        if (edit.text === null) {
            for (let i = edit.start; i < edit.end; i++) {
                const isLineEnd = result[i] === LINE_FEED || result[i] === CARRIAGE_RETURN;
                if (!isLineEnd) {
                    result[i] = SPACE;
                }
            }

            continue;
        }

        // a new text in its place
        const before = result.subarray(0, edit.start);
        const after = result.subarray(edit.end);
        result = concatBytes([before, encodeText(edit.text), after]);
    }

    return result;
}
