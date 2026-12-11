/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Command line of qjsx (the commands not handled in C++: everything except
// 'run', 'agent' and '--version').
//
// Status messages go to stderr; stdout only carries the program output
// (monitor), so that it can be redirected or compared.
import * as fs from "sys/fs";
import { join, basename } from "stdlib/path";
import { list as listSerialPorts } from "device/serial";
import { build } from "qjsx:build";
import { warningText } from "qjsx:compile";
import { qjsxVersion } from "sys/compiler";
import { makeLibrary } from "qjsx:library";
import { writeTypings } from "qjsx:typings";
import { loadProject, PROJECT_FILE } from "qjsx:project";
import { Device } from "qjsx:device";
import { listFiles, readFile, writeFile, removeFile, makeDirectory, renameFile, sendFolder } from "qjsx:devicefiles";
import { upload, reducePackage } from "qjsx:deploy";
import { latestPackage, shortBuildId } from "qjsx:packages";
import { KIND, KEY, STREAM } from "qjsx:protocol";
import { PackageIndex } from "qjsx:debuginfo";
import { readReport, profileText } from "qjsx:profile";
import { CdpServer } from "qjsx:cdp";
import { flashFirmware, firmwareFolderOf, readChip } from "qjsx:flash";

// ### Constants ###############################################################

// The text of 'qjsx help'.
const HELP = `usage: qjsx <command> [arguments]

commands:
  run [options] <file.js | package.qjspkg> [arguments]
                                               run a script, or a package like the ESP does;
                                               it reaches nothing but what is granted (Deno-like):
      -A, --allow-all                     everything
      -R, --allow-read[=folder,...]       read files (everywhere without a list)
      -W, --allow-write[=folder,...]      write files
      -N, --allow-net[=host[:port],...]   network
      -E, --allow-env[=NAME,...]          environment variables
      --allow-serial[=port,...]           serial ports
      --qjsx-root-folder=<folder>         its process.cwd() (also QJSX_ROOT_FOLDER);
                                          a package adds the "desktop" section of qjsx.json
  build [directory]                            compile the project (qjsx.json) into a .qjspkg;
                                               also writes the typings of qjsx for VS Code
                                               (.qjsx/types, jsconfig.json when the
                                               project has none)
  mklib [directory] [--output <file>]          compile a library project into a .qjslib
  deploy [package] [options]                   send a package to a device and start it
      --target <target>   device (default: "target" of qjsx.json)
      --token <token>     token of a network agent
      --no-run            install without starting
      --ram               load it in the RAM of the device (nothing written to
                          the flash; lost at the next restart of the device)
      --reset             restart the device after installing (the program starts
                          at boot, like after a power on)
      --monitor           then show the program output (--until-exit: stop when it ends)
      --data              also write the files of the project's "data" folder (qjsx.json)
                          to the data folder of the device (others there are kept)
  monitor [options]                            show the output of the program on a device
      --target, --token, --until-exit
  device <info | run | stop | reset> [--target <target>] [--token <token>]
  device ls [folder] | read <file> [local] | write <local> [file] | rm <path> | mkdir <folder> | mv <from> <to>
                                               the files of the data folder of the device
  debug [options]                              debugger server for VS Code (CDP, "node" attach)
      --target, --token
      --port <port>       default: "debugPort" of qjsx.json (9339)
      --host <address>    default: 127.0.0.1
      --restart           start the program again when VS Code attaches (debug its startup)
      --no-upload         debug what the device runs (default: load the latest
                          package of the project in RAM first)
  profile [options]                            sample the JS thread of the device for a while, then
                                               print the functions that take its time (a firmware
                                               needs QJSX_PROFILER; the desktop agent and the twin
                                               have it)
      --target, --token
      --duration <s>      default 5
      --interval <ms>     between two samples, default 1
      --top <n>           functions shown, default 20
  targets                                      list the serial ports
  flash --port <port> (--board <name> | --firmware <folder>) [--baud <rate>]
                                               write the firmware of a board through a serial
                                               port of the PC (ESP32: the loader of its ROM)
      --port <port>       the serial port of the board (COM32, /dev/ttyUSB0)
      --board <name>      the firmware delivered with qjsx (firmware/<name>/)
      --firmware <folder> another firmware: a folder with its firmware.json, or a
                          build folder of ESP-IDF (ports/esp32/build-<board>)
      --baud <rate>       speed of the transfer (default 921600)
  chip --port <port>                           which chip a board has and its MAC address, read
                                               through the loader of its ROM (any firmware, or
                                               none); the board restarts after
  agent [--host h] [--port p] [--storage dir] [--token t]
                                               desktop device agent (stand-in for an ESP)
      --board <name | file.json>  digital twin of a board (boards/<name>.json):
                          its native modules, its platform, its pins and parts
                          simulated
      -p, --project <dir> the twin of that project (the "twin" section of its
                          qjsx.json: board, parts, ports); without --board, the
                          project of the current folder, if it has one
      --ui-port <port>    page of the twin on http://127.0.0.1:<port> (default 8090)
      --screen <device>   on a Linux board, its display through DRM (/dev/dri/card0):
                          stdlib/display type "builtin"; stop the desktop (Weston) first
      --screen-size <w>x<h>  the size the program sees (800x480): that mode of the
                          display, else centered in the smallest mode holding it
      --touch <device>    on a Linux board, its touch panel as the kernel reads it
                          (/dev/input/eventN): stdlib/touch type "builtin"; a mouse
                          is one finger (left button held), with a cursor
  help                                        this help
  --version                                    versions of qjsx and QuickJS

targets: tcp:<host>:<port>   serial:<port>[@<baud rate>]   e.g. serial:COM3, tcp:esp.local:5555
         twin: the twin of the project on this PC (port "twin.ports.agent", 5555)`;

// The usage of 'qjsx device', given when its arguments are wrong.
const DEVICE_USAGE = `usage: qjsx device <info | run | stop | reset> [--target <target>]
       qjsx device ls [folder]          the files of the data folder of the device
       qjsx device read <file> [local]  copies a file of the device to the PC (no local: shown)
       qjsx device write <local> [file] copies a file of the PC to the device
       qjsx device rm <file | empty folder>
       qjsx device mkdir <folder>
       qjsx device mv <from> <to>       a file replaces a file; folders never replace`;

// The number of positional arguments each action takes: [least, most].
const DEVICE_ARGUMENTS = {
    info: [0, 0], run: [0, 0], stop: [0, 0], reset: [0, 0],
    ls: [0, 1], read: [1, 2], write: [1, 2], rm: [1, 1], mkdir: [1, 1], mv: [2, 2],
};

const TWIN_AGENT_PORT = 5555;   // the port of the agent of a twin when its project does not give one
const FRAME_WIDTH = 74;         // width of the frame of visibleWarning(), in characters

// The commands written in JS, by name (functions declared further down).
const COMMANDS = {
    "twin-ui": twinUiCommand,
    debug: debugCommand,
    profile: profileCommand,
    build: buildCommand,
    mklib: mklibCommand,
    deploy: deployCommand,
    monitor: monitorCommand,
    device: deviceCommand,
    targets: targetsCommand,
    flash: flashCommand,
    chip: chipCommand,
};

// #############################################################################

/**
 * '--name value' options and '--flag' flags; everything else is positional.
 */
function parseArguments(args, { values = [], flags = [] }) {
    const options = {};
    const positional = [];

    for (let i = 0; i < args.length; i++) {
        // not an option: positional
        const arg = args[i];
        if (!arg.startsWith("--")) {
            positional.push(arg);
            continue;
        }

        // an option with a value (the next argument, skipped), or a flag
        const name = arg.slice(2);
        if (values.includes(name)) {
            if (i + 1 >= args.length) {
                throw new Error(`${arg} needs a value`);
            }

            options[name] = args[++i];
        } else if (flags.includes(name)) {
            options[name] = true;
        } else {
            throw new Error(`unknown option ${arg}`);
        }
    }

    return { options, positional };
}

/**
 * The project of the current folder, or undefined when it has no qjsx.json.
 */
function currentProject() {
    return fs.existsSync(PROJECT_FILE) ? loadProject(".") : undefined;
}

/**
 * The target of a command: --target, else "target" of qjsx.json. "twin" is
 * the twin of the project on this PC ("qjsx agent" in its folder), on the
 * port "twin.ports.agent" of qjsx.json, 5555 by default.
 */
function targetOf(options, project) {
    const target = options.target ?? project?.target;
    if (target === undefined) {
        throw new Error(`no target: use --target or set "target" in ${PROJECT_FILE}`);
    }

    // "twin": the agent of the twin on this PC
    if (target === "twin") {
        return `tcp:127.0.0.1:${project?.twin?.ports?.agent ?? TWIN_AGENT_PORT}`;
    }

    // any other: as it is written
    return target;
}

/**
 * A status message of the tool, on stderr.
 */
function status(text) {
    console.error(`qjsx: ${text}`);
}

/**
 * A warning that must not be missed, framed with '*' (ASCII: readable in any
 * console and log), its text cut into lines of 70 characters at most; 'fix'
 * (optional) is a text to copy, on its own line, never cut.
 */
function visibleWarning(text, fix) {
    // the words of the text, gathered into lines
    const lines = [];
    let line = "WARNING:";

    for (const word of text.split(/\s+/)) {
        // "* " before and room at the end: 4 characters of the frame
        const isLineFull = line.length + 1 + word.length > FRAME_WIDTH - 4;
        if (isLineFull) {
            lines.push(line);
            line = word;
        } else {
            line += ` ${word}`;
        }
    }

    // the last line
    lines.push(line);

    // the fix on its own line, between blank lines
    const hasFix = fix !== undefined && fix !== null;
    if (hasFix) {
        lines.push("");
        lines.push(`    ${fix}`);
        lines.push("");
    }

    // the frame, between blank lines
    const border = "*".repeat(FRAME_WIDTH);
    console.error("");
    status(border);

    for (const content of lines) {
        status(`* ${content}`.trimEnd());
    }

    status(border);
    console.error("");
}

/**
 * Opens the device and the session. 'monitor' gets the program output.
 */
async function openDevice(target, token, monitor) {
    // open the link, then the session
    const device = await Device.open(target, monitor);
    const info = await device.hello(token);

    // say what answered
    const firmware = device.version === undefined ? "" : `qjsx ${device.version}, `;
    status(`connected to ${info.get(KEY.AGENT)} (${firmware}QuickJS ${info.get(KEY.ENGINE)}) on ${target}`);
    return device;
}

/**
 * Program output to stdout / stderr, and the end of the program. With
 * 'afterStart', only an end that follows a start counts: a deployment first
 * stops the program already running, whose end must not end the wait.
 */
function monitorHandlers(afterStart = false) {
    // the end of the program settles 'exited'
    let started = !afterStart;
    let onExit = () => {};

    // a promise that onExit() settles
    const exited = new Promise(resolve => {
        onExit = resolve;
    });

    // the text of the console of a serial link
    const decoder = new TextDecoder();

    // the handlers of the device
    const handlers = {
        /**
         * Output of the program, to the same stream on the PC.
         */
        onLog(stream, text) {
            if (stream === STREAM.STDERR) {
                process.stderr.write(text);
            } else {
                process.stdout.write(text);
            }
        },
        /**
         * Text of the link outside the messages (a serial console): to stdout.
         */
        onText(bytes) {
            process.stdout.write(decoder.decode(bytes));
        },
        /**
         * The program started or ended.
         */
        onEvent(kind, payload) {
            if (kind === KIND.EXITED) {
                status(`program ended (code ${payload.get(KEY.CODE)})`);
                if (started) {
                    onExit(payload.get(KEY.CODE));
                }
            } else if (kind === KIND.STARTED) {
                started = true;
                status(`program started (build ${shortBuildId(String(payload.get(KEY.BUILD_ID)))})`);
            }
        },
        /**
         * The link closed: the wait ends with code 1.
         */
        onClose() {
            status("connection closed");
            onExit(1);
        },
    };

    return { handlers, exited };
}

/**
 * The latest package of the project, or the one given; throws without one.
 */
function packageToSend(positional, project) {
    // the one given
    if (positional[0] !== undefined) {
        return positional[0];
    }

    // else the latest of the project
    let packagePath;

    if (project !== undefined) {
        packagePath = latestPackage(join(project.directory, project.output), project.name);
    }

    if (packagePath === undefined) {
        throw new Error("no package: give its path or run 'qjsx build' first");
    }

    return packagePath;
}

/**
 * Sends a package to an open device, in flash or in RAM, and says so. A
 * firmware of another qjsx version may not run it as the tool expects: said,
 * not refused (the bytecode number is what must match).
 */
async function sendPackage(device, packagePath, ram) {
    // another version of qjsx on the device: said, not refused
    const isOtherVersion = device.version !== undefined && device.version !== qjsxVersion;
    if (isOtherVersion) {
        status(`warning: the device runs qjsx ${device.version}, this tool is qjsx ${qjsxVersion}`);
    }

    // send it, timed
    const bytes = fs.readFileSync(packagePath);
    const start = Date.now();
    const buildId = await upload(device, bytes, { ram });
    const seconds = ((Date.now() - start) / 1000).toFixed(1);

    // say where it went
    const sent = `${reducePackage(bytes).length} bytes sent in ${seconds} s, build ${shortBuildId(buildId)}`;
    if (ram) {
        status(`loaded ${packagePath} in RAM (${sent})`);
        status("warning: a package in RAM is lost at the next restart of the device; 'qjsx deploy' installs it in flash");
    } else {
        status(`installed ${packagePath} (${sent})`);
    }
}

/**
 * qjsx deploy: sends the package, then starts it (RUN), or restarts the
 * device, which starts it at boot (--reset), or nothing (--no-run).
 */
async function deployCommand(args) {
    const { options, positional } = parseArguments(args, {
        values: ["target", "token"],
        flags: ["no-run", "monitor", "until-exit", "ram", "reset", "data"],
    });

    // a package in RAM does not survive a restart
    if (options.ram && options.reset) {
        throw new Error("--ram and --reset do not go together: a restart loses the package loaded in RAM");
    }

    // what to send where (the data folder checked before anything is sent)
    const project = currentProject();
    const dataFolder = options.data ? projectDataFolder(project) : undefined;
    const target = targetOf(options, project);
    const packagePath = packageToSend(positional, project);

    // open the device, send the package
    let monitor = monitorHandlers(true);
    let device = await openDevice(target, options.token, monitor.handlers);
    await sendPackage(device, packagePath, options.ram === true);

    // the files of the project's data folder, before the program starts
    if (dataFolder !== undefined) {
        const count = await sendFolder(device, dataFolder, (path, size) => {
            status(`wrote ${path} (${formatSize(size)})`);
        });

        status(`${count} file(s) of ${dataFolder} written to the data folder of the device`);
    }

    // --no-run: done
    if (options["no-run"]) {
        device.close();
        return 0;
    }

    // start it: RUN, or a restart of the device (the installed package starts
    // at boot, before the tool opens the session again: no STARTED event
    // then, the end of the program is what counts)
    if (options.reset) {
        const restarted = await restartDevice(device, target, options.token, options.monitor);
        device = restarted.device;
        monitor = restarted.monitor ?? monitor;
    } else {
        await device.request(KIND.RUN);
    }

    // then show its output, or close
    if (!options.monitor) {
        device.close();
        return 0;
    }

    return waitForExit(device, monitor, options["until-exit"]);
}

/**
 * The folder of the project whose files "deploy --data" sends ("data" of
 * qjsx.json, from the project's folder); an error without one.
 */
function projectDataFolder(project) {
    if (project?.data === undefined) {
        throw new Error(`--data: no "data" folder in ${PROJECT_FILE} (e.g. "data": "data")`);
    }

    // it must be a folder
    const folder = join(project.directory, project.data);
    const isNotFolder = !fs.existsSync(folder) || !fs.statSync(folder).isDirectory();
    if (isNotFolder) {
        throw new Error(`--data: ${folder} is not a folder`);
    }

    return folder;
}

/**
 * Sends RESET to an open device, then waits for it to come back (its link may
 * go away meanwhile: native USB port) and opens the session again. Returns {
 * device, monitor }: the device opened again, and with 'monitored' the
 * monitor of its output (else undefined).
 */
async function restartDevice(device, target, token, monitored) {
    status("restarting the device");

    // the answer may be lost with the link: the device restarts anyway; this
    // connection ends here on purpose (its handlers are not told)
    await device.request(KIND.RESET, {}, { attempts: 1 }).catch(() => {});
    device.handlers = {};
    device.close();

    // wait for it, open the session again
    const monitor = monitored ? monitorHandlers(false) : undefined;
    const again = await Device.reopen(target, monitor?.handlers ?? {}, token);
    status(`device restarted, connected again on ${target}`);
    return { device: again, monitor };
}

/**
 * Shows the program output until Ctrl+C or the connection closes, or with
 * 'untilExit' until the program ends. Returns its exit code.
 */
async function waitForExit(device, monitor, untilExit) {
    // not until the end of the program: a promise never settled, until
    // Ctrl+C or the connection closes (which ends the tool)
    if (!untilExit) {
        await new Promise(() => {});
    }

    // the end of the program

    const code = await monitor.exited;
    device.close();
    return code;
}

/**
 * qjsx monitor: shows the output of the program on a device.
 */
async function monitorCommand(args) {
    const { options } = parseArguments(args, { values: ["target", "token"], flags: ["until-exit"] });

    // open the device with the handlers of its output, then wait
    const monitor = monitorHandlers();
    const device = await openDevice(targetOf(options, currentProject()), options.token, monitor.handlers);
    return waitForExit(device, monitor, options["until-exit"]);
}

/**
 * The size of 'bytes' in a short form: "512 B", "12.4 KB", "1.9 MB".
 */
function formatSize(bytes) {
    // under a KB: bytes
    if (bytes < 1024) {
        return `${bytes} B`;
    }

    // under a MB: KB
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }

    // else MB
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A share given in thousandths, as a percentage: 123 -> "12.3 %".
 */
function percentOf(thousandths) {
    return `${(thousandths / 10).toFixed(1)} %`;
}

/**
 * qjsx device info: the firmware, the program, the data folder, the memory.
 */
async function deviceInfo(device) {
    // the firmware, the program and its package
    const answer = await device.request(KIND.INFO);
    const where = answer.get(KEY.VOLATILE) === true ? ", in RAM: lost at the next restart" : "";
    const when = answer.get(KEY.RUNNING) === true ? "this run" : "last run";
    console.log(`firmware: qjsx ${device.version ?? "(unknown: older firmware)"}`);
    console.log(`running:  ${answer.get(KEY.RUNNING)}`);
    console.log(`package:  ${answer.get(KEY.BUILD_ID) ?? "(none)"} (${answer.get(KEY.PACKAGE_SIZE)} bytes${where})`);

    // the data folder: used, and the size of its partition when known
    const used = answer.get(KEY.DATA_USED);
    const total = answer.get(KEY.DATA_TOTAL);
    if (used === undefined) {
        console.log("data:     (no file system)");
    } else if (total === undefined) {
        console.log(`data:     ${formatSize(used)} used`);
    } else {
        console.log(`data:     ${formatSize(used)} used of ${formatSize(total)}`);
    }

    // the JS heap of the program (an older firmware does not say); on the
    // desktop agent and the twin it is the PC's, larger than on a device
    // (64-bit values and pointers)
    const heapUsed = answer.get(KEY.JS_HEAP_USED);
    const heapPeak = answer.get(KEY.JS_HEAP_PEAK);
    if (heapPeak !== undefined) {
        const heapSize = answer.get(KEY.JS_HEAP_SIZE);
        const ofRegion = heapSize === undefined ? "" : `, of ${formatSize(heapSize)}`;
        console.log(`JS heap:  ${formatSize(heapUsed)} used, ${formatSize(heapPeak)} at most (${when})${ofRegion}`);
    }

    // the load of the JS thread (an older firmware does not say): of the last
    // second, and the most over a full second
    const load = answer.get(KEY.JS_LOAD);
    if (load !== undefined) {
        console.log(`JS load:  ${percentOf(load)} (last second), ${percentOf(answer.get(KEY.JS_LOAD_PEAK))} at most (${when})`);
    }

    // the free memory of the board (not the desktop's)
    const ramFree = answer.get(KEY.RAM_FREE);
    if (ramFree !== undefined) {
        console.log(`RAM:      ${formatSize(ramFree)} free, largest block ${formatSize(answer.get(KEY.RAM_LARGEST))}, lowest ${formatSize(answer.get(KEY.RAM_LOWEST))} since the boot`);
    }

    // its PSRAM, when it has one
    const psramFree = answer.get(KEY.PSRAM_FREE);
    if (psramFree !== undefined) {
        console.log(`PSRAM:    ${formatSize(psramFree)} free, largest block ${formatSize(answer.get(KEY.PSRAM_LARGEST))}`);
    }

    // the largest message of the link
    console.log(`messages: ${formatSize(device.maxMessage)} at most`);
}

/**
 * qjsx device ls [folder]: one line per entry, folders with a '/'.
 */
async function deviceList(device, folder) {
    // one line each: the size of a file, nothing for a folder
    const entries = await listFiles(device, folder ?? "");

    for (const entry of entries) {
        const size = entry.isDirectory ? "" : formatSize(entry.size);
        const name = entry.isDirectory ? `${entry.name}/` : entry.name;
        console.log(`${size.padStart(10)}  ${name}`);
    }
}

/**
 * qjsx device read <file> [local]: to a file of the PC, or shown as text.
 */
async function deviceRead(device, file, local) {
    // the whole file
    const bytes = await readFile(device, file);

    // no local file: shown
    if (local === undefined) {
        process.stdout.write(new TextDecoder().decode(bytes));
        return;
    }

    // else written to the local file
    fs.writeFileSync(local, bytes);
    status(`read ${file} into ${local} (${formatSize(bytes.length)})`);
}

/**
 * qjsx device write <local> [file]: the file of the PC, under its own name
 * when no file is given.
 */
async function deviceWrite(device, local, file) {
    // the local file, under the name given or its own
    const bytes = fs.readFileSync(local);
    const target = file ?? basename(local);
    await writeFile(device, target, bytes);
    status(`wrote ${target} (${formatSize(bytes.length)})`);
}

/**
 * qjsx device <action>: the actions on a device and on its data folder.
 */
async function deviceCommand(args) {
    // a known action with the number of arguments it takes
    const { options, positional } = parseArguments(args, { values: ["target", "token"] });
    const action = positional[0];
    const operands = positional.slice(1);
    const counts = DEVICE_ARGUMENTS[action];
    const isBadUsage = counts === undefined || operands.length < counts[0] || operands.length > counts[1];
    if (isBadUsage) {
        throw new Error(DEVICE_USAGE);
    }

    // run it on the device, closed in any case
    const device = await openDevice(targetOf(options, currentProject()), options.token, {});
    try {
        switch (action) {
            case "info": {
                await deviceInfo(device);
                break;
            }
            case "ls": {
                await deviceList(device, operands[0]);
                break;
            }
            case "read": {
                await deviceRead(device, operands[0], operands[1]);
                break;
            }
            case "write": {
                await deviceWrite(device, operands[0], operands[1]);
                break;
            }
            case "rm": {
                await removeFile(device, operands[0]);
                status(`removed ${operands[0]}`);
                break;
            }
            case "mkdir": {
                await makeDirectory(device, operands[0]);
                status(`created ${operands[0]}/`);
                break;
            }
            case "mv": {
                await renameFile(device, operands[0], operands[1]);
                status(`renamed ${operands[0]} to ${operands[1]}`);
                break;
            }
            case "run": {
                await device.request(KIND.RUN);
                status("run done");
                break;
            }
            case "stop": {
                await device.request(KIND.STOP);
                status("stop done");
                break;
            }
            case "reset": {
                await device.request(KIND.RESET);
                status("reset done");
                break;
            }
        }
    } finally {
        device.close();
    }

    return 0;
}

/**
 * qjsx targets: lists the serial ports.
 */
function targetsCommand() {
    // each serial port of the PC, as a target
    const ports = listSerialPorts();
    if (ports.length === 0) {
        console.log("no serial port found");
    }

    for (const port of ports) {
        console.log(`serial:${port}`);
    }

    return 0;
}

/**
 * qjsx flash --port <port> (--board <name> | --firmware <folder>) [--baud
 * <rate>]: writes a firmware to a board (qjsx:flash).
 */
async function flashCommand(args) {
    // the port, and one firmware
    const { options, positional } = parseArguments(args, { values: ["port", "board", "firmware", "baud"] });
    if (positional.length > 0) {
        throw new Error(`flash: unexpected argument '${positional[0]}'`);
    }

    if (options.port === undefined) {
        throw new Error("flash: give the serial port of the board with --port (see 'qjsx targets')");
    }

    const hasBoard = options.board !== undefined;
    const hasFirmware = options.firmware !== undefined;
    const hasBoth = hasBoard && hasFirmware;
    const hasNone = !hasBoard && !hasFirmware;
    if (hasBoth || hasNone) {
        throw new Error("flash: give the firmware with --board <name> or --firmware <folder>, one of them");
    }

    // the speed, when given
    const baudRate = options.baud === undefined ? undefined : Number(options.baud);
    const validBaud = baudRate === undefined || (Number.isInteger(baudRate) && baudRate > 0);
    if (!validBaud) {
        throw new Error(`flash: --baud ${options.baud} is not a speed`);
    }

    // a "serial:COM3" target is taken as its port
    const port = options.port.replace(/^serial:/, "");
    const folder = options.firmware ?? firmwareFolderOf(options.board);
    await flashFirmware({ port, folder, baudRate, log: status });
    return 0;
}

/**
 * qjsx chip --port <port>: the chip of a board and its MAC address, read
 * through the loader of its ROM (qjsx:flash).
 */
async function chipCommand(args) {
    // the port
    const { options, positional } = parseArguments(args, { values: ["port"] });
    if (positional.length > 0) {
        throw new Error(`chip: unexpected argument '${positional[0]}'`);
    }

    if (options.port === undefined) {
        throw new Error("chip: give the serial port of the board with --port (see 'qjsx targets')");
    }

    // read, a "serial:COM3" target taken as its port
    const port = options.port.replace(/^serial:/, "");
    const { chip, mac } = await readChip({ port, log: status });

    // what was read
    console.log(`chip: ${chip}`);
    console.log(`mac:  ${mac ?? "not known for this chip (its eFuse registers are not in flashers/esp32.js)"}`);
    return 0;
}

/**
 * Compile warnings on stderr, like a compiler: "file:line:column: warning: text".
 * They do not make the command fail.
 */
function printWarnings(warnings) {
    for (const warning of warnings) {
        console.error(`${warning.file}:${warning.line}:${warning.column}: warning: ${warningText(warning)}`);
    }
}

/**
 * The last line of qjsx build and qjsx mklib: the version of qjsx and the time
 * the command took, in seconds ('start': Date.now() when it began).
 */
function printVersionAndTime(start) {
    const seconds = (Date.now() - start) / 1000;
    console.log(`  qjsx ${qjsxVersion}, ${seconds.toFixed(2)} s`);
}

/**
 * qjsx build: the package of the project.
 */
function buildCommand(args) {
    // the whole command is timed, the typings included
    const start = Date.now();

    // at most a folder
    const { positional } = parseArguments(args, {});
    if (positional.length > 1) {
        throw new Error("usage: qjsx build [directory]");
    }

    // the typings for VS Code first: written even when the build fails; not
    // writing them (.qjsx is a file, a folder that cannot be written) is a
    // warning, never a failure of the build
    const directory = positional[0] ?? ".";
    const project = loadProject(directory);
    try {
        const typings = writeTypings(project.directory, project.output);
        if (typings.configWritten !== null) {
            status(`wrote ${typings.configWritten} (VS Code: the typings of qjsx, no DOM names)`);
        }

        if (typings.warning !== null) {
            visibleWarning(`VS Code will not see the typings of qjsx: ${typings.warning}`, typings.fix);
        }
    } catch (error) {
        visibleWarning(`the typings of qjsx were not written (${error.message}): VS Code will not see them.`);
    }

    // the package
    const result = build(directory);
    printWarnings(result.warnings);

    for (const note of result.notes) {
        status(note);
    }

    console.log(`built ${result.file}`);
    console.log(`  ${result.scriptCount} module(s), ${result.size} bytes, build ${shortBuildId(result.buildId)}`);
    printVersionAndTime(start);
    return 0;
}

/**
 * qjsx mklib: the .qjslib of a library project.
 */
function mklibCommand(args) {
    // the whole command is timed
    const start = Date.now();

    // at most a folder
    const { options, positional } = parseArguments(args, { values: ["output"] });
    if (positional.length > 1) {
        throw new Error("usage: qjsx mklib [directory] [--output <file>]");
    }

    // the library, its warnings, what was written
    const result = makeLibrary(positional[0] ?? ".", options.output);
    printWarnings(result.warnings);
    console.log(`built ${result.file}`);
    console.log(`  library ${result.name} ${result.version}, ${result.moduleCount} module(s), ${result.size} bytes`);
    printVersionAndTime(start);
    return 0;
}

/**
 * The index of the packages of a project, in its output folder.
 */
function projectIndex(project) {
    const output = join(project.directory, project.output);
    return new PackageIndex([output], { sourceRoot: project.directory });
}

/**
 * qjsx debug: the debugger server (CDP) of the project's device, for VS Code.
 * First loads the latest package of the project in the RAM of the device
 * (nothing written to the flash; --no-upload: debug what the device has) and
 * starts it, or, with --restart, stops what runs: the program starts when VS
 * Code attaches. Runs until Ctrl+C or until the device goes away.
 */
async function debugCommand(args) {
    const { options, positional } = parseArguments(args, {
        values: ["target", "token", "port", "host"],
        flags: ["restart", "no-upload"],
    });

    // in a project folder, without positional argument
    const project = currentProject();
    const isBadUsage = project === undefined || positional.length > 0;
    if (isBadUsage) {
        throw new Error(`usage: qjsx debug [--target <target>] [--port <port>] [--restart] [--no-upload], in a project folder (${PROJECT_FILE})`);
    }

    // the packages of the project, to find the one the device runs
    const output = join(project.directory, project.output);
    const index = projectIndex(project);

    // the device; its program output goes through the server
    let server = null;
    let deviceClosed;

    // a promise that deviceClosed() settles
    const closed = new Promise(resolve => {
        deviceClosed = resolve;
    });

    const handlers = {
        onLog: (stream, text) => {
            server?.output(stream, text);
        },
        onClose: () => {
            deviceClosed();
        },
    };

    const device = await openDevice(targetOf(options, project), options.token, handlers);

    // the latest package of the project, in RAM; started now, or when VS Code
    // attaches (--restart)
    if (!options["no-upload"]) {
        await sendPackage(device, packageToSend([], project), true);
        await device.request(options.restart ? KIND.STOP : KIND.RUN);
    }

    // the server
    const host = options.host ?? "127.0.0.1";
    const port = Number(options.port ?? project.debugPort);

    // made, then started
    server = new CdpServer({
        device, index, host, port,
        title: `qjsx ${project.name}`,
        sourceCache: join(output, "debug-src"),
        restart: options.restart === true,
        onStatus: status,
    });

    server.start();
    status(`debugger server on ${host}:${server.port()} (VS Code: "node" attach to this port)`);

    // until the device goes away (or Ctrl+C)
    await closed;
    status("device connection closed");
    await server.close();
    return 1;
}

/**
 * Hidden command "twin-ui --host h --port p [--project folder] [--ui-dir folder]": the web page
 * of the digital twin, started by "qjsx agent --board" on a thread of its
 * own (host/agent_command.cpp); --project: the project whose parts are
 * wired on the board; --ui-dir serves the page from a folder instead of the
 * embedded one. Imported on demand: its native module
 * "qjsx:twinboard" exists only in such an agent.
 */
async function twinUiCommand(args) {
    const { options } = parseArguments(args, { values: ["host", "port", "project", "ui-dir"] });

    // the server of the page, until the agent ends
    const { serveTwin } = await import("qjsx:twin/server");
    await serveTwin({ host: options.host, port: Number(options.port), projectDir: options.project, uiDir: options["ui-dir"] });
    return 0;
}

/**
 * qjsx profile: samples the JS thread of the device for a while (the
 * profiler of its agent), then prints the functions that take its time,
 * named with the debug files of the package it runs when this project has
 * it.
 */
async function profileCommand(args) {
    // the options: a duration > 0, whole numbers >= 1 for the others
    const { options, positional } = parseArguments(args, { values: ["target", "token", "duration", "interval", "top"] });
    const duration = Number(options.duration ?? 5);
    const interval = Number(options.interval ?? 1);
    const top = Number(options.top ?? 20);
    const valid = duration > 0 && Number.isInteger(interval) && interval >= 1 && Number.isInteger(top) && top >= 1;
    if (positional.length > 0 || !valid) {
        throw new Error("usage: qjsx profile [--target <target>] [--token <token>] [--duration <s>] [--interval <ms>] [--top <n>]");
    }

    // open the device, closed in any case
    const project = currentProject();
    const device = await openDevice(targetOf(options, project), options.token, {});
    try {
        // the package it runs, to name the functions (a project's own only)
        const info = await device.request(KIND.INFO);
        const buildId = info.get(KEY.BUILD_ID);
        let pkg = undefined;
        const canFindPackage = project !== undefined && buildId !== undefined;
        if (canFindPackage) {
            pkg = projectIndex(project).find(buildId);
        }

        // sample for a while
        await device.request(KIND.PROFILE_START, { [KEY.INTERVAL]: interval });
        status(`profiling for ${duration} s...`);

        // the duration asked
        await new Promise(resolve => {
            setTimeout(resolve, duration * 1000);
        });

        const answer = await device.request(KIND.PROFILE_STOP);

        // the report, functions named from the package when found
        console.log(profileText(readReport(answer), pkg, top));
    } finally {
        device.close();
    }

    return 0;
}

/**
 * Runs the command of 'args' (the arguments after 'qjsx') and exits with its code.
 */
export async function main(args) {
    // no command, or help: the help
    const [command, ...rest] = args;
    const wantsHelp = command === undefined || command === "help" || command === "--help";
    if (wantsHelp) {
        console.log(HELP);
        return;
    }

    // run the command; any error ends the tool with code 1
    try {
        const run = COMMANDS[command];
        if (run === undefined) {
            throw new Error(`unknown command '${command}' (see 'qjsx help')`);
        }

        const code = await run(rest);
        process.exit(code ?? 0);
    } catch (error) {
        console.error(`qjsx: ${error.message}`);

        // A syntax error of a compiled module: the stack gives file:line:column.
        if (error instanceof SyntaxError && error.stack) {
            console.error(error.stack.trimEnd());
        }

        process.exit(1);
    }
}
