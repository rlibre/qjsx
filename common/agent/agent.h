/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Device agent: the part of the firmware that talks with the host tool
// (deploy, run, stop, console; the debugger requests go to the debugger
// stub, common/agent/debugger.h). Board independent: the board gives a Link
// (serial or TCP) and a Storage (flash partition on the ESP, files on the
// desktop); the runner of agent::runDevice() is the Controller (starts and
// stops the JS program).
//
// Threads: receive() is called by the transport thread; sendLog(),
// sendExited(), sendStarted() may be called from any thread.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "cbor.h"
#include "data_files.h"
#include "frames.h"
#include "platform.h"
#include "sha256.h"

namespace agent {

class Debugger;
class RamStorage;   // ram_storage.h

// Connection to the host (serial port or TCP socket), given by the board.
class Link {
public:
    /**
     * Virtual destructor, for the platform implementations.
     */
    virtual      ~Link() {
    }

    /**
     * Sends whole frames to the host, with the agent mutex held (frames never interleave).
     * False on a write error, which the agent ignores: the transport notices the broken link.
     */
    virtual bool send(const uint8_t *data, size_t size) = 0;
};

// Where packages are stored (flash partition on the ESP, files on the
// desktop), given by the board. The upload methods are called on the
// transport thread, one upload at a time; installed() also on the JS thread
// (the runner, at boot and at each run): the implementation protects what
// they share.
// What Storage::beginUpload() says: the agent answers UPLOAD_BEGIN with it.
enum class UploadStart {
    Ready,       // the upload may go on
    DoesNotFit,  // larger than the room of the storage (a slot of the flash, the free RAM)
    InUse,       // the room it needs is still used by the running program
    Failed,      // the storage failed (erasing the flash...) or is not there
};

class Storage {
public:
    /**
     * Virtual destructor, for the platform implementations.
     */
    virtual             ~Storage() {
    }

    /**
     * Prepares the reception of a package of 'size' bytes (erases the partition, opens a
     * temporary file...). Says why it cannot, when it cannot.
     */
    virtual UploadStart beginUpload(size_t size) = 0;

    /**
     * Writes a chunk at 'offset'; chunks come in order, without gaps.
     */
    virtual bool        writeUpload(size_t offset, const uint8_t *data, size_t size) = 0;

    /**
     * Installs the uploaded package with its build id (all bytes received,
     * SHA-256 checked). Ends the upload, whether it succeeds or not.
     */
    virtual bool        finishUpload(const char *buildId) = 0;

    /**
     * Drops the upload in progress; the installed package stays.
     */
    virtual void        abortUpload() = 0;

    /**
     * Build id (null terminated, at most 'buildIdSize' bytes) and size of
     * the installed package. Returns false if none.
     */
    virtual bool        installed(char *buildId, size_t buildIdSize, size_t *packageSize) = 0;
};

// Starts and stops the JS program: the runner of agent::runDevice()
// (common/agent/runner.cpp), the same on every board.
class Controller {
public:
    /**
     * Virtual destructor, for the platform implementations.
     */
    virtual      ~Controller() {
    }

    /**
     * Stops the running program if any, starts the installed package.
     */
    virtual void run() = 0;

    /**
     * Stops the running program (nothing if none).
     */
    virtual void stop() = 0;

    /**
     * Restarts the device (ESP: restarts the chip).
     */
    virtual void reset() = 0;

    /**
     * True while a program runs.
     */
    virtual bool running() = 0;

    /**
     * Bytes of JS heap of the running program in *used (0 when none runs)
     * and the most it used during the current, or last, run in *peak. Any
     * thread.
     */
    virtual void jsHeap(size_t *used, size_t *peak) = 0;

    /**
     * The load of the JS thread of the running program, or of the last one,
     * in thousandths: of the last second in *load, the most over a full
     * second in *peak (0 when none ran). Any thread.
     */
    virtual void jsLoad(int *load, int *peak) = 0;
};

// What the device says of itself to the host (HELLO answer).
struct Identity {
    const char *name;       // "qjsx desktop agent", "esp32-s3"...
    const char *engine;     // QuickJS version
    const char *token;      // required in HELLO if not null (network links)
    int         bytecode;   // version of the bytecode the engine reads (JS_GetBytecodeVersion)
    const char *version;    // qjsx version of the firmware (QJSX_VERSION)
};

// Session number given to Agent::sendMessage() for the messages that go to
// whichever host is there (the agent's own answers, the events). Host
// sessions are numbered from 1.
const uint64_t ANY_HOST_SESSION = 0;

// The agent itself: decodes the frames received from the host, answers the
// requests (HELLO, INFO, upload, RUN/STOP/RESET), forwards the debugger
// requests to the Debugger and sends answers and events back.
class Agent {
public:
    /**
     * The agent borrows 'storage' (the board's, in flash), 'ram' (the
     * package loaded in RAM: UPLOAD_BEGIN with VOLATILE) and 'controller'
     * (not owned); the strings of 'identity' must outlive it. 'maxMessage'
     * is the largest message of the link, both ways (board::agentMaxMessage).
     * No host is attached yet.
     */
    Agent(Storage *storage, RamStorage *ram, Controller *controller, Identity identity, size_t maxMessage);

    /**
     * Frees the upload hash and the remembered last answers.
     */
    ~Agent();

    Agent(const Agent &) = delete;
    Agent &operator=(const Agent &) = delete;

    /**
     * A host connected (link, borrowed until the next attach()) or disconnected (nullptr).
     * Either way the session closes (HELLO needed again) and a debugger session ends.
     */
    void            attach(Link *link);

    /**
     * Bytes received from the host, any cut (transport thread). Complete messages are handled
     * before it returns, except the debugger requests: queued for the JS thread.
     */
    void            receive(const uint8_t *data, size_t size);

    /**
     * True while a host session is open (HELLO done): the console output
     * of the program goes to the host as LOG events.
     */
    bool            sessionOpen();

    /**
     * Largest message of the link, both ways (said to the host in HELLO).
     */
    size_t          maxMessage() const {
        return _maxMessage;
    }

    /**
     * Sends console output as LOG events, cut into pieces that fit in a
     * message (any thread). Returns false if there is no session (the
     * caller prints locally).
     */
    bool            sendLog(int stream, const char *text, size_t length);

    /**
     * EXITED event: the program ended with 'code' (any thread; nothing sent
     * without a session).
     */
    void            sendExited(int code);

    /**
     * STARTED event: the package 'buildId' started (any thread; nothing sent
     * without a session).
     */
    void            sendStarted(const char *buildId);

    /**
     * The debugger requests (DEBUG_ATTACH..RELEASE) go to 'debugger' (may
     * be null: they are refused). Set before the host can connect.
     */
    void            setDebugger(Debugger *debugger) {
        _debugger = debugger;
    }

    /**
     * The data folder the host reaches with the FILE_* requests (nullptr:
     * no file system, they answer ENOSYS). Set before the host can connect.
     */
    void            setDataFolder(const char *folder) {
        _files.setFolder(folder);
    }

    /**
     * Number of the current host session (any thread): raised by attach()
     * and by each accepted HELLO. The debugger records it with each request,
     * so that the answers to the requests of a previous host are dropped.
     */
    uint64_t        hostSession();

    /**
     * RESPONSE of the debugger to its request 'id' of host session 'session', from any
     * thread. 'payload' holds 'fieldCount' encoded key/value pairs. Kept as the debugger's
     * last answer; dropped when 'session' has ended (the host that asked is gone).
     */
    void            answerDebugRequest(int64_t id, uint64_t session, const cbor::Writer *payload, int fieldCount);

    /**
     * ERROR answer of the debugger to its request 'id' of host session 'session', with a
     * text message, from any thread. Kept as the debugger's last answer; dropped when
     * 'session' has ended.
     */
    void            answerDebugError(int64_t id, uint64_t session, const char *message);

    /**
     * If 'id' is the request of the last answer of the agent or of the debugger, sends that
     * answer again (the host did not get it) and returns true. Any thread.
     */
    bool            resendAnswer(int64_t id);

    /**
     * Event 'kind' (id 0), from any thread; only sent during a session.
     * 'payload' holds 'fieldCount' encoded key/value pairs.
     */
    void            sendEvent(int kind, const cbor::Writer *payload, int fieldCount);

private:
    struct Fields;

    // The last answer of one answerer (the agent itself or the debugger): a repeated request
    // gets it again. Each answerer has its own, so that the answers of one never replace
    // those of the other.
    struct LastAnswer {
        int64_t  requestId;  // -1: none
        uint8_t *frame;      // malloc'd frame, as sent; nullptr: none
        size_t   size;       // bytes of 'frame'
    };

    /**
     * A new host session begins (a host connected or left, or an accepted
     * HELLO): new session number, last answers forgotten (the new host numbers
     * its requests from 1), the debugger session of the previous host ended.
     */
    void            endHostSession();

    /**
     * Drops the upload and the file write a host left unfinished. Transport
     * thread (at an accepted HELLO).
     */
    void            dropTransfers();

    /**
     * Parser callback: one decoded message, on the transport thread.
     */
    static void     onMessage(void *opaque, const uint8_t *message, size_t size);

    /**
     * Reads the payload of a request (map or null) into 'fields'. Returns
     * false if it is malformed.
     */
    static bool     readFields(cbor::Reader *reader, Fields *fields);

    /**
     * Dispatches an agent request (not a debugger one) to its handler.
     */
    void            handle(int64_t kind, int64_t id, const Fields *fields);

    /**
     * HELLO: checks protocol version and token, opens the session.
     */
    void            handleHello(int64_t id, const Fields *fields);

    /**
     * INFO: running state, installed build id and package size.
     */
    void            handleInfo(int64_t id);

    /**
     * UPLOAD_BEGIN: starts receiving a package (size, SHA-256, build id).
     */
    void            handleUploadBegin(int64_t id, const Fields *fields);

    /**
     * UPLOAD_CHUNK: writes the next chunk of the package.
     */
    void            handleUploadChunk(int64_t id, const Fields *fields);

    /**
     * UPLOAD_END: checks the SHA-256 and installs the package.
     */
    void            handleUploadEnd(int64_t id);

    /**
     * FILE_LIST: the entries of a folder of the data folder.
     */
    void            handleFileList(int64_t id, const Fields *fields);

    /**
     * FILE_READ: a piece of a file (FILE_CHUNK bytes at most) and its size.
     */
    void            handleFileRead(int64_t id, const Fields *fields);

    /**
     * FILE_WRITE_BEGIN / CHUNK / END: a file written in pieces, then put in
     * place.
     */
    void            handleFileWrite(int64_t kind, int64_t id, const Fields *fields);

    /**
     * FILE_REMOVE, FILE_MKDIR, FILE_RENAME: one operation on a path.
     */
    void            handleFileChange(int64_t kind, int64_t id, const Fields *fields);

    /**
     * PROFILE_START, PROFILE_STOP: the sampling profiler (agent::profiler).
     */
    void            handleProfile(int64_t kind, int64_t id, const Fields *fields);

    /**
     * ERROR answer for a failed file operation: MESSAGE "<CODE>: <system
     * text>, '<path>'" and ERROR_CODE "<CODE>" (Node-like: "ENOENT"...).
     */
    void            respondFileError(int64_t id, int error, const char *path, size_t length);

    /**
     * RESPONSE of the agent to request 'id'. 'payload' holds 'fieldCount' encoded pairs.
     */
    void            respond(int64_t id, const cbor::Writer *payload, int fieldCount);

    /**
     * RESPONSE of the agent to request 'id' with an empty payload map.
     */
    void            respondEmpty(int64_t id);

    /**
     * ERROR answer of the agent to request 'id', with a text message.
     */
    void            respondError(int64_t id, const char *message);

    /**
     * Sends [ERROR, id, {MESSAGE}], kept in 'answer'. 'session': as sendMessage().
     */
    void            sendError(LastAnswer *answer, int64_t id, uint64_t session, const char *message);

    /**
     * Sends message [kind, id, {payload}]: header + map head + payload pairs. An answer is
     * kept in 'answer' (nullptr for an event). 'session': as sendMessage().
     */
    void            sendWithPayload(int kind, int64_t id, uint64_t session, const cbor::Writer *payload,
                                    int fieldCount, LastAnswer *answer);

    /**
     * Frames and sends an encoded message. An answer to request 'requestId' is kept in
     * 'answer' (replacing the one there), to be sent again if the host repeats the request;
     * 'answer' is nullptr for an event. Nothing is sent nor kept when 'session' is not the
     * current host session (ANY_HOST_SESSION: always sent).
     */
    void            sendMessage(const uint8_t *message, size_t size, int64_t requestId, uint64_t session,
                                LastAnswer *answer);

    /**
     * Frees the frame of 'answer': no last answer any more (_mutex held, or no other thread).
     */
    static void     forgetAnswer(LastAnswer *answer);

    Storage        *_storage;        // borrowed: the package installed in flash
    RamStorage     *_ram;            // borrowed: the package loaded in RAM
    Storage        *_uploadStorage;  // _storage or _ram: where the upload in progress goes
    Controller     *_controller;     // borrowed
    Debugger       *_debugger;       // borrowed; nullptr: debugger requests refused
    Identity        _identity;       // its strings are borrowed
    size_t          _maxMessage;     // largest message of the link, both ways (bytes)
    frames::Parser  _parser;         // frames from the host (transport thread), sized by _maxMessage
    platform::Mutex _mutex;          // _link, _session, last answers, writes
    Link           *_link;           // borrowed; nullptr: no host (_mutex held)
    bool            _session;        // HELLO done (_mutex held)
    uint64_t        _hostSession;    // number of the current host session, from 1 (_mutex held)

    // package upload (transport thread only)
    bool            _uploading;          // between UPLOAD_BEGIN and UPLOAD_END
    size_t          _uploadSize;         // bytes announced by UPLOAD_BEGIN
    size_t          _uploadReceived;     // bytes written so far
    uint8_t         _uploadHash[32];     // expected SHA-256 of the package
    char            _uploadBuildId[64];  // null terminated
    crypto::Sha256 *_hash;               // owned (memory::); hash of the bytes received; nullptr: no upload yet

    // the data folder (transport thread only)
    DataFiles       _files;              // the FILE_* requests

    // last answers: a repeated request gets the same answer (_mutex held)
    LastAnswer      _agentAnswer;     // of the requests answered by the agent itself
    LastAnswer      _debuggerAnswer;  // of the debugger requests
};

} // namespace agent
