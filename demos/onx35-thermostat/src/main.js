/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A thermostat on the ITEAD Open Nextion 3.5" (320 x 480, portrait), in a
// light style. Pages chosen by a tab bar:
//   - Temp.: a knob turned by the finger in a ring colored from blue to red,
//     the setpoint in large digits, the reading under them, two buttons:
//     the mode (each tap: heat, fresh, off) and eco;
//   - Schedule: four periods a day per room (their start, their
//     temperature set by - and +, for one day or for all at once), a bar
//     of the day colored by them;
//   - History: the last 24 hours as a curve (made up at the start: a night
//     setback, then the live readings, one point every 10 minutes);
//   - Info: the room, the unit (heating, cooling, idle), the firmware,
//     memory and load;
//   - Settings: the mode, eco and how much it moves the setpoint, units,
//     brightness,
//     and the calibration of the touch panel (four targets: applied for
//     the session and printed, to copy into the board's description,
//     boards/open-nextion-35.json, where stdlib/touch takes it).
// Rooms chosen by the arrows of the header, each with its setpoint; the
// temperatures are made up (they drift toward the setpoint while the unit
// heats or cools, otherwise toward the outside: 17 °C, 26 °C in fresh mode,
// a summer, so that cooling has something to do).
import { Display } from "stdlib/display";
import { Touch } from "stdlib/touch";
import { Ui, defaultTheme, Component, VBox, HBox, Label, Button, Switch, Slider } from "stdlib/ui";
import { memory, load } from "device/board";
import inter16 from "stdlib/fonts/inter16";
import inter24 from "stdlib/fonts/inter24";
import inter64 from "./inter64.bin" with { type: "bytes" };
import inter13 from "./inter13.bin" with { type: "bytes" };
import icons22 from "./icons22.bin" with { type: "bytes" };
import icons30 from "./icons30.bin" with { type: "bytes" };

const lcd = new Display({
    type: "st7796", port: 2, sclk: 5, mosi: 1, cs: 2, dc: 3, backlight: 6,
    rotation: 0, commands: 2048,
});
// its CST826 reports its points stretched and shifted: the correction
// comes from the board's description (boards/open-nextion-35.json)
const touch = new Touch({ type: "ft6336", address: 0x15, port: 0, sda: 8, scl: 7, display: lcd });
const theme = defaultTheme({ fonts: { normal: inter16, title: inter24 }, dark: false });
theme.addStyles({
    "Button.round": { width: 36, height: 36, borderRadius: 18, padding: 0 },
});
const ui = new Ui({ display: lcd, touch, theme });
const startedAt = Date.now();

// ### fonts, icons, colors ####################################################

const FONT_TITLE = lcd.font(inter24);
const FONT_SMALL = lcd.font(inter16);
const FONT_TINY = lcd.font(inter13);
const FONT_VALUE = lcd.font(inter64, { tabularDigits: true });
const ICONS_SMALL = lcd.font(icons22);
const ICONS_LARGE = lcd.font(icons30);

// Phosphor (bold) code points
const ICON = {
    thermometer: 0xE5C6,
    clock: 0xE19A,
    chart: 0xE154,
    info: 0xE2CE,
    gear: 0xE272,
    flame: 0xE624,
    snowflake: 0xE5AA,
    leaf: 0xE2DA,
    left: 0xE138,
    right: 0xE13A,
};

const BACKGROUND = 0xeceef1;
const BAR = 0xf6f7f9;
const LINE = 0xa7aeb8;
const GRID = 0xd3d7dd;              // the grid of the history
const TEXT = 0x252b33;
const MUTED = 0x535b66;
const ACCENT = 0x2f80ed;
const ACCENT_SOFT = 0xdde8f8;
const HEAT_ON = 0xf06a1d;           // the flame in heat mode: orange
const FRESH_ON = 0x1e9bd7;          // the snowflake in fresh mode: blue
const ECO_ON = 0x2e9d5b;            // the leaf while eco is on
const KNOB_LOW = 0xbcc2ca;          // the knob's face, lit from above: its lowest edge
const KNOB_HIGH = 0xfbfcfd;         // ... its top
const KNOB_STEPS = 12;              // discs from the one to the other
const VALUE = 0x434a55;             // the large digits
const KNOB_OUTLINE = 0x9aa2ad;      // the circle around the knob

/** A color between two, 0..1 of the way. */
function blend(a, b, amount) {
    let mixed = 0;
    for (const shift of [16, 8, 0]) {
        const from = (a >> shift) & 0xff;
        const to = (b >> shift) & 0xff;
        mixed |= Math.round(from + (to - from) * amount) << shift;
    }
    return mixed;
}

// the ring, cold to hot: [position 0..1, color]
const STOPS = [[0, 0x2f80ed], [0.5, 0x8e4fd0], [1, 0xe5393b]];

/** The color of the ring at 0..1. */
function ringColor(t) {
    for (let i = 1; i < STOPS.length; i++) {
        const [end, endColor] = STOPS[i];
        if (t <= end) {
            const [start, startColor] = STOPS[i - 1];
            return blend(startColor, endColor, (t - start) / (end - start));
        }
    }
    return STOPS[STOPS.length - 1][1];
}

/** Draws a code point of an icon font centered on (cx, cy). */
function drawIcon(display, code, font, cx, cy, color) {
    const text = String.fromCharCode(code);
    const width = display.textWidth(text, font);
    display.text(cx - (width >> 1), cy - (font.lineHeight >> 1), text, font, color);
}

/** Draws a text centered on (cx, cy): its capitals centered. */
function drawCentered(display, text, font, cx, cy, color) {
    const width = display.textWidth(text, font);
    display.text(cx - (width >> 1), cy - font.ascent + (font.capHeight >> 1), text, font, color);
}

/** Draws a text from x, its capitals centered on cy; 'right': x is its right end. */
function drawLine(display, text, font, x, cy, color, right = false) {
    const left = right ? x - display.textWidth(text, font) : x;
    display.text(left, cy - font.ascent + (font.capHeight >> 1), text, font, color);
}

// ### the rooms ###############################################################

const MIN = 10;                     // the ends of the dial, °C
const MAX = 30;
const LOWEST = 15;                  // the setpoints allowed
const HIGHEST = 28;
const HISTORY = 144;                // points kept per room: 24 hours
const HISTORY_STEP_MS = 10 * 60 * 1000;   // one point every 10 minutes
const HISTORY_LOW = 0;              // the scale of the history, °C
const HISTORY_HIGH = 50;
const HISTORY_GRID = 10;            // a line every that many degrees
const NIGHT_SETBACK = 3;            // the made-up past: 3 °C lower from 23:00 to 06:30

// heating / cooling: the unit of the room works at the moment
const rooms = [
    { name: "Livingroom", temperature: 19.4, setpoint: 21, heating: false, cooling: false, history: [] },
    { name: "Bedroom", temperature: 17.8, setpoint: 18, heating: false, cooling: false, history: [] },
    { name: "Kitchen", temperature: 20.1, setpoint: 20, heating: false, cooling: false, history: [] },
];

// the modes, in the order of the taps on their button, and their names
const MODES = ["heat", "fresh", "off"];
const MODE_NAMES = { heat: "Heat", fresh: "Fresh", off: "Off" };

const OUTSIDE = 17;                 // where a room drifts while its unit rests, °C
const OUTSIDE_SUMMER = 26;          // ... in fresh mode

const state = {
    room: 0,                        // index in rooms
    mode: "heat",                   // one of MODES
    eco: false,
    ecoOffset: 2,                   // eco: the unit aims that much lower (heat) or higher (fresh), °C
    fahrenheit: false,              // temperatures shown in °F
    tab: 0,                         // the tab chosen
};

/** The room shown. */
function room() {
    return rooms[state.room];
}

/** What the unit of a room aims at: eco saves energy, lower to heat, higher to cool. */
function aimOf(place) {
    if (!state.eco) {
        return place.setpoint;
    }
    return state.mode === "fresh" ? place.setpoint + state.ecoOffset : place.setpoint - state.ecoOffset;
}

/** A temperature (°C) as shown: in the units chosen, 'decimals' digits after the point. */
function shown(celsius, decimals = 0) {
    const value = state.fahrenheit ? celsius * 9 / 5 + 32 : celsius;
    return `${value.toFixed(decimals)}°`;
}

/** A difference of temperature (°C) as shown. */
function shownDifference(celsius) {
    const value = state.fahrenheit ? celsius * 9 / 5 : celsius;
    return `${Math.round(value)}°`;
}

/**
 * Makes up the last 24 hours of a room, one point every 10 minutes, as if
 * it were 15:00 now: the heater aims at the setpoint by day, 3 °C lower by
 * night (23:00 to 06:30), the room follows it with some inertia; a day
 * is run first so that the curve starts settled. Its
 * temperature goes on from the last point.
 */
function makePast(place) {
    const STEPS_PER_HOUR = 6;
    const NOW_HOUR = 15;
    const steps = 2 * HISTORY;
    let temperature = place.setpoint - NIGHT_SETBACK;

    for (let step = 0; step < steps; step++) {
        // the hour of the day of this point
        const hoursAgo = (steps - 1 - step) / STEPS_PER_HOUR;
        const hour = ((NOW_HOUR - hoursAgo) % 24 + 24) % 24;
        const isNight = hour >= 23 || hour < 6.5;
        const aim = isNight ? place.setpoint - NIGHT_SETBACK : place.setpoint;

        // the room toward its aim: quickly up (the heater), slowly down
        // (it cools), a little noise
        const rate = temperature < aim ? 0.2 : 0.06;
        temperature += (aim - temperature) * rate + (Math.random() - 0.5) * 0.08;

        // the second day kept
        if (step >= steps - HISTORY) {
            place.history.push(temperature);
        }
    }

    place.temperature = temperature;
}

for (const place of rooms) {
    makePast(place);
}

// ### the header: room name and arrows, or the page's title ###################

class Header extends Component {
    /** The pages of a room show its name, and arrows to change of room. */
    #showsRoom() {
        return state.tab === TAB_TEMP || state.tab === TAB_SCHEDULE || state.tab === TAB_HISTORY;
    }

    /** The arrows: the previous or the next room. */
    onPointerDown(event) {
        const onArrow = event.offsetX < 70 || event.offsetX > this.box.width - 70;
        return this.#showsRoom() && onArrow;
    }

    onPointerUp(event) {
        const step = event.offsetX < this.box.width / 2 ? -1 : 1;
        state.room = (state.room + step + rooms.length) % rooms.length;
        showSchedule();
        page.invalidate();
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cx = box.x + (box.width >> 1);

        // another page: its title
        if (!this.#showsRoom()) {
            drawCentered(display, TABS[state.tab].title, FONT_TITLE, cx, box.y + 30, TEXT);
            return;
        }

        // the name between its arrows
        drawCentered(display, room().name, FONT_TITLE, cx, box.y + 26, TEXT);
        drawIcon(display, ICON.left, ICONS_SMALL, box.x + 34, box.y + 26, MUTED);
        drawIcon(display, ICON.right, ICONS_SMALL, box.x + box.width - 34, box.y + 26, MUTED);

        // a dot per room, the one shown in blue
        const spacing = 12;
        const first = cx - ((rooms.length - 1) * spacing >> 1);
        for (let i = 0; i < rooms.length; i++) {
            display.disc(first + i * spacing, box.y + 50, 3, i === state.room ? ACCENT : LINE);
        }
    }

    _measureContent() {
        return { width: 320, height: 62 };
    }
}

// ### the dial: a knob in a ring, turned by the finger #########################

const START = -135;                 // degrees, 0 at the top, clockwise
const SWEEP = 270;
const RING_PIECE = 6;               // degrees of one piece of the ring's colors
const RING_THICKNESS = 14;
const MARK_RADIUS = 8;              // the dot of the setpoint on the knob
const MARK_INSET = 22;              // from the knob's edge to the dot's center

/** Where a temperature is on the dial, 0..1. */
function ratioOf(temperature) {
    return Math.max(0, Math.min(1, (temperature - MIN) / (MAX - MIN)));
}

class Dial extends Component {
    /** Its geometry: center, ring and knob radii. */
    #geometry() {
        const box = this.box;
        const cx = box.x + (box.width >> 1);
        const cy = box.y + (box.height >> 1);
        const ring = Math.min(box.width, box.height) / 2 - 8 | 0;
        return { cx, cy, ring, knob: ring - RING_THICKNESS - 3 };
    }

    /** Where the dot of the knob is for a setpoint: its center. */
    #markAt(setpoint) {
        const { cx, cy, knob } = this.#geometry();
        const radians = (START + SWEEP * ratioOf(setpoint)) * Math.PI / 180;
        const reach = knob - MARK_INSET;
        return { x: cx + Math.round(reach * Math.sin(radians)), y: cy - Math.round(reach * Math.cos(radians)) };
    }

    /**
     * The setpoint moved from 'before': its dot drawn again where it was
     * and where it is, and the digits.
     */
    setpointMoved(before) {
        const ROOM = MARK_RADIUS + 3;
        for (const setpoint of [before, room().setpoint]) {
            const { x, y } = this.#markAt(setpoint);
            this.invalidate({ x: x - ROOM, y: y - ROOM, width: 2 * ROOM, height: 2 * ROOM });
        }
        this.invalidate(this.#valueArea());
    }

    /** A new reading: the line under the digits drawn again. */
    readingChanged() {
        const { cx, cy } = this.#geometry();
        this.invalidate({ x: cx - 70, y: cy + 34, width: 140, height: 24 });
    }

    /** The rectangle of the digits. */
    #valueArea() {
        const { cx, cy } = this.#geometry();
        return { x: cx - 90, y: cy - 44, width: 180, height: 70 };
    }

    /** A finger on the knob or the ring is taken: the setpoint follows it. */
    onPointerDown(event) {
        const { cx, cy, ring } = this.#geometry();
        const distance = Math.hypot(event.clientX - cx, event.clientY - cy);
        if (distance > ring + 20) {
            return false;
        }
        this.#follow(event);
        return true;
    }

    onPointerMove(event) {
        this.#follow(event);
    }

    /**
     * The setpoint under the finger: from its angle around the center, in
     * whole degrees; in the opening at the bottom, the nearer end.
     */
    #follow(event) {
        const { cx, cy } = this.#geometry();
        const angle = Math.atan2(event.clientX - cx, cy - event.clientY) * 180 / Math.PI;
        let along = (((angle - START) % 360) + 360) % 360;
        if (along > SWEEP) {
            const isNearerEnd = along - SWEEP < 360 - along;
            along = isNearerEnd ? SWEEP : 0;
        }

        const temperature = MIN + (MAX - MIN) * along / SWEEP;
        const setpoint = Math.max(LOWEST, Math.min(HIGHEST, Math.round(temperature)));
        const place = room();
        if (setpoint === place.setpoint) {
            return;
        }

        const before = place.setpoint;
        place.setpoint = setpoint;
        this.setpointMoved(before);
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const { cx, cy, ring, knob } = this.#geometry();

        // the ring: pieces of its colors, each a little over the next
        for (let angle = START; angle < START + SWEEP; angle += RING_PIECE) {
            const end = Math.min(START + SWEEP, angle + RING_PIECE + 0.8);
            display.arc(cx, cy, ring, angle, end, RING_THICKNESS, ringColor((angle - START) / SWEEP));
        }

        // the knob: its face lit from above (discs smaller and higher,
        // lighter and lighter: darker at its lowest edge), a circle around it
        for (let i = 0; i < KNOB_STEPS; i++) {
            const amount = i / (KNOB_STEPS - 1);
            display.disc(cx, cy + 2 - Math.round(i * 0.5), knob - Math.round(i * 1.5), blend(KNOB_LOW, KNOB_HIGH, amount));
        }
        display.circle(cx, cy, knob, 2, KNOB_OUTLINE);

        // the setpoint: a dot of the ring's color there, near the edge
        const place = room();
        const mark = this.#markAt(place.setpoint);
        display.disc(mark.x, mark.y, MARK_RADIUS, ringColor(ratioOf(place.setpoint)));

        // the setpoint in large digits (whole degrees), the reading under
        // them (to a tenth)
        drawCentered(display, shown(place.setpoint), FONT_VALUE, cx, cy - 10, VALUE);
        drawCentered(display, `Now ${shown(place.temperature, 1)}`, FONT_SMALL, cx, cy + 46, MUTED);
    }

    _measureContent() {
        return { width: 300, height: 300 };
    }
}

// ### the modes: heat / fresh / off, eco #######################################

/** The next mode (heat, fresh, off, heat...), shown on the Temp page and in Settings. */
function nextMode() {
    state.mode = MODES[(MODES.indexOf(state.mode) + 1) % MODES.length];
    modeButton.text = MODE_NAMES[state.mode];
    modes.invalidate();
}

class Modes extends Component {
    onPointerDown(event) {
        return true;
    }

    /** A tap on the left half: the next mode; on the right half: eco. */
    onPointerUp(event) {
        const isLeft = event.offsetX < this.box.width / 2;
        if (isLeft) {
            nextMode();
        } else {
            state.eco = !state.eco;
            ecoSwitch.checked = state.eco;
        }
        this.invalidate();
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cx = box.x + (box.width >> 1);
        const cy = box.y + (box.height >> 1);

        // a line above, one between
        display.fillRect(box.x + 24, box.y, box.width - 48, 1, LINE);
        display.fillRect(cx, box.y + 12, 1, box.height - 24, LINE);

        // the mode: an orange flame, a blue snowflake, or a gray flame when off
        if (state.mode === "fresh") {
            drawIcon(display, ICON.snowflake, ICONS_LARGE, cx - 70, cy, FRESH_ON);
        } else {
            drawIcon(display, ICON.flame, ICONS_LARGE, cx - 70, cy, state.mode === "heat" ? HEAT_ON : MUTED);
        }
        drawIcon(display, ICON.leaf, ICONS_LARGE, cx + 70, cy, state.eco ? ECO_ON : MUTED);
    }

    _measureContent() {
        return { width: 320, height: 60 };
    }
}

// ### History: the last two minutes as a curve #################################

const curve = new Int16Array(2 * HISTORY);

class History extends Component {
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const place = room();
        const readings = place.history;

        // what it shows
        drawLine(display, "Last 24 hours", FONT_SMALL, box.x + 20, box.y + 14, MUTED);

        // the plot, from 0 to 50 °C
        const plot = { x: box.x + 48, y: box.y + 40, width: box.width - 68, height: box.height - 150 };
        const low = HISTORY_LOW;
        const high = HISTORY_HIGH;
        const yOf = celsius => plot.y + Math.round((high - celsius) * (plot.height - 1) / (high - low));

        // the grid: a line every 10 degrees, its label
        for (let degree = low; degree <= high; degree += HISTORY_GRID) {
            const y = yOf(degree);
            display.fillRect(plot.x, y, plot.width, 1, GRID);
            drawLine(display, shown(degree), FONT_TINY, plot.x - 8, y, MUTED, true);
        }

        // the setpoint, dashed
        const setY = yOf(place.setpoint);
        for (let x = plot.x; x < plot.x + plot.width; x += 10) {
            display.fillRect(x, setY - 1, 5, 2, ACCENT);
        }

        // the readings: the area under them, then their line (newest on
        // the right)
        if (readings.length >= 2) {
            const spacing = (plot.width - 1) / (HISTORY - 1);
            const first = HISTORY - readings.length;
            const bottom = plot.y + plot.height;
            for (let i = 0; i < readings.length; i++) {
                const x = plot.x + Math.round((first + i) * spacing);
                const y = yOf(readings[i]);
                curve[2 * i] = x;
                curve[2 * i + 1] = y;
                if (i > 0) {
                    const previousX = curve[2 * (i - 1)];
                    display.fillRect(previousX, y, x - previousX, bottom - y, ACCENT_SOFT);
                }
            }
            display.polyline(curve, ACCENT, readings.length);
        }

        // the time: a mark every 6 hours, now on the right
        const hourMarks = [[0, "-24 h"], [0.25, "-18 h"], [0.5, "-12 h"], [0.75, "-6 h"], [1, "now"]];
        for (const [where, text] of hourMarks) {
            const x = plot.x + Math.round(where * (plot.width - 1));
            display.fillRect(x, plot.y + plot.height, 1, 4, LINE);
            drawCentered(display, text, FONT_TINY, x, plot.y + plot.height + 14, MUTED);
        }

        // lowest, mean, highest
        if (readings.length > 0) {
            const lowest = Math.min(...readings);
            const highest = Math.max(...readings);
            const mean = readings.reduce((sum, reading) => sum + reading, 0) / readings.length;
            const columns = [["Lowest", lowest], ["Mean", mean], ["Highest", highest]];
            const width = box.width / columns.length;
            const y = plot.y + plot.height + 50;
            for (let i = 0; i < columns.length; i++) {
                const cx = box.x + Math.round(width * (i + 0.5));
                drawCentered(display, columns[i][0], FONT_TINY, cx, y, MUTED);
                drawCentered(display, shown(columns[i][1], 1), FONT_TITLE, cx, y + 26, TEXT);
            }
        }
    }
}

// ### Info: the room, the unit, the board #####################################

/** A duration in ms as "1 h 02 min" or "3 min 05 s". */
function duration(ms) {
    const seconds = Math.floor(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const pad = value => String(value).padStart(2, "0");
    if (hours > 0) {
        return `${hours} h ${pad(minutes)} min`;
    }
    return `${minutes} min ${pad(seconds % 60)} s`;
}

class Info extends Component {
    /** The rows: [label, value]. */
    #rows() {
        const place = room();
        let unit = "Off";
        if (state.mode === "heat") {
            unit = place.heating ? "Heating" : "Idle";
        } else if (state.mode === "fresh") {
            unit = place.cooling ? "Cooling" : "Idle";
        }
        const ecoSign = state.mode === "fresh" ? "+" : "-";
        const status = memory();
        const kilobytes = bytes => `${Math.round(bytes / 1024)} KB`;
        return [
            ["Room", place.name],
            ["Temperature", shown(place.temperature, 1)],
            ["Setpoint", shown(place.setpoint)],
            ["Unit", unit],
            ["Eco", state.eco ? `on (${ecoSign}${shownDifference(state.ecoOffset)})` : "off"],
            ["Firmware", `qjsx ${process.versions.qjsx}`],
            ["Chip", process.platform],
            ["Running for", duration(Date.now() - startedAt)],
            ["JS heap", kilobytes(status.jsHeap)],
            ["JS load", `${Math.round(load().js * 100)} %`],
        ];
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const rows = this.#rows();
        const rowHeight = Math.floor(box.height / rows.length);

        for (let i = 0; i < rows.length; i++) {
            const top = box.y + i * rowHeight;
            const cy = top + (rowHeight >> 1);
            drawLine(display, rows[i][0], FONT_SMALL, box.x + 20, cy, MUTED);
            drawLine(display, rows[i][1], FONT_SMALL, box.x + box.width - 20, cy, TEXT, true);
            if (i > 0) {
                display.fillRect(box.x + 20, top, box.width - 40, 1, GRID);
            }
        }
    }
}

// ### Settings: controls of stdlib/ui ##########################################

/** The text of the eco setting. */
function ecoText() {
    return `Eco moves the setpoint by ${shownDifference(state.ecoOffset)}`;
}

// the mode: its name on a button, each tap the next one (as its icon on Temp)
const modeButton = new Button({
    text: MODE_NAMES[state.mode],
    className: "secondary",
    style: { width: 96 },
    onClick: nextMode,
});
const modeRow = new HBox({
    style: { alignItems: "center", gap: 8 },
    children: [new Label({ text: "Mode", style: { flex: 1 } }), modeButton],
});
const ecoSwitch = new Switch({
    text: "Eco mode",
    checked: state.eco,
    onChange: on => {
        state.eco = on;
        modes.invalidate();
    },
});
const ecoLabel = new Label({ text: ecoText(), style: { color: MUTED } });
const ecoSlider = new Slider({
    min: 1, max: 4, step: 1, value: state.ecoOffset,
    onInput: value => {
        state.ecoOffset = value;
        ecoLabel.text = ecoText();
    },
});
const unitsSwitch = new Switch({
    text: "Fahrenheit (°F)",
    checked: state.fahrenheit,
    onChange: on => {
        state.fahrenheit = on;
        ecoLabel.text = ecoText();
        showSchedule();
    },
});
const brightnessSlider = new Slider({
    min: 10, max: 100, step: 5, value: 100,
    onInput: value => lcd.backlight(value / 100),
});

// ### the calibration of the touch panel ######################################

// the targets, 40 pixels from the edges (a point reported near an edge may
// be cut by it): top left, top right, bottom right, bottom left
const CALIBRATION_TARGETS = [[40, 40], [280, 40], [280, 440], [40, 440]];

/**
 * A page of its own: the calibration removed, a target at a time; the finger
 * on it is averaged from its press to its lift; after the four, the
 * correction of each axis from the two sides, applied for the session and
 * printed as the board's description takes it.
 */
class Calibration extends Component {
    #index = 0;                     // the target shown
    #reported = [];                 // the averaged point reported for each target
    #sumX = 0;                      // the samples of the finger on it
    #sumY = 0;
    #samples = 0;
    #message = "";                  // after a failed try

    onPointerDown(event) {
        this.#sumX = 0;
        this.#sumY = 0;
        this.#samples = 0;
        this.#add(event);
        return true;
    }

    onPointerMove(event) {
        this.#add(event);
    }

    /** The finger lifted: this target done; after the last, the result. */
    onPointerUp(event) {
        this.#reported.push([this.#sumX / this.#samples, this.#sumY / this.#samples]);
        this.#index++;
        if (this.#index === CALIBRATION_TARGETS.length) {
            this.#finish();
        }
        this.invalidate();
    }

    #add(event) {
        this.#sumX += event.clientX;
        this.#sumY += event.clientY;
        this.#samples++;
    }

    /**
     * Each axis from its two sides: the targets' true places against the
     * points reported there (left / right for x, top / bottom for y). A
     * scale far from 1 is a bad try: everything again.
     */
    #finish() {
        const reported = this.#reported;
        const mean = (a, b) => (a + b) / 2;
        const left = mean(reported[0][0], reported[3][0]);
        const right = mean(reported[1][0], reported[2][0]);
        const top = mean(reported[0][1], reported[1][1]);
        const bottom = mean(reported[2][1], reported[3][1]);
        const scaleX = (280 - 40) / (right - left);
        const scaleY = (440 - 40) / (bottom - top);

        const isSensible = scaleX > 0.5 && scaleX < 2 && scaleY > 0.5 && scaleY < 2;
        if (!isSensible) {
            this.#message = "Not right: again, the center of each target";
            this.#index = 0;
            this.#reported = [];
            return;
        }

        const round = value => Math.round(value * 1000) / 1000;
        const calibration = { scaleX: round(scaleX), offsetX: round(40 - left * scaleX), scaleY: round(scaleY), offsetY: round(40 - top * scaleY) };
        touch.calibration = calibration;
        console.log(`"calibration": ${JSON.stringify(calibration)}`);
        calibrationLabel.text = calibrationText();
        ui.pop();
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        display.fillRect(box.x, box.y, box.width, box.height, BACKGROUND);
        if (this.#index >= CALIBRATION_TARGETS.length) {
            return;
        }

        // the target
        const [x, y] = CALIBRATION_TARGETS[this.#index];
        display.circle(x, y, 14, 2, ACCENT);
        display.disc(x, y, 3, ACCENT);
        display.fillRect(x - 22, y, 45, 1, ACCENT);
        display.fillRect(x, y - 22, 1, 45, ACCENT);

        // what to do
        const cx = box.x + (box.width >> 1);
        drawCentered(display, "Touch the center of the target", FONT_SMALL, cx, 220, TEXT);
        drawCentered(display, `${this.#index + 1} / ${CALIBRATION_TARGETS.length}`, FONT_TITLE, cx, 256, MUTED);
        if (this.#message !== "") {
            drawCentered(display, this.#message, FONT_TINY, cx, 290, 0xe5393b);
        }
    }
}

/** What the settings say of the calibration. */
function calibrationText() {
    const calibration = touch.calibration;
    if (calibration === null) {
        return "Touch: not calibrated";
    }
    const { scaleX, offsetX, scaleY, offsetY } = calibration;
    return `x ${scaleX.toFixed(2)} ${offsetX.toFixed(0)}, y ${scaleY.toFixed(2)} ${offsetY.toFixed(0)}`;
}

const calibrationLabel = new Label({ text: calibrationText(), style: { flex: 1, color: MUTED } });
const calibrateButton = new Button({
    text: "Calibrate",
    className: "secondary",
    onClick: () => {
        touch.calibration = null;
        ui.push(() => new Calibration());
    },
});

const settings = new VBox({
    style: { flex: 1, padding: [8, 20], gap: 4 },
    children: [
        modeRow,
        ecoSwitch,
        ecoLabel,
        ecoSlider,
        unitsSwitch,
        new Label({ text: "Brightness", style: { color: MUTED } }),
        brightnessSlider,
        new HBox({ style: { alignItems: "center", gap: 8 }, children: [calibrationLabel, calibrateButton] }),
    ],
});

// ### Schedule: four periods a day per room ####################################

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ALL_DAYS = DAYS.length;       // the choice after the days: every day at once
const DAY_CHOICES = [...DAYS, "All"];
const TODAY = 2;                    // no clock set on the board: a Wednesday...
const NOW_MINUTES = 15 * 60;        // ... at 15:00, as the made-up history

/** "06:30" from minutes after midnight. */
function clock(minutes) {
    const pad = value => String(value).padStart(2, "0");
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * The periods of a day for a room: [start in minutes, name, temperature],
 * from the room's setpoint (its night 3 °C lower, away 2 °C lower); the
 * weekend starts later.
 */
function makeDay(place, day) {
    const isWeekend = day >= 5;
    const comfort = place.setpoint;
    return [
        { start: isWeekend ? 8 * 60 : 6 * 60 + 30, name: "Morning", temperature: comfort },
        { start: isWeekend ? 12 * 60 : 8 * 60 + 30, name: isWeekend ? "Day" : "Away", temperature: isWeekend ? comfort : comfort - 2 },
        { start: isWeekend ? 18 * 60 : 17 * 60 + 30, name: "Evening", temperature: comfort },
        { start: isWeekend ? 23 * 60 + 30 : 23 * 60, name: "Night", temperature: comfort - NIGHT_SETBACK },
    ];
}

for (const place of rooms) {
    place.week = DAYS.map((_, day) => makeDay(place, day));
}
state.day = TODAY;                  // a day, or ALL_DAYS
state.dayShown = TODAY;             // the day whose periods are shown: the last day chosen

/** The periods shown, for the room shown: the day chosen, or the last one for "All". */
function periods() {
    return room().week[state.dayShown];
}

/** The days of the week then "All": the one chosen in blue, today underlined. */
class DayPicker extends Component {
    onPointerDown(event) {
        return true;
    }

    /** The day under the finger is chosen; "All" keeps the periods of the last day shown. */
    onPointerUp(event) {
        const count = DAY_CHOICES.length;
        const index = Math.min(count - 1, Math.floor((event.offsetX - 12) * count / (this.box.width - 24)));
        state.day = Math.max(0, index);
        if (state.day !== ALL_DAYS) {
            state.dayShown = state.day;
        }
        showSchedule();
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const slot = (box.width - 24) / DAY_CHOICES.length;
        const pill = Math.min(38, Math.floor(slot) - 2);   // the blue of the choice, narrower than its slot
        const cy = box.y + (box.height >> 1);

        for (let i = 0; i < DAY_CHOICES.length; i++) {
            const cx = box.x + 12 + Math.round(slot * (i + 0.5));
            const isChosen = i === state.day;
            if (isChosen) {
                display.fillRoundRect(cx - (pill >> 1), cy - 14, pill, 28, 14, ACCENT);
            }
            drawCentered(display, DAY_CHOICES[i], FONT_TINY, cx, cy, isChosen ? 0xffffff : (i === TODAY ? ACCENT : MUTED));
            if (i === TODAY && !isChosen) {
                display.fillRect(cx - 8, cy + 11, 16, 2, ACCENT);
            }
        }
    }

    _measureContent() {
        return { width: 320, height: 40 };
    }
}

/**
 * The color of a period's temperature: the ring's colors over 17 to 22 °C
 * (over the whole dial, 18 and 21 °C would both be violet).
 */
function periodColor(celsius) {
    return ringColor(Math.max(0, Math.min(1, (celsius - 17) / 5)));
}

/**
 * The day as a bar from 00:00 to 24:00, each period in the color of its
 * temperature, the hours under it, now marked today.
 */
class DayBar extends Component {
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const bar = { x: box.x + 20, y: box.y + 6, width: box.width - 40, height: 22 };
        const xOf = minutes => bar.x + Math.round(minutes * bar.width / (24 * 60));
        const day = periods();

        // the periods (the night of the evening before runs until the first)
        const last = day[day.length - 1];
        display.fillRect(bar.x, bar.y, xOf(day[0].start) - bar.x, bar.height, periodColor(last.temperature));
        for (let i = 0; i < day.length; i++) {
            const from = xOf(day[i].start);
            const to = i + 1 < day.length ? xOf(day[i + 1].start) : bar.x + bar.width;
            display.fillRect(from, bar.y, to - from, bar.height, periodColor(day[i].temperature));
        }

        // the hours under it
        for (let hour = 0; hour <= 24; hour += 6) {
            const x = xOf(hour * 60);
            display.fillRect(x, bar.y + bar.height, 1, 4, LINE);
            drawCentered(display, `${hour}h`, FONT_TINY, x, bar.y + bar.height + 14, MUTED);
        }

        // now, today
        if (state.day === TODAY) {
            const x = xOf(NOW_MINUTES);
            display.fillRect(x - 1, bar.y - 4, 3, bar.height + 8, TEXT);
        }
    }

    _measureContent() {
        return { width: 320, height: 50 };
    }
}

/** One period: its start, its name, its temperature between - and +. */
function makePeriodRow(index) {
    const start = new Label({ text: "", style: { width: 52, color: MUTED } });
    const name = new Label({ text: "", style: { flex: 1 } });
    const temperature = new Label({ text: "", style: { width: 56, textAlign: "center", font: "title" } });

    /**
     * Its temperature changed by 'step' degrees, kept within the setpoints
     * allowed; with "All", that temperature given to this period of every day.
     */
    const change = step => {
        const period = periods()[index];
        const temperature = Math.max(LOWEST - NIGHT_SETBACK, Math.min(HIGHEST, period.temperature + step));
        const days = state.day === ALL_DAYS ? room().week : [periods()];
        for (const day of days) {
            day[index].temperature = temperature;
        }
        showSchedule();
    };
    const row = new HBox({
        style: { alignItems: "center", gap: 6, height: 52 },
        children: [
            start,
            name,
            new Button({ icon: "minus", className: "round secondary", onClick: () => change(-1) }),
            temperature,
            new Button({ icon: "plus", className: "round", onClick: () => change(1) }),
        ],
    });
    return { row, start, name, temperature };
}

const dayPicker = new DayPicker();
const dayBar = new DayBar();
const periodRows = [0, 1, 2, 3].map(makePeriodRow);

/** The schedule shown again: the day, its bar, its periods' texts. */
function showSchedule() {
    const day = periods();
    for (let i = 0; i < periodRows.length; i++) {
        periodRows[i].start.text = clock(day[i].start);
        periodRows[i].name.text = day[i].name;
        periodRows[i].temperature.text = shown(day[i].temperature);
    }
    dayPicker.invalidate();
    dayBar.invalidate();
}

const schedule = new VBox({
    style: { flex: 1, padding: [0, 20], gap: 2 },
    children: [dayPicker, dayBar, ...periodRows.map(period => period.row)],
});
showSchedule();

// ### the tab bar ##############################################################

const TAB_TEMP = 0;
const TAB_SCHEDULE = 1;
const TAB_HISTORY = 2;
const TAB_INFO = 3;
const TABS = [
    { icon: ICON.thermometer, label: "Temp.", title: "Temperature" },
    { icon: ICON.clock, label: "Schedule", title: "Schedule" },
    { icon: ICON.chart, label: "History", title: "History" },
    { icon: ICON.info, label: "Info", title: "Info" },
    { icon: ICON.gear, label: "Settings", title: "Settings" },
];

class TabBar extends Component {
    onPointerDown(event) {
        return true;
    }

    /** The tab under the finger: its page shown. */
    onPointerUp(event) {
        const index = Math.min(TABS.length - 1, Math.floor(event.offsetX * TABS.length / this.box.width));
        showTab(index);
    }

    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const slot = box.width / TABS.length;

        display.fillRect(box.x, box.y, box.width, box.height, BAR);
        display.fillRect(box.x, box.y, box.width, 1, LINE);
        for (let i = 0; i < TABS.length; i++) {
            const left = box.x + Math.round(i * slot);
            const cx = left + Math.round(slot / 2);
            const isChosen = i === state.tab;
            if (isChosen) {
                display.fillRect(left, box.y + 1, Math.round(slot), box.height - 1, ACCENT_SOFT);
            }
            const color = isChosen ? ACCENT : MUTED;
            drawIcon(display, TABS[i].icon, ICONS_SMALL, cx, box.y + 22, color);
            drawCentered(display, TABS[i].label, FONT_TINY, cx, box.y + 46, color);
        }
    }

    _measureContent() {
        return { width: 320, height: 60 };
    }
}

// ### the page #################################################################

const header = new Header();
const dial = new Dial({ style: { flex: 1, touchAction: "none" } });
const modes = new Modes();
const history = new History({ style: { flex: 1 } });
const info = new Info({ style: { flex: 1 } });
const tabBar = new TabBar();

// the content of each tab, one shown at a time
const contents = [
    new VBox({ style: { flex: 1 }, children: [dial, modes] }),
    schedule,
    history,
    info,
    settings,
];
for (let i = 1; i < contents.length; i++) {
    contents[i].hidden = true;
}

const page = new VBox({ style: { backgroundColor: BACKGROUND }, children: [header, ...contents, tabBar] });
ui.show(page);

/** Shows the page of a tab. */
function showTab(index) {
    contents[state.tab].hidden = true;
    state.tab = index;
    contents[index].hidden = false;
    page.invalidate();
}

// ### the made-up readings ####################################################

let lastPointAt = Date.now();       // when the last point of the histories began

setInterval(() => {
    for (const place of rooms) {
        // the unit with 0.2 °C of hysteresis: heats below its aim, cools
        // above it, depending on the mode
        const aim = aimOf(place);
        const temperature = place.temperature;
        place.heating = state.mode === "heat" && (temperature < aim - 0.2 || (place.heating && temperature < aim + 0.2));
        place.cooling = state.mode === "fresh" && (temperature > aim + 0.2 || (place.cooling && temperature > aim - 0.2));

        // the room toward what the unit does, or toward the outside
        let toward = state.mode === "fresh" ? OUTSIDE_SUMMER : OUTSIDE;
        if (place.heating) {
            toward = aim + 1.5;
        } else if (place.cooling) {
            toward = aim - 1.5;
        }
        const noise = (Math.random() - 0.5) * 0.06;
        place.temperature += (toward - place.temperature) * 0.04 + noise;

        // the history: its last point follows the reading, a new one
        // every 10 minutes
        place.history[place.history.length - 1] = place.temperature;
        if (Date.now() - lastPointAt >= HISTORY_STEP_MS) {
            place.history.push(place.temperature);
            place.history.shift();
        }
    }
    if (Date.now() - lastPointAt >= HISTORY_STEP_MS) {
        lastPointAt = Date.now();
    }

    // what the page shown displays of it
    if (state.tab === TAB_TEMP) {
        dial.readingChanged();
    } else if (state.tab === TAB_HISTORY) {
        history.invalidate();
    } else if (state.tab === TAB_INFO) {
        info.invalidate();
    }
}, 1000);
