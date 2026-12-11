/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// What stands in for the sensors the demo does not have: a made-up patient
// whose heart beats, whose blood takes oxygen, whose pressure, glucose and
// breath are measured now and then. A real monitor would read an ECG front
// end, a pulse oximeter, a pressure cuff...; it would replace this module and
// keep the rest of the program.
//
// The two waves are sums of bell curves (Gaussians) placed in time around
// each beat:
//   - the ECG: the P wave, then Q, R and S (the QRS complex), then the T wave,
//     around the R peak of each beat (millivolts);
//   - the pulse (the light the oximeter reads): the systolic peak, then a
//     smaller one after the dicrotic notch, a little after the R peak (the
//     pulse takes time to reach the finger).
// The time between two beats changes a little at each beat (the heart rate
// wanders around its mean), the breath moves the baseline of both waves, and
// a little noise is added to each sample. The other readings take a small
// random step when they are "measured": the pressure every 20 s, as a cuff
// would, the glucose every 5 s...

// ### Constants ###############################################################

// the heart
const MEAN_RATE = 68;               // beats a minute
const RATE_WANDER = 4;              // the rate moves this much at most from its mean, beats a minute
const RATE_STEP = 1.5;              // ... by up to this much at each beat

// the waves of the ECG around the R peak: time from it (s), height (mV), width (s)
const ECG_WAVES = [
    { at: -0.200, height: 0.12, width: 0.025 },     // P
    { at: -0.035, height: -0.10, width: 0.010 },    // Q
    { at: 0, height: 1.10, width: 0.016 },          // R
    { at: 0.035, height: -0.25, width: 0.012 },     // S
    { at: 0.280, height: 0.30, width: 0.050 },      // T
];

// the pulse: its delay after the R peak (s), then its two peaks
const PULSE_DELAY = 0.20;
const PULSE_WAVES = [
    { at: 0.14, height: 1.00, width: 0.075 },       // systolic peak
    { at: 0.40, height: 0.38, width: 0.070 },       // after the dicrotic notch
];

// the breath, which moves the baselines
const BREATH_PERIOD = 4.2;          // seconds
const ECG_BREATH = 0.04;            // mV
const PULSE_BREATH = 0.06;          // part of the pulse's height

// the noise added to each sample
const ECG_NOISE = 0.006;            // mV (more makes the smoothed line tremble)
const PULSE_NOISE = 0.004;          // part of the pulse's height

// the other readings: their means
const MEAN_SPO2 = 97;               // %
const MEAN_SYSTOLIC = 116;          // mmHg
const MEAN_DIASTOLIC = 72;          // mmHg
const MEAN_GLUCOSE = 122;           // mg/dl
const MEAN_BASAL_RATE = 1.223;      // U/h, at the mean glucose
const BASAL_PER_GLUCOSE = 0.004;    // the pump's basal rate follows the glucose: U/h per mg/dl
const MEAN_FVC = 4.21;              // L
const MEAN_FEV1 = 3.38;             // L
const MEAN_PEFR = 7.9;              // L/s
const MEAN_TEMPERATURE = 37.1;      // °C

// ... and how often they are measured (s)
const PRESSURE_PERIOD = 20;
const SPO2_PERIOD = 2;
const GLUCOSE_PERIOD = 5;
const SPIROMETRY_PERIOD = 30;
const TEMPERATURE_PERIOD = 10;

// ### Small helpers ###########################################################

/**
 * A random value between -amount and amount.
 */
function noise(amount) {
    return (Math.random() * 2 - 1) * amount;
}

/**
 * 'value' kept between 'low' and 'high'.
 */
function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

/**
 * 'value' moved by a random step of up to 'step', kept within 'spread' of
 * 'mean': a value that wanders around its mean.
 */
function wander(value, mean, step, spread) {
    const next = value + noise(step);
    return clamp(next, mean - spread, mean + spread);
}

/**
 * The sum of bell curves at time 't' (seconds from their reference).
 */
function waves(list, t) {
    let sum = 0;

    // each wave: its height, smaller the farther 't' is from its time
    for (const wave of list) {
        const distance = (t - wave.at) / wave.width;
        sum += wave.height * Math.exp(-0.5 * distance * distance);
    }

    return sum;
}

// ### The patient #############################################################

/**
 * The made-up patient: call step() for each sample of the waves, then read
 * ecg and pulse, and the readings.
 */
export class Patient {
    // the waves
    ecg = 0;                        // the last sample of the ECG, mV
    pulse = 0;                      // the last sample of the pulse, 0..about 1.2

    // the readings
    heartRate = MEAN_RATE;          // beats a minute, from the last beat
    spo2 = MEAN_SPO2;               // oxygen saturation, %
    systolic = MEAN_SYSTOLIC;       // blood pressure, mmHg
    diastolic = MEAN_DIASTOLIC;
    basalRate = MEAN_BASAL_RATE;    // the insulin pump: basal rate, U/h
    fastBolus = 8;                  // fast bolus, U
    slowBolus = 1.223;              // slow (extended) bolus, U/h
    glucose = MEAN_GLUCOSE;         // mg/dl
    fvc = MEAN_FVC;                 // spirometry: forced vital capacity, L
    fev1 = MEAN_FEV1;               // volume in the first second, L
    pefr = MEAN_PEFR;               // peak expiratory flow, L/s
    temperature = MEAN_TEMPERATURE; // °C
    weight = 78.4;                  // kg

    // the beats and the time
    #time = 0;                      // seconds since the start
    #sinceBeat = 0;                 // seconds since the last R peak
    #beat = 60 / MEAN_RATE;         // seconds between the last R peak and the next one
    #lastBeat = 60 / MEAN_RATE;     // seconds between the R peak before and the last one
    #rate = MEAN_RATE;              // the rate of the beat going on, beats a minute

    /**
     * Moves the patient on by 'seconds' (one sample of the waves): a new beat
     * when its time came, the samples of the ECG and of the pulse, the
     * readings measured when theirs came.
     */
    step(seconds) {
        const before = this.#time;
        this.#time += seconds;
        this.#sinceBeat += seconds;

        // a new beat: the rate wanders a little
        if (this.#sinceBeat >= this.#beat) {
            this.#sinceBeat -= this.#beat;
            this.#lastBeat = this.#beat;
            this.heartRate = Math.round(60 / this.#beat);
            this.#rate = wander(this.#rate, MEAN_RATE, RATE_STEP, RATE_WANDER);
            this.#beat = 60 / this.#rate;
        }

        // the baseline moved by the breath
        const breath = Math.sin(2 * Math.PI * this.#time / BREATH_PERIOD);

        // the ECG: the waves of the last beat, and the P wave of the next one
        const sinceLast = this.#sinceBeat;
        const untilNext = sinceLast - this.#beat;
        const heart = waves(ECG_WAVES, sinceLast) + waves(ECG_WAVES, untilNext);
        this.ecg = heart + ECG_BREATH * breath + noise(ECG_NOISE);

        // the pulse of the last beat, and the end of the one before
        const sincePulse = sinceLast - PULSE_DELAY;
        const sincePulseBefore = sincePulse + this.#lastBeat;
        const pulse = waves(PULSE_WAVES, sincePulse) + waves(PULSE_WAVES, sincePulseBefore);
        this.pulse = pulse + PULSE_BREATH * breath + noise(PULSE_NOISE);

        // the readings whose time came
        this.#measure(before, this.#time);
    }

    /**
     * True when a measure made every 'period' seconds fell between 'from'
     * and 'to'.
     */
    #isDue(period, from, to) {
        return Math.floor(to / period) > Math.floor(from / period);
    }

    /**
     * The readings measured between 'from' and 'to' (seconds) take a small
     * random step.
     */
    #measure(from, to) {
        // the pressure cuff
        if (this.#isDue(PRESSURE_PERIOD, from, to)) {
            this.systolic = Math.round(wander(this.systolic, MEAN_SYSTOLIC, 4, 8));
            this.diastolic = Math.round(wander(this.diastolic, MEAN_DIASTOLIC, 3, 6));
        }

        // the oximeter's saturation
        if (this.#isDue(SPO2_PERIOD, from, to)) {
            this.spo2 = Math.round(wander(this.spo2, MEAN_SPO2, 1, 2));
        }

        // the glucose, and the pump's basal rate that follows it
        if (this.#isDue(GLUCOSE_PERIOD, from, to)) {
            this.glucose = Math.round(wander(this.glucose, MEAN_GLUCOSE, 2, 12));
            const offset = this.glucose - MEAN_GLUCOSE;
            this.basalRate = MEAN_BASAL_RATE + offset * BASAL_PER_GLUCOSE;
        }

        // a new breath test
        if (this.#isDue(SPIROMETRY_PERIOD, from, to)) {
            this.fvc = wander(this.fvc, MEAN_FVC, 0.08, 0.2);
            this.fev1 = wander(this.fev1, MEAN_FEV1, 0.08, 0.2);
            this.pefr = wander(this.pefr, MEAN_PEFR, 0.3, 0.6);
        }

        // the temperature
        if (this.#isDue(TEMPERATURE_PERIOD, from, to)) {
            this.temperature = wander(this.temperature, MEAN_TEMPERATURE, 0.1, 0.3);
        }
    }
}
