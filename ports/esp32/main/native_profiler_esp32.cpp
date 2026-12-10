/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Measure (temporary, QJSX_NATIVE_PROFILER): the native profiler of the
// ESP32 chips with an Xtensa core (ESP32, ESP32-S3); platform.h
// nativeProfileStart / nativeProfileStop.
//
// A general purpose timer (gptimer) interrupts the core of the JS task every
// interval; the timer is made by the JS task, so its interrupt is on that
// core. Its handler records where the JS task was: when the interrupt came
// from task code (not from another interrupt) while the JS task ran, the PC
// that the interrupt entry saved in the task's exception frame; else a marker
// (another task, an interrupt handler). The handler runs from IRAM, so that it
// takes no room in the instruction cache it measures. The samples are named on
// the PC with the symbols of the firmware's qjsx.elf
// (tools/profile/native-profile-esp32.js).
#ifdef QJSX_NATIVE_PROFILER

#include "platform.h"
#include "memory.h"

#include "sdkconfig.h"

#if CONFIG_IDF_TARGET_ARCH_XTENSA

#include "driver/gptimer.h"
#include "esp_attr.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "xtensa_context.h"

// interrupts entered and not left yet, by core (FreeRTOS port of ESP-IDF)
extern "C" volatile unsigned port_interruptNesting[portNUM_PROCESSORS];

namespace {

const uint32_t TIMER_RESOLUTION_HZ = 1000000;   // one tick a microsecond

uint32_t *samples = nullptr;                    // memory::allocate'd; written by the interrupt handler
volatile int sampleCount = 0;                   // samples written
int sampleCapacity = 0;                         // samples the buffer holds
TaskHandle_t profiledTask = nullptr;            // the JS task, set by nativeProfileStart
int profiledCore = 0;                           // its core, where the interrupt runs
gptimer_handle_t timer = nullptr;               // the sampling timer; null when stopped

/**
 * The sample of this interrupt: the PC where the JS task was, or a marker
 * when it was not the one interrupted.
 */
IRAM_ATTR uint32_t currentSample() {
    // interrupted another interrupt handler: the task's frame says nothing
    bool fromTaskCode = port_interruptNesting[profiledCore] == 1;
    if (!fromTaskCode) {
        return platform::NATIVE_SAMPLE_INTERRUPT;
    }

    // another task ran (the idle task too)
    TaskHandle_t current = xTaskGetCurrentTaskHandleForCore(profiledCore);
    bool jsTaskRan = current == profiledTask;
    if (!jsTaskRan) {
        return platform::NATIVE_SAMPLE_OTHER_TASK;
    }

    // the entry of the outermost interrupt stored the task's stack pointer,
    // which points to its exception frame, in the first word of its task
    // control block (pxTopOfStack): the frame holds the interrupted PC
    const XtExcFrame *frame = *(const XtExcFrame *const *)current;
    return (uint32_t)frame->pc;
}

/**
 * Alarm of the timer (interrupt): one sample, while the buffer has room.
 * Returns false: no task to wake.
 */
IRAM_ATTR bool onAlarm(gptimer_handle_t, const gptimer_alarm_event_data_t *, void *) {
    if (sampleCount < sampleCapacity) {
        samples[sampleCount] = currentSample();
        sampleCount = sampleCount + 1;
    }

    return false;
}

} // namespace

namespace platform {

/**
 * Starts the timer and the sampling of the calling (JS) task (see
 * platform.h).
 */
bool nativeProfileStart(int intervalUs, int capacity) {
    // the previous samples are dropped; the new buffer
    nativeProfileStop(nullptr);
    memory::release(samples);
    samples = (uint32_t *)memory::allocate((size_t)capacity * sizeof(uint32_t));
    sampleCapacity = capacity;
    sampleCount = 0;
    profiledTask = xTaskGetCurrentTaskHandle();
    profiledCore = xPortGetCoreID();

    // the timer, made here: its interrupt is on this core
    gptimer_config_t config = {};
    config.clk_src = GPTIMER_CLK_SRC_DEFAULT;
    config.direction = GPTIMER_COUNT_UP;
    config.resolution_hz = TIMER_RESOLUTION_HZ;
    if (gptimer_new_timer(&config, &timer) != ESP_OK) {
        timer = nullptr;
        return false;
    }

    // its alarm every interval, reloaded at 0
    gptimer_event_callbacks_t callbacks = {};
    callbacks.on_alarm = &onAlarm;
    gptimer_register_event_callbacks(timer, &callbacks, nullptr);
    gptimer_enable(timer);

    gptimer_alarm_config_t alarm = {};
    alarm.alarm_count = (uint64_t)intervalUs;
    alarm.reload_count = 0;
    alarm.flags.auto_reload_on_alarm = true;
    gptimer_set_alarm_action(timer, &alarm);

    // then the count
    gptimer_start(timer);
    return true;
}

/**
 * Stops and frees the timer; the samples stay until the next start (see
 * platform.h).
 */
const uint32_t *nativeProfileStop(int *count) {
    // no more interrupt
    if (timer != nullptr) {
        gptimer_stop(timer);
        gptimer_disable(timer);
        gptimer_del_timer(timer);
        timer = nullptr;
    }

    if (count != nullptr) {
        *count = sampleCount;
    }

    return samples;
}

} // namespace platform

#else

namespace platform {

/**
 * Not available: the exception frame read here is the one of Xtensa.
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
