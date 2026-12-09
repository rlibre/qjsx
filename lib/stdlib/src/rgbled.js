/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/rgbled" of the standard library (lib/stdlib): strips of
// addressable RGB LEDs (WS2812 and the like), on top of the native module
// device/rmt, which sends their bits with exact timings.
//
//   import { RgbLed } from "stdlib/rgbled";
//   const led = new RgbLed(48, { count: 1, type: "ws2812" });
//   led.set(0, 255, 0, 0);       // LED 0 red (r, g, b: 0..255)
//   led.fill(0, 0, 32);          // every LED dim blue
//   led.setHsv(0, 120, 1, 0.25); // LED 0 green: hue in degrees, saturation and value 0..1
//   led.fillHsv(240, 1, 0.1);    // every LED dim blue
//   await led.show();            // sends the colors
//   led.close();
//
// A new model of LED is one more entry in TYPES: the order of its colors and
// the timings of its bits; the firmware does not change.
import { Rmt } from "device/rmt";

// ### Constants ###############################################################

// The models of LED. Timings in ticks of 'resolution' (10 MHz: 0.1 us):
//   bit0, bit1  [high, low] of a 0 bit and of a 1 bit
//   reset       time low that latches the colors (newer WS2812B need > 280 us)
const TYPES = {
    ws2812: {
        order: "grb",
        resolution: 10_000_000,
        bit0: [4, 9],         // 0.4 us high, 0.9 us low
        bit1: [8, 5],         // 0.8 us high, 0.5 us low
        reset: 3000,          // 300 us
    },
};

// #############################################################################

// ### Colors ##################################################################

/**
 * A color component as a byte: rounded, kept in 0..255.
 */
function component(value) {
    // a number, rounded
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) {
        throw new TypeError("rgbled: a color component must be a number");
    }

    // kept in 0..255
    return Math.max(0, Math.min(255, number));
}

/**
 * [r, g, b] (0..255) of a color given as hue (degrees, any value: taken
 * modulo 360), saturation and value (0..1, kept in that range).
 */
function hsvToRgb(hue, saturation, value) {
    // the hue in 0..360 (the second '% 360' brings a negative one back), the
    // saturation and the value in 0..1
    const h = ((Number(hue) % 360) + 360) % 360;
    const s = Math.max(0, Math.min(1, Number(saturation)));
    const v = Math.max(0, Math.min(1, Number(value)));
    const isNotNumbers = !Number.isFinite(h) || Number.isNaN(s) || Number.isNaN(v);
    if (isNotNumbers) {
        throw new TypeError("rgbled: hue, saturation and value must be numbers");
    }

    // the chroma, the second largest component, and what all three get
    const chroma = v * s;
    const second = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
    const base = v - chroma;

    // the sixth of the color wheel the hue falls in, 0 to 5 ('% 6': a hue
    // just below 360 may round up to 360 / 60 = 6, which is the sixth 0)
    const sixth = Math.floor(h / 60) % 6;
    let r;
    let g;
    let b;

    // the components in that sixth
    switch (sixth) {
        case 0: {
            r = chroma;
            g = second;
            b = 0;
            break;
        }
        case 1: {
            r = second;
            g = chroma;
            b = 0;
            break;
        }
        case 2: {
            r = 0;
            g = chroma;
            b = second;
            break;
        }
        case 3: {
            r = 0;
            g = second;
            b = chroma;
            break;
        }
        case 4: {
            r = second;
            g = 0;
            b = chroma;
            break;
        }
        case 5: {
            r = chroma;
            g = 0;
            b = second;
            break;
        }
    }

    // each one plus what all three get, scaled to 0..255
    return [(r + base) * 255, (g + base) * 255, (b + base) * 255];
}

// #############################################################################

// ### RgbLed ##################################################################

/**
 * A strip of addressable RGB LEDs on one pin: the colors kept in memory, 3
 * bytes per LED in the order of the model, sent by show().
 */
export class RgbLed {
    count;                          // number of LEDs, an integer >= 1
    model;                          // the entry of TYPES: order of the colors, timings
    bytes;                          // the colors as sent: 3 bytes per LED, in the model's order
    rmt;                            // the RMT channel that sends them (owned)
    #redAt;                         // place of red among the 3 bytes of an LED: 0, 1 or 2
    #greenAt;                       // place of green, the same way
    #blueAt;                        // place of blue, the same way

    /**
     * A strip of 'count' LEDs of 'type' on 'pin', all off until show().
     */
    constructor(pin, { count = 1, type = "ws2812" } = {}) {
        // the model of LED
        const model = TYPES[type];
        if (model === undefined) {
            const known = Object.keys(TYPES).join(", ");
            throw new RangeError(`rgbled: unknown type '${type}' (known: ${known})`);
        }

        // the count
        const isBadCount = !Number.isInteger(count) || count < 1;
        if (isBadCount) {
            throw new RangeError("rgbled: count must be an integer >= 1");
        }

        // 3 bytes per LED (one per color), all off
        this.count = count;
        this.model = model;
        this.bytes = new Uint8Array(count * 3);

        // where each color goes among the 3 bytes of an LED, from the order
        // of the model ("grb": green first)
        this.#redAt = model.order.indexOf("r");
        this.#greenAt = model.order.indexOf("g");
        this.#blueAt = model.order.indexOf("b");

        // the RMT channel that sends them
        this.rmt = new Rmt(pin, { resolution: model.resolution });
    }

    /**
     * Writes the color bytes of the LED that starts at 'offset' in 'bytes',
     * each one at its place in the order of the model.
     */
    #write(offset, red, green, blue) {
        this.bytes[offset + this.#redAt] = red;
        this.bytes[offset + this.#greenAt] = green;
        this.bytes[offset + this.#blueAt] = blue;
    }

    /**
     * Sets the color of LED 'index' (sent by show()).
     */
    set(index, r, g, b) {
        // an LED of the strip
        const isBadIndex = !Number.isInteger(index) || index < 0 || index >= this.count;
        if (isBadIndex) {
            throw new RangeError(`rgbled: index must be an integer from 0 to ${this.count - 1}`);
        }

        // the color, as bytes
        const red = component(r);
        const green = component(g);
        const blue = component(b);

        // the bytes of this LED (3 per LED), in the order of its model
        this.#write(index * 3, red, green, blue);
    }

    /**
     * Sets every LED to the same color (sent by show()).
     */
    fill(r, g, b) {
        // the color, as bytes, once for the whole strip
        const red = component(r);
        const green = component(g);
        const blue = component(b);

        // the bytes of each LED (3 per LED), in the order of the model
        for (let index = 0; index < this.count; index++) {
            this.#write(index * 3, red, green, blue);
        }
    }

    /**
     * Sets the color of LED 'index' from hue (degrees), saturation and value
     * (0..1) (sent by show()).
     */
    setHsv(index, hue, saturation, value) {
        const [r, g, b] = hsvToRgb(hue, saturation, value);
        this.set(index, r, g, b);
    }

    /**
     * Sets every LED to the same color, as hue, saturation and value (sent by
     * show()).
     */
    fillHsv(hue, saturation, value) {
        const [r, g, b] = hsvToRgb(hue, saturation, value);
        this.fill(r, g, b);
    }

    /**
     * Sends the colors to the strip; a promise settled when they have been
     * sent (the LEDs then show them).
     */
    show() {
        // with the timings of the model
        const { bit0, bit1, reset } = this.model;
        return this.rmt.sendBytes(this.bytes, { bit0, bit1, reset });
    }

    /**
     * Frees the pin and its RMT channel (the LEDs keep their colors).
     */
    close() {
        this.rmt.close();
    }
}
