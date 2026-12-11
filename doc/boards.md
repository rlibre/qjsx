# Boards, ports and toolchains

Moved verbatim from CLAUDE.md on 2026-12-09 (CLAUDE.md keeps a table of the boards).
The details of each board: chip, port, MAC, what was tried and measured, how its
firmware is built and flashed, the toolchains installed for it.

## RP2350 device/gpio, speed, and the measures on the PC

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

## Folder ports/rp2350

- `ports/rp2350/` — pico-sdk + FreeRTOS SMP project, one firmware per board (`boards/<board>/`:
  `board.cmake` = PICO_BOARD / PICO_PLATFORM, `board_config.h` = name, flash map, PSRAM).
  `main/`: `main.cpp` (PSRAM, USB, JS task on core 1, scheduler), `board_rp2350.cpp` (USB CDC
  link through stdio_usb, package slots in flash via flash_safe_execute, JS heap =
  RegionHeap in PSRAM), `psram_rp2350.cpp` (QMI CS1 set-up from RAM), `platform_rp2350.cpp`,
  `FreeRTOSConfig.h`. `compat/`: pthread / dirent / file calls newlib lacks. The engine is a
  separate static library (`qjsx-engine-target`): QuickJS's `list.h` vs FreeRTOS's.

## Folder ports/esp32

- `ports/esp32/` — ESP-IDF project, one firmware per BOARD (agreed 2026-11-11). FLASHED and
  TESTED on the YD board 2026-11-11: agent over UART0, deploy + run in place, debugger 52/52.
  `CMakeLists.txt` picks the board (`-D QJSX_BOARD=<folder of boards/>`, default
  `yd-esp32-s3-n16r8`), stacks `sdkconfig.defaults` (common: console UART0 921600 "custom"
  mode, no secondary console, 240 MHz) + `boards/<board>/sdkconfig.board` (chip, flash size,
  table from `partitions/`, PSRAM mode; the ESP32-S3 boards with PSRAM also a 32 KB
  instruction cache instead of 16 and their PSRAM at 80 MHz instead of 40, since
  2026-12-11), sdkconfig per build folder
  `build-<board>/` (an existing one keeps its values: delete it to take a new setting of
  `sdkconfig.board`).
  `partitions/4MB.csv` (no OTA), `8MB.csv` and `16MB.csv` (OTA slots reserved; OTA itself
  debatable). `boards/<board>/board_config.h`: data only (BOARD_NAME). `main/` shared by every
  ESP32 board: `main.cpp` (JS task 48 KB on core 1 → agent::runDevice), `board_esp32.cpp` (JS
  heap in PSRAM if CONFIG_SPIRAM else default; package slots = half of the "packages" partition
  each, header written last, esp_partition_mmap; UART0 link: driver + uart_vfs, one write per
  call, frames never cut), `platform_esp32.cpp` (esp_timer, esp_system_abort,
  xTaskCreatePinnedToCore). Headers are included by their bare name: the build puts every source folder
in the include path (no two headers share a name; keep it so).

## Olimex PICO2-XXL (RP2350)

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

## M5Stack Tab5 (first ESP32-P4)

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
  JS 60 % (doc/architecture.md "Display built into the board"); demos on
  the Tab5 and on the WT32-SC01. SPI displays (user, 2026-11-18): sys/draw
  show() sends the area (0x2A / 0x2B / 0x2C) and the pixels as ONE transaction (was 5
  synchronous calls from display.js): WT32-SC01 70 -> 84 images/s, JS 73 -> 71 %.
  The ~8.5 ms of JS left per image on the WT32-SC01 were measured: the
  synchronous call of Display.show() ~7 ms whatever the area, a jsbind call 0.1-0.7 ms
  there; not pursued (user: "la P4 est de toute façon plus rapide").
  TOUCH DONE 2026-11-18 (see "stdlib/touch" below): its GT911 (0x14, INT G23, reset pin
  5 of the expander 0x43) needs its start sequence, played at boot by board_screen.cpp.
  Not done: the ESP32-C6 radio (SDIO), the other expander pins, twin.

## Waveshare ESP32-P4-Module-DEV-KIT 7" (second ESP32-P4)

- Seventh board, second ESP32-P4 (user, 2026-11-19, DONE the same day; `doc/architecture.md`
  5.5): Waveshare ESP32-P4-Module-DEV-KIT with its 7-DSI-TOUCH-A display (7", 720 x 1280),
  folder `ports/esp32/boards/waveshare-p4-module-7a/` (the firmware depends on the
  display). ESP32-P4 revision v1.0, 16 MB flash, 32 MB PSRAM, MAC 30:ed:a0:e1:90:2c, COM32
  (`serial:COM32`, the USB-C marked "USB" = USB Serial/JTAG; "USB TO UART" = CH343P on
  UART0 GPIO37 / 38, unused). Factory firmware saved (outside git)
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
  91 ms, area 300 x 60 2.6 ms, demo at rest 5-8 % of the JS thread. Demos
  (probe, the Tab5's demo, bench, gray). The user saw ONCE a faint ghost of a test image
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

## Linux boards (STM32MP157-DK2, Raspberry Pi 4 B)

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
    without password, host key kept outside git (ssh with `-F none -o BatchMode=yes
    -o UserKnownHostsFile=<that file>`); binary in
    `/home/root/qjsx`, storage `/home/root/qjsx-storage`, started by hand with `nohup`
    (`killall qjsx` first, NEVER `pkill -f`: it kills its own ssh command); Weston stopped
    by hand (`systemctl stop weston-graphical-session`); target `tcp:192.168.1.17:5555`;
    debugger 72/72, proxy 33/33, cdp 53/53; a UI demo (800 x 480, rotation 90).
    Claude may not type a password: SSH by key (or no password) only.
  - Next: Raspberry Pi 4 B (Raspberry Pi OS 64-bit with desktop, user `eco`, key pair
    kept outside git, HDMI monitor + mouse with `--screen-size 800x480`): mouse and
    cursor to try there; production set-up (systemd service, TCP token, files) to discuss
    (TODO.md "Cartes sous Linux").

## The client's ESP32-C6 board (first single-core chip)

- Eighth board, first ESP32-C6 and first chip with ONE core (user, 2026-11-20, DONE the
  same day; `doc/architecture.md` 5.5 "ESP32-C6"): a custom board of the user, its folder
  in `ports/esp32/boards/` kept out of git by `.git/info/exclude` (its name is there;
  never name it in a published file). ESP32-C6FH4 revision v0.2, 4 MB of flash in the
  package, no PSRAM, MAC cc:8d:a2:f7:56:e0, COM8 (`serial:COM8`, the chip's USB
  Serial/JTAG, no bridge); 160 MHz. Only code change: `JS_TASK_CORE` (board_esp32.h)
  is 0 when `CONFIG_FREERTOS_UNICORE` (core 1 asserted in xTaskCreatePinnedToCore).
  Firmware 1.13 MB (4MB.csv); `qjsx flash` (chip id 13) 7 s; debugger 72/72, proxy
  33/33, cdp 53/53. Measured: JS region 344 KB, firmware 34.7 KB free; JS stack 32 KB =
  82 nested calls; `await null` 3.3 us. Flash in QIO (user,
  2026-11-20, in its sdkconfig.board; the build's sdkconfig had to be deleted for it to
  apply): json -29 %, properties -8 %, the rest unchanged.
  Flashing it: MAC check, then ask (no standing permission yet). TWIN (user, same day):
  `boards/<its name>.json`, also in `.git/info/exclude`; suites 72 / 33 / 53 against
  it; a probe gives the same answers on twin and board. I2C buses and RMT channels of
  the twin made board settings (user: "ça dépend du C6, corrige"): `"i2c": { "buses"
  }` (1-4, default 2) and `"rmt": { "channels" }` (1-8, default 8) of the board JSON
  (twin_i2c.cpp / twin_rmt.cpp `i2cRead` / `rmtRead`, `twin::readInteger`, page
  boardview.ts); every board JSON gives its chip's (ESP32 2 / 8, S3 and P4 2 / 4, C6
  1 / 2). Schematic given by the user (module ESP32-C6-MINI-1U-H4): every pin is listed
  in the board folder's NOTES.md; the twin has BOOT (GPIO9), RESET and a WS2812 on
  GPIO8 (colors, BOOT changes the brightness); the rest (I2C on 1 / 7,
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

## The client board "aqua" (ESP32-S3 without PSRAM)

- A client's board, called "aqua" (user, 2026-12-10: never write the client's name), used
  to measure a board without PSRAM. Folder `ports/esp32/boards/aqua/` and
  `boards/aqua.json` kept out of git by `.git/info/exclude`; hardware and pins (WS2812B on
  GPIO48, a W5500 for later) in its `NOTES.md`. ESP32-S3 (QFN56) revision v0.2, 8 MB of
  GigaDevice flash in the chip, NO PSRAM, MAC 10:20:ba:68:e6:ec, COM40
  (`serial:COM40@921600`, CH343 on UART0). Its own firmware saved before the first flash
  (8 MB, outside git). Flash: ask.
- FLASHED 2026-12-10 (settings of the other client ESP32-S3 board: 8MB.csv, QIO, JS stack
  32 KB). Firmware 1.13 MB; static DIRAM 83.0 KB of 341.8 KB (.text 52.7 KB, .data 16.8 KB,
  .bss 13.5 KB), IRAM 16 KB full. At boot 298.7 KB free, largest block 256 KB; JS region
  240 KB, then the firmware has 56.8 KB free, largest block 31 KB (a package in RAM over
  that is refused: `deploy --ram` of 72 KB failed). JS heap measured
  (`tools/bench/mem-empty`, `mem-ui`): an empty program 64.9 KB, a program importing
  every name of `stdlib/ui` (10 modules) 174.5 KB.
- 2026-12-10, evening: flashed with engine changes AJ and AK (user's request); the same
  program with `stdlib/ui` glued into one module, once started: `jsHeap` 146.4 KB
  (153.6 KB after AI, before AK and the glue). Installed in flash: the measure program
  (the test program of the debugger is no longer there).

## ITEAD Open Nextion 3.5"

- Ninth board (user, 2026-12-05, DONE the same day; `doc/architecture.md` 5.5): ITEAD Open
  Nextion 3.5" (ONX3248G035), folder `ports/esp32/boards/open-nextion-35/` (copy of the
  YD's settings + `QJSX_BOARD_DRAW`). ESP32-S3 revision v0.2, 8 MB octal PSRAM, 16 MB
  Puya flash (QIO works), MAC 10:51:db:73:20:d8, COM38 (`serial:COM38@921600`, CH340K).
  Factory firmware NOT saved (user: "on s'en fout"); flashed with `qjsx flash` (user's
  "go" on the plan). Flash it freely, MAC checked first (user, 2026-12-10: "ne me
  demande plus pour flasher"); seen as COM43 since 2026-12-10. Debugger 72/72, proxy 33/33, cdp 53/53.
  Display: `type: "st7796"`, SCLK 5, MOSI 1, CS 2, DC 3, backlight 6, no reset (on the
  PCF8574, pulled up): orientation and colors as the WT32-SC01 (seen by the user). Touch:
  CST826 at 0x15 read by the `ft6336` type (same registers), polled. ITEAD's schematic and
  example sources downloaded (kept outside git; pins only).
  Not done: twin, SD, audio, RTC, battery, camera. Running idf.ps1 from the Bash tool:
  Git Bash's runtime puts MSYSTEM back in every Windows process and the IDF profile then
  refuses; `powershell.exe -Command 'Remove-Item Env:MSYSTEM, Env:MSYS; & tools\idf.ps1
  ...'` works.

## Wireless-Tag WT32-SC01 (first original ESP32)

- Fifth board, first ORIGINAL ESP32 (user, 2026-11-17): Wireless-Tag WT32-SC01 v3.2,
  ESP32-WROVER-B (ESP32-D0WD chip REVISION v1.0: PSRAM cache bug worked around by
  ESP-IDF), 4 MB flash XMC 3.3 V (DIO), 4 MB of PSRAM seen, 3.5" display on SPI and
  capacitive touch on I2C (controllers from memory, to check: ST7796, FT6336), CP210x on
  COM29 (`serial:COM29@921600`), MAC a8:03:2a:74:ab:3c; flash freely (user, MAC check
  first). Folder `ports/esp32/boards/wt32-sc01/` (target esp32, partitions/4MB.csv).
  FLASHED 2026-11-17 with no code change: RAM 166.7 KB free, PSRAM 4.0 MB, /data 448 KB;
  debugger 72/72, proxy 33/33, cdp 53/53. The board for device/dac (GPIO25 / 26: check
  they reach a connector), device/spi (display) and device/i2c (touch). No twin JSON yet.

## PJRC Teensy 4.0 (i.MX RT1062)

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
  - MILESTONE 2 (speed) MEASURED 2026-11-16, against the client's ESP32-S3 (240 MHz, QIO,
    JS heap in an internal RAM region) measured the same day: 2.3 to 6.7 times faster
    (compute 1263 -> 404 ms, json 3173 -> 1306, objects 2056 -> 307, properties 600 ->
    141, closures 553 -> 123, strings 444 -> 135), i.e. 1 to 2.7 times faster per clock
    (32 KB instruction cache, hot code in ITCM); `await null` 41 us (ESP32-S3 QIO: 195),
    an awaited setTimeout(0) 102 us (ESP32-S3: ~1000, its 1 ms tick).
  - MILESTONE 3 DONE 2026-11-16 (tried on the board, demo:
    Morse "QJSX" + heartbeat on the LED): `device/board` (id = the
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
    (demo: a PWM heartbeat on the LED, 6 % of the JS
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
