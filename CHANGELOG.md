# Changelog

What changes for who uses qjsx, release by release. The version in progress comes first,
without a date: it is completed as the work goes, and `tools/release.sh` dates it when it
is released, then opens the next one above it.

Version numbers: `0.Y.Z`. `Y` changes when a release may require a change in a program,
or a firmware to be flashed again; `Z` for fixes only.

## 0.3.2

### Added

- `qjsx chip --port <port>`: which chip a board has and its MAC address, read through
  the loader of the chip's ROM whatever the board runs, then the board restarted. The
  MAC is known for the ESP32, ESP32-S3, ESP32-C6 and ESP32-P4.

- `sys/crypto`: `crc32(data, value?)`, the CRC-32 of zip and PNG (as Node's
  `zlib.crc32()`), and `crc16ccitt(data, value?)`, the CRC-16/CCITT-FALSE; `value`, a
  previous result, goes on over more bytes. Computed in C, on every board.

- A firmware for the ITEAD Open Nextion 3.5" (ONX3248G035: ESP32-S3, 16 MB of flash,
  8 MB of PSRAM): `stdlib/display` drives its ST7796 (`type: "st7796"`, SCLK 5, MOSI 1,
  CS 2, DC 3, backlight 6) and `stdlib/touch` reads its CST826 as an FT6336
  (`type: "ft6336", address: 0x15`, I2C SDA 8, SCL 7, polled). `qjsx flash --board
  open-nextion-35`.

- `stdlib/scroll`: `ScrollView`, an area of a display that shows a part of a larger
  content and scrolls it with a finger, in both directions, with momentum when the
  finger lifts fast; a control of the content dragged by the finger (a slider) wins over
  the scroll; a thin indicator while the content moves.
- `Display.setOrigin(x, y)` moves what is drawn after it, `Display.setClip(x, y, width,
  height)` cuts it to a rectangle of the screen (a new command of `sys/draw`: the
  firmwares of the boards with a display must be flashed again for it).
- `stdlib/ui`: a small user interface framework over `stdlib/display` and
  `stdlib/touch`: `Ui` (pages: `show`, `push`, `pop`), `Component`, `VBox` / `HBox`
  (flexbox), `Label`, `Button`, `Switch`, `Checkbox`, `Slider`, `List`, `Image`, `Tabs`,
  `Canvas`, `AppBar`; styles by small CSS selectors (`"Button.secondary:active"`,
  `"Slider::thumb"`), a dark (or light) default theme, containers that scroll, only the
  changed areas drawn again. Its icons come from Phosphor (MIT).
- `Display.polyline(points, color)`: lines through many points in ONE command of the
  list (a curve, an oscilloscope trace); a new command of `sys/draw`: the firmwares of
  the boards with a display must be flashed again for it.
- `Display.stroke(points, color, { width, subpixel, count })`: a smoothed line of any
  width (fractions of a pixel too) through many points, round ends and joints, its
  points in fractions of a pixel (`subpixel: 4`: sixteenths), so that a curve has soft
  edges and no steps. One command of the list; a new command of `sys/draw`: the
  firmwares of the boards with a display must be flashed again for it.
- `new Display({ type: "builtin", buffers: 2 })`: a second image of the screen, so that
  the panel never shows an image being drawn (no tearing on the M5Stack Tab5 and the
  Waveshare P4); `display.show([area, ...])` shows several areas at once (one switch of
  the panel for all of them with two images); `display.ppi`, the pixels per inch of the
  glass (option `ppi`). The firmwares of the two P4 boards must be flashed again.
  Known problem, not fixed yet: on the two P4 boards `buffers: 2` leaves the screen
  black; use `buffers: 1` (the default) for now.
- `stdlib/ui` sizes its controls by the density of the glass: the theme's sizes are
  points of 1/160 inch (a touch target of 44 points is about 7 mm on any screen), and
  each image shows all its changed areas in one `show()`.

- Twin: the context menu of a screen (right click) shows it fitted to the page or at a
  zoom of 25 to 150 %, kept by the browser for each screen.
- `demos/`: programs for the boards with a display: a scientific and programmer's
  calculator and a patient monitor (moving ECG and pulse waves) on the M5Stack Tab5, a
  thermostat (schedule, history, settings, light or dark) on the Open Nextion 3.5".
- `device/board`: `description()`, the description of the board (its file
  `boards/<board>.json`, compiled into the ESP32 firmwares; the twin's board file);
  null where there is none. The ESP32 firmwares must be flashed again for it.
- `stdlib/touch`: `calibration` (option and property) corrects a touch panel that
  reports its points shifted or stretched (`x * scaleX + offsetX`, the same for y, in
  pixels of the panel at rotation 0, before the points are kept within it). Not given,
  it is the `calibration` of the board's touch part in its description: a board whose
  panel needs one says so in its file. The twin's `ft6336` part plays that defect.
  `stdlib/touch` now imports `device/board`.
- `stdlib/ui`: `Component.invalidate(area)` draws again only a part of a component;
  `defaultTheme({ icons })` gives larger icons for a dense screen.
- `stdlib/ui`, for components of a program's own: `Component.measureContent(width,
  height, style)` is public (override it to give the size of what the component draws),
  and `Component.contentBox` is the box without padding and border, where it draws. The
  options of each component have a named type (`LabelOptions`, `ButtonOptions`,
  `ImageOptions`, `CanvasOptions`, `TabsOptions`, `AppBarOptions`...), and `text` /
  `title` are typed `string`.

### Changed

- `qjsx deploy` (and the package sent by `qjsx debug`) tells how long the package took to
  send: "installed ... (170849 bytes sent in 2.3 s, build ...)".
- Loops over arrays run faster: the test `i < list.length` of an index loop, and a
  comparison followed by a jump, are each one instruction of the bytecode (about 20 to
  30 % on such a loop). The bytecode format changes: build the programs again and
  flash every firmware again.
- Numbers with decimals turn into text faster (`String(x)`, `${x}`, `toPrecision`):
  `String(21.5)` 28 -> 5.5 us on the Teensy 4.0, 26 -> 12.5 us on an ESP32-S3,
  125 -> 56 ns on a PC. The text is exactly the same as before.
- The firmwares of the ESP32-S3 boards with PSRAM (Open Nextion 3.5", YD-ESP32-S3,
  ESP32-S3-DevKitC-1) have a 32 KB instruction cache instead of 16 KB, and their PSRAM
  runs at 80 MHz instead of 40: JS code runs about 40 % faster; the cache takes 16 KB
  of internal RAM. Flash the firmware again.
- `qjsx build` and `qjsx mklib` end with the version of qjsx and the time the command
  took (`qjsx 0.3.2, 0.84 s`).
- A string holding a decimal integer of at most 15 digits becomes a number faster
  (`Number(s)`, `+s`, `parseInt`, `parseFloat`, `JSON.parse`...), without any floating
  point computation: a third faster on the PC, more on a board without a double FPU.
- Once a package has started, the tables that only served to link its modules (imports,
  exports, modules requested) are freed: about 3 KB of JS heap less for a program that
  uses `stdlib/ui`, more with more modules.
- The division of two integers is faster on a board without a double FPU (ESP32-S3,
  ESP32-P4): about 12 times when it falls exact (`12 / 4`), done with integers, and
  about a fifth when it does not.
- The remainder of two integers with a negative operand (`-7 % 3`) is computed like
  the others: about 17 times faster on a board without a double FPU, 13 times on the
  PC.
- A `let` / `const` that can never be read before its declaration is no longer put
  in its temporal dead zone at the entry of its block: 5 to 8 % fewer instructions
  executed by a `stdlib/ui` program, about 2 % less time an image on the Open Nextion,
  smaller packages (build the program again to get it). In the debugger, such a
  variable now shows `undefined` (or its value of the previous turn of a loop) before
  its declaration, instead of "uninitialized".
- `stdlib/ui` draws an image faster on a board: no iterator, native `Math` call or new
  rectangle for each component of each image any more. On the Open Nextion, a page of
  77 components: 27.7 -> 21.4 ms an image when a text changes, 92.5 -> 66.9 ms when a
  list scrolls. The manual's good practices give the same three rules for programs.

- `qjsx mklib`: a module of a library may be glued from parts, `"ui": ["src/ui.js",
  "src/ui/*.js"]` in `modules`: the library holds one module, which costs less RAM on a
  board than one module per file. The parts are written like modules (they import each
  other); what cannot be glued (a name declared twice, a renaming import, a cycle...) is
  refused with its place.
- The functions of a program take less JS heap on a board: the tables of their variables
  are read where the package lies, in flash, instead of being copied into RAM (about half
  of what each function takes; on an ESP32-S3 without PSRAM, 21.4 KB less for a program
  that uses all of `stdlib/ui`, 175.5 KB -> 153.6 KB), with no slowdown measured. The bytecode format changes: build the packages again
  and flash the firmwares again (a firmware of before refuses the new packages).
- `qjsx.json` may hold comments (`//`, `/* */`) and trailing commas (JSONC, as
  `jsconfig.json`). In VS Code, `"files.associations": { "qjsx.json": "jsonc" }` in
  `.vscode/settings.json` keeps the editor from underlining them.
- `stdlib/ui`: each component is cut to its own box (a text too long for it no longer
  leaves pieces on its neighbors), and a text or an icon that changes without changing
  size no longer lays the page out again (an image of a demo on the Open Nextion: 173 ->
  83 ms).
- `stdlib/ui` finds the resolved style of a component without making a string each
  time: on the Open Nextion, with a page of 77 components, an image that lays the page
  out takes 254 ms instead of 350, an image of a scrolling container 101 ms instead of
  125.
- `stdlib/ui` lays out again only the part of the page a change moves (a text, a child
  added or hidden, a state, a style), no longer the whole page: from the changed
  component up to the first parent whose layout does not change. On the Open Nextion,
  with a page of 77 components, an image after a new text of another width takes 32 ms
  instead of 180-260, after a pressed button 32 ms instead of 254. `_contentChanged()`
  is now the same as `_changed()`.
- `stdlib/ui` is written in parts, files of its own (`src/ui/component.js`,
  `src/ui/controls.js`...), glued into the one module `stdlib/ui` by `qjsx mklib`: a
  program imports `stdlib/ui`, with the same names; the parts cannot be imported.
- `stdlib/touch` without an interrupt pin reads the controller 10 times a second while
  nobody touches (was `rate`, 33 by default), then `rate` times a second while a finger
  is on the screen: about 3 % of the program's thread at rest on an ESP32-S3 instead of
  9 %; a finger is seen within 100 ms.

- The compiler computes `!`, the comparisons (`<`, `===`...) and booleans when their
  operands are constants, and a top-level `const` of a module may be a boolean: with
  `const DEBUG = false;`, `if (DEBUG) { ... }` leaves the package entirely (code, and the
  functions declared in it). `if (LEVEL > 2)` does the same when `LEVEL` is a constant.

### Fixed

- A board, the desktop agent and the twin refuse a package announced larger than 32 MB.
  Before, a size above 4 GB lost its high bits on a 32-bit board, and the desktop agent
  tried to reserve it. The firmwares must be flashed again for it.
- `qjsx deploy` to a board whose program still runs from the slot the upload needs (after
  a `deploy --no-run`) now says so and how to get out of it, instead of "cannot store a
  package of this size". The firmwares must be flashed again for it.
- Debugging: a function with more statements than one message of the board holds (about
  2000 on a board without PSRAM) no longer makes its whole module impossible to debug:
  that function alone gets no pause nor step, and `qjsx debug` says so.
- Debugging: the last output of a program without a line end (`process.stdout.write`)
  now reaches the debug console of VS Code when the program ends.
- A truncated package or library (`.qjspkg`, `.qjslib`) is refused with "the archive is
  truncated"; before, an entry cut by the end of the file was read shorter, without error.
- `qjsx build` reads the `jsconfig.json` / `tsconfig.json` of a project right when one of
  its strings holds `,]` or `,}` (the comma was taken for a trailing one and removed).
- Debugging: when VS Code disconnected at the moment the program ended, the next run of
  the program could wait for ever for the debugger that had left. The firmwares must be
  flashed again for it.
- Boards linked by the chip's own USB port (M5Stack Tab5, Waveshare ESP32-P4, ESP32-C6):
  any message from the board larger than 4 KB was lost (long values in the debugger,
  large pages of variables, reading a large file from the board). The firmwares must be
  flashed again for it.
- Debugging: typing `relay.toggle().` in the debug console ran `toggle()` on the board at
  each key (VS Code evaluates the expression to propose its completions); an expression
  that VS Code asks to evaluate without side effects is now refused instead.
- Debugging: `process.exit()` (or `board.restart()`) typed in the debug console while
  the program was paused did not end it: it went on after the pause, for ever in a loop
  that never waits. The firmwares must be flashed again for it.
- Debugging: after a Restart of the program while VS Code was showing variables, some
  objects could no longer be shown until the next run.
- Debugging: when the first connection of VS Code to the board failed (the board
  restarting, a timeout), the whole debug session stayed broken until VS Code was
  restarted; the next command now connects again.
- Debugging: when the board could not load an evaluation (a firmware older than the
  tool, no memory left), the debug console said "cannot read property of undefined"; it
  now shows the board's own error.
- Debugging: a breakpoint could stay active on the board while VS Code did not show it
  (removed while a new run started, set by a VS Code that disconnected meanwhile, or
  refused on a line without statement and then bound at a later run).
- A deployment or a file sent to a board and cut in the middle (Ctrl+C, a cable pulled)
  kept its memory (`qjsx deploy --ram`) or a hidden partial file on the board until the
  next one; the next connection of a tool now drops it, and a partial file left by a
  power cut is removed at start. A file whose name ends in `.qjsx-part` is no longer
  hidden from `qjsx device ls`. The device's temporary file is now always
  `/data/.qjsx-write.part`, a name reserved: programs cannot use it. The firmwares must
  be flashed again for it.
- Debugging: the objects looked at in the debug console stayed in the board's memory
  until the program ended, even after VS Code disconnected; they are now freed when the
  debug session ends, and at most the last 256 are kept during a session. The firmwares
  must be flashed again for it.
- Debugging: a variable holding `-0` became `+0` in the evaluations of the debug console.
- Debugging with "pause on exceptions": an exception going through a `finally` whose code
  caught another exception paused a second time at the end of the `finally`. The
  firmwares must be flashed again for it.
- Debugging: a pause whose return value or exception was very large (a BigInt of
  thousands of digits) never showed in VS Code while the program stayed stopped; such a
  BigInt is now shown as its first digits and its length, and a pause is never lost.
  The firmwares must be flashed again for it, with a tool of the same version.
- Debugging: a function with many variables or long strings, or a deep recursion, could
  leave the Variables panel empty, every evaluation there failing, or the pause not shown
  at all ("answer too large for the link"), and an object with large properties showed
  only some of them, above all on a board without PSRAM: the variables, the call stack
  and the properties now come in several answers. The firmwares must be
  flashed again for it, with a tool of the same version.
- Debugging: a long string is shown as its start, an ellipsis and its length
  (`"abc… (5000 characters)"`) instead of a silently cut text; the debug console uses the
  whole string (`s.length` gave the cut length), the cut never falls inside a character,
  and a long string no longer needs its full size in RAM on the board during a pause.
  The firmwares must be flashed again for it, with a tool of the same version.
- Debugging: a BigInt outside the 64-bit range in a function made every evaluation in
  that function fail in the debug console ("invalid ARGUMENTS"). The firmwares must be
  flashed again for it.
- Debugging: a variable whose name is not plain ASCII (`const température`) was hidden in
  the variables and could not be used in the debug console; a function stored in such a
  name was shown "(anonymous)" in the call stack and in `qjsx profile`.
- Debugging: a long string made by concatenation (over 8192 characters, or with a piece
  over 512 added) was shown as `undefined` in the variables, hovers and the debug console.
  The firmwares must be flashed again for it.
- Debugging: a step out of a getter or setter, of a function called with `...args`, or of
  a generator run by `for...of` no longer goes past the next statement of the caller (it
  stopped in another function, or further up). The firmwares must be flashed again for
  it.
- Debugging with "pause on exceptions": the pause was shown on the statement after the
  `throw` (often the `catch` line), with the variables of that place. It is now shown on
  the statement that threw. The firmwares must be flashed again for it.
- `qjsx device info`, `qjsx profile` and `qjsx debug` could restart an ESP32 board
  whose program had made a deep tree of folders in `/data`. The space used is now the
  file system's own count (the blocks LittleFS has in use, its own data included), so it
  may be a little more than the sizes of the files added up. The firmwares must be
  flashed again for it.
- After `qjsx debug` was stopped, the next tool connected to a board by its serial or USB
  port (`qjsx deploy`, `qjsx debug`...) found a program stuck at its start, waiting for
  the debugger that had left: a new host's `HELLO` now ends the previous host's debug
  session, and the requests it left behind are dropped. The firmwares must be flashed
  again for it.
- `qjsx debug`: when VS Code reconnected (its Restart button) or a second VS Code took
  over, the new debug session could lose the events of the device (the program then
  stayed stuck at its start) while the old one went on handling them.
- `qjsx debug` no longer stops with "Uncaught (in promise)" when VS Code leaves while a
  pause is being shown, or when a request to the device times out during a pause: the
  error is printed and the server goes on. A WebSocket message that is not a command
  object is ignored.
- `qjsx agent` (desktop agent and twin): a host connecting while the previous one was
  sending requests could have two threads handle messages at once (memory corruption, a
  crash). The new host is now attached only once everything the previous one sent has
  been handled.
- On a serial or USB link, a message of the device received in two pieces could be shown
  as garbage in the console and lost (a pause not shown in VS Code, a program stuck at
  its start). Console text without a frame is now shown once the link has been quiet
  for 100 ms.
- `BigInt.asUintN(bits, x)` gave `x` itself for a negative `x` at a width covering it
  (`BigInt.asUintN(64, -1n)` was `-1n`); on a device, for every width of 32 bits and
  more, positive values too. The firmwares must be flashed again for it.
- 21 defects of the JavaScript engine fixed, taken from upstream QuickJS (up to
  2026-11-28) and from PrimJS: crashes or memory errors that a program could cause
  (sizes past 2^29 elements on a 32-bit board, an array iterator ended from a Proxy,
  long chains of iterators or of bound functions, `JSON.stringify` with a long `space`,
  out of memory in a few places), and wrong results: `class { get\n x() {} }`,
  `{..."ab"}`, `export const [a, b] = ...` exported nothing, `-0.5 < -1n` was true, a
  truncated array with holes, `includes` / `indexOf` seeing elements added by
  `fromIndex`, `Array.prototype.values` of `{ length: -1 }`; `every`, `reduce`,
  `includes`, `indexOf`, `find` can now be interrupted (debugger pause, stop). A
  `for...of` over an array is also about 40 % faster. The firmwares must be flashed
  again for them.
- `qjsx build`: a module that imports a name it does not use (an import too many, or a
  name imported then re-exported by `export { }` that nothing takes) gave a package that
  refused to start ("Could not find export ... in module ..."): the build had left the
  export out of the other module but kept the import. Such names of an import clause
  are now left out as well; a default import keeps the export it names.

## 0.3.1 - 2026-12-01

### Added

- The ESP32-C6 (one core, no PSRAM): the firmware builds for a board with this chip and
  `qjsx flash` writes it (tried on a custom board with an ESP32-C6FH4; there is no board
  of the repository for it yet).
- Twin: the description of a board gives the number of its I2C buses (`"i2c": { "buses"
  }`) and of its RMT channels (`"rmt": { "channels" }`), as its chip has them; without
  them, 2 buses and 8 channels as before. The boards of the repository now give their
  chip's: the twin of an ESP32-S3 or ESP32-P4 board refuses a fifth RMT channel, as the
  board does.
- The tool for Linux on x86-64 and on 64-bit Arm: a release now carries those two archives
  beside the Windows one and the 32-bit Arm one. Each Linux executable asks the machine
  for nothing but its C library (Ubuntu 22.04, Debian 12 or newer). The test suite runs on
  Linux x86-64 too, in the release flow.

### Changed

- Twin: the TCP port of a USB serial function, or of a UART, is listening the instant the
  program starts its device or opens the UART (and stops the instant it closes it). A
  client that connects as soon as the program says it is ready is no longer refused.

### Fixed

- On Linux, `qjsx agent` never gave the command line back when it stopped on an error
  (a bad part of a twin, for instance): it printed the error and stayed alive for good.
- Reading a directory as if it were a file (`fs.readFileSync("some/folder")`, or a folder
  given to `qjsx deploy`) killed the program with "out of memory" on Linux instead of
  failing with `EISDIR`.

## 0.3.0 - 2026-11-19

A program that uses what is new here needs the firmware of this version on its board.

### Added

- `qjsx flash --port <port> (--board <name> | --firmware <folder>)`: writes the firmware
  of an ESP32 board through its serial port, with nothing else to install (no Python, no
  esptool, no ESP-IDF). Tried on an ESP32-P4 and an original ESP32.
- Boards: M5Stack Tab5 (ESP32-P4, its built-in 5" display and touch), Waveshare
  ESP32-P4-Module-DEV-KIT with its 7-DSI-TOUCH-A display, and boards that run Linux
  (tried on the STM32MP157-DK2): `qjsx agent --screen <DRM device> --touch <input
  device>`, with `--screen-size` to center a smaller image.
- `stdlib/display`: the display built into a board (`type: "builtin"`); images
  (`import logo from "./logo.png" with { type: "image" }`, `lcd.image()`,
  `lcd.drawImage()`); `capHeight` in the font handles, to center a text on its capitals.
- `stdlib/touch`: touch controllers GT911 and FT6336, and the touch panel a Linux board
  reads itself (`type: "builtin"`).
- `device/serial`: `setBaudRate()` on an open port; on the PC, `setSignals({ dtr, rts })`.
- Twin: the M5Stack Tab5 with its display and touch; touch panels touched with the mouse.

### Changed

- A display on SPI receives each image as one transaction: faster small updates.
- Waveshare ESP32-P4: the backlight stays off while the display starts.
- `qjsx.exe` (Windows) is one static executable: it needs no MinGW DLL next to it.
- The page of the digital twin takes its icons from x4js 2.3.33, which draws its own: it
  carries no third-party icon any more.

### Fixed

- A synchronous I2C call (`writeSync`, `readSync`...) made right after a queued transfer
  on the same bus could block the program for good, on every board.
- The typings of `sys/draw`, `stdlib/display` and `stdlib/touch`, and the compatibility
  table of the manual, said that only the WT32-SC01 had a display: they now name the two
  ESP32-P4 boards and the touch controller of the Waveshare.
- A package whose bytecode ends in the middle of an instruction is refused instead of
  being read past its end.
- Twin: two quick clicks on a GT911 touch panel were seen as one touch.

## 0.2.0 - 2026-11-17

Displays (`stdlib/display`, `sys/draw`: text with fonts, arcs, rounded rectangles),
`device/dac`, `device/spi`, files imported as bytes.
