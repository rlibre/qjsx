/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/touch" of the standard library (lib/stdlib): the touch
// controllers of displays, on I2C, on top of the native modules device/i2c
// and device/gpio (the interrupt pin); the correction of a touch panel that
// reports its points off comes from the board's description (device/board).
//
//   import { Touch } from "stdlib/touch";
//   const touch = new Touch({ type: "gt911", port: 0, sda: 31, scl: 32, interrupt: 23, display: lcd });
//   touch.onChange(() => {
//       for (let i = 0; i < touch.count; i++) {
//           const point = touch.points[i];     // { id, x, y }, in the coordinates of the drawing
//           lcd.disc(point.x, point.y, 8, 0xff0000);
//       }
//   });
//   touch.close();
//
// How it reads:
//   - with an interrupt pin, nothing is read while nobody touches: the
//     controller's signal starts the reads. Without one, the controller is
//     read IDLE_RATE times a second while nobody touches (a finger is seen
//     within 100 ms), 'rate' times while a finger is on the screen;
//   - while a finger is on the screen, it is read 'rate' times a second at
//     most (33 by default): the reports the controller makes in between
//     (about 100 a second) are not read, the next read takes the position
//     of the moment;
//   - onChange() is called when a finger comes or goes, or moves by
//     'threshold' pixels or more (2 by default: a finger held still trembles
//     by a pixel or two);
//   - 'points' is made once: maxPoints objects updated in place, nothing is
//     made at each move. A program that keeps a point copies its x and y.
//
// A controller is one entry in TYPES: its address, how to read its
// configuration and its reports. The type "builtin" is the touch panel the
// board's system reads itself (a Linux board: its kernel's driver), through
// TouchPanel of sys/draw: no bus, no pin; its reports start the reads as an
// interrupt pin does.
import { description } from "device/board";
import { Gpio } from "device/gpio";
import { I2c } from "device/i2c";
import { TouchPanel } from "sys/draw";

// ### Constants ###############################################################

// What a reading touch does by default.
const DEFAULT_RATE = 33;             // reads a second at most
const IDLE_RATE = 10;                // reads a second while nobody touches, without interrupt pin
const DEFAULT_THRESHOLD = 2;         // pixels: a smaller move is not reported
const BUS_FREQUENCY = 400000;        // Hz, the clock of a bus the touch opens itself

// The rotations of a display, clockwise, in degrees: the index of one is its
// number of quarter turns.
const ROTATIONS = [0, 90, 180, 270];

// One point of a report, in the scratch of the reads: its id, x, y.
const POINT_ITEMS = 3;

// GT911 (Goodix): 16-bit register addresses, high byte first. The
// configuration gives the range of the coordinates and the most points; a
// report is a status byte (bit 7: a new report, bits 0-3: its points) then 8
// bytes per point (id, x, y little-endian, size); the status is cleared by
// writing 0, else the controller makes no new report.
const GT911_CONFIG = [0x80, 0x48];          // x range (2 bytes), y range (2 bytes), most points
const GT911_CONFIG_BYTES = 5;
const GT911_STATUS = [0x81, 0x4e];
const GT911_CLEAR = [0x81, 0x4e, 0x00];
const GT911_NEW_REPORT = 0x80;
const GT911_POINT_BYTES = 8;
const GT911_MOST_POINTS = 10;

// FT6336 (FocalTech): 8-bit register addresses. Register 2 holds the number
// of points, then 6 bytes per point (event and x high bits, x low, id and y
// high bits, y low, weight, area). Always readable: no new report flag.
const FT6336_POINTS = [0x02];
const FT6336_POINT_BYTES = 6;
const FT6336_MOST_POINTS = 2;

// The controllers.
//   address        its I2C address
//   open(device)   reads what it is set to: { maxPoints, rangeX, rangeY }
//                  (range 0: the coordinates are already pixels of the panel)
//   request        the bytes written before a report is read
//   reportBytes(n) the bytes of a report of n points at most
//   parse(bytes, scratch, maxPoints)
//                  writes id, x, y of each point into scratch; returns how
//                  many, or -1 when the controller has no new report
//   clear          the bytes written once a report is read, or null
const TYPES = {
    gt911: {
        address: 0x14,

        /**
         * Reads the configuration of the controller: the most points it
         * reports and the range of its coordinates.
         */
        open(device) {
            // the configuration registers
            const config = device.writeReadSync(GT911_CONFIG, GT911_CONFIG_BYTES);

            // the most points: the low 4 bits of byte 4, from 1 to GT911_MOST_POINTS
            const mostPoints = config[4] & 0x0f;
            const maxPoints = Math.max(1, Math.min(mostPoints, GT911_MOST_POINTS));

            // the ranges: bytes 0-1 and 2-3, little-endian
            const rangeX = config[0] | (config[1] << 8);
            const rangeY = config[2] | (config[3] << 8);
            return { maxPoints, rangeX, rangeY };
        },

        request: GT911_STATUS,

        /**
         * The bytes of a report of 'points' points at most: the status byte,
         * then the points.
         */
        reportBytes(points) {
            return 1 + GT911_POINT_BYTES * points;
        },

        /**
         * Writes id, x, y of each point of the report 'bytes' into 'scratch'
         * (maxPoints at most); returns how many, or -1 when the controller
         * has no new report.
         */
        parse(bytes, scratch, maxPoints) {
            // no new report: -1, nothing changed
            const status = bytes[0];
            const isNewReport = (status & GT911_NEW_REPORT) !== 0;
            if (!isNewReport) {
                return -1;
            }

            // its points, as many as the scratch keeps
            const count = Math.min(status & 0x0f, maxPoints);

            // each point, after the status byte: id, x, y (little-endian)
            for (let i = 0; i < count; i++) {
                const at = 1 + i * GT911_POINT_BYTES;
                const slot = i * POINT_ITEMS;
                scratch[slot] = bytes[at];
                scratch[slot + 1] = bytes[at + 1] | (bytes[at + 2] << 8);
                scratch[slot + 2] = bytes[at + 3] | (bytes[at + 4] << 8);
            }

            return count;
        },

        clear: GT911_CLEAR,
    },

    ft6336: {
        address: 0x38,

        /**
         * What the controller is set to, fixed: two points, its coordinates
         * already pixels of the panel (range 0).
         */
        open() {
            return { maxPoints: FT6336_MOST_POINTS, rangeX: 0, rangeY: 0 };
        },

        request: FT6336_POINTS,

        /**
         * The bytes of a report of 'points' points at most: the byte of the
         * number of points, then the points.
         */
        reportBytes(points) {
            return 1 + FT6336_POINT_BYTES * points;
        },

        /**
         * Writes id, x, y of each point of the report 'bytes' into 'scratch'
         * (maxPoints at most); returns how many (never -1: always a report).
         */
        parse(bytes, scratch, maxPoints) {
            // the number of points (0x0f, or more than it can see: none)
            const told = bytes[0] & 0x0f;
            const count = told <= maxPoints ? told : 0;

            // each point, after the byte of the number: x and y on 12 bits,
            // the id in the high bits of y's
            for (let i = 0; i < count; i++) {
                const at = 1 + i * FT6336_POINT_BYTES;
                const slot = i * POINT_ITEMS;
                scratch[slot] = bytes[at + 2] >> 4;
                scratch[slot + 1] = ((bytes[at] & 0x0f) << 8) | bytes[at + 1];
                scratch[slot + 2] = ((bytes[at + 2] & 0x0f) << 8) | bytes[at + 3];
            }

            return count;
        },

        clear: null,
    },

    // read by the board's system: no address, no registers (see #startBuiltin)
    builtin: null,
};

// The type of the touch panel the board's system reads.
const BUILTIN = "builtin";

// #############################################################################

// ### Helpers #################################################################

/**
 * The calibration the board's description gives to its touch part of model
 * 'type' at 'address' (its "calibration"), when there is one; else null.
 * A board whose touch panel reports its points off says so in its file
 * (boards/<board>.json: device/board's description()).
 */
function boardCalibration(type, address) {
    // the parts of the board's description (no description: none)
    const parts = description()?.parts ?? [];

    for (const part of parts) {
        // its address: a number, or a text in the description ("0x14")
        const partAddress = typeof part.address === "string" ? Number(part.address) : part.address;

        // this part: its model, and its address when it tells one
        const isModel = part.model === type;
        const isAddress = partAddress === undefined || partAddress === address;
        const isThisPart = isModel && isAddress;

        // this part, with a calibration: found
        if (isThisPart && part.calibration !== undefined) {
            return part.calibration;
        }
    }

    // no such part, or none with a calibration
    return null;
}

// ### Touch ###################################################################

/**
 * A touch controller read in the background: its 'points' (made once,
 * updated in place) and their 'count', in the coordinates of the drawing,
 * and a callback when a finger comes, goes or moves.
 */
export class Touch {
    #model;                         // the entry of TYPES
    #bus;                           // the I2C bus
    #ownsBus;                       // true: opened here, closed by close()
    #device;                        // the controller on the bus
    #interrupt = null;              // Gpio of the interrupt pin; null: polled
    #panel = null;                  // TouchPanel of sys/draw (type "builtin"); null: a controller on I2C
    #period;                        // ms between two reads, at least
    #idlePeriod;                    // the same while nobody touches, without interrupt pin (never shorter)
    #threshold;                     // pixels: a smaller move is not reported
    #panelWidth;                    // the width of the panel at rotation 0, pixels
    #panelHeight;                   // the height of the panel at rotation 0, pixels
    #rangeX;                        // the range of the controller's x (the panel's when it gives none)
    #rangeY;                        // the range of the controller's y (the panel's when it gives none)
    #swapXY;                        // true: the touch panel is mounted with x and y exchanged
    #mirrorX;                       // true: x mirrored after the exchange (in the controller's coordinates)
    #mirrorY;                       // true: y mirrored after the exchange (in the controller's coordinates)
    #calibration = null;            // { scaleX, offsetX, scaleY, offsetY } in pixels of the panel at rotation 0; null: none
    #scratch;                       // the points of the last report read: id, x, y each
    #callback = null;               // onChange(); null: none
    #timer = null;                  // the next read, planned; null: none
    #reading = false;               // a read is running
    #signalled = false;             // the interrupt came during the running read
    #lastRead = -Infinity;          // Date.now() of the last read; -Infinity: none yet
    #failing = false;               // the last read failed (its error printed once)
    #closed = false;                // true: closed, no more reads

    /**
     * Opens the touch controller 'type' ("gt911", "ft6336") on 'bus' (an
     * I2c opened by the program, left open by close()) or on the bus 'port'
     * with pins 'sda' and 'scl' (opened here). The coordinates are those of
     * the drawing of 'display' (its size and rotation), or of a screen of
     * 'width' x 'height' turned by 'rotation'. 'interrupt': the pin of the
     * controller's signal, none: polled (IDLE_RATE times a second while
     * nobody touches, 'rate' times while a finger is on it). 'swapXY',
     * 'mirrorX', 'mirrorY': how the touch panel is mounted on the display,
     * when its coordinates are not those of the display at rotation 0.
     * 'calibration': the correction of a touch panel that reports its
     * points shifted or stretched (see the property); not given: the one of
     * the board's description, null: none.
     */
    constructor({
        type, bus, port, sda, scl, address, interrupt,
        rate = DEFAULT_RATE, threshold = DEFAULT_THRESHOLD,
        display, width, height, rotation = 0,
        swapXY = false, mirrorX = false, mirrorY = false,
        calibration,
    } = {}) {
        // the controller: a known type
        const isKnown = type in TYPES;
        if (!isKnown) {
            const known = Object.keys(TYPES).join(", ");
            throw new RangeError(`touch: unknown type '${type}' (known: ${known})`);
        }

        // its entry (null: the touch panel of the board's system)
        const model = TYPES[type];

        // the screen the coordinates are given in: the display's or the one told
        const screen = display ?? { width, height, rotation };

        // its rotation, as a number of quarter turns (-1: not a rotation)
        const turn = ROTATIONS.indexOf(screen.rotation);
        if (turn < 0) {
            throw new RangeError("touch: rotation must be 0, 90, 180 or 270");
        }

        // its size
        const hasSize = screen.width > 0 && screen.height > 0;
        if (!hasSize) {
            throw new TypeError("touch: give the display, or its width and height");
        }

        // the reads a second: 1000 at most, one a millisecond
        const isRateValid = rate > 0 && rate <= 1000;
        if (!isRateValid) {
            throw new RangeError("touch: rate must be above 0, 1000 at most (reads a second)");
        }

        // the controller's entry and the screen
        this.#model = model;
        this.width = screen.width;
        this.height = screen.height;
        this.rotation = screen.rotation;

        // the pauses between two reads (ms), and the smallest move reported
        this.#period = Math.round(1000 / rate);
        this.#idlePeriod = Math.max(this.#period, Math.round(1000 / IDLE_RATE));
        this.#threshold = threshold;

        // how the touch panel is mounted on the display
        this.#swapXY = swapXY === true;
        this.#mirrorX = mirrorX === true;
        this.#mirrorY = mirrorY === true;

        // the calibration: the one given (null: none), else the board's
        if (calibration !== undefined) {
            this.calibration = calibration;
        } else {
            this.calibration = boardCalibration(type, address ?? model?.address);
        }

        // the panel at rotation 0: the size exchanged when on its side
        const isOnItsSide = turn % 2 === 1;
        this.#panelWidth = isOnItsSide ? screen.height : screen.width;
        this.#panelHeight = isOnItsSide ? screen.width : screen.height;

        // the touch panel of the board's system: no bus, started
        if (type === BUILTIN) {
            this.#startBuiltin();
            return;
        }

        // the bus: the program's, or opened here
        this.#ownsBus = bus === undefined;
        this.#bus = bus ?? new I2c(port, { sda, scl, frequency: BUS_FREQUENCY });

        // the controller and what it is set to; a step that fails gives back
        // what was opened
        try {
            this.#start(address ?? model.address, interrupt);
        } catch (error) {
            this.close();
            throw error;
        }
    }

    /**
     * Starts the touch panel the board's system reads: its points and
     * ranges; its reports start the reads.
     */
    #startBuiltin() {
        // the panel (an Error ENODEV when the board reads none)
        this.#panel = new TouchPanel();
        this.maxPoints = this.#panel.maxPoints;
        this.#rangeX = this.#panel.rangeX;
        this.#rangeY = this.#panel.rangeY;

        // the points, made once, and the scratch of the reads
        this.#makePoints();

        // each report starts a read, as an interrupt pin
        this.#panel.onChange(() => {
            this.#wake();
        });

        // a first read: a finger may be on the screen already
        this.#wake();
    }

    /**
     * Opens the controller at 'address', reads its set-up, makes the points,
     * watches the 'interrupt' pin (if any) and starts the first read.
     */
    #start(address, interrupt) {
        // the controller, and what it is set to
        this.#device = this.#bus.device(address);
        const setup = this.#model.open(this.#device);
        this.maxPoints = setup.maxPoints;

        // the range of its coordinates: its own, or the panel's (exchanged
        // when the touch panel is mounted with x and y exchanged)
        const panelRangeX = this.#swapXY ? this.#panelHeight : this.#panelWidth;
        const panelRangeY = this.#swapXY ? this.#panelWidth : this.#panelHeight;
        this.#rangeX = setup.rangeX > 0 ? setup.rangeX : panelRangeX;
        this.#rangeY = setup.rangeY > 0 ? setup.rangeY : panelRangeY;

        // the points, made once, and the scratch of the reads
        this.#makePoints();

        // the interrupt pin: its signal (falling edge) starts the reads
        if (interrupt !== undefined) {
            this.#interrupt = new Gpio(interrupt, { mode: "input" });

            // each signal starts a read
            this.#interrupt.onChange(() => {
                this.#wake();
            }, { edge: "falling" });
        }

        // a first read: a finger may be on the screen already
        this.#wake();
    }

    /**
     * Makes the 'maxPoints' points once (the reads update them in place),
     * none touched yet, and the scratch of the reads.
     */
    #makePoints() {
        // the points: one object each, updated in place
        this.points = [];

        for (let i = 0; i < this.maxPoints; i++) {
            this.points.push({ id: 0, x: 0, y: 0 });
        }

        // none touched yet
        this.count = 0;

        // the scratch: id, x, y of each point of a report
        this.#scratch = new Int32Array(this.maxPoints * POINT_ITEMS);
    }

    /**
     * Calls 'callback()' each time a finger comes, goes or moves (see the
     * top of the file); null: no more calls. One callback at a time.
     */
    onChange(callback) {
        // a function, or null
        if (callback !== null && typeof callback !== "function") {
            throw new TypeError("touch: onChange takes a function or null");
        }

        // it replaces the one before
        this.#callback = callback;
    }

    /**
     * Stops reading; frees the interrupt pin, the controller and the bus if
     * it was opened here. Closing twice does nothing.
     */
    close() {
        // no more reads: a running read stops at its end
        this.#closed = true;

        // the planned read cancelled
        if (this.#timer !== null) {
            clearTimeout(this.#timer);
            this.#timer = null;
        }

        // the pin, the panel, the controller, and the bus if opened here
        this.#interrupt?.close();
        this.#panel?.close();
        this.#device?.close();
        if (this.#ownsBus) {
            this.#bus?.close();
        }
    }

    /**
     * Plans a read: now, or once the period has passed since the last one.
     * Nothing when one is planned already; when one is running, another one
     * follows it.
     */
    #wake() {
        // closed: no more reads
        if (this.#closed) {
            return;
        }

        // a read running: what it brings may be older than this, read again after it
        if (this.#reading) {
            this.#signalled = true;
            return;
        }

        // a read planned already: it will see this change
        if (this.#timer !== null) {
            return;
        }

        // the pause between two reads: longer while nobody touches when the
        // controller is polled (no signal tells when a finger comes)
        const isPolled = this.#interrupt === null && this.#panel === null;
        const isIdle = isPolled && this.count === 0;
        const period = isIdle ? this.#idlePeriod : this.#period;

        // the period over already: a read now, nothing to plan
        const wait = this.#lastRead + period - Date.now();
        if (wait <= 0) {
            this.#read();
            return;
        }

        // else a read when the period is over
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.#read();
        }, wait);
    }

    /**
     * Reads a report of the controller, updates the points, plans the next
     * read while needed, then calls the callback when something changed.
     */
    async #read() {
        // a read running from now: a signal from now on asks for another one
        this.#reading = true;
        this.#signalled = false;
        this.#lastRead = Date.now();

        // the report (the system's, or the controller's); a failure is
        // printed once, until a read succeeds
        let changed = false;
        try {
            // the points found: the system's panel at once, a controller on I2C
            let found;
            if (this.#panel !== null) {
                found = this.#panel.read(this.#scratch);
            } else {
                found = await this.#readController();
            }

            // a new report, and still open: the points updated
            const isNewReport = found >= 0 && !this.#closed;
            if (isNewReport) {
                changed = this.#update(found);
            }

            // a read that succeeds
            this.#failing = false;
        } catch (error) {
            // the first failure in a row printed, unless closed
            const isFirstFailure = !this.#closed && !this.#failing;
            if (isFirstFailure) {
                console.log(`touch: ${error.message}`);
            }

            this.#failing = true;
        }

        // the read over
        this.#reading = false;

        // closed during the read: no next read, no callback
        if (this.#closed) {
            return;
        }

        // again: a finger on the screen (its moves and its release), nothing
        // that signals the reports (no interrupt pin, not the system's), a
        // signal during this read, or a failed read
        const isSignalled = this.#interrupt !== null || this.#panel !== null;
        const again = this.count > 0 || !isSignalled || this.#signalled || this.#failing;
        if (again) {
            this.#wake();
        }

        // last: an exception of the callback stops nothing
        if (changed && this.#callback !== null) {
            this.#callback();
        }
    }

    /**
     * A report of the controller on I2C into the scratch: how many points,
     * or -1 when it has no new report (cleared once read, if it wants).
     */
    async #readController() {
        // the report: its request written, its bytes read
        const model = this.#model;
        const size = model.reportBytes(this.maxPoints);
        const bytes = await this.#device.writeRead(model.request, size);

        // its points into the scratch
        const found = model.parse(bytes, this.#scratch, this.maxPoints);

        // a new report cleared, when the controller wants it
        const mustClear = found >= 0 && model.clear !== null;
        if (mustClear) {
            await this.#device.write(model.clear);
        }

        return found;
    }

    /**
     * Takes the 'found' points of the scratch, in the coordinates of the
     * drawing; true if a finger came, went or moved by 'threshold' or more
     * (a smaller move keeps the point where it was reported).
     */
    #update(found) {
        // the points of the report
        const scratch = this.#scratch;

        // into the coordinates of the drawing, in the scratch
        for (let i = 0; i < found; i++) {
            this.#toDrawing(scratch, i * POINT_ITEMS);
        }

        // a change: another number of fingers, another finger, a move
        let changed = found !== this.count;

        for (let i = 0; i < found && !changed; i++) {
            const point = this.points[i];
            const at = i * POINT_ITEMS;
            const isOtherFinger = scratch[at] !== point.id;
            const movedX = Math.abs(scratch[at + 1] - point.x) >= this.#threshold;
            const movedY = Math.abs(scratch[at + 2] - point.y) >= this.#threshold;
            changed = isOtherFinger || movedX || movedY;
        }

        // nothing changed: the points stay where they were reported
        if (!changed) {
            return false;
        }

        // the points, in place
        for (let i = 0; i < found; i++) {
            const point = this.points[i];
            const at = i * POINT_ITEMS;
            point.id = scratch[at];
            point.x = scratch[at + 1];
            point.y = scratch[at + 2];
        }

        // and their number
        this.count = found;
        return true;
    }

    /**
     * The correction of the points, in pixels of the panel at rotation 0
     * (the same whatever the rotation of the display): x = x * scaleX +
     * offsetX, y = y * scaleY + offsetY, before the points are kept within
     * the panel (so that a panel reporting short of its edges reaches them);
     * null: none. For a touch panel that reports its points shifted or
     * stretched (2026-12-07, the ITEAD Open Nextion: x about 1.14 times too
     * far from the center, y about 10 pixels low). A program measures it
     * with the calibration removed (null), at rotation 0.
     */
    get calibration() {
        // a copy: changing it changes nothing here
        return this.#calibration === null ? null : { ...this.#calibration };
    }

    /**
     * Sets the correction of the points (see the getter); null or undefined:
     * none, a number left out: no correction of it. A TypeError when one is
     * not a finite number.
     */
    set calibration(value) {
        // none: the points are not corrected
        const isNone = value === null || value === undefined;
        if (isNone) {
            this.#calibration = null;
            return;
        }

        // its four numbers, each one left out giving no correction
        const { scaleX = 1, offsetX = 0, scaleY = 1, offsetY = 0 } = value;

        // four finite numbers
        const areScalesFinite = Number.isFinite(scaleX) && Number.isFinite(scaleY);
        const areOffsetsFinite = Number.isFinite(offsetX) && Number.isFinite(offsetY);
        const areFinite = areScalesFinite && areOffsetsFinite;
        if (!areFinite) {
            throw new TypeError("touch: calibration takes finite numbers scaleX, offsetX, scaleY, offsetY");
        }

        // kept as a copy: the object given may change afterwards
        this.#calibration = { scaleX, offsetX, scaleY, offsetY };
    }

    /**
     * Turns the point at 'at' of 'scratch' from the controller's coordinates
     * into those of the drawing: the mounting of the touch panel undone
     * (x and y exchanged, then mirrored), scaled to the panel, corrected by
     * the calibration, kept within the panel, then turned as the display
     * (rotation clockwise).
     */
    #toDrawing(scratch, at) {
        // the mounting: x and y exchanged, with the controller's ranges
        const swapped = this.#swapXY;
        const rangeX = swapped ? this.#rangeY : this.#rangeX;
        const rangeY = swapped ? this.#rangeX : this.#rangeY;
        let x = swapped ? scratch[at + 2] : scratch[at + 1];
        let y = swapped ? scratch[at + 1] : scratch[at + 2];

        // then mirrored, within those ranges
        if (this.#mirrorX) {
            x = rangeX - 1 - x;
        }

        if (this.#mirrorY) {
            y = rangeY - 1 - y;
        }

        // a pixel of the panel at rotation 0
        const panelWidth = this.#panelWidth;
        const panelHeight = this.#panelHeight;
        let column = (x * panelWidth) / rangeX;
        let row = (y * panelHeight) / rangeY;

        // corrected by the calibration, if any
        const calibration = this.#calibration;
        if (calibration !== null) {
            column = column * calibration.scaleX + calibration.offsetX;
            row = row * calibration.scaleY + calibration.offsetY;
        }

        // a whole pixel, within the panel
        column = Math.max(0, Math.min(panelWidth - 1, Math.floor(column)));
        row = Math.max(0, Math.min(panelHeight - 1, Math.floor(row)));

        // turned as the drawing
        switch (this.rotation) {
            case 90: {
                scratch[at + 1] = row;
                scratch[at + 2] = panelWidth - 1 - column;
                break;
            }
            case 180: {
                scratch[at + 1] = panelWidth - 1 - column;
                scratch[at + 2] = panelHeight - 1 - row;
                break;
            }
            case 270: {
                scratch[at + 1] = panelHeight - 1 - row;
                scratch[at + 2] = column;
                break;
            }
            default: {
                scratch[at + 1] = column;
                scratch[at + 2] = row;
                break;
            }
        }
    }
}
