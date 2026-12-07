/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "qjsx:twinboard": what the twin's runtime reads of the simulated
// board and does to it (see twin.h): the server of the page
// (host/twin/js/server.js) and the models of the parts (qjsx:twin,
// host/twin/js/twin.js: pins driven and pulled, I2C and SPI answers, the bridge of
// the hardware events). Registered by "qjsx agent --board" only, for the
// twin's runtime (its own thread), never offered to the device program.
#include <string.h>

#include "jsbind.h"
#include "twin.h"
#include "hal_gpio.h"
#include "loop.h"
#include "memory.h"
#include "restart.h"

namespace {

const int MAX_PINS = 64;          // as twin.cpp

/**
 * Name of a hal::gpio::Mode stored as a number in PinState, as device/gpio
 * spells it.
 */
const char *modeName(uint8_t mode) {
    switch ((hal::gpio::Mode)mode) {
        case hal::gpio::Mode::input: {
            return "input";
        }
        case hal::gpio::Mode::output: {
            return "output";
        }
        case hal::gpio::Mode::openDrain: {
            return "openDrain";
        }
    }

    return "input";
}

/**
 * Name of a hal::gpio::Pull stored as a number in PinState.
 */
const char *pullName(uint8_t pull) {
    switch ((hal::gpio::Pull)pull) {
        case hal::gpio::Pull::none: {
            return "none";
        }
        case hal::gpio::Pull::up: {
            return "up";
        }
        case hal::gpio::Pull::down: {
            return "down";
        }
    }

    return "none";
}

/**
 * JS board(): the board description, as a JSON text.
 */
js::Str board() {
    return js::Str(twin::boardJson());
}

/**
 * JS pins(): one object per pin, { configured, mode, pull, level, forced,
 * partDrive, partPull, conflict, rmt, i2c, spi, adc, dac, voltage, pwm } (forced, partDrive: 0, 1 or null;
 * partPull: "none", "up", "down"; conflict: the program and a component
 * drive different levels; rmt: a channel of device/rmt drives it; i2c: a
 * bus of device/i2c is open on it; spi: a bus or a device of device/spi
 * uses it; adc: the program has its analog input
 * open; dac: an output of device/dac drives it; voltage: the voltage on it,
 * in volts; pwm: an output of device/pwm
 * drives it, { frequency (Hz), duty (0 to 1 active), invert }, else null).
 */
js::Value pins() {
    JSContext *ctx = js::context();

    // the states, copied under the twin's lock
    twin::PinState states[MAX_PINS];
    int count = twin::pinCount();
    twin::snapshot(states, count);

    // one object each
    JSValue array = JS_NewArray(ctx);

    for (int i = 0; i < count; i++) {
        // its state, its voltage
        const twin::PinState *state = &states[i];
        JSValue pin = JS_NewObject(ctx);
        JSValue forced = state->forced < 0 ? JS_NULL : JS_NewInt32(ctx, state->forced);
        JSValue partDrive = state->partDrive < 0 ? JS_NULL : JS_NewInt32(ctx, state->partDrive);
        JS_SetPropertyStr(ctx, pin, "configured", JS_NewBool(ctx, state->configured));
        JS_SetPropertyStr(ctx, pin, "mode", JS_NewString(ctx, modeName(state->mode)));
        JS_SetPropertyStr(ctx, pin, "pull", JS_NewString(ctx, pullName(state->pull)));
        JS_SetPropertyStr(ctx, pin, "level", JS_NewInt32(ctx, state->level));
        JS_SetPropertyStr(ctx, pin, "forced", forced);
        JS_SetPropertyStr(ctx, pin, "partDrive", partDrive);
        JS_SetPropertyStr(ctx, pin, "partPull", JS_NewString(ctx, pullName(state->partPull)));
        JS_SetPropertyStr(ctx, pin, "conflict", JS_NewBool(ctx, state->conflict));
        JS_SetPropertyStr(ctx, pin, "rmt", JS_NewBool(ctx, state->rmt));
        JS_SetPropertyStr(ctx, pin, "i2c", JS_NewBool(ctx, state->i2c));
        JS_SetPropertyStr(ctx, pin, "spi", JS_NewBool(ctx, state->spi));
        JS_SetPropertyStr(ctx, pin, "adc", JS_NewBool(ctx, state->adc));
        JS_SetPropertyStr(ctx, pin, "dac", JS_NewBool(ctx, state->dac));
        JS_SetPropertyStr(ctx, pin, "voltage", JS_NewFloat64(ctx, twin::pinVoltage(i) / 1000.0));

        // the PWM output on it
        JSValue pwm = JS_NULL;
        if (state->pwm) {
            pwm = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, pwm, "frequency", JS_NewFloat64(ctx, state->pwmFrequency));
            JS_SetPropertyStr(ctx, pwm, "duty", JS_NewFloat64(ctx, state->pwmDuty));
            JS_SetPropertyStr(ctx, pwm, "invert", JS_NewBool(ctx, state->pwmInvert));
        }

        JS_SetPropertyStr(ctx, pin, "pwm", pwm);

        // into the array
        JS_SetPropertyUint32(ctx, array, (uint32_t)i, pin);
    }

    return js::Value(ctx, array);
}

/**
 * JS force(pin, level): the page drives a pin to 0 or 1, or lets it go (-1).
 */
void force(js::Range<int, 0, 63> pin, js::Range<int, -1, 1> level) {
    twin::force((int)pin, (int)level);
}

/**
 * JS reset(): restarts the board, as "qjsx device reset" (the restart
 * handler of the device runner: the package in RAM dropped, the installed
 * program run again). Used by board.restart() of qjsx:twin (the reset
 * button of a board).
 */
void reset() {
    rt::requestRestart();
}

// ### The components (qjsx:twin, host/twin/js/twin.js) ########################

/**
 * JS pinDrive(pin, level): a component drives a pin to 0 or 1, or lets it
 * go (-1).
 */
void pinDrive(js::Range<int, 0, 63> pin, js::Range<int, -1, 1> level) {
    twin::partDrive((int)pin, (int)level);
}

/**
 * JS pinPull(pin, pull): a component pulls a pin: 0 none, 1 up, 2 down.
 */
void pinPull(js::Range<int, 0, 63> pin, js::Range<int, 0, 2> pull) {
    twin::partPull((int)pin, (int)pull);
}

/**
 * JS pinVoltage(pin, millivolts): a component sets the voltage on a pin
 * (an analog input reads it), or not any more (-1).
 */
void pinVoltage(js::Range<int, 0, 63> pin, js::Range<int, -1, 40000> millivolts) {
    twin::partVoltage((int)pin, (int)millivolts);
}

/**
 * JS pinWatch(pin, watched): the bridge tells the changes of the pin's level
 * (event "pin"), or not any more.
 */
void pinWatch(js::Range<int, 0, 63> pin, bool watched) {
    twin::partWatch((int)pin, watched);
}

/**
 * JS i2cAttach(sda, scl, address, attached): a component answers at
 * 'address' on the bus of those pins, or not any more.
 */
void i2cAttach(js::Range<int, 0, 63> sda, js::Range<int, 0, 63> scl, js::Range<int, 0, 127> address, bool attached) {
    twin::i2cAttach((int)sda, (int)scl, (int)address, attached);
}

/**
 * JS i2cAnswer(request, status, bytes): the answer to a transfer (event
 * "i2c"): status "ok" with the bytes read, "nack", or "failed".
 */
void i2cAnswer(double request, js::Str status, js::Optional<js::Bytes> bytes) {
    // the status as hal::i2c::Status
    hal::i2c::Status code = hal::i2c::Status::failed;
    if (status.equals("ok")) {
        code = hal::i2c::Status::ok;
    } else if (status.equals("nack")) {
        code = hal::i2c::Status::noAck;
    }

    // the bytes, when there are some
    const uint8_t *data = bytes.has() ? bytes.value().data() : nullptr;
    size_t size = bytes.has() ? bytes.value().size() : 0;
    twin::i2cAnswer((uint32_t)request, (int)code, data, size);
}

/**
 * JS spiAttach(port, cs, attached): a component sits on chip select pin
 * 'cs' of controller 'port', or not any more.
 */
void spiAttach(js::Range<int, 0, 255> port, js::Range<int, 0, 63> cs, bool attached) {
    twin::spiAttach((int)port, (int)cs, attached);
}

/**
 * JS spiAnswer(request, bytes): the answer to a transaction (event "spi"):
 * the bytes of its read and transfer segments, one after the other.
 */
void spiAnswer(double request, js::Bytes bytes) {
    twin::spiAnswer((uint32_t)request, bytes.data(), bytes.size());
}

/**
 * JS screenStart(width, height, ppi): makes the image of the display built
 * into the board (its part, when built), 'ppi' pixels per inch of its glass
 * (0: unknown); false if there is one of another size.
 */
bool screenStart(js::Range<int, 1, 4096> width, js::Range<int, 1, 4096> height, js::Range<int, 0, 2000> ppi) {
    return twin::screenStart((int)width, (int)height, (int)ppi);
}

/**
 * JS screenPixels(x, y, width, height): the pixels of that area of the image
 * of the display built into the board, cut to it, as a Uint8Array (16 bits a
 * pixel, high byte first, row by row); empty when there is none.
 */
js::Value screenPixels(int x, int y, js::Range<int, 0, 4096> width, js::Range<int, 0, 4096> height) {
    // room for the whole area; the bytes written, kept
    size_t room = (size_t)(int)width * (size_t)(int)height * 2;
    uint8_t *pixels = (uint8_t *)memory::allocate(room > 0 ? room : 1);
    size_t size = twin::screenPixels(x, y, (int)width, (int)height, pixels);
    js::Buffer bytes = js::Buffer::copy(pixels, size);
    memory::release(pixels);
    return bytes.value();
}

/**
 * JS ready(error): the parts are built (no argument), or not: why. The agent
 * waits for it before running the program.
 */
void ready(js::Optional<js::Str> error) {
    // built
    if (!error.has()) {
        twin::readyReport(nullptr);
        return;
    }

    // a copy ending with a 0 (a Str is a view)
    const js::Str *text = &error.value();
    char *copy = memory::copyText(text->data(), text->size());
    twin::readyReport(copy);
    memory::release(copy);
}

/**
 * A little-endian 32-bit number at 'bytes'.
 */
uint32_t readU32(const uint8_t *bytes) {
    uint32_t low = (uint32_t)bytes[0] | ((uint32_t)bytes[1] << 8);
    uint32_t high = ((uint32_t)bytes[2] << 16) | ((uint32_t)bytes[3] << 24);
    return low | high;
}

// The names of twin::SpiKind, as the models of qjsx:twin read them.
const char *const SPI_KIND_NAMES[] = { "write", "read", "transfer", "delay" };

/**
 * Fills the event of an SPI transaction from its message (see
 * twin::spiTransaction): its device, then its segments, each { kind, size,
 * dc, bytes (write, transfer: a Uint8Array), delayUs (delay) }.
 */
void spiEvent(JSContext *ctx, JSValue event, const rt::Message *message) {
    // the device
    const uint8_t *data = message->data;
    uint32_t count = readU32(data + 8);
    JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "spi"));
    JS_SetPropertyStr(ctx, event, "request", JS_NewFloat64(ctx, (double)message->value));
    JS_SetPropertyStr(ctx, event, "port", JS_NewInt32(ctx, data[0]));
    JS_SetPropertyStr(ctx, event, "cs", JS_NewInt32(ctx, data[1]));
    JS_SetPropertyStr(ctx, event, "mode", JS_NewInt32(ctx, data[2]));
    JS_SetPropertyStr(ctx, event, "bitOrder", JS_NewString(ctx, data[3] != 0 ? "lsb" : "msb"));
    JS_SetPropertyStr(ctx, event, "frequency", JS_NewUint32(ctx, readU32(data + 4)));

    // the segments: their descriptors, the bytes written after them
    const uint8_t *descriptors = data + twin::SPI_MESSAGE_HEADER;
    const uint8_t *written = descriptors + count * twin::SPI_MESSAGE_SEGMENT;
    JSValue segments = JS_NewArray(ctx);

    for (uint32_t i = 0; i < count; i++) {
        // its kind, size, DC level
        const uint8_t *entry = descriptors + i * twin::SPI_MESSAGE_SEGMENT;
        twin::SpiKind kind = (twin::SpiKind)entry[0];
        uint32_t size = readU32(entry + 4);
        JSValue segment = JS_NewObject(ctx);
        // (the kind masked: never outside the table of names)
        JS_SetPropertyStr(ctx, segment, "kind", JS_NewString(ctx, SPI_KIND_NAMES[entry[0] & 3]));
        JS_SetPropertyStr(ctx, segment, "size", JS_NewUint32(ctx, size));
        JS_SetPropertyStr(ctx, segment, "dc", JS_NewInt32(ctx, entry[1]));

        // what it sends, or how long it waits
        bool sends = kind == twin::SpiKind::write || kind == twin::SpiKind::transfer;
        if (sends) {
            js::Buffer bytes = js::Buffer::copy(written, size);
            JS_SetPropertyStr(ctx, segment, "bytes", bytes.value().dup());
            written += size;
        }

        if (kind == twin::SpiKind::delay) {
            JS_SetPropertyStr(ctx, segment, "delayUs", JS_NewUint32(ctx, readU32(entry + 8)));
        }

        JS_SetPropertyUint32(ctx, segments, i, segment);
    }

    JS_SetPropertyStr(ctx, event, "segments", segments);
}

/**
 * The JS event of a message of the bridge (see twin.h, BridgeEvent):
 *   { type: "pin", pin, level }
 *   { type: "rmtBytes", pin, bytes }
 *   { type: "rmtPulses", pin, pulses: [ticks, level, ...] }
 *   { type: "i2c", request, sda, scl, address, written, readLength }
 *   { type: "spi", request, port, cs, frequency, mode, bitOrder, segments }
 *     (see spiEvent)
 *   { type: "screen", x, y, width, height, rotation }   an area of the
 *     display built into the board made visible (twin_screen.cpp)
 */
JSValue bridgeEvent(JSContext *ctx, const rt::Message *message) {
    JSValue event = JS_NewObject(ctx);

    switch ((twin::BridgeEvent)message->kind) {
        case twin::BridgeEvent::pinChange: {
            // [level]
            int level = message->size > 0 ? message->data[0] : 0;
            JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "pin"));
            JS_SetPropertyStr(ctx, event, "pin", JS_NewInt32(ctx, (int)message->value));
            JS_SetPropertyStr(ctx, event, "level", JS_NewInt32(ctx, level));
            break;
        }
        case twin::BridgeEvent::rmtBytes: {
            // the bytes as sent
            js::Buffer bytes = js::Buffer::copy(message->data, message->size);
            JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "rmtBytes"));
            JS_SetPropertyStr(ctx, event, "pin", JS_NewInt32(ctx, (int)message->value));
            JS_SetPropertyStr(ctx, event, "bytes", bytes.value().dup());
            break;
        }
        case twin::BridgeEvent::rmtPulses: {
            // [ticks, level, ticks, level, ...]
            JSValue pulses = JS_NewArray(ctx);
            size_t count = message->size / 5;

            for (size_t i = 0; i < count; i++) {
                const uint8_t *entry = message->data + i * 5;
                JS_SetPropertyUint32(ctx, pulses, (uint32_t)(2 * i), JS_NewUint32(ctx, readU32(entry)));
                JS_SetPropertyUint32(ctx, pulses, (uint32_t)(2 * i + 1), JS_NewInt32(ctx, entry[4]));
            }

            // the event
            JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "rmtPulses"));
            JS_SetPropertyStr(ctx, event, "pin", JS_NewInt32(ctx, (int)message->value));
            JS_SetPropertyStr(ctx, event, "pulses", pulses);
            break;
        }
        case twin::BridgeEvent::i2cTransfer: {
            // [sda, scl, address, 0, readSize u32 LE, written...]
            const uint8_t *data = message->data;
            js::Buffer written = js::Buffer::copy(data + 8, message->size - 8);
            JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "i2c"));
            JS_SetPropertyStr(ctx, event, "request", JS_NewFloat64(ctx, (double)message->value));
            JS_SetPropertyStr(ctx, event, "sda", JS_NewInt32(ctx, data[0]));
            JS_SetPropertyStr(ctx, event, "scl", JS_NewInt32(ctx, data[1]));
            JS_SetPropertyStr(ctx, event, "address", JS_NewInt32(ctx, data[2]));
            JS_SetPropertyStr(ctx, event, "written", written.value().dup());
            JS_SetPropertyStr(ctx, event, "readLength", JS_NewUint32(ctx, readU32(data + 4)));
            break;
        }
        case twin::BridgeEvent::spiTransaction: {
            spiEvent(ctx, event, message);
            break;
        }
        case twin::BridgeEvent::screenFlush: {
            // a board::ScreenArea: five ints, x, y, width, height, rotation
            // (board_screen.h is not included here: its namespace 'board'
            // would hide the function board() of this module)
            int area[5] = {};
            if (message->size == sizeof(area)) {
                memcpy(area, message->data, sizeof(area));
            }

            JS_SetPropertyStr(ctx, event, "type", JS_NewString(ctx, "screen"));
            JS_SetPropertyStr(ctx, event, "x", JS_NewInt32(ctx, area[0]));
            JS_SetPropertyStr(ctx, event, "y", JS_NewInt32(ctx, area[1]));
            JS_SetPropertyStr(ctx, event, "width", JS_NewInt32(ctx, area[2]));
            JS_SetPropertyStr(ctx, event, "height", JS_NewInt32(ctx, area[3]));
            JS_SetPropertyStr(ctx, event, "rotation", JS_NewInt32(ctx, area[4]));
            break;
        }
    }

    return event;
}

/**
 * JS new Bridge(callback): the bridge of the twin's runtime (one at a
 * time); callback(event) for each event of the simulated hardware (see
 * bridgeEvent), on this runtime's thread. Kept alive until close().
 */
class Bridge {
    JS_CLASS(Bridge);

public:
    /**
     * Finalizer (no JS here): no bridge any more, the source removed.
     */
    ~Bridge() {
        detach();
    }

    /**
     * JS constructor: registers the source and the bridge, keeps the object
     * alive.
     */
    void init(js::Function callback) {
        // the callback, a source of this runtime's loop given to the twin
        _callback = callback;
        _ctx = js::context();
        _loop = rt::Loop::current();
        _source = _loop->addSource(&handle, this);
        twin::bridgeAttach(_loop->mailbox(), _source);

        // alive until close(), whether JS keeps it or not
        js::keepAlive(this, true);
    }

    /**
     * JS: no more events; the object may be collected.
     */
    JS_EXPORT(close) void close() {
        detach();
        js::keepAlive(this, false);
    }

private:
    /**
     * Lets the bridge go, once.
     */
    void detach() {
        // once only
        if (_loop == nullptr) {
            return;
        }

        // events dropped from now on, the source removed
        twin::bridgeDetach();
        _loop->removeSource(_source);
        _loop = nullptr;
    }

    /**
     * A message of the bridge (JS thread): the callback with its event,
     * through a local copy (the callback may close the bridge).
     */
    static void handle(void *opaque, const rt::Message *message) {
        // the event of the message
        Bridge *bridge = (Bridge *)opaque;
        JSContext *ctx = bridge->_ctx;
        js::Value event(ctx, bridgeEvent(ctx, message));

        // to the callback, through a copy that outlives a close() it makes
        js::Function callback = bridge->_callback;
        callback(event);
    }

    js::Function _callback;                  // called with each event
    JSContext   *_ctx = nullptr;             // context of the twin's runtime (set by init)
    rt::Loop    *_loop = nullptr;            // loop of the twin's runtime; nullptr: closed
    rt::SourceId _source = { -1, 0 };        // the bridge's source in that loop
};

/**
 * A pin of a UART for the page: its number, or null when not wired.
 */
JSValue pinValue(JSContext *ctx, int pin) {
    return pin == hal::serial::NO_PIN ? JS_NULL : JS_NewInt32(ctx, pin);
}

/**
 * Name of a hal::serial::Parity, as device/serial spells it.
 */
const char *parityName(hal::serial::Parity parity) {
    switch (parity) {
        case hal::serial::Parity::even: {
            return "even";
        }
        case hal::serial::Parity::odd: {
            return "odd";
        }
        default: {
            return "none";
        }
    }
}

/**
 * The JS object of the state of a TCP link: { port, listen, listening,
 * client, error } (error: why the last listening failed, "" if it did not).
 */
JSValue tcpValue(JSContext *ctx, const twin::TcpState *state) {
    JSValue tcp = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, tcp, "port", JS_NewInt32(ctx, state->port));
    JS_SetPropertyStr(ctx, tcp, "listen", JS_NewBool(ctx, state->listen));
    JS_SetPropertyStr(ctx, tcp, "listening", JS_NewBool(ctx, state->listening));
    JS_SetPropertyStr(ctx, tcp, "client", JS_NewBool(ctx, state->client));
    JS_SetPropertyStr(ctx, tcp, "error", JS_NewString(ctx, state->error));
    return tcp;
}

/**
 * The JS object of the wiring of a UART to a PC serial port: { port,
 * connect, realSpeed, connected, fixed, error } (port "" when none chosen;
 * error: why the last opening failed, "" if it did not).
 */
JSValue serialValue(JSContext *ctx, const twin::SerialState *state) {
    JSValue serial = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, serial, "port", JS_NewString(ctx, state->port));
    JS_SetPropertyStr(ctx, serial, "connect", JS_NewBool(ctx, state->connect));
    JS_SetPropertyStr(ctx, serial, "realSpeed", JS_NewBool(ctx, state->realSpeed));
    JS_SetPropertyStr(ctx, serial, "connected", JS_NewBool(ctx, state->connected));
    JS_SetPropertyStr(ctx, serial, "fixed", JS_NewBool(ctx, state->fixed));
    JS_SetPropertyStr(ctx, serial, "error", JS_NewString(ctx, state->error));
    return serial;
}

/**
 * JS uarts(): one object per UART of the board, { number, link, open, tcp,
 * serial, baudRate, dataBits, parity, stopBits, flowControl, tx, rx, rts,
 * cts } (tcp: see tcpValue; serial: see serialValue; the settings are those
 * of the last open; a pin not wired is null).
 */
js::Value uarts() {
    JSContext *ctx = js::context();

    // the states, copied under the locks of the UARTs
    twin::UartState states[twin::MAX_UARTS];
    int count = twin::uartCount();
    twin::uartStates(states, count);

    // one object each
    JSValue array = JS_NewArray(ctx);

    for (int i = 0; i < count; i++) {
        // its state, its links, its settings
        const twin::UartState *state = &states[i];
        const hal::serial::Settings *settings = &state->settings;
        JSValue uart = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, uart, "number", JS_NewInt32(ctx, i));
        JS_SetPropertyStr(ctx, uart, "link", JS_NewBool(ctx, state->link));
        JS_SetPropertyStr(ctx, uart, "open", JS_NewBool(ctx, state->open));
        JS_SetPropertyStr(ctx, uart, "tcp", tcpValue(ctx, &state->tcp));
        JS_SetPropertyStr(ctx, uart, "serial", serialValue(ctx, &state->serial));
        JS_SetPropertyStr(ctx, uart, "baudRate", JS_NewInt32(ctx, settings->baudRate));
        JS_SetPropertyStr(ctx, uart, "dataBits", JS_NewInt32(ctx, settings->dataBits));
        JS_SetPropertyStr(ctx, uart, "parity", JS_NewString(ctx, parityName(settings->parity)));
        JS_SetPropertyStr(ctx, uart, "stopBits", JS_NewInt32(ctx, settings->stopBits));
        JS_SetPropertyStr(ctx, uart, "flowControl", JS_NewBool(ctx, settings->flowControl));
        JS_SetPropertyStr(ctx, uart, "tx", pinValue(ctx, settings->tx));
        JS_SetPropertyStr(ctx, uart, "rx", pinValue(ctx, settings->rx));
        JS_SetPropertyStr(ctx, uart, "rts", pinValue(ctx, settings->rts));
        JS_SetPropertyStr(ctx, uart, "cts", pinValue(ctx, settings->cts));

        // into the array
        JS_SetPropertyUint32(ctx, array, (uint32_t)i, uart);
    }

    return js::Value(ctx, array);
}

// The JS array of records a trace fills (uartTraffic, i2cTrace, spiTrace).
struct TrafficList {
    JSValue  array;                 // owned by the function that fills it
    uint32_t count;                 // records in it
};

/**
 * A record number the page gives (a uint32_t); anything else: 0, from the
 * first record.
 */
uint32_t recordNumber(double after) {
    bool valid = after >= 0 && after <= 4294967295.0;
    return valid ? (uint32_t)after : 0;
}

/**
 * The answer of a trace: { sequence, records } ('newest': the number of the
 * newest record; the array of 'list' goes into it).
 */
js::Value traceAnswer(JSContext *ctx, uint32_t newest, const TrafficList *list) {
    JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "sequence", JS_NewUint32(ctx, newest));
    JS_SetPropertyStr(ctx, result, "records", list->array);
    return js::Value(ctx, result);
}

/**
 * Appends a record of the traffic to the TrafficList 'context'.
 */
void addRecord(void *context, uint32_t sequence, twin::UartSource source, const uint8_t *bytes, size_t size) {
    TrafficList *list = (TrafficList *)context;
    JSContext *ctx = js::context();

    // who wrote it
    const char *sourceName = "tcp";
    if (source == twin::UartSource::program) {
        sourceName = "program";
    } else if (source == twin::UartSource::page) {
        sourceName = "page";
    } else if (source == twin::UartSource::serial) {
        sourceName = "serial";
    }

    // { sequence, source, bytes }
    js::Buffer copy = js::Buffer::copy(bytes, size);
    JSValue record = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, record, "sequence", JS_NewUint32(ctx, sequence));
    JS_SetPropertyStr(ctx, record, "source", JS_NewString(ctx, sourceName));
    JS_SetPropertyStr(ctx, record, "bytes", copy.value().dup());
    JS_SetPropertyUint32(ctx, list->array, list->count++, record);
}

/**
 * JS uartTraffic(uart, after): { sequence, records } — the records of the
 * UART numbered after 'after', each { sequence, source: "program" | "page" |
 * "tcp" | "serial", bytes }; sequence is the number of its newest record.
 */
js::Value uartTraffic(js::Range<int, 0, twin::MAX_UARTS - 1> uart, double after) {
    JSContext *ctx = js::context();

    // the records
    TrafficList list = { JS_NewArray(ctx), 0 };
    uint32_t newest = twin::uartTraffic((int)uart, recordNumber(after), &addRecord, &list);
    return traceAnswer(ctx, newest, &list);
}

/**
 * JS i2cBuses(): one object per bus, { bus, open, sda, scl, frequencies }
 * (sda, scl null when closed; frequencies: of the devices on it, in Hz).
 */
js::Value i2cBuses() {
    JSContext *ctx = js::context();

    // the states, copied under the lock of the buses
    twin::I2cBusState states[twin::I2C_MAX_BUSES];
    twin::i2cBusStates(states);

    // one object each
    JSValue array = JS_NewArray(ctx);

    for (int i = 0; i < twin::i2cBusCount(); i++) {
        // the bus, its pins when open
        const twin::I2cBusState *state = &states[i];
        JSValue bus = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, bus, "bus", JS_NewInt32(ctx, i));
        JS_SetPropertyStr(ctx, bus, "open", JS_NewBool(ctx, state->open));
        JS_SetPropertyStr(ctx, bus, "sda", state->open ? JS_NewInt32(ctx, state->sda) : JS_NULL);
        JS_SetPropertyStr(ctx, bus, "scl", state->open ? JS_NewInt32(ctx, state->scl) : JS_NULL);

        // the frequencies of its devices
        JSValue frequencies = JS_NewArray(ctx);

        for (int k = 0; k < state->frequencyCount; k++) {
            JS_SetPropertyUint32(ctx, frequencies, (uint32_t)k, JS_NewUint32(ctx, state->frequencies[k]));
        }

        JS_SetPropertyStr(ctx, bus, "frequencies", frequencies);

        // into the array
        JS_SetPropertyUint32(ctx, array, (uint32_t)i, bus);
    }

    return js::Value(ctx, array);
}

/**
 * The name of a hal::i2c::Status as a number, for the page.
 */
const char *i2cStatusName(int status) {
    switch ((hal::i2c::Status)status) {
        case hal::i2c::Status::ok: {
            return "ok";
        }
        case hal::i2c::Status::noAck: {
            return "nack";
        }
        case hal::i2c::Status::timeout: {
            return "timeout";
        }
        case hal::i2c::Status::failed: {
            return "failed";
        }
    }

    return "failed";
}

/**
 * Adds a record of the I2C trace to the array of a TrafficList (lock of the
 * trace held: no JS but building values).
 */
void addI2cRecord(void *context, const twin::I2cRecord *record) {
    TrafficList *list = (TrafficList *)context;
    JSContext *ctx = js::context();

    // the bytes kept: what was written, what came back (ok only)
    size_t writeKept = record->writeSize < twin::I2C_TRACE_BYTES ? record->writeSize : twin::I2C_TRACE_BYTES;
    size_t readKept = record->readSize < twin::I2C_TRACE_BYTES ? record->readSize : twin::I2C_TRACE_BYTES;
    bool answered = record->status == (int)hal::i2c::Status::ok;
    js::Buffer written = js::Buffer::copy(record->written, writeKept);
    js::Buffer read = js::Buffer::copy(record->read, answered ? readKept : 0);

    // { sequence, time, bus, address, status, writeSize, readSize, written, read }
    JSValue item = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, item, "sequence", JS_NewUint32(ctx, record->sequence));
    JS_SetPropertyStr(ctx, item, "time", JS_NewFloat64(ctx, (double)record->timeMs));
    JS_SetPropertyStr(ctx, item, "bus", JS_NewInt32(ctx, record->bus));
    JS_SetPropertyStr(ctx, item, "address", JS_NewInt32(ctx, record->address));
    JS_SetPropertyStr(ctx, item, "status", JS_NewString(ctx, i2cStatusName(record->status)));
    JS_SetPropertyStr(ctx, item, "frequency", JS_NewUint32(ctx, record->frequencyHz));
    JS_SetPropertyStr(ctx, item, "writeSize", JS_NewUint32(ctx, (uint32_t)record->writeSize));
    JS_SetPropertyStr(ctx, item, "readSize", JS_NewUint32(ctx, (uint32_t)record->readSize));
    JS_SetPropertyStr(ctx, item, "written", written.value().dup());
    JS_SetPropertyStr(ctx, item, "read", read.value().dup());
    JS_SetPropertyUint32(ctx, list->array, list->count++, item);
}

/**
 * JS i2cTrace(after): { sequence, records } — the transfers numbered after
 * 'after' (every bus), each { sequence, time (ms), bus, address, status:
 * "ok" | "nack" | "timeout" | "failed", frequency (Hz; 0: a probe),
 * writeSize, readSize, written, read (the first bytes) }; sequence is the
 * number of the newest.
 */
js::Value i2cTrace(double after) {
    JSContext *ctx = js::context();

    // the records
    TrafficList list = { JS_NewArray(ctx), 0 };
    uint32_t newest = twin::i2cTrace(recordNumber(after), &addI2cRecord, &list);
    return traceAnswer(ctx, newest, &list);
}

/**
 * A pin of an SPI bus or device for the page: its number, or null when
 * there is none.
 */
JSValue spiPinValue(JSContext *ctx, int pin) {
    return pin < 0 ? JS_NULL : JS_NewInt32(ctx, pin);
}

/**
 * JS spiBuses(): one object per controller of the board, { port, open,
 * sclk, mosi, miso, devices: [{ cs, dc, frequency, mode, bitOrder }] }
 * (pins null when closed or not wired; frequency: what the hardware makes,
 * in Hz).
 */
js::Value spiBuses() {
    JSContext *ctx = js::context();

    // the states, copied under the lock of the buses
    twin::SpiBusState states[twin::SPI_MAX_PORTS];
    int count = twin::spiBusStates(states);

    // one object each
    JSValue array = JS_NewArray(ctx);

    for (int i = 0; i < count; i++) {
        // the bus, its pins when open
        const twin::SpiBusState *state = &states[i];
        JSValue bus = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, bus, "port", JS_NewInt32(ctx, state->port));
        JS_SetPropertyStr(ctx, bus, "open", JS_NewBool(ctx, state->open));
        JS_SetPropertyStr(ctx, bus, "sclk", spiPinValue(ctx, state->open ? state->sclk : -1));
        JS_SetPropertyStr(ctx, bus, "mosi", spiPinValue(ctx, state->open ? state->mosi : -1));
        JS_SetPropertyStr(ctx, bus, "miso", spiPinValue(ctx, state->open ? state->miso : -1));

        // its devices
        JSValue devices = JS_NewArray(ctx);

        for (int k = 0; k < state->deviceCount; k++) {
            const twin::SpiDeviceState *shown = &state->devices[k];
            JSValue device = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, device, "cs", spiPinValue(ctx, shown->cs));
            JS_SetPropertyStr(ctx, device, "dc", spiPinValue(ctx, shown->dc));
            JS_SetPropertyStr(ctx, device, "frequency", JS_NewUint32(ctx, shown->frequencyHz));
            JS_SetPropertyStr(ctx, device, "mode", JS_NewInt32(ctx, shown->mode));
            JS_SetPropertyStr(ctx, device, "bitOrder", JS_NewString(ctx, shown->lsbFirst ? "lsb" : "msb"));
            JS_SetPropertyUint32(ctx, devices, (uint32_t)k, device);
        }

        JS_SetPropertyStr(ctx, bus, "devices", devices);

        // into the array
        JS_SetPropertyUint32(ctx, array, (uint32_t)i, bus);
    }

    return js::Value(ctx, array);
}

/**
 * The name of a twin::SpiOutcome as a number, for the page.
 */
const char *spiOutcomeName(int outcome) {
    switch ((twin::SpiOutcome)outcome) {
        case twin::SpiOutcome::answered: {
            return "answered";
        }
        case twin::SpiOutcome::nobody: {
            return "nobody";
        }
        case twin::SpiOutcome::timeout: {
            return "timeout";
        }
    }

    return "nobody";
}

/**
 * A segment of the SPI trace for the page: { kind, dc, size, delayUs,
 * written, read } (the first bytes; written for write and transfer, read for
 * read and transfer, empty otherwise).
 */
JSValue spiSegmentValue(JSContext *ctx, const twin::SpiSegmentRecord *segment) {
    // the bytes kept, of what it does
    twin::SpiKind kind = (twin::SpiKind)segment->kind;
    size_t kept = segment->size < twin::SPI_TRACE_BYTES ? segment->size : twin::SPI_TRACE_BYTES;
    bool sends = kind == twin::SpiKind::write || kind == twin::SpiKind::transfer;
    bool receives = kind == twin::SpiKind::read || kind == twin::SpiKind::transfer;
    js::Buffer written = js::Buffer::copy(segment->written, sends ? kept : 0);
    js::Buffer read = js::Buffer::copy(segment->read, receives ? kept : 0);

    // the object
    JSValue item = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, item, "kind", JS_NewString(ctx, SPI_KIND_NAMES[segment->kind & 3]));
    JS_SetPropertyStr(ctx, item, "dc", JS_NewInt32(ctx, segment->dc));
    JS_SetPropertyStr(ctx, item, "size", JS_NewUint32(ctx, segment->size));
    JS_SetPropertyStr(ctx, item, "delayUs", JS_NewUint32(ctx, segment->delayUs));
    JS_SetPropertyStr(ctx, item, "written", written.value().dup());
    JS_SetPropertyStr(ctx, item, "read", read.value().dup());
    return item;
}

/**
 * Adds a record of the SPI trace to the array of a TrafficList (lock of the
 * trace held: no JS but building values).
 */
void addSpiRecord(void *context, const twin::SpiRecord *record) {
    TrafficList *list = (TrafficList *)context;
    JSContext *ctx = js::context();

    // the first segments
    JSValue segments = JS_NewArray(ctx);
    uint32_t keptMax = (uint32_t)twin::SPI_TRACE_SEGMENTS;
    uint32_t kept = record->segmentCount < keptMax ? record->segmentCount : keptMax;

    for (uint32_t i = 0; i < kept; i++) {
        JS_SetPropertyUint32(ctx, segments, i, spiSegmentValue(ctx, &record->segments[i]));
    }

    // { sequence, time, port, cs, dc, frequency, mode, bitOrder, outcome, segmentCount, segments }
    JSValue item = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, item, "sequence", JS_NewUint32(ctx, record->sequence));
    JS_SetPropertyStr(ctx, item, "time", JS_NewFloat64(ctx, (double)record->timeUs / 1000.0));
    JS_SetPropertyStr(ctx, item, "port", JS_NewInt32(ctx, record->port));
    JS_SetPropertyStr(ctx, item, "cs", spiPinValue(ctx, record->cs));
    JS_SetPropertyStr(ctx, item, "dc", spiPinValue(ctx, record->dc));
    JS_SetPropertyStr(ctx, item, "frequency", JS_NewUint32(ctx, record->frequencyHz));
    JS_SetPropertyStr(ctx, item, "mode", JS_NewInt32(ctx, record->mode));
    JS_SetPropertyStr(ctx, item, "bitOrder", JS_NewString(ctx, record->lsbFirst ? "lsb" : "msb"));
    JS_SetPropertyStr(ctx, item, "outcome", JS_NewString(ctx, spiOutcomeName(record->outcome)));
    JS_SetPropertyStr(ctx, item, "segmentCount", JS_NewUint32(ctx, record->segmentCount));
    JS_SetPropertyStr(ctx, item, "segments", segments);
    JS_SetPropertyUint32(ctx, list->array, list->count++, item);
}

/**
 * JS spiTrace(after): { sequence, records } — the transactions numbered
 * after 'after' (every bus), each { sequence, time (ms), port, cs, dc (null:
 * none), frequency (Hz), mode, bitOrder, outcome: "answered" | "nobody" |
 * "timeout", segmentCount, segments: [{ kind, dc, size, delayUs, written,
 * read }] (the first 8, their first 16 bytes) }; sequence is the number of
 * the newest.
 */
js::Value spiTrace(double after) {
    JSContext *ctx = js::context();

    // the records
    TrafficList list = { JS_NewArray(ctx), 0 };
    uint32_t newest = twin::spiTrace(recordNumber(after), &addSpiRecord, &list);
    return traceAnswer(ctx, newest, &list);
}

// What scope() builds while scopeRead visits the pins.
struct ScopeResult {
    JSValue  levels;                     // the level of each pin now
    JSValue  millivolts;                 // the voltage of each pin now
    JSValue  pwm;                        // the PWM outputs now: one object each
    uint32_t pwmCount;                   // entries of pwm
    JSValue  changes;                    // the pins that changed: one object each
    uint32_t changeCount;                // entries of changes
};

/**
 * Appends a PWM change to a flat array [time, frequency, duty, invert, ...]
 * ('count' entries in it so far).
 */
void addPwmChange(JSContext *ctx, JSValue array, uint32_t count, const twin::ScopeRecord *record) {
    uint32_t slot = count * 4;
    JS_SetPropertyUint32(ctx, array, slot, JS_NewFloat64(ctx, (double)record->timeUs));
    JS_SetPropertyUint32(ctx, array, slot + 1, JS_NewFloat64(ctx, record->pwmFrequency));
    JS_SetPropertyUint32(ctx, array, slot + 2, JS_NewFloat64(ctx, record->pwmDuty));
    JS_SetPropertyUint32(ctx, array, slot + 3, JS_NewInt32(ctx, record->pwmInvert ? 1 : 0));
}

/**
 * Adds a pin to a ScopeResult: its state now (level, PWM) and, when it
 * changed, its records as two flat arrays: the changes of level [time,
 * level, millivolts, ...], those of its PWM [time, frequency, duty, invert,
 * ...].
 */
void addScopePin(void *context, int pin, const twin::ScopeChanges *changes, const twin::ScopeRecord *now,
                 const twin::ScopeRecord *pwmNow) {
    ScopeResult *result = (ScopeResult *)context;
    JSContext *ctx = js::context();

    // its state now: level, voltage, its PWM when one runs
    JS_SetPropertyUint32(ctx, result->levels, (uint32_t)pin, JS_NewInt32(ctx, now->level));
    JS_SetPropertyUint32(ctx, result->millivolts, (uint32_t)pin, JS_NewInt32(ctx, now->millivolts));
    if (pwmNow->pwmFrequency > 0) {
        JSValue running = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, running, "pin", JS_NewInt32(ctx, pin));
        JS_SetPropertyStr(ctx, running, "since", JS_NewFloat64(ctx, (double)pwmNow->timeUs));
        JS_SetPropertyStr(ctx, running, "frequency", JS_NewFloat64(ctx, pwmNow->pwmFrequency));
        JS_SetPropertyStr(ctx, running, "duty", JS_NewFloat64(ctx, pwmNow->pwmDuty));
        JS_SetPropertyStr(ctx, running, "invert", JS_NewBool(ctx, pwmNow->pwmInvert));
        JS_SetPropertyUint32(ctx, result->pwm, result->pwmCount++, running);
    }

    // nothing more when it did not change
    bool changed = changes->count > 0 || changes->dropped > 0;
    if (!changed) {
        return;
    }

    // its records: the changes of level, three numbers each, those of its
    // PWM, four numbers each
    JSValue records = JS_NewArray(ctx);
    JSValue pwm = JS_NewArray(ctx);
    uint32_t levelCount = 0;
    uint32_t pwmCount = 0;

    for (int i = 0; i < changes->count; i++) {
        const twin::ScopeRecord *record = &changes->records[i];
        if (record->pwm) {
            addPwmChange(ctx, pwm, pwmCount++, record);
            continue;
        }

        // a change of level: [time, level, millivolts]
        uint32_t slot = levelCount++ * 3;
        JS_SetPropertyUint32(ctx, records, slot, JS_NewFloat64(ctx, (double)record->timeUs));
        JS_SetPropertyUint32(ctx, records, slot + 1, JS_NewInt32(ctx, record->level));
        JS_SetPropertyUint32(ctx, records, slot + 2, JS_NewInt32(ctx, record->millivolts));
    }

    // { pin, records, pwm, dropped, droppedUntil }
    JSValue item = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, item, "pin", JS_NewInt32(ctx, pin));
    JS_SetPropertyStr(ctx, item, "records", records);
    JS_SetPropertyStr(ctx, item, "pwm", pwm);
    JS_SetPropertyStr(ctx, item, "dropped", JS_NewUint32(ctx, changes->dropped));
    JS_SetPropertyStr(ctx, item, "droppedUntil", JS_NewFloat64(ctx, (double)changes->droppedUntilUs));
    JS_SetPropertyUint32(ctx, result->changes, result->changeCount++, item);
}

/**
 * A JS array of numbers from 'count' unsigned values.
 */
JSValue numberArray(JSContext *ctx, const uint32_t *values, int count) {
    JSValue array = JS_NewArray(ctx);

    for (int i = 0; i < count; i++) {
        JS_SetPropertyUint32(ctx, array, (uint32_t)i, JS_NewUint32(ctx, values[i]));
    }

    return array;
}

/**
 * Appends an RMT send to the TrafficList 'context' (its array and count):
 * { pin, time, resolution, pulses: [ticks, level, ...] } for a send of
 * pulses; { pin, time, resolution, bytes: [...], bit0: [high, low], bit1:
 * [high, low], reset } for a send of bytes.
 */
void addTrain(void *context, const twin::ScopeTrain *train) {
    TrafficList *list = (TrafficList *)context;
    JSContext *ctx = js::context();

    // where, when, at which resolution
    JSValue item = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, item, "pin", JS_NewInt32(ctx, train->pin));
    JS_SetPropertyStr(ctx, item, "time", JS_NewFloat64(ctx, (double)train->timeUs));
    JS_SetPropertyStr(ctx, item, "resolution", JS_NewUint32(ctx, train->resolutionHz));

    // a send of bytes: the bytes and the timing of their bits
    if (train->bytes) {
        JSValue bytes = JS_NewArray(ctx);

        for (size_t i = 0; i < train->size; i++) {
            JS_SetPropertyUint32(ctx, bytes, (uint32_t)i, JS_NewInt32(ctx, train->data[i]));
        }

        uint32_t bit0[2] = { train->bit0.high, train->bit0.low };
        uint32_t bit1[2] = { train->bit1.high, train->bit1.low };
        JS_SetPropertyStr(ctx, item, "bytes", bytes);
        JS_SetPropertyStr(ctx, item, "bit0", numberArray(ctx, bit0, 2));
        JS_SetPropertyStr(ctx, item, "bit1", numberArray(ctx, bit1, 2));
        JS_SetPropertyStr(ctx, item, "reset", JS_NewUint32(ctx, train->resetTicks));
    }

    // a send of pulses: ticks and level of each (packed 5 bytes each:
    // ticks u32 little endian, then the level)
    if (!train->bytes) {
        JSValue pulses = JS_NewArray(ctx);
        size_t count = train->size / 5;

        for (size_t i = 0; i < count; i++) {
            const uint8_t *entry = train->data + i * 5;
            uint32_t ticks = readU32(entry);
            JS_SetPropertyUint32(ctx, pulses, (uint32_t)(i * 2), JS_NewUint32(ctx, ticks));
            JS_SetPropertyUint32(ctx, pulses, (uint32_t)(i * 2 + 1), JS_NewInt32(ctx, entry[4]));
        }

        JS_SetPropertyStr(ctx, item, "pulses", pulses);
    }

    // appended
    JS_SetPropertyUint32(ctx, list->array, list->count++, item);
}

/**
 * JS scope(): what the pins did since the last call (one caller: the page's
 * server), { now, levels, millivolts, pwm, rmt, changes: [{ pin, records,
 * pwm, dropped, droppedUntil }] }: times in µs since the twin started;
 * levels and millivolts the state of every pin now; pwm the PWM outputs
 * running now, [{ pin, since (the start of their first period), frequency,
 * duty, invert }]; rmt the RMT sends since the last call (addTrain); records
 * [time, level, millivolts, ...] the first changes of level of a pin, pwm
 * [time, frequency (0: stopped), duty, invert (0 or 1), ...] those of its
 * PWM; dropped the changes after them, only counted, the last at
 * droppedUntil.
 */
js::Value scope() {
    JSContext *ctx = js::context();

    // every pin, then the RMT sends
    ScopeResult result = { JS_NewArray(ctx), JS_NewArray(ctx), JS_NewArray(ctx), 0, JS_NewArray(ctx), 0 };
    int64_t nowUs = twin::scopeRead(twin::pinCount(), &addScopePin, &result);
    TrafficList trains = { JS_NewArray(ctx), 0 };
    twin::scopeReadTrains(&addTrain, &trains);

    // { now, levels, millivolts, pwm, rmt, changes }
    JSValue value = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, value, "now", JS_NewFloat64(ctx, (double)nowUs));
    JS_SetPropertyStr(ctx, value, "levels", result.levels);
    JS_SetPropertyStr(ctx, value, "millivolts", result.millivolts);
    JS_SetPropertyStr(ctx, value, "pwm", result.pwm);
    JS_SetPropertyStr(ctx, value, "rmt", trains.array);
    JS_SetPropertyStr(ctx, value, "changes", result.changes);
    return js::Value(ctx, value);
}

/**
 * JS uartSend(uart, bytes): the page sends bytes to the program; false if
 * the program does not have the UART open.
 */
bool uartSend(js::Range<int, 0, twin::MAX_UARTS - 1> uart, js::Bytes bytes) {
    return twin::uartReceive((int)uart, twin::UartSource::page, bytes.data(), bytes.size());
}

/**
 * JS uartSerial(uart, port, connect, realSpeed): the page wires a UART to the
 * PC serial port 'port', or not, and chooses the speed (kept in twin.json
 * unless the wiring is fixed). Applied within 50 ms.
 */
void uartSerial(js::Range<int, 0, twin::MAX_UARTS - 1> uart, js::Str port, bool connect, bool realSpeed) {
    twin::serialRequest((int)uart, port.data(), connect, realSpeed);
}

// The JS array serialPorts() fills.
struct PortList {
    JSValue  array;                 // owned by serialPorts()
    uint32_t count;                 // names in it
};

/**
 * Appends the name of a PC serial port to the PortList 'context'.
 */
void addPortName(void *context, const char *name, int) {
    PortList *list = (PortList *)context;
    JSContext *ctx = js::context();
    JS_SetPropertyUint32(ctx, list->array, list->count++, JS_NewString(ctx, name));
}

/**
 * JS serialPorts(): the names of the PC's serial ports (["COM3", "COM5"]).
 */
js::Value serialPorts() {
    JSContext *ctx = js::context();

    // filled by addPortName, one name per port
    PortList list = { JS_NewArray(ctx), 0 };
    twin::serialPorts(&addPortName, &list);
    return js::Value(ctx, list.array);
}

/**
 * JS usb(): the USB device, { started, manufacturer, product, serialNumber,
 * vendorId, productId, serials, functions: [{ tcp }] } (the descriptors of
 * the last start; serials: functions of the started device, 0 when
 * stopped; one entry per possible function, see tcpValue).
 */
js::Value usb() {
    JSContext *ctx = js::context();

    // the state, copied under the locks
    twin::UsbState state;
    twin::usbState(&state);
    const hal::usb::Descriptors *descriptors = &state.descriptors;

    // the device
    JSValue device = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, device, "started", JS_NewBool(ctx, state.started));
    JS_SetPropertyStr(ctx, device, "manufacturer", JS_NewString(ctx, descriptors->manufacturer));
    JS_SetPropertyStr(ctx, device, "product", JS_NewString(ctx, descriptors->product));
    JS_SetPropertyStr(ctx, device, "serialNumber", JS_NewString(ctx, descriptors->serialNumber));
    JS_SetPropertyStr(ctx, device, "vendorId", JS_NewInt32(ctx, descriptors->vendorId));
    JS_SetPropertyStr(ctx, device, "productId", JS_NewInt32(ctx, descriptors->productId));
    JS_SetPropertyStr(ctx, device, "serials", JS_NewInt32(ctx, state.serials));

    // its functions
    JSValue functions = JS_NewArray(ctx);

    for (int i = 0; i < hal::usb::MAX_SERIALS; i++) {
        // { tcp }
        JSValue function = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, function, "tcp", tcpValue(ctx, &state.tcp[i]));
        JS_SetPropertyUint32(ctx, functions, (uint32_t)i, function);
    }

    JS_SetPropertyStr(ctx, device, "functions", functions);
    return js::Value(ctx, device);
}

/**
 * JS tcpListen(key, port, listen): the page chooses the port of the TCP
 * link 'key' ("uart1", "usb0") and turns its listening on or off; applied
 * by the twin within 10 ms. False if there is no such link.
 */
bool tcpListen(js::Str key, js::Range<int, 0, 65535> port, bool listen) {
    // the link of that key, if any
    twin::TcpLink *link = twin::findTcpLink(key.data());
    if (link == nullptr) {
        return false;
    }

    // asked; the "twin tcp" thread applies it
    link->request((int)port, listen);
    return true;
}

/**
 * JS uiArchive(): the web page of the twin, a zip archive with stored
 * entries (Uint8Array, a copy of what the executable embeds).
 */
js::Buffer uiArchive() {
    size_t size = 0;
    const uint8_t *archive = twin::uiArchive(&size);
    return js::Buffer::copy(archive, size);
}

} // namespace

/**
 * Module "qjsx:twinboard".
 */
JS_MODULE(twinboard, module) {
    JS_FUNCTION(module, board);
    JS_FUNCTION(module, pins);
    JS_FUNCTION(module, force);
    JS_FUNCTION(module, reset);
    JS_FUNCTION(module, pinDrive);
    JS_FUNCTION(module, pinPull);
    JS_FUNCTION(module, pinWatch);
    JS_FUNCTION(module, pinVoltage);
    JS_FUNCTION(module, i2cAttach);
    JS_FUNCTION(module, i2cAnswer);
    JS_FUNCTION(module, spiAttach);
    JS_FUNCTION(module, spiAnswer);
    JS_FUNCTION(module, screenStart);
    JS_FUNCTION(module, screenPixels);
    JS_FUNCTION(module, ready);
    JS_FUNCTION(module, uarts);
    JS_FUNCTION(module, uartTraffic);
    JS_FUNCTION(module, uartSend);
    JS_FUNCTION(module, uartSerial);
    JS_FUNCTION(module, serialPorts);
    JS_FUNCTION(module, i2cBuses);
    JS_FUNCTION(module, i2cTrace);
    JS_FUNCTION(module, spiBuses);
    JS_FUNCTION(module, spiTrace);
    JS_FUNCTION(module, scope);
    JS_FUNCTION(module, usb);
    JS_FUNCTION(module, tcpListen);
    JS_FUNCTION(module, uiArchive);
    JS_ADD_CLASS(module, Bridge);
}
