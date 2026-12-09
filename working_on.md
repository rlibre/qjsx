# Working on: defects of the debugger and the device agent

Found on 2026-12-08 by a review of the debugger chain (agent, stub, proxy, CDP server,
engine debug support). None of them is in `doc/known-bugs.md`. "Checked" means the code
was read and the defect confirmed; the others come from the review agents, who say they
checked them in the code, and still need a look. Once fixed, a defect moves to
`doc/history.md` (with what was done).

Trust assumption (user, 2026-12-08): the tool and the agent listen on a private network;
attacks from that network or from the PC itself are out of scope. Defects that only
matter against such an attacker (e.g. no Origin / Host check on the debugger's
WebSocket) were left out of this list.

- [ ] Write that assumption down where the user will choose (architecture.md, the
  manual's debugging guide...).

## Serious: program stuck, crash, tool stopped

1. DONE 2026-12-08 (`doc/history.md`). **A new host does not end the previous debug
   session on a serial board** (checked).
   HELLO only forgets the kept answers (`common/agent/agent.cpp:286`); only `attach()`
   calls `hostGone()`, and a serial board calls `attach()` once, at boot. After Ctrl+C
   on `qjsx debug`, the next `qjsx deploy` starts a program that waits forever at its
   first SCRIPT_LOADED. The old host's queued requests also keep their ids: the new host
   counts from 1, so its request with the same id is dropped as a repeat and it gets the
   old one's answer.
2. DONE 2026-12-08 (`doc/history.md`). **A VS Code client replacing another unhooks the
   new session** (checked).
   `DebugSession.detach()` puts back the handlers it saved
   (`host/js/debugsession.js:144`), over those of the new session: SCRIPT_LOADED is no
   longer acknowledged, pauses never reach VS Code, the board stays frozen.
3. DONE 2026-12-08 (`doc/history.md`). **`qjsx debug` can stop by itself** (checked). `onPaused` is async and called with no
   catch (`host/js/debugsession.js:416`); the tool runs with `exitOnUncaught`
   (`host/host.cpp:155`): a request timing out, or the client leaving while a pause is
   being shown, ends the tool with code 1. A WebSocket message `null` does the same
   (`host/js/cdp.js:246`, destructured outside the try).
4. DONE 2026-12-08 (`doc/history.md`). **Desktop agent and twin: two threads inside
   `Agent::receive()`** (checked).
   `acceptThread` starts the new reader without waiting for the old one to leave
   (`host/platform/board_host.cpp:282`): frame decoder and open `FILE*` used by both
   without a lock (write past a buffer, file closed twice).
5. DONE 2026-12-08 (`doc/history.md`). **Half a frame shown as console text** (checked). On a serial link `flushText()`
   flushes the pending bytes when they end with 0x0a (`host/js/frames.js:194`), even in
   the middle of a frame received in two pieces; the event is lost (a lost SCRIPT_LOADED
   leaves the program stuck).
6. DONE 2026-12-08 (`doc/history.md`). **ESP32: recursive size of /data on a 4 KB stack.** `usedBytes` goes one call deeper
   per folder level (`common/agent/data_files.cpp:86`), on the agent-link task (sent
   with every INFO): about fifteen nested folders could overflow it at the next
   `qjsx device info`. To try on a board.

## The debugger shows wrong things

7. DONE 2026-12-08 (`doc/history.md`, engine change AD). **Pause on exception: wrong line and wrong variables** (checked). The pc given to the
   hook is already past the `throw` (`engine/qjsx/core/interpreter.c:2859`): the pause is
   shown on the next statement or on the `catch` line. The fixture's `failSoftly()` has
   this case; its test does not check the line.
8. DONE 2026-12-08 (`doc/history.md`, engine change AE). **Steps miss stops on return from some calls** (checked). The caller's dispatch table
   is refreshed only after the ordinary call opcodes (`REFRESH_DEBUG_DISPATCH`,
   `interpreter.c:518`), not after `OP_apply` (call with `...args`), getters / setters,
   iterators / generators. E.g. a step over from a getter no longer stops in its caller.
9. DONE 2026-12-08 (`doc/history.md`). **Long strings made by concatenation shown as `undefined`** (checked). Ropes
   (`JS_TAG_STRING_ROPE`) are not handled by `writeValue`
   (`common/agent/debugger_values.cpp:268`, only `JS_TAG_STRING`).
10. DONE 2026-12-08 (`doc/history.md`). **Variables with a non-ASCII name are invisible** (checked): `const température` is
    not shown and cannot be evaluated (`host/js/debuginfo.js:42`, ASCII-only regex).
11. DONE 2026-12-08 (`doc/history.md`). **A BigInt outside int64 in a frame makes every evaluate in that frame fail**
    (checked): it cannot be read back (`debugger_values.cpp:741`).
12. DONE 2026-12-08 (`doc/history.md`, engine change AF). **Long strings cut without a mark, sometimes inside a UTF-8 character** (cut at
    `Debugger::maxString()`, `debugger_values.cpp:272`); `evaluate` then sends the cut
    copy back as the variable's value (`s.length` 2048 instead of 5000).
13. DONE 2026-12-08 (`doc/history.md`). **GET_SLOTS and GET_STACK answers have no size budget** (GET_PROPERTIES has one;
    `common/agent/debugger.cpp:982`, `:1027`): a few long strings in a frame and the
    answer is "answer too large" (`agent.cpp:1049`): empty Variables panel and stack.
14. DONE 2026-12-08 (`doc/history.md`). **A PAUSED event too large is dropped silently** (`debugger.cpp:1598`): the program
    stays paused and VS Code does not know it.
15. DONE 2026-12-08 (`doc/history.md`, engine change AG). **An exception rethrown at the end of a `finally` is reported twice**
    (`engine/qjsx/core/debug.c:210`).
16. DONE 2026-12-08 (`doc/history.md`). **`-0` becomes `+0`** when a value goes from the PC to the board
    (`host/js/cbor.js:150`).

## Leaks and states left behind

17. DONE 2026-12-08 (`doc/history.md`). **The "console" object group is never released on the board while the program
    runs** (checked): `Runtime.releaseObjectGroup` is ignored (`host/js/cdp.js:59`);
    each evaluation in the debug console keeps memory on the board.
18. DONE 2026-12-08 (`doc/history.md`). **An interrupted program or file upload is never dropped** (checked): the buffer
    stays in RAM and a hidden `.qjsx-part` file on /data; `_uploading` is reset neither
    by `attach()` nor by HELLO (`agent.cpp:625`). If host A sent everything but
    UPLOAD_END, a host B sending UPLOAD_END installs A's package.
19. DONE 2026-12-08 (`doc/history.md`). **Ghost breakpoints stay active on the board**, unseen by VS Code: a client gone
    during the attach (its `addBreakpoint` lands in the next client's map,
    `cdp.js:520`); a breakpoint removed while it was being set (`cdp.js:826`); a refused
    `setBreakpoint` kept anyway (`cdp.js:812`).
20. DONE 2026-12-08 (`doc/history.md`). **An error while loading a function crashes the tool** (checked). The board answers
    `{EXCEPTION}` (`debugger.cpp:1180`), the tool reads `.get(KEY.VALUE)[1]`
    (`debugsession.js:693`, `:721`): "cannot read property '1'" instead of the board's
    error.
21. DONE 2026-12-08 (`doc/history.md`). **A failed attach stays failed** for the whole client until it reconnects
    (`ensureSession`, `cdp.js:316`).
22. DONE 2026-12-08 (`doc/history.md`). **`callFunction` can cache a handle of a previous run**, gone from the board: later
    calls of the same function fail until the end of that run
    (`debugsession.js:706`).
23. DONE 2026-12-08 (`doc/history.md`, engine change AH). **`process.exit()` typed in the console during a pause is swallowed**: the program
    goes on after RESUME (`handleCall`, `debugger.cpp:1207`).

## Wrong behaviour

24. DONE 2026-12-08 (`doc/history.md`). **`throwOnSideEffect` is ignored**: js-debug evaluates expressions for completions
    and hovers; typing `relay.toggle().` in the console would probably call `toggle()`
    on the board. To check with js-debug.

## Minor

- NOTED in `doc/known-bugs.md` 2026-12-09, not fixed (user: rare, debugging only). Found
  while fixing point 2: a request whose answer was lost runs a second time when resent
  after another debugger request was answered.

25. DONE 2026-12-09 (`doc/history.md`: a bound of 32 MB, user). UPLOAD_BEGIN's size truncated to `size_t` on 32-bit boards (`agent.cpp:625`, only
    `size > 0` checked): a buggy host can install an empty package.
26. NOTED in `doc/known-bugs.md` 2026-12-09, not fixed (user). STARTED can name the wrong build id, in a very narrow window
    (`common/agent/runner.cpp:229`).
27. DONE 2026-12-09 (`doc/history.md`). "cannot store a package of this size" (`agent.cpp:675`) when the real cause is the
    slot still being used by the program.
28. DONE 2026-12-08 with point 18 (`doc/history.md`). Names ending in `.qjsx-part` collide with the agent's temporary files
    (`data_files.cpp:20`).
29. Stale `errno` after a failed `fwrite`; reads past 2 GB fail on Windows (`fseek` with
    a `long`, `data_files.cpp:297`).
30. UPLOAD_BEGIN erases the flash while the tool waits 3 attempts of 3 s
    (`host/js/deploy.js:139`, `host/js/device.js:175`): a package of about 1 MB or more
    fails wrongly.
31. HTTP / handshake writes not guarded against a closed connection
    (`host/js/websocket.js:517`, `:553`): may stop the tool.
32. A `#` or `?` in the project path breaks the scripts' URLs (`cdp.js:1225`).

## Found while fixing point 8 (2026-12-08)

33. **A breakpoint on a `return x;` line stops twice**: at the statement start, then again
    at the return position of the same statement (reason "breakpoint", with the return
    value), because a breakpoint covers every offset of its statement. A step out from
    the first stop lands on the second. Seen with `get value() { return 21; }`.
34. **The pause-on-exceptions mode outlives its debug session on the device**: a session
    attached after another one that asked for "all" pauses on every exception until it
    sets a mode itself (js-debug always does; `DebugSession` users may not).

## Found by the style pass of host/js (2026-12-09)

Reported by the agents that restyled these files (none of them checked yet: read the
code first). They change nothing of the style pass, which kept the behaviour as it was.

35. **`cdp.js` `scopeVariables()` uses a pause that may be gone**: after `await
    this.session.scopes(level)` it writes into `this.pause.scopes` without checking
    that the pause is still the same. A resume during the request: a TypeError on
    `null`; a new pause during it: the old pause's variables cached for the new one
    (VS Code shows wrong variables).
36. **`cdp.js` `addBreakpoint()` keeps a breakpoint whose `urlRegex` is invalid**:
    `matchesUrl()` throws in `bindBreakpoint()` after the breakpoint is kept; the
    command fails, the breakpoint stays and fails again (a `breakpoint:` status) at
    every run start.
37. **`debugsession.js` `queueEvent()`**: an asynchronous `onError` that rejects
    leaves `this.events` rejected: every later event skips `handleEvent()` and goes
    to `onError`.
38. **Names inherited from `Object.prototype` taken as table entries**: `cdp.js`
    `handle()` calls `COMMANDS["constructor"]` / `"toString"` instead of answering
    "not found"; `debugsession.js` `setPauseOnExceptions("toString")` sends a
    function as MODE.
39. **`debugsession.js` imports `SLOT_KIND` without using it.**
40. **`inflate.js` `HuffmanCode` does not refuse over-subscribed or incomplete code
    lengths**: a damaged stream decodes garbage (or reads an undefined symbol)
    until the Adler-32 check at the end, instead of a clear error at once.
41. **`image.js` `encodeImage()` (exported, also used by tests/clip.test.js) does not
    check that width and height fit 16 bits**: `setUint16` cuts a larger size
    silently (`decodePng` limits a PNG to 4096, direct callers are exposed).
42. **`image.js` `to8Bits()`**: truncates 16-bit samples (high byte) but rounds the
    samples of 1 to 4 bits; an inconsistency, not a crash.

## Found by the review of lib/stdlib (2026-12-09)

Checked in the code (detail and the style findings: `temp/review-stdlib.md`).

43. **`ui/theme.js` `Theme._prepare()` returns before setting `scale`** when the styles are
    not a function (`new Theme({ styles: {...} })`, or a default theme reused by a
    second Ui): `scale` stays 1, `ppi` is ignored, the drag threshold and the scroll
    bars stay raw pixels (on the Tab5, 8 px is under 1 mm: a tap becomes a scroll).
44. **`ui/component.js` `add(child, index)` of a child already there** removes it before
    inserting: the indexes shift (`[a, b, c]`, `add(a, 2)` gives `[b, c, a]`, not
    `[b, a, c]`).
45. **`ui/list.js` `List` default rows: `style.gap || 8`**: a gap of 0 cannot be chosen, 8 is
    not scaled (the default theme gives `List::item` no gap). Same family: raw pixel
    fallbacks `?? 3`, `?? 1`, `?? 44`.
46. **`path.js` `basename("README", "")` gives `""`** (`endsWith("")` is true, then
    `slice(0, -0)`); Node gives `"README"`. Common: `basename(name, extname(name))`.
47. **`path.js` `extname("..")` gives `"."`**; Node gives `""`.
48. **`path.js` `dirname("a//b")` gives `"a"`**, Node `"a/"` (Node keeps repeated
    slashes); align with Node or write the difference in `path.d.ts`.
49. **Names inherited from `Object.prototype` accepted as types**: `rgbled.js` 93,
    `display.js` 213, `touch.js` 223-224 (`"toString"`, `"constructor"`): an error far
    from its cause instead of the RangeError (same family as 38).
50. **`display.js` `type: "builtin"`**: when `new Pwm(backlight)` throws, the `Screen`
    opened just before is not closed (the SPI path closes everything).
51. **`touch.js` `bus: null`**: `#ownsBus` is false (`=== undefined`) but `??` opens an
    I2c that `close()` never closes.
52. **`scroll.js` `paint()` without try / finally**: when the program's `draw` throws,
    the origin and the clip stay set (the next drawing is moved and cut until the next
    show / clear).
53. **`scroll.js` `handleTouch()`**: a finger put down outside the view and moved into
    it is taken as put down where it entered: the program loses its finger, and a
    phantom `tap` when lifted within 8 px.
54. Latent: `scroll.js` `Momentum.start()` does not stop a momentum going on (the old
    interval is never cleared, then a TypeError every 16 ms); not reached today (callers
    stop it first).

## Found by the style pass of lib/stdlib (2026-12-09)

Reported by the agents that restyled these files; 58 and 60 checked in the code, the
others to check first.

55. **`ui/controls.js` `Slider.#fit`**: the value may end on `max` off a step (min 0,
    max 10, step 4, value 10: `round(2.5) * 4 = 12`, clamped to 10; the web gives 8).
56. **`ui/controls.js` `Slider.value = NaN`**: no error, the value stays NaN, and each
    assignment draws again (`NaN !== NaN`).
57. **`stdlib/ui` without a `width` / `height` for the parts `track`, `thumb`, `box`** in
    the theme: positions become NaN without a message (`Switch.draw`, `Checkbox.draw`).
58. **`ui/base.js` `parseRule`: `STATE_BITS[name]` finds the names inherited from
    `Object.prototype`**: `"Button:constructor"` is accepted (a function `|` gives 0,
    `stateCount` 1): a rule that always applies instead of the TypeError (family of 38,
    49).
59. **`ui/list.js` `set items` does not reset the pressed row**: the list replaced while
    a finger is down, `onClick` at the lift gets the item of the new list at that index.
60. **`ui/component.js` `#resolve`: `colors[name]` finds the names inherited from
    `Object.prototype`** (`theme.colors` is a plain object): `backgroundColor:
    "constructor"` becomes the function `Object` instead of null; the error shows far
    away, when drawing (family of 49).
61. **`display.js` `setClip()` without arguments, or with `x` undefined instead of
    null**, does not remove the clip: `Math.max(0, undefined)` is NaN, written 0 in the
    Int16Array: a 0x0 clip that cuts everything drawn after it.
