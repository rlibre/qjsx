/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A thermostat on the ITEAD Open Nextion 3.5" (320 x 480, portrait), light or
// dark. A tab bar at the bottom chooses the page:
//   - Temp.: a knob turned by the finger inside a ring colored from cold to
//     hot, the setpoint in large digits, the current reading and what the
//     unit does (heating, cooling, idle, off) under them, and two buttons:
//     the mode (each tap: heat, fresh, off) and eco;
//   - Schedule: four periods a day for each room (their start time, their
//     temperature set with - and +, for one day or for every day at once),
//     and a bar of the day colored by them;
//   - History: the last 24 hours as a curve, one point every 10 minutes;
//   - Info: the room, what the unit does (heating, cooling, idle), the
//     firmware, the memory and the load;
//   - Settings: the mode, eco and how far it moves the setpoint, the units,
//     the dark mode, the brightness, and the calibration of the touch panel (four targets;
//     the result is applied for the session and printed, to be copied into
//     the board's description, boards/open-nextion-35.json, where
//     stdlib/touch reads it).
// The arrows of the header choose the room; each room has its own setpoint.
//
// The rooms, their sensors, their heating and cooling units and the clock
// are simulated by simulation.js: this file is what a real thermostat would
// keep.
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
import { makePast, nextTemperature, SIMULATED_DAY, SIMULATED_MINUTES } from "./simulation.js";

// ### Constants ###############################################################

// fonts, icons, colors
// code points of the Phosphor icons (bold) in the icon fonts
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

// the colors of the light theme, by role
const LIGHT = {
    background: 0xeceef1,           // behind every page
    bar: 0xf6f7f9,                  // the tab bar
    line: 0xa7aeb8,                 // thin lines and marks
    grid: 0xd3d7dd,                 // the grid of the history, the lines between rows
    text: 0x252b33,                 // the main text
    muted: 0x535b66,                // secondary text, icons that are off
    accent: 0x2f80ed,               // what is chosen, the curve, the setpoint line
    accentSoft: 0xdde8f8,           // the chosen tab, the area under the curve
    warning: 0xe5393b,              // the message of a failed calibration
    knobLow: 0xbcc2ca,              // the knob's face, lit from above: its lowest edge
    knobHigh: 0xfbfcfd,             // the knob's face: its top
    knobOutline: 0x9aa2ad,          // the circle around the knob
    value: 0x434a55,                // the large digits of the setpoint
};

// the colors of the dark theme, by the same roles
const DARK = {
    background: 0x12161c,
    bar: 0x1a2029,
    line: 0x4a5361,
    grid: 0x2a313b,
    text: 0xe6e9ed,
    muted: 0x9aa3ae,
    accent: 0x4a90f0,
    accentSoft: 0x1d2b40,
    warning: 0xf05a5c,
    knobLow: 0x1c2129,
    knobHigh: 0x3a424e,
    knobOutline: 0x505a68,
    value: 0xe8ebef,
};

// the colors of both themes
const HEAT_ON = 0xf06a1d;           // the flame in heat mode, heating: orange
const FRESH_ON = 0x1e9bd7;          // the snowflake in fresh mode, cooling: blue
const ECO_ON = 0x2e9d5b;            // the leaf while eco is on

// the colors of the ring, from cold (position 0) to hot (position 1)
const RING_STOPS = [
    { position: 0, color: 0x2f80ed },
    { position: 0.5, color: 0x8e4fd0 },
    { position: 1, color: 0xe5393b },
];

// temperatures, rooms, schedule
const DIAL_LOW = 10;                // the temperatures at the two ends of the dial, °C
const DIAL_HIGH = 30;
const LOWEST_SETPOINT = 15;         // the setpoints allowed, °C
const HIGHEST_SETPOINT = 28;
const NIGHT_SETBACK = 3;            // the night period is this much lower than the setpoint, °C
const AWAY_SETBACK = 2;             // the away period, °C
const HYSTERESIS = 0.2;             // a unit starts this far from its aim and stops this far past it, °C
const HISTORY_POINTS = 144;         // points kept per room: 24 hours
const HISTORY_STEP_MS = 10 * 60 * 1000;   // one point every 10 minutes

// the modes, in the order of the taps on their button, and their names
const MODES = ["heat", "fresh", "off"];
const MODE_NAMES = { heat: "Heat", fresh: "Fresh", off: "Off" };

// the days of the schedule
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ALL_DAYS = DAYS.length;       // the choice after the days: every day at once
const DAY_CHOICES = [...DAYS, "All"];
const FIRST_WEEKEND_DAY = 5;        // Saturday
const TODAY = SIMULATED_DAY;
const NOW_MINUTES = SIMULATED_MINUTES;

// the pages of the tab bar
const TAB_TEMP = 0;
const TAB_SCHEDULE = 1;
const TAB_HISTORY = 2;
const TAB_INFO = 3;

// each tab: its icon, its label in the bar, its title in the header
const TABS = [
    { icon: ICON.thermometer, label: "Temp.", title: "Temperature" },
    { icon: ICON.clock, label: "Schedule", title: "Schedule" },
    { icon: ICON.chart, label: "History", title: "History" },
    { icon: ICON.info, label: "Info", title: "Info" },
    { icon: ICON.gear, label: "Settings", title: "Settings" },
];

// the header: the room's name and arrows, or the page's title
const HEADER_HEIGHT = 62;
const ARROW_TOUCH_WIDTH = 70;       // the part of each side that changes the room
const ARROW_INSET = 34;             // from the edge to the center of an arrow
const ROOM_NAME_Y = 26;             // from the top to the middle of the room's name
const PAGE_TITLE_Y = 30;            // from the top to the middle of a page's title
const DOTS_Y = 50;                  // from the top to the dots of the rooms
const DOT_SPACING = 12;
const DOT_RADIUS = 3;

// the dial: a knob inside a ring, turned by the finger
const DIAL_START = -135;            // degrees, 0 at the top, clockwise
const DIAL_SWEEP = 270;
const DIAL_SIZE = 300;
const RING_MARGIN = 8;              // from the edge of the box to the ring
const RING_THICKNESS = 14;
const RING_PIECE = 6;               // degrees of one piece of the ring's colors
const RING_PIECE_OVERLAP = 0.8;     // degrees of each piece over the next one
const KNOB_GAP = 3;                 // between the ring and the knob
const KNOB_STEPS = 12;              // discs of the knob's face, from its edge to its top
const KNOB_STEP_RISE = 0.5;         // each disc is that much higher...
const KNOB_STEP_SHRINK = 1.5;       // ... and that much smaller than the one under it
const MARK_RADIUS = 8;              // the dot of the setpoint on the knob
const MARK_INSET = 22;              // from the knob's edge to the dot's center
const GRAB_MARGIN = 20;             // a finger this far outside the ring still takes the knob
const VALUE_Y = -10;                // the setpoint's digits, from the center
const READING_Y = 46;               // the reading under them, from the center
const UNIT_Y = 72;                  // what the unit does, under the reading, from the center

// the modes: heat / fresh / off, and eco
const MODES_HEIGHT = 60;
const MODE_ICON_OFFSET = 70;        // from the middle to the center of each icon
const LINE_INSET = 24;              // the line above, from each side
const DIVIDER_INSET = 12;           // the line between, from the top and the bottom

// history: the last 24 hours as a curve
const HISTORY_LOW = 0;              // the scale of the curve, °C
const HISTORY_HIGH = 50;
const HISTORY_GRID = 10;            // a line of the grid every that many degrees
const PLOT_LEFT = 48;               // room for the degrees on the left of the curve
const PLOT_RIGHT = 20;
const PLOT_TOP = 40;                // room for the title above it
const PLOT_BOTTOM = 110;            // room for the hours and the figures under it
const SETPOINT_DASH = 5;            // the dashes of the setpoint line, pixels
const SETPOINT_DASH_STEP = 10;

// the marks of the time under the curve: where (0 = 24 hours ago, 1 = now), text
const HOUR_MARKS = [
    { where: 0, text: "-24 h" },
    { where: 0.25, text: "-18 h" },
    { where: 0.5, text: "-12 h" },
    { where: 0.75, text: "-6 h" },
    { where: 1, text: "now" },
];

// the calibration of the touch panel
// the targets, 40 pixels from the edges (a point reported near an edge may be
// cut by it): top left, top right, bottom right, bottom left
const TARGET_LEFT = 40;             // the x of the left targets
const TARGET_RIGHT = 280;           // the x of the right targets
const TARGET_TOP = 40;              // the y of the top targets
const TARGET_BOTTOM = 440;          // the y of the bottom targets
const CALIBRATION_TARGETS = [
    { x: TARGET_LEFT, y: TARGET_TOP },
    { x: TARGET_RIGHT, y: TARGET_TOP },
    { x: TARGET_RIGHT, y: TARGET_BOTTOM },
    { x: TARGET_LEFT, y: TARGET_BOTTOM },
];
const SCALE_LOWEST = 0.5;           // a scale outside these is a bad try
const SCALE_HIGHEST = 2;

// schedule: four periods a day for each room
const DAY_PICKER_HEIGHT = 40;
const DAY_PICKER_MARGIN = 12;       // on each side of the days
const DAY_BAR_HEIGHT = 50;
const PERIOD_COLOR_LOW = 17;        // the periods' colors run from 17 °C (the ring's coldest)...
const PERIOD_COLOR_HIGH = 22;       // ... to 22 °C (its hottest)

// the tab bar
const TAB_BAR_HEIGHT = 60;
const TAB_ICON_Y = 22;              // from the top of the bar to the middle of the icons
const TAB_LABEL_Y = 46;             // ... and of the labels

// ### State ###################################################################

// when the program started
const startedAt = Date.now();

// the rooms, each with its made-up past
const rooms = [
    makeRoom("Livingroom", 21),
    makeRoom("Bedroom", 18),
    makeRoom("Kitchen", 20),
];

// what the user chose
const state = {
    roomIndex: 0,                   // the room shown, an index in rooms
    mode: "heat",                   // one of MODES
    eco: false,                     // eco: the unit aims a little lower (heat) or higher (fresh)
    ecoOffset: 2,                   // how much, °C
    fahrenheit: false,              // temperatures shown in °F
    dark: false,                    // the dark theme, else the light one
    tab: TAB_TEMP,                 // the page shown, an index in TABS
    day: TODAY,                     // the day chosen on the Schedule page, or ALL_DAYS
    dayShown: TODAY,                // the day whose periods are shown: the last day chosen
};

// the colors of the theme chosen: LIGHT or DARK
let palette = LIGHT;

// when the newest point of the histories began
let lastPointAt = Date.now();

// the points of the curve of the history (x, y, x, y...), made once
const curvePoints = new Int16Array(2 * HISTORY_POINTS);

// ### The screen and the touch panel ##########################################

const lcd = new Display({
    type: "st7796", port: 2, sclk: 5, mosi: 1, cs: 2, dc: 3, backlight: 6,
    rotation: 0, commands: 2048,
});

// its CST826 reports its points stretched and shifted: the correction comes
// from the board's description (boards/open-nextion-35.json)
const touch = new Touch({ type: "ft6336", address: 0x15, port: 0, sda: 8, scl: 7, display: lcd });

/**
 * The theme of stdlib/ui for a palette of the demo: Inter, dark or light, the
 * background and the texts of the palette, the round buttons of the schedule.
 */
function makeTheme(colors, dark) {
    // the default theme, with the palette's background and texts
    const made = defaultTheme({
        fonts: { normal: inter16, title: inter24 },
        colors: { background: colors.background, onSurface: colors.text, muted: colors.muted },
        dark,
    });

    // the round buttons of the schedule (- and +)
    made.addStyles({
        "Button.round": { width: 36, height: 36, borderRadius: 18, padding: 0 },
    });

    return made;
}

// the two themes, made once: a Ui fixes the colors of its theme when it
// starts, so a new Ui is made when the user changes the theme (applyTheme())
const lightTheme = makeTheme(LIGHT, false);
const darkTheme = makeTheme(DARK, true);

// the user interface, on the screen and the touch panel, light at first
let ui = new Ui({ display: lcd, touch, theme: lightTheme });

// ### Fonts, icons, colors ####################################################

const FONT_TITLE = lcd.font(inter24);
const FONT_SMALL = lcd.font(inter16);
const FONT_TINY = lcd.font(inter13);
const FONT_VALUE = lcd.font(inter64, { tabularDigits: true });
const ICONS_SMALL = lcd.font(icons22);
const ICONS_LARGE = lcd.font(icons30);

// ### Small helpers ###########################################################

/**
 * 'value' kept between 'low' and 'high'.
 */
function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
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

/**
 * The color of the ring at 'position' (0 = coldest, 1 = hottest).
 */
function ringColor(position) {
    for (let i = 1; i < RING_STOPS.length; i++) {
        const end = RING_STOPS[i];
        if (position <= end.position) {
            const start = RING_STOPS[i - 1];
            const amount = (position - start.position) / (end.position - start.position);
            return blend(start.color, end.color, amount);
        }
    }

    // past the last stop: the hottest color
    const hottest = RING_STOPS[RING_STOPS.length - 1];
    return hottest.color;
}

/**
 * Draws an icon (a code point of an icon font) centered on (cx, cy).
 */
function drawIcon(display, code, font, cx, cy, color) {
    const text = String.fromCharCode(code);
    const width = display.textWidth(text, font);
    display.text(cx - width / 2, cy - font.lineHeight / 2, text, font, color);
}

/**
 * The top of a line of text whose capital letters are centered on 'cy'.
 */
function textTop(font, cy) {
    return cy - font.ascent + font.capHeight / 2;
}

/**
 * Draws a text centered on (cx, cy): its capital letters centered.
 */
function drawCentered(display, text, font, cx, cy, color) {
    const width = display.textWidth(text, font);
    display.text(cx - width / 2, textTop(font, cy), text, font, color);
}

/**
 * Draws a text starting at 'x', its capital letters centered on 'cy'.
 */
function drawLeft(display, text, font, x, cy, color) {
    display.text(x, textTop(font, cy), text, font, color);
}

/**
 * Draws a text ending at 'x', its capital letters centered on 'cy'.
 */
function drawRight(display, text, font, x, cy, color) {
    const width = display.textWidth(text, font);
    display.text(x - width, textTop(font, cy), text, font, color);
}

// ### Temperatures, rooms, schedule ###########################################

/**
 * Minutes after midnight.
 */
function minutes(hours, minutesPast = 0) {
    return hours * 60 + minutesPast;
}

/**
 * The four periods of a day: { start (minutes after midnight), name,
 * temperature }, from the room's setpoint; the weekend starts later and has
 * no away period.
 */
function makeDay(setpoint, day) {
    // the weekend: later, and a day at home instead of away
    const isWeekend = day >= FIRST_WEEKEND_DAY;
    if (isWeekend) {
        return [
            { start: minutes(8), name: "Morning", temperature: setpoint },
            { start: minutes(12), name: "Day", temperature: setpoint },
            { start: minutes(18), name: "Evening", temperature: setpoint },
            { start: minutes(23, 30), name: "Night", temperature: setpoint - NIGHT_SETBACK },
        ];
    }

    // a working day
    return [
        { start: minutes(6, 30), name: "Morning", temperature: setpoint },
        { start: minutes(8, 30), name: "Away", temperature: setpoint - AWAY_SETBACK },
        { start: minutes(17, 30), name: "Evening", temperature: setpoint },
        { start: minutes(23), name: "Night", temperature: setpoint - NIGHT_SETBACK },
    ];
}

/**
 * A room: its name, its setpoint, its reading and its history (the past made
 * up by the simulation), what its unit does, its schedule for the week.
 */
function makeRoom(name, setpoint) {
    const past = makePast(setpoint, NIGHT_SETBACK, HISTORY_POINTS);
    const week = [];

    // the periods of each day of the week
    for (let day = 0; day < DAYS.length; day++) {
        week.push(makeDay(setpoint, day));
    }

    return {
        name,
        setpoint,                   // °C
        temperature: past.temperature,  // the last reading, °C
        history: past.history,      // the readings, oldest first, one every 10 minutes
        heating: false,             // its unit heats now
        cooling: false,             // its unit cools now
        week,                       // the periods of each day, Monday first
    };
}

/**
 * The room shown.
 */
function currentRoom() {
    return rooms[state.roomIndex];
}

/**
 * What the unit of a room does, in words.
 */
function unitText(place) {
    // heat mode: heating, or waiting for the room to cool down
    if (state.mode === "heat") {
        if (place.heating) {
            return "Heating";
        }

        return "Idle";
    }

    // fresh mode: cooling, or waiting for the room to warm up
    if (state.mode === "fresh") {
        if (place.cooling) {
            return "Cooling";
        }

        return "Idle";
    }

    // off
    return "Off";
}

/**
 * The color of what the unit of a room does: that of the flame while it
 * heats, of the snowflake while it cools, else muted.
 */
function unitColor(place) {
    // heating
    if (state.mode === "heat" && place.heating) {
        return HEAT_ON;
    }

    // cooling
    if (state.mode === "fresh" && place.cooling) {
        return FRESH_ON;
    }

    // idle or off
    return palette.muted;
}

/**
 * What the unit of a room aims at: its setpoint, or with eco a little lower
 * when it heats and a little higher when it cools.
 */
function aimOf(place) {
    // without eco: the setpoint itself
    if (!state.eco) {
        return place.setpoint;
    }

    // eco while cooling: a little higher
    if (state.mode === "fresh") {
        return place.setpoint + state.ecoOffset;
    }

    // eco while heating (or off): a little lower
    return place.setpoint - state.ecoOffset;
}

/**
 * A temperature (°C) as shown: in the units chosen, 'decimals' digits after
 * the point.
 */
function shown(celsius, decimals = 0) {
    let value = celsius;
    if (state.fahrenheit) {
        value = celsius * 9 / 5 + 32;
    }

    return `${value.toFixed(decimals)}°`;
}

/**
 * A difference of temperature (°C) as shown, in the units chosen.
 */
function shownDifference(celsius) {
    let value = celsius;
    if (state.fahrenheit) {
        value = celsius * 9 / 5;
    }

    return `${Math.round(value)}°`;
}

/**
 * "06:30" from minutes after midnight.
 */
function clock(minutesOfDay) {
    const hours = Math.floor(minutesOfDay / 60);
    return `${twoDigits(hours)}:${twoDigits(minutesOfDay % 60)}`;
}

// ### The header: the room's name and arrows, or the page's title #############

class Header extends Component {
    /**
     * True on the pages of a room: they show its name, and arrows to change
     * the room.
     */
    #showsRoom() {
        return state.tab === TAB_TEMP || state.tab === TAB_SCHEDULE || state.tab === TAB_HISTORY;
    }

    /**
     * A finger on an arrow is taken, on the pages of a room.
     */
    onPointerDown(event) {
        // finger taken on an arrow, on the pages of a room only
        const onLeftArrow = event.offsetX < ARROW_TOUCH_WIDTH;
        const onRightArrow = event.offsetX > this.box.width - ARROW_TOUCH_WIDTH;
        return this.#showsRoom() && (onLeftArrow || onRightArrow);
    }

    /**
     * The finger lifted: the previous room (left half) or the next one.
     */
    onPointerUp(event) {
        let step = 1;
        if (event.offsetX < this.box.width / 2) {
            step = -1;
        }

        // the room before or after, round the list
        state.roomIndex = (state.roomIndex + step + rooms.length) % rooms.length;
        showRoom();
    }

    /**
     * The room's name between its arrows and a dot per room, or the page's
     * title.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cx = box.x + box.width / 2;

        // another page: its title only
        if (!this.#showsRoom()) {
            drawCentered(display, TABS[state.tab].title, FONT_TITLE, cx, box.y + PAGE_TITLE_Y, palette.text);
            return;
        }

        // the room's name between its arrows
        const nameY = box.y + ROOM_NAME_Y;
        drawCentered(display, currentRoom().name, FONT_TITLE, cx, nameY, palette.text);
        drawIcon(display, ICON.left, ICONS_SMALL, box.x + ARROW_INSET, nameY, palette.muted);
        drawIcon(display, ICON.right, ICONS_SMALL, box.x + box.width - ARROW_INSET, nameY, palette.muted);

        // where the first dot goes, so that the dots are centered
        const firstX = cx - (rooms.length - 1) * DOT_SPACING / 2;

        // a dot per room, the one shown in the accent color
        for (let i = 0; i < rooms.length; i++) {
            let color = palette.line;
            if (i === state.roomIndex) {
                color = palette.accent;
            }

            // the dot
            display.disc(firstX + i * DOT_SPACING, box.y + DOTS_Y, DOT_RADIUS, color);
        }
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: HEADER_HEIGHT };
    }
}

// the header, at the top of every page
const header = new Header();

// ### The dial: a knob inside a ring, turned by the finger ####################

/**
 * Where a temperature is on the dial: 0 at its start, 1 at its end.
 */
function dialPosition(temperature) {
    const position = (temperature - DIAL_LOW) / (DIAL_HIGH - DIAL_LOW);
    return clamp(position, 0, 1);
}

/**
 * An angle (degrees) brought between 0 and 360.
 */
function normalizedAngle(angle) {
    let normalized = angle % 360;
    if (normalized < 0) {
        normalized += 360;
    }

    return normalized;
}

class Dial extends Component {
    /**
     * Its geometry: the center, the radius of the ring and of the knob.
     */
    #geometry() {
        const box = this.box;
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const ring = Math.floor(Math.min(box.width, box.height) / 2) - RING_MARGIN;
        const knob = ring - RING_THICKNESS - KNOB_GAP;
        return { cx, cy, ring, knob };
    }

    /**
     * The center of the knob's dot for a setpoint.
     */
    #markAt(setpoint) {
        const { cx, cy, knob } = this.#geometry();
        const degrees = DIAL_START + DIAL_SWEEP * dialPosition(setpoint);
        const radians = degrees * Math.PI / 180;
        const reach = knob - MARK_INSET;
        const x = cx + Math.round(reach * Math.sin(radians));
        const y = cy - Math.round(reach * Math.cos(radians));
        return { x, y };
    }

    /**
     * The rectangle of the setpoint's digits.
     */
    #valueArea() {
        const { cx, cy } = this.#geometry();
        return { x: cx - 90, y: cy - 44, width: 180, height: 70 };
    }

    /**
     * The setpoint moved from 'before': its dot drawn again where it was and
     * where it is, and the digits.
     */
    setpointMoved(before) {
        const around = MARK_RADIUS + 3;

        // the dot drawn again where it was and where it is
        for (const setpoint of [before, currentRoom().setpoint]) {
            const { x, y } = this.#markAt(setpoint);
            this.invalidate({ x: x - around, y: y - around, width: 2 * around, height: 2 * around });
        }

        // the digits
        this.invalidate(this.#valueArea());
    }

    /**
     * A new reading, or the unit changed: the two lines under the digits
     * (the reading, what the unit does) drawn again.
     */
    readingChanged() {
        const { cx, cy } = this.#geometry();
        this.invalidate({ x: cx - 70, y: cy + 34, width: 140, height: 54 });
    }

    /**
     * A finger on the knob or the ring is taken: the setpoint follows it.
     */
    onPointerDown(event) {
        // too far from the ring: not for the dial
        const { cx, cy, ring } = this.#geometry();
        const distance = Math.hypot(event.clientX - cx, event.clientY - cy);
        if (distance > ring + GRAB_MARGIN) {
            return false;
        }

        // finger taken: the setpoint goes under it at once
        this.#follow(event);
        return true;
    }

    /**
     * The finger moves: the setpoint follows it.
     */
    onPointerMove(event) {
        this.#follow(event);
    }

    /**
     * The setpoint under the finger: from its angle around the center, in
     * whole degrees; in the opening at the bottom, the nearer end.
     */
    #follow(event) {
        // the finger's angle, from the start of the dial
        const { cx, cy } = this.#geometry();
        const angle = Math.atan2(event.clientX - cx, cy - event.clientY) * 180 / Math.PI;
        let along = normalizedAngle(angle - DIAL_START);

        // in the opening at the bottom: the nearer end
        if (along > DIAL_SWEEP) {
            const pastEnd = along - DIAL_SWEEP;
            const beforeStart = 360 - along;
            if (pastEnd < beforeStart) {
                along = DIAL_SWEEP;
            } else {
                along = 0;
            }
        }

        // the setpoint there, in whole degrees, within those allowed; the
        // same as before: nothing to draw again
        const temperature = DIAL_LOW + (DIAL_HIGH - DIAL_LOW) * along / DIAL_SWEEP;
        const setpoint = clamp(Math.round(temperature), LOWEST_SETPOINT, HIGHEST_SETPOINT);
        const place = currentRoom();
        if (setpoint === place.setpoint) {
            return;
        }

        // the new setpoint, its dot and digits drawn again
        const before = place.setpoint;
        place.setpoint = setpoint;
        this.setpointMoved(before);
    }

    /**
     * The ring, the knob and its dot, the setpoint, the reading and what the
     * unit does.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const { cx, cy, ring, knob } = this.#geometry();
        const dialEnd = DIAL_START + DIAL_SWEEP;

        // the ring: pieces of its colors, each a little over the next one
        for (let angle = DIAL_START; angle < dialEnd; angle += RING_PIECE) {
            const end = Math.min(dialEnd, angle + RING_PIECE + RING_PIECE_OVERLAP);
            const color = ringColor((angle - DIAL_START) / DIAL_SWEEP);
            display.arc(cx, cy, ring, angle, end, RING_THICKNESS, color);
        }

        // the knob: its face lit from above (discs smaller, higher and
        // lighter, so that its lowest edge is the darkest), a circle around it
        for (let i = 0; i < KNOB_STEPS; i++) {
            const rise = Math.round(i * KNOB_STEP_RISE);
            const shrink = Math.round(i * KNOB_STEP_SHRINK);
            const color = blend(palette.knobLow, palette.knobHigh, i / (KNOB_STEPS - 1));
            display.disc(cx, cy + 2 - rise, knob - shrink, color);
        }

        // the circle around the knob
        display.circle(cx, cy, knob, 2, palette.knobOutline);

        // the setpoint: a dot of the ring's color, near the knob's edge
        const place = currentRoom();
        const mark = this.#markAt(place.setpoint);
        display.disc(mark.x, mark.y, MARK_RADIUS, ringColor(dialPosition(place.setpoint)));

        // the setpoint in large digits (whole degrees), the reading under
        // them (to a tenth)
        drawCentered(display, shown(place.setpoint), FONT_VALUE, cx, cy + VALUE_Y, palette.value);
        drawCentered(display, `Now ${shown(place.temperature, 1)}`, FONT_SMALL, cx, cy + READING_Y, palette.muted);

        // under the reading, what the unit does, in the color of its mode
        drawCentered(display, unitText(place), FONT_SMALL, cx, cy + UNIT_Y, unitColor(place));
    }

    /**
     * Its size: a square.
     */
    measureContent() {
        return { width: DIAL_SIZE, height: DIAL_SIZE };
    }
}

// the dial, filling the space between the header and the modes
const dial = new Dial({ style: { flex: 1, touchAction: "none" } });

// ### The modes: heat / fresh / off, and eco ##################################

class Modes extends Component {
    /**
     * Any finger on it is taken.
     */
    onPointerDown(event) {
        // finger taken
        return true;
    }

    /**
     * The finger lifted on the left half: the next mode; on the right half:
     * eco on or off.
     */
    onPointerUp(event) {
        const isLeft = event.offsetX < this.box.width / 2;
        if (isLeft) {
            nextMode();
        } else {
            state.eco = !state.eco;
            ecoSwitch.checked = state.eco;
        }

        // drawn again
        this.invalidate();
    }

    /**
     * A line above, one between; the mode's icon on the left, eco's on the
     * right.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;

        // a line above, one between
        display.fillRect(box.x + LINE_INSET, box.y, box.width - 2 * LINE_INSET, 1, palette.line);
        display.fillRect(cx, box.y + DIVIDER_INSET, 1, box.height - 2 * DIVIDER_INSET, palette.line);

        // the mode: the flame in the heat color, the snowflake in the fresh color,
        // or a muted flame when off
        const modeX = cx - MODE_ICON_OFFSET;
        if (state.mode === "fresh") {
            drawIcon(display, ICON.snowflake, ICONS_LARGE, modeX, cy, FRESH_ON);
        } else if (state.mode === "heat") {
            drawIcon(display, ICON.flame, ICONS_LARGE, modeX, cy, HEAT_ON);
        } else {
            drawIcon(display, ICON.flame, ICONS_LARGE, modeX, cy, palette.muted);
        }

        // eco: the leaf in the eco color when on, else muted
        let ecoColor = palette.muted;
        if (state.eco) {
            ecoColor = ECO_ON;
        }

        // the leaf
        drawIcon(display, ICON.leaf, ICONS_LARGE, cx + MODE_ICON_OFFSET, cy, ecoColor);
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: MODES_HEIGHT };
    }
}

// the Temp page: the dial over the modes
const modes = new Modes();
const temperaturePage = new VBox({ style: { flex: 1 }, children: [dial, modes] });

// ### History: the last 24 hours as a curve ###################################

/**
 * The lowest, the highest and the mean of some readings.
 */
function summaryOf(readings) {
    let lowest = Infinity;
    let highest = -Infinity;
    let total = 0;

    // one pass over the readings
    for (const reading of readings) {
        lowest = Math.min(lowest, reading);
        highest = Math.max(highest, reading);
        total += reading;
    }

    return { lowest, highest, mean: total / readings.length };
}

/**
 * The y in the plot of the history of a temperature (°C).
 */
function plotY(plot, celsius) {
    const fromTop = (HISTORY_HIGH - celsius) * (plot.height - 1) / (HISTORY_HIGH - HISTORY_LOW);
    return plot.y + Math.round(fromTop);
}

class History extends Component {
    /**
     * The title, the grid, the setpoint line, the curve of the readings, the
     * hours, then the lowest, mean and highest readings.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const place = currentRoom();
        const readings = place.history;

        // what it shows
        drawLeft(display, "Last 24 hours", FONT_SMALL, box.x + 20, box.y + 14, palette.muted);

        // the plot
        const plot = {
            x: box.x + PLOT_LEFT,
            y: box.y + PLOT_TOP,
            width: box.width - PLOT_LEFT - PLOT_RIGHT,
            height: box.height - PLOT_TOP - PLOT_BOTTOM,
        };

        // its bottom: the hours and the figures go under it
        const plotBottom = plot.y + plot.height;

        // the grid: a line every 10 degrees, with its label
        for (let degree = HISTORY_LOW; degree <= HISTORY_HIGH; degree += HISTORY_GRID) {
            const y = plotY(plot, degree);
            display.fillRect(plot.x, y, plot.width, 1, palette.grid);
            drawRight(display, shown(degree), FONT_TINY, plot.x - 8, y, palette.muted);
        }

        // the setpoint, dashed
        const setpointY = plotY(plot, place.setpoint);

        // a dash at a time
        for (let x = plot.x; x < plot.x + plot.width; x += SETPOINT_DASH_STEP) {
            display.fillRect(x, setpointY - 1, SETPOINT_DASH, 2, palette.accent);
        }

        // the readings, the newest on the right: the area under them, then
        // their line
        if (readings.length >= 2) {
            const spacing = (plot.width - 1) / (HISTORY_POINTS - 1);
            const firstSlot = HISTORY_POINTS - readings.length;

            // each reading: its point of the curve, and the area under it
            for (let i = 0; i < readings.length; i++) {
                const x = plot.x + Math.round((firstSlot + i) * spacing);
                const y = plotY(plot, readings[i]);
                curvePoints[2 * i] = x;
                curvePoints[2 * i + 1] = y;

                // the area under the curve, from the previous point to this one
                if (i > 0) {
                    const previousX = curvePoints[2 * (i - 1)];
                    display.fillRect(previousX, y, x - previousX, plotBottom - y, palette.accentSoft);
                }
            }

            // the line through the points
            display.polyline(curvePoints, palette.accent, readings.length);
        }

        // the time: a mark every 6 hours, now on the right
        for (const mark of HOUR_MARKS) {
            const x = plot.x + Math.round(mark.where * (plot.width - 1));
            display.fillRect(x, plotBottom, 1, 4, palette.line);
            drawCentered(display, mark.text, FONT_TINY, x, plotBottom + 14, palette.muted);
        }

        // no reading yet: no figures
        if (readings.length === 0) {
            return;
        }

        // the lowest, mean and highest readings
        const summary = summaryOf(readings);
        const columns = [
            { label: "Lowest", value: summary.lowest },
            { label: "Mean", value: summary.mean },
            { label: "Highest", value: summary.highest },
        ];

        const columnWidth = box.width / columns.length;
        const labelY = plotBottom + 50;

        // a column for each: its label, its value under it
        for (let i = 0; i < columns.length; i++) {
            const column = columns[i];
            const cx = box.x + Math.round(columnWidth * (i + 0.5));
            drawCentered(display, column.label, FONT_TINY, cx, labelY, palette.muted);
            drawCentered(display, shown(column.value, 1), FONT_TITLE, cx, labelY + 26, palette.text);
        }
    }
}

// the History page
const history = new History({ style: { flex: 1 } });

// ### Info: the room, its unit, the board #####################################

/**
 * A duration in ms as "1 h 02 min" or "3 min 05 s".
 */
function duration(ms) {
    const seconds = Math.floor(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutesPast = Math.floor(seconds / 60) % 60;

    // an hour or more: hours and minutes
    if (hours > 0) {
        return `${hours} h ${twoDigits(minutesPast)} min`;
    }

    // less: minutes and seconds
    return `${minutesPast} min ${twoDigits(seconds % 60)} s`;
}

/**
 * A number of bytes in kilobytes, as "12 KB".
 */
function kilobytes(bytes) {
    return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Eco in words: "off", or "on (-2°)" with how it moves the setpoint.
 */
function ecoInfo() {
    // off
    if (!state.eco) {
        return "off";
    }

    // on: higher while cooling, lower while heating
    let sign = "-";
    if (state.mode === "fresh") {
        sign = "+";
    }

    return `on (${sign}${shownDifference(state.ecoOffset)})`;
}

class Info extends Component {
    /**
     * The rows: { label, value }.
     */
    #rows() {
        const place = currentRoom();
        const status = memory();
        const jsLoad = Math.round(load().js * 100);

        return [
            { label: "Room", value: place.name },
            { label: "Temperature", value: shown(place.temperature, 1) },
            { label: "Setpoint", value: shown(place.setpoint) },
            { label: "Unit", value: unitText(place) },
            { label: "Eco", value: ecoInfo() },
            { label: "Firmware", value: `qjsx ${process.versions.qjsx}` },
            { label: "Chip", value: process.platform },
            { label: "Running for", value: duration(Date.now() - startedAt) },
            { label: "JS heap", value: kilobytes(status.jsHeap) },
            { label: "JS load", value: `${jsLoad} %` },
        ];
    }

    /**
     * The rows, a label on the left, its value on the right, a line between.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const rows = this.#rows();
        const rowHeight = Math.floor(box.height / rows.length);

        // each row
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const top = box.y + i * rowHeight;
            const cy = top + rowHeight / 2;
            drawLeft(display, row.label, FONT_SMALL, box.x + 20, cy, palette.muted);
            drawRight(display, row.value, FONT_SMALL, box.x + box.width - 20, cy, palette.text);

            // a line above every row but the first
            if (i > 0) {
                display.fillRect(box.x + 20, top, box.width - 40, 1, palette.grid);
            }
        }
    }
}

// the Info page
const info = new Info({ style: { flex: 1 } });

// ### Settings: controls of stdlib/ui #########################################

/**
 * The text under the eco switch.
 */
function ecoText() {
    return `Eco moves the setpoint by ${shownDifference(state.ecoOffset)}`;
}

/**
 * The next mode (heat, fresh, off, heat...), shown on the Temp page and in
 * Settings.
 */
function nextMode() {
    const next = (MODES.indexOf(state.mode) + 1) % MODES.length;
    state.mode = MODES[next];
    modeButton.text = MODE_NAMES[state.mode];
    modes.invalidate();
    dial.readingChanged();
}

// the mode: its name on a button, each tap the next one (as its icon on the
// Temp page)
const modeButton = new Button({
    text: MODE_NAMES[state.mode],
    className: "secondary",
    style: { width: 96 },
    onClick: () => {
        nextMode();
    },
});

// its row: a label, the button on the right
const modeRow = new HBox({
    style: { alignItems: "center", gap: 8 },
    children: [new Label({ text: "Mode", style: { flex: 1 } }), modeButton],
});

// eco on or off, and how far it moves the setpoint
const ecoSwitch = new Switch({
    text: "Eco mode",
    checked: state.eco,
    onChange: on => {
        state.eco = on;
        modes.invalidate();
    },
});

// the text under the switch
const ecoLabel = new Label({ text: ecoText(), style: { color: "muted" } });

// how far eco moves the setpoint: 1 to 4 °C
const ecoSlider = new Slider({
    min: 1, max: 4, step: 1, value: state.ecoOffset,
    onInput: value => {
        state.ecoOffset = value;
        ecoLabel.text = ecoText();
    },
});

// °C or °F
const unitsSwitch = new Switch({
    text: "Fahrenheit (°F)",
    checked: state.fahrenheit,
    onChange: on => {
        state.fahrenheit = on;
        ecoLabel.text = ecoText();
        showSchedule();
    },
});

// light or dark
const darkSwitch = new Switch({
    text: "Dark mode",
    checked: state.dark,
    onChange: on => {
        state.dark = on;

        // once the Ui has handled this touch: a new Ui with the other theme
        setTimeout(() => {
            applyTheme();
        }, 0);
    },
});

// the backlight, on the right of its label
const brightnessSlider = new Slider({
    min: 10, max: 100, step: 5, value: 100,
    style: { flex: 1 },
    onInput: value => {
        lcd.backlight(value / 100);
    },
});

// its label
const brightnessLabel = new Label({ text: "Brightness", style: { color: "muted" } });

// ### The calibration of the touch panel ######################################

/**
 * A number rounded to three decimals.
 */
function threeDecimals(value) {
    return Math.round(value * 1000) / 1000;
}

/**
 * A page of its own: the calibration removed, then one target at a time; the
 * finger on it is averaged from its press to its lift; after the four, the
 * correction of each axis from its two sides, applied for the session and
 * printed as the board's description takes it.
 */
class Calibration extends Component {
    #index = 0;                     // the target shown
    #reported = [];                 // the averaged point reported for each target done
    #sumX = 0;                      // the sum of the finger's x on this target
    #sumY = 0;                      // the sum of its y
    #samples = 0;                   // how many points were added up
    #message = "";                  // shown after a failed try

    /**
     * A finger on the screen: a new average starts.
     */
    onPointerDown(event) {
        // finger taken: a new average from this point
        this.#sumX = 0;
        this.#sumY = 0;
        this.#samples = 0;
        this.#add(event);
        return true;
    }

    /**
     * The finger moves: its point added to the average.
     */
    onPointerMove(event) {
        this.#add(event);
    }

    /**
     * The finger lifted: this target is done; after the last one, the
     * result.
     */
    onPointerUp(event) {
        const averageX = this.#sumX / this.#samples;
        const averageY = this.#sumY / this.#samples;
        this.#reported.push({ x: averageX, y: averageY });
        this.#index++;

        // after the last target: the result
        if (this.#index === CALIBRATION_TARGETS.length) {
            this.#finish();
        }

        // drawn again
        this.invalidate();
    }

    /**
     * Adds the finger's point to the average.
     */
    #add(event) {
        this.#sumX += event.clientX;
        this.#sumY += event.clientY;
        this.#samples++;
    }

    /**
     * Each axis from its two sides: where the targets are against the points
     * reported there (left and right for x, top and bottom for y). A scale
     * far from 1 is a bad try: everything again.
     */
    #finish() {
        // where the panel reported each side (the mean of its two targets)
        const reported = this.#reported;
        const left = (reported[0].x + reported[3].x) / 2;
        const right = (reported[1].x + reported[2].x) / 2;
        const top = (reported[0].y + reported[1].y) / 2;
        const bottom = (reported[2].y + reported[3].y) / 2;

        // the scale of each axis; far from 1: a bad try, everything again from
        // the first target
        const scaleX = (TARGET_RIGHT - TARGET_LEFT) / (right - left);
        const scaleY = (TARGET_BOTTOM - TARGET_TOP) / (bottom - top);
        const isScaleXSensible = scaleX > SCALE_LOWEST && scaleX < SCALE_HIGHEST;
        const isScaleYSensible = scaleY > SCALE_LOWEST && scaleY < SCALE_HIGHEST;
        if (!isScaleXSensible || !isScaleYSensible) {
            this.#message = "Not right: again, the center of each target";
            this.#index = 0;
            this.#reported = [];
            return;
        }

        // the correction of each axis, rounded
        const calibration = {
            scaleX: threeDecimals(scaleX),
            offsetX: threeDecimals(TARGET_LEFT - left * scaleX),
            scaleY: threeDecimals(scaleY),
            offsetY: threeDecimals(TARGET_TOP - top * scaleY),
        };

        // applied for the session, printed for the board's description, then back to Settings
        touch.calibration = calibration;
        console.log(`"calibration": ${JSON.stringify(calibration)}`);
        calibrationLabel.text = calibrationText();
        ui.pop();
    }

    /**
     * The target to touch, what to do, and the message of a failed try.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        display.fillRect(box.x, box.y, box.width, box.height, palette.background);

        // every target done: nothing left to draw over the background
        if (this.#index >= CALIBRATION_TARGETS.length) {
            return;
        }

        // the target: a circle, a dot and a cross
        const { x, y } = CALIBRATION_TARGETS[this.#index];
        display.circle(x, y, 14, 2, palette.accent);
        display.disc(x, y, 3, palette.accent);
        display.fillRect(x - 22, y, 45, 1, palette.accent);
        display.fillRect(x, y - 22, 1, 45, palette.accent);

        // what to do
        const cx = box.x + box.width / 2;
        const step = `${this.#index + 1} / ${CALIBRATION_TARGETS.length}`;
        drawCentered(display, "Touch the center of the target", FONT_SMALL, cx, 220, palette.text);
        drawCentered(display, step, FONT_TITLE, cx, 256, palette.muted);
        if (this.#message !== "") {
            drawCentered(display, this.#message, FONT_TINY, cx, 290, palette.warning);
        }
    }
}

/**
 * What the settings say of the calibration.
 */
function calibrationText() {
    // none: the panel's points are used as they are
    const calibration = touch.calibration;
    if (calibration === null) {
        return "Touch: not calibrated";
    }

    // its scale and offset on each axis
    const { scaleX, offsetX, scaleY, offsetY } = calibration;
    return `x ${scaleX.toFixed(2)} ${offsetX.toFixed(0)}, y ${scaleY.toFixed(2)} ${offsetY.toFixed(0)}`;
}

// in Settings: what the calibration is, and a button to do it again
const calibrationLabel = new Label({ text: calibrationText(), style: { flex: 1, color: "muted" } });

// the panel's own points while the calibration is done again
const calibrateButton = new Button({
    text: "Calibrate",
    className: "secondary",
    onClick: () => {
        touch.calibration = null;
        ui.push(() => {
            return new Calibration();
        });
    },
});

// the Settings page
const settingsPage = new VBox({
    style: { flex: 1, padding: [8, 20], gap: 2 },
    children: [
        modeRow,
        ecoSwitch,
        ecoLabel,
        ecoSlider,
        unitsSwitch,
        darkSwitch,
        new HBox({ style: { alignItems: "center", gap: 8 }, children: [brightnessLabel, brightnessSlider] }),
        new HBox({ style: { alignItems: "center", gap: 8 }, children: [calibrationLabel, calibrateButton] }),
    ],
});

// ### Schedule: four periods a day for each room ##############################

/**
 * The periods shown, of the room shown: those of the day chosen, or of the
 * last one chosen when "All" is.
 */
function periods() {
    return currentRoom().week[state.dayShown];
}

class DayPicker extends Component {
    /**
     * Any finger on it is taken.
     */
    onPointerDown(event) {
        // finger taken
        return true;
    }

    /**
     * The finger lifted: the day under it is chosen; "All" keeps the periods
     * of the last day shown.
     */
    onPointerUp(event) {
        const count = DAY_CHOICES.length;
        const usedWidth = this.box.width - 2 * DAY_PICKER_MARGIN;
        const slot = Math.floor((event.offsetX - DAY_PICKER_MARGIN) * count / usedWidth);
        state.day = clamp(slot, 0, count - 1);

        // a day: its periods shown; "All" keeps those shown
        if (state.day !== ALL_DAYS) {
            state.dayShown = state.day;
        }

        // the schedule drawn again
        showSchedule();
    }

    /**
     * The days of the week then "All": the one chosen in the accent color and
     * underlined, today in the color of the text, the others muted.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const slot = (box.width - 2 * DAY_PICKER_MARGIN) / DAY_CHOICES.length;
        const cy = box.y + box.height / 2;

        // each day, then "All"
        for (let i = 0; i < DAY_CHOICES.length; i++) {
            const cx = box.x + DAY_PICKER_MARGIN + Math.round(slot * (i + 0.5));
            const isChosen = i === state.day;
            const isToday = i === TODAY;

            // the chosen day: in the accent color and underlined
            if (isChosen) {
                drawCentered(display, DAY_CHOICES[i], FONT_TINY, cx, cy, palette.accent);
                display.fillRect(cx - 8, cy + 11, 16, 2, palette.accent);
                continue;
            }

            // today: in the color of the text; another day: muted
            if (isToday) {
                drawCentered(display, DAY_CHOICES[i], FONT_TINY, cx, cy, palette.text);
            } else {
                drawCentered(display, DAY_CHOICES[i], FONT_TINY, cx, cy, palette.muted);
            }
        }
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: DAY_PICKER_HEIGHT };
    }
}

/**
 * The color of a period's temperature: the ring's colors spread over 17 to
 * 22 °C (over the whole dial, 18 and 21 °C would get almost the same color).
 */
function periodColor(celsius) {
    const position = (celsius - PERIOD_COLOR_LOW) / (PERIOD_COLOR_HIGH - PERIOD_COLOR_LOW);
    return ringColor(clamp(position, 0, 1));
}

/**
 * The x on the bar of the day of a time (minutes after midnight).
 */
function barX(bar, minutesOfDay) {
    const fromLeft = minutesOfDay * bar.width / minutes(24);
    return bar.x + Math.round(fromLeft);
}

class DayBar extends Component {
    /**
     * The day as a bar from 00:00 to 24:00, each period in the color of its
     * temperature, the hours under it, and now, today.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const bar = { x: box.x + 20, y: box.y + 6, width: box.width - 40, height: 22 };
        const barRight = bar.x + bar.width;
        const barBottom = bar.y + bar.height;
        const day = periods();

        // before the first period: the night that began the evening before
        const night = day[day.length - 1];
        const firstStart = barX(bar, day[0].start);
        display.fillRect(bar.x, bar.y, firstStart - bar.x, bar.height, periodColor(night.temperature));

        // each period, until the next one starts (the last until midnight)
        for (let i = 0; i < day.length; i++) {
            const from = barX(bar, day[i].start);
            let to = barRight;
            if (i + 1 < day.length) {
                to = barX(bar, day[i + 1].start);
            }

            // the period
            display.fillRect(from, bar.y, to - from, bar.height, periodColor(day[i].temperature));
        }

        // the hours under it
        for (let hour = 0; hour <= 24; hour += 6) {
            const x = barX(bar, minutes(hour));
            display.fillRect(x, barBottom, 1, 4, palette.line);
            drawCentered(display, `${hour}h`, FONT_TINY, x, barBottom + 14, palette.muted);
        }

        // now, today
        if (state.day === TODAY) {
            const x = barX(bar, NOW_MINUTES);
            display.fillRect(x - 1, bar.y - 4, 3, bar.height + 8, palette.text);
        }
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: DAY_BAR_HEIGHT };
    }
}

/**
 * The temperature of period 'index' changed by 'step' degrees (the night may
 * go below the lowest setpoint); with "All", the same temperature given to
 * this period of every day.
 */
function changePeriod(index, step) {
    // the new temperature, within what is allowed
    const period = periods()[index];
    const lowest = LOWEST_SETPOINT - NIGHT_SETBACK;
    const changed = clamp(period.temperature + step, lowest, HIGHEST_SETPOINT);

    // the day shown, or every day with "All"
    let days = [periods()];
    if (state.day === ALL_DAYS) {
        days = currentRoom().week;
    }

    // the new temperature given to the period of each of those days
    for (const day of days) {
        day[index].temperature = changed;
    }

    // the schedule drawn again
    showSchedule();
}

/**
 * The row of one period: its start, its name, its temperature between - and
 * +. Returns the row and its three labels, whose texts are set later.
 */
function makePeriodRow(index) {
    // its three labels, empty for now
    const start = new Label({ text: "", style: { width: 52, color: "muted" } });
    const name = new Label({ text: "", style: { flex: 1 } });
    const temperature = new Label({ text: "", style: { width: 56, textAlign: "center", font: "title" } });

    // -: a degree less
    const minus = new Button({
        icon: "minus",
        className: "round secondary",
        onClick: () => {
            changePeriod(index, -1);
        },
    });

    // +: a degree more
    const plus = new Button({
        icon: "plus",
        className: "round",
        onClick: () => {
            changePeriod(index, 1);
        },
    });

    // the row: start, name, -, temperature, +
    const row = new HBox({
        style: { alignItems: "center", gap: 6, height: 52 },
        children: [start, name, minus, temperature, plus],
    });

    return { row, start, name, temperature };
}

// the days and the bar of the day
const dayPicker = new DayPicker();
const dayBar = new DayBar();

// the day picker, the bar, then a row per period
const periodRows = [];
const scheduleChildren = [];
scheduleChildren.push(dayPicker);
scheduleChildren.push(dayBar);

// a row for each of the four periods
for (let index = 0; index < 4; index++) {
    const period = makePeriodRow(index);
    periodRows.push(period);
    scheduleChildren.push(period.row);
}

// the Schedule page
const schedulePage = new VBox({
    style: { flex: 1, padding: [0, 20], gap: 2 },
    children: scheduleChildren,
});

/**
 * The schedule shown again: the days, the bar, the texts of the periods.
 */
function showSchedule() {
    const day = periods();

    // the texts of the periods
    for (let i = 0; i < periodRows.length; i++) {
        periodRows[i].start.text = clock(day[i].start);
        periodRows[i].name.text = day[i].name;
        periodRows[i].temperature.text = shown(day[i].temperature);
    }

    // the days and the bar drawn again
    dayPicker.invalidate();
    dayBar.invalidate();
}

// filled at the start
showSchedule();

// ### The tab bar #############################################################

class TabBar extends Component {
    /**
     * Any finger on it is taken.
     */
    onPointerDown(event) {
        // finger taken
        return true;
    }

    /**
     * The finger lifted: the page of the tab under it is shown.
     */
    onPointerUp(event) {
        const slot = Math.floor(event.offsetX * TABS.length / this.box.width);
        showTab(clamp(slot, 0, TABS.length - 1));
    }

    /**
     * Each tab, its icon over its label; the chosen one in the accent color, on
     * a soft accent background.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.box;
        const slot = box.width / TABS.length;

        // the bar and the line above it
        display.fillRect(box.x, box.y, box.width, box.height, palette.bar);
        display.fillRect(box.x, box.y, box.width, 1, palette.line);

        // each tab
        for (let i = 0; i < TABS.length; i++) {
            const left = box.x + Math.round(i * slot);
            const cx = left + Math.round(slot / 2);
            const isChosen = i === state.tab;

            // the chosen tab: its background
            let color = palette.muted;
            if (isChosen) {
                display.fillRect(left, box.y + 1, Math.round(slot), box.height - 1, palette.accentSoft);
                color = palette.accent;
            }

            // its icon over its label
            drawIcon(display, TABS[i].icon, ICONS_SMALL, cx, box.y + TAB_ICON_Y, color);
            drawCentered(display, TABS[i].label, FONT_TINY, cx, box.y + TAB_LABEL_Y, color);
        }
    }

    /**
     * Its size: the width of the screen.
     */
    measureContent() {
        return { width: lcd.width, height: TAB_BAR_HEIGHT };
    }
}

// the tab bar, at the bottom of every page
const tabBar = new TabBar();

// ### The screen: the header, the page of the tab chosen, the tab bar #########

// the page of each tab, in the order of TABS
const pages = [temperaturePage, schedulePage, history, info, settingsPage];

// where the page of the tab chosen goes: one page at a time
const pageArea = new VBox({ style: { flex: 1 }, children: [pages[state.tab]] });

// the whole screen
const screen = new VBox({
    style: { backgroundColor: "background" },
    children: [header, pageArea, tabBar],
});

// shown
ui.show(screen);

/**
 * Shows the page of a tab instead of the one shown.
 */
function showTab(index) {
    pageArea.remove(pages[state.tab]);
    state.tab = index;
    pageArea.add(pages[index]);

    // the header (its title) and the tab bar drawn again
    header.invalidate();
    tabBar.invalidate();
}

/**
 * Another room was chosen: everything that shows the room drawn again.
 */
function showRoom() {
    showSchedule();
    header.invalidate();
    pageArea.invalidate();
}

/**
 * The theme chosen (state.dark) applied: the palette of the demo, then a new
 * Ui with the theme of stdlib/ui (a Ui fixes the colors of its theme when it
 * starts), the same screen shown on it, drawn whole in the new colors.
 */
function applyTheme() {
    // the palette and the theme chosen
    let theme = lightTheme;
    palette = LIGHT;
    if (state.dark) {
        theme = darkTheme;
        palette = DARK;
    }

    // the old Ui stopped (the display and the touch are free again), a new
    // one with the theme, the same screen on it
    ui.close();
    ui = new Ui({ display: lcd, touch, theme });
    ui.show(screen);
}

// ### The thermostat at work: every second ####################################

/**
 * Whether the unit of a room heats or cools now. It starts when the reading
 * is HYSTERESIS away from its aim, and stops once it is HYSTERESIS past it,
 * so that it does not switch on and off at every small change.
 */
function decideUnit(place) {
    const aim = aimOf(place);
    const temperature = place.temperature;

    // heat mode: heat while too cold, until a little past the aim
    const isTooCold = temperature < aim - HYSTERESIS;
    const isStillWarming = place.heating && temperature < aim + HYSTERESIS;
    place.heating = state.mode === "heat" && (isTooCold || isStillWarming);

    // fresh mode: cool while too warm, until a little past the aim
    const isTooWarm = temperature > aim + HYSTERESIS;
    const isStillCooling = place.cooling && temperature > aim - HYSTERESIS;
    place.cooling = state.mode === "fresh" && (isTooWarm || isStillCooling);
}

/**
 * Keeps the reading of a room in its history: the newest point follows the
 * reading; every 10 minutes a new point starts and the oldest one is
 * dropped.
 */
function recordReading(place, startsNewPoint) {
    const newest = place.history.length - 1;
    place.history[newest] = place.temperature;

    // every 10 minutes: a new point, the oldest one dropped
    if (startsNewPoint) {
        place.history.push(place.temperature);
        place.history.shift();
    }
}

/**
 * What the page shown displays of the readings, drawn again.
 */
function showReadings() {
    if (state.tab === TAB_TEMP) {
        dial.readingChanged();
    } else if (state.tab === TAB_HISTORY) {
        history.invalidate();
    } else if (state.tab === TAB_INFO) {
        info.invalidate();
    }
}

// each second: the units, the rooms, the histories, the page shown
setInterval(() => {
    // is it time for a new point of the histories?
    const startsNewPoint = Date.now() - lastPointAt >= HISTORY_STEP_MS;
    if (startsNewPoint) {
        lastPointAt = Date.now();
    }

    // each room: its unit decides, the room's temperature moves (simulated),
    // the reading is kept
    for (const place of rooms) {
        decideUnit(place);

        // the room's temperature moves (simulated)
        const unit = { heating: place.heating, cooling: place.cooling, aim: aimOf(place) };
        const isSummer = state.mode === "fresh";
        place.temperature = nextTemperature(place.temperature, unit, isSummer);

        // the reading kept in the history
        recordReading(place, startsNewPoint);
    }

    // what the page shown displays of the readings, drawn again
    showReadings();
}, 1000);
