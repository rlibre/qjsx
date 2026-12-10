/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Measure (temporary, QJSX_NATIVE_PROFILER): the native profiler of the
// desktop (platform.h nativeProfileStart / nativeProfileStop), Windows only.
//
// A sampling thread suspends the JS thread every interval, reads its
// instruction pointer and resumes it. An address inside the executable is
// kept as its offset from the executable's base (named on the PC with
// addr2line, the executable's ImageBase added back); an address in the C
// library (MinGW links malloc, free, memcpy... from msvcrt.dll or
// ucrtbase.dll) as NATIVE_SAMPLE_C_LIBRARY; elsewhere (a system library: the
// JS thread waits or does I/O) as NATIVE_SAMPLE_OUTSIDE.
// Built with 'premake5 ... --native-profiler' (folders build/profiler,
// bin/profiler).
#ifdef QJSX_NATIVE_PROFILER

#include "platform.h"
#include "memory.h"

#ifdef _WIN32

#include <windows.h>

namespace {

uint32_t *samples = nullptr;          // memory::allocate'd; written by the sampling thread
volatile LONG sampleCount = 0;        // samples written
int sampleCapacity = 0;               // samples the buffer holds
int periodUs = 0;                     // between two samples
volatile LONG running = 0;            // 1 while the sampling thread must go on
HANDLE jsThread = nullptr;            // the thread sampled (the caller of nativeProfileStart)
HANDLE samplerThread = nullptr;       // the sampling thread
uintptr_t imageStart = 0;             // the executable in memory: its first byte
uintptr_t imageEnd = 0;               // ... and the byte after its last
uintptr_t libraryStart = 0;           // the C library in memory: its first byte (0: not found)
uintptr_t libraryEnd = 0;             // ... and the byte after its last

/**
 * Where a loaded module is in memory, from its header: '*start', '*end'
 * (the byte after its last); both 0 for a null module.
 */
void moduleRange(HMODULE module, uintptr_t *start, uintptr_t *end) {
    // not loaded: an empty range
    if (module == nullptr) {
        *start = 0;
        *end = 0;
        return;
    }

    const IMAGE_DOS_HEADER *dos = (const IMAGE_DOS_HEADER *)module;
    const IMAGE_NT_HEADERS *nt = (const IMAGE_NT_HEADERS *)((const uint8_t *)module + dos->e_lfanew);
    *start = (uintptr_t)module;
    *end = *start + nt->OptionalHeader.SizeOfImage;
}

/**
 * Where the executable and the C library are in memory.
 */
void findModules() {
    moduleRange(GetModuleHandleW(nullptr), &imageStart, &imageEnd);

    // the C library: msvcrt.dll, or ucrtbase.dll for an UCRT build
    HMODULE library = GetModuleHandleW(L"msvcrt.dll");
    if (library == nullptr) {
        library = GetModuleHandleW(L"ucrtbase.dll");
    }

    moduleRange(library, &libraryStart, &libraryEnd);
}

/**
 * The sample of an instruction pointer: its offset in the executable, or a
 * marker (C library, elsewhere).
 */
uint32_t sampleOf(uintptr_t address) {
    // in the C library
    bool isLibrary = address >= libraryStart && address < libraryEnd;
    if (isLibrary) {
        return platform::NATIVE_SAMPLE_C_LIBRARY;
    }

    // elsewhere: a system library
    bool isInside = address >= imageStart && address < imageEnd;
    if (!isInside) {
        return platform::NATIVE_SAMPLE_OUTSIDE;
    }

    return (uint32_t)(address - imageStart);
}

/**
 * The sampling thread: suspend the JS thread, read its instruction pointer,
 * resume it; then wait for the next period (high resolution timer). Stops
 * when 'running' falls to 0 or the buffer is full.
 */
DWORD WINAPI sampler(void *) {
    HANDLE timer = CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);

    while (running && sampleCount < sampleCapacity) {
        // one sample
        if (SuspendThread(jsThread) != (DWORD)-1) {
            CONTEXT context;
            memset(&context, 0, sizeof(context));
            context.ContextFlags = CONTEXT_CONTROL;
            if (GetThreadContext(jsThread, &context)) {
                samples[sampleCount] = sampleOf((uintptr_t)context.Rip);
                sampleCount = sampleCount + 1;
            }

            ResumeThread(jsThread);
        }

        // the next one (100 ns units, negative: relative)
        LARGE_INTEGER due;
        due.QuadPart = -(LONGLONG)periodUs * 10;
        SetWaitableTimer(timer, &due, 0, nullptr, nullptr, FALSE);
        WaitForSingleObject(timer, INFINITE);
    }

    CloseHandle(timer);
    return 0;
}

} // namespace

namespace platform {

/**
 * Starts the sampling thread on the calling (JS) thread (see platform.h).
 */
bool nativeProfileStart(int intervalUs, int capacity) {
    // the previous samples are dropped; the new buffer
    nativeProfileStop(nullptr);
    memory::release(samples);
    samples = (uint32_t *)memory::allocate((size_t)capacity * sizeof(uint32_t));
    sampleCapacity = capacity;
    sampleCount = 0;
    periodUs = intervalUs;
    findModules();

    // the JS thread, then the sampler
    DWORD rights = THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION;
    DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &jsThread, rights, FALSE, 0);
    running = 1;
    samplerThread = CreateThread(nullptr, 0, &sampler, nullptr, 0, nullptr);
    return true;
}

/**
 * Stops the sampling thread; the samples stay until the next start (see
 * platform.h).
 */
const uint32_t *nativeProfileStop(int *count) {
    // the sampler ends its last turn, then the handles go
    if (samplerThread != nullptr) {
        running = 0;
        WaitForSingleObject(samplerThread, INFINITE);
        CloseHandle(samplerThread);
        CloseHandle(jsThread);
        samplerThread = nullptr;
        jsThread = nullptr;
    }

    if (count != nullptr) {
        *count = (int)sampleCount;
    }

    return samples;
}

} // namespace platform

#else

namespace platform {

/**
 * Not available: the desktop profiler suspends threads the Windows way.
 */
bool nativeProfileStart(int intervalUs, int capacity) {
    (void)intervalUs;
    (void)capacity;
    return false;
}

/**
 * Nothing sampled.
 */
const uint32_t *nativeProfileStop(int *count) {
    if (count != nullptr) {
        *count = 0;
    }

    return nullptr;
}

} // namespace platform

#endif

#endif
