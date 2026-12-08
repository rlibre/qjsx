# Glossary

The names used in the code and the documentation of qjsx, grouped by subject. A name in
`code` is a type, a file or a function where the idea lives. The details are in
[architecture.md](architecture.md); the section number is given when it helps.

## The pieces

| Name | Meaning |
|---|---|
| Host | The development machine (a PC), or the program on it that talks to a device (`qjsx deploy`, `qjsx debug`...). In the agent, "the host" is whoever is connected to its link. |
| Device | A board that runs the programs: today ESP32 boards, RP2350, i.MX RT1062 (Teensy 4.0), Linux boards. Also the PC itself when the desktop agent or the twin plays one. |
| Board | One precise device (YD-ESP32-S3, WT32-SC01...). The common code asks the board what differs (`common/board/board.h`: identity, storage, links, memory); each port gives one implementation. |
| Port | The firmware of one chip family (`ports/esp32/`, `ports/rp2350/`, `ports/imxrt1062/`); one firmware per board inside it. Not to be confused with a serial port or a TCP port. |
| Target | Where a command goes: `serial:COM11@921600`, `tcp:127.0.0.1:5555`, or `twin`. Also, in the build, an executable that runs packages like a device (`qjsx-target`: no compiler). |
| Firmware | What is flashed on a device: the engine without compiler, the runtime, the native modules, the agent. It holds no JavaScript. |
| Tool | The `qjsx` executable on the PC: compiler, commands (`build`, `deploy`, `debug`, `flash`...), desktop agent, twin. |
| Agent (device agent) | The part of the firmware that talks to the host over a link: deployment, files, run / stop, and the debugger stub. `common/agent/agent.cpp`. |
| Desktop agent | `qjsx agent`: the same agent and runner, on the PC, reached by TCP. Plays a device for the tests and for quick tries. |
| Twin (digital twin) | `qjsx agent --board <name>`: the desktop agent playing one precise board, with its pins, buses and parts simulated, and a web page to see and act on them. `host/twin/` (6.6). |
| Runner | The code that installs a package and runs it in a new JS runtime, on the device's JS thread. `common/agent/runner.cpp`, `agent::runDevice()`. |
| Link | The byte channel between the agent and the host: UART, USB serial, TCP. `agent::Link`. |

## Programs, packages, libraries

| Name | Meaning |
|---|---|
| Project | A folder with a `qjsx.json`: main module, sources, libraries, target, twin settings. |
| Package (`.qjspkg`) | What `qjsx build` makes: a zip (stored, not compressed) with the manifest, the bytecode, the debug files, the sources. Read in place from flash on a device (4.1). |
| Reduced package | The package as sent to a device: manifest and bytecode only (`"reduced": true`), same build id. |
| Manifest | `manifest.json` of a package or library: what it contains (scripts, natives, bytecode version, build id...). |
| Build id | Id of a script (hash of its bytecode) or of a package (hash over its scripts, main module, `env`...). The device reports it; the host finds the package and its debug files by it. |
| Bytecode version | `BC_VERSION` of the engine (`JS_GetBytecodeVersion()`). A device refuses a package of another version. Bumped by any engine change that alters the bytecode. |
| Compiler id | Text naming the compiler that made a library's bytecode; another one means the modules are compiled again. |
| Library (`.qjslib`) | A zip of JS modules named `<library>/<module>`, with sources, made by `qjsx mklib`. The standard library is `stdlib` (4.5). |
| Native module | A module written in C++ in the firmware or the tool, named `sys/...` (system: `sys/fs`, `sys/net`) or `device/...` (hardware: `device/gpio`, `device/spi`). Listed as `natives` in the manifest. |
| Embedded module | JS of the tool itself, compiled into the executable: `qjsx:<name>` (`qjsx:build`, `qjsx:cdp`...), `qjsx:twin/...`. Never in a package. |
| Outline | What the compiler says of a module's top-level statements, imports and exports; used by pruning. `compiler/outline.c`. |
| Pruning | Removing from a package the declarations nobody uses, before compiling again. `host/js/prune.js`. |
| Bytes import | `import x from "./file.bin" with { type: "bytes" }`: a Uint8Array on the file's bytes, kept in the package and read in place. |
| Names image (`names.bin`) | The table of the package's names (atoms), fixed at build time so that bytecode can be read in place. |
| Data folder | The folder a program may read and write: `/data` on a device (LittleFS), `<storage>/data` for the desktop agent and the twin. |
| Storage | Where an agent keeps the installed package and its data: flash slots on a device, a folder on the PC (`--storage`). `agent::Storage`. |
| Slot | One of the two areas of flash that hold a package; the new one is written into the free slot. |

## Runtime

| Name | Meaning |
|---|---|
| Loop | The event loop of one program, on its JS thread: promise jobs, timers, then messages. `rt::Loop`. |
| Mailbox | The bounded queue in which other threads (drivers, I/O threads, interrupts) post messages for the loop. `rt::Mailbox`. |
| Source id | Who a loop message is for: a number plus a generation, never a pointer, so that a message for a closed object is dropped. `rt::SourceId`. |
| RunHooks | What the caller of a run plugs into the runtime: module loader, how bytes and images are read, exit on uncaught exception... `rt::RunHooks`. |
| jsbind | Our header-only C++ binding library: classes, functions, conversions, errors between C++ and JS. `common/jsbind/`. |
| HAL (`hal::`) | The hardware layer under the native modules: one interface per peripheral (`hal_gpio.h`, `hal_spi.h`...), one implementation per port, plus one for the twin. |
| Driver | An implementation of a HAL interface chosen at start (e.g. the serial driver: PC ports or twin UARTs). |
| Platform (`platform::`) | Threads, locks, time, random numbers of the operating system or RTOS. `common/runtime/platform.h`. |
| Signal | A lock plus a wake-up (`platform::Signal`): `wait()` sleeps until `notify()`, which wakes every waiter. |
| Region heap | Our allocator for one block of memory (PSRAM, or a region of internal RAM): the JS heap of most boards. `memory::RegionHeap`. |
| Permissions | What a PC program may touch (folders, network, serial ports, environment), Deno-like. `rt::Permissions` (6.7). |
| Load | Share of time the JS thread works rather than waits, over the last second. `rt::LoadMeter`, `board.load()`. |

## Debugger

| Name | Meaning |
|---|---|
| Stub (debugger stub) | The device side of the debugger, in the agent: frames, variables, stops, pauses, calls. Runs on the JS thread. `common/agent/debugger.cpp`. |
| Proxy | The host side: turns VS Code's requests into agent requests, using the debug files. `qjsx:debugsession` + `qjsx:debuginfo`. |
| CDP server | The part of `qjsx debug` that speaks the Chrome DevTools Protocol with VS Code's js-debug, over a WebSocket. `host/js/cdp.js`. |
| CDP | Chrome DevTools Protocol, spoken by js-debug. |
| Client | The debugger that connects to the CDP server (VS Code). One at a time. |
| Debug session | `DebugSession` on the host: one client's debugging of one device. On the agent side, the time between DEBUG_ATTACH and DEBUG_DETACH or the host leaving. |
| Host session | The time between an agent's `attach()` or accepted HELLO and the next: request numbers start from 1 in each. `Agent::hostSession()`. |
| Sidecar (debug sidecar) | The debug info of a script, a JSON file kept on the host (`debug/` of the package): positions, scopes, names. The device has none. |
| Stop position | A pc where the program may stop: statement start, return, catch. Kept in per-function bitmaps on the device. |
| Breakpoint / statement stops | The two kinds of stops the proxy sets: breakpoints, and every statement (for stepping). |
| Dispatch table | The interpreter's table of opcode handlers; a debugged frame uses a second table that checks the stops. |
| Hook | The function the engine calls on a debug event (stop, exception). `JS_SetDebugHook`. |
| Activation number | A unique number given to a stack frame the first time the debugger asks for it; how steps compare frames. |
| Pause loop | Where the stub waits while the program is paused (or a module waits at SCRIPT_LOADED), handling the host's requests. |
| Light request | A debugger request that runs no JS (attach, set stops, pause...): handled even while JS code runs, from the interrupt handler. |
| Handle | A number standing for a JS object kept on the device for the host; objects never travel. |
| Object group | A set of handles freed together: `pause` (at resume), `console`, `persistent`. |
| Slot | A variable of a frame on the device: argument, local or closure variable, known by its index. |

## Protocol between host and agent

| Name | Meaning |
|---|---|
| Frame | One message on a link: `0x00 \| COBS(magic, version, CRC-16, message) \| 0x00`. Not a stack frame. |
| COBS | Consistent Overhead Byte Stuffing: an encoding without `0x00` bytes, so that `0x00` delimits frames. |
| CBOR | The binary encoding of the messages (our own subset). `cbor.js`, `common/agent/cbor.*`. |
| Request / answer / event | The host sends numbered requests; the agent answers with RESPONSE or ERROR of the same id; it also sends events (id 0): LOG, STARTED, EXITED, PAUSED... |
| Kept answer (last answer) | The agent keeps its last answer, so that a request repeated after a lost answer gets it again without running twice. |
| HELLO | First request of a host: protocol version, token; opens the host session. |
| Upload | Sending a package: UPLOAD_BEGIN, UPLOAD_CHUNK..., UPLOAD_END. |

## The twin

| Name | Meaning |
|---|---|
| Board description | `boards/<board>.json`: the chip's pins, buses, natives, the parts of the board. |
| Part | A component simulated around the chip (button, WS2812 LED, BME280, screen...): a model plus a view. Built-in in `host/twin/parts/`, or a project's own. |
| Model | The JS of a part, run in the twin's own runtime (never the program's): it reads and drives pins and buses through `qjsx:twin`. |
| View | How a part is drawn in the twin's page (controls, or a project's `view.js`). |
| Page | The twin's web page (x4js, `host/twin/ui/`), served by the twin. |
| Bridge | Carries the hardware events of the program's thread to the parts' runtime. `twin_bridge.cpp`. |
| Wiring | Connecting a twin UART to a real PC serial port (`--uart-serial 1=COM5`, `"twin.uarts"`), so that a real device can talk to the simulated program. `SerialWiring`, `twin_uart_serial.cpp`. |
| TCP links of the twin | A UART or USB serial function of the twin reachable on a TCP port of the PC, chosen on the page. `twin_tcp.cpp`. |
| Choices | What the page chose (TCP ports, wirings), kept in `<storage>/twin.json`. `twin_choices.cpp`. |
| Analyzer (scope) | The page's logic analyzer: traces of pins, PWM, RMT, DAC. `twin_scope.cpp`. |
| Force | A level the page imposes on a pin (as a finger on a wire). |

## Display

| Name | Meaning |
|---|---|
| Command list | What the program's drawing calls write (an Int16Array of commands); `show()` hands it to the renderer. `lib/stdlib/src/display.js`. |
| Renderer | Native code that draws the command list into the pixels, band by band. `common/draw/`. |
| Band | A strip of rows (16 on SPI displays) drawn in a small buffer just before it is sent. |
| Made segment | An SPI segment whose bytes are made while it is sent (the renderer fills each band). `hal::spi::Segment::make`. |
| Builtin screen | A display driven by the board itself (frame buffer, MIPI DSI, Linux DRM), not by SPI from the program. `board_screen.h`. |

## Engine

| Name | Meaning |
|---|---|
| Engine | QuickJS by Bellard, split into files and modified for qjsx in `engine/qjsx/`; the original is kept in `engine/qjs-bellard/`. |
| Engine change | A modification of QuickJS, named by a letter (A, B, ... AB), commented `qjsx:` in the code, described in `doc/engine-changes.md`. |
| Atom | QuickJS's interned string (property names, identifiers). |
| ROM atoms | The names of the built-in objects kept in read-only memory, never freed. `core/rom-atoms.c`. |
| Fixed atoms | Atom numbers set at build time (engine names, then the package's), so bytecode can be read in place. |
| Execute in place | Reading bytecode where it lies in flash instead of copying it to RAM. |
| Arena | A block of QuickJS's own small-object allocator. |
| TDZ | Temporal dead zone: a `let` / `const` variable before its initialization. |
| Folding | Computing constant expressions at compile time. `compiler/fold.c`. |
