/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Libraries of JS modules: .qjslib files, made by 'qjsx mklib' and used by
// 'qjsx build'.
//
// A device has no compiler and its firmware embeds no JS: a program brings
// the library modules it imports in its own package. 'qjsx build' copies
// them there, whole, from the libraries.
//
// Names: every module of the library "sensors" is named "sensors/<module>",
// and imported by that name (import { read } from "sensors/bme280"). The
// standard library is "stdlib" (stdlib.qjslib, next to the executable). A
// module of a library imports its neighbours by their full name or
// relatively ("./filter" from "sensors/bme280" is "sensors/filter").
//
// Library content (zip, entries stored), laid out like a package:
//   manifest.json            format, kind "library", name, version, created,
//                            compiler, bytecode (version), natives[], modules[]
//   bytecode/<module>.qbc    bytecode of the module: a cache, only used by a
//                            build whose compiler is the one that made it
//                            (same compiler id and same bytecode version)
//   debug/<module>.json      its debug sidecar (same condition)
//   outline/<module>.json    its outline: what 'qjsx build' reads to leave
//                            out of a package what nothing uses (qjsx:prune;
//                            same condition)
//   src/<module>.js          its source: what a build with another compiler
//                            compiles again, and what the debugger shows
//   bytes/<name>             a file a module imports as bytes, named by its
//                            module name ("stdlib/fonts/inter16.bin"), as it
//                            is, aligned on 8 bytes (qjsx:bytes)
//
// manifest.modules[]: { name ("sensors/bme280"), buildId, sourceHash,
// bytecode, debug, outline, source (entry names), imports ([{ name, bytes }]:
// the modules it imports, 'bytes' true for a file imported as bytes), parts
// (the module names of the parts of a glued module, which no program may
// import; empty for a plain module, absent before) }.
// A module glued from parts ("ui": ["src/ui.js", "src/ui/*.js"] in qjsx.json,
// qjsx:glue) is one module like the others: its source is the glued text.
// A library made before the outlines has no 'outline': its modules are
// compiled again from their sources when a program uses them. One of format
// 1 (before the imports of bytes) lists its imports as plain names.
// manifest.natives[]: the native modules the library imports ("sys/fs",
// "device/gpio"...): see isNativeModule.
// manifest.bytes[]: { name, entry, size, hash } of each file imported as
// bytes (absent in format 1).
import * as fs from "sys/fs";
import { join, dirname } from "stdlib/path";
import { writeZip, readZip } from "qjsx:zip";
import { loadProject, PROJECT_FILE } from "qjsx:project";
import { encodeText, executableFolder } from "qjsx:util";
import { compileModule, compilerId, normalizeImport, BYTECODE_VERSION } from "qjsx:compile";
import { readBytesFile, bytesFile, bytesEntry } from "qjsx:bytes";
import { glueModule } from "qjsx:glue";

// ### Constants ###############################################################

// The format this tool writes (2: the imports of bytes), and those it reads.
export const LIBRARY_FORMAT = 2;
const READABLE_FORMATS = [1, 2];

export const LIBRARY_EXTENSION = ".qjslib";   // extension of a library file
export const STANDARD_LIBRARY = "stdlib";     // name of the standard library

// The prefixes of the native modules (of the firmware, or of the tool on the
// PC): "sys/fs", "sys/net", "device/serial", "device/gpio"... No library may
// take one of these names.
export const NATIVE_PREFIXES = ["sys", "device"];

const decoder = new TextDecoder();   // UTF-8 bytes -> text

// #############################################################################

/**
 * Where the standard library is: next to the executable.
 */
export function standardLibraryFile() {
    return join(executableFolder(), `${STANDARD_LIBRARY}${LIBRARY_EXTENSION}`);
}

/**
 * Library a module name belongs to ("stdlib/path" -> "stdlib"); undefined
 * for a name without '/'.
 */
export function libraryOf(moduleName) {
    // no '/': not a module of a library
    const slash = moduleName.indexOf("/");
    if (slash < 0) {
        return undefined;
    }

    return moduleName.slice(0, slash);
}

/**
 * True if a module name is the one of a native module (sys/..., device/...).
 */
export function isNativeModule(moduleName) {
    return NATIVE_PREFIXES.includes(libraryOf(moduleName));
}

/**
 * The error of an import of a name without '/' that no module has: native
 * modules are named with a prefix now ("fs" became "sys/fs").
 */
export function bareNameError(where, name) {
    return new Error(`${where}: no module '${name}' (native modules are named sys/<name> or device/<name>, e.g. 'sys/fs')`);
}

/**
 * The file that a module of the library project in 'directory' imports as
 * bytes ('imported', of compileModule().imports), as qjsx:bytes
 * readBytesFile() gives it. On the disk it is next to the source of the
 * module ('sourcePath', in the project), by the same relative specifier; its
 * module name must stay in the library 'libraryName'.
 */
function readLibraryBytes(directory, libraryName, sourcePath, imported) {
    // the file, relative to the source of the module
    const path = normalizeImport(sourcePath, imported.specifier);
    const file = readBytesFile(directory, path, imported);

    // its name, in the library: a program finds it among the library's files
    const hasPrefix = imported.name.startsWith(`${libraryName}/`);
    const goesUp = imported.name.split("/").includes("..");
    if (!hasPrefix || goesUp) {
        throw new Error(`${imported.place}: '${imported.specifier}' is the module '${imported.name}', outside the library '${libraryName}'`);
    }

    return file;
}

/**
 * Compiles the modules of a library project (qjsx.json with 'modules') and
 * writes its .qjslib file: 'outputFile', or <output>/<name>.qjslib in the
 * project. The files the modules import as bytes go into it too. Returns
 * { file, name, version, moduleCount, size, warnings }; 'warnings' has one
 * { file, kind, line, column } per use of eval() or of the Function
 * constructor in the sources (qjsx:compile, warningText).
 */
export function makeLibrary(directory, outputFile) {
    // a library project: modules, a version, a name that is not a native prefix
    const project = loadProject(directory);
    const projectFile = join(directory, PROJECT_FILE);
    const lacksModules = project.modules === undefined || Object.keys(project.modules).length === 0;
    if (lacksModules) {
        throw new Error(`${projectFile}: a library needs 'modules' (module name -> source file)`);
    }

    if (project.version === undefined) {
        throw new Error(`${projectFile}: a library needs a 'version'`);
    }

    if (NATIVE_PREFIXES.includes(project.name)) {
        throw new Error(`${projectFile}: a library cannot be named '${project.name}', the prefix of the native modules`);
    }

    // compile each module under its full name
    const modules = [];
    const entries = [];
    const warnings = [];
    const bytesFiles = new Map();   // module name -> file imported as bytes (qjsx:bytes bytesFile)
    const parts = new Map();        // module name of a part of a glued module -> that module's name

    for (const [key, value] of Object.entries(project.modules)) {
        // its source: a file, or the text glued from its parts
        const name = `${project.name}/${key}`;
        const read = readModuleSource(directory, name, value);
        const sourcePath = read.sourcePath;
        const source = read.source;
        const compiled = compileModule(name, source);

        // the parts of a glued module: no other module may import them
        for (const partName of read.partNames) {
            parts.set(partName, name);
        }

        // its warnings, with the file they are in (a glued module: those of
        // its files, compiled alone, each with its file)
        const moduleWarnings = read.warnings ?? compiled.warnings;

        for (const warning of moduleWarnings) {
            warnings.push({ file: sourcePath, ...warning });
        }

        // the files it imports as bytes, each read once
        for (const imported of compiled.imports) {
            const isNewFile = imported.bytes && !bytesFiles.has(imported.name);
            if (isNewFile) {
                bytesFiles.set(imported.name, readLibraryBytes(directory, project.name, sourcePath, imported));
            }
        }

        // its record of the manifest: what it imports, then the record
        const imports = [];

        for (const imported of compiled.imports) {
            imports.push({ name: imported.name, bytes: imported.bytes });
        }

        const module = {
            name,
            buildId: compiled.buildId,
            sourceHash: compiled.sourceHash,
            bytecode: `bytecode/${key}.qbc`,
            debug: `debug/${key}.json`,
            outline: `outline/${key}.json`,
            source: `src/${key}.js`,
            imports,
            parts: read.partNames,
        };

        modules.push(module);

        // its entries: bytecode, sidecar, outline and source
        entries.push({ name: module.bytecode, data: compiled.bytecode });
        entries.push({ name: module.debug, data: encodeText(JSON.stringify(compiled.sidecar, null, 1)) });
        entries.push({ name: module.outline, data: encodeText(JSON.stringify(compiled.outline)) });
        entries.push({ name: module.source, data: encodeText(source) });
    }

    // what the modules import: a module of this library must exist; sys/...
    // and device/... are native modules; a bare name is an error; the rest
    // belongs to other libraries, which the program that uses this one must
    // declare. A file imported as bytes is not a module of the library.
    const names = new Set();
    const natives = new Set();

    for (const module of modules) {
        names.add(module.name);
    }

    for (const module of modules) {
        for (const entry of module.imports) {
            const imported = entry.name;

            // a file imported as bytes: never a module of the library, and
            // nothing more to check
            if (entry.bytes) {
                if (names.has(imported)) {
                    throw new Error(`${module.name} imports '${imported}' as bytes, but it is a module of the library`);
                }

                continue;
            }

            // a part of a glued module: only that module has it
            const owner = parts.get(imported);
            if (owner !== undefined) {
                throw new Error(`${module.name} imports '${imported}', a part of the module '${owner}': import '${owner}'`);
            }

            // a module of this library: it must be one of its modules
            const libraryName = libraryOf(imported);
            const isMissingNeighbour = libraryName === project.name && !names.has(imported);
            if (isMissingNeighbour) {
                throw new Error(`${module.name} imports '${imported}', which is not among the 'modules' of ${projectFile}`);
            }

            // a native module: listed in the manifest
            if (isNativeModule(imported)) {
                natives.add(imported);
            }

            // a bare name: no module has it
            if (libraryName === undefined) {
                throw bareNameError(`${module.name} imports '${imported}'`, imported);
            }
        }
    }

    // the files imported as bytes: their entries, aligned, and their records
    const bytesRecords = [];

    for (const file of bytesFiles.values()) {
        const entry = bytesEntry(file);
        entries.push(entry);
        bytesRecords.push({ name: file.name, entry: entry.name, size: file.record.size, hash: file.record.hash });
    }

    // the manifest, first entry of the archive
    const manifest = {
        format: LIBRARY_FORMAT,
        kind: "library",
        name: project.name,
        version: project.version,
        created: new Date().toISOString(),
        compiler: compilerId(),
        bytecode: BYTECODE_VERSION,
        natives: Array.from(natives).sort(),
        modules,
        bytes: bytesRecords,
    };

    entries.unshift({ name: "manifest.json", data: encodeText(JSON.stringify(manifest, null, 1)) });

    // write the archive
    const file = outputFile ?? join(directory, project.output, `${project.name}${LIBRARY_EXTENSION}`);
    fs.mkdirSync(dirname(file), { recursive: true });
    const archive = writeZip(entries);
    fs.writeFileSync(file, archive);

    return {
        file,
        name: project.name,
        version: project.version,
        moduleCount: modules.length,
        size: archive.length,
        warnings,
    };
}

/**
 * The source of the module 'name' of a library project, from its value in
 * 'modules': a path, or a list (its source, then its parts) glued by
 * qjsx:glue. Returns { sourcePath, source, warnings, partNames }:
 * 'warnings' is undefined for a plain file (its compilation gives them),
 * 'partNames' the module names of its parts (none for a plain file).
 */
function readModuleSource(directory, name, value) {
    // a plain file
    if (typeof value === "string") {
        const source = fs.readFileSync(join(directory, value), "utf8");
        return { sourcePath: value, source, warnings: undefined, partNames: [] };
    }

    // a glued module: its text, the warnings of its files, its parts
    const glued = glueModule(directory, name, value);
    const partNames = Array.from(glued.partNames.keys());
    return { sourcePath: value[0], source: glued.source, warnings: glued.warnings, partNames };
}

/**
 * Opens a .qjslib file. Returns { file, name, version, compiler, bytecode,
 * modules, bytes, entries }: 'modules' is a Map(module name -> its record of
 * the manifest), 'bytes' a Map(module name -> record of a file imported as
 * bytes), 'entries' the content of the archive (Map(entry name -> bytes)).
 */
export function readLibrary(file) {
    // its entries; a damaged archive names the file
    const archive = fs.readFileSync(file);
    let entries;
    try {
        entries = readZip(archive);
    } catch (error) {
        throw new Error(`${file}: ${error.message}`);
    }

    // its manifest
    const manifestBytes = entries.get("manifest.json");
    if (manifestBytes === undefined) {
        throw new Error(`${file}: not a library (no manifest.json)`);
    }

    let manifest;
    try {
        manifest = JSON.parse(decoder.decode(manifestBytes));
    } catch (error) {
        throw new Error(`${file}: manifest.json: ${error.message}`);
    }

    // a library, of a format this tool reads
    if (manifest.kind !== "library") {
        throw new Error(`${file}: not a library (its manifest is not of kind "library")`);
    }

    if (!READABLE_FORMATS.includes(manifest.format)) {
        throw new Error(`${file}: library format ${manifest.format} is not supported (this qjsx reads formats ${READABLE_FORMATS.join(", ")})`);
    }

    // its modules and its files of bytes (none before format 2) by name
    const modules = new Map();
    const bytes = new Map();

    for (const module of manifest.modules) {
        modules.set(module.name, module);
    }

    for (const record of manifest.bytes ?? []) {
        bytes.set(record.name, record);
    }

    return {
        file,
        name: manifest.name,
        version: manifest.version,
        compiler: manifest.compiler,
        bytecode: manifest.bytecode,
        modules,
        bytes,
        entries,
    };
}

/**
 * The bytes of the entry 'entryName' of an open library; throws when missing.
 */
function entryOf(library, entryName) {
    // a library that lacks an entry its manifest names is damaged
    const bytes = library.entries.get(entryName);
    if (bytes === undefined) {
        throw new Error(`${library.file}: entry '${entryName}' is missing`);
    }

    return bytes;
}

/**
 * The name of the glued module of an open library that has the part
 * 'name' ("stdlib/ui/component" -> "stdlib/ui"); undefined when none has.
 */
export function moduleOfPart(library, name) {
    for (const module of library.modules.values()) {
        // a library made before the parts lists none
        const parts = module.parts ?? [];
        if (parts.includes(name)) {
            return module.name;
        }
    }

    return undefined;
}

/**
 * True if the bytecode and the sidecars stored in the library can be used as
 * they are: they were made by this compiler (same compiler id, same bytecode
 * version). Else its modules are compiled again from their sources.
 */
export function madeByThisCompiler(library) {
    return library.compiler === compilerId() && library.bytecode === BYTECODE_VERSION;
}

/**
 * A module of a library, ready to go into a package: { source, buildId,
 * sourceHash, bytecode, sidecar, imports, warnings, outline }, like
 * compileModule() plus the source text. The bytecode, the sidecar and the
 * outline stored in the library are only valid for the compiler that made
 * them (madeByThisCompiler), and a library made before the outlines has
 * none: else the module is compiled again from its source. A stored module
 * gives no warning: 'qjsx mklib' gave them when the library was made.
 */
export function libraryModule(library, name) {
    // its record and its source
    const record = library.modules.get(name);
    const source = decoder.decode(entryOf(library, record.source));

    // stored bytecode of another compiler, or no outline: compiled again
    const mustCompile = !madeByThisCompiler(library) || record.outline === undefined;
    if (mustCompile) {
        return { source, ...compileModule(name, source) };
    }

    // else what the library holds
    const imports = [];

    for (const imported of record.imports) {
        imports.push(storedImport(name, imported));
    }

    return {
        source,
        buildId: record.buildId,
        sourceHash: record.sourceHash,
        bytecode: entryOf(library, record.bytecode),
        sidecar: JSON.parse(decoder.decode(entryOf(library, record.debug))),
        imports,
        warnings: [],
        outline: JSON.parse(decoder.decode(entryOf(library, record.outline))),
    };
}

/**
 * An import of the library module 'importer' as compileModule() gives it,
 * from its record in the manifest: { name, bytes } (format 2), or a plain
 * name (format 1, which had no import of bytes). The name stands for the
 * specifier, the module for the place.
 */
function storedImport(importer, imported) {
    const isPlainName = typeof imported === "string";
    const name = isPlainName ? imported : imported.name;
    const bytes = isPlainName ? false : imported.bytes;
    return { specifier: name, name, bytes, place: importer };
}

/**
 * A file that a module of an open library imports as bytes ('imported', of
 * libraryModule().imports), as qjsx:bytes readBytesFile() gives one, taken
 * from the entries of the library. Throws when the library does not hold it.
 */
export function libraryBytesFile(library, imported) {
    // its record in the manifest, then its entry
    const record = library.bytes.get(imported.name);
    if (record === undefined) {
        throw new Error(`${imported.place}: the library '${library.name}' (${library.file}) has no file '${imported.name}' imported as bytes`);
    }

    return bytesFile(imported.name, entryOf(library, record.entry), record.hash);
}
