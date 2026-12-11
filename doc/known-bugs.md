# Known defects (not fixed)

Recorded on 2026-11-11 by the agents that documented the code, then during the fixes, sorted
by severity. There is no open "serious" defect any more. The fixed defects are in
`history.md`, with what was done. The "minor" ones await the user's agreement.

## Medium

- **`buffers: 2` gives a black screen on the two ESP32-P4 boards** (seen by the user on
  2026-12-07): `dsiscreen::setImages` (`ports/esp32/main/dsi_screen.h`) closes the whole
  DSI link (`hal::dsi::close()`) and starts it again with two images, then a software
  reset of the ILI9881C; the panel stays black after it. The demos use `buffers: 1`.
  Proposed, not decided: make the two images at boot and never start the link again.
- **Fixes not compiled on POSIX / macOS**: the POSIX / macOS branches of the fixes of the
  "medium" defects were only reread, not compiled (`pthread_condattr_setclock`, `poll`,
  `fseeko`, `MSG_NOSIGNAL`...).

### Recorded during the fixes (2026-11-11)

- **Debugger**: only one last answer is kept; with a burst of requests, the repetition of a
  request whose answer was replaced is executed again.
- **`objectClassName`**: `ownDataProperty` on the prototype and on `constructor` triggers
  the `getOwnPropertyDescriptor` trap of a Proxy (script code runs, with no pause possible
  from now on).
- **`net`**:
  - MESSAGE_ACCEPTED / MESSAGE_CONNECTED carry a socket: if the message is dropped (source
    removed, mailbox closed at shutdown), the socket leaks;
  - a `PendingConnect` (which holds JS values) is never freed if the program ends with
    `exit()` during a connection.
- **Desktop agent, `readerThread`**: it relies on `shutdown()` to wake up a blocked `recv()`
  when a new host replaces the old one; otherwise the old thread waits for its host to
  disconnect.
- **`Signal`** is recursive on Windows (CRITICAL_SECTION), not on POSIX.
- ~~**`fseeko` / `ftello`** used on everything that is not Windows: to be checked in the
  newlib of ESP-IDF.~~ Settled on 2026-12-01: the size of a file now comes from `fstat`
  (`measureFile`, see the entry of that day below), and the firmwares of the ESP32, the
  RP2350 and the Teensy 4.0 were built and linked with it.
- **jsbind**:
  - `makeError` (used by `Resolver::reject`) throws then takes the exception back: an
    exception already pending is lost;
  - `ClassId<T>::id` and `JS_NewClassID` are global: not safe if two threads register
    classes at the same time;
  - `Convert<Range<T,Lo,Hi>>` compares with `(T)Lo`: a negative `Lo` with an unsigned `T`
    overflows.

### To verify: the screen of the twin of the WT32-SC01 (2026-11-17)

- Once, a reload of the twin's page showed an incomplete screen (no title bar, a stale
  digit) while the user was also clicking in the page; not reproduced in four reloads. The
  view now asks again for the whole glass until it has it, and `tests/display.test.js`
  checks that the glass rebuilt from the published rectangles equals a full refresh.
- The model `st7796-320x480` (host/twin/parts/st7796-320x480/model.js) was written without
  the ST7796's datasheet: its pixel format after a reset (0x66, 18 bits, assumed), whether
  a reset clears its memory, and whether "BGR set" is this panel's true color setting
  (inferred because the colors look right on the real board) are to check against it.
- The sampling profiler test failed once in the Debug suite on the PC ("the JS thread
  works about half of the time": 0.30), and passed alone 5 times out of 5: a measure of
  time that the load of the whole suite disturbs.

### To verify: the data files test failed once in the Release suite (2026-11-17)

`tests/datafiles.test.js` ("the files of the data folder from the PC") failed once in a
full `bash tests/run-tests.sh Release`, right after `tests/board.test.js` (which restarts
the twin's program). Run alone in the same order (board, then datafiles, on a fresh twin)
it passed 4 times out of 4; the Debug suite passed too. The check's own output is not kept
by run-tests.sh, so the failing check is unknown: a timing after the restart is the lead.

### To verify: a debugger test failed once after `deploy --reset` (2026-11-12)

On the ESP32-S3, `tests/debugger.test.js` passed 71/72 when run right after a
`qjsx deploy --reset` (the check that failed was not kept), then 72/72 in the next three
runs. Possibly the program started at boot by the reset still running when the test
began; not investigated.

### RP2350 port (2026-11-12)

Flashed and tried on the Olimex PICO2-XXL on 2026-11-12: the USB CDC link, deploy (flash erase
and program through `flash_safe_execute`), run in place, the PSRAM (a 4 MB buffer written and
read back) and the debugger tests (72 / 30 / 53) work. Open:

- **Speed** (measured 2026-11-12, program `C:\temp\qjsx-speed`, best of 3, in ms): JS heap in
  SRAM or PSRAM (CMake option `QJSX_JS_HEAP_IN_SRAM`), the engine all in flash; then, JS
  heap in PSRAM, the interpreter loop (`JS_CallInternal`, 25 KB) in SRAM, then 30 more hot
  functions of the engine (`QJSX_SRAM_FUNCTIONS` in `ports/rp2350/CMakeLists.txt`):

  | Test | heap SRAM | heap PSRAM | + interpreter in SRAM | + 30 functions | + `-fira-region=one` |
  |---|---|---|---|---|---|
  | loop of 200,000 turns (integers) | 588 | 626 | 538 | 539 | 484 |
  | 100,000 function calls | 510 | 1133 | 467 | 467 | 441 |
  | 200,000 property reads | 740 | 781 | 673 | 673 | 600 |
  | 20,000 small objects | 524 | 912 | 805 | 496 | 489 |
  | 5,000 string concatenations | 297 | 369 | 155 | 100 | 97 |
  | 100,000 Uint8Array writes | 337 | 360 | 323 | 323 | 291 |
  | 50,000 Math.sin | 667 | 1207 | 427 | 427 | 405 |

  `-fira-region=one` (interpreter.c only): GCC otherwise keeps the bytecode pointer `pc`
  of `JS_CallInternal` in the stack frame, loaded and stored by every opcode (upstream
  QuickJS compiles the same way: not caused by the debugger changes).

  Profile on the PC (2026-11-12, `bash tools/profile/profile.sh`: a sampling thread
  suspends the JS thread 10,000 times a second, module `profile_test` of qjsx-tests;
  inlined functions make the attribution approximate):
  - **`let` costs 30 %** in a simple loop (363 ms against 251 ms with `var`, the same
    loop): the compiler emits `get_loc_check` / `put_loc_check` (temporal dead zone
    check) even where the variable is surely initialized. Lead: the host compiler emits
    the plain opcodes when it can prove the initialization; the devices would gain it
    with no change of the interpreter or of the bytecode format;
  - calls, ns per call on the PC: JS function 15, plain C function 15, jsbind function 14,
    jsbind method 32 (the method looked up on the prototype, `this` checked, and on
    Windows the emulated `thread_local` of jsbind: `__emutls_get_address`, cheap on the
    devices), jsbind method with two integers 45;
  - object literals: about 18 % in defining their properties one by one (shape
    transitions), 12 % in malloc / free;
  - property reads: `find_own_property` 4 % only, the rest in the interpreter loop.

  Profile of the heavier workload (2026-11-12, `bash tools/profile/profile.sh Release 14
  tools/profile/workload-profiled.js`, share of the samples of each part):
  - the interpreter loop: 28 to 43 % (all but JSON);
  - property lookups (`find_own_property` + `JS_GetPropertyInternal`): 14 % (expressions),
    12 % (sorting and paths), 16 % (ray tracer), 8 % (strings): the largest single cost
    after the loop, in the code written with classes and objects;
  - allocation (`malloc` / `free` of the C library): 5 to 8 % where objects are created
    (on the devices, the JS heap is a `RegionHeap`, not this malloc);
  - string comparisons and atoms (`js_strict_eq2`, `__JS_NewAtom`): 12 % of the
    expression parser (`token.kind === "operator"`, `OPERATIONS[node.operator]`);
  - JSON: spread over its own functions, nothing dominant;
  - `js_debug_frame_has_stops` (the debugger's choice of dispatch table at each call):
    1 % of the call-heavy parts.

  Experiment of a property cache (2026-11-12, on the PC, engine built with
  `-DQJSX_PROPERTY_CACHE_SIZE=X`): a table of the last lookups of `OP_get_field`, by (shape,
  name), for properties of the object or of its prototype, validated at each use (shape
  number renewed on any change in place). 92.8 million lookups in the workload:

  | Entries | RAM (32 bits) | lookups found | workload total (3 runs, ms) |
  |---|---|---|---|
  | none | — | — | 1030, 1017, 1011 |
  | 16 | ~0.3 KB | 66 % | 1037, 1026, 1023 |
  | 64 | ~1.3 KB | 76 % | 1031, 1023, 1039 |
  | 256 | ~5 KB | 82.6 % | 1040, 1026, 1025 |
  | 1024 | ~20 KB | 82.6 % | 1026, 1009, 1010 |

  No gain beyond the noise, whatever the size: QuickJS's own lookup of a property of the
  object or of its prototype (a hash table per shape, one or two probes) costs about what
  checking the cache costs. The 17 % never found are lookups the cache does not keep
  (deeper prototypes, getters, `length` of arrays). On a board (PSRAM behind a 16 KB
  cache) the balance might differ: not measured. The code was removed from the engine
  (user, 2026-11-12): five engine files for no gain.

  The interpreter loop is larger than the 16 KB XIP cache, which the PSRAM shares: from the
  flash, it evicted itself on every turn. With the hot code in SRAM, the PSRAM heap is now
  faster than the SRAM heap with the code in flash. What is left (about 2.7 us, some 400
  clocks at 150 MHz per turn of a simple loop) is the interpreter itself on a 150 MHz
  in-order core, with 64-bit values on a 32-bit core. Leads, not tried: a faster system
  clock (the pico-sdk has no 200 MHz preset for the RP2350), the interpreter itself. Not
  measured against the ESP32-S3 with the same program yet.

- **USB link and chip reset**: the USB port goes away when the chip restarts (`qjsx device
  reset`, RESET button, fatal error). `qjsx deploy --reset` waits for the device and opens
  it again (`Device.reopen`, 2026-11-12); `qjsx device reset`, `qjsx monitor` and a debug
  session do not: they lose the device. With `deploy --reset --monitor`, the output of the
  program before the session is opened again goes to the device's console, not to the
  tool (on a native USB link, it is lost).
- **Flash erase**: one 4 KB sector per `flash_safe_execute` call, 45 ms or so each with the
  interrupts masked on one core and the other core held: a large package takes a few
  seconds to erase, the JS task is stopped meanwhile.

### To verify: `device/gpio` `waitFor` (2026-11-11)

- On the YD-ESP32-S3 board, `waitFor(0, { timeout: 15000 })` on the BOOT button (GPIO0) timed
  out in every run of the trial program (`C:\temp\qjsx-button`), while `onChange` saw every
  press and the timeout itself works (3 s wait rejected after 3002 ms). Not proven: the
  presses may have fallen outside the 15 s window. Differences with `onChange`: the wait
  watches the pin without debounce, and it is the first watch of the pin since boot. Next
  step: three `waitFor(0)` without timeout, printing each press.

### Found while writing the typings (2026-11-13)

Read in the code by the agents that wrote the `.d.ts` files; the typings document the
behaviour as it is. Nothing fixed.

- **Error codes are uneven**: `Adc` and `Pwm` throw with a `code` (EINVAL, EBUSY);
  the constructors of `Gpio`, `Rmt`, `I2c` throw plain `Error`s (a bus already open is
  not EBUSY, nor "no free RMT channel"); "usb: busy", "usb: the device is not started",
  "Serial: port closed", the rejections of `gpio.waitFor` (timeout, close) and of a
  close while an RMT / I2C operation is pending carry no `code`.
- **Errors thrown instead of a rejected promise**: "closed", "already pending", "a send
  is already in progress", "too many transfers pending" are thrown at once by methods
  that return a promise. `bus.probe()` rejects (ETIMEDOUT, EIO), unlike the comment of
  i2c_module.cpp ("never throws").
- **Writable fields**: `Adc.bits`, `Pwm.duty`, `Pwm.frequency`, `Pwm.bits` are not
  `const`: JS may write them, and a written `pwm.frequency` changes what
  `setPulseWidth()` computes.
- **`rmt.send`**: a fractional tick count or level (1.5) is truncated, not refused.
- **Node differences**: `existsSync` throws EACCES without read permission (Node never
  throws); `process` and `console` properties are not enumerable; `TextDecoder` ignores
  `fatal` / `ignoreBOM`; `net.connect` throws EACCES at once (not a rejection), an unknown
  host is ENOENT (Node: ENOTFOUND); `path.basename(p, ext)` does not check `ext`;
  `path.resolve` on Windows keeps "/a" without drive and joins "C:a" as a name;
  `path.relative` compares case on Windows.
- **Every jsbind class can be built from JS** (`new Stats()`, `new Connection()`...):
  empty, useless objects.
- **`isOpen()` stays true after `close()`** (net Connection, Serial) until the close
  message is handled, while `write()` already throws.
- **Callbacks cannot be removed**: `onData(null)` / `onClose(undefined)` throw a
  TypeError; a callback can only be replaced.
- **`stdlib/rgbled`**: a `type` such as "toString" finds a key of the prototype of the
  table of models (no RangeError); `this.model` is shared by every strip of a type.
- **`stdlib/usb`**: a `UsbSerial` whose `start()` fails stays the existing Usb until
  collected, so a new try throws "usb: busy"; `Usb.close()` of an object never started
  does not stop a device left started by a previous program.
- **Docs**: the function numbers of the compiler follow the order in which functions are
  finished (children first), not "creation order" (CLAUDE.md); the header of
  `common/runtime/permissions.h` says a device program has no limit, but the desktop
  agent and the twin confine files (`confineFiles`).

### Speed of the Teensy 4.0: code run from the flash (2026-11-17)

- **What**: the times of a path that leaves the interpreter (`JS_CallInternal`, in the ITCM)
  depend on where its functions land in the 32 KB instruction cache of the flash. The same
  `await f()` measured 16.75 us, then 6.20 us after a change of layout only (the coding
  rules pass), then 3.50 us with its path in the ITCM (PC: 0.10 us, so x35, the ratio of
  the rest of the engine). The native profiler showed it: `RegionHeap::release` (O(1)) and
  `js_malloc_large` (a wrapper) took 17-18 % of the time each, from the flash.
- **State**: an EXPERIMENT is in the sources (`ports/imxrt1062/CMakeLists.txt`,
  `QJSX_ITCM_FUNCTIONS`: the engine's async path; `main/imxrt1062.ld`: `region_heap.cpp`
  and `memset`), marked `EXPERIMENT 2026-11-17`. With it, the hand-over between two tasks
  went from 44 to 91 us: the misses moved to other functions. To decide: a placement chosen
  from profiles (the ITCM has 128 KB, 40 KB used), and fewer functions on the hot paths
  (stock of async states, engine change X).
- The ESP32-S3 has a 16 KB cache for a 25 KB `JS_CallInternal`: the same effect is likely
  there (not measured: the native profiler exists on the Teensy only).
  MEASURED 2026-12-10 on the Open Nextion (ESP32-S3, PSRAM): the same firmware built
  with `CONFIG_ESP32S3_INSTRUCTION_CACHE_32KB` (8 ways, 32-byte lines) instead of 16 KB,
  `tools/bench/uibench` built by the same tool: `scroll` 93.4 -> 59.0 ms an image
  (−37 %; without `show()`: 61.6 -> 28.3 ms, −54 %), `text` 27.9 -> 15.9 ms (−43 %;
  without `show()`: 20.6 -> 9.8 ms, −52 %); `show()` 31.8 -> 30.7 and 7.3 -> 6.1 ms.
  The 16 KB firmware built again gave the same times (93.2 and 28.0 ms). Cost: 16 KB of
  internal RAM (same program: 218.2 -> 202.2 KB free, largest block 172 -> 156 KB).
  The instruction cache is the bottleneck of the JS code on this chip. In that firmware
  `JS_CallInternal` is 28,770 bytes; the handlers of the opcodes `uibench` and the
  thermostat execute most (counts of engine change AN) are small but spread over the
  whole function (offsets 980 to 27,600): about 3.5 KB for the 27 first (76 % of the
  instructions), 6.9 KB for the 55 first (93 %), 13.6 KB for all the executed ones
  (dispatch table read from the ELF with `tools/idf.ps1 objdump`). The working set of
  the rest of the engine (properties, allocation, freeing) is not measured yet.

### Found by the coding rules pass (2026-11-17), not fixed

Seen by the agents that applied `doc/coding-rules.md`; they changed no behaviour.

- **`device/rmt`** (`rmt_module.cpp`): `send()` has no upper bound on the pulse count (a
  huge array: an allocation that fails is fatal on a board). I2C caps its transfers.
- **Teensy 4.0**: the GPIO functions other than `configure` / `reset` do not check the pin
  number (the common code does).
- **Twin**: `i2cTrace(after = 0xFFFFFFFF)` wraps
  (`twin_i2c.cpp`); `applyProject` (`agent_command.cpp`) leaks small allocations when the
  command line wins; `registerTcpLink` drops links past 16 silently.
- **Debugger** (`cdp.js`): `bindBreakpoint` writes the source of every library module of
  the package into the cache folder, even never loaded ones. `LineTable.offset`
  (`debuginfo.js`): a column past the end of a line gives the start of the next one.
- **References in the user-facing API of jsbind** (`Optional::value()`, `Buffer::value()`,
  `Promise::value()`, `Resolver::resolve(const T &)`, `ModuleBuilder &` of `JS_MODULE`):
  against the rules, changing them touches every module.
- **`tools/style.pl`**: it adds a blank line before an `#endif` that follows a closed
  block, turns a `//` comment above data declared with a macro attribute (or above a
  `JS_EXPORT` field) into a `/** */` block, and misaligns the initializer list of
  `ClassBuilder` (`jsbind_class.h`): the agents put them back by hand, a new run redoes
  them.
- **Section 7 of `doc/coding-rules.md`**: its one-line check (perl) takes a `/*` inside a
  `//` comment for the start of a block (it hid 20 lines of `board_esp32.cpp`).

### `_fstat` of the Teensy, when that board gets its files (2026-12-01)

Reading a file goes through `fstat` since that day (`measureFile`, `common/runtime/files.cpp`:
it is how the size is read, and how a directory is refused with `EISDIR` instead of killing
the process). `_fstat` of the Teensy 4.0
(`ports/imxrt1062/main/syscalls_imxrt1062.cpp`) only answers for the three console
descriptors and returns `EBADF` for anything else. Nothing is wrong today, because that
board has no file system; but when it gets its `/data` in LittleFS, `_fstat` must fill
`st_mode` (`S_IFREG`) and `st_size` for a real file, or every read of a file will fail with
`EBADF`. The RP2350 takes its `_fstat` from the pico-sdk (the firmware links), and has the
same thing to check when it gets its files.

### The JS load of `qjsx device info` stays stale while the loop sleeps (2026-12-07)

Seen on the M5Stack Tab5 with the `stdlib/ui` demo: "JS load: 33.3 % (last second)" read
three times in 10 s while nothing ran, which looked like a frozen JS thread (the sign
noted on 2026-11-19); a trace showed the program alive and idle. Cause: `LoadMeter`
(`common/runtime/loop.cpp`) publishes the load for the agent only in `waitBegins()`; a
loop that waits with no timer and no event (the touch read on its interrupt pin, no
finger) publishes nothing more, so INFO repeats the load of its last busy second.
`device/board` `load()` is right (it calls `stats()` on the JS thread). Not fixed: the
agent could compute it from the published `busyMs` / time instead, or the loop could
wake once a second. Until then a stuck value means "frozen OR asleep": check with a
trace or a timer.

### A request whose answer was lost may run twice (2026-12-09)

Found while fixing point 2 of the debugger review (2026-12-08). The tool sends a request
again, with the same number, when no answer came in time (`host/js/device.js`, 3
attempts). The agent answers such a repeat from the answer it kept, without running it
again, but it keeps only the LAST answer of each answerer (the agent, the debugger:
`agent.h` `_agentAnswer` / `_debuggerAnswer`), and the debugger also drops a repeat still
in its queue. A finished request whose answer frame was lost AND replaced by a later
answer is no longer known: its repeat runs a second time. Example: the DEBUG_DETACH of a
VS Code client leaving `qjsx debug`, its answer lost, sent again after the new client's
DEBUG_ATTACH was answered: debugging is off while VS Code believes it is attached
(reconnecting VS Code repairs it). Same for a STEP (stops one statement further) or a CALL
with a side effect. Needs a lost frame: practically never over USB, possible on a noisy
UART. Not fixed (user, 2026-12-09: rare, debugging only). Fix studied: a window of the
numbers already run (highest number + a 64-bit mask, as IPsec's anti-replay), reset by
HELLO; a repeat known there but whose answer is gone gets an ERROR "answer lost, request
not run again" instead of running again.

### STARTED may name the build id of another package (2026-12-09)

Found by the review of the debugger and the agent (`working_on.md`, point 26). To run the
installed package, `runOnce()` (`common/agent/runner.cpp`) maps it with
`board::openPackage()`, then asks `installed()` for its build id: two calls, each under
the storage's lock. An UPLOAD_END finishing between them (transport thread) makes the
other slot the installed one, and STARTED names the new package while the old one runs:
`DebugSession` then loads the wrong debug info and sets the breakpoints by line with it,
for that whole run, without a word. A window of microseconds, and only when a run starts
while an upload ends: the tool never does it (`qjsx deploy` waits for UPLOAD_END before
RUN, one host at a time). A package in RAM is safe (`acquire()` gives both at once). Not
fixed (user, 2026-12-09). Fix studied: `board::openPackage()` also gives the build id of
the slot it maps, read under the same lock (board.h and its four implementations).

## Minor and differences with Node or the web

The local fixes of this section were made on 2026-11-11 (`history.md`); the ones left
need a decision of the user.

- **`TextDecoder`**: it does not remove the BOM, does not handle `fatal` nor `ignoreBOM`, and
  rejects an encoding name surrounded by spaces.
- **`path`**:
  - `relative` is case-sensitive on Windows;
  - `resolve("C:foo")` (relative to a drive) is resolved wrongly.
- **`process.cwd()`** returns `/` on Windows: intended difference (decision of 2026-11-11,
  paths with `/`), noted here for the record.
- **test262, one error more than Bellard's engine** (seen 2026-11-16, again
  2026-12-11: 65 errors out of 83,558 against 64 for the original, the other 64 the
  same): `test/language/module-code/instn-local-bndng-export-const.js`. In a module,
  `typeof test262` read before `export const test262 = 23;` must throw a
  `ReferenceError` (the binding exists but is not initialized yet); our engine throws
  nothing. Not from the fused opcodes nor from number to text (already there on
  2026-11-16); probably from the dead zone checks (`compiler/tdz.c`, engine change N)
  or from the debugger's changes of the compiler. Not looked into.

## Known issues (not defects)

Behaviors that look like faults but are expected, kept on purpose: written here so that
nobody loses time on them.

- **"GPIO n is not usable, maybe conflict with others" / "conflict found for GPIO[n]"**
  in the ESP-IDF log of an ESP32 board (seen on 2026-12-05 with the backlight of a
  display, a `device/pwm` output). ESP-IDF keeps in RAM a list of the pins "in use":
  LEDC adds a pin when a PWM opens (`_ledc_set_pin`, ledc.c) and `gpio_config()` adds
  it when it becomes an output (gpio.c); each warns when the pin is listed already, and
  only `gpio_reset_pin()` or a deleted LEDC channel removes it. `close()` of a `Pwm`
  leaves the pin a GPIO output at its idle level, still listed: closing warns "conflict
  found", and a `Pwm` opened again on that pin, by the next program or the same one,
  warns "not usable". The same for `device/gpio`: a pin left as an output at the end of
  a program (pins are not reset, on purpose) makes the next program's `gpio_config()`
  warn "conflict found". Only a log line: the output works. The list is cleared at each
  restart of the chip, so a board in service, whose program starts after a reset and
  never ends, does not see it; it shows during development (`qjsx deploy`, `deploy
  --ram`, `qjsx debug`, `device run`: a new program without a restart). Not fixed on
  purpose (user, 2026-12-05): removing the pin from the list needs `esp_gpio_revoke()`
  of a PRIVATE header of ESP-IDF (`esp_private/esp_gpio_reserve.h`), and the public way
  (`ledc_channel_config` with `.deconfigure`) lets the pin float for a few microseconds
  and does not silence the next opening.

### `__nativeProfileStart` of the Teensy restarts the board when its buffer does not fit (2026-12-11)

`__nativeProfileStart(intervalUs, capacity)` (measure firmware, `QJSX_NATIVE_PROFILER`,
`ports/imxrt1062/main/native_profiler_imxrt1062.cpp`) allocates `capacity * 4` bytes
with `memory::allocate`: when they are not free (60,000 samples = 240 KB, 186 KB free),
out of memory is fatal and the chip restarts. The package, installed in the flash,
starts again at boot and restarts the chip again, before the USB is up: the board is
only recovered by its button (loader), with a firmware where the program cannot do
that (the firmware without the profiler, where the global does not exist; the flash of
the loader also erased the package). Found while profiling `String(21.5)`. Not fixed:
the function could refuse a capacity it cannot allocate (a RangeError), as a measure
tool.
