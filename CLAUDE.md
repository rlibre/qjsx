# qjsx

JavaScript runtime based on QuickJS (Fabrice Bellard), targeting desktop (Windows, macOS, Linux)
and ESP32 with PSRAM. Current work: a QuickJS debugger usable from VS Code.

Name (user, 2026-11-11): the project, the tool and its command are called `qjsx` (formerly
`espjs`): `qjsx build`, `qjsx.json`, embedded modules `qjsx:name`, engine comments marked
`qjsx:`, defines `QJSX_*`. The engine keeps its folder `engine/qjsx`; its libraries are the
premake projects `qjsx-engine` and `qjsx-engine-target`. The working folder on the disk is
`C:\dev\rlibre\qjsx` (moved there on 2026-11-19, from `C:\Sandbox\espjs`).

## Where things are written

- `doc/decisions.md`: every decision taken with the user, in full (index below). Read the
  section of a subject before working on it; never reopen a decision without the user.
  A new decision gets its section there (in full) AND one line in the index below.
- `doc/boards.md`: each board (chip, port, MAC, what was tried), the ports' folders, the
  toolchains installed. Table of the boards below.
- `doc/architecture.md` (design and status of each part), `doc/engine-changes.md` (+
  `.patch`), `doc/history.md` (defects fixed), `doc/known-bugs.md` (defects open),
  `doc/coding-rules.md` (the full coding rules), `TODO.md` (the user's backlog, in French;
  "Où on en est" first), `working_on.md` (the defects being fixed),
  `doc/prompt-reprise.md` (state of the work for the next session, in French, not in git).

## Rules that apply to every change

- CHANGELOG.md (English): the version in progress first, without a date; Claude adds a
  line there with EACH change the user of qjsx can see, in the same work as the change.
  `common/runtime/version.h` is never edited by hand: `tools/release.sh` dates the entry,
  tags and raises the number.
- Any engine change that alters the bytecode (opcodes, serialization) bumps BC_VERSION;
  every engine change is commented `qjsx:` and described in `doc/engine-changes.md`
  (refresh the patch with `bash tools/quickjs-split/engine-diff.sh`).
- Any change of what JS sees changes its `.d.ts` in the same work (see "Coding rules").
- Flashing a board acts on hardware: ask first, except the boards marked "free" in the
  table (MAC checked first in every case).

## Decisions taken (do not reopen without the user)

One line each; the whole text of each decision (date, state, details, what was
rejected) is the section of the same title in `doc/decisions.md`. READ THAT SECTION
before working on its subject.

- **Engine**: QuickJS by Bellard 2026-06-04, not quickjs-ng; mquickjs rejected.
- **Debugger client**: VS Code's built-in js-debug, so the protocol is CDP (not DAP).
- **Debugger architecture**: C stub on the device; CDP proxy in JS on the PC (host QuickJS, not Node) that compiles evaluations.
- **Links between host and device**: serial, WiFi, wired TCP; the debug protocol is transport-agnostic.
- **Breakpoints and debug info**: two dispatch tables (option C); debug info in a host-side sidecar found by build id.
- **C++ <-> JS binding library (jsbind)**: C++17 header-only, no std::, no exceptions, no RTTI; first error wins; JS_CLASS / JS_EXPORT.
- **Event loop**: one JS thread, one bounded queue of messages (source id + generation); quickjs-libc's loop unused.
- **JS libraries (.qjslib)**: modules named <library>/<module>, stdlib, qjsx mklib, whole modules copied by build, import() forbidden.
- **Package of another engine**: manifest 'bytecode' = BC_VERSION checked by agent and loader; ANY bytecode change bumps BC_VERSION.
- **Compile warnings**: eval() / Function: a warning of build and mklib, in English, never an error.
- **Build package (.qjspkg)**: stored zip: manifest, bytecode/, debug/, src/; a reduced package goes to the device.
- **Stub <-> proxy protocol (device agent)**: COBS frames + CRC-16, CBOR, handles in groups, numbered requests.
- **Stepping**: statement starts; frames compared by activation number; end of chain as V8 (engine L).
- **Pause on exceptions**: 'uncaught' predicted statically at the throw (engine M); pause at the throwing statement (AD).
- **Dispatch after JS run outside the call opcodes**: REFRESH_AFTER_CALLOUT on 17 slow paths (engine AE).
- **Debugger step 4**: qjsx debug --restart, 'this' of the frames, object previews.
- **Package in RAM and restart after deploy**: VOLATILE upload, qjsx deploy --ram / --reset, qjsx debug uploads in RAM.
- **Digital twin of a board**: qjsx agent --board, board JSON, parts (model + view), x4js page; the user's UI rules.
- **File access of a PC program**: Deno-like permissions, 'desktop' section, folder variables; a device has no permissions.
- **Persistent storage on a device**: LittleFS on /data, fs confined, qjsx device ls / read / write..., deploy --data.
- **device/board**: id(), mac(), restart(), memory(), load().
- **Random numbers**: global crypto, platform::randomBytes, Math.random seeded (engine O), twin randomSeed.
- **JS developer manual and typings**: hand-written .d.ts next to each module, .qjsx/types written by build, Astro manual.
- **Conditional breakpoints**: compiled by the proxy, evaluated on the device.
- **Proxy core without CDP**: qjsx:debuginfo, qjsx:debugsession; lines 0-based, columns in UTF-16 units.
- **CDP server**: qjsx:websocket, qjsx:cdp, qjsx debug on port 9339, VS Code 'node' attach.
- **Compiler changes for the debug info**: statement markers, scopes as source ranges, function numbers, OP_debugger, no tail calls.
- **Names of the built-in objects in read-only memory**: QJSX_ROM_ATOMS, generated rom-atoms (engine P).
- **JS heap of a board without PSRAM**: one region of internal RAM, RegionHeap, small arenas (engine Q).
- **Stack of the JS task**: JS_TASK_STACK in each ESP32 board_config.h.
- **Package executed in place**: fixed atoms, names.bin, linkModules (engine S); tables of variables in place (engine AI).
- **Bytecode optimizer**: constant folding, module constants, dead code (engine R, AC).
- **Temporal dead zone checks**: compiler/tdz.c (engine N).
- **Property cache**: experiment REJECTED and removed.
- **Fused opcodes**: loop_lt_length and cmp_jf8 by compiler/fuse.c, same size as what they replace (engine AP).
- **Number to text**: exactly JS's text; dtoa.c without 64-bit divisions (engine AQ); shortcut for few decimals agreed, not written.
- **Direct paths of the built-in functions**: agreed, not implemented; frozen species / constructor / Symbol.split..., one shape check.
- **Copy-and-patch**: trial REJECTED (board -34 % for 61 times the bytecode's size); JS translated into C rejected too.
- **Interpreter debug support**: quickjs-debug.h, core/debug.c.
- **Host tool qjsx**: one executable, commands in JS (qjsx:*), targets, qjsx.json.
- **Runtime library**: globals, sys/fs, sys/net, device/serial, sys/crypto; Node's name when it behaves exactly as Node.
- **Uncaught JS exception on a device**: printed, the program goes on.
- **process on a device**: exit() ends the program, not the process; argv, env, cwd.
- **Long JS computation on a device**: yieldIfDue() every 100 ms; a JS endless loop is not seen by the watchdog.
- **Sampling profiler**: qjsx profile, QJSX_PROFILER.
- **Speed of the client board**: measures; optimize algorithms first, not low level; 32 KB instruction cache on the ESP32-S3 boards with PSRAM (done), hot code fit in 16 KB without PSRAM.
- **Memory and load read by the program**: board.memory(), board.load().
- **jsbind methods made on first read**: QuickJS function lists per class.
- **GC threshold capped by the memory limit**: engine T.
- **Await without allocation**: engine V.
- **Unused declarations left out of a package**: engine W, qjsx:prune.
- **Native profiler**: Teensy only.
- **Stock of states of async functions**: engine X.
- **Coding rules pass**: doc/coding-rules.md applied to the code, not tests/.
- **stdlib/tasks**: task, sleep, every, mailbox, Mutex.withLock only.
- **Async styles in modules**: callbacks for spontaneous events, promises for operations.
- **Errors of the JS API**: TypeError / RangeError / Node-like codes; a promise never throws; strict integers TO DISCUSS AGAIN.
- **Names of the native modules**: prefixes sys/ and device/, never a chip name.
- **device/serial**: class Serial on the PC and on a board; UARTs of the twin and their page sections.
- **device/rmt + stdlib/rgbled**: RMT pulses and bytes; LED strips as a table of types.
- **device/usb + stdlib/usb**: the board as a composite USB device.
- **device/adc**: Adc(pin, { range }), ADC1 only on the ESP32.
- **device/dac**: Dac(pin), writeVoltage(); the DAC meters of the twin.
- **stdlib/display + sys/draw**: command list rendered by bands; fonts, arcs, images.
- **Smoothed strokes**: Display.stroke(), points in 1 / 2^subpixel pixel, highest coverage per pixel in a band, blended once.
- **Files imported as bytes**: import x from "./f.bin" with { type: "bytes" }, read in place.
- **device/wifi**: API agreed, NOT implemented.
- **device/pwm**: Pwm(pin, { frequency, duty }), shared LEDC timers.
- **Analyzer of the twin**: PWM and RMT recorded as sent, edges computed by the page.
- **device/i2c**: I2c(port), bus.device(address), promise and Sync transfers.
- **device/spi**: Spi(port), bus.device(), transactions of segments.
- **Firmware version**: QJSX_VERSION in common/runtime/version.h, process.versions.
- **device/gpio**: Gpio(pin, { mode, pull }), pins by GPIO number, not reset at the end of a program.
- **No eval on the device**: the compiler is not built for the device; evaluations compiled on the host.
- **JS precompiled for the device**: split debug info on the host.
- **Breakpoint detection**: two dispatch tables; opcode patching rejected.
- **stdlib/touch**: Touch({ type, ... }), points updated in place.
- **Twin of the M5Stack Tab5**: built-in screen drawn in memory, GT911.
- **Releases and flashing from the tool**: 0.Y.Z, tools/release.sh, CHANGELOG, qjsx flash, flashers/.
- **platform::Signal wakes every waiter**: FreeRTOS task notifications; lessons of the search.
- **Waveshare backlight at start**: lit as the last step of startScreen().
- **stdlib/scroll**: ScrollView with momentum, Display.setOrigin / setClip.
- **stdlib/touch without an interrupt pin**: 10 reads a second at rest.
- **Bytecode reader**: truncated opcode refused (engine Z).
- **Fixes of QuickJS taken from elsewhere**: upstream and PrimJS, technique only (engine AA, AB).
- **Cost of a module: engine AK and modules glued from parts**: load tables freed once a package started; mklib glues "ui": ["src/ui.js", "src/ui/*.js"].

## Boards

Details of each one in `doc/boards.md` (and in `ports/esp32/boards/<folder>/NOTES.md`
where there is one). "free": the user allows flashing without asking (MAC checked first);
"ask": ask before flashing.

| Board | Firmware folder | Port / target | MAC | Flash |
|---|---|---|---|---|
| VCC-GND YD-ESP32-S3 N16R8 | esp32 `yd-esp32-s3-n16r8` (default) | `serial:COM11` | | free |
| The client's ESP32-S3 board (not in git) | esp32, excluded by `.git/info/exclude` | `serial:COM10@921600` | | free |
| ESP32-S3-DevKitC-1 N8R8 | esp32 `esp32-s3-devkitc-n8r8` | `serial:COM27@921600` | | free |
| Wireless-Tag WT32-SC01 v3.2 (original ESP32) | esp32 `wt32-sc01` | `serial:COM29@921600` | a8:03:2a:74:ab:3c | free |
| M5Stack Tab5 (ESP32-P4) | esp32 `m5stack-tab5` | `serial:COM30` | 30:ed:a0:e1:6b:28 | free |
| Waveshare ESP32-P4 7" | esp32 `waveshare-p4-module-7a` | `serial:COM32` | 30:ed:a0:e1:90:2c | ask |
| A client's ESP32-S3 board "aqua", no PSRAM (not in git) | esp32 `aqua`, excluded by `.git/info/exclude` | `serial:COM40@921600` | 10:20:ba:68:e6:ec | ask |
| The client's ESP32-C6 board (not in git) | esp32, excluded by `.git/info/exclude` | `serial:COM8` | cc:8d:a2:f7:56:e0 | ask |
| ITEAD Open Nextion 3.5" (ESP32-S3) | esp32 `open-nextion-35` | `serial:COM38@921600` (seen as COM39, then COM43 on 2026-12-10) | 10:51:db:73:20:d8 | free |
| Olimex PICO2-XXL (RP2350) | rp2350 `olimex-pico2-xxl` | `serial:COM13` | | ask |
| PJRC Teensy 4.0 (i.MX RT1062) | imxrt1062 `teensy40` | `serial:COM28` | | ask |
| STM32MP157-DK2 (Linux) | the cross-built `qjsx` | `tcp:192.168.1.17:5555`, SSH as root by key | | — |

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
- `ports/rp2350/`, `ports/esp32/`, `ports/imxrt1062/`: one firmware per board; see `doc/boards.md`.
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
- The boards, their ports and toolchains in detail: `doc/boards.md`.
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
