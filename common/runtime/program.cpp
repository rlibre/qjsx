/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

#include "program.h"
#include "memory.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "board.h"
#include "files.h"
#include "jsbind.h"
#include "loop.h"
#include "modules.h"
#include "permissions.h"
#include "random.h"

namespace rt {

namespace {

/**
 * What the module loader needs during a run: the package (its bytecode
 * modules) and the hooks (notification, extra loader).
 */
struct Session {
    const package::Reader *package;   // may be null
    const RunHooks        *hooks;     // may be null
};

/**
 * Calls hooks->moduleLoaded if there is one.
 */
void notifyModuleLoaded(const RunHooks *hooks, const char *name) {
    bool wanted = hooks != nullptr && hooks->moduleLoaded != nullptr;
    if (wanted) {
        hooks->moduleLoaded(hooks->opaque, name);
    }
}

/**
 * The entry "<prefix><name><suffix>" of the package, or nullptr.
 */
const package::Entry *findModuleEntry(const package::Reader *reader, const char *prefix, const char *name,
                                      const char *suffix) {
    // build the entry name
    size_t size = strlen(prefix) + strlen(name) + strlen(suffix) + 1;
    char *entryName = (char *)memory::allocate(size);
    snprintf(entryName, size, "%s%s%s", prefix, name, suffix);

    // look it up
    const package::Entry *entry = reader->find(entryName);
    memory::release(entryName);
    return entry;
}

/**
 * Bytecode entry of a module in the package ("bytecode/<name>.qbc"), or
 * nullptr.
 */
const package::Entry *findBytecode(const package::Reader *reader, const char *name) {
    return findModuleEntry(reader, "bytecode/", name, ".qbc");
}

// ### Imports of bytes ########################################################
// import font from "./font.bin" with { type: "bytes" }: the file is an entry
// of the package, "bytes/<module name>", written by "qjsx build"
// (host/js/bytes.js); the module exports a Uint8Array over it.
// import logo from "./logo.png" with { type: "image" }: the same, the file
// converted by "qjsx build" for the displays (host/js/image.js).

// Prefix of the entries of the files imported as bytes or images, and the
// values of the import attribute 'type' that ask for them.
const char *const BYTES_PREFIX = "bytes/";
const char *const BYTES_TYPE = "bytes";
const char *const IMAGE_TYPE = "image";

// What an import asks for (its import attribute 'type').
enum class ImportType {
    Module,        // no type: a JS module, or a native one
    Bytes,         // type "bytes": the bytes of a file
    Image,         // type "image": an image file, converted for the displays
    Unsupported,   // any other type: an exception is pending
};

/**
 * What the import attributes of the module 'name' ask for ('attributes':
 * JS_UNDEFINED without a 'with' clause, else an object of strings). Another
 * type than "bytes" or "image" is a TypeError ('qjsx build' refuses it where
 * it is written; the sources run by 'qjsx run' reach this one).
 */
ImportType importType(JSContext *ctx, JSValueConst attributes, const char *name) {
    // no 'with' clause: a module
    if (!JS_IsObject(attributes)) {
        return ImportType::Module;
    }

    // no type: a module too (other attributes are left to the build); the
    // read only fails out of memory (pending)
    JSValue type = JS_GetPropertyStr(ctx, attributes, "type");
    if (JS_IsException(type)) {
        return ImportType::Unsupported;
    }

    if (JS_IsUndefined(type)) {
        return ImportType::Module;
    }

    // its text (nullptr: out of memory, pending)
    const char *text = JS_ToCString(ctx, type);
    JS_FreeValue(ctx, type);
    if (text == nullptr) {
        return ImportType::Unsupported;
    }

    // "bytes", "image", or a type this runtime does not have
    ImportType asked = ImportType::Unsupported;
    if (strcmp(text, BYTES_TYPE) == 0) {
        asked = ImportType::Bytes;
    } else if (strcmp(text, IMAGE_TYPE) == 0) {
        asked = ImportType::Image;
    } else {
        JS_ThrowTypeError(ctx, "module '%s': unsupported import type '%s' (known: \"%s\" or \"%s\")", name, text,
                          BYTES_TYPE, IMAGE_TYPE);
    }

    JS_FreeCString(ctx, text);
    return asked;
}

/**
 * Free function of an ArrayBuffer over bytes that nobody frees (those of the
 * package, which outlives the run). Never nullptr: the engine calls the free
 * function of the buffer without testing it when transfer() moves the bytes
 * into a buffer of another length.
 */
void keepBytes(JSRuntime *, void *, void *) {
    // nothing to free
}

/**
 * Init function of a module of bytes (JS_NewCModule), run when it is
 * evaluated: its private value, the array, becomes its 'default' export.
 */
int initBytesModule(JSContext *ctx, JSModuleDef *module) {
    JSValue array = JS_GetModulePrivateValue(ctx, module);
    return JS_SetModuleExport(ctx, module, "default", array);
}

/**
 * A module imported as bytes or as an image ('type'): the entry
 * "bytes/<name>" of the package (an image converted already), made into an
 * array where it lies (on a device, in flash: nothing copied into RAM), else
 * a file embedded in the executable (the desktop tool's standard library),
 * else the hooks' loader (host: the file on disk, an image converted on the
 * fly). nullptr with a pending ReferenceError when found nowhere.
 */
JSModuleDef *loadBytesModule(JSContext *ctx, const Session *session, const char *name, ImportType type) {
    // the file in the package; the array is not a script: the debugger is
    // not told
    if (session->package != nullptr) {
        const package::Entry *entry = findModuleEntry(session->package, BYTES_PREFIX, name, "");
        if (entry != nullptr) {
            // the engine takes the bytes of a buffer as writable: they are
            // read-only all the same (see newBytesModule), hence the cast
            return newBytesModule(ctx, name, (uint8_t *)entry->data, entry->size, nullptr);
        }
    }

    // then a file embedded in the executable, where it lies (same cast)
    const EmbeddedBytes *embedded = findEmbeddedBytes(name);
    if (embedded != nullptr) {
        return newBytesModule(ctx, name, (uint8_t *)embedded->data, embedded->size, nullptr);
    }

    // then the extra loader of the hooks, for that type
    const RunHooks *hooks = session->hooks;
    if (type == ImportType::Image && hooks != nullptr && hooks->loadImage != nullptr) {
        return hooks->loadImage(ctx, name, hooks->opaque);
    }

    if (type == ImportType::Bytes && hooks != nullptr && hooks->loadBytes != nullptr) {
        return hooks->loadBytes(ctx, name, hooks->opaque);
    }

    // found nowhere
    JS_ThrowReferenceError(ctx, "could not load the %s '%s'", type == ImportType::Image ? "image" : "bytes", name);
    return nullptr;
}

// Entry of a package that holds its names (the image JS_SetPackageAtoms()
// takes, made by "qjsx build": host/js/build.js).
const char *const NAMES_ENTRY = "names.bin";

/**
 * How the bytecode of the package is read (flags of JS_ReadObject). When the
 * runtime was given the names of the package (createRuntime), the bytecode
 * is written with their numbers and runs where it lies in the package: no
 * copy in the JS heap. Else (a package without names: an older one) it is
 * copied and its names are made in the heap.
 */
int bytecodeReadFlags(JSContext *ctx) {
    if (JS_HasPackageAtoms(JS_GetRuntime(ctx))) {
        return JS_READ_OBJ_BYTECODE | JS_READ_OBJ_ROM_DATA | JS_READ_OBJ_FIXED_ATOMS;
    }

    return JS_READ_OBJ_BYTECODE;
}

/**
 * Reads a module of the package from its bytecode, in place. nullptr with a
 * pending exception if the bytecode is invalid.
 */
JSModuleDef *readPackageModule(JSContext *ctx, const Session *session, const package::Entry *entry, const char *name) {
    // read the bytecode: JS_ReadObject registers the module in the context
    JSValue module = JS_ReadObject(ctx, entry->data, entry->size, bytecodeReadFlags(ctx));
    if (JS_IsException(module)) {
        return nullptr;
    }

    // set import.meta, then drop the returned value: the context keeps the
    // module
    JSModuleDef *definition = (JSModuleDef *)JS_VALUE_GET_PTR(module);
    setImportMeta(ctx, definition, name, false);
    JS_FreeValue(ctx, module);

    // tell the hooks while the module is not evaluated yet: the debugger
    // sets its stops before its code runs
    notifyModuleLoaded(session->hooks, name);
    return definition;
}

/**
 * Module loader of the runtime ('attributes': the 'with { ... }' of the
 * import, JS_UNDEFINED without one). Returns nullptr with a pending exception
 * if the module is found nowhere.
 */
JSModuleDef *loadModule(JSContext *ctx, const char *name, void *opaque, JSValueConst attributes) {
    Session *session = (Session *)opaque;

    // an import of bytes or of an image is a file, never code; another
    // type: refused
    ImportType type = importType(ctx, attributes, name);
    if (type == ImportType::Unsupported) {
        return nullptr;
    }

    if (type == ImportType::Bytes || type == ImportType::Image) {
        return loadBytesModule(ctx, session, name, type);
    }

    // a native module (C++) first; a device program only gets those of its
    // device (the digital twin of a board on the desktop has more)
    const NativeModule *native = findNativeModule(name);
    bool isDevice = session->hooks != nullptr && session->hooks->device;
    bool allowed = !isDevice || isDeviceNativeModule(name);
    if (native != nullptr && allowed) {
        return native->create(ctx, name);
    }

    // then a module of the package being run
    if (session->package != nullptr) {
        const package::Entry *entry = findBytecode(session->package, name);
        if (entry != nullptr) {
            return readPackageModule(ctx, session, entry, name);
        }
    }

    // then a JS module embedded in the executable, compiled here
    const EmbeddedModule *embedded = findEmbeddedModule(name);
    if (embedded != nullptr) {
        return compileModule(ctx, name, embedded->source, strlen(embedded->source));
    }

    // then the extra loader of the hooks (host: files on disk)
    bool hasExtraLoader = session->hooks != nullptr && session->hooks->loadModule != nullptr;
    if (hasExtraLoader) {
        return session->hooks->loadModule(ctx, name, session->hooks->opaque);
    }

    // found nowhere
    JS_ThrowReferenceError(ctx, "could not load module '%s'", name);
    return nullptr;
}

/**
 * The package manifest parsed as a JS object, or JS_EXCEPTION after printing
 * why.
 */
JSValue readManifest(JSContext *ctx, const package::Reader *reader) {
    // find manifest.json
    const package::Entry *manifest = reader->find("manifest.json");
    if (manifest == nullptr) {
        fprintf(stderr, "qjsx: the package has no manifest.json\n");
        return JS_EXCEPTION;
    }

    // copy it zero-terminated: JS_ParseJSON needs it so
    char *text = (char *)memory::allocate(manifest->size + 1);
    memcpy(text, manifest->data, manifest->size);
    text[manifest->size] = 0;

    // parse it
    JSValue parsed = JS_ParseJSON(ctx, text, manifest->size, "manifest.json");
    memory::release(text);
    if (JS_IsException(parsed)) {
        js::reportException(ctx);
    }

    return parsed;
}

/**
 * "main" of the parsed manifest (malloc'd, freed by the caller), or nullptr
 * after printing why.
 */
char *manifestMain(JSContext *ctx, JSValueConst manifest) {
    // read "main" as a C string (nullptr if it is not a string, or if the
    // conversion fails: out of JS memory)
    JSValue main = JS_GetPropertyStr(ctx, manifest, "main");
    bool isString = JS_IsString(main);
    const char *mainName = isString ? JS_ToCString(ctx, main) : nullptr;

    // copy it out of the JS value, or say why there is none
    char *result = nullptr;
    if (mainName != nullptr) {
        result = (char *)memory::allocate(strlen(mainName) + 1);
        strcpy(result, mainName);
    } else if (isString) {
        fprintf(stderr, "qjsx: cannot read \"main\" of manifest.json (out of memory)\n");
    } else {
        fprintf(stderr, "qjsx: manifest.json has no \"main\"\n");
    }

    // free the JS values
    JS_FreeCString(ctx, mainName);
    JS_FreeValue(ctx, main);
    return result;
}

/**
 * True if the package holds the bytecode this engine reads ("bytecode" of
 * the parsed manifest, written by qjsx build); prints why if not. An engine
 * only reads the bytecode of its own version: checked here, before any
 * module is loaded, the error is clear.
 */
bool bytecodeMatches(JSContext *ctx, JSValueConst manifest) {
    // read "bytecode" as a number (absent in a package of an older qjsx)
    JSValue field = JS_GetPropertyStr(ctx, manifest, "bytecode");
    int32_t packaged = 0;
    bool present = JS_IsNumber(field) && JS_ToInt32(ctx, &packaged, field) == 0;
    JS_FreeValue(ctx, field);
    if (!present) {
        fprintf(stderr, "qjsx: the package does not say which bytecode version it holds: rebuild it\n");
        return false;
    }

    // compare it with the version of this engine
    int expected = JS_GetBytecodeVersion();
    if (packaged != expected) {
        fprintf(stderr, "qjsx: the package holds bytecode version %d, this engine reads version %d: rebuild it\n",
                (int)packaged, expected);
        return false;
    }

    return true;
}

/**
 * Copies the string properties of 'from' into 'to' (other values skipped).
 */
void copyStrings(JSContext *ctx, JSValueConst from, JSValueConst to) {
    // the own enumerable string-named properties
    JSPropertyEnum *names = nullptr;
    uint32_t count = 0;
    if (JS_GetOwnPropertyNames(ctx, &names, &count, from, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return;
    }

    // copy each string value
    for (uint32_t i = 0; i < count; i++) {
        JSValue value = JS_GetProperty(ctx, from, names[i].atom);
        if (JS_IsString(value)) {
            JS_SetProperty(ctx, to, names[i].atom, value);
        } else {
            JS_FreeValue(ctx, value);
        }
    }

    JS_FreePropertyEnum(ctx, names, count);
}

/**
 * process.versions.build = the build id of the package (manifest
 * "buildId": a hash of the bytecode of its modules), when it has one.
 */
void setBuildVersion(JSContext *ctx, JSValueConst manifest) {
    // the build id, a string
    JSValue buildId = JS_GetPropertyStr(ctx, manifest, "buildId");
    if (!JS_IsString(buildId)) {
        JS_FreeValue(ctx, buildId);
        return;
    }

    // into process.versions (made by installGlobals)
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue process = JS_GetPropertyStr(ctx, global, "process");
    JSValue versions = JS_GetPropertyStr(ctx, process, "versions");
    if (JS_IsObject(versions)) {
        JS_SetPropertyStr(ctx, versions, "build", buildId);
    } else {
        JS_FreeValue(ctx, buildId);
    }

    // free the values read
    JS_FreeValue(ctx, versions);
    JS_FreeValue(ctx, process);
    JS_FreeValue(ctx, global);
}

/**
 * Device run (RunHooks::device): process.argv = ["qjsx", main module] and
 * process.env = the strings of the manifest's "env" ({} without one).
 */
void setDeviceProcess(JSContext *ctx, JSValueConst manifest, const char *main) {
    // the process object made by installGlobals
    JSValue global = JS_GetGlobalObject(ctx);
    JSValue process = JS_GetPropertyStr(ctx, global, "process");

    // argv: the tool and the main module, like "node main.js"; nothing else
    // (no command line on a device)
    JSValue argv = JS_NewArray(ctx);
    JS_SetPropertyUint32(ctx, argv, 0, JS_NewString(ctx, "qjsx"));
    JS_SetPropertyUint32(ctx, argv, 1, JS_NewString(ctx, main));
    JS_SetPropertyStr(ctx, process, "argv", argv);

    // env: the "env" of qjsx.json, copied into the manifest by qjsx build
    // (never the environment of the machine running the agent)
    JSValue env = JS_NewObject(ctx);
    JSValue packaged = JS_GetPropertyStr(ctx, manifest, "env");
    if (JS_IsObject(packaged)) {
        copyStrings(ctx, packaged, env);
    }

    JS_SetPropertyStr(ctx, process, "env", env);

    // free the values read
    JS_FreeValue(ctx, packaged);
    JS_FreeValue(ctx, process);
    JS_FreeValue(ctx, global);
}

/**
 * What startPackage() needs: the package and the hooks.
 */
struct PackageStart {
    const package::Reader *reader;  // borrowed
    const RunHooks        *hooks;   // may be null
};

/**
 * StartFunction of a package run (startOpaque: a PackageStart): reads,
 * resolves and evaluates the main module. False after printing the error.
 */
bool startPackage(JSContext *ctx, void *startOpaque) {
    const PackageStart *start = (const PackageStart *)startOpaque;

    // parse the manifest
    JSValue manifest = readManifest(ctx, start->reader);
    if (JS_IsException(manifest)) {
        return false;
    }

    // a package compiled for another engine cannot run
    if (!bytecodeMatches(ctx, manifest)) {
        JS_FreeValue(ctx, manifest);
        return false;
    }

    // nor a package whose names this engine refused (createRuntime): its
    // bytecode is written with their numbers
    bool hasNames = start->reader->find(NAMES_ENTRY) != nullptr;
    bool namesRefused = hasNames && !JS_HasPackageAtoms(JS_GetRuntime(ctx));
    if (namesRefused) {
        fprintf(stderr, "qjsx: the names of the package are not the ones of this engine: rebuild it\n");
        JS_FreeValue(ctx, manifest);
        return false;
    }

    // read the name of the main module (freed on every path below)
    char *main = manifestMain(ctx, manifest);

    // a device run: argv and env come from the manifest, before any code runs
    bool isDevice = start->hooks != nullptr && start->hooks->device;
    if (main != nullptr && isDevice) {
        setDeviceProcess(ctx, manifest, main);
    }

    // every package run: process.versions.build is its build id
    setBuildVersion(ctx, manifest);

    // done with the manifest; no main module: already said why
    JS_FreeValue(ctx, manifest);
    if (main == nullptr) {
        return false;
    }

    // find its bytecode
    const package::Entry *entry = findBytecode(start->reader, main);
    if (entry == nullptr) {
        fprintf(stderr, "qjsx: no bytecode for the main module %s\n", main);
        memory::release(main);
        return false;
    }

    // read the main module; the debugger is told before its imports are
    // loaded: their own notifications come after
    JSValue module = JS_ReadObject(ctx, entry->data, entry->size, bytecodeReadFlags(ctx));
    if (!JS_IsException(module)) {
        notifyModuleLoaded(start->hooks, main);
    }

    // resolve the imports (the loader reads them from the package)
    bool ok = !JS_IsException(module) && JS_ResolveModule(ctx, module) >= 0;
    if (!ok) {
        JS_FreeValue(ctx, module);
        js::reportException(ctx);
        memory::release(main);
        return false;
    }

    // evaluate the main module
    ok = evaluateMain(ctx, module, main);
    memory::release(main);

    // then free what only served to load the modules: a package imports
    // nothing later (no import() in a package)
    if (ok) {
        JS_ReleaseModuleLoadData(ctx);
    }

    return ok;
}

/**
 * The runtime of a run: JS runtime, context and loop (created by
 * createRuntime(), freed by destroyRuntime()).
 */
struct Runtime {
    JSRuntime *runtime;  // freed by destroyRuntime()
    JSContext *ctx;      // freed by destroyRuntime()
    Loop      *loop;     // current loop of the thread; freed by destroyRuntime()
};

// ### Measured JS heap ########################################################

/**
 * The board's JS allocator (one per process), read once; nullptr: QuickJS's
 * default.
 */
const JSMallocFunctions *boardAllocator() {
    static const JSMallocFunctions *allocator = board::jsAllocator();
    return allocator;
}

/**
 * Records the JS heap of the runtime of 'state' (QuickJS's count, kept by
 * the board's allocator) and its peak, into the JsHeapUsage given as the
 * runtime's malloc opaque. JS thread; the stores are atomic: INFO reads them
 * from the transport thread.
 */
void recordHeap(JSMallocState *state) {
    // the count now
    JsHeapUsage *usage = (JsHeapUsage *)state->opaque;
    size_t used = state->malloc_size;
    __atomic_store_n(&usage->used, used, __ATOMIC_RELAXED);

    // a new peak (only this thread writes it)
    if (used > __atomic_load_n(&usage->peak, __ATOMIC_RELAXED)) {
        __atomic_store_n(&usage->peak, used, __ATOMIC_RELAXED);
    }
}

/**
 * The board's allocation, then the count recorded.
 */
void *measuredMalloc(JSMallocState *state, size_t size) {
    void *block = boardAllocator()->js_malloc(state, size);
    recordHeap(state);
    return block;
}

/**
 * The board's free, then the count recorded.
 */
void measuredFree(JSMallocState *state, void *block) {
    boardAllocator()->js_free(state, block);
    recordHeap(state);
}

/**
 * The board's resize, then the count recorded.
 */
void *measuredRealloc(JSMallocState *state, void *block, size_t size) {
    void *resized = boardAllocator()->js_realloc(state, block, size);
    recordHeap(state);
    return resized;
}

/**
 * The board's block size.
 */
size_t measuredUsableSize(const void *block) {
    return boardAllocator()->js_malloc_usable_size(block);
}

// The board's allocator with the JS heap recorded after each call.
const JSMallocFunctions measuredAllocator = { &measuredMalloc, &measuredFree, &measuredRealloc, &measuredUsableSize };

// The measure of the JS heap of the run of this thread (currentHeapUsage());
// nullptr when not measured.
thread_local const JsHeapUsage *currentHeap = nullptr;

// ### Runtime #################################################################

/**
 * Creates the runtime, the context and the loop of a run. 'session' must
 * outlive the runtime: the module loader reads it.
 */
Runtime createRuntime(Session *session) {
    // where the JS heap is measured, if the hooks ask and the board's
    // allocator counts it (QuickJS's default one is not reachable)
    const JSMallocFunctions *allocator = boardAllocator();
    JsHeapUsage *usage = session->hooks != nullptr ? session->hooks->heapUsage : nullptr;
    bool measured = allocator != nullptr && usage != nullptr;

    // the runtime on the heap of the board (PSRAM on the targets), measured
    // from 0, or the default heap, then the context
    Runtime created;
    if (measured) {
        __atomic_store_n(&usage->used, 0, __ATOMIC_RELAXED);
        __atomic_store_n(&usage->peak, 0, __ATOMIC_RELAXED);
        currentHeap = usage;
        created.runtime = JS_NewRuntime2(&measuredAllocator, usage);
    } else if (allocator != nullptr) {
        created.runtime = JS_NewRuntime2(allocator, nullptr);
    } else {
        created.runtime = JS_NewRuntime();
    }

    // a heap of a fixed size (a region of a board without PSRAM): its size
    // is QuickJS's limit, so that the cycles are collected before it is full
    size_t heapLimit = board::jsHeapLimit();
    if (heapLimit > 0) {
        JS_SetMemoryLimit(created.runtime, heapLimit);
    }

    // the names of the package, before anything makes a name: its bytecode
    // is written with their numbers, which follow the engine's. Refused
    // (another engine): startPackage() says so
    const package::Entry *names = session->package != nullptr ? session->package->find(NAMES_ENTRY) : nullptr;
    if (names != nullptr) {
        JS_SetPackageAtoms(created.runtime, names->data, names->size);
    }

    // then the context
    created.ctx = JS_NewContext(created.runtime);

    // a run starts: the reproducible random sequence of a twin starts again,
    // then Math.random() is seeded from the random bytes (QuickJS takes the
    // time, nearly the same at each boot of a board)
    restartRandom();
    JS_SetRandomSeed(created.ctx, randomUint64());

    // the stack limit of the board (a task stack of a few dozen KB on a
    // target), measured from here, on the JS thread
    size_t stackSize = board::jsStackSize();
    if (stackSize > 0) {
        JS_SetMaxStackSize(created.runtime, stackSize);
    }

    // install the module loader, then create the loop (it becomes the
    // current loop of the thread)
    JS_SetModuleLoaderFunc2(created.runtime, nullptr, &loadModule, nullptr, session);
    created.loop = new Loop(created.ctx);

    // where the load of the JS thread is published, if the hooks ask (from 0)
    JsLoadUsage *loadUsage = session->hooks != nullptr ? session->hooks->loadUsage : nullptr;
    if (loadUsage != nullptr) {
        *loadUsage = JsLoadUsage{ 0, 0, 0, 0, 1 };   // working: the main module is evaluated first
        created.loop->publishLoadTo(loadUsage);
    }

    return created;
}

/**
 * Frees what createRuntime() created, in the reverse order.
 */
void destroyRuntime(Runtime runtime) {
    // release the objects kept alive (pending I/O), so that they can be freed
    js::releaseAllKeptAlive();

    // the loop releases its JS values (timers, rejections) while the context
    // still exists
    runtime.loop->shutdown();

    // free the context, then the runtime: finalizers of native objects may
    // still remove their loop sources
    JS_FreeContext(runtime.ctx);
    JS_FreeRuntime(runtime.runtime);

    // so the loop object goes last; it no longer touches JS
    delete runtime.loop;
    currentHeap = nullptr;
}

} // namespace

/**
 * The JS heap of the run of the calling JS thread, as measured.
 */
const JsHeapUsage *currentHeapUsage() {
    return currentHeap;
}

/**
 * Sets import.meta.url and import.meta.main of a module.
 */
void setImportMeta(JSContext *ctx, JSModuleDef *module, const char *name, bool isMain) {
    // get the import.meta object; on error the module just lacks its meta
    // (the error is cleared)
    JSValue meta = JS_GetImportMeta(ctx, module);
    if (JS_IsException(meta)) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return;
    }

    // build the URL: "file://" before an absolute POSIX path, "file:///"
    // before a Windows drive path, nothing before a package name
    size_t size = strlen(name) + 16;
    char *url = (char *)memory::allocate(size);
    bool windowsAbsolute = name[0] != 0 && name[1] == ':';
    const char *scheme = "";
    if (name[0] == '/') {
        scheme = "file://";
    } else if (windowsAbsolute) {
        scheme = "file:///";
    }

    snprintf(url, size, "%s%s", scheme, name);
    files::useSlashes(url);   // a URL has no '\' (Windows)

    // set "url" and "main"
    JS_SetPropertyStr(ctx, meta, "url", JS_NewString(ctx, url));
    JS_SetPropertyStr(ctx, meta, "main", JS_NewBool(ctx, isMain));
    memory::release(url);
    JS_FreeValue(ctx, meta);
}

/**
 * Compiles a module without evaluating it: it is registered in the context
 * and evaluated later, with its importer.
 */
JSModuleDef *compileModule(JSContext *ctx, const char *name, const char *source, size_t size) {
    // compile only: the module is registered in the context
    JSValue compiled = JS_Eval(ctx, source, size, name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled)) {
        return nullptr;
    }

    // set import.meta, then drop the returned value: the context keeps the
    // module
    JSModuleDef *module = (JSModuleDef *)JS_VALUE_GET_PTR(compiled);
    setImportMeta(ctx, module, name, false);
    JS_FreeValue(ctx, compiled);
    return module;
}

/**
 * Creates the module of an import of bytes: 'default' is a Uint8Array over
 * 'data', not copied. 'release' frees 'data' (nullptr: never freed).
 */
JSModuleDef *newBytesModule(JSContext *ctx, const char *name, uint8_t *data, size_t size,
                            JSFreeArrayBufferDataFunc *release) {
    // an ArrayBuffer over the bytes; when it cannot be made, the engine has
    // not taken them: freed here
    JSFreeArrayBufferDataFunc *freeBytes = release != nullptr ? release : &keepBytes;
    JSValue buffer = JS_NewArrayBuffer(ctx, data, size, freeBytes, nullptr, false);
    if (JS_IsException(buffer)) {
        freeBytes(JS_GetRuntime(ctx), nullptr, data);
        return nullptr;
    }

    // a Uint8Array over all of it (JS_NewTypedArray reads its three
    // arguments, whatever the count given)
    JSValueConst arguments[3] = { buffer, JS_NewInt32(ctx, 0), JS_NewInt64(ctx, (int64_t)size) };
    JSValue array = JS_NewTypedArray(ctx, 3, arguments, JS_TYPED_ARRAY_UINT8);
    JS_FreeValue(ctx, buffer);
    if (JS_IsException(array)) {
        return nullptr;
    }

    // the module: 'default' is its only export, set from the array kept as
    // its private value when it is evaluated (initBytesModule)
    JSModuleDef *module = JS_NewCModule(ctx, name, &initBytesModule);
    bool made = module != nullptr && JS_AddModuleExport(ctx, module, "default") == 0;
    if (!made) {
        JS_FreeValue(ctx, array);
        return nullptr;
    }

    // the module keeps the array (and through it, the bytes)
    JS_SetModulePrivateValue(ctx, module, array);
    return module;
}

/**
 * Marks the module as main in import.meta and evaluates it ('module' is
 * consumed). False after printing a synchronous failure; true when the
 * module called process.exit (the loop then ends at once with its code).
 */
bool evaluateMain(JSContext *ctx, JSValue module, const char *name) {
    // mark it main, then evaluate it (JS_EvalFunction consumes it)
    setImportMeta(ctx, (JSModuleDef *)JS_VALUE_GET_PTR(module), name, true);
    JSValue result = JS_EvalFunction(ctx, module);

    // process.exit() during the evaluation: its exception only unwound the
    // module, it is not an error
    bool exited = Loop::current()->exitRequested();
    if (JS_IsException(result) && exited) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return true;
    }

    // a synchronous failure is printed here
    if (JS_IsException(result)) {
        js::reportException(ctx);
        return false;
    }

    // drop the returned promise: a later rejection reaches the loop's
    // rejection tracker
    JS_FreeValue(ctx, result);
    return true;
}

/**
 * Runs a program, from the creation of its runtime to its destruction.
 * Returns the exit code.
 */
int runProgram(const package::Reader *package, StartFunction *start, void *startOpaque, const RunHooks *hooks,
               int argumentCount, char **arguments) {
    // what the program may reach, for this thread, before any code runs
    // (process.env is filtered by it when the globals are installed)
    setPermissions(hooks != nullptr ? hooks->permissions : nullptr);

    // create the runtime, the context and the loop; set process.argv
    Session session = { package, hooks };
    Runtime runtime = createRuntime(&session);
    setProcessArguments(argumentCount, arguments);

    // apply the hooks, and give them the loop (agent: stop requests,
    // debugger)
    if (hooks != nullptr) {
        runtime.loop->setExitOnUncaught(hooks->exitOnUncaught);
        if (hooks->interrupt != nullptr) {
            JS_SetInterruptHandler(runtime.runtime, hooks->interrupt, hooks->opaque);
        }

        if (hooks->started != nullptr) {
            hooks->started(hooks->opaque, runtime.loop);
        }
    }

    // install the globals, start the main module, then run the event loop
    // until nothing is left to do (or exit)
    bool started = installGlobals(runtime.ctx) && start(runtime.ctx, startOpaque);
    int exitCode = started ? runtime.loop->run() : 1;

    // tell the hooks the loop has ended (the runtime still exists)
    bool wantsFinished = hooks != nullptr && hooks->finished != nullptr;
    if (wantsFinished) {
        hooks->finished(hooks->opaque);
    }

    // free everything; the thread's next run sets its own permissions
    destroyRuntime(runtime);
    setPermissions(nullptr);
    return exitCode;
}

/**
 * Runs the main module of a package held in memory, read in place. Returns
 * the exit code (1 if the package is invalid).
 */
int runPackage(const uint8_t *data, size_t size, const RunHooks *hooks, int argumentCount, char **arguments) {
    // parse the package in place; the reader lives on this stack frame for
    // the whole run
    package::Reader reader;
    if (!reader.open(data, size)) {
        fprintf(stderr, "qjsx: invalid package: %s\n", reader.error());
        return 1;
    }

    // run it, with startPackage() reading the main module from it
    PackageStart start = { &reader, hooks };
    return runProgram(&reader, &startPackage, &start, hooks, argumentCount, arguments);
}

} // namespace rt
