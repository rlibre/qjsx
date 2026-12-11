# Changes to the QuickJS engine

This document describes the changes made by hand in `engine/qjsx/`: first for the
debugger (A to F, L, M), then for the packages, the devices and the libraries (G to K),
then for the speed and the memory of the devices and for the tool (N to Y). It
completes [architecture.md](architecture.md) (sections 2.6, 2.7, 3 and 4).

- Every change is commented `qjsx:` in the code.
- The exact diff against the unmodified split is
  [engine-changes.patch](engine-changes.patch). It is regenerated with
  `bash tools/quickjs-split/engine-diff.sh`.
- `engine/qjs-bellard/` (the original QuickJS) is not touched.
- `tools/quickjs-split/regen.sh` refuses to overwrite `engine/qjsx/` without `--force`, because
  that would erase these changes. To move to a new version of QuickJS: regenerate
  in another folder, then reapply `engine-changes.patch`.
- The bytecode format changes: `BC_VERSION` goes from 5 to `0x45` (A, D), then to `0x46` (S).
  A bytecode of another version is refused when it is read.

Changes A to Y below are in the order in which they were made. The "Limits" section
lists what is not done or behaves differently from what was planned.

## A. Module name kept without the debug info

**Problem.** With `JS_STRIP_DEBUG`, QuickJS also throws away `debug.filename`. But `import.meta`,
`import()` and the backtraces find the current module by this name. The packages were therefore
compiled with `JS_STRIP_SOURCE` only, which kept the variable names and the pc2line
in the bytecode sent to the ESP.

**Change.**
- `JSFunctionBytecode.filename` moves out of the `debug` structure. It is always filled and always
  serialized.
- Files: `quickjs-internal.h`, `bytecode/reader.c`, `bytecode/writer.c`, `core/gc.c`,
  `core/errors.c`, `core/iteration.c`, `core/modules.c`, `compiler/finalize.c`,
  `compiler/funcdef.c`.
- `qjsx build` now compiles with `strip: "all"`: the bytecode of the package no longer contains
  any source, positions or variable names.

**Test.** `run-tests.sh`: "package runs like the sources", with a module that uses
`import.meta` and `import()`.

## B. Tail calls disabled

**Change.**
- `resolve_labels` no longer merges `call; return` into `OP_tail_call` nor
  `call_method; return` into `OP_tail_call_method`.
- File: `compiler/resolve-labels.c`.
- The `tail_call*` opcodes stay in the interpreter, but the compiler no longer produces them.

**Correction of a statement made during the design.** I had said that the tail call
of QuickJS removed the caller's frame, which would have truncated the call stacks. That is
wrong. QuickJS calls `JS_CallInternal` normally, then jumps to `done`: the caller's
frame stays on the stack during the call. The gain of the merge was limited to one dispatch.

Disabling them is still useful: the separate `OP_return` is where the debugger stops to
show the value of `return f()` (see E). It also follows the "always" decision
(same bytecode in debug and in production).

## C. `debugger;` → `OP_debugger`

**Change.**
- New opcode `OP_debugger` (1 byte), placed just before `nop` in `quickjs-opcode.h`. There are
  now 245 opcodes, for a limit of 256.
- The parser emits it for `debugger;` (`compiler/parser-stmt.c`). Before, the keyword was ignored.
- The interpreter calls the hook with the reason `JS_DEBUG_REASON_STATEMENT`. Without a hook, the
  opcode does nothing.

**Test.** `tests/debug.test.js`: section "debugger statements".

## D. Function number and lookup of a function

**Change.**
- `JSFunctionBytecode.function_number` (16 bits, serialized): number of the function in its
  script, in creation order. Child functions are created before their parent: the
  top-level function therefore gets the last number.
- The counter lives in the root `JSFunctionDef` (`function_counter`, in
  `compiler/compiler.h`). The number is given in `js_create_function`
  (`compiler/finalize.c`).
- `JS_DebugSetStops(ctx, module, number, ...)` finds the function by walking
  `ctx->loaded_modules`. For the module found, it goes down the tree of functions, which are
  stored in the constant pool (`core/debug.c`).
- `JS_DebugGetFunctionLocation(ctx, fn, &module, &number)` gives the reverse. The stub will
  need it for `[[FunctionLocation]]` in CDP.

**Deviation from the design.** There is neither a build id in the bytecode, nor a table of
functions built by the reader.
- The module name is now always present (A).
- The stub therefore identifies a script by the build id of the package (in the manifest), plus
  the name of the module.
- It identifies a function by the name of its module and its number.
- The lookup is done on demand, when the proxy sets stops. It is linear in the number
  of functions of the module, which is rare and cheap.
- Nothing has to be invalidated when a function is freed: the stops live in the function
  itself.

**Test.** `tests/debug.test.js`: `functionLocation`, then `setStops` on an unknown
function and on an unknown module.

## E. Positions and scopes for the debug sidecar

### Positions

QuickJS emits `OP_line_num <source offset>` at the places that can throw an exception, in
phase 1 (the parser). `resolve_labels` removes them and builds the pc2line table from them.

**Change.**
- The two high bits of the operand give a kind (`LINE_NUM_KIND_SHIFT`,
  `line_num_pos()` and `line_num_kind()` in `compiler/compiler.h`):
  - 0: expression (the original positions);
  - 1: statement start;
  - 2: return.
- `emit_debug_pos()` (`compiler/emitter.c`) emits a marker of kind 1 or 2.
- The markers are **always** emitted, with or without collection. The bytecode therefore does
  not depend on the option.

**Where the markers are emitted** (`compiler/parser-stmt.c`, `parser-func.c`, `parser-class.c`,
`parser-expr.c`):

- **Statement start (1)**:
  - at the start of `js_parse_statement_or_decl`, after the labels;
  - at the entry of a `catch` clause;
  - at the test of `while`, `do…while` and `for` (one stop per iteration);
  - at the increment expression of the `for`. This code is moved after the body of the loop, and
    its marker follows it.
  - An arrow function with an expression body also gets a marker at the start of the expression.
- **Return (2)**: just before the return opcode (`OP_return`, `OP_return_undef`,
  `OP_return_async`), so after the `finally` clauses.
  - For an explicit `return`, the position is that of the `return` keyword.
  - For the implicit return, it is the closing brace.
  - For an arrow function with an expression body, it is the last character of the body.
  - `emit_return` now receives this position. `NULL` means "no stop", for the
    generated returns: `return()` of generators and default constructors.

**Recording** (`compiler/resolve-labels.c`, `compiler/debug-info.c`):
- In phase 3, a marker of kind 1 or 2 is recorded at the pc of the next instruction
  emitted, that is at the current size of the output.
- The expression positions are recorded at the same place as the pc2line
  (`add_pc2line_info`), including when the debug info is stripped.
- Two stops at the same pc: the last one wins. For example `{` followed by its first statement.
- The kind masks are removed before the original pc2line.

**So that the optimizations do not break the stops:**
- The peephole optimizations (`code_match`) cross the markers, like the original
  positions. Example: `put_loc x; get_loc x` → `set_loc x`, straddling two statements.
- When a pass (`resolve_variables` or `resolve_labels`) skips several instructions at
  once because an optimization merged them, `js_debug_skipped_marker` looks for a marker
  in the skipped part:
  - in phase 2, it is emitted again;
  - in phase 3, it is recorded at the pc of the next emitted instruction.
  - The stop therefore falls just after the merged instruction. The absorbed part of the next
    statement has no effect (reading a local variable, for example).
- A skip that ends on a label is a dead code removal: its markers are
  dropped.
- `find_jump_target` stops on a marker. Otherwise, a jump to the implicit return would be
  replaced by a `return` without a stop.
- `skip_dead_code` forgets the markers of dead code: dead code has no stop.

**History.** A first version forbade `code_match` to cross a marker.
`global_read` of the microbench was then 60% slower, because of the `put_loc` /
`get_loc` merges lost between statements. Hence the mechanism above.

**Consequences to know:**
- If a merge absorbs the start of a `return x;`, its "statement" stop joins the
  "return" stop at the same pc, and only the latter remains. Stepping still stops on the line
  of the `return`.
- The markers update the "current position" of `resolve_labels`. The backtraces of
  scripts run from the sources (`qjsx run file.js`) can therefore give a column
  different from the original, in general more accurate.

### Scopes

**Deviation from the design.** The design planned scope entry and exit markers
kept until phase 3, to get pc ranges. These markers would have had to
go through `resolve_variables`, which removes `enter_scope`/`leave_scope`, then survive
dead code elimination. That is fragile.

Instead, each scope keeps its **source range** `[start, end)`:
- `JSVarScope.source_start` and `source_end`, filled by `push_scope` and `pop_scope`;
- scope 0 covers the whole function.

The proxy knows the source position of the stop thanks to the table of positions. From it, it
deduces the scopes that contain it, then the visible variables. This is also what V8 does
(source ranges in ScopeInfo).

### Collection

API in `quickjs-debug.h`: `JS_SetDebugInfoCollector(rt, fn, opaque)`.
- `js_create_function` calls the collector function for each compiled function, children
  first.
- The call takes place before the variable names are stripped (`js_debug_info_collect`, in
  `compiler/debug-info.c`).
- The collector function receives:
  - the number, the name and the source range of the function, and the size of the bytecode;
  - the positions sorted by pc;
  - the arguments;
  - the local variables, with their scope and their flags (`LEXICAL`, `CONST`, `CAPTURED`);
  - the closure variables (`GLOBAL` flag for global references);
  - the scopes (parent and source range).

On the host side:
- `compile(source, name, { debug: true })` returns `{ bytecode, debug }`
  (`host/modules/compiler_module.cpp`, format described at the top of the file). Without `debug`,
  `debug` is `null`.
- `qjsx build` writes `functions` in `debug/<path>.json` (`SIDECAR_FORMAT` 2). The index in
  `functions` is the function number.

**Test.** `tests/debug.test.js` checks the positions of `add()`: three statement starts
and one return. It also checks the exact sequence of stops when stepping in a `for` loop:
statement, test, body, increment, …, `return`. All the pcs seen by the hook are found
in the sidecar.

## F. Interpreter: stops, hook, frames

Public API in `engine/qjsx/quickjs-debug.h`, implemented in `core/debug.c`. The state
is in `JSRuntime.debug` (`JSDebugState`, in `quickjs-internal.h`).

### Two dispatch tables (`core/interpreter.c`)

- A local variable `dispatch` points to the normal table or to `debug_dispatch_table`.
  All the entries of the latter lead to `debug_check`, which checks the stops then jumps
  through the normal table.
- A frame takes the debug table only if the three conditions are met
  (`js_debug_frame_has_stops`):
  - a hook is installed;
  - the hook is not running;
  - the function has breakpoints, or statement starts while stepping
    is active.
- The rest of the code pays nothing.
- The choice of table is made again (`REFRESH_DEBUG_DISPATCH`):
  - at `restart`: entry, generator resume, jump to a `catch`;
  - after `OP_call`, `OP_call_method` and `OP_call_constructor`;
  - after a call to the hook;
  - when `js_poll_interrupts` really calls the interrupt handler, about every
    10,000 iterations. This is how a pause request coming from the transport
    reaches a running loop.
- Without "computed goto", a test before each instruction replaces the second table.
- Per function, two bitmaps (one bit per byte of bytecode): `debug_breakpoints` and
  `debug_statements`. They are not serialized and are freed with the function. The bytecode
  can stay in ROM: the bitmaps are in the structure in RAM.

### Hook

- `JS_SetDebugHook(rt, hook, opaque)`.
- The hook receives a `JSDebugEvent`:
  - `reason`: `BREAKPOINT`, `STEP`, `STATEMENT` or `EXCEPTION`;
  - `exception`: the thrown value;
  - `at_return` and `return_value`: filled when the stop instruction is a return.
- During the hook:
  - no nested call;
  - the hook can call JS (evaluation).
- The hook returns -1 to throw the exception it has set. This is not tested yet.
- `JS_DebugSetStepping(rt, on)`: when stepping, the hook is called at each statement start
  of the functions that have some. The stub filters "over" and "out" by comparing the frames. A
  pause request is stepping turned on.
- `JS_DebugSetStops(ctx, module, number, BREAKPOINTS | STATEMENTS, offsets, count)` replaces
  the stops of a function.

### Frames and slots

- `JS_DebugGetFrame(ctx, level, &frame)`: level 0 = stopped frame. The structure gives:
  - `id`: activation number of the frame, unique and never reused (section L; it was the
    address of the `JSStackFrame` before);
  - `is_async`: frame of an async function (section L);
  - the module and the number of the function;
  - the `pc`;
  - the numbers of arguments, local variables and closure variables.
- `JS_DebugGetFrameFunction`: the function of the frame.
- `JS_DebugGetSlot` and `JS_DebugSetSlot`: argument, local variable or closure, by index. A
  variable in the temporal dead zone returns a value of tag `JS_TAG_UNINITIALIZED`.
- Meaning of the `pc`:
  - at level 0, it is the exact stop instruction;
  - for an exception, it is somewhere in the instruction that throws;
  - for levels > 0, it is just after the call instruction.
  - The proxy must therefore take the last position ≤ `pc - 1`, except at level 0 for a stop.

### Exceptions

`JS_DebugSetExceptionReporting(rt, on)` enables the reporting. The hook is called only once
per thrown value, in the frame that throws it:

- in the `exception:` label, after the backtrace is built;
- during the hook, the pending exception is set aside, then put back afterwards;
- the reported value is remembered (`reported_exception`, reference counted). The same object
  does not go through the hook again while it goes up the calling frames.
- The value is forgotten when:
  - a `catch` clause catches it;
  - C code takes it (`JS_GetException`).
- It is **not** forgotten when the handler is a "rethrow": `gosub finally; throw`, or
  simply `throw` when the `finally` is empty and the optimizer removed the `gosub`.
- A value rethrown in an async function by a rejected `await`, or in a generator by
  `throw()`, is not reported again.

**Tests** (`tests/debug.test.js`, 41 checks):
- breakpoint: frames, arguments, local variables, temporal dead zone, modification
  of a variable;
- stop on the return with the returned value;
- removal of the stops;
- sequence of stops when stepping;
- `debugger;`;
- exception caught, crossing an empty or non-empty `finally`, crossing an `await`;
- no call without a hook.

The native test module is `tests/native/debug_module.cpp` (`qjsx-tests` only).

### Helpers for the stub (added with the debugger stub)

All these helpers are in `quickjs-debug.h` and `core/debug.c`:

- `JS_DebugGetObjectInfo(ctx, obj, &info)`: kind of the object (array, function, Map, Proxy,
  error…), name of its class in the engine, size (Map/Set, typed array, ArrayBuffer). Nothing
  runs JS code: no getter, no Proxy trap.
- `JS_DebugGetInternal(ctx, obj, which)`: the internal slots. They hold the target and the
  handler of a Proxy, the primitive value of a `Number`/`String`… object or of a `Date`, and the
  target of a function bound by `bind`.
- `JS_DebugClearAllStops(ctx)`: removes all the stops when the debugger detaches.

## G. Compiling a module without loading its imports

**Problem.** With `JS_EVAL_FLAG_COMPILE_ONLY`, QuickJS still resolves the imports of a module,
and therefore loads them. `qjsx build` failed ("could not load module") as soon as a module was
compiled before the ones it imports. The demo passed only because the alphabetical order of
its files compiled the dependencies first. The bug was found with the fixture of the stub
test (`main.js` imports `shapes.js`).

**Change.**
- New public flag `JS_EVAL_FLAG_NO_RESOLVE` (`quickjs.h`). `compiler/eval.c` then skips
  `js_resolve_module`. The original comment did in fact plan for this case: "Could add a flag
  to avoid resolution if necessary".
- The host module `compiler` uses it for modules.
- The bytecode produced does not change. The imports are resolved when the module is loaded to
  be executed.

**Test.** `tests/fixtures/debuggee` builds, in `tests/debugger.test.js`.

## H. Engine without compiler (targets)

**Change.** In `core/runtime.c`, `JS_NewContext` no longer calls `JS_AddIntrinsicEval`
when `QJSX_NO_COMPILER` is defined. Without this function, the whole `compiler/` folder is
useless. Outside `compiler/`, the engine has only one dependency on the compiler,
`JS_AddIntrinsicEval`; this is checked by cross-referencing the symbols of the object files. On
an engine without compiler, `eval()`, `Function()` and `JS_Eval()` throw
"eval is not supported".

**Build.** The premake project `qjsx-engine-target` is the engine without `compiler/`, with
`QJSX_NO_COMPILER`. The executable `qjsx-target` is the tool linked with this engine, without its
`compiler` module (`QJSX_NO_COMPILER`). It runs the packages as a target will.

**Test** (`run-tests.sh`). The fixture `tests/fixtures/nocompiler` covers classes and private
fields, generators, async, Map/Set, RegExp, JSON, typed arrays, BigInt and exceptions. It
gives the same output with `qjsx` and with `qjsx-target`, except `eval`, which fails on the target.

**Done since for the targets.** The JS modules that were embedded as source (`path`) could not
load on a target. They now live in libraries and travel as bytecode in the package of the
program (section J; `architecture.md`, 4.5): a firmware embeds no JS.

## I. Building with newlib (ESP32, RP2350)

Two changes, each with the user's agreement (2026-11-11, ESP32 port). Nothing
changes on the PC: Linux, macOS and Windows do not define `__NEWLIB__`.

**`malloc_usable_size`.** In `core/runtime.c`, the default allocator of QuickJS
(`js_def_malloc_usable_size`) calls `malloc_usable_size`, which newlib does not declare. A
`#elif defined(__NEWLIB__)` branch returns 0, as the original comment suggests. The
devices provide their own allocator (`board::jsAllocator`, in PSRAM on the ESP32): this
default allocator is not used there.

**Time zone without `tm_gmtoff`.** In `builtins/date.c`,
`getTimezoneOffset` reads `tm.tm_gmtoff` outside Windows, a field missing from newlib, the C
library of the ESP32 and of the RP2350. The condition `#if defined(_WIN32)` becomes
`#if defined(_WIN32) || defined(__NEWLIB__)`: newlib takes the Windows path (`gmtime`,
`localtime`, `mktime`), standard C. Nothing changes on the PC (Windows already took this path,
Linux and macOS do not define `__NEWLIB__`).

## J. Imports of a module and refusal of `import()` (`.qjslib` libraries)

Two changes, with the user's agreement (2026-11-11), for `qjsx build` and
`qjsx mklib`: a program carries in its package the library modules it imports,
so the build must know all its imports (see `architecture.md`, 4.5).

**List of the imports of a compiled module.** QuickJS gave no public way to read the
modules that a module requests.
- Two public functions in `quickjs.h`, written in `core/modules.c`:
  `JS_GetModuleRequestCount(m)` and `JS_GetModuleRequestName(ctx, m, index)` (an atom to
  free, `JS_ATOM_NULL` out of bounds).
- The names are those of the source, not normalized, in the order of the source. A module
  imported by several statements comes back several times: the caller removes the duplicates.
- The host module `compiler` returns them in `imports`; `host/js/compile.js` normalizes them as
  the engine does at load time (`js_default_module_normalize_name`).

**Refusal of `import()`.** An `import()` loads a module whose name is known only at
run time: the build could not carry it.
- New public flag `JS_EVAL_FLAG_NO_DYNAMIC_IMPORT` (`quickjs.h`). `compiler/eval.c` copies
  it into a new field `no_dynamic_import` of `JSParseState` (`compiler/compiler.h`).
- In `compiler/parser-expr.c`, `import(` then becomes a syntax error
  ("'import()' is not allowed: use a static import"), reported at the position of the call.
  `import.meta` is not touched.
- The host module `compiler` passes the flag when its option `dynamicImport` is `false`
  (`qjsx build` and `qjsx mklib` always do; the tool's JS is not concerned).
- Without the flag, nothing changes: the bytecode produced is the same.

**Tests.** `tests/tools.test.js` (list of the imports, refusal and reported line);
`run-tests.sh` ("import() refused with its position", fixture
`tests/fixtures/dynamicimport`). The original QuickJS tests pass with the modified engine.

## K. Public bytecode number and compile warnings

Two changes, with the user's agreement (2026-11-11).

**Bytecode number.** An engine only reads the bytecode of its own version (`BC_VERSION`,
checked by `JS_ReadObject`). To refuse a package compiled for another engine before
installing or loading it, this number must be known from the outside.
- New public function `JS_GetBytecodeVersion()` (`quickjs.h`, written in
  `bytecode/reader.c`).
- `qjsx build` writes it in the manifest of the package (`bytecode`); the agent refuses an
  upload of another number, and the loader refuses to run such a package (`architecture.md`, 4.1).
- **Rule: any change to the engine that modifies the bytecode (opcodes, serialization)
  increases `BC_VERSION`.** Without that, a package from before the change would be accepted and
  read wrongly.

**Compile warnings.** On a device, without compiler, `eval()` and the
`Function` constructor throw "eval is not supported"; on the PC they work. The
compiler therefore reports these uses when it compiles a source.
- API in `quickjs-debug.h`: `JS_SetCompileWarningHandler(rt, handler, opaque)`; the handler
  receives the kind (`JS_COMPILE_WARNING_EVAL`, `JS_COMPILE_WARNING_FUNCTION`), the line and the
  column (starting at 1, as in a `SyntaxError`). Two more fields in
  `JSDebugState` (`quickjs-internal.h`).
- `compiler/debug-info.c`: `js_compile_warning()` calls the handler, and
  `js_last_op_is_scope_var()` tells whether the last instruction emitted reads a variable by its
  name.
- `compiler/parser-expr.c` reports: the direct call `eval(...)` (where it chooses `OP_eval`),
  the call `Function(...)`, and `new Function`, with or without arguments.
- The detection is syntactic. An indirect use (`(0, eval)(x)`, `globalThis.eval`, an
  alias) is not seen; a variable of the program that bears one of these names is reported too.
- Without a handler, nothing changes: the bytecode produced is the same.

**Tests.** `tests/tools.test.js` (kinds and positions); `run-tests.sh` (warning at the
build of `tests/fixtures/nocompiler`, package of another number refused by the agent and by the
loader). The original QuickJS tests pass with the modified engine. The microbench did not
give a usable measurement that day (too much noise between two passes of the same binary)
and was not run again; these changes do not touch the interpreter.

## L. Activation number of the frames, async frames seen as bytecode

Debugger work, choice of the user (2026-11-11). Stepping "over" and "out" compared the
frames by the address of their `JSStackFrame` and by the depth of the stack. Two calls made one
after the other from the same place have the same address (`second()` after `first()` in
`add(first(), second())`), and a callback of the event loop that runs during an `await` has a
shallow stack: the step stopped in unrelated code.

**Activation number.**
- New field `JSStackFrame.debug_activation` (`quickjs-internal.h`), set to 0 when the frame is
  created: in `JS_CallInternal` (`core/interpreter.c`) and in `js_call_c_function`
  (`core/closures.c`). This store is the only cost on the call path. The frame of a generator or
  an async function lives in its state, zeroed by `async_func_init` (`memset`), and keeps its
  number across `yield` / `await`.
- `JS_DebugGetFrame` gives a frame its number the first time it is asked for it
  (`JSDebugState.last_activation`, 64 bits: never reused). `JSDebugFrame.id` is now this number
  (`uint64_t`), no longer an address.
- New field `JSDebugFrame.is_async`: the function is async (async function or async
  generator, `func_kind & JS_FUNC_ASYNC`): an `await` suspends it, a promise job resumes it with
  other callers.
- What the stub does with it: [architecture.md](architecture.md), stepping of the debugger stub.

**Async frames seen as bytecode (fix).** `core/debug.c` recognized a function running bytecode
only by the class `JS_CLASS_BYTECODE_FUNCTION`. The frames of async functions, generators and
async generators (classes `JS_CLASS_ASYNC_FUNCTION`...) were therefore described as native: no
module, no function number, no pc, no slots. `js_debug_frame_bytecode`,
`JS_DebugGetFunctionLocation` and `js_debug_module_bytecode` (a module with a top-level `await`
is an async function) now use `js_class_has_bytecode()`, as the backtraces do.

**Bytecode.** Unchanged: `BC_VERSION` stays `0x45`.

**Tests.** `tests/debugger.test.js` (72 checks), fixture `tests/fixtures/debuggee`: step over
the end of `first()` reaches the next statement of the module, not `second()`; step over an
`await` while a timer fires goes on in the same async function; step out of an async function
resumed by a promise job stops in the next code run. Final test of 2026-11-11: Release and
Debug, the original QuickJS tests, and on the ESP32-S3 (72/72). Microbench (3 passes per
version, totals stable within 0.2 %): −3.3 % against the original, `func_call` −8.5 %: the
store added on the call path costs nothing measurable (table:
`C:\temp\qjs-engine-test\bench-table-activation.md`).

## M. Prediction of uncaught exceptions

Debugger work, choice of the user (2026-11-11), instead of the `sf->call_sp` of the
original design (a store before every call, and before every property access that may
call a getter). The pause mode "uncaught" needs to know, at the throw, whether a handler
will catch the value.

- New field `JSDebugEvent.uncaught`, filled for `JS_DEBUG_REASON_EXCEPTION` by
  `js_debug_is_uncaught()` (`core/debug.c`). `js_debug_on_exception()` now receives the
  value stack of the throwing frame (`sp`, `stack_buf`), from the `exception:` label of
  `JS_CallInternal`.
- The prediction, only computed when a value is reported to a hook (nothing on the hot
  path):
  1. the throwing frame: a catch offset on its real stack, except offset 0 (iterator
     close) and a rethrow handler (`gosub; throw` or `throw`: a `finally`,
     `js_debug_is_rethrow_handler`);
  2. an async function or async generator catches everything (the value becomes a
     rejection, `js_debug_rejects`), except the top-level function of a module
     (`<eval>`): QuickJS compiles every module as an async function, but its rejection is
     the failure of the module;
  3. each calling frame: its pc (just after its call) inside the try region of a
     `catch` clause, found statically by reading its instructions
     (`js_debug_pc_in_try`: from an `OP_catch` to its handler, the handler not being a
     rethrow), or an async function as in 2; native frames let the value through;
  4. nothing down to the bottom of the stack: uncaught.
- Known approximation: a throw in a promise callback reaches the bottom of the stack and
  is predicted uncaught, although it becomes a rejection.
- **Bytecode**: unchanged. **Tests**: `tests/debug.test.js` (caught by the caller,
  through a `finally`, through a native call, in an async function, nothing to the bottom
  of the stack), and the "uncaught" mode of the stub in `tests/proxy.test.js` (a caught
  exception does not pause).

## N. Temporal dead zone checks removed where useless

Speed work of 2026-11-12, asked by the user. `resolve_variables()` turns every read
of a local `let` / `const` / `class` into `OP_get_loc_check` and every write into
`OP_put_loc_check`, which throw while the variable is in its temporal dead zone.
Nothing removed them (Bellard's own note in `resolve_labels()`: "XXX: should check if
variable can be used before initialization"), and the peephole optimizations of
`resolve_labels()` only match the plain opcodes (`i++` on a `let` did not become
`inc_loc`). On the PC, the same loop took 363 ms with `let` and 251 ms with `var`.

- New pass `remove_useless_tdz_checks()` (`compiler/tdz.c`), called by
  `js_create_function()` (`compiler/finalize.c`) between `resolve_variables()` and
  `resolve_labels()`: a forward data-flow analysis, "this local is surely initialized",
  over the bytecode whose labels are still symbolic, repeated until the states of the
  labels no longer change; `OP_set_loc_uninitialized` (what `resolve_variables()` made
  of the entry of a scope) puts a variable in the dead zone (corrected by AO: the pass
  first looked for `OP_enter_scope`, already expanded), an initialization takes it out, a label keeps
  what is initialized on every path reaching it; the handler of `OP_catch` gets the state
  at the `OP_catch`, the path goes on after `OP_gosub`.
- A check on a variable surely initialized becomes `OP_get_loc` / `OP_put_loc`, same size:
  nothing moves, and the optimizations of `resolve_labels()` then apply.
- Left as they are: closure variables, `this` of a derived class constructor, functions
  calling `eval()` directly, code the scan does not reach, functions too large for the
  analysis (more than 2^20 words of label states).
- **Bytecode**: no new opcode, the format is unchanged: `BC_VERSION` is not bumped
  (packages built before stay valid, they are only slower). Debug info is recorded after
  the pass, from the same positions.
- **Debugger positions** (found by `tests/debug.test.js` and `tests/debugger.test.js`
  once `let` / `const` compile like `var`): the peephole `put_x(n) get_x(n) -> set_x(n)`
  of `resolve_labels()` no longer crosses a statement or return position
  (`js_debug_has_stop_marker`, `compiler/debug-info.c`): `const r = f(); return r;` kept
  one stop for the start of `return r;` and its return, so a step stopped at the return
  too early. It was already the case for `var` code. The bytecode stays the same with or
  without debug info (the positions are always in the bytecode before this pass).
- **Gain** on the PC: the `let` loop 363 → 246 ms (`var`: 245 ms); the workload of
  `tools/profile/workload.js` (classes, closures, JSON, strings) does not change beyond the
  noise (1,009 to 1,034 ms, before and after): its time is elsewhere (calls, properties,
  allocations).
- **Tests**: `tests/tdz.test.js` (29 checks: the accesses before the declaration still
  throw, through blocks, `switch`, loops, labels, `try` / `catch` / `finally`, generators,
  closures, hoisted functions, destructuring defaults; the accesses after it read the right
  value).

## O. Seed of `Math.random()`

2026-11-13, asked by the user. `js_random_init()` (`builtins/math.c`) seeds the
xorshift64* generator of `Math.random()` with `gettimeofday()` when the context is
created. On a board the clock is not set and starts at 0 at each boot: the seed is the
number of microseconds since the boot, nearly the same every time, and so is the
sequence.

- New public function `JS_SetRandomSeed(ctx, seed)` (`quickjs.h`, `builtins/math.c`):
  sets `ctx->random_state` (0 taken as 1, the state must not be 0).
- The runtime calls it for each program run (`createRuntime()`, `common/runtime/
  program.cpp`) with 8 bytes of `rt::randomBytes()`: the platform's source of
  randomness, or the reproducible sequence of a digital twin with a `randomSeed`.
- `Math.random()` stays a fast, non-cryptographic generator; `crypto.getRandomValues()`
  is the one for secrets.
- **Bytecode**: unchanged, `BC_VERSION` not bumped.

## P. Names of the built-in objects in read-only memory

2026-11-13, asked by the user (an ESP32-S3 without PSRAM had 5 KB of RAM left), TRIED
ON THE PC ONLY. A new context makes 515 atom indexes (`QJSX_ROM_ATOM_COUNT`): index 0
(`JS_ATOM_NULL`), the 242 predefined atoms and 272 names of built-in methods (`copyWithin`, `toLocaleDateString`...). Each one was a copy in the heap
of a text already in the firmware: on a 32-bit board about 5 KB of text, 6 KB of
`JSString` headers, 4 KB of block headers, plus the rounding.

- **Switch**: `QJSX_ROM_ATOMS` in `quickjs.h` (1 by default); 0 gives back the original
  QuickJS.
- **Immortal reference count**: `JS_REF_COUNT_IMMORTAL` (0x40000000). `JS_DupValue`,
  `JS_FreeValue` (and their `RT` versions) and `js_free_string` never change a count at
  or above it (`JS_REF_COUNT_IS_MORTAL`). This is the cost on the hot path (below).
- **The names**: `core/rom-atoms.h` and `core/rom-atoms.c`, GENERATED by
  `tools/rom-atoms/generate.sh` (builds `tools/rom-atoms/generate.c` with the engine of the
  devices as the original QuickJS, makes a context, writes the atoms it holds). Each name is
  laid out as QuickJS allocates an atom string (block header with the immortal count,
  `JSString`, characters), all in one `const` block (`qjsx_rom_atoms`, in flash on a
  device, read-only on the PC: a write would crash); the atom index is kept in
  `hash_next`. `qjsx_rom_atom_ptr` gives the string of each index (NULL for the 14
  predefined symbols, still made in the heap: the count of weak references of a symbol is
  written in its `hash`); `qjsx_rom_atom_hash` is an open addressing table by hash.
  Indexes beyond `JS_ATOM_END` follow the order of creation of the context. Run the
  script again when the built-in objects of the engine change.
- `core/atoms.c`: `__JS_AtomIsConst` covers the names in read-only memory (never
  counted); `JS_InitAtoms` puts them in the atom table (the table of the heap starts at
  128 free entries, its hash table at 128 slots, grown by the count of the heap's atoms
  only); `__JS_NewAtom` and `__JS_FindAtom` look in read-only memory first;
  `js_get_atom_index` reads the index of a name in read-only memory in `hash_next`;
  `JS_FreeAtomStruct` asserts it never gets one.
- `core/runtime.c`: `JS_FreeRuntime` does not free them; `core/gc.c`:
  `JS_ComputeMemoryUsage` does not count them.
- **Bytecode**: unchanged (it carries its atoms as text), `BC_VERSION` not bumped.
- **Measures on the PC** (64-bit, empty context of the engine of the devices):
  155.5 KB -> 133.0 KB of JS heap (-22.5 KB); with QuickJS's 4 KB arenas turned off
  (`JS_MALLOC_LARGE_BLOCKS_ONLY`), 91.4 KB -> 66.4 KB. Empty program on the desktop agent
  (`qjsx device info`): 175.0 KB -> 155.6 KB used, 196.2 KB -> 168.8 KB at most. Not
  measured on a board.
- **Speed**: microbench 4,450.7 -> 4,571.0 (+2.7 %, `QJSX_ROM_ATOMS` 0 then 1, same
  session, 3 passes each; tables `C:\temp\qjs-engine-test\bench-table-rom-atoms-off.md`
  and `bench-table-rom-atoms.md`). Some tests move by ±15 % both ways (code layout).
- Not done: the names of qjsx's own globals and native modules (`console`, `Gpio`...)
  are still made in the heap; a check that the generated files match the engine (they
  are made again by hand).

## Q. Arenas of the allocator tuned for a small heap

2026-11-16, asked by the user. QuickJS 2026 has its own allocator over the host's
(`core/runtime.c`): blocks up to 512 bytes (header included) come from 4 KB arenas, one
arena per block size (31 sizes), given back to the host when their last block is freed;
larger blocks go to the host directly. Fast (a free list per arena), but each block size
in use holds at least 4 KB: an empty context had 28 arenas, 52 % empty; on the ESP32-S3
without PSRAM the program of a board used 255.8 KB of JS heap with them and 210.7 KB
without (`JS_MALLOC_LARGE_BLOCKS_ONLY`).

- Three compile options (`quickjs-internal.h`), set by the port of a board whose JS
  heap is small (`QJSX_SMALL_HEAP_DEFINES`, `ports/cmake/qjsx.cmake`; the ESP32 port gives
  them without PSRAM); unset, the original QuickJS:
  - `JS_MALLOC_ARENA_SIZE` (4096; small heap: 1024);
  - `JS_MALLOC_MAX_SMALL_SIZE` (512; small heap: 128): on the board, 97 % of the
    allocations of a program are at most 128 bytes, in steps of 8 that match the engine's
    structures; above, 3 % of the allocations and 44 % of the bytes: the host's heap;
  - `JS_MALLOC_ARENA_CACHE` (0; small heap: 4): empty arenas kept for the next request
    instead of going back to the host. Not 0: every arena is allocated
    `JS_MALLOC_ARENA_SIZE` bytes whatever its block size, so a kept arena serves any
    size (`js_malloc_new_arena`, `__js_free`). They go back to the host when a large
    allocation fails (`js_malloc_large`, then one more try) and in `JS_FreeRuntime`
    (`js_malloc_free_arena_cache`). With it also: an arena is made in constant time
    (`JSMallocArena.n_init_blocks`: the blocks never allocated are taken in order, the
    free list only holds freed blocks; QuickJS chains every block when it makes an
    arena), and a large block of at most 1 KB that grows is given a multiple of 32 bytes
    (`__js_realloc`: QuickJS's arenas gave that room up to 512 bytes).
- Three `_Static_assert`: the largest small size is at most 512 and fits in an arena;
  with `JS_MALLOC_ARENA_CACHE`, the block count of an arena fits in the byte
  `n_init_blocks`.
- The host under it, on a board without PSRAM: one region of internal RAM managed by
  `memory::RegionHeap` (see architecture.md, "Memory of a device"); not an engine change.
- **Measure option** `QJSX_ALLOC_HISTOGRAM` (2026-11-13, temporary: `idf.py
  -DQJSX_ALLOC_HISTOGRAM=ON`): every block goes to the host and is counted by size
  (`JSAllocHistogram`, `JS_GetAllocHistogram()`, the global `__allocHistogram()` of
  globals.cpp). It gave the figures above. A second measure option, `QJSX_MEMORY_MAP`
  (temporary too), adds `JS_DumpMallocMap(rt)` (`quickjs.h`, `core/runtime.c`): the
  arenas by block size, the arenas kept aside and the bytes of the large blocks (the
  global `__memoryMap()` of globals.cpp). Since 2026-12-10 it also adds a bit `called`
  to `JSFunctionBytecode` (one of its free bits: the size does not change), set by
  `JS_CallInternal` at each call (and where a generator or an async function resumes),
  and `JS_DumpCalledFunctions(rt)` (`quickjs.h`, `core/gc.c`): one line per function
  bytecode, called or not, the bytes of its block, its module, name and number (the
  global `__calledFunctions()`): how many functions of a program are never called, for
  the lazy loading of the bytecode of functions (TODO).
- **Measures on the board** (ESP32-S3 without PSRAM, 2026-11-16, with the region of
  architecture.md): its program 255.8 KB -> 205.8 KB of JS heap; an empty program
  62.0 KB (157.1 KB at the start of this work, with the names in the heap).
- **Speed**: on the PC, microbench +3.9 % with the small arenas over the system malloc
  (string building +50 %; the same loops over a RegionHeap are faster than over
  malloc). On the board a throw-away benchmark against the shared
  heap with QuickJS's arenas: objects -9 %, arrays equal, JSON +8 %, properties +27 %,
  string building +62 %, closures in a loop +85 %; the two additions above (arena in
  constant time, room when growing) changed nothing. The cause is not found: the same
  loops are not slower on the PC. The instruction cache of the firmware is 16 KB for a
  25 KB `JS_CallInternal`: a closure made in a loop costs 26 to 52 us against 10 us for
  a small object, so the place of the code may count more than the allocator.
- **Bytecode**: unchanged.

## R. Constant expressions and constants of a module

2026-11-16, asked by the user (first steps of a bytecode optimizer). QuickJS computes
nothing at compile time but the minus sign of a number: `5 * 1000`, `1 << 4` and
`"ab" + "cd"` are computed each time they run (a string concatenation allocates). A new
file, `compiler/fold.c`, does two things; the bytecode is the same in debug and in
production, as before.

1. **Constant folding** (`fold_constants()`, between `resolve_variables()` and
   `resolve_labels()`): an operator whose operands are literal numbers or strings is
   replaced, with them, by its result. Operators: `+ - * / % **`, shifts and bit
   operations, unary `- + ~`; `+` joins strings, and a string with a number (the engine
   converts the number). The pass keeps aside the last constants pushed and writes them
   unchanged before any other instruction, a label included, so a value that depends on
   a test is never folded. Values are computed as the interpreter does (doubles, 32 bit
   integers for shifts, `-0` kept). Left to run time: bigints, booleans, `null`,
   `undefined`, comparisons, strings holding half of a surrogate pair. The positions of
   the debugger met among the constants keep their place.
2. **Constants of a module** (`js_find_module_constants()`, before the child functions
   of the module function are made; `resolve_scope_var()` and `add_global_variables()`
   use its result): a `const` declared at the top level of a module with such a value
   (literals, or an expression of literals and of other such constants) is replaced by
   its value wherever the module reads it. When the module does not export it, it has no
   variable at all: no closure variable in the module function nor in the functions that
   read it, no `JSVarRef`, no name, no initialization code. An exported one keeps its
   variable for the modules that import it. A candidate is given up when any function of
   the module assigns to, deletes or takes a reference of that name (even a local
   variable of the same name: names are not resolved yet), and a module that calls
   `eval()` directly keeps all its variables.
- **Agreed changes of behavior**: reading such a constant before its declaration ran
  gives its value (QuickJS throws a ReferenceError); a breakpoint on its line slides to
  the next statement (the line has no code).
- **Debugger**: `JSDebugFunctionInfo.constants` (`quickjs-debug.h`, name and value, with
  the module function); the sidecar has `constants: [{ name, value }]`; the proxy shows
  them in the closure scope of every function of the module, passes them to an
  evaluation, refuses to change them (`host/js/debuginfo.js`, `debugsession.js`).
- **Bytecode**: same opcodes, `BC_VERSION` not bumped.
- **Measures** on the program of a board (17 modules, 216 functions): 86 of its 119
  module variables are such constants; closure variable entries 636 -> 445, names 593 ->
  509, checked reads of module variables 138 -> 15, bytecode 18,873 -> 18,319 bytes,
  package 44,183 -> 41,683 bytes; on the board (ESP32-S3 without PSRAM) its JS heap
  206.0 -> 195.6 KB.
- Tests: `tests/fold.test.js` (82 checks: each expression against the same one computed
  at run time), `tests/modconst.test.js` (21), `tests/debuginfo.test.js` and
  `tests/proxy.test.js` (the constants in the debugger).
- Not done: constants exported from a module replaced in the modules that import them
  (the build would pass them); booleans; dead entries left in the constant pool by a
  folded float.

## S. Package executed in place: names of the package, fixed atom indexes

2026-11-16, asked by the user. A module of a package carried the table of its own
names; reading it made each name in the heap, then wrote the index of each name in the
bytecode, which therefore had to be copied in the heap. On the ESP32-S3 without PSRAM the
program of a board kept about 19 KB of names and 18 KB of bytecode in RAM, both already
in its package in flash.

- **Fixed atom indexes**: `0 .. QJSX_ROM_ATOM_COUNT - 1` the names of the engine
  (change P), then the names of the package, then the names made at run time.
- **Names of a package** (`core/package-atoms.c`, new):
  - `JS_WritePackageAtoms(ctx, &size)` (engine with compiler) writes the image of the
    names a runtime made after the engine's: a header (mark "QJSN", fingerprint of the
    engine's names, first index, count, hash size, size), the offset of each name, a hash
    table (open addressing, an atom index per slot), then each name as QuickJS allocates
    an atom string, with an immortal reference count and its index in `hash_next`. No
    pointer in it: the same image serves a 32 bit device and the PC;
  - `JS_SetPackageAtoms(rt, image, size)` gives them to a runtime that made no name yet
    (just after `JS_NewRuntime2`, before any context): the atom table points at the
    image, `rt->const_atom_end` moves past them, the lookups of `__JS_NewAtom` /
    `__JS_FindAtom` search the engine's names, then the package's, then the heap's;
    refused (-1) for another fingerprint or another layout. `JS_HasPackageAtoms(rt)`;
  - `JS_GetAtomsFingerprint()`: `QJSX_ROM_ATOM_FINGERPRINT`, written in `rom-atoms.h` by
    `tools/rom-atoms/generate.sh` (a hash of the names and of their order).
- `__JS_AtomIsConst()` takes the runtime (`const_atom_end`); `js_atom_is_rom()` is now
  "its reference count is immortal" (engine's and package's names alike).
- **Bytecode with fixed indexes**: `JS_WRITE_OBJ_FIXED_ATOMS` writes every atom as its
  index in the writing runtime, with an empty table of names and its own first byte
  (`BC_VERSION_FIXED_ATOMS` = `BC_VERSION | 0x80`); `JS_READ_OBJ_FIXED_ATOMS` reads such
  a bytecode only, takes the indexes as they are (checked against `const_atom_end`).
  With `JS_READ_OBJ_ROM_DATA`, QuickJS's own path, the bytecode of the functions is used
  where the buffer lies: nothing in it is changed.
- `struct JSString` has the layout of GCC on Windows too (`JS_GCC_LAYOUT`: 12 bytes
  instead of 20), so that the image is the same on the PC.
- **`BC_VERSION` 0x45 -> 0x46**: a firmware of before refuses the new packages.
- The link (`sys/compiler` `link()`, `host/modules/compiler_module.cpp`): a runtime of
  its own reads the bytecode of every module of the package (their names get the indexes
  that follow the engine's, in order), writes the image of the names, then each module
  with `JS_WRITE_OBJ_FIXED_ATOMS`. `qjsx build` calls it (see architecture.md 4.1).
- Not changed: the bytecode the debugger sends (LOAD_FUNCTION) and a package without
  `names.bin` are read as before, with their own table of names.
- **Measures on the board** (ESP32-S3 without PSRAM, its program of 17 modules,
  2026-11-16): JS heap 195.6 -> 156.3 KB; the package sent to the board 41.7 -> 55.9 KB
  (the names are stored ready to use, with their headers: flash, not RAM); an empty
  program stays at 62.9 KB. The firmware of before refused nothing by mistake: the
  program installed with bytecode 0x45 was not started by the new firmware.
- Not done: the tables of variables of the functions (`vardefs`, `closure_var`) are
  still copied in the heap; the agent does not compare the fingerprint at the upload
  (the loader refuses the package when it starts).

## T. GC threshold capped by the memory limit

2026-11-16, asked by the user (option A of five: limit given to the engine, threshold
capped; rejected: the runtime lowering the threshold between turns of the loop or running
the GC between callbacks, which miss a long synchronous computation; a GC inside a
failing allocation, unsafe in the middle of building an object). QuickJS runs its cycle
collector only from `js_trigger_gc` (object creation), when the heap passes
`malloc_gc_threshold`: 256 KB at first, then 1.5 x the heap after each GC. The JS region
of an ESP32-S3 without PSRAM holds 248 KB: the heap never reached the threshold, and no
cycle (an object and its callback, a closure that refers to itself) was collected before
the end of the program; a program making such cycles ran out of memory (found with
`stdlib/tasks`, whose first version made one per wait).

- `js_next_gc_threshold(rt, size)` (`core/runtime.c`, new): 1.5 x `size` as QuickJS, but
  when a memory limit is set (`malloc_limit` not -1) never past halfway from `size` to the
  limit. Used by `js_trigger_gc` after each GC, and by `JS_SetMemoryLimit`, which lowers
  the threshold to it (unless the automatic GC is disabled, -1). Without a limit, QuickJS
  behaves as before. Near the limit the GCs come more often (halfway of what is left).
- The runtime gives the limit: `board::jsHeapLimit()` (new in `board.h`; the size of the
  JS region on an ESP32 without PSRAM and on the Teensy 4.0, of `QJSX_JS_HEAP_MB` on the
  PC, 0 elsewhere: PSRAM, malloc, the RP2350 for now), `JS_SetMemoryLimit` in `createRuntime()`
  (`common/runtime/program.cpp`) right after the runtime is made.
- Bytecode unchanged: no BC_VERSION bump.
- `tests/gclimit.test.js` (`QJSX_JS_HEAP_MB=1`: 450 pieces of live data, then 60,000
  cycles): with the original threshold 400 to 600 pieces run out of memory, with the cap
  they all pass. Bellard's tests 7/7.
- On the board (ESP32-S3 without PSRAM, 248 KB region, 2026-11-16), a probe making 20,000
  cycles (an object, an array of 4 and a closure that refer to each other): the firmware
  of before runs out of memory (it cannot even format the message); with T, 2341 ms,
  against 475 ms for 20,000 objects without cycle. The difference also holds the cost of
  making a closure in a loop (about 1.1 s for 20,000 on that board): the GC itself is
  roughly 0.7 s for some 50 passes, about 13 ms a pass with a small live heap. The
  client's program (193 KB with its sub boards powered) runs as before.

## U. Interrupt on request and the running stack, for a sampling profiler

2026-11-16, asked by the user (the profiler of the agent, `qjsx profile`, compiled
with `QJSX_PROFILER`: on the PC by default, `idf.py -DQJSX_PROFILER=ON` for a firmware).

- `JS_RequestInterrupt(ctx)` (`quickjs.h`, `core/errors.c`): stores 0 in the interrupt
  counter of the context, so that the interpreter calls the interrupt handler at its
  next check (a jump or a call) instead of after thousands of them. Any thread may call
  it (the sampling thread of the profiler); a request that races with the interpreter's
  decrement may be lost, the next one comes.
- `JS_DebugSampleStack(ctx, frames, max)` (`quickjs-debug.h`, `core/debug.c`): the
  bytecode frames running now, innermost first (module name atom, function number),
  native frames skipped. Unlike `JS_DebugGetFrame`, which reads the frames of a pause of
  the debugger only, it walks `rt->current_stack_frame`: the interrupt handler calls it.
- Bytecode unchanged; nothing runs unless the profiler asks. Bellard's tests 7/7.

## V. The await of async functions without allocation (V1) and without promise (V2)

2026-11-17, asked by the user (an async function has one await at a time: what
resumes it is kept with it, "un stock d'await" made once per call; and `await f()` of an
async function needs no promise). The programs of a board are tasks that wait: before V,
each `await` of a native promise made two function objects ("resume" on fulfillment and
on rejection), two reaction records and a job, freed at once after; each call of an async
function made its result promise, its two resolving functions and their shared data,
even when the caller only awaited it.

- **V1, the await kept in the state** (`JSAsyncFunctionState`, `quickjs-internal.h`): two
  embedded reactions (`JSAwaitReaction`: a list link and the state; the promise's
  reaction lists hold them next to the `JSPromiseReactionData`, whose new second field
  `awaiter` is NULL), one embedded job (`await_job`, `argc` = `JS_JOB_ARGC_AWAIT`), the
  value or the exception it delivers (`await_value`, `await_throw`).
  - `await` of a native promise whose `constructor` is `%Promise%` (read once, as
    `PromiseResolve` does): `js_promise_await()` (`builtins/promise.c`) links the embedded
    reactions (each holds a reference on the state) or, the promise settled, queues the
    embedded job at once; at settlement `fulfill_or_reject_promise` queues it where the
    reaction job would be. `await` of a value that is not an object: the job queued at
    once (the promise the standard makes is already fulfilled: one turn). Any other
    object (a thenable, a subclass of `Promise`): QuickJS's path, unchanged
    (`js_promise_resolve_new()`: the end of `js_promise_resolve()`, so that the
    `constructor` of a native promise of another constructor is not read twice).
  - `JS_ExecutePendingJob` runs an embedded job with `js_async_function_await_job()`
    (`core/generators.c`, what `js_async_function_resolve_call` did) and does not free it;
    `JS_FreeRuntime` frees what one still holds. The promise finalizer and the cycle
    collector unlink the embedded reactions, never the state (whose memory stays valid
    while a reaction references it); the promise's mark function marks the state; the
    state marks `await_value`.
- **V2, `await f()` without promise.** The interpreter passes `JS_CALL_FLAG_AWAITED`
  (`quickjs-internal.h`) to `OP_call` / `OP_call_method` when the next instruction is
  `OP_await` in an async function (the compiler always emits them side by side; bound
  functions, `apply`, `new`, `call` from C do not pass it on). `js_async_function_call`,
  when the calling frame is an async function's, makes no promise: the callee keeps its
  caller as `awaiter` (one reference), the caller's `await_inline` says that its next
  await is already arranged, and the call returns a placeholder. At its end the callee
  (`js_async_function_settle()`) queues the caller's embedded job with its result or its
  exception: one turn of the queue, as the promise gave. A result that is an object may
  be a thenable, which the standard resolves through extra jobs: the promise is made then,
  the caller awaits it (V1), it is resolved with the result as before. The callee marks
  and frees its `awaiter`.
- What the program sees does not change: the order of the resumptions is upstream's
  (`tests/fixtures/awaitorder.js`, its output compared in `tests/run-tests.sh` with
  `awaitorder.expected`, written by `qjs-original`: values, settled / pending / rejected
  promises, a subclass, a `constructor` getter read once, thenables, `await f()`
  returning at once, a promise, a thenable, throwing at once or later, three levels, a
  method). A synchronous throw of an awaited callee no longer goes through the rejection
  tracker (before: reported "unhandled", then "handled" at the await: nothing printed
  either way). Async generators keep QuickJS's path. Bytecode unchanged: no BC_VERSION
  bump.
- Measured 2026-11-17 (JS heap of tasks waiting at an `await` in a
  chain of async calls; time of an `await f()`; one turn handed between two tasks), on the
  PC (YD twin, Release) and on the Teensy 4.0; a pending promise alone is unchanged (373 B
  on the PC, 244 B on the Teensy):

  | | PC before | PC after | Teensy before | Teensy after |
  |---|---:|---:|---:|---:|
  | RAM per task waiting, depth 1 | 1040 B | 783 B | 731 B | 557 B |
  | RAM per task waiting, depth 3 | 3326 B | 1571 B | 2175 B | 989 B |
  | `await f()`, f returns at once | 0.60 us | 0.10 us | 48.75 us | 16.75 us |
  | `await g()`, g awaits f | 1.25 us | 0.15 us | 87.15 us | 25.20 us |
  | hand-over between two tasks | 1.35 us | 0.50 us | 86.85 us | 37.10 us |

  On the YD-ESP32-S3 (JS heap in PSRAM), firmware of the board before (of an unknown older
  date: the gain adds V and what changed since) and after: `await f()` 233.2 -> 7.75 us,
  `await g()` 299.6 -> 14.70 us, hand-over 502.2 -> 224.6 us, RAM per task waiting 667 ->
  501 bytes (depth 1), 2103 -> 1028 bytes (depth 3). The times of the Teensy move with the
  layout of the code in its instruction cache (`doc/known-bugs.md`, "Speed of the Teensy
  4.0"): 6.20 us for `await f()` after the coding rules pass, 3.50 us with the path in the
  ITCM.

## W. Outline of a module, to leave out what nothing uses

2026-11-17, asked by the user. On a device each function costs RAM when its module
is loaded, called or not (measured on the Teensy 4.0: about 275 bytes, 150 of them its
bytecode object, the rest its function object; a class method about 207 bytes), and
`qjsx build` copied every library module whole. The compiler now describes each module
it parses; the tool (`host/js/prune.js`) leaves out of the package the top-level
declarations that nothing uses and checks the imported names. Compiler only: nothing
changes on the devices, the bytecode format neither.

- **API** (`quickjs-debug.h`): `JS_SetModuleOutlineCollector(rt, collector, opaque)`;
  the collector gets a `JSModuleOutline` once the module is parsed (nothing on a syntax
  error): the top-level statements (`JSOutlineStatement`: byte range, `removable`, the
  names declared, the names used), the imports (`JSOutlineImport`: module, imported name,
  local name, position of the imported name, range of a name of an import clause with
  its comma: added 2026-12-07), the exports (`JSOutlineExport`: exported
  name, local name, module of a re-export, range of a name of an export clause with its
  comma) and `has_eval`. Host: option `outline: true` of `compile()` (sys/compiler).
- **Collection** (`compiler/outline.c`, new; `JSParseState.outline`):
  - `js_parse_program` calls `js_outline_statement_begin` / `_end` around each top-level
    statement of a module; `__JS_EvalInternal` (`compiler/eval.c`) starts the outline,
    reports it after a parse without error, frees it whatever the result;
  - names used: every variable access the parser emits (`emit_atom` after an
    `OP_scope_*` opcode, `emit_u32` of an identifier in `parser-expr.c`), in nested
    functions too, each once per statement; the name is taken as written (an inner
    variable of the same name counts: more is kept, never less). The initialization of a
    declared name (`OP_scope_put_var_init`) is not a use;
  - names declared: the module's top-level variables (`fd->global_vars`) added by the
    statement;
  - removable: it declared names, imported nothing, and the bytecode it emitted in the
    module function only creates values (`outline_only_creates`: literals, functions,
    objects, arrays, classes, reads of variables and properties, initializations, and
    assignments to its own names only). A call, `new`, an assignment to another name, a
    computed key that calls, a static field or block (a call of their initializer) make
    it kept. Accepted: a getter that a left-out declaration would have run (key of a
    computed method, property read) is not run;
  - imports: `add_import` (`parser-module.c`) gets the position of the imported name;
    `js_parse_import` gives the range of each name of an import clause `import { a,
    b as c }`, with its comma (`js_outline_import_range`, 2026-12-07: the tool leaves
    out the names a module does not use, see below); a default import and `import *
    as` have none; exports: the range of each name of an export clause, with its comma;
  - a direct `eval` (`js_compile_warning`, kind EVAL) sets `has_eval`.
- **In the tool**: see `doc/architecture.md` 4.5 and `host/js/prune.js`: the names used are
  followed from every statement that is kept, through imports, re-exports and
  `export * from`; `import * as ns` uses every export of the module; a module with
  `eval` keeps everything. What is unused is replaced by spaces (line ends kept: same
  positions), the module compiled again; the package keeps the original source.
  Fixed 2026-12-07 (`doc/history.md`): an imported name the module does not use (an
  import too many, or a name imported then re-exported by `export { }` that nobody
  takes) still asked the other module for an export left out, and the package refused
  to start; now such a name of an import clause is left out too, and a default import
  (which cannot be) keeps the export it names.
- **Measured** on the Teensy 4.0 (JS heap after start): 99 unused
  functions and a class of 20 methods 98,696 -> 65,344 bytes (the same bytecode as the
  source without them); `import { Mutex } from "stdlib/tasks"` 82,320 -> 67,016 bytes.
- Tests: `tests/prune.test.js` (outline, what the build leaves out, the check of the
  imports), `tests/fixtures/prune` run from its sources and from its package (with and
  without compiler) in `tests/run-tests.sh`.

## X. A stock of states of async functions

2026-11-17, asked by the user (points 1 to 7, 8 entries, 2 KB). Each call of an async
function allocates its state (the `JSAsyncFunctionState` and its frame) and frees it when
the function ends. On a board with a small heap, the state is above the 128 bytes of the
arenas (Q): the board's heap, a `memset`, then the free. The native profiler of the Teensy
put this at about 20 % of an `await f()` with the code in the ITCM, about 45 % from the
flash.

- Options (`quickjs-internal.h`): `JS_ASYNC_STATE_CACHE` (entries; 0: QuickJS's original,
  the default) and `JS_ASYNC_STATE_CACHE_BYTES` (2048). Set by `QJSX_SMALL_HEAP_DEFINES`
  (`ports/cmake/qjsx.cmake`): 8 entries, 2 KB: the boards without PSRAM (Teensy 4.0, an
  ESP32 without PSRAM). A board with PSRAM keeps QuickJS's arenas up to 512 bytes, which
  hold the state already.
- `core/generators.c`: `async_state_alloc()` takes the newest kept state of the exact size
  (`JSAsyncFunctionState.alloc_size`: the size only depends on the function and its
  argument count, so a loop of awaits finds its blocks again), else allocates;
  `async_state_release()` (in `__async_func_free`) keeps the block when it fits in the
  table, the oldest going back to the heap first, else frees it;
  `js_async_state_cache_flush()` gives them all back. The table is in the runtime
  (`async_state_cache`, oldest first).
- Given back: when a large allocation fails (`js_malloc_large`, then one more try, as the
  arenas kept by Q; the runtime is found from its first member, `malloc_ctx`) and in
  `JS_FreeRuntime` after its last GC. The kept blocks count in the JS heap (they are taken).
- What the program sees does not change. Generators use the same states and the same stock.
- Tests: the Debug suite with the settings of a small heap (`CFLAGS` with the options, JS
  heap in a `RegionHeap`: `QJSX_JS_HEAP_MB=64`): 115 OK; Bellard's tests with the same
  options: OK. Not built on the PC by default.
- Measured on the Teensy 4.0 (same layout, the ITCM experiment of `doc/known-bugs.md` in
  place): `await f()` 3.50 -> 2.80 us, `await g()` 6.65 -> 5.10 us; `RegionHeap` gone from
  the profile. On the client board (ESP32-S3 without PSRAM, JS heap in a 248 KB region),
  the same firmware without then with X (30 tasks instead of 100,
  which do not fit in the region): `await f()` 10.25 -> 7.20 us, `await g()` 19.70 ->
  13.80 us, hand-over between two tasks 192 -> 133 us (-30 % each); the RAM per waiting
  task is unchanged (the kept states are at most 2 KB in all).

## Y. Import attributes of the requests of a module, in the outline

2026-11-17. A program imports a file as its bytes, `import font from "./font.bin" with
{ type: "bytes" }` (`doc/architecture.md` 4.1, `host/js/bytes.js`). The parser already
reads the `with` clause into `JSReqModuleEntry.attributes` and the module loader gets
it (`JS_SetModuleLoaderFunc2`), but the tool could not see it before the program runs,
nor where the import is written. Compiler only: nothing changes on the devices.

- **API** (`quickjs-debug.h`): `JSModuleOutline` (W) gains `requests` /
  `request_count`, one `JSOutlineRequest` per module request, in the order of
  `JS_GetModuleRequestName` (J): the module as written, its `attributes`
  (`JS_UNDEFINED` without `with`, else the object of strings, valid during the call)
  and the byte offset of the string that names the module. Host: `outline.requests` of
  `compile()` (sys/compiler), `attributes` null without `with`.
- **Collection** (`compiler/outline.c`, `compiler/parser-module.c`):
  `js_parse_from_clause` and the `import "x"` form of `js_parse_import` note where the
  string naming the module is (`js_outline_request_position`); `js_outline_report`
  gives the requests. `outline_reserve()` now grows the three arrays of positions and
  ranges of the outline (imports, exports, requests).
- **Bytecode unchanged**: the outline is not written; the attributes were already
  serialized with the module (`bytecode/writer.c`, upstream). `BC_VERSION` not bumped.
  Checked by hashing, with the executable before and after the change, the bytecode
  of three modules (one with `with` clauses) as compiled and as linked: identical.
- **In the tool**: `qjsx:compile` checks the attributes of every import (only `type:
  "bytes"`, else an error at the position of the module string) and marks the imports
  of bytes; `qjsx build` copies their files into the package (`bytes/<module name>`).
- Tests: `tests/bytes.test.js`, `tests/fixtures/bytes` run from its sources and from its
  package (with and without compiler) in `tests/run-tests.sh`.

## Z. A truncated opcode refused by the bytecode reader

2026-11-18, a defect reported to the user (upstream QuickJS has it too).
`JS_ReadFunctionBytecode` walks the opcodes of a function read and, for the formats
that hold an atom, reads its 4-byte operand at `bc_buf + pos + 1` and rewrites it
(`put_u32`). The loop only checked `pos < bc_len`, not that the whole opcode fits: a
function whose byte_code ends in a truncated atom opcode read and relocated up to 4
bytes past the bytecode allocation (`JS_ReadObject` with `JS_READ_OBJ_BYTECODE`; a heap
buffer overflow, a 4-byte read, on a 17-byte input whose byte_code is a lone
`OP_push_atom_value`). `bc_byte_swap` (big-endian targets) had the same walk.

- **Reader** (`bytecode/reader.c`): each opcode must fit in `bc_len` before its operand
  is read; otherwise a `SyntaxError` "truncated opcode in the bytecode (pos=N)", and
  `b->byte_code_len` set back to `pos`, so that the cleanup frees only the atoms already
  relocated (as the other errors of that loop). The check is in the reader: the
  operand bytes come from the input, no caller can make a short opcode whole.
- **Byte swap** (`bytecode/writer.c`): stops at an opcode that does not fit (the reader
  then refuses it).
- **Trade-off**: a deliberately truncated last opcode now fails the load instead of being
  tolerated. Bytecode written by the compiler never has one: nothing changes for it;
  `BC_VERSION` not bumped.
- Test: `tests/bytecode.test.js` (qjsx-tests, function `readBytecode` of
  `tests/native/test_module.cpp`): a whole `OP_push_atom_value` is read, the same cut
  after its opcode byte or after 3 operand bytes is refused.

## AA. BigInt.asUintN of a negative value at a wide width

2026-12-07, found by the calculator demo (`demos/tab5-calculator`), asked by the user.
`js_bigint_asUintN` (`builtins/bigint.c`) returned the BigInt as it was whenever the
width covered all its limbs (`bits >= JS_SHORT_BIG_INT_BITS` for a short one, `bits >=
len * JS_LIMB_BITS` for a long one). Right for `asIntN`, wrong for `asUintN` of a
negative value: `BigInt.asUintN(64, -1n)` was `-1n` instead of `2^64 - 1`, and a long
value whose cut top limb had its high bit set came back negative after normalization
(`asUintN(64, 2n ** 63n)`). On a device (limbs of 32 bits) every width of 32 bits and
more was concerned: 78 of the 308 cases of the test were wrong on the Open Nextion.
Upstream QuickJS has it (issue #557, fixed on 2026-09-26 by commit c17f7fc1db, after our
2026-06-04).

- **Rewritten** after the technique PrimJS described (lynx-family/primjs pull request
  #462, Apache-2.0: its commit message was read, no code taken): the value is returned
  as it is only when it already fits (`asIntN`, or a non-negative value for `asUintN`);
  otherwise its limbs (a short one seen as a one-limb BigInt) are sign-extended to the
  width, the top limb cut to `bits` bits, and one limb added above, 0 for `asUintN` (a
  top bit set is not a sign) or the sign of the cut value for `asIntN`; then
  normalized and compacted. A negative value at a width past the largest BigInt is a
  `RangeError` ("BigInt is too large to allocate") instead of an allocation that cannot
  be made.
- Bytecode unchanged, `BC_VERSION` not bumped.
- Test: `tests/bigint.test.js` (`qjsx run`): every value of a list (short, long, both
  signs, around 2^31, 2^32, 2^63, 2^64, 2^100, 2^130) at every width of a list (1 to 200,
  around 32 and 64) against the definitions by modular arithmetic, the cases of issue
  #557, widths 0 and huge. Run on the PC (limbs of 64 bits) and on the Open Nextion
  (limbs of 32 bits).

## AB. Fixes taken from upstream QuickJS and from PrimJS

2026-12-07, asked by the user after a review of what was fixed elsewhere since our base
(`doc/upstream-watch.md`): upstream QuickJS from the release 2026-06-04 (commit 3d5e064)
to the master of 2026-11-28 (commit 1febd3c), 164 commits, and PrimJS
(lynx-family/primjs, Apache-2.0) up to its pull request #581. 21 fixes taken, numbered as
in the list given to the user; each place is commented `qjsx: ... (upstream <commit>;
engine change AB)`. For PrimJS, and for no. 1, only the technique was taken, no code.

Memory safety reachable from JS:

1. **Allocation sizes checked** (upstream 2519774, issues #535 / #536: overflow checks
   for array allocations): on a 32-bit device `count * sizeof(JSValue)` wrapped around.
   New `js_malloc_array`, `js_mallocz_array`, `js_realloc_elements` (`core/runtime.c`,
   `core/core.h`) used where the count comes from JS: `expand_fast_array` and the list
   of property names (`core/properties.c`), `ownKeys` of a Proxy (`builtins/proxy.c`).
   Not the whole rewrite of 2519774 (technique only).
2. **A view of an ArrayBuffer that shrank** (56d38b8, #608): its length of now
   (`builtins/typedarray.c`).
3. **Stack of a chain of iterators** (d28175a): the native fast path of
   `JS_IteratorNext` checks the stack (`core/iteration.c`).
4. **Stack of `instanceof` through bound functions** (557d843, `core/properties.c`).
5. **`JSON.stringify` with a rope string as `space`** (PrimJS #528, `builtins/json.c`).
6. **Array iterator**: the object held while JS may run, the iterator checked again
   after its length is read (PrimJS #528, a use after free through a reentrant `next()`
   on a Proxy; `builtins/array.c`). That reference cost 30 % on a `for...of` over an
   array (microbench `array_for_of`, 20.6 -> 28.1 ns a step): a dense array
   (`fast_array`) whose index is below its count of elements is now read directly,
   since no JS can run there; every other object takes the guarded path. Result:
   20.2 -> 12.0 ns a step, faster than before AB.
7. **`Promise.withResolvers`**: a double free on an error (0943061, its withResolvers
   part only; `builtins/promise.c`).
8. **`build_backtrace` out of memory**: a use after free (cd97c2b, #529; `core/errors.c`).
9. **`for-in` of a value whose conversion throws**: the exception used as an object
   (3579302, `core/iteration.c`).
10. **RegExp compiler out of memory**: `dbuf_error` tested before each patch and each
    parse step (PrimJS #521, `libregexp.c`).

Wrong results or hangs:

12. **Concatenation in place on a string that is an atom** (b50e8fc, `core/strings.c`).
13. **Endless loop in `unicode_script`** (817509a, `libunicode.c`).
14. **Interrupts polled** in `every`, `reduce`, `includes`, `indexOf`, `lastIndexOf`,
    `find` (fa8665b, `builtins/array.c`): a long call can be stopped (debugger pause,
    stop, deploy).
15. **`JS_AutoInitProperty` out of memory** (5febaaa, #580, `core/properties.c`).
16. **Class elements after a line break** following `get`, `set` or `static` (55c5f0b,
    #567; `compiler/parser-expr.c`, `compiler/parser-class.c`).
17. **`{..."ab"}`** gave `{}` (b19b2ec, #611; only `JS_CopyDataProperties`,
    `core/iteration.c`).
18. **`export const [a, b] = ...`** exported nothing (ef661c3, `compiler/parser-expr.c`).
    The outline (W) sees these names: a package that imports them is pruned and runs as
    its sources (checked with `qjsx build`).
19. **`-0.5 < -1n`** was true (7852f3a, #583, `core/bigint-arith.c`).
21. **Truncation of an array with holes** (3c4c6ed, #585: `delete_property_no_move`,
    `core/properties.c`).
22. **Lengths on 64 bits** (e25861c, #597): the array iterator (`JSArrayIteratorData.idx`
    an `int64_t`, `quickjs-internal.h`; `{length: -1}` made 2^32 - 1 steps),
    `RegExp[Symbol.replace]` (`builtins/regexp.c`), `ownKeys` (`builtins/proxy.c`).
23. **`includes` / `indexOf`** bounded by the length read before `fromIndex` (5e0646c,
    #632; `builtins/array.c`).

Not taken for now ("later", user): no. 11, 20 and 24-29 of the list, and the fixes of
low importance; `doc/upstream-watch.md` lists them.

- Bytecode unchanged, `BC_VERSION` not bumped. The firmwares must be flashed again to
  get these fixes.
- Test: `tests/upstream.test.js` (`qjsx run`, fixture `tests/fixtures/upstream/exports.js`):
  each fix by the JS that showed it, except the ones reached only out of memory; the
  iterator of a dense array (keys, entries, an array that grows, shrinks, has holes
  read through its prototype, becomes sparse while iterated); on a 32-bit device,
  `toReversed` and `ownKeys` with a length of 2^29 + 1, chains of 20000 instead of
  200000 links, the parser fixes left out (no compiler). 23/23 on the PC and on the
  Open Nextion.
- Bellard's tests: 0 failure. Microbench, against the same engine without AA and AB,
  both built by gcc 16.2 (UCRT64), 2 passes: total −0.1 %; `array_for_of` −40 %,
  `local_destruct` / `global_destruct` −10 % (the dense array path); nothing else past
  ±5 %.

## AC. Booleans, '!' and comparisons folded; dead code leaves nothing

2026-12-08, asked by the user (points A to D, then the unused constants of the pool),
after a question on `if (0) { ... }`. QuickJS already removes a test of a LITERAL
(`push_false; if_false l` becomes `goto l`, `push_true; if_false` disappears, and the code
after a `goto` is skipped up to the next label used, `skip_dead_code()`), but R folded
numbers and strings only: `const DEBUG = false; if (DEBUG)`, `if (!DEBUG)` or
`if (LEVEL > 2)` stayed tests run each time, their dead branch in the bytecode.

1. **Booleans** are constants of `fold.c` (`push_true`, `push_false` kept aside; written
   back as such by `fold_emit_value()`).
2. **`!`** is folded on any constant (number, string, boolean), with `JS_ToBool()`.
3. **Comparisons** `< <= > >= == != === !==` between two constants give a boolean,
   computed as the interpreter does on these primitives: `JS_StrictEq()` for `===` /
   `!==`; two strings by their UTF-16 code units (`js_string_compare()`); any other pair
   as numbers (`JS_ToFloat64()`: a string or a boolean converted as `Number()` does).
   No conversion runs code on these primitives. Arithmetic on a boolean, `null`,
   `undefined` and bigints stay left to run time.
4. **Constants of a module** take booleans too, and expressions of them:
   `const VERBOSE = LEVEL > 2;` is a constant.
5. `resolve_labels()` (`qjsx:` comments): a `push_true` / `push_false` followed by `drop`
   is removed, as for an integer (the initialization of a removed boolean constant); the
   code after a `goto` is skipped BEFORE checking whether the `goto` leads to the next
   instruction, so a jump over dead code only (`if (false) { ... }`) is removed too (it
   stayed, 2 bytes).
6. **Unused constants of the pool** (`remove_unused_constants()`, `fold.c`, called by
   `js_create_function()` right after `resolve_labels()`): the instructions of the final
   bytecode that read the pool (`push_const`, `fclosure`, and their 8-bit forms: read with
   `short_opcode_info()`, the short opcodes share their numbers with the temporary ones)
   mark their constant; the others are freed and the pool packed, the operands given
   their new index (only smaller: an 8-bit form still holds it). This removes a function
   declared in a dead branch (compiled before its parent, with its whole bytecode) and an
   operand folded by `fold_constants()` that came from the pool (`"1"` in `1 == "1"`: a
   string that looks like an index has no atom of its own). A removed function keeps its
   record in the sidecar: the debugger never finds it on the device (`MISSING` of
   SET_STOPS, which the proxy ignores), which is right since it never runs.

Not done (to the TODO): a global read only in dead code (`console.log(...)` in
`if (false)`) keeps its closure variable `JS_CLOSURE_GLOBAL` in the module function
(about 13 bytes and a `JSVarRef` at run time): removing it needs every function of the
module, already compiled, renumbered; a function declared in a dead block keeps the
description of its block variable (4 bytes).

- The bytecode format does not change: `BC_VERSION` not bumped. Same bytecode in debug
  and production.
- Measured: `const D = false; if (D) { ... }` 161 -> 56 bytes
  (the module alone), `if (!1) { ... }` 151 -> 56, `if (0) { function helper() ... }`
  133 -> 59.
- Tests: `tests/fold.test.js` 157 (each new fold compared with the same expression at run
  time; dead branches and pool constants by bytecode size), `tests/modconst.test.js` 26
  (boolean constants, `!`, comparisons; `if (DEBUG)` and `if (LEVEL > 2)` leave no
  branch), `tdz` 29, `debuginfo` 24. Bellard's tests: 0 failure. Microbench, against the
  same engine without AC, both built by gcc 16.2, 2 passes: total +0.0 % (4489 / 4490
  ms), nothing past ±5 % but `prop_create` +5.1 % (noise: its bytecode does not change).

## AD. The pause on an exception at the throwing instruction

2026-12-08, found by the review of the debugger (`working_on.md`, point 7). At the
`exception:` label of `JS_CallInternal`, `pc` is already past the instruction that threw;
it was given as is to `js_debug_on_exception()`, which puts it in `sf->cur_pc`, read by
`JS_DebugGetFrame()` as the pc of frame 0. The proxy reads frame 0 of a pause as the
instruction about to run (the last position at or before it, a statement position at that
very pc first), which a breakpoint or a step gives (`pc - 1` there, the opcode). A `throw`
is always the last instruction of its statement: the pause was shown on the next statement
(in `try { ...; throw e; } catch (error)`, on the `catch` line), with the variables of
that place (those of the `try` block no longer visible).

- **Interpreter** (`core/interpreter.c`): `js_debug_on_exception(ctx, sf, pc - 1, ...)`:
  a pc inside the throwing instruction, as `build_backtrace()` reads `cur_pc - 1` for the
  stack of an Error, and as `JSDebugFrame.pc` already said ("somewhere inside the
  throwing instruction for an exception"). No exception reaches that label before the
  first instruction (a value thrown into a generator resumes at its saved pc, and is not
  reported anyway), so `pc - 1` never falls before the bytecode.
- Only the debugger's path (`rt->debug.hook` set); `BC_VERSION` not bumped; no microbench
  (no change without a hook).
- Tests: `tests/proxy.test.js` 42 (a third run, pause on every exception: the pause of
  `failSoftly()` is on its `throw`, the `const` of its `try` block visible, the `catch`
  parameter not; both failed before), `debugger` 77, `cdp` 54, `debug` 45; Bellard's
  tests: 0 failure. The fixture `tests/fixtures/debuggee` gained that `const`.

## AE. Dispatch chosen again after JS code run outside the call opcodes

2026-12-08, found by the review of the debugger (`working_on.md`, point 8). Each frame of
`JS_CallInternal` keeps its dispatch table in a C local (`dispatch`), chosen again only at
`restart`, after the call opcodes, after `debugger;`, after the interrupt polls and after
a stop. Other instructions run JS code in a callee: a getter, a setter or a Proxy trap
(slow paths of the property instructions), `OP_apply` (`f(...args)`), the iterator
instructions (`next()` of an iterator or a generator, `for...of`). A step started in such
a callee (out, over at its end) left a caller without stops of its own on the plain table:
it stopped later, in a further callee or in the caller's caller. Seen with a trace of the
choices (temporary): a caller entered with the plain table, a step out of a getter
stopped at the next breakpoint met, in another function.

- **Interpreter** (`core/interpreter.c`): `REFRESH_AFTER_CALLOUT()`, the choice made again
  when a debugger is attached (`rt->debug.hook`), after 17 sites: the slow paths of
  `get_field` / `get_field2` / `get_length` (`GET_FIELD_INLINE`), `put_field`,
  `get_array_el` / `get_array_el2` (`GET_ARRAY_EL_INLINE`), `get_array_el3`,
  `put_array_el`, `get_ref_value`, `put_ref_value`, `get_super_value`,
  `put_super_value`, and `apply`, `for_in_next`, `for_of_next`, `for_await_of_next`,
  `iterator_get_value_done`, `iterator_next`, `iterator_call`, `iterator_close`. The fast
  paths (a data property found inline, a dense array) do not change.
- **Rejected** (user): every frame on the checked table while a debugger is attached
  (the whole program slower while debugged); the table in the frame (`sf->dispatch`),
  read at each instruction (a cost in production, unmeasured).
- **Left out**: the conversions (`valueOf` / `toString` in an operator), `instanceof`
  (`Symbol.hasInstance`), `in` on a Proxy, `with`: a step out of such a callee can still
  stop late.
- **Cost, without debugger** (the same firmware runs in production): PC microbench,
  3 passes of each alternated, 4481.6 -> 4484.1 ms (+0.06 %, noise). Open Nextion 3.5
  (ESP32-S3), one pass each: total 15 550 -> 15 521 ms; the slow paths
  concerned (getters, setters, spread calls, for...of) +1 to +2 %; `properties` +33 %
  and `closures` -28 %, which the added code cannot cost or save (141 ms over ~24 000
  operations): the place of the interpreter's code in the flash cache moved (firmware
  +1 280 bytes). `BC_VERSION` not bumped.
- Tests: `tests/proxy.test.js` 49 (a fourth run: a step out of a getter, of a function
  called with `...args` and of a generator resumed by `for...of`, each stops at the next
  statement of `readSensor()`, a caller without breakpoints; they fail without AE),
  `debugger` 77, `cdp` 54, `debug` 45; Bellard's tests: 0 failure. The fixture
  `tests/fixtures/debuggee` gained `sensor`, `addAll`, `numbers` and `readSensor`.

## AF. The start of a string read in place, for the debugger

2026-12-08, found by the review of the debugger (`working_on.md`, point 12). The stub sent
a string cut to `maxString()` bytes after `JS_ToCStringLen` had converted the WHOLE string
to UTF-8 (a rope made whole first): a long string cost its full size in RAM during a pause
(none left on a board without PSRAM: the conversion failed and the string was shown
empty), and the cut could fall inside a character.

- **Debug API** (`quickjs-debug.h`, `core/debug.c`): `JS_DebugStringPrefix(ctx, str, buf,
  buf_size, &length, &taken)` writes the start of a string or a rope in UTF-8 into the
  caller's buffer, cut between two characters (a surrogate pair is one character, its
  halves may sit in two pieces of a rope), and gives the length of the string and the
  UTF-16 units written. A rope is read piece by piece (`js_debug_string_piece`: a walk down
  the tree, no recursion nor stack array; the piece last used is kept), nothing is made
  whole, nothing is allocated.
- Only called by the debugger stub; nothing changes when no debugger is attached;
  `BC_VERSION` not bumped.
- Tests: `tests/proxy.test.js` 58 (also against an agent with 4 KB messages); Bellard's
  tests: 0 failure.

## AG. The rethrow of a 'finally' never reported again

2026-12-08, found by the review of the debugger (`working_on.md`, point 15). The engine
remembers ONE value, the last one reported (`rt->debug.reported_exception`), so that a
throw of the same value (unwinding through frames, a `finally` rethrowing it) is not
reported again. When the code of a `finally` clause threw and caught another exception,
that one replaced the remembered value and its catch forgot it: the rethrow at the end of
the clause was reported a second time (`try { thrower(); } finally { try { close(); }
catch (e) {} }`: "boom", the close error, "boom" again).

- **Debug** (`core/debug.c`): `js_debug_on_exception` asks `js_debug_is_finally_rethrow`
  whether the throwing instruction is the rethrow of a `finally` (the `throw` of a rethrow
  handler, after its gosub, or the handler itself for an empty clause; the handlers are
  the targets of the function's OP_catch, a static walk as `js_debug_pc_in_try`): if so
  it is not reported and is remembered again. Relies on the pc of engine change AD
  (inside the throwing instruction).
- Only when a value is thrown with a debugger attached; `BC_VERSION` not bumped.
- Tests: `tests/debug.test.js` 47 (`throughFinallyWithCatch()` of the fixture
  `tests/fixtures/debug/target.js`: "boom" then the JSON error, once each; failed
  before), `debugger` 77, `proxy` 58, `cdp` 54; Bellard's tests: 0 failure.

## AH. A hook may end the program at an exception pause

2026-12-08, with point 23 of `working_on.md` (`process.exit()` typed in the debug console
during a pause). The device agent's hook throws the uncatchable exception of
`process.exit()` again and returns < 0 when the program asked to end during the pause
(the CALL of the evaluation had taken the first one); the interpreter unwinds on a
negative result for the stops, but `js_debug_on_exception` ignored the result, dropped
the hook's exception and put the thrown value back, which kept the uncatchable flag set
by the hook's throw: the program ended only by that side effect.

- **Debug** (`core/debug.c`): when the hook returns < 0 with an exception pending, that
  exception replaces the thrown value; otherwise the thrown value goes on and the
  uncatchable flag is cleared (the thrown value was catchable: an uncatchable one
  returns before the hook).
- Only with a debugger attached; `BC_VERSION` not bumped.
- Tests: `tests/proxy.test.js` 68 (`process.exit(4)` typed during a pause on an exception:
  the program ends, its catch does not run; it passed before AH too, by the side effect
  above), `debug` 47; Bellard's tests: 0 failure.

## AI. Tables of variables read in place

2026-12-10, asked by the user (step 3 of the package executed in place, change S;
option "both tables" of two, the other being the table of variables alone). With S the
bytecode of a package stays in flash, but each function still copied into the JS heap its
table of variables (`vardefs`, 12 bytes an entry) and its table of closure variables
(`closure_var`, 8 bytes): measured on the ESP32-S3 without PSRAM, 35 % and 14 % of the
48.4 KB that the 275 functions of `stdlib/ui` take, the rest
being the header of each function (46 %) and its constants (5 %).

- **Format** (bytecode with fixed atom indexes only, `JS_WRITE_OBJ_FIXED_ATOMS`): after
  the count of locals, the two tables as they lie in memory (`bc_put_tables_in_place`,
  `bytecode/writer.c`), each entry built from zero bytes (its padding is the same in
  every package), at a multiple of `BC_TABLE_ALIGNMENT` (4) bytes from the start of the
  bytecode (zero bytes before them; the header of such a bytecode is
  `BC_FIXED_ATOMS_HEADER_SIZE`, 2 bytes, asserted in `JS_WriteObjectAtoms`). Their
  atoms are the fixed indexes. The format without fixed indexes (the PC, the debugger's
  LOAD_FUNCTION) does not change.
- **Reader** (`bytecode/reader.c`): `bc_get_tables` skips the alignment and the tables;
  with `JS_READ_OBJ_ROM_DATA` and the tables at an aligned address, `vardefs` and
  `closure_var` point there and the block of the function is smaller by their size
  (`JSFunctionBytecode.tables_in_place`); otherwise they are copied into the block.
  Their names are checked (`bc_check_table_atoms`: names of the engine or of the package,
  as `bc_idx_to_atom` checks the others). Nothing writes into these tables once read (the
  interpreter, `core/closures.c` and the debugger only read them); freeing a function
  frees their names, which are constant (no-op).
- **Same layout on the PC and the devices**: the PC writes the image the device reads.
  `JSClosureVar` and `JSBytecodeVarDef` get `JS_GCC_LAYOUT` (GCC on Windows lays bit
  fields out as MSVC otherwise), `_Static_assert` of their sizes (8, 12) and of the
  offsets of their plain fields (`quickjs-internal.h`), and `js_table_layout_is_expected()`
  compares one entry of each, set field by field, with the bytes expected (the bit
  fields): a bytecode with fixed atom indexes is refused by an engine that lays them out
  otherwise (`JS_ReadObjectAtoms`).
- `JS_ComputeMemoryUsage` no longer counts tables read in place (`core/gc.c`).
- **Package** (`host/js`): each `bytecode/*.qbc` is 4-byte aligned in the archive, in
  the full package and in the reduced one (`BYTECODE_ALIGNMENT` of `qjsx:packages`, `align`
  of `writeZip`).
- **`BC_VERSION` 0x46 -> 0x47**: every package must be built again and the firmwares
  flashed again.
- **Speed**: measured before writing it on the ESP32-S3 without PSRAM ("aqua") with a
  throw-away probe that read in flash, where the tables would lie, what closures read of
  them (`tools/bench/closure-bench`: a closure made in a loop, a captured `let` loop
  variable, 600 different closures, callbacks of `map` / `filter`): no cost above the
  noise of the placement of the code (a control reading in RAM moved by as much, both
  ways: ±10-30 %).
- **Measured** (2026-12-10, firmwares built with AI):
  - JS heap on "aqua" (ESP32-S3 without PSRAM, measure option `QJSX_MEMORY_MAP`, after
    `__gc()`): a program importing every name of `stdlib/ui` 175,512 -> 153,608 bytes
    (−21.4 KB, the estimate was ≈ 22 KB); an empty program unchanged (64,936 bytes);
  - JS heap on the Open Nextion (`tools/bench/uibench`, 77 components, read without a
    GC): −15.6 KB (text 467,224 -> 451,272, press 463,120 -> 447,168 bytes);
  - speed on the boards: `uibench` the same (text 28.6-29.0 -> 28.7-29.3 ms an image,
    press 28.8 -> 29.0, scroll 96.4 -> 95.5; the reference of 2026-12-09, before the
    changes of `stdlib/ui` of that evening); `closure-bench` on aqua inside the range
    of three firmwares of before (loopLet, cold, callbacks), `hot` 1692-1976 ->
    1217-1267 ms (placement or AI: not told apart); the thermostat demo on the Open
    Nextion: no difference seen by the user;
  - PC: Bellard's tests pass; microbench against the split engine of before AI +0.4 %
    on the total (3 passes each, within the noise);
  - debugger suites on aqua: debugger 78/78, proxy 68/68 (once a check of
    `tests/proxy.test.js` was fixed: with 8 KB messages the cut of a long string falls
    after an 'é', which the check refused), cdp 62/62.

## AJ. Short decimal integers read without js_atod()

2026-12-10, asked by the user (proposal 1 of the review of `dtoa`; QuickJS's own
"XXX: add fast path for small integers", `dtoa.c`). `js_atod()` reads every number
through big integers, `"42"` included, and its double then goes through the checks of
`JS_NewFloat64` (software floating point calls on a board without a double FPU).

- **Conversions** (`core/conversions.c`): `js_parse_short_int(ctx, digits, count,
  is_neg, &val)` reads at most `JS_SHORT_INT_MAX_DIGITS` (15) decimal digits into an
  `int64_t`, with no floating point computation: an int32 when it fits, else a double,
  exact (15 digits stay below 2^53); `-0` stays a double. More digits: FALSE, the caller
  takes the path of before. `js_atof` calls it for a decimal number without fraction nor
  exponent, after the copy into `buf` (sign, then digits only: the `_` separators are
  gone). It serves `Number(s)`, `+s`, the operators with a string, `parseInt`,
  `parseFloat` and the number literals of the compiler.
- **JSON** (`builtins/json.c`): `json_parse_number` keeps where the integer part starts
  and ends and calls the same function when the number has neither fraction nor exponent.
- Nothing else changes: a number with a fraction, an exponent, a prefix (`0x`...), a
  `BigInt` suffix or more than 15 digits is read as before. `BC_VERSION` not bumped.
- **Measured** (PC, Bellard's microbench, 3 passes of each alternated, against the engine
  just before AJ): `string_to_int` 65.9 -> 44.3 ns (−33 %), `string_to_float` 89.9 ->
  90.9 ns (+1.2 %, within the noise), total 4494.4 -> 4462.9 ms (−0.7 %).
- **Measured on the Open Nextion** (ESP32-S3, firmware of before AJ then with AJ, a
  throw-away program, 3 passes each, 5000 conversions a test): `Number` of integers
  55-56 -> 36-37 ms, `parseInt` 52-53 -> 35 ms, `JSON.parse` of an array of integers
  36-37 -> 19-20 ms; controls: an empty loop 16 -> 16-17 ms, but `Number` of decimals
  (`"1234.5"`, a path AJ does not change) 95-117 -> 146-153 ms. Told apart with a
  control firmware, AJ compiled with a limit of 0 digits (the same code, never taken;
  224 bytes smaller): integers back to 55-56 ms, decimals 69-71 ms; the firmware with
  AJ built again: decimals 149-150 ms. The path of the decimals is the same in the
  three firmwares: the placement of the code in the flash cache, not AJ (here 70 to
  150 ms for the same code, more than the ±10-30 % seen before).
- **Measured on "aqua"** (ESP32-S3 without PSRAM, the same program, its firmware of
  before AJ, then the normal firmware with AJ and AK): `Number` of integers 47-48 ->
  29-30 ms (−38 %), `parseInt` 44-46 -> 27-28 ms, `JSON.parse` 33-34 -> 16-17 ms
  (−50 %); controls unchanged (decimals 60-61 ms, empty loop 11 ms).
- Tests: `tests/numbers.test.js` 46 (Node's values around the limits: int32, 15 / 16
  digits, -0, the strings that keep the path of before, `JSON.parse`); Bellard's tests:
  0 failure.

## AK. What only served to load the modules freed once a package has started

2026-12-10, asked by the user (cost of a module in RAM, compared with gluing the
modules of a library into one). Once linked and evaluated, a module keeps the tables that
only served to link it, and the main module the promise of its evaluation. A package can
import nothing later (`import()` is refused when it is built), so nothing reads them
again.

- **Modules** (`core/modules.c`): `js_free_module_tables()` frees the tables of requested
  modules, exports (with their reference to the exported variable), star exports, imports
  and async parents, and leaves them empty; `js_free_module_def` calls it (the same code
  as before, moved). `JS_ReleaseModuleLoadData(ctx)` (`quickjs.h`) calls it for every
  module evaluated to its end, and frees the promise of the evaluation and its two
  resolving functions. A module still evaluating (top-level await) or that failed keeps
  everything. The module function stays: the debugger finds the functions of a module
  through it.
- **Runtime** (`common/runtime/program.cpp`): `startPackage()` calls it once the main
  module is evaluated. Never for a program run from its sources (`qjsx run script.js`),
  nor in the tool, whose own modules use `import()`.
- **Limits**: after it, a new module cannot import these modules, and the namespace of
  one of them, if not made yet (it is made when an `import * as` is linked), would come
  out empty. The debugger's evaluations are scripts, never modules: not concerned.
- The fields of `JSModuleDef` used only while loading (order of linking, async state,
  ≈ 80 bytes a module) stay: freeing them means moving them out of the structure, about
  80 places of the code of `core/modules.c`. Not done.
- `BC_VERSION` not bumped.
- **Measured** (Open Nextion, firmware with the measure option `QJSX_MEMORY_MAP`, a
  program importing every name of `stdlib/ui`, after `__gc()`, at the end of the main
  module and once started, two runs each the same): memory used 106,069 -> 102,897
  bytes (−3.1 KB; estimated 2.6 KB for the 8 modules of `stdlib/ui`, the rest from the
  other modules of the program and the promise); `jsHeap` (blocks of the allocator)
  216,600 -> 212,496 (−4.0 KB: a block is freed). With `stdlib/ui` glued into one module
  by hand (a throw-away trial): 101,683 -> 99,863 (−1.8 KB); both together: −6.2 KB of
  memory used against today.
- **Measured on "aqua"** (ESP32-S3 without PSRAM, firmware with AJ, AK and the measure
  option, packages installed in flash, the same program as above): `stdlib/ui` in 8
  modules 106,127 -> 102,955 bytes used once started, `jsHeap` 153,624 -> 153,256; glued
  into one module by `qjsx mklib`: 101,728 -> 99,908 used, `jsHeap` 146,864 -> 146,416.
  Against before AK with `stdlib/ui` in parts (153,624, the 153,608 measured after AI):
  −7.2 KB of `jsHeap` on this board, whose allocator takes smaller blocks.
- Tests: `tests/fixtures/modules` (run-tests.sh: the package, linked by `import * as`,
  `export *`, a renamed re-export, a cycle and a top-level await, runs like the
  sources; also with the Debug build: no object left at the end); the Release suite
  passes; Bellard's tests: 0 failure; microbench +0.4 % (noise: AK is never called
  there).

## AL. The division of two integers without a double when it falls exact

2026-12-10, asked by the user (first lead of the goal "interpreter 15 % faster",
TODO.md: work removed, no bytecode change). `OP_div` of two integers divided them as
`double`, then `JS_NewFloat64` checked whether the result fits an int32 (two
comparisons, a conversion to an integer and back, a comparison of the bits): software
calls on a chip whose FPU has single precision only (ESP32-S3, ESP32-P4), for `12 / 4`
as for `1 / 3`.

- **Interpreter** (`core/interpreter.c`, `OP_div`): three cases whose result is not an
  int32 are told apart first: a zero divisor (`Infinity`, `NaN`), `INT32_MIN / -1`
  (2^31; the C division traps), 0 divided by a negative (`-0`). Otherwise the quotient
  is computed with integers and multiplied back: when it gives the dividend, the
  division is exact and the quotient is the result. One division, not a remainder and
  a quotient (two instructions on Xtensa).
- **The other divisions** (not exact, or one of the three cases) are divided as `double`
  as before, but made with `__JS_NewFloat64`: their result is never an int32, so the
  checks of `JS_NewFloat64` are left out. This makes them faster than before AL on a
  board.
- An operand that is not an integer takes the path of before (`binary_arith_slow`).
  `OP_mod` is unchanged (a negative dividend still takes the slow path: to do after,
  measured apart, user). `BC_VERSION` not bumped.
- **Measured on the Open Nextion** (ESP32-S3, `tools/bench/div-bench`, 200,000
  divisions a test, three rounds the same to the millisecond; firmware of before AL,
  then the final AL): exact divisions 806 -> 236 ms, their control (the same loop
  without the division) 184 -> 186 ms, so 3.1 -> 0.25 µs a division (×12); divisions
  that do not fall exact 859 -> 750 ms, control 223 -> 227 ms, so 3.2 -> 2.6 µs. A first
  version (remainder then quotient, `JS_NewFloat64` kept) gave 251 and 883 ms: the
  second check costs more than the one it saved.
- **Measured on the PC** (`div-bench` with 20,000,000 divisions, two passes of each
  build alternated): exact divisions 224 -> 240 ms, divisions that do not fall exact
  247 -> 268 ms, their controls +5 ms: about +0.5 and +1 ns a division. The `double`
  division of the PC is as fast as the integer one; the PC is not the target of AL.
- Tests: `tests/numbers.test.js` (24 divisions: exact, not exact, negatives, the three
  cases, operands that are not integers; the operands go through a function, else the
  compiler computes the division itself); Bellard's tests: 0 failure; microbench (3
  passes of each alternated, it has no division test) total 4456.6 -> 4449.9 ms
  (−0.2 %, noise).

## AM. The remainder of two integers with a negative operand

2026-12-10, asked by the user (second lead of the goal "interpreter 15 % faster",
measured apart from AL). `OP_mod` of two integers took its fast path only for a
dividend >= 0 and a divisor > 0; any negative operand went to `js_binary_arith_slow`,
which converts both operands again and calls `fmod()` on doubles (software calls on a
chip whose FPU has single precision only), then the checks of `JS_NewFloat64`.

- **Interpreter** (`core/interpreter.c`, `OP_mod`): the C remainder has the sign of the
  dividend, as the JS one; only a zero remainder of a negative dividend differs (`-0`
  in JS), made with `__JS_NewFloat64(-0.0)`. Two cases keep the slow path: a zero
  divisor (`NaN`) and `INT32_MIN % -1` (the C remainder traps; `-0` in JS).
- An operand that is not an integer takes the path of before. `BC_VERSION` not bumped.
- **Measured on the Open Nextion** (ESP32-S3, `tools/bench/div-bench`, 200,000
  remainders a test, three rounds the same to the millisecond; firmware with AL, then
  with AM): negative dividend 892 -> 226 ms, its control (the same loop without the
  remainder) 183 -> 184 ms, so 3.5 -> 0.21 µs a remainder (×17); positive dividend
  226 -> 226 ms; the divisions of AL unchanged (236 and 751-753 ms).
- **Measured on the PC** (`div-bench` with 20,000,000 remainders, two passes of each
  build alternated): negative dividend about 840 -> 220 ms (33 -> 2.5 ns a remainder
  above the control), positive dividend 200 -> 213 ms (+0.6 ns: one test more).
- Tests: `tests/numbers.test.js` (18 remainders: positive and negative operands, the
  `-0` results, `INT32_MIN`, a zero divisor, operands that are not integers);
  Bellard's tests: 0 failure; microbench (3 passes of each alternated, no remainder of
  a negative there) total 4440.9 -> 4459.2 ms with passes 1 and 3 (+0.4 %, noise); the
  second pass of the engine of before gave 4325.9: a few tests (`prop_write`,
  `prop_update`, `array_pop`) take one of two levels from one run to the next with the
  same binary (`prop_write` 6.79 or 7.62 ns), before AL as after AM.

## AN. The opcodes executed, counted (measure)

2026-12-10, asked by the user (goal "interpreter 15 % faster": choose the next leads
on what programs execute). Only in a measure build: `QJSX_OPCODE_STATS`, set on the PC
by `premake5 gmake --cc=gcc --shell=posix --opcode-stats` (folders of its own:
`build/stats`, executables in `bin/stats/<config>`); never in a firmware nor in the
usual tool.

- **Interpreter** (`core/interpreter.c`): `SWITCH()` calls `COUNT_OPCODE()` before each
  instruction: +1 for the opcode, +1 for the pair it makes with the previous opcode of
  the same frame (a local of `JS_CallInternal`, so a call and its return make no false
  pair). Nothing is counted until the runtime starts counting.
- **API** (`quickjs.h`): `JS_StartOpcodeStats()` (tables allocated with `calloc`,
  outside the JS heap, cleared at each start), `JS_GetOpcodeStats()`,
  `JS_GetOpcodeName()` (the `DEF` entries of `quickjs-opcode.h`: the numbers of the
  final bytecode). The runtime keeps the tables (`JSRuntime.opcode_counts`,
  `opcode_pair_counts`); `JS_FreeRuntime` frees them through `js_free_opcode_stats()`
  (`free()` is forbidden in `core/runtime.c`). The tables belong to one runtime: the
  JS of the twin itself is not counted.
- **Global** `__opcodeStats("start" | "read")` (`common/runtime/modules/globals.cpp`):
  "read" gives a text, `opcodes <total>`, one line `<count> <name>` per opcode, then
  `pairs <total>` and the 60 most frequent pairs. `tools/bench/uibench` calls it when it
  exists (from 3 s to 13 s, with the number of images of that time).
- **First counts** (the twin of the Open Nextion, `uibench` in its three cases, by
  image, and a copy of the thermostat demo, by second): `set_loc_uninitialized` is the
  first or second opcode everywhere (8.0, 8.2, 6.9 and 5.2 % of the instructions), and
  `set_loc_uninitialized set_loc_uninitialized` the first pair (5.8, 6.0, 4.9 and 3.0 %
  of the pairs): the `let` / `const` of a scope put in their temporal dead zone at its
  entry, even when change N proved that no access can come before the initialization
  (Bellard's "XXX: should check if variable can be used before initialization",
  `resolve_labels()`). Then `get_field` (7 to 8.5 % in `uibench`) with its pairs
  `get_arg0 get_field`, `get_arg1 get_field`, `get_loc0 get_field` (4 to 6 % of the
  pairs together), and `get_private_field` (2.2 to 2.7 %: the `#` fields of
  `stdlib/ui`), which has no fast path in the interpreter.

## AO. No dead zone mark for a variable nothing can see in it

2026-12-10, asked by the user (third lead of the goal "interpreter 15 % faster", found
by the counts of AN). `resolve_variables()` turns the entry of each scope into one
`OP_set_loc_uninitialized` per `let` / `const` / `class` of the scope, run at each call
of a function and at each turn of a loop for a block. The mark only serves the
instructions that check it; change N already turns most checks into plain accesses, so
for most variables nothing reads the mark any more (Bellard's "XXX: should check if
variable can be used before initialization").

- **Compiler** (`compiler/tdz.c`, `tdz_remove_useless_marks()`, after the rewrite of N):
  a variable loses its marks when no instruction of the function touches it but its
  marks, `OP_get_loc`, `OP_put_loc` and `OP_set_loc` (no check left, also in the code
  the scan did not reach; no `OP_make_loc_ref`, no `OP_close_loc`), when no closure
  captures it (a closure reads it with `OP_get_var_ref_check`) and when it is not
  `this` of a derived class constructor. Functions calling `eval()` directly are not
  analysed (as for N). The code is copied without those marks, the labels moving with
  it as in `compiler/fold.c` (`label_slots[].pos2`).
- **Change N corrected**: its scan looked for `OP_enter_scope`, which
  `resolve_variables()` has already expanded at that point (the comment of N said
  `resolve_labels()`); it now reads `OP_set_loc_uninitialized`. Its results were right
  before too: every local starts uninitialized for the scan, and a loop meets at a
  label before its block, so a variable initialized on a previous turn was never taken
  for initialized at the entry of the block.
- **What changes for a program**: nothing. The interpreter starts every local at
  `undefined`; in the block of a loop the value of the previous turn stays until the
  first write of the turn (it is freed then instead of at the entry of the block).
- **What changes for the debugger** (accepted by the user): such a variable shows
  `undefined`, or its value of the previous turn, before its declaration, instead of
  "uninitialized", and an evaluation reads that value. A variable captured by a
  closure, or read before its declaration on some path, keeps its mark. Tests changed
  accordingly: `tests/debug.test.js` ('doubled'), `tests/debugger.test.js` and
  `tests/proxy.test.js` ('result'); the fixture `tests/fixtures/debug/target.js` makes
  `later` captured (same line), so the display of a variable in its dead zone stays
  tested.
- **Bytecode**: no new opcode, format unchanged, `BC_VERSION` not bumped; a package
  built before keeps its marks (valid, only slower). The firmwares do not change (the
  compiler runs on the PC).
- **Counted** (AN, the twin of the Open Nextion): no `OP_set_loc_uninitialized` left in
  `uibench` nor in the thermostat; instructions executed by image 13,848 -> 12,749
  (`text`, −7.9 %), 15,732 -> 14,434 (`press`, −8.3 %), 45,105 -> 41,989 (`scroll`,
  −6.9 %); thermostat by second 26,601 -> 25,218 (−5.2 %). A small test of two
  functions: 81,011 -> 74,010 (−8.6 %).
- **Measured on the Open Nextion** (the same firmware, `uibench` built by the tool of
  before and by the new one, installed in flash, alternated twice, reports of 2 s):
  `scroll` 95.4 -> 93.4 ms an image (−2.1 %; `show()` the same, 31.8 ms: the JS part
  63.6 -> 61.6 ms, −3.1 %), `text` 28.5 -> 27.9 ms (−2.0 %; JS part −2.7 %). Package
  841,849 -> 835,441 bytes.
- Tests: `tests/tdz.test.js` 35 (6 new: `typeof` and a direct `eval()` before the
  declaration, a function of a loop's block called before it on the second turn, `let
  x;` undefined again on each turn, a const object and a class made on each turn); the
  Release suite passes; Bellard's tests: 0 failure; microbench (3 passes of each
  alternated; its code uses `var`, nothing to remove) total 4453.1 -> 4462.0 ms (+0.2 %,
  noise).

## AP. Fused opcodes: the test of an index loop, a comparison then a jump

2026-12-11, asked by the user (goal "interpreter 15 % faster", after the trials of
fused opcodes in a throwaway copy of the engine). Two sequences of the final bytecode
of a function become one instruction each, of the same size:

- `loop_lt_length` (6 bytes) for `get_locI` + `get_locA` or `get_argA` + `get_length` +
  `lt` + `if_false8`: the test of `for (let i = 0; i < list.length; i++)`. The two
  variables are read where they are, without a copy on the stack (no reference count
  changed); an array's length is read in its first property; anything else (a string,
  an object with a `length`, a getter) goes through what the five instructions did.
  Operands: the index variable (u8), the source (u8, bit 7 for an argument), the jump
  (i16, counted from the end of the instruction), one unused byte.
- `cmp_jf8` (3 bytes) for `lt` / `lte` / `gt` / `gte` / `eq` / `neq` / `strict_eq` /
  `strict_neq` + `if_false8`: operands the comparison opcode and the offset of
  `if_false8`, left where it was. Two integers are compared without a jump: their order
  (-1, 0, 1) picks one bit of a mask per comparison; anything else goes through the
  comparison's own slow path.
- **Compiler** (`compiler/fuse.c`, `fuse_opcodes()`, called by `js_create_function()`
  last, after `compute_stack_size()`, which only follows the jumps it knows; the
  fused code never needs more stack): a sequence is left as it is when a jump lands
  inside it or when a debugger stop (statement or return position) lies inside it; a
  function with a `with` instruction is left whole. Since nothing changes size, the
  jumps, the catch offsets and the debug positions stay right.
- **Interpreter** (`core/interpreter.c`): two handlers. Measured on the PC in the
  trial: written with a `switch` on the comparison and `if (!res) pc += off - 1;`
  before one `BREAK`, `cmp_jf8` made a loop 27 % SLOWER: the `switch` is a jump through
  a table shared by every comparison, badly predicted when `>` and `<` alternate, and
  GCC computed the next pc without a branch (`cmove`), which the processor of a PC can
  no longer predict. The mask and a `BREAK` in each branch remove both; the code
  carries comments so that nobody writes it back the simple way.
- **Bytecode**: two new opcodes at the end of the list (the numbers of the others do
  not move), `BC_VERSION` 0x47 -> 0x48. The firmwares must be flashed again.
- **Measured in the trial** (Open Nextion, ESP32-S3, 16 KB cache, PSRAM 40 MHz; the same
  copy without fusion as control): a sensor loop over 1,000 samples 3,120 -> 2,570 us
  (both opcodes), a search in an array 1,520 -> 1,070 us; `uibench` within the noise of
  the placement of the code (about 10 %). On the PC, the engine of the repository: the
  sensor loop 22.8 -> 18.2 us, the search 12.0 -> 7.8 us, two nested loops 163 -> 152 us.
- **Measured with the repository's engine** (2026-12-11, firmwares of the repository
  before and after AP, the same benches; before = the measures of the same morning):

  | | Open Nextion (32 KB cache) | aqua (16 KB cache, no PSRAM) |
  |---|---:|---:|
  | sensor loop (`process`, us) | 3,080 -> 2,590 (-16 %) | 3,100 -> 2,605 (-16 %) |
  | search in an array (us) | 1,530 -> 1,060 (-31 %) | 1,530 -> 1,060 (-31 %) |
  | two nested loops (us) | 19,750 -> 19,400 (-2 %) | 20,250 -> 19,870 (-2 %) |
  | `uibench` `text` / `scroll` (ms) | 13.3 / 50.0 -> 13.7 / 50.4 (noise) | no screen |

  The Teensy 4.0 (Cortex-M7, which predicts branches): the same firmware, the benches
  compiled without the pass and with it, alternated twice: the sensor loop 950 -> 790 us
  (-17 %), the search 470 -> 335 us (-29 %), the two nested loops 6,500 -> 6,300 us
  (-3 %).

- Not done (trial only): the read of a property of a variable without a copy
  (`get_loc_field`) and `this.#x` in one instruction; their gains were within the
  noise of the placement of the code.
- Test: `tests/fused.test.js` (arrays, strings, objects with a `length`, getters that
  throw, NaN, -0, loose equality, an array growing inside its loop).

## AQ. Number to text without the 64-bit division routine

2026-12-11, asked by the user (`String(21.5)` took 28 us on the Teensy 4.0; its native
profile: 37 % in `__udivmoddi4` and 4 % in `__aeabi_uldivmod`, the 64-bit division of
libgcc, written in software on the 32-bit boards). `dtoa.c` only; the text produced
does not change, nor the bytecode.

- **Trailing zeros** (`js_dtoa()`, free format): Bellard writes the number with 17
  digits, then removes the trailing zeros with `mant % radix` and `mant /= radix` on a
  64-bit value: one call of the routine per zero, 15 for 21.5. In base 10 they are now
  removed by `divide_by_10_if_exact()`: an even number is halved, then multiplied by the
  inverse of 5 modulo 2^64 (exact division by multiplication, Granlund and Montgomery):
  the multiples of 5 land on 0..UINT64_MAX / 5 (each 5 * k on k), every other number
  above, which is the test. The other radixes keep the loop.
- **`mp_div1()`** (the digits written 9 at a time, by divisions by 10^9): while the
  remainder is zero (the leading limb, and every limb of a value below 2^32) the
  division fits in 32 bits and is done by the CPU instead of the routine.
- **Checked**: a program comparing the new `js_dtoa()` with the original one (both
  compiled on the PC, where the limbs are also 32 bits): 446 million conversions
  (`String`, `toPrecision`, `toFixed`, `toExponential`, `toString(2..36)`) of 300
  million doubles: random ones, `k / 10^j` and their neighbours, near the powers of
  10, plus edge cases: no difference. QuickJS's own tests pass.
- **Measured** (the same benches before and after, us per conversion):

  | | Teensy 4.0 | Open Nextion (ESP32-S3) |
  |---|---:|---:|
  | `String(21.5)` | 28 -> 5.5 (-80 %) | 26 -> 12.5 (-52 %) |
  | `String(0.1)` | 33.5 -> 6.75 (-80 %) | 31.5 -> 18.5 (-41 %) |
  | `String(1013.25)` | 28.5 -> 6.5 (-77 %) | 27 -> 16 (-41 %) |
  | `String(3.14159)` | 34.5 -> 7.75 (-78 %) | 30.5 -> 19.5 (-36 %) |
  | `String(1/3)` | 29 -> 11 (-62 %) | 25 -> 22 (-12 %) |
  | `toPrecision(3)` | 8.5 -> 3.5 | 9.5 -> 9 |
  | `toFixed(1)`, integers | unchanged | unchanged |

  The ESP32-S3 gains less: it computes the doubles in software, and those operations
  are most of what remains. On the PC (x86-64, `js_dtoa()` alone, the original and the
  new one in one program): `String(21.5)` 125 -> 56 ns (-56 %), `String(0.1)` 182 ->
  109 ns (-40 %), `String(1/3)` 166 -> 149 ns (-10 %); integers, `toPrecision` and
  `toFixed` unchanged.
- Not done: a shortcut for the numbers with few decimals (one trial at J decimals
  checked by a division, see `doc/decisions.md`, "Number to text"), agreed in
  principle, not written.

## Limits and items not done

- **"Uncaught" prediction**: done statically (section M), not with the planned
  `sf->call_sp`. A throw in a promise callback (`then`) is predicted uncaught although it
  becomes a rejection.
- **Refresh of the table.** A frame that called a getter, a `valueOf` or a
  native callback only changes table at its next call, backward jump or return. A "step
  out" from a getter can therefore stop a little further than expected.
- **`this`** is visible only if the function uses `this`: QuickJS then creates a local
  variable `this` only in that case. Elsewhere, the debugger cannot display it.
- **Only modules are found** by `JS_DebugSetStops`. The packages contain only
  modules.
- **Stepping.** The "over" / "out" filtering is in the stub: a "step over" of a long
  call calls the hook at each statement of the callee, if the callee has its statement starts
  set. A filter by frame depth in the engine will come if it is too slow.
- **Identity of exceptions.** Two cases where an exception is not reported:
  - `throw` of a primitive value identical to the previous one not yet forgotten;
  - a `finally` that swallows the exception with `return`, then the same value rethrown later.
- **`return` of the hook at -1**: not tested.
- **Warnings.**
  - In Release, `array.c`, `interpreter.c`, `properties.c` and `runtime.c` give
    "unused variable" warnings. They also exist in the unmodified split: they are
    variables that are only used in `assert`s, removed by `NDEBUG`. They do not come
    from these changes.
  - `-Wmaybe-uninitialized` in `common/jsbind/jsbind_class.h:192`, for a `bool` argument (seen
    when compiling `debug_module.cpp`). Probable false positive, not fixed.

## Performance

Measurements of 2026-11-10:
- Bellard's `tests/microbench.js`, 3 passes per version, same method as
  [quickjs-split-perf.md](quickjs-split-perf.md);
- `qjs` built with the original engine and with the split and modified engine;
- no debugger attached;
- the times are ns per operation: a negative difference means faster than the original.

| Version of the split | Original total | Split total | Difference |
|---|---:|---:|---:|
| split only (before these changes, quickjs-split-perf.md) | — | — | −3.8% |
| + A, B, C and two dispatch tables | 4,645.6 | 4,455.6 | −4.1% |
| + positions (E), final version | 4,665.4 | 4,546.3 | −2.6% |
| + activation number of the frames (L), 2026-11-11 | 4,637.7 | 4,485.8 | −3.3% |
| + temporal dead zone checks removed (N), 2026-11-12 | 4,642.8 | 4,449.0 | −4.2% |
| + names in read-only memory (P), 2026-11-13 | 4,641.7 | 4,571.0 | −1.5% |
| + constant folding, constants of a module (R), 2026-11-16 | 4,638.5 | 4,532.7 | −2.3% |
| + the await without allocation, `await f()` without promise (V), 2026-11-17 | 4,636.6 | 4,451.6 | −4.0% |

- The final version costs about 2% more than the version without markers. Part of this
  difference stays within the noise from one pass to the next: `regexp_replace`, purely in C,
  varies by ±10%.
- Bellard's tests (`test_closure`, `test_language`, `test_builtin`, `test_loop`,
  `test_bigint`, `test_cyclic_import`, `test_worker`) pass with the modified engine.
- Full tables: `C:\temp\qjs-engine-test\bench-table-dispatch.md` and
  `bench-table-final.md`.

## Files touched

| File | Changes |
|---|---|
| `quickjs-debug.h` (new) | public API of the debugger and of the collection |
| `quickjs-internal.h` | `filename`, `function_number`, bitmaps in `JSFunctionBytecode`; `JSDebugState`; `js_debug_frame_has_stops`; `BC_VERSION` |
| `quickjs-opcode.h` | `OP_debugger` |
| `quickjs.h` | `JS_EVAL_FLAG_NO_RESOLVE` (G); `JS_EVAL_FLAG_NO_DYNAMIC_IMPORT`, `JS_GetModuleRequestCount`, `JS_GetModuleRequestName` (J); `JS_GetBytecodeVersion` (K) |
| `bytecode/reader.c` (also) | `JS_GetBytecodeVersion` (K) |
| `quickjs-debug.h`, `quickjs-internal.h`, `compiler/debug-info.c`, `compiler/parser-expr.c` (also) | compile warnings (K) |
| `compiler/eval.c` | no resolution of the imports with `JS_EVAL_FLAG_NO_RESOLVE` (G); `no_dynamic_import` (J) |
| `compiler/parser-expr.c` (also) | refusal of `import()` (J) |
| `core/modules.c` (also) | reading the imports of a module (J) |
| `core/debug.c` (new) | hook, stops, frames, slots, exceptions |
| `core/core.h` | `js_debug_*` prototypes |
| `core/interpreter.c` | two tables, `debug_check`, `OP_debugger`, refreshes, exception reporting |
| `core/errors.c` | `filename`; `JS_GetException` forgets the reported exception |
| `core/runtime.c` | initialization and release of `reported_exception`; `JS_NewContext` without eval with `QJSX_NO_COMPILER` (H) |
| `core/gc.c`, `core/iteration.c`, `core/modules.c` | `filename` outside debug; release of the bitmaps |
| `bytecode/reader.c`, `bytecode/writer.c` | `filename` and `function_number` serialized |
| `compiler/compiler.h` | scopes with source range, kind of the `OP_line_num`, collection fields |
| `compiler/debug-info.c` (new) | recording of the positions, collection |
| `compiler/emitter.c` | `emit_debug_pos`, ranges of the scopes |
| `compiler/parser-*.c` | position markers, `OP_debugger`, `emit_return` with position, end of functions |
| `compiler/resolve-labels.c` | tail calls, recording, `code_match` / `find_jump_target` / `skip_dead_code` |
| `compiler/finalize.c` | function number, call of the collection, `filename` |
| `compiler/funcdef.c` | scope 0, release of the positions |
| `builtins/date.c` | `getTimezoneOffset` without `tm_gmtoff` with newlib (I) |
| `core/runtime.c` (also) | `js_def_malloc_usable_size` returns 0 with newlib (I) |
| `quickjs-internal.h`, `quickjs-debug.h`, `core/debug.c`, `core/interpreter.c`, `core/closures.c` (also) | activation number of the frames, `is_async`, async frames seen as bytecode (L) |
| `quickjs-debug.h`, `core/debug.c`, `core/core.h`, `core/interpreter.c` (also) | prediction of uncaught exceptions, `JSDebugEvent.uncaught` (M) |
| `compiler/tdz.c` (new), `compiler/compiler.h`, `compiler/finalize.c`, `compiler/resolve-labels.c`, `compiler/debug-info.c` (also) | temporal dead zone checks removed where useless; `set_x` fusion not across a stop position (N) |
| `builtins/math.c`, `quickjs.h` (also) | `JS_SetRandomSeed` (O) |
| `quickjs.h`, `quickjs-internal.h`, `core/atoms.c`, `core/runtime.c`, `core/gc.c` (also), `core/rom-atoms.h` and `core/rom-atoms.c` (new, generated) | names in read-only memory, immortal reference count (P) |
| `core/package-atoms.c` (new), `quickjs.h`, `quickjs-internal.h`, `core/atoms.c`, `bytecode/reader.c`, `bytecode/writer.c` (also) | names of a package, bytecode with fixed atom indexes read in place, `JSString` layout, `BC_VERSION` 0x46 (S) |
| `compiler/fold.c` (new), `compiler/compiler.h`, `compiler/finalize.c`, `compiler/funcdef.c`, `compiler/resolve-vars.c`, `compiler/resolve-labels.c`, `compiler/debug-info.c`, `quickjs-debug.h` (also) | constant folding, constants of a module replaced by their value (R) |
| `quickjs-internal.h`, `core/runtime.c` (also) | arenas of the allocator tuned for a small heap, arenas kept (Q); `quickjs.h`, `quickjs-internal.h`, `core/runtime.c`: measure of the block sizes (`QJSX_ALLOC_HISTOGRAM`) and map of the arenas (`QJSX_MEMORY_MAP`); `core/gc.c`, `core/interpreter.c`: functions called (`QJSX_MEMORY_MAP`) |
| `core/runtime.c` (also) | `js_next_gc_threshold`, GC threshold capped by the memory limit (T) |
| `quickjs.h`, `core/errors.c`, `quickjs-debug.h`, `core/debug.c` (also) | `JS_RequestInterrupt`, `JS_DebugSampleStack` (U) |
| `quickjs-internal.h`, `builtins/promise.c`, `builtins/builtins.h`, `core/generators.c`, `core/core.h`, `core/gc.c`, `core/runtime.c`, `core/interpreter.c` (also) | the await kept in the state of an async function, `await f()` without promise (V) |
| `quickjs-internal.h`, `core/generators.c`, `core/core.h`, `core/runtime.c` (also) | stock of states of async functions (X) |
| `compiler/outline.c` (new), `quickjs-debug.h`, `quickjs-internal.h`, `compiler/compiler.h`, `compiler/eval.c`, `compiler/emitter.c`, `compiler/parser-func.c`, `compiler/parser-expr.c`, `compiler/parser-module.c`, `compiler/debug-info.c` (also) | outline of a module: statements, names declared and used, imports, exports (W) |
| `quickjs-debug.h`, `compiler/outline.c`, `compiler/compiler.h`, `compiler/parser-module.c` (also) | requests of a module in the outline: import attributes and position (Y) |
| `bytecode/reader.c`, `bytecode/writer.c` (also) | a truncated opcode refused before its operand is read (Z) |
| `builtins/bigint.c` | `BigInt.asUintN` / `asIntN` rewritten: a negative value at a wide width (AA) |
| `compiler/fold.c`, `compiler/resolve-labels.c`, `compiler/finalize.c`, `compiler/compiler.h` (also) | booleans, `!` and comparisons folded, boolean constants of a module, jump over dead code removed, unused constants of the pool removed (AC) |
| `core/runtime.c`, `core/core.h`, `core/properties.c`, `core/iteration.c`, `core/errors.c`, `core/strings.c`, `core/bigint-arith.c`, `builtins/array.c`, `builtins/json.c`, `builtins/promise.c`, `builtins/proxy.c`, `builtins/regexp.c`, `builtins/typedarray.c`, `compiler/parser-expr.c`, `compiler/parser-class.c`, `libregexp.c`, `libunicode.c`, `quickjs-internal.h` (also) | fixes taken from upstream QuickJS and PrimJS; dense array path of the array iterator (AB) |
| `core/interpreter.c` (also) | the pc of the throwing instruction given to the debugger (AD) |
| `core/interpreter.c` (also) | dispatch chosen again after JS code run by other instructions than the calls (AE) |
| `quickjs-debug.h`, `core/debug.c` (also) | `JS_DebugStringPrefix`, the start of a string read in place (AF) |
| `core/debug.c` (also) | the rethrow of a `finally` never reported again (AG) |
| `core/debug.c` (also) | a hook may end the program at an exception pause (AH) |
| `quickjs-internal.h`, `bytecode/writer.c`, `bytecode/reader.c`, `core/gc.c` (also) | tables of variables read in place, same layout on the PC and the devices, `BC_VERSION` 0x47 (AI) |
| `core/conversions.c`, `core/core.h`, `builtins/json.c` (also) | short decimal integers read without `js_atod()` (AJ) |
| `core/modules.c`, `quickjs.h` (also) | the tables of the modules and the promise of their evaluation freed once a package has started (AK) |
| `core/interpreter.c` (also) | the division of two integers without a double when it falls exact (AL) |
| `core/interpreter.c` (also) | the remainder of two integers with a negative operand without the slow path (AM) |
| `core/interpreter.c`, `core/runtime.c`, `core/core.h`, `quickjs.h`, `quickjs-internal.h` (also) | the opcodes executed, counted in a measure build `QJSX_OPCODE_STATS` (AN) |
| `compiler/tdz.c`, `compiler/resolve-labels.c` (also) | no dead zone mark for a variable nothing can see in it (AO) |
| `compiler/fuse.c` (new), `compiler/finalize.c`, `compiler/compiler.h`, `core/interpreter.c`, `quickjs-opcode.h`, `quickjs-internal.h` (also) | fused opcodes `loop_lt_length` and `cmp_jf8`, `BC_VERSION` 0x48 (AP) |
| `dtoa.c` (also) | number to text without the 64-bit division routine: trailing zeros, `mp_div1()` (AQ) |
