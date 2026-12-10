# qjsx: design and reference

This document describes the architecture of qjsx: a JavaScript runtime based on QuickJS, for the
development machine (Windows, macOS, Linux) and for devices (see below), together with a
debugger usable from VS Code.

It gathers the decisions taken (recorded in [`decisions.md`](decisions.md), indexed in
[`CLAUDE.md`](../CLAUDE.md)), the description
of the split engine ([quickjs-map.md](quickjs-map.md)), the measurements
([quickjs-split-perf.md](quickjs-split-perf.md)), the generator
([tools/quickjs-split](../tools/quickjs-split/README.md)) and the task list
([`TODO.md`](../TODO.md)). If this document and `decisions.md` disagree, `decisions.md`
prevails.

**Device.** In this document, a *device* is a target board that runs the programs
(precompiled bytecode, debug and deployment agent, no compiler):

- the **ESP32** (ESP32-S3: the YD board with a WROOM-1 N16R8 module and PSRAM, an
  ESP32-S3-DevKitC-1 N8R8, and a client board without PSRAM): ported, runs on the boards;
- the **RP2350** (Olimex PICO2-XXL, RP2350B, 8 MB of PSRAM): ported (pico-sdk + FreeRTOS
  SMP, USB link, JS heap in PSRAM), runs on the board;
- the **i.MX RT1062** (PJRC Teensy 4.0, Cortex-M7 at 600 MHz, 1 MB of RAM, no PSRAM):
  ported (MCUXpresso SDK + FreeRTOS, USB link, JS heap in its internal RAM), runs on the
  board (2026-11-16).

This list will grow: what is said of a device holds for any new target
(one more port in `ports/`, one implementation of `board.h`). A chip is named only
for what is specific to it (ESP-IDF, `esp_partition_mmap`, RP2350 boot ROM…).

![Overview of qjsx: the PC compiles and debugs, the device runs bytecode](architecture.png)

The source of this image is [architecture.svg](architecture.svg) (edit the SVG, then
render it again as `architecture.png`).

## How to read this document

Each section carries an explicit status:

| Status | Meaning |
|---|---|
| **done** | the code exists in the repository and has been tested or measured |
| **in progress** | part of the code exists; the status block says what is done and what is not |
| **designed, not implemented** | the decision is taken, no code exists |
| **to verify** | a point that the sources explicitly mark as still to be confirmed |

The decisions marked as taken in `decisions.md` are not reopened without the author of the
project.

## Contents

1. [Overview](#1-overview)
2. [The QuickJS engine](#2-the-quickjs-engine)
3. [The debugger](#3-the-debugger)
4. [Formats and protocol](#4-formats-and-protocol)
5. [The runtime](#5-the-runtime)
6. [The host tool `qjsx`](#6-the-host-tool-qjsx)
7. [Open points and points to verify](#7-open-points-and-points-to-verify)
8. [Appendices](#8-appendices)

---

## 1. Overview

> **Status: in progress** (updated 2026-11-17). What runs today, on the PC and on the
> boards: the engine (section 2), the packages and the libraries (4.1, 4.5), the device
> agent and its protocol (4.3), the debugger with VS Code (section 3), the runtime and the
> hardware modules (5), the host tool and the digital twin (6), and the firmwares of the
> ESP32-S3, the RP2350 and the Teensy 4.0 (5.5). Files on a device: the ESP32 only (LittleFS,
> 5.4). Not started: WiFi links.

### 1.1 Goals

- Run modern JavaScript (promises, `async`/`await`, classes, modules) with QuickJS,
  on the development machine and on the devices.
- Debug from VS Code the code that runs on a device: breakpoints, stepping,
  variable inspection, expression evaluation, pause on exceptions.
- Deploy the compiled code to the device through the same channel as debugging.
- Write native modules (C++) visible from JavaScript easily.

"Development machine only" debugging is not a goal: the architecture aims at a remote
target.

### 1.2 Targets

| Target | Role |
|---|---|
| Development machine (Windows, macOS, Linux) | runs the host tool `qjsx` (compilation, package, deployment, debug proxy); can also run scripts |
| Device (ESP32, RP2350, i.MX RT1062…) | runs the precompiled bytecode, the device agent (debug and deployment); no compiler, no `eval` |
| Linux board (STM32MP157-DK2…) | runs the `qjsx` tool itself, cross-built, as `qjsx agent`: a device reached by TCP, with its display and touch panel (5.5) |

### 1.3 Components

| Component | Where it runs | Role |
|---|---|---|
| QuickJS engine | host and device | interpreter; the compiler exists only on the host |
| Host tool `qjsx` | host | one executable: host QuickJS + C modules (event loop, sockets, serial port, SHA-256, compile API); its commands are written in JS, embedded as source and compiled when the tool starts. The standard library is delivered next to it (`stdlib.qjslib`) |
| Firmware + device agent | device | runs the scripts; the agent ("device agent") contains the debug stub and receives the deployments |
| Debug proxy | host, in `qjsx debug` | CDP adapter written in JS; translates CDP into agent messages; compiles the expressions to evaluate |
| VS Code + js-debug | host | debugger client, built into VS Code, speaks CDP |

### 1.4 The end-to-end flow

1. The developer writes JavaScript sources in a project described by `qjsx.json`.
2. `qjsx build` compiles the sources with the host compiler ("debug info" option), and
   produces a `.qjspkg` package: bytecode, debug sidecars, copy of the sources, manifest, with
   the library modules the program imports (4.5). It also writes the `.d.ts` typings of
   the modules for VS Code (6.5).
3. `qjsx deploy` sends the package to the device, through the agent, which writes it to
   flash. It sends a reduced package (2026-11-11): the manifest (`"reduced": true`) and
   `bytecode/` only; the debug sidecars and the sources stay in the full package on the PC.
   Before sending, it checks that the firmware has every native module the program
   imports (the agent lists them in its answer to `HELLO`). With `--ram` (2026-11-12) the
   package goes to the RAM of the device instead: nothing is written to the flash, the
   package runs instead of the installed one until the next restart of the device
   (`common/agent/ram_storage.*`: the exact size, from the C heap; refused when it does not
   fit). `qjsx debug` loads the project's latest package that way by default
   (`--no-upload`: debug what the device has). With `--reset` (flash only), the tool
   restarts the device after installing and waits for it to come back (`Device.reopen`:
   a native USB port goes away meanwhile); the program starts at boot, as after a power on.
4. The device runs the bytecode, with no compilation on the target.
5. `qjsx debug` starts the proxy (3.9). It opens a CDP server for VS Code
   (through js-debug) and talks to the device agent over a serial or TCP link. It finds the
   debug sidecars thanks to the build ids that the agent reports to it.

```mermaid
flowchart LR
    SRC[JS sources + qjsx.json] -->|qjsx build| PKG[Package .qjspkg]
    PKG -->|qjsx deploy| AG[Device agent]
    AG --> RUN[Bytecode execution]
    VSC[VS Code / js-debug] <-->|CDP| PROXY[qjsx debug: proxy]
    PROXY <-->|agent protocol: serial or TCP| AG
    PKG -.->|debug sidecars, sources| PROXY
```

### 1.5 Links between the host and the device

Three links are planned: serial (UART, COM/USB), WiFi and wired network (TCP). The debug
protocol is independent of the transport: the same framing applies everywhere (section 4.3).
Done today: the serial link of the ESP32-S3 (UART0), the native USB serial port (CDC) of the
RP2350 and of the Teensy 4.0, and TCP for the desktop agent and the twin, which stand in for
a board.

---

## 2. The QuickJS engine

### 2.1 Version and choices

> **Status: done.**

- Engine: QuickJS by Fabrice Bellard, version **2026-06-04** (`engine/qjs-bellard/VERSION`). It is
  not quickjs-ng.
- mquickjs was evaluated and rejected: it is an ES5 subset (no `Promise`/`async`, no
  classes, no modules…).
- `engine/qjs-bellard/` contains the upstream engine, unmodified. The local patches of 2021 were
  dropped.

`quickjs.c` is 61,197 lines long: 1,562 functions, 142 types, 97 data tables. The map of the
modules of this file (line ranges, dependencies) is in [quickjs-map.md](quickjs-map.md),
and the list of every item in [quickjs-items.csv](quickjs-items.csv).

### 2.2 The split engine (`engine/qjsx/`)

> **Status: done.** Generated automatically, tested and measured (section 2.4), then modified
> by hand since 2026-11-10 (section 2.3 and [engine-changes.md](engine-changes.md)).

`engine/qjsx/` contains the same engine split into **55 source files** by the generator. The
hand changes added more files ([engine-changes.md](engine-changes.md), "Files touched"):
`quickjs-debug.h`, `core/debug.c`, `core/rom-atoms.{h,c}` (generated by
`tools/rom-atoms/generate.sh`, change P), `core/package-atoms.c` (S),
`compiler/debug-info.c`, `compiler/tdz.c` (N), `compiler/fold.c` (R) and
`compiler/outline.c` (W). The tables below list the generated files only. Each generated file
states at its top the lines of `quickjs.c` it comes from (for example `builtins/json.c`:
"Lines of quickjs.c: 23156-23360, 49092-50177").

#### Folders

| Folder | Role | Files |
|---|---|---|
| `core/` | always compiled | 18 files: atoms, bigint-arith, cfunc, closures, conversions, errors, gc, generators, interpreter, intrinsics, iteration, modules, objects, operators, print, properties, runtime, strings |
| `bytecode/` | loading and saving bytecode | opcodes, reader, writer |
| `builtins/` | standard objects, one file per object | 22 files: array, arraybuffer, atomics, base64, bigint, dataview, date, function, global, iterator, json, mapset, math, number, object, promise, proxy, regexp, string, symbol, typedarray, weakref |
| `compiler/` | the compiler, absent from a build without `eval` | 12 files: emitter, eval, finalize, funcdef, parser-class, parser-expr, parser-func, parser-module, parser-stmt, resolve-labels, resolve-vars, tokenizer |

The other files of the engine (`cutils`, `dtoa`, `libregexp`, `libunicode`, `list.h`,
`quickjs.h`, `quickjs-atom.h`, `quickjs-opcode.h`, `LICENSE`, `VERSION`) are copied as they are to
the root of `engine/qjsx/`.

The interpreter (`JS_CallInternal`, "computed goto" dispatch, `DIRECT_DISPATCH`) is in
`core/interpreter.c`. The frames (`JSStackFrame`) are chained from
`rt->current_stack_frame`.

#### Headers

- **`quickjs-internal.h`**, included by every file. Its parts, in order, are
  separated by marker comments:
  1. the prelude of `quickjs.c` (lines 1 to 1415: options, `JSRuntime`, `JSContext`, `JSObject`,
     `JSFunctionBytecode`, `JSStackFrame`…) without its prototypes;
  2. `/* ---- macros and types shared between files ---- */`;
  3. `/* ---- prototypes and shared data ---- */`: inclusion of `core/core.h`,
     `bytecode/bytecode.h`, `builtins/builtins.h`;
  4. `/* ---- inline functions shared between files ---- */`.
- **`core/core.h`, `bytecode/bytecode.h`, `builtins/builtins.h`**: prototypes of the functions and
  `extern` declarations of the tables shared between files.
- **`compiler/compiler.h`**: types (`JSFunctionDef`, `JSToken`, `JSParseState`, `BlockEnv`,
  `JSVarDef`…, `TOK_*` enumeration), macros and prototypes private to the compiler. Only the
  files of `compiler/` include it. Nothing outside `compiler/` calls the compiler
  directly, except `JS_NewContext` (in `core/runtime.c`) which calls `JS_AddIntrinsicEval`
  (in `compiler/eval.c`) through the public API.

#### Rules of the split

- Only the functions and tables used in several files lost `static`
  (688 functions, 48 tables); the others stay `static` in their file.
- The size of the shared tables is written in their `extern` declaration, so that `countof()`
  works elsewhere. If a table changes size without the header being updated, the compilation
  fails.
- A macro defined inside a function and used elsewhere (for example `JS_THROW_VAR_RO` in
  `JS_CallInternal`) is copied identically into a header.
- A few items are placed outside their original line range:

| Item | Destination | Reason |
|---|---|---|
| `free_function_bytecode`, `free_bytecode_atoms` | `core/gc.c` | free bytecode at run time, called by the GC |
| `JSOpCode`, `opcode_info` | `bytecode/opcodes.c` | used by the bytecode reader and writer (and later the debugger) |
| `JS_EvalFunction` and the eval dispatch | `core/interpreter.c` | run bytecode that is already compiled |
| `__JS_EvalInternal` | `compiler/eval.c` | single entry point to the compiler |
| `JS_ResolveModule` | `core/modules.c` | |
| `ident_realloc` | `core/strings.c` | |
| `get_line_col` | `core/errors.c` | |
| `js_get_prototype_from_ctor` | `core/objects.c` | |
| `add_export_entry` | `compiler/parser-module.c` | see change 2 below |

#### The generator

The split is produced by `tools/quickjs-split/split.js` (Node), driven by
`tools/quickjs-split/split-config.js`, and started by `tools/quickjs-split/regen.sh`.

Steps of `split.js`:

1. cut `quickjs.c` into top-level units (functions, data, types, macros,
   prototypes), each one remembering the `#if/#elif/#else` context it is in;
2. apply the agreed patches (JSON parser state, module exports);
3. assign each unit to an output file (line ranges + exceptions by name);
4. compute what is shared between files: the shared functions and data lose
   `static` and get a declaration in a header; the shared types, macros and inline functions
   go into a header;
5. write the files and print a report (number of files, shared functions and data,
   compiler functions used outside `compiler/`, unassigned units).

`split-config.js` contains:

- `version` (`2026-06-04`) and `preludeEnd` (1416: the lines before it become
  `quickjs-internal.h`);
- `fileRanges`: a list of `[first line, file]`, each range running up to the next
  entry;
- `overrides`: the items placed outside their range (table above);
- `patches`: the two patches described in 2.3.

`regen.sh` empties the content of `engine/qjsx/{core,bytecode,builtins,compiler}`, runs
`split.js` on `engine/qjs-bellard/quickjs.c`, then copies the other files of the engine.

**Rules of use:**

- `engine/qjsx/` was generated, and now carries changes made by hand: a regeneration would
  erase them, so `regen.sh` refuses to overwrite the folder without `--force`. To move to a
  new version of QuickJS, regenerate in another folder, then reapply
  [engine-changes.patch](engine-changes.patch). The author of the project must be asked
  before the engine is regenerated, or changed outside the work already agreed.
- The line ranges of `split-config.js` refer to the `quickjs.c` of version
  2026-06-04. For another version, they must be checked again.

### 2.3 Changes from the original

> **Status: done.** These are the only two changes made by the generator. The
> changes made by hand for the debugger (since 2026-11-10) are described in
> [engine-changes.md](engine-changes.md); their exact diff is in
> [engine-changes.patch](engine-changes.patch).

1. **JSON.parse has its own state.** In the original, `JS_ParseJSON3` and the JSON tokenizer
   reuse the state of the JavaScript parser (`JSParseState`, `js_parse_init`, `free_token`,
   `js_parse_error`, `js_parse_error_pos`). The patch adds to `builtins/json.c` a state
   of its own (`JSONParseState`, `JSONToken`, `JSON_TOK_*`, `json_parse_init`, `json_free_token`,
   `json_parse_error`, `json_parse_error_pos`) and renames the uses in the JSON ranges. JSON
   therefore no longer depends on the compiler.
2. **Module exports are separated from the parser.**
   - `add_export_entry2` (`core/modules.c`) no longer receives a `JSParseState` and throws an
     ordinary `SyntaxError` ("duplicate exported name");
   - `add_export_entry` (`compiler/parser-module.c`) reports the duplicate with its position in the
     source, then calls `add_export_entry2`;
   - the call in `JS_AddModuleExport` is adapted to the new signature.

The error messages and positions of `JSON.parse` and the duplicate export error are
identical in both versions (section 2.4).

### 2.4 Validation and performance of the split

> **Status: done** (measurements of 2026-11-10, details in
> [quickjs-split-perf.md](quickjs-split-perf.md)).

Conditions: Windows, gcc 13.1.0 mingw64, `-O2 -fwrapv`, no LTO, 20 threads; both
`qjs.exe` are built with the same `qjs.c`, `quickjs-libc.c` and `repl.c` by Bellard.

- **Tests**: Bellard's tests pass with both versions (`test_closure`,
  `test_language`, `test_builtin` with `--std`, `test_loop`, `test_bigint`,
  `test_cyclic_import`, `test_worker`).
- **Compilation**: 47.4 s for the original whatever the number of threads; 7.4 s for the
  split version on 20 threads. A change to `json.c` recompiles in 1.6 s (against
  42.7 s), a change to `quickjs-internal.h` in 6.7 s.
- **Size**: machine code 1,000 KB against 1,112 KB; `qjs.exe` without symbols 1,143 KB against
  1,256 KB.
- **Speed** (`tests/microbench.js`): −3.8% on the total, with per-test differences from −48.4%
  (`array_read`) to +27.5% (`prop_clone`). The explanation put forward (gcc no longer inlines
  across files the `static` functions called once) is an **unverified hypothesis**.

The tests need an extracted release of QuickJS 2026-06-04
(https://bellard.org/quickjs/quickjs-2026-06-04.tar.xz) for `qjs.c`, `qjsc.c`,
`quickjs-libc.c`, `repl.js` and `tests/`. The procedure is in
[tools/quickjs-split/README.md](../tools/quickjs-split/README.md).

### 2.5 Removing the compiler on the device

> **Status: engine without compiler done and validated on the PC on 2026-11-11** (change H of
> [engine-changes.md](engine-changes.md): `qjsx-engine-target`, `qjsx-target`, fixture
> `nocompiler`), then built for the ESP32-S3. The firmware no longer embeds any JS: the
> library modules written in JS (`stdlib/path`) travel as bytecode in the program's
> package (`.qjslib` libraries, section 4.5).

Decision: **no `eval` on the device, debug builds included.** The `compiler/` folder is not
compiled for the device. The JS code arrives on the target already compiled by the development
machine. Everything the debugger evaluates (`Runtime.evaluate`, `evaluateOnCallFrame`,
`callFunctionOn`) is compiled on the host and sent as bytecode.

What the split already allows:

- the compiler (about 13,300 lines, 22% of `quickjs.c`) is isolated in `compiler/` with
  its private header;
- it is already behind an indirection: `ctx->eval_internal`, filled only by
  `JS_AddIntrinsicEval` with `__JS_EvalInternal`. If the pointer is NULL, `JS_EvalInternal` throws
  a `TypeError` "eval is not supported"; this is the path of `JS_Eval`, `JS_EvalThis`,
  `JS_EvalObject`, of the global eval, of the `Function` constructor and of the direct eval;
- `JS_NewContext` called `JS_AddIntrinsicEval`, the only dependency of the rest of the engine
  on the compiler: with `QJSX_NO_COMPILER` defined it no longer does (change H);
- the couplings identified in [quickjs-map.md](quickjs-map.md) (JSON, `free_function_bytecode`,
  `opcode_info`, `js_parse_error` in the exports, mixed roles of the `eval-api`, compiler
  types) are handled by the split (sections 2.2 and 2.3).

The ESP32-S3 firmware is such a build (section 5.5); on the PC, the executable `qjsx-target`
is the tool linked with the engine without compiler, used by the tests to run packages like
a device does.

### 2.6 Compiler changes

> **Status: done on 2026-11-10, with three deviations.** Up-to-date description, files touched and
> tests in [engine-changes.md](engine-changes.md). The text below is the original
> design. Deviations:
> - the positions go through the operand of `OP_line_num` (two bits for the kind), not through a
>   new opcode;
> - the scopes are **source** ranges, not pc ranges;
> - no build id in the bytecode and no per-script table in the reader: a script is
>   identified by the build id of the package and the module name, which is now always present.
>
> Later changes of the compiler, in [engine-changes.md](engine-changes.md): refusal of
> `import()` (J), `eval` / `Function` warnings (K), temporal dead zone checks removed where
> useless (N), constant folding and constants of a module (R), linking of the names of a
> package (S), outline of a module (W).

- **Statement start positions.** Today, a `pc2line` entry is recorded only
  when `resolve_labels` emits instructions (`add_pc2line_info`). A temporary opcode
  `OP_stmt_pos <offset>` will be emitted:
  - at the start of each statement;
  - at each `catch` clause;
  - at the entry of the function body;
  - at each `return` and at the implicit return;
  - at each loop condition.

  `resolve_labels` attaches it unconditionally to the next emitted instruction. Each
  position carries a kind: statement, return or expression.
- **Variable scopes.** Scope entry and exit markers (without code) are
  passed down to `resolve_labels`, to get the final pcs and therefore the visibility range of
  each variable. Internal variables are flagged; slots in the temporal dead zone
  (TDZ) are reported as such.
- **Function number.** Each `JSFunctionBytecode` gets a 16-bit number (creation
  order), serialized: the version number of the bytecode format changes.
- **Build id.** The top-level function carries a build id, computed by the
  packer on the serialized bytecode with this field set to zero.
- **Function table at read time.** The bytecode reader builds, per script, a
  record (build id + number → function table, entry cleared when the function is
  freed) used by the stub.
- **`debugger;`** compiles to a new opcode `OP_debugger` (no effect without a debugger
  attached). Today, the keyword is ignored by the parser ("currently no debugger").
- **Tail calls always disabled**, in debug as in production: same bytecode in
  both cases, complete call stacks.
- **Collection of the debug sidecar** in `js_create_function`, before the information is
  stripped; the host compiler returns `{ bytecode, debug }` to the host JS, which writes the JSON,
  the manifest and the zip (CRC32 computed in JS).

### 2.7 Interpreter changes

> **Status: done on 2026-11-10; the prediction of uncaught exceptions on 2026-11-11, without
> `sf->call_sp`** (change M, 3.4). Public API in `engine/qjsx/quickjs-debug.h`, details in
> [engine-changes.md](engine-changes.md), sections F, L (activation number of the frames)
> and M. The debugger stub of the device agent uses it (section 4.3). Later changes of the
> interpreter and runtime: `Math.random` seed (O), names of the built-in objects in
> read-only memory (P), arenas for a small heap (Q), package executed in place (S), GC
> threshold capped by the memory limit (T), interrupt on request for the profiler (U), await
> without allocation (V), stock of states of async functions (X).

- **Two dispatch tables** (option C): a normal table and a debug table. The debug
  table checks a per-function bitmap of the stop positions. When "computed goto" is
  not available, a per-opcode test is the fallback. Details in 3.2.
- **`sf->call_sp`** (first design, not done): a new field of `JSStackFrame`, saved before
  each call, for the prediction of uncaught exceptions. Replaced by a static prediction at
  the throw (change M, 3.4), which costs nothing when no debugger is attached.
- **`OP_debugger`** to execute (see 2.6).

Existing entry points useful to the debugger (lines of the original `quickjs.c`, see
[quickjs-map.md](quickjs-map.md)): `JS_CallInternal` (hooks), `JSStackFrame`, `find_line_num`
(`pc2line` decoding), `build_backtrace`, `compute_pc2line_info`, `js_poll_interrupts` and
`JS_SetInterruptHandler`.

### 2.8 Build

> **Status: done.**

- Toolchain: Windows, gcc 13.1 mingw64, premake5 5.0.0. The makefiles are
  generated with `premake5 gmake --cc=gcc --shell=posix`, then `make -C build config=release`
  (or `config=debug`, `config=profile`). Three configurations: Debug (no optimization,
  debug info, asserts), Release (optimized, no debug info, symbols stripped: about 2.5 MB
  for `qjsx` instead of 10.9 MB with its debug info), Profile (the code of Release with its
  debug info, for `tools/profile/profile.sh`, whose addr2line needs it).
- `premake5.lua` builds the engine as two static libraries, `qjsx-engine` and
  `qjsx-engine-target` (the same without `compiler/`, with `QJSX_NO_COMPILER`), and the tool
  (section 6). `CONFIG_VERSION` comes from `engine/qjsx/VERSION`.
- The devices build the same engine sources through `ports/cmake/qjsx.cmake` (section 5.5).
- The test build that compares the original engine and the split one is apart, in
  `tools/quickjs-split/test/` (it needs node for its benchmark table).

---

## 3. The debugger

> **Status of the whole section: done, except 3.6.** This section is the design. What exists
> today (2026-11-11, board runs updated 2026-11-17):
> - **done, on the device**: the debugger stub of the agent (`common/agent/debugger.*`):
>   breakpoints and statement stops, pause of a running program, stepping, pause on every
>   exception, stack, slots and properties, changing a variable, loading and calling
>   bytecode compiled on the host. Messages in 4.3; tested through the desktop agent and on the
>   boards (`tests/debugger.test.js`: 72 checks since the stepping by activation number of
>   3.3; 72/72 on the ESP32-S3, the RP2350 and the Teensy 4.0, with the proxy and CDP suites);
> - **done, on the host**: the core of the proxy, without CDP (2026-11-11):
>   `host/js/debuginfo.js` (packages indexed by build id, sidecars, byte offsets ↔ lines and
>   UTF-16 columns, where a breakpoint goes, visible variables by scope) and
>   `host/js/debugsession.js` (a session with a device: breakpoints by line kept and set again
>   at each `SCRIPT_LOADED` / `STARTED`, stack with names and lines, variables by name,
>   evaluation as in 3.5, steps). Lines and columns from 0, as in CDP. Tested by
>   `tests/debuginfo.test.js` and `tests/proxy.test.js` (desktop agent);
> - **done, on the host**: the CDP server (2026-11-11): `qjsx debug`, `host/js/websocket.js`
>   (HTTP + WebSocket) and `host/js/cdp.js` (3.9). Tested by `tests/websocket.test.js` and
>   `tests/cdp.test.js` (a client that plays js-debug's part; desktop agent and ESP32-S3).
>   Tried in VS Code itself on 2026-11-11 (desktop agent);
> - **done (2026-11-11, step 4)**: pause on uncaught exceptions (3.4), debugging startup code
>   with `qjsx debug --restart` (3.8), `this` of the frames and object previews in VS Code
>   (3.9). Tested on the desktop agent and on the ESP32-S3;
> - **not done**: conditional breakpoints, logpoints and hit counts (3.6: refused by the CDP
>   server until then, postponed by the user).

### 3.1 Architecture

- **Client**: VS Code, through its built-in debugger js-debug. The protocol on the VS Code
  side is therefore **CDP** (Chrome DevTools Protocol), not DAP.
- **C stub on the target**: minimal, it exposes primitives (frames, variable
  slots, properties, loading and calling bytecode). It is part of the
  device agent, which also handles deployment.
- **Proxy on the host**: the CDP adapter is written in JavaScript and runs in the host
  QuickJS (the `qjsx` executable, not Node). This host QuickJS embeds the compiler: it compiles the
  evaluated expressions and produces the bytecode and the debug sidecars of the scripts.
- **C modules the host needs**: `quickjs-libc` has no sockets and its Windows event
  loop only waits on stdin, timers and workers. The host therefore needs
  C modules for an event loop, TCP sockets and the serial port (section 5).
- **Split debug info**: since the code arrives precompiled,
  the debug info lives on the host, next to the proxy, in a sidecar, and not in the target's
  bytecode. A script is identified by the build id of its package and its module name (3.7).

Division of roles:

| Role | Stub (device) | Proxy (host) |
|---|---|---|
| Stopping on a breakpoint, stepping | detects the stops (dispatch tables, bitmap) | translates lines/columns into positions, computes the bitmaps |
| Variable names, scopes | does not know them | reads them in the debug sidecar |
| Expression evaluation | runs the bytecode it receives | compiles the wrapped expression |
| Conditions, logpoints, counters | evaluates on the spot | compiles |
| Persistent breakpoints | | keeps them and re-applies them |

### 3.2 Breakpoints

**Decision: two dispatch tables (option C).**

- The interpreter has a normal dispatch table and a debug table. The debug
  table checks, for the current function, a **bitmap of the stop positions**.
- Without "computed goto", a per-opcode test is the fallback.
- Opcode patching (replacing an instruction with a stop instruction) was **rejected**:
  the bytecode may be in ROM, and patching complicates stepping.
- The possible stop positions are the statement start positions produced by the
  compiler (2.6).
- The proxy sends the stop positions with the `SET_STOPS` message. It keeps the list of
  breakpoints and re-applies them at each `SCRIPT_LOADED` and after a device restart.

### 3.3 Stepping

All the rules are expressed as "next statement start":

| Command | Stop at the next statement start… |
|---|---|
| over (main step) | in the same frame or in a calling frame |
| into (enter) | anywhere; native functions are stepped over, JS callbacks called from C are entered |
| out (leave) | in a calling frame |

- **Frame comparison** (decided 2026-11-11, replaces the address in the C stack and the stack
  depth): by the **activation number** the engine gives each frame
  ([engine-changes.md](engine-changes.md), L). It is unique and never reused: a frame created
  later at the same place of the C stack never passes for an earlier one. The frame of a
  generator or an `async` function keeps its number across `yield` / `await`.
- **What the stub records when a step starts** (`startStep`, `common/agent/debugger.cpp`):
  - over: the start frame, unless the pause is at its return position (it is ending);
  - over from an `async` function: only that frame. An `await` suspends it and a promise job
    resumes it later, with other callers: the step waits for it, so a step "over" an `await`
    resumes in the same `async` function. A generator suspended by `yield` goes back to its
    caller, which is recorded;
  - otherwise, over and out: every calling frame that runs bytecode.
- **Where the step stops** (`shouldStopStepping`): at a statement start of a recorded frame.
  While a recorded frame is still on the stack below, the code it called runs without
  stopping. When none is left (end of a callback of the event loop, out of an `async`
  function resumed by a promise job, uncaught exception), the step goes on as an "into", as
  V8 does: it stops at the first statement run outside the start frame.
- **Known limit**: an `async` function that ends with an exception after a step "over" from
  inside it is never resumed; stepping stays on (slower program) until the next pause.
- **Additional stops**: at the start of a `catch` clause, and at function end (at each
  `return` and at the implicit return) to show the return value.

### 3.4 Pause on exceptions

Two modes, set by `SET_EXCEPTIONS` (done on 2026-11-11):

- **"all"**: pause at the `throw`, before the stack is unwound.
- **"uncaught"**: the engine predicts at the `throw` whether a handler will catch the value
  ([engine-changes.md](engine-changes.md), M), and the stub pauses only when none will.
  The prediction is computed only when a debugger is attached (no cost otherwise):
  - in the throwing frame, from its real stack: a `catch` offset, except offset 0 (iterator
    close) and a handler that rethrows (`gosub; throw` or `throw`: a `finally`);
  - in each calling frame, statically: is its pc inside the try region of a `catch`
    clause (from an `OP_catch` to its handler)? Native frames let the value through;
  - an `async` function counts as catching (the value becomes a rejection), except the
    top-level function of a module (QuickJS compiles modules as async functions, but their
    rejection is the failure of the module);
  - nothing down to the bottom of the stack: uncaught.

  It replaces the `sf->call_sp` of the first design, which needed a store before every
  call. Approximation: a throw in a promise callback (`then`) is predicted uncaught
  although it becomes a rejection. `PAUSED` carries `UNCAUGHT` (the prediction), passed
  to VS Code as `data.uncaught`.
- **Unhandled promise rejections** (reported through the "promise rejection tracker"): not
  done.
- An uncaught exception of the program is printed on its error output (a `LOG` message
  during a session), and the program goes on. A dedicated event is not done.

### 3.5 Expression evaluation

- The proxy wraps the expression in a function whose parameters are the variables
  visible at the stop position (known from the debug sidecar), compiles it on the host, then the
  stub runs it (`LOAD_FUNCTION` then `CALL`).
- This covers `Runtime.evaluate`, `Debugger.evaluateOnCallFrame` and `Runtime.callFunctionOn`.
- The js-debug helper functions are loaded only once (`LOAD_FUNCTION`).
- Accessors (getters) are never run implicitly during a `GET_PROPERTIES`.
- Changing a variable goes through `SET_SLOT`.

### 3.6 Conditional breakpoints, logpoints, hit counts

> **Status: designed, not implemented** (postponed by the user; the CDP server refuses a
> breakpoint with a condition and a logpoint, 3.9).

Conditions, logpoints and hit counts are compiled by the proxy and
**evaluated on the device itself**, with no round trip to the host at each hit.

### 3.7 Source / bytecode / sidecar consistency

- Each script has a build id: the first 32 hexadecimal digits of the SHA-256 of its
  bytecode as compiled (before the names are linked, 4.1). It is recorded in the manifest
  of the package and in the sidecar, not in the bytecode itself.
- The device reports the build id of the package it runs (`STARTED`, `INFO`) and the name of
  each module it loads (`SCRIPT_LOADED`, `LIST_SCRIPTS`): a script is identified by both.
- The proxy indexes the `.qjspkg` packages it finds to find the package, then the sidecar of
  the module.
- The proxy checks the consistency between the source, the bytecode and the sidecar (the manifest
  contains the hash of the source).
- The scripts are announced to VS Code with `file:///` URLs pointing to the local sources.

### 3.8 Debugging startup code (`qjsx debug --restart`)

> **Status: done on 2026-11-11.** Replaces the first design, a `--wait-debugger` flag kept
> by the agent from one boot to the next (persistent storage on every board, a timeout,
> never on production devices): dropped for now, to reconsider only if what follows a real
> chip reset has to be debugged.

- `qjsx debug --restart` (off by default): js-debug sends `Runtime.runIfWaitingForDebugger`
  once its breakpoints are set; the server then sends `RUN`, so the program starts again
  with the debugger attached. Each module waits at `SCRIPT_LOADED` for its stops, so the
  breakpoints of the startup code are hit.
- VS Code's Restart button (which detaches and attaches again) then restarts the program
  too.
- Only the program restarts, not the chip: the hardware state of the previous run stays.

### 3.9 The CDP server (`qjsx debug`)

> **Status: done on 2026-11-11** (`host/js/websocket.js`, `host/js/cdp.js`, command in
> `host/js/cli.js`), tested by a client that plays js-debug's part (`tests/cdp.test.js`);
> tried in VS Code itself by the user on 2026-11-11 (desktop agent).

`qjsx debug [--target t] [--port p] [--host a]`, in a project folder, opens the device and
listens (default 127.0.0.1:9339, `debugPort` of `qjsx.json`; not Node's 9229, which a Node
debugging session may use at the same time). VS Code attaches to it as to a Node.js
inspector (configuration in 6.5).

What js-debug does, read in its sources (main branch, 2026-11-11):

- it asks `GET /json/version` and `GET /json/list` and takes `webSocketDebuggerUrl` (or
  `websocketAddress` from the configuration), then opens the WebSocket;
- an error answer to a command is almost never fatal: the commands the server does not
  serve get "not found" (`-32601`);
- scripts are expected as `file:///` URLs; with a `hash`, js-debug would compare the local
  file and show a read-only copy if they differ: no hash is sent;
- breakpoints come as `Debugger.setBreakpointByUrl` with a JS `urlRegex`, matched against the
  URL of every module; the answer gives `breakpointId` and `locations`, and
  `Debugger.breakpointResolved` follows for the modules loaded later;
- destroying the default execution context closes its session.

What the server does:

- **One client at a time**; a new one replaces the previous one. The device is attached
  (`DEBUG_ATTACH`) when the client first needs it, and detached when it leaves (stops
  removed, a paused program resumes).
- **The session survives the end of the program**: the default context is never destroyed.
  A new run (redeploy, device restart) clears and recreates the context, announces its
  scripts again and binds the breakpoints in the new package.
- **Scripts**: a program module is announced with the URL of its file in the project; a
  library module with a copy of its source written in `<output>/debug-src/` (a URL without
  scheme would be taken by js-debug for a Node internal, and skipped).
- **Identifiers**: `scriptId` per module and per run; `callFrameId` and scope `objectId`
  carry the number of the pause, so that those of a pause that is over are refused;
  `objectId` "h:<handle>" for an object of the device.
- **Commands**: `Runtime.enable` (context 1, `isDefault`), `Debugger.enable`,
  `setBreakpointByUrl` / `setBreakpoint` / `removeBreakpoint` / `getPossibleBreakpoints` /
  `getScriptSource`, `pause` / `resume` / `stepInto` / `stepOver` / `stepOut`,
  `setPauseOnExceptions` ("caught" counts as "all"), `evaluateOnCallFrame`,
  `Runtime.evaluate`, `Runtime.callFunctionOn` (compiled on the host, loaded once per source
  text in the persistent group: js-debug's helpers), `Runtime.getProperties` (scopes and
  objects; getters never called), `Runtime.releaseObject`, `Debugger.setVariableValue`.
  `returnByValue` goes through `JSON.stringify` on the device. Accepted and ignored:
  `Profiler.enable`, `NodeWorker.enable`, `setAsyncCallStackDepth`, `setBlackboxPatterns`,
  `setBreakpointsActive`, the `disable` commands; `runIfWaitingForDebugger` restarts the
  program with `--restart` (3.8).
- **A breakpoint with a condition, and a logpoint, are refused** until 3.6 is done (VS Code
  shows them unbound).
- **Program output** goes to the debug console as `Runtime.consoleAPICalled`, one message
  per line; the end of the program as an "info" message.
- **`this` of the frames**: read at the pause for the frames whose function has a `this`
  slot (QuickJS makes one only when the function uses `this`); elsewhere `undefined`.
- **Object previews** (`generatePreview`): built on the host, one `GET_PROPERTIES` per
  object, at most 5 enumerable own properties, nested values by their description; to
  measure on the board over serial (next step if too slow: a small preview added by the
  stub to each object value).
- **`--restart`**: 3.8. **Uncaught exceptions**: `data.uncaught` of `Debugger.paused`
  (3.4).
- **Not done**: async stack traces, the "global" scope.

---

## 4. Formats and protocol

### 4.1 The `.qjspkg` package

> **Status: done** (`qjsx build`, `host/js/build.js` and `zip.js`; reading
> `common/runtime/package.*`). Current content:
> - `manifest.json`: `format` (1), `name`, `buildId`, `created`, `compiler`
>   (`"qjsx 0.2.0 / QuickJS 2026-06-04"`), `main`, `scripts[]` with, for each one, `path`,
>   `module`, `buildId`, `sourceHash`, and the names of its `bytecode`, `debug`, `source` entries;
>   a module that comes from a library also carries `library` (section 4.5);
> - `libraries[]` (name and version of the libraries used) and `natives[]` (native modules
>   imported, which the firmware must provide);
> - `bytecode`: the bytecode version number of the package (see "Package compiled for
>   another engine" below);
> - `names`: `{ entry: "names.bin", engine }`, the entry of the names of the package and
>   the fingerprint of the engine's names they follow (see "Executed in place" below);
> - `bytes[]`: `{ path, size, hash }` of each file imported as bytes (see "Files imported
>   as bytes" below);
> - `names.bin`, `bytecode/<path>.qbc`, `debug/<path>.json`, `src/<path>`, `bytes/<path>`;
> - ids: build id of a script = first 32 hexadecimal digits of the SHA-256 of its
>   bytecode; `sourceHash` = SHA-256 of the source; build id of the package = first 32
>   hexadecimal digits of the SHA-256 of the paths and ids of the scripts, the main module,
>   the paths and hashes of the files imported as bytes, and the `env` and `desktop`
>   sections when present; file `<name>-<12 digits>.qjspkg`;
> - zip with stored entries, fixed dates (1980-01-01): same content, same archive.
>
> The bytecode is compiled with every debug info stripped (`strip: "all"`, `JS_STRIP_DEBUG`):
> no source text, positions nor variable names. The engine keeps the module name outside the
> debug info (change A of [engine-changes.md](engine-changes.md)), so `import.meta` still
> works. There is no build id inside the bytecode: a script is identified by the build id of
> its package and its module name.

- **One zip per build**, extension `.qjspkg`. `qjsx build` writes the full package;
  `qjsx deploy` sends the device a reduced one, made on the fly (`reducePackage`,
  `host/js/deploy.js`, 2026-11-11): same extension, `manifest.json` marked `"reduced": true`
  (its scripts without their `debug` and `source` entries), `names.bin`, `bytecode/` and
  `bytes/` only. The build id does not change: the debugger finds the full package on the
  PC by it.
- **Entries stored without compression**: no dependency on a compression library, and
  the device reads the package in place. On the ESP32 the slot of the package is mapped with
  `esp_partition_mmap` and the modules are read from there, without copying the package into
  RAM; on the RP2350 and the Teensy 4.0 the slots are read through the flash's memory
  window (XIP / FlexSPI).
- **Executed in place** (2026-11-16, change S of [engine-changes.md](engine-changes.md)):
  the bytecode runs where the package lies, and the names of the program (properties,
  variables of modules, module names) stay in the package too.
  - `qjsx build` links the modules once they are all compiled (`linkModules`,
    `host/js/build.js`, over `link()` of `sys/compiler`): every name gets one number for
    the whole package, after the numbers of the engine's own names; the bytecode of each
    module is written again with these numbers, without the table of its names; the
    names go in one entry, `names.bin`, in the form the engine uses in memory, at a
    multiple of 8 bytes in the archive (`align` of `writeZip`). The reduced package sent
    to a device keeps it.
  - `createRuntime()` (`common/runtime/program.cpp`) gives `names.bin` to the engine
    (`JS_SetPackageAtoms`) before it creates the context, so before anything makes a
    name; the modules are then read with `JS_READ_OBJ_ROM_DATA |
    JS_READ_OBJ_FIXED_ATOMS` (`bytecodeReadFlags`). A package whose names are for
    another engine is refused when it starts ("the names of the package are not the ones
    of this engine: rebuild it").
  - The package must stay where it is while its program runs: the flash slot of a running
    program is never erased, and a package in RAM is kept until its run ends.
  - A package without `names.bin` is still read the former way. The `.qjslib` libraries
    are not linked: the build links their modules with the program's.
  - **Tables of variables in place** (2026-12-10, change AI of
    [engine-changes.md](engine-changes.md)): the table of variables and the table of
    closure variables of each function are written as they lie in memory, aligned on 4
    bytes from the start of the bytecode, and each `bytecode/*.qbc` is 4-byte aligned
    in the archive (`BYTECODE_ALIGNMENT` of `qjsx:packages`, full and reduced package):
    the device points at them in flash instead of copying them into the JS heap (tables
    not aligned: copied, as before). Measured: −21.4 KB of JS heap on the ESP32-S3
    without PSRAM for a program that uses all of `stdlib/ui` (175.5 -> 153.6 KB), no
    slowdown seen on the boards.
- **Files imported as bytes** (2026-11-17, `host/js/bytes.js`, change Y of
  [engine-changes.md](engine-changes.md)): `import font from "./fonts/inter16.bin" with
  { type: "bytes" }` gives a `Uint8Array` over the file's bytes, the only export
  (`default`) of a module named like the program's, by its path (`src/fonts/inter16.bin`).
  - `qjsx build` reads the import attributes from the outline of each module: `type:
    "bytes"` is the only attribute accepted, anything else is an error at the position of
    the module string, as a missing file, a specifier that is not relative, a file outside
    the project, a name imported other than `default`, or a file imported both as bytes
    and as a module. Each file imported is copied as it is into the entry
    `bytes/<module name>`, at a multiple of 8 bytes; a file never imported is never
    copied. Its content is part of the build id.
  - On a device (and `qjsx run app.qjspkg`), the loader (`loadModule`,
    `common/runtime/program.cpp`) sees `type: "bytes"` and makes a module whose array
    lies over the entry, where the package lies: nothing is copied into RAM. Not a
    script: the debugger is not told. Not in the package: a ReferenceError naming it.
    `qjsx run src/main.js` (sources) reads the file from the disk into memory instead
    (`RunHooks::loadBytes`, `host/host.cpp`), whatever the permissions, as code. The files
    of the tool's own copy of the standard library are embedded in the executable
    (`tools/embed-bytes.lua`, `rt::EmbeddedBytesRegistration`), found before the disk.
  - A module of a library imports bytes the same way (2026-11-17, see 4.5): the file is
    in the `.qjslib`, and goes into the package, as `bytes/<module name>`
    (`bytes/stdlib/fonts/inter16.bin`), only when a library module of the package
    imports it.
  - The bytes are read-only, but the engine has no immutable `ArrayBuffer`: a write into
    the array is an error that is not detected (on a device the memory is flash). Its
    `buffer.transfer()` detaches it for every importer.
  - Typed for the editor by `common/runtime/modules/bytes_import.d.ts` (`*.bin`, `*.png`).
- **Images imported** (2026-11-18): `import logo from "./logo.png" with { type: "image" }`
  takes the same path as bytes (same entry `bytes/<module name>`, same list in the
  manifest, same module on the device), but `qjsx build` puts the PNG converted for the
  displays (`qjsx:image`, see `stdlib/display` in 5.4), and the size and hash recorded are
  those of the converted image. A file imported both as an image and as bytes is an
  error. `qjsx run src/main.js` converts it when the module is loaded
  (`RunHooks::loadImage`, `host/host.cpp`: a module made from a source that hands the
  file's bytes to `qjsx:image`).
- The zip (with its CRC32) is written by the host JS.

Content:

| Entry | Content |
|---|---|
| `manifest.json` | format version, build id, compiler id, bytecode version, main module, `env`, `desktop` (6.7), libraries, native modules, names, list of the scripts (path, script build id, source hash), files imported as bytes (path, size, hash) |
| `names.bin` | the names of the package, linked (see "Executed in place") |
| `bytecode/` | the bytecode, that is, what goes to the device |
| `bytes/` | the files imported as bytes, as they are (they go to the device) |
| `debug/` | one JSON debug sidecar per script |
| `src/` | exact copy of the compiled sources |

The exact names of the manifest fields are in the status block above; every hash is a
SHA-256.

**Package compiled for another engine** (done on 2026-11-11). An engine only reads the
bytecode of its own version (QuickJS's `BC_VERSION`, `0x46` since change S of 2026-11-16,
`0x45` before; given by `JS_GetBytecodeVersion()`). `qjsx build` writes this number in the manifest (`bytecode`), and
it is checked in two places:

1. **When sending.** `qjsx deploy` puts it in `UPLOAD_BEGIN`. The agent compares it to its own and
   refuses at once if it differs: nothing is written, the installed package stays in place, and
   the tool prints the device's message ("the package holds bytecode version 70, this device
   reads version 69: rebuild the package, or flash a firmware that matches qjsx").
2. **When starting.** The loader (`startPackage`, `common/runtime/program.cpp`) reads the
   number again in the manifest before loading any module. This check does not depend on
   what the host says, and covers `qjsx run package.qjspkg` on the PC.

A package without a `bytecode` field (built by an older `qjsx`) is refused in the same
way. The number is only worth something if `BC_VERSION` increases at each engine change that
touches the bytecode: this is a rule of `engine-changes.md` (section K).

**`eval` and `Function` warnings** (done on 2026-11-11). On a device, `eval(...)`
and the `Function` constructor throw "eval is not supported"; on the PC they work.
`qjsx build` and `qjsx mklib` therefore warn, without failing:

```
src/main.js:46:29: warning: eval() needs the compiler, which a device does not have: it throws there
```

The detection is done by the compiler (change K) and it is syntactic: the direct
call `eval(...)`, the call `Function(...)` and `new Function`. An indirect use
(`(0, eval)(x)`, `globalThis.eval`, an alias) is not seen; the run-time error remains the
safety net. A module taken as it is from a library is not recompiled: its warnings
were given by `qjsx mklib`.

### 4.2 The debug sidecar

> **Status: done** (format 2, 2026-11-10). Details in
> [engine-changes.md](engine-changes.md), section E.

One JSON sidecar per script, in `debug/`, collected by the compiler before the information is
stripped: `format`, `path`, `buildId`, `sourceHash`, and `functions`. The index of a
function in `functions` is its function number. Each function carries:

- its name, its source range and the size of its bytecode;
- `positions`: triplets `pc, source offset, kind`, sorted by pc. The kind is 0 for
  an expression (the positions of the original pc2line), 1 for a statement start and 2 for
  a return;
- `arguments`, `locals` (with their scope), `closures`: names and flags (lexical, const,
  captured, global). The index of a variable is its slot in the frame;
- `scopes`: parent and **source range** of each scope. Deviation from the original
  design, which planned pc ranges: the proxy goes from the pc of the stop to a source
  position, then to the scopes that contain it. Internal variables are recognized by their
  name (`<ret>`, `this`, …). A variable in the TDZ reads with the tag `JS_TAG_UNINITIALIZED`;
- `constants` (the function of a module only, change R): `[{ name, value }]`, the
  top-level constants the compiler replaced by their value; the debugger shows them in the
  closure scope of every function of the module.

The positions are **byte offsets in the source**. The proxy derives from them the lines and
the UTF-16 columns that CDP expects.

The link with the bytecode goes through the build id of the script (4.1, 3.7). Variable names
never travel to or from the device: they are read in the sidecar.

### 4.3 The device agent protocol

> **Status: done**, for deployment and for the device side of the debugger. Two
> implementations that must stay equivalent: JS on the host side (`host/js/cbor.js`,
> `frames.js`, `protocol.js`, `device.js`, `deploy.js`) and C++ on the device side (`common/agent/`:
> `cbor`, `frames`, `protocol.h`, `agent` — portable code, for the device and for the desktop agent
> `qjsx agent`). Tested end to end between the two (`tests/run-tests.sh`).
>
> Points fixed at implementation time:
> - **frame**: `0x00 | COBS(0xE5 | version 1 | CRC-16/CCITT-FALSE of the message, 2 bytes
>   big-endian | message) | 0x00`; on a serial link, a segment that does not decode as a
>   valid frame is console text;
> - **message**: CBOR array `[type, id, content]`; `id` > 0 for a request and its response,
>   0 for an event; content = integer-keyed map (or `null`);
> - **types**: `RESPONSE` 1, `ERROR` 2 (`{MESSAGE}`), `HELLO` 10 (`{PROTOCOL, TOKEN?}` →
>   `{PROTOCOL, AGENT, ENGINE, VERSION, MAX_MESSAGE, NATIVES}`; VERSION: qjsx version of the
>   firmware, NATIVES: names of its native modules, 2026-11-11), `INFO` 11 (→ `{RUNNING, BUILD_ID, PACKAGE_SIZE, VOLATILE}`: the package RUN starts, VOLATILE when it is in RAM; since then also the data folder, memory and load keys of 5.4),
>   `UPLOAD_BEGIN` 20 (`{SIZE, SHA256, BUILD_ID, BYTECODE, VOLATILE?}`, refused if the bytecode number
>   is not that of the device's engine; VOLATILE true: to RAM, refused if it does not fit), `UPLOAD_CHUNK` 21 (`{OFFSET, DATA}`, 2,048
>   bytes, in order), `UPLOAD_END` 22 (checks size and SHA-256, installs), `RUN` 23,
>   `STOP` 24, `RESET` 25; events `LOG` 30 (`{STREAM, TEXT}`), `EXITED` 31 (`{CODE}`),
>   `STARTED` 32 (`{BUILD_ID}`). Key values: `common/agent/protocol.h`;
> - **session**: any request other than `HELLO` is refused before `HELLO`; during the
>   session, the program's console (`console.*`, uncaught exceptions) goes out as `LOG`;
> - **retransmission**: the host resends a request without a response after 3 s (3 tries) with the same
>   id; the agent then resends the remembered response without executing again;
> - **new host** (2026-12-08): a serial or USB link shows no disconnection, so a new host
>   shows itself only by its `HELLO`. An accepted `HELLO`, like a new TCP connection,
>   starts a new host session (`Agent::endHostSession`): a new session number, the kept
>   answers forgotten, the debug session of the previous host ended (a program waiting for
>   it goes on), its debugger requests still waiting dropped. Each debugger request carries
>   the session that sent it; an answer to a request of an ended session is neither sent
>   nor kept, so request numbers that start again from 1 never meet the old ones;
> - **token**: if the agent is started with a token, `HELLO` must provide it.
>
> **Debug part: done on the device side on 2026-11-10** (stub, `common/agent/debugger.*`). The
> messages and the encoding of values are described at the top of `host/js/protocol.js`.
> - **requests**: `DEBUG_ATTACH` 40 to `RELEASE` 54. They include pause, resume, the steps,
>   the stops per function, the exceptions mode, the list of modules, the stack, reading and
>   writing the slots, the properties and internal slots, loading a
>   function compiled on the host, calling, and releasing handles;
> - **events**: `PAUSED` 60, `RESUMED` 61, `SCRIPT_LOADED` 62. After `SCRIPT_LOADED`,
>   the device waits for `RESUME`: the host first sets the stops of the module;
> - **values**: primitives in direct CBOR, objects behind grouped handles (group
>   `PAUSE` released on resume, `CONSOLE`, `PERSISTENT`). Objects are described without
>   running JS;
> - **maximum size of a message**: given by the agent in `HELLO` (`MAX_MESSAGE`), 64 KB or
>   8 KB depending on the board (see "Robustness" below). The C++ CBOR now reads and writes
>   floats and `undefined`;
> - **threads**: requests arrive on the transport thread and run on the
>   JS thread:
>   - while paused, in the pause loop;
>   - when idle, through a message of the event loop;
>   - while JS is running, from the interrupt handler, and only the
>     requests that run no JS (`PAUSE`, `SET_STOPS`…);
> - **tested** by `tests/debugger.test.js` through the desktop agent and on the boards (72
>   checks today: breakpoints, step into / over / out, pausing an infinite loop, variables
>   and closures modified, calling functions compiled on the host, exceptions, `debugger;`);
> - **not done yet**: `[[Entries]]` of Map/Set, conditional breakpoints (3.6). The
>   "uncaught" mode pauses since 2026-11-11 (3.4); `--wait-debugger` was dropped for
>   `qjsx debug --restart` (3.8).
>
> **Files of the data folder** (2026-11-13): `FILE_LIST` 70, `FILE_READ` 71,
> `FILE_WRITE_BEGIN` 72, `FILE_WRITE_CHUNK` 73, `FILE_WRITE_END` 74, `FILE_REMOVE` 75,
> `FILE_MKDIR` 76, `FILE_RENAME` 77 (5.4, "Files of a device"). **Profiler** (2026-11-16):
> `PROFILE_START` 80, `PROFILE_STOP` 81 (6.2, `qjsx profile`); a firmware built without
> `QJSX_PROFILER` answers an error.

The protocol between the stub and the proxy is called "device agent": it serves debug **and**
deployment.

#### Framing

On every link (serial and TCP), a frame has the form:

`0x00 | COBS(magic | version | CRC-16 | message) | 0x00`

- COBS guarantees that there is no `0x00` byte inside the frame; `0x00` delimits the frames.
- A frame whose CRC is wrong is ignored.
- On a serial link, bytes that do not decode as a valid frame are console text.
  During a session, the agent sends the console of the program (`console.*`, uncaught
  exceptions) as `LOG` messages. The logs of ESP-IDF itself are not wrapped: on UART0 they
  stay plain text between the frames. Wrapping them is planned for the links that are not
  the console.

The magic marker is one byte, `0xE5`; the CRC is CRC-16/CCITT-FALSE (status block above).

#### Encoding

A hand-written subset of **CBOR**: integers, floats, strings, bytes, arrays and
integer-keyed maps.

#### Objects, handles and groups

- Objects stay on the target, behind **handles**, grouped like
  CDP object groups:
  - `pause`: released on resume;
  - `console` (every evaluation of js-debug, which never releases it): 256 handles at
    most, the oldest made by an earlier request freed first (2026-12-08);
  - `persistent` (js-debug's helpers, loaded once per run).
  The console and persistent groups are freed when the debug session ends
  (`DEBUG_DETACH`, a host gone); handle numbers are never used again.
- Primitive values travel inline, except a string or a BigInt longer than a value
  carries: `[LONG_STRING, handle, start, length]` / `[BIGINT, first digits, handle,
  length]`, the start cut between two characters and read in place by the engine
  (`JS_DebugStringPrefix`, no copy of the whole string); the host shows the start and the
  length and gives the handle back in an evaluation (2026-12-08).
- Names never travel: they come from the debug sidecar.
- `RELEASE` releases handles (one, or a group: `Runtime.releaseObjectGroup("console")`).

#### Robustness

- Requests are numbered: a duplicate gets the same response again, without being
  executed again.
- The agent gives the largest message of the link, both ways, in its answer to `HELLO`
  (`MAX_MESSAGE`). Each board chooses it (`board::agentMaxMessage`, 2026-11-13): 64 KB
  with PSRAM, 8 KB without (an ESP32 without PSRAM; the RP2350 whose PSRAM did not
  answer; the Teensy 4.0), 4 KB at least; `qjsx agent --max-message <bytes>` (hidden, for the tests) makes
  the desktop agent small too. The agent's receive buffer is the frame of that message
  (`frames::maxSegmentSize`: header and COBS overhead, about 8.2 KB for 8 KB; it was
  twice 64 KB = 128 KB on every board).
- The tool never sends more: `Device.request` refuses a larger request (`EMSGSIZE`: a
  device would drop it without a word); upload and file chunks are 2048 bytes;
  `SET_STOPS` is cut into several messages of whole functions (`splitStops`: the agent
  replaces the stops function by function, so several messages do what one would; a
  function alone too large is an error).
- Neither does the agent: an answer too large becomes an `ERROR` ("answer too large for
  the link"), an event too large is dropped; a console line is cut into several `LOG`
  messages (never inside a UTF-8 character); the debugger cuts strings to a quarter of a
  message (10,000 bytes at most). `GET_STACK`, `GET_SLOTS` and `GET_PROPERTIES` answer in
  pages (2026-12-08): the request gives `START`, the answer as many items as fit and
  `NEXT` while some are left (the first item of a page always goes in, written with
  shorter strings if needed); `PAUSED` is never dropped: its values with shorter strings,
  else the reason alone.
- What a host left unfinished (an upload, a file write) is dropped at the next `HELLO`;
  the one temporary file of a file write is `.qjsx-write.part` at the root of the data
  folder, a name reserved (2026-12-08).
- Big payloads are chunked (`UPLOAD_BEGIN` / `UPLOAD_CHUNK` / `UPLOAD_END`).

#### Messages

| Category | Messages |
|---|---|
| Opening | `HELLO` (protocol version, token; the answer gives the maximum size), `INFO` |
| Deployment | `UPLOAD_BEGIN`, `UPLOAD_CHUNK`, `UPLOAD_END` (write a `.qjspkg` to flash, or load it in RAM), `RUN`, `STOP`, `RESET` |
| Debug session | `DEBUG_ATTACH`, `DEBUG_DETACH` |
| Execution control | `PAUSE`, `RESUME`, `STEP`, `SET_STOPS`, `SET_EXCEPTIONS` |
| Scripts | `LIST_SCRIPTS` |
| Inspection | `GET_STACK`, `GET_SLOTS`, `GET_PROPERTIES` (without running getters; it also gives the internal slots) |
| Modification | `SET_SLOT` |
| Code execution | `LOAD_FUNCTION`, `CALL` |
| Handles | `RELEASE` |
| Files of the data folder | `FILE_LIST`, `FILE_READ`, `FILE_WRITE_BEGIN`, `FILE_WRITE_CHUNK`, `FILE_WRITE_END`, `FILE_REMOVE`, `FILE_MKDIR`, `FILE_RENAME` |
| Profiler | `PROFILE_START`, `PROFILE_STOP` |
| Events (agent → host) | `LOG`, `STARTED`, `EXITED`, `PAUSED`, `RESUMED`, `SCRIPT_LOADED` |

The numbers and the fields of each message are in `host/js/protocol.js` and
`common/agent/protocol.h`, which must stay identical.

#### Security over TCP

Design: over TCP, the agent is **disabled by default**, and a **token** is required in
`HELLO`. Done today: the token (the desktop agent started with `--token`). No device has a
TCP link yet.

### 4.4 Position kinds

> **Status: done on 2026-11-10** (engine change E; the kinds are the numbers of the
> `positions` of the debug sidecar, section 4.2).

Each position recorded by the compiler carries a kind:

| Kind | Number | Origin |
|---|---|---|
| expression | 0 | the positions QuickJS already recorded (its pc2line table): error positions, stack traces |
| statement | 1 | statement start, `catch` clause, entry of the function body, loop condition and update: where the debugger can stop |
| return | 2 | each `return` and the implicit return (lets the return value be shown) |

### 4.5 The `.qjslib` libraries

> **Status: done on 2026-11-11** (`qjsx mklib`, `host/js/library.js`, `compile.js`,
> `build.js`; engine change J). Tested by `run-tests.sh` (fixtures `testlib`,
> `uselib`, `dynamicimport`, `nolibrary`) and `tests/tools.test.js`. Outlines and the
> leaving out of unused declarations: 2026-11-17 (engine change W). Files imported as
> bytes by a library module: 2026-11-17 (format 2, `tests/bytes.test.js`, fixture
> `fonts`). Not done: the `.d.ts` of a user's library. The native modules are checked against the firmware by `qjsx
> deploy` (see "Limits").

**The problem.** A device has no compiler: a module written in JS and embedded as
source in the firmware (this was the case of `path`) cannot load there. And a generic
firmware must not grow with JS that most programs do not use.

**The answer.** The firmware contains no JS, only native modules. Reusable JS
modules live in libraries, `.qjslib` files. `qjsx build` copies into
the program's package the library modules it imports; the device finds them there
like any other module, knowing nothing about libraries.

**Names.** Every module of a library is called `<library>/<module>`, and is imported
under that name, on the model of `node:path`:

```js
import { join } from "stdlib/path";
import { read } from "sensors/bme280";
```

- The standard library is called `stdlib` (`stdlib.qjslib`).
- Native modules are named with a reserved prefix (2026-11-11): `sys/` for the system
  (`sys/fs`, `sys/crypto`, `sys/net`, `sys/compiler`) and `device/` for the hardware of the
  machine the program runs on (`device/serial`, then `device/gpio`…). No library may take
  these names (`qjsx mklib` and `qjsx build` refuse them).
- Two libraries cannot have the same name, so their modules never
  collide.
- Inside a library, a module imports its neighbours by their full name or relatively:
  `"./filter"` from `sensors/bme280` means `sensors/filter`.

**The `.qjslib` file.** A zip with stored entries, laid out like a `.qjspkg`:

| Entry | Content |
|---|---|
| `manifest.json` | `format` (2), `kind` (`"library"`), `name`, `version`, `created`, `compiler`, `bytecode`, `natives[]`, `modules[]`, `bytes[]` |
| `bytecode/<module>.qbc` | bytecode of the module: a cache, used only by a build whose compiler is the one that produced it |
| `debug/<module>.json` | its debug sidecar (same condition) |
| `outline/<module>.json` | its outline (engine change W): what `qjsx build` reads to leave out what nothing uses (same condition) |
| `src/<module>.js` | its source: what a build made with another compiler recompiles, and what the debugger shows |
| `bytes/<name>` | a file a module imports as bytes, named by its module name (`bytes/stdlib/fonts/inter16.bin`), as it is, at a multiple of 8 bytes |

Each item of `modules[]` gives `name` (`"sensors/bme280"`), `buildId`, `sourceHash`, the
names of its four entries and `imports` (`[{ name, bytes }]`: the modules it imports,
`bytes` true for a file imported as bytes). Each item of `bytes[]` gives `name`, `entry`,
`size` and `hash` (SHA-256). A library made before the outlines (2026-11-17) has no
`outline`: its modules are compiled again from their sources. A library of format 1 (before
the imports of bytes) lists its imports as plain names and has no `bytes[]`: it is still
read.

**Files imported as bytes** (2026-11-17). A module of a library imports a file as a
program does (4.1): `import inter16 from "./inter16.bin" with { type: "bytes" }` in
`stdlib/fonts/inter16` is the module `stdlib/fonts/inter16.bin` (the engine's normalizer,
from the module name). `qjsx mklib` reads the file next to the SOURCE of the module, by the
same relative specifier (`src/fonts/inter16.bin` for `src/fonts/inter16.js`), with the
checks of a program (relative specifier, inside the project, existing file); its module
name must stay in the library (`stdlib/...`), else an error at the position of the
string. `qjsx build` takes the file from the `.qjslib`, never from the disk, and only for
a library module that is in the package: the package gets `bytes/<module name>` and its
record in the manifest, as for a file of the program (build id, reduced package). The
leaving out of unused declarations never removes an import, so a module that imports
several files brings them all: a library that offers files one by one gives each its
module (the fonts of `stdlib`).

**Making a library: `qjsx mklib [directory] [--output <file>]`.** The command serves
`stdlib` as well as a user's libraries. The folder contains a library
`qjsx.json` (section 6.4): `name`, `version` and `modules`, which maps each
module name to its source file. It compiles each module under its full name, checks
that an import to the library itself does name one of its modules, notes the native
modules imported, and writes `<output>/<name>.qjslib`.

**Modules glued from parts** (2026-12-10, `host/js/glue.js`, `qjsx:glue`). A module of a
library may be written as a source and parts: `"ui": ["src/ui.js", "src/ui/*.js"]` in
`modules` (its source first, then patterns). Each part is a file written like a module,
importing what it uses from the other parts, so that VS Code and the typings see it as
usual; the library holds ONE module, the parts glued before the source. On a board each
module costs RAM once loaded (its function, its tables) and so does each name imported
between modules: `stdlib/ui`, 8 files, takes about 3 KB less glued (measured on the
Open Nextion, after engine change AK).
- `mklib` compiles each file alone (a syntax error names its file; its outline gives its
  statements, imports and exports), orders the parts as their imports run, then writes
  the glued text: a title line per file (`// ### src/ui/controls.js ###`), each file
  with its lines kept, the imports between the files, the word `export` of the
  declarations of the parts and the `from "<part>"` of the re-exports of the source
  replaced by spaces. An import from another module stays (written again from the folder
  of the source when relative; the same import of two files kept once).
- The glued text is compiled as the module: the `.qjslib` holds it as its source, which
  the debugger shows (the debugger and the stack traces count its lines); the manifest
  record lists `parts`, the module names the parts would have.
- Refused, with the place: a name declared by two files; an import from a part that
  renames, takes the default export or the namespace; in a part `export default`, a
  re-export, a renaming export clause; `export * from` a part; a cycle between parts; a
  part nothing imports; a name a part does not declare; an import of a part by another
  module of the library or by a program (`qjsx build`: "a part of the module
  'stdlib/ui'... import 'stdlib/ui'").
- Typings: each part's `.d.ts` is a block `declare module "stdlib/ui"` (TypeScript joins
  the blocks of one module); `tools/embed-types.lua` accepts several typings of one
  module only for `<x>.d.ts` and the files of `<x>/`.
- The copy of `stdlib` embedded in the host executable keeps the parts as modules:
  `qjsx run script.js` without a build can import `stdlib/ui/component`, a package
  cannot.

**The standard library.** Its sources are in `lib/stdlib/src/` (today `path`, `rgbled`,
`tasks`, `usb`, each with its `.d.ts`; `fonts/inter16`, `fonts/inter24`, `fonts/inter40`
in `lib/stdlib/src/fonts/`, each exporting a font file of Inter as bytes, made by
`tools/fonts/make-stdlib-fonts.sh`). The
build of `qjsx` makes `stdlib.qjslib` next to the executable, with the tool it has just
linked; this file is what is shipped, not the sources. The tool finds it in the folder of
its executable (`process.argv[0]` is the full path of the executable, as in Node).

The same sources are also embedded in the host executable, under the same names
(`stdlib/path`, `stdlib/fonts/inter16`...): the tool needs them for its own commands,
`mklib` among them, before `stdlib.qjslib` exists, and `qjsx run script.js` uses them for
a script started without a build. The files they import as bytes are embedded too
(`tools/embed-bytes.lua`), under their module names (`stdlib/fonts/inter16.bin`).

**What `qjsx build` does.**

1. It compiles the modules of the program (the files of `sources`).
2. It reads the libraries: `stdlib.qjslib`, then those of `libraries` in `qjsx.json`.
3. It follows the imports of each module. An import `with { type: "bytes" }` is a file
   of the project, or of the `.qjslib` for a library module, copied as it is (4.1, "Files
   imported as bytes"), not followed; it counts as a module that exports `default` only
   in steps 4 and 5. A name that is not
   a module of the program is:
   - a module of a known library: it is added to the package, whole, and its own
     imports are followed in turn;
   - a `sys/...` or `device/...` name: a native module, recorded in `natives` of the
     manifest (checked by `qjsx deploy` against the modules of the firmware);
   - a bare name (`fs`, the old naming): an error that gives the new form (`sys/fs`);
   - otherwise an error, which names the importing module (relative import not found,
     library not declared, module missing from the library).
4. It checks that every name a module imports from another module of the package is
   exported by it, itself or through a re-export: else an error with the position of
   the name (`src/main.js:3:10: 'sleep' is not exported by stdlib/tasks`), where the
   device would refuse the program when it starts. Native modules are not checked.
5. It leaves out what nothing uses (2026-11-17, `host/js/prune.js`, engine change W).
   On a device every function costs RAM once its module is loaded, called or not
   (about 275 bytes on a 32-bit board). From the outline of each module:
   - every top-level statement that does something is kept, with the names it uses;
     a removable one (a declaration whose run only creates what it declares: function,
     class without static field or block, literals...) only when one of its names is
     used;
   - a name used is its declaration, or an import: then the export of the other module,
     followed through re-exports and `export * from`; `import * as ns` uses every export
     of the module;
   - an import names an export the other module must still have when the program
     starts: a name of an import clause (`import { a, b }`) the module does not use is
     left out with the declarations; a default import, which cannot be left out
     without breaking the syntax, keeps the export it names; an unused `import * as`
     needs none;
   - a module with a direct `eval` keeps everything;
   - a top-level declaration is only reachable by its name written in the code (a module
     does not put its names on `globalThis`): a function held by an object is named by
     it, so `x["name"]()` never reaches a declaration left out.
   What is unused (and the names of export clauses nothing imports, of import clauses
   the module does not use, each with its comma) is replaced by
   spaces, line ends kept, and the module is compiled again: positions are unchanged, the
   package keeps the original source, which the debugger shows (a breakpoint in a
   declaration left out slides to the next statement). The build prints what it left out
   ("stdlib/tasks: left out, not used: Task, Ticker, Mailbox, task"). Class methods are
   never left out one by one, only a class nothing uses.
6. It writes into the package the bytecode, the debug sidecar and the source of each module, those
   of the libraries under `bytecode/<library>/<module>.qbc`. A library module
   that nobody imports is not copied.

The debugger sees library modules like the others: their sidecar and their source
are in the package.

**Library made by another compiler.** The build compares the compiler
id and the bytecode number of the library (`compiler`, `bytecode` of its
manifest) to its own. If they differ, the library is not refused, since it contains
its sources: its modules are recompiled, and the build says so ("library 'testlib' (...) was
made by another compiler (...): its modules were compiled again from their sources").

**`import()` is forbidden** in a program built by `qjsx build`, and in a
library: the name of a module loaded by `import()` is known only at run time, so the
build could not take it along. The compiler refuses it as a syntax error, with
its position (engine change J). The JS of the tool itself is not concerned.

**Limits.**

- `qjsx run script.js` (without a build) only knows the embedded copy of `stdlib`: a script
  that imports another library must be built, then started with
  `qjsx run package.qjspkg`.
- A typo in the name of a native module (`"cryto"`) is not seen by the build, which does
  not know the firmware; `qjsx deploy` refuses it (2026-11-11): the agent lists the native
  modules of its firmware in its answer to `HELLO` (`NATIVES`) and the tool compares them
  to `natives` of the manifest before sending anything. An older firmware that does not
  list them is not checked.
- If only `lib/stdlib/qjsx.json` changes, `make` does not remake `stdlib.qjslib` (it remakes it
  when the executable is relinked, so as soon as a source of `stdlib` changes).

---

## 5. The runtime

### 5.1 Event loop

> **Status: done** (`common/runtime/loop.h`, `loop.cpp`), for the host (`platform_host.cpp`,
> Windows and POSIX) and for the FreeRTOS devices (`ports/freertos/platform_freertos.cpp`);
> tested by `tests/runtime.test.js` and on the ESP32-S3. On the host, an uncaught exception
> stops the loop with code 1 (`setExitOnUncaught`), like Node; on a device it is printed and
> the program goes on. Not done: posting a message from an interrupt handler.

Same model on every platform (host and device):

- **a single JS thread**;
- **event producers** (drivers, I/O threads, later ISRs on the device) post messages
  into **a single bounded queue**, guarded by `platform::Signal`: a mutex and a condition on
  the host, a mutex and a binary semaphore on FreeRTOS (not a FreeRTOS queue, as first
  planned);
- the loop drains the promise jobs, waits for the next message or timer, then handles it on
  the JS thread;
- messages carry a **source id + a generation**, never a raw pointer
  to an object;
- the event loop of `quickjs-libc` is not used;
- the transport of the debug stub is one more producer; during a pause, a mini-loop
  only handles the debugger's messages.

An uncaught JS exception in a callback on the device is printed, then execution
continues; restarting remains an option.

**Signal: a wake-up reaches every waiter** (2026-11-19). `platform::Signal` (a lock and
a condition: the queue of the loop, the queues of the "i2c" task, of the SPI workers, of
the render task of the screen, the debugger stub) wakes EVERY thread waiting on it, and
each checks its own condition again. Rule for the callers: change the state the waiters
check under the lock, then notify; a notify with nobody waiting keeps nothing for later.

- *The defect it fixes.* On the FreeRTOS ports the condition was a binary semaphore: a
  notify woke ONE task, whichever took the semaphore first. `device/i2c` has two kinds of
  waiters on one Signal: the "i2c" task waits for a job, the JS thread waits for its bus
  to be idle before a Sync call. A Sync call that followed a queued transfer took the
  wake-up meant for the task, saw the bus still busy and waited again; the task never
  ran the job: the JS thread blocked for good, and STOP could not interrupt it. Found on
  the Waveshare ESP32-P4: a program that polls its touch controller (queued reads) and
  writes its backlight with `writeSync` froze at start about one time out of two; a
  program of twenty lines (a queued read, then `writeSync`, in a loop) froze within a
  few turns. The same shape exists in `sys/draw` (the render task and `close()`) and in
  `device/spi`.
- *FreeRTOS* (`ports/freertos/platform_freertos.cpp`, shared by the ESP32, RP2350 and
  i.MX RT1062 ports): a Signal keeps the tasks waiting on it (4 at most, in a critical
  section) and `notify()` wakes each one through its own task notification, so a
  wake-up cannot be taken by another task. A task registers while it still holds the
  lock: a notify that follows a change made under the lock always finds it.
- *PC*: `WakeAllConditionVariable` / `pthread_cond_broadcast` instead of waking one.
- *Cost*, measured on the ESP32-P4 (three runs before and after): an
  awaited I2C read of a byte 270 -> 267 µs; an awaited `show()` of 16 x 16 pixels 190 ->
  258 µs (about 70 µs more per frame handed to the render task; NOT explained: the I2C
  path has as many waits and pays nothing); a `show()` of 300 x 60 2.6 -> 2.1 ms, the
  whole screen 91 -> 90 ms; an await of nothing and an awaited timer unchanged; firmware
  +384 bytes, one FreeRTOS semaphore less per Signal.
- *Checked*: the program that froze runs its 3000 turns, three times; the Debug suite on
  the PC (133). Not built with it yet: the RP2350 and i.MX RT1062 firmwares. No test of
  the suite replays the sequence yet.

### 5.2 Async styles

> **Status: rule applied** by the modules written so far (`sys/net`, `device/serial`: callbacks for
> the data and the close, a promise for `connect`; `device/gpio`: `onChange` and `waitFor`;
> `device/i2c`: promises and `Sync` versions). The `uart` example below is the design: the
> UARTs are `device/serial` (5.4), which has `onData`; `readLine` is not done.

- **Callbacks** for spontaneous events: `uart.onData(fn)`.
- **Promises** for operations started by the script:
  `await uart.readLine({ timeout })`.
- A module may offer both.
- Async iteration (`for await`) may come later, built on promises.

### 5.3 C++ ↔ JS binding library

> **Status: done** in `common/jsbind/` (headers only) and tested by `tests/jsbind.test.js`
> with the native module `tests/native/test_module.cpp` (42 checks, no leak in a Debug
> build). It replaces the `uart`/`console` code of `legacy/devices/` (which had bugs,
> `console.cpp` did not compile). It answers the task "make it easier to write C objects
> visible in JS" of `TODO.md`. The `.d.ts` are written by hand instead of generated
> (2026-11-13, see "Typings" below). Since 2026-11-16 the methods of a bound class are a
> QuickJS function list (`MethodList`, one per class and per thread), made on first read;
> fields and module functions are still made at once.
>
> Deviations from the design:
> - in a `void` function, C++ forbids `return <value>`: one writes
>   `return (void)js::fail(...);` (or `js::fail(...); return;`);
> - a module is declared by a function body: `JS_MODULE(fs, m) { JS_FUNCTION(m, readFileSync); JS_ADD_CLASS(m, Stats); }`,
>   the globals by `JS_GLOBALS(name, g) { ... }`; `JS_FUNCTION_AS(m, cppFunction, "jsName")`
>   when the C++ name clashes (for example `log` of `<math.h>`);
> - additional types: `js::Optional<T>`, `js::Args` (remaining arguments), `js::Created<T>` /
>   `js::create<T>()` to create from C++ an object of a bound class;
> - a pointer to a bound class (`Device *`) is accepted as an argument and returned as it is
>   (same JS object);
> - error names include the owner: `UART.open: argument 1, field 'speed': ...`,
>   `fs.readFileSync: ...`.

#### Constraints

C++17, header-only, **no `std::` at all**, no C++ exceptions, no RTTI.

#### Errors: "first error wins"

- Each call has an error slot; the first error recorded wins.
- `return js::fail(...)` is convertible to any return type.
- Variants: `js::fail<js::RangeError>()`, `js::failSystem()`.
- JS exceptions thrown in callbacks are captured automatically.
- It is the boundary between C++ and JS that throws the JS exception.
- System errors carry a Node-like `code` (`"ENOENT"`).

#### Constraints carried by types

- `js::Range<int, a, b>`: bounded integer.
- `JS_ENUM(Name, a, b)`: enumeration, passed as a string from JS.
- `JS_STRUCT(Options, fields...)`: options object, with C++ default values; unknown
  fields are rejected.

#### Own types

`js::Str`, `js::Bytes`, `js::Buffer`, `js::Function`, `js::Value`.

#### Classes and modules

- `JS_CLASS(Name)` inside the class, and a `JS_EXPORT(member)` marker before each exposed method or
  field. The mechanism relies on `__COUNTER__` and overloaded static registrars;
  slots 0 to 63 are scanned at compile time.
- The JS constructor corresponds to an optional `init(...)` method; the C++ constructor has
  no arguments.
- Fields become properties, read-only if they are `const`.
- `JS_MODULE(name, m) { ... }` declares a module: its body registers the functions
  (`JS_FUNCTION`) and the classes (`JS_ADD_CLASS`).

#### Lifetime and GC

- The destructor is only a **safety net**: it is called by the finalizer, and no
  JS code is allowed in it. Explicit closing goes through `close()`.
- `js::Value` members register automatically for GC marking (registered
  while the object is being constructed).
- `js::keepAlive(bool)` keeps an object alive as long as it has pending I/O (like Node).

#### Typings

The first design generated the `.d.ts` typings from the declarations. Decided instead
(user, 2026-11-13): they are written by hand, next to each module, because the API still
moves and callbacks or `js::Value` need hand types anyway; `qjsx build` writes them for
VS Code (6.5).

### 5.4 Standard library

> **Status: done for what is listed here** (`common/runtime/modules/` for what is shared
> with the devices, `host/modules/` for the host only), tested by `tests/runtime.test.js`:
> - globals: `console` (`log`, `info`, `debug`, `warn`, `error`), `setTimeout`, `setInterval`,
>   `clearTimeout`, `clearInterval`, `TextEncoder` / `TextDecoder` (UTF-8 only), `crypto`
>   (`getRandomValues`, `randomUUID`, below), `process` (`argv`, `env`, `platform`,
>   `versions`, `exit`, `cwd`, `stdout`, `stderr`), global as in Node; on a device (agent),
>   `argv` is `["qjsx", main module]`, `env` comes from the `env` section of qjsx.json (through
>   the manifest), `cwd()` is the data folder of the board (`board::dataDirectory()`,
>   `<storage>/data` for the desktop agent) and `sys/fs` resolves relative paths against it;
>   `process.exit` ends the program, never the process (the agent survives);
> - `sys/fs`: `readFileSync`, `writeFileSync`, `existsSync`, `statSync`, `readdirSync`,
>   `mkdirSync` (`recursive`), `rmSync` (`recursive`, `force`), `renameSync`, `unlinkSync`;
>   UTF-8 paths (wide APIs on Windows);
> - `stdlib/path`: written in JS, in the standard library (`lib/stdlib`, section 4.5);
>   semantics of Node's `path.posix`, plus drive letters and `\` as input on
>   Windows; results always with `/` (Node on Windows produces `\`);
> - `sys/crypto`: `sha256(string or bytes)` and `sha1(...)` → `Uint8Array`, `randomBytes(size)`
>   (base64: the standard `Uint8Array.prototype.toBase64` / `Uint8Array.fromBase64` of the
>   engine).
>
> - `sys/net`: `connect({host, port})` → promise of a connection, `listen({host, port},
>   onConnection)` → server (`port()`, `close()`); connection: `onData`, `onClose`,
>   `write(text or bytes)`, `close()`, `remoteAddress()`, `remotePort()`. One read
>   thread per connection; `listen` listens on 127.0.0.1 by default (tested, `tests/net.test.js`);
> - `device/serial`: `list()`, `new Serial(port, options)` → `onData`, `onClose`, `write`,
>   `port()`, `isOpen()`, `close()`; the ports of the PC by name, the UARTs of a board by
>   number (section 5.4). Used on Windows with the ESP32-S3 board (deployment, debugger); the POSIX
>   part is written, not tried;
> - `process.stdout.write` / `process.stderr.write`.
>
> On the device, without a compiler, a module written in JS such as `stdlib/path` arrives as bytecode
> in the program's package (section 4.5).
>
> Infrastructure: the I/O threads post into a reference-counted "mailbox"
> (`rt::Mailbox`), which outlives the loop: a thread that posts after a runtime was
> destroyed has its message ignored. The loop is destroyed after `JS_FreeRuntime`
> (`Loop::shutdown()` frees its JS part before), because the finalizers remove their sources.

It replaces `quickjs-libc`, is written with the binding library, and is shared with
the device where it makes sense.

**Globals:**

- `console`;
- `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`;
- `TextEncoder`, `TextDecoder`;
- `crypto` (`getRandomValues`, `randomUUID`, as the web's);
- `process`;
- `Uint8Array` for bytes (no Node-style `Buffer`).

**Modules:**

| Module | Platform | Description |
|---|---|---|
| `sys/fs` | host; ESP32 (LittleFS on the "data" partition, `/data`); the twin and the desktop agent (`<storage>/data`); RP2350 and i.MX RT1062: present, fails with `ENOSYS` | files, synchronous; on a device confined to its data folder |
| `stdlib/path` | all (standard library, in JS) | paths |
| `sys/crypto` | all | `sha256`, `sha1`, `randomBytes` |
| `sys/net` | host | TCP, asynchronous |
| `device/serial` | host, ESP32, the twin (class `Serial`) | serial ports: the PC's by name, the UARTs of a board by number with their pins |
| `sys/compiler` | host | compile API |
| `device/board` | ESP32, i.MX RT1062, the twin, the desktop agent | `id()` (unique id of the chip: the base MAC on an ESP32, the OCOTP UID on the i.MX RT1062), `mac(kind)`, `restart()` (sends the pending output, 500 ms at most, then restarts the chip; desktop agent and twin: what RESET does), `memory()`, `load()` (2026-11-16: JS heap, free RAM, share of time the JS thread works) |
| `device/gpio` | ESP32, RP2350, i.MX RT1062, the twin | class `Gpio`: `read`, `write`, `toggle`, `onChange`, `waitFor`, `close` |
| `device/rmt` | ESP32, the twin | class `Rmt`: pulse trains (`send`, `sendBytes`), promises |
| `stdlib/rgbled` | boards with `device/rmt` (standard library, in JS) | class `RgbLed` (WS2812…): `set`, `fill`, `setHsv`, `fillHsv`, `show`, `close` |
| `device/usb` | ESP32 with USB OTG (S2, S3, P4), the twin | class `Usb`: the board as a composite USB device (`serial()`, `start()`, `close()`); class `UsbCdc`: a serial function (`onData`, `onLineState`, `write`, `lineState`) |
| `stdlib/usb` | boards with `device/usb` (standard library, in JS) | re-exports `Usb`, `UsbCdc`; class `UsbSerial extends Usb`: one serial function, started at once |
| `device/i2c` | ESP32, the twin | class `I2c`: an I2C master bus (`device`, `probe`, `probeSync`, `reset`, `close`); class `I2cDevice`: `write`, `read`, `writeRead` (promises) and their `Sync` versions, `close` |
| `device/spi` | ESP32, the twin | class `Spi`: an SPI master bus (`device`, `close`); class `SpiDevice`: `transaction`, `write`, `read`, `transfer`, `writeRead`, `command` (promises) and their `Sync` versions, `frequency`, `close` |
| `device/dac` | the original ESP32 and the S2 (WT32-SC01), the twin | class `Dac`: `write(raw)`, `writeVoltage(volts)`, `bits`, `fullScale`, `value`, `close`; the output stops at `close()` and at the end of the program |
| `stdlib/display` | boards whose firmware has `sys/draw` (today the WT32-SC01), their twin (standard library, in JS) | class `Display`: color SPI displays (ST7796); drawing commands kept in a list (`fillRect`, `line`, `pixel`, `rect`, `arc`, `circle`, `disc`, `fillRoundRect`, `roundRect`, `text` with fonts imported as bytes, `drawImage` with PNG files imported as images), shown by `show()` while the program goes on |
| `sys/draw` | the same | the engine of `stdlib/display`: renders a list of commands band by band while the SPI bus sends it (`show`, `fontMetrics`, `textWidth`, `imageSize`); not meant to be used directly |
| `device/adc` | ESP32 (ADC1), the twin | class `Adc`: `read`, `readVoltage`, `bits`, `close` |
| `device/pwm` | ESP32 (LEDC), i.MX RT1062 (FlexPWM, QuadTimer), the twin | class `Pwm`: `setDuty`, `setFrequency`, `setPulseWidth`, `duty`, `frequency`, `bits`, `close` |
| `stdlib/fonts/inter16`, `inter24`, `inter40` | all (standard library, files imported as bytes) | the default export is a font file of Inter Regular (LVGL's binary format, 4 bits per pixel, not compressed): 16 and 24 px with ASCII and Latin-1, 40 px with ASCII and `°`; one module per font, so a package holds only the fonts its program imports |
| `stdlib/tasks` | all (standard library, in JS) | `task(name, body)` → a `Task` (`stop`, `join`, and for its body `sleep`, `every` → a `Ticker`, `mailbox`), class `Mutex` (`withLock`): small tasks written as sequential code that waits |

`process` is a global, on every platform. `process.versions` (2026-11-12) holds `qjsx` (the
version of the tool or of the firmware), `quickjs` (the engine) and, for a package run,
`build` (its build id: a hash of the bytecode of its modules).

**Memory of a device** (2026-11-13): `INFO` gives the JS heap of the program
(`JS_HEAP_USED`, `JS_HEAP_PEAK`: of this run, or of the last one) and, on a board that can
tell, its free memory (`RAM_FREE`, `RAM_LARGEST`, `RAM_LOWEST` since the boot, `PSRAM_FREE`,
`PSRAM_LARGEST`); `qjsx device info` shows them. The JS heap is measured by
`createRuntime` (program.cpp), which wraps the board's allocator when the run asks for it
(`RunHooks::heapUsage`, the runner's): after each call it records QuickJS's own count
(`malloc_size`) and its peak. Every board's allocator therefore counts as QuickJS's does:
the ESP32's (PSRAM, or internal RAM without PSRAM), the desktop's (malloc, written again
because QuickJS's is not reachable), the RegionHeap; QuickJS's default (RP2350 without
PSRAM) is not measured. On the desktop agent and the twin the figure is the PC's, larger
than on a device (16-byte values and 8-byte pointers against 8 and 4).
Since 2026-11-16 the program reads them too (`memory()` of `device/board`), with the load of
the JS thread (`load()`: the time between two waits of the loop counts as work, over the
last second, `rt::LoadMeter` of `loop.h`), also given by `INFO` (`JS_LOAD`, `JS_LOAD_PEAK`,
in thousandths) and shown by `qjsx device info`.

**JS heap of a board without PSRAM** (2026-11-16, ESP32): the JS heap is one region of internal RAM, reserved once by the JS task at its
first runtime (`reserveJsRegion()`, `board_esp32.cpp`: the largest free block less
`JS_HEAP_RESERVE`, 16 KB; the other, smaller, free blocks stay to the firmware too) and
managed by `memory::RegionHeap`, as the PSRAM of the RP2350. The firmware keeps its RAM
whatever the program does: a program that fills its region gets "out of memory", and its
blocks no longer split the firmware's heap. Before, both shared ESP-IDF's heap: the
program of a board left 5 KB to the firmware. Inside the region QuickJS's allocator has
two levels (engine-changes.md Q): blocks up to 128 bytes in 1 KB arenas (a free list per
arena, 4 empty arenas kept), the rest straight in the RegionHeap, without a lock (one
thread). `INFO` gives the size of the region (`JS_HEAP_SIZE`), shown by `qjsx device
info` ("of ..."). Measures on that board with its program, 32-bit: 2,840 live blocks,
193 KB; 97 % of the allocations are at most 128 bytes. TRIED on that board the same day:
a region of 232 KB; its program uses 205.8 KB of it (255.8 KB before) and the firmware
keeps 46.7 KB free (23.7 KB before, 5 KB at first); an empty program 62.0 KB. A
benchmark that asked for more than the region ended with an uncaught exception and the
agent went on answering. `idf.py -DQJSX_JS_HEAP_SHARED=ON` builds the former shared heap
(to compare). Open: the speed (engine-changes.md Q); the reserve (a package in RAM,
`qjsx deploy --ram` / `qjsx debug`, comes from the firmware's part: its largest free
block is 31 KB); an out of memory is reported as "Uncaught (in promise) null"; the
RP2350 without PSRAM still uses QuickJS's default allocator. QuickJS's first GC threshold
(256 KB) was above such a region, so no cycle was ever collected: the threshold is now
capped halfway to the memory limit (`board::jsHeapLimit()`, given to `JS_SetMemoryLimit`
by `createRuntime()`; engine change T, 2026-11-16). The Teensy 4.0 (no PSRAM) has its JS
heap in a `RegionHeap` of 512 KB of its OCRAM, with the same arenas.

**Stack of the JS task** (2026-11-16, ESP32): a setting of each board, `JS_TASK_STACK` in
its `board_config.h`; QuickJS's limit is that less 8 KB kept for the C code called under
JS (`JS_NATIVE_STACK_MARGIN`, `board_esp32.h`); past it the engine throws a RangeError.
Measured on an ESP32-S3: a nested JS call takes about 366 bytes of stack, a level of
nested arrays of `JSON.parse` about 85. 48 KB (boards with PSRAM): 112 nested calls;
32 KB (the board without PSRAM, whose program used 8 KB): 66 calls, and 16 KB more for
its JS region (232 -> 248 KB).

**Files of a device** (2026-11-13): the data folder of a device (`/data` on an ESP32, LittleFS on the "data" partition, formatted the first time; `<storage>/data` on the desktop agent and the twin) is reached by its programs (`sys/fs`, confined to it) and by the PC through the agent: FILE_LIST, FILE_READ (2048-byte pieces), FILE_WRITE_BEGIN / CHUNK / END (the one temporary file `.qjsx-write.part` at the root of the data folder, renamed onto the target at the end; its name is reserved: refused to the FILE_* requests and to the programs' `sys/fs` (`rt::Permissions::reserve`), hidden from FILE_LIST; an upload or a write a host left unfinished is dropped at the next HELLO, and the temporary file at start), FILE_REMOVE, FILE_MKDIR, FILE_RENAME (`common/agent/data_files.cpp`; errors with a Node-like ERROR_CODE); `qjsx device ls | read | write | rm | mkdir | mv`, `qjsx deploy --data` (the `data` folder of `qjsx.json`; other files of the device kept), `qjsx device info` (used, and the partition size on a board: on a board both come from its file system, LittleFS's blocks in use, metadata included, through `board::dataUsage()`; the desktop agent and the twin add up the sizes of the files, size unknown).

**Random numbers** (2026-11-13): the global `crypto` of the web (`getRandomValues()` for
integer typed arrays, 65536 bytes at most, else an Error named `QuotaExceededError`;
`randomUUID()`) and `randomBytes(size)` of `sys/crypto`, as Node's but synchronous. One
source, `rt::randomBytes()` (`common/runtime/random.cpp`) over `platform::randomBytes()`:
the system on the PC (BCryptGenRandom, getrandom, arc4random_buf); on the ESP32 the DRBG
of mbedTLS (PSA), seeded at boot by `psa_crypto_init()` while the entropy source of the
SAR ADC is on (`bootloader_random_enable()`: the hardware generator is truly random only
with it or the radio; it borrows the ADC, hence before any program), each byte mixed with
`esp_fill_random()`; RP2350: `pico_rand`, seeded by the chip's TRNG (2026-11-17); i.MX
RT1062: the chip's TRNG. `Math.random()` is seeded from it at each
program run (engine change O: QuickJS took the time, nearly the same at each boot of a
board). A twin with `"randomSeed"` in the `twin` section of `qjsx.json` replaces the
source by a reproducible sequence (xoshiro256** from the seed), started again at each
program run: the program draws the same numbers every time.

**Hardware modules** (2026-11-11): three layers. An interface of the hardware in
`common/hal/` (`hal_gpio.h`, `hal_rmt.h`, `hal_usb.h`, `hal_i2c.h`, `hal_adc.h`, `hal_pwm.h`: free functions, called on the JS thread; events
reported by an event task of the hal), one implementation per port
(`ports/esp32/main/hal_*_esp32.cpp`, `ports/rp2350/main/hal_gpio_rp2350.cpp`,
`ports/imxrt1062/main/hal_gpio_imxrt1062.cpp` and `hal_pwm_imxrt1062.cpp`; the twin's in
`host/twin/sim/`), and the JS
class written once with the binding
library in `common/device/`, which the port compiles and registers in its entry point
(`device_modules.h`). Interrupts never post to the loop themselves: they queue to the
event task of the hal, which posts through a table of targets (mailbox + source) by pin
or channel. The debounce and event task of changing pins is shared by the FreeRTOS ports
(`ports/freertos/gpio_watch.*`): a port keeps its registers and its interrupt. On the
RP2350, `toggle()` is one write to the SIO toggle register, and an open-drain pin is made
with the direction (the chip has no open-drain output). A pin is not reset at the end of a
program (only `close()` resets it).
Measured on the YD-ESP32-S3 (240 MHz, JS heap in PSRAM): a `toggle()` loop gives 247 kHz on
the pin, `write(1)` / `write(0)` 183 kHz; the WS2812 LED on GPIO48 takes about 67 frames
per second from a JS loop with a 10 ms pause. On the PICO2-XXL (RP2350 at 150 MHz, JS heap in
PSRAM), a `toggle()` loop on GPIO15 gives 122 kHz (2026-11-12), 132 kHz once the hot code of
the engine runs from SRAM (known-bugs.md "Speed"): about 570 clocks per turn against 490 on
the ESP32-S3; the rest of the gap is the clock (150 MHz against 240). On the Teensy 4.0
(2026-11-16): 267 to 313 kHz, 105 kHz while the pin is watched by `onChange`.

**`device/usb`** (2026-11-12; design agreed with the user, tried on the YD-ESP32-S3): the
board as a USB **device** for a host (a PC, a tablet), on the chip's native USB port, not
the USB-serial bridge of the agent. First use: a board whose host is a tablet that only
speaks USB.

```js
import { Usb } from "device/usb";
const usb = new Usb({ manufacturer: "Acme", product: "Gadget", serialNumber: "v2.0.0" });
const port = usb.serial();                  // a UsbCdc, declared before start()
port.onData(bytes => { ... });
port.onLineState(({ dtr, rts }) => { ... });
usb.start();                                // the host sees the device
port.write("hello\r\n");                    // string or bytes

import { UsbSerial } from "stdlib/usb";     // the common case: one serial function
const tablet = new UsbSerial({ manufacturer: "Acme", product: "Gadget" });
```

- **Composite**: the functions are declared with `serial()` (at most 2, the limit of
  esp_tinyusb; HID or mass storage could come later) before `start()`, which presents them
  all at once; one `Usb` object at a time ("busy"). `UsbSerial` is written in JS
  (`lib/stdlib/src/usb.js`, `extends Usb`: the jsbind constructor takes the prototype of
  `new.target`).
- **Descriptors**: `manufacturer`, `product`, `serialNumber` (printable ASCII, 31
  characters at most: esp_tinyusb sends ASCII only and cuts at 31), `vendorId` /
  `productId` (0 or absent: the chip vendor's default, 0x303A / 0x4001 on the ESP32).
- **The device outlives the program**: at the end of a program it stays started (the bytes
  received meanwhile are dropped); the next program that starts a device with the same
  descriptors and functions takes it over without the host seeing it go away, other
  descriptors restart it; only `close()` stops it. A started device keeps the program
  running (`js::keepAlive`) until `close()`. The JS objects never reach the hal: the events
  go through one target (mailbox + source), a `UsbCdc` knows its device by a generation
  number.
- **`write()`** (decided after the try on the board): DTR is not a condition (Windows opens
  a port with RTS only, and a host may read without raising DTR); what the host does not
  take within 50 ms is dropped without error, all of it when the device is not enumerated,
  as a UART with nobody at the other end. `onLineState` / `lineState()` only report DTR and
  RTS; on Windows they do not tell whether the port is open (RTS stays at 1 after a close).
- **ESP32** (`ports/esp32/main/hal_usb_esp32.cpp`): TinyUSB through Espressif's
  `esp_tinyusb` (component manager, `ports/esp32/main/idf_component.yml`, fetched only for
  the chips with USB OTG; `CONFIG_TINYUSB_CDC_COUNT=2` in `sdkconfig.defaults`). The
  descriptors are built at run time (configuration of one or two CDC ACM functions, with
  esp_tinyusb's own endpoint numbers) and kept static while the device runs; its task runs
  on core 0; the received bytes are read straight into a block given to the loop.
  `tinyusb_driver_uninstall` makes the restart with other descriptors possible.
  `qjsx.bin` of the YD-ESP32-S3 with it: 0xce3b0 bytes (845 KB).
- **Tried on the YD-ESP32-S3** (2026-11-12, script kept out of the repository): the PC
  plays the host with `device/serial` on the new COM port: errors, echo, 3000 bytes both
  ways, a new program taking the device over with the port open on the PC, `close()`.
- **Twin**: the serial functions are TCP ports (section 6.6), tested by
  `tests/usb.test.js`.

**`device/i2c`** (2026-11-12; API agreed with the user, built for the ESP32 and the twin;
tried on the YD-ESP32-S3 with nothing wired, no I2C component at hand; RP2350 later):

```js
import { I2c } from "device/i2c";
const bus = new I2c(0, { sda: 8, scl: 9, frequency: 400000 });   // pullUp: false, timeout: 100 ms
const sensor = bus.device(0x48, { frequency: 100000 });           // I2cDevice: its own clock
await sensor.write([0x01, 0x60]);                                 // array of numbers or Uint8Array
const word = await sensor.writeRead([0x00], 2);                   // repeated start: a register read
const now = sensor.readSync(2);                                   // blocking the JS thread
const there = await bus.probe(0x70);                              // true / false, never ENXIO
```

- **Buses and devices**: a bus is a controller of the chip (its number, like the UART of
  `Serial`), with the default clock and time limit of its devices; a device is a 7-bit
  address with its own clock (`i2c_master` sets it per device). The transfers are only on
  the devices (no `bus.write(address, ...)`: a second way to do the same, with an
  ambiguous clock). `bus.close()` closes its devices; a bus or device closed is refused.
- **Errors**: a system error with a Node-like `code`: `ENXIO` (nobody answered, NACK),
  `ETIMEDOUT`, `EIO`; a promise is rejected with it, a `Sync` call throws it. `probe`
  answers false instead of ENXIO. On the ESP32 a clock held low too long by a device also
  reads as ENXIO (the driver gives the same error as a NACK).
- **Order and threads**: the transfers of a bus run one at a time, in the order of the
  calls. The promises go through one "i2c" task shared by every bus and every run (a queue
  of jobs: the bytes to write are copied, the result is posted to the loop with the bytes
  read); a `Sync` call first waits until the jobs of its bus are done, then calls the hal on
  the JS thread. At most 16 promises pending per bus; a bus with pending promises keeps the
  program running. A sequence that must not be cut (select a channel of a switch, then
  read) is the program's business. `close()` drops the queued jobs, waits for the running
  one and rejects the pending promises. A device finds its bus by number and generation,
  never by a pointer: the finalizers of a run may come in any order.
- **hal** (`common/hal/hal_i2c.h`): blocking functions, never two at once on a bus (the
  module sees to it). ESP32: `ports/esp32/main/hal_i2c_esp32.cpp`, the `i2c_master` driver
  in its blocking mode (ESP_ERR_INVALID_RESPONSE -> NACK, ESP_ERR_TIMEOUT, probe's
  ESP_ERR_NOT_FOUND; a probe always runs at 100 kHz).
- **Tried on the YD-ESP32-S3** (2026-11-12, bus 0 on GPIO8 / GPIO9, nothing wired):
  without pull-ups the lines stay low: a probe gives ETIMEDOUT and a transfer ENXIO, each
  after the whole time limit (100 ms); with the chip's pull-ups (`pullUp: true`) nobody
  answers at once: probe false in about 1 ms, transfers ENXIO in 1 to 2 ms, a probe of the
  112 addresses 0x08..0x77 in 21 ms. So a bus without pull-ups reads as ETIMEDOUT on a probe.
- **Twin** (`host/twin/sim/twin_i2c.cpp`): the buses open on the board's pins but nothing is
  wired: a probe answers false, a transfer ENXIO. Tested by `tests/i2c.test.js`. Code that
  plays components on the ports of a twin is in TODO.md.

**`device/spi`** (2026-11-17; API agreed with the user, built for the ESP32 and the twin;
tried on the WT32-SC01: its screen on SPI2 at 40 MHz (80 MHz: the ST7796 shows nothing),
its touch controller on I2C; Teensy and RP2350 later):

```js
import { Spi } from "device/spi";
const bus = new Spi(2, { sclk: 12, mosi: 11, miso: 13 });             // SPI2; maxTransfer 4096
const lcd = bus.device({ cs: 10, dc: 14, frequency: 26_000_000 });    // lcd.frequency: the real one
await lcd.transaction([
    { write: [0x2a], dc: 0 }, { write: [0, 0, 0, 119] },             // command, then its data
    { delay: 10 },                                                    // µs, chip select held
    { write: [0x2c], dc: 0 }, { write: pixels },                      // DMA for big buffers
]);
const id = lcd.writeReadSync([0x04], 3);                              // blocking the JS thread
```

- **Buses, devices, transactions**: a bus is a controller (2 and 3 on the ESP32-S3: the
  names SPI2 / SPI3 of Espressif's documents; 0 and 1 belong to the flash and are EBUSY); a
  device has its chip select (or none: the program drives it), frequency, mode, bit order,
  optional DC pin and fill byte (sent while reading). A transaction is a list of segments
  (`write`, `read`, `transfer` full duplex, `delay` of at most 1000 µs), the chip select held
  from the first to the last, the DC pin set by the driver to each segment's level (default
  1 = data). `write`, `read`, `transfer`, `writeRead`, `command` (write with DC low) are
  transactions of one or two segments; each has a `Sync` version.
- **Errors** (the error rules agreed for every module; the other modules will follow them
  in a later pass): TypeError / RangeError for arguments (integers strict), ENOENT no such port, EBUSY taken, EINVAL bad
  pin, EBADF a closed bus or device, EAGAIN more than 16 transactions pending, ECANCELED the
  pending ones dropped by `close()`. A method that returns a promise never throws: every
  error rejects (a local helper `promiseOrRejection` of `spi_module.cpp`, to move into
  jsbind with the pass on every module).
- **Order and threads**: the transactions of a bus run in call order. A promise: the bytes
  are copied into the job, `hal::spi::start()` starts it, its `done` posts a message to the
  loop, the JS thread then calls `finish()`, settles the promise and starts the next one. A
  `Sync` call first waits for the started job (without the loop) and runs the queued ones,
  then runs its own on the JS thread without copying.
- **hal** (`common/hal/hal_spi.h`): `run()` blocks, `start()` / `done` / `finish()` for the
  promises. ESP32 (`ports/esp32/main/hal_spi_esp32.cpp`, `spi_master`): one worker task per
  open port ("spi2", "spi3") runs the started transactions (a `done` from the driver's
  interrupt could not post to the loop, which locks and allocates); the chip select is a
  GPIO driven by the hal (held through delays and through the pieces of a segment larger
  than `maxTransfer`); DC set in the driver's `pre_cb`; pieces of 32 bytes or less polled,
  larger ones in DMA.
- **Made segments** (2026-11-17, for `sys/draw`; not seen by JS): a segment of the hal may
  have its bytes made piece by piece just before they go out (`make`, `makeOpaque`,
  `piece`, `pieceSize` of `hal::spi::Segment`), so that a display's pixels are rendered a
  band at a time with no memory for the whole image. The ESP32 hal makes the next piece
  while the previous one goes out in DMA (`runMadeSegment`: `piece` holds two pieces, the
  driver's queue two transfers): rendering and sending overlap. Native modules queue such
  a transaction on a device the program opened with `device::queueSpiSegments`
  (`common/device/spi_module.h`), in the order of the bus like any other.
- **Speed measured on the WT32-SC01** (ESP32, JS heap in PSRAM): any call from JS to native
  code costs about 0.25 ms; `writeSync` of 2 bytes 0.25 ms, `transactionSync` 1.3 ms plus
  0.35 ms a segment (the conversion of each segment object), an array of numbers instead of
  a typed array 0.45 ms more. Hence the display writes its commands in a typed array and
  makes one native call an image.
- **Twin** (`host/twin/sim/twin_spi.cpp`): a part sits on a port and a chip select
  (`"spi": { "port", "cs" }` in `twin.parts`, `board.spi(...).attach(cs, part)` in
  `qjsx:twin`) and gets each transaction as its segments with their DC level, answering the
  read / transfer bytes; with no part a read gives 0xFF. The page has a section per open bus
  with a trace of the transactions (kinds, DC, bytes, "no part"). Tested by
  `tests/spi.test.js` and the `spiecho` part of `tests/twinparts.test.js`.
  A transaction of the twin lasts its time on the wire (2026-11-17): its bytes at the
  clock of its device plus its delays, less the time spent making and answering it; times
  under a millisecond are added up per bus. A program paces itself as on the board.

**`device/dac`** (2026-11-17; API agreed with the user, built for the ESP32 and the twin;
flashed on the WT32-SC01, output not measured yet):

```js
import { Dac } from "device/dac";
const out = new Dac(25);          // GPIO25 or 26 on the original ESP32, 17 or 18 on the S2
out.writeVoltage(1.0);            // nearest code: out.value 77 of 255 (fullScale 3.3 V)
out.write(128);                   // raw code, 0 .. 2^bits - 1, strict integer
```

- **Only two chips have one**: the original ESP32 and the S2 (8 bits). The ESP32-S3 boards,
  the Teensy 4.0 and the RP2350 have none: the hal (`ports/esp32/main/hal_dac_esp32.cpp`,
  ESP-IDF `dac_oneshot`) is compiled and the module registered only for the targets of
  `QJSX_DAC_TARGETS` (esp32, esp32s2). The full-scale voltage comes from the board:
  `board::DAC_FULL_SCALE_MV` in its `board_config.h` (required on those targets).
- **Errors**: EINVAL a pin without DAC, EBUSY open already, EBADF after `close()`,
  RangeError a value out of range or not an integer (the rules of device/spi; `strict_int.h`
  is shared by both). `close()` and the end of the program stop the output and give the pin
  back (like `Pwm`, not like `Gpio`).
- **Twin** (`host/twin/sim/twin_dac.cpp`): `"dac": { "pins", "bits", "fullScale" }` in the
  board JSON (`boards/esp32-devkitc-wroom32.json`, an ESP32-DevKitC with a WROOM-32, written
  from memory); the DAC comes first in the voltage of its pin (before a part's), parts read
  it with `pin.voltage`, the pins table shows "dac 1.66 V", the analyzer draws it as an
  analog trace. The board view has a section "DAC" of its own when the board has one (no
  part to declare): a meter per output (`host/twin/ui/src/dacpanel.ts`,
  `controls/meter.ts`: a low dial graduated in volts up to the full scale, a band of
  segments lit up to the voltage, a short needle, the pin and the voltage in digits; dimmed
  while the program does not drive the output). Tested by `tests/dac.test.js` (the pins as
  the page's server gives them; that a part reads the DAC's voltage, and that the DAC wins
  over a part's, are no longer tested: the project of the test has no part).

**`stdlib/display` and `sys/draw`** (2026-11-17; designed with the user step by step,
tried on the WT32-SC01 and its twin; guide `doc/jsmanual/.../guides/displays.md`):

```js
import { Display } from "stdlib/display";
import inter16 from "./fonts/inter16.bin" with { type: "bytes" };
const lcd = new Display({ type: "st7796", port: 2, sclk: 14, mosi: 13, cs: 15, dc: 21,
                          reset: 22, backlight: 23, rotation: 90 });
const label = lcd.font(inter16);
lcd.fillRoundRect(10, 10, 200, 60, 12, 0x203050);
lcd.text(24, 30, "Température", label, 0xffffff);
lcd.arc(240, 200, 80, -135, 135, 12, 0x30c060);     // degrees, 0 at the top, clockwise
await lcd.show();                                   // or show(x, y, width, height)
```

- **A list of commands, rendered band by band.** The drawing calls draw nothing: they write
  commands in an `Int16Array` (6 items each, a text followed by its characters, an arc and
  a rounded rectangle by 2 more items), no native call per command. `show()` copies the
  list and queues ONE made segment on the display's SPI device: the task of the bus renders
  each band (16 rows, two buffers of a band in internal RAM) just before sending it. No
  copy of the screen anywhere; the program goes on during the send and lists the next
  image. The display remembers nothing: what no command covers in the area shown takes
  `background`. One way of drawing only (immediate drawing and a canvas of the screen were
  tried and dropped: 3.6 to 4.4 images a second for 304 KB of RAM). The idea of a display
  list rendered a few rows at a time comes from Poco, the renderer of the Moddable SDK; no
  code of it is used (credited in the sources).
- **Text**: fonts are files in LVGL's binary bitmap format, made by `lv_font_conv`
  (tools/fonts, an external tool run by hand) WITHOUT compression, and imported as bytes:
  read in place, in flash on a device (`common/draw/font.{h,cpp}`: character maps of the
  four formats, 1 to 8 bits per pixel blended over the band, kerning ignored). Tabular
  digits are an option of the renderer; `textWidth()` for centering; 16 fonts a display.
- **Images** (2026-11-18, design agreed by the user): a PNG file imported with
  `with { type: "image" }` (see 4.1) is converted on the PC by `qjsx build`
  (`host/js/image.js`, `qjsx:image`: our own PNG decoder in JS, no dependency: inflate,
  chunks and their CRC, the five row filters, every color type and depth, `tRNS`;
  interlaced files refused; JPEG not done) into the renderer's format
  (`common/draw/image.{h,cpp}`, described in image.h): a header, the offset of each row (a
  band goes straight to its rows), then rows of runs of four kinds: skip (transparent),
  opaque (16-bit pixels in the display's byte order: a copy), blended (16 bits + an alpha
  of 8 bits: the smoothed edges), repeat (one pixel). The colors are always dithered
  (Floyd-Steinberg) on their way to 16 bits. `lcd.image(bytes)` gives a handle (16 a
  display), `lcd.drawImage(x, y, image)` one command (kind 5); read in place, in flash on
  a device. No scaling, no rotation. Icons of one color are meant to be an icon font
  (Font Awesome...) drawn with `text()`, each project converting its own. A logo of
  96 x 96 with smoothed edges: 13.5 KB (36 KB in RGBA).
- **Display built into the board** (2026-11-18, the M5Stack Tab5; design agreed by the
  user): `new Display({ type: "builtin", backlight: 22, rotation })`, same drawing calls.
  Layers: `common/drivers/ili9881c.{h,cpp}` (portable driver of the controller: the table
  of the Tab5's panel, taken from M5Stack's code, Apache-2.0, credited in the file; 16 bits,
  sleep out, display on), `common/drivers/pi4ioe5v6408.{h,cpp}` (the I2C expander that
  holds the panel's reset), `common/hal/hal_dsi.h` + `ports/esp32/main/hal_dsi_esp32.cpp`
  (the only P4 part: `esp_lcd` of ESP-IDF, a DSI bus, DBI for the commands, DPI video from
  one frame buffer in PSRAM, 1.8 MB), `common/board/board_screen.h` +
  `ports/esp32/boards/m5stack-tab5/board_screen.cpp` (started at boot, before any program:
  reset pulse, DSI 2 lanes at 730 Mb/s, 60 MHz, LDO 3 at 2.5 V; the I2C bus given back).
  The board's `board.cmake` sets `QJSX_BOARD_SCREEN` and lists those sources; `esp_lcd` and
  `esp_mm` are required by CHIP (esp32p4), because ESP-IDF resolves the requirements in a
  pass that does not read board.cmake. `sys/draw` has `showScreen()` and `screenSize()` in
  every firmware with it (null / ENODEV without a built-in display, so the static imports of
  `stdlib/display` stay valid): bands rendered in a small buffer as for SPI, then copied
  into the frame buffer turned (rotation) and in the chip's byte order, then the cache
  flushed. Rendered on a task of its own (2026-11-18, user): `sys/draw` class `Screen`
  (`show()` hands the frame to the task "screen", one frame at a time, EBUSY else; the end
  is posted to the loop, which settles the promise; closing, or the end of the program,
  waits for a frame being drawn: it reads the program's fonts and images). Measured on
  the Tab5, a counter of 300 x 60 shown in a loop that awaits each show: on the JS
  thread 232 images a second, JS thread 91 %; on the task 189 images a second, JS thread
  60 % (the hand-over costs about 1 ms; the JS work of a frame, about 3 ms, is the list,
  the native calls and the promise). The whole screen 116 ms (on the JS thread). Next
  ideas, not done: the P4's PPA for the rotation and the byte order, two frame buffers
  against tearing, a cheaper JS side of a frame.
- **Display of a Linux board** (2026-11-18, the STM32MP157-DK2): the same `type: "builtin"`,
  the panel taken through DRM by `qjsx agent --screen` (5.5, "A Linux board"); no
  `backlight` pin there.
- **Arcs and rounded rectangles**: smoothed edges, fixed point (coverage 0..256, distances
  24.8, 32-bit integers only: a 64-bit operation is a library call on the ESP32), work only
  where it matters (the hole of a ring skipped, square roots on the one pixel wide edges
  only, the straight parts of a rounded rectangle filled as they are). The reasons and the
  measures are written at the top of `common/draw/draw.cpp`.
- **One transaction per image** (2026-11-18, user): `sys/draw` `show()` sends the area to the
  controller (MIPI DCS 0x2A, 0x2B, 0x2C, DC low) and the pixels as ONE queued transaction;
  `stdlib/display` made 5 synchronous SPI calls per image before. Measured on the
  WT32-SC01 (a counter of 200 x 50 shown in a loop that awaits each show): 70 -> 84 images
  a second, JS thread 73 % -> 71 % (about 8.5 ms of JS per image left). Measured
  afterwards (2026-11-18): the cost is the synchronous call of
  `Display.show()`, about 7 ms whatever the area (10 x 10 or 480 x 320); `sys/draw` `show()`
  called directly returns in 2 to 3 ms; on this board a jsbind call costs 0.1 to 0.2 ms, one
  that makes an object of 4 properties about 0.5 ms (Math.abs 12 us). The 4 ms between the
  two are not explained; left there (user: the P4 is faster anyway). The load meter counts
  whole milliseconds and timer wake-ups fall on ticks: "JS %" around timers is overstated.
- **Speed on the WT32-SC01** (two gauges of 448 x 250 with text): 4.3 images
  a second at first, 15.5 after the work above; a full screen 70 ms (61 ms of wire at
  40 MHz); rendering 34 ms an image. In the twin: 21.7 images a second (its SPI takes the
  wire time, its rendering costs nothing).
- **Cost**: nothing for a board without a display: `sys/draw` is compiled only for a board
  whose `ports/esp32/boards/<board>/board.cmake` sets `QJSX_BOARD_DRAW` (the WT32-SC01;
  `idf.py -DQJSX_DRAW=ON` for a try elsewhere): +21 KB of firmware there; `stdlib/display`
  is JS, in the package only of a program that imports it; a font only in the package of a
  program that imports it.
- **Twin**: the part `st7796-320x480` and the board `wt32-sc01` (see 6.6).

**`stdlib/touch`** (2026-11-18; design agreed with the user; tried on the WT32-SC01 and the
M5Stack Tab5): the touch controller of a display, in JS over `device/i2c` and `device/gpio`.

```js
import { Touch } from "stdlib/touch";
const touch = new Touch({ type: "gt911", port: 0, sda: 31, scl: 32, interrupt: 23, display: lcd });
touch.onChange(() => {                       // a finger came, went, or moved by 'threshold'
    for (let i = 0; i < touch.count; i++) {
        const point = touch.points[i];       // { id, x, y }, coordinates of the drawing
    }
});
```

- **Controllers** (a table `TYPES` in `lib/stdlib/src/touch.js`, one entry each): `gt911`
  (Goodix: 16-bit registers, its configuration read at the opening: range of x and y,
  most points; a report = status 0x814E then 8 bytes a point, cleared by writing 0) and
  `ft6336` (FocalTech: register 2 the number of points, 6 bytes a point, at most 2).
- **Reads** (user: not at full speed): with the interrupt pin, nothing is read while nobody
  touches; its falling edge starts the reads. While a finger is down, one read every
  1000 / `rate` ms at most (33 a second by default, set at the opening), whatever the
  controller's ~100 reports a second; without the pin, polled at that rate. A change is
  reported when a finger comes or goes or moves by `threshold` pixels (2 by default).
- **No allocation per move** (user): `points` is made once (maxPoints objects updated in
  place), `onChange()` has no argument, the points of a read go through an `Int32Array`
  made once. `device/i2c` is not changed (user): each read makes its `Uint8Array` and its
  promise, freed at once by the reference count.
- **Coordinates**: those of the drawing of `display` (its width, height and rotation), or
  of `width` / `height` / `rotation`; the controller's raw ones scaled to the panel (the
  GT911's configured range; the FT6336 gives pixels of the panel), then turned as the
  display. `swapXY`, `mirrorX`, `mirrorY` (user, 2026-11-18) undo how the touch panel is
  mounted on its display, applied first (a setting of the board, not of the controller);
  neither the WT32-SC01 nor the Tab5 needs them.
- **The GT911 of the Tab5** answers on I2C without its start sequence but has then no
  configuration and reports nothing: `ports/esp32/boards/m5stack-tab5/board_screen.cpp`
  plays it at boot with the panel's reset (reset pin 5 of the expander 0x43 low, interrupt
  G23 driven high to keep the address 0x14, reset released, INT low 50 ms, INT given back),
  so the program only reads it. Its configuration there: 720 x 1280, 10 points, falling edge.
- **Measured**: on the WT32-SC01 30 changes a second while a finger draws; a drawing
  program that lists every dot it ever drew at each move slows down as the drawing grows
  (a disc costs about 0.2 ms of JS there): list only what falls in the area shown.
- **Type `"builtin"`** (2026-11-18, the STM32MP157-DK2 under Linux): the touch panel the
  board's system reads itself, `new Touch({ type: "builtin", display: lcd })`: no bus, no
  address, no pin. `common/board/board_screen.h` gained `touchInfo()` (most points, range
  of x and y at rotation 0; false on a board that reads none, as the Tab5, whose program
  reads the GT911), `touchWatch(changed, context)` (called at each new report, any thread)
  and `touchRead(points, most)` (the last report, -1 when none came since the last call).
  `sys/draw` has the class `TouchPanel` over them (`maxPoints`, `rangeX`, `rangeY`,
  `onChange(callback | null)`, `read(Int32Array)`, `close()`; one at a time; ENODEV
  without such a panel; a callback set keeps the program running). In `touch.js` the
  entry `builtin` of `TYPES` is null: the constructor makes the `TouchPanel` instead of
  opening a bus, each report starts a read as an interrupt pin does, and the read takes
  `panel.read(scratch)` instead of an I2C transfer; rate, threshold, coordinates and
  `points` are the same code.
- **Twin**: the parts `ft6336` and `gt911` (see 6.6).

**`stdlib/ui`** (2026-12-07; design agreed with the user the same day, TODO.md "Framework
d'interface"; tried in the twin of the Open Nextion 3.5 and on the board): a user
interface framework in JS (`lib/stdlib/src/ui.js`) over `stdlib/display` and
`stdlib/touch`, which it receives (it imports neither: only `stdlib/scroll` for
`Momentum` and its two icon fonts). The ideas come from LVGL (persistent objects, parts
and states, styles resolved on a change of state), the names from the web and React
Native; no code of them.

Its code is in parts (user, 2026-12-09: one file of 3 600 lines was too long to read),
each a module of the library with its typing next to it: `lib/stdlib/src/ui/base.js`
(states, rule selectors and their order `nextRuleOrder()`, rectangles), `theme.js`
(`Theme`, `defaultTheme`), `component.js` (`Component`, styles, layout, `VBox`, `HBox`),
`screen.js` (`Ui` and its `Painter`), `controls.js` (`Label`, `Button`, `Switch`,
`Checkbox`, `Slider`, `Image`, `Canvas`, `AppBar`), `list.js`, `tabs.js`. `ui.js` (the
module `stdlib/ui`, the one programs import) only re-exports the public names, by name
(not `export *`: `base` exports what the parts share, which is not public); `ui.d.ts`
likewise (`export { ... } from`, `export type { ... } from`). The parts' typings mark
what is not public `@internal` and carry no `@compatibility` (they are not in the
manual: TypeDoc documents the re-exported names on the page of `stdlib/ui`).
`Component` calls the `Ui` through `this._ui` without importing `screen`: no cycle. Cost
measured on the Open Nextion (`tools/bench/uibench`): the same speed, the JS heap
+8.3 KB (458 536 -> 466 872 bytes, 7 modules more), the package +18 KB.

- **Tree and pages**: `Component` (box, children, states as bits: active 1, checked 2,
  disabled 4), `VBox` / `HBox`, `Label`, `Button`, `Switch` / `Checkbox` (a private
  `Toggle`), `Slider`, `List` (rows drawn from data, no component per row), `Image`,
  `Tabs` (a bar drawn by itself, the chosen content its only child, made by a function
  when chosen and freed when another is), `Canvas`, `AppBar` (an `HBox`: back `Button`
  of class `text`, title `Label` with `flex: 1`, actions). `Ui` keeps a stack of pages
  (`show`, `push`, `pop`); a covered page is detached (`_ui` null: it invalidates
  nothing); a page given as a function is made again each time it is shown. One `Ui` per
  `Display` (a WeakSet).
- **Styles**: rules `{ type, classes, states, part, props, order }` parsed from selectors
  `Type.class:state::part:state` (the states before and after the part add up). The
  theme indexes them by type name; a component takes those of the names of its class
  chain (`constructor.name` up to `Component`: a subclass takes its parent's styles) and
  its local rules (`addStyle`, then the `style` option, always last). Resolution: the
  defaults, the `static defaults` of the classes (base first: `HBox` row), the rules that
  apply sorted by (number of states, order), color roles (strings) turned into colors,
  `color` / `font` inherited (a part from its component's main part, the main part from
  the parent's, the root from the theme), the padding as four sides and the insets
  (padding + border). Cached per (part, states), dropped for the subtree when a state, a
  class or a rule changes, and for everything when the theme's `version` changes. The
  cache makes no string (2026-12-09): a `Map` part -> table of 8 (states are 0 to 7, the
  table filled with null so that QuickJS keeps it a fast array), and the main part in the
  states asked last in a field of its own, returned first (most calls). Measured on the
  Open Nextion (`tools/bench/uibench`, a page of 77 components): `_style` 21-24 % of the
  JS thread -> 5-6 %; an image with a layout of the page 343-356 -> 254 ms, an image of a
  scrolling VBox 125 -> 101 ms. The
  theme describes its styles by component NAME, so importing it pulls no class (pruning
  of unused declarations, 4.5).
- **Layout**: one pass from the page at each image that needs it; `_measure` (kept for the
  pass and the room given) then `_layout`. Flexbox: lines (`flexWrap`), lengths (a `flex`
  child from 0, the room left shared by flex, rounded so that the shares add up; no
  shrink), `justifyContent`, `alignItems` / `alignSelf` (stretch unless sized that way),
  `position: "absolute"` in the box without border, percentages of the parent's content.
  A box that changes adds its former and its new place to the areas to draw.
- **Scrolling**: a container with `overflowX / Y: "scroll"` has a content size (from its
  layout; a `List`'s from its rows); `scrollTo` moves the boxes of its subtree
  (`_shiftBoxes`, no layout) and draws its box again; a later layout places the children
  moved by the scroll. Scroll bars (part `scrollbar`) only while a finger or a momentum
  moves it.
- **Finger**: at the press, the deepest shown component under it (a component that clips
  hides its children outside it), then the first of it and its parents, enabled, whose
  `onPointerDown(event)` returns true takes it (by default: one with `onClick`, state
  active). `touchAction: "none"` (the theme's `Slider`) keeps it at once; otherwise past 8
  pixels the first of the target and its parents that can scroll in the main direction
  of the move takes it (`onPointerCancel` to the owner) and follows it; `Momentum` of
  `stdlib/scroll` when it lifts fast. A press that stops a momentum goes to nobody (no
  click). Events `{ target, offsetX, offsetY, clientX, clientY }`.
- **Images**: an image only when something changed, at most `maxFps` (30) a second;
  animations (`_animate`, `_tick(now)`: the knob of a `Switch` slides in 120 ms); the
  layout when asked; the changed areas merged (overlapping, or a union at most 1.25 times
  their surfaces; at most 4, the two that grow the least merged beyond); for each area the
  components that meet it are added to the display list (a clip command only when it
  differs; a component that clips cuts its children to its inner box), then `await
  show(area)`; refused (another image going out): the list cleared, the area kept for the
  next image. A full list is told once on the console.
- **Drawing**: `draw(ctx)` of each component with a `Painter` made once: `display`,
  `box`, `style(part, states)`, `fillBox` (background with rounded corners, border inside
  by `roundRect`), `text`, `textWidth` (cached, 256 entries: a native call each),
  `textTop` (capitals centered), `icon` / `iconWidth` (the icon font closest to the size
  of the style's font), `clip`. A `Canvas` sets the origin of the display to its inner
  box; a curve goes in one `Display.polyline()` (command `KIND_POLYLINE` 7 of `sys/draw`:
  offset, number of points, then x, y of each, 2 items a point against 6 per line).
- **Density** (user, 2026-12-07: the switches of the Tab5, 3.8 mm high, could not be
  touched): the default theme is a function `styles(scale)` called ONCE when the Ui starts
  (`Theme._prepare(display.ppi)`), its sizes in points of 1/160 inch multiplied by `scale
  = ppi / 160` (the theme's `ppi`, else `Display.ppi`, else 160); its rules come before
  every rule of the program (order from `-MAX_SAFE_INTEGER`). The drag threshold and the
  scroll bars are scaled the same way; a program's sizes stay pixels. No work per image.
  `Display.ppi`: option `ppi`, else the board's display built in (`board::Screen.ppi`:
  Tab5 294, Waveshare 210; the twin of the Tab5 has it from `"ppi"` of its screen part),
  else `TYPES` (st7796: 165, a 3.5" glass), else 160.
- **Each component cut to its own box** (user, 2026-12-07: a value too wide for its label
  left pieces of the old text on the buttons beside it, which nothing erased): the
  painter sets the clip to the component's box (inside its parent's limit) before its
  `draw()`; the Slider's travel keeps the pressed thumb (larger) inside its box.
- **No layout for a content of the same size** (2026-12-07): a text or an icon that
  changes calls `_contentChanged()`, which measures the component again in the room
  of the last layout; the same size only draws it again. Measured on the Open Nextion
  with a thermostat demo whose slider moves (its value in a Label): 173 -> 83 ms an
  image, the JS besides drawing 110 -> 27 ms (a layout of the page at each new text).
  `Component.invalidate(area)` draws again only a part of a large component.
- **Layout from a change** (user, 2026-12-09, "K"): a change (`_changed()`: a text, a
  child added or removed, `items`; from the PARENT for what places the component:
  `hidden`, a state, a class or a style, `#placementChanged()`) puts the component in the
  Ui's `#changed` set; the next image lays out from each one (`#layoutChanged()`), not
  the whole page (only `show` / `push` / `pop` do, `_pass + 1`). The limit
  (`_layoutLimit()`): from the component, each one is measured again in the room of its
  last measure (the room its parent placed it with: a measure is kept per component,
  the last one of the pass); while its size changes, its parent is looked at, and when
  the parent places it by that size (`_placesBySize()`: a length along the line unless
  the child has flex, a length across unless stretched and within the line; an absolute
  or hidden child, wrapped lines: always) the limit goes up to the parent. The walk
  stops at the first size that does not change, unless that component's size depends on
  its room (a '%' size or wrapped lines, in it or in a child of its flow: user's rule),
  or at the page. The limit is laid out again in its own box; the measures of the rest
  of the page stay in cache (same pass); a change of style drops the measures of the
  subtree (a font may change). `Tabs` places its content by its room
  (`_placesBySize()` false). Checked by `tests/ui.test.js` (4b: after each kind of
  change, the boxes equal those of a layout of the whole page). Measured on the Open
  Nextion (`tools/bench/uibench`, 77 components): an image after a text of another
  width 180-260 -> 32 ms, after a pressed button 254 -> 32 ms. Not done (user: when a
  program needs it): leaving out a limit that lies under another limit of the same
  image (today both are laid out, the lower one for nothing).
- **Two images** (user, 2026-12-07: tearing seen on the Tab5, vertical lines on the knob
  of a gauge and on large digits): with one frame buffer the DSI DMA scans the image while
  the render task writes it (and the cache writes it back in any order). `new
  Display({ type: "builtin", buffers: 2 })` -> `new Screen(2)` -> `board::setScreenImages`
  -> `dsiscreen::setImages`, which starts the WHOLE link again as at power on:
  `hal::dsi::close()` (video, command channel, bus deleted; the PHY regulator kept),
  `open()` (making the bus resets the DSI peripheral), the controller reset by command
  (`ili9881c::reset`, 0x01) and set up again, `startVideo(2)` (`num_fbs` 2), about 300 ms
  black. Stopping the video alone (deleting the DPI panel) cut the DMA and the DSI bridge
  in the middle of a frame: an "underrun" printed at each start of a program, and the
  panel showed every later image shifted by about 50 pixels (user, 2026-12-07; esp_lcd
  says an underrun cannot be recovered). Each
  `Screen.show` takes several areas (Int32Array, at most 8) and ends with ONE
  `hal::dsi::present`: the areas written back, the image drawn chosen for the next frame
  (`esp_lcd_panel_draw_bitmap` with a pointer into a frame buffer copies nothing),
  `on_frame_buf_complete` waited for (an interrupt in IRAM, at most a frame), then the
  areas copied into the other image, which becomes the one drawn into
  (`ports/esp32/main/dsi_screen.h`, shared by the two P4 boards). The Ui paints all its
  areas in one list (a component that meets none is skipped) and shows them in one
  `display.show(areas)`: one wait per image, not per area. An SPI display shows the areas
  one after the other (its controller has its own memory).
- **Icons**: Phosphor 2.1.2 bold (MIT), 10 icons, 4 bits, `ui-icons16.bin` (744 bytes)
  and `ui-icons24.bin` (1412 bytes) made by `tools/fonts/make-stdlib-fonts.sh`.
- **Measured** on the Open Nextion 3.5 (ESP32-S3, PSRAM): JS
  thread about 3 % at rest (the touch polled), JS heap 360 to 390 KB with the demo's
  three tabs (195 KB for the hand-drawn settings demo of `stdlib/scroll`): a board
  without PSRAM is still to measure. Its bytecode is 36 KB, read in place.
- **Tests**: `tests/ui.test.js` (82 checks, a display and a touch played in JS), the
  polyline in `tests/clip.test.js`; guide `doc/jsmanual/.../guides/ui.md`.

**`device/serial` on the UARTs of a board** (2026-11-12; design agreed with the user, built
for the ESP32 and the twin; not tried on a board, nothing wired; RP2350 later):

```js
import { list, Serial } from "device/serial";
list();                                                    // [1, 2]: the free UARTs
const reader = new Serial(2, { baudRate: 115200, tx: 38, rx: 37 });
reader.onData(bytes => { ... });                           // one block per burst received
reader.write("text or bytes");                             // synchronous
reader.port();                                             // 2 ("COM3" on the PC)
```

- **One class for the PC and the boards**: the port is a system name on the PC, the number
  of a UART on a board. Options: `baudRate` (115200), `dataBits` (8; 5 to 8), `parity`
  (`"none"`, `"even"`, `"odd"`), `stopBits` (1 or 2); on the PC `flowControl` (`"none"`,
  `"rts-cts"`); on a board the pins `tx`, `rx` (one at least) and `rts` with `cts` (the
  flow control). A pin not given is not wired. A pin on the PC, or `flowControl` on a
  board, is a TypeError. `port()` replaced `path()`.
- **Errors**: the UART of the agent's link (UART0 on the ESP32: its driver is installed)
  and a UART open already give EBUSY, a UART the chip does not have ENOENT, settings
  refused EINVAL. A port is freed at the end of the program; a new program can open it at
  once (`open` waits up to 300 ms for a UART still being closed by the reader thread of the
  previous one).
- **One module, three drivers**: `common/device/serial_module.cpp` (the class, a reader
  thread per open port, the state shared with it reference counted) over a driver,
  `common/hal/hal_serial.h`: a table of functions chosen when the process starts
  (`setSerialDriver`), not free functions, because the qjsx executable holds both the
  ports of the PC and, in a twin, the UARTs of the board. Drivers:
  `host/platform/serial_host.cpp` (the PC; the system code of the former host module),
  `ports/esp32/main/hal_serial_esp32.cpp`, `host/twin/sim/twin_uart.cpp` (section 6.6).
- **ESP32**: the `uart` driver of ESP-IDF with its event queue: the driver reports bytes
  when the line has been quiet for 10 characters (0.87 ms at 115200, 10.4 ms at 9600) or
  when 120 bytes are in its FIFO, so a burst usually arrives in one block; an overflow of
  its 2 KB buffer drops the bytes (said on the console). A closed UART gives its pins back
  as plain GPIO (`gpio_reset_pin`). `qjsx.bin` of the YD-ESP32-S3 with it: 0xdf000 bytes.
- **Twin**: each UART is a TCP port and a panel of the page (section 6.6), tested by
  `tests/serial.test.js`.
- **Speed of an open port** (2026-11-19, user: needed on his boards): `setBaudRate(baudRate)`
  (300 to 4000000) on the PC, the ESP32 and the twin; what was written before goes out
  at its speed (the call waits), then the new one applies; EINVAL when the port cannot
  take it, EBADF on a closed port. `Driver::setBaudRate` of `hal_serial.h`: Windows
  `FlushFileBuffers` then `SetCommState`, POSIX `tcsetattr(TCSADRAIN)`, ESP32
  `uart_wait_tx_done` then `uart_set_baudrate`; the twin keeps it in the UART's settings
  (the page, a wired port of the PC). Not tried on a UART of a board.
  On Windows, setting the state of a port also sets DTR and RTS to what that state says
  they are at the opening: `setBaudRate` writes them as `setSignals` last made them (a
  board held in its loader by these lines was restarted by the change of speed: the
  flasher lost its loader right after `CHANGE_BAUDRATE`, on a port whose stored state
  differed from the lines).
- **DTR and RTS of a port of the PC** (2026-11-19, for the flashers of the tool):
  `setSignals({ dtr, rts })`, each line true, false or left out; a TypeError on a board
  and in a twin (`Driver::setSignals` is nullptr there), EINVAL for `rts` on a port
  opened with flow control, EBADF on a closed port. Windows: `EscapeCommFunction`, RTS
  first, then DTR sent again even unchanged: the driver of the USB serial ports
  (usbser.sys: the USB Serial/JTAG of an ESP32) tells the device the state of the lines
  only when DTR is set (found on the Waveshare ESP32-P4: a reset by RTS alone did
  nothing; with DTR sent again the board restarts and its boot log arrives). POSIX: one
  `TIOCMSET` for both lines (built for Linux Arm, not tried).

**`device/pwm`** (2026-11-13; design agreed with the user, built for the ESP32 and the twin;
verified on the YD-ESP32-S3 with an oscilloscope by the user the same day; i.MX RT1062 on
2026-11-16, below; RP2350 later):

```js
import { Pwm } from "device/pwm";
const led = new Pwm(5, { frequency: 1000, duty: 0, invert: false });
led.setDuty(0.25);          // duty cycle, 0 to 1 (0 and 1: really off, really on)
led.setFrequency(50);       // Hz; the duty cycle is kept
led.setPulseWidth(1500);    // µs active per period (servos), as a duty cycle
led.duty; led.frequency;    // what the hardware does (rounded)
led.bits;                   // resolution of the duty cycle
led.close();
```

- **Values**: the duty cycle is the share of a period the output is active (high, low when
  `invert`), 0 to 1, independent of the resolution and of the chip (user); the
  resolution is the highest the frequency allows, chosen by the hal; `duty` and
  `frequency` give what the hardware really does. Everything is synchronous. A fade
  (`fade(duty, ms)`) and `stdlib/servo` are for later.
- **Errors**: a RangeError for a duty cycle out of 0 to 1 or a pulse longer than the
  period; `EINVAL` for a pin without output or a frequency out of reach; `EBUSY` for a pin
  that is an output already, or no output or timer free for that frequency. Outputs may
  share a timer, hence a frequency (ESP32: 4 timers for 8 outputs; RP2350: the two
  outputs of a slice): a frequency no timer can take is an error, never a change of the
  other outputs (user).
- **End**: `close()`, and the end of the program (the finalizer), stop the output: the pin
  stays driven at its idle level (0, or 1 inverted), the timer is freed (user: a motor
  must not keep running). Different from `device/gpio`, whose outputs keep their state.
- **hal** (`common/hal/hal_pwm.h`): `open(pin, frequency, duty, invert)`, `close`,
  `setFrequency` (the duty cycle kept, on the new resolution), `setDuty`; each says what
  the output does (`Output`: frequency, duty, bits). `common/hal/pwm_timers.h`: the model
  of the LEDC of the ESP32 (a counter of 2^bits steps, a fractional divider of the clock
  with 8 bits of fraction and 10 of integer, timers shared by frequency), shared by its hal
  and by the twin, so that the twin rounds and refuses exactly as the board.
- **ESP32** (`ports/esp32/main/hal_pwm_esp32.cpp`): LEDC, low speed mode, the APB clock (80
  MHz); 8 channels on any output pin through the GPIO matrix, 4 timers, 14 bits at most on
  the S3 (14 bits at 1 kHz, 11 at 20 kHz, 1 at 40 MHz; under about 5 Hz out of reach);
  inverted by the matrix; closed, the channel stops at its idle level, then the pin
  becomes a plain GPIO output at that level.
- **i.MX RT1062** (`ports/imxrt1062/main/hal_pwm_imxrt1062.cpp`, table
  `boards/teensy40/board_pwm.h`: 31 pins on FlexPWM or QuadTimer; tried on the Teensy 4.0,
  not measured with an oscilloscope): the 150 MHz IPG clock divided by 2^0..7, a 16-bit
  count (about 18 Hz to 40 MHz), whole ticks of duty cycle (15 bits at 1 kHz); a FlexPWM
  submodule has one frequency for its outputs (another one: EBUSY). On a QuadTimer a duty
  cycle of exactly 0 or 1 makes the pin a GPIO at that level.
- **Twin**: the board's `"pwm"` section (section 6.6), tested by `tests/pwm.test.js`
  (rounding, limits of the S3, the pins on the page, the levels once stopped).

**Naming rule:**

- when a function behaves exactly like Node's, it has Node's name
  (`fs.readFileSync`, `path.join`, `process.argv`…);
- otherwise, short names of the project's own, following the async rules of 5.2 (callbacks
  for events, promises for operations).

### 5.5 Device ports

> **Status: ESP32-S3 done on 2026-11-11** (ESP-IDF v6.1, 700 KB firmware, with no
> JS at all), flashed and tried on the YD board: agent over UART0, deployment and execution in place,
> debugger 52/52 then (72/72 since), program using `.qjslib` libraries. Since then: the
> hardware modules, `/data` on LittleFS, `device/board`, random numbers (5.4); boards
> YD-ESP32-S3, ESP32-S3-DevKitC-1 N8R8 and a client board without PSRAM.
> RP2350: written on 2026-11-11 (pico-sdk 2.3.1, FreeRTOS SMP V11.3.3, 740 KB firmware), builds,
> flashed and tried on the board on 2026-11-12: deploy and run in place, 4 MB buffer in PSRAM, debugger 72/72, proxy 30/30, cdp 53/53. JS is slow there for now (a loop of 10^6 simple turns: 4 s; 20,000 small
> objects: 3 s), to measure against the ESP32-S3 and to understand (see below).
> On 2026-11-17 it builds again and a hang after a few uploads was fixed (below); debugger
> 72/72, proxy 33/33, cdp 53/53, 24 uploads in a row. Not done there: `device/board`,
> `/data`.
> i.MX RT1062 (Teensy 4.0): written and tried on the board on 2026-11-16 (MCUXpresso SDK
> 26.06 LTS, FreeRTOS, 690 KB firmware): debugger 72/72, proxy 33/33, cdp 53/53;
> `device/gpio`, `device/board`, `device/pwm` (below).
> Linux board (STM32MP157-DK2): on 2026-11-18 the tool cross-built for Arm Linux runs
> there as `qjsx agent`, with the board's display (DRM) and touch panel (input device);
> debugger 72/72, proxy 33/33, cdp 53/53 over TCP ("A Linux board", below).
> ESP32-C6, the first chip with one core: on 2026-11-20 on a custom board, debugger
> 72/72, proxy 33/33, cdp 53/53 ("ESP32-C6", below).

One firmware per board, generic: everything the chip can do, flashed once; the
programs then arrive as packages. Each port provides three things around the common code,
identical on every board (`agent::runDevice()`):

| Part | Role | ESP32 | RP2350 | i.MX RT1062 |
|---|---|---|---|---|
| `ports/cmake/qjsx.cmake` | common sources (engine without compiler, runtime, agent), engine options | shared | shared | shared |
| `platform.h` | clock, fatal stop, tasks, locks, signal, periodic pause of the JS thread | `ports/freertos/` (locks, signal, `sleepMs`, `yieldIfDue`) + `platform_esp32.cpp` (`esp_timer`, `esp_system_abort`, pinned tasks) | `ports/freertos/` + `platform_rp2350.cpp` (`time_us_64`, watchdog reboot, `xTaskCreateAffinitySet`) | `ports/freertos/` + `platform_imxrt1062.cpp` |
| `board.h` | identity, JS heap, JS stack, package storage, links, console | `board_esp32.cpp` | `board_rp2350.cpp`, `psram_rp2350.cpp` | `board_imxrt1062.cpp`, `flash_imxrt1062.cpp`, `usb_serial_imxrt1062.cpp` |
| entry point | creates the JS task, which calls `agent::runDevice()` | `main.cpp` (task on core 1 of a chip with two cores, on core 0 of a chip with one, `JS_TASK_STACK` of the board) | `main.cpp` (task on core 1) | `main.cpp` (single core) |

**One description per board.** `ports/esp32` serves every ESP32 board; what changes from one
board to another is in `boards/<board>/`: `sdkconfig.board` (chip, flash size, table from
`partitions/`, PSRAM mode), `board_config.h` (name, `JS_TASK_STACK`, `DAC_FULL_SCALE_MV`) and,
optionally, `board.cmake`: what the firmware adds for that board (2026-11-17:
`QJSX_BOARD_DRAW` compiles `sys/draw` for a board with a display, the WT32-SC01). The
board is chosen at build time (`QJSX_BOARD`), each one in its `build-<board>` folder. The partition
tables go by flash size (4, 8, 16 MB), not by board.

**The link of the agent is the console of the board** (2026-11-18): UART0 on the boards with
a USB-serial bridge, or the chip's USB Serial/JTAG when the board's `sdkconfig.board` puts
the console there (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG`; `board_esp32.cpp` picks the
driver from it). First used by the **M5Stack Tab5** (`boards/m5stack-tab5/`): ESP32-P4
(RISC-V, two cores, chip revision v1.0, `CONFIG_ESP32P4_SELECTS_REV_LESS_V3`, 360 MHz),
16 MB of flash, 32 MB of PSRAM; its USB-C port reaches the P4's USB Serial/JTAG with no
bridge (UART0 only goes to the M5-Bus). A write the host does not read is dropped after
100 ms. On the P4, LEDC (`device/pwm`) takes the PLL's 80 MHz division (no APB clock
there): not measured yet. Tried 2026-11-18: debugger 72/72, proxy 33/33, cdp 53/53,
`qjsx device reset` (the COM port comes back). Not done there: its MIPI-DSI display, its
radio (an ESP32-C6 on SDIO), its I2C expanders (power, resets), a twin. After `idf.py
flash` the chip may stay in download mode (`boot:0x204`): a short press on its
Reset/Boot button starts it.

**Waveshare ESP32-P4-Module-DEV-KIT with its 7-DSI-TOUCH-A** (2026-11-19,
`boards/waveshare-p4-module-7a/`; the firmware depends on the display, hence the name):
the same chip as the Tab5 (ESP32-P4 revision v1.0 as esptool reads it, 16 MB of flash,
32 MB of PSRAM), the same `sdkconfig.board` but its comments. Two USB-C ports: "USB" is
the P4's USB Serial/JTAG, the agent's link; "USB TO UART" is a CH343P on UART0 (GPIO37 /
38), not used. The factory firmware was read back before the first flash
(`esptool read-flash`, 16 MB). Tried: debugger 72/72, proxy 33/33, cdp 53/53.

- *Display*: a 7" panel of 720 x 1280 with an ILI9881C on a ribbon cable that carries the
  DSI lanes and the board's I2C bus (SDA GPIO7, SCL GPIO8, pulled up on the board), nothing
  else: no reset pin, no backlight pin. `common/drivers/ili9881c.cpp` gained the table of
  that panel (`WAVESHARE_7_DSI_TOUCH_A`: the values of Waveshare's driver, Apache-2.0,
  credited in the file; written by a script from their source, 197 commands). The board's
  `board_screen.cpp` powers the panel through a circuit of the display at I2C 0x45
  (register 0x95 = 0x11 then 0x17, Waveshare's values: the registers are not documented;
  register 0x96, the backlight, 0), opens the link (2 lanes
  at 1000 Mb/s, pixel clock 80 MHz, porches H 239 / 50 / 33, V 20 / 30 / 2: about 57
  images a second; LDO 3 at 2.5 V), resets the controller by its command (0x01), then
  `ili9881c::start()`, then, as the LAST step, sets the backlight to full (user,
  2026-11-19): the panel stays dark during its whole set-up, about a second and a half
  (it was lit from the power on before), and a program finds the light on, as before; a
  display that fails to start stays dark. Kept from the Tab5: 16 bits a pixel
  (Waveshare's table asks the controller for 24). Measured: the whole screen 91 ms, an area of 300 x 60 2.6 ms.
- *Backlight*: the program writes register 0x96 of the circuit at 0x45 itself (0 to 255)
  with `device/i2c`; `Display` gets no `backlight` pin.
- *Touch*: a GT9271 at 0x5D on the same bus, read by `stdlib/touch` as a `gt911` (`address:
  0x5d`, the bus shared with the backlight: `bus`), without interrupt pin (polled, 33
  reads a second; no measurable load of the JS thread at rest); the fingers land where
  drawn (rotation 90). One read of its report (81 bytes at 400 kHz): 2.1 ms.
- *On the bus*: 0x18 (the ES8311 audio codec), 0x45, 0x5D.
- Not done: the radio (ESP32-C6 on SDIO), audio, Ethernet, SD card, a twin. Demos:
  an I2C scan with a test image, the Tab5's demo.

**ESP32-C6** (2026-11-20, a custom board whose folder is kept out of the repository):
ESP32-C6FH4 revision v0.2 as esptool reads it (one RISC-V core at 160 MHz, plus a
low-power core not used; 512 KB of SRAM, no PSRAM; 4 MB of flash in the package), the
agent's link on its USB Serial/JTAG (USB on GPIO12 / 13). The first chip with ONE core:
the JS task goes on core 0 (`JS_TASK_CORE`, `board_esp32.h`, from
`CONFIG_FREERTOS_UNICORE`; it was always core 1), which it shares with the I/O tasks and
those of ESP-IDF (FreeRTOS shares the time between the tasks of one priority, as on the
Teensy). Nothing else changed: the board's `sdkconfig.board` sets the chip, 160 MHz (the
most the C6 runs at) and the console; the modules follow the chip (no `device/usb`, no
`device/dac`); ADC1 = GPIO0 to 6, SPI2 only. Firmware 1.13 MB (`partitions/4MB.csv`, 56 %
of the factory slot free); `qjsx flash` found the chip (id 13) and wrote it in 7 s at
921600 bauds. Tried: debugger 72/72, proxy 33/33, cdp 53/53. Measured:
- *RAM*: 381.9 KB free before the first program (largest block 360 KB); then a JS region
  of 344 KB (the ESP32-S3 board without PSRAM: 232 KB), the firmware keeping 34.7 KB
  free (30.5 KB at the lowest);
- *JS stack* of 32 KB: 82 nested calls, 70 with locals, 470 levels of `JSON.parse`;
- *speed*, flash in DIO then in QIO (`CONFIG_ESPTOOLPY_FLASHMODE_QIO` in the board's
  `sdkconfig.board`, same day; the bootloader switches the flash to four lines, the
  image header stays DIO): allocations (ms): objects 1022 -> 1013, strings 620 ->
  620, arrays 561 -> 561, properties 359 -> 331, json 2677 -> 1889, closures 441 -> 441,
  compute 2120 -> 2120; `await null` 3.3 us both; an awaited `setTimeout(0)` 114 -> 104
  us. QIO only helps what misses the
  cache (json -29 %); the S3 gained about x1.6 with it. Debugger 72/72 again in QIO. The
  figures of the S3 board without PSRAM (2056 / 444 / 354 / 600 / 3173 / 553 / 1263)
  date from 2026-11-16, before engine changes R, V, W and X: not comparable as they are.
- *twin* (same day): a board JSON of its own, kept out of the repository too (`"pins":
  31`, 2 UARTs and no `linkUart`: the link is the USB; ADC1 GPIO0 to 6; LEDC 6 outputs,
  4 timers, 80 MHz, 20 bits; SPI port 2 only; a RESET button). Debugger 72/72, proxy
  33/33, cdp 53/53 against it; a probe gives the same answers on the
  twin and on the board (UARTs [0, 1], ADC on GPIO7 EINVAL, SPI port 3 ENOENT, the 7th
  PWM output EBUSY, 16 bits at 1 kHz). Its 1 I2C bus and 2 RMT channels come from the
  `"i2c"` and `"rmt"` sections of its JSON, made for it (6.6).
- *RAM*: the static RAM of the firmware is 78 KB, 57.7 KB of it code ESP-IDF keeps in
  internal RAM (IRAM: what must run while the flash cache is off, during a flash write);
  on the C6 that is the same SRAM as the heap, so every byte moved back to flash is RAM
  for the JS region or the firmware. Measured per file (`idf.py size-files`): the flash
  driver ~12 KB, the SPI master interrupt ~9 KB, the RTC clock / time functions ~5 KB
  (sleep only), ringbuf, RMT, libc locks, heap, I2C ~10 KB. Tried first (user, same
  day): `CONFIG_SPI_FLASH_ROM_IMPL=y` in the board's `sdkconfig.board`, the flash driver
  of the chip's ROM: static RAM 78.2 -> 65.1 KB, firmware 1.13 -> 1.12 MB; JS region 344
  -> 352 KB and, the LED demo running, firmware free RAM 17.6 -> 30.2 KB (more than the
  static gain: not explained without the memory map); speed unchanged (allocfull within
  2 %, `await null` 3.3 us); 3 rounds of 20 files of 6 KB written / read / renamed /
  removed by a program, a 58.6 KB file through the agent read back the same after a
  reset, debugger 72/72 five times out of six (one failure right after a reset, its
  message lost, not reproduced), proxy 33/33, cdp 53/53. ESP-IDF warns that the ROM
  driver lacks the newest flash features and chips. Read in ESP-IDF v6.1 (user asked):
  with it, the flash auto suspend (`SPI_FLASH_AUTO_SUSPEND`, off by default; its Kconfig
  says suspend is defective on the C6 up to v0.2) and the read-back check of each write
  (`SPI_FLASH_VERIFY_WRITE`, off by default) are impossible; flashes of 32 MB and more are
  refused; the ROM's mmap maps data only (qjsx maps data); erase / write / chip drivers
  are the ROM's, wrapped by ESP-IDF for the bugs it knows (bounds of a region, the flags
  of the start of an operation); what ESP-IDF fixed in its generic chip driver since the
  ROM cannot be listed from the sources. Then (b) `# CONFIG_SPI_MASTER_ISR_IN_IRAM is not
  set` (the SPI master interrupt and the bus lock functions it selects): static RAM 65.1
  -> 57.4 KB, JS region 352 -> 360 KB; tried with 200 transactions of 4 KB in DMA started
  just before a LittleFS write of 6 KB (the only moment the change matters: the flash
  cache is off and the interrupt waits), reading the board's external SPI flash: no byte
  different; debugger 72/72, proxy 33/33, cdp 53/53, `await null` 3.3 us. (c), the RTC
  clock and time functions, cannot leave the IRAM: `ESP_HW_SUPPORT_FUNC_IN_IRAM`, an
  option that cannot be set, selects them unless the flash auto suspend is on (not with
  the ROM driver). Total: static RAM 78.2 -> 57.4 KB, JS region 344 -> 360 KB. The other
  options: not tried.
Not done: the radio.

**The RP2350 port** (`ports/rp2350/`, 2026-11-11; built by `tools/pico.ps1` with the
toolchain installed in `C:\tools\pico`: Arm GNU Toolchain 15.2, pico-sdk 2.3.1, FreeRTOS-Kernel
V11.3.3 and its `RP2350_ARM_NTZ` port, ninja, picotool):

- *Cores and tasks.* FreeRTOS SMP on both Cortex-M33 cores; the JS task (48 KB) is pinned to
  core 1, the USB stack and the reader of the link run on core 0.
- *Link.* The chip's own USB port, as a CDC serial port (the pico-sdk's `stdio_usb`), which
  also carries the console, as UART0 does on the ESP32: frames go out in one
  `stdio_put_string()` call, which holds the stdout lock, so text never cuts a frame. The
  link counts as connected as soon as the PC has enumerated the board, whatever DTR says.
  The port goes away at each chip reset.
- *Packages.* Two slots in the upper 8 MB of the flash (`board_config.h`), read in place
  through the XIP window; the firmware checks at boot that it ends before them. Erasing and
  programming go through `flash_safe_execute()` (the other core held in RAM, interrupts
  masked), one 4 KB sector at a time so the USB is served in between; the upload is
  programmed by 256-byte pages through a buffer in SRAM (the PSRAM cannot be read while the
  flash is written).
- *JS heap.* In the 8 MB QSPI PSRAM on QMI chip select 1 (GPIO8): set up first thing in
  `main()` (direct mode of the QMI, from RAM: leave QPI, read the ID, enter QPI, timings of
  window M1 for the system clock), checked by writing and reading a few words, then managed
  by `memory::RegionHeap` (`common/runtime/region_heap.*`: two-level segregated free lists,
  8-byte headers, merge in constant time). A PSRAM that does not answer leaves the JS heap
  in SRAM, with a message. The same heap runs on the PC with `QJSX_JS_HEAP_MB=<size>` (the
  whole test suite passes on it).
- *What newlib lacks.* `ports/freertos/compat/` (moved from `ports/rp2350/compat/`, shared
  with the Teensy 4.0): `pthread` on FreeRTOS semaphores for the
  engine (class id lock, `Atomics.wait`), `clock_gettime` from the boot timer, directory and
  file calls failing with ENOSYS (no file system yet). The engine is a library of its own:
  its `list.h` and FreeRTOS's have the same name.
- *Flashing.* `tools/pico.ps1 flash` (picotool reboots a board running qjsx into BOOTSEL
  through the USB, loads and starts the firmware); the first time, the board is put in
  BOOTSEL by hand (BOOT held, RESET pressed).
- *Hang after a few uploads* (fixed 2026-11-17, [history.md](history.md)): the pico_sync
  interop of the FreeRTOS port (one event group, releases from interrupts deferred to the
  timer task) blocked the USB reader. It is now woken by a task notification, and
  `configSUPPORT_PICO_SYNC_INTEROP` is 0: our RP2350 code never uses pico_sync objects. A
  `HELLO` also forgets the answers the agent kept (a USB link comes back after a reset).
  Measure option `QJSX_FLASH_TRACE` (CMake, off).

**The i.MX RT1062 port** (`ports/imxrt1062/`, board `boards/teensy40/`, 2026-11-16; built by
`tools/teensy.ps1` with NXP's MCUXpresso SDK 26.06 LTS, FreeRTOS-Kernel and the Arm GNU
Toolchain of `C:\tools\pico`):

- *Memory.* The factory FlexRAM split: ITCM 128 KB (hot engine functions copied at boot, the
  flash write code), DTCM 128 KB (data, interrupt stack, USB buffers), OCRAM 768 KB (JS heap
  512 KB in a `RegionHeap`, then the C heap); caches on. JS task stack 48 KB.
- *Link.* The native USB port as a CDC serial port (NXP's USB stack in bare-metal mode, our
  own small OSA), VID/PID of PJRC's Teensy serial (16C0:0483); the port goes away at each
  reset.
- *Packages.* Two slots of 256 KB in the 2 MB QSPI flash, read in place; writes through the
  ROM API from ITCM, one sector at a time. The last 64 KB, kept by PJRC, are never touched.
- *Flashing* without the button (`tools/teensy.ps1 flash`): the PC sets the board's serial
  port to 134 bauds, the firmware jumps into PJRC's HalfKay loader, then `teensy_loader_cli`
  writes. The very first flash needs the button.
- *Modules.* `device/gpio` (the pins as printed on the board, 0 to 39; LED on 13),
  `device/board` (id from the OCOTP fuses), `device/pwm`; random numbers from the TRNG;
  `process.platform` is `"imxrt1062"`. Not yet: `/data`.
- *Speed* (2026-11-16, against the client's ESP32-S3 at 240 MHz): 2.3 to 6.7 times faster;
  an `await null` 41 µs (ESP32-S3: 195 µs). A native profiler (`QJSX_NATIVE_PROFILER`,
  `native_profiler_imxrt1062.cpp`, 2026-11-17) found that the speed of an `await` depended on
  the layout of the code in the 32 KB instruction cache ([known-bugs.md](known-bugs.md),
  "Speed of the Teensy 4.0").

**A Linux board** (2026-11-18, first the STM32MP157-DK2: OpenSTLinux, Linux 6.6, armv7l,
a 480 x 800 DSI panel and its FT6236 touch controller read by the kernel). No firmware
and no port folder: the board runs the `qjsx` tool itself, cross-built, as `qjsx agent`,
which is the desktop agent (`host/platform/board_host.cpp`: packages and data as files of
`--storage`, the link by TCP) plus the display and the touch panel of the board.

- *Cross build.* `premake5 gmake --cc=gcc --shell=posix --cross=linux-arm`, then
  `make -C build-linux-arm config=release qjsx`, gives `bin/linux-arm/Release/qjsx`
  (3.2 MB): a static executable for 32-bit Arm Linux (armhf), so it does not depend on the
  board's C library. The option `--cross` of `premake5.lua` gives the build its own
  folders (`build-linux-arm/`, `bin/linux-arm/`; the Windows build is not touched), the
  system `linux` and the compiler prefix (`arm-none-linux-gnueabihf-` of the Arm GNU
  Toolchain in `C:\tools\arm-linux`). No `stdlib.qjslib` is made after the link (that step
  runs the tool just linked, which cannot run on the PC); the board descriptions are still
  copied. The board only runs packages built on the PC, which hold the library modules
  they use.
- *Running it.* The executable copied to the board, then
  `qjsx agent --host 0.0.0.0 --port 5555 --storage <folder> --screen /dev/dri/card0
  --touch /dev/input/event1`. The PC reaches it as `tcp:<address>:5555`: deploy, run,
  debugger (debugger 72/72, proxy 33/33, cdp 53/53 on the DK2). `process.platform` is
  `"linux"`; the files of the program are confined to `<storage>/data`, as on any device.
  Another program driving the display (Weston on the DK2) must be stopped first: the
  agent takes the DRM master and says so when it cannot.
- *What the program gets.* With `--screen` or `--touch`, `startLinuxBoard()`
  (`host/agent_command.cpp`) registers `sys/draw`, and `device/gpio`, `device/pwm`,
  `device/spi`, `device/i2c` so that the static imports of `stdlib/display` and
  `stdlib/touch` resolve (they act on nothing there: the PC hal has no pin). The options
  are refused with `--board` (a twin has its own display).
- *Who plays `board_screen.h`* (`host/platform/screen_host.{h,cpp}`): every `qjsx`
  executable implements `board::screen()`, `flushScreen()`, `touchInfo()`, `touchWatch()`
  and `touchRead()` once, over what was set before any program runs: the twin
  (`hostscreen::setScreen`, by `twin_screen.cpp`), or a Linux board (`openDrm`,
  `openTouch`). Set once, then only read: no lock. Nothing set: no display
  (`new Screen()` throws ENODEV), no touch panel.
- *The display* (`host/platform/drm_screen.cpp`; no libdrm, the kernel's ioctls): the
  device opened and its master taken; the first connected connector, one of its modes, an
  encoder and a CRTC that can drive it; a "dumb" buffer of the mode's size, 16 bits a
  pixel (RGB565, the pixels of `board_screen.h`), made a framebuffer, mapped, black,
  shown. `sys/draw` draws into an image in ordinary memory (the rotations write scattered
  pixels, slow in the mapping); `flushScreen()` copies each area shown into the mapping,
  row by row.
- *`--screen-size <width>x<height>`* (user, 2026-11-18): the size the program sees.
  Without it, the preferred mode of the display. With it, the mode of that size, else the
  smallest mode that holds it (among modes of one size: the preferred, then the fastest),
  the image centered in it, black around. A size larger than every mode is refused with
  the list of the modes; so is the option without `--screen`. Meant for a board on a
  monitor while its own panel is missing.
- *The touch panel* (`host/platform/evdev_touch.cpp`): the input device read on a thread
  of its own (the events straight into a buffer on the heap). A multi-touch panel
  (protocol B): the thread keeps the slots (tracking id, x, y) and copies the fingers into
  the report at each `SYN_REPORT`; at most 10 fingers; the range is the device's
  (`EVIOCGABS`), from 0. Each report is marked new and the watcher told, which posts to
  the program's loop.
- *Touch of a centered image.* The panel covers the display, not the image:
  `hostscreen::screenFrame()` gives the display's size and the image's top left on it;
  the points are scaled to the display, then given in the image's pixels (the range
  becomes the image's size), and a finger outside the image is left out (`pointOf`).
  Tried on the DK2 with `--screen-size 400x600` in its 480 x 800 panel: the corners of
  the image answer where touched, the black borders do not.
- *A mouse as a touch panel* (user: the same option, detected by what the device says):
  a device with relative moves and a left button is played as ONE finger. The moves add
  up to a place kept on the image; the left button held is the finger there, released no
  finger; moves without the button tell the program nothing. It needs `--screen`. The
  display's cursor follows the place: an arrow in a 64 x 64 ARGB buffer of its own, shown
  and moved by the CRTC's cursor plane (the legacy cursor ioctl), so the image is never
  drawn again for it; made only for a mouse. A card without a cursor plane: the mouse
  works unseen, and the agent says so. **Not tried yet** (no mouse on the DK2: planned on
  a Raspberry Pi 4 on HDMI).
- *Not done:* the agent started at boot (a systemd service in place of the desktop), the
  backlight, the GPIO / I2C / SPI of the board under Linux, a 64-bit build.

**Long computation and watchdog** (decided, coded and verified on the YD board on 2026-11-11:
during the endless loop of `tests/fixtures/debuggee`, no "task_wdt" message in 17 s
of listening to the console, against one every 5 s before).

- *The problem.* On an RTOS, the JS task has a higher priority than the idle task.
  A program that computes without yielding to the event loop therefore starves the idle task of
  its core. Under ESP-IDF, the task watchdog reports it ("task_wdt ... IDLE1"
  every 5 s, without a restart), and the idle task no longer does its housekeeping (freeing
  deleted tasks).
- *The answer.* `platform::yieldIfDue()`, called by the interrupt handler of the runtime
  (`Runner::interrupt`, `common/agent/runner.cpp`), so regularly as long as JS
  is running. Every 100 ms (`YIELD_PERIOD_MS`, `ports/freertos/platform_freertos.cpp`),
  it blocks the JS task until the next tick (`vTaskDelay(1)`); the rest of the time it
  returns at once. Cost: 1% of the computing time at most with a 1 ms tick
  (`CONFIG_FREERTOS_HZ=1000`). On the PC, the function is empty.
- *What the watchdog still detects.* Its criterion becomes: "the JS thread has not
  gone through the engine's interrupt point for 5 s".
  - A script that loops (`while (true) {}`) goes through this point: the watchdog says
    nothing. This is intended: one cannot decide whether a long computation is intended or stuck, and the
    device stays controllable from the PC through this same point (debugger pause, stop,
    redeployment).
  - Native code that spins (busy wait in a driver, loop in a C module)
    no longer goes through it: the message appears, and neither pause nor stop is possible. This is
    a defect of the firmware, not of the script.
  - A deadlock (JS thread asleep on a lock) does not starve the idle task: it is not seen.
- *Rejected options.* No longer watching the idle task of core 1
  (`CONFIG_ESP_TASK_WDT_CHECK_IDLE_TASK_CPU1=n`): the detection of native code that
  spins is lost. JS task at priority 0: it would be preempted by every other task.
- *Not handled.* A standalone device that recovers by itself from a stuck script: this would be a
  time budget chosen by the author of the program ("the event loop must get control
  back every N seconds"), suspended during a debugger pause. To be discussed.

**ESP32-S3** (YD board, WROOM-1 N16R8: 16 MB of flash, 8 MB of octal PSRAM):

- **Memory**: the JS heap is in PSRAM (`heap_caps_malloc`), the JS stack in internal RAM;
  `board::jsStackSize()` gives QuickJS a limit below the stack of the task (an overflow
  becomes a `RangeError`).
- **Partitions** (16 MB): two 3 MB firmware slots reserved for OTA (still to be
  decided), packages 2 MB, data 7.9 MB (LittleFS, mounted on `/data`, 2026-11-13). On
  4 MB: no OTA.
- **Packages**: two slots, each one half of the partition. An upload goes into the one that is
  not installed; its header (size, sequence, build id) is written last. An interrupted upload
  therefore leaves the installed package intact, and the running program, mapped from its slot by
  `esp_partition_mmap`, is never erased under it.
- **Links**: the board starts all those it can handle; the host chooses its own, and
  the link that receives the `HELLO` carries the session. Today UART0 (COM port, CH343): the
  UART driver also serves the console (`uart_vfs`), one write per call, so a frame is
  never cut by text. To come: native USB, TCP over WiFi.
- **Console**: during a session, the program's output goes out as `LOG` messages on the link
  of the session; otherwise it goes to the ESP-IDF console (UART0, 921600 baud).
- **Engine**: two changes for newlib (`engine-changes.md`, I); compile options
  for GCC 14 and later on 32 bits (`int32_t` is a `long`).
- **Libraries**: a program that imports `stdlib/path` and a test library
  (`tests/fixtures/uselib`) gives on the board the same output as on the PC (2026-11-11);
  the modules come from its package (section 4.5).
- **Limits**: no `net` (no WiFi yet). The file system (`/data`) and the hardware modules
  came later (5.4).
- **Other ESP32 boards**: an ESP32-S3-DevKitC-1 N8R8 (`esp32-s3-devkitc-n8r8`) and a client
  board without PSRAM (JS heap in an internal RAM region, 32 KB JS stack, flash in QIO;
  5.4).
- **ITEAD Open Nextion 3.5"** (`open-nextion-35`, ONX3248G035, schematic V1.2 of ITEAD's
  repository, 2025-07-21): ESP32-S3R8 (8 MB of octal PSRAM in the package), 16 MB of Puya
  PY25Q128HA flash in QIO, host link on UART0 through a CH340K (DTR / RTS drive EN and
  GPIO0: automatic download mode); GPIO19 / 20 go to the PDM microphone, so the chip's own
  USB is not usable. ST7796 320 x 480 on SPI2 (SCLK 5, MOSI 1, CS 2, DC 3, no MISO),
  backlight on GPIO6 through a transistor (PWM). I2C SDA 8 / SCL 7: CST826 touch at 0x15
  (its registers are laid out as an FT6336's: `stdlib/touch` type `ft6336`), PCF8574
  expander at 0x38 (P0 audio amplifier enable, P1 RTC interrupt, P2 charging, P3 camera
  power down, P4 touch interrupt, P5 display reset with a pull-up, P6 SD chip select; its
  own interrupt output is not wired), BLX8563 RTC at 0x51. Battery on GPIO4 (ADC1, 1 MΩ /
  2.2 MΩ divider), microSD in 1-bit SD mode (CLK 11, CMD 10, D0 9), NS4168 I2S amplifier
  (BCLK 14, DIN 15, LRCLK 16), camera connector, BOOT on GPIO0, no LED of its own. The
  firmware has `sys/draw` (`board.cmake`). Tried on 2026-12-05: debugger 72/72, proxy
  33/33, cdp 53/53, display and touch at rotations 0 and 90.

How to add a board, or a new chip, is described step by step in
[new-device.md](new-device.md).

---

## 6. The host tool `qjsx`

> **Status: in progress.** Done (`host/`):
> - `qjsx run <file.js | package.qjspkg> [arguments]`: a script is run as an ES
>   module; a package is run from its bytecode, as the device does (package reader
>   `common/runtime/package.*`, without copying, shared with the device). Module loader: native,
>   bytecode of the package, embedded JS, files;
> - `qjsx build [directory]`: compiles the project (`qjsx.json`) into a `.qjspkg` (see 4.1), with
>   the library modules it imports (4.5). Its former `--executable` option (a copy of a
>   runner, `qjsx-runtime`, with the package appended) was removed on 2026-11-16 (user: of
>   doubtful use); a program of the PC is run by `qjsx run app.qjspkg`;
> - `qjsx mklib [directory] [--output <file>]`: compiles a library project into a `.qjslib`
>   (4.5);
> - `qjsx deploy [package] --target T [--token X] [--no-run] [--ram | --reset] [--monitor [--until-exit]]`,
>   `qjsx monitor`, `qjsx device info|run|stop|reset`, `qjsx device ls|read|write|rm|mkdir|mv`
>   (files of the data folder, 2026-11-13; `deploy --data` too), `qjsx targets`; the status
>   messages go to stderr, stdout only carries the program's output;
> - `qjsx debug [--target T] [--port P] [--host A] [--restart] [--no-upload]`: the CDP server
>   for VS Code (3.9);
> - `qjsx profile [--duration s] [--interval ms] [--top n]` (2026-11-16): samples the JS
>   thread of a device and prints the functions that take its time, named from the
>   package's debug files (`host/js/profile.js`; device side `common/agent/profiler.*`,
>   compiled with `QJSX_PROFILER`: on for the PC, off by default on the boards);
> - `qjsx agent [--host] [--port 5555] [--storage build/agent] [--token]`: the
>   device agent on the desktop (`host/agent_command.cpp`), which stands in for a board to
>   develop and test; same agent code as the firmware; installed program started at
>   startup; stopping a program even when it is stuck in a loop (interrupt handler);
>   an uncaught exception is printed and the program continues, as on the device;
>   with `--board <name>` (2026-11-12) it is the digital twin of a board, with a web page
>   (6.6);
> - `qjsx help`, `qjsx --version`.
>
> The commands other than `run` and `--version` are written in JS (`host/js/`), embedded
> in the executable as modules `qjsx:<name>` by a premake rule
> (`tools/embed-js.lua`). Native module `sys/compiler` (host): `compile(source, name, { module,
> strip: "none" | "source" | "all", debug, dynamicImport, outline })` → `{ bytecode, debug,
> imports, warnings, outline }`, `link(modules)` (4.1), plus `engineNames`,
> `quickjsVersion`, `qjsxVersion` and `bytecodeVersion`.
> Tests: `tests/run-tests.sh [Release|Debug]` (binding, runtime, tool modules, package
> run exactly like the sources, zip readable by an external tool, reproducible build,
> syntax error with its location). Build: `premake5 gmake --cc=gcc --shell=posix` then
> `make -C build config=release`; in `bin/Release/`: `qjsx`, `stdlib.qjslib`, `qjsx-tests`
> (which adds the test modules) and `qjsx-target` (the tool linked with the engine without
> compiler). Not implemented: `qjsx trace`. The old program (`legacy/`) is
> no longer built; it stays on the author's disk and is not in the repository.

### 6.1 Composition

A single executable:

- host QuickJS, with the compiler;
- C modules: event loop, sockets, serial port, SHA-256, compile API;
- commands written in JS, embedded as source and compiled when the tool starts;
- next to the executable, the standard library `stdlib.qjslib` (section 4.5).

### 6.2 Commands

| Command | Role |
|---|---|
| `run` | runs a script on the PC, or a package from its bytecode like a device does; it reaches only what is granted (6.7) |
| `build` | compiles the project and produces the `.qjspkg`; writes the `.d.ts` typings for VS Code (6.5) |
| `mklib` | compiles a library project, produces the `.qjslib` (section 4.5) |
| `deploy` | sends a package to the device through the agent and starts it; `--monitor` then shows the program's output |
| `monitor` | shows the output of the program running on a device |
| `device info` / `run` / `stop` / `reset` | installed package and state (memory, load, data folder), start, stop, restart of the device |
| `device ls` / `read` / `write` / `rm` / `mkdir` / `mv` | the files of the data folder of the device (5.4) |
| `targets` | lists the serial ports of the PC |
| `flash` | writes the firmware of a board through a serial port, with a flasher in JS next to the executable (6.8) |
| `agent` | the device agent on the desktop, which stands in for a board; `--board` or `-p`: the digital twin of a board (6.6); `--screen`, `--screen-size`, `--touch`: the display and the touch panel of a Linux board (5.5) |
| `debug` | starts the proxy, a CDP server for VS Code (3.9) |
| `profile` | samples the JS thread of a device, prints the functions that take its time |
| `trace` | planned; its behaviour is not designed yet |

### 6.3 Targets

A target names the link to a device:

| Example | Link |
|---|---|
| `serial:COM3` | Windows serial port |
| `serial:/dev/ttyUSB0@921600` | Unix serial port, with baud rate |
| `tcp:esp.local:5555` | TCP (WiFi or wired) |

### 6.4 Project file `qjsx.json`

At the root of the project (done, `host/js/project.js`). Keys, all optional; an unknown
key or one of the wrong type is an error:

| Key | Default | Role |
|---|---|---|
| `name` | name of the folder | name of the package (letters, digits, `.`, `_`, `-`) |
| `main` | `"src/main.js"` | module run at startup |
| `sources` | `["src/**/*.js"]` | modules compiled into the package (globs `*`, `?`, `**/`) |
| `exclude` | `[]` | patterns removed from `sources` |
| `output` | `"build/packages"` | folder of the packages |
| `keep` | `10` | number of packages kept for the project |
| `target` | — | default device of `deploy`, `monitor`, `device`, `debug` and `profile` when `--target` is not given; `"twin"`: the twin of the project (6.6) |
| `debugPort` | `9339` | port of the CDP server of `qjsx debug` |
| `env` | — | `process.env` of the program on a device (strings only) |
| `desktop` | — | root folder and permissions of the program on the PC (6.7) |
| `libraries` | `[]` | paths of the `.qjslib` files the program may import, in addition to `stdlib` |
| `data` | — | folder of the project whose files `qjsx deploy --data` writes to the device |
| `twin` | — | the digital twin of the project: board, parts, ports, `uarts`, `randomSeed` (6.6) |

A library project (`qjsx mklib`, section 4.5) replaces `main` and `sources` with:

| Key | Role |
|---|---|
| `name` | name of the library: its modules are imported under `<name>/<module>` |
| `version` | version of the library, mandatory |
| `modules` | object "module name → source file"; a name may contain `/` (`"drivers/bme280"`) |
| `output` | folder where `<name>.qjslib` is written |

### 6.5 VS Code integration

> **Status: the attach works through `qjsx debug` (3.9), tried in VS Code by the user on
> 2026-11-11. Typings done 2026-11-13 (below). `--wait-debugger` replaced by `qjsx debug
> --restart`.**

- "attach" configuration of type **`node`** (not `chrome`: js-debug answers the `Target.*`
  commands itself for a Node target), in the `.vscode/launch.json` of the project, with
  `qjsx debug` running in a terminal:

  ```json
  {
    "type": "node",
    "request": "attach",
    "name": "qjsx: attach",
    "address": "127.0.0.1",
    "port": 9339,
    "autoAttachChildProcesses": false,
    "attachExistingChildren": false,
    "skipFiles": [],
    "sourceMaps": false,
    "enableContentValidation": false
  }
  ```

- The scripts are announced with `file:///` URLs to the local sources.
- **Typings** (2026-11-13): every JS module has a `.d.ts` written by hand next to its
  source (`common/device/gpio_module.d.ts`, `lib/stdlib/src/path.d.ts`; the globals and
  `process` in `common/runtime/modules/globals.d.ts`), embedded in `qjsx` as `qjsx:types`
  (`tools/embed-types.lua`). `qjsx build` writes them first, even when the build then
  fails, to `<project>/.qjsx/types/index.d.ts` (not `node_modules/@types`: npm's name
  space, emptied by `npm install`), and a `jsconfig.json` with
  `"types": ["./.qjsx/types"]` and `lib: ["esnext"]` (no DOM names) when the project has
  no configuration. TypeScript 6 and later load no types package by themselves: an
  existing configuration must name the folder in its `types`; it is never changed, a
  framed warning gives the line to add. `tests/types.test.js` compares the names of every
  module, class, method and global with the runtime (types and comments are not checked).
- **Manual of the JS developer**: `doc/jsmanual/`, an Astro + Starlight site; guides by
  hand, the API reference generated from the same typings by TypeDoc (starlight-typedoc).
- The proxy keeps the breakpoints and re-applies them on `SCRIPT_LOADED` and after a device
  restart.

### 6.6 The digital twin of a board (`qjsx agent --board`, `qjsx agent -p`)

> **Status: done 2026-11-12 for the YD-ESP32-S3: pins, parts with models (button, WS2812,
> BME280, potentiometer, and the project's own), I2C buses with a trace, analog inputs,
> UARTs and USB device over TCP, an analyzer of the pins, a page in x4js. Tested in Debug by `tests/twin.test.js`,
> `tests/twinparts.test.js`, `tests/usb.test.js`, `tests/i2c.test.js`,
> `tests/serial.test.js`, `tests/twintcp.test.js`, `tests/twinwire.test.js`,
> `tests/pwm.test.js`, and tried in the browser pane. 2026-11-17: the WT32-SC01 (an original
> ESP32) with its screen, the part `st7796-320x480`, drawn by `stdlib/display` and `sys/draw`
> as on the board (`tests/display.test.js`, tried in the browser pane).**

![The page of the twin](images/twin.jpg)

A twin makes the desktop agent a board: a program written for the board runs on the PC, at
the PC's speed, deployed and debugged exactly as on the board (`qjsx deploy`, `qjsx debug`,
`qjsx monitor`). No executable is involved: the tool itself plays the board.

- **Starting it**:
  - `qjsx agent --board <name | file.json> [--ui-port 8090] [--usb-port <port>]
    [--uart-port <port>] [--uart-serial <uart>=<PC port>]...`: the bare board;
  - `qjsx agent` in the folder of a project whose `qjsx.json` has a `"twin"` section, or
    `qjsx agent -p <folder>` / `--project <folder>` from elsewhere (qjsx installed
    globally): the board it names, with the parts it wires and its ports. `--board` wins
    over the project's board (its parts come with `-p` only then). With `-p`, the storage
    goes in `<folder>/build/agent`.

  ```json
  "target": "twin",
  "twin": {
      "board": "yd-esp32-s3",
      "ports": { "agent": 5555, "ui": 8090, "usb": 8091, "uart": 8093 },
      "uarts": { "1": "COM5", "2": { "port": "COM6", "realSpeed": false } },
      "parts": [
          { "id": "meteo", "model": "bme280", "label": "Weather", "i2c": { "sda": 8, "scl": 9 },
            "address": "0x76", "initial": { "temperature": 21.5 } },
          { "id": "relay", "model": "./twin/relay", "label": "Relay", "pin": 5 }
      ]
  }
  ```

  `ports` is optional: each port comes from the command line, else `twin.ports`, else its
  default. `uarts` (optional) wires UARTs to serial ports of the PC from the start (below,
  `twin_uart_serial.cpp`); `--uart-serial` wins over it, UART by UART. `"target": "twin"` sends `deploy`, `debug`, `monitor`, `device` to the twin of
  the project on this PC (`tcp:127.0.0.1:<twin.ports.agent, 5555>`). `qjsx build` checks
  the shape of the section only; the agent checks the rest when it starts (below).
- **Board description**: `boards/<name>.json` (copied next to the executable by the build,
  in `bin/<config>/boards/`): `name`, `chip`, `description`, `platform`
  (`process.platform` of the program), `pins` (GPIO count), `uarts`, `linkUart`, `adc` (`{
  pins, bits, spans (the ranges its converter reads, in mV), vref (volts) }`), `pwm` (`{
  outputs, timers, clock (Hz), maxBits }`: 8, 4, 80000000, 14 for the S3), `natives`
  (the native modules of the board's firmware), `parts` (the parts soldered on the board,
  as the project's: `{ id, model, label, ... }`; the YD-ESP32-S3: BOOT, a `button` on
  GPIO0, RESET, a `button` with `"reset": true` and no pin (released, it restarts the
  device as `qjsx device reset` does; 2026-11-16), and RGB, a `ws2812` on GPIO48), `dac` (`{
  pins, bits, fullScale }`), `spi` (`{ ports, reserved }`), `i2c` (`{ buses }`: the I2C
  controllers of the chip, 1 to 4; without it 2) and `rmt` (`{ channels }`: its transmit
  channels, 1 to 8; without it 8) (2026-11-20, user: the ESP32-C6 has 1 bus and 2
  channels; the boards of the repository give their chip's: original ESP32 2 / 8,
  ESP32-S3 and P4 2 / 4). Boards described today: the
  YD-ESP32-S3, a client board, an ESP32-DevKitC (original ESP32, for the DAC) and the
  WT32-SC01 (`wt32-sc01.json`, 2026-11-17: original ESP32, its natives those of its
  firmware built with `QJSX_DRAW`, `sys/draw` included; parts: RESET, a `button` with
  `"reset": true`, and its screen, an `st7796-320x480` on SPI2, chip select 15, DC 21,
  reset 22, backlight 23; its touch panel, an `ft6336` on I2C, SDA 18, SCL 19, 0x38,
  interrupt GPIO39, over the screen (2026-11-18); no BOOT button described: not checked
  on the board), and the M5Stack Tab5 (`m5stack-tab5.json`, 2026-11-18: ESP32-P4, 55
  pins, the natives of its firmware, `sys/draw` included; parts: RESET, its display built
  in, an `ili9881c-720x1280` with its backlight on G22, and its touch, a `gt911` on I2C
  31 / 32, 0x14, interrupt G23, range 720 x 1280, 10 points; the ADC and PWM sections are
  the ESP32-S3's, not checked against the P4).
- **The display built into a board** (2026-11-18, user): `board_screen.h` is implemented
  by the twin (`host/twin/sim/twin_screen.cpp`; every PC executable is built with
  `QJSX_HAS_SCREEN`): an image in memory made by the part of the display
  (`board.screen(width, height)` of qjsx:twin -> `twinboard.screenStart`), given to
  `host/platform/screen_host.cpp` as the display of the board (`hostscreen::setScreen`:
  the same place a Linux board sets its DRM display, 5.5); `sys/draw`'s
  class `Screen` draws into it on its render task exactly as on the board, and
  `board::flushScreen(ScreenArea)` (the area of the image written, and the rotation of
  its drawing; on the P4 the rows of that area are written back from the cache) posts it
  through the bridge (`BridgeEvent::screenFlush`, the event `{ type: "screen", x, y,
  width, height, rotation }`, `screen.onFlush()`). The part reads only the pixels of the
  areas shown (`twinboard.screenPixels`, high byte first; no pixel compared), at most 15
  times a second, as a few rectangles (`DirtyRects` of qjsx:twin: an area merged with
  those close to it, a merged rectangle at most 1.25 times the area of the two, at most 8
  rectangles; one box around all of them was the whole image when a header and a chart
  at the two ends of the panel changed, 2.4 MB every 0.6 s, which starved the pages: the
  parts and the page server share the twin's runtime). Without such a part, `board::screen()`
  is nullptr and `new Screen()` throws ENODEV (qjsx run, the desktop agent, other twins).
  Measured in the page (Chromium of the pane): an area of a card a few milliseconds; the
  whole image (720 x 1280, 2.5 MB of JSON) about 40 ms with the browser's
  `Uint8Array.fromBase64` (screenview.ts uses it when there is one; about 150 ms with
  `atob` and a loop). Tested by `tests/tab5.test.js` (fixture `tests/fixtures/twintab5`:
  rotation 0 and 90, the backlight, the GT911 at rotation 90).
- **What the program sees**: only the board's native modules (`rt::setDeviceNativeModules`:
  the loader refuses the others in a device run, the agent lists only them in HELLO, so
  `qjsx deploy` refuses a program importing `sys/net` or `sys/compiler`); the board's
  `process.platform`; the agent calls itself "qjsx twin" and gives the board's chip and
  name as identity. With `"randomSeed"` in the `twin` section, the random numbers of each
  run of the program are the same sequence (5.4, "Random numbers"). `device/dac` is
  registered only for a board with a `"dac"` section, `sys/draw` (`common/draw`, built into
  the `qjsx` executable) only for a board whose `natives` list it: never for `qjsx run` nor
  the desktop agent.
- **Simulated hardware** (`host/twin/sim/`), behind the interfaces of `common/hal`, so that
  the modules of `common/device/` run unchanged:
  - `twin.cpp`, `hal::gpio`: the level of a pin comes from what drives it, in this order:
    a push-pull output of the program, or a PWM output of the program (its square signal,
    the level computed at the instant it is asked); an open drain of the program at 0; what the page
    forces; what a part drives (a button pressed); the pulls (the program's, else a
    part's); a floating line reads 0. A program's output and a part driving the other
    level is a short on a real board: the pin is marked `conflict` (shown on the page). A
    watched pin calls the change handler at once, on the thread that changed the level:
    no debounce, the twin's lines do not bounce;
  - `twin_bridge.cpp`, the bridge to the models of the parts: the hardware posts events
    to the twin's runtime (a pin a part watches changed; bytes and pulses of the RMT;
    an I2C transfer). An I2C transfer is synchronous for the program: its thread posts the
    request, then waits for the answer of the model at most the timeout of the transfer
    (`ETIMEDOUT` after); the twin's thread never waits for the program's;
  - `twin_rmt.cpp`, `hal::rmt`: the board's `"rmt"` channels (8 without it); a send lasts the time the hardware would take
    (its ticks over the resolution, at least 1 ms), then the done handler is called on a
    thread "twin rmt"; what is sent goes to the parts (a WS2812 decodes its colors) and to
    the analyzer, as sent (pulses, or bytes and the timing of their bits);
  - `twin_pwm.cpp`, `hal::pwm`: the board's `"pwm"` section, rounded and refused as the
    LEDC of the ESP32 (`common/hal/pwm_timers.h`, shared with its hal); any pin can be an
    output. A pin knows its frequency, duty cycle and the time they were set: at the
    same frequency a new duty cycle starts with the next period, the phase kept, as LEDC
    (user, 2026-11-13); started, or at another frequency, the period starts at once.
    Closed: the pin stays a program's output at its idle level;
  - `twin_i2c.cpp`, `hal::i2c`: the board's `"i2c"` buses (2 without it) on its pins; a transfer goes to the part
    attached at that address on the bus of those pins (by its pins, not by the port
    number the program chose), a NACK (`ENXIO`) when none; a probe is a transfer of
    nothing. Every transfer is kept in a trace (the last 256, every bus together: time,
    bus, address, frequency of the device, the first 32 bytes written and read, status);
  - `twin_spi.cpp`, `hal::spi`: the controllers of the board's `"spi"` (`reserved` ones
    refused as busy), on any pins; a transaction goes to the part on its chip select
    (through the bridge; the program waits for its answer, 1 s at most), 0xFF read when
    none; nothing is timed. A MADE segment (`hal_spi.h`: the pixels of a display, made by
    `sys/draw` a band of rows at a time) is run as the ESP32 runs it: piece by piece, each
    piece of at most its `pieceSize` bytes made by its `make` just before it goes out (a
    `pieceSize` of 0 or above the bus's `maxTransfer` fails, as on the ESP32); its bytes
    are gathered into one write segment of the whole size, in order, at the segment's DC
    level, which is what the part and the trace get. Every transaction is kept in a trace
    (the last 256: device, segments, the first 16 bytes of each: a whole screen of 307,200
    bytes keeps 16);
  - `twin_adc.cpp`, `hal::adc`: the analog inputs the description lists; a read converts
    the voltage on the pin (what a part sets, else its level times vref) over the span
    chosen for the range, saturating above it, as the ESP32-S3 does;
  - `twin_choices.cpp`, the choices of the page kept in `<storage>/twin.json`: one JSON
    object per key (`"uart1"`, `"usb0"`, `"serial1"`); each link writes only its own key,
    the others keep what the file held (a link fixed by the command line is never
    written);
  - `twin_tcp.cpp`, the TCP links of the twin: a program of the PC plays the other end of
    a UART or of a USB serial function through a TCP port, one client at a time. The page
    chooses each port and turns its listening on or off (`twin.tcp.listen`); the twin
    keeps the choices in `twin.json`; `--uart-port` / `--usb-port` make a group listen
    from the start on consecutive ports instead (tests, scripts);
  - `twin_usb.cpp`, `hal::usb`: each serial function is a TCP link ("usb0", "usb1"), which
    listens only while the program has the device started. A client that connects plays
    the host opening the port (DTR and RTS at 1). A real tablet cannot reach the twin this
    way: a USB relay board is in TODO.md;
  - `twin_uart.cpp`, the driver of `device/serial` (`hal_serial.h`): the UARTs of the
    board (`"linkUart"`, the agent's link of the real board, is refused with EBUSY). Each
    UART is a TCP link, a panel of the page and, when wired, a serial port of the PC;
    nothing is timed (but the PC port at real speed). The traffic is kept as numbered
    records (the last 16 KB per UART) for the page;
  - `twin_uart_serial.cpp` (user, 2026-11-13), a UART wired to a real serial port of the
    PC (a USB serial adapter), through the PC's serial driver (`host::serialDriver()`):
    the port is open while the program has the UART open, with its settings (flow control
    when it wired RTS and CTS); what the program writes goes to it, besides TCP and the
    page; what it receives goes to the program (source `"serial"` in the traffic). Real
    speed (the default): the program's write waits the time the bytes take on the line
    (start, data, parity, stop bits over the baud rate); else it returns at once and a
    thread sends them (64 KB waiting at most, the rest lost and said once on stderr). A
    port that cannot open (`no such port`, `port busy`, `settings refused`) turns the
    wiring off with the error. Chosen on the page (`twin.uart.serial`, kept in `twin.json`
    under `"serial<n>"`), or fixed from the start, at real speed and not saved, by
    `--uart-serial 1=COM5` or `"twin.uarts"`. TCP and a PC port may be wired to one UART
    at the same time. Two threads per UART: "twin serial n" owns the port (opens, reads,
    closes), "twin serial n out" sends the queue. Tested by `tests/twinwire.test.js` with
    ports that do not exist (states, errors, `twin.json`); the bytes through a real port
    are to try by hand (an adapter with TX wired to RX);
  - `twin_scope.cpp`, the analyzer of the pins: each change of a pin (its level, in
    `update()`, or the voltage a component sets) is recorded with its time, in µs of the
    PC since the twin started (performance counter / `CLOCK_MONOTONIC`), with the level
    and the voltage after it. Between two reads of the page's server (every 50 ms) a pin
    keeps its first 256 changes; the others are only counted, with the time of the last
    (a pin toggled faster than that: the page draws a "busy" band). Two sets of changes,
    swapped by the reader: the program never waits for the page. A PWM output is not
    recorded edge by edge: its changes are (started, another setting, stopped: frequency,
    duty cycle, inversion, from the start of its first period), its level is not while it
    runs, and the page computes the signal (user, 2026-11-13). An RMT send neither: it is
    kept as sent, with the time it started (at most 1024 between two reads), and the page
    computes its pulses (those of a WS2812 last 0.4 µs, less than the µs of the records).
    I2C and UARTs are not played bit by bit.
- **Parts and their models**: a part is a component wired on the board: a model (its
  emulation, JS) and a view (its section on the page). The models run in the twin's
  runtime, never in the program's: the program cannot reach them, the debugger does not
  see them, and they outlive the program (a deploy or a restart keeps the temperature set
  on the page).
  - `qjsx:twin` (`host/twin/api/twin.js`), the PUBLIC API of the models: a model is a
    module whose default export is a class derived from `Part`, built as `new
    Model(config, board)` (config: its entry of the wiring, checked by the model: an
    exception stops the twin). `Part`: `id`, `label`, `config`, `publish(state)` (to the
    pages; the last one is given to a page that connects later), `onAction(action, args)`
    (from the page), `log(...)` (the console of the page), `static controls` (below).
    `board.pin(n)`: `level`, `mode`, `voltage` (read and set, volts), `pwm` (`{ frequency,
    duty, invert }` of the program's PWM output on it, or null; 2026-11-17), `drive(0 | 1 |
    null)`, `pull("up" | "down" | null)`, `onChange(fn)`; a pin taken by two parts is
    refused. `board.i2c({ sda, scl })`: `attach(address, { onTransfer(written,
    readLength) })` (bytes, or null for a NACK; synchronous only: a promise fails the
    transfer), `detach(address)`; an address taken twice is refused. `board.spi({ port
    })`: `attach(cs, { onTransaction(segments, device) })` (segments `{ kind, size, dc,
    bytes, delayUs }`; returns the bytes of its read segments, or null), `detach(cs)`.
    `board.rmt(pin)`:
    `onBytes(fn)`, `onPulses(fn)`. `board.now()`, `board.supply` (vref), `board.restart()`
    (the reset button of the board). Helpers:
    `Registers` (the registers of a chip: a pointer that moves at each byte, writes
    "increment" or "pairs", `set`, `get`, `onWrite`, `onRead`), `parseAddress`,
    `parsePin`. Everything of a model runs on the twin's thread, one call at a time;
  - the parts of qjsx (`host/twin/parts/<model>/model.js`, embedded as
    `qjsx:twin/parts/<model>`): `button` (pin, activeLow; held down on the page),
    `ws2812` (pin, count, order), `bme280` (i2c, address 0x76 / 0x77, initial; the
    registers, calibration and compensation of the datasheet: a driver written for the
    real chip reads it; the raw values found by bisection of the compensation formulas),
    `potentiometer` (pin, position: the voltage on the pin, read by `device/adc`),
    `st7796-320x480` (2026-11-17; named after the controller and the size of the screen,
    never after a board, user: spi `{ port, cs }`, dc, reset, backlight, all but spi
    optional), below; `ft6336` and `gt911` (2026-11-18), touch panels over a screen part,
    below; `ili9881c-720x1280` (2026-11-18), the display built into the M5Stack Tab5 (its
    `backlight` pin; the image in memory of `board.screen()`, see "The display built into
    a board" above; the same state as `st7796-320x480`, the same view);
  - `ft6336` and `gt911`, touch controllers on I2C laid over a screen part (`"screen"`: its
    id), as the chips answer (a driver written for the chip reads them): the FT6336 its
    8-bit registers (2 the number of points, a point from 3, chip id 0x64 at 0xA3, vendor
    0x11 at 0xA8), its coordinates the pixels of the glass, its interrupt low while a
    finger is down; the GT911 its 16-bit registers (configuration at 0x8047: range
    `"range"`, default 320 x 480, most points `"points"`, default 5, falling edge; product
    "911" at 0x8140; status 0x814E then a point from 0x814F), a report every 10 ms while a
    finger is down, written only once the program cleared the status, the last one
    without point (a release not reported yet goes before a new press: two quick clicks
    stay two touches), a pulse of 1 ms on its interrupt at each report; it starts configured
    (its reset sequence is not played). One finger. The page sends "press", "move" with `{
    x, y, width, height }` (pixels of the glass and its size) and "release"; each publishes
    `{ screen, pressed, x, y }`. Tested by `tests/touch.test.js` (fixture
    `tests/fixtures/twintouch`: the FT6336 of the board read at rotation 0 and with its
    mounting undone, a GT911 of range 640 x 960 read at rotation 90, the threshold, the
    rate);
  - `st7796-320x480`, a color display of 320 x 480 driven by an ST7796 on SPI (the screen
    of the WT32-SC01). The model understands SWRESET, SLPIN / SLPOUT, INVOFF / INVON,
    DISPOFF / DISPON, CASET, RASET, RAMWR, RAMWRC, MADCTL and COLMOD (16 or 18 bits a
    pixel), the DC level read from each segment: RAMWR fills the window row by row from
    its top left, and starts again there after its last pixel. Its memory is the glass as
    seen with the board held USB connector at the bottom (320 wide, 480 high); MADCTL maps
    the program's (column, row) to it: MV exchanges them, MX mirrors the glass's columns
    the other way (this panel's columns are reversed: MX alone, 0x48, is rotation 0 of
    `stdlib/display`, origin top left), MY mirrors the rows, BGR set keeps the colors as
    sent (clear: red and blue exchanged): 0x48, 0x28, 0x88, 0xe8 give the image turned 0,
    90, 180, 270 degrees clockwise. The reset pin going to 0 and SWRESET clear the memory
    and put the controller back asleep, off, 18 bits a pixel (the reset value of COLMOD: to
    check against the datasheet). The backlight's brightness is the duty cycle of the PWM
    on its pin (`pin.pwm`), else its level. For speed (the user saw a twin take most of a
    core): the pixels of a memory write are taken a row of the window at a time (a straight
    line on the glass, one loop), written without being compared (user, 2026-11-18: only
    the areas written are sent, as the display of the Tab5; before, a changed pixel marked
    its tile of 16 x 16); every 66 ms at most the areas written go to the page as a few
    rectangles (`DirtyRects`, as the display of the Tab5), their pixels in base64, 16 bits
    high byte first (the memory is kept in that
    byte order: rows are copied whole), with the look of the screen: `{ width, height,
    awake, on, inverted, brightness, turn, rects: [{ x, y, width, height, pixels }] }`;
    nothing when nothing changed. The action `"refresh"` sends the whole glass (a page that
    opens asks for it, and again once a second until a whole glass came). Measured with
    the WT32-SC01's text demo (two areas shown 10 times a second, 1.1 MB
    of pixels a second; 2026-11-17): Debug, the model's JS 684 -> 178 ms a second, the
    base64 sent 1957 -> 511 KB a second, the process 78 % -> 34 % of a core; Release, the
    model 72 ms a second, the process 21 % (before the fix of the trace below) -> 10 % of a
    core with no page open (11 % with one), the page 1.2 ms an update. Found on the way: `TraceRing::visit` (twin.h) turned
    the largest `after` (the page's server asks for it to skip every record when no page
    is open) into 0 and built all the records kept, every 50 ms: 8 to 12 % of a core once
    the SPI trace was full; `after + 1` is now computed on 64 bits;
  - a part of the project: `"model": "./folder"`, `model.js` (it imports `qjsx:twin`)
    and, if it wants, `view.js` (below);
  - `host/twin/js/parts.js` (`qjsx:twin/parts`) builds them when the twin starts: the
    board's then the project's; ids unique (lower case, digits, `-`, `_`); the first
    error stops the twin: the twin's runtime reports it (`twinboard.ready(error)`) and
    the agent prints it and exits before the program runs.
- **The server of the page**: `host/twin/js/server.js` (`qjsx:twin/server`, `serveTwin`),
  run by the hidden command `qjsx twin-ui` in a JS runtime of its own, on a thread of the
  agent (4 MB stack), through the native module `qjsx:twinboard`
  (`host/twin/sim/twin_module.cpp`), registered only in a twin. It builds the parts,
  then the bridge (`new twinboard.Bridge(event => board._dispatch(event))`), then
  listens and says the twin is ready. HTTP: `/` and the files of the page,
  `/board.json`, `/state`, `/parts/<id>/view.js` (a project's view); WebSocket `/ws`
  with the subprotocol `messaging` (x4js `Application.setupSocketMessaging`): JSON texts
  `{ msg, params }`:
  - to the page: `twin.board`, `twin.parts` (`[{ id, label, model, controls, view, pins
    }]`), `twin.part.state` (`{ id, state }`), `twin.log` (`{ id, text }`, the last 200
    kept for a page that connects), `twin.state` (pins, UARTs, USB device, I2C buses with
    the parts on them; polled every 50 ms, sent when it changed), `twin.uart.data`,
    `twin.i2c.data` (new records of the traces; a page that connects gets those kept),
    `twin.scope.data` (every 50 ms: `{ now, levels, millivolts, pwm, rmt, changes: [{ pin,
    records: [time, level, millivolts, ...], pwm: [time, frequency, duty, invert, ...],
    dropped, droppedUntil }] }`, times in µs; `pwm` the outputs running now, `rmt` the
    sends since the last message);
  - from the page: `twin.part.action` (`{ id, action, args }`), `twin.pin.force` (`{
    pin, level }`: 0, 1, or -1), `twin.uart.send`, `twin.uart.serial` (`{ uart, port,
    connect, realSpeed }`), `twin.tcp.listen`. `twin.state` also gives `serialPorts`, the
    PC's serial ports (looked at once a second).

  The page's runtime prints nothing: the output sink is one per process (the device
  program's output).
- **The page**: `host/twin/ui/`, an x4js application:
  - `main.ts`, `twinview.ts`: the header (`appheader.ts`: a microprocessor logo, title,
    board, state of the link, settings button), then a `DockingView`: the board in the
    middle, the pins on the right, the console of the parts (`consoleview.ts`, Clear in a
    status bar) and the analyzer as tabs at the bottom; a context menu (right click) shows / hides the panels or
    resets the layout; the layout and the settings (`settings.ts`: theme, used pins only;
    a `SettingsView` in a `Dialog`) are kept by the browser;
  - `boardview.ts`: one folding section per device (`controls/section.ts`), all in one
    list the user reorders by dragging a section by its title line (x4js `dragManager`;
    an accent line shows where it drops; the order kept by the browser by the keys of
    the sections, an unknown section at the end; user, 2026-11-13): the push
    buttons together in a section "Buttons"; each other part, titled "label · model",
    its summary showing what the program uses each of its pins for ("GPIO6 adc 1.65 V",
    "GPIO8 i2c"); the USB device (`usbview.ts`); each UART but the agent's link
    (`uartpanel.ts`: its log and the line to send; its links in the menu of a settings
    icon on the title line of its section, a sub menu "TCP" (`tcpcontrol.ts`) and a sub
    menu "PC port" (`serialcontrol.ts`), each titled with what is on, then "Show in
    hexadecimal" (checked) and "Clear the traffic" (user, 2026-11-13); the icon marked
    when a link is on or failed, a refused choice shown by a Notification (`notify.ts`);
    `controls/section.ts` takes such tools at the right of its title line); each I2C bus
    (the same settings icon: "Clear the transfers" in its menu) the program opened with no part on it (`i2cpanel.ts`:
    its pins and frequencies, the trace of its transfers); each SPI bus the program
    opened with no part on it (`spipanel.ts`, the trace of its transactions; user,
    2026-11-17: a bus with a part, a screen, is not shown, the part shows itself; its
    trace is still recorded, few bytes a transaction);
  - `partview.ts`, the view of a part, three levels: no view and no controls, its state
    as name / value; controls declared by the model (`static controls = [{ name, type:
    "slider" | "knob" | "switch" | "select" | "button" | "value" | "led", label, min,
    max, step, unit, items }]`: the page builds them; a control sends `"set" { name:
    value }`; consecutive knobs side by side, a fixed width each); a view of its own
    (`export function createView(x4, part)` in the project's `view.js`, loaded with
    `import()`, given x4js and `part = { id, label, model, onState(fn), send(action,
    args) }`), or, for a part of qjsx, a view built into the page (`BUILT_IN_VIEWS` of
    `partview.ts`, by model: a part of qjsx has no `view.js`);
  - `touchview.ts`, the built-in view of `ft6336` and `gt911`, NOT shown (user: the touch
    panel is part of its screen; `TOUCH_MODELS` of boardview.ts gives them no section): it
    records the screen the part covers (`touchlink.ts`), and the view of that screen sends
    the mouse to it: pressed, moved, released on the canvas, the point turned back by the
    image's turn to a pixel of the glass (one finger; a screen with a touch panel says
    "touch it with the mouse" in its line);
  - `screenview.ts`, the built-in view of `st7796-320x480` and `ili9881c-720x1280`: the
    pixels, one canvas pixel per pixel of the screen (not smoothed), shrunk to fit the
    page when larger (user, 2026-11-18; then smoothed: class `scaled`, set by a
    `ResizeObserver`), and a line under them (its size; asleep, off,
    or the backlight in %; where the USB connector of the board is). The rectangles are
    copied into an ImageData of the whole glass kept between updates, then by one
    `putImageData` (the box of the update) into a canvas of the glass off the page; the
    canvas shown draws it turned back by the image's turn, so that the program's image is
    upright, as the board is held to read it (rotation 90 of `stdlib/display`: shown
    landscape, "USB connector at the right"), as bright as the backlight over black;
    black while asleep or off. It asks the model for the whole glass when it is built;
  - `pintable.ts`: one row per pin built once and updated in place: level, mode ("adc
    1.65 V", "pwm 1 kHz 25 %", "i2c", "rmt", or the gpio mode), pull, parts, force buttons on / off / free
    in one segmented control (a tooltip says what "free" means); a pin a part drives is
    marked, a conflict in red. The columns are resized from an x4js `Header` (user,
    2026-11-13), which sets their widths as CSS variables of the table; the part column
    takes the room left; the panel scrolls horizontally below the fixed columns and 60 px;
  - `controls/logview.ts`: the logs (the I2C trace, the traffic of a UART, the console of
    the parts) scroll by themselves only (`scrollIntoView` scrolled the whole board view
    at each line), following their newest line while the user leaves them at the bottom;
  - `scopeview.ts`, the analyzer (user, 2026-11-12: "simple"): the pins added in its tool
    bar (the button of a pin, marked with the color of its trace, opens a menu: its color
    among eight, remove), one trace each under the other on black, each in its color (the
    first one free when added), the time base (1 µs to 1 s per division, ten divisions;
    the times under it as often as they fit), Run / Stop (Stop freezes the view, Run
    starts a new acquisition), Clear; the tool bar wraps when narrow; the pins chosen,
    their colors and the time base kept by the browser. A pin with an analog input that the program reads, or with a part on it, is
    drawn as its voltage (0 to vref), the others as their level. 20 s of history kept.
    The traces scroll up and down (the wheel) above the axis of the times, a canvas of its
    own that stays; Ctrl + wheel zooms through the time bases, around the pointer in a
    frozen view; Shift + wheel moves a frozen view in time (nothing while running; no
    drag, user); a tooltip on the traces says so. An analog trace has a line at
    vref and one at 0 V, ticked and labelled at its left in the small font of the scales
    (`--scope-scale-font-size`, 10px, the times too; user, 2026-11-13), with a margin
    above and below; its name is on the line of vref. Record (user, 2026-11-13; a toggle) keeps everything from now on,
    the display untouched, without the 20 s limit, up to 1,000,000 changes (then it stops,
    with a Notification); turned off (or Run released), what was recorded is copied apart and
    Run is released too: the view freezes on the recording (user, 2026-11-13; Run
    released later freezes it on the last recording, else on the live history); Save gives the recording, the pins shown, as a VCD file (`vcd.ts`: a wire
    per logic pin, `x` while busy, a real in volts per analog pin, times in µs from the
    start; read by PulseView and GTKWave; the channels merged with a cursor each, the
    text given in parts), offered by `download.ts` (a Blob and a link: x4js has nothing
    for it); Clear forgets the recording too. The states are kept compact
    (`scopetrace.ts`: one typed array per field, 11 bytes a state instead of about 50 as
    objects: about 11 MB for a million). Its tool bar is at the bottom, under the traces and
    the times (as on a scope; user, 2026-11-13), every control 24 px high; Run and Record
    are toggles with a fixed label, filled while on (Run in the accent color, Record in
    the red of the alerts).
    Since 2026-11-13 (user): the tool bar on two lines, its functions then the pins; Save
    and Clear in the menu of a right click on the traces; the menu of the button of a pin
    has sub menus "Color" and "Switch pin" (another pin in its place). A frozen view
    counts its times from the start of its recording (as the VCD), else from when it froze,
    its grid and times moving with it. A PWM output is drawn from its changes, an RMT send
    from its pulses (computed for the window only), at any zoom; too fast for the pixels,
    a band says what it is ("1 kHz · 25 %", "RMT · 3 bytes"). The VCD writes their edges,
    times in ns, at most 1,000,000 changes (a Notification says where it stops). Modes:
    Roll (the view follows the twin), Normal (it stays on the last trigger), Single
    (armed when chosen or when Run is pressed, it freezes on the first trigger); the
    trigger is an edge (rising, falling, both) of a pin shown, any edge the analyzer knows
    (levels, PWM, RMT), at a tenth of the view from its left, marked by a dashed line,
    the times counted from it; the triggers are a window apart at least (the holdoff of a
    scope); mode, pin and edge kept by the browser.
    Drawn in an x4js `Canvas` (whose inner canvas is absolute: its component gets
    `position: relative`); the traces' types in `scopetrace.ts`;
  - `controls/`: our own components (`Led`: a bezel and a lens with a highlight, a glow
    when lit; a strip of several LEDs is drawn as small flat squares instead, user; the
    color of a lit LED is computed from the light of the WS2812's three LEDs, cube root of
    each channel then a matrix to sRGB, 2026-11-16; `HoldButton`; `Section`); `model.ts`: the only `fetch` of the page;
    `texts.ts`: the texts (`addTranslation`, English); `messages.ts`: the messages.

  One font size everywhere, 12px (user: x4's `--font-size` on `:root`); the page paints its
  own background (else the browser's canvas shows through in the light theme). A lost
  link shows "disconnected" and the page reloads once the twin answers again. Types
  checked with `tsc --noEmit -p host/twin/ui`. Its build, `dist/`, is in the repository,
  with `dist/sources.crc32`.
- **Embedding**: `tools/embed-twin-ui.lua`, a build rule of premake5.lua: when the CRC-32 of
  the sources differs from `dist/sources.crc32`, it runs `npm run build` if
  `node_modules/` is there, else warns and keeps the `dist/` of the repository; then the
  files of `dist/` become a zip archive with stored entries, written as a byte array
  (`twin::uiArchive()`). To work on the page without linking qjsx again: `npm run build`
  in `host/twin/ui`, and the hidden option `qjsx agent ... --ui-dir host/twin/ui/dist`.
- **Not done**: other parts (other displays: SSD1306; touch with several fingers), UART
  devices played by models,
  in the analyzer the Auto mode, an adjustable holdoff and position of the trigger,
  decoders; `pin.pwm` for the models of the parts; the speed of the board simulated, test
  scenarios, signals (values that change over time, scripted in the page), more boards
  (TODO.md).

### 6.7 Permissions of a program of the PC

> **Status: done 2026-11-12 (design agreed with the user the same day), tested in Debug
> by `tests/run-tests.sh` (12 checks with `tests/fixtures/permissions`).**

Goal (user): a bug in the JS of a program running on the PC must not be able to wipe a
disk. Model: Deno's — nothing is allowed unless granted.

- **Where it applies**: a program of the PC, i.e. `qjsx run script.js` and `qjsx run
  app.qjspkg`. A **device has no
  permissions** (user): its working folder is the board's data folder (`process.cwd()`,
  base of relative `fs` paths) and everything is allowed; but the desktop agent and the
  twin, which run on the PC's own disk, **simulate the partition of a board**: their
  programs reach no file outside `<storage>/data` (`board::confineFiles()`, true on the
  desktop board, and on the ESP32 since 2026-11-13, where `fs` is confined to `/data`;
  network, serial ports and environment stay free). The tool's own commands
  (`qjsx build`, `deploy`...) have no permissions either.
- **Kinds**: `read` and `write` (folders; `sys/fs`), `net` (`host` or `host:port`;
  `listen` and `connect` of `sys/net`), `env` (variable names; the others are left out of
  `process.env`), `serial` (port names; `new Serial`, and `list()` needs some port). Each is
  nothing, a list, or everything. Code loading is not checked (the modules a script imports
  are read whatever the permissions, as in Deno).
- **`qjsx.json`**, copied into the manifest by `qjsx build` (part of the build id):

  ```json
  "desktop": {
      "rootFolder": "${userAppDataFolder}",
      "permissions": {
          "read":  ["${rootFolder}", "${executableFolder}/config"],
          "write": ["${rootFolder}"],
          "net":   ["api.example.com:443"],
          "env":   ["HOME"],
          "serial": ["COM3"]
      }
  }
  ```

  each kind is `true`, `false` or a list; a path starts with a variable (followed by `/` or
  nothing) or is absolute, else `qjsx build` refuses it. Variables: `${executableFolder}`
  (the folder of the package file; the name dates from the executables of the former
  `qjsx build --executable`),
  `${userAppDataFolder}` (`%APPDATA%/<name>`, `~/Library/Application Support/<name>`,
  `$XDG_DATA_HOME/<name>` or `~/.local/share/<name>`; not created), `${currentFolder}` (the
  current folder at launch), `${rootFolder}` (needs `rootFolder`). Without `permissions`,
  a root folder may be read, not written; without anything, nothing is allowed.
- **Root folder**: the program's `process.cwd()`, base of its relative `fs` paths. From
  `--qjsx-root-folder=<folder>` (an option of `qjsx run`, before the script), else the
  environment variable `QJSX_ROOT_FOLDER`, else
  `rootFolder` of the manifest. The root of a file system (`/`, `C:/`, `//server/share`) is
  refused: nothing runs.
- **`qjsx run` options**, before the script (after it, the arguments are the program's):
  `-A` / `--allow-all`, `-R` / `--allow-read[=folders]`, `-W` / `--allow-write[=folders]`,
  `-N` / `--allow-net[=hosts]`, `-E` / `--allow-env[=names]`, `--allow-serial[=ports]`,
  `--qjsx-root-folder=<folder>`; lists separated by commas, no list = everything. With a
  package they add to its `desktop` section.
- **Checks**: one place per kind (`rt::Permissions`, `common/runtime/permissions.*`): the
  permissions of a run are those of its thread (`thread_local`, set by `rt::runProgram` from
  `RunHooks::permissions`), so the twin's page (a tool runtime) and the device program can
  run side by side. A path is compared by its **real path** (`files::realPath`: absolute,
  `.` and `..` resolved, links and junctions of the existing part followed, the missing part
  appended); a granted folder is resolved once, when granted. A path whose first missing
  component is a dangling link is refused (a write would land at the link's target). A
  recursive `rmSync` never follows a link (it removes the link, not its target). On Windows
  paths, hosts and variable names are compared without case. A refusal throws a system
  error `EACCES` whose message names the access and says how to grant it.
- Built by `host/permissions_host.cpp` (manifest read in a short-lived JS context before the
  run, variables, root, options).
- **Limits**: a guard against bugs, not an isolation — another process can still change the
  links between the check and the use; `eval` is not concerned (there is none outside the
  tool); on the devices `files::realPath` only normalizes (no links on their file systems).

---

### 6.8 Flashing from the tool (`qjsx flash`)

> **Status: written on 2026-11-19 for the ESP32 family**, tried on the Waveshare ESP32-P4
> kit (its USB Serial/JTAG) and on the WT32-SC01 (an original ESP32 behind a CP210x
> bridge): the firmware written and checked, the agent answers after; on an ESP32-S3
> on 2026-12-10 (the ITEAD Open Nextion 3.5, CH340K bridge: four files, the
> application of 1.19 MB in 30 s). Not tried: the Tab5. UF2 (RP2350) and PJRC's loader
> (Teensy): later.

**Why** (user): whoever gets a release of qjsx must have no tool to install to put its
firmware on a board: no Python, no esptool, no ESP-IDF.

```bash
qjsx flash --port COM32 --board waveshare-p4-module-7a
qjsx flash --port COM32 --firmware ports/esp32/build-waveshare-p4-module-7a [--baud 921600]
```

- **Flashers** (user: flashers only, not a general plugin system): external JS files next
  to the executable, `flashers/<family>.js` (sources in `flashers/` of the repository,
  copied by the build as `boards/`). A flasher imports nothing and exports
  `async flash({ port, firmware, baudRate, log })`: it gets the open serial port (a
  `Serial` of `device/serial`, at 115200 bauds) and the files (`firmware.files`: name,
  address, bytes; `firmware.flashSize` in bytes). Fixing one, or adding a family, needs
  no build of qjsx.
- **Firmware folders**: `firmware/<board>/` next to the executable (`--board`), with its
  files and `firmware.json` (`flasher`, `chip`, `flashSize` as "16MB", `files`: address
  and file). `--firmware <folder>` takes any such folder, or a build folder of ESP-IDF:
  its `flasher_args.json`, written by every build, gives the same facts. The folders of a
  release are not assembled yet.
- **The tool's side** (`host/js/flash.js`, `qjsx:flash`): reads the description and the
  files, loads the flasher with a dynamic import of its path, opens the port, closes it
  whatever happens.
- **`flashers/esp32.js`**: the serial loader of the ROM, nothing loaded into the chip (no
  "stub"), no compression. Written from Espressif's documentation of esptool only (the
  pages are listed at the top of the file); no code of esptool was read. In order: the
  chip put in download mode by DTR / RTS and synchronized (two ways tried in turn: the
  reset of a USB-serial bridge, then the one of a USB Serial/JTAG); the chip id asked
  (`GET_SECURITY_INFO`; a loader without it is an original ESP32) and compared with the
  one in the header of each image, which refuses a firmware of another chip before
  anything is erased; the flash attached and its size told; the speed raised
  (`CHANGE_BAUDRATE`, then `setBaudRate` on the port, without reopening it); each file
  written in blocks of 1024 bytes and checked by the MD5 the loader computes on the flash
  (MD5 written in the file, RFC 1321); the chip restarted by RTS.
- **What the documentation does not say**, settled by the trial on the ESP32-P4: the
  reset sequence of the USB Serial/JTAG, blocks of 1024 bytes, the values of
  `SPI_SET_PARAMS` besides the size, the new speed applied once `CHANGE_BAUDRATE` is
  answered, and the chip id of `GET_SECURITY_INFO` being the one of the image header
  (18 on the P4).
- **Measured**: Waveshare ESP32-P4 (USB Serial/JTAG), the four files of the firmware
  (1.38 MB) written and checked in about 19 s, the application (1.35 MB) in 18.4 s;
  WT32-SC01 (original ESP32, CP210x at 921600 bauds), three files (1.15 MB) in about
  31 s, the application (1.12 MB) in 30.2 s.
- **Tests**: `tests/flasher.test.js` (26 checks, in run-tests.sh) gives the flasher a
  port played in JS, which behaves as the loader of the ROM (frames, commands, the lines
  that reset the chip): the two ways in, an original ESP32, an image of another chip,
  a flash that holds something else, a chip that never answers. Since 2026-12-10 also
  `chipInfo()` (37 checks in all).
- **`qjsx chip --port <port>`** (user, 2026-12-10): which chip a board has and its base
  MAC, read through the same loader of the ROM, whatever the board runs (no qjsx
  firmware needed); the chip restarted after. The flasher exports
  `async chipInfo({ port, log })` -> `{ chip, mac }`: the name from the chip id of
  `GET_SECURITY_INFO`, the MAC from two eFuse registers read by `READ_REG` (low 32 bits,
  then the high 16). The addresses are known for the original ESP32, the ESP32-S3, the
  ESP32-C6 and the ESP32-P4 (`MAC_EFUSE` of flashers/esp32.js); tried on boards against
  `esptool read-mac`: aqua (S3), the Tab5 (P4), the WT32-SC01 (ESP32), a C6 board
  (esptool's "BASE MAC"; it also prints an 8-byte form with ff:fe inserted, for IEEE
  802.15.4). Another chip gives `mac` null.

## 7. Open points and points to verify

### 7.1 To verify (flagged as such in the sources)

- Running the bytecode straight from flash with `JS_READ_OBJ_ROM_DATA`: done since
  2026-11-16 (change S, 4.1 "Executed in place"); the tables of variables in place (its
  step 3) since 2026-12-10 (change AI); still open from that work: the fingerprint of the
  names checked at the upload, the RP2350.
- js-debug target type for the "attach" configuration: settled, `node` (3.9, 6.5).
- The explanation of the microbench differences (inlining of `static` functions by gcc) is an
  unverified hypothesis.

### 7.2 Open tasks (`TODO.md`)

| Task | State |
|---|---|
| Analyze the possible optimizations of the engine (later), starting from the microbench differences (−48% to +27%) | open |
| Send JS sources (files, folders) to the target | done differently: `qjsx deploy` sends a `.qjspkg`, written to flash by the agent (4.3, 5.5) |
| Make it easier to write C objects visible in JS | done: binding library (5.3) |
| Decide what to remove from `quickjs-libc` | done: it is not used; the project's modules replace it (5.4) |

### 7.3 Points not designed yet

Most of the points this list held were settled when the code was written (framing, hashes,
keys of `qjsx.json` and of the manifest, commands, position kinds: see sections 4 and 6).
Still open:

- Writing back the variables modified by an evaluated expression: the wrapper function
  receives the variables as parameters, so an assignment in an evaluated expression does
  not reach the program (decided 2026-11-11: a variable is changed with `SET_SLOT`,
  `Debugger.setVariableValue`); whether to do more is open.
- Behaviour of the `trace` command.

### 7.4 Inconsistencies between sources

The inconsistencies noticed when this document was written have been fixed in the sources:
- breakpoint detection by two dispatch tables is indeed the decision taken;
- the device's bytecode is stripped of positions, sources and variable names, identical in
  debug and in production: all the debug info is in the host-side sidecar;
- no build for a device contains the compiler, even in debug ([quickjs-map.md](quickjs-map.md)
  has been updated).

---

## 8. Appendices

### 8.1 Related documents and tools

| Document | Content |
|---|---|
| [`CLAUDE.md`](../CLAUDE.md) | index of the decisions, the boards, repository layout, build, working rules |
| [decisions.md](decisions.md) | every decision taken, in full (moved from `CLAUDE.md` on 2026-12-09) |
| [boards.md](boards.md) | each board: chip, port, MAC, what was tried; the ports' folders; the toolchains |
| [`TODO.md`](../TODO.md) | tasks of the author of the project |
| [quickjs-map.md](quickjs-map.md) | map of `quickjs.c` (modules, dependencies, compiler couplings, debugger entry points) and description of the split version |
| [quickjs-items.csv](quickjs-items.csv) | every item of `quickjs.c`: module, kind, name, lines |
| [quickjs-split-perf.md](quickjs-split-perf.md) | original against split: tests, sizes, compile times, microbench |
| [tools/quickjs-split/README.md](../tools/quickjs-split/README.md) | generator of the split, regeneration, tests |
| [`tools/quickjs-split/split-config.js`](../tools/quickjs-split/split-config.js) | line ranges, exceptions, patches |
| [`tools/quickjs-split/split.js`](../tools/quickjs-split/split.js) | the generator |
| [`tools/quickjs-split/regen.sh`](../tools/quickjs-split/regen.sh) | regeneration of `engine/qjsx/` |

### 8.2 Repository layout

| Path | Content |
|---|---|
| `engine/qjs-bellard/` | upstream QuickJS 2026-06-04, unmodified |
| `engine/qjsx/` | the engine actually built: the same engine split into files by the generator, then modified by hand (2.2, 2.3) |
| `common/jsbind/` | the C++ ↔ JS binding library (5.3) |
| `common/runtime/` | event loop, platform interface, memory, files, path names (`paths.h`: join, base name, extension, folder), package reader, SHA-256, modules shared with the devices (5.1, 5.4) |
| `common/board/` | `board.h`: what the common code needs from a board (5.5) |
| `common/agent/` | the device agent: protocol, deployment, files of the data folder, debugger stub, profiler, runner of the installed package (4.3) |
| `common/hal/` | interfaces of the hardware (5.4) |
| `common/device/` | the `device/...` modules, written once over `common/hal/` (5.4) |
| `host/` | the `qjsx` tool: C++ entry points, host-only modules, commands written in JS (`host/js/`), desktop platform and board, the digital twin (`host/twin/`) (6) |
| `boards/` | descriptions of the boards for the twin (6.6) |
| `lib/stdlib/` | sources of the standard library (4.5) |
| `ports/` | device firmwares: `cmake/` (common build), `freertos/` (shared by the FreeRTOS ports), `esp32/`, `rp2350/`, `imxrt1062/` (5.5) |
| `tests/` | `run-tests.sh`, the test scripts and their fixtures |
| `tools/` | `quickjs-split/` (generator of the split engine, its test build and microbench), `rom-atoms/`, `profile/`, `embed-js.lua`, `embed-types.lua`, `embed-twin-ui.lua`, `idf.ps1`, `pico.ps1`, `teensy.ps1`, style and documentation checks |
| `doc/` | documentation |
| `premake5.lua` | build of the desktop tool (2.8); `--cross=linux-arm`: the same tool for a Linux board (5.5) |

### 8.3 Glossary

The names used in the code and in this document are explained in
[glossary.md](glossary.md).
