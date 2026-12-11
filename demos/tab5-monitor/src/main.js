/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A patient monitor on the M5Stack Tab5 (1280 x 720, landscape), made with
// stdlib/ui, its readings made up by simulation.js:
//   - at the top: the patient, the hospital, the room and the time, the
//     condition, and a button that calls the nurse;
//   - on the left, in blocks: the blood pressure, the insulin pump, the
//     spirometry;
//   - on the right: the pulse oximeter and the ECG, each a wave that moves
//     on and its reading in a box;
//   - at the bottom: the load of the program's JS thread, a bar from green
//     (idle) to red (busy).
// A tap on a wave changes how both move: scrolling (the whole wave slides to
// the left, the newest sample at the right edge) or sweeping (as most
// monitors: a gap runs from left to right, the new samples written behind it
// over the old ones).
//
// The waves are drawn by stroke(): one command for a whole wave, a smoothed
// line 2.5 pixels wide through points in sixteenths of a pixel. Their points
// are made once, when each sample arrives (see "A wave" below). Each image draws only
// the areas of the two waves again; the other readings are drawn again when
// their text changes.
import { Display } from "stdlib/display";
import { Touch } from "stdlib/touch";
import { Ui, defaultTheme, Component, VBox, HBox } from "stdlib/ui";
import inter24 from "stdlib/fonts/inter24";
import { load } from "device/board";
import { Patient } from "./simulation.js";
import vitals100 from "./vitals100.bin" with { type: "bytes" };
import values48 from "./values48.bin" with { type: "bytes" };
import bold28 from "./bold28.bin" with { type: "bytes" };
import icons40 from "./icons40.bin" with { type: "bytes" };

// ### Constants ###############################################################

// icons: code points of the Phosphor icons (bold) in icons40.bin
const ICON = {
    phone: 0xE3B8,
    calling: 0xE3BA,
    heartbeat: 0xE2AC,
};

// the colors
const BACKGROUND = 0x000000;        // behind everything
const LINE = 0x2c3238;              // the lines between the parts
const TEXT = 0xeef1f4;              // titles and main text
const MUTED = 0x8d97a1;             // labels and units
const LOGO = 0x14b8a6;              // the logo's square and its name
const STABLE = 0x3ddc84;            // the patient's condition
const PRESSURE = 0x3ddc84;          // the blood pressure: green
const INSULIN = 0xff4d3d;           // the insulin pump: red...
const GLUCOSE = 0xff9a2e;           // ... and the glucose: orange
const SPIROMETRY = 0xeef1f4;        // the spirometry: white
const PULSE_WAVE = 0x3ddc84;        // the oximeter's wave, and its box
const PULSE_BOX = 0x1f9e4f;
const ECG_WAVE = 0x3aa8ff;          // the ECG's wave, and its box
const ECG_BOX = 0x1a7fd4;
const BOX_TEXT = 0xffffff;          // the readings in the boxes
const PHONE = 0x22b14c;             // the call button, at rest...
const CALLING = 0xe5393b;           // ... and while it calls
const IDLE = 0x3ddc84;              // the load bar: green when idle...
const BUSY = 0xe5393b;              // ... red when busy
const LOAD_TRACK = 0x1c2228;        // ... on this track

// the header
const HEADER_HEIGHT = 104;
const LOGO_X = 20;                  // the logo's square: its left, top, size, corners
const LOGO_Y = 20;
const LOGO_SIZE = 64;
const LOGO_RADIUS = 14;
const LOGO_NAME_X = 98;             // the name after it
const PATIENT_X = 270;              // the left of the patient's block
const HOSPITAL_X = 570;             // ... of the hospital's
const CONDITION_X = 860;            // ... of the condition's
const SEPARATORS = [250, 550, 840]; // the x of the lines between the blocks
const SEPARATOR_TOP = 20;           // their top and bottom
const SEPARATOR_BOTTOM = 84;
const LINE_1 = 30;                  // the middle of the three lines of a block
const LINE_2 = 54;
const LINE_3 = 78;
const NAME_Y = 36;                  // the middle of the patient's name
const ID_Y = 72;                    // ... and of the line under it
const PHONE_X = 1222;               // the call button: its center, radius
const PHONE_Y = 52;
const PHONE_RADIUS = 36;
const PHONE_TOUCH = 60;             // a finger this close to its center presses it
const CALL_MS = 6000;               // how long it calls

// the box shown during a call, over the top of the right column
const CALL_BOX_TOP = HEADER_HEIGHT + 16;
const CALL_BOX_RIGHT = 16;
const CALL_BOX_WIDTH = 500;
const CALL_BOX_HEIGHT = 120;
const CALL_BOX_RADIUS = 16;
const CALL_BOX_BORDER = 2;
const CALL_BOX_BACKGROUND = 0x1c2228;
const CALL_ICON_X = 56;             // from its left to the middle of the icon
const CALL_TEXT_X = 100;            // ... to its text
const CALL_LINE_GAP = 18;           // from its middle to the middle of each line of text

// the patient, the hospital, the time (the board has no clock set: the demo
// starts at 09:41 on its day)
const PATIENT_NAME = "Doe, Johnny M.";
const PATIENT_ID = "ID 271208";
const HOSPITAL = "City General Hospital";
const ROOM = "Room 132, bed 2";
const DATE = "12/11/2026";
const START_MINUTES = 9 * 60 + 41;  // minutes after midnight

// the body under the header: two columns
const BODY_PADDING = 12;
const COLUMN_GAP = 16;
const PANEL_GAP = 12;
const LEFT_WIDTH = 560;             // the left column
const PRESSURE_HEIGHT = 176;        // its blocks; the spirometry takes the rest
const INSULIN_HEIGHT = 184;

// the load bar at the bottom: "CPU", the bar on its track, the percentage
const LOAD_HEIGHT = 32;
const LOAD_LABEL_X = 12;            // the left of "CPU"
const LOAD_BAR_X = 80;              // the left of the track
const LOAD_BAR_RIGHT = 100;         // from the right of the track to the right of the screen
const LOAD_BAR_HEIGHT = 10;
const LOAD_TEXT_RIGHT = 12;         // from the right of the percentage to the right of the screen
const LOAD_PERIOD = 1000;           // the load is read every second, ms

// a block: its title, a line under it, then its content
const TITLE_Y = 20;                 // from its top to the middle of its title
const TITLE_LINE_Y = 44;            // ... to the line under the title
const CONTENT_Y = 54;               // ... to its content

// the blood pressure
const PRESSURE_DIGITS_Y = 62;       // from the content's top to the middle of the digits
const PRESSURE_NAME_Y = 40;         // ... of "SYS" / "DIA"
const PRESSURE_UNIT_Y = 78;         // ... of "mmHg"
const PRESSURE_LABEL_GAP = 14;      // between the digits and "SYS"
const PRESSURE_GROUP_GAP = 28;      // between "mmHg" and the diastolic digits

// a block of fields (insulin pump, spirometry): in columns, each a label, a
// value, a unit
const FIELD_LABEL_Y = 18;           // from the content's top to the middle of the label
const FIELD_VALUE_Y = 66;           // ... of the value
const FIELD_UNIT_Y = 112;           // ... of the unit

// a wave and its box
const BOX_WIDTH = 210;
const BOX_RADIUS = 14;
const BOX_GAP = 16;                 // between the wave and its box
const BOX_DIGITS_Y = 96;            // from the box's top to the middle of the reading
const BOX_UNIT_Y = 40;              // from the box's bottom to the middle of its unit
const WAVE_MARGIN = 8;              // the wave stays this far from the top and bottom
// the height of a wave, centered beside its box: each image draws it all
// again, and the Tab5 takes about 0.35 us a pixel (measured 2026-12-11: two
// waves of 460 x 230 pixels, 75 ms an image), so a lower wave moves faster
const WAVE_HEIGHT = 170;
const MODE_RIGHT = 8;               // the mode, from the right of the title's line

// the waves
const SAMPLES_PER_SECOND = 150;     // one sample a pixel: the waves move 150 pixels a second
const FRAME_MS = 40;                // an image every 40 ms: 25 a second
const MOST_SAMPLES = 30;            // at most that many samples made at once (after a pause)
const WAVE_CAPACITY = 1024;         // samples kept per wave (more than a wave's width)
const SWEEP_GAP = 14;               // the gap in front of the newest sample, while sweeping
const ECG_LOW = -0.45;              // the ECG's range shown, mV
const ECG_HIGH = 1.25;
const PULSE_LOW = -0.15;            // the pulse's range shown
const PULSE_HIGH = 1.30;

// the line of a wave: its width, the bits of fraction of its points
// (sixteenths of a pixel); the line reaches half its width and half a
// pixel beyond its points, so they stay WAVE_INSET pixels inside its area
const WAVE_WIDTH = 2.5;
const SUBPIXEL = 4;
const SIXTEENTHS = 16;
const WAVE_INSET = 2;

// ### The screen and the touch panel ##########################################

const lcd = new Display({ type: "builtin", backlight: 22, rotation: 90, commands: 4096 });
const touch = new Touch({ type: "gt911", port: 0, sda: 31, scl: 32, interrupt: 23, display: lcd });

// ### Fonts, theme ############################################################

const FONT_VITALS = lcd.font(vitals100, { tabularDigits: true });
const FONT_VALUE = lcd.font(values48, { tabularDigits: true });
const FONT_BOLD = lcd.font(bold28);
const FONT_TEXT = lcd.font(inter24);
const FONT_ICONS = lcd.font(icons40);

// the theme, with the fonts of the demo
const theme = defaultTheme({ fonts: { normal: FONT_TEXT, title: FONT_BOLD, small: FONT_TEXT } });

// the user interface, on the screen and the touch panel
const ui = new Ui({ display: lcd, touch, theme, maxFps: 1000 / FRAME_MS });

// ### Small helpers ###########################################################

/**
 * The top of a line of text whose capital letters are centered on 'cy'.
 */
function textTop(font, cy) {
    return cy - font.ascent + (font.capHeight >> 1);
}

/**
 * Draws a text starting at 'x', its capital letters centered on 'cy'.
 * Returns the x after it.
 */
function drawLeft(display, text, font, x, cy, color) {
    display.text(x, textTop(font, cy), text, font, color);
    return x + display.textWidth(text, font);
}

/**
 * Draws a text ending at 'x', its capital letters centered on 'cy'.
 */
function drawRight(display, text, font, x, cy, color) {
    const width = display.textWidth(text, font);
    display.text(x - width, textTop(font, cy), text, font, color);
}

/**
 * Draws a text centered on (cx, cy): its capital letters centered.
 */
function drawCentered(display, text, font, cx, cy, color) {
    const width = display.textWidth(text, font);
    display.text(cx - (width >> 1), textTop(font, cy), text, font, color);
}

/**
 * Draws an icon (a code point of the icon font) centered on (cx, cy).
 */
function drawIcon(display, code, cx, cy, color) {
    const text = String.fromCharCode(code);
    const width = display.textWidth(text, FONT_ICONS);
    display.text(cx - (width >> 1), cy - (FONT_ICONS.lineHeight >> 1), text, FONT_ICONS, color);
}

/**
 * A number written with two digits at least ("07").
 */
function twoDigits(value) {
    return String(value).padStart(2, "0");
}

/**
 * One channel of a color (0..255) between two, 'amount' (0..1) of the way.
 */
function mixChannel(from, to, amount) {
    return Math.round(from + (to - from) * amount);
}

/**
 * A color (0xRRGGBB) between two, 'amount' (0..1) of the way.
 */
function blend(a, b, amount) {
    const red = mixChannel((a >> 16) & 0xff, (b >> 16) & 0xff, amount);
    const green = mixChannel((a >> 8) & 0xff, (b >> 8) & 0xff, amount);
    const blue = mixChannel(a & 0xff, b & 0xff, amount);
    return (red << 16) | (green << 8) | blue;
}

// ### State ###################################################################

// the made-up patient
const patient = new Patient();

// when the program started, and the samples of the waves made since
const startedAt = Date.now();
let samplesMade = 0;

// what the user chose
const state = {
    sweeping: false,                // the waves sweep, else they scroll
    calling: false,                 // the nurse is being called (the call box shown)
    callTimer: null,                // ends the call; null: no call
};

/**
 * The time shown: the start time and the minutes gone since the start.
 */
function clock() {
    const minutesGone = Math.floor((Date.now() - startedAt) / 60000);
    const minutes = (START_MINUTES + minutesGone) % (24 * 60);
    const hours = Math.floor(minutes / 60);
    return `${twoDigits(hours)}:${twoDigits(minutes % 60)}`;
}

/**
 * True while the button calls the nurse.
 */
function isCalling() {
    return state.calling;
}

// ### A wave: its samples, drawn scrolling or sweeping ########################

// The points of a wave are made when its samples arrive, not at each image:
// the y of a sample never changes once its area is known (doubles are computed
// in software on the boards: one y costs several microseconds there).
// The points are in sixteenths of a pixel (stroke() with SUBPIXEL), x and y.
//   - scrolling: the points are a ring of WAVE_CAPACITY positions written
//     twice, at 'p' and at 'p + WAVE_CAPACITY', each with x = its position:
//     the last 'width' samples are then always one run of points, from the
//     position of the oldest one, and the run is moved to the area by the
//     display's origin (setOrigin): nothing is computed per point;
//   - sweeping: one point per column of the area, x = the column; a new
//     sample changes the point of its column only.
// When the area changes (the first layout), every point is made again from
// the samples kept.

/**
 * 'value' brought between 0 and size - 1, round: wrap(-1, 10) is 9.
 */
function wrap(value, size) {
    return ((value % size) + size) % size;
}

class Wave {
    #samples = new Float32Array(WAVE_CAPACITY);            // the last samples, round the array
    #count = 0;                                             // the samples added since the start
    #ring = new Int16Array(4 * WAVE_CAPACITY);             // scrolling: x, y of each position, twice round
    #columns = new Int16Array(2 * WAVE_CAPACITY);          // sweeping: x, y of each column
    #low;                                                   // the value drawn at the bottom
    #high;                                                  // ... and at the top

    // the area the points are made for; width 0: none yet
    #top = 0;                       // its top, screen pixels
    #height = 0;                    // its height, pixels
    #width = 0;                     // the columns of its points: the line stays in the area

    /**
     * A wave whose values from 'low' to 'high' fill its height.
     */
    constructor(low, high) {
        this.#low = low;
        this.#high = high;

        // the x of each position of the ring: the position itself
        for (let position = 0; position < 2 * WAVE_CAPACITY; position++) {
            this.#ring[2 * position] = position * SIXTEENTHS;
        }

        // the x of each column: the column itself
        for (let column = 0; column < WAVE_CAPACITY; column++) {
            this.#columns[2 * column] = column * SIXTEENTHS;
        }
    }

    /**
     * Adds a sample, the newest: its points made when the area is known.
     */
    add(value) {
        const index = this.#count;
        this.#samples[index % WAVE_CAPACITY] = value;
        this.#count++;

        // its points
        if (this.#width > 0) {
            this.#place(index, this.#y(value));
        }
    }

    /**
     * Draws it in 'area' (screen pixels), scrolling or sweeping.
     */
    draw(display, area, color, isSweeping) {
        // its points made again when the area changed
        this.#fit(area);

        // nothing yet
        if (this.#count === 0) {
            return;
        }

        // the wave
        if (isSweeping) {
            this.#drawSweeping(display, area, color);
        } else {
            this.#drawScrolling(display, area, color);
        }
    }

    /**
     * Writes the y of sample 'index' in its two positions of the ring and in
     * its column.
     */
    #place(index, y) {
        const position = wrap(index, WAVE_CAPACITY);
        this.#ring[2 * position + 1] = y;
        this.#ring[2 * (position + WAVE_CAPACITY) + 1] = y;

        // its column, while sweeping
        const column = wrap(index, this.#width);
        this.#columns[2 * column + 1] = y;
    }

    /**
     * Makes every point again when 'area' is not the one they were made for.
     */
    #fit(area) {
        // the columns of the points: the line stays in the area, no wider
        // than the samples kept
        const width = Math.min(area.width - 2 * WAVE_INSET, WAVE_CAPACITY);

        // the same area: the points are right
        const isSame = area.y === this.#top && area.height === this.#height && width === this.#width;
        if (isSame) {
            return;
        }

        // the new area
        this.#top = area.y;
        this.#height = area.height;
        this.#width = width;

        // the samples of a whole ring, oldest first (those before the first
        // sample: 0), each placed again
        const first = this.#count - WAVE_CAPACITY;
        for (let index = first; index < this.#count; index++) {
            let value = 0;
            if (index >= 0) {
                value = this.#samples[index % WAVE_CAPACITY];
            }

            // its points
            this.#place(index, this.#y(value));
        }
    }

    /**
     * The y of a value in the area, in sixteenths of a pixel: 'low' at its
     * bottom, 'high' at its top (the line stays in the area).
     */
    #y(value) {
        // its place in the height the line may take
        const part = (value - this.#low) / (this.#high - this.#low);
        const top = this.#top + WAVE_INSET;
        const height = this.#height - 2 * WAVE_INSET;
        const y = top + height - part * height;

        // in sixteenths of a pixel, kept in that height
        const sixteenths = Math.round(y * SIXTEENTHS);
        return Math.max(top * SIXTEENTHS, Math.min((top + height) * SIXTEENTHS, sixteenths));
    }

    /**
     * Scrolling: the newest sample at the right edge, the older ones to its
     * left: the run of the ring from the oldest one shown, moved to the
     * area.
     */
    #drawScrolling(display, area, color) {
        const width = this.#width;
        const oldest = this.#count - width;

        // where the run starts in the ring (the oldest sample shown; before
        // the first sample: the positions of the ring from the end)
        const start = wrap(oldest, WAVE_CAPACITY);
        const run = this.#ring.subarray(2 * start);

        // the run, its x moved from the ring's positions to the area's
        drawLine(display, run, width, color, area.x + WAVE_INSET - start);
    }

    /**
     * Sweeping: sample n is in column n % width; the newest one is the
     * cursor, the columns of the gap after it are not drawn.
     */
    #drawSweeping(display, area, color) {
        const width = this.#width;
        const cursor = (this.#count - 1) % width;
        const columns = this.#columns;

        // the new part: from the left edge to the cursor
        drawLine(display, columns, cursor + 1, color, area.x + WAVE_INSET);

        // the old part: after the gap, to the right edge
        const oldStart = cursor + SWEEP_GAP + 1;
        if (oldStart < width) {
            const oldColumns = columns.subarray(2 * oldStart);
            drawLine(display, oldColumns, width - oldStart, color, area.x + WAVE_INSET);
        }
    }
}

/**
 * Draws the smoothed line of a wave through 'count' points (x, y, x, y...
 * in sixteenths of a pixel), its x moved by 'moveX' pixels.
 */
function drawLine(display, points, count, color, moveX) {
    display.setOrigin(moveX, 0);
    display.stroke(points, color, { width: WAVE_WIDTH, count, subpixel: SUBPIXEL });

    // the origin given back
    display.setOrigin(0, 0);
}

// the two waves
const pulseWave = new Wave(PULSE_LOW, PULSE_HIGH);
const ecgWave = new Wave(ECG_LOW, ECG_HIGH);

// ### What shows readings #####################################################

/**
 * A component that shows readings: refresh() draws it again when their text
 * changed.
 */
class Readings extends Component {
    #shown = "";                    // the texts drawn last, to see when they change

    /**
     * The texts of its readings (a subclass gives them).
     */
    texts() {
        return "";
    }

    /**
     * Drawn again when the text of a reading changed.
     */
    refresh() {
        const texts = this.texts();
        if (texts !== this.#shown) {
            this.#shown = texts;
            this.invalidate();
        }
    }
}

// ### The header ##############################################################

class Header extends Readings {
    /**
     * The texts it shows that change: the minute, the temperature, the call.
     */
    texts() {
        const temperature = `Temperature: ${patient.temperature.toFixed(1)} °C`;
        return `${clock()} ${temperature} ${isCalling()}`;
    }

    /**
     * A finger on the call button is taken.
     */
    onPointerDown(event) {
        const dx = event.clientX - PHONE_X;
        const dy = event.clientY - PHONE_Y;
        return dx * dx + dy * dy <= PHONE_TOUCH * PHONE_TOUCH;
    }

    /**
     * The finger lifted from the button: it calls the nurse for a while.
     */
    onPointerUp() {
        startCall();
    }

    /**
     * The logo, the patient, the hospital and the time, the condition, the
     * call button, a line under them.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const top = this.box.y;

        // the logo: a square with a heartbeat, and the name
        display.fillRoundRect(LOGO_X, top + LOGO_Y, LOGO_SIZE, LOGO_SIZE, LOGO_RADIUS, LOGO);
        drawIcon(display, ICON.heartbeat, LOGO_X + (LOGO_SIZE >> 1), top + LOGO_Y + (LOGO_SIZE >> 1), BOX_TEXT);
        const logoY = top + LOGO_Y + (LOGO_SIZE >> 1);
        const afterQjsx = drawLeft(display, "qjsx ", FONT_BOLD, LOGO_NAME_X, logoY, TEXT);
        drawLeft(display, "Care", FONT_BOLD, afterQjsx, logoY, LOGO);

        // the lines between the blocks
        for (const x of SEPARATORS) {
            display.fillRect(x, top + SEPARATOR_TOP, 1, SEPARATOR_BOTTOM - SEPARATOR_TOP, LINE);
        }

        // the patient
        drawLeft(display, PATIENT_NAME, FONT_BOLD, PATIENT_X, top + NAME_Y, TEXT);
        drawLeft(display, PATIENT_ID, FONT_TEXT, PATIENT_X, top + ID_Y, MUTED);

        // the hospital, the room, the date and time
        drawLeft(display, HOSPITAL, FONT_TEXT, HOSPITAL_X, top + LINE_1, TEXT);
        drawLeft(display, ROOM, FONT_TEXT, HOSPITAL_X, top + LINE_2, MUTED);
        drawLeft(display, `${DATE}  ${clock()}`, FONT_TEXT, HOSPITAL_X, top + LINE_3, MUTED);

        // the condition, the temperature, the weight
        const afterCondition = drawLeft(display, "Condition: ", FONT_TEXT, CONDITION_X, top + LINE_1, TEXT);
        drawLeft(display, "Stable", FONT_TEXT, afterCondition, top + LINE_1, STABLE);
        const temperature = `Temperature: ${patient.temperature.toFixed(1)} °C`;
        drawLeft(display, temperature, FONT_TEXT, CONDITION_X, top + LINE_2, MUTED);
        const weight = `Body weight: ${patient.weight.toFixed(1)} kg`;
        drawLeft(display, weight, FONT_TEXT, CONDITION_X, top + LINE_3, MUTED);

        // the call button: green at rest, red while it calls
        this.#drawButton(display, top);

        // the line under the header
        display.fillRect(0, top + HEADER_HEIGHT - 1, lcd.width, 1, LINE);
    }

    /**
     * The call button: a phone in a green disc, or while it calls a ringing
     * phone in a red one.
     */
    #drawButton(display, top) {
        const cy = top + PHONE_Y;

        // at rest
        if (!isCalling()) {
            display.disc(PHONE_X, cy, PHONE_RADIUS, PHONE);
            drawIcon(display, ICON.phone, PHONE_X, cy, BOX_TEXT);
            return;
        }

        // while it calls
        display.disc(PHONE_X, cy, PHONE_RADIUS, CALLING);
        drawIcon(display, ICON.calling, PHONE_X, cy, BOX_TEXT);
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: HEADER_HEIGHT };
    }
}

// ### A block: a title, a line, its content ###################################

/**
 * Draws the title of a block at the top of 'box', and the line under it.
 */
function drawTitle(display, title, box) {
    drawLeft(display, title, FONT_BOLD, box.x, box.y + TITLE_Y, TEXT);
    display.fillRect(box.x, box.y + TITLE_LINE_Y, box.width, 1, LINE);
}

class Panel extends Readings {
    title;                          // its title

    /**
     * A block titled 'title'; 'options' as for any component.
     */
    constructor(title, options) {
        super(options);
        this.title = title;
    }

    /**
     * Its title and the line under it, then its content.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;

        // the title and the line under it
        drawTitle(display, this.title, box);

        // the content
        const content = {
            x: box.x,
            y: box.y + CONTENT_Y,
            width: box.width,
            height: box.height - CONTENT_Y,
        };
        this.drawContent(display, content);
    }

    /**
     * Its content, in 'area' (a subclass draws it).
     */
    drawContent(display, area) {
    }
}

// ### The blood pressure ######################################################

class PressurePanel extends Panel {
    /**
     * The texts of its readings.
     */
    texts() {
        return `${patient.systolic} ${patient.diastolic}`;
    }

    /**
     * The systolic pressure, then the diastolic one after it.
     */
    drawContent(display, area) {
        const systolicEnd = this.#drawReading(display, area.x, area.y, String(patient.systolic), "SYS");
        const diastolicX = systolicEnd + PRESSURE_GROUP_GAP;
        this.#drawReading(display, diastolicX, area.y, String(patient.diastolic), "DIA");
    }

    /**
     * A reading at 'x': its large digits, then its name and "mmHg" over each
     * other. Returns the x after it.
     */
    #drawReading(display, x, top, digits, name) {
        // the digits
        const after = drawLeft(display, digits, FONT_VITALS, x, top + PRESSURE_DIGITS_Y, PRESSURE);

        // its name and its unit
        const labelX = after + PRESSURE_LABEL_GAP;
        const nameEnd = drawLeft(display, name, FONT_BOLD, labelX, top + PRESSURE_NAME_Y, PRESSURE);
        const unitEnd = drawLeft(display, "mmHg", FONT_TEXT, labelX, top + PRESSURE_UNIT_Y, MUTED);
        return Math.max(nameEnd, unitEnd);
    }
}

// ### A block of fields: the insulin pump, the spirometry #####################

class FieldsPanel extends Panel {
    #fields;                        // { label, unit, color, value() -> text }

    /**
     * A block titled 'title' showing 'fields' in columns; 'options' as for
     * any component.
     */
    constructor(title, fields, options) {
        super(title, options);
        this.#fields = fields;
    }

    /**
     * The texts of its readings.
     */
    texts() {
        const values = [];

        // the value of each field
        for (const field of this.#fields) {
            values.push(field.value());
        }

        return values.join(" ");
    }

    /**
     * The fields in columns of the same width: a label, a value, a unit.
     */
    drawContent(display, area) {
        const width = Math.floor(area.width / this.#fields.length);

        // each field, centered in its column
        for (let i = 0; i < this.#fields.length; i++) {
            const field = this.#fields[i];
            const cx = area.x + i * width + (width >> 1);

            // its label, its value, its unit
            drawCentered(display, field.label, FONT_TEXT, cx, area.y + FIELD_LABEL_Y, MUTED);
            drawCentered(display, field.value(), FONT_VALUE, cx, area.y + FIELD_VALUE_Y, field.color);
            drawCentered(display, field.unit, FONT_TEXT, cx, area.y + FIELD_UNIT_Y, MUTED);
        }
    }
}

// ### A block of a wave: its title, its wave, its reading in a box ############

// Three components, so that the image of each 40 ms, which asks for the area
// of the wave only, draws the wave only: the Ui draws the components the
// areas asked meet (areas close to each other merged: then the title or the
// box is drawn too, as it must be).

class WaveTitle extends Component {
    #title;                         // its text

    /**
     * The title 'title'; 'options' as for any component.
     */
    constructor(title, options) {
        super(options);
        this.#title = title;
    }

    /**
     * The title and the line under it, how the waves move at the right of
     * the line.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;

        // the title and the line under it
        drawTitle(display, this.#title, box);

        // how the waves move
        let mode = "Scroll";
        if (state.sweeping) {
            mode = "Sweep";
        }

        // at the right of the line
        drawRight(display, mode, FONT_TEXT, box.x + box.width - MODE_RIGHT, box.y + TITLE_Y, MUTED);
    }
}

class WaveView extends Component {
    #wave;                          // the wave it draws
    #color;                         // its color

    /**
     * Shows 'wave' in 'color'; 'options' as for any component.
     */
    constructor(wave, color, options) {
        super(options);
        this.#wave = wave;
        this.#color = color;
    }

    /**
     * The wave, a margin above and below it.
     */
    draw(ctx) {
        super.draw(ctx);
        const box = this.box;

        // the area of the wave: its box without the margins
        const area = {
            x: box.x,
            y: box.y + WAVE_MARGIN,
            width: box.width,
            height: box.height - 2 * WAVE_MARGIN,
        };

        // the wave
        this.#wave.draw(ctx.display, area, this.#color, state.sweeping);
    }
}

class ReadingBox extends Readings {
    #color;                         // the color of the box
    #unit;                          // the unit under the reading
    #value;                         // gives the reading, as text

    /**
     * The reading given by 'value()' in a box of 'color', over 'unit';
     * 'options' as for any component.
     */
    constructor(color, unit, value, options) {
        super(options);
        this.#color = color;
        this.#unit = unit;
        this.#value = value;
    }

    /**
     * The text of its reading.
     */
    texts() {
        return this.#value();
    }

    /**
     * The box, the reading and its unit.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;

        // the box
        display.fillRoundRect(box.x, box.y, box.width, box.height, BOX_RADIUS, this.#color);

        // the reading and its unit
        const cx = box.x + (box.width >> 1);
        drawCentered(display, this.#value(), FONT_VITALS, cx, box.y + BOX_DIGITS_Y, BOX_TEXT);
        drawCentered(display, this.#unit, FONT_BOLD, cx, box.y + box.height - BOX_UNIT_Y, BOX_TEXT);
    }
}

/**
 * A block of a wave: its title, then 'wave' drawn in 'color' beside the
 * reading given by 'value()' in a box of 'boxColor' over 'unit'. A tap on
 * the title or the wave changes how the waves move. Returns the block and
 * its parts: { block, title, view, reading }.
 */
function makeWaveBlock(title, { wave, color, boxColor, unit, value }) {
    // its parts
    const titleRow = new WaveTitle(title, { style: { height: CONTENT_Y }, onClick: changeMode });
    const viewStyle = { flex: 1, height: WAVE_HEIGHT, alignSelf: "center" };
    const view = new WaveView(wave, color, { style: viewStyle, onClick: changeMode });
    const reading = new ReadingBox(boxColor, unit, value, { style: { width: BOX_WIDTH } });

    // the title above the wave and its box
    const block = new VBox({
        style: { flex: 1 },
        children: [
            titleRow,
            new HBox({ style: { flex: 1, gap: BOX_GAP }, children: [view, reading] }),
        ],
    });

    return { block, title: titleRow, view, reading };
}

// ### The load bar ############################################################

class LoadBar extends Component {
    #load = 0;                      // the share of the last second the JS thread worked, 0..1

    /**
     * Reads the load of the JS thread: drawn again when its percentage
     * changed.
     */
    refresh() {
        const before = Math.round(this.#load * 100);
        this.#load = Math.min(load().js, 1);
        const after = Math.round(this.#load * 100);
        if (after !== before) {
            this.invalidate();
        }
    }

    /**
     * A line above it, "CPU", the bar on its track (its length and its color,
     * from green to red, say the load), the percentage.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cy = box.y + (box.height >> 1);

        // the line above it, and "CPU"
        display.fillRect(box.x, box.y, box.width, 1, LINE);
        drawLeft(display, "CPU", FONT_TEXT, box.x + LOAD_LABEL_X, cy, MUTED);

        // the track
        const trackX = box.x + LOAD_BAR_X;
        const trackWidth = box.width - LOAD_BAR_X - LOAD_BAR_RIGHT;
        const barY = cy - (LOAD_BAR_HEIGHT >> 1);
        const radius = LOAD_BAR_HEIGHT >> 1;
        display.fillRoundRect(trackX, barY, trackWidth, LOAD_BAR_HEIGHT, radius, LOAD_TRACK);

        // the bar, green when idle, red when busy
        const barWidth = Math.round(trackWidth * this.#load);
        const color = blend(IDLE, BUSY, this.#load);
        if (barWidth > 0) {
            display.fillRoundRect(trackX, barY, barWidth, LOAD_BAR_HEIGHT, radius, color);
        }

        // the percentage
        const percent = `${Math.round(this.#load * 100)} %`;
        drawRight(display, percent, FONT_TEXT, box.x + box.width - LOAD_TEXT_RIGHT, cy, color);
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: LOAD_HEIGHT };
    }
}

// ### The call to the nurse ##################################################

class CallBox extends Component {
    /**
     * Its background and border (its style), a ringing phone, "Calling
     * nurse...", the room and how to cancel.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cy = box.y + (box.height >> 1);

        // the icon, then the two lines of text
        drawIcon(display, ICON.calling, box.x + CALL_ICON_X, cy, CALLING);
        drawLeft(display, "Calling nurse...", FONT_BOLD, box.x + CALL_TEXT_X, cy - CALL_LINE_GAP, TEXT);
        drawLeft(display, `${ROOM} - tap to cancel`, FONT_TEXT, box.x + CALL_TEXT_X, cy + CALL_LINE_GAP, MUTED);
    }
}

// the box, hidden until a call; a tap on it ends the call
const callBox = new CallBox({
    hidden: true,
    onClick: endCall,
    style: {
        position: "absolute",
        top: CALL_BOX_TOP,
        right: CALL_BOX_RIGHT,
        width: CALL_BOX_WIDTH,
        height: CALL_BOX_HEIGHT,
        backgroundColor: CALL_BOX_BACKGROUND,
        borderColor: CALLING,
        borderWidth: CALL_BOX_BORDER,
        borderRadius: CALL_BOX_RADIUS,
    },
});

/**
 * Calls the nurse: the button turns red and the box shows, for CALL_MS (a
 * tap on the button during a call starts it again).
 */
function startCall() {
    // the end of a call going on put off
    if (state.callTimer !== null) {
        clearTimeout(state.callTimer);
    }

    // calling: the button and the box
    state.calling = true;
    callBox.hidden = false;
    header.refresh();

    // it ends by itself
    state.callTimer = setTimeout(endCall, CALL_MS);
}

/**
 * Ends the call (its time is over, or a tap on the box): the button green
 * again, the box hidden.
 */
function endCall() {
    // its end no longer planned
    if (state.callTimer !== null) {
        clearTimeout(state.callTimer);
        state.callTimer = null;
    }

    // the button and the box
    state.calling = false;
    callBox.hidden = true;
    header.refresh();
}

// ### The screen ##############################################################

/**
 * A tap on a wave: both waves change how they move.
 */
function changeMode() {
    state.sweeping = !state.sweeping;

    // their titles (the mode) and the waves drawn again
    for (const parts of [pulse, ecg]) {
        parts.title.invalidate();
        parts.view.invalidate();
    }
}

// the blocks on the left
const pressurePanel = new PressurePanel("Blood Pressure Meter", { style: { height: PRESSURE_HEIGHT } });

const insulinPanel = new FieldsPanel("Insulin Pump", [
    {
        label: "Basal Rate", unit: "U/h", color: INSULIN,
        value() {
            return patient.basalRate.toFixed(3);
        },
    },
    {
        label: "Fast Bolus", unit: "U", color: INSULIN,
        value() {
            return String(patient.fastBolus);
        },
    },
    {
        label: "Slow Bolus", unit: "U/h", color: INSULIN,
        value() {
            return patient.slowBolus.toFixed(3);
        },
    },
    {
        label: "Glucose", unit: "mg/dl", color: GLUCOSE,
        value() {
            return String(patient.glucose);
        },
    },
], { style: { height: INSULIN_HEIGHT } });

const spirometryPanel = new FieldsPanel("Spirometry", [
    {
        label: "FVC", unit: "L", color: SPIROMETRY,
        value() {
            return patient.fvc.toFixed(2);
        },
    },
    {
        label: "FEV1", unit: "L", color: SPIROMETRY,
        value() {
            return patient.fev1.toFixed(2);
        },
    },
    {
        label: "PEFR", unit: "L/sec", color: SPIROMETRY,
        value() {
            return patient.pefr.toFixed(1);
        },
    },
], { style: { flex: 1 } });

// the waves on the right
const pulse = makeWaveBlock("Pulse Oximeter", {
    wave: pulseWave,
    color: PULSE_WAVE,
    boxColor: PULSE_BOX,
    unit: "%SpO2",
    value() {
        return String(patient.spo2);
    },
});

const ecg = makeWaveBlock("ECG", {
    wave: ecgWave,
    color: ECG_WAVE,
    boxColor: ECG_BOX,
    unit: "bpm",
    value() {
        return String(patient.heartRate);
    },
});

// the header
const header = new Header();

// the load bar
const loadBar = new LoadBar();

// the whole screen: the header, the two columns, the load bar
const screen = new VBox({
    style: { backgroundColor: BACKGROUND },
    children: [
        header,
        new HBox({
            style: { flex: 1, padding: BODY_PADDING, gap: COLUMN_GAP },
            children: [
                new VBox({
                    style: { width: LEFT_WIDTH, gap: PANEL_GAP },
                    children: [pressurePanel, insulinPanel, spirometryPanel],
                }),
                new VBox({
                    style: { flex: 1, gap: PANEL_GAP },
                    children: [pulse.block, ecg.block],
                }),
            ],
        }),
        loadBar,
        callBox,
    ],
});

// shown
ui.show(screen);

// ### The monitor at work: an image every 40 ms ###############################

// what shows the readings: drawn again when their text changed
const readers = [header, pressurePanel, insulinPanel, spirometryPanel, pulse.reading, ecg.reading];

/**
 * The samples due since the last image: the patient moves on by one sample
 * each, the waves get them. Then the waves are drawn again, and what shows
 * a reading whose text changed.
 */
function nextImage() {
    // the samples due since the start, at most MOST_SAMPLES at once
    const due = Math.floor((Date.now() - startedAt) * SAMPLES_PER_SECOND / 1000);
    const count = Math.min(due - samplesMade, MOST_SAMPLES);
    samplesMade = due;

    // each sample: the patient moves on, the waves get it
    for (let i = 0; i < count; i++) {
        patient.step(1 / SAMPLES_PER_SECOND);
        pulseWave.add(patient.pulse);
        ecgWave.add(patient.ecg);
    }

    // the waves drawn again
    pulse.view.invalidate();
    ecg.view.invalidate();

    // the readings whose text changed
    for (const reader of readers) {
        reader.refresh();
    }
}

setInterval(nextImage, FRAME_MS);

// the load, every second
setInterval(() => {
    loadBar.refresh();
}, LOAD_PERIOD);
