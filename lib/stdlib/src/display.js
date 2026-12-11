/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/display" of the standard library (lib/stdlib): color
// displays driven over SPI (a controller with a data / command pin), on top
// of the native modules device/spi, device/gpio (reset), device/pwm
// (backlight) and sys/draw (the rendering).
//
//   import { Display } from "stdlib/display";
//   const lcd = new Display({
//       type: "st7796", port: 2,
//       sclk: 14, mosi: 13, cs: 15, dc: 21, reset: 22, backlight: 23,
//       rotation: 90,
//   });
//   lcd.fillRect(10, 10, 100, 40, 0xff0000);   // colors: 0xRRGGBB
//   lcd.line(0, 0, lcd.width - 1, lcd.height - 1, 0xffffff);
//   lcd.arc(240, 200, 80, -135, 135, 12, 0x30c060);   // degrees, 0 at the top, clockwise
//   lcd.fillRoundRect(20, 20, 200, 60, 12, 0x203050);    // corners of radius 12
//   lcd.roundRect(20, 20, 200, 60, 12, 2, 0xffffff);     // its outline, 2 pixels
//   import inter16 from "./fonts/inter16.bin" with { type: "bytes" };
//   const body = lcd.font(inter16);            // its file stays in flash
//   lcd.text(10, 60, "Température", body, 0xffffff);
//   const value = lcd.font(inter16, { tabularDigits: true });
//   lcd.text(10, 90, "21.5 °C", value, 0xffff00);
//   import logoFile from "./logo.png" with { type: "image" };
//   const logo = lcd.image(logoFile);          // converted by qjsx build, stays in flash
//   lcd.drawImage(400, 10, logo);              // its transparent pixels show what is under
//   await lcd.show();                          // the image goes to the screen
//   lcd.backlight(0.5);
//   lcd.close();
//
// The drawing calls draw nothing: each one adds a command to a list (a few
// bytes; no pixels are kept, there is no copy of the screen). show() hands
// the list to the task of the SPI bus, which renders the image a few rows
// at a time while it sends them: the program goes on meanwhile, and starts
// the next image at once in the list, empty again.
//
// What follows from it:
//   - an image is made of everything drawn since the last show(): the
//     display does not remember the image before. What no command covers in
//     the area shown takes the 'background' color;
//   - show(x, y, width, height) sends an area only: the commands are drawn
//     again there, the rest of the screen stays;
//   - a show() called while an image is still going out is ignored (its
//     promise resolves with false) and the list is kept;
//   - a command added to a full list is dropped, counted in 'dropped';
//   - setOrigin(x, y) moves what is drawn after it (the program draws in
//     coordinates of its own: a content that scrolls); setClip(x, y, w, h)
//     cuts what is drawn after it to a rectangle of the screen (a command of
//     the list, applied by the renderer). Both last until changed or until
//     the image is shown or cleared;
//   - fonts are files in LVGL's binary format, made without compression by
//     lv_font_conv (tools/fonts/), imported as bytes: read in place, in
//     flash on a device. A text is one line; a character its font lacks is
//     skipped;
//   - images are PNG files imported with { type: "image" }: 'qjsx build'
//     converts them into the format of the renderer (16-bit pixels,
//     dithered; transparency kept), read in place too.
//
// The idea of a display list rendered a few rows at a time comes from Poco,
// the renderer of the Moddable SDK (https://github.com/Moddable-OpenSource/moddable).
// No code of it is used: this is our own implementation.
//
// A new controller is one more entry in TYPES: its size, its commands.
import { Gpio } from "device/gpio";
import { Pwm } from "device/pwm";
import { Spi } from "device/spi";
import { fontMetrics, imageSize, Screen, screenSize, show, textWidth } from "sys/draw";

// ### Constants ###############################################################

// The commands every such controller has (MIPI DCS); the area of each image
// (0x2A, 0x2B, 0x2C) is sent by sys/draw, with its pixels.
const SLEEP_OUT = 0x11;
const DISPLAY_ON = 0x29;
const MEMORY_ACCESS = 0x36;
const PIXEL_FORMAT = 0x3a;

// 16 bits per pixel (5 red, 6 green, 5 blue), the format of the pixels sent.
const PIXEL_FORMAT_16_BITS = 0x55;

// How long the controller needs after its reset pin and after SLEEP_OUT, ms.
const RESET_PULSE_MS = 10;
const AFTER_RESET_MS = 120;
const AFTER_SLEEP_OUT_MS = 120;

// The PWM of the backlight, Hz.
const BACKLIGHT_HZ = 5000;

// A command of the list, as sys/draw reads it: 6 items of an Int16Array,
// [kind, pixel, x0, y0, x1, y1]; a text is followed by its characters.
const COMMAND_ITEMS = 6;
const FILL_RECT = 0;                // x0, y0: first pixel; x1, y1: width and height
const LINE = 1;                     // from (x0, y0) to (x1, y1), both included
const TEXT = 2;                     // top left (x0, y0); x1: font index | flags << 4; y1: length
const ARC = 3;                      // center (x0, y0); x1: outer radius; y1: thickness; then start, end
const ROUND_RECT = 4;               // first pixel (x0, y0); x1, y1: width, height; then radius, thickness
const IMAGE = 5;                    // top left (x0, y0); x1: image index
const CLIP = 6;                     // first pixel (x0, y0); x1, y1: width, height (width below 0: no clip)
const POLYLINE = 7;                 // x0, y0: added to each point; x1: number of points; then x, y of each
const STROKE = 8;                   // as POLYLINE; y1: width in 1/16 pixel; then the bits of fraction of the points
const ARC_EXTRA_ITEMS = 2;          // the angles of an arc, in tenths of a degree
const ROUND_RECT_EXTRA_ITEMS = 2;   // the radius and thickness of a rounded rectangle (0: filled)
const STROKE_EXTRA_ITEMS = 1;       // the bits of fraction of the points of a stroke

// Flags of a text (bits 4 and above of its x1), and the most fonts of a
// display (its font index is 4 bits).
const TABULAR_DIGITS = 1;           // every digit as wide as the widest one
const MAX_FONTS = 16;

// The most images of a display.
const MAX_IMAGES = 16;

// The largest transfer of an SPI bus, bytes (device/spi): a band of rows
// rendered and sent at once must fit in it.
const MAX_TRANSFER = 32768;

// The controllers.
//   width, height   pixels at rotation 0
//   frequency       SPI clock, Hz
//   rotations       value of MEMORY_ACCESS for the image turned clockwise by
//                   0, 90, 180 and 270 degrees
//   ppi             pixels per inch of the glass it usually drives (option
//                   'ppi' otherwise)
const TYPES = {
    st7796: {
        width: 320,
        height: 480,
        frequency: 40_000_000,
        rotations: [0x48, 0x28, 0x88, 0xe8],
        ppi: 165,                   // 3.5", 320 x 480 (577 pixels of diagonal)
    },
};

// The density when nothing tells it: what stdlib/ui sizes are written for
// (a point of 1/160 inch, as Android's dp).
const DEFAULT_PPI = 160;

// The most areas of one show() (sys/draw: MOST_SCREEN_AREAS).
const MOST_AREAS = 8;

// The rotations a display takes, degrees clockwise; the index of one picks
// its value in the 'rotations' of a controller.
const ROTATIONS = [0, 90, 180, 270];

// The type of the display built into the board (M5Stack Tab5: MIPI-DSI): no
// bus to open, sys/draw draws into the image the panel shows.
const BUILTIN = "builtin";

// #############################################################################

/**
 * The size of the display built into the board, as its panel scans it
 * ({ width, height }: rotation 0). A RangeError when the board has none.
 */
function builtinModel() {
    // the panel of the board; none: a RangeError
    const size = screenSize();
    if (size === null) {
        throw new RangeError("display: this board has no built-in display (type 'builtin')");
    }

    return size;
}

/**
 * Blocks the program for 'ms' milliseconds: the controller's set-up needs
 * waits, and the constructor cannot await.
 */
function waitMs(ms) {
    // the time to wait for
    const end = Date.now() + ms;

    // busy until then
    while (Date.now() < end) {
        // nothing: only the time passes
    }
}

/**
 * Opens the PWM of the backlight on 'pin', fully on.
 */
function openBacklight(pin) {
    return new Pwm(pin, { frequency: BACKLIGHT_HZ, duty: 1 });
}

/**
 * The index of the file 'bytes' in 'files' (the fonts or the images of a
 * display), added at the end when it is not there yet: the same file is
 * given once to the renderer. A RangeError when 'files' already holds
 * 'most' files ('what' names them in the message).
 */
function fileIndex(files, bytes, most, what) {
    // given before: its index
    const known = files.indexOf(bytes);
    if (known >= 0) {
        return known;
    }

    // a new one, when there is room
    if (files.length >= most) {
        throw new RangeError(`display: at most ${most} ${what}`);
    }

    // added last: its index is the last one
    files.push(bytes);
    return files.length - 1;
}

/**
 * The 16 bits of a pixel (5 of red, 6 of green, 5 of blue) of a color
 * 0xRRGGBB.
 */
function pixelOf(color) {
    return ((color >> 8) & 0xf800) | ((color >> 5) & 0x07e0) | ((color >> 3) & 0x001f);
}

/**
 * A color display, on an SPI bus or built into the board. The drawing
 * methods add commands to a list; show() renders the list a few rows at a
 * time and sends it to the screen.
 */
export class Display {
    #bus = null;                    // the SPI bus, owned by the display; null: the display built into the board
    #device = null;                 // the controller on it
    #screen = null;                 // the display built into the board (sys/draw Screen); null: on SPI
    #reset = null;                  // Gpio of the reset pin; null: none
    #backlight = null;              // Pwm of the backlight pin; null: none
    #command = new Uint8Array(1);   // the command sent, written in place
    #items;                         // the list: COMMAND_ITEMS items per command, a text followed by its characters
    #used = 0;                      // items in the list
    #fonts = [];                    // the font files the texts use, by index (kept while the display lives)
    #images = [];                   // the image files drawImage() draws, by index (kept the same way)
    #bandRows;                      // rows rendered and sent at a time
    #isShowing = false;             // an image is going out
    #originX = 0;                   // added to the x of what is drawn (setOrigin)
    #originY = 0;                   // added to the y of what is drawn (setOrigin)

    /**
     * Opens the display: resets the controller, sets it up, turns the
     * screen and the backlight on. Takes about a quarter of a second.
     * 'commands': room of the list, in commands of 6 items (a text takes
     * one more item per character); 'bandRows': rows rendered and
     * sent at a time (two buffers of that many rows are kept while showing:
     * one is made while the other goes out). 'ppi': pixels per inch of the
     * glass (default: the board's or the controller's usual one). 'buffers'
     * (display built into the board): 2 keeps a second image of the screen,
     * so that the panel never shows an image being drawn (no tearing).
     */
    constructor({
        type = "st7796", port, sclk, mosi, cs, dc, reset, backlight, frequency, rotation = 0,
        commands = 256, bandRows = 16, ppi, buffers = 1,
    } = {}) {
        // the controller, or the display of the board
        const isBuiltin = type === BUILTIN;
        let model;
        if (isBuiltin) {
            model = builtinModel();
        } else {
            model = TYPES[type];
        }

        if (model === undefined) {
            const known = [...Object.keys(TYPES), BUILTIN].join(", ");
            throw new RangeError(`display: unknown type '${type}' (known: ${known})`);
        }

        // which way the image is turned
        const turn = ROTATIONS.indexOf(rotation);
        if (turn < 0) {
            throw new RangeError("display: rotation must be 0, 90, 180 or 270");
        }

        // the pin that tells commands from pixels: no display on SPI without it
        const isDcMissing = !isBuiltin && dc === undefined;
        if (isDcMissing) {
            throw new TypeError("display: the dc pin is required");
        }

        // its size as the program sees it: exchanged when on its side; its
        // density when the option does not tell it
        const isOnItsSide = turn % 2 === 1;
        const width = isOnItsSide ? model.height : model.width;
        const height = isOnItsSide ? model.width : model.height;
        const usualPpi = model.ppi > 0 ? model.ppi : DEFAULT_PPI;

        // what the program reads (and may set: background)
        this.type = type;                   // the controller's name, or "builtin"
        this.rotation = rotation;           // degrees, clockwise
        this.width = width;                 // pixels, the image turned
        this.height = height;               // pixels, the image turned
        this.background = 0x000000;         // color of what no command covers
        this.dropped = 0;                   // commands refused since the last show(): the list was full
        this.ppi = ppi ?? usualPpi;         // pixels per inch of the glass

        // the list, and bands that fit in one transfer of the bus (2 bytes
        // a pixel)
        const rowBytes = this.width * 2;
        const mostRows = Math.floor(MAX_TRANSFER / rowBytes);
        this.#items = new Int16Array(commands * COMMAND_ITEMS);
        this.#bandRows = Math.max(1, Math.min(bandRows, mostRows));

        // the display of the board: nothing to open but its backlight
        if (isBuiltin) {
            this.#screen = new Screen(buffers);
            if (backlight !== undefined) {
                this.#backlight = openBacklight(backlight);
            }

            // built into the board: no bus, no controller to set up
            return;
        }

        // the bus, for transfers of one band (device/spi checks the pins)
        this.#bus = new Spi(port, { sclk, mosi, maxTransfer: this.#bandRows * rowBytes });

        // the controller set up; a step that fails gives back what was
        // opened (the bus, the pins), so that the program may try again
        try {
            this.#start(model, turn, { cs, dc, frequency, reset, backlight });
        } catch (error) {
            this.close();
            throw error;
        }
    }

    /**
     * Opens the controller on the bus, resets it, sets it up, turns the
     * screen and the backlight on.
     */
    #start(model, turn, { cs, dc, frequency, reset, backlight }) {
        // the controller on the bus
        this.#device = this.#bus.device({ cs, dc, frequency: frequency ?? model.frequency });

        // a pulse on the reset pin, when there is one
        if (reset !== undefined) {
            this.#reset = new Gpio(reset, { mode: "output" });
            this.#reset.write(0);
            waitMs(RESET_PULSE_MS);
            this.#reset.write(1);
            waitMs(AFTER_RESET_MS);
        }

        // out of sleep, 16 bits per pixel, the image turned, the screen on
        this.#send(SLEEP_OUT);
        waitMs(AFTER_SLEEP_OUT_MS);
        this.#send(PIXEL_FORMAT);
        this.#device.writeSync([PIXEL_FORMAT_16_BITS]);
        this.#send(MEMORY_ACCESS);
        this.#device.writeSync([model.rotations[turn]]);
        this.#send(DISPLAY_ON);

        // the backlight fully on, when there is one
        if (backlight !== undefined) {
            this.#backlight = openBacklight(backlight);
        }
    }

    /**
     * Adds a filled rectangle to the image.
     */
    fillRect(x, y, width, height, color) {
        this.#add(FILL_RECT, x + this.#originX, y + this.#originY, width, height, color);
    }

    /**
     * Adds a line from (x0, y0) to (x1, y1), both included, one pixel
     * thick.
     */
    line(x0, y0, x1, y1, color) {
        const ox = this.#originX;
        const oy = this.#originY;
        this.#add(LINE, x0 + ox, y0 + oy, x1 + ox, y1 + oy, color);
    }

    /**
     * Adds lines from each point to the next, one pixel thick: 'points'
     * holds x, y of each point (an Int16Array is copied in one go; an
     * array of numbers works too), 'count' points (default: all). One
     * command for the whole line, a curve of a chart or an oscilloscope
     * trace: far less room in the list than one line() per segment.
     */
    polyline(points, color, count = points.length >> 1) {
        // y1 is not used by a polyline: 0; no item before its points
        this.#addPoints(POLYLINE, color, points, count, 0, 0, 0);
    }

    /**
     * Adds a smoothed line 'width' pixels wide (fractions allowed, 256 at
     * most) through the points, with round ends and joints, blended over
     * what is under it: 'points' holds x, y of each point in 1 / 2^'subpixel'
     * pixel (0 to 8; 4: sixteenths of a pixel, the points of a curve between
     * the pixels), 'count' points (default: all); one point: a disc. One
     * command for the whole line, as polyline().
     */
    stroke(points, color, { width = 1, count = points.length >> 1, subpixel = 0 } = {}) {
        // its width in 1/16 pixel (1 at least); the bits of fraction, the
        // one item before its points
        const sixteenths = Math.max(1, Math.round(width * 16));
        this.#addPoints(STROKE, color, points, count, sixteenths, STROKE_EXTRA_ITEMS, subpixel | 0);
    }

    /**
     * Adds a command of points (a polyline, a stroke): its y1, then 'extraItems'
     * items (0 or 1: 'extra'), then x, y of 'count' points of 'points' (an
     * Int16Array is copied in one go; an array of numbers works too).
     */
    #addPoints(kind, color, points, count, y1, extraItems, extra) {
        // the points drawn: 'count', at most those 'points' holds (>> 1:
        // half the length, a missing length gives 0)
        const pointCount = Math.min(count, points.length >> 1);
        if (pointCount <= 0) {
            // no point: nothing added
            return;
        }

        // room for the command, its extra item and its points (x, y of each)
        const values = pointCount * 2;
        const at = this.#room(extraItems + values);
        if (at < 0) {
            // list full: the command dropped
            return;
        }

        // the command: the origin is added to each point by the renderer
        const items = this.#items;
        items[at] = kind;
        items[at + 1] = pixelOf(color);
        items[at + 2] = this.#originX;
        items[at + 3] = this.#originY;
        items[at + 4] = pointCount;
        items[at + 5] = y1;

        // its extra item
        const first = at + COMMAND_ITEMS + extraItems;
        if (extraItems > 0) {
            items[at + COMMAND_ITEMS] = extra;
        }

        // the points, after it
        if (points instanceof Int16Array) {
            items.set(points.subarray(0, values), first);
        } else {
            for (let index = 0; index < values; index++) {
                items[first + index] = points[index];
            }
        }

        this.#used = first + values;
    }

    /**
     * Adds one pixel.
     */
    pixel(x, y, color) {
        this.#add(FILL_RECT, x + this.#originX, y + this.#originY, 1, 1, color);
    }

    /**
     * Moves what is drawn after it by (x, y): a program draws a content in
     * coordinates of its own, the origin puts them on the screen (0, 0: as
     * they are). Lasts until changed, or until show() or clear().
     */
    setOrigin(x, y) {
        // whole pixels (| 0 cuts the fraction; a missing value gives 0)
        this.#originX = x | 0;
        this.#originY = y | 0;
    }

    /**
     * Cuts what is drawn after it to the rectangle (x, y, width, height) of
     * the screen (not moved by the origin); null: no cut. Lasts until
     * changed, or until show() or clear(). One command of the list.
     */
    setClip(x, y, width, height) {
        // null: a clip of width and height -1 (below 0: no clip); a clip has
        // no color (0)
        const wantsNoClip = x === null;
        if (wantsNoClip) {
            this.#add(CLIP, 0, 0, -1, -1, 0);
            // no cut: nothing else to add
            return;
        }

        // the rectangle, its sizes never below 0 (that would mean no clip;
        // plain comparisons: no native call, each clip)
        const clipWidth = width > 0 ? width : 0;
        const clipHeight = height > 0 ? height : 0;
        this.#add(CLIP, x, y, clipWidth, clipHeight, 0);
    }

    /**
     * Adds an arc of a ring centered on (cx, cy): from 'radius' (its outer
     * edge) inward over 'thickness' pixels, from angle 'start' to 'end' in
     * degrees, 0 at the top, clockwise (an end at or before the start:
     * nothing; a whole turn or more: the whole ring). Its edges are
     * smoothed; its ends are cut along the radius.
     */
    arc(cx, cy, radius, start, end, thickness, color) {
        // room for the command and its two angles
        const at = this.#room(ARC_EXTRA_ITEMS);
        if (at < 0) {
            // list full: the arc dropped
            return;
        }

        // the command, then the angles in tenths of a degree
        const items = this.#items;
        items[at] = ARC;
        items[at + 1] = pixelOf(color);
        items[at + 2] = cx + this.#originX;
        items[at + 3] = cy + this.#originY;
        items[at + 4] = radius;
        items[at + 5] = thickness;
        items[at + 6] = Math.round(start * 10);
        items[at + 7] = Math.round(end * 10);
        this.#used = at + COMMAND_ITEMS + ARC_EXTRA_ITEMS;
    }

    /**
     * Adds a filled rectangle with rounded corners: the same 'radius' at
     * the four corners (at most half the smaller side). The corners are
     * smoothed.
     */
    fillRoundRect(x, y, width, height, radius, color) {
        // a thickness of 0: filled
        this.#addRoundRect(x, y, width, height, radius, 0, color);
    }

    /**
     * Adds the outline of a rectangle with rounded corners, 'thickness'
     * pixels wide inside its box.
     */
    roundRect(x, y, width, height, radius, thickness, color) {
        this.#addRoundRect(x, y, width, height, radius, thickness, color);
    }

    /**
     * Adds a circle: a whole ring of 'thickness' pixels inside 'radius'.
     */
    circle(cx, cy, radius, thickness, color) {
        this.arc(cx, cy, radius, 0, 360, thickness, color);
    }

    /**
     * Adds a filled disc of 'radius'.
     */
    disc(cx, cy, radius, color) {
        // a ring thicker than its radius: filled to the center
        this.arc(cx, cy, radius, 0, 360, radius + 1, color);
    }

    /**
     * Adds the outline of a rectangle, one pixel thick.
     */
    rect(x, y, width, height, color) {
        // moved by the origin
        const left = x + this.#originX;
        const top = y + this.#originY;

        // top and bottom, then left and right between them
        this.#add(FILL_RECT, left, top, width, 1, color);
        this.#add(FILL_RECT, left, top + height - 1, width, 1, color);
        this.#add(FILL_RECT, left, top + 1, 1, height - 2, color);
        this.#add(FILL_RECT, left + width - 1, top + 1, 1, height - 2, color);
    }

    /**
     * A font for text(): 'bytes' is a font file (LVGL's binary format,
     * uncompressed), imported with { type: "bytes" }. With 'tabularDigits'
     * the digits all take the width of the widest one: a value that changes
     * does not move what follows it. Returns what text() takes, with the
     * font's size, ascent, descent, lineHeight and capHeight (the capitals
     * above the baseline: what a text is centered on) in pixels. Throws a
     * TypeError when the file is not such a font.
     */
    font(bytes, { tabularDigits = false } = {}) {
        // read once (TypeError when not a font)
        const metrics = fontMetrics(bytes);

        // its index among the fonts of the display
        const index = fileIndex(this.#fonts, bytes, MAX_FONTS, "fonts");

        // its flags, and what text() takes
        const flags = tabularDigits ? TABULAR_DIGITS : 0;
        return { index, flags, bytes, ...metrics };
    }

    /**
     * Adds a line of text, the top left of its line at (x, y), in a font
     * made by font(). Its baseline is font.ascent below y.
     */
    text(x, y, string, font, color) {
        // as a string (a number is written as it would print)
        const characters = String(string);
        const length = characters.length;

        // room for the command and its characters
        const at = this.#room(length);
        if (at < 0) {
            // list full: the text dropped
            return;
        }

        // the command; x1 holds the font index in its 4 low bits, the
        // flags above
        const items = this.#items;
        items[at] = TEXT;
        items[at + 1] = pixelOf(color);
        items[at + 2] = x + this.#originX;
        items[at + 3] = y + this.#originY;
        items[at + 4] = font.index | (font.flags << 4);
        items[at + 5] = length;

        // then each UTF-16 unit
        const first = at + COMMAND_ITEMS;

        for (let index = 0; index < length; index++) {
            items[first + index] = characters.charCodeAt(index);
        }

        this.#used = first + length;
    }

    /**
     * The width in pixels of 'string' drawn by text() in 'font'.
     */
    textWidth(string, font) {
        return textWidth(font.bytes, string, font.flags);
    }

    /**
     * An image for drawImage(): 'bytes' is a PNG file imported with { type:
     * "image" } (converted by qjsx build). Returns what drawImage() takes,
     * with its width and height in pixels. Throws a TypeError when the bytes
     * are not such an image.
     */
    image(bytes) {
        // read once (TypeError when not an image)
        const { width, height } = imageSize(bytes);

        // its index among the images of the display
        const index = fileIndex(this.#images, bytes, MAX_IMAGES, "images");

        // what drawImage() takes
        return { index, width, height, bytes };
    }

    /**
     * Adds an image made by image(), its top left pixel at (x, y). Its
     * transparent pixels leave what is under them; its smoothed edges are
     * blended over it.
     */
    drawImage(x, y, image) {
        // an image has no y1 and no color: 0
        this.#add(IMAGE, x + this.#originX, y + this.#originY, image.index, 0, 0);
    }

    /**
     * Empties the image being made, without showing it; no origin, no clip.
     */
    clear() {
        // no command (a clip goes with them), none dropped, no origin
        this.#used = 0;
        this.dropped = 0;
        this.#originX = 0;
        this.#originY = 0;
    }

    /**
     * Shows the image on the screen, or on one area of it (cut to the
     * screen), or on several areas at once (an array of { x, y, width,
     * height }, at most 8: with two images, one switch for all of them), and
     * starts the next one, empty. A promise resolved with true once the image
     * is on the screen; with false at once, the image kept, when another one
     * is still going out.
     */
    show(x = 0, y = 0, width = this.width, height = this.height) {
        // one image at a time: another one still going out gives false at
        // once, the list kept
        if (this.#isShowing) {
            return Promise.resolve(false);
        }

        // never throws: a failure (closed, a bad list) rejects, and the
        // display is free for the next image
        try {
            const areas = Array.isArray(x) ? x : [{ x, y, width, height }];
            return this.#startShow(areas);
        } catch (error) {
            this.#isShowing = false;
            return Promise.reject(error);
        }
    }

    /**
     * The areas cut to the screen (whole pixels), the empty ones left out.
     */
    #onScreen(areas) {
        const kept = [];

        // an index loop: no iterator made (each image)
        for (let i = 0; i < areas.length; i++) {
            const area = areas[i];

            // its edges in whole pixels (| 0 cuts the fraction; a missing
            // value gives 0)
            const areaLeft = area.x | 0;
            const areaTop = area.y | 0;
            const areaRight = (area.x + area.width) | 0;
            const areaBottom = (area.y + area.height) | 0;

            // on the screen (plain comparisons: no native call)
            const left = areaLeft > 0 ? areaLeft : 0;
            const top = areaTop > 0 ? areaTop : 0;
            const right = areaRight < this.width ? areaRight : this.width;
            const bottom = areaBottom < this.height ? areaBottom : this.height;

            // kept unless nothing of it is on the screen
            const hasPixels = right > left && bottom > top;
            if (hasPixels) {
                kept.push({ x: left, y: top, width: right - left, height: bottom - top });
            }
        }

        return kept;
    }

    /**
     * Hands the list to sys/draw for the areas and starts the next image,
     * empty. Throws on more than MOST_AREAS areas, or when sys/draw
     * refuses the list.
     */
    #startShow(areas) {
        // the areas, on the screen
        const shown = this.#onScreen(areas);
        if (shown.length > MOST_AREAS) {
            throw new RangeError(`display: at most ${MOST_AREAS} areas in one show()`);
        }

        // the list taken, the display empty for the next image
        const count = this.#used;
        this.clear();

        // no area on the screen: the image is dropped, shown at once (true)
        if (shown.length === 0) {
            return Promise.resolve(true);
        }

        // the pixels: rendered from a copy of the list (each call copies it
        // now: the program writes the next image at once), drawn into the
        // image of the display of the board by other tasks, or sent over SPI
        // area after area (sys/draw tells the controller each area in the
        // same transaction; the bus keeps the order)
        this.#isShowing = true;
        const background = pixelOf(this.background);
        let sent;
        if (this.#screen !== null) {
            // the areas as x, y, width, height of each
            const values = new Int32Array(4 * shown.length);

            for (let index = 0; index < shown.length; index++) {
                const area = shown[index];
                const at = 4 * index;
                values[at] = area.x;
                values[at + 1] = area.y;
                values[at + 2] = area.width;
                values[at + 3] = area.height;
            }

            // drawn into the image of the panel
            sent = this.#screen.show(this.#items, count, values, background, this.#bandRows, this.#fonts,
                this.#images, this.rotation);
        } else {
            // one transfer per area, in the order of the bus
            const pending = [];

            for (let index = 0; index < shown.length; index++) {
                const area = shown[index];

                // the area rendered and sent
                const promise = show(this.#device, this.#items, count, area.x, area.y, area.width,
                    area.height, background, this.#bandRows, this.#fonts, this.#images);

                pending.push(promise);
            }

            // done once every area is out
            sent = Promise.all(pending);
        }

        // free again once out: true, or the failure passed on
        return sent.then(
            () => {
                this.#isShowing = false;
                return true;
            },
            error => {
                this.#isShowing = false;
                throw error;
            },
        );
    }

    /**
     * Sets the brightness of the backlight: 0 (off) to 1 (full).
     */
    backlight(level) {
        // no pin given: an error
        if (this.#backlight === null) {
            throw new Error("display: no backlight pin was given");
        }

        // the duty of its PWM
        this.#backlight.setDuty(level);
    }

    /**
     * Frees the pins: the bus, the reset pin, the backlight (which goes
     * off). The screen keeps its image.
     */
    close() {
        // each part that was opened
        this.#backlight?.close();
        this.#reset?.close();
        this.#bus?.close();
        this.#screen?.close();
    }

    /**
     * Where a command goes in the list, its 6 items followed by 'extra'
     * more: the index of its first item, or -1 when the list has no room
     * for it (the command is then counted in 'dropped'). #used is left as
     * it is.
     */
    #room(extra) {
        // the command would end past the list: refused and counted
        const at = this.#used;
        const isFull = at + COMMAND_ITEMS + extra > this.#items.length;
        if (isFull) {
            this.dropped++;
            // -1: no room, nothing to write
            return -1;
        }

        // room: at the end of the list
        return at;
    }

    /**
     * Adds a command to the list, its coordinates already moved by the
     * origin: written in place, no pixel drawn. A full list drops it.
     */
    #add(kind, x0, y0, x1, y1, color) {
        // room for the command alone (no item after its six)
        const at = this.#room(0);
        if (at < 0) {
            // list full: the command dropped
            return;
        }

        // its items
        const items = this.#items;
        items[at] = kind;
        items[at + 1] = pixelOf(color);
        items[at + 2] = x0;
        items[at + 3] = y0;
        items[at + 4] = x1;
        items[at + 5] = y1;
        this.#used = at + COMMAND_ITEMS;
    }

    /**
     * Adds a rounded rectangle to the list ('thickness' 0: filled).
     */
    #addRoundRect(x, y, width, height, radius, thickness, color) {
        // room for the command, its radius and thickness
        const at = this.#room(ROUND_RECT_EXTRA_ITEMS);
        if (at < 0) {
            // list full: the rectangle dropped
            return;
        }

        // the command, then its radius and thickness
        const items = this.#items;
        items[at] = ROUND_RECT;
        items[at + 1] = pixelOf(color);
        items[at + 2] = x + this.#originX;
        items[at + 3] = y + this.#originY;
        items[at + 4] = width;
        items[at + 5] = height;
        items[at + 6] = radius;
        items[at + 7] = thickness;
        this.#used = at + COMMAND_ITEMS + ROUND_RECT_EXTRA_ITEMS;
    }

    /**
     * Sends one command (no parameter).
     */
    #send(command) {
        this.#command[0] = command;
        this.#device.commandSync(this.#command);
    }
}
