/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// board.h for the desktop agent. See board_host.h.
#include "board.h"
#include "memory.h"
#include "board_host.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#if defined(__APPLE__)
#include <malloc/malloc.h>
#else
#include <malloc.h>
#endif

#include "agent.h"
#include "protocol.h"
#include "files.h"
#include "modules.h"
#include "paths.h"
#include "platform.h"
#include "region_heap.h"
#include "sockets.h"

namespace board {

namespace {

/**
 * Deletes a file; a file already missing is no error.
 */
bool removeFileIfPresent(const char *path) {
    bool removed = files::removeFile(path);
    return removed || errno == ENOENT;
}

/**
 * Packages in files: <storage>/app.qjspkg and its build id in app.buildid.
 * An upload is kept in memory until it is complete, then written.
 */
class FileStorage : public agent::Storage {
public:
    /**
     * Builds the paths of the two files in 'directory', and of their
     * temporary copies made while installing.
     */
    void setDirectory(const char *directory) {
        snprintf(_packagePath, sizeof(_packagePath), "%s/app.qjspkg", directory);
        snprintf(_buildIdPath, sizeof(_buildIdPath), "%s/app.buildid", directory);
        snprintf(_newPackagePath, sizeof(_newPackagePath), "%s/app.qjspkg.new", directory);
        snprintf(_newBuildIdPath, sizeof(_newBuildIdPath), "%s/app.buildid.new", directory);
    }

    /**
     * Path of the installed package file.
     */
    const char *packagePath() const {
        return _packagePath;
    }

    /**
     * Allocates the in-memory upload buffer of 'size' bytes (an unfinished
     * previous upload is dropped). Always Ready: out of memory is fatal (the
     * agent refuses a package larger than MAX_PACKAGE_SIZE before).
     */
    agent::UploadStart beginUpload(size_t size) override {
        memory::release(_upload);
        _upload = (uint8_t *)memory::allocate(size);
        _uploadSize = size;
        return agent::UploadStart::Ready;
    }

    /**
     * Copies a chunk into the upload buffer. False if no upload is open or
     * the chunk goes past its end.
     */
    bool writeUpload(size_t offset, const uint8_t *data, size_t size) override {
        // the chunk must fit in the open upload (compared without adding:
        // offset + size could wrap around)
        bool fits = _upload != nullptr && offset <= _uploadSize && size <= _uploadSize - offset;
        if (!fits) {
            return false;
        }

        // copied at its place
        memcpy(_upload + offset, data, size);
        return true;
    }

    /**
     * Installs the uploaded package and its build id so that the installed
     * pair never mismatches, even if the process stops in the middle: at
     * worst the package has no build id, read as unknown (empty). The upload
     * buffer is freed whatever the result.
     */
    bool finishUpload(const char *buildId) override {
        // no upload open: nothing to install
        if (_upload == nullptr) {
            return false;
        }

        // 1. write both new files under temporary names, then free the
        //    buffer; a failure here leaves the installed pair untouched
        bool written = files::writeAll(_newPackagePath, _upload, _uploadSize)
                    && files::writeAll(_newBuildIdPath, buildId, strlen(buildId));
        abortUpload();

        // 2. remove the old build id: from here on, the installed package (the
        //    old one, then the new one) has no build id, which reads as
        //    unknown, never as the id of the other package
        // 3. move the new package in place (the rename replaces the old one)
        // 4. move the new build id in place: the pair is complete again
        bool isInstalled = written
                        && removeFileIfPresent(_buildIdPath)
                        && files::rename(_newPackagePath, _packagePath)
                        && files::rename(_newBuildIdPath, _buildIdPath);

        // after a failure, drop the temporary files left (errno kept for the
        // caller); after a success there are none
        if (!isInstalled) {
            int error = errno;
            removeFileIfPresent(_newPackagePath);
            removeFileIfPresent(_newBuildIdPath);
            errno = error;
        }

        return isInstalled;
    }

    /**
     * Frees the upload buffer; the installed files are not touched.
     */
    void abortUpload() override {
        memory::release(_upload);
        _upload = nullptr;
        _uploadSize = 0;
    }

    /**
     * Size of the package file and its build id (empty if app.buildid is
     * missing). False if there is no package file.
     */
    bool installed(char *buildId, size_t buildIdSize, size_t *packageSize) override {
        // the package file must exist
        files::Status status;
        bool isFile = files::stat(_packagePath, &status) && status.isFile;
        if (!isFile) {
            return false;
        }

        *packageSize = (size_t)status.size;

        // its build id: the text of app.buildid (readAll ends it with a zero)
        size_t length = 0;
        uint8_t *text = files::readAll(_buildIdPath, &length);
        snprintf(buildId, buildIdSize, "%s", text != nullptr ? (const char *)text : "");
        memory::release(text);
        return true;
    }

private:
    char     _packagePath[1024] = "";      // <storage>/app.qjspkg
    char     _buildIdPath[1024] = "";      // <storage>/app.buildid
    char     _newPackagePath[1024] = "";   // <storage>/app.qjspkg.new, while installing
    char     _newBuildIdPath[1024] = "";   // <storage>/app.buildid.new, while installing
    uint8_t *_upload = nullptr;            // malloc'd upload buffer; nullptr: no upload open
    size_t   _uploadSize = 0;              // bytes, size of _upload
};

/**
 * The link to one connected host: the agent sends through it; its reader
 * thread (readerThread) receives, then closes the socket and deletes it.
 */
class TcpLink : public agent::Link {
public:
    /**
     * Wraps an accepted socket (closed by the reader thread, not here).
     */
    explicit TcpLink(sockets::Socket socket) : _socket(socket) {
    }

    /**
     * The socket of the host.
     */
    sockets::Socket socket() const {
        return _socket;
    }

    /**
     * Sends bytes to the host; blocks until all are sent. False if the
     * host is gone.
     */
    bool send(const uint8_t *data, size_t size) override {
        // the error itself does not matter: the reader thread sees the host go
        int error = 0;
        return sockets::sendAll(_socket, data, size, &error);
    }

private:
    sockets::Socket _socket;   // accepted socket, closed by the reader thread
};

/**
 * The TCP links: one host at a time, a new host replaces the previous one.
 * An accept thread waits for hosts; each host has a reader thread. One reader
 * thread at a time: the agent's receive() is for one thread only.
 */
struct Connections {
    agent::Agent     *agent;                 // borrowed: the agent the links are attached to
    sockets::Socket   listener;              // listening socket of the accept thread
    platform::Signal  signal;                // lock of the fields below; wakes the accept thread when a reader ends
    TcpLink          *current = nullptr;     // connected host, owned by its reader thread; nullptr: none
    bool              readerRunning = false; // a reader thread runs (until its link is freed)
};

// Everything the desktop board knows (one board per process).
struct HostState {
    HostOptions  options;                  // given by configureHost()
    FileStorage  storage;                  // installed package and uploads
    Connections  connections;              // TCP links to the host
    char        *dataDirectory = nullptr;  // absolute "<storage>/data", malloc'd by configureHost()
};

HostState state;                           // the board of this process

/**
 * End of a link (its reader thread stopped, or never started): detaches it
 * from the agent if it is still the current one, then closes its socket and
 * deletes it. 'reason' is printed when it was current.
 */
void endLink(TcpLink *link, const char *reason) {
    // detach the link from the agent only if it is still the current one (a
    // replaced link was already swapped out by attach(newLink))
    state.connections.signal.lock();
    bool stillCurrent = state.connections.current == link;
    if (stillCurrent) {
        state.connections.agent->attach(nullptr);
        state.connections.current = nullptr;
        printf("qjsx agent: %s\n", reason);
        fflush(stdout);
    }

    state.connections.signal.unlock();

    // nobody else uses the link now: close and delete it
    sockets::closeSocket(link->socket());
    delete link;
}

/**
 * The reader thread has ended (or could not start): the accept thread, which
 * may wait for it, can attach the next host.
 */
void readerEnded() {
    state.connections.signal.lock();
    state.connections.readerRunning = false;
    state.connections.signal.notify();
    state.connections.signal.unlock();
}

/**
 * Reader thread of one host: gives the received bytes to the agent until the
 * host is gone. Owns 'argument', a TcpLink (started by acceptThread).
 */
void readerThread(void *argument) {
    TcpLink *link = (TcpLink *)argument;

    // on the heap, reused: thread stacks are small on a target
    uint8_t *buffer = (uint8_t *)memory::allocate(sockets::RECEIVE_BLOCK);
    bool reading = true;

    // give every received block to the agent until the host disconnects, the
    // socket fails, or acceptThread shuts the socket down because a new host
    // replaced this one
    while (reading) {
        // the next block, straight to the agent
        int received = recv(link->socket(), (char *)buffer, (int)sockets::RECEIVE_BLOCK, 0);
        reading = received > 0;
        if (reading) {
            state.connections.agent->receive(buffer, (size_t)received);
        }
    }

    // the buffer freed; then detach, close and delete the link; last, tell
    // the accept thread that no reader runs any more
    memory::release(buffer);
    endLink(link, "host disconnected");
    readerEnded();
}

/**
 * Accept thread: waits for hosts and attaches each one to the agent, forever.
 * Ends only if accept() fails.
 */
void acceptThread(void *) {
    for (;;) {
        // wait for the next host (set up with TCP_NODELAY: the small protocol
        // frames go out at once)
        int error = 0;
        sockets::Socket socket = sockets::acceptConnection(state.connections.listener, &error);
        if (socket == sockets::invalidSocket) {
            break;
        }

        // under the lock, the previous host is replaced: detached from the
        // agent at once (what it still sends is answered to nobody), its
        // socket shut down so that its reader thread ends and frees it
        TcpLink *link = new TcpLink(socket);
        state.connections.signal.lock();
        TcpLink *previous = state.connections.current;
        if (previous != nullptr) {
            state.connections.current = nullptr;
            state.connections.agent->attach(nullptr);
            sockets::shutdownSocket(previous->socket());
        }

        // wait until no reader thread runs: the previous one may be inside the
        // agent's receive(), which is for one thread only; once it has ended,
        // everything the previous host sent has been handled before the new
        // host is attached
        while (state.connections.readerRunning) {
            state.connections.signal.wait(-1);
        }

        // the new link is attached
        state.connections.current = link;
        state.connections.agent->attach(link);
        state.connections.readerRunning = true;
        state.connections.signal.unlock();

        // start the reader thread of the new link, which owns it from then on;
        // if it cannot start, nothing would ever read the link: end it now
        printf("qjsx agent: host connected\n");
        fflush(stdout);
        if (!platform::startThread(&readerThread, link, platform::defaultThreadOptions("agent-reader"))) {
            endLink(link, "host dropped: cannot start a reader thread");
            readerEnded();
        }
    }
}

/**
 * Absolute "<storage>/data" with '/' separators (malloc'd): the program's
 * files, like the data partition of a target. nullptr if the current
 * directory cannot be read.
 */
char *absoluteDataDirectory(const char *storage) {
    // a relative storage is relative to the current directory of the agent
    char *base = nullptr;
    if (!files::isAbsolute(storage)) {
        base = files::currentDirectory();
        if (base == nullptr) {
            return nullptr;
        }
    }

    // "<base>/<storage>/data", or "<storage>/data"
    char *storageFolder = base != nullptr ? paths::join(base, storage) : memory::copyText(storage, strlen(storage));
    char *directory = paths::join(storageFolder, "data");
    memory::release(storageFolder);

    // '/' separators, as every path given to JS
    memory::release(base);
    files::useSlashes(directory);
    return directory;
}

// ### JS heap of the tests ####################################################

// QJSX_JS_HEAP_MB=<megabytes>: the JS heap of every runtime is a RegionHeap
// of that size, as on a device whose JS heap is a raw region (RP2350 PSRAM),
// so that the whole test suite runs on that allocator. Unset: QuickJS's own
// allocator (malloc).
const char *const JS_HEAP_VARIABLE = "QJSX_JS_HEAP_MB";
const int LARGEST_JS_HEAP_MB = 2047;   // RegionHeap takes at most 2 GB

/**
 * The region heap of QJSX_JS_HEAP_MB, made on the first call (the region is
 * never freed: it outlives every runtime). nullptr if the variable is unset
 * or not a size from 1 to LARGEST_JS_HEAP_MB.
 */
memory::RegionHeap *makeTestJsHeap() {
    // the size asked
    const char *setting = getenv(JS_HEAP_VARIABLE);
    if (setting == nullptr) {
        return nullptr;
    }

    int megabytes = atoi(setting);
    bool validSize = megabytes >= 1 && megabytes <= LARGEST_JS_HEAP_MB;
    if (!validSize) {
        fprintf(stderr, "qjsx: %s must be a size in MB from 1 to %d: ignored\n", JS_HEAP_VARIABLE, LARGEST_JS_HEAP_MB);
        return nullptr;
    }

    // the region and its heap, for good
    size_t size = (size_t)megabytes * 1024 * 1024;
    static memory::RegionHeap heap;
    heap.init(memory::allocate(size), size);
    return &heap;
}

// ### JS heap of the desktop ##################################################

// QuickJS's own allocator, written again here so that the runtime can
// measure the JS heap (program.cpp wraps the board's allocator; QuickJS's is
// not reachable). Same counts and limit as QuickJS's js_def_malloc.

// What malloc keeps per block besides its usable size (as QuickJS counts).
const size_t MALLOC_OVERHEAD = 8;

/**
 * The usable size of a malloc'd block (0 for nullptr).
 */
size_t systemUsableSize(const void *block) {
    // nothing allocated
    if (block == nullptr) {
        return 0;
    }

    // what the system allocator says
#if defined(_WIN32)
    return _msize((void *)block);
#elif defined(__APPLE__)
    return malloc_size(block);
#else
    return malloc_usable_size((void *)block);
#endif
}

/**
 * QuickJS allocation: refused past QuickJS's memory limit, counted.
 */
void *systemMalloc(JSMallocState *state, size_t size) {
    // within the limit
    if (state->malloc_size + size > state->malloc_limit) {
        return nullptr;
    }

    // the block, counted
    void *block = malloc(size);
    if (block == nullptr) {
        return nullptr;
    }

    state->malloc_count++;
    state->malloc_size += systemUsableSize(block) + MALLOC_OVERHEAD;
    return block;
}

/**
 * QuickJS free (nullptr: nothing), counted.
 */
void systemFree(JSMallocState *state, void *block) {
    // nothing to free
    if (block == nullptr) {
        return;
    }

    // uncounted, then freed
    state->malloc_count--;
    state->malloc_size -= systemUsableSize(block) + MALLOC_OVERHEAD;
    free(block);
}

/**
 * QuickJS resize (nullptr: allocates, size 0: frees), within the limit,
 * counted.
 */
void *systemRealloc(JSMallocState *state, void *block, size_t size) {
    // no block yet: an allocation
    if (block == nullptr) {
        return size == 0 ? nullptr : systemMalloc(state, size);
    }

    // size 0: a free
    if (size == 0) {
        systemFree(state, block);
        return nullptr;
    }

    // within the limit (malloc_size includes the old size)
    size_t oldSize = systemUsableSize(block);
    if (state->malloc_size + size - oldSize > state->malloc_limit) {
        return nullptr;
    }

    // the new block, counted
    void *resized = realloc(block, size);
    if (resized == nullptr) {
        return nullptr;
    }

    state->malloc_size = state->malloc_size - oldSize + systemUsableSize(resized);
    return resized;
}

// The allocator of the desktop's JS heaps (see jsAllocator).
const JSMallocFunctions systemAllocator = { &systemMalloc, &systemFree, &systemRealloc, &systemUsableSize };

} // namespace

/**
 * Records the options and creates the storage directory and its data
 * directory (see board_host.h).
 */
bool configureHost(HostOptions options) {
    // the storage paths are known before the directory exists
    state.options = options;
    state.storage.setDirectory(options.storage);

    // create the directory (and its parents)
    if (!files::makeDirectories(options.storage)) {
        fprintf(stderr, "qjsx agent: cannot create %s: %s\n", options.storage, strerror(errno));
        return false;
    }

    // the program's files: "<storage>/data", absolute since it is process.cwd()
    memory::release(state.dataDirectory);
    state.dataDirectory = absoluteDataDirectory(options.storage);
    bool created = state.dataDirectory != nullptr && files::makeDirectories(state.dataDirectory);
    if (!created) {
        fprintf(stderr, "qjsx agent: cannot create the data directory in %s: %s\n", options.storage, strerror(errno));
        return false;
    }

    return true;
}

/**
 * "<storage>/data" (set by configureHost; nullptr before it).
 */
const char *dataDirectory() {
    return state.dataDirectory;
}

/**
 * The desktop (no flash or PSRAM size to report), or the board of a twin.
 */
void identity(Identity *identity) {
    bool twin = state.options.board != nullptr;
    if (twin) {
        *identity = Identity{ state.options.chip, state.options.board, 0, 0 };
    } else {
        *identity = Identity{ "desktop", "qjsx agent", 0, 0 };
    }
}

/**
 * The description of the board of a twin (its board file); none for the
 * desktop agent.
 */
const char *description() {
    return state.options.description;
}

/**
 * The desktop system, named like Node's process.platform, or the platform of
 * the board of a twin.
 */
const char *platformName() {
    // a twin: the board's
    if (state.options.platform != nullptr) {
        return state.options.platform;
    }

    // the desktop's
#if defined(_WIN32)
    return "win32";
#elif defined(__APPLE__)
    return "darwin";
#elif defined(__linux__)
    return "linux";
#else
#error "board_host.cpp: unknown desktop system, add its process.platform name"
#endif
}

/**
 * The desktop agent and the twin run on the PC's disk: their programs reach
 * only <storage>/data, as a board's reach only its partition.
 */
bool confineFiles() {
    return true;
}

/**
 * The data folder is on the PC's disk: no size of its own, and the disk's
 * use says nothing about it (the agent adds up its files).
 */
bool dataUsage(DataUsage *out) {
    (void)out;
    return false;
}

/**
 * The desktop cannot restart: returns false, the runner starts the program
 * again instead.
 */
bool restart() {
    return false;   // the runner starts the program again instead
}

namespace {

const size_t BASE_MAC_SIZE = 6;   // bytes of a MAC address

/**
 * The base MAC of the desktop "chip", in 'out': kept in <storage>/board-id
 * (12 hexadecimal digits); drawn at random the first time, a unicast,
 * locally administered address (bit 0 of the first byte clear, bit 1 set),
 * and saved. Same installation, same id.
 */
void baseMac(uint8_t *out) {
    // the file, if it holds an id
    char path[1100];
    snprintf(path, sizeof(path), "%s/board-id", state.options.storage);
    size_t size = 0;
    uint8_t *text = files::readAll(path, &size);
    bool valid = text != nullptr && size >= BASE_MAC_SIZE * 2;

    for (size_t index = 0; valid && index < BASE_MAC_SIZE; index++) {
        unsigned int value = 0;
        char digits[3] = { (char)text[index * 2], (char)text[index * 2 + 1], 0 };
        valid = sscanf(digits, "%2x", &value) == 1;
        out[index] = (uint8_t)value;
    }

    memory::release(text);
    if (valid) {
        return;
    }

    // a new one, saved for the next times
    platform::randomBytes(out, BASE_MAC_SIZE);
    // bit 0 clear: unicast; bit 1 set: locally administered
    out[0] = (uint8_t)((out[0] & 0xFE) | 0x02);

    // as 12 hexadecimal digits and a line end
    char saved[BASE_MAC_SIZE * 2 + 2];

    for (size_t index = 0; index < BASE_MAC_SIZE; index++) {
        snprintf(saved + index * 2, 3, "%02X", out[index]);
    }

    saved[BASE_MAC_SIZE * 2] = '\n';
    if (!files::writeAll(path, saved, BASE_MAC_SIZE * 2 + 1)) {
        fprintf(stderr, "qjsx agent: cannot write %s: %s (the board id changes at each start)\n", path, strerror(errno));
    }
}

} // namespace

/**
 * The base MAC of the desktop "chip" (see baseMac).
 */
size_t chipId(uint8_t *out) {
    baseMac(out);
    return BASE_MAC_SIZE;
}

/**
 * The MAC addresses derived from the base one, as the ESP32 does: WiFi
 * station = base, access point = base + 1, Bluetooth = base + 2, Ethernet =
 * base + 3 (added to the address as a 48-bit number).
 */
bool macAddress(MacKind kind, uint8_t *out) {
    // the base address, and what is added to it
    baseMac(out);
    int offset = 0;
    if (kind == MacKind::ap) {
        offset = 1;
    } else if (kind == MacKind::bluetooth) {
        offset = 2;
    } else if (kind == MacKind::ethernet) {
        offset = 3;
    }

    // added from the last byte, with the carry
    for (int index = (int)BASE_MAC_SIZE - 1; index >= 0 && offset > 0; index--) {
        int sum = out[index] + offset;
        out[index] = (uint8_t)sum;
        offset = sum >> 8;
    }

    return true;
}

/**
 * The region heap of QJSX_JS_HEAP_MB, made once, the first time
 * (thread-safe static initialization); nullptr: malloc.
 */
memory::RegionHeap *testJsHeap() {
    static memory::RegionHeap *heap = makeTestJsHeap();
    return heap;
}

/**
 * malloc, counted as QuickJS counts, or a RegionHeap when QJSX_JS_HEAP_MB is
 * set (tests). Runtimes may live on several threads: the region heap is
 * locked.
 */
const JSMallocFunctions *jsAllocator() {
    memory::RegionHeap *heap = testJsHeap();
    if (heap == nullptr) {
        return &systemAllocator;
    }

    return memory::jsAllocator(heap, true);
}

/**
 * The size of the region of QJSX_JS_HEAP_MB (shared by every runtime of the
 * process: each one gets all of it as its limit); 0 with malloc.
 */
size_t jsHeapLimit() {
    memory::RegionHeap *heap = testJsHeap();
    if (heap == nullptr) {
        return 0;
    }

    memory::HeapStats stats = {};
    heap->stats(&stats);
    return stats.total;
}

/**
 * 64 KB, or what "qjsx agent --max-message" asks (as a board without PSRAM).
 */
size_t agentMaxMessage() {
    // the option, when given
    if (state.options.maxMessage > 0) {
        return state.options.maxMessage;
    }

    return agent::DEFAULT_MAX_MESSAGE;
}

/**
 * The PC's memory says nothing about a device.
 */
bool memoryStatus(MemoryStatus *) {
    return false;
}

/**
 * The desktop's threads have large stacks: QuickJS's default limit.
 */
size_t jsStackSize() {
    return 0;
}

/**
 * The file storage of <storage>/app.qjspkg.
 */
agent::Storage *packageStorage() {
    return &state.storage;
}

/**
 * Reads the whole installed package file into memory (nullptr if there is
 * none); freed by closePackage().
 */
const uint8_t *openPackage(size_t *size) {
    return files::readAll(state.storage.packagePath(), size);
}

/**
 * Frees the copy made by openPackage().
 */
void closePackage(const uint8_t *package) {
    memory::release((void *)package);
}

/**
 * The TCP link (called once by agent::runDevice): accepts hosts and attaches
 * each one to 'agent'. False if the port cannot be opened or the thread cannot start.
 */
bool startLinks(agent::Agent *agent) {
    // listen on the configured address and port (port 0: the system picks one)
    int port = 0;
    int error = 0;
    sockets::Socket listener = sockets::listenOn(state.options.host, state.options.port, &port, &error);
    if (listener == sockets::invalidSocket) {
        fprintf(stderr, "qjsx agent: cannot listen on %s:%d: %s\n", state.options.host, state.options.port,
                strerror(error));
        return false;
    }

    // what the threads need
    state.connections.agent = agent;
    state.connections.listener = listener;

    // start the accept thread; without it no host can connect
    if (!platform::startThread(&acceptThread, nullptr, platform::defaultThreadOptions("agent-accept"))) {
        fprintf(stderr, "qjsx agent: cannot start the thread that accepts the hosts\n");
        return false;
    }

    printf("qjsx agent: listening on %s:%d, storage %s\n", state.options.host, port, state.options.storage);
    fflush(stdout);
    return true;
}

/**
 * Console of the program when no host session is open: stdout or stderr,
 * flushed at once.
 */
void writeConsole(int stream, const char *text, size_t length) {
    FILE *out = stream == rt::OUTPUT_STDERR ? stderr : stdout;
    fwrite(text, 1, length, out);
    fflush(out);
}

} // namespace board
