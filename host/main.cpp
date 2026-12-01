/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// qjsx: host tool of the project.
//   qjsx run [options] <file.js | package.qjspkg> [arguments...]
//       options: what the program may reach (permissions_host.h: -A, -R, -W,
//       -N, -E, --allow-serial, --qjsx-root-folder=<folder>); nothing without them
//   qjsx --version
//   qjsx <command> ...   other commands, written in JS (host/js/cli.js)
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "files.h"
#include "memory.h"
#include "host.h"
#include "permissions.h"
#include "permissions_host.h"
#include "version.h"
#include "modules.h"
#include "device_modules.h"
#include "serial_host.h"

/**
 * Creates the native module "sys/compiler" (compiler_module.cpp, JS_MODULE).
 */
JSModuleDef *jsNewModule_compiler(JSContext *ctx, const char *moduleName);

/**
 * Creates the native module "sys/net" (net.cpp, JS_MODULE).
 */
JSModuleDef *jsNewModule_net(JSContext *ctx, const char *moduleName);

/**
 * "qjsx agent ..." (agent_command.cpp). Returns the exit code.
 */
int runAgentCommand(int argc, char **argv);

#ifdef QJSX_TESTS
/**
 * Registers the native test modules (tests/native, built into qjsx-tests only).
 */
void registerTestModules();
#endif

namespace {

/**
 * "qjsx run [options] <path> [arguments...]": runs the file with
 * process.argv = [qjsx, path, arguments...], like "node path arguments...";
 * the options before the path say what it may reach, as Deno's. Returns the
 * exit code (2 on a usage error).
 */
int runScript(int argc, char **argv) {
    // the options, up to the path: what the program may reach
    rt::Permissions permissions;
    host::Launch launch = { &permissions, nullptr };
    int pathIndex = 2;

    while (pathIndex < argc && argv[pathIndex][0] == '-') {
        bool known = false;
        if (!host::readRunOption(argv[pathIndex], &permissions, &launch.rootFolder, &known)) {
            if (!known) {
                fprintf(stderr, "qjsx run: unknown option %s (see 'qjsx help')\n", argv[pathIndex]);
            }

            return 2;
        }

        pathIndex++;
    }

    // a path is required
    if (pathIndex >= argc) {
        fprintf(stderr, "usage: qjsx run [options] <file.js | package.qjspkg> [arguments]\n");
        return 2;
    }

    // the script's path, process.argv[1], with '/' separators like argv[0]
    // (changed in place, as main() does for argv[0]); the arguments after it
    // belong to the script and stay as they are
    files::useSlashes(argv[pathIndex]);

    // the new command line: the executable, the path and the arguments
    // (without "run" and the options), on the heap (no array on the stack)
    int count = argc - pathIndex + 1;
    char **arguments = (char **)memory::allocate(sizeof(char *) * count);
    arguments[0] = argv[0];

    for (int i = pathIndex; i < argc; i++) {
        arguments[i - pathIndex + 1] = argv[i];
    }

    // run; process.argv was copied into JS strings at the start, the array
    // can go
    int exitCode = host::runFile(argv[pathIndex], count, arguments, &launch);
    memory::release(arguments);
    return exitCode;
}

} // namespace

/**
 * Entry point of the tool: runs the command of the command line, returns its exit code.
 */
int main(int argc, char **argv) {
    // process.argv[0] is the full path of the executable, as in Node: the
    // tool finds stdlib.qjslib next to it (host/js/library.js). The string
    // lives as long as the process. If the system cannot tell the path, the
    // name typed on the command line stays
    char *executable = host::executablePath();
    if (executable != nullptr) {
        argv[0] = executable;
    }

    // with '/' separators on Windows, like every path the runtime gives to
    // JS (C allows changing the argv strings in place)
    files::useSlashes(argv[0]);

    // register the native modules of the host, before any JS runtime is
    // created (qjsx-target is linked with the engine without compiler,
    // premake5.lua; the test modules exist in qjsx-tests only)
#ifndef QJSX_NO_COMPILER
    rt::registerNativeModule("sys/compiler", &jsNewModule_compiler);
#endif
    rt::registerNativeModule("sys/net", &jsNewModule_net);
    setSerialDriver(host::serialDriver());   // the twin of a board replaces it (agent_command.cpp)
    rt::registerNativeModule("device/serial", &jsNewModule_serial);
#ifdef QJSX_TESTS
    registerTestModules();
#endif

    // commands written in C++: --version
    bool isVersion = argc >= 2 && strcmp(argv[1], "--version") == 0;
    if (isVersion) {
        printf("qjsx %s (QuickJS %s)\n", QJSX_VERSION, CONFIG_VERSION);
        return 0;
    }

    // run
    bool isRun = argc >= 3 && strcmp(argv[1], "run") == 0;
    if (isRun) {
        return runScript(argc, argv);
    }

    // agent: the desktop device agent runs JS runtimes itself
    bool isAgent = argc >= 2 && strcmp(argv[1], "agent") == 0;
    if (isAgent) {
        // The agent, and the twin of a board, leave service threads behind
        // them: the page of the twin, the UARTs wired to PC ports, the TCP
        // links. Returning from main would run the destructors of the static
        // objects those threads still use, and destroying a Signal one of
        // them waits on never returns (on POSIX pthread_cond_destroy blocks
        // while a thread waits on the condition, and the state it frees is
        // the one that thread reads): the process would never end. So the
        // process ends here, its output written, nothing taken apart.
        int code = runAgentCommand(argc, argv);
        fflush(nullptr);
        _Exit(code);
    }

    // every other command (build, help...) is handled by the JS part of the
    // tool ("qjsx:cli")
    return host::runCommand(argc, argv);
}
