# qjsx

JavaScript runtime based on QuickJS (Fabrice Bellard), targeting desktop (Windows, macOS, Linux)
and ESP32 with PSRAM. Current work: a QuickJS debugger usable from VS Code.

Name (user, 2026-11-11): the project, the tool and its command are called `qjsx` (formerly
`espjs`): `qjsx build`, `qjsx.json`, embedded modules `qjsx:name`, engine comments marked
`qjsx:`, defines `QJSX_*`. The engine keeps its folder `engine/qjsx`; its libraries are the
premake projects `qjsx-engine` and `qjsx-engine-target`. The working folder on the disk is
`C:\dev\rlibre\qjsx` (moved there on 2026-11-19, from `C:\Sandbox\espjs`).

## Decisions taken (do not reopen without the user)

- Engine: QuickJS by Bellard, version 2026-06-04 (`engine/qjs-bellard/VERSION`). Not quickjs-ng.
  mquickjs was evaluated and rejected (ES5 subset: no Promise/async, classes, modules...).
- Debugger client: VS Code through its built-in js-debug, so the protocol is CDP (not DAP).
- Debugger architecture: a minimal C stub inside the target exposing primitives (frames,
  slots, properties, loading and calling bytecode); the CDP adapter (proxy) is written in JS
  and runs on the development machine in a host QuickJS executable (not Node), which embeds
  the compiler: it compiles evaluated expressions and produces scripts' bytecode and debug
  info. quickjs-libc has no sockets and its Windows event loop only waits on stdin, timers
  and workers: the host needs C modules for an event loop, TCP sockets and the serial port.
  Desktop-only debugging is not a goal.
- Links between host and ESP: serial (UART, COM/USB), WiFi and wired network (TCP). The
  debug protocol must be transport-agnostic.
- Breakpoints/stepping: two dispatch tables (option C) chosen. Debug info (enriched pc2line
  with statement-start flags, function ids, variable scopes by pc) lives in a host-side
  "sidecar" cache indexed by a build id stored in the bytecode; the proxy checks source /
  bytecode / sidecar consistency. Evaluation: the proxy wraps the expression in a function
  whose parameters are the visible variables, compiles it on the host, the stub runs it.
- C++ <-> JS binding library (replaces the user's current uart/console code, which has bugs):
  C++17, header-only, NO std:: at all, no C++ exceptions, no RTTI. Agreed design:
  - errors: "first error wins" slot per call; `return js::fail(...)` (convertible to any return
    type), `js::fail<js::RangeError>()`, `js::failSystem()`; JS exceptions from callbacks are
    captured automatically; the boundary throws.
  - constraints carried by types: `js::Range<int,a,b>`, `JS_ENUM(Name, a, b)` (JS passes strings),
    `JS_STRUCT(Options, fields...)` for options objects (C++ defaults, unknown fields rejected).
  - own types: `js::Str`, `js::Bytes`, `js::Buffer`, `js::Function`, `js::Value`.
  - classes: `JS_CLASS(Name)` inside the class + `JS_EXPORT(member)` marker before each exposed
    method/field (`__COUNTER__` + overloaded static registrars, slots 0..63 scanned at compile
    time); JS constructor = optional `init(...)` method (C++ constructor has no arguments);
    fields become properties (read-only if const); `JS_MODULE(name, classes...)`.
  - destructor = safety net only (called by the finalizer, no JS allowed inside); explicit
    `close()`; `js::Value` members auto-register for GC marking (registered while the object is
    being constructed); `js::keepAlive(bool)` while an object has pending I/O (Node-like).
  - .d.ts typings for VS Code can be generated from the declarations.
- Event loop (all platforms, host and ESP): one JS thread; event producers (drivers, I/O
  threads, ISRs on the ESP) post messages into a single bounded queue (FreeRTOS queue on the ESP,
  mutex + condition/event on the host). The loop drains promise jobs, waits for the next
  message or timer, dispatches it on the JS thread. Messages carry a source id + generation,
  never raw object pointers. quickjs-libc's event loop is not used. The debugger stub's
  transport is one more producer; while paused, a mini-loop only handles debugger messages.
- JS libraries: `.qjslib` (agreed and IMPLEMENTED 2026-11-11; extension chosen by the user,
  consistent with `.qjspkg`; `doc/architecture.md` 4.5). Replaces the JS modules embedded in
  the firmware as source (`path`), which cannot load on a device (no compiler):
  - NAMES (user, 2026-11-11, on the model of `node:path`): every library module is named
    `<library>/<module>` and imported by that name: `import { join } from "stdlib/path"`,
    `import { read } from "sensors/bme280"`. The standard library is `stdlib`. Native modules
    are named with the reserved prefixes `sys/` and `device/` (`sys/fs`, `device/gpio`: see
    "Names of the native modules", DONE 2026-11-11). No short-name aliases;
  - a `.qjslib` is a zip laid out like a `.qjspkg` (manifest kind "library": name, version,
    compiler, natives, modules with their imports; `src/`, `debug/`, `bytecode/` as a cache);
    it always contains its sources (user: the FILE is what is delivered, not the source
    folder). `.d.ts`: not done;
  - `qjsx mklib [dir] [--output file]` makes one from a library project (`qjsx.json` with
    `name`, `version`, `modules`: module name -> source file); a public command, for the
    users' own libraries too (`host/js/library.js`);
  - the standard library: sources in `lib/stdlib/` (`path`, later the JS layers of the
    hardware modules); the build makes `stdlib.qjslib` next to the executable (premake
    post-build step running the tool just linked); the tool finds it from `process.argv[0]`,
    now the full path of the executable (`host/platform/executable_path.cpp`). The host
    executable ALSO embeds the same sources under the same names, for its own commands
    (`mklib` runs before `stdlib.qjslib` exists) and for `qjsx run script.js`;
  - other libraries are declared in `qjsx.json` (`"libraries"`: paths of `.qjslib` files);
  - `qjsx build` follows the static imports of every module of the program and copies into
    the `.qjspkg` every library module used, WHOLE (no function-level tree shaking),
    transitively; the bytecode of the `.qjslib` is used when the compiler id matches, else
    the module is recompiled from its source; the debugger sees them (sidecar and source in
    the package). A `sys/...` or `device/...` name is a native module, listed in `natives` of
    the manifest; a bare name (`fs`) is an error;
  - the firmware contains no JS at all, only native modules; the device loader finds library
    modules in the package like any other. DONE 2026-11-11: the agent lists the native
    modules of its firmware in the HELLO answer (`NATIVES`, from rt::countNativeModules /
    nativeModuleNameAt) and `qjsx deploy` refuses a program that imports another one
    (`upload()`, host/js/deploy.js); an older firmware is not checked;
  - dynamic `import()` is FORBIDDEN in programs built by `qjsx build` and in libraries (PC
    and devices alike), so the dependency graph is complete at build time: a compiler flag
    (`JS_EVAL_FLAG_NO_DYNAMIC_IMPORT`, engine change J) makes it a syntax error with its
    position. The tool's own JS (`qjsx:*`) is not concerned.
- Package of another engine (agreed and IMPLEMENTED 2026-11-11; `doc/architecture.md` 4.1,
  engine change K). The manifest of a package records `bytecode`, the bytecode version of the
  compiler (`JS_GetBytecodeVersion()` = BC_VERSION, 0x45 today; NOT the compiler id text, which
  changes with every qjsx version). Checked twice: the agent refuses `UPLOAD_BEGIN` when the
  number is not its own (nothing written, the installed package stays); the loader
  (`startPackage`) refuses to run such a package, on a device and with `qjsx run`. A package
  without the field is refused too. RULE: every engine change that alters the bytecode
  (opcodes, serialization) bumps BC_VERSION. A `.qjslib` records it too: a library made by
  another compiler is NOT refused (it holds its sources), its modules are compiled again and
  the build says so. Proposed, not done: a test that fails when the bytecode of a reference
  source changes (reminder to bump BC_VERSION).
- Compile warnings (agreed and IMPLEMENTED 2026-11-11, engine change K): `qjsx build` and
  `qjsx mklib` print `file:line:column: warning: ...` (in ENGLISH, user) for a direct
  `eval(...)`, `Function(...)` and `new Function`, which throw on a device; a warning, not an
  error (the build succeeds). Syntactic detection in the compiler
  (`JS_SetCompileWarningHandler`); indirect uses are not seen.
- Build package: one zip archive per build, extension `.qjspkg` (same extension for the full
  package and the reduced one sent to the ESP; the manifest says what it contains; DONE
  2026-11-11: `upload()` sends `manifest.json` with `"reduced": true` and its scripts without
  `debug` / `source`, and `bytecode/` only; same build id),
  entries stored without compression (no dependency; lets the ESP execute bytecode in place
  from flash via esp_partition_mmap + JS_READ_OBJ_ROM_DATA, to verify). Layout:
  `manifest.json` (format version, build id, compiler id, scripts: path, script build id, source
  hash), `bytecode/` (what goes to the ESP), `debug/` (one JSON sidecar per script), `src/`
  (exact copy of compiled sources). Sidecar positions are byte offsets in the source; the
  proxy derives CDP lines/UTF-16 columns. Script build id = hash of its bytecode with the id
  field zeroed. The proxy indexes the packages it finds to resolve the build ids reported by
  the stub.
- Stub <-> proxy protocol ("device agent": debug AND deployment):
  - framing on every link (serial and TCP): `0x00 | COBS(magic | version | CRC-16 | message) | 0x00`;
    on serial, bytes that do not decode as a valid frame are console text; during a session the
    stub wraps console/printf/ESP-IDF logs into `Log` messages.
  - encoding: hand-written CBOR subset (ints, floats, strings, bytes, arrays, integer-keyed maps).
  - objects stay on the target behind handles grouped like CDP object groups (`pause` released on
    resume, `console`, `persistent`); primitives travel inline; names never travel (sidecar).
  - requests are numbered (duplicates answered again, not re-executed); bad-CRC frames dropped;
    max message size negotiated in `Hello`; big payloads chunked (Upload Begin/Chunk/End).
  - messages: Hello; Pause/Resume/Step/SetStopPoints/SetPauseOnExceptions; ListScripts;
    GetStack/GetFrameSlots/GetProperties (getters never run implicitly)/GetInternals; SetSlot;
    LoadFunction + Call (js-debug helpers loaded once); Release; events Paused/Resumed/
    ScriptLoaded/Log/UncaughtException; plus deployment: write a `.qjspkg` to flash, list files,
    restart.
  - TCP: stub disabled by default, token required in `Hello`.
- Stepping: over = next statement start in the same or a calling frame; into = next statement
  start anywhere (native functions are stepped over, JS callbacks from C are entered); out =
  next statement start in a calling frame. Frames compared by ACTIVATION NUMBER (user,
  2026-11-11, replaces the C stack address and the stack depth): a new `JSStackFrame` field set
  to 0 when the frame is created (one store per call; async/generator states are zeroed by
  their memset), given a unique 64-bit number by `JS_DebugGetFrame` the first time it is asked
  (`JSDebugFrame.id`); an async/generator frame keeps its number across `await` / `yield`. At
  the start of a step the stub records the numbers of the frame and of all its callers; over
  stops in the frame or a recorded caller, out in a recorded caller. Engine change: microbench
  to redo. End of chain (user, 2026-11-11, as V8): when no recorded frame is on the stack any
  more, the step becomes an "into" and stops at the next statement run (next callback, often
  the awaiter of an async function), never in the start frame. An over from an ASYNC function
  (`JSDebugFrame.is_async`) records only that frame and waits for it (over `await` stays in
  it); a generator suspended by `yield` goes back to its recorded caller. A step started at a
  return position no longer counts its own frame. Known limit: an async function ending by an
  exception after an "over" from inside it leaves stepping on until the next pause.
  IMPLEMENTED 2026-11-11 (engine change L, which also fixed async/generator frames seen as
  native by core/debug.c); tested in Debug only, final test (Release, upstream tests,
  microbench, board) still to do. Stop at
  the start of a `catch` clause and at function end (each `return` + implicit return) to show
  the return value.
- Pause on exceptions: "all" pauses at the throw, before unwinding. "uncaught" (user,
  2026-11-11, replaces the `sf->call_sp` design, IMPLEMENTED the same day, engine change M): the engine predicts at the throw,
  only when a hook is set (no cost on the hot path): in the throwing frame by scanning its
  real stack for catch offsets; in each calling frame STATICALLY, by checking in its bytecode
  whether its pc lies in a try region (from an `OP_catch` to its handler); offset 0 = iterator
  close and a `gosub; throw` / plain `throw` handler (finally rethrow,
  js_debug_is_rethrow_handler) do not count; an async function frame counts as caught (the
  exception becomes a rejection); reaching the bottom of the stack = uncaught. Result in a new
  `JSDebugEvent.uncaught`; the stub pauses in "uncaught" mode only when it is true. Known
  approximation: a throw in a promise callback (`then`) is seen as uncaught. Unhandled
  rejections reported via the promise rejection tracker: not done.
  The pause is shown at the throwing statement (engine change AD, 2026-12-08: `pc - 1`
  given to the hook, as build_backtrace; before, the next statement).
- Dispatch after JS run outside the call opcodes (engine change AE, user 2026-12-08):
  `REFRESH_AFTER_CALLOUT()` guarded by `rt->debug.hook` after 17 slow paths (properties,
  apply, iterators); conversions / instanceof / with left out. Rejected: every frame
  checked while debugging ("1.5 to 2 times slower": unacceptable, user), `sf->dispatch`.
- Debugger step 4 (user, 2026-11-11, IMPLEMENTED the same day; tested in Debug on the desktop agent and on the ESP32-S3: debugger 72/72, proxy 30/30, cdp 53/53), besides the "uncaught" prediction above:
  - `qjsx debug --restart` (opt-in, off by default): on `Runtime.runIfWaitingForDebugger`
    (js-debug sends it once its breakpoints are set) the server sends RUN, so the program
    starts again with the debugger attached and each module waits at SCRIPT_LOADED for its
    breakpoints: startup code can be debugged, and VS Code's Restart restarts the program.
    Only the program restarts, not the chip. REPLACES the persistent `--wait-debugger` flag
    (dropped for now; to reconsider only to debug what follows a real chip reset);
  - `this` of the frames: read at the pause for the frames whose function has a `this`
    slot (ScriptInfo.thisSlot); elsewhere `undefined`, described as not available;
  - object previews (CDP `preview`) built on the host when js-debug asks for them: one more
    GET_PROPERTIES per object, at most 5 properties, nested values by their description;
    to measure on the board (next step if too slow: a small preview added by the stub).
  - Conditional breakpoints, logpoints, hit counts: postponed (TODO backlog).
- Package in RAM and restart after deploy (agreed by the user 2026-11-12, IMPLEMENTED the same
  day, Debug suite 66 OK; TRIED on the ESP32-S3 2026-11-12: deploy --ram, device info, reset
  drops it, deploy --reset, then debugger 72/72 (one run 71/72 just after a deploy --reset,
  not reproduced in 3 runs), proxy 30/30, cdp 53/53; RP2350 and STM32 not now, user):
  `UPLOAD_BEGIN` with `VOLATILE` (key 44)
  loads the package in RAM (`common/agent/ram_storage.*`, exact size from the C heap via
  `memory::tryAllocate`, the only allocation allowed to fail; refused with "not enough RAM"),
  nothing written to flash; RUN starts it instead of the installed one; lost at a chip restart
  (the desktop agent's RESET drops it); a flash install drops it; INFO reports `VOLATILE`.
  Deviation from the proposal: RAM comes from the C heap on every board (not PSRAM per
  board). Tool: `qjsx deploy --ram` (warning printed), `qjsx debug` uploads the project's
  latest package in RAM by default (`--no-upload` to skip; RUN, or STOP with --restart);
  `qjsx deploy --reset` (flash only, refused with --ram): RESET then `Device.reopen` (retries
  until HELLO answers, 20 s), the program starts at boot.
- Digital twin of a board (design agreed by the user 2026-11-12, IMPLEMENTED the same day for
  the YD-ESP32-S3, `doc/architecture.md` 6.6; Debug suite 74 OK, `tests/twin.test.js` 17
  checks, page tried in the browser pane): `qjsx agent --board <name | file.json>
  [--ui-port 8090]`; board JSON in `boards/` (copied to `bin/<config>/boards/` by the
  build); `host/twin/sim/twin.cpp` (hal::gpio: output latch wins, then open drain at 0, then what
  the page forces, then pulls incl. the board's for an active-low button; change handler
  called at once on the changing thread), `twin_rmt.cpp` (hal::rmt: send lasts its ticks,
  done on a "twin rmt" thread, bytes kept per pin), `twin_module.cpp` (native
  `qjsx:twinboard`, registered only in a twin); only the board's natives offered to the
  program (`rt::setDeviceNativeModules`), its `process.platform`, agent name "qjsx twin";
  page server `host/twin/js/server.js` (`qjsx:twin/server`) run by the hidden command
  `qjsx twin-ui` in a second JS runtime on its own thread (4 MB stack); it must print
  nothing (one output sink per process). No executable involved (user asked, 2026-11-12):
  the tool plays the board. PAGE IN X4JS (user, 2026-11-12, DONE the same day, Debug suite
  88 OK, tried in the browser pane): `host/twin/ui/` (x4js project, `npm install` done with
  the user's agreement; `node_modules/` git-ignored; `dist/` KEPT in git with
  `dist/sources.crc32`); messages x4js `{ msg, params }` on WebSocket `/ws`, subprotocol
  `messaging`; embedded as a stored zip by `tools/embed-twin-ui.lua` (runs `npm run build`
  when the sources changed and node_modules exists, else warns); hidden option
  `qjsx agent --ui-dir <folder>` to serve the page from disk. Page (user, 2026-11-12): header
  (microprocessor logo SVG, title, board, link state, settings button), settings in a
  `SettingsView` page in a `Dialog` (theme, used pins only; kept by the browser with
  `loadPState`), panels shown / hidden by a CONTEXT MENU, layout kept (`persist`); ONE font
  size, 12px (user: `--font-size` of x4 set on :root; no other font-size); x4js is READ-ONLY for us (`node_modules`; the user
  fixes x4 himself and publishes it on npm); types: `tsc --noEmit -p host/twin/ui` (tsc is
  on the machine). Everything of the twin lives in
  `host/twin/` (user): `sim/` (C++), `js/` (embedded as `qjsx:twin/<name>`), `ui/`, later
  `parts/`; `qjsx:twin` = the PUBLIC API of the component models (design in TODO.md).
  PARTS (agreed and IMPLEMENTED 2026-11-12, `doc/architecture.md` 6.6, Debug suite 94 OK + 1
  fixed and run again alone, `tests/twinparts.test.js` 21/21): a part = a model (JS, in the twin's runtime, never the
  program's) + a view; `host/twin/api/twin.js` = `qjsx:twin` (`Part`, `Registers`,
  `board.pin/i2c/rmt/now/supply`, `pin.voltage`); parts of qjsx in
  `host/twin/parts/<model>/model.js` = `qjsx:twin/parts/<model>` (button, ws2812, bme280,
  potentiometer); a project's part = `"model": "./folder"` (model.js, optional view.js);
  `host/twin/js/parts.js` builds them (ids unique; first error: the agent prints it and
  exits, `twinboard.ready`); `host/twin/sim/twin_bridge.cpp` posts the hardware events to
  the twin's runtime (pins watched by parts, RMT bytes / pulses, I2C transfers waited
  synchronously by the program's thread, timeout = the transfer's; the twin never waits
  for the program); pin priority: program output > open drain at 0 > page force > part
  drive > pulls (program's, then part's), `conflict` flag. RESET button (user,
  2026-11-16: in the board description, not in the page header): a `button` part with
  `"reset": true` and no pin, released = `board.restart()` of qjsx:twin
  (`twinboard.reset()` -> `rt::requestRestart()`, as `qjsx device reset`), in both
  boards. A strip of several LEDs is drawn as small flat squares in a grid (user: no
  glass effect), a single LED as a round lens. Color of a lit LED on the page
  (controls/led.ts): the values are LED light; cube root of EACH channel (a weak
  one counts more: [5, 25, 12] nearly cyan on the board), then a matrix from the
  WS2812's LEDs (625 / 520 / 470 nm, CIE 1931) to linear sRGB, rows summing to 1
  (equal values = white: [64, 64, 64] is white on the board), out-of-gamut
  colors brought back by adding white, then sRGB; brightness = cube root of the
  strongest channel from 0.35 (user, 2026-11-16, replaces a blue x 2 that made
  white light blue; to refine later: a table, user). Boards: `kind` -> `model` + `id`
  (`boot` button, `rgb` ws2812), `"adc"` section. Project: `qjsx agent` in the folder (or
  `-p / --project`) reads `"twin"` of `qjsx.json` (`board`, `parts`, optional `ports` {
  agent, ui, usb, uart }); `"target": "twin"` = tcp:127.0.0.1:<ports.agent | 5555>. Page:
  three levels of views (state list; `static controls` slider / knob / switch / select /
  button / value / led; `createView(x4, part)` of a project's view.js), section "Buttons",
  part titles "label · model" with the live use of their pins, I2C sections only for an
  open bus with no part (trace of the transfers, frequencies), console of the parts.
  User's UI rules: show the page (with its URL) before running the tests; one font size;
  knobs of a fixed width; no exaggerated effects.
- File access of a PC program (agreed with the user 2026-11-12, IMPLEMENTED the same day,
  `doc/architecture.md` 6.7, Debug suite 86 OK; a DEVICE HAS NO PERMISSIONS, user: the runner
  only sets its working folder, EXCEPT the desktop agent and the twin (same runner code, on
  the PC's disk): `board::confineFiles()` (true only in board_host.cpp) limits their files to
  `<storage>/data` (user, 2026-11-12; net / serial / env stay free); `rt::Permissions` in common/runtime/permissions.*, built by
  host/permissions_host.cpp, checked in fs / net / serial / process.env). Before it, the
  discussion: today
  `sys/fs` is unrestricted on the PC (exe, `qjsx run`) and only relative paths are rooted in
  `<storage>/data` on the desktop agent / twin (absolute paths and `..` escape). Goal (user):
  a JS bug must not be able to wipe a disk. Agreed so far, on Deno's model: a `"desktop"`
  section in `qjsx.json` (copied into the manifest) with `"rootFolder"` and `"permissions": {
  read, write, net... }`; NOTHING allowed by default; the program running as a device (board,
  agent, twin) keeps the board's rules (its data folder), not `desktop`. Variables (names
  chosen by the user): `${executableFolder}`, `${userAppDataFolder}` (`%APPDATA%/<name>`,
  `~/Library/Application Support/<name>`, `$XDG_DATA_HOME` or `~/.local/share/<name>`),
  `${currentFolder}` (only when written), `${rootFolder}`. Must work on Windows, macOS and
  Linux. Also agreed (user, 2026-11-12): `rootFolder` declared without `permissions` = read
  allowed in the root, write refused; a root at a file system root (`/`, `C:/`) is refused;
  `qjsx run script.js` gets nothing except what its command line allows (Deno-like
  options); `${userAppDataFolder}` is NOT created at launch; `process.cwd()` =
  `${rootFolder}` for a PC program, as on a board (relative fs paths resolve there); without
  `rootFolder`, `cwd()` is the real current folder (no file access anyway). The root is
  overridden at launch by a reserved command line option (removed from `process.argv`;
  user prefers it: two projects at the same time) `--qjsx-root-folder=<folder>` AND by the
  environment variable `QJSX_ROOT_FOLDER`; precedence: option > variable > `qjsx.json`.
  `${executableFolder}` under `qjsx run app.qjspkg` = the package's folder. `qjsx run`
  options as Deno's: `--allow-read[=paths]` `-R`, `--allow-write[=paths]` `-W`,
  `--allow-net[=hosts]` `-N`, `--allow-env` `-E`, `-A`, plus `--allow-serial[=ports]` and
  `"serial"` in `permissions` (opening a port acts on hardware). `qjsx build --executable`
  (a runner `qjsx-runtime` with the package appended) was REMOVED (user, 2026-11-16: of
  doubtful use): a program of the PC runs with `qjsx run app.qjspkg`; `${executableFolder}`
  kept its name. `qjsx run` options take no prefix: before the script
  name they are qjsx's, after it the program's (as Deno). Paths compared as real
  paths (links resolved); a recursive rmSync never follows a link (removes the link, not
  its target): `removeTree` already used lstat. Tests: never a destructive probe outside
  the test's own folder (user); Git Bash turns a "/" argument into its own folder, so the
  disk root test uses "C:/" on Windows and a script granted nothing.
- Persistent storage on a device (design agreed by the user 2026-11-13, IMPLEMENTED the same
  day for the desktop agent, the twin and the ESP32 (firmware with LittleFS 1.23.1 flashed and
  tried on the YD: 7.9 MB partition, write / read back / '..' refused, kept after a reset,
  deploy --data then the program reads the files); RP2350 not done; tests/datafiles.test.js 34 checks):
  - `sys/fs` unchanged, on LittleFS in the `data` partition mounted on `/data`
    (`board::dataDirectory()`; fs goes through fopen / stat, so the ESP-IDF VFS is enough);
    component `joltwallet/littlefs` (version pinned in `idf_component.yml`, download at
    implementation time); formatted automatically when the mount fails. LittleFS commits a
    file at its close: a power cut keeps the old content whole. No migration of the NVS
    of a client's former C firmware (user);
  - `fs` CONFINED to `/data` on the boards too (`confineFiles()` true, as the desktop agent
    and the twin): the ESP32 VFS also holds `/dev/uart/0`, the agent's link. A program
    cannot read or change its own code: packages and firmware are raw partitions, no
    compiler on the device, `import()` refused;
  - tool commands (names chosen by the user): `qjsx device ls [folder]`, `read <file>
    [local]` (no local: printed), `write <local> [file]`, `rm <file | empty folder>`,
    `mkdir <folder>`, `mv <from> <to>` (replaces an existing file, as Node's renameSync;
    a folder never replaces a file nor the reverse); paths relative to `/data`, `..` and paths outside
    refused by the agent; `qjsx device info` adds used / total of `/data`;
  - agent messages on every link: FILE_LIST, FILE_READ (chunks bounded by the message size
    of HELLO), FILE_WRITE_BEGIN / CHUNK / END (temporary file renamed at END: atomic),
    FILE_REMOVE, FILE_MKDIR, FILE_RENAME; Node-like error codes; allowed while the
    program runs; same on the desktop agent and the twin (`<storage>/data`);
  - project data folder: `"data"` in `qjsx.json` (e.g. `"data/"`), sent by `qjsx deploy
    --data`: every file of the folder written, same names overwritten, the other files of
    `/data` kept (what the program wrote itself stays);
  - code: `common/agent/data_files.{h,cpp}` (agent::DataFiles: paths checked, '..' / '\\' /
    ':' refused, ONE temporary file ".qjsx-write.part" at the root of the data folder
    renamed at the end (user, 2026-12-08: a reserved name, refused to FILE_* and to the
    programs' sys/fs, hidden from FILE_LIST; what a host left is dropped at the next HELLO,
    the temporary file at start),
    the FILE_* handlers in agent.cpp (errors: MESSAGE + ERROR_CODE, Node-like),
    `Agent::setDataFolder(board::dataDirectory())` in runDevice;
    `files::open()`; host `qjsx:devicefiles` (host/js/devicefiles.js), cli.js `device`
    and `deploy --data`, project.js `data`; DeviceError has `code`; jsbind's errno names
    gained ENOSYS and ENAMETOOLONG; ESP32: `board::mountData()` in app_main
    (esp_vfs_littlefs_register, label "data", format if the mount fails),
    `confineFiles()` true, `dataUsage()` = esp_littlefs_info (used = LittleFS's blocks in
    use, no folder walk: user, 2026-12-08; the desktop / twin add up the files); component
    `joltwallet/littlefs` ==1.23.1 (user approved after the check: MIT / BSD-3, no known
    advisory; 1.23.1 fixes an overflow of esp_littlefs_info);
  - SD card later: FatFS on `/sd` (readable on a PC; LittleFS is slow on large volumes; FatFs
    had CVE-2026-6685 / -6688: check them then),
    confinement extended to the list of mount points; on RP2350 / STM32 (no VFS) one small
    layer of ours routes paths to LittleFS or FatFS.
- `device/board` (agreed by the user 2026-11-13, IMPLEMENTED the same day for the twin, the
  desktop agent and the ESP32 (tried on the YD: id = the MAC esptool reads, derived MACs,
  the last line before restart() arrives, the RAM package is lost); tests/board.test.js 15 checks; RP2350 not done; name chosen by the user
  among device/board, device/system, device/identity, sys/os): what belongs to the board
  the program runs on:
  - `board.id()` -> `Uint8Array`, the unique id of the chip (ESP32: base MAC from the
    eFuses, 6 bytes; RP2350: unique id of the flash, 8 bytes; STM32: UID, 12 bytes); the
    program formats it itself;
  - `board.mac(kind)` (ESP32): `"base" | "wifi" | "ap" | "bluetooth" | "ethernet"` ->
    `Uint8Array` of 6 bytes (ESP-IDF derives them from the base MAC);
  - `board.restart(): never` (agreed 2026-11-13): restarts the chip like a power on (ESP32
    esp_restart; the installed program starts at boot, a package in RAM is lost). First
    waits until the pending output is really sent (console / agent link, open
    device/serial ports, USB serial functions), 500 ms at most; then nothing more runs
    (no finally, promise, timer: as process.exit). Twin / desktop agent: what `qjsx
    device reset` does there;
  - twin and desktop agent: the id / base MAC is kept in `<storage>`; when missing, drawn
    at random once and saved (same installation = same id);
  - code: `common/device/board_module.cpp` (registered by the ESP32 port and by `qjsx agent`
    for the desktop agent and the twin; in the natives of boards/*.json); `board.h`
    `chipId()`, `macAddress(MacKind)`, `RESTART_FLUSH_MS` 500; restart through
    `common/runtime/restart.{h,cpp}` (`rt::setRestartHandler`, set by runDevice to the
    runner's reset(); none under `qjsx run`: restart() throws); ESP32 `board::restart()`
    waits for UART0, the UARTs open by device/serial (`hal::serial::drainUntil`) and the
    USB serial functions (`hal::usb::drainUntil`, board_esp32.h), one 500 ms deadline;
    desktop agent / twin: `<storage>/board-id` (12 hex digits, random unicast locally
    administered MAC the first time), MACs base / +1 / +2 / +3;
  - later, with WiFi: `networkInterfaces()` as Node's (with `mac`) in `sys/os`;
  - random: see "Random numbers" below.
- Random numbers (agreed by the user 2026-11-13, IMPLEMENTED the same day for the PC, the
  twin and the ESP32 (flashed and tried on the YD: other values at each run and after
  each chip restart); RP2350: NOT done (user: a later
  pass), it lacks platform::randomBytes and will not link; tests/random.test.js 26
  checks; engine change O):
  - API of the web, global `crypto` (as Node and browsers): `crypto.getRandomValues(a)`
    fills in place an INTEGER typed array (TypeError for a float one, an error named
    "QuotaExceededError" above 65536 bytes) and returns it; `crypto.randomUUID()` (v4).
    The global `crypto` is shadowed by `import * as crypto from "sys/crypto"`: say so in
    the doc; nothing renamed;
  - one source, `platform::randomBytes(buffer, size)` per port: PC BCryptGenRandom
    (Windows), getrandom (Linux), arc4random_buf (macOS), also for the twin and the
    desktop agent; RP2350 the TRNG through pico_rand; ESP32: at boot, before any JS,
    `bootloader_random_enable()` (SAR ADC entropy; it uses the ADC, so never while
    device/adc may run), 48 bytes from esp_fill_random, `bootloader_random_disable()`,
    seed of mbedTLS CTR_DRBG; each call also mixes esp_random() (truly random once the
    RF is on, WiFi later). Reason: esp_fill_random alone is pseudo-random without RF;
  - `Math.random` seeded from that source instead of gettimeofday (QuickJS
    js_random_init, builtins/math.c: on a board the clock starts at 0, so the seed is
    nearly the same at each boot): engine change (a function that sets the seed of a
    context, called by the runtime), commented `qjsx:`, engine-changes.md; bytecode
    unchanged, no BC_VERSION bump. Math.random stays a fast non-cryptographic generator;
  - `randomBytes(size)` in `sys/crypto` (user: "façon Node"), synchronous only, a
    Uint8Array;
  - code: `common/runtime/random.{h,cpp}` (`rt::randomBytes`, `rt::setRandomSeed`,
    `rt::restartRandom`: the platform's source, or xoshiro256** from a seed); globals.cpp
    (`crypto`), crypto.cpp; `createRuntime()` (program.cpp) restarts the sequence and
    seeds Math.random for each run; ESP32: `platform::startRandom()` in app_main
    (board_esp32.h), PSA (`psa_crypto_init` while `bootloader_random_enable()`, then
    `psa_generate_random` XOR `esp_fill_random`); REQUIRES mbedtls, bootloader_support,
    esp_hw_support; Windows links bcrypt;
  - reproducible random in the twin (user): `"twin": { "randomSeed": <integer> }` of
    qjsx.json; absent: truly random. Every run of the program then draws the same
    sequence (getRandomValues, randomUUID, randomBytes, Math.random); draws made by the
    twin's own runtimes (parts) would shift it.
- JS developer manual and typings (user, 2026-11-13, IMPLEMENTED the same day):
  - `.d.ts` WRITTEN BY HAND (user chose this over generation from jsbind: the API still
    moves, callbacks / js::Value need hand types anyway), one NEXT TO EACH MODULE (see
    "TYPINGS" in the coding rules), `@module <name>` in the comment before `declare
    module` (TypeDoc names the module by it); written by three agents from the code,
    then checked by tsc;
  - embedded in `qjsx` as `qjsx:types` (`tools/embed-types.lua`, TYPING_FILES; premake
    rule on `common/runtime/modules/globals.d.ts`);
  - `qjsx build` (cli.js, `host/js/typings.js` = `qjsx:typings`) writes them FIRST (even
    when the build fails) to `<project>/.qjsx/types/index.d.ts` (NOT node_modules/@types:
    npm's name space, and npm install removes it, user) and, when the project has no
    jsconfig.json / tsconfig.json, a jsconfig.json with `"types": ["./.qjsx/types"]`
    (needed: TypeScript 6+ loads no types package by itself; an entry of `types` is
    loaded whatever `include`), `lib: ["esnext"]` (no DOM). An existing configuration is
    NEVER changed: a FRAMED warning (user: "bien visible") gives the line to add; a
    failure to write them is a framed warning too, never a failed build. Checked with tsc
    on a project: real errors found ("open-drain" -> did you mean "openDrain"?);
  - DRIFT TEST `tests/types.test.js` (run by qjsx-tests, which also registers the
    device/* modules for it): every sys/ device/ stdlib module has a typing and the
    reverse; exports, prototype and static names of each class (a JS class of the stdlib
    may set declared properties per instance), members of the global namespaces (own
    names: process / console properties are not enumerable), non-standard globals;
  - manual: `doc/jsmanual/` (Astro 7 + Starlight 0.42 + starlight-typedoc, versions pinned
    in package.json, node_modules / dist / .astro git-ignored): guides written by hand
    in `src/content/docs/guides/`, API reference generated from the typings
    (`tsconfig.typedoc.json` and the list in `astro.config.mjs`: add a new module to both;
    `api-readme.md` = its introduction, needed or the module pages are dropped);
    `npm run build` / `npm run dev` there (`.claude/launch.json` "jsmanual", port 4321).
    PUBLISHED on GitHub Pages, https://rlibre.github.io/qjsx/, by
    `.github/workflows/manual.yml` (at each push to main that changes the manual or a
    typing; actions pinned by commit SHA: the model for the other workflows).
    `.github/CODEOWNERS` (2026-11-19): `* @eco747` (eco747 and ecochard are both the
    user; a third account of his is a collaborator too).
- Conditional breakpoints, logpoints and hit counts are compiled by the proxy and evaluated on
  the ESP itself (no round trip per hit).
- Proxy core without CDP (API agreed by the user 2026-11-11, IMPLEMENTED the same day in
  `host/js/debuginfo.js` and `host/js/debugsession.js`, tested in Debug only; the CDP server
  will sit on it unchanged). Small additions to the agreed API: `PackageIndex(paths, {
  sourceRoot })` (gives `localPath`), `breakpointAt` also returns `pcs` (every offset of the
  statement), `ScriptInfo.thisSlot(number)`, handler `onError`. Two embedded JS modules:
  - `qjsx:debuginfo` (no device): `PackageIndex(folders)` indexes `.qjspkg` by build id
    (manifest only); `DebugPackage` (`buildId`, `main`, `script(module)`, `scripts()`);
    `ScriptInfo` (`module`, `source` from `src/`, `library`, `localPath` or null for a library
    module, `check()` source/sidecar/local file consistency, `location(number, pc, { exact })`
    (level 0 exact: last position <= pc; callers: <= pc - 1), `breakpointAt(line, column)`
    (first statement position from there, innermost function; slides forward like V8),
    `statementStops()`, `functionName(number)`, `scopesAt(number, pc)` (local / block /
    closure, innermost first, internal variables hidden, `this` apart));
  - `qjsx:debugsession`: `DebugSession(device, index, { onPaused({ reason, frames, exception,
    returnValue }), onResumed, onScriptLoaded, onStarted, onExited })`; `attach()`,
    `setBreakpoint(module, line, column?)` -> `{ id, location }`, `removeBreakpoint`,
    `setPauseOnExceptions`, `pause/resume/stepInto/stepOver/stepOut`, `scopes(level)`,
    `properties(handle)`, `setVariable(level, name, value)`, `evaluate(expression, { level })`
    (wrapped in a function whose parameters are the visible variables, innermost wins;
    assignments do not reach the program: use setVariable), `detach()`. On SCRIPT_LOADED it
    sets the statement stops and the kept breakpoints then RESUME; on STARTED it reloads the
    package and re-applies breakpoints by line; frames resolved at each pause, variables on
    demand. Values decoded as `{ type, value }` / `{ type: "object", handle, kind, className,
    description, size, location }` (RemoteObject is the CDP step's job).
  - Lines and columns 0-based, columns in UTF-16 units, everywhere (CDP convention). Packages
    searched only in the project's output folder and in files given explicitly.
  - Tests: `tests/debuginfo.test.js` (no device: positions with accents and an emoji,
    breakpoint choice, scopes), `tests/proxy.test.js` (desktop agent, debuggee fixture, also
    runnable on the board).
  - Not in this step: conditions / logpoints / hit counts, global and script scopes,
    multi-statement evaluation, async stack traces.
- CDP server (design agreed by the user 2026-11-11, IMPLEMENTED the same day:
  `host/js/websocket.js`, `host/js/cdp.js`, `qjsx debug`, `doc/architecture.md` 3.9; tested
  in Debug by `tests/websocket.test.js` and `tests/cdp.test.js`; TRIED IN VS CODE by the
  user on 2026-11-11 with the desktop agent: "ça marche super"). Final test of 2026-11-11:
  Release and Debug, original QuickJS tests, firmware built and flashed, on the board
  debugger 72/72, proxy 30/30, cdp 50/50; microbench −3.3 % against the original (no
  regression from engine change L). Base64 turned out to be in the engine already (standard
  `Uint8Array.prototype.toBase64` / `Uint8Array.fromBase64`, `builtins/base64.c`): no
  module. SHA-1: `common/runtime/sha1.h` + `crypto.sha1`. On top of the proxy core.
  Facts read in js-debug's sources (main branch, 2026-11-11): attach with `"type": "node"`
  (not chrome: js-debug answers Target.* itself); it fetches `/json/version` and
  `/json/list` in parallel and takes `webSocketDebuggerUrl` (or `websocketAddress`); an
  error answer to a CDP command is almost never fatal; scripts announced with `file:///`
  URLs and no `hash`; breakpoints by `Debugger.setBreakpointByUrl` with a JS `urlRegex`
  matched against each script url, answer `breakpointId` + `locations`, later
  `Debugger.breakpointResolved`; destroying the default execution context closes its
  session. Decisions:
  - modules `qjsx:websocket` (HTTP `/json/version`, `/json/list`, `/json` + WebSocket:
    handshake, masked / fragmented frames, ping / pong, close) and `qjsx:cdp` (CDP methods
    -> DebugSession, session events -> CDP events); command `qjsx debug [--target t]
    [--port p] [--host 127.0.0.1]`, one VS Code client at a time;
  - SHA-1 in the C++ `crypto` module (common/runtime, next to sha256, devices too: "it will
    be useful"); base64 in C++ too (user, 2026-11-11), a native module for the programs as
    well (its name and API to propose before coding);
  - library module sources extracted from the package into `<output>/debug-src/` and
    announced as `file:///` URLs (a URL without scheme would be a Node internal, skipped);
  - a breakpoint with a condition, and a logpoint, are REFUSED until step 4 (VS Code shows
    them unbound);
  - the end of the program does not end the VS Code session (the default context is never
    destroyed): a redeploy or a device restart is picked up, breakpoints set again;
  - default port 9339 (not Node's 9229, which a Node debug session may use at the same
    time), settable in `qjsx.json`;
  - VS Code configuration: `node` attach, address 127.0.0.1, port 9339,
    `autoAttachChildProcesses: false`, `attachExistingChildren: false`, `skipFiles: []`,
    `sourceMaps: false`, `enableContentValidation: false`;
  - accepted and ignored for now: Profiler.enable, NodeWorker.enable,
    setAsyncCallStackDepth, setBlackboxPatterns, runIfWaitingForDebugger; no previews;
    `Runtime.callFunctionOn` compiled on the host, js-debug's helpers loaded once in the
    persistent group; program output as `Runtime.consoleAPICalled`;
  - tests: `tests/websocket.test.js` (SHA-1, base64, frames, handshake), `tests/cdp.test.js`
    (a JS WebSocket client replays js-debug's startup against `qjsx debug` + desktop agent),
    then a real try in VS Code by the user.
- Compiler changes (host compiler, "debug info" option when producing a `.qjspkg`). IMPLEMENTED
  2026-11-10, see `doc/engine-changes.md`; the two deviations below await the user's review:
  - statement / return positions: implemented as a kind in the 2 high bits of the
    `OP_line_num` operand (not a new opcode), emitted at each statement start, catch clause,
    loop test and update, each `return` + implicit return; resolve_labels records them at the
    next emitted instruction; peephole optimizations DO cross them (forbidding it cost 60 % on
    a microbench test: a marker skipped by a merge is emitted again or recorded,
    `js_debug_skipped_marker`, see `doc/engine-changes.md` E). Positions carry a kind
    (expression, statement, return).
  - DEVIATION: scopes are recorded as SOURCE ranges (push_scope / pop_scope), not pc ranges;
    the proxy maps the pause pc to a source position, then to the scopes containing it.
    Variables flagged lexical / const / captured; TDZ slots read as JS_TAG_UNINITIALIZED.
  - 16-bit function number per JSFunctionBytecode (creation order, serialized: bytecode format
    version bumped to 0x45). DEVIATION: no build id in the bytecode and no per-script table in
    the reader: the module name is kept in the bytecode, so a script is identified by package
    build id (manifest) + module name, a function by module name + number, found on demand by
    JS_DebugSetStops.
  - `debugger;` compiles to a new `OP_debugger` (no-op without debugger attached).
  - tail calls are ALWAYS disabled (same bytecode in debug and production). Note: QuickJS
    tail calls never dropped the caller frame; the separate OP_return is the return stop.
  - sidecar collected in js_create_function before stripping (JS_SetDebugInfoCollector); the
    host `compile(..., { debug: true })` returns `{ bytecode, debug }`, `qjsx build` writes it
    as `functions` in the sidecar JSON (format 2).
- Names of the built-in objects in read-only memory (engine change P, asked and KEPT by the
  user 2026-11-13 after reading the code; tried on the PC only, Debug suite 109 OK, Bellard's
  tests OK, microbench +2.7 %): `QJSX_ROM_ATOMS` (quickjs.h, 1; 0 = original QuickJS),
  immortal reference count `JS_REF_COUNT_IMMORTAL` tested by `JS_REF_COUNT_IS_MORTAL` in
  JS_DupValue / JS_FreeValue (+RT) and js_free_string; the 514 names a new context makes
  live in `core/rom-atoms.{h,c}`, GENERATED by `tools/rom-atoms/generate.sh` (run it again
  when the built-in objects change); predefined symbols stay in the heap. Empty context
  -22.5 KB on the PC. Measures of the JS heap: QuickJS 2026 has its own allocator with
  4 KB arenas per block size, 52 % empty on an empty context (-64 KB on the PC without
  them): the next lever, not done. Old files: temp/rom-atoms-backup/.
- JS heap of a board without PSRAM (agreed by the user 2026-11-16, IMPLEMENTED the same day,
  ESP32; Debug suite 109 OK on the PC with the same settings and QJSX_JS_HEAP_MB=64;
  TRIED on the client board: region 232 KB, its program 255.8 -> 205.8 KB of JS heap,
  firmware 46.7 KB free, empty program 62.0 KB; SPEED not settled: against the shared
  heap, closures in a loop +85 %, strings +62 %, objects -9 %, cause not found, not seen
  on the PC; the firmware's instruction cache is 16 KB for a 25 KB JS_CallInternal;
  `idf.py -DQJSX_JS_HEAP_SHARED=ON` = the former shared heap): one region of internal RAM reserved by the JS
  task at its first runtime (`reserveJsRegion()`, board_esp32.cpp: largest free block less
  `JS_HEAP_RESERVE` 16 KB), managed by `memory::RegionHeap`; inside, QuickJS's arenas
  tuned by the port (engine change Q, `QJSX_SMALL_HEAP_DEFINES` of ports/cmake/qjsx.cmake):
  `JS_MALLOC_ARENA_SIZE=1024`, `JS_MALLOC_MAX_SMALL_SIZE=128`, `JS_MALLOC_ARENA_CACHE=4`
  (empty arenas kept, all of one size); unset = original QuickJS (PC, boards with PSRAM).
  `INFO` key `JS_HEAP_SIZE`, `board::MemoryStatus.jsHeapSize`. Measure option
  `QJSX_ALLOC_HISTOGRAM` (idf.py -DQJSX_ALLOC_HISTOGRAM=ON, global `__allocHistogram()`).
  The client board's console is at 921600 bauds: `serial:COM10@921600`.
- Stack of the JS task, a setting of each ESP32 board (user, 2026-11-16: 32 KB for the
  client board; FLASHED and measured there: 66 nested JS calls, 270 levels for
  JSON.parse, JS region 232 -> 248 KB; flashing the client board (COM10, MAC checked
  first), the YD (COM11) and the ESP32-S3-DevKitC-1 N8R8 (COM27, `serial:COM27@921600`,
  board folder `esp32-s3-devkitc-n8r8`, chip revision v0.1; debugger / proxy / cdp all
  passed there 2026-11-16) needs no confirmation since 2026-11-16 (user), nor a
  restoration of the program after a probe; other boards: ask): `JS_TASK_STACK` in each
  `boards/<board>/board_config.h` (YD 48 KB), `JS_STACK_LIMIT = JS_TASK_STACK -
  JS_NATIVE_STACK_MARGIN` (8 KB, board_esp32.h). Measured on the client board with 48 KB:
  112 nested JS calls (about 366 bytes each), 480 levels of nested arrays for
  JSON.parse; its program used 8 KB.
- Package executed in place (design agreed by the user 2026-11-16, steps 1 and 2
  IMPLEMENTED the same day, engine change S, `doc/architecture.md` 4.1; Debug suite 112 OK,
  Bellard's tests OK; FLASHED and MEASURED on the client board: its program's JS heap
  195.6 -> 156.3 KB, package sent 41.7 -> 55.9 KB; debugger on that board 72/72, proxy
  33/33, cdp 53/53; speed on the board unchanged to the millisecond except functions
  made in a loop, twice slower than with the firmware before, cause not proven (16 KB
  instruction cache suspected)):
  - atom indexes are fixed: the engine's names (rom-atoms), then the package's
    (`names.bin`), then the ones made at run time;
  - `qjsx build` links the modules (`linkModules`, build.js, over `link()` of
    sys/compiler, which reads every module in a runtime of its own): one image of names
    for the package (entry `names.bin`, 8-byte aligned in the zip: `align` of writeZip;
    `names: { entry, engine }` in the manifest; kept in the reduced package), bytecode
    written with `JS_WRITE_OBJ_FIXED_ATOMS` (first byte `BC_VERSION | 0x80`);
  - `createRuntime()` (program.cpp) calls `JS_SetPackageAtoms` BEFORE `JS_NewContext`
    (nothing may have made a name); modules read with `JS_READ_OBJ_ROM_DATA |
    JS_READ_OBJ_FIXED_ATOMS` (`bytecodeReadFlags`); names of another engine: refused when
    the package starts (fingerprint `QJSX_ROM_ATOM_FINGERPRINT`, written by
    tools/rom-atoms/generate.sh);
  - `core/package-atoms.c` (new); `__JS_AtomIsConst(rt, v)` (signed compare: integer
    atoms are constant), `js_atom_is_rom()` = immortal reference count; `JSString` has
    GCC's layout on Windows too (12 bytes); BC_VERSION 0x45 -> 0x46 (an older firmware
    refuses the new packages: flash the firmware before deploying);
  - a package without `names.bin` is read the old way;
    the debugger's LOAD_FUNCTION too;
  - tests/link.test.js (25 checks);
  - NOT done: step 3 (tables of variables in place), the fingerprint checked at the
    upload, the RP2350.
- Bytecode optimizer, first steps (agreed by the user 2026-11-16, IMPLEMENTED the same
  day, engine change R, `compiler/fold.c`; Debug suite 111 OK, Bellard's tests OK,
  microbench not slower; the client board's program, compiled again: JS heap 206.0 ->
  195.6 KB on the board, package 44.2 -> 41.7 KB):
  - constant folding (`fold_constants()`, between resolve_variables and resolve_labels):
    operators on literal numbers and strings computed by the compiler (`5 * 1000`,
    `"a" + "b"`, `"v" + 1`); not bigints, booleans, comparisons;
  - constants of a module (`js_find_module_constants()`): a top-level `const` whose value
    is such a literal expression is replaced by its value wherever the module reads it;
    not exported: no variable at all; exported: keeps its variable. Given up when a
    function assigns to that name (even a local one) or the module calls eval();
  - ACCEPTED by the user: reading such a constant before its declaration gives its value
    (no ReferenceError); a breakpoint on its line slides to the next statement;
  - debugger: `JSDebugFunctionInfo.constants`, sidecar `constants: [{ name, value }]`
    (module function), shown in the closure scope of every function of the module,
    usable in evaluate, not changeable (debuginfo.js `constants()`, debugsession.js);
  - same bytecode in debug and production (still one package); BC_VERSION not bumped;
  - tests/fold.test.js, tests/modconst.test.js (+ fixtures/modconst), debuginfo and
    proxy tests; the debuggee fixture ends with a constant (`UNIT`);
  - later: exported constants across modules, fused opcodes (after a measure on the
    board: 16 KB instruction cache), the other ideas of TODO.md.
  - Engine change AC (agreed by the user 2026-12-08, A-D + unused constants of the
    pool; `doc/engine-changes.md` AC): booleans, `!` and comparisons of constants folded
    (computed with the engine's own conversions); top-level boolean `const` are module
    constants, so `const DEBUG = false; if (DEBUG) { ... }` leaves nothing (resolve_labels
    already removed a test of a literal; it now also drops a `goto` over dead code only
    and a `push_true|false; drop`); `remove_unused_constants()` after resolve_labels
    frees the pool entries nothing reads any more (a function declared in a dead branch,
    a folded operand), reading the final bytecode with `short_opcode_info()` (short and
    temporary opcodes share numbers: `opcode_info[op]` there crashed). BC_VERSION not
    bumped. Left: a global read only in dead code keeps its closure variable (~13 bytes).
  Tool pitfall: the Bash tool turns a doubled backslash of a heredoc into one: write
  files that hold backslashes with the Write tool.
- Temporal dead zone checks (engine change N, agreed by the user 2026-11-12, IMPLEMENTED the
  same day): `compiler/tdz.c`, a data-flow pass between resolve_variables and resolve_labels,
  turns `get_loc_check` / `put_loc_check` on surely initialized locals into `get_loc` /
  `put_loc` (same size; closures, derived `this`, eval functions untouched); BC_VERSION not
  bumped. Fix found with it: the `put_x get_x -> set_x` peephole no longer crosses a
  statement / return position (it merged the start and the return of `return x;`).
  `let` loop 363 -> 246 ms on the PC (= `var`); `tools/profile/workload.js` unchanged
  (noise +-2 %). Tests: `tests/tdz.test.js` (29 checks, in run-tests.sh).
- Property cache (experiment of 2026-11-12, REJECTED and removed, user): a fixed table of the
  last lookups of OP_get_field by (shape, name), own and prototype properties, validated at
  each use. Up to 82.6 % hits on the workload, no time gained on the PC (QuickJS's lookup is
  already one or two probes in the shape's hash table). Details: known-bugs.md "Speed".
- Interpreter (implemented, `quickjs-debug.h`, `core/debug.c`): debug dispatch table chosen per
  frame, JS_SetDebugHook, stepping flag, breakpoint/statement bitmaps, frame and slot access,
  exception reporting once per thrown value. caught/uncaught prediction: static, at the throw
  (see "Pause on exceptions"), done.
- Host tool `qjsx`: a single executable (host QuickJS + C modules: event loop, sockets, serial,
  SHA-256, compile API; commands written in JS, embedded as source by tools/embed-js.lua). Commands: build,
  deploy, debug (proxy, CDP server for VS Code), monitor, targets, device ls|reset|info, trace,
  run. Targets: `serial:COM3`, `serial:/dev/ttyUSB0@921600`, `tcp:esp.local:5555`.
  Project file `qjsx.json` at the project root (name, main module, source folders + globs,
  default target, output folder, number of packages kept, `env` of the program on a device). VS Code: attach configuration
  (js-debug target type to verify: node vs chrome), scripts announced with `file:///` URLs of
  local sources, `.d.ts` of native modules written by `qjsx build`; breakpoints kept by the
  proxy and re-applied on ScriptLoaded and after an ESP restart.
  Debugging startup code: `qjsx debug --restart` (see "Debugger step 4"), which replaced the
  persistent "wait for debugger at boot" flag (`--wait-debugger`, dropped for now).
- Runtime library (replaces quickjs-libc, written with the binding library, shared with the ESP
  where it makes sense): globals `console`, `setTimeout`/`setInterval`/`clearTimeout`,
  `TextEncoder`/`TextDecoder`; `Uint8Array` for bytes (no Node `Buffer`). Modules: `sys/fs` (sync),
  `stdlib/path` (JS, standard library), `sys/net` (TCP, async), `device/serial` (class
  `Serial`; PC ports today, UARTs on a board later), `sys/crypto` (`sha256`, `sha1`),
  `sys/compiler` (PC only); `process` is a global. Naming rule: when a function behaves exactly like Node's, use
  Node's name (hence `fs.readFileSync`, `path.join`, `process.argv`...); otherwise our own short
  names following the async rules (callbacks for events, promises for operations).
  System errors carry a Node-like `code` ("ENOENT").
- Uncaught JS exception in a callback on the ESP: print it and continue; restarting is an option.
- `process` on a device (agreed and IMPLEMENTED 2026-11-11, tested through the desktop agent
  by run-tests.sh; the desktop agent behaves like a target):
  - `exit(code)` ends the PROGRAM, never the process: `Loop::exit(code)` then an uncatchable
    exception (`JS_SetUncatchableException`, like an interrupt: no catch / finally runs); the
    loop drops it silently once exit was asked and runs no more job, timer or callback;
    `evaluateMain` accepts it. The runtime is freed, `runPackage` returns the code, the agent
    sends EXITED(code) and stays alive. No automatic restart (a program exiting at boot would
    loop); restart will be an explicit function. Same on the PC: `qjsx run` returns the code.
  - `argv` = `["qjsx", "<main module from the manifest>"]`, `env` = the strings of the
    optional `env` object of `qjsx.json` (validated, copied into the manifest by `qjsx
    build`, part of the build id), `{}` without one; never the PC's environment. Set by
    `startPackage` when `RunHooks::device` is true (the agent's runner). `qjsx run` of a
    package on the PC keeps the real argv and environment.
  - `cwd()` = `board::dataDirectory()` (desktop agent: absolute `<storage>/data`; a target:
    e.g. `/data`, a LittleFS partition), set by `runDevice` with `rt::setDataDirectory`; no
    `chdir`; `fs` resolves relative paths against it (`rt::resolveProgramPath`, fs's
    `ProgramPath`). A board without file system returns nullptr: cwd `"/"`, fs fails with
    ENOSYS. Whether `fs` exists on a target is still open.
- Long JS computation on a device (agreed, coded and verified on the YD board 2026-11-11):
  `platform::yieldIfDue()`, called by the runtime interrupt handler (`Runner::interrupt`),
  blocks the JS task for one tick every 100 ms (FreeRTOS ports; empty on the desktop), so the
  idle task of its core runs and the ESP-IDF task watchdog stays quiet. A JS endless loop is
  NOT seen by the watchdog, on purpose (undecidable; the device stays controllable from the PC
  through the same interrupt point: debugger pause, stop, deploy); only native code spinning
  is. Rejected: disabling the idle check of core 1, JS task at priority 0. Open: a time
  budget for a stuck script on a standalone device. See `doc/architecture.md` 5.5.
- Sampling profiler (agreed by the user 2026-11-16, IMPLEMENTED the same day; the user:
  optimize algorithms first, measure before): `qjsx profile [--duration s] [--interval ms]
  [--top n]` prints the functions that take the JS thread's time (self, total), named
  with the package's debug files (`qjsx:profile`, host/js/profile.js). Device side
  `common/agent/profiler.{h,cpp}`, compiled with `QJSX_PROFILER` (user: ON on the PC,
  premake5.lua; OFF on boards, `idf.py -DQJSX_PROFILER=ON`): a sampling thread asks the
  interpreter for an interrupt every interval (engine change U, `JS_RequestInterrupt`)
  unless the loop waits (idle sample, `JsLoadUsage::working`); the runner's interrupt
  handler records the stack (`JS_DebugSampleStack`, 8 frames) in a table of 128
  distinct stacks (~5 KB, allocated by PROFILE_START, freed after PROFILE_STOP).
  Agent: KIND_PROFILE_START (80) / PROFILE_STOP (81), keys 60-66; a firmware without the
  option answers an error. Names of methods and of functions stored in a variable are
  inferred from the source (`inferFunctionName`, debuginfo.js: the compiler only names
  them at run time), which also names them in the debugger's call stack.
  tests/profile.test.js (13). VS Code view (CDP `Profiler`): later, on the same table.
- Speed of the client board (2026-11-16): its JS is about 100 times slower than the PC's
  (an `await null` 304 us, a setTimeout(0) awaited 1000 us, a 10 ms ticker loop with
  nothing in it 35.6 % of the JS thread), so the client's program, three loops at
  100 Hz, saturates the JS thread (92-94 %). Flash in QIO (user; sdkconfig.board of
  the client board, the YD and the DevKitC; sdkconfig.defaults sets no mode): about x1.6 (195 us, 20.5 %),
  the program stays saturated (88-89 %). The user: optimize algorithms, not low level
  (no IRAM / cache tuning for now). Guided by `qjsx profile` (2026-11-16): the ticker
  of stdlib/tasks no longer makes an object, a closure and a Set entry per step (one
  promise via Promise.withResolvers and one timer; a Ticker registers once with its
  task); the client's strip sleeps on a doorbell mailbox when nothing blinks or moves,
  power good by gpio.onChange (no debounce: switched electronically, user), status LED at 25 Hz (STEP 40, holds end
  at the closest step). Board: JS thread 92.7 % -> 26.7 % busy; left: breath ~9 %,
  RFID polling ~15 % (user: not touched for now).
- Memory and load read by the program (user, 2026-11-16, DONE the same day):
  `device/board` `memory()` -> `{ jsHeap, jsHeapPeak, jsHeapSize, ramFree, ramLargest,
  ramLowest, psramFree }` (bytes, null when the board cannot tell) and `load()` -> `{ js,
  jsPeak, busy, elapsed }` (0 to 1 over the last second; peak over full seconds only;
  ms counters to compute any interval). Load of the JS thread only, no per-core
  statistics (user). `rt::LoadMeter` in loop.{h,cpp}: the time between two waits of the
  loop is work (debugger pause and blocking native calls included), 10 slots of
  100 ms; published to the agent (`RunHooks::loadUsage`, INFO keys JS_LOAD /
  JS_LOAD_PEAK in thousandths, `qjsx device info` "JS load:");
  `rt::currentHeapUsage()`. ESP32: every task but the JS one (agent-uart, i2c,
  serial-read, rmt-events: ANY_CORE) is pinned to core 0 on a dual-core chip
  (`IO_TASK_CORE`, platform_esp32.cpp), so that core 1 runs the program only.
- jsbind methods made on first read (user, 2026-11-16, DONE the same day): the methods of
  a bound class are a QuickJS function list (`JS_SetPropertyFunctionList`, autoinit
  properties), one `MethodList` per class and per thread (QuickJS keeps pointers into
  it; built by the first context of the thread). Fields (accessors) and module functions
  stay made at once (QuickJS cannot defer them). Measured on the client board: about
  1 KB of JS heap less (194.5 -> 193.5 KB at most), far from the 7 KB estimated.
- GC threshold capped by the memory limit (engine change T, agreed by the user 2026-11-16,
  option A of five, IMPLEMENTED and flashed on the client board the same day): QuickJS's
  first GC threshold (256 KB) was above the 248 KB region of a board without PSRAM, so
  no cycle was ever collected there. `js_next_gc_threshold()` caps the next threshold
  halfway to the limit; `board::jsHeapLimit()` (region size; 0 = PSRAM / malloc / RP2350)
  is given by `createRuntime()` to `JS_SetMemoryLimit`. tests/gclimit.test.js
  (`QJSX_JS_HEAP_MB=1`). Board: 20,000 cycles ran out of memory before, 2.3 s with T
  (about 13 ms a GC pass with a small live heap, estimated). Idle GC (user's idea): MEASURED,
  useless for the client's program (no automatic pass in 30 s, a forced pass ~3 ms frees
  nothing: no cycles; history.md "Measures and findings"); to reconsider for a program
  that makes cycles.
- Await without allocation (engine change V, agreed by the user 2026-11-17, V1 and V2
  together, IMPLEMENTED the same day; Debug suite 112 OK, Bellard's tests OK, microbench
  -4.0 %; `doc/engine-changes.md` V): V1 = an async function keeps in its state what
  resumes it (two embedded reactions + one embedded job + the delivered value), so an
  `await` of a native promise or of a non-object value allocates nothing; V2 = `await f()`
  of an async function from an async function makes no promise (`JS_CALL_FLAG_AWAITED`
  when OP_await follows the call; the callee keeps its caller as `awaiter` and queues its
  job at the end; an object result still goes through a promise: thenables). Order of the
  resumptions identical to upstream: `tests/fixtures/awaitorder.js` compared with
  `awaitorder.expected` (written by qjs-original). Async generators unchanged. Measured
  (temp/awaitbench): Teensy depth 3 2175 -> 989 B, `await f()` 48.75 -> 16.75 us,
  hand-over 86.85 -> 37.10 us; PC `await f()` 0.60 -> 0.10 us. Next idea of the user:
  speed up the jsbind JS <-> C binding (analyzed 2026-11-17: TLS accesses cost on the
  Teensy, not done). 2026-12-04 (user: "corrige dans qjsx"): number conversions read
  the tag directly (jsbind_convert.h); on the PC no measurable gain, a jsbind call
  costs about a JS call there (doc/history.md "The cost of a call from JS to native
  code, on the PC"); not measured on the boards; the TLS of the Teensy untouched.
- Unused declarations left out of a package (agreed by the user 2026-11-17, points 1-4,
  IMPLEMENTED the same day, engine change W, `doc/architecture.md` 4.5): a function
  costs ~275 B of RAM on a 32-bit board once its module is loaded, called or not. The
  compiler gives an OUTLINE of each module (`JS_SetModuleOutlineCollector`,
  `compiler/outline.c`; `compile(..., { outline: true })`): top-level statements (range,
  removable, names declared / used as written), imports with positions, exports with the
  ranges of export clause names, hasEval; stored in `.qjslib` (`outline/<module>.json`).
  `host/js/prune.js` (`qjsx:prune`): `checkImports` (an imported name the module does
  not export is a build error with its position, user's point 2) and `pruneModules`
  (statements that do something are kept; names followed through imports, re-exports,
  `export *`; `import * as` = every export; eval = keep all; unused declarations and
  export clause names replaced by spaces, line ends kept, module compiled again; the
  package keeps the original source). Accepted: reads of properties / computed keys are
  taken as without effect. Measured on the Teensy: 99 functions + a class unused 98.7 ->
  65.3 KB; `import { Mutex } from "stdlib/tasks"` 82.3 -> 67.0 KB. No option to turn it
  off. Delay-load of functions (user's idea, point 4): after this and step 3 of S.
  On the YD (2026-11-17): 99 functions + a class unused 175.6 -> 146.8 KB; Mutex alone
  156.8 -> 146.8 KB. V on the YD: `await f()` 233 -> 7.75 us (old firmware of unknown
  date), depth 3 2103 -> 1028 B.
- Native profiler (agreed by the user 2026-11-17, DONE the same day, Teensy only):
  `QJSX_NATIVE_PROFILER` (ports/cmake/qjsx.cmake; `tools/teensy.ps1 configure
  -DQJSX_NATIVE_PROFILER=ON`, stays in the CMake cache: ON on the Teensy at the moment),
  globals `__nativeProfileStart(intervalUs, capacity)` / `__nativeProfileStop()` ->
  bytes of a Uint32Array of PCs (markers 0xFFFFFFF0 another task, 0xFFFFFFF1 an
  interrupt); `platform::nativeProfileStart/Stop` (platform.h);
  `ports/imxrt1062/main/native_profiler_imxrt1062.cpp` (GPT1, PC stacked on the JS
  task's PSP when RETTOBASE). Names: `temp/awaitprofile/resolve.js` with the linker map
  `build-teensy40/qjsx.map` (nothing read outside the project). FOUND with it: the ×167
  of the await on the Teensy was the 32 KB instruction cache of the flash (16.75 / 6.20 /
  3.50 us depending on the layout; `doc/known-bugs.md` "Speed of the Teensy 4.0"); an
  EXPERIMENT (async path, region_heap.cpp, memset in the ITCM) is in the sources, marked;
  the user keeps it for now.
- Stock of states of async functions (engine change X, agreed by the user 2026-11-17,
  DONE the same day): `JS_ASYNC_STATE_CACHE` 8 / `JS_ASYNC_STATE_CACHE_BYTES` 2048 in
  `QJSX_SMALL_HEAP_DEFINES` (boards without PSRAM; 0 = QuickJS's original, PC default);
  reuse by exact size, oldest out first, flushed when a large allocation fails and in
  JS_FreeRuntime. Teensy: `await f()` 3.50 -> 2.80 us. Tested on the PC by building the
  engine with `CFLAGS="-DJS_ASYNC_STATE_CACHE=8 -DJS_MALLOC_ARENA_SIZE=1024
  -DJS_MALLOC_MAX_SMALL_SIZE=128 -DJS_MALLOC_ARENA_CACHE=4"` (delete the engine's obj
  folder before and after) and `QJSX_JS_HEAP_MB=64`. Client board (2026-11-17, same
  firmware without / with X, `temp/awaitbench-small`): `await f()` 10.25 -> 7.20 us,
  `await g()` 19.70 -> 13.80 us, hand-over 192 -> 133 us. Its own program was replaced by
  the benchmarks (allowed, not restored).
- Coding rules pass (user, 2026-11-17): `doc/coding-rules.md` (now C / C++ / JS / TS; the
  French copy at the root removed) applied by 9 agents to common/, host/, ports/, the tool
  JS, stdlib, the twin (JS and TS), not tests/; behaviour unchanged (strip comparison);
  what they found and did not fix: `doc/known-bugs.md` "Found by the coding rules pass".
- `stdlib/tasks` (agreed by the user 2026-11-16, IMPLEMENTED the same day; goal: write the
  small tasks of a board as sequential code that waits, not state machines called by
  timers): `task(name, async self => ...)` -> Task (`name`, `stopped`, `stop()` asks and
  returns nothing, `join()` waits: the value, or rejects with the error, which the task
  also prints as `<name>: ended by an error: <error>` (user, 2026-11-16: the end must
  be visible when a try / catch was forgotten); a warning when not finished 5 s after stop();
  `sleep(ms)`, `every(period)` -> Ticker `next()` (fixed rate from its creation, late
  steps skipped), `mailbox(size)` -> Mailbox `send()` never waits (false when full or
  stopped), `receive()`, `for await`); stop() ends at once the waits made by the module;
  the loop is written `while (!self.stopped) { ...; await tick.next(); }` (user: only
  `self.stopped`, no `tick.stopped`). `Mutex` with `withLock(job)` ONLY (user: no
  lock()/unlock(); "run" was a bad name): FIFO, an error does not stop the next jobs,
  not reentrant. Pure JS (`lib/stdlib/src/tasks.{js,d.ts}`), tests/tasks.test.js,
  guide `doc/jsmanual/.../guides/tasks.md`. Note: an error ends a task (a Repeater went
  on): loops that must survive a failed step catch it themselves. Pre-emption of
  generator tasks (interrupt at a jump of a flagged generator frame, FUNC_RET_PREEMPT):
  feasible, studied, POSTPONED (not needed for small tasks).
- Async styles in modules: callbacks for spontaneous events (`uart.onData(fn)`), promises for
  operations started by the script (`await uart.readLine({ timeout })`); a module may offer
  both. Async iteration (`for await`) maybe later, built on promises.
- Errors of the JS API (agreed by the user 2026-11-17; device/spi follows them from the
  start, the other modules in ONE later pass through jsbind; known-bugs.md "Found while
  writing the typings"):
  1. argument of a wrong type: TypeError; value out of range: RangeError (no `code`);
     resource / state: an Error with a Node-like `code`, one meaning per code: EBUSY
     taken, ENOENT no such port / channel, EINVAL the hardware cannot do it, EBADF a
     CLOSED object (everywhere, never ENXIO), ENOTCONN not started (USB), ETIMEDOUT,
     EIO hardware failure, ENXIO nobody answered (I2C), ECANCELED cancelled by close(),
     EAGAIN queue full;
  2. a method that returns a promise NEVER throws: every failure, argument errors
     included, rejects (web / fs.promises); Sync methods and constructors throw;
  3. integers are strict: a non-integer, NaN or Infinity where an integer is expected is a
     RangeError (no silent truncation; check the client board's program when applied);
     TO DISCUSS AGAIN (user, 2026-11-17: "pour les erreurs rangeerror, on en rediscute"):
     device/spi already follows it (StrictInt in spi_module.cpp), device/dac planned so;
  proposed in the same discussion, no objection, to confirm at the pass: fields reflecting the hardware are read-only; classes made only by a
  module (`Connection`, `I2cDevice`...) throw "Illegal constructor" on `new`; `close()`
  changes the state at once (`isOpen()` false); `onX(null)` removes the callback (one
  callback per event); align with Node where cheap (`existsSync` never throws, ENOTFOUND,
  `basename` ext, TextDecoder `fatal` / `ignoreBOM`, `path` on Windows).
- Names of the native modules (user, 2026-11-11, DONE the same day except `device/gpio`;
  replaces "native modules keep their short names"; `process` is a global, not a module:
  not renamed): two reserved prefixes, `sys/` and `device/`; no library may take
  these names (`qjsx mklib` and `qjsx build` refuse them); `qjsx build` lists every
  `sys/...` and `device/...` import in `natives` (checked by `qjsx deploy`; `qjsx run` on
  the PC refuses a module the host does not have); the firmware registers the full names.
  Renaming: `fs` -> `sys/fs`, `crypto` -> `sys/crypto`, `process` -> `sys/process`, `net` ->
  `sys/net`, `compiler` -> `sys/compiler` (PC only: the firmware does not have it),
  `serial` -> `device/serial`. `device/` = the hardware of the machine the program runs on:
  on the PC only `device/serial`; on a board `device/gpio`, then `device/i2c`, `spi`, `pwm`,
  `adc`, `rmt`, `ws2812`, `serial` (UART)... Never a chip name in a module name.
- `device/serial` (user, 2026-11-11, DONE on the PC the same day; UARTs of a board: not yet): one concept on the PC and on a board, a class
  `new Serial(port, { baudRate, ... })` with `onData`, `write`, `close`; the port is a system
  name on the PC ("COM3", "/dev/ttyUSB0"), a UART number plus pins on a board
  (`new Serial(1, { baudRate, tx, rx })`). Replaces the current function `open(path,
  { baudRate })` of the PC module (the tool's own `qjsx:device` and `targets` adapt).
  UARTs of a board (design agreed by the user 2026-11-12, IMPLEMENTED the same day for the
  ESP32 and the twin; `tests/serial.test.js`; not tried on a board: nothing wired, user):
  - options on both: `baudRate` 115200, `dataBits` 8 (5..8), `parity` "none" | "even" |
    "odd", `stopBits` 1 | 2; PC only `flowControl` "none" | "rts-cts"; board only the pins
    `tx`, `rx` (one at least), `rts` + `cts` together (= flow control); a pin not given is
    not wired; a pin on the PC or flowControl on a board is a TypeError;
  - `port()` REPLACES `path()` (unused): the name on the PC, the number on a board;
    `list()` on a board = the numbers of the free UARTs; the UART of the agent's link
    (UART0 on the ESP32) is refused with EBUSY, a UART open already EBUSY, no such UART
    ENOENT; a port is freed at the end of the program; `readLine` (promise) later, in JS
    in the standard library;
  - ONE module `common/device/serial_module.cpp` over a DRIVER (`common/hal/hal_serial.h`,
    a table of functions chosen at start by `setSerialDriver`, because the qjsx
    executable holds both the PC's ports and the twin's UARTs): PC
    `host/platform/serial_host.cpp`, ESP32 `ports/esp32/main/hal_serial_esp32.cpp`
    (event queue of the driver: a block on 10 characters of silence or 120 bytes; a
    closed UART gives its pins back with gpio_reset_pin), twin
    `host/twin/sim/twin_uart.cpp`;
  - twin: `"uarts"` and `"linkUart"` in the board JSON; each UART a TCP link AND a
    section in the page (log of the traffic "program wrote" / "received from page or
    TCP", text or hex, clear, input in text with a line ending or in hex); the page and
    TCP both reach the program; no timing; messages `twin.uart.data`, `twin.uart.send`,
    uarts in `twin.state`. Tried in the browser pane 2026-11-12.
  - PAGE OF THE TWIN (user, 2026-11-12): the board view is ONE FOLDING SECTION PER DEVICE
    (each part: BOOT, RGB...; USB; each UART but the agent's link), our own small
    component `host/twin/ui/src/controls/section.ts` (x4js has none): title, short
    summary kept visible when folded, open / folded kept by the browser. NO docking
    panel for the devices (only the board and the pins table are docking panels).
  - TCP links of the twin (user, 2026-11-12, IMPLEMENTED the same day,
    `host/twin/sim/twin_tcp.*`, `tests/twintcp.test.js`): the PAGE chooses the port of
    each UART and each USB serial function and turns its listening on or off; the twin
    keeps the choices in `<storage>/twin.json`; NOTHING listens by default; a port in use
    turns it off with the error; a USB function listens only while the device is started;
    `--uart-port` / `--usb-port` kept (tests, scripts): that group listens from the start
    on consecutive ports and nothing of it is saved that run. The rows of the USB
    functions say plainly whether the program uses them ("unused: the device is not
    started", "unused: the program did not declare it", "used, ..."), with an icon.
  - UARTs wired to real PC serial ports (user, 2026-11-13, IMPLEMENTED the same day,
    `host/twin/sim/twin_uart_serial.cpp`, `tests/twinwire.test.js`; not tried with a real
    port: none on the PC): a settings icon on the title line of each UART section
    opens a menu with two sub menus holding their fields, "TCP" and "PC port" (port,
    connect, real speed) (user: less room, edits in the menus; x4js pushes a sub menu
    that does not fit back over its menu, so the sub menus are narrow, on several
    lines); a refused choice (no port) is a Notification; the port is open while the program has the UART open, with its settings;
    real speed (default: the write waits the line time) or immediate (64 KB queue);
    TCP and PC port at the same time; `--uart-serial 1=COM5` and `"twin.uarts"` of
    qjsx.json wire from the start, not saved (command line wins); `twin.json` is now
    shared through `twin_choices.cpp` (one key per link: "uart1", "usb0", "serial1").
- `device/rmt` + `stdlib/rgbled` (user, 2026-11-11, DONE the same day and tried on the board:
  colors and a rainbow on GPIO48; `setHsv` / `fillHsv` added, user's idea), for the WS2812 LED of the
  YD-ESP32-S3 on GPIO48 (only connected when the "RGB" solder bridge of the board is closed):
  - `device/rmt` (native): `new Rmt(pin, { resolution })` (ticks per second), `send(pulses)`
    ([duration, level, ...] in ticks) and `sendBytes(bytes, { bit0: [high, low], bit1: [high,
    low], reset })`, both promises settled when the emission is over; `close()`. Same layers
    as gpio: `common/hal/hal_rmt.h`, ESP32 implementation with the ESP-IDF RMT driver (TX
    channel, bytes encoder, end-of-transmission callback posted to the loop), class in
    `common/device/`. RP2350 later through PIO. Reception later;
  - `stdlib/rgbled` (JS, standard library, on top of device/rmt): `new RgbLed(pin, { count,
    type })`, `set(index, r, g, b)`, `fill(r, g, b)`, `await show()`, `close()`; the LED type
    is an option (`type: "ws2812"` first: GRB order, 0.4 / 0.8 us timings): a new LED model is
    a table, no firmware change. The first JS layer of the standard library over a native
    module.
- `device/usb` + `stdlib/usb` (user, 2026-11-12, DONE the same day, tried on the YD-ESP32-S3
  native USB port; `doc/architecture.md` 5.4): the board as a COMPOSITE USB device for a host
  (first use: a client board whose tablet only speaks USB; that board's files are git-ignored):
  - `device/usb` (native): `new Usb({ manufacturer, product, serialNumber, vendorId,
    productId })` (printable ASCII, 31 chars max; IDs 0 = chip vendor's default), functions
    declared before `start()`: `usb.serial()` -> `UsbCdc` (`onData`, `onLineState({ dtr, rts
    })`, `write(string | bytes)`, `lineState()`), at most 2 (esp_tinyusb); one `Usb` at a
    time; `close()` stops the device. The device OUTLIVES the program: same descriptors and
    functions = taken over without re-enumeration, else restarted. A started device keeps the
    program alive until close();
  - `write()` (user, after the try on the board): DTR is NOT a condition (Windows opens with
    RTS only); what the host does not take in 50 ms is dropped without error;
  - `stdlib/usb` (JS): re-exports `Usb`, `UsbCdc`, adds `class UsbSerial extends Usb` (one
    serial function, started at once), so a program has one import;
  - ESP32: esp_tinyusb (component manager, `ports/esp32/main/idf_component.yml`, chips with
    USB OTG only), `hal_usb_esp32.cpp`; twin: each serial function is a TCP port
    (port chosen on the page, or `qjsx agent --usb-port <port>`), `tests/usb.test.js`. The PC cannot be a USB device: a USB
    relay board (an ESP32-S3 with a small C firmware) for a real tablet is in TODO.md.
- `device/adc` (agreed by the user 2026-11-12, IMPLEMENTED the same day; ESP32 firmware
  builds, NOT tried on the board): `new Adc(pin, { range = 3.3 })` (range: the highest
  voltage expected, in volts; the hal chooses the setting), `read()` raw (0..2^bits-1),
  `readVoltage()` volts (calibrated), `bits`, `close()`; synchronous; EINVAL for a pin
  without analog input or a range too high, EBUSY if open. `common/hal/hal_adc.h`,
  `common/device/adc_module.cpp`, `ports/esp32/main/hal_adc_esp32.cpp` (adc_oneshot, ADC1
  ONLY (user: ADC2 fails with WiFi), attenuation from the range, curve / line fitting
  calibration), twin `host/twin/sim/twin_adc.cpp` (saturates at the span, as the S3).
  RP2350 later.
- `device/dac` (API agreed by the user 2026-11-17, IMPLEMENTED the same day: hal_dac.h,
  dac_module.cpp, ESP32 hal_dac_esp32.cpp compiled only for esp32 / esp32s2
  (`QJSX_DAC_TARGETS`, `QJSX_HAS_DAC`), fullScale from `board::DAC_FULL_SCALE_MV` of the
  board_config.h (ESP32) or `"dac": { pins, bits, fullScale }` of the board JSON (twin),
  nearest code; twin_dac.cpp, the DAC first in the pin's voltage, "dac 1.66 V" in the
  pins table, analog trace in the analyzer; twin board `boards/esp32-devkitc-wroom32.json`
  (values from memory); `common/device/strict_int.h` shared with device/spi; Debug suite
  117 OK, tests/dac.test.js 45 checks; FLASHED on the WT32-SC01, demo `temp/dacdemo`
  (GPIO25 1.00 V, GPIO26 ramp), output NOT measured yet):
  `new Dac(pin, { value = 0 })`, read-only `bits` (8 on ESP32 / S2, 12 on STM32H743),
  `fullScale` (volts, from the board description), `value` (last raw written);
  `write(raw)` (0..2^bits-1, strict integer), `writeVoltage(volts)` (0..fullScale,
  rounded to the DAC's step; RangeError outside, user), `close()`; synchronous; errors
  EINVAL (pin without DAC), EBUSY, EBADF (closed). `close()` AND the end of the program
  stop the output and give the pin back (user: like Pwm). Only the original ESP32
  (GPIO25 / 26, ESP-IDF dac_oneshot) and the S2 (GPIO17 / 18) have one: none of the
  ESP32-S3 boards, the Teensy 4.0 nor the RP2350. Twin: `"dac"` in a board JSON, voltage
  seen by parts (`pin.voltage`) and the analyzer; a twin JSON of an ESP32-WROOM-32 board
  AND the firmware of the user's real original-ESP32 board (user; not identified yet:
  esptool flash-id when plugged; a new chip for the port: no USB OTG, PSRAM maybe absent).
  Later: `play(samples, { rate, loop })` in DMA, `tone()` (the ESP32's cosine generator).
  The user's original-ESP32 board: WT32-SC01 v3.2 (see "Fifth board" below).
  PAGE OF THE TWIN (user, 2026-11-17): a section "DAC" shown by the page itself when the
  board has a DAC, NO part to declare; one meter per output
  (`host/twin/ui/src/dacpanel.ts`, `controls/meter.ts`), as the user asked from a photo
  of a panel meter: 160 px wide, LOW (78 px; pivot under the dial, not drawn), graduated
  in volts (one number per volt, ONE mark between two numbers: more was "too many"), a
  band of segments lit in green up to the voltage, a short red needle, the pin and the
  voltage in digits inside the dial, no black band; dimmed while not driven. The test
  project `tests/fixtures/twindac` has NO part any more (the user: the twin is not a
  place for test parts; its potentiometer and voltmeter removed), so "a part reads the
  DAC" and "the DAC wins over a part" are no longer tested. A new source of
  `host/twin/ui/src` needs a premake run, else make does not rebuild the page. Demo
  `temp/dacdemo`: sine 0.7-2.8 V at 2 Hz on GPIO25, ramp of 1 s on GPIO26 (twin only).
- `stdlib/display` + `sys/draw` (user, 2026-11-17; WORKS on the WT32-SC01, seen by the user;
  NOT finished: no typing, no manual, no test, nothing in doc/architecture.md, the twin
  cannot run it; the user: "attends pour typage, manuel et doc, on fait des essais"):
  - the WT32-SC01's screen: ST7796-compatible, 320 x 480, SPI2 SCLK 14, MOSI 13, CS 15,
    DC 21, reset 22, backlight 23 (PWM), MISO not wired (every read gives 0); touch
    FT6336 at I2C 0x38, SDA 18, SCL 19 (chip 0x64, vendor 0x11); rotation 0 = USB at the
    bottom, origin top left (MEMORY_ACCESS 0x48; 90 / 180 / 270 clockwise: 0x28, 0x88,
    0xe8); first real use of device/spi and device/i2c on a board;
  - MEASURED there (JS heap in PSRAM): any call from JS to native code costs about
    0.25 ms (writeSync of 2 bytes 245 us), `transactionSync` 1.3 ms + 0.35 ms per segment
    (the JS_STRUCT conversion of each segment, suspected, not proven), an array of
    numbers instead of a typed array +0.45 ms; PSRAM writes about 4 MB/s (a 307 KB
    canvas: 82 ms to fill, 92 ms to send); doubles are computed in software;
  - TRIED and dropped: drawing at once (one SPI call per primitive: a pixel 2.7 ms), a
    canvas of the screen in JS (3.6 images/s, 304 KB), the same with native primitives
    (4.4), a native list filled by one call per command (38 ms an image to fill);
  - KEPT (the user chose B after seeing both): the program's drawing calls only write
    commands in an Int16Array (6 items: kind, pixel, x0, y0, x1, y1; kind 0 filled
    rectangle, 1 line); `await lcd.show()` (or `show(x, y, w, h)`) hands a copy of the
    list to `show` of the native `sys/draw`, which queues ONE "made" segment on the
    display's SpiDevice: the task of the SPI bus renders each band (16 rows) into a
    buffer of internal RAM just before sending it. 13.5 images/s full screen when the
    next image is listed during the send, 8.3 ms for 200 x 30, +4.9 KB of JS heap,
    +4.6 KB of firmware;
  - agreed rules: ALL IN JS except that renderer; one way of drawing (no immediate
    drawing, no canvas); the program redraws everything in the area it shows, the rest
    takes `lcd.background`; a `show()` during a send is IGNORED (resolves false, the
    list kept); no argument checks in the drawing calls (user: "on dirait du C
    converti", "on est sur un uC": cut with `| 0`, no validation helper); a full list
    drops the command (`dropped`); nothing may cost RAM or flash to a board without a
    screen (the firmware holds no JS; `sys/draw` only in a firmware built for it);
  - code: `common/draw/` (draw.h / draw.cpp: no JS, no allocation, any thread;
    draw_module.cpp), `hal::spi::Segment` gained `make`, `makeOpaque`, `piece`,
    `pieceSize` (ESP32 only: the twin's hal ignores them), `common/device/spi_module.h`
    (`device::queueSpiSegments`, for native modules), `lib/stdlib/src/display.js`;
    in the firmware of a board whose `ports/esp32/boards/<board>/board.cmake` (new,
    optional: what the firmware adds for the board) sets `QJSX_BOARD_DRAW ON` (the
    WT32-SC01's does; DONE 2026-11-17, checked: built with -DQJSX_DRAW=OFF, sys/draw
    is still in, same size); `idf.py -DQJSX_DRAW=ON` adds it to another board for a
    try; credit to Moddable's Poco in display.js and
    draw.h ("comes from", no code used: user agreed the wording);
  - TEXT (user, 2026-11-17, DONE the same day, SEEN on the board by the user: "superbe"):
    `lcd.font(bytes, { tabularDigits })` -> a handle { index, flags, bytes, size, ascent,
    descent, lineHeight } (bytes = a font file imported as bytes, read IN PLACE),
    `lcd.text(x, y, string, font, color)` (top left of the line; one line; UTF-16 units
    written by JS after a 6-item command, kind 2; x1 = font index (4 bits) | flags << 4),
    `lcd.textWidth(string, font)`; at most 16 fonts per display (user agreed: was 255);
    renderer `common/draw/font.{h,cpp}` (LVGL binary format, uncompressed, cmap formats
    0-3, kerning ignored, 1-8 bpp coverage blended over the band) + `draw::text`;
    tabular digits = OUR option (each digit centered in the widest digit's width);
    `sys/draw` gained `fontMetrics(font)`, `textWidth(font, text, flags)`, and `show(...,
    fonts)`. Measured (temp/wttext, Inter 16 + 40 px, 10.6 + 4.7 KB in flash): whole
    screen with text 82 ms, a value listed in 4 ms, two areas shown in 44 ms, JS heap
    +0.9 KB. Firmware of the WT32-SC01 +14.0 KB against the one before the display work
    (was +4.6 KB with show() only: the rest is the font reader, the text and the bytes
    loader; not split in the symbol table). Arc: still to discuss (thickness, filled disc
    / sector). The TWIN: an agent was launched (2026-11-17) for made segments in the
    twin's SPI, `sys/draw` in a twin whose board lists it, `boards/wt32-sc01.json`, a
    part `st7796` drawn in the page, tests/display.test.js;
  - ARC and ROUNDED RECTANGLES (user, 2026-11-17, DONE the same day): `lcd.arc(cx, cy,
    radius, start, end, thickness, color)` (degrees, 0 at the top, clockwise; radius =
    outer edge, thickness inward; edges ALWAYS smoothed; ends cut along the radius; no
    filled sector: user), `circle(cx, cy, radius, thickness, color)`, `disc(cx, cy,
    radius, color)`, `fillRoundRect(x, y, w, h, radius, color)`, `roundRect(x, y, w, h,
    radius, thickness, color)` (same radius at the 4 corners, at most half the smaller
    side, outline inward). Commands kind 3 / 4 take 2 more items (angles in tenths of a
    degree; radius and thickness). SPEED, measured on the WT32-SC01 with temp/wtgauge
    (two gauges, 448 x 250): 4.3 -> 15.5 images/s, whole screen 248 -> 71 ms, by (the
    user's order) 1. an arc skips the hole of its ring, 2. square roots only on the one
    pixel wide edges, 3. the SPI hal makes the next band while the previous one goes out
    (`runMadeSegment`: two halves of `piece`, DEVICE_QUEUE_SIZE 2; `piece` is now room
    for TWO pieces), then (user: "fixed 24.8 au lieu de flottant") fixed point
    everywhere (coverage 0..256, distances 24.8, directions 2.14, blend by >> 8, integer
    square root, 32 BITS ONLY: 64-bit ops are library calls on the ESP32) and rounded
    rectangles by spans. The reasons and measures are written at the top of
    common/draw/draw.cpp (user: "tu documentes dans le code ce genre de truc"). 80 MHz
    on the ST7796: white screen (40 MHz is the limit; rendering was the bottleneck
    anyway). The measure code (`QJSX_DRAW_STATS`, `drawStats()`) was REMOVED
    (2026-11-17, user). Firmware of the WT32-SC01: +21.0 KB against before the
    display work. TYPINGS AND GUIDE DONE (agent, 2026-11-17): lib/stdlib/src/
    display.d.ts, common/draw/draw_module.d.ts (sys/draw registered in qjsx-tests
    for the drift test), guide doc/jsmanual/.../guides/displays.md; types 427/427,
    manual 182 pages. The defects it found were FIXED (user, 2026-11-17; history.md):
    show() never throws, text() takes any value, a failing constructor frees the bus,
    `"*.bin"` imports typed (common/runtime/modules/bytes_import.d.ts). An arc as thick as
    its radius on part of a turn IS a filled sector: ACCEPTED as the way to draw one
    (user, 2026-11-17; no sector() function), documented in the typing and the guide;
  - TWIN of the screen (agent, 2026-11-17, DONE; tried by me in the browser pane:
    gauges move): `boards/wt32-sc01.json` (natives incl. `sys/draw`, RESET button,
    screen part), part `st7796-320x480` (NAMED after the controller + size, never the
    board: user) = host/twin/parts/st7796-320x480/model.js + host/twin/ui/src/
    screenview.ts (built-in view, `BUILT_IN_VIEWS` of partview.ts), made segments in
    twin_spi.cpp, `sys/draw` registered only for a board that lists it, `pin.pwm` in
    qjsx:twin, the SPI section of a bus with a part HIDDEN (user), TraceRing::visit
    wrap-around fixed (8-12 % of a core wasted), tests/display.test.js 42/42.
    CPU of the twin with the text demo: 78 % -> 34 % of a core in Debug, 10-11 % in
    Release. WIRE TIME (user, 2026-11-17, DONE): an SPI transaction of the twin lasts
    its bytes at its device's clock plus its delay segments (twin_spi.cpp
    `wireMicros` / `waitWire`, under a millisecond added up per bus), minus the time
    spent making and answering it (overlap, as the ESP32): the gauges 21.7 images/s
    in the twin (the board 15.5: its rendering is not simulated), a full screen
    62 ms; display 42/42, spi 59/59, twinparts 38/38. A video stream (MJPEG / BMP) for the page: postponed until needed (user
    agreed to wait for these figures);
  - IMAGES (design agreed by the user 2026-11-18, IMPLEMENTED the same day:
    host/js/image.js (`qjsx:image`), common/draw/image.{h,cpp}, kind 5 of sys/draw +
    `imageSize`, `lcd.image()` / `drawImage()`, `RunHooks::loadImage` (host.cpp: a
    source module handing the bytes in hex to qjsx:image), typings incl. `*.png`;
    tests/image.test.js 70 (fixtures made by Node: tests/fixtures/images/make-fixtures.mjs),
    fixture imageimport (sources / package / target), display.test.js 49 (step 6: an
    image in the twin); flashed on the WT32-SC01, demo temp/wtimage (logo 96 x 96 =
    13.5 KB)):
    - icons = an icon FONT (Font Awesome Free...) converted by lv_font_conv, drawn
      with `text()` in any color (`--bpp 2` or 4); nothing in qjsx: EACH PROJECT
      converts its own (user), the guide says how (license: FA icons CC BY 4.0,
      attribution kept in the project);
    - a logo = an RGBA image: `import logo from "./logo.png" with { type: "image" }`,
      converted by `qjsx build` (and `qjsx run script.js`) on the PC, on the path of
      the bytes imports (stored in `bytes/<module>`, read in place, in the build id);
      the module gives a Uint8Array, `lcd.image(bytes)` a handle (`width`, `height`;
      16 at most per display, as fonts), `lcd.drawImage(x, y, image)` one command;
      no scaling, no rotation;
    - format: header (version, width, height), table of row starts, each row RLE runs
      of three kinds: transparent (skip N), opaque (N RGB565 pixels in the display's
      order), edge (N pixels RGB565 + alpha 8 bits, blended); renderer reads the rows
      of each band in place;
    - PNG only (JPEG later, user: "on fait simple"), decoder WRITTEN BY US IN JS in the
      tool (inflate RFC 1951, chunks + CRC, the 5 row filters, grey / RGB / RGBA /
      palette, 8 and 16 bits; interlaced refused with a message); no dependency;
    - dithering ALWAYS at the conversion to RGB565 (user);
  - trials in temp/: wtscreen (probe), spibench, wtdisplay, wtcanvas, wtdraw, wtshow, wttext,
    wtgauge (+ wtgauge-twin), drawcheck (renderer on the PC, ASCII);
  - NEXT, to discuss with the user first: text and fonts ("pour les fontes, on
    discute"; each font its own module, data in flash if the engine can read it in
    place: to check), images, touch (`stdlib/touch`, after the screen), the twin,
    listing an image costs 49 ms (as long as the send); maybe later: the slowness of
    transactionSync and of native calls in general (user: "on reviendra peut-être
    dessus").
- Files imported as bytes (agreed by the user 2026-11-17, IMPLEMENTED the same day by an
  agent, checked by me on the PC: tests/bytes.test.js 24/24 (48/48 with libraries), the
  fixture run from its sources, its package and with qjsx-target; engine change Y,
  compiler only, BC_VERSION not bumped, Bellard's tests 0 failure (2026-11-17); `doc/architecture.md`
  4.1): `import font from "./inter16.bin" with { type: "bytes" };` gives a Uint8Array on
  the file's bytes, which stay in the package (`bytes/<module name>`, stored, aligned on
  8 bytes; manifest `"bytes": [{ path, size, hash }]`; part of the build id; kept in the
  reduced package): on a device they are read in flash, nothing copied to RAM. Only an
  imported file is in the package. For fonts, tables, images... (user: "ce truc servira
  pour d'autres utilisations"). Code: `host/js/bytes.js` (`qjsx:bytes`), compile.js,
  build.js, deploy.js, `rt::newBytesModule` and `loadModule` (program.cpp),
  `RunHooks::loadBytes` (host.cpp: `qjsx run script.js` reads the file). KNOWN LIMIT:
  read-only but not enforced (no immutable ArrayBuffer in the engine: a write is an
  undetected error, a crash on a device). NOT done: the same import in a library
  (`qjsx mklib` refuses it; what is needed is listed in bytes.js), its typing, the
  manual. Font files (user, 2026-11-17): LVGL's binary font format, made WITHOUT
  compression by `lv_font_conv` 1.5.3 (MIT; an external tool run by hand, installed in
  `tools/fonts/` with the user's agreement, npm audit clean; never in qjsx nor in a
  firmware); checked by `temp/fonts/inter/parse.js` on Inter 16 px (OFL; 191 glyphs,
  10.6 KB): bits most significant first, glyph offsets from the start of `glyf`, box
  x / y signed; the user wants proportional fonts, digits of one width as an option of
  OUR renderer (Inter's are not), BMFont (AngelCode) as the fallback format.
- `device/wifi` (API agreed by the user 2026-11-17, NOT implemented): functions, no class
  (one radio). Station: `connect({ ssid, password?, timeout = 15000, reconnect = true,
  hostname?, ip?: { address, netmask, gateway, dns? } })` -> Promise<StationStatus>,
  `disconnect()`, `scan()` -> Promise<[{ ssid, bssid, rssi, channel, security }]>.
  Access point: `startAccessPoint({ ssid, password? (none = open, else >= 8 chars WPA2),
  channel = 1, hidden = false, maxClients = 4, ip = "192.168.4.1" })`,
  `stopAccessPoint()`, `clients()`; both modes at once allowed (user). `status()`,
  `onChange(callback)` (events connected / disconnected with reason / gotIp / lostIp /
  clientJoined / clientLeft). Errors: ENOENT network not found, EACCES wrong password,
  ETIMEDOUT, EBUSY a connect in progress, RangeError (AP password too short). The
  connection OUTLIVES the program (user, as device/usb): a new program's `connect` to
  the same network takes it over. Board without PSRAM: an option (`"wifi": true`, board
  or project) leaves the WiFi's ~50-60 KB of internal RAM BEFORE the JS region is
  reserved (user). Version 1: WPA2 / WPA3 personal only (no 802.1X, WPS, power save).
  Credentials kept by the program (e.g. a file of /data), nothing stored by the module.
  Sockets = `sys/net` on lwIP (next item); `networkInterfaces()` in `sys/os` with `mac`.
  Twin: `"twin.wifi"` networks in qjsx.json (ssid, password, rssi), a page section
  (state, cut the network, fake AP clients); sockets of the twin stay the PC's. The
  agent's link over WiFi: TO DISCUSS (user).
- `device/pwm` (agreed by the user 2026-11-13, IMPLEMENTED the same day for the ESP32
  and the twin, `doc/architecture.md` 5.4, `tests/pwm.test.js`; ESP32 firmware built and
  flashed, VERIFIED on the YD board by the user with an oscilloscope, 2026-11-13): `new Pwm(pin, { frequency
  = 1000, duty = 0, invert = false })`, `setDuty(0..1)`, `setFrequency(hz)` (duty kept),
  `setPulseWidth(us)` (servos), fields `duty` / `frequency` / `bits` = what the hardware
  does (rounded); resolution chosen by the hal; a frequency no shared timer can take is
  EBUSY (never a change of the other outputs); `close()` AND the end of the program stop
  the output, pin driven at its idle level (unlike Gpio); fade and `stdlib/servo` later.
  `common/hal/hal_pwm.h`; `common/hal/pwm_timers.h` = the LEDC model (2^bits counter,
  divider 8.10 bits, timers shared by frequency) shared by `hal_pwm_esp32.cpp` (LEDC, APB
  80 MHz, low speed) and the twin's `twin_pwm.cpp` (board JSON `"pwm": { outputs, timers,
  clock, maxBits }`). Twin: same frequency = new duty from the next period (phase kept,
  as LEDC).
- Analyzer of the twin (user, 2026-11-13): PWM and RMT NOT recorded edge by edge: the twin
  records PWM changes (frequency, duty, invert, from a time) and RMT sends as sent
  (pulses, or bytes + bit timings), the page computes the edges for the window, the VCD
  (ns) for the file (cap 1,000,000 changes, Notification). Modes Roll / Normal / Single;
  trigger = an edge (rising, falling, both) of a shown pin, any edge known (levels, PWM,
  RMT), at 10 % of the view, dashed line, times counted from it, holdoff = one window;
  Auto, adjustable holdoff / position later. Tool bar on two lines (functions, then pins);
  Save / Clear in a context menu of the traces. Pins table columns resized by an x4js
  `Header`, the part column flex.
- `device/i2c` (API agreed by the user 2026-11-12, IMPLEMENTED the same day for the ESP32
  and the twin, `doc/architecture.md` 5.4, `tests/i2c.test.js`; not tried on a board: no I2C
  component; RP2350 later): `new I2c(port,
  { sda, scl, frequency = 100000, pullUp = false, timeout = 100 })`; `bus.device(address, {
  frequency, timeout })` -> `I2cDevice` (frequency PER DEVICE); transfers ONLY on devices:
  `write(bytes)`, `read(length)`, `writeRead(bytes, length)` (promises) AND `writeSync` /
  `readSync` / `writeReadSync`; bus: `probe` / `probeSync` (boolean), `reset()`, `close()`;
  bytes = Uint8Array or array of numbers; errors `ENXIO` / `ETIMEDOUT` / `EIO`; transfers in
  call order; atomic sequences (mux then read) left to the program. Inside: one "i2c" task
  shared by every bus runs the queued jobs (blocking hal), a Sync call waits for the jobs of
  its bus then runs on the JS thread; 16 promises pending per bus at most; a device finds
  its bus by number + generation. Twin: nothing answers. ENXIO added to jsbind's errno names.
- `device/spi` (API agreed by the user 2026-11-17, IMPLEMENTED the same day for the ESP32
  and the twin, `doc/architecture.md` 5.4; Debug suite 116 OK, `tests/spi.test.js`, part
  `spiecho` of twinparts, demo `temp/spidemo`; NOT tried on a board yet; same shape as
  device/i2c): `new Spi(port, { sclk, mosi?, miso?, maxTransfer = 4096 })`, port 2 or 3
  (SPI2 / SPI3 of the ESP32-S3 doc; the flash's SPI0 / SPI1 refused, EBUSY);
  `bus.device({ cs?, frequency = 1000000, mode = 0..3, bitOrder = "msb" | "lsb",
  csActiveHigh = false, dc?, fill = 0x00 })` -> `SpiDevice` (`frequency` field = what the
  hardware does); transfers only on devices, in call order on the whole bus:
  `transaction(segments)` / `transactionSync` = CS held from the first segment to the
  last, a segment is ONE of `{ write: bytes }`, `{ read: n }`, `{ transfer: bytes }`,
  `{ delay: us }` (CS kept), with `dc?: 0 | 1` (default 1 = data; TypeError when the
  device has no dc pin); result: one Uint8Array per read / transfer segment. Shortcuts
  (promise + Sync): `write`, `read`, `transfer` (full duplex), `writeRead`, `command`
  (write with DC low). DC set by the driver just before each segment (ESP32: `pre_cb` of
  spi_master, as esp_lcd), so a JS display driver needs no Gpio. ESP32 as BUILT (deviations
  told to the user): one worker task per open port runs the started transactions (a done
  from the driver's interrupt cannot post to the loop: lock + allocation), the chip select
  is a GPIO driven by the hal (held through delays and pieces); pieces <= 32 bytes polled,
  larger in DMA, cut in `maxTransfer` pieces; a helper `promiseOrRejection` and a type
  `StrictInt` local to spi_module.cpp, to move into jsbind with the errors pass. Errors
  EBUSY / EINVAL / ENOENT / EBADF (closed) / EAGAIN / ECANCELED, as the "Errors of the JS API" rules. Twin (this pass too): `"spi"` in the board JSON,
  trace of the transactions in the page, `board.spi` in qjsx:twin for SPI part models (a
  model gets each transaction as its segments with their DC level). Later: Teensy
  (LPSPI), RP2350, slave mode, 3-wire, quad / octal.
- Firmware version (user, 2026-11-11, DONE): `QJSX_VERSION` is in `common/runtime/version.h`
  (moved from host/), the same for the tool and the firmwares; `agent::Identity.version`,
  sent in the HELLO answer (`VERSION`), shown by `qjsx device info` ("firmware: qjsx ...")
  and in "connected to ..."; `qjsx deploy` warns (does not refuse) when the tool and the
  firmware differ; ESP-IDF takes it as PROJECT_VER (ports/esp32/CMakeLists.txt parses the
  #define). Read from JS (user, 2026-11-12, DONE): `process.versions` = `{ qjsx, quickjs,
  build }` (a plain object, as Node's; `build` = the package's build id, a hash of its
  bytecode, set by startPackage for every package run; absent for `qjsx run script.js`).
- `device/gpio` (user, 2026-11-11, IMPLEMENTED the same day on the ESP32, see TODO): a class `new Gpio(pin, { mode, pull })`
  (`init(...)` of the binding library), mode "input" | "output" | "openDrain" (the
  JS_ENUM name: "open-drain" is refused, found 2026-11-13), pull "up" |
  "down" | "none" (JS_ENUM); `read()`, `write(level)`, `toggle()`, `close()`;
  `onChange(callback(level), { edge: "rising" | "falling" | "both", debounce })` (event);
  `waitFor(level, { timeout })` (promise). Pins by their GPIO number only (a table of names
  per board, "LED", "BOOT", maybe later). NO check of the pins (reserved, strapping): the
  program is responsible. Pins are NOT reset at the end of a program (user, 2026-11-11: an output
  keeps its state; only close() resets a pin); ESP-IDF then warns "gpio: conflict found for
  GPIO[n]" when the next program configures the pin again: harmless, kept. First test: toggle GPIO1 as fast as possible in a loop, the user
  measures the frequency with an oscilloscope (expect a ~1 ms gap every 100 ms: yieldIfDue).
- No eval on the ESP at all, debug builds included: the compiler (`compiler/`) is not built
  for the ESP. Anything the debugger evaluates (`Runtime.evaluate`, `evaluateOnCallFrame`,
  `callFunctionOn`) must be compiled on the host and sent to the target as bytecode.
- On the ESP, JS code arrives precompiled from the development machine (no compilation of
  scripts on the target). Debug info can therefore live on the host, next to the proxy
  ("split debug info"), instead of in the target's bytecode.
- Breakpoint detection: two dispatch tables (normal / debug, the debug one checking a
  per-function bitmap of stop positions), with a per-opcode test as fallback when computed goto
  is unavailable. Opcode patching rejected (ROM bytecode, stepping). The ESP bytecode is
  stripped of positions, sources and variable names (same bytecode in debug and production):
  all debug info lives in the host-side sidecar (see below).

## Layout

Top level: `engine/` (QuickJS), `common/` (portable code built for the host AND the devices),
`host/` (the desktop tool only), `ports/` (device firmwares), `tests/`, `tools/`, `doc/`,
`legacy/`.

- `ports/cmake/qjsx.cmake` — what every device port builds (engine without compiler, common
  runtime and agent), sources / includes / defines / engine options (incl. GCC 14+ on 32 bits:
  `-Wno-incompatible-pointer-types`, `-Wno-format`, `-std=gnu11`).
- `ports/freertos/platform_freertos.cpp` — platform.h parts shared by the FreeRTOS ports
  (recursive Mutex, Signal = mutex + binary semaphore, sleepMs). `gpio_watch.{h,cpp}`
  (2026-11-12): debounce + event task of hal::gpio::watch, shared by the ESP32 and RP2350
  hal_gpio (the port keeps registers + interrupt, calls gpiowatch::postFromInterrupt).
- RP2350 `device/gpio` (2026-11-12): `ports/rp2350/main/hal_gpio_rp2350.cpp` (SIO registers,
  native toggle, open drain made with the direction, bank 0 IRQ on the JS task's core).
  Build option `-DQJSX_JS_HEAP_IN_SRAM=ON` (measures: JS heap in SRAM, PSRAM unused), given
  to `tools/pico.ps1 configure`; stays in the CMake cache until set back OFF.
  Speed (2026-11-12, known-bugs.md "Speed"): `JS_CallInternal` (25 KB) is larger than the
  16 KB XIP cache; it and ~30 hot engine functions (`QJSX_SRAM_FUNCTIONS` in
  ports/rp2350/CMakeLists.txt) run from SRAM: objcopy renames their `.text.<name>` section
  of the engine library to `.time_critical.<name>` (no engine change). The engine library
  needs `-ffunction-sections -fdata-sections` itself (the pico-sdk only gives them to the
  firmware's own sources). Up to ×2.8 faster; the gpio15 toggle went 122 kHz -> 132 kHz
  (per clock now close to the ESP32-S3: ~570 clocks per toggle turn against ~490).
  interpreter.c is compiled with `-fira-region=one` (else GCC spills `pc` of
  JS_CallInternal to the frame, every opcode; same in upstream QuickJS): about -10 %.
  The same flag may help the ESP32 (Xtensa) build: not tried.
  Measures on the PC (user, 2026-11-12: "fais les tests en local pas sur les cartes"):
  `bash tools/profile/profile.sh [Profile]` runs `tools/profile/bench.js` with qjsx-tests
  (module `profile_test`, tests/native/profile_module.cpp: sampling thread with
  SuspendThread / GetThreadContext, Windows only; empty native functions to time calls),
  resolves addresses with addr2line. Findings in known-bugs.md "Speed" (`let` costs 30 %).
- `ports/rp2350/` — pico-sdk + FreeRTOS SMP project, one firmware per board (`boards/<board>/`:
  `board.cmake` = PICO_BOARD / PICO_PLATFORM, `board_config.h` = name, flash map, PSRAM).
  `main/`: `main.cpp` (PSRAM, USB, JS task on core 1, scheduler), `board_rp2350.cpp` (USB CDC
  link through stdio_usb, package slots in flash via flash_safe_execute, JS heap =
  RegionHeap in PSRAM), `psram_rp2350.cpp` (QMI CS1 set-up from RAM), `platform_rp2350.cpp`,
  `FreeRTOSConfig.h`. `compat/`: pthread / dirent / file calls newlib lacks. The engine is a
  separate static library (`qjsx-engine-target`): QuickJS's `list.h` vs FreeRTOS's.
- `ports/esp32/` — ESP-IDF project, one firmware per BOARD (agreed 2026-11-11). FLASHED and
  TESTED on the YD board 2026-11-11: agent over UART0, deploy + run in place, debugger 52/52.
  `CMakeLists.txt` picks the board (`-D QJSX_BOARD=<folder of boards/>`, default
  `yd-esp32-s3-n16r8`), stacks `sdkconfig.defaults` (common: console UART0 921600 "custom"
  mode, no secondary console, 240 MHz) + `boards/<board>/sdkconfig.board` (chip, flash size,
  table from `partitions/`, PSRAM mode), sdkconfig per build folder `build-<board>/`.
  `partitions/4MB.csv` (no OTA), `8MB.csv` and `16MB.csv` (OTA slots reserved; OTA itself
  debatable). `boards/<board>/board_config.h`: data only (BOARD_NAME). `main/` shared by every
  ESP32 board: `main.cpp` (JS task 48 KB on core 1 → agent::runDevice), `board_esp32.cpp` (JS
  heap in PSRAM if CONFIG_SPIRAM else default; package slots = half of the "packages" partition
  each, header written last, esp_partition_mmap; UART0 link: driver + uart_vfs, one write per
  call, frames never cut), `platform_esp32.cpp` (esp_timer, esp_system_abort,
  xTaskCreatePinnedToCore). Headers are included by their bare name: the build puts every source folder
in the include path (no two headers share a name; keep it so).

- `engine/qjs-bellard/` — upstream QuickJS 2026-06-04 by Bellard, unmodified (reference, base of
  the engine diff).
- `engine/qjsx/` — the engine actually built (premake project `qjsx-engine`): QuickJS split into
  files (`core/`, `bytecode/`, `builtins/`, `compiler/`) by `tools/quickjs-split/regen.sh` from
  `engine/qjs-bellard/`, then MODIFIED BY HAND for the debugger (since 2026-11-10): every change
  is commented `qjsx:`, described in `doc/engine-changes.md`, exact diff in
  `doc/engine-changes.patch` (refresh it with `bash tools/quickjs-split/engine-diff.sh` after any
  engine change). `regen.sh` refuses to overwrite it without `--force` (ask the user before
  regenerating or editing it outside the debugger work). New files: `quickjs-debug.h` (public
  debugger API), `core/debug.c`, `compiler/debug-info.c`. `compiler/compiler.h` is private to
  `compiler/`.
- `tools/quickjs-split/` — the split generator, its config (line ranges of quickjs.c 2026-06-04),
  `regen.sh`, `engine-diff.sh`, engine test build and benchmark scripts. See its README.
- `common/jsbind/` — the C++ binding library (header only, implemented and tested).
- `common/runtime/` — event loop (`loop.*`), platform interface (`platform.h`), allocations
  (`memory.*`), UTF-8 file primitives (`files.*`), path names as text (`paths.*`, 2026-12-08:
  `join`, `baseName`, `extension`, `hasExtension` case sensitive, `folder`; names after Node's
  path module; use them instead of `snprintf("%s/%s")` or a hand-made suffix test), package
  reader (`package.*`, reads packages
  in place), SHA-256, modules (`modules/`: globals, fs, crypto; no JS: `path` moved to
  `lib/stdlib/`).
- `lib/stdlib/` — sources of the standard library (`qjsx.json` + `src/*.js`), compiled into
  `bin/<config>/stdlib.qjslib` by the build and embedded in the host executable as
  `stdlib/<name>`.
- `common/board/board.h` — what the common code needs from a board (identity, restart, JS
  allocator, package storage, packages read in place, links, console). One implementation per
  port: `host/platform/board_host.cpp` (desktop agent: files, TCP), `ports/...` (to come).
  Target-specific values come from the board, not from `#if` in the common code (user,
  2026-11-11): e.g. `board::platformName()` gives `process.platform` ("win32", "darwin",
  "linux" on the desktop; "esp32" and "rp2350" on the targets, user's choice).
- `common/runtime/program.{h,cpp}` — runs a program or a package in a new runtime (runtime,
  context, loop, module loader: native, package bytecode, embedded JS, then a hook; host
  adds the files on disk in `host/host.cpp`). `common/agent/runner.{h,cpp}` —
  `agent::runDevice()`: agent + debugger stub + runner of the installed package, the same on
  every board (`qjsx agent` = `host/agent_command.cpp` + the desktop board).
- `common/agent/` — the device agent, portable C++ (protocol: cbor, frames, protocol.h which must
  match host/js/protocol.js; agent core with Link / Storage / Controller interfaces) and the
  debugger stub (`debugger.{h,cpp}`, `debugger_values.cpp`: on the JS thread, requests queued
  from the transport thread; tested by `tests/debugger.test.js` through the desktop agent,
  fixture `tests/fixtures/debuggee`). Host side: the proxy core (`qjsx:debuginfo`,
  `qjsx:debugsession`) is written; the CDP server is not.
- `host/` — the `qjsx` executable: `main.cpp`, `host.*` (runtime + module loader, `RunHooks`),
  `agent_command.cpp` (`qjsx agent`, desktop stand-in for an ESP), `platform/platform_host.cpp`,
  `modules/` (host-only native modules: net + sockets, serial, compiler), `js/*.js` = the tool
  commands written in JS, embedded as modules `qjsx:<name>` by a premake build rule
  (`tools/embed-js.lua`), `twin/` = the digital twin (`sim/` C++, `js/` -> `qjsx:twin/<name>`,
  `ui/` x4js page embedded by `tools/embed-twin-ui.lua`).
- Packages are compiled fully stripped (`strip: "all"`): the engine keeps the module name
  outside the debug info, so import.meta / dynamic import still work.
- `tests/` — `run-tests.sh`, `assert.js`, `jsbind.test.js` (binding library, through
  `tests/native/test_module.cpp`, built only into `qjsx-tests`), `debug.test.js` (engine debugger
  API, through `tests/native/debug_module.cpp` and `tests/fixtures/debug/target.js`),
  `debugger.test.js` (stub), `debuginfo.test.js` and `proxy.test.js` (proxy core),
  `websocket.test.js` and `cdp.test.js` (CDP server),
  `runtime.test.js`, `tools.test.js`, `protocol.test.js`,
  `net.test.js`, `fixtures/`.
- `doc/architecture.md` — full design + status of each part (keep it updated);
  `doc/engine-changes.md` (+ `.patch`); `doc/quickjs-map.md` (map of quickjs.c, description of
  the split; `doc/quickjs-items.csv`: every item); `doc/quickjs-split-perf.md` (original vs
  split vs qjsx: tests, sizes, compile times, microbench).
  Vocabulary (user, 2026-11-11): the docs say "device" (le device) for the target boards,
  defined at the top of architecture.md: today ESP32 and RP2350, a list that will grow. A chip
  is named only for what is specific to it (ESP-IDF, esp_partition_mmap, RP2350 boot ROM...).
- `TODO.md` — user's backlog; its first section "Où on en est" is the state of the work in progress:
  read it first when resuming. `doc/known-bugs.md`: defects found and not fixed yet; once fixed, a defect moves to
  `doc/history.md` with what was done (user, 2026-11-11).
- `legacy/` — the user's old program (`main.cpp`, `utils.h`, `devices/`, old `Makefile`,
  `qjs.make`, `qjs.exe`, `boot.js`, `test.js`, `test.zip`), no longer built (the user agreed to
  rewrite it; `devices/console.cpp` never compiled). Not under git: only the user deletes it.

## Build

- Toolchain: Windows, gcc 13.1 mingw64, premake5 5.0.0, node 26. Makefiles are generated with
  `premake5 gmake --cc=gcc --shell=posix` (the user's "unix makefiles").
- Project build: `premake5 gmake --cc=gcc --shell=posix` then `make -C build config=release`
  (or `config=debug`, `config=profile`). Configurations (user, 2026-11-12): Debug (-O0,
  debug info, asserts), Release (optimized, NO debug info, every executable stripped
  with -s: qjsx 10.9 MB -> 2.5 MB), Profile (the code of Release WITH its debug
  info: what tools/profile/profile.sh uses, addr2line needs it). Projects: `qjsx-engine` (engine/qjsx), `qjsx-engine-target`
  (the same without compiler/, QJSX_NO_COMPILER: no eval, like the targets), `qjsx` (the
  tool), `qjsx-tests`, `qjsx-target` (qjsx without its compiler module, linked with
  qjsx-engine-target: runs packages like a
  target; checked by run-tests.sh with tests/fixtures/nocompiler). JS modules embedded as
  source (`qjsx:*`, `stdlib/*`) only work on the host; a target gets library modules as
  bytecode in the package (`.qjslib`).
  Executables in `bin/Release/` and `bin/Debug/`.
- Tests: `bash tests/run-tests.sh Release` (and `Debug`: JS_FreeRuntime asserts that no JS
  object leaked). It runs jsbind/runtime/tools tests, builds `tests/fixtures/demo` and checks
  that the package runs exactly like the sources. Always use `timeout` when running scripts by
  hand: a hang means the loop waits forever.
- ESP-IDF v6.1 (ports/esp32): idf.py only works inside the ESP-IDF PowerShell environment,
  never from the PowerShell or Bash tools. Claude runs it in a new Terminal panel tab with
  run_in_terminal: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File
  C:\dev\rlibre\qjsx\tools\idf.ps1 build` (or `... ninja -k 0` for every error at once); the
  script loads the user's IDF profile, logs to C:\temp\idf-build.log (UTF-16: iconv before
  grep) and writes the exit code to C:\temp\idf-status.txt last (wait for that file in a
  background Bash loop rather than reading the terminal, whose output is huge). Flashing
  (`idf.py -p COMx flash monitor`) acts on the board: ask the user first. Test board:
  VCC-GND YD-ESP32-S3, WROOM-1 **N16R8** (16 MB flash, 8 MB OCTAL PSRAM in the chip package, as
  `esptool flash-id` reports; the user first read N4R2), wired by its **COM** port (CH343 →
  UART0), COM11 on the user's PC. `tools/idf.ps1 [board=NAME] build|-p COM11 flash|ninja
  -k 0|esptool ...` builds in ports/esp32/build-NAME.
- RP2350 (ports/rp2350): `tools/pico.ps1 [board=NAME] configure|build|flash|ninja ...|picotool
  ...` (toolchain in C:\tools\pico, CMake from the PATH; no special environment: runs from the
  PowerShell tool), builds in ports/rp2350/build-NAME, log C:\temp\pico-build.log (UTF-16),
  exit code C:\temp\pico-status.txt. `configure` again after adding / removing a source.
  `flash` = `picotool load -f -x` (reboots a board running qjsx into BOOTSEL by USB); the
  first flash needs the board in BOOTSEL by hand. Flashing acts on the board: ask first.
- Second target board: Olimex PICO2-XXL (RP2350B, 48 GPIO, 16 MB QSPI flash, 8 MB QSPI PSRAM on
  QMI chip select 1 = GPIO8, one USB-C, microSD, UEXT, BOOT + RESET buttons; schematic Rev. C in
  github.com/OLIMEX/RP2350-PICO2-XXL). Multi-platform plan AGREED 2026-11-11:
  ports/{cmake,freertos,esp32,rp2350}, a board.h interface (reset, identity, memory / PSRAM
  allocator, package storage, links), platform.h completed for an RTOS, one
  platform_freertos.cpp for both targets; order: engine without compiler validated on the PC,
  then ESP32-S3, then RP2350. The board.h / platform.h APIs are proposed to the user first.
  RP2350 port design AGREED by the user 2026-11-11; WRITTEN the same day (`ports/rp2350/`,
  architecture.md 5.5): builds (740 KB); FLASHED and TRIED 2026-11-12 (COM13 on the user's PC;
  the board had CircuitPython 9.2.2, overwritten with the user's agreement, no backup): deploy,
  run in place, 4 MB buffer in PSRAM, debugger 72/72, proxy 30/30, cdp 53/53. SLOW: 10^6 loop
  turns 4 s, 20,000 objects 3 s (known-bugs.md "RP2350 port").
  2026-11-17 (doc/history.md): builds again (`USB_FLUSH_DELAY_MS`, `dataCapacity()` 0,
  `randomBytes()` via `pico_rand`); HUNG after a few uploads: FreeRTOS port's pico_sync
  interop (one event group, ISR releases deferred to the timer task) -> USB reader woken by
  a task notification and `configSUPPORT_PICO_SYNC_INTEROP` 0 (NEVER use pico_sync
  objects in our RP2350 code); measure option `QJSX_FLASH_TRACE` (CMake, OFF: watchdog +
  records kept across its restart); agent: a HELLO forgets the kept answers (USB links).
  Then debugger 72/72, proxy 33/33, cdp 53/53, 24 uploads in a row. Not done: device/board,
  /data, X off (PSRAM board):
  - toolchain installed BY HAND in `C:\tools\pico` (user's choice; not the VS Code Pico
    extension): pico-sdk 2.x (+ TinyUSB), FreeRTOS-Kernel with the RP2350 Cortex-M33 port,
    Arm GNU Toolchain (arm-none-eabi-gcc), ninja, picotool; each download asked first;
    a `tools/pico.ps1` like `tools/idf.ps1`. CMake: the user's own, already in the PATH.
    INSTALLED 2026-11-11 in `C:\tools\pico`: `arm-gnu-toolchain-15.2.rel1/` (bin/arm-none-eabi-gcc
    15.2.1, zip SHA-256 checked), `pico-sdk/` (2.3.1, submodule lib/tinyusb only),
    `FreeRTOS-Kernel/` (V11.3.3 + submodule Community-Supported-Ports: port
    `GCC/RP2350_ARM_NTZ`; not the stale Raspberry Pi fork), `picotool/picotool/` (2.3.1, the
    layout find_package(picotool) expects), `ninja/` (1.13.2), `downloads/` (the zips). The
    pico-sdk knows the board: PICO_BOARD=olimex_rp2350_xxl (RP2350B, 16 MB flash, plain LED on
    GPIO25, no RGB LED, no PSRAM define: CS1 = GPIO8 goes in our board_config.h).
    ARM cores (not RISC-V);
  - `ports/rp2350/` on the model of `ports/esp32/` (`main/`, `boards/olimex-pico2-xxl/`,
    FreeRTOSConfig.h); FreeRTOS SMP, JS task (48 KB) pinned to core 1, I/O and USB on core 0;
    platform: time_us_64, watchdog_reboot, xTaskCreateAffinitySet + platform_freertos.cpp;
  - JS heap in the 8 MB PSRAM (QMI CS1 set up by our code, mapped at 0x11000000) through an
    allocator WRITTEN BY US (user: not TLSF). Allocator design AGREED 2026-11-11:
    `common/runtime/region_heap.{h,cpp}` (portable, also for the STM32H743 AXI SRAM later),
    two-level segregated free lists (TLSF idea, our own code): 8-byte block header, size
    copied at the end of free blocks (O(1) merge), 8-byte alignment, classes every 8 bytes
    up to 256 then powers of two split in four, bitmap search; realloc grows / shrinks in
    place; API init(start, size), allocate, reallocate, release, usableSize, stats(Stats
    *out) (used, peak, largest free block); out of memory returns nullptr (QuickJS throws),
    not fatal; JS thread only, no lock; unit tests in qjsx-tests, then an option to use it
    as the desktop JS heap for the whole Debug suite; PSRAM not answering at boot: message
    and JS heap in the normal malloc (SRAM). DONE 2026-11-11: `memory::RegionHeap` +
    `memory::jsAllocator(heap, locked)` (QuickJS's functions, counts and limit kept);
    `tests/region_heap.test.js` (37 checks, module `region_heap_test`); desktop option
    `QJSX_JS_HEAP_MB=<MB>` (board_host.cpp): the whole Debug suite passes on it. Deviation:
    when no class above serves a request, the class of the size itself is walked (else the
    largest free block could not be taken whole). SRAM for FreeRTOS,
    stacks, memory::allocate. Expect slower JS than the ESP32-S3 (QSPI PSRAM, XIP cache
    shared with flash): measure;
  - packages: two flash slots at fixed offsets read in place through XIP; flash writes stop
    the other core (flash_safe_execute), run from SRAM, data copied to SRAM first (PSRAM is
    unreachable while the flash is written), QMI CS1 setup restored after;
  - link: native USB CDC (TinyUSB) on the board's USB-C (user's choice, no UART first); the
    COM port vanishes at each chip reset: the host tool must reopen it;
  - order: minimal firmware (agent, deploy, run, debugger, same board tests as the ESP32),
    then PSRAM heap + microbench, then device/gpio (native SIO XOR toggle), then device/rmt
    on PIO.
- Sixth board, first ESP32-P4 (user, 2026-11-18, DONE the same day): M5Stack Tab5,
  ESP32-P4NRW32 chip revision v1.0 (`CONFIG_ESP32P4_SELECTS_REV_LESS_V3`, 360 MHz), 16 MB
  flash (DIO), 32 MB PSRAM (200 MHz), MAC 30:ed:a0:e1:6b:28, COM30 (`serial:COM30`, the
  P4's USB Serial/JTAG on its USB-C: no bridge; UART0 only on the M5-Bus). Folder
  `ports/esp32/boards/m5stack-tab5/`. The agent's link follows the console of the board
  (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG` -> USB Serial/JTAG driver, else UART0;
  board_esp32.cpp `installLink / writeLink / readLink / waitLinkSent`). LEDC on the P4:
  `LEDC_USE_PLL_DIV_CLK` (no APB clock; assumed 80 MHz, not measured). Factory firmware
  overwritten WITHOUT backup (user: M5Burner can restore it). Debugger 72/72, proxy 33/33,
  cdp 53/53, device reset OK. After `idf.py flash` it stayed in download mode
  (`boot:0x204`): a short press on Reset/Boot starts it (the next flash booted by
  itself). Flash it FREELY (user, 2026-11-18), MAC checked first. The user's unit is the FIRST version (I2C scan: GT911 touch at
  0x14, nothing at 0x55): ILI9881C panel. DISPLAY DONE 2026-11-18 (design agreed by the
  user: same `Display`, type "builtin"; drivers in `common/drivers/` (user: not P4 code);
  no Espressif ili9881c component, only ESP-IDF's esp_lcd; M5's init table copied with
  its Apache-2.0 notice; one frame buffer): seen right by the user (orientation, colors);
  whole screen 116 ms, area 300 x 60 ~4 ms (232 images/s, JS 91 % when synchronous);
  then RENDERED IN A TASK (user, 2026-11-18): sys/draw class `Screen`, 185-189 images/s,
  JS 60 % (doc/architecture.md "Display built into the board"); demo temp/tab5screen,
  the same on the WT32-SC01 in temp/wtstats. SPI displays (user, 2026-11-18): sys/draw
  show() sends the area (0x2A / 0x2B / 0x2C) and the pixels as ONE transaction (was 5
  synchronous calls from display.js): WT32-SC01 70 -> 84 images/s, JS 73 -> 71 %.
  The ~8.5 ms of JS left per image on the WT32-SC01 were measured (temp/wttiming): the
  synchronous call of Display.show() ~7 ms whatever the area, a jsbind call 0.1-0.7 ms
  there; not pursued (user: "la P4 est de toute façon plus rapide").
  TOUCH DONE 2026-11-18 (see "stdlib/touch" below): its GT911 (0x14, INT G23, reset pin
  5 of the expander 0x43) needs its start sequence, played at boot by board_screen.cpp.
  Not done: the ESP32-C6 radio (SDIO), the other expander pins, twin.
- Seventh board, second ESP32-P4 (user, 2026-11-19, DONE the same day; `doc/architecture.md`
  5.5): Waveshare ESP32-P4-Module-DEV-KIT with its 7-DSI-TOUCH-A display (7", 720 x 1280),
  folder `ports/esp32/boards/waveshare-p4-module-7a/` (the firmware depends on the
  display). ESP32-P4 revision v1.0, 16 MB flash, 32 MB PSRAM, MAC 30:ed:a0:e1:90:2c, COM32
  (`serial:COM32`, the USB-C marked "USB" = USB Serial/JTAG; "USB TO UART" = CH343P on
  UART0 GPIO37 / 38, unused). Factory firmware saved in `temp/waveshare-p4-factory.bin`
  before the first flash; flashed several times since with the user's go-ahead on the plan
  (no explicit "flash freely" yet: MAC check first). Debugger 72/72, proxy 33/33, cdp
  53/53. Display: ILI9881C, table `WAVESHARE_7_DSI_TOUCH_A` in
  `common/drivers/ili9881c.cpp` (Waveshare's values, Apache-2.0, credited; generated by a
  script from their file), no reset nor backlight pin: `board_screen.cpp` powers the
  panel through the display's circuit at I2C 0x45 (reg 0x95 = 0x11, 0x17; reg 0x96 =
  backlight 0..255), I2C SDA 7 / SCL 8 (external pull-ups), 2 lanes 1000 Mb/s, 80 MHz,
  LDO 3 2.5 V, software reset 0x01. Program side: `new Display({ type: "builtin",
  rotation: 90 })` (1280 x 720), backlight by `bus.device(0x45).writeSync([0x96, v])`,
  touch GT9271 as `new Touch({ type: "gt911", bus, address: 0x5d, display: lcd })` (no
  interrupt pin: polled). I2C scan: 0x18 (ES8311), 0x45, 0x5D. Measured: whole screen
  91 ms, area 300 x 60 2.6 ms, demo at rest 5-8 % of the JS thread. Demos `temp/wsp4/`
  (probe, ui = the Tab5's demo, bench, gray). The user saw ONCE a faint ghost of a test image
  through the demo; NOT reproduced (demo clean after a 6 s test image, uniform gray clean
  after a 5 min one): neither the image in memory (every pixel is rewritten) nor panel
  retention shown; cause unknown. A full page is seen being drawn (~0.3 s, one frame
  buffer scanned while drawn, as the Tab5): two frame buffers REJECTED by the user
  (2026-11-19: too greedy). Font handles gained `capHeight` (user, 2026-11-19: top of
  'H' above the baseline, `draw::capHeightOf`, in `fontMetrics`; Inter 16 / 24 / 40: 12,
  17, 29; to center a text on cy: `y = cy - font.ascent + (font.capHeight >> 1)`).
  Waveshare's wiki could not be read by the browser pane (site blocked): web-fetch agents.
  Not done: radio, audio, Ethernet, SD, twin; the frame buffer is not cleared when a
  program opens the display (user noticed; proposed, not decided).
- `stdlib/touch` (design agreed by the user 2026-11-18, DONE the same day; tried on the
  WT32-SC01 and the Tab5, both at rotation 90; doc/architecture.md 5.4 and 6.6): JS over
  device/i2c (NOT changed, user) and device/gpio; `new Touch({ type: "gt911" | "ft6336",
  bus | port + sda + scl, address?, interrupt?, rate = 33, threshold = 2, display |
  width + height + rotation, swapXY, mirrorX, mirrorY })`; `onChange(callback | null)`
  called with NO argument; `points` (maxPoints objects { id, x, y } made ONCE, updated in
  place: user, no array per move), `count`, `maxPoints`, `width`, `height`, `rotation`;
  `close()`. Reads (user: not at full speed): the interrupt's falling edge starts them,
  then one read every 1000 / rate ms while a finger is down; polled without the pin.
  `swapXY` / `mirrorX` / `mirrorY` (user): how the touch panel is mounted, applied to the
  controller's coordinates before the rotation. Demos temp/tab5touch, temp/wttouch, the
  LVGL-like demo temp/tab5ui (Tab5) and temp/wt32ui (WT32 twin, BME280 + buttons). Twin
  (user, 2026-11-18): parts `ft6336` (in boards/wt32-sc01.json, I2C 18/19, 0x38, INT 39)
  and `gt911` (a project's part, `range`, `points`), each over a screen part
  (`"screen"`), ONE finger (the mouse on the screen of the page; user: no multi-touch,
  no touch screen on his PC), minimal fidelity (registers, ~100 reports a second, INT);
  page: touchview.ts + touchlink.ts, pointer events in screenview.ts; tests/touch.test.js
  (17 checks, fixture tests/fixtures/twintouch, in run-tests.sh). The touch parts have
  NO section of their own in the page (user: part of their screen). The GT911 model
  reports a release before the next press (two quick clicks were one touch).
- Twin of the M5Stack Tab5 (scope, name and test agreed by the user 2026-11-18, DONE the
  same day; doc/architecture.md 6.6 "The display built into a board"): board
  `boards/m5stack-tab5.json` (RESET, `ili9881c-720x1280` with backlight 22, `gt911` on
  31/32 0x14 INT 23 range 720x1280 10 points); `board_screen.h` played by
  `host/twin/sim/twin_screen.cpp` (all PC executables built with QJSX_HAS_SCREEN=1): the
  part makes the image (`board.screen(w, h)` of qjsx:twin), sys/draw's Screen draws in it
  as on the board, `board::flushScreen(ScreenArea)` (CHANGED from rows to an area +
  rotation; Tab5 firmware rebuilt and flashed) posts the area; the part reads only those
  pixels, 15 times a second at most (user feared the page's speed: whole image ~40 ms
  with the browser's Uint8Array.fromBase64, ~150 ms with atob). DSI, expander, radio not
  played. Demo temp/tab5twin; tests/tab5.test.js (21 checks, fixture
  tests/fixtures/twintab5, in run-tests.sh). The same for the WT32-SC01 (user): its
  st7796 model no longer compares pixels nor marks tiles, it sends the areas written; any
  screen of the page shrinks to fit (smoothed when shrunk). Areas kept as a few
  rectangles (`DirtyRects` of qjsx:twin, user): ONE box around them was the whole Tab5
  image (header + chart at the two ends of the panel), 2.4 MB every 0.6 s, which starved
  the page (parts and page server share the twin's runtime): a page opened then stayed
  empty for seconds.
- Linux boards (user, 2026-11-18, DONE the same day for the STM32MP157-DK2;
  `doc/architecture.md` 5.5 "A Linux board"; NOT committed when written): no firmware,
  the `qjsx` tool cross-built runs on the board as `qjsx agent`.
  - Cross build: `premake5 gmake --cc=gcc --shell=posix --cross=linux-arm`, then
    `make -C build-linux-arm config=release qjsx` -> `bin/linux-arm/Release/qjsx` (static,
    armhf; toolchain `C:\tools\arm-linux`, prefix `arm-none-linux-gnueabihf-`); folders
    `build-linux-arm/` and `bin/linux-arm/` (git-ignored); no stdlib.qjslib made there.
  - `qjsx agent --screen /dev/dri/card0 [--screen-size <w>x<h>] --touch
    /dev/input/eventN` (refused with `--board`): `host/platform/drm_screen.cpp` (DRM
    without libdrm, dumb buffer RGB565, image in ordinary memory copied by area),
    `evdev_touch.cpp` (multi-touch protocol B on a thread; a MOUSE = one finger while the
    left button is held, with the DRM cursor plane: written, NOT tried),
    `screen_host.{h,cpp}` (board_screen.h for every qjsx executable: set by the twin or by
    these options). The program then gets `sys/draw` + device/gpio, pwm, spi, i2c (for the
    imports of stdlib/display and stdlib/touch; they act on nothing).
  - `board_screen.h`: `touchInfo / touchWatch / touchRead`; `sys/draw` class `TouchPanel`;
    `stdlib/touch` type `"builtin"` (`new Touch({ type: "builtin", display: lcd })`).
  - `--screen-size` (name and centering agreed by the user): that mode, else the smallest
    mode holding it, image centered, black around; refused when larger than every mode or
    without `--screen`; the touch converted to the image (`hostscreen::screenFrame`,
    `pointOf`), a finger outside ignored. TRIED by the user on the DK2 in 400x600.
  - The DK2: OpenSTLinux, Linux 6.6, armv7l, 480 x 800 DSI panel, FT6236 read by the
    kernel (`/dev/input/event1`), DHCP address 192.168.1.17 (may change), SSH as root
    without password, host key in `temp/dk2/known_hosts` (ssh with `-F none -o
    BatchMode=yes -o UserKnownHostsFile=temp/dk2/known_hosts`); binary in
    `/home/root/qjsx`, storage `/home/root/qjsx-storage`, started by hand with `nohup`
    (`killall qjsx` first, NEVER `pkill -f`: it kills its own ssh command); Weston stopped
    by hand (`systemctl stop weston-graphical-session`); target `tcp:192.168.1.17:5555`;
    debugger 72/72, proxy 33/33, cdp 53/53; demo `temp/dk2/ui` (800 x 480, rotation 90).
    Claude may not type a password: SSH by key (or no password) only.
  - Next: Raspberry Pi 4 B (Raspberry Pi OS 64-bit with desktop, user `eco`, key pair in
    `temp/pi4/id_ed25519`, HDMI monitor + mouse with `--screen-size 800x480`): mouse and
    cursor to try there; production set-up (systemd service, TCP token, files) to discuss
    (TODO.md "Cartes sous Linux").
- Releases and flashing from the tool (discussed and agreed by the user 2026-11-19, NOT
  implemented; TODO.md "Releases"):
  - a release is something to DISTRIBUTE: the `qjsx` executable (with `stdlib.qjslib` and
    `boards/` next to it: one archive per system), the firmwares, the standard library;
    the tool and every firmware built from the SAME commit (bytecode version, names of
    the engine), under the one number `QJSX_VERSION`, with a git tag of that name. State
    2026-11-19: no tag in the repository, one commit titled "v0.2.0" (8b16fc5),
    `QJSX_VERSION` still 0.2.0;
  - first release: for TESTERS, on GitHub (the repository is PUBLIC, so marked
    "pre-release"), Windows and Linux Arm only (what the user's PC builds today: Linux
    x64 was never built, macOS needs a Mac or GitHub's machines = the CI chantier, later
    with the announced public release, as the manual online and a signed executable);
    boards: the ESP32 ones (YD-ESP32-S3, ESP32-S3-DevKitC N8R8, WT32-SC01, M5Stack Tab5,
    Waveshare P4; never the client board, which is not in the repository); a file of the
    third-party license notices in the archive from this first release (ESP-IDF,
    LittleFS, TinyUSB, FreeRTOS, QuickJS, the Inter font, M5Stack's and Waveshare's panel
    tables...): an inventory to make;
  - the first release WAITS for the ESP32 flasher (user: not esptool + a merged file);
  - CI NOW, for the first release (user, 2026-11-19, replaces "by hand first"): one GitHub
    workflow started by a pushed TAG only (user: not at each push to main), plus a manual
    start that builds without publishing (for the trials, which are made on a BRANCH:
    user); the tool for Windows + its tests, the tool for Linux Arm, one ESP32 firmware
    per board, the archives assembled by a script of the repository (usable by hand too),
    published as a pre-release. Linux x64 / macOS, RP2350 and Teensy: later. Downloads on
    GitHub's machines accepted, versions pinned, third-party actions by commit hash. To
    check before writing: an official ESP-IDF 6.1 image, what the Windows machines give;
  - VERSION NUMBER (user, 2026-11-19, after a long discussion: keep it SIMPLE, the user is
    not a git specialist; NO "-dev" suffix, NO number derived from git): 0.Y.Z, Y = a
    release that may require a change in a program or a firmware flashed again (any
    bytecode version change), Z = fixes only. `common/runtime/version.h` holds the number
    of the NEXT release and is never edited by hand: `tools/release.sh` (WRITTEN, has
    `--dry-run`, not used for real yet) reads it, dates the entry of that version in
    CHANGELOG.md and commits, tags that commit `v<number>` and pushes, THEN raises the
    last figure in the file (0.99.22 -> 0.99.23, 0.1.6 -> 0.1.7), adds the new undated
    entry at the top of CHANGELOG.md, commits and pushes; to start 0.4.0, write it in
    the file first. It refuses when a tracked file is changed and not committed:
    `ports/esp32/dependencies.lock`, which every ESP32 build rewrites for the last board
    built, blocks it (to settle with the user: stop tracking it?). The source is at 0.3.0
    = the first release; the commit id in work builds: later;
  - CHANGELOG.md (user, 2026-11-19), at the root, in English: the version in progress
    FIRST and WITHOUT a date; CLAUDE ADDS A LINE THERE WITH EACH CHANGE THE USER OF qjsx
    CAN SEE (in the same work as the change, like the typings); at the release the script
    dates that entry and adds the next undated one above it;
  - FLASHERS (user's idea, choice A: flashers only, NOT a general plugin system): external
    JS files next to the executable, `flashers/<family>.js` (`esp32.js` first: the
    equivalent of esptool; `uf2.js` then: a file copied to the board's USB drive, found by
    its `INFO_UF2.TXT`; PJRC's HID loader later: needs native code), and
    `firmware/<board>/` with its files and a small description (which flasher, which chip,
    which file at which address: taken from what the ESP-IDF build already writes);
    command `qjsx flash --board <board> --port COM11`; a flasher exports `flash`, given the
    port, the files with their addresses and a way to report its progress;
  - `serial.setSignals({ dtr, rts })` on `Serial`, PC only (TypeError on a board; refused
    with `flowControl: "rts-cts"`): the only native addition the ESP32 flasher needs (to
    enter the download mode); visible to JS programs too;
  - DONE 2026-11-19: `setSignals` (hal_serial.h `Driver::setSignals`, nullptr on a board
    and in the twin; Windows: RTS first then DTR sent AGAIN even unchanged, because
    usbser.sys only tells the device the lines' state when DTR is set: without it a
    reset by RTS did nothing on the Waveshare P4's USB Serial/JTAG; with it the board
    restarts, tried with `temp/signals/main.js` on COM32) and, asked by the user for his
    boards, `serial.setBaudRate(baudRate)` on an open port everywhere (PC, ESP32 UARTs,
    twin; waits for what was written; EINVAL when refused; not tried on a UART of a
    board). tests/serial.test.js 30 checks, types 479;
  - DONE 2026-11-19: `flashers/esp32.js` + `qjsx flash --port <port> (--board <name> |
    --firmware <folder>) [--baud <rate>]` (`host/js/flash.js` = `qjsx:flash`; a firmware
    folder holds `firmware.json`, or is an ESP-IDF build folder: its flasher_args.json),
    `doc/architecture.md` 6.8, `tests/flasher.test.js` (26 checks, a ROM loader played in
    JS, in run-tests.sh). ROM loader only (no stub, no compression), chip id of
    GET_SECURITY_INFO compared with the image header's (P4 = 18), blocks of 1024 bytes,
    CHANGE_BAUDRATE to 921600 then setBaudRate, MD5 check (MD5 written in the flasher),
    restart by RTS. TRIED on the Waveshare P4 (USB Serial/JTAG, COM32): 1.38 MB written
    and checked in ~19 s, twice, the agent answers after; and on the WT32-SC01 (original
    ESP32, CP210x bridge, COM29): 1.15 MB in ~31 s. NOT tried: an S3 (YD, DevKitC), the
    Tab5. The getting-started guide of the manual describes `qjsx flash`. The top of the file
    says why (user: no tool to install) and lists the pages of Espressif read (user asked
    for the sources in the JS file). The flashers are copied next to the executable when
    it is LINKED: after a change of a flasher alone, copy it to bin/<config>/flashers by
    hand. User's idea, not decided: an option to call esptool instead (the tool cannot
    start another program today);
  - the ESP32 flasher is written from Espressif's documentation of the serial protocol of
    the ROM loader, no code from esptool (GPL) nor esptool-js;
  - open, to settle when writing it: changing the baud rate of an open port (reopening
    moves DTR / RTS and resets the chip) or staying at 115200; whether the ROM takes
    compressed data on every chip (believed for the recent ones, not checked for the
    original ESP32); the download mode of the USB Serial/JTAG boards (Tab5, Waveshare)
    with our own sequence; a running RP2350 restarted into its loader (button, or an
    agent command).
- `platform::Signal` wakes EVERY waiter (user chose option C, 2026-11-19, DONE the same day;
  `doc/architecture.md` 5.1 "Signal", `doc/history.md`): on FreeRTOS it was a binary
  semaphore that woke ONE task; `device/i2c` has two kinds of waiters on one Signal (the
  "i2c" task, the JS thread before a Sync call): a Sync call right after a queued transfer
  took the task's wake-up and the JS thread blocked for good (STOP without effect). Seen
  as the Waveshare demo frozen at start one time out of two (touch polled with queued
  reads + `writeSync` of the backlight). Now `ports/freertos/platform_freertos.cpp` keeps
  the waiting tasks (4 at most, critical section; ESP-IDF spinlock) and notifies each by
  its task notification; a task registers while holding the lock; a notify with nobody
  waiting keeps NOTHING (rule: change the state under the lock, then notify). PC:
  WakeAllConditionVariable / pthread_cond_broadcast. Cost measured on the P4
  (temp/wsp4/sigbench): awaited I2C read 270 -> 267 us, awaited show() of 16 x 16
  190 -> 258 us (NOT explained), 300 x 60 2.6 -> 2.1 ms, firmware +384 bytes. Debug suite
  133 OK; every firmware builds (5 ESP32 boards + the client's, RP2350, Teensy), only the
  Waveshare and WT32 ones were run. No suite test replays the sequence yet (TODO).
  LESSONS of that search (hours lost): the USB Serial/JTAG of an ESP32 restarts the chip
  the instant its lines BECOME "DTR off, RTS on" (no held reset; `setSignals` transmits
  every change): never loop on these lines while the user watches the board, and read
  the board's state with `qjsx device info` only (opening the port does not restart it
  once the port has been used; the first open after a replug may). A frozen JS thread
  shows as "running: true" with a load meter stuck on the same value and no full second
  counted. One USB port of the user's PC did not carry the firmware's output (COM33):
  use the port that gives COM32. After a fix, flash with `qjsx flash`, not esptool (the
  user noticed).
- Waveshare backlight at start (user, 2026-11-19): `board_screen.cpp` keeps the backlight
  at 0 from the power on and sets it to 255 as the LAST step of `startScreen()` (the
  panel no longer glows during its set-up); lighting it at the first `show()` in
  `stdlib/display`: REFUSED by the user. The demo `temp/wsp4/ui` (installed in flash)
  draws its first page in the dark then fades the light in.
- Eighth board, first ESP32-C6 and first chip with ONE core (user, 2026-11-20, DONE the
  same day; `doc/architecture.md` 5.5 "ESP32-C6"): a custom board of the user, its folder
  in `ports/esp32/boards/` kept out of git by `.git/info/exclude` (its name is there;
  never name it in a published file). ESP32-C6FH4 revision v0.2, 4 MB of flash in the
  package, no PSRAM, MAC cc:8d:a2:f7:56:e0, COM8 (`serial:COM8`, the chip's USB
  Serial/JTAG, no bridge); 160 MHz. Only code change: `JS_TASK_CORE` (board_esp32.h)
  is 0 when `CONFIG_FREERTOS_UNICORE` (core 1 asserted in xTaskCreatePinnedToCore).
  Firmware 1.13 MB (4MB.csv); `qjsx flash` (chip id 13) 7 s; debugger 72/72, proxy
  33/33, cdp 53/53. Measured: JS region 344 KB, firmware 34.7 KB free; JS stack 32 KB =
  82 nested calls; `await null` 3.3 us; temp/allocfull-c6.log. Flash in QIO (user,
  2026-11-20, in its sdkconfig.board; the build's sdkconfig had to be deleted for it to
  apply): json -29 %, properties -8 %, the rest unchanged (temp/allocfull-c6-qio.log).
  Flashing it: MAC check, then ask (no standing permission yet). TWIN (user, same day):
  `boards/<its name>.json`, also in `.git/info/exclude`; suites 72 / 33 / 53 against
  it; `temp/c6twin` probe identical on twin and board. I2C buses and RMT channels of
  the twin made board settings (user: "ça dépend du C6, corrige"): `"i2c": { "buses"
  }` (1-4, default 2) and `"rmt": { "channels" }` (1-8, default 8) of the board JSON
  (twin_i2c.cpp / twin_rmt.cpp `i2cRead` / `rmtRead`, `twin::readInteger`, page
  boardview.ts); every board JSON gives its chip's (ESP32 2 / 8, S3 and P4 2 / 4, C6
  1 / 2). Schematic given by the user (module ESP32-C6-MINI-1U-H4): every pin is listed
  in the board folder's NOTES.md; the twin has BOOT (GPIO9), RESET and a WS2812 on
  GPIO8 (demo temp/c6led: colors, BOOT changes the brightness); the rest (I2C on 1 / 7,
  RS-485, rain sensor, 3.0 V reference on GPIO6, external SPI flash, sub-board UART on
  19 / 20) comes later (user). RAM (user: "trouver une idée pour libérer encore plus de
  ram"): IRAM code 57.7 KB, options listed with their measured gain in architecture.md
  5.5 "ESP32-C6"; option (a) `CONFIG_SPI_FLASH_ROM_IMPL=y` TRIED and kept in its
  sdkconfig.board: JS region 344 -> 352 KB, firmware free 17.6 -> 30.2 KB with the LED
  demo, speed unchanged. The user worried about (a) ("ça m'inquiète un peu"): ESP-IDF's
  sources read, findings in architecture.md; his decision on keeping it is pending. (b)
  SPI master interrupt out of IRAM: DONE, +8 KB more (JS region 360 KB); (c) RTC
  functions: impossible (forced by ESP_HW_SUPPORT_FUNC_IN_IRAM). Still open: which RAM
  matters (JS heap or firmware margin), C6 only or every board without PSRAM, options
  (d)-(h). The external flash of the board is a Winbond SPI NAND (W25N, NOTES.md).
  Changing an option of sdkconfig.board needs the build's sdkconfig deleted first.
  Not done: radio. A first board
  given as a C3 (CH343 on COM37) never answered, not even the ROM: hardware, set aside.
- `stdlib/scroll` (design agreed by the user 2026-12-05, DONE the same day; tried on the
  Open Nextion 3.5, demo `temp/onx35/settings`): `ScrollView(lcd, { x, y, width, height,
  contentWidth, contentHeight, draw(visible), grab, drag, release, tap, indicatorColor,
  momentum })`, generic (not a list box: the program draws its content in its own
  coordinates); the program passes the finger on (`view.handleTouch(touch)` -> false when
  not in the area); both directions; follows the finger from 8 px, stops dead at the
  edges (no bounce); a control dragged by the finger WINS over the scroll (`grab`
  returns true); an indicator only while the content moves (not a scroll bar); momentum
  (user: "trop raide" without it; "bien"): speed over the last 100 ms, e^(-t / 325 ms),
  a finger put down stops it and is not a tap. Built on `Display.setOrigin` (JS) and
  `Display.setClip` (command KIND_CLIP = 6 of sys/draw: `draw::Target` gained `stride`,
  the renderer narrows the band's target; every display firmware must be flashed again).
  The ST7796's HARDWARE scroll: later, as an automatic speed-up where it applies (its
  native axis, full width; not the P4 boards). Tests: tests/clip.test.js (11),
  tests/scroll.test.js (43, a display and a touch played in JS).
- `stdlib/touch` without an interrupt pin (user, 2026-12-05): IDLE_RATE 10 reads a second
  while nobody touches, `rate` while a finger is on it (9.3 % -> ~3 % of the JS thread on
  the Open Nextion; one I2C writeRead costs ~0.33 ms of software per segment there).
- Ninth board (user, 2026-12-05, DONE the same day; `doc/architecture.md` 5.5): ITEAD Open
  Nextion 3.5" (ONX3248G035), folder `ports/esp32/boards/open-nextion-35/` (copy of the
  YD's settings + `QJSX_BOARD_DRAW`). ESP32-S3 revision v0.2, 8 MB octal PSRAM, 16 MB
  Puya flash (QIO works), MAC 10:51:db:73:20:d8, COM38 (`serial:COM38@921600`, CH340K).
  Factory firmware NOT saved (user: "on s'en fout"); flashed with `qjsx flash` (user's
  "go" on the plan, no standing permission said). Debugger 72/72, proxy 33/33, cdp 53/53.
  Display: `type: "st7796"`, SCLK 5, MOSI 1, CS 2, DC 3, backlight 6, no reset (on the
  PCF8574, pulled up): orientation and colors as the WT32-SC01 (seen by the user). Touch:
  CST826 at 0x15 read by the `ft6336` type (same registers), polled. Probes in
  `temp/onx35/` (ITEAD's schematic and example sources downloaded there, pins only).
  Not done: twin, SD, audio, RTC, battery, camera. Running idf.ps1 from the Bash tool:
  Git Bash's runtime puts MSYSTEM back in every Windows process and the IDF profile then
  refuses; `powershell.exe -Command 'Remove-Item Env:MSYSTEM, Env:MSYS; & tools\idf.ps1
  ...'` works.
- Bytecode reader (engine change Z, 2026-11-18, reported by the user): a truncated last
  opcode of a function read 4 bytes past the buffer (JS_ReadFunctionBytecode, and
  bc_byte_swap); now a SyntaxError "truncated opcode"; tests/bytecode.test.js (qjsx-tests
  `readBytecode`); Bellard's tests 0 failure; microbench not run (reader only).
- Fixes of QuickJS taken from elsewhere (user, 2026-12-07; procedure in
  `doc/upstream-watch.md`, its log at the end): engine change AA (`BigInt.asUintN`,
  technique of PrimJS #462) and AB (21 fixes of upstream 3d5e064..1febd3c and of PrimJS up
  to #581, chosen by the user from a numbered list; set aside "later": nos. 11, 20, 24-29,
  their titles not kept). PrimJS (Apache-2.0): technique only, no code. The array
  iterator reads a dense array directly (the guard of PrimJS #528 cost 30 % on a
  for-of; now −40 % against before AB). Tested on the PC and on the Open Nextion
  (`tests/upstream.test.js` 23/23, sizes of 2^29 + 1 incl.). Microbench: when the compiler
  changed, compare against the same engine without the changes (upstream-watch.md 4.6).
- Fifth board, first ORIGINAL ESP32 (user, 2026-11-17): Wireless-Tag WT32-SC01 v3.2,
  ESP32-WROVER-B (ESP32-D0WD chip REVISION v1.0: PSRAM cache bug worked around by
  ESP-IDF), 4 MB flash XMC 3.3 V (DIO), 4 MB of PSRAM seen, 3.5" display on SPI and
  capacitive touch on I2C (controllers from memory, to check: ST7796, FT6336), CP210x on
  COM29 (`serial:COM29@921600`), MAC a8:03:2a:74:ab:3c; flash freely (user, MAC check
  first). Folder `ports/esp32/boards/wt32-sc01/` (target esp32, partitions/4MB.csv).
  FLASHED 2026-11-17 with no code change: RAM 166.7 KB free, PSRAM 4.0 MB, /data 448 KB;
  debugger 72/72, proxy 33/33, cdp 53/53. The board for device/dac (GPIO25 / 26: check
  they reach a connector), device/spi (display) and device/i2c (touch). No twin JSON yet.
- Fourth target board: PJRC Teensy 4.0 (NXP i.MX RT1062, Cortex-M7 600 MHz single core,
  32 KB I-cache + 32 KB D-cache, 1 MB RAM = 512 KB ITCM/DTCM + 512 KB OCRAM, NO PSRAM,
  2 MB QSPI flash (64 KB kept by PJRC), USB high speed only, LED on pin 13, HalfKay
  loader in a second chip: cannot be bricked). Choices of the user (2026-11-16):
  - base: NXP MCUXpresso SDK (A; not the PJRC Arduino core), FreeRTOS from
    `C:\tools\pico\FreeRTOS-Kernel` (Cortex-M7 port), compiler from
    `C:\tools\pico\arm-gnu-toolchain-15.2.rel1`;
  - link of the agent: native USB CDC (the only port), as the RP2350;
  - folder `ports/imxrt1062/` with `boards/teensy40/`, on the model of ports/rp2350;
  - order: minimal firmware (agent, deploy, package run in place from flash, debugger /
    proxy / cdp suites), then speed measures, then device/gpio (LED 13), device/board,
    random numbers (TRNG);
  - DESIGN AGREED (user, 2026-11-16, points 1-7):
    4. flash without the button by PJRC's convention (A, user): the PC sets the board's
       USB serial port to 134 bauds, the firmware sees it in the USB interrupt and jumps
       into the HalfKay loader (`bkpt #251`), then `teensy_loader_cli -w` writes; works
       even when the program or the agent hangs; the very first flash by the button.
       `tools/teensy.ps1 flash` does both steps;
    1. memory: the factory FlexRAM split kept (as the SDK linker file): ITCM 128 KB at
       0x00000000 (hot engine functions copied at boot as on the RP2350, interrupts, the
       flash write code), DTCM 128 KB at 0x20000000 (.data / .bss, interrupt stack,
       small stacks, USB buffers: not cached, no DMA coherency issue), OCRAM 768 KB at
       0x20200000 (JS heap RegionHeap ~512 KB, FreeRTOS / C heap ~200 KB, JS stack 48 KB);
       caches on (MPU: flash and OCRAM write-back); QJSX_SMALL_HEAP_DEFINES;
    2. flash 2 MB at 0x60000000: 0x000000 1 MB = FCB (4 KB) + IVT / boot data (4 KB) +
       vectors + firmware; 0x100000 two package slots of 256 KB (read in place);
       0x180000 448 KB /data (LittleFS, later); 0x1F0000 64 KB kept by PJRC (EEPROM
       emulation + the loader's restore program), never touched. Writes through the
       RT1062 ROM API (`romapi`): interrupts off and scheduler suspended per 4 KB sector /
       256 B page, the calling code in ITCM, then caches and FlexSPI read buffers
       invalidated. FCB (W25Q16JV, quad read 0xEB), IVT, boot data, clock set-up
       (ARM PLL 600 MHz, USB1 PLL 480 MHz) and linker file written by us (the SDK's board
       files are in its examples repository, not downloaded); SDK startup .S and
       system_MIMXRT1062.c used;
    3. USB VID/PID of PJRC's Teensy serial, 16C0:0483;
    5. USB stack in bare-metal mode (USB_STACK_BM, under interrupt), bytes handed to the
       agent's link through a ring buffer + signal; our own minimal OSA
       (fsl_os_abstraction.h) in ports/imxrt1062/main/;
    6. `process.platform` = "imxrt1062";
    7. /data later: LittleFS core (littlefs-project/littlefs, BSD-3) to download then,
       unless the copy brought by the ESP-IDF component is cleaner to reuse.
    Build: CMake + Ninja like ports/rp2350, `tools/teensy.ps1 configure|build|flash`,
    the SDK files listed by hand (no NXP CMake / Kconfig); FreeRTOS port ARM_CM4F.
  - MILESTONE 1 DONE 2026-11-16 (flashed, the user's Teensy on COM28, `serial:COM28`, no
    baud rate needed): debugger 72/72, proxy 33/33, cdp 53/53. Firmware 690 KB in
    flash, 34 KB of hot engine code in ITCM, 25 KB of DTCM, JS heap 512 KB, C heap
    184 KB free at idle. `tools/teensy.ps1 flash` works without the button (134
    bauds; the first flash needed it). Code: `ports/imxrt1062/` (CMakeLists.txt,
    toolchain.cmake, boards/teensy40/{board_config.h, flash_config.c}, main/: imxrt1062.ld,
    boot_header.c, clock_imxrt1062.c, usb_serial_imxrt1062.cpp (CDC: the class's
    Send / Recv take the endpoint NUMBER, not the address: the bug of the first try),
    loader_imxrt1062.cpp (PIT channel 2 -> bkpt #251), flash_imxrt1062.cpp (ROM API
    from ITCM; fsl_romapi.c placed in ITCM by the linker script), board / platform /
    syscalls (newlib: _sbrk in OCRAM, __malloc_lock = scheduler suspended),
    tls_imxrt1062.* + tls_read_tp_imxrt1062.S (thread_local: one block per task made by
    startThread, FreeRTOS TLS pointer 0, as the ESP32), atomics64_imxrt1062.c (64-bit
    atomics, interrupts masked), fsl_os_abstraction.h, usb_device_config.h,
    FreeRTOSConfig.h). Shared with the RP2350: `ports/freertos/compat/` (pthread.h,
    dirent.h, posix_compat.cpp, moved from ports/rp2350/compat; clock from
    platform::monotonicMs) and `ports/freertos/slot_storage.*` (the two package slots,
    from board_rp2350.cpp; the RP2350 still has its own copy until its pass). Not yet:
    device/gpio, device/board, /data.
  - MILESTONE 2 (speed) MEASURED 2026-11-16 (temp/allocfull, temp/allocbench,
    temp/latbench; logs temp/*-teensy.log), against the client's ESP32-S3 (240 MHz, QIO,
    JS heap in an internal RAM region) measured the same day: 2.3 to 6.7 times faster
    (compute 1263 -> 404 ms, json 3173 -> 1306, objects 2056 -> 307, properties 600 ->
    141, closures 553 -> 123, strings 444 -> 135), i.e. 1 to 2.7 times faster per clock
    (32 KB instruction cache, hot code in ITCM); `await null` 41 us (ESP32-S3 QIO: 195),
    an awaited setTimeout(0) 102 us (ESP32-S3: ~1000, its 1 ms tick).
  - MILESTONE 3 DONE 2026-11-16 (tried on the board, temp/teensyprobe, demo
    temp/teensyled: Morse "QJSX" + heartbeat on the LED): `device/board` (id = the
    OCOTP UID fuses, 8 bytes; mac base / ethernet = the OCOTP MAC fuses, PJRC's
    04:e9:e5...; restart, memory, load) and `device/gpio`. Pins = the numbers printed
    on the Teensy (0-39, LED 13; boards/teensy40/board_pins.h, from PJRC's
    core_pins.h), on the fast GPIO ports GPIO6-9 (IOMUXC_GPR26-29), mux ALT5 + SION
    (without SION the pad's level is not read back: outputs read 0, onChange sees
    nothing), true open drain (pad ODE), pulls 22 k up / 100 k down, both edges by
    EDGE_SEL on the shared GPIO6_7_8_9 interrupt -> ports/freertos/gpio_watch.
    toggle() loop 267-313 kHz (ESP32-S3: 244 kHz), 105 kHz while the pin is watched.
    Random numbers: the TRNG (milestone 1). Compatibility tables: a column
    "i.MX RT1062" in every typing and in doc/jsmanual/api-readme.md. Not yet: /data.
  - `device/pwm` DONE 2026-11-16 (design agreed: 1-4 ok), tried on the board
    (temp/teensypwm; demo temp/teensyled = a PWM heartbeat on the LED, 6 % of the JS
    thread): ports/imxrt1062/main/hal_pwm_imxrt1062.cpp, table boards/teensy40/board_pwm.h
    (from PJRC's pwm.c: 31 pins, FlexPWM A/B/X or QuadTimer), registers written
    directly. IPG 150 MHz / 2^0..7, 16-bit count (FlexPWM <= 65535, QuadTimer <= 65534
    ticks): about 18 Hz to 75 MHz (the module caps 40 MHz); duty = whole ticks, bits =
    floor(log2(ticks)) (15 at 1 kHz, 12 at 20 kHz, 7 at 1 MHz); a FlexPWM submodule =
    one frequency for its outputs (another one: EBUSY; setFrequency refused while
    shared); FlexPWM duty loaded at the end of the period (CLDOK / LDOK), fault inputs
    ignored (FLVL, DISMAP 0); QuadTimer as PJRC (CMPLD1 = high, LOAD = 65537 - low,
    OUTMODE 6, OPS = not inverted), duty 0 or 1 exactly = the pin as a GPIO at that
    level (the timer cannot hold its output), only the loads change while it runs; X
    output at most counts - 1 ticks; closed: the pin a GPIO output at its idle level.
    Not measured with an oscilloscope.
  INSTALLED 2026-11-16 (user approved the downloads):
  - `C:\tools\nxp\mcuxsdk-26.06.00-LTS\mcuxsdk\` laid out as west would (no west):
    sparse shallow clones at the commits of manifest tag v26.06.00-LTS: `mcuxsdk-core`
    a910e764 (drivers, arch/arm; BSD-3), `devices/RT` = `mcux-devices-rt` 3248d6d5
    (RT1060/MIMXRT1062 + RT1060/periph: headers, system, startup, gcc linker files;
    BSD-3), `arch/arm/CMSIS` = `mcu-sdk-cmsis` e07cca54 (Core; Apache-2.0),
    `middleware/usb` = `mcuxsdk-middleware-usb` 2289f6c8 (device, include, phy, config,
    utility; BSD-3). LTS supported by NXP until 2028-06; the RNDIS bounds-check fix
    (26.06.01-lts / 26.09.00) does not concern us (CDC only);
  - NOT taken: `mcux-component` (outgoing license = NXP proprietary "LA_OPT Online Code
    Hosting", to accept): the USB stack includes `fsl_os_abstraction.h` (usb.h), so we
    provide our own small OSA over FreeRTOS;
  - `C:\tools\teensy\teensy_loader_cli-2.3\teensy_loader_cli.exe` (PJRC, tag 2.3 =
    03fca415, GPL-3.0, a tool only; source checked: no network, no process spawned),
    built with mingw-w64 gcc and `-I C:\tools\teensy\compat` (two headers mapping the
    old `ddk/hidsdi.h`, `ddk/hidclass.h` to mingw-w64's names; the source is untouched):
    `gcc -O2 -Wall -s -DUSE_WIN32 -I../compat -o teensy_loader_cli.exe
    teensy_loader_cli.c -lhid -lsetupapi -lwinmm`. Flash: `teensy_loader_cli
    --mcu=TEENSY40 -w -v file.hex` (press the button, or a soft reboot).
- After an engine change, also run the upstream engine tests and microbench
  (`tools/quickjs-split/test`, README there; build dir e.g. `C:\temp\qjs-engine-test`, upstream
  release extracted in `C:\temp\qjs-update\v2026-06-04\quickjs-2026-06-04`). Rerun premake
  there when engine files are added. Never benchmark while something else is building.
  If that build fails with "No rule to make target ... src/quickjs/...", its makefiles and
  dependency files are older than the folder layout: rerun premake there and delete its
  `obj/` folder (done 2026-11-11). `run.sh` runs the tests on whatever binaries are there:
  check that `make` succeeded first.
- After adding or removing a source file of `common/` or `ports/`, the ESP-IDF build needs a
  CMake pass (ninja keeps the old file list): `tools/idf.ps1 reconfigure build`.
- ESP-IDF minimal build (user, 2026-11-13): `ports/esp32/CMakeLists.txt` sets
  `MINIMAL_BUILD`, only `main` and its REQUIRES are built: an ESP-IDF component used by
  main (e.g. esp_wifi later) must be added to the REQUIRES of `ports/esp32/main/CMakeLists.txt`.
  `tools/idf.ps1` sets `PYTHONUTF8=1` (else the IDF profile warns about Unicode).
- Pitfalls met: `JS_NewTypedArray` reads offset/length even when argc is 1 (always pass 3
  arguments); `JS_ThrowPlainError` and `JS_NewModuleValue` do not exist in this QuickJS; on
  32-bit (ESP) JSValue is a plain uint64_t (never specialize templates on JSValue); members
  declared by JS_CLASS are private (go through ClassAccess); C++ names like `log`/`exit`
  clash with libc (use JS_FUNCTION_AS); in a void function write `return (void)js::fail(...)`.
- Engine tests and benchmark: `tools/quickjs-split/test/` (needs an extracted upstream release,
  https://bellard.org/quickjs/quickjs-2026-06-04.tar.xz, for qjs.c, quickjs-libc.c, repl.js, tests/).

## Coding rules

- TYPINGS (user, 2026-11-13): every JS module has its hand-written `.d.ts` NEXT TO ITS
  SOURCE (`common/device/gpio_module.d.ts` next to `gpio_module.cpp`,
  `lib/stdlib/src/path.d.ts` next to `path.js`; the globals and `process` in
  `common/runtime/modules/globals.d.ts`). ANY change of what JS sees (a module, a class, a
  method, an option, a global, `process`) changes its `.d.ts` in the same work, types AND
  doc comments; a new module comes with its `.d.ts` (and its line in TYPING_FILES of
  `tools/embed-types.lua` if in a new folder). `tests/types.test.js` fails when names
  differ; types and comments are not checked: keep them right by hand. Where a module
  exists (PC, ESP32, RP2350, twin) is NOT written in its description (user, 2026-11-13)
  but in a `@compatibility` table, last before `@module` in the module comment (a block
  tag declared to TypeDoc: rendered at the bottom of the description), and in the table
  of `doc/jsmanual/api-readme.md`: update both when a port gains a module.

The full rules, with examples, are in `doc/coding-rules.md` (written to be reused in other
projects; C / C++, and JS / TS where they apply, user 2026-11-17: the former French copy at
the root was removed). Summary of what was agreed:

- File header (user, 2026-11-11, APPLIED to 134 files the same day): every source file of
  the project starts with the block of `doc/coding-rules.md` 3 ("File header"): "qjsx" in
  ASCII art, "qjsx - JavaScript for devices", "Author: Etienne Cochard + Opus 5.5", "Copyright (c) 2026
  R-LIBRE INGENIERIE" (exactly as in LICENSE), "SPDX-License-Identifier: MIT (see LICENSE)".
  A `/* */` block in C / C++ / JS (a `//` line ending with `\` would continue the comment);
  `# ` lines in shell / CMake / Perl / PowerShell / sdkconfig / partition CSV (after `#!`),
  `-- ` in Lua. Never in `engine/qjs-bellard/` nor in the QuickJS files of `engine/qjsx/`
  (Bellard's notice stays; only quickjs-debug.h, core/debug.c, compiler/debug-info.c have
  it), nor in JSON / Markdown. A new file gets it too. The fixtures that tests check by line
  number moved by 7 lines (run-tests.sh updated).

- Parameters (agreed with the user 2026-11-11): never a non-const reference in our APIs, and no
  const reference either: an input struct goes by value if small (copied, cannot change) or as
  `const T *`; an output goes through an explicit pointer `T *out` that the function fills, so
  that `&variable` at the call shows it changes. Applies to all our code except the internals
  of `common/jsbind` (generic templates keep their `const T &`, the user-facing API is the same).
- Casts (user, 2026-11-11): C casts `(T)value` instead of `static_cast<T>(value)`; parenthesize
  when a member follows: `((Runner *)opaque)->run()` (`(T *)p->m` casts the member, not p).
- Private members (user, 2026-11-11) start with an underscore: `_state`, not `state_`.
  Exception: name prefixes pasted by macros (`jsNewModule_##name`...).
- Layout (user, 2026-11-11): readability and maintainability first. A function's opening
  brace is on its signature line (`void run() {`). Doc comments are `/** ... */` blocks before
  functions: nothing for the obvious, but describe the flow (numbered steps, threads, order of
  operations, why). In function bodies, blank lines separate the logical groups (after a
  closed block, before a loop, between steps). In headers, the names of the members and
  methods of a class are aligned in one column (a `*` or `&` hangs before the column).
- No code on one line (user, 2026-11-11): braces always, and a body always on its own lines:
  `if (x) {` / `    print();` / `}`, never `if (x) print();` nor `if (x) { print(); }`; the same
  for loops and for function bodies (`int size() const {` / `    return _size;` / `}`).
- Members of structs and classes (user, 2026-11-11): a short `//` comment at the end of the
  line (what it holds, unit, who owns it, which thread or lock), the comments of consecutive
  members aligned in a column; a `//` line above when it does not fit. Checked by
  `tools/undocumented-members.pl`.
- Section separators (user, 2026-11-11): `// ### Title ####...` filled with `#` up to column 80,
  or a bare `// ####...` line; never `// --- title ---` nor a `/** */` block.
- Every `case` of a switch has its block between braces (user, 2026-11-11): `case X: {` / statements
  / `break;` / `}`; labels that fall through to the next one stay bare. The cases are indented
  one level under their `switch`.
- Stack (user, 2026-11-11): thread stacks are small on an RTOS (a few KB): no large array on
  the stack (more than about 256 bytes). I/O threads read straight into the malloc'd block
  they post to the loop (`sockets::receiveBlock`, serial `readLoop`), or into a buffer
  allocated once on the heap.
- Paths (user, 2026-11-11): on Windows every path the runtime handles or gives to JS uses
  '/' (Windows accepts it), through `files::useSlashes` (C++) and `toSlashes` (module path);
  `\\?\` (long) and `\\.\` (device: COM10...) paths keep their '\' untouched. On POSIX '\' is
  an ordinary name character, never converted.
- Allocations (user, 2026-11-11): our code allocates only through `memory::allocate` /
  `reallocate` / `release` / `copyText` (`common/runtime/memory.h`), never malloc / realloc /
  free directly; out of memory is fatal (`platform::fatal`: abort on the desktop, restart on a
  target), so the results are never tested against nullptr. Single entry point, so
  allocations can be counted or traced (profiling). The QuickJS heap (js_malloc) is apart.
- Every function and method has a `/** */` comment (user, 2026-11-11): one or two lines saying
  WHAT it does (in headers also ownership, thread, error return). The flow (HOW) goes INSIDE
  the body as pseudo-code: a short `//` comment above EACH group of statements, even an
  obvious one (user, 2026-11-11: "agent.cpp est super tel qu'il est"; reference:
  `common/agent/agent.cpp`). The `/** */` describes parameters and the return value ONLY
  when they are not obvious (user, 2026-11-11): no systematic @param / @return list. Blank lines cut a body into its steps: build,
  convert, open, check, loop, close... each step is a group (a check stays with the step it
  checks; a blank line follows a closed block, `} while (...);` included).
  `tools/style.pl` applies the mechanical part (braces, `/** */` above
  functions, alignment, blank lines after blocks / before loops, casts); the logical groups
  and the flow documentation are done by hand.

## Working notes

- SUBAGENTS (user, 2026-11-11): every subagent is launched with the model Opus 5.5
  (`model: "opus"`) and a high reasoning effort (`effort: "high"`), never with the model of
  the session (Fable 5.2 costs too much for delegated work: five agents were launched that
  way on 2026-11-11 without warning, about 460,000 tokens for four translations). Say in one
  line what is launched, and why, before launching.

- Git (2026-11-11): the repository is https://github.com/rlibre/qjsx.git (remote `origin`,
  branch `main`, NOT `master`: before giving a push command, check the name of the local
  branch against the default branch of the remote). `.gitignore` leaves out the build outputs
  (`build/`, `bin/`, `ports/esp32/build-*/`, any project's `build/`, `*.qjspkg`, `*.qjslib`),
  `legacy/` and `doc/prompt-reprise.md` (kept on disk, not published: user);
  `.gitattributes` keeps LF line endings everywhere (shell scripts, and the
  source hashes of the packages must not depend on the machine). The user commits and pushes:
  git stays read-only for Claude unless the user asks for a precise command.

- LANGUAGE (user, insisted 2026-11-11): EVERYTHING the user can see is in French, tutoiement:
  messages, questions and their choices (AskUserQuestion), task list items, wrap-up recaps and
  questions, the `description` of every command (Bash, PowerShell), terminal tab titles, agent
  briefs' summaries relayed to the user. Code, comments and these notes stay in English.
- DOCUMENTATION IN ENGLISH (user, 2026-11-11): `README.md` and every file of `doc/` are
  written in English (they were translated that day), like the messages the tool prints.
  `TODO.md` (the user's backlog) and `doc/prompt-reprise.md` (personal, not in git) stay in
  French. Only the conversation with the user is in French.
- quickjs.c is ~61k lines: search it with Grep and read ranges; `doc/quickjs-map.md` gives the
  line ranges of each module.
- Interpreter: `JS_CallInternal` in `engine/qjsx/core/interpreter.c` (computed-goto
  dispatch, `DIRECT_DISPATCH`); frames: `JSStackFrame`, chained from `rt->current_stack_frame`.
