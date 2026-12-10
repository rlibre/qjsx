/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Modules glued from parts by 'qjsx mklib' (qjsx:glue): a library whose
// module "kit" is made of a source and two parts, what the library holds,
// a program that uses it (tests/run-tests.sh runs its package), and each
// refusal with its message.
// Run with: bin/Release/qjsx run -A tests/glue.test.js
import * as fs from "sys/fs";
import { join, dirname } from "stdlib/path";
import { build } from "qjsx:build";
import { readZip } from "qjsx:zip";
import { makeLibrary } from "qjsx:library";
import { check, equal, throws, report } from "./assert.js";

const SCRATCH = "build/glue-test";   // projects written by this test (git-ignored)
const decoder = new TextDecoder();

// Writes the files of a project in SCRATCH/<name> (path in the project ->
// text or bytes), qjsx.json first ('project'). Returns its folder.
function writeFiles(name, project, files) {
    const directory = join(SCRATCH, name);
    fs.rmSync(directory, { recursive: true, force: true });
    const allFiles = { "qjsx.json": JSON.stringify(project), ...files };

    for (const [path, content] of Object.entries(allFiles)) {
        const file = join(directory, path);
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }

    return directory;
}

// Writes a library project in SCRATCH/<name>. Returns its folder.
function writeLibrary(name, modules, files) {
    return writeFiles(name, { name, version: "1.0.0", modules }, files);
}

// The text of an entry of an archive.
function entryText(entries, name) {
    return decoder.decode(entries.get(name));
}

// --- a library whose module "kit" is glued from a source and two parts:
// the parts import each other and the same name of another module, one of
// them imports bytes from another folder, the source imports a part and
// re-exports names of the parts, one renamed
const KIT_FILES = {
    "src/kit/base.js": [
        'import { join } from "stdlib/path";',
        'export const SEP = "/";',
        "export function path(a, b) {",
        "    return join(a, b);",
        "}",
        "let count = 0;",
        "export function next() {",
        "    count++;",
        "    return count;",
        "}",
        "",
    ].join("\n"),
    "src/kit/shape.js": [
        'import { join } from "stdlib/path";',
        'import { SEP, next } from "./base";',
        'import data from "../data/three.bin" with { type: "bytes" };',
        "export class Shape {",
        "    constructor() {",
        "        this.id = next();",
        "    }",
        "    label() {",
        '        return join("shape", String(this.id)) + SEP + data.length;',
        "    }",
        "}",
        "const HIDDEN = 1;",
        "export { HIDDEN };",
        "",
    ].join("\n"),
    "src/kit.js": [
        'import { next } from "./kit/base";',
        'export { Shape } from "./kit/shape";',
        'export { path, SEP as separator } from "./kit/base";',
        "export const first = next();",
        "",
    ].join("\n"),
    "src/other.js": "export const other = 1;\n",
    "src/data/three.bin": new Uint8Array([1, 2, 3]),
};
const KIT_MODULES = { "kit": ["src/kit.js", "src/kit/*.js"], "other": "src/other.js" };

const kitDirectory = writeLibrary("gluelib", KIT_MODULES, KIT_FILES);
const kitLibrary = makeLibrary(kitDirectory);
const kitEntries = readZip(fs.readFileSync(kitLibrary.file));
const kitManifest = JSON.parse(entryText(kitEntries, "manifest.json"));

// what the library holds: one module for the source and its parts
{
    const names = [];

    for (const module of kitManifest.modules) {
        names.push(module.name);
    }

    equal(names.sort().join(), "gluelib/kit,gluelib/other", "the library holds the glued module, not its parts");
    equal(kitLibrary.moduleCount, 2, "mklib counts it as one module");

    const kit = kitManifest.modules.find(function (module) {
        return module.name === "gluelib/kit";
    });

    equal(kit.parts.join(), "gluelib/kit/base,gluelib/kit/shape", "its manifest record names its parts");
    equal(JSON.stringify(kit.imports), '[{"name":"stdlib/path","bytes":false},{"name":"gluelib/data/three.bin","bytes":true}]',
        "it imports the file of bytes and the other module, once, not its parts");
    check(kitEntries.has("bytes/gluelib/data/three.bin"), "the file imported as bytes by a part is in the library");
}

// the glued text: the parts in the order they run, then the source; the
// imports between them gone, the same import kept once, the relative one
// written again from the folder of the source, the lines of each file kept
{
    const glued = entryText(kitEntries, "src/kit.js");
    const titles = [];

    for (const line of glued.split("\n")) {
        if (line.startsWith("// ### ")) {
            titles.push(line.split(" ")[2]);
        }
    }

    equal(titles.join(), "src/kit/base.js,src/kit/shape.js,src/kit.js", "the parts in their order of imports, the source last");
    check(!glued.includes('"./base"') && !glued.includes('"./kit/'), "no import between the files is left");
    equal(glued.split("import { join }").length - 1, 1, "the same import of two parts is kept once (the second loses its name)");
    check(glued.includes('"./data/three.bin"'), "a relative import is written from the folder of the source");
    check(glued.includes("export { Shape }") && glued.includes("export { path, SEP as separator }"), "the re-exports of the source lose their 'from'");
    check(!/^export (const|function|class)/m.test(glued.split("// ### src/kit.js")[0]), "the parts export nothing");

    const shapeLines = KIT_FILES["src/kit/shape.js"].split("\n");
    const gluedLines = glued.split("\n");
    const shapeStart = gluedLines.indexOf(gluedLines.find(function (line) {
        return line.startsWith("// ### src/kit/shape.js");
    })) + 1;
    equal(gluedLines[shapeStart + 8].trim(), shapeLines[8].trim(), "each file keeps its lines below its title line");
}

// --- a program uses the glued module (tests/run-tests.sh runs its package:
// "1 shape/2/3 x/y /")
{
    const libraryPath = `../gluelib/${kitLibrary.file.slice(kitDirectory.length + 1)}`;
    const main = [
        'import { Shape, path, separator, first } from "gluelib/kit";',
        "const shape = new Shape();",
        'console.log(first, shape.label(), path("x", "y"), separator);',
        "",
    ].join("\n");
    const project = { name: "usekit", main: "src/main.js", sources: ["src/**/*.js"], keep: 1, libraries: [libraryPath] };
    const directory = writeFiles("usekit", project, { "src/main.js": main });
    const built = build(directory);
    const manifest = JSON.parse(entryText(readZip(fs.readFileSync(built.file)), "manifest.json"));
    const scripts = [];

    for (const script of manifest.scripts) {
        scripts.push(script.path);
    }

    equal(scripts.sort().join(), "gluelib/kit,src/main.js,stdlib/path", "the package holds the glued module, and what it imports");

    // a part imported by a program: refused, the module named
    const wrongMain = 'import { Shape } from "gluelib/kit/shape";\nconsole.log(Shape);\n';
    const wrong = writeFiles("usepart", { ...project, name: "usepart" }, { "src/main.js": wrongMain });
    throws(function () {
        build(wrong);
    }, /a part of the module 'gluelib\/kit', which no program imports: import 'gluelib\/kit'$/, "a program cannot import a part");
}

// --- the refusals: each library has the module "m" of the source src/m.js
// and the parts src/p/*.js
const REFUSALS = [
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nimport { b } from "./p/b";\nexport { a, b };\n',
            "src/p/a.js": "const X = 1;\nexport function a() {\n    return X;\n}\n",
            "src/p/b.js": "const X = 2;\nexport function b() {\n    return X;\n}\n",
        },
        pattern: /src\/p\/b\.js:1:1: 'X' is declared at src\/p\/a\.js:1:1 too: glued, the files share one scope$/,
        message: "a name declared by two parts",
    },
    {
        files: {
            "src/m.js": 'import { a as b } from "./p/a";\nexport { b };\n',
            "src/p/a.js": "export const a = 1;\n",
        },
        pattern: /src\/m\.js:1:10: 'a as b' renames a name of the part src\/p\/a\.js: parts share one scope$/,
        message: "a renamed import of a part",
    },
    {
        files: {
            "src/m.js": 'import a from "./p/a";\nexport { a };\n',
            "src/p/a.js": "export const a = 1;\n",
        },
        pattern: /a default import of the part src\/p\/a\.js: parts have no default export$/,
        message: "a default import of a part",
    },
    {
        files: {
            "src/m.js": 'import * as a from "./p/a";\nexport { a };\n',
            "src/p/a.js": "export const a = 1;\n",
        },
        pattern: /'import \* as' of the part src\/p\/a\.js: import its names$/,
        message: "the namespace of a part",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": "export const a = 1;\nexport default 2;\n",
        },
        pattern: /a part cannot have a default export$/,
        message: "a default export in a part",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": 'export const a = 1;\nexport { join } from "stdlib/path";\n',
        },
        pattern: /a part cannot re-export \('export \.\.\. from "stdlib\/path"'\): the source of the module does$/,
        message: "a re-export in a part",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": "const x = 1;\nexport const a = 1;\nexport { x as y };\n",
        },
        pattern: /src\/p\/a\.js:3:10: 'export \{ x as y \}': a part cannot rename what it exports$/,
        message: "a renaming export clause in a part",
    },
    {
        files: {
            "src/m.js": 'export * from "./p/a";\n',
            "src/p/a.js": "export const a = 1;\n",
        },
        pattern: /'export \* from' the part src\/p\/a\.js: write the names it exports$/,
        message: "export * from a part",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": 'import { b } from "./b";\nexport function a() {\n    return b();\n}\n',
            "src/p/b.js": 'import { a } from "./a";\nexport function b() {\n    return a;\n}\n',
        },
        pattern: /the parts import each other in a cycle: src\/p\/a\.js -> src\/p\/b\.js -> src\/p\/a\.js$/,
        message: "a cycle between parts",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": "export const a = 1;\n",
            "src/p/unused.js": "export const u = 1;\n",
        },
        pattern: /module 'lib\d+\/m': the part src\/p\/unused\.js is not imported by the source nor by another part$/,
        message: "a part nothing imports",
    },
    {
        files: {
            "src/m.js": 'import { missing } from "./p/a";\nexport { missing };\n',
            "src/p/a.js": "export const a = 1;\n",
        },
        pattern: /src\/m\.js:1:10: the part src\/p\/a\.js declares no 'missing'$/,
        message: "an import of a name the part does not declare",
    },
    {
        files: {
            "src/m.js": 'import { a } from "./p/a";\nexport { a };\n',
            "src/p/a.js": "export const a = 1;\n",
            "src/n.js": 'import { a } from "./p/a";\nexport { a };\n',
        },
        modules: { "n": "src/n.js" },
        pattern: /imports 'lib\d+\/p\/a', a part of the module 'lib\d+\/m': import 'lib\d+\/m'$/,
        message: "another module of the library imports a part",
    },
];

REFUSALS.forEach(function (refusal, index) {
    const name = `lib${index}`;
    const modules = { "m": ["src/m.js", "src/p/*.js"], ...(refusal.modules ?? {}) };
    const directory = writeLibrary(name, modules, refusal.files);
    throws(function () {
        makeLibrary(directory);
    }, refusal.pattern, `refused: ${refusal.message}`);
});

report("glue");
