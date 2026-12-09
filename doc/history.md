# History of fixed defects

A fixed defect leaves `known-bugs.md` and arrives here, with what was done. The most recent
one comes first. The section "Measures and findings" at the end keeps the results of
measurements that changed no code but settle a question.

## 2026-12-09

### "cannot store a package of this size" when the slot was in use

Found by the review of the debugger and the agent (`working_on.md`, point 27). A board
runs the installed package in place from one of its two flash slots; an upload writes the
other one, and is refused when that slot is the one the program still runs from: a
program running, a `qjsx deploy --no-run` (another package installed, the program still
running from its slot), then a second deploy. `beginUpload()` returned only false, and the
agent said "cannot store a package of this size" for every cause (too large, slot in use,
flash erase failed). Done: `Storage::beginUpload()` returns an `UploadStart` (`Ready`,
`DoesNotFit`, `InUse`, `Failed`; `common/agent/agent.h`), set by the five storages (RAM,
desktop, ESP32, `ports/freertos/slot_storage`, RP2350); the agent gives a message for each
(`describeRefusal`), for a slot in use: "the program still runs from the package slot this
upload needs: stop it (qjsx device stop) or run the installed package, then upload again".
`doc/new-device.md` updated. Test written first and seen failing on the M5Stack Tab5:
`tests/uploadbusy.test.js` (4, BOARD ONLY: the desktop agent and the twin have no slots,
so not in run-tests.sh), passes after the fix (Tab5 flashed, MAC checked); the RP2350 and
Teensy firmwares build (their CMake had to be configured again for `paths.cpp`, added on
2026-12-08).

### The size of UPLOAD_BEGIN had no bound

Found by the review of the debugger and the agent (`working_on.md`, point 25). The agent
read SIZE as a 64-bit integer, checked only `size > 0`, then converted it to `size_t`: on
a 32-bit board 2^32 + 100 became 100 and the upload of 100 bytes began (seen on the
M5Stack Tab5: both UPLOAD_BEGIN, flash and RAM, accepted, then a chunk of 100 bytes); the
SHA-256 checked at UPLOAD_END kept a real tool from installing anything. The desktop
agent and the twin had no bound at all: 4 GB + 100 bytes were reserved (Windows granted
them), a larger size would have stopped them (`memory::allocate` is fatal). Done
(`common/agent/agent.cpp`): `MAX_PACKAGE_SIZE` = 32 MB (user), a larger size refused
before the conversion, "UPLOAD_BEGIN: a package of N bytes is too large (at most N)".
Test written first and seen failing on the PC and on the Tab5: `tests/uploadsize.test.js`
(4, in run-tests.sh; runs against a board too), passes on both after the fix (Tab5
flashed).

## 2026-12-08

### A DEBUG_DETACH arriving while the program ended was lost

Found while running the debugger suites on the M5Stack Tab5 (after the fix of the USB
Serial/JTAG link): `tests/proxy.test.js` sends STOP then DEBUG_DETACH; on the PC the run
had ended before the detach arrived (applied at once, `applyWithoutRuntime`), on the board
the detach was queued for the JS thread of the run that was ending, and `finish()`
answered every queued request "the program has ended": the detach was never applied
(`_attached` stayed true; the same for DEBUG_ATTACH and SET_EXCEPTIONS). The next run
would wait at its first module for a debugger gone (with `qjsx debug` still connected
and no VS Code: for good). Done (`common/agent/debugger.cpp`): `answerOrphan()`, the
queued requests that only change the debugging state (`isStateRequest`) are applied as
without a run and answered; the others still get the error. Not reproducible on the PC
(the race does not happen there): `tests/debugger.test.js` (78) sends STOP and
DEBUG_DETACH without waiting and checks the next run is not held, as a guard; shown on
the Tab5: proxy 68/68 there (it stopped on that error before), debugger 78/78, cdp 62/62.

### Frames larger than 4 KB lost on the USB Serial/JTAG link (Tab5, Waveshare P4, C6)

Found while running the debugger suites on the M5Stack Tab5 after the reflash of the day.
The boards whose agent link is the chip's USB Serial/JTAG wrote each frame in ONE
`usb_serial_jtag_write_bytes` call, with a transmit buffer of 4,096 bytes, while their
messages may be 64 KB: a larger frame never came out (measured: a CALL answer of 4,060
characters arrived, one of 4,100 never; the Open Nextion, on a UART, passed 9,000).
Unseen before: no test made an answer that large on such a board (the long strings of
points 9 and 12 did). Every answer or event over 4 KB was lost there: long strings, pages
of variables / stack / properties, probably `qjsx device read` of a file over 4 KB. Done
(`ports/esp32/main/board_esp32.cpp`): `writeLink` writes in pieces of half the buffer
(`LINK_WRITE_PIECE`), each waiting for room, a piece partly taken ending the write (a
host that reads nothing). A log line of ESP-IDF from another task could now fall between
two pieces of a frame (the host drops it, an answer comes again); the program's output
travels in LOG frames during a session. Tried on the Tab5: 9,000 characters and long
strings arrive; debugger 77/77, cdp 62/62. The Waveshare P4 and the C6 board need the
new firmware too.

### Evaluations that must have no side effect ran on the device

Found by the review of the debugger (`working_on.md`, point 24). Read in js-debug's sources
(an agent, 2026-12-08: completions.ts, threads.ts, variableStore.ts): its completions
evaluate the expression before the dot, with `throwOnSideEffect: true` when it holds a
call, a `new` or a `delete` (`maybeHasSideEffects`); two helpers of the variables view
(`getStringyProps`, the custom properties) set it too; hover and watch never do; on an
error js-debug gives no completion or shows the object as it is. The CDP server ignored
the flag: typing `relay.toggle().` in the debug console toggled the relay at each key.
Done (`host/js/cdp.js`, PC only): `Runtime.evaluate`, `Debugger.evaluateOnCallFrame` and
`Runtime.callFunctionOn` with `throwOnSideEffect` answer V8's "EvalError: Possible
side-effect in debug-evaluate" at once (`sideEffectRefusal`), nothing sent to the device:
QuickJS cannot tell whether code has side effects. Test written first and seen failing:
`tests/cdp.test.js` (62, also with 4 KB messages).

### process.exit() typed in the debug console during a pause was swallowed

Found by the review of the debugger (`working_on.md`, point 23). `process.exit()` asks the
loop to stop and throws an uncatchable exception that unwinds the running JS; typed in the
console during a pause, it ran in a CALL, whose answer took that exception
(`respondException`): after RESUME the paused code went on (its side effects included)
until it gave the loop back, and a loop that never does (`spin()` of the fixture) ran for
ever. `board.restart()` the same. Done: `Debugger::onHook` throws the uncatchable
exception again and returns -1 when the loop was asked to exit during the pause; the
interpreter unwinds the program where it paused; for a pause on an exception, engine
change AH (`doc/engine-changes.md`). Tests written first: `tests/proxy.test.js` (68, a
seventh run: `process.exit(3)` paused in `spin()`, failing before: the program never
ended; `process.exit(4)` at an exception pause, its catch not run, passing before too).

### A helper of js-debug kept the handle of a run that had ended

Found by the review of the debugger (`working_on.md`, point 22). `callFunction` loads each
helper once and caches its handle for the run; the cache is cleared at STARTED / EXITED,
but answers resolve at once while events are handled one after the other (behind a
SCRIPT_LOADED that sets its stops...), with several awaits between the answer and the
cache: a run starting during a load (VS Code's Restart while the Variables panel fills)
cached a handle the device had freed, and every later call of that helper failed ("CALL:
invalid FUNCTION") until the run ended. Done (`host/js/debugsession.js`, PC only):
`loadedFunction()` (cache, compile, load) and a second attempt in `callFunction` when the
device does not know the handle (`UNKNOWN_FUNCTION`): forgotten, loaded again, called
again. A run number in the session, agreed first, was left out (said to the user): the
call in progress uses the handle it just got anyway, and handle numbers are never used
again by the device, so the second attempt covers it. Test written first and seen
failing: `tests/debugsession.test.js` (6, a fake device that frees its handles at a new
run).

### A failed attach left the VS Code session unusable

Found by the review of the debugger (`working_on.md`, point 21). The CDP server kept the
promise of the session's attach (`sessionReady`) and every command awaited it: one failed
attach (a request timed out on a busy serial link, the board restarting after `qjsx deploy
--reset` or `qjsx flash`) failed every later command with the same error until VS Code
reconnected; and the failed session kept the device's event handlers. Done
(`host/js/cdp.js`, PC only): `forgetFailedSession` detaches the failed session (handlers
given back, a DEBUG_ATTACH that went through undone) and forgets it, the command that
waited gets the error, the next one makes a new session. Test written first and seen
failing: `tests/cdpserver.test.js` (11; renamed from cdpbreakpoints.test.js, which held the
tests of point 19).

### A function the device could not load: a meaningless error

Found by the review of the debugger (`working_on.md`, point 20). For an evaluation or a
helper of js-debug, the tool loads host-compiled bytecode with LOAD_FUNCTION; the device
answers `{ EXCEPTION }` when it cannot (bytecode of another version: a firmware older than
the tool; no memory left), and `DebugSession` read `.get(KEY.VALUE)[1]` anyway: "cannot
read property of undefined" instead of the device's error (the tool no longer stopped on
it since point 3). Done (`host/js/debugsession.js`, PC only): `loadFunction(bytecode,
group)` gives `{ handle }` or the decoded `{ exception }`, which `evaluate()` and
`callFunction()` return as for a thrown error (VS Code shows the device's message); a
failed load is not cached. Test written first and seen failing: `tests/debugsession.test.js`
(3, a fake device; in run-tests.sh).

### Breakpoints left on the device that VS Code did not know

Found by the review of the debugger (`working_on.md`, point 19). The CDP server handles
the client's commands concurrently and waits for the device in the middle of them: (1) a
client gone during `addBreakpoint`'s attach put its breakpoint in the tables of the next
client (`resetClientState`), bound in its session; (2) a breakpoint removed while
`onStarted` bound it in the background (each new run) got bindings after its removal;
(3) a refused `Debugger.setBreakpoint` ("no statement there") stayed in the table and was
bound at a later run where the line had a statement. The device then stopped where VS Code
showed no breakpoint, and only a detach removed it. Done (`host/js/cdp.js`, PC only):
`addBreakpoint` keeps the tables of its client and refuses when they changed during the
attach ("the client left"); `bindBreakpoint` checks after each `setBreakpoint` that the
client is the same (else stops: its detach cleared the device) and that the breakpoint
is still wanted (else removes the one just set); `forgetBreakpoint` (remove, and a
refused `setBreakpoint`). `CdpServer` takes `makeSession` (tests only). Test written
first and seen failing: `tests/cdpserver.test.js` (7, a fake session whose
operations end when the test says so; in run-tests.sh).

### An unfinished upload or file write never dropped; the temporary files

Found by the review of the debugger (`working_on.md`, points 18 and 28). The agent kept the
state of an upload (with `--ram`, a buffer of the size of the package in the C heap) and
of a file write (an open `FILE*` and a `<name>.qjsx-part` next to the target) until the
next UPLOAD_BEGIN / FILE_WRITE_BEGIN, whatever host came: a Ctrl+C during `qjsx deploy
--ram` kept the RAM of the package, a cut `qjsx device write` its open file and a hidden
partial file; after a power cut the temporary file stayed for good, hidden; a host B could
end the upload of a host A. And a file of the user whose name ended in `.qjsx-part` was
hidden from `qjsx device ls` (point 28). Done (user: "fais gaffe si un fichier de ce nom
existe"):
- `Agent::dropTransfers()` at each accepted HELLO (the first message of any host, on the
  transport thread like the uploads): the upload aborted, the write dropped;
- ONE temporary file, `DATA_WRITE_TEMPORARY` = `.qjsx-write.part` at the root of the data
  folder (renamed onto the target at the end, across folders; a missing parent folder is
  ENOENT at the start, as before); `DataFiles::dropLeftovers()` at start (`setFolder`) and
  at HELLO removes it;
- the name is reserved: the FILE_* requests get EACCES (`DataFiles::resolve`), FILE_LIST
  hides it (root only), and the programs' `sys/fs` refuses it with its own message
  (`rt::Permissions::reserve` / `isReserved`, set by the runner for the data folder;
  `ProgramPath`). A file of that exact name made before this firmware would be removed at
  its first start: no tool or program of qjsx made one.
Tests written first and seen failing: `tests/datafiles.test.js` (42, twin): the temporary
file at its place and unlisted, a cut write and an upload with every byte dropped by the
next HELLO (its UPLOAD_END refused), a leftover removed, the name refused, a file ending in
`.qjsx-part` listed, the program of `tests/fixtures/datareader` refused (EACCES). The
permissions block of run-tests.sh: 0 failure.

### Objects of the debug console kept on the device for good

Found by the review of the debugger (`working_on.md`, point 17). Every object the device
shows the host is held by a handle (the object cannot be collected), in a group: the pause
group is freed at each resume, the console and persistent groups only by RELEASE or at the
end of the program. Read in js-debug's sources (an agent, 2026-12-08: threads.ts,
variableStore.ts, evaluator.ts, completions.ts...): every evaluation of VS Code (console,
hover, watch, completions) uses the object group "console", and js-debug never sends
`Runtime.releaseObjectGroup` (ignored here anyway); clearing the console frees nothing.
And neither DEBUG_DETACH nor a host gone freed anything: each debug session of a program
running for days left its console objects and js-debug's helper functions on the device.
Done (user, N = 256):
- `Debugger::releaseSessionHandles()` (console and persistent groups) in `handleDetach`
  and when the host left (`followHost`);
- the console group holds `MAX_CONSOLE_HANDLES` (256) handles at most: past it, the
  oldest made by an earlier request is freed (`_requestFirstHandle`, set for each request:
  the handles of the answer being written stay valid); expanding a very old console
  object then says it is no longer available;
- `Runtime.releaseObjectGroup("console")` frees the group (`DebugSession.releaseConsole`),
  for a client that sends it.
Old client and new one: `DebugSession.detach()` sends DEBUG_DETACH at once and the new
client's session attaches on its first message, so the device handles the detach first.
Tests written first and seen failing: `tests/proxy.test.js` (63), a fifth run paused in
`spin()`, 257 objects made by CALLs of the console group (the first one freed, the last
kept), then a new session after the detach: the last one freed too.

### `-0` sent to the device as `+0`

Found by the review of the debugger (`working_on.md`, point 16). The tool's CBOR encoder
wrote any safe integer as a CBOR integer, `-0` included, which has no sign of zero: a
variable holding `-0` went back to the device as `+0` for an evaluation (`1 / x` gave
`Infinity`), as did a `-0` typed in "Set Value". Done (`host/js/cbor.js`): `-0` is
written as a float. PC only. Test written first and seen failing:
`tests/protocol.test.js` (53).

### An exception reported twice through a 'finally' that caught another one

Found by the review of the debugger (`working_on.md`, point 15). Reproduced first with a
probe on the engine's hook (`temp/p8bench/p15probe.js`): `try { thrower(); } finally {
try { JSON.parse("{"); } catch (e) {} }` reported "boom", the JSON error, then "boom"
again (the one remembered value replaced by the inner exception, then forgotten by its
catch). With "pause on all exceptions", VS Code stopped twice on the same exception.
Done: engine change AG (`doc/engine-changes.md`), the rethrow of a `finally` recognized
in the bytecode. Test written first and seen failing: `tests/debug.test.js` (47).

### A pause lost when its event did not fit in a message

Found by the review of the debugger (`working_on.md`, point 14). PAUSED carries the thrown
value or the return value; the agent drops an event larger than a message, and the stub
then waited in its pause loop: the program stopped while VS Code believed it ran (its
Pause button did nothing). Strings and object descriptions were bounded (point 12), but
not the decimal text of a BigInt nor the description of a symbol: the return of
`2n ** 20000n` (6021 digits) lost its pause on a board without PSRAM, and the same BigInt
in a frame made GET_SLOTS too large. Done:
- a BigInt longer than `maxString()` is `[VALUE_BIGINT, first characters, handle,
  length]` (sent back by its handle, shown `123…n (6021 digits)`); a symbol description
  is cut to `maxString()` between two characters;
- `Debugger::sendPaused`: PAUSED with its values, then with shorter strings (halved down
  to `MIN_PAGE_STRING`, now in debugger.h), then with the reason alone, which always
  fits: a pause is never lost. With the BigInt bounded, the test's event fits at once:
  the two fallbacks are defensive, no test reaches them.
Test written first and seen failing (no pause): `tests/maxmessage.test.js` (26, 4 KB
messages): the return of `power()` with its value cut and its length, the variable
`huge` of `usePower()`, `huge % 1000n` evaluated with the whole BigInt.

### Variables and call stack too large for one message

Found by the review of the debugger (`working_on.md`, point 13). GET_SLOTS wrote every
variable of a frame, GET_STACK every frame, in one answer, with no budget (GET_PROPERTIES
had one): past the largest message of the link (8 KB on a board without PSRAM, 64 KB
elsewhere) the agent turned the answer into "answer too large for the link". A few long
strings in a frame, a scope of a few hundred variables (the closure scope of a large
module) or a deep recursion: an empty Variables panel and every evaluation in the frame
failing (they read the slots), or a pause that could not be shown at all. Done:
- protocol: GET_STACK and GET_SLOTS take `START` (67) and answer `NEXT` (68), the item to
  ask from, when the items left did not fit;
- stub: items written while they fit (`PAGE_OVERHEAD`), the first of a page always;
  `addValueToPage` writes a first value that does not fit again with shorter strings
  (`_stringLimit`, halved down to 64 bytes), a defensive path: every value is at most
  `maxString()` (a quarter of a message) plus a class name, so no test reaches it;
- host: `DebugSession.requestPages` asks until no `NEXT` (an answer that does not move on
  is an error);
- then (user, same day) GET_PROPERTIES too: it already stopped at its budget, so an
  object larger than a message showed only some properties, unmarked; now `START` /
  `NEXT` as well (the first entry of a page always goes in, `MAX_PROPERTIES` keys in all),
  its internals with the first page only; a property name longer than a value carries is
  shown as its start and an ellipsis.
Test written first and seen failing ("answer too large", 8657 bytes):
`tests/maxmessage.test.js` (21, agent with 4 KB messages): every property of `big` (it
showed `a,b,c` before), `manyLocals()` with 8 strings
of 3000 characters and 200 numbers, all read and an evaluation there; `deep()` 120 calls
deep in a module with a long name, every frame in the stack. 300 calls overflowed the 1 MB
JS stack of a Debug build (QuickJS's default on the PC): not a defect of the debugger.
An older tool with this firmware gets the first page only.

### Long strings cut without a mark, sent back cut, converted whole

Found by the review of the debugger (`working_on.md`, point 12, with what point 9 left).
The stub sent at most `maxString()` bytes of a string (10 000, 2 048 on a board without
PSRAM), cut anywhere (inside a UTF-8 character) and unmarked: the host showed it as the
value, and an evaluation sent that cut copy back as the variable (`s.length` 5000 became
2048). To send those bytes, the whole string was converted to UTF-8 first (a rope made
whole): a long string cost its size in RAM during a pause, or was shown empty when that
failed. Done:
- engine change AF (`doc/engine-changes.md`): `JS_DebugStringPrefix`, the start read in
  place, cut between two characters, with the length;
- protocol: a string longer than a value carries is `[VALUE_LONG_STRING (6), handle,
  start, length]` (handle in the group, as a symbol); short strings unchanged;
  `writeText` (descriptions) also cuts between two characters;
- host: decoded `{ type: "string", value: start, truncated: true, length, handle }`, sent
  back by its handle (evaluations see the whole string), shown by the CDP server as
  `start… (N characters)`.
Tests written first and seen failing: `tests/proxy.test.js` 58 (a flat string and a rope
cut between two characters with their length, `texte.length` of the frame 6000), also
against an agent with 4 KB messages. `tests/debugger.test.js` read the fixture's source as
text with byte offsets: it read the wrong place once the fixture got an 'é'; now as bytes.
The tool and the firmware must be of the same version (an older tool does not know the
tag 6).

### A large BigInt in a frame made every evaluation there fail

Found by the review of the debugger (`working_on.md`, point 11). An evaluation is a
function whose parameters are all the visible variables of the frame, their values sent
back to the device; a BigInt travels as its decimal text, and the stub read it back with
`strtoll` (64-bit range, 31 characters at most), so a frame holding `2n ** 70n` refused
every CALL ("invalid ARGUMENTS"), `1 + 1` included. Done
(`common/agent/debugger_values.cpp`): the text, checked to be an optional '-' and digits
(`isDecimalInteger`), is read by the program's global `BigInt()`; a result that is not a
BigInt (the program replaced it) is refused. Only while debugging: nothing changes when no
debugger is attached. Test written first and seen failing (the evaluation rejected):
`tests/proxy.test.js` (53), `const huge = 2n ** 70n` in `readSensor()` of the fixture.

### Variables with a non-ASCII name invisible in the debugger

Found by the review of the debugger (`working_on.md`, point 10). To hide the compiler's
internal variables (`<ret>`, `new.target`...), `host/js/debuginfo.js` kept the names
matching an ASCII-only identifier pattern: `const température` was hidden (Variables
panel, hover) and could not be evaluated (not a parameter of the evaluation wrapper).
The two patterns that infer the name of an anonymous function from the source had the
same limit (`const mesuré = () => ...` shown "(anonymous)" in the call stack and in
`qjsx profile`). Done: one Unicode identifier source, `NAME` (`\p{ID_Start}`,
`\p{ID_Continue}`, ZWNJ / ZWJ), used by `IDENTIFIER`, `METHOD_START` and
`STORED_BEFORE`. PC only: nothing changes on a board. Test written first and seen
failing: `tests/debuginfo.test.js` (26: `température` visible, `mesuré` named).

### Long strings made by concatenation shown as `undefined` by the debugger

Found by the review of the debugger (`working_on.md`, point 9). The engine keeps a string
made by `+` in pieces (a rope, `JS_TAG_STRING_ROPE`) when the added part is over 512
characters or the left one over 8192 (`core/strings.c`, `JS_ConcatString`). The stub's
`writeValue` (`common/agent/debugger_values.cpp`) only knew `JS_TAG_STRING`: a rope fell
to its last case and was sent as `undefined` (variables, hover, evaluation results,
return values). Done: a rope is written as a string (`JS_ToCStringLen` makes it whole).
Test written first and seen failing: `tests/proxy.test.js` evaluates
`"x".repeat(9000) + "y"` (51). Left for point 12: the whole string is converted to UTF-8
to send at most `maxString()` bytes (a rope is also made whole first).

### A step out of a getter, a spread call or a generator stopped too late

Found by the review of the debugger (`working_on.md`, point 8). A frame chooses its
dispatch table (checked or plain) at its start, after the call opcodes and after a stop;
a getter, a setter, `f(...args)` or the `next()` of a `for...of` run JS code through
other instructions, so a caller without breakpoints kept the plain table after them and a
step out of them stopped at the next stop met elsewhere (another callee's breakpoint, or
the caller's caller). Discussed with the user: every frame checked while debugging
(rejected: the program slower while debugged), the table in the frame (rejected: a cost
in production), a guarded refresh after these instructions (kept). Measured before
deciding: no difference on the PC; on the Open Nextion the total does not move, the slow
paths concerned +1 to +2 %, and two tests move by +33 % / -28 % from the place of the code
in the flash cache, not from the added test. Done: engine change AE
(`doc/engine-changes.md`). A temporary trace of the choices confirmed the cause; a first
reading of the test without AE (a getter apparently passing) came from output cut by
`tail`. Test: `tests/proxy.test.js`, a fourth run (getter, spread call, generator).

### A pause on an exception shown on the next statement

Found by the review of the debugger (`working_on.md`, point 7). The engine gave the
debugger the pc past the instruction that threw, read by the proxy as the instruction
about to run: the pause was shown on the statement after the `throw` (the `catch` line in
`failSoftly()` of the fixture), with the variables of that place. Done (engine change AD,
`doc/engine-changes.md`): `pc - 1` given to `js_debug_on_exception()`. Test written first
and seen failing: `tests/proxy.test.js` (a third run, pause on every exception: line of
the `throw`, the `const reason` of the `try` block visible, `error` not).

### The size of /data walked recursively on a 4 KB stack

Found by the review of the debugger (`working_on.md`, point 6). At each INFO (`qjsx device
info`, `qjsx profile`, each attach of `qjsx debug`), the agent added up the sizes of the files of the
data folder with a recursive walk (`addFolderUsage` -> `listDirectory` -> `addUsage`, three
calls per folder level, LittleFS's own calls at the bottom), on the agent's link task of
the ESP32, whose stack is 4 KB. A program that made a deep enough tree of folders (about
fifteen levels, estimated, not measured) would make the next INFO overflow it: the chip
restarts, and again at each INFO, as the folders stay.

Discussed with the user: a walk without recursion (a list of folders on the heap; or one
path buffer of 512 bytes, the user's idea, which removes the allocations but not the call
frames; or a walk that finds its place in the parent again by name, nothing kept) versus
not walking at all. Chosen (user): ask the file system. `board::dataCapacity()` became
`board::dataUsage(DataUsage *out)` (`used`, `total`), on the ESP32 both from one
`esp_littlefs_info` call: the blocks LittleFS has in use, its metadata included, which is
also the right figure next to the size of the partition. The agent asks it at each INFO;
when the board cannot tell (desktop agent, twin, Linux boards: false) it still adds up the
files, on threads with large stacks; RP2350 and Teensy have no /data (no field). Protocol
and `qjsx device info` unchanged. `tests/datafiles.test.js` 34/34 (twin); ESP32 firmware
built, not flashed.

### A piece of a frame taken for console text on a serial link

Found by the review of the debugger (`working_on.md`, point 5). On a serial link, `Device`
called `FrameParser.flushText()` every 100 ms, which gave the pending bytes as console text
whenever they ended with 0x0a, on the belief that a frame always arrives in one go. It
arrives in pieces (USB packets, the bridge's buffers), and COBS removes only 0x00: when the
timer fell between two pieces and the first ended with 0x0a, the frame was split into two
"texts" and lost. A lost answer cost 3 s (resent); a lost event was never resent (a pause
not shown, a program stuck at SCRIPT_LOADED).

Done (`host/js/frames.js`): `feed()` records when bytes last arrived; `flushText()` gives
the text only after `TEXT_IDLE_MS` (100 ms) without any byte. `feed(bytes, now)` and
`flushText(now)` take the time for the tests. `tests/protocol.test.js` (52): a frame cut
right after a byte 0x0a, with a `flushText()` between the pieces, arrives whole; a line of
text is given after 100 ms of quiet, not after 50.

### Two threads in `Agent::receive()` on the desktop agent and the twin

Found by the review of the debugger (`working_on.md`, point 4). When a host replaced
another, `acceptThread` (host/platform/board_host.cpp) shut the old socket down, attached
the new link and started its reader thread at once. The old reader could still be inside
`Agent::receive()`, handling a message received just before: two threads then used the
frame parser, the upload state and the open file of FILE_WRITE without a lock, and the old
host's last messages could be handled after the new host was attached.

Done: the connections lock is a `platform::Signal` with a `readerRunning` flag. The accept
thread detaches the previous host at once (`attach(nullptr)`: what it still sends is
answered to nobody), shuts its socket down, waits until its reader thread has ended
(`readerEnded()`, after `endLink()`), then attaches the new link. One reader thread at a
time. Checked by hand (no test kept, user): debugger and proxy suites on one agent, and a
second host opened while the first one is still connected gets its answers.

### `qjsx debug` stopped by itself on an error during a pause

Found by the review of the debugger (`working_on.md`, point 3). The tool runs with
`exitOnUncaught`: an unhandled rejection ends it with code 1. `DebugSession` called the
user's handlers without awaiting nor catching them, and `CdpServer.onPaused()` is async: it
reads `this` of the frames on the device before sending the pause. A client leaving during
those requests (`this.session` reset to null: TypeError), or a request timing out (a
device that stopped answering), rejected its promise and ended `qjsx debug`. A WebSocket
message `null` did the same (destructured outside the try).

Done: `DebugSession.callHandler()` calls a handler and sends a rejected promise it returns
to `onError` (`qjsx debug` prints it, "debugger: ..."); `CdpServer.onPaused()` keeps the
session of its client and stops quietly when the client left or the pause is over
(`isPauseOver()`), checked before each request; `onClientMessage()` ignores what is not a
JSON object. Tests: `tests/proxy.test.js` (37: an async `onStarted` that rejects reaches
`onError`, the test process goes on), `tests/cdp.test.js` (54: `null`, an array and a
number sent, the server still answers). A client closed right after a PAUSED is not
tested: it depends on timing.

### A VS Code client replacing another lost the device's events

Found by the review of the debugger (`working_on.md`, point 2). `DebugSession.detach()`
sent DEBUG_DETACH, awaited its answer, and only then put back the device handlers it had
saved. `CdpServer.endClient()` does not await it: a client that reconnects at once (VS
Code's Restart) or a second client made its `DebugSession` in that window, which saved
the old session's handlers as its "previous" ones; the old session then put the original
handlers over the new session's. The new session never got SCRIPT_LOADED (no RESUME: the
program stuck at its start), while the old one, still chained, went on handling the
events (its stops, its RESUME). Likely on a serial board when the answer is late (a long
native call) or lost (resent after 3 s).

Done (`host/js/debugsession.js`): `detach()` first marks the session detached and puts
the previous handlers back at once, only if its own are still installed (a newer session
on top keeps its own; ours then only passes the events on), then sends DEBUG_DETACH;
`queueEvent()` and `handleEvent()` do nothing for a detached session. Tested in
`tests/proxy.test.js` (36 checks): a second session attached while the first detaches
gets SCRIPT_LOADED and resumes the program; the first reports nothing more. Left: each
such overlap leaves one pass-through handler in the chain (rare, harmless).

### A new host on a serial link did not end the previous host's debug session

Found by the review of the debugger (`working_on.md`, point 1). A `HELLO` only forgot the
answers the agent kept; only `Agent::attach()` ended the debug session
(`Debugger::hostGone()`), and a serial or USB board calls it once, at boot. After Ctrl+C
on `qjsx debug`, the next `qjsx deploy` started a program that waited forever at its first
`SCRIPT_LOADED` for a `RESUME` of the host that had left. Besides, `hostGone()` left the
previous host's requests in the queue (on TCP too): run later, their answers went to the
new host and were kept as the last answer; the new host, numbering from 1 again, got the
old answer for its request of the same id, or saw it dropped as a repeat.

Done: `Agent::endHostSession()`, called by `attach()` and by an accepted `HELLO`, raises a
host session number (`_hostSession`), forgets the kept answers and calls `hostGone()`.
Each `Debugger::Request` records the session that sent it; `hostGone()` drops the waiting
requests of other sessions (`unlinkStaleRequests`); a request already running keeps
running, and its answer is dropped by `Agent::sendMessage()`, which compares the session
under the same lock as the sending (`ANY_HOST_SESSION` for the agent's own answers and the
events). A repeat is recognized only within its session (`isKnownRequest(id, session)`).
Tested in `tests/debugger.test.js` (77 checks): a second `HELLO` on the same connection
while the program waits at `SCRIPT_LOADED` lets it go on, and a request with the id of a
waiting request of the previous host is answered. Desktop agent only (Debug); the
firmwares are not rebuilt.

## 2026-12-07

### Fixes of QuickJS taken from upstream and PrimJS (engine change AB)

A review of what was fixed elsewhere since our base (`doc/upstream-watch.md`): upstream
QuickJS from the release 2026-06-04 (3d5e064) to the master of 2026-11-28 (1febd3c),
164 commits, and PrimJS up to its pull request #581. The user chose 21 of them: memory
safety reachable from JS (allocation sizes that wrapped around on 32 bits, a view of a
shrunk ArrayBuffer, stack overflows through iterator chains and bound functions, a use
after free of the array iterator through a Proxy, `JSON.stringify` with a rope
`space`, `Promise.withResolvers`, `build_backtrace`, `for-in`, the RegExp compiler out
of memory), and wrong results or hangs (a concatenation in place on an atom,
`unicode_script`, interrupts in long array functions, `JS_AutoInitProperty`, class
elements after a line break, `{..."ab"}`, `export const [a, b]`, `-0.5 < -1n`,
truncation of an array with holes, lengths on 64 bits, `includes` / `indexOf`). Each
one and its source: `doc/engine-changes.md` AB.

The microbench, against the same engine without the changes built by the same
compiler, showed the fix of PrimJS for the array iterator (a reference held at each
step) costing 30 % on a `for...of` over an array and 15 % on array destructuring. A
dense array whose index is below its count of elements is now read directly (no JS can
run there), the other objects keep the guarded path: `for...of` 20.2 -> 12.0 ns a step,
destructuring −10 %, total −0.1 %. `tests/upstream.test.js` (23 checks; the sizes of
2^29 + 1 only on a device): 23/23 on the PC and on the Open Nextion (firmware flashed
again), Release suite 138 OK, QuickJS's own tests 0 failure. Bytecode unchanged.

### `BigInt.asUintN` of a negative value at a wide width (engine change AA)

Found by the calculator demo: `BigInt.asUintN(64, -256n)` gave `-256n` instead of
`2^64 - 256`; on a device (limbs of 32 bits) every width of 32 bits and more was wrong,
positive values too (`asUintN(64, 2n ** 63n)` negative): 78 of the 308 cases of the new
test on the Open Nextion. Upstream QuickJS has it (bellard/quickjs issue #557, fixed on
2026-09-26 by commit c17f7fc1db). Asked by the user: done as PrimJS did (its pull
request #462, Apache-2.0, technique read from its commit message, no code taken):
sign extension to the width, the top limb cut, one more limb for the sign, normalized;
a RangeError for a width past the largest BigInt. `doc/engine-changes.md` AA,
`tests/bigint.test.js` (12 checks, 308 cases) on the PC and on the Open Nextion;
QuickJS's own tests 0 failure; microbench 4448 / 4499 (noise).

### `Display.rect()` ignored the origin

Seen while reading `lib/stdlib/src/display.js` for `stdlib/ui`: `rect()` added its four
sides without `#originX` / `#originY`, unlike every other drawing call, so after
`setOrigin()` (a `Canvas` of `stdlib/ui`, a `ScrollView`) the outline was drawn at the
wrong place. Fixed by the user's request: the origin added once, at the top of
`rect()`.

### Pruning broke an imported name nothing uses

Reported by the user (seen in another project that took `host/js/prune.js` from qjsx).
`b.js` imported `{ foo, bar }` from `a.js` and re-exported them by `export { foo, bar }`,
the program took only `foo`: the build left `bar` out of `a.js`, the package refused to
start with `SyntaxError: Could not find export 'bar' in module 'src/a.js'`. The same
with an import `b.js` never used, or used only in a declaration left out.

- **Cause**: an export was kept only when a used name led to it, but the import
  declaration was never touched: `b.js` still asked `a.js` for `bar` when linking.
- **Fix** (option B, chosen by the user): the outline (engine change W) gives the range
  of each name of an import clause with the comma after it (`JSOutlineImport.start /
  end`, `js_outline_import_range` called by `js_parse_import`; `start` / `end` of the
  imports of `compile(..., { outline: true })`); `prune.js` replaces by spaces the names
  of import clauses the module does not use (`import {} from` at worst, which still
  runs the module), as it did for export clauses. A default import cannot be left out
  without breaking the syntax: it keeps the export it names; an unused `import * as`
  needs no export. An outline without import ranges (a library made before) keeps the
  exports its imports name.
- **Tests**: `tests/prune.test.js` 24 checks (the ranges of an import clause; the
  fixture gained `relay.js` / `relayed.js`: names first and last of a clause, renamed,
  re-exported by `export { }`, a default import and an `import * as` unused), the
  fixture run from its sources, its package and with `qjsx-target`; tools, link,
  bytes, modconst and types tests; Bellard's tests 0 failure (the engine-test build had
  to be configured again: its makefiles named the former folder `C:/Sandbox/espjs`, and
  linked with `LDFLAGS=-static`, else the executables need `libwinpthread-1.dll`);
  microbench not run (only the parse of `import { }` while an outline is collected).

## 2026-11-19

### An archive of a release delivered a board that is not in the repository

`tools/release/assemble.mjs` put into the archive every `boards/*.json` and every
`flashers/*.js` it found in the folder. The board description of a client, which is kept
out of the repository on purpose (git ignores it), is in that folder on the development
machine: an archive made there delivered it. The build machine escaped it only because
its checkout does not hold the file.

The script now asks git for the files of those folders (`git ls-files`), so what is not
part of the repository is never delivered. Found by comparing the archive built by the
release flow with the one built here: one board less.

### A Sync I2C call after a queued transfer blocked the JS thread for good

On a board, a `writeSync` / `readSync` / `writeReadSync` (or `probeSync`, `reset`,
`close`) that followed a transfer just queued on the same bus could block the JS thread
for ever: the program frozen, STOP without effect, only a restart of the chip got out of
it. Seen on the Waveshare ESP32-P4 as a demo that froze at start about one time out of
two, its backlight stuck where it was (it polls its touch controller with queued reads
and writes its backlight with `writeSync`).

Cause: the FreeRTOS `platform::Signal` woke one task with a binary semaphore, and
`device/i2c` has two kinds of waiters on one Signal (the "i2c" task, the JS thread): the
JS thread took the wake-up meant for the task. Fixed in `platform::Signal` itself, which
now wakes every waiter (`doc/architecture.md` 5.1, "Signal"), so that `sys/draw` and
`device/spi`, built the same way, are covered too. Found by reading the state of the
frozen board (program "running", load meter stuck: the JS thread inside a native call),
then the code, then a program of twenty lines that froze within a few turns and now runs
its 3000 turns.

What misled the search for hours, worth knowing: the USB Serial/JTAG of an ESP32
restarts the chip the instant its lines become "DTR off, RTS on" (no held reset), so
scripts that played with these lines to watch the board restarted it without knowing;
and one USB port of the PC did not carry the firmware's output (cause not found).

## 2026-11-18

### Twin: two quick clicks on a GT911 seen as one touch

The model of the GT911 (`host/twin/parts/gt911/model.js`) kept one report at a time and a
flag for a release not reported yet: a press and its release that both came within one
report period (10 ms), before the program had cleared the status, left only one of them
for the program, so two quick clicks of the mouse could be one touch. The reports the
program has not had yet now wait in a queue, in order (`_queue`: a finger with its place,
or no finger); a move replaces the finger's report still waiting, so the program gets the
place of the moment; `_report()` gives the oldest one each time the program clears the
status, then the finger still held, then stops.

## 2026-11-17

### Defects of `stdlib/display` found while writing its typing

Found by the agent that wrote `display.d.ts` (it only reported them); fixed and checked on
the twin of the WT32-SC01 (temp/displayfix) and by `tests/display.test.js` (42/42).
- A `show()` whose native part threw left the display "sending" for good: every later
  `show()` resolved false. It also threw instead of rejecting (rule 2 of the errors of the
  JS API), as did a `show()` after `close()`. `show()` now never throws: a failure rejects
  and the display is free for the next image (`#startShow()`).
- `text()` with something else than a string (a number) made the list's length NaN and
  corrupted the list until the next `show()`. The value is now written as it would print
  (`String(value)`): `lcd.text(10, 10, 21.5, font, color)` works.
- The constructor left the SPI bus (and the reset pin) taken when a later step failed (a
  backlight pin refused, a controller command): the port stayed EBUSY until the end of the
  program. A failing step now closes what was opened before throwing.
- Stale comments: the kinds 3 and 4 of a command list in `draw_module.cpp`, "a buffer" of a
  band where there are two, an error message naming an Int16Array where any typed array is
  read.
- No type for a file imported as bytes: the editor said "Cannot find module './x.bin'". New
  `common/runtime/modules/bytes_import.d.ts` declares `"*.bin"` (a `Uint8Array`); the drift
  test leaves wildcard declarations out.

### The twin rebuilt its whole SPI trace every 50 ms with no page open

Found by the agent that brought the WT32-SC01's screen into the twin, while measuring its
CPU use. When no page is open, the page's server asks for the trace records after
4294967295 to skip them all; `TraceRing::visit` (host/twin/sim/twin.h) computed `after + 1`
on 32 bits, which wrapped to 0, so every 50 ms it made all 256 kept SPI records into JS
objects and dropped them: 8 to 12 % of a core once the trace was full. Now computed on 64
bits; the twin is idle at 0 % after a reset.

### Small defects of the coding rules pass and older ones

Fixed in the code without a build nor a test run by the agent that made them; built and
tested afterwards with the rest of the day's work.

- **Twin: `Registers` did not wrap a written register index** (a part with fewer than 256
  registers in "pairs" mode) -> `_write` and the register pointer wrap around, as reads
  do. `host/twin/api/twin.js`.
- **`device/rmt`: `hal::rmt::close(-1)` when the open failed** -> the hal is given back
  only a channel it opened (one past the module's table). `common/device/rmt_module.cpp`.
- **ESP32 `device/pwm`: result of `setUpTimer()` ignored in `setFrequency`** -> a timer
  LEDC refuses undoes the move (`undoMove`: the channel back on its timer, at its former
  frequency) and the call fails with EIO (documented in `hal_pwm.h`, `pwm_module.cpp`,
  `pwm_module.d.ts`). `ports/esp32/main/hal_pwm_esp32.cpp`.
- **ESP32 `device/adc`: `deleteCalibration` assumed the curve fitting scheme** -> each
  input keeps the scheme that made its calibration (`Calibration { handle, scheme }`) and
  is deleted by it; a channel whose configuration fails no longer leaves a unit with no
  user (deleted when it was made for that input). `ports/esp32/main/hal_adc_esp32.cpp`.
- **`device/serial` (board path): `JS_ToFloat64` on any argument** -> only a number is
  converted (no `valueOf` runs). `common/device/serial_module.cpp`.
- **jsbind: a failed `JS_ToCStringLen` (`JS_ENUM`) or `JS_AtomToCString`
  (`rejectUnknownFields`) threw a TypeError over the pending exception** -> the pending
  exception is passed on (`markPendingException`). `common/jsbind/jsbind_convert.h`.
- **Teensy 4.0: default `thread_local` block made without a lock** -> made once with the
  scheduler suspended (tasks without a block of their own: idle, timer); read without it
  once it exists. `ports/imxrt1062/main/tls_imxrt1062.cpp`.
- **Teensy 4.0: `board::restart()` without `return`** -> group comments, and why none is
  needed (`NVIC_SystemReset()` is `__NO_RETURN` in CMSIS). `ports/imxrt1062/main/board_imxrt1062.cpp`.
- **Desktop agent: `offset + size <= _uploadSize` could wrap around** -> compared without
  the addition (`offset <= _uploadSize && size <= _uploadSize - offset`).
  `host/platform/board_host.cpp`.
- **Debugger: `hitBreakpoints` compared lines only** -> a breakpoint is hit when the top
  frame is in its function at one of its offsets (`breakpointLocation` of the session also
  gives `number` and `pcs`). `host/js/cdp.js`, `host/js/debugsession.js`.
- **RP2350: `board::confineFiles()` returned false** -> true, as the other boards (no
  effect while `dataDirectory()` is nullptr). `ports/rp2350/main/board_rp2350.cpp`.
- **Agent upload hash allocated with `new` / `delete`** -> `memory::allocate` /
  `release`, one block made at the first upload and reused. `common/agent/agent.cpp`.
- **`readAll` returned EIO when measuring the size failed** -> the errno of the seek (or
  the tell), kept across `fclose`; EIO only if none was set. `common/runtime/files.cpp`.
- **BigInt (debugger values): `strtoll` accepted leading spaces and a `+`** -> a digit
  must come first, after an optional `-`. `common/agent/debugger_values.cpp`.
- **Arrays of more than 256 bytes on the stack** -> the 512-byte messages of `js::fail`,
  `failSystem`, `reportException`, `Resolver::reject` and of the EACCES message of `fs`
  on the heap (`js::detail::MESSAGE_SIZE`, same truncation); the paths of `data_files.cpp`
  on the heap (`addEntry`, the recursive `addUsage`, `resolve`); SHA-1 keeps its message
  schedule in 16 words (FIPS 180-4, 6.1.3) instead of 80. `common/jsbind/jsbind_error.h`,
  `jsbind_promise.h`, `common/runtime/modules/fs.cpp`, `common/agent/data_files.cpp`,
  `common/runtime/sha1.h`.

### A request of a new session answered with an answer of the previous one (USB links)

- **Defect.** The agent keeps its last answer (and the debugger's) with the number of its
  request, to send it again when the same number comes back (an answer lost on the way).
  It forgot them only when a new host connected (`Agent::attach`). On a USB link (RP2350,
  Teensy 4.0) the link outlives the sessions of the tool, and every session numbers its
  requests from 1: a request of the next session that fell on a kept number got the old
  answer and was not run. Found on the RP2350: after a session HELLO (1), DEBUG_ATTACH (2),
  DEBUG_DETACH (3), the UPLOAD_BEGIN (3) of the next session got the answer of
  DEBUG_DETACH, and UPLOAD_CHUNK answered "no upload in progress". The ESP32 escaped it:
  opening its serial port restarts the chip.
- **Fix.** A HELLO opens a session: `Agent::onMessage` forgets the kept answers
  (`Agent::forgetAnswers`, under the agent's mutex) before the check for a repeated
  request, and a HELLO is always run (running a repeated HELLO again is harmless).
  `common/agent/agent.cpp`, `agent.h`. Checked on the RP2350: a debugger session, then the
  proxy suite: 33/33.

### The RP2350 hung after a few uploads (pico_sync interop of the FreeRTOS port)

- **Defect.** After a random number of sessions (4 to 6 uploads, or a debugger session
  then two others) the board stopped: no answer, USB port stuck on the PC. Measured with a
  firmware built with `QJSX_FLASH_TRACE` (watchdog of 3 s fed by a task of core 0, records
  kept across its restart): every flash operation had completed (`flash_safe_execute`
  returned 0), no hard fault, no stack overflow (USB reader 636 words free of 1024, JS task
  11131 of 12288), the USB reader was waiting; when the feeder stopped, core 0 ran its idle
  task although the feeder was ready, and core 1 ran the FreeRTOS timer task ("Tmr Svc")
  for more than 2 s: the scheduler stayed suspended.
- **Cause.** With `configSUPPORT_PICO_SYNC_INTEROP` (FreeRTOS-Kernel V11.3.3, community
  port `GCC/RP2350_ARM_NTZ`, `port.c`), every pico_sync object of the SDK shares one event
  group, and a release from an interrupt (`vPortLockInternalSpinUnlockWithNotify` ->
  `xEventGroupSetBitsFromISR`) is deferred to the timer task. Our USB callback released a
  pico_sync semaphore from the USB interrupt at each received block; the SDK's stdio also
  uses pico_sync. The exact place where the timer task blocks was not found; the path is
  the port's. REPRODUCED outside qjsx (`temp/freertos-repro/`, about 200 lines: ISR
  `sem_release` + task `sem_acquire_timeout_ms` + `stdio_get_until` on core 0, `printf`
  on core 1, `flash_safe_execute` in a loop, host sending): hangs in 2-3 s with the
  interop; no hang without the flash loop, without host traffic, or with the interop off
  and task notifications. Draft issue for FreeRTOS-Kernel-Community-Supported-Ports:
  `temp/freertos-port-issue.md` (not posted).
- **Fix.** `ports/rp2350/main/board_rp2350.cpp`: the USB callback wakes the reader by a
  FreeRTOS task notification (`vTaskNotifyGiveFromISR`, `ulTaskNotifyTake` with the same
  20 ms); `FreeRTOSConfig.h`: `configSUPPORT_PICO_SYNC_INTEROP` 0 (the SDK's mutexes wait
  actively, briefly). Checked: 24 proxy suites in a row, then debugger / proxy / cdp twice
  without restart (72/72, 33/33, 53/53), then 8 proxy suites on the normal firmware.
- **Kept**: the measure `QJSX_FLASH_TRACE` (CMake option of the RP2350 port, OFF): watchdog,
  last flash step, USB reader phase, hard fault PC / LR, least free stacks, tasks running
  on each core when the feeder stopped, printed after the restart.

### The RP2350 firmware did not build

- **Defect.** `RESTART_FLUSH_MS` was defined both by `common/board/board.h` (since
  `device/board`, 2026-11-13) and by `board_rp2350.cpp`; `board::dataCapacity()` and
  `platform::randomBytes()` were missing.
- **Fix.** The port's constant renamed `USB_FLUSH_DELAY_MS` (100 ms, unchanged);
  `dataCapacity()` returns 0 (no file system); `randomBytes()` draws from `pico_rand`
  (seeded by the TRNG of the RP2350; `pico_rand` linked). Flashed: debugger 72/72, proxy
  33/33, cdp 53/53 on a board just restarted.

## 2026-11-16

### Unclear report of an out of memory, and errors reported twice

- **Defect.** Out of memory, the engine throws `null` when it has no room left to make
  the error (`JS_ThrowError2`): the program printed "Uncaught (in promise) null". An
  error made out of memory has no backtrace, and its `stack` (null) was printed as
  "null" glued to the next line; a text that could not be made printed "(exception)".
  An error thrown by the main module itself was printed twice: it rejects the promise
  of the module's evaluation and the module's own, with the same reason.
- **Fix.** `js::reportException` (`common/jsbind/jsbind_error.h`) says "null (out of
  memory? ...)" for a thrown null, "an exception whose text could not be made: out of
  memory?" when the text fails, and prints the stack only when it is a string.
  `Loop::reportRejections` (`common/runtime/loop.cpp`) skips a rejection whose reason (an
  object, or null) is the one just reported.
- **Verified.** By hand: a module that throws prints once; a loop that fills a 1 MB
  heap prints the out of memory line once. Tests in Debug.

### Timers of the PC 15.6 ms late (Windows)

- **Defect.** `platform::monotonicMs()` read `GetTickCount64`, which moves by steps of
  15 to 16 ms. A timer of the loop due in 1 to 10 ms woke up on time (the wait itself is
  precise), saw the clock unchanged, and expired only at the next step: every
  `setTimeout(1..15)` lasted about 15.6 ms on Windows (qjsx run, desktop agent, twin), and
  so did a send of the twin's RMT (its end is computed with the same clock). Found when
  the status LED of the client board's twin breathed in 1.5 s instead of 1 s.
- **Fix.** `monotonicMs()` reads `QueryPerformanceCounter` (`host/platform/platform_host.cpp`;
  19 ns per read instead of 1.4 ns, a few reads per turn of the loop).
- **Verified.** `setTimeout(10)` 15.53 -> 10.40 ms, `setTimeout(1)` 15.60 -> 1.46 ms;
  the twin's status LED breathes in 1.000 s; tests in Debug. High resolution waitable
  timers were measured too: not needed on this PC (a timed wait of 10 ms already lasts
  10.4 ms), kept aside in case a PC waits by steps of 15.6 ms.

### Peak of the JS region counted since the boot

- **Defect.** `RegionHeap` kept its peak since `init()`, and the ESP32 reserves the JS
  region once per boot. The memory map (`__memoryMap`, `QJSX_MEMORY_MAP`) printed as "peak"
  the most used by every program since the boot: a map taken while the client board's
  application was loading showed a 211 KB peak for 166 KB used, read as a 45 KB transient
  of the loading, when it was the previous run of the same application (≈ 211 KB once
  running). On the twin, the peak of a run equals what is used right after the loading.
- **Fix.** The peak starts again when the heap was empty (`RegionHeap::countUsed`,
  `common/runtime/region_heap.cpp`): the JS region serves one runtime at a time and a run
  frees every block, so the peak is the current run's. The desktop heap
  (`QJSX_JS_HEAP_MB`), shared by several runtimes, is never empty: its peak still counts
  from the start of the process.
- **Verified.** `tests/region_heap.test.js` (a block in an empty heap starts a new peak),
  tests in Debug. Not tried on a board.

### Twin: the parts of the project not found without `-p`

- **Defect.** `qjsx agent` run in the folder of a project (no `-p`) has the project folder
  ".", so the model of a part `"./twin/supply"` was imported as
  `"././twin/supply/model.js"`: `import()` resolved it from the importing module,
  `qjsx:twin/parts`, and failed ("could not load module 'qjsx:twin/twin/supply/model.js'").
  With `-p` and a path without "./" the name was read from the disk as is, so the tests
  did not see it.
- **Fix.** `modelFolder()` (`host/twin/js/parts.js`) gives an absolute folder
  (`resolve` of `stdlib/path`).
- **Verified.** The twin of the client board's application starts from its folder, page
  tried in the browser pane; new check in `tests/run-tests.sh` (the twinparts project run
  from its folder), tests in Debug.

## 2026-11-11

### Answer to `RESET` lost on the ESP32

- **Defect.** The agent handed the answer to `UartLink::send`, then `board::restart()`
  called `esp_restart()` at once: `uart_write_bytes` only copies the frame into the transmit
  buffer of the driver, so the chip could restart before the answer left, and the host waited
  for it in vain.
- **Fix.** `board::restart()` (`ports/esp32/main/board_esp32.cpp`) waits for the end of the
  transmission (`uart_wait_tx_done`, at most `RESTART_FLUSH_MS` = 100 ms) before
  `esp_restart()`. Since `device/board` (2026-11-13), `RESTART_FLUSH_MS` is 500 ms, in
  `common/board/board.h`, and also covers the open UARTs and USB serial functions.
- **Verified.** On the board: `qjsx device reset` answers ("reset done").

### `onData` callback freed while it runs (`net`, `serial`)

- **Defect.** The `net` and `serial` modules called the `onData` callback straight from
  their member. A callback that replaces itself (`connection.onData(...)` inside the
  callback, as the WebSocket handshake does when the socket takes the connection over)
  freed the running function: the interpreter then read a freed closure (segmentation
  fault, found by `tests/websocket.test.js`).
- **Fix.** Both call through a local copy of the callback, which keeps the function alive
  until the call returns, as `onClose` already did (`host/modules/net.cpp`,
  `host/modules/serial_module.cpp`; the serial module is now
  `common/device/serial_module.cpp`, which keeps the local copy).
- **Verified.** `tests/websocket.test.js`, tests in Debug.

### Minor defects with a local fix

Fixed together, after the review of `new-device.md` (user: "the small cleanups"):

- **Desktop `startLinks()`**: printed nothing when the accept thread could not start; it
  now says so on stderr, as `board.h` asks.
- **ESP32 `writeConsole()`**: compares with `rt::OUTPUT_STDERR` instead of the literal `2`.
- **`manifestMain`**: a "main" that `JS_ToCString` cannot convert (out of JS memory) no
  longer says "manifest.json has no main".
- **POSIX `serial`**: `tcgetattr` is checked; one stop bit and no RTS/CTS are set
  explicitly after `cfmakeraw` (`CRTSCTS` where the system has it); a read or a write
  interrupted by a signal (`EINTR`) goes on instead of closing the port. Not compiled (no
  POSIX build here).
- **Windows `listPorts`**: a registry value too long for the buffers (`ERROR_MORE_DATA`) is
  skipped; the list goes on.
- **CBOR `Reader::integer`**: an integer outside the `int64_t` range is refused instead of
  wrapping around to a negative number.
- **Agent `Fields`**: a payload with more than 16 pairs is malformed (the request is
  ignored, like any malformed message) instead of being half read.
- **CBOR `Writer::append`**: appending 0 bytes no longer calls `memcpy` with the null buffer
  of an empty writer.
- Also: stale header comments of `board.h`, `platform.h`, `runner.h` and `agent.h`
  (`Storage` threads, who gives the `Controller`), and `QJSX_NO_COMPILER` listed twice in
  `ports/cmake/qjsx.cmake`.
- **Verified**: tests in Debug on the PC. Not built for the ESP32 yet.

### Step over / step out stopping in unrelated code

- **Defect.** The debugger stub compared frames by the address of their `JSStackFrame` and by
  the depth of the stack. A step "over" the end of `first()` in `add(first(), second())`
  stopped in `second()`, called next from the same place of the C stack (same address). A step
  "over" an `await` stopped in a timer callback that ran meanwhile (shallower stack).
- **Second defect, found by the new test.** `core/debug.c` described the frames of async
  functions and generators as native frames (no module, number, pc nor slots): it only
  recognized the class `JS_CLASS_BYTECODE_FUNCTION`.
- **Fix.** An activation number per frame, given by the engine on demand, unique and never
  reused (`JSDebugFrame.id`), and `JSDebugFrame.is_async` ([engine-changes.md](engine-changes.md),
  L). The stub records the start frame and its callers when a step starts, waits for an
  `async` start frame, and ends the step at the next statement run when no recorded frame is
  left, as V8 ([architecture.md](architecture.md), 3.3). `js_class_has_bytecode()` in
  `core/debug.c` for the other defect.
- **Verified.** `tests/debugger.test.js` (72 checks, fixture `tests/fixtures/debuggee`: end
  of `first()`, `await` with a timer, step out of an async function resumed by a promise job),
  tests in Debug on the PC. Not yet: Release, original QuickJS tests, microbench, board.

### Very slow serial port on Windows

- **Defect.** `qjsx deploy` took 16 to 26 s to send 47 KB to the board at 921600 baud, and
  one attempt exceeded 60 s. Writing a single byte took from 51 ms to 6 s, always in steps of
  about 100 ms. A request could exceed its 3 s timeout and be sent again.
- **Cause.** In `host/modules/serial_module.cpp`, the port was opened in synchronous mode
  (`CreateFileA` without `FILE_FLAG_OVERLAPPED`). The reader thread (`readLoop`) stayed
  blocked in `ReadFile` for up to 100 ms (`COMMTIMEOUTS`), then started again at once. On a
  synchronous handle, Windows lets the operations through one by one: the `WriteFile` of the
  JS thread waited for the end of the `ReadFile` in progress, and the reader often got ahead
  of it again. During a send, the board waits for the request and emits nothing, so every
  read went to the end of its 100 ms. The board and the protocol were not at fault.
- **Fix.** The port is opened with `FILE_FLAG_OVERLAPPED`; every read and every write has its
  `OVERLAPPED` structure and its event (`beginOperation`, `endOperation`). Reads and writes
  are independent. The rest does not change (read that returns after 100 ms, `closing`
  flag). Since `device/serial` (2026-11-11), this Windows code is the PC driver
  `host/platform/serial_host.cpp`, under `common/device/serial_module.cpp`.
- **Verified.** On the board: a one-byte write takes 0 to 1 ms; sending 47 KB goes from
  16–26 s to 1.5 s (50 ms per 2 KB chunk, regular); the debugger passes 52/52 in 1.7 s. PC
  tests in Release and in Debug.

### Debugger test with a program already running

- **Defect.** `tests/debugger.test.js` failed if a program was already running on the device
  when it connected (seen on the board, with `debuggee` installed and its `spin` loop
  running). Its initial `STOP` stopped this program, hence an `EXITED` event; the test then
  waited for `STARTED` and received this `EXITED` ("program started: expected 32, got 31"),
  then everything was shifted.
- **Fix.** `expectStarted()` skips the `EXITED` events that precede the expected `STARTED`:
  the device always ends a program before launching the next one, so the `EXITED` of the old
  one necessarily arrives before. Any other event makes the check fail.
- **Verified.** PC tests in Release and in Debug; on the board, 52/52 with a program running
  at the time of the connection.

### Watchdog during a long computation (ESP32)

- **Defect.** A JS program that computed without yielding starved the idle task of core 1:
  ESP-IDF printed "task_wdt ... IDLE1" every 5 s.
- **Fix.** `platform::yieldIfDue()`, called by `Runner::interrupt`: a pause of one tick every
  100 ms. Explanations in `architecture.md` 5.5.
- **Verified.** On the board, no "task_wdt" in 17 s during the `spin` loop.

### "Serious" defects recorded by the agents that documented the code

The tests of `run-tests.sh` pass in Release and in Debug, but no test was written for these
defects in particular.

1. **`fs.rmSync` with `recursive` followed symbolic links and junctions**
   (`common/runtime/modules/fs.cpp`, `removeTree`).
   - Defect: it used `files::stat`, which follows links. A link to a folder inside the tree
     made the content of the target be deleted. Node uses `lstat` and only removes the
     link.
   - Fix: `removeTree` uses `files::linkStatus` (lstat; Windows junctions and links through
     the reparse point attribute). A link is removed itself, never the content of its
     target.
2. **`serial`, `SerialPort::write` after `close()`** (`host/modules/serial_module.cpp`, now
   `common/device/serial_module.cpp`: `PortState`, `releasePortState`).
   - Defect: `_state` was `nullptr` while `_open` was still true, hence a `nullptr`
     dereference. After a read error, the reader thread freed `PortState` while the JS still
     pointed to it: `write()` and `requestClose()` used freed memory.
   - Fix: `PortState` is reference-counted (JS side + reader thread). The last one closes the
     port and frees the state; `write` refuses a port whose state the JS has dropped.
3. **CBOR: bounds that overflowed** (`common/agent/cbor.cpp`).
   - Defect: `Reader::text`, `Reader::bytes` and `skip` (case of strings) tested
     `_position + argument > _size` with a 64-bit length coming from the link. A huge length
     made the test overflow, hence an out-of-bounds read; on 32 bits, the `(size_t)` cast
     also truncated the length. `skip` on a map computed `argument * 2`, which could
     overflow. The recursion of `skip` had no depth limit.
   - Fix: `fits()` bounds any length without overflow; `skip` is limited to 16 levels; maps
     are walked by pairs.
4. **Malformed zip package** (`common/runtime/package.cpp`, `Reader::open`).
   - Defect: the lengths of the name, of the extra and of the comment were not bounded by the
     end of the directory; on 32 bits, the additions of offsets could overflow. Result:
     out-of-bounds reads, including in `find()` (`memcmp`). After a failed `open()`, the
     entries already read stayed in the table.
   - Fix: 64-bit offsets and `within()`; entry name bounded; pointers computed after the
     check; table emptied after a failure.
5. **The common registry registered the `net` module**, which only exists on the host
   (`common/runtime/modules/modules.cpp` referenced `jsNewModule_net`).
   - Defect: the firmware would not have linked.
   - Fix: `net` is registered by `host/main.cpp`, no longer by the common registry.
6. **Size computation overflows in the stub** (`common/agent/debugger.cpp`).
   - Defect: the multiplications by a value coming from the network could overflow on
     32 bits, hence a buffer too small and a write outside the heap (`handleSetStops`:
     `(size_t)count * 4` and `sizeof(uint32_t) * (count + 1)`); in `handleCall`,
     `argumentCount` was not bounded; the `malloc` was not checked.
   - Fix: the number of offsets is compared with what remains before any multiplication;
     `CALL` is limited to 256 arguments.

### Allocations never checked

- **Defect.** `malloc` / `realloc` never checked (stub, `receiveBlock`, `registerName`...).
- **Fix.** All our code allocates through `memory::allocate` / `reallocate` / `release`
  (`common/runtime/memory.h`). Running out of memory is fatal there (`platform::fatal`), so
  the unchecked `malloc`s no longer exist. Tests OK on 2026-11-11.

### "Medium" defects

The tests of `run-tests.sh` pass in Release and in Debug, but no test was written for these
defects in particular. The POSIX / macOS branches were only reread, not compiled
(`pthread_condattr_setclock`, `poll`, `fseeko`, `MSG_NOSIGNAL`...). Step over / step out was
not fixed in this pass: it was fixed later the same day (see "Step over / step out stopping
in unrelated code" above).

- **Runner and debugger**:
  - STOP and DEBUG_ATTACH during startup;
  - PAUSE lost after SCRIPT_LOADED;
  - `hostGone` (`followHost`);
  - repeated requests (kept in the queue while they execute, last answer separate for
    agent / debugger);
  - double lock of `onMessage` (`resendAnswer`);
  - `attach` (`forgetAnswer`);
  - `_requestDepth` guard in `writeObject`;
  - truncated SET_STOPS (error, nothing applied);
  - mode of SET_EXCEPTIONS bounded;
  - `runDevice` resets the exit;
  - `formatDate` without `gmtime` (Hinnant's civil days);
  - invalid BigInt;
  - `flushSegment` without a copy when there is no text callback.
- **Runtime and platform**:
  - rejection of the last timer displayed;
  - `net`: socket state reference-counted, `closing` + `shutdown`, threads that wait with
    `waitReadable`, failure to start a thread, `connectDone`;
  - `MSG_NOSIGNAL` / `SO_NOSIGPIPE`;
  - link of the agent without a reader (`endLink`);
  - `finishUpload` (order described in the code);
  - recursive `Mutex` everywhere;
  - `Signal::wait` on a monotonic clock;
  - `files.cpp`: file on the path, `errno`, files of more than 2 GB, empty drive root,
    `readdir` error, `rename`;
  - timer delays (NaN, negative, too large: 1 ms like Node);
  - `fs`: `writeFileSync`, `encoding` getter.
- **jsbind**:
  - `Resolver` already settled or empty;
  - `js::fail` of the constructor in `js::create`;
  - `JS_EXCEPTION` argument in `callWith`;
  - calls outside a JS call (`detail::propagateException`);
  - `registerName` (deduplicated names, `thread_local`, 32768 at most);
  - exact bounds 2^63 / 2^64;
  - `JS_NewObject` checked;
  - `static_assert` beyond 64 `JS_EXPORT`.

### "Minor" defects

- **`process.exit` did not free the runtime**: it now ends the program, no longer the
  process ("process.exit" tests of `run-tests.sh`).
- **`setImportMeta` kept the `\` of Windows paths** in the `file:///` URL: fixed by
  `files::useSlashes`.

## Measures and findings

Results taken out of `TODO.md`: measurements and conclusions recorded nowhere else.

### The cost of a call from JS to native code, on the PC (2026-12-04)

Measured with qjsx-tests Release (module `profile_test`: `rawNop` a plain QuickJS C
function, `nop` a jsbind function, class `Bench`), 10 million calls, best of 5, the empty
loop (6 ns) removed: an empty JS function 14-15 ns, `rawNop()` 13-14 ns, `rawNop` with 5
numbers 16 ns, jsbind `nop()` 13 ns (its trampoline costs nothing measurable), jsbind
method `bench.nop()` 19.5 ns (method lookup + `JS_GetOpaque2`), `bench.add(1, 2)` 24 ns.
With gcc 16.2 for Windows `thread_local` is native TLS (`%gs` + `_tls_index`), not
`__emutls`. On the PC a native call costs about as much as a JS call; what costs is
the work done in JS (a JS method writing 6 numbers into a Float32Array: ~110 ns).
Then jsbind's number conversions were made to read the value's tag directly instead
of `JS_IsNumber` + `JS_ToFloat64` + `floor()` (common/jsbind/jsbind_convert.h,
"Numbers and booleans"; same values accepted, same errors; Release suite all passed):
no gain beyond the noise on the PC (`bench.add(1, 2)` 24.3 -> 24.0 ns); kept for the
boards, not measured there yet. Programs: `C:\Sandbox\qjsfx\temp\trial5-js\calls.js`
and `bench.js` (outside this repository).

### Drawing on a display from JS, on the ESP32 (WT32-SC01, 2026-11-17)

Measured while designing `stdlib/display` (architecture.md 5.4); the program for each is
in `temp/` (wtscreen, spibench, wtdisplay, wtcanvas, wtdraw, wtshow, wtgauge).
- A call from JS to native code costs about 0.25 ms (JS heap in PSRAM): drawing at once,
  with one SPI call per primitive, gave 2.7 ms a pixel and 1 s for a line across the screen.
- `transactionSync` of one segment of 2 bytes 1.3 ms, each segment 0.35 ms more; an array
  of numbers instead of a typed array 0.45 ms more (suspected: the conversion of each
  segment object; not proven).
- A canvas of the screen (307 KB in PSRAM): 82 ms to fill, 92 ms to send; 3.6 images a
  second drawn in JS, 4.4 with native primitives. A list of commands rendered band by
  band: 8.1, then 13.5 when the next image is listed during the send.
- The ST7796 shows nothing at 80 MHz; 40 MHz works (61 ms for a full screen of wire).
- Fixed point with 64-bit integers is no faster than float on the ESP32 (a 64-bit
  multiply or compare is a library call); with 32-bit integers the arcs went from 37 to
  19 ms an image. The details are at the top of common/draw/draw.cpp.
### Idle GC: useless for the client board's application

- **Question.** Would a GC pass run while the loop waits (the user's idea) help a board
  without PSRAM?
- **Measure.** The client board's application, copied into a probe project, run on the
  board with the `__gc()` probe of the measure option `QJSX_MEMORY_MAP`: the JS heap stayed
  at 200.8-201.6 KB for 30 s, and NO automatic pass ran (everything is freed by the
  reference counts: the application makes no cycles). A forced pass took about 3 ms and
  freed nothing.
- **Conclusion.** Nothing to gain for that application; to reconsider for a program that
  makes cycles.

### JS region against the shared heap, measured again with the flash in QIO

- **Measure.** `temp/allocfull` and `temp/allocbench` on the client board (ESP32-S3 without
  PSRAM), flash in QIO, logs `temp/alloc*-qio.log`; times region / shared heap: compute
  1263 = 1263 ms, arrays equal, closures 553 / 546 ms (the +85 % measured in DIO is gone:
  it was the flash), JSON +8 %, properties +24 %, objects +24 % (in DIO the region was 9 %
  faster: noise of the code placement), string building +64 % (the same in DIO and QIO):
  strings of 400 and 2400 bytes x2.2 and +64 %, strings of 100 bytes equal.
- **Lead.** Blocks of more than 128 bytes go to the `RegionHeap`, whose code runs from the
  flash behind the 16 KB instruction cache, while ESP-IDF's heap (the shared heap) runs
  from IRAM. Trying the `RegionHeap` in IRAM (a low level setting) is postponed by the user
  (TODO.md).

### Speed of the client board after the package executed in place

- **Measure.** `temp/allocbench` on the client board, firmware with the package executed in
  place (engine change S) against the firmware just before: identical to the millisecond
  (compute loop, arrays, strings, small objects), except the creation of functions in a
  loop, twice slower (532 -> 1146 ms for 20,000). The benchmark's package was in RAM, so
  the flash is not the cause. Not proven; the lead is still the 16 KB instruction cache
  (the place of the code changes from one firmware to the next).

### Flash in QIO on the ESP32-S3 boards

- **Done.** `CONFIG_ESPTOOLPY_FLASHMODE_QIO` in the `sdkconfig.board` of the client board,
  of the YD-ESP32-S3 and of the ESP32-S3-DevKitC-1 N8R8. On the client board the waits
  got about 1.6 times faster. A `toggle()` loop on GPIO20: 244 kHz in DIO as in QIO (the
  interpreter loop stays in the cache).

### Memory map of the client board

- **Measure option** `-DQJSX_MEMORY_MAP=ON` (global `__memoryMap(title)`), raw output in
  `temp/histo/map-clean.txt`. Static RAM of the firmware: 72.6 KB (code in RAM 43.5 KB,
  `.data` 16.5 KB, `.bss` 12.6 KB).
- **Three pockets of RAM found**: (1) the JS task's stack of 48 KB, 41.3 KB never used
  (the board's stack is 32 KB since, which gave 16 KB more to the JS region); (2) a 32 KB
  heap at 0x3fcf0000 and the 7.8 KB RTC heap, entirely free, which the JS region (one
  block of the main heap) cannot take: not used yet (TODO.md); (3) a "211 KB peak for
  166 KB loaded", which was a measure artifact (history.md "Peak of the JS region counted
  since the boot").
- **On the twin** (PC, 64-bit values): the peak of a run equals the heap used just after
  loading (284.2 KB), then 300-304 KB while running (316 KB at most); the 45 KB between
  "loaded" and "running" are the live memory of the application (about 57 async functions
  waiting, 102 closures, 313 objects, 55 shapes, 4 ArrayBuffers). An earlier measure of the
  same application on the twin gave 380 KB, 400 KB at most (before the engine's memory
  work).

### Trial projects of the twin page

- `temp/scopedemo` (`qjsx agent -p temp/scopedemo`): the analyzer; `temp/pwmdemo`: four PWM
  outputs and a turning RGB LED, deployed on the agent of `temp/togglestress`;
  `temp/togglestress`: an endless `toggle()` loop: the page does not saturate, but
  `twin.state` is sent at each turn, 127 KB/s (TODO.md); `tests/fixtures/twinparts`: the
  parts.
