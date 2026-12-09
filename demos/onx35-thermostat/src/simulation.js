/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// What stands in for the hardware the demo does not have: the rooms, their
// temperature sensors, the heating and cooling units, and a clock. A real
// thermostat would read a sensor (a BME280 on I2C, for example), drive a relay
// and read the time; it would replace this module and keep the rest of the
// program.
//
// The made-up rooms behave like this: while the unit heats or cools, the room
// moves toward a little beyond what the unit aims at; otherwise it drifts
// toward the outside temperature (17 °C, or 26 °C in fresh mode: a summer, so
// that cooling has something to do). A little noise is added at each step.

// ### Constants ###############################################################

// the clock
// the board has no clock set: the demo lives on a Wednesday at 15:00
export const SIMULATED_DAY = 2;             // 0 = Monday
export const SIMULATED_MINUTES = 15 * 60;   // minutes after midnight

// the rooms
const OUTSIDE = 17;                         // where a room drifts while its unit rests, °C
const OUTSIDE_SUMMER = 26;                  // the same in fresh mode, °C
const UNIT_OVERSHOOT = 1.5;                 // a working unit pushes the room this far past its aim, °C
const DRIFT_RATE = 0.04;                    // part of the way covered at each step (one second)
const NOISE = 0.06;                         // the reading moves randomly by up to half of this, °C

// the made-up past
const PAST_STEPS_PER_HOUR = 6;              // one point of the made-up past every 10 minutes
const PAST_HEATING_RATE = 0.2;              // the room warms quickly while the heater works...
const PAST_COOLING_RATE = 0.06;             // ... and cools slowly
const PAST_NOISE = 0.08;                    // noise of the made-up past, °C
const NIGHT_START = 23;                     // hours of the night of the made-up past
const NIGHT_END = 6.5;

// ### The rooms ###############################################################

/**
 * A random value between -amount / 2 and amount / 2.
 */
function noise(amount) {
    return (Math.random() - 0.5) * amount;
}

/**
 * The hour of the day (0 to 24) a number of hours before 'hour'.
 */
function hourBefore(hour, hoursAgo) {
    let earlier = hour - hoursAgo;

    // back into the day before while negative
    while (earlier < 0) {
        earlier += 24;
    }

    return earlier;
}

/**
 * Makes up the last hours of a room: 'pointCount' readings, one every 10
 * minutes, the newest last. The heater aims at 'setpoint' by day and
 * 'nightSetback' lower at night (23:00 to 06:30); the room follows it with
 * some inertia. Twice as many points are computed, the first half thrown
 * away, so that the curve starts settled. Returns { history, temperature }:
 * the readings and the last one.
 */
export function makePast(setpoint, nightSetback, pointCount) {
    const nowHour = SIMULATED_MINUTES / 60;
    const stepCount = 2 * pointCount;
    const history = [];
    let temperature = setpoint - nightSetback;

    // each point of the past, the oldest first
    for (let step = 0; step < stepCount; step++) {
        // what the heater aims at, at the hour of this point
        const hoursAgo = (stepCount - 1 - step) / PAST_STEPS_PER_HOUR;
        const hour = hourBefore(nowHour, hoursAgo);
        const isNight = hour >= NIGHT_START || hour < NIGHT_END;
        let aim = setpoint;
        if (isNight) {
            aim = setpoint - nightSetback;
        }

        // the room moves toward it: quickly up, slowly down
        let rate = PAST_COOLING_RATE;
        if (temperature < aim) {
            rate = PAST_HEATING_RATE;
        }

        // the room moves toward the aim, with a little noise
        temperature += (aim - temperature) * rate + noise(PAST_NOISE);

        // only the second half is kept
        const isKept = step >= stepCount - pointCount;
        if (isKept) {
            history.push(temperature);
        }
    }

    return { history, temperature };
}

/**
 * The temperature of a room one second later. 'unit' says what its unit
 * does: { heating, cooling, aim } (aim in °C), and 'summer' whether the
 * outside is the summer's (fresh mode).
 */
export function nextTemperature(temperature, unit, summer) {
    // where the room goes: past the aim while the unit works, else outside
    let toward = OUTSIDE;
    if (summer) {
        toward = OUTSIDE_SUMMER;
    }

    // a working unit: past its aim, heating up...
    if (unit.heating) {
        toward = unit.aim + UNIT_OVERSHOOT;
    }

    // ... or cooling down
    if (unit.cooling) {
        toward = unit.aim - UNIT_OVERSHOOT;
    }

    // part of the way, and some noise
    return temperature + (toward - temperature) * DRIFT_RATE + noise(NOISE);
}
