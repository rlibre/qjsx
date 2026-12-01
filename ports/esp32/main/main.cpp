/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Entry point of the ESP32 firmware: starts the JS task, which runs the
// device (agent, debugger stub, installed package), as `qjsx agent` does on
// the desktop.
#include "board_esp32.h"
#include "device_modules.h"
#include "modules.h"
#include "version.h"
#include "platform.h"
#include "quickjs.h"
#include "runner.h"

#include <stdio.h>

#include "sdkconfig.h"

#if QJSX_HAS_DRAW
#include "draw_module.h"
#endif

#if QJSX_HAS_SCREEN
#include "board_screen.h"
#endif

namespace {

/**
 * The JS task: becomes the device's JS thread, for good.
 */
void jsTask(void *) {
    // the agent's identity in HELLO; no token on a serial link
    agent::Identity identity = { "qjsx " CONFIG_IDF_TARGET, CONFIG_VERSION, nullptr, JS_GetBytecodeVersion(), QJSX_VERSION };
    agent::runDevice(identity);

    // runDevice returns only if the links could not start
    printf("qjsx: the device could not start\n");
}

} // namespace

/**
 * Called by ESP-IDF once the system is up: starts the JS task with its large
 * stack, on its core (board::JS_TASK_CORE: core 1 of a chip with two cores),
 * then returns (the main task ends).
 */
extern "C" void app_main(void) {
    // the random generator, seeded while nothing uses the ADC yet
    platform::startRandom();

    // the files of the programs: the "data" partition on /data
    board::mountData();

    // the display built into the board, black, before any program
#if QJSX_HAS_SCREEN
    board::startScreen();
#endif

    // the hardware modules of this port, before any program runs
    rt::registerNativeModule("device/board", &jsNewModule_board);
    rt::registerNativeModule("device/gpio", &jsNewModule_gpio);
    rt::registerNativeModule("device/rmt", &jsNewModule_rmt);
    rt::registerNativeModule("device/i2c", &jsNewModule_i2c);
    rt::registerNativeModule("device/spi", &jsNewModule_spi);
    rt::registerNativeModule("device/adc", &jsNewModule_adc);
    rt::registerNativeModule("device/pwm", &jsNewModule_pwm);
    setSerialDriver(hal::serial::boardDriver());
    rt::registerNativeModule("device/serial", &jsNewModule_serial);
#if QJSX_HAS_USB
    rt::registerNativeModule("device/usb", &jsNewModule_usb);
#endif
#if QJSX_HAS_DAC
    rt::registerNativeModule("device/dac", &jsNewModule_dac);
#endif
#if QJSX_HAS_DRAW
    rt::registerNativeModule("sys/draw", &jsNewModule_draw);
#endif

    // the JS task
    platform::ThreadOptions options = { "js", board::JS_TASK_STACK, board::JS_TASK_PRIORITY, board::JS_TASK_CORE };
    if (!platform::startThread(&jsTask, nullptr, options)) {
        printf("qjsx: cannot start the JS task\n");
    }
}
