/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// What 'qjsx build' does with the outlines of the modules of a package
// (compileModule().outline, engine change W):
//   - checkImports(): every name a module imports from another module of the
//     package must be exported by it (else the device would refuse the
//     program when it starts);
//   - pruneModules(): the top-level declarations that nothing uses are left
//     out. On a device every function costs RAM when its module is loaded,
//     even when it never runs (about 275 bytes on a 32-bit board).
//
// What is used, from the code of the program:
//   1. every statement of a module that does something (not a removable
//      declaration, see the outline) is kept, with the names it uses;
//   2. a name used is the declaration that declares it (kept in turn, with
//      the names it uses), or an import: then the export of the other module
//      (followed through re-exports); 'import * as ns' uses every export of
//      the module, however ns is used;
//   3. what remains of the removable declarations is unused.
// An import names an export the other module must still have when the
// program starts, used or not: a name of an import clause 'import { a, b }'
// the module does not use is left out with the declarations; a default
// import ('import x from'), which cannot be left out without breaking the
// syntax, keeps the export it names even when x is unused ('import * as ns'
// needs no export: nothing is kept for it). The same for a name of an
// import clause whose outline has no range (a library made before them).
// A module with a direct eval(), or without outline, keeps everything. A
// top-level declaration is only reachable by its name, written in the code
// (modules do not put their names on globalThis): an object holding a
// function names it, so x["name"]() never reaches a declaration left out.
//
// Leaving out: the text of the declaration (and of a name of an export
// clause nothing imports, of a name of an import clause the module does not
// use: with the comma after it, so the clause stays valid, 'import {} from'
// at worst, which still runs the module) is replaced by spaces, line ends
// kept, and the module is compiled again: the positions of everything else
// are unchanged, the debugger reads the original source.
import { normalizeImport } from "qjsx:compile";
import { isNativeModule } from "qjsx:library";
import { placeOf, encodeText } from "qjsx:util";

// ### Constants ###############################################################

const decoder = new TextDecoder();   // UTF-8 bytes -> text

// The bytes blankRanges() writes and keeps.
const SPACE = 0x20;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

// ### Exports #################################################################

/**
 * True if the import or export entry 'entry' of an outline is a name of an
 * import or export clause with its range, which can be left out.
 */
function isClauseEntry(entry) {
    return entry.end > entry.start;
}

/**
 * The exports of a module by exported name, and its 'export * from'
 * modules (normalized names).
 */
function exportTable(name, outline) {
    // its exports by name, and its 'export * from' modules
    const byName = new Map();
    const starModules = [];

    // an entry without exported name is an 'export * from'
    for (const entry of outline.exports) {
        if (entry.exported === null) {
            starModules.push(normalizeImport(name, entry.module));
        } else {
            byName.set(entry.exported, entry);
        }
    }

    return { byName, starModules };
}

/**
 * True if the module 'name' of 'modules' exports 'exported', itself or
 * through an 'export * from' ('seen' stops the cycles).
 */
function exportsName(modules, name, exported, seen = new Set()) {
    // not a module of the package, or already seen
    const module = modules.get(name);
    if (module === undefined || seen.has(name)) {
        return false;
    }

    // seen now: a cycle of 'export * from' stops here
    seen.add(name);

    // its own exports
    const table = exportTable(name, module.outline);
    if (table.byName.has(exported)) {
        return true;
    }

    // 'export * from' never re-exports 'default'
    if (exported === "default") {
        return false;
    }

    // else the modules it re-exports
    for (const star of table.starModules) {
        // found through one of them
        if (exportsName(modules, star, exported, seen)) {
            return true;
        }
    }

    // nowhere
    return false;
}

// ### Import check ############################################################

/**
 * Checks that every name imported by a module of 'modules' (Map(name ->
 * { script, source, outline })) from another one is exported by it. Native
 * modules are not checked (the device checks them). Throws the first error,
 * with its position: "src/main.js:3:10: 'sleep' is not exported by
 * stdlib/tasks".
 */
export function checkImports(modules) {
    for (const [name, module] of modules) {
        // a module without outline is not checked
        const hasNoOutline = module.outline === undefined || module.outline === null;
        if (hasNoOutline) {
            continue;
        }

        // the positions of the outline are byte offsets
        const sourceBytes = encodeText(module.source);

        // the names it wants from other modules: those it imports (not
        // 'import * as', which needs no name)
        const wantedNames = [];

        for (const entry of module.outline.imports) {
            if (entry.imported !== "*") {
                wantedNames.push({ module: entry.module, name: entry.imported, position: entry.position });
            }
        }

        // and those it re-exports one by one ('export { a } from')
        for (const entry of module.outline.exports) {
            const isSingleReexport = entry.exported !== null && entry.module !== null && entry.local !== "*";
            if (isSingleReexport) {
                wantedNames.push({ module: entry.module, name: entry.local, position: entry.start });
            }
        }

        for (const wanted of wantedNames) {
            // only the modules of the package
            const target = normalizeImport(name, wanted.module);
            const isOutside = isNativeModule(target) || !modules.has(target);
            if (isOutside) {
                continue;
            }

            // the name must be exported there
            if (!exportsName(modules, target, wanted.name)) {
                const place = placeOf(module.script.path, sourceBytes, wanted.position);
                throw new Error(`${place}: '${wanted.name}' is not exported by ${target}`);
            }
        }
    }
}

// ### Use of the names ########################################################

/**
 * The state of one module during the walk.
 */
class ModuleUse {
    /**
     * The use of the module 'name' ({ imports, outline }): nothing used yet.
     */
    constructor(name, module) {
        this.name = name;                                  // module name
        this.imports = module.imports;                     // [{ specifier, name }]
        this.outline = module.outline ?? null;             // null: a library made before the outlines
        this.hasOutline = this.outline !== null;
        this.keepsAll = !this.hasOutline || this.outline.hasEval;   // nothing of it is left out
        this.table = this.hasOutline ? exportTable(name, this.outline) : null;   // its exports (exportTable)

        // which statement declares each top-level name, which import each
        // local name comes from
        this.declaredBy = new Map();   // top-level name -> index of its statement
        this.importOf = new Map();     // local name -> import entry of the outline

        if (this.hasOutline) {
            const statements = this.outline.statements;

            for (let index = 0; index < statements.length; index++) {
                for (const declared of statements[index].declared) {
                    this.declaredBy.set(declared, index);
                }
            }

            for (const entry of this.outline.imports) {
                this.importOf.set(entry.local, entry);
            }
        }

        // what the walk found used
        this.keptStatements = new Set();   // indexes of the statements kept
        this.usedNames = new Set();        // its local names used
        this.usedExports = new Set();      // its exported names used by other modules
        this.allExportsUsed = false;       // true: every export is used ('import * as')
    }
}

/**
 * The walk over the modules of a package (see the top of the file).
 */
class UseWalk {
    /**
     * One ModuleUse per module of 'modules' (Map(name -> module)).
     */
    constructor(modules) {
        this.uses = new Map();   // module name -> ModuleUse

        for (const [name, module] of modules) {
            this.uses.set(name, new ModuleUse(name, module));
        }
    }

    /**
     * 1. every statement that does something is kept. A module that keeps
     * everything (a direct eval) keeps all its statements and exports all its
     * names; one without outline uses every export of what it imports.
     */
    start() {
        for (const use of this.uses.values()) {
            // no outline: every export of what it imports is used, and
            // nothing else is known of it
            if (!use.hasOutline) {
                for (const imported of use.imports) {
                    this.useAllExports(imported.name);
                }

                continue;
            }

            // the statements that do something, all of them when it keeps all
            const statements = use.outline.statements;

            for (let index = 0; index < statements.length; index++) {
                if (!statements[index].removable || use.keepsAll) {
                    this.keepStatement(use, index);
                }
            }

            // keeping all: every export and every import used, nothing more
            // to look at
            if (use.keepsAll) {
                this.useAllExports(use.name);

                for (const imported of use.outline.imports) {
                    this.useName(use, imported.local);
                }

                continue;
            }

            // an import that stays even unused: its export must stay too
            // ('import * as' needs none)
            for (const imported of use.outline.imports) {
                const staysUnused = !isClauseEntry(imported) && imported.imported !== "*";
                if (staysUnused) {
                    this.useImport(use, imported);
                }
            }
        }
    }

    /**
     * A statement is kept: the names it uses are used.
     */
    keepStatement(use, index) {
        // kept already: its names are used already
        if (use.keptStatements.has(index)) {
            return;
        }

        use.keptStatements.add(index);

        // the names it uses

        for (const name of use.outline.statements[index].references) {
            this.useName(use, name);
        }
    }

    /**
     * 2. A name of a module is used: its declaration, or the export it
     * imports.
     */
    useName(use, name) {
        // used already: followed already
        if (use.usedNames.has(name)) {
            return;
        }

        use.usedNames.add(name);

        // declared in the module: its declaration is kept
        const declaration = use.declaredBy.get(name);
        if (declaration !== undefined) {
            this.keepStatement(use, declaration);
        }

        // imported: the export it names
        const imported = use.importOf.get(name);
        if (imported !== undefined) {
            this.useImport(use, imported);
        }
    }

    /**
     * The import entry 'imported' of a module is used: the export it names
     * (all of them for 'import * as').
     */
    useImport(use, imported) {
        // the module it comes from: all its exports, or one
        const target = normalizeImport(use.name, imported.module);
        if (imported.imported === "*") {
            this.useAllExports(target);
        } else {
            this.useExport(target, imported.imported);
        }
    }

    /**
     * An export of the module 'name' is used: the name it exports, or the
     * export it re-exports.
     */
    useExport(name, exported) {
        // a native module, one without outline (it keeps all), or done already
        const use = this.uses.get(name);
        const nothingToDo = use === undefined || !use.hasOutline || use.usedExports.has(exported);
        if (nothingToDo) {
            return;
        }

        use.usedExports.add(exported);

        // its own export entry, if it has one
        const entry = use.table.byName.get(exported);
        if (entry === undefined) {
            // not its own: one of its 'export * from' modules has it
            for (const star of use.table.starModules) {
                this.useExport(star, exported);
            }

            return;
        }

        // its own: the entry is used
        this.useEntry(use, entry);
    }

    /**
     * An export entry of a module is used.
     */
    useEntry(use, entry) {
        // a local name exported
        if (entry.module === null) {
            this.useName(use, entry.local);
            return;
        }

        // a re-export: the export of the other module, or all of them
        const target = normalizeImport(use.name, entry.module);
        if (entry.local === "*") {
            this.useAllExports(target);
        } else {
            this.useExport(target, entry.local);
        }
    }

    /**
     * Every export of the module 'name' is used ('import * as').
     */
    useAllExports(name) {
        // a native module, one without outline (it keeps all), or done already
        const use = this.uses.get(name);
        const nothingToDo = use === undefined || !use.hasOutline || use.allExportsUsed;
        if (nothingToDo) {
            return;
        }

        use.allExportsUsed = true;

        // its own exports
        for (const entry of use.table.byName.values()) {
            use.usedExports.add(entry.exported);
            this.useEntry(use, entry);
        }

        // and those of the modules it re-exports
        for (const star of use.table.starModules) {
            this.useAllExports(star);
        }
    }
}

// ### Leaving out #############################################################

/**
 * The ranges [start, end) of a module to replace by spaces: its removable
 * statements not kept, the names of its export clauses nothing imports and
 * the names of its import clauses it does not use. Each range comes with
 * what it removes, for the report.
 */
function unusedRanges(use) {
    const ranges = [];

    // the removable statements not kept
    const statements = use.outline.statements;

    for (let index = 0; index < statements.length; index++) {
        const statement = statements[index];
        const isUnused = statement.removable && !use.keptStatements.has(index);
        if (isUnused) {
            ranges.push({ start: statement.start, end: statement.end, names: statement.declared });
        }
    }

    // the names of export clauses nothing imports
    for (const entry of use.outline.exports) {
        if (isClauseEntry(entry) && !use.usedExports.has(entry.exported)) {
            ranges.push({ start: entry.start, end: entry.end, names: [] });
        }
    }

    // the names of import clauses the module does not use: else it would
    // still ask the other module for an export that may be left out
    for (const entry of use.outline.imports) {
        if (isClauseEntry(entry) && !use.usedNames.has(entry.local)) {
            ranges.push({ start: entry.start, end: entry.end, names: [] });
        }
    }

    return ranges;
}

/**
 * The source with the ranges replaced by spaces; line ends stay, so the
 * lines, and the byte offsets, of everything else are unchanged.
 */
function blankRanges(source, ranges) {
    // the ranges are byte offsets
    const bytes = encodeText(source);

    // spaces over the bytes of each range, but its line ends
    for (const range of ranges) {
        for (let i = range.start; i < range.end; i++) {
            const isLineEnd = bytes[i] === LINE_FEED || bytes[i] === CARRIAGE_RETURN;
            if (!isLineEnd) {
                bytes[i] = SPACE;
            }
        }
    }

    return decoder.decode(bytes);
}

/**
 * Leaves out of the modules of a package (Map(name -> { script, source,
 * outline })) the top-level declarations nothing uses. Returns one record per
 * module that changes: { name, source (with the declarations replaced by
 * spaces, to compile again), removed (the names left out, "default" for an
 * 'export default') }.
 */
export function pruneModules(modules) {
    // find what is used, from the statements that do something
    const walk = new UseWalk(modules);
    walk.start();

    // then each module that has something unused
    const changes = [];

    for (const [name, module] of modules) {
        // a module that keeps all does not change
        const use = walk.uses.get(name);
        if (use.keepsAll) {
            continue;
        }

        // nor one without unused range
        const ranges = unusedRanges(use);
        if (ranges.length === 0) {
            continue;
        }

        // the names left out ("*default*" is the local name of 'export default')
        const removed = [];

        for (const range of ranges) {
            for (const removedName of range.names) {
                if (removedName === "*default*") {
                    removed.push("default");
                } else {
                    removed.push(removedName);
                }
            }
        }

        changes.push({ name, source: blankRanges(module.source, ranges), removed });
    }

    return changes;
}
