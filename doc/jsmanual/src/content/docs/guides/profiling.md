---
title: Profiling
description: Which functions take the time of the JS thread, on the board.
---

`qjsx profile` tells which functions of a program take the time of its JS thread, on the
device itself. It samples the thread while the program runs: at each sample the device
notes the functions on the stack, and the tool turns the counts into a share of the time
for each function, named from the debug files of the project.

Measure before optimizing: the slow part is rarely where one expects it, and the board is
about a hundred times slower than the PC.

## Run it

In the folder of the project, while its program runs on the device:

```bash
qjsx profile
```

| Option | Default | |
|---|---|---|
| `--duration <s>` | 5 | how long it samples, seconds |
| `--interval <ms>` | 1 | time between two samples, whole milliseconds |
| `--top <n>` | 20 | how many functions it prints |
| `--target`, `--token` | the project's | the device, as for `qjsx deploy` |

Let the program do what you want to measure during the whole duration (an animation,
a finger on the screen...): what it does not do then is not in the report.

## Read the report

```text
qjsx: profiling for 8 s...
JS thread 99.4 % busy over 8.0 s (7983 samples every 1 ms, idle 0.6 %)
(228 samples whose stack did not fit in the table of the device: not counted below)
   self    total  function
 28.0 %   86.4 %  _layoutChildren  stdlib/ui:1736
 22.6 %   22.6 %  _style  stdlib/ui:2229
  7.3 %   25.1 %  measureContent  stdlib/ui:1701
  ...
```

- **busy / idle**: the share of the samples where the JS thread was working, and where
  it waited for an event or a timer. A program that is idle most of the time has nothing
  to gain from being faster, except a quicker answer.
- **self**: the samples where the function itself was running. A high self time is
  work done in its own body (loops, allocations, property lookups).
- **total**: the samples where the function was on the stack, itself or a function it
  called. A high total with a low self points at what it calls.
- **function**: its name and the module and line where it starts. A method or a function
  stored in a variable is named from the source; a callback without a name shows as
  `(anonymous)` with its line.

The device keeps 8 frames of each sample and 128 different stacks: the total of a
function deeper than 8 calls is undercounted, and a sample whose stack is new once the
table is full is left out (the report says how many). A shorter `--duration` or a larger
`--interval` keeps fewer stacks.

The names come from the package of the project that has the build id the device runs. A
package built elsewhere, or a project rebuilt since the deploy, gives numbers instead of
names (`function #12`): deploy again, then profile.

## Where it works

- **The twin and the desktop agent** (`qjsx agent`) always have the profiler. The twin
  runs at the speed of the PC: it shows which functions weigh against each other, not
  how long they take on the board.
- **A board** needs a firmware built with the `QJSX_PROFILER` option, off by default;
  without it the device answers an error. For an ESP32 board, from the qjsx repository:

  ```powershell
  tools\idf.ps1 board=<board> -DQJSX_PROFILER=ON reconfigure build
  qjsx flash --port COM3 --firmware ports/esp32/build-<board>
  ```

  The option stays in the build folder: build with `-DQJSX_PROFILER=OFF` to take it out
  again. While a profile runs, the device holds its table of stacks (about 5 KB); it is
  freed at the end.

## See also

- [Good practices](../good-practices/): the load of the JS thread, read by the program
  itself with `load()` of `device/board`.
