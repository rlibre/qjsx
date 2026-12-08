/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Debugger stub: the device side of the debugger (portable C++, same code on
// the ESP and in the desktop agent). It answers the debugger requests of the
// agent protocol (host/js/protocol.js, kinds DEBUG_ATTACH..RELEASE) with
// the engine debugger API (engine/qjsx/quickjs-debug.h).
//
// Threads. Requests arrive on the transport thread (post()) and are queued.
// They run on the JS thread:
//   - while the program is paused (in the hook): all requests, in the pause
//     loop, until RESUME / STEP / DEBUG_DETACH;
//   - while the program runs JS code: from the interrupt handler (poll()),
//     only the requests that run no JS code ("light" ones: PAUSE, SET_STOPS,
//     SET_EXCEPTIONS, DEBUG_ATTACH, DEBUG_DETACH, LIST_SCRIPTS); the others
//     wait;
//   - while the program is idle (event loop waiting): from a loop message.
// Without a running program, DEBUG_ATTACH, DEBUG_DETACH and SET_EXCEPTIONS
// are answered at once; the other requests get an error.
//
// The debugging state (attached, exception mode) outlives a run: a program
// started again (RUN, RESET) is debugged too; the host sets its stops again
// when the modules are loaded (SCRIPT_LOADED).
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "quickjs.h"
#include "quickjs-debug.h"
#include "cbor.h"
#include "loop.h"
#include "platform.h"

namespace agent {

class Agent;

// Shortest string of a value cut down to fit in a message (a page of
// variables, a PAUSED event): the strings are halved down to it.
const size_t MIN_PAGE_STRING = 64;

class Debugger {
public:
    /**
     * Debugger of the device answered by 'agent' (not owned). Not attached,
     * no exception pause, no run.
     */
    explicit Debugger(Agent *agent);

    /**
     * Frees the queued requests and the handle table. finish() must have run
     * before (the JS values of the handles are not freed here).
     */
    ~Debugger();

    Debugger(const Debugger &) = delete;
    Debugger &operator=(const Debugger &) = delete;

    // ### transport thread ####################################################

    /**
     * A debugger request: the whole CBOR message [kind, id, payload] (copied).
     * Transport thread. Queued for the JS thread while a run exists, else
     * answered at once (see the top of this file). A message that does not
     * decode is dropped without answer, and so is a request repeated while it
     * is still queued or running (its answer comes once).
     */
    void             post(const uint8_t *message, size_t size);

    /**
     * The host is gone (or another one said HELLO): debugging off, a paused
     * program goes on, the requests of a previous host still waiting in the
     * queue are dropped without answer. Transport thread; the JS thread
     * removes the hook and the stops at its next debug event or when it next
     * processes the queue.
     */
    void             hostGone();

    // ### any thread ##########################################################

    /**
     * A run is about to start (before start()): forgets the abort of the
     * previous run. Any thread; the runner calls it under its own lock, with
     * the run marked as running, so that abortRun() from then on is kept.
     */
    void             prepareRun();

    /**
     * The run is being stopped: leaves a pause at once (and the wait for
     * RESUME after a module load). Any thread; kept until the next
     * prepareRun().
     */
    void             abortRun();

    // ### JS thread ###########################################################

    /**
     * A run starts (loop created, nothing evaluated yet): registers the
     * debugger as a source of 'loop' and installs the hook if attached.
     */
    void             start(JSContext *ctx, rt::Loop *loop);

    /**
     * The run has ended: hook removed, handles and script list freed, the
     * requests still queued are answered with an error.
     */
    void             finish();

    /**
     * From the interrupt handler of the runtime: runs the queued light
     * requests, cheap (one atomic read) when the queue is empty.
     */
    void             poll();

    /**
     * A module was loaded and is not evaluated yet. Records its name for
     * LIST_SCRIPTS; while debugging, tells the host (SCRIPT_LOADED) and
     * waits for RESUME.
     */
    void             moduleLoaded(const char *name);

private:
    struct Request;
    struct Handle;
    struct Fields;
    enum class StepMode { None, Any, Over, Out };   // Any: step into, or a PAUSE request
    enum class Context { Running, Idle, Paused };   // state of the program when a request runs

    // ### queue ###############################################################

    /**
     * Marks the first waiting request (the first light one if 'lightOnly')
     * as taken and returns it, or nullptr. It stays in the queue (a repeat
     * of it is dropped) until finishRequest().
     */
    Request         *takeRequest(bool lightOnly);

    /**
     * A taken request has been answered: removes it from the queue and frees it.
     */
    void             finishRequest(Request *request);

    /**
     * True if a request of host session 'session' with this id is in the
     * queue, waiting or running (_signal held).
     */
    bool             isKnownRequest(int64_t id, uint64_t session);

    /**
     * Unlinks the waiting (not taken) requests of the host sessions other
     * than 'session' and returns them as a list, to be freed by the caller
     * (_signal held). A taken request stays: it is running further up the
     * JS stack; its answer will be dropped by the agent.
     */
    Request         *unlinkStaleRequests(uint64_t session);

    /**
     * JS thread: runs the queued requests allowed in 'context' (only the
     * light ones while JS code runs). Also removes the hook if the host left.
     */
    void             processRequests(Context context);

    /**
     * True for the requests that run no JS code and need no pause, so they
     * can run from the interrupt handler.
     */
    static bool      isLight(int64_t kind);

    /**
     * True for the requests that only change the debugging state
     * (DEBUG_ATTACH, DEBUG_DETACH, SET_EXCEPTIONS).
     */
    static bool      isStateRequest(int64_t kind);

    /**
     * Transport thread, no run, _signal held: applies a request that only
     * changes the debugging state. Returns nullptr if applied, else the
     * error to answer (static text).
     */
    const char      *applyWithoutRuntime(int64_t kind, const Fields *fields);

    /**
     * JS thread, at the end of a run (finish()): answers a request still
     * queued. One that only changes the debugging state is applied as
     * without a run; the others get "the program has ended".
     */
    void             answerOrphan(const Request *request);

    /**
     * JS thread: true while the host is attached. When it has left
     * (hostGone), first removes the hook and every stop.
     */
    bool             followHost();

    /**
     * Loop callback (JS thread, program idle): runs the queued requests.
     */
    static void      onLoopMessage(void *opaque, const rt::Message *message);

    // ### requests (JS thread) ################################################

    /**
     * Decodes 'request' and calls the handler of its kind. A request that
     * does not decode is dropped without answer.
     */
    void             handle(Request *request, Context context);

    /**
     * Answers DEBUG_ATTACH: debugging on, hook installed.
     */
    void             handleAttach(int64_t id);

    /**
     * Answers DEBUG_DETACH: debugging off, hook and stops removed, a pause
     * is left.
     */
    void             handleDetach(int64_t id);

    /**
     * Answers PAUSE: the program stops at the next statement start (no-op
     * if already paused).
     */
    void             handlePause(int64_t id);

    /**
     * Answers RESUME: leaves the pause (or the wait after a module load);
     * no effect outside of them.
     */
    void             handleResume(int64_t id, Context context);

    /**
     * Answers STEP { STEP: into / over / out }: starts the step and leaves
     * the pause. Error if not paused.
     */
    void             handleStep(int64_t id, const Fields *fields, Context context);

    /**
     * Answers SET_STOPS { MODULE, STOP_KIND, DATA } with { MISSING }: the
     * number of functions of DATA not found in the module.
     */
    void             handleSetStops(int64_t id, const Fields *fields);

    /**
     * Answers SET_EXCEPTIONS { MODE }: none, uncaught or all.
     */
    void             handleSetExceptions(int64_t id, const Fields *fields);

    /**
     * Answers LIST_SCRIPTS with { SCRIPTS }: the modules loaded by the run.
     */
    void             handleListScripts(int64_t id);

    /**
     * Answers GET_STACK with { FRAMES, NEXT? }, innermost frame first, from
     * the level START, as many as fit in a message. Paused only.
     */
    void             handleGetStack(int64_t id, const Fields *fields, Context context);

    /**
     * Answers GET_SLOTS { LEVEL, SLOT_KIND, GROUP?, START? } with { VALUES,
     * NEXT? }: the slots of that kind in that frame from START, as many as fit
     * in a message. Paused only.
     */
    void             handleGetSlots(int64_t id, const Fields *fields, Context context);

    /**
     * Answers SET_SLOT { LEVEL, SLOT_KIND, INDEX, VALUE }. Paused only.
     */
    void             handleSetSlot(int64_t id, const Fields *fields, Context context);

    /**
     * Answers GET_PROPERTIES { HANDLE, GROUP?, START? } with { PROPERTIES,
     * INTERNALS, NEXT? } of the object: its properties from the key START,
     * as many as fit in a message; its internals with the first page only.
     * Runs no getter.
     */
    void             handleGetProperties(int64_t id, const Fields *fields);

    /**
     * Answers LOAD_FUNCTION { DATA, GROUP? } with { VALUE }: evaluates the
     * compiled bytecode sent by the host, or { EXCEPTION } if it throws.
     */
    void             handleLoadFunction(int64_t id, const Fields *fields);

    /**
     * Answers CALL { FUNCTION, THIS?, ARGUMENTS?, GROUP? } with { VALUE }, or
     * { EXCEPTION } if the call throws. Never pauses inside the call.
     */
    void             handleCall(int64_t id, const Fields *fields);

    /**
     * Answers RELEASE { GROUP } or { HANDLE }: frees handles.
     */
    void             handleRelease(int64_t id, const Fields *fields);

    // ### hook and pause ######################################################

    /**
     * Debug hook given to the engine: forwards to onHook().
     */
    static int       hook(JSContext *ctx, const JSDebugEvent *event, void *opaque);

    /**
     * JS thread, inside the interpreter: decides whether the event pauses
     * the program, and pauses it. Always returns 0 (the program goes on).
     */
    int              onHook(const JSDebugEvent *event);

    /**
     * At a statement start while stepping: true if the current step ends here.
     */
    bool             shouldStopStepping();

    /**
     * Pauses the program inside the hook: PAUSED event, requests until the
     * program goes on, RESUMED event. 'reason' is a protocol REASON_*.
     */
    void             pause(int reason, const JSDebugEvent *event);

    /**
     * Sends PAUSED { REASON, EXCEPTION?, UNCAUGHT?, RETURN_VALUE? } so that
     * it fits in a message: its values with shorter strings if needed, else
     * without them (REASON alone always fits). A pause is never lost.
     */
    void             sendPaused(int reason, const JSDebugEvent *event);

    /**
     * Writes the fields of PAUSED into 'payload', its values only if
     * 'withValues'; returns the number of fields.
     */
    int              writePausedFields(cbor::Writer *payload, int reason, const JSDebugEvent *event,
                                       bool withValues);

    /**
     * Runs the requests (Paused context) until RESUME / STEP / DEBUG_DETACH,
     * the host leaves or the run is stopped.
     */
    void             waitInPauseLoop();

    /**
     * Installs the debug hook and the exception reporting of the current mode.
     */
    void             installHook();

    /**
     * Removes the hook, stepping and exception reporting. Stops are kept.
     */
    void             removeHook();

    /**
     * Starts a step of 'mode' from the current pause (or a pause request).
     */
    void             startStep(StepMode mode);

    /**
     * Adds an activation number to the frames where the step may stop.
     */
    void             recordStepFrame(uint64_t frameId);

    /**
     * True if the step may stop in the frame of activation number 'frameId'.
     */
    bool             isStepFrame(uint64_t frameId);

    /**
     * True if a frame where the step may stop is on the stack, below the
     * frame of the hook (only valid inside the hook).
     */
    bool             stepFrameBelow();

    // ### values (debugger_values.cpp) ########################################

    /**
     * Writes 'value' in the VALUE encoding of the protocol; objects and
     * symbols get a handle in 'group'.
     */
    void             writeValue(cbor::Writer *writer, JSValueConst value, int group);

    /**
     * Writes a string value: plain text when it fits in maxString() bytes,
     * else [VALUE_LONG_STRING, handle in 'group', start, length]. Reads the
     * string in place (no copy of a long string, a rope stays in pieces).
     */
    void             writeString(cbor::Writer *writer, JSValueConst string, int group);

    /**
     * Writes an object value: handle in 'group', kind, class name,
     * description, size and function location.
     */
    void             writeObject(cbor::Writer *writer, JSValueConst object, int group);

    /**
     * Writes the own properties of 'object' from the key 'start' on (at
     * most MAX_PROPERTIES keys in all, and while 'writer' stays within
     * 'budget' bytes: the first one always) and adds their number to
     * *propertyCount; *next = the key to go on from, -1 when none is left.
     * The caller writes the array header.
     */
    void             writeProperties(cbor::Writer *writer, JSValueConst object, int group, size_t budget,
                                     uint32_t start, int *propertyCount, int64_t *next);

    /**
     * Longest string sent in a value: MAX_STRING, or a quarter of the
     * largest message of the link if that is less; _stringLimit if set
     * and less.
     */
    size_t           maxString() const;

    /**
     * Appends 'value' to the page 'items' if it still fits in 'budget'
     * bytes; the first value of a page always goes in, its strings cut
     * shorter until it fits. False when the value is left for the next
     * page.
     */
    bool             addValueToPage(cbor::Writer *items, JSValueConst value, int group, size_t budget,
                                    bool isFirst);

    /**
     * Writes the internal properties of 'object' ([[Prototype]]...) and sets
     * *internalCount. The caller writes the array header.
     */
    void             writeInternals(cbor::Writer *writer, JSValueConst object, int group, int *internalCount);

    /**
     * Reads a value sent by the host into *value (new reference). False if
     * it is invalid or names an unknown handle.
     */
    bool             readValue(cbor::Reader *reader, JSValue *value);

    /**
     * Short description of an object, like Chrome's ("Array(3)"). malloc'd.
     */
    char            *describeObject(JSValueConst object, const JSDebugObjectInfo *info, const char *className);

    /**
     * Name shown for the class of an object (constructor name). malloc'd.
     */
    char            *objectClassName(JSValueConst object, const JSDebugObjectInfo *info);

    /**
     * The "length" of an array, read without running JS code, or -1.
     */
    int64_t          arrayLength(JSValueConst object);

    // ### handles #############################################################

    /**
     * Keeps a reference on 'value' in 'group'; returns its new handle.
     */
    int64_t          addHandle(JSValueConst value, int group);

    /**
     * New reference on the value of 'handle' in *value; false if unknown.
     */
    bool             findHandle(int64_t handle, JSValue *value);

    /**
     * Frees every handle of 'group'.
     */
    void             releaseGroup(int group);

    /**
     * Frees one handle (no-op if unknown).
     */
    void             releaseHandle(int64_t handle);

    /**
     * With MAX_CONSOLE_HANDLES handles in the console group, frees the
     * oldest one made by an earlier request.
     */
    void             releaseOldestConsoleHandle();

    /**
     * Frees the console and persistent groups: the end of a debug session.
     */
    void             releaseSessionHandles();

    /**
     * Frees every handle (end of a run).
     */
    void             releaseAllHandles();

    // ### answers #############################################################

    /**
     * Answers request 'id' with a payload map of 'fieldCount' fields. The
     * answers below are for the request being handled (JS thread): they go
     * with its host session (_answerSession), dropped if that host is gone.
     */
    void             respond(int64_t id, const cbor::Writer *payload, int fieldCount);

    /**
     * Answers request 'id' with an empty payload.
     */
    void             respondEmpty(int64_t id);

    /**
     * Answers request 'id' with an error message.
     */
    void             respondError(int64_t id, const char *message);

    /**
     * Sends an event of 'kind' with a payload map of 'fieldCount' fields.
     */
    void             sendEvent(int kind, const cbor::Writer *payload, int fieldCount);

    /**
     * Answers request 'id' with { EXCEPTION }: the pending JS exception
     * (cleared), its objects in 'group'.
     */
    void             respondException(int64_t id, int group);

    Agent           *_agent;  // borrowed

    // shared with the transport thread (_signal held)
    platform::Signal _signal;         // lock of these fields; wakes the pause loop
    Request         *_firstRequest;   // queue head (waiting and taken requests), owned; nullptr: empty
    Request         *_lastRequest;    // queue tail; nullptr: empty
    int              _pendingCount;   // waiting (not taken) requests; also read without the lock by poll()
    bool             _attached;       // debugging on (DEBUG_ATTACH received)
    bool             _runAborted;     // the run is being stopped: leave the pause
    int              _exceptionMode;  // protocol EXCEPTIONS_*
    rt::Mailbox     *_mailbox;        // retained while a run exists
    rt::SourceId     _loopSource;     // our source in the loop of the run
    bool             _runActive;      // a run exists: requests are queued

    // JS thread only
    JSContext       *_ctx;              // context of the run; nullptr: no run
    rt::Loop        *_loop;             // loop of the run; nullptr: no run
    bool             _hookInstalled;    // debug hook set in the engine
    bool             _paused;           // in the pause loop (program stopped in the hook)
    uint64_t         _answerSession;    // host session of the request being handled (Agent::hostSession())
    bool             _resumeRequested;  // RESUME / STEP received: leave the pause loop
    int              _requestDepth;     // > 0 while a request runs JS code: no pause then
    size_t           _stringLimit;      // > 0: strings of the value being written cut shorter than maxString()
    bool             _pausedAtReturn;   // the current pause is at a return position
    StepMode         _stepMode;         // step in progress; None: not stepping
    uint64_t         _stepStartFrame;   // activation number of the frame where an over / out step started; 0: none
    uint64_t        *_stepFrames;       // activation numbers of the frames where an over / out step may stop; malloc'd
    int              _stepFrameCount;   // used entries of _stepFrames
    int              _stepCapacity;     // allocated entries of _stepFrames
    uint64_t         _stepAsyncFrame;   // async start frame an over step waits for; 0: none
    Handle          *_handles;          // malloc'd array; its values are owned
    int              _handleCount;      // used entries of _handles
    int              _handleCapacity;   // allocated entries of _handles
    int64_t          _nextHandle;       // id of the next handle (from 1; 0 is never used)
    int64_t          _requestFirstHandle; // first handle id made by the request being handled
    char           **_scripts;          // modules loaded by this run
    int              _scriptCount;      // entries of _scripts
};

} // namespace agent
