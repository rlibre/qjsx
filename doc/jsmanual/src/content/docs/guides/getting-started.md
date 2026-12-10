---
title: Getting started
description: Create a qjsx project, run it on the PC, on the digital twin of a board, then on the board.
---

qjsx is one executable, `qjsx`, that does everything on the PC: it runs scripts, compiles
projects into packages, sends them to a device, plays the digital twin of a board and
serves the debugger to VS Code. A device runs the qjsx firmware of its board.

## A first script

```js
// hello.js
console.log(`hello from ${process.platform}`);
setTimeout(() => console.log("one second later"), 1000);
```

```bash
qjsx run hello.js
```

`qjsx run` runs a script on the PC. It reaches nothing but what you grant, as Deno does:
no file, network, environment variable or serial port without `-R`, `-W`, `-N`, `-E`,
`--allow-serial`, or `-A` for everything (see [Programs of the PC](../pc-programs/)).

## A project

A project is a folder with a `qjsx.json` file and its sources:

```
blink/
├── qjsx.json
└── src/
    └── main.js
```

```json
{
    "name": "blink",
    "target": "twin",
    "twin": { "board": "yd-esp32-s3" }
}
```

```js
// src/main.js
import { Gpio } from "device/gpio";

const led = new Gpio(5, { mode: "output" });
setInterval(() => led.toggle(), 500);
```

Every key of `qjsx.json` is optional: `main` is `src/main.js`, the sources are
`src/**/*.js` (see [The project file](../project/)).

## Build

```bash
qjsx build
```

`qjsx build` compiles every module of the program, and the library modules it imports,
into a package: `build/packages/blink-<build id>.qjspkg`. A device has no compiler: it
runs the bytecode of the package.

The build also writes the typings of qjsx in the project (`.qjsx/types/index.d.ts`), and
a `jsconfig.json` when the project has none: VS Code then completes and checks
`import { Gpio } from "device/gpio"`, the options of each class and the globals
(`process`, `console`...). Leave `.qjsx/` out of git: each build writes it again.

A project that has its own `jsconfig.json` or `tsconfig.json` must name the folder, the
build says so when it does not:

```json
{
    "compilerOptions": {
        "types": ["./.qjsx/types"]
    }
}
```

## Run it on the twin

The digital twin plays the board on the PC. In the folder of the project:

```bash
qjsx agent
```

It reads the `"twin"` section of `qjsx.json` and opens the page of the twin on
http://127.0.0.1:8090: pins, LEDs, buttons, buses, UARTs and an analyzer. In another
terminal:

```bash
qjsx deploy --monitor
```

`"target": "twin"` sends the package to the twin of the project; `--monitor` shows the
output of the program. See [The digital twin](../twin/).

## Run it on the board

Flash the qjsx firmware of the board once. For an ESP32 board, `qjsx` does it itself,
through the serial port of the board: there is nothing else to install (no Python, no
esptool, no ESP-IDF).

```bash
qjsx targets                                    # the serial ports of the PC
qjsx flash --port COM11 --board yd-esp32-s3-n16r8
```

- `--board <name>` is a firmware delivered with qjsx (the folder `firmware/<name>/` next
  to the executable); `--firmware <folder>` takes another one: a folder with its
  `firmware.json`, or the build folder of a firmware you built with ESP-IDF.
- The board is put in its loader, the firmware written and checked, the board restarted:
  about 20 to 30 seconds. `--baud <rate>` lowers the speed of the transfer (921600 by
  default) for a cable that does not take it.
- A firmware made for another chip is refused before anything is erased.
- If the board does not answer, hold its BOOT button while it resets, then run the
  command again.
- `qjsx chip --port COM11` tells which chip the board has and its MAC address, whatever
  it runs, then restarts it: a way to check that the port is the board you mean before
  flashing it. The MAC is known for the ESP32, ESP32-S3, ESP32-C6 and ESP32-P4.

Then give the serial port of the board as the target:

```bash
qjsx deploy --target serial:COM11 --monitor
```

`qjsx deploy` installs the package in the flash of the board and starts it; the program
starts again at each power on. `--ram` loads it in RAM only, for a quick try (lost at the
next restart of the board); `--reset` restarts the board after installing, so that the
program starts as after a power on; `--data` also writes the files of the project's
`"data"` folder (see [Programs on a device](../devices/#files)).

A Teensy 4.0 or an RP2350 board is reached through its own USB port, which the PC sees as
a serial port too: `serial:COM28`.

## Debug it

```bash
qjsx debug
```

then attach VS Code to port 9339: see [Debugging in VS Code](../debugging/).
