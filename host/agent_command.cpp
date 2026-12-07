/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// qjsx agent: the device side running on the desktop, a stand-in for a
// board. The same code as the firmware (agent::runDevice, common/agent),
// with the desktop board (host/platform/board_host.cpp): packages in files,
// a TCP link, the JS program on the main thread.
//
//   qjsx agent [--host 127.0.0.1] [--port 5555] [--storage build/agent] [--token secret]
//              [--board <name | file.json>] [-p | --project <folder>] [--ui-port 8090]
//              [--usb-port <port>] [--uart-port <port>] [--uart-serial <uart>=<PC port>]...
//              [--screen <DRM device>] [--touch <input device>]
//
// With --board, the agent is the digital twin of that board (host/twin/sim/twin.h):
// a program sees the board's native modules (device/gpio, device/rmt,
// device/usb, device/i2c, device/spi and device/serial simulated; sys/draw
// for a board whose firmware has a display) and its
// process.platform, and a web page shows the pins, the parts and the UARTs
// (host/twin/js/server.js, run by a JS runtime of its own on a thread of its
// own). The serial functions of device/usb and the UARTs of device/serial
// are TCP links of the PC (host/twin/sim/twin_tcp.h): the page chooses
// their ports and turns them on, and the twin keeps the choices in
// <storage>/twin.json; nothing listens the first time. --usb-port and
// --uart-port make them listen from the start instead (function n of the
// USB device, UART n, on that port + n; tests and scripts), without saving.
// A UART can also be wired to a real serial port of the PC
// (host/twin/sim/twin_uart_serial.cpp): chosen on the page, or from the
// start, at real speed and without saving, by --uart-serial 1=COM5 (once
// per UART) or "twin.uarts" of qjsx.json ({ "1": "COM5" }, or { "1": {
// "port": "COM5", "realSpeed": false } }); the command line wins, UART by
// UART.
//
// The twin of a project: "qjsx agent" in the folder of a project whose
// qjsx.json has a "twin" section (or "qjsx agent -p <folder>" from
// elsewhere) is the twin of the board it names, with the parts it wires
// ("parts": their models run in the twin's runtime, qjsx:twin/parts) and its
// ports ("ports": { agent, ui, usb, uart }, each one unless given on the
// command line). "randomSeed" (an integer) makes the random numbers of the
// program reproducible (rt::setRandomSeed: crypto.getRandomValues,
// randomUUID, randomBytes and Math.random give the same sequence at each
// run); without it they are truly random. The program starts once every part is built; a part that
// cannot be built stops the agent. --board on the command line wins over
// the project's board; the project's parts come with -p only then.
//
// A Linux board (2026-11-18, first the STM32MP157-DK2): --screen
// /dev/dri/card0 takes its display through DRM (the display built into the
// board, stdlib/display type "builtin"; --screen-size 800x480 the size the
// program sees: that mode of the display, else the image centered in the
// smallest mode holding it), --touch /dev/input/eventN its touch
// panel as the kernel reads it (stdlib/touch type "builtin"), or a mouse
// played as one finger with the display's cursor (evdev_touch.cpp); both before
// the program runs (host/platform/screen_host.h). The program then gets
// sys/draw, and device/gpio, device/pwm, device/spi and device/i2c so that
// stdlib/display and stdlib/touch import (they act on nothing there: no pin).
//
// Hidden option, to work on the page (host/twin/ui): --ui-dir <folder> serves
// the page from that folder (its dist/, built by "npm run build") instead of
// the one embedded in the executable.
//
// Hidden option, for the tests: --max-message <bytes> makes the agent's
// largest message that size (at least 4096) instead of 64 KB, as on a board
// without PSRAM (board::agentMaxMessage).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "board_host.h"
#include "device_modules.h"
#include "draw_module.h"
#include "files.h"
#include "host.h"
#include "memory.h"
#include "modules.h"
#include "platform.h"
#include "protocol.h"
#include "quickjs.h"
#include "random.h"
#include "runner.h"
#include "screen_host.h"
#include "twin.h"
#include "version.h"

/**
 * Creates the module "qjsx:twinboard" (host/twin/sim/twin_module.cpp, JS_MODULE).
 */
JSModuleDef *jsNewModule_twinboard(JSContext *ctx, const char *moduleName);

namespace {

// A UART wired to a PC serial port from the start (--uart-serial, "twin.uarts").
struct SerialWiring {
    int         uart;                     // the UART
    const char *port;                     // the PC port (borrowed from argv, or owned)
    bool        realSpeed;                // the program's writes take the time of the line
};

// Options of "qjsx agent", with their defaults.
struct Options {
    const char *host = "127.0.0.1";       // address to listen on (borrowed from argv)
    int         port = 5555;              // TCP port to listen on
    const char *storage = "build/agent";  // directory of the installed package (borrowed from argv, or owned)
    const char *token = nullptr;          // token the host must give in Hello; nullptr: none
    const char *board = nullptr;          // twin of this board (name or .json path); nullptr: none
    const char *project = nullptr;        // folder of the project of the twin (-p, or "."); nullptr: none
    int         uiPort = 8090;            // TCP port of the twin's page
    int         usbPort = 0;              // TCP port of serial function 0 of the twin's USB device; 0: the page's choice
    int         uartPort = 0;             // TCP port of UART 0 of the twin; 0: the page's choice
    const char *uiDir = nullptr;          // hidden: folder the page is served from; nullptr: the embedded one
    int         maxMessage = 0;           // hidden: largest message of the agent's link; 0: the default
    const char *screen = nullptr;         // DRM device of the display of a Linux board; nullptr: none
    int         screenWidth = 0;          // --screen-size: the size the program sees; 0: the display's preferred mode
    int         screenHeight = 0;
    const char *touch = nullptr;          // input device of its touch panel; nullptr: none
    SerialWiring wirings[twin::MAX_UARTS];   // UARTs wired to PC serial ports from the start
    int         wiringCount = 0;          // entries of wirings
    bool        portGiven = false;        // the command line gave --port (wins over the project's)
    bool        uiPortGiven = false;      // ... --ui-port
    bool        usbPortGiven = false;     // ... --usb-port
    bool        uartPortGiven = false;    // ... --uart-port
    bool        storageGiven = false;     // ... --storage
    bool        projectGiven = false;     // ... -p / --project
};

const size_t UI_STACK = 4 * 1024 * 1024;  // stack of the twin's page thread (QuickJS lets JS use 1 MB)
const int UI_WORDS = 10;                  // most words of the page thread's command line
const int64_t READY_TIMEOUT_MS = 20000;   // time the twin's runtime has to build the parts
const char *const PROJECT_FILE = "qjsx.json";

const char *const USAGE = "usage: qjsx agent [--host 127.0.0.1] [--port 5555] [--storage build/agent] "
                          "[--token secret] [--board <name | file.json>] [-p | --project <folder>] [--ui-port 8090] "
                          "[--usb-port <port>] [--uart-port <port>] [--uart-serial <uart>=<PC port>]... "
                          "[--screen <DRM device>] [--screen-size <width>x<height>] [--touch <input device>]\n";

// The command line of the twin's page thread ("qjsx twin-ui ..."), kept for
// the life of the process.
struct UiArguments {
    char *words[UI_WORDS];  // argv: executable, "twin-ui", "--host", host, "--port", port
                            // [, "--project", folder] [, "--ui-dir", folder] (borrowed)
    int   count;            // words used
    char  port[16];         // the port as text
};

// The "twin" section of a project's qjsx.json, as the agent needs it.
struct ProjectTwin {
    bool  found;            // the project has a "twin" section
    char *board;            // its "board": a name, or a .json path from the project's folder; owned
    int   agentPort;        // "ports.agent"; 0: not given
    int   uiPort;           // "ports.ui"; 0: not given
    int   usbPort;          // "ports.usb"; 0: not given
    int   uartPort;         // "ports.uart"; 0: not given
    SerialWiring wirings[twin::MAX_UARTS];   // "uarts": UARTs wired to PC serial ports (ports owned)
    int   wiringCount;      // entries of wirings
    bool  seeded;           // "randomSeed" given: reproducible random numbers
    uint64_t randomSeed;    // "randomSeed", an integer >= 0
};

/**
 * Adds a wiring to 'list' ('count' entries), replacing the one of the same
 * UART; false when the list is full.
 */
bool addWiring(SerialWiring *list, int *count, SerialWiring wiring) {
    // the same UART: replaced
    for (int i = 0; i < *count; i++) {
        if (list[i].uart == wiring.uart) {
            list[i] = wiring;
            return true;
        }
    }

    // else appended, while there is room
    if (*count >= twin::MAX_UARTS) {
        return false;
    }

    list[(*count)++] = wiring;
    return true;
}

/**
 * Reads "<uart>=<PC port>" (--uart-serial) into *wiring, at real speed;
 * false when it is not that.
 */
bool parseWiring(char *text, SerialWiring *wiring) {
    // "<something>=<something>"
    char *equal = strchr(text, '=');
    bool hasParts = equal != nullptr && equal != text && equal[1] != 0;
    if (!hasParts) {
        return false;
    }

    // a UART number before the '='
    char *end = nullptr;
    long uart = strtol(text, &end, 10);
    bool validUart = end == equal && uart >= 0 && uart < twin::MAX_UARTS;
    if (!validUart) {
        return false;
    }

    // the port after it, at real speed
    *wiring = SerialWiring{ (int)uart, equal + 1, true };
    return true;
}

/**
 * Reads "<width>x<height>" (--screen-size, as 800x480) into *width and
 * *height; false when it is not that.
 */
bool parseSize(const char *text, int *width, int *height) {
    // a number, an 'x', a number, nothing after
    char *end = nullptr;
    long wide = strtol(text, &end, 10);
    if (end == text || *end != 'x') {
        return false;
    }

    const char *second = end + 1;
    long high = strtol(second, &end, 10);
    bool valid = end != second && *end == 0 && wide > 0 && high > 0 && wide <= 0xffff && high <= 0xffff;
    if (!valid) {
        return false;
    }

    *width = (int)wide;
    *height = (int)high;
    return true;
}

/**
 * Reads the options that follow "qjsx agent" into *options (missing ones keep
 * their default). Prints the usage and returns false on a bad option.
 */
bool parseOptions(int argc, char **argv, Options *options) {
    // each option takes the next word as its value; an unknown option or a
    // missing value is a usage error
    for (int i = 2; i < argc; i++) {
        bool hasValue = i + 1 < argc;
        bool project = strcmp(argv[i], "-p") == 0 || strcmp(argv[i], "--project") == 0;
        if (strcmp(argv[i], "--host") == 0 && hasValue) {
            options->host = argv[++i];
        } else if (strcmp(argv[i], "--port") == 0 && hasValue) {
            options->port = atoi(argv[++i]);
            options->portGiven = true;
        } else if (strcmp(argv[i], "--storage") == 0 && hasValue) {
            options->storage = argv[++i];
            options->storageGiven = true;
        } else if (strcmp(argv[i], "--token") == 0 && hasValue) {
            options->token = argv[++i];
        } else if (strcmp(argv[i], "--board") == 0 && hasValue) {
            options->board = argv[++i];
        } else if (project && hasValue) {
            options->project = argv[++i];
            options->projectGiven = true;
        } else if (strcmp(argv[i], "--ui-port") == 0 && hasValue) {
            options->uiPort = atoi(argv[++i]);
            options->uiPortGiven = true;
        } else if (strcmp(argv[i], "--usb-port") == 0 && hasValue) {
            options->usbPort = atoi(argv[++i]);
            options->usbPortGiven = true;
        } else if (strcmp(argv[i], "--uart-port") == 0 && hasValue) {
            options->uartPort = atoi(argv[++i]);
            options->uartPortGiven = true;
        } else if (strcmp(argv[i], "--ui-dir") == 0 && hasValue) {
            options->uiDir = argv[++i];
        } else if (strcmp(argv[i], "--screen") == 0 && hasValue) {
            options->screen = argv[++i];
        } else if (strcmp(argv[i], "--screen-size") == 0 && hasValue) {
            if (!parseSize(argv[++i], &options->screenWidth, &options->screenHeight)) {
                fprintf(stderr, "qjsx agent: --screen-size %s: expected <width>x<height>, as 800x480\n", argv[i]);
                return false;
            }
        } else if (strcmp(argv[i], "--touch") == 0 && hasValue) {
            options->touch = argv[++i];
        } else if (strcmp(argv[i], "--max-message") == 0 && hasValue) {
            options->maxMessage = atoi(argv[++i]);
            if (options->maxMessage < agent::MIN_MAX_MESSAGE) {
                fprintf(stderr, "qjsx agent: --max-message %s: expected %d bytes or more\n", argv[i], agent::MIN_MAX_MESSAGE);
                return false;
            }
        } else if (strcmp(argv[i], "--uart-serial") == 0 && hasValue) {
            SerialWiring wiring;
            bool valid = parseWiring(argv[++i], &wiring) && addWiring(options->wirings, &options->wiringCount, wiring);
            if (!valid) {
                fprintf(stderr, "qjsx agent: --uart-serial %s: expected <uart>=<PC port>, as 1=COM5\n", argv[i]);
                return false;
            }
        } else {
            fputs(USAGE, stderr);
            return false;
        }
    }

    return true;
}

/**
 * "<folder>/<name>", owned by the caller.
 */
char *joinPath(const char *folder, const char *name) {
    size_t size = strlen(folder) + 1 + strlen(name) + 1;
    char *path = (char *)memory::allocate(size);
    snprintf(path, size, "%s/%s", folder, name);
    return path;
}

/**
 * The integer property 'name' of 'object' into *out, when it is one from 1
 * to 65535 (a port); false (after printing why) when it is something else.
 * A missing property leaves *out alone.
 */
bool readPort(JSContext *ctx, JSValueConst object, const char *name, const char *file, int *out) {
    JSValue value = JS_GetPropertyStr(ctx, object, name);
    bool missing = JS_IsUndefined(value);
    int32_t port = 0;
    bool isInteger = JS_IsNumber(value) && JS_ToInt32(ctx, &port, value) == 0;
    bool valid = isInteger && port >= 1 && port <= 65535;
    JS_FreeValue(ctx, value);
    // missing: left alone; else a port
    if (missing) {
        return true;
    }

    if (!valid) {
        fprintf(stderr, "qjsx agent: %s: \"twin.ports.%s\" must be a port (1 to 65535)\n", file, name);
        return false;
    }

    *out = port;
    return true;
}

/**
 * Reads "twin.uarts" of qjsx.json ({ "1": "COM5", "2": { "port": "COM6",
 * "realSpeed": false } }) into twin->wirings. False after printing why.
 */
bool readWirings(JSContext *ctx, JSValueConst uarts, const char *file, ProjectTwin *twin) {
    // each property: a UART number, then a port or { port, realSpeed }
    JSPropertyEnum *properties = nullptr;
    uint32_t count = 0;
    int listed = JS_GetOwnPropertyNames(ctx, &properties, &count, uarts, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY);
    if (listed != 0) {
        return false;
    }

    bool ok = true;

    for (uint32_t i = 0; ok && i < count; i++) {
        // the UART
        const char *key = JS_AtomToCString(ctx, properties[i].atom);
        char *end = nullptr;
        long uart = -1;
        if (key != nullptr) {
            uart = strtol(key, &end, 10);
        }

        bool isNumber = key != nullptr && end != key && *end == 0;
        bool validUart = isNumber && uart >= 0 && uart < twin::MAX_UARTS;

        // its port, and the speed
        JSValue value = JS_GetProperty(ctx, uarts, properties[i].atom);
        JSValue portValue = JS_UNDEFINED;
        JSValue speedValue = JS_UNDEFINED;
        if (JS_IsObject(value)) {
            portValue = JS_GetPropertyStr(ctx, value, "port");
            speedValue = JS_GetPropertyStr(ctx, value, "realSpeed");
        } else {
            portValue = JS_DupValue(ctx, value);
        }

        const char *port = nullptr;
        if (JS_IsString(portValue)) {
            port = JS_ToCString(ctx, portValue);
        }

        bool validPort = port != nullptr && port[0] != 0;
        bool validSpeed = JS_IsUndefined(speedValue) || JS_IsBool(speedValue);

        // all valid: kept (the port copied)
        ok = validUart && validPort && validSpeed;
        if (ok) {
            bool realSpeed = JS_IsUndefined(speedValue) || JS_ToBool(ctx, speedValue) == 1;
            SerialWiring wiring = { (int)uart, memory::copyText(port, strlen(port)), realSpeed };
            ok = addWiring(twin->wirings, &twin->wiringCount, wiring);
        }

        if (!ok) {
            fprintf(stderr, "qjsx agent: %s: \"twin.uarts.%s\" must be a PC port (\"COM5\") or { \"port\", \"realSpeed\" }\n",
                    file, key != nullptr ? key : "?");
        }

        // the values of this property freed
        JS_FreeCString(ctx, port);
        JS_FreeValue(ctx, speedValue);
        JS_FreeValue(ctx, portValue);
        JS_FreeValue(ctx, value);
        JS_FreeCString(ctx, key);
    }

    JS_FreePropertyEnum(ctx, properties, count);
    return ok;
}

/**
 * Reads the "twin" section of the qjsx.json of 'folder' into *twin
 * (twin->found false when the file or the section is missing). False after
 * printing why when the file cannot be parsed or the section is wrong; the
 * parts are checked by the twin's runtime (host/twin/js/parts.js).
 */
bool readProjectTwin(const char *folder, ProjectTwin *twin) {
    *twin = ProjectTwin{};

    // the file, if any
    char *file = joinPath(folder, PROJECT_FILE);
    size_t size = 0;
    uint8_t *text = files::readAll(file, &size);
    if (text == nullptr) {
        memory::release(file);
        return true;
    }

    // parse it with a short-lived context
    JSRuntime *runtime = JS_NewRuntime();
    JSContext *ctx = JS_NewContext(runtime);
    JSValue settings = JS_ParseJSON(ctx, (const char *)text, size, file);
    memory::release(text);
    JSValue section = JS_UNDEFINED;
    bool ok = JS_IsObject(settings);
    if (ok) {
        section = JS_GetPropertyStr(ctx, settings, "twin");
    }

    if (!ok) {
        fprintf(stderr, "qjsx agent: %s is not a JSON object\n", file);
    }

    // the section: "board" required, "ports" optional
    if (ok && !JS_IsUndefined(section)) {
        JSValue board = JS_GetPropertyStr(ctx, section, "board");
        const char *name = nullptr;
        if (JS_IsString(board)) {
            name = JS_ToCString(ctx, board);
        }

        ok = name != nullptr && name[0] != 0;
        if (!ok) {
            fprintf(stderr, "qjsx agent: %s: \"twin.board\" (the board of the twin) is required\n", file);
        } else {
            twin->found = true;
            twin->board = memory::copyText(name, strlen(name));
        }

        JS_FreeCString(ctx, name);
        JS_FreeValue(ctx, board);

        // the ports, each one optional
        JSValue ports = JS_GetPropertyStr(ctx, section, "ports");
        if (ok && JS_IsObject(ports)) {
            ok = readPort(ctx, ports, "agent", file, &twin->agentPort) && readPort(ctx, ports, "ui", file, &twin->uiPort) &&
                 readPort(ctx, ports, "usb", file, &twin->usbPort) && readPort(ctx, ports, "uart", file, &twin->uartPort);
        }

        JS_FreeValue(ctx, ports);

        // the UARTs wired to PC serial ports
        JSValue uarts = JS_GetPropertyStr(ctx, section, "uarts");
        if (ok && JS_IsObject(uarts)) {
            ok = readWirings(ctx, uarts, file, twin);
        } else if (ok && !JS_IsUndefined(uarts)) {
            fprintf(stderr, "qjsx agent: %s: \"twin.uarts\" must be an object ({ \"1\": \"COM5\" })\n", file);
            ok = false;
        }

        JS_FreeValue(ctx, uarts);

        // the seed of reproducible random numbers: an integer >= 0 (JSON
        // numbers are exact up to 2^53)
        JSValue seed = JS_GetPropertyStr(ctx, section, "randomSeed");
        if (ok && !JS_IsUndefined(seed)) {
            double number = 0;
            bool isNumber = JS_IsNumber(seed) && JS_ToFloat64(ctx, &number, seed) == 0;
            bool inRange = isNumber && number >= 0 && number <= 9007199254740991.0;
            // (the cast to uint64_t only once the number is known in range)
            bool valid = inRange && number == (double)(uint64_t)number;
            if (valid) {
                twin->seeded = true;
                twin->randomSeed = (uint64_t)number;
            } else {
                fprintf(stderr, "qjsx agent: %s: \"twin.randomSeed\" must be an integer >= 0\n", file);
                ok = false;
            }
        }

        JS_FreeValue(ctx, seed);
    }

    // the short-lived context freed
    JS_FreeValue(ctx, section);
    JS_FreeValue(ctx, settings);
    JS_FreeContext(ctx);
    JS_FreeRuntime(runtime);
    memory::release(file);
    return ok;
}

/**
 * Makes the agent the twin of its project, when there is one (see the top
 * of the file):
 * 1. the project: -p, else the current folder (its qjsx.json is optional
 *    then, and --board alone means no project);
 * 2. its "twin" section: the board (unless --board), the ports not given on
 *    the command line, the storage in the project when -p;
 * 3. the folder kept for the twin's runtime (the parts).
 * False after printing why.
 */
bool applyProject(Options *options) {
    // a project only with -p, or without --board
    if (!options->projectGiven && options->board != nullptr) {
        return true;
    }

    // its "twin" section
    const char *folder = options->projectGiven ? options->project : ".";
    ProjectTwin twin;
    if (!readProjectTwin(folder, &twin)) {
        return false;
    }

    // no twin section: a plain agent, unless -p asked for a twin
    if (!twin.found) {
        if (options->projectGiven) {
            fprintf(stderr, "qjsx agent: %s/%s has no \"twin\" section\n", folder, PROJECT_FILE);
            return false;
        }

        return true;
    }

    // the board: a name, or a description file of the project
    size_t length = strlen(twin.board);
    bool isFile = length > 5 && strcmp(twin.board + length - 5, ".json") == 0;
    bool isRelativeFile = isFile && !files::isAbsolute(twin.board);
    if (options->board == nullptr) {
        options->board = twin.board;
        if (isRelativeFile) {
            options->board = joinPath(folder, twin.board);
        }
    }

    // the ports the command line did not give
    if (!options->portGiven && twin.agentPort != 0) {
        options->port = twin.agentPort;
    }

    if (!options->uiPortGiven && twin.uiPort != 0) {
        options->uiPort = twin.uiPort;
    }

    if (!options->usbPortGiven && twin.usbPort != 0) {
        options->usbPort = twin.usbPort;
    }

    if (!options->uartPortGiven && twin.uartPort != 0) {
        options->uartPort = twin.uartPort;
    }

    // the wired UARTs the command line did not wire
    for (int i = 0; i < twin.wiringCount; i++) {
        bool given = false;

        for (int j = 0; j < options->wiringCount; j++) {
            given = given || options->wirings[j].uart == twin.wirings[i].uart;
        }

        if (!given) {
            addWiring(options->wirings, &options->wiringCount, twin.wirings[i]);
        }
    }

    // reproducible random numbers: every run of the program draws the same
    // sequence (crypto, Math.random); without a seed, true random numbers
    if (twin.seeded) {
        rt::setRandomSeed(twin.randomSeed);
    }

    // the storage in the project when it is elsewhere
    if (options->projectGiven && !options->storageGiven) {
        options->storage = joinPath(folder, "build/agent");
    }

    // the folder of the parts, for the twin's runtime
    options->project = folder;
    return true;
}

/**
 * The description file of a board: 'board' itself if it ends with ".json",
 * else "<folder of the executable>/boards/<board>.json" (premake5.lua copies
 * boards/ there). The result is owned by the caller.
 */
char *boardPath(const char *executable, const char *board) {
    // a file given as is
    size_t length = strlen(board);
    bool isFile = length > 5 && strcmp(board + length - 5, ".json") == 0;
    if (isFile) {
        return memory::copyText(board, length);
    }

    // the folder of the executable ('/' separators: main.cpp made them so)
    const char *slash = strrchr(executable, '/');
    const char *folder = slash != nullptr ? executable : ".";
    size_t folderLength = slash != nullptr ? (size_t)(slash - executable) : 1;

    // <folder>/boards/<board>.json
    size_t size = folderLength + strlen("/boards/") + length + strlen(".json") + 1;
    char *path = (char *)memory::allocate(size);
    snprintf(path, size, "%.*s/boards/%s.json", (int)folderLength, folder, board);
    return path;
}

/**
 * Body of the twin's page thread: the tool's JS command "twin-ui" in a
 * runtime of its own, until the process ends.
 */
void runTwinUi(void *argument) {
    // the command, until it ends
    UiArguments *arguments = (UiArguments *)argument;
    host::runCommand(arguments->count, arguments->words);

    // stopped before saying whether the parts are built: the agent stops too
    twin::readyReport("the twin's runtime stopped");
    fprintf(stderr, "qjsx agent: the page of the twin stopped\n");
}

/**
 * The UARTs wired to PC serial ports from the start, checked (a UART of the
 * board, not the agent's link) and given to the twin. False after printing
 * why.
 */
bool fixWirings(const Options *options) {
    for (int i = 0; i < options->wiringCount; i++) {
        // a UART of the board
        const SerialWiring *wiring = &options->wirings[i];
        if (wiring->uart >= twin::uartCount()) {
            fprintf(stderr, "qjsx agent: the board has no UART %d to wire to %s\n", wiring->uart, wiring->port);
            return false;
        }

        // not the agent's link
        if (wiring->uart == twin::linkUartNumber()) {
            fprintf(stderr, "qjsx agent: UART %d is the agent's link of the board: it cannot be wired to %s\n",
                    wiring->uart, wiring->port);
            return false;
        }

        // wired from the start, not saved
        twin::serialFix(wiring->uart, wiring->port, wiring->realSpeed);
    }

    return true;
}

/**
 * Whether the board of the twin lists the native module 'name' in its
 * "natives" (what its real firmware registers).
 */
bool boardListsNative(const char *name) {
    const char *const *natives = twin::natives();

    for (int i = 0; i < twin::nativeCount(); i++) {
        if (strcmp(natives[i], name) == 0) {
            return true;
        }
    }

    return false;
}

/**
 * Makes this agent the twin of options->board:
 * 1. loads the board;
 * 2. registers its simulated modules (device/dac only when the board has a
 *    DAC, sys/draw only when the board lists it: a firmware built with a
 *    display) and the page's module, keeps only the board's native modules for
 *    the program (before any JS runtime exists: the registry is not
 *    thread-safe);
 * 3. gives device/serial the board's UARTs; reads the choices kept in the
 *    storage folder; sets up the TCP links of the UARTs and of the USB
 *    functions, and the wiring of the UARTs to PC serial ports;
 * 4. starts the page on a thread of its own.
 * False after printing why.
 */
bool startTwin(const char *executable, const Options *options) {
    // the board
    char *path = boardPath(executable, options->board);
    bool loaded = twin::load(path);
    memory::release(path);
    if (!loaded) {
        return false;
    }

    // its modules
    rt::registerNativeModule("device/gpio", &jsNewModule_gpio);
    rt::registerNativeModule("device/rmt", &jsNewModule_rmt);
    rt::registerNativeModule("device/usb", &jsNewModule_usb);
    rt::registerNativeModule("device/i2c", &jsNewModule_i2c);
    rt::registerNativeModule("device/spi", &jsNewModule_spi);
    rt::registerNativeModule("device/adc", &jsNewModule_adc);
    rt::registerNativeModule("device/pwm", &jsNewModule_pwm);
    rt::registerNativeModule("qjsx:twinboard", &jsNewModule_twinboard);

    // device/dac only on a board with a DAC
    if (twin::dacPresent()) {
        rt::registerNativeModule("device/dac", &jsNewModule_dac);
    }

    // sys/draw (displays on SPI) only on a board whose firmware has it
    if (boardListsNative("sys/draw")) {
        rt::registerNativeModule("sys/draw", &jsNewModule_draw);
    }

    // the program gets the board's native modules only
    rt::setDeviceNativeModules(twin::natives(), twin::nativeCount());

    // device/serial: the board's UARTs instead of the PC's ports (main.cpp
    // set those)
    setSerialDriver(twin::serialDriver());

    // the choices kept in the storage folder, then the TCP links of the
    // UARTs and of the USB functions, and the wiring of the UARTs
    twin::choicesLoad(options->storage);
    twin::setupUarts(options->host, options->uartPort);
    twin::setupUsb(options->host, options->usbPort);
    bool linksStarted = twin::startTcp(options->host) && fixWirings(options) && twin::setupSerial();
    if (!linksStarted) {
        return false;
    }

    // the page's command line, which lives as long as the process: the
    // fixed words, then the project and the folder of the page if any
    UiArguments *arguments = (UiArguments *)memory::allocate(sizeof(UiArguments));
    snprintf(arguments->port, sizeof(arguments->port), "%d", options->uiPort);
    const char *fixed[] = { executable, "twin-ui", "--host", options->host, "--port", arguments->port };
    int count = 0;

    for (const char *word : fixed) {
        arguments->words[count++] = (char *)word;
    }

    if (options->project != nullptr) {
        arguments->words[count++] = (char *)"--project";
        arguments->words[count++] = (char *)options->project;
    }

    if (options->uiDir != nullptr) {
        arguments->words[count++] = (char *)"--ui-dir";
        arguments->words[count++] = (char *)options->uiDir;
    }

    // the words used
    arguments->count = count;

    // the page's thread
    platform::ThreadOptions threadOptions = platform::defaultThreadOptions("twin page");
    threadOptions.stackSize = UI_STACK;
    if (!platform::startThread(&runTwinUi, arguments, threadOptions)) {
        fprintf(stderr, "qjsx agent: cannot start the page of the twin\n");
        return false;
    }

    // the parts built before the program runs
    char *error = nullptr;
    if (!twin::readyWait(READY_TIMEOUT_MS, &error)) {
        fprintf(stderr, "qjsx agent: the twin's runtime did not start\n");
        return false;
    }

    if (error != nullptr) {
        fprintf(stderr, "qjsx agent: %s\n", error);
        memory::release(error);
        return false;
    }

    // ready: where the page is
    printf("qjsx agent: twin of %s, page on http://%s:%d/\n", twin::name(), options->host, options->uiPort);
    return true;
}

/**
 * Takes the display and the touch panel of a Linux board (--screen,
 * --touch), then gives the program sys/draw and the modules stdlib/display
 * and stdlib/touch import. Nothing without these options. False after
 * printing why.
 */
bool startLinuxBoard(const Options *options) {
    // a size for the display, only with one
    bool sizeGiven = options->screenWidth > 0;
    if (sizeGiven && options->screen == nullptr) {
        fprintf(stderr, "qjsx agent: --screen-size needs --screen\n");
        return false;
    }

    // nothing asked
    if (options->screen == nullptr && options->touch == nullptr) {
        return true;
    }

    // the display, the touch panel
    if (options->screen != nullptr && !hostscreen::openDrm(options->screen, options->screenWidth, options->screenHeight)) {
        return false;
    }

    if (options->touch != nullptr && !hostscreen::openTouch(options->touch)) {
        return false;
    }

    // the renderer, and what the standard library's modules import
    rt::registerNativeModule("sys/draw", &jsNewModule_draw);
    rt::registerNativeModule("device/gpio", &jsNewModule_gpio);
    rt::registerNativeModule("device/pwm", &jsNewModule_pwm);
    rt::registerNativeModule("device/spi", &jsNewModule_spi);
    rt::registerNativeModule("device/i2c", &jsNewModule_i2c);
    return true;
}

} // namespace

/**
 * "qjsx agent [options]": runs the desktop agent. Returns the exit code (2 on
 * a usage error, 1 if it could not start); never returns otherwise.
 */
int runAgentCommand(int argc, char **argv) {
    // parse the options
    Options options;
    if (!parseOptions(argc, argv, &options)) {
        return 2;
    }

    // the twin of the project, if there is one
    if (!applyProject(&options)) {
        return 1;
    }

    // the board the program runs on: its id, its MAC addresses, its restart
    // (the desktop agent and the twin are devices too)
    rt::registerNativeModule("device/board", &jsNewModule_board);

    // the twin of a board, if asked
    bool wantsTwin = options.board != nullptr;
    if (wantsTwin && !startTwin(argv[0], &options)) {
        return 1;
    }

    // the display and the touch panel of a Linux board, if asked (not with a
    // twin: it has its own)
    bool wantsLinuxBoard = options.screen != nullptr || options.touch != nullptr;
    if (wantsTwin && wantsLinuxBoard) {
        fprintf(stderr, "qjsx agent: --screen and --touch are for a Linux board, not with --board\n");
        return 2;
    }

    if (!startLinuxBoard(&options)) {
        return 1;
    }

    // configure the desktop board: listen address, storage directory (created
    // here), and the identity of the board of a twin
    bool isTwin = twin::active();
    board::HostOptions boardOptions = { options.host,
                                        options.port,
                                        options.storage,
                                        isTwin ? twin::chip() : nullptr,
                                        isTwin ? twin::name() : nullptr,
                                        isTwin ? twin::platform() : nullptr,
                                        isTwin ? twin::boardJson() : nullptr,
                                        (size_t)options.maxMessage };
    if (!board::configureHost(boardOptions)) {
        return 1;
    }

    // run the device: the calling thread becomes the JS thread
    const char *agentName = isTwin ? "qjsx twin" : "qjsx desktop agent";
    agent::Identity identity = { agentName, CONFIG_VERSION, options.token, JS_GetBytecodeVersion(), QJSX_VERSION };
    agent::runDevice(identity);
    return 1;   // runDevice returns only when the links could not start
}
