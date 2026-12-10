/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// qjsx build: compiles the project into a .qjspkg package.
//
// Package content (zip, entries stored):
//   manifest.json          format, name, buildId, created, compiler, bytecode
//                          (version), main, env, libraries[], natives[], scripts[],
//                          bytes[] ({ path, size, hash } of each file imported as bytes)
//   bytecode/<name>.qbc    bytecode without debug info (what runs on the ESP):
//                          no source text, positions nor variable names; the
//                          module name and the function numbers stay; aligned
//                          on 4 bytes (its tables of variables are read in place)
//   debug/<name>.json      debug sidecar of the script
//   names.bin              the names the bytecode is linked to (see linkModules)
//   src/<path>             exact copy of the compiled source
//   bytes/<path>           a file imported with { type: "bytes" }, as it is,
//                          aligned on 8 bytes (qjsx:bytes); <path> is its
//                          module name: its path in the project, or
//                          "<library>/..." for a file of a library, taken from
//                          the .qjslib when a module of the package imports it
//
// The modules of the package:
//   - the modules of the program: every file of 'sources', named by its path
//     in the project ("src/main.js");
//   - the library modules they import ("stdlib/path"), and those these
//     import in turn, taken from the .qjslib libraries (the standard one and
//     those of 'libraries', see qjsx:library). A device has no compiler and
//     no JS in its firmware: it finds them in the package like any other
//     module.
// Then every imported name is checked, and the top-level declarations that
// nothing uses are left out of every module (qjsx:prune).
// Every import is followed when the package is built, which is why 'import()'
// is refused (qjsx:compile). A name that is neither a module of the program
// nor of a library is a native module: it is listed in manifest.natives and
// must exist in the firmware.
//
// manifest.bytecode is the version of the bytecode of the package: a device
// refuses a package that holds another version than the one its engine
// reads. A library made by another compiler is not refused: it holds its
// sources, so its modules are compiled again (a note says so).
//
// Identifiers (those of a script are in qjsx:compile):
//   package buildId = first 32 hex digits of sha256 over the scripts' ids,
//   the main module and the hashes of the files imported as bytes
import * as fs from "sys/fs";
import { join, resolve } from "stdlib/path";
import { sha256 } from "sys/crypto";
import { writeZip } from "qjsx:zip";
import { matchFiles } from "qjsx:glob";
import { loadProject, PROJECT_FILE } from "qjsx:project";
import { hex, encodeText } from "qjsx:util";
import { compileModule, compilerId, BYTECODE_VERSION } from "qjsx:compile";
import { link, engineNames } from "sys/compiler";
import { checkImports, pruneModules } from "qjsx:prune";
import { readBytesFile, bytesModule, bytesEntry } from "qjsx:bytes";
import { NAMES_ENTRY, NAMES_ALIGNMENT, BYTECODE_ALIGNMENT, shortBuildId, projectPackages } from "qjsx:packages";
import {
    readLibrary, libraryModule, libraryBytesFile, libraryOf, isNativeModule, bareNameError, madeByThisCompiler, moduleOfPart,
    standardLibraryFile, STANDARD_LIBRARY, NATIVE_PREFIXES,
} from "qjsx:library";

// ### Constants ###############################################################

export const PACKAGE_FORMAT = 1;   // format of the manifest of a package

// #############################################################################

/**
 * Links the modules of the package (sys/compiler link()): every name they
 * use gets one number for the whole package, their bytecode is written with
 * these numbers ('bytecode' of each module is replaced) and the names go in
 * one entry. A device then runs the bytecode where the package lies and
 * keeps none of these names in its RAM. Returns the entry of the names.
 */
function linkModules(modules) {
    // one numbering of the names for all the modules
    const bytecodes = [];

    for (const module of modules) {
        bytecodes.push(module.bytecode);
    }

    const linked = link(bytecodes);

    // each module gets its bytecode written with these numbers
    for (let index = 0; index < modules.length; index++) {
        modules[index].bytecode = linked.modules[index];
    }

    return { name: NAMES_ENTRY, data: linked.names, align: NAMES_ALIGNMENT };
}

/**
 * A module as it goes into the package, from its record of the manifest, its
 * source text and what compiling it gave (compileModule(), or a library's
 * libraryModule(): the same fields).
 */
function packageModule(script, source, compiled) {
    return {
        script,
        source,
        bytecode: compiled.bytecode,
        sidecar: compiled.sidecar,
        imports: compiled.imports,
        warnings: compiled.warnings,
        outline: compiled.outline,
    };
}

/**
 * A module of the program, compiled from its file: what goes into the
 * package ('script' is its record in the manifest).
 */
function programModule(directory, path) {
    // compile its file
    const source = fs.readFileSync(join(directory, path), "utf8");
    const compiled = compileModule(path, source);

    // its record of the manifest, named by its path
    const script = {
        path,
        module: true,
        buildId: compiled.buildId,
        sourceHash: compiled.sourceHash,
        bytecode: `bytecode/${path}.qbc`,
        debug: `debug/${path}.json`,
        source: `src/${path}`,
    };

    return packageModule(script, source, compiled);
}

/**
 * A module of a library, as it goes into the package: same shape as
 * programModule(); its record says which library it comes from.
 */
function packagedLibraryModule(library, name) {
    // the module, compiled again when the library cannot give it as it is
    const module = libraryModule(library, name);

    // its record of the manifest, with the library it comes from
    const script = {
        path: name,
        module: true,
        library: library.name,
        buildId: module.buildId,
        sourceHash: module.sourceHash,
        bytecode: `bytecode/${name}.qbc`,
        debug: `debug/${name}.json`,
        source: `src/${name}.js`,
    };

    return packageModule(script, module.source, module);
}

/**
 * The modules of the package as qjsx:prune reads them: the compiled ones,
 * then the files imported as bytes, modules that export 'default' only.
 */
function modulesWithBytes(packaged, bytesFiles) {
    // a copy: the files of bytes are not modules of the package
    const modules = new Map(packaged);

    for (const name of bytesFiles.keys()) {
        modules.set(name, bytesModule(name));
    }

    return modules;
}

/**
 * Leaves out of the modules of the package the top-level declarations
 * nothing uses (qjsx:prune): each module that changes is compiled again from
 * its source with them replaced by spaces; the package keeps its original
 * source (the positions are the same), which the debugger shows. Returns the
 * notes that say what was left out. A module of bytes never changes.
 */
function leaveOutUnused(packaged, bytesFiles) {
    // one note per module that changes
    const notes = [];

    for (const change of pruneModules(modulesWithBytes(packaged, bytesFiles))) {
        // compile the module again from its pruned source
        const module = packaged.get(change.name);
        const compiled = compileModule(change.name, change.source);
        module.bytecode = compiled.bytecode;
        module.script.buildId = compiled.buildId;

        // its sidecar keeps the hash of the original source, which the
        // package holds and the debugger shows
        module.sidecar = { ...compiled.sidecar, sourceHash: module.script.sourceHash };

        // say what was left out
        if (change.removed.length > 0) {
            notes.push(`${change.name}: left out, not used: ${change.removed.join(", ")}`);
        }
    }

    return notes;
}

/**
 * The libraries the program may import, Map(name -> library): the standard
 * one, when its file is there, then those of 'libraries' in qjsx.json.
 */
function loadLibraries(project) {
    // the files: the standard library first, when there
    const files = [];
    const standard = standardLibraryFile();
    if (fs.existsSync(standard)) {
        files.push(standard);
    }

    // then those of the project, from its folder
    for (const path of project.libraries) {
        files.push(resolve(project.directory, path));
    }

    // each one by its name
    const libraries = new Map();

    for (const file of files) {
        // read it: its name must not be a native prefix
        const library = readLibrary(file);
        if (NATIVE_PREFIXES.includes(library.name)) {
            throw new Error(`${file}: a library cannot be named '${library.name}', the prefix of the native modules`);
        }

        // nor the name of another library
        const sameName = libraries.get(library.name);
        if (sameName !== undefined) {
            throw new Error(`two libraries are named '${library.name}': ${sameName.file} and ${file}`);
        }

        libraries.set(library.name, library);
    }

    return libraries;
}

/**
 * What 'importer' imports, when it is not already in the package: a native
 * module (sys/..., device/...), added to 'natives' (nothing is returned), or a
 * module of a library, returned to be added. Anything else is an error.
 */
function importedModule(importer, imported, libraries, natives) {
    // the start of every message
    const where = `${importer.script.path} imports '${imported.specifier}'`;

    // a native module: the firmware (or the tool on the PC) has it, the
    // device says which ones at deploy time; nothing to add to the package
    if (isNativeModule(imported.name)) {
        natives.add(imported.name);
        return undefined;
    }

    const libraryName = libraryOf(imported.name);
    const library = libraries.get(libraryName);

    // a module of a known library
    if (library !== undefined) {
        // a part of a glued module: the module is what a program imports
        const owner = moduleOfPart(library, imported.name);
        if (owner !== undefined) {
            throw new Error(`${where}: a part of the module '${owner}', which no program imports: import '${owner}'`);
        }

        if (!library.modules.has(imported.name)) {
            throw new Error(`${where}: the library '${library.name}' (${library.file}) has no such module`);
        }

        return packagedLibraryModule(library, imported.name);
    }

    // a relative import can only be a module of the program: not found
    if (imported.specifier.startsWith(".")) {
        throw new Error(`${where}: no module '${imported.name}' among the sources`);
    }

    // "<library>/<module>" of a library that is not there: the standard
    // library not found, or a library not declared
    if (libraryName === STANDARD_LIBRARY) {
        throw new Error(`${where}: the standard library was not found (${standardLibraryFile()})`);
    }

    if (libraryName !== undefined) {
        throw new Error(`${where}: not a module of the program, and no library '${libraryName}' is declared ('libraries' in ${PROJECT_FILE})`);
    }

    // a name without '/': no such module
    throw bareNameError(where, imported.name);
}

/**
 * An import of bytes of 'importer' (qjsx:bytes): adds its file to
 * 'bytesFiles' (Map(module name -> file)), read once. The engine keeps one
 * module per name: a module of the package cannot also be imported as bytes.
 * A module of the program reads the file in the project 'directory' (named
 * by its path); a library module takes it from its .qjslib ('libraries').
 */
function addBytesFile(directory, importer, imported, packaged, libraries, bytesFiles) {
    // not a module
    if (packaged.has(imported.name)) {
        throw new Error(`${imported.place}: '${imported.name}' is a module of the package, it cannot be imported as bytes`);
    }

    // already read: once is enough
    if (bytesFiles.has(imported.name)) {
        return;
    }

    // the file, from the library of the importer or from the project
    const libraryName = importer.script.library;
    let file;

    if (libraryName !== undefined) {
        file = libraryBytesFile(libraries.get(libraryName), imported);
    } else {
        file = readBytesFile(directory, imported.name, imported);
    }

    bytesFiles.set(imported.name, file);
}

/**
 * Removes the oldest packages of the project, keeping 'keep' of them.
 */
function removeOldPackages(output, name, keep, current) {
    // the packages of the project, newest first
    const packages = projectPackages(output, name);

    // remove those after the first 'keep' (at least one kept), never the current one
    for (const old of packages.slice(Math.max(keep, 1))) {
        if (old !== current) {
            fs.unlinkSync(old);
        }
    }
}

/**
 * Builds the package of the project in 'directory'. Returns { file, buildId,
 * scriptCount, size, warnings, notes }:
 *   - 'warnings' has one { file, kind, line, column } per use of eval() or of
 *     the Function constructor in a compiled module (qjsx:compile,
 *     warningText);
 *   - 'notes' are sentences about what the build did besides compiling (a
 *     library compiled again because another compiler made it).
 */
export function build(directory) {
    // a program project (not a library)
    const project = loadProject(directory);
    if (project.modules !== undefined) {
        throw new Error(`${join(directory, PROJECT_FILE)} describes a library ('modules'): use 'qjsx mklib'`);
    }

    // its sources, the main module among them
    const sources = matchFiles(directory, project.sources, project.exclude);
    if (!sources.includes(project.main)) {
        throw new Error(`the main module '${project.main}' is not among the sources (${project.sources.join(", ")})`);
    }

    // the libraries it may import
    const libraries = loadLibraries(project);

    // the modules of the program; none may bear the name of a library module
    const packaged = new Map();   // module name -> module, in package order

    for (const path of sources) {
        // a source named like a module of a library: refused
        const library = libraries.get(libraryOf(path));
        const isLibraryModuleName = library !== undefined && library.modules.has(path);
        if (isLibraryModuleName) {
            throw new Error(`the source '${path}' has the name of a module of the library '${library.name}' (${library.file})`);
        }

        // compiled
        packaged.set(path, programModule(directory, path));
    }

    // follow the imports: add the library modules the program imports, then
    // those they import, until nothing is missing; a file imported as bytes
    // is read once and not followed
    const natives = new Set();
    const bytesFiles = new Map();   // module name -> file (qjsx:bytes readBytesFile), in import order
    const toFollow = Array.from(packaged.values());

    while (toFollow.length > 0) {
        const importer = toFollow.shift();

        for (const imported of importer.imports) {
            // an import of bytes: its file
            if (imported.bytes) {
                addBytesFile(directory, importer, imported, packaged, libraries, bytesFiles);
                continue;
            }

            // a module, never a file imported as bytes elsewhere
            if (bytesFiles.has(imported.name)) {
                throw new Error(`${imported.place}: '${imported.name}' is imported as bytes elsewhere: add with { type: "bytes" }`);
            }

            // in the package already, or a native module: nothing to add
            const isKnown = packaged.has(imported.name) || natives.has(imported.name);
            if (isKnown) {
                continue;
            }

            // a module of a library: added, and followed in turn
            const added = importedModule(importer, imported, libraries, natives);
            if (added !== undefined) {
                packaged.set(imported.name, added);
                toFollow.push(added);
            }
        }
    }

    // every imported name must exist (a file imported as bytes exports
    // 'default' only), then what nothing uses is left out
    checkImports(modulesWithBytes(packaged, bytesFiles));
    const notes = leaveOutUnused(packaged, bytesFiles);

    // link the modules: one table of names for the package, first entry
    // after the manifest
    const namesEntry = linkModules(Array.from(packaged.values()));

    // the entries of the archive; two modules must not give the same entry
    const entries = [namesEntry];
    const entryNames = new Set([namesEntry.name]);
    const scripts = [];

    for (const module of packaged.values()) {
        scripts.push(module.script);

        // its bytecode (aligned: the engine reads parts of it where the
        // package lies), sidecar and source
        const moduleEntries = [
            { name: module.script.bytecode, data: module.bytecode, align: BYTECODE_ALIGNMENT },
            { name: module.script.debug, data: encodeText(JSON.stringify(module.sidecar, null, 1)) },
            { name: module.script.source, data: encodeText(module.source) },
        ];

        for (const entry of moduleEntries) {
            // one entry per name in a zip
            if (entryNames.has(entry.name)) {
                throw new Error(`two modules give the package entry '${entry.name}' (one of them is ${module.script.path})`);
            }

            entryNames.add(entry.name);
            entries.push(entry);
        }
    }

    // then the files imported as bytes, as they are (their own prefix: no
    // other entry has their name)
    const bytesRecords = [];

    for (const bytesFile of bytesFiles.values()) {
        bytesRecords.push(bytesFile.record);
        entries.push(bytesEntry(bytesFile));
    }

    // the libraries actually used
    const usedNames = new Set();

    for (const script of scripts) {
        if (script.library !== undefined) {
            usedNames.add(script.library);
        }
    }

    // each with its version in the manifest; one made by another compiler
    // was compiled again from its sources: say so
    const usedLibraries = [];

    for (const name of usedNames) {
        const library = libraries.get(name);
        usedLibraries.push({ name, version: library.version });

        if (!madeByThisCompiler(library)) {
            notes.push(`library '${name}' (${library.file}) was made by another compiler (${library.compiler}, bytecode version ${library.bytecode}): its modules were compiled again from their sources`);
        }
    }

    // what the compiled modules ask of the compiler at run time
    const warnings = [];

    for (const module of packaged.values()) {
        for (const warning of module.warnings) {
            warnings.push({ file: module.script.path, ...warning });
        }
    }

    // the build id covers what changes the program: scripts, main module,
    // files imported as bytes, env, what it may reach on the PC
    // (one line per item; the text is hashed: changing its form changes every
    // build id)
    let identity = "";

    for (const script of scripts) {
        identity += `${script.path}:${script.buildId}\n`;
    }

    identity += `main:${project.main}`;

    for (const record of bytesRecords) {
        identity += `\nbytes:${record.path}:${record.hash}`;
    }

    if (project.env !== undefined) {
        identity += `\nenv:${JSON.stringify(project.env)}`;
    }

    if (project.desktop !== undefined) {
        identity += `\ndesktop:${JSON.stringify(project.desktop)}`;
    }

    const buildId = hex(sha256(identity)).slice(0, 32);

    // the manifest, first entry of the archive
    const manifest = {
        format: PACKAGE_FORMAT,
        name: project.name,
        buildId,
        created: new Date().toISOString(),
        compiler: compilerId(),
        bytecode: BYTECODE_VERSION,
        names: { entry: NAMES_ENTRY, engine: engineNames },   // the bytecode is linked to them
        main: project.main,
        env: project.env,   // process.env on a device; left out of the JSON when undefined
        desktop: project.desktop,   // root folder and permissions on the PC; left out when undefined
        libraries: usedLibraries,
        natives: Array.from(natives).sort(),
        scripts,
        bytes: bytesRecords,   // the files imported as bytes, entries bytes/<path>
    };

    entries.unshift({ name: "manifest.json", data: encodeText(JSON.stringify(manifest, null, 1)) });

    // write the archive, named by the build id, then remove the oldest packages
    const output = join(directory, project.output);
    fs.mkdirSync(output, { recursive: true });
    const file = join(output, `${project.name}-${shortBuildId(buildId)}.qjspkg`);
    const archive = writeZip(entries);
    fs.writeFileSync(file, archive);
    removeOldPackages(output, project.name, project.keep, file);

    return { file, buildId, scriptCount: scripts.length, size: archive.length, warnings, notes };
}
