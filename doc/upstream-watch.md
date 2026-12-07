# Watching QuickJS and its forks for fixes

The engine of qjsx is QuickJS by Fabrice Bellard, version 2026-06-04
(`engine/qjs-bellard/VERSION`), split into files and modified (`engine/qjsx`,
`doc/engine-changes.md`). Its author and the forks keep fixing defects after that
release. This page is the procedure to look for them from time to time (every few
months, or before a release), to decide with the user which ones to take, and to take
them. The log at the end records each review.

## 1. Where to look

| Source | What | License | What we may take |
|---|---|---|---|
| [bellard/quickjs](https://github.com/bellard/quickjs) commits and closed issues | the upstream of our engine | MIT, as our engine | the fix itself (it is our engine's code) |
| [quickjs-ng/quickjs](https://github.com/quickjs-ng/quickjs) | a community fork, close to upstream | MIT | the technique; the code only with the user's agreement |
| [lynx-family/primjs](https://github.com/lynx-family/primjs) merged "[BugFix]" pull requests | a fork of an older QuickJS, its own GC | Apache-2.0 | the technique only (user's rule: no code, names or formats taken) |
| security advisories (CVE search "quickjs") | reported vulnerabilities | — | the technique |

Start from the date of the last review (log below). On GitHub:

- upstream commits: `https://github.com/bellard/quickjs/commits/master`, then the older
  pages; the commit page (`/commit/<hash>`) gives the message and the changed lines;
- closed issues: `https://github.com/bellard/quickjs/issues?q=is%3Aissue+is%3Aclosed`;
- PrimJS: `https://github.com/lynx-family/primjs/pulls?q=is%3Apr+BugFix+is%3Amerged`;
- quickjs-ng: its commits and its releases notes.

Never put a name, address or project detail of the user in a request (search words
only).

## 2. Deciding whether a fix concerns qjsx

For each fix found:

1. **Find the code in qjsx.** `doc/quickjs-map.md` maps the functions of `quickjs.c` to
   the split files; Grep `engine/qjsx` for the function name. `engine/qjs-bellard/` is
   the unmodified 2026-06-04 copy, to compare with.
2. **Is the defect there?** Read our code: same code, already different (a qjsx change,
   or the fork's code never existed in upstream: "fork only"), or not applicable. Write
   a few lines of JS that would show it.
3. **Touches a qjsx change?** Grep `qjsx:` near it and read `doc/engine-changes.md`: a
   fix there is harder to take.
4. **32-bit devices.** On the boards `JS_LIMB_BITS` is 32 (64 on the PC) and values are
   NaN-boxed: a defect around BigInt limbs, number boxing or sizes may be worse there
   (BigInt.asUintN was wrong for every width of 32 bits and more on a board, only for 64
   and more on the PC). Run the test on a board when it matters.
5. **Severity**, the scale used to sort the list given to the user:

| Severity | Meaning |
|---|---|
| CRITICAL | memory safety: use-after-free, out-of-bounds read or write, a crash reachable from JS or from loading a package |
| HIGH | wrong result in common code, a hang |
| MEDIUM | wrong result in rare cases, conformance with a practical impact (a time quadratic in the input, a watchdog on a board) |
| LOW | messages, cosmetic, obscure conformance |

Also weigh how reachable it is on a device: no compiler on a board (literal regexps and
functions are compiled on the PC, only `new RegExp` and the like run there), a heap
limit (out-of-memory paths are reached more often), packages built by the tool only
(bytecode from elsewhere is not loaded).

This search reads many pages and files: it can be given to agents (Opus, high effort),
one per source, read-only, each returning a table sorted by severity (commit or PR,
one line, present in qjsx?, where, touches qjsx code?, size, a JS snippet). Check what
they report before relying on it: they read code, they do not run it.

## 3. Deciding with the user

Give the user one list sorted by severity, with for each: what it does, where, how it
shows, the size of the fix, the risk. The user decides which ones are taken. Nothing is
changed in the engine before that (`CLAUDE.md`: engine changes are agreed first).

Keep that numbered list in a file (`temp/`, or its lines in the log below): the numbers
of the fixes set aside mean nothing once the conversation is gone (lost for the review
of 2026-12-07).

## 4. Taking a fix

For each fix agreed:

1. **The change**, in `engine/qjsx`, commented `qjsx:` (what was wrong, where it comes
   from: upstream commit or fork pull request, and for a fork "technique only, no code
   taken").
2. **A test** that fails before and passes after, in `tests/` and `tests/run-tests.sh`;
   on a board too when it depends on 32 bits or on memory.
3. **`doc/engine-changes.md`**: a new section (the next letter after the last one; AA
   for BigInt.asUintN), and a line in "Files touched".
4. **`bash tools/quickjs-split/engine-diff.sh`** to refresh `doc/engine-changes.patch`.
5. **`BC_VERSION`** bumped if the bytecode or its serialization changes (then a
   firmware must be flashed before new packages are deployed).
6. **QuickJS's own tests and the microbench** (`tools/quickjs-split/test/run.sh`, see
   `CLAUDE.md` "Build"): build `C:\temp\qjs-engine-test` again, then
   `PATH="/c/tools/gcc-ucrt-16.2/mingw64/bin:$PATH" bash tools/quickjs-split/test/run.sh
   /c/temp/qjs-engine-test /c/temp/qjs-update/v2026-06-04/quickjs-2026-06-04 1`
   (qjs-split needs the DLL of the compiler: without that PATH every split test fails
   with exit code 127). The table compares with the ORIGINAL engine: when the compiler
   changed since the last tables (gcc 16.2 on 2026-12-07 sped the original up much more
   than the split), measure the split against the same engine WITHOUT the new changes,
   built by the same compiler: a copy of `engine/qjsx` in `C:\temp` with `git diff` of
   the engine applied in reverse (`patch -R`), a copy of the bench folder whose
   makefiles point to it, then both `qjs-split` run in turns (`microbench.js` takes
   test names to run only some). That is how the cost of fix no. 6 of AB was found
   (30 % on a for-of).
7. **`doc/history.md`** (and out of `doc/known-bugs.md` if it was there), **CHANGELOG.md**
   (a line under "Fixed"; "the firmwares must be flashed again" when devices are
   concerned).
8. **The log below**: what was taken, what was set aside and why.

When upstream publishes a new release, taking it whole (`tools/quickjs-split/regen.sh`,
then the qjsx changes again) is another way: a much larger work, to discuss with the
user.

## 5. Log of the reviews

| Date | Sources and period | Taken | Set aside (why) |
|---|---|---|---|
| 2026-12-07 | upstream issue #557; PrimJS BugFix pull requests up to #581 (Dec 2026); upstream commits from the release 2026-06-04 (commit 3d5e064) to the master of 2026-11-28 (commit 1febd3c), 164 commits | BigInt.asUintN / asIntN (engine change AA, technique of PrimJS #462); 21 fixes of engine change AB (`doc/engine-changes.md` AB: 2519774 (technique only), 56d38b8, d28175a, 557d843, 0943061 (withResolvers part), cd97c2b, 3579302, b50e8fc, 817509a, fa8665b, 5febaaa, 55c5f0b, b19b2ec (spread part), ef661c3, 7852f3a, 3c4c6ed, e25861c, 5e0646c; PrimJS #528 (two fixes) and #521) | nos. 11, 20 and 24-29 of the numbered list given to the user ("later", user) and the fixes rated LOW. That list was not kept in a file: the next review starts again from the upstream commits after 3d5e064 not named in AB (62 of them are titled as fixes; many concern Intl, Temporal or quickjs-libc, absent from qjsx) and from PrimJS after #581 |
