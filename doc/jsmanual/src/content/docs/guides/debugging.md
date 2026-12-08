---
title: Debugging in VS Code
description: Breakpoints, stepping and variables on the board, from VS Code.
---

`qjsx debug` is a debugger server for VS Code: it speaks the protocol of VS Code's own
JavaScript debugger (CDP) on one side, and the protocol of the qjsx agent on the other
side, over the link of the device (serial port, network, or the twin).

## Start the server

In the folder of the project:

```bash
qjsx debug
```

It loads the latest package of the project in the RAM of the device and starts it
(`--no-upload`: debug what the device runs). With `--restart`, the program starts again
each time VS Code attaches, so that its startup code can be debugged; VS Code's Restart
button then restarts the program.

## Attach VS Code

`.vscode/launch.json` of the project:

```json
{
    "version": "0.2.0",
    "configurations": [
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
    ]
}
```

## What works

- breakpoints on the lines of your sources, the `debugger;` statement;
- step over, into, out, also through `await` and generators;
- pause on all exceptions or on uncaught ones only;
- the call stack, the variables of each scope, `this`, object previews;
- the debug console: expressions are compiled on the PC and run on the device;
- setting a variable;
- the output of the program in the debug console.

Conditional breakpoints, logpoints and hit counts are not there yet.

The debug information stays on the PC, next to the package: the device runs the same
bytecode with or without a debugger.

## Good to know

- **Same version for the tool and the firmware.** The debugger's messages change between
  versions of qjsx: flash the firmware that comes with your `qjsx` (`qjsx flash`). `qjsx
  device info` shows the firmware's version, and `qjsx deploy` warns when it differs.
- **Long strings and large BigInts** are shown by their start, an ellipsis and their
  length: `"abc…" (5000 characters)`, `12345…n (300 digits)`. Only the start travels
  from the device; the value itself stays whole there, so the debug console works on the
  whole value (`s.length` gives 5000, `s.slice(4990)` the end).
- **No completion after a call.** VS Code evaluates what you type to offer completions;
  an expression that would run code on the device (`relay.toggle().`) is refused, so
  nothing is offered after it. Hovering over a call shows nothing either.
- **The debug console keeps the last 256 objects** it showed. An older one can no
  longer be expanded: evaluate it again. Everything the debugger kept on the device is
  freed when VS Code disconnects.
- **`process.exit()` typed in the console during a pause** ends the program when it
  resumes, as if the program had called it there.
- **A breakpoint on a `return x;` line stops twice**: at the start of the statement,
  then at the return itself, with the returned value. A step out from the first stop
  lands on the second. (A known limit, to be fixed.)
- **Steps and implicit calls.** A step over or out of a `valueOf()` or `toString()`
  called by a conversion (`obj + 1`, `` `${obj}` ``), of a `Symbol.hasInstance` method
  (`instanceof`), or of code called from inside a `with` block, may stop later than
  expected in the calling function. Getters, setters, `...args` calls and iterators are
  followed.
