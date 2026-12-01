/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// hal::rmt of the digital twin (see twin.h): a send takes the time the
// hardware would take (its ticks over the resolution), then the done handler
// is called on a thread of its own, as the event task of a board would. What
// is sent goes to the components through the bridge (twin.h): the bytes of
// sendBytes (a WS2812 decodes its colors), the pulses of sendPulses; and to
// the analyzer, as sent, with the time it started (twin::scopeRecordTrain).
//
// Threads: open / close / send on the JS thread; the "twin rmt" thread waits
// for the end of the sends and calls the done handler; channelLock protects
// the channels.
#include "hal_rmt.h"
#include "twin.h"
#include "memory.h"
#include "platform.h"

#include <stdio.h>

namespace {

int boardChannels = twin::RMT_DEFAULT_CHANNELS;   // "rmt.channels" of the description (written by rmtRead, in load())

// A channel of the twin (under channelLock).
struct Channel {
    bool     open;                   // open() gave it
    int      pin;                    // the pin it drives
    uint32_t resolutionHz;           // ticks per second
    bool     busy;                   // a send is in progress
    int64_t  endMs;                  // when the send in progress ends (monotonicMs)
};

Channel channels[twin::RMT_MAX_CHANNELS];       // the first boardChannels of them (channelLock)
platform::Signal channelLock;                   // channels, doneHandler, threadStarted; wakes the thread
hal::rmt::DoneHandler *doneHandler = nullptr;   // channelLock
bool threadStarted = false;                     // channelLock

/**
 * Milliseconds that 'ticks' last at 'resolutionHz' (rounded up, at least 1:
 * the done handler never comes before the send returns).
 */
int64_t durationMs(uint64_t ticks, uint32_t resolutionHz) {
    uint64_t milliseconds = (ticks * 1000 + resolutionHz - 1) / resolutionHz;
    return milliseconds > 0 ? (int64_t)milliseconds : 1;
}

/**
 * The "twin rmt" thread: waits for the earliest end of send, marks the
 * channel free and calls the done handler (outside the lock).
 */
void runChannels(void *) {
    channelLock.lock();

    for (;;) {
        // the earliest send in progress
        int64_t now = platform::monotonicMs();
        int next = -1;

        for (int i = 0; i < boardChannels; i++) {
            bool earlier = next < 0 || channels[i].endMs < channels[next].endMs;
            if (channels[i].busy && earlier) {
                next = i;
            }
        }

        // nothing in progress: wait for a send
        if (next < 0) {
            channelLock.wait(-1);
            continue;
        }

        // not over yet: wait for its end (or a new send, which may end sooner)
        if (channels[next].endMs > now) {
            channelLock.wait(channels[next].endMs - now);
            continue;
        }

        // over: free the channel, tell the module
        channels[next].busy = false;
        hal::rmt::DoneHandler *handler = doneHandler;
        channelLock.unlock();
        if (handler != nullptr) {
            handler(next);
        }

        channelLock.lock();
    }
}

/**
 * Starts a send on 'channel' that lasts 'ticks'; false if the channel is
 * not open or busy. Starts the thread at the first send.
 */
bool startSend(int channel, uint64_t ticks) {
    // a channel of the twin
    bool known = channel >= 0 && channel < boardChannels;
    if (!known) {
        return false;
    }

    // the channel must be open and free
    channelLock.lock();
    Channel *target = &channels[channel];
    if (!target->open || target->busy) {
        channelLock.unlock();
        return false;
    }

    // the thread, once
    if (!threadStarted) {
        threadStarted = platform::startThread(&runChannels, nullptr, platform::defaultThreadOptions("twin rmt"));
    }

    // the send, and wake the thread: its end may be the earliest
    target->busy = true;
    target->endMs = platform::monotonicMs() + durationMs(ticks, target->resolutionHz);
    channelLock.notify();
    channelLock.unlock();
    return threadStarted;
}

} // namespace

namespace twin {

/**
 * Reads "rmt" of the description: its number of channels, required.
 */
bool rmtRead(JSContext *ctx, JSValueConst description, const char *path) {
    // no "rmt": the default channels
    JSValue rmt = JS_GetPropertyStr(ctx, description, "rmt");
    if (JS_IsUndefined(rmt)) {
        return true;
    }

    // the number of channels
    int count = 0;
    bool valid = readInteger(ctx, rmt, "channels", 1, RMT_MAX_CHANNELS, &count);
    JS_FreeValue(ctx, rmt);
    if (!valid) {
        fprintf(stderr, "qjsx agent: %s: \"rmt\" is { channels: 1 to %d }\n", path, RMT_MAX_CHANNELS);
        return false;
    }

    // kept
    boardChannels = count;
    return true;
}

} // namespace twin

namespace hal {
namespace rmt {

/**
 * Channels of the board.
 */
int channelCount() {
    return boardChannels;
}

/**
 * Takes a free channel for 'pin'.
 */
int open(int pin, uint32_t resolutionHz) {
    // a pin of the board, a resolution
    bool boardPin = pin >= 0 && pin < twin::pinCount();
    if (!boardPin || resolutionHz == 0) {
        return -1;
    }

    // the first free channel
    channelLock.lock();
    int found = -1;

    for (int i = 0; i < boardChannels && found < 0; i++) {
        if (!channels[i].open) {
            found = i;
        }
    }

    if (found >= 0) {
        channels[found] = Channel{ true, pin, resolutionHz, false, 0 };
    }

    channelLock.unlock();

    // the page shows the pin driven by the RMT
    if (found >= 0) {
        twin::setRmt(pin, true);
    }

    return found;
}

/**
 * Frees the channel; a send in progress is dropped (no done).
 */
void close(int channel) {
    // a channel of the twin
    bool known = channel >= 0 && channel < boardChannels;
    if (!known) {
        return;
    }

    // free it
    channelLock.lock();
    bool wasOpen = channels[channel].open;
    int pin = channels[channel].pin;
    channels[channel].open = false;
    channels[channel].busy = false;
    channelLock.unlock();

    // the pin is not driven by the RMT any more
    if (wasOpen) {
        twin::setRmt(pin, false);
    }
}

/**
 * The handler of the ends of sends.
 */
void setDoneHandler(DoneHandler *handler) {
    // read by the "twin rmt" thread: under the lock
    channelLock.lock();
    doneHandler = handler;
    channelLock.unlock();
}

/**
 * Sends pulses: their duration, and the pulses to the components (bridge:
 * ticks u32 LE then level u8, per pulse).
 */
bool sendPulses(int channel, const Pulse *pulses, size_t count) {
    // their total duration
    uint64_t ticks = 0;

    for (size_t i = 0; i < count; i++) {
        ticks += pulses[i].ticks;
    }

    // the send
    if (!startSend(channel, ticks)) {
        return false;
    }

    int64_t startUs = twin::scopeNowUs();

    // the pin and the resolution of the channel
    channelLock.lock();
    int pin = channels[channel].pin;
    uint32_t resolutionHz = channels[channel].resolutionHz;
    channelLock.unlock();

    // the pulses packed, 5 bytes each: ticks u32 LE, then level 0 or 1 (at
    // least one byte allocated: no pulse, no data)
    size_t size = count * 5;
    uint8_t *packed = (uint8_t *)memory::allocate(size > 0 ? size : 1);

    for (size_t i = 0; i < count; i++) {
        uint8_t *entry = packed + i * 5;

        for (int byte = 0; byte < 4; byte++) {
            entry[byte] = (uint8_t)(pulses[i].ticks >> (8 * byte));
        }

        entry[4] = (uint8_t)(pulses[i].level != 0 ? 1 : 0);
    }

    // to the analyzer and to the components watching that pin
    twin::ScopeTrain train = { pin, startUs, resolutionHz, false, {}, {}, 0, packed, size };
    twin::scopeRecordTrain(&train);
    twin::bridgePost(twin::BridgeEvent::rmtPulses, pin, packed, size);
    memory::release(packed);
    return true;
}

/**
 * Sends bytes: their duration, and the bytes to the components (bridge).
 */
bool sendBytes(int channel, const uint8_t *bytes, size_t size, BitTiming bit0, BitTiming bit1, uint32_t resetTicks) {
    // the duration: every bit, then the reset
    uint64_t ticks = resetTicks;

    for (size_t i = 0; i < size; i++) {
        for (int bit = 7; bit >= 0; bit--) {
            bool isOne = (bytes[i] >> bit) & 1;
            BitTiming timing = isOne ? bit1 : bit0;
            ticks += (uint64_t)timing.high + timing.low;
        }
    }

    // the send
    if (!startSend(channel, ticks)) {
        return false;
    }

    int64_t startUs = twin::scopeNowUs();

    // the pin and the resolution of the channel
    channelLock.lock();
    int pin = channels[channel].pin;
    uint32_t resolutionHz = channels[channel].resolutionHz;
    channelLock.unlock();

    // the bytes, for the analyzer (with the timing of their bits) and the
    // components watching that pin (a WS2812 decodes them)
    // (the bytes are only copied by scopeRecordTrain, never written: the cast
    // drops a const the struct cannot hold, its kept copies being owned)
    twin::ScopeTrain train = { pin, startUs, resolutionHz, true, bit0, bit1, resetTicks, (uint8_t *)bytes, size };
    twin::scopeRecordTrain(&train);
    twin::bridgePost(twin::BridgeEvent::rmtBytes, pin, bytes, size);
    return true;
}

} // namespace rmt
} // namespace hal
