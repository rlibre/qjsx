/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The desktop "board" of "qjsx agent" (board.h): packages in files, a TCP
// link (one host at a time), the console on stdout / stderr. With --board it
// takes the identity and the platform of the board it is the twin of
// (host/twin/sim/twin.h).
#pragma once

#include <stddef.h>

namespace board {

// Options of the desktop board, given by "qjsx agent".
struct HostOptions {
    const char *host;       // address to listen on
    int         port;       // TCP port to listen on
    const char *storage;    // directory of <storage>/app.qjspkg and app.buildid
    // the digital twin of a board ("qjsx agent --board"): what the agent
    // reports instead of the desktop; nullptr: the desktop
    const char *chip;       // chip of the board ("ESP32-S3")
    const char *board;      // name of the board ("YD-ESP32-S3")
    const char *platform;   // process.platform of the board ("esp32")
    const char *description;// JSON text of the board's file (board::description()); static
    size_t      maxMessage; // largest message of the agent's link (board::agentMaxMessage); 0: 64 KB
};

/**
 * Records the options and creates the storage directory. To call before anything
 * else of board.h. Returns false if the directory cannot be created (after printing why).
 */
bool configureHost(HostOptions options);

} // namespace board
