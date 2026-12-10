# tools/bench

Measure programs used to check a change on the boards (speed and JS heap), kept so
that a measure can be run again the same way. Each folder is a qjsx project without a
target: give it with `--target`, e.g.

```bash
cd tools/bench/uibench
../../../bin/Release/qjsx build
../../../bin/Release/qjsx deploy --target serial:COM43@921600 --monitor
```

| Program | What it measures |
|---|---|
| `uibench` | `stdlib/ui` on a board with a screen (written for the Open Nextion 3.5): a page of 77 components, one change per image as fast as the board goes; every 2 s it prints images a second, ms an image, the time `show()` takes, layouts an image, the JS load and the JS heap. The case it plays is in `src/case.js`: `"text"`, `"press"` or `"scroll"`. |
| `closure-bench` | Closures: one made again and again (`hot`), a captured `let` loop variable (`loopLet`), 300 different closures (`cold`, functions in `src/many.js`), callbacks of `map` / `filter` (`callbacks`); three rounds, the time of each. |
| `mem-ui` | The JS heap of a program that imports every name of `stdlib/ui`, after a GC. |
| `mem-empty` | The JS heap of an empty program, after a GC (the reference for `mem-ui`). |
| `twinshot.js` | Not a board program: drives the twin's page like a browser (screenshots of the screen part as BMP, fingers played on the touch part); see its header. |

`mem-ui` and `mem-empty` call `__gc()` and `__memoryMap()`, which exist only in a
firmware built with the measure option `QJSX_MEMORY_MAP`
(`tools/idf.ps1 board=<name> -D QJSX_MEMORY_MAP=ON build`; the option stays in the
CMake cache: build again with `-D QJSX_MEMORY_MAP=OFF` afterwards).

The placement of the code moves the times of a board by ±10-30 % from one firmware to
another: compare two firmwares only with a control measured in both.
