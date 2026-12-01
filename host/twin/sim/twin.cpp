/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The digital twin (see twin.h): the board description, the pins and the
// simulated hal::gpio.
#include "twin.h"
#include "hal_gpio.h"
#include "files.h"
#include "memory.h"
#include "platform.h"

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "quickjs.h"

namespace twin {

namespace {

const int MAX_PINS = 64;           // pins the twin can have
const int MAX_NATIVES = 16;        // native modules a board may list

// A simulated pin (under stateLock).
struct Pin {
    PinState                  state;         // what the page reads
    bool                      watched;       // hal::gpio::watch() is in force
    bool                      partWatched;   // a component watches it (bridge events)
    hal::gpio::ChangeHandler *handler;       // called when its level changes (watched)
    uint8_t                   latch;         // what an output or open drain drives
    int64_t                   pwmStartUs;    // when its PWM got its frequency, duty cycle (scopeNowUs)
    int                       dacMv;         // the voltage its DAC drives, in mV (state.dac)
};

// What a change of a pin calls once the lock is released.
struct Change {
    hal::gpio::ChangeHandler *handler;       // the program's handler; nullptr: none
    bool                      tellParts;     // post a pinChange to the bridge
    int                       level;         // the new level
};

// The board (written by load() before any thread uses it).
bool loaded = false;                 // load() succeeded
char *boardText = nullptr;           // the JSON file, owned
char *nameText = nullptr;            // name of the board, owned
char *chipText = nullptr;            // chip of the board, owned
char *platformText = nullptr;        // process.platform, owned
int pins = 0;                        // pin count
int uarts = 0;                       // UARTs of the board ("uarts")
int linkUart = -1;                   // the UART of the agent's link on the real board; -1: none

// The analog inputs of the board ("adc" of the description).
const int MAX_SPANS = 8;             // ranges of the converter a board may list
bool analogPins[MAX_PINS];           // the pins with an analog input
int converterBits = 12;              // "adc.bits"
int spans[MAX_SPANS];                // "adc.spans": readable ranges in mV, from the smallest
int spanCount = 0;                   // entries of spans
int vrefMv = 3300;                   // "adc.vref" in mV: the level 1 of a pin
char *nativeNames[MAX_NATIVES];      // owned strings
int nativeNameCount = 0;             // entries of nativeNames

// The state of the pins.
Pin pinTable[MAX_PINS];              // stateLock
platform::Mutex stateLock;           // pinTable

/**
 * The pull of a pin as a level: the program's (up or down), else a
 * component's; 0 when nothing pulls it. stateLock held.
 */
uint8_t pullLevel(const Pin *pin) {
    // the program's pull, when it configured one
    bool programPulls = pin->state.configured && pin->state.pull != (uint8_t)hal::gpio::Pull::none;
    if (programPulls) {
        return pin->state.pull == (uint8_t)hal::gpio::Pull::up ? 1 : 0;
    }

    // else a component's; floating reads 0
    return pin->state.partPull == (uint8_t)hal::gpio::Pull::up ? 1 : 0;
}

/**
 * The level of the square signal of a PWM pin at 'nowUs': each period
 * starts active for its duty cycle (high, low when inverted). Before the
 * start of its setting (a new duty cycle waits for the next period,
 * pwmDrive), the periods are counted back from it: the new duty cycle on
 * the same phase. stateLock held.
 */
uint8_t pwmLevel(const Pin *pin, int64_t nowUs) {
    const PinState *state = &pin->state;
    uint8_t active = state->pwmInvert ? 0 : 1;
    uint8_t idle = (uint8_t)(active ^ 1);

    // always active, never active
    if (state->pwmDuty >= 1.0) {
        return active;
    }

    if (state->pwmDuty <= 0.0 || state->pwmFrequency <= 0.0) {
        return idle;
    }

    // where the instant falls in its period (fmod keeps the sign: a time
    // before the start is brought into the period)
    double periodUs = 1000000.0 / state->pwmFrequency;
    double elapsedUs = (double)(nowUs - pin->pwmStartUs);
    double intoPeriodUs = fmod(elapsedUs, periodUs);
    if (intoPeriodUs < 0) {
        intoPeriodUs += periodUs;
    }

    // active for the duty cycle at the start of the period
    bool inActiveShare = intoPeriodUs / periodUs < state->pwmDuty;
    return inActiveShare ? active : idle;
}

/**
 * The level of a pin from what drives it, in the order of twin.h; marks a
 * conflict between the program and a component. stateLock held.
 */
uint8_t computeLevel(Pin *pin) {
    // what the program drives: a DAC output (1 from half of vref up), a PWM
    // output, a push-pull output, or an open drain at 0
    bool output = pin->state.configured && pin->state.mode == (uint8_t)hal::gpio::Mode::output;
    bool openDrain = pin->state.configured && pin->state.mode == (uint8_t)hal::gpio::Mode::openDrain;
    int programLevel = -1;
    if (pin->state.dac) {
        bool high = pin->dacMv * 2 >= vrefMv;
        programLevel = high ? 1 : 0;
    } else if (pin->state.pwm) {
        programLevel = pwmLevel(pin, scopeNowUs());
    } else if (output) {
        programLevel = pin->latch;
    } else if (openDrain && pin->latch == 0) {
        programLevel = 0;
    }

    // a component driving the other level: a short on a real board
    int partLevel = pin->state.partDrive;
    bool bothDrive = programLevel >= 0 && partLevel >= 0;
    pin->state.conflict = bothDrive && programLevel != partLevel;

    // the program, then the page, then a component, then the pulls
    if (programLevel >= 0) {
        return (uint8_t)programLevel;
    }

    if (pin->state.forced >= 0) {
        return (uint8_t)pin->state.forced;
    }

    if (partLevel >= 0) {
        return (uint8_t)partLevel;
    }

    return pullLevel(pin);
}

/**
 * The voltage on a pin in mV: what the program's DAC drives, else what a
 * component sets, else its level times vref. stateLock held.
 */
int voltageOf(const Pin *pin) {
    // the program's DAC first, as its levels win over a component's
    const PinState *state = &pin->state;
    if (state->dac) {
        return pin->dacMv;
    }

    // a component's voltage, else the level's
    bool setByPart = state->voltageMv >= 0;
    return setByPart ? state->voltageMv : state->level * vrefMv;
}

/**
 * Computes the level of pin 'index' again after a change; returns what to
 * call once the lock is released (the program's handler of a watched pin,
 * the components watching it), when the level changed. A change goes to
 * the analyzer, unless a PWM drives the pin (the analyzer has its changes,
 * pwmDrive). stateLock held.
 */
Change update(int index) {
    // the level again
    Pin *pin = &pinTable[index];
    uint8_t previous = pin->state.level;
    pin->state.level = computeLevel(pin);

    // changed: who to tell, and the analyzer (not for a PWM pin)
    bool changed = pin->state.level != previous;
    Change change = { nullptr, false, pin->state.level };
    if (changed) {
        change.handler = pin->watched ? pin->handler : nullptr;
        change.tellParts = pin->partWatched;
        if (!pin->state.pwm) {
            scopeRecord(index, pin->state.level, voltageOf(pin));
        }
    }

    return change;
}

/**
 * The DAC of pin 'index' drives 'millivolts' ('driven'), or not any more;
 * its level computed again. The analyzer gets the new voltage: from
 * update() when the level changed, else here (not under a PWM: its changes
 * are recorded instead). Returns what update() returned. stateLock held.
 */
Change setDacOutput(int index, bool driven, int millivolts) {
    // the voltage and level before
    Pin *pin = &pinTable[index];
    int previousMv = voltageOf(pin);
    uint8_t previousLevel = pin->state.level;

    // the DAC's, then the level again
    pin->state.dac = driven;
    pin->dacMv = driven ? millivolts : 0;
    Change change = update(index);

    // a new voltage on the same level: update() did not record it
    int nowMv = voltageOf(pin);
    bool levelKept = pin->state.level == previousLevel;
    bool voltageChanged = nowMv != previousMv;
    if (levelKept && voltageChanged && !pin->state.pwm) {
        scopeRecord(index, pin->state.level, nowMv);
    }

    return change;
}

/**
 * Calls what update() returned: the program's handler, the bridge (lock
 * released).
 */
void notify(Change change, int pin) {
    // the program's handler, on this thread
    if (change.handler != nullptr) {
        change.handler(pin, change.level);
    }

    // the components, through the bridge
    if (change.tellParts) {
        uint8_t level = (uint8_t)change.level;
        bridgePost(BridgeEvent::pinChange, pin, &level, 1);
    }
}

/**
 * Copies a JS string property of 'object' (nullptr if missing).
 */
char *copyString(JSContext *ctx, JSValueConst object, const char *name) {
    JSValue value = JS_GetPropertyStr(ctx, object, name);
    const char *text = nullptr;
    if (JS_IsString(value)) {
        text = JS_ToCString(ctx, value);
    }

    char *copy = nullptr;
    if (text != nullptr) {
        copy = memory::copyText(text, strlen(text));
    }

    JS_FreeCString(ctx, text);
    JS_FreeValue(ctx, value);
    return copy;
}

/**
 * Reads "adc" of the description (optional): its pins, bits, spans and
 * vref; false after printing what is wrong.
 */
bool readAdc(JSContext *ctx, JSValueConst description, const char *path) {
    // no "adc": no analog input
    JSValue adc = JS_GetPropertyStr(ctx, description, "adc");
    if (JS_IsUndefined(adc)) {
        return true;
    }

    // the pins, the spans
    int pinList[MAX_PINS];
    int pinListCount = readIntegers(ctx, adc, "pins", 0, pins - 1, pinList, MAX_PINS);
    spanCount = readIntegers(ctx, adc, "spans", 1, 100000, spans, MAX_SPANS);

    // the bits, vref (volts)
    JSValue bitsValue = JS_GetPropertyStr(ctx, adc, "bits");
    JSValue vrefValue = JS_GetPropertyStr(ctx, adc, "vref");
    int32_t bitsRead = 12;
    double vref = 3.3;
    bool bitsValid = true;
    if (!JS_IsUndefined(bitsValue)) {
        bool converted = JS_ToInt32(ctx, &bitsRead, bitsValue) == 0;
        bitsValid = converted && bitsRead >= 8 && bitsRead <= 16;
    }

    bool vrefValid = true;
    if (!JS_IsUndefined(vrefValue)) {
        bool converted = JS_ToFloat64(ctx, &vref, vrefValue) == 0;
        vrefValid = converted && vref > 0 && vref <= 40;
    }

    JS_FreeValue(ctx, bitsValue);
    JS_FreeValue(ctx, vrefValue);
    JS_FreeValue(ctx, adc);

    // all of them right, else what is expected
    bool listsValid = pinListCount >= 0 && spanCount >= 0;
    if (!listsValid || !bitsValid || !vrefValid) {
        fprintf(stderr, "qjsx agent: %s: \"adc\" is { pins: [pin numbers], bits: 8 to 16, spans: [mV], vref: volts }\n",
                path);
        return false;
    }

    // kept
    for (int i = 0; i < pinListCount; i++) {
        analogPins[pinList[i]] = true;
    }

    converterBits = bitsRead;
    vrefMv = (int)(vref * 1000.0 + 0.5);
    return true;
}

/**
 * Reads the parsed description into the board and the pins; false after
 * printing what is wrong.
 */
bool readDescription(JSContext *ctx, JSValueConst description, const char *path) {
    // name, chip, platform and pin count
    nameText = copyString(ctx, description, "name");
    chipText = copyString(ctx, description, "chip");
    platformText = copyString(ctx, description, "platform");
    JSValue pinsValue = JS_GetPropertyStr(ctx, description, "pins");
    int32_t pinValue = 0;
    JS_ToInt32(ctx, &pinValue, pinsValue);
    JS_FreeValue(ctx, pinsValue);
    bool complete = nameText != nullptr && platformText != nullptr;
    bool pinsValid = pinValue >= 1 && pinValue <= MAX_PINS;
    if (!complete || !pinsValid) {
        fprintf(stderr, "qjsx agent: %s: \"name\", \"platform\" and \"pins\" (1 to %d) are required\n", path,
                MAX_PINS);
        return false;
    }

    // no chip: its name
    if (chipText == nullptr) {
        chipText = memory::copyText(nameText, strlen(nameText));
    }

    pins = pinValue;

    // the UARTs, and the one the real board gives to the agent's link
    int32_t uartValue = 0;
    int32_t linkValue = -1;
    JSValue uartsValue = JS_GetPropertyStr(ctx, description, "uarts");
    JSValue linkUartValue = JS_GetPropertyStr(ctx, description, "linkUart");
    bool uartsGiven = !JS_IsUndefined(uartsValue);
    bool linkGiven = !JS_IsUndefined(linkUartValue);
    JS_ToInt32(ctx, &uartValue, uartsValue);
    JS_ToInt32(ctx, &linkValue, linkUartValue);
    JS_FreeValue(ctx, uartsValue);
    JS_FreeValue(ctx, linkUartValue);
    bool uartsValid = !uartsGiven || (uartValue >= 0 && uartValue <= MAX_UARTS);
    bool linkValid = !linkGiven || (linkValue >= 0 && linkValue < uartValue);
    if (!uartsValid || !linkValid) {
        fprintf(stderr, "qjsx agent: %s: \"uarts\" is 0 to %d, \"linkUart\" one of them\n", path, MAX_UARTS);
        return false;
    }

    uarts = uartsGiven ? uartValue : 0;
    linkUart = linkGiven ? linkValue : -1;

    // the native modules of the board
    JSValue nativesValue = JS_GetPropertyStr(ctx, description, "natives");

    for (uint32_t i = 0; JS_IsArray(ctx, nativesValue) && nativeNameCount < MAX_NATIVES; i++) {
        JSValue item = JS_GetPropertyUint32(ctx, nativesValue, i);
        const char *name = nullptr;
        if (JS_IsString(item)) {
            name = JS_ToCString(ctx, item);
        }

        JS_FreeValue(ctx, item);
        if (name == nullptr) {
            break;
        }

        nativeNames[nativeNameCount++] = memory::copyText(name, strlen(name));
        JS_FreeCString(ctx, name);
    }

    // the parts are the components' business (host/twin/js): their models
    // drive and pull the pins
    JS_FreeValue(ctx, nativesValue);

    // the analog inputs and outputs, the PWM outputs, the SPI controllers,
    // the I2C buses and the RMT channels
    return readAdc(ctx, description, path) && dacRead(ctx, description, path) && pwmRead(ctx, description, path) &&
           spiRead(ctx, description, path) && i2cRead(ctx, description, path) && rmtRead(ctx, description, path);
}

} // namespace

/**
 * The integer property 'name' of 'object' into 'out' when it is a whole
 * number from 'low' to 'high'; false otherwise (missing included).
 */
bool readInteger(JSContext *ctx, JSValueConst object, const char *name, int low, int high, int *out) {
    // a number
    JSValue value = JS_GetPropertyStr(ctx, object, name);
    double number = 0;
    bool isNumber = JS_IsNumber(value) && JS_ToFloat64(ctx, &number, value) == 0;
    JS_FreeValue(ctx, value);

    // in range (checked first: a double out of the range of int has no
    // conversion), then whole
    bool inRange = isNumber && number >= low && number <= high;
    bool whole = inRange && number == (double)(int)number;
    if (!whole) {
        return false;
    }

    *out = (int)number;
    return true;
}

/**
 * The integers of the array property 'name' of 'object' into 'out' (at most
 * 'capacity'); the count read, -1 if an item is not an integer from 'low'
 * to 'high'. A missing property reads 0 items.
 */
int readIntegers(JSContext *ctx, JSValueConst object, const char *name, int low, int high, int *out, int capacity) {
    JSValue array = JS_GetPropertyStr(ctx, object, name);
    int count = 0;

    for (uint32_t i = 0; JS_IsArray(ctx, array) && count >= 0; i++) {
        // the next item; the end of the array stops
        JSValue item = JS_GetPropertyUint32(ctx, array, i);
        if (JS_IsUndefined(item)) {
            break;
        }

        // an integer in range, and room for it; else -1
        int32_t value = 0;
        bool isInteger = JS_IsNumber(item) && JS_ToInt32(ctx, &value, item) == 0;
        bool valid = isInteger && value >= low && value <= high;
        JS_FreeValue(ctx, item);
        if (!valid || count >= capacity) {
            count = -1;
        } else {
            out[count++] = value;
        }
    }

    JS_FreeValue(ctx, array);
    return count;
}

/**
 * 1. read the file;
 * 2. parse it with a short-lived QuickJS context;
 * 3. read the board, the natives, the parts;
 * 4. the pins at rest.
 */
bool load(const char *path) {
    // the file
    size_t size = 0;
    uint8_t *text = files::readAll(path, &size);
    if (text == nullptr) {
        fprintf(stderr, "qjsx agent: cannot read the board %s: %s\n", path, strerror(errno));
        return false;
    }

    // kept as a C string, for the page (boardJson)
    boardText = (char *)memory::allocate(size + 1);
    memcpy(boardText, text, size);
    boardText[size] = 0;
    memory::release(text);

    // parse it
    JSRuntime *runtime = JS_NewRuntime();
    JSContext *ctx = JS_NewContext(runtime);
    JSValue description = JS_ParseJSON(ctx, boardText, size, path);
    bool ok = JS_IsObject(description);
    if (!ok) {
        fprintf(stderr, "qjsx agent: %s is not a JSON object\n", path);
    }

    // read it
    ok = ok && readDescription(ctx, description, path);
    JS_FreeValue(ctx, description);
    JS_FreeContext(ctx);
    JS_FreeRuntime(runtime);
    if (!ok) {
        return false;
    }

    // the pins at rest: nothing forced, nothing driven by a component; the
    // analyzer starts from there
    scopeStart();

    for (int i = 0; i < pins; i++) {
        pinTable[i].state.forced = -1;
        pinTable[i].state.partDrive = -1;
        pinTable[i].state.voltageMv = -1;
        pinTable[i].state.level = computeLevel(&pinTable[i]);
        scopeSetInitial(i, pinTable[i].state.level, voltageOf(&pinTable[i]));
    }

    // ready
    loaded = true;
    return true;
}

/**
 * load() succeeded.
 */
bool active() {
    return loaded;
}

/**
 * The description, as read.
 */
const char *boardJson() {
    return boardText;
}

/**
 * Name of the board.
 */
const char *name() {
    return nameText;
}

/**
 * Chip of the board.
 */
const char *chip() {
    return chipText;
}

/**
 * process.platform of the board.
 */
const char *platform() {
    return platformText;
}

/**
 * Number of pins.
 */
int pinCount() {
    return pins;
}

/**
 * UARTs of the board.
 */
int uartCount() {
    return uarts;
}

/**
 * The UART of the agent's link on the real board; -1: none.
 */
int linkUartNumber() {
    return linkUart;
}

/**
 * The native modules of the board.
 */
const char *const *natives() {
    return nativeNames;
}

/**
 * How many native modules the board has.
 */
int nativeCount() {
    return nativeNameCount;
}

/**
 * Copies the pins' states.
 */
void snapshot(PinState *states, int count) {
    // copied under the lock
    stateLock.lock();

    for (int i = 0; i < count && i < pins; i++) {
        states[i] = pinTable[i].state;
    }

    stateLock.unlock();
}

/**
 * The page forces a pin (or lets it go).
 */
void force(int pin, int level) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // -1 lets it go, else 0 or 1
    int forced = -1;
    if (level >= 0) {
        forced = level != 0 ? 1 : 0;
    }

    // its level again; the change told outside the lock
    stateLock.lock();
    pinTable[pin].state.forced = (int8_t)forced;
    Change change = update(pin);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * A component drives a pin (or lets it go).
 */
void partDrive(int pin, int level) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // -1 lets it go, else 0 or 1
    int driven = -1;
    if (level >= 0) {
        driven = level != 0 ? 1 : 0;
    }

    // its level again; the change told outside the lock
    stateLock.lock();
    pinTable[pin].state.partDrive = (int8_t)driven;
    Change change = update(pin);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * A component pulls a pin up or down, or not any more.
 */
void partPull(int pin, int pull) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // 1 up, 2 down, anything else none; its level again, the change told
    // outside the lock
    bool pulls = pull == 1 || pull == 2;
    stateLock.lock();
    pinTable[pin].state.partPull = (uint8_t)(pulls ? pull : 0);
    Change change = update(pin);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * A component watches a pin, or not any more.
 */
void partWatch(int pin, bool watched) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // the bridge tells the components of its changes from now on (or not)
    stateLock.lock();
    pinTable[pin].partWatched = watched;
    stateLock.unlock();
}

/**
 * A channel of hal::rmt takes or lets go a pin.
 */
void setRmt(int pin, bool driven) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // shown on the page
    stateLock.lock();
    pinTable[pin].state.rmt = driven;
    stateLock.unlock();
}

/**
 * Whether a pin has an analog input.
 */
bool adcPin(int pin) {
    return pin >= 0 && pin < pins && analogPins[pin];
}

/**
 * Resolution of the converter.
 */
int adcBits() {
    return converterBits;
}

/**
 * The span read for a range: the first listed span that covers it, else
 * the largest up to vref; 0 above vref.
 */
int adcSpanFor(int rangeMv) {
    // a range up to vref
    bool readable = rangeMv > 0 && rangeMv <= vrefMv;
    if (!readable) {
        return 0;
    }

    // the first span that covers it
    for (int i = 0; i < spanCount; i++) {
        if (rangeMv <= spans[i]) {
            return spans[i];
        }
    }

    // else the largest one, or vref without a list
    return spanCount > 0 ? spans[spanCount - 1] : vrefMv;
}

/**
 * The voltage on a pin: a component's, else its level times vref.
 */
int pinVoltage(int pin) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return 0;
    }

    // read under the lock
    stateLock.lock();
    int millivolts = voltageOf(&pinTable[pin]);
    stateLock.unlock();
    return millivolts;
}

/**
 * The program opens or closes the analog input of a pin.
 */
void setAdc(int pin, bool open) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // shown on the page
    stateLock.lock();
    pinTable[pin].state.adc = open;
    stateLock.unlock();
}

/**
 * A component sets the voltage on a pin (at most vref), or not any more; a
 * change of the voltage goes to the analyzer.
 */
void partVoltage(int pin, int millivolts) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // -1 (none), else at most vref
    int bounded = millivolts;
    if (millivolts < 0) {
        bounded = -1;
    } else if (millivolts > vrefMv) {
        bounded = vrefMv;
    }

    stateLock.lock();

    // the new voltage
    Pin *target = &pinTable[pin];
    int previous = voltageOf(target);
    target->state.voltageMv = (int16_t)bounded;

    // to the analyzer when it changed (not under a PWM: its changes are
    // recorded instead)
    int now = voltageOf(target);
    if (now != previous && !target->state.pwm) {
        scopeRecord(pin, target->state.level, now);
    }

    stateLock.unlock();
}

/**
 * The program's DAC drives a pin at a voltage (opened, or a new code).
 */
void dacDrive(int pin, int millivolts) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // its voltage and level; the change told outside the lock
    stateLock.lock();
    Change change = setDacOutput(pin, true, millivolts);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * The DAC of a pin stopped: the pin given back, as hal::gpio::reset does
 * (gpio_reset_pin on the board).
 */
void dacStop(int pin) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    stateLock.lock();

    // nobody configures it any more
    Pin *target = &pinTable[pin];
    target->state.configured = false;
    target->latch = 0;

    // no DAC: its level from the rest; the change told outside the lock
    Change change = setDacOutput(pin, false, 0);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * A bus of hal::i2c takes or lets go a pin.
 */
void setI2c(int pin, bool used) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // shown on the page
    stateLock.lock();
    pinTable[pin].state.i2c = used;
    stateLock.unlock();
}

/**
 * A bus or a device of hal::spi takes or lets go a pin.
 */
void setSpi(int pin, bool used) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    // shown on the page
    stateLock.lock();
    pinTable[pin].state.spi = used;
    stateLock.unlock();
}

/**
 * A PWM output drives a pin: a program's output whose level is the square
 * signal (pwmLevel). Started, or at another frequency, the signal starts
 * now; at the same frequency, the new duty cycle starts with the next
 * period, the phase kept, as LEDC does (user, 2026-11-13).
 */
void pwmDrive(int pin, bool invert, double frequency, double duty) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    stateLock.lock();

    // when the new setting starts: now, or the next period at the same
    // frequency (rounded to the µs of the analyzer)
    Pin *target = &pinTable[pin];
    int64_t startUs = scopeNowUs();
    bool sameFrequency = target->state.pwm && target->state.pwmFrequency == frequency;
    if (sameFrequency) {
        double periodUs = 1000000.0 / frequency;
        double periods = ceil((double)(startUs - target->pwmStartUs) / periodUs);
        startUs = target->pwmStartUs + llround(periods * periodUs);
    }

    // an output of the program, its signal
    target->state.configured = true;
    target->state.mode = (uint8_t)hal::gpio::Mode::output;
    target->state.pull = (uint8_t)hal::gpio::Pull::none;
    target->state.pwm = true;
    target->state.pwmInvert = invert;
    target->state.pwmFrequency = frequency;
    target->state.pwmDuty = duty;
    target->pwmStartUs = startUs;

    // its level now; the analyzer told the new signal
    Change change = update(pin);
    scopeRecordPwm(pin, target->pwmStartUs, frequency, duty, invert);
    stateLock.unlock();

    notify(change, pin);
}

/**
 * The PWM output of a pin stopped: a plain output of the program at the
 * idle level.
 */
void pwmStop(int pin, bool invert) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < pins;
    if (!boardPin) {
        return;
    }

    stateLock.lock();

    // a plain output at the idle level; the analyzer told the signal ended
    Pin *target = &pinTable[pin];
    target->state.pwm = false;
    target->latch = invert ? 1 : 0;
    scopeRecordPwm(pin, scopeNowUs(), 0, 0, invert);

    // its level now: recorded by update() when it differs from the level
    // computed last during the PWM, else here (the analyzer needs the level
    // after the signal)
    uint8_t before = target->state.level;
    Change change = update(pin);
    if (target->state.level == before) {
        scopeRecord(pin, target->state.level, voltageOf(target));
    }

    stateLock.unlock();

    notify(change, pin);
}

} // namespace twin

// ### hal::gpio, simulated ####################################################

namespace hal {
namespace gpio {

/**
 * The pins of the board.
 */
int pinCount() {
    return twin::pinCount();
}

/**
 * The program takes the pin: mode, pull; an output starts at 0.
 */
bool configure(int pin, Mode mode, Pull pull) {
    // a pin of the board
    bool boardPin = pin >= 0 && pin < twin::pinCount();
    if (!boardPin) {
        return false;
    }

    // its mode and pull, the latch at 0; the change told outside the lock
    twin::stateLock.lock();
    twin::Pin *target = &twin::pinTable[pin];
    target->state.configured = true;
    target->state.mode = (uint8_t)mode;
    target->state.pull = (uint8_t)pull;
    target->latch = 0;
    twin::Change change = twin::update(pin);
    twin::stateLock.unlock();

    twin::notify(change, pin);
    return true;
}

/**
 * The level on the line; a PWM output's at this instant.
 */
int read(int pin) {
    // the level on the line, or the square signal at this instant
    twin::stateLock.lock();
    const twin::Pin *target = &twin::pinTable[pin];
    int level = target->state.level;
    if (target->state.pwm) {
        level = twin::pwmLevel(target, twin::scopeNowUs());
    }

    twin::stateLock.unlock();
    return level;
}

/**
 * Sets what the output drives.
 */
void write(int pin, int level) {
    // the latch, the level again; the change told outside the lock
    twin::stateLock.lock();
    twin::pinTable[pin].latch = level != 0 ? 1 : 0;
    twin::Change change = twin::update(pin);
    twin::stateLock.unlock();

    twin::notify(change, pin);
}

/**
 * Inverts what the output drives.
 */
void toggle(int pin) {
    // the latch inverted, the level again; the change told outside the lock
    twin::stateLock.lock();
    twin::pinTable[pin].latch ^= 1;
    twin::Change change = twin::update(pin);
    twin::stateLock.unlock();

    twin::notify(change, pin);
}

/**
 * Watches the level of a pin: each change calls 'handler' at once, on the
 * thread that made it (no debounce: the twin's lines do not bounce).
 */
bool watch(int pin, int, ChangeHandler *handler) {
    // its handler, called by update() at each change from now on
    twin::stateLock.lock();
    twin::pinTable[pin].watched = true;
    twin::pinTable[pin].handler = handler;
    twin::stateLock.unlock();
    return true;
}

/**
 * Stops watching.
 */
void unwatch(int pin) {
    // the handler not called any more
    twin::stateLock.lock();
    twin::pinTable[pin].watched = false;
    twin::stateLock.unlock();
}

/**
 * Not watched, not configured any more; the components watching the pin
 * hear of a change of its level (the program's handler is gone).
 */
void reset(int pin) {
    // back to rest, the level again; the change told outside the lock
    twin::stateLock.lock();
    twin::Pin *target = &twin::pinTable[pin];
    target->watched = false;
    target->state.configured = false;
    target->latch = 0;
    twin::Change change = twin::update(pin);
    twin::stateLock.unlock();

    twin::notify(change, pin);
}

} // namespace gpio
} // namespace hal
