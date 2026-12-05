# Changelog

What changes for who uses qjsx, release by release. The version in progress comes first,
without a date: it is completed as the work goes, and `tools/release.sh` dates it when it
is released, then opens the next one above it.

Version numbers: `0.Y.Z`. `Y` changes when a release may require a change in a program,
or a firmware to be flashed again; `Z` for fixes only.

## 0.3.2

### Added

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

### Changed

- `stdlib/touch` without an interrupt pin reads the controller 10 times a second while
  nobody touches (was `rate`, 33 by default), then `rate` times a second while a finger
  is on the screen: about 3 % of the program's thread at rest on an ESP32-S3 instead of
  9 %; a finger is seen within 100 ms.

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
