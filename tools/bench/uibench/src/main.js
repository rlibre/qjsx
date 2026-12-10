/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Bench of stdlib/ui on the Open Nextion 3.5: a page of about 50 components
// like the thermostat's, and one change per image, as fast as the board goes
// (maxFps 1000, no touch panel). The case comes from case.js:
//   text:   a Label of the header gets a new value at each image
//   press:  a Button is pressed and released in turn (state :active)
//   scroll: a scrolling VBox moves 4 pixels at each image, back and forth
// Every 2 s it prints images a second, ms an image, the time show() takes,
// layouts an image and the JS load.
// In a measure build that counts the opcodes (global __opcodeStats, PC:
// premake5 ... --opcode-stats), it also counts them from 3 s to 13 s, then
// prints them with the number of images of that time.

import { Display } from "stdlib/display";
import { Ui, defaultTheme, Component, VBox, HBox, Label, Button, Switch, Checkbox, Slider } from "stdlib/ui";
import { load, memory } from "device/board";
import inter16 from "stdlib/fonts/inter16";
import inter24 from "stdlib/fonts/inter24";
import { CASE } from "./case.js";

// ### Constants ###############################################################

const REPORT_MS = 2000;                     // between two printed reports
const SCROLL_STEP = 4;                      // pixels a scroll image moves
const ROWS = 16;                            // rows of the scrolling part
const STATS_START_MS = 3000;                // opcodes counted from then (start-up left out)
const STATS_MS = 10000;                     // ... for so long

// ### The screen and the page #################################################

const lcd = new Display({
    type: "st7796", port: 2, sclk: 5, mosi: 1, cs: 2, dc: 3, backlight: 6,
    rotation: 0, commands: 2048,
});

const theme = defaultTheme({ fonts: { normal: inter16, title: inter24 }, dark: false });
const ui = new Ui({ display: lcd, theme, maxFps: 1000 });

// the header: a title and a value that changes
const value = new Label({ text: "21.5", className: "title" });

const header = new HBox({
    style: { padding: 8, gap: 8, alignItems: "center", backgroundColor: "surface" },
    children: [new Label({ text: "Living room", className: "title", style: { flex: 1 } }), value],
});

// a row of buttons
const pressed = new Button({ text: "Heat", onClick: () => {
    // nothing: the bench presses it
} });

const buttons = new HBox({
    style: { padding: 8, gap: 8 },
    children: [pressed, new Button({ text: "Cool" }), new Button({ text: "Off", className: "secondary" })],
});

// a slider and two toggles
const controls = new VBox({
    style: { padding: 8, gap: 4 },
    children: [
        new Slider({ min: 15, max: 30, value: 21 }),
        new Switch({ text: "Eco", checked: true }),
        new Checkbox({ text: "Away" }),
    ],
});

// the rows of the scrolling part
const rows = [];

for (let i = 0; i < ROWS; i++) {
    const row = new HBox({
        style: { padding: [0, 8], gap: 8, alignItems: "center", height: 44 },
        children: [new Label({ text: `Room ${i + 1}`, style: { flex: 1 } }), new Label({ text: `${19 + (i % 5)}.0`, className: "muted" }), new Switch({ checked: i % 2 === 0 })],
    });
    rows.push(row);
}

const list = new VBox({ style: { flex: 1, overflowY: "scroll" }, children: rows });

const page = new VBox({
    style: { backgroundColor: "background" },
    children: [header, buttons, controls, list],
});

// ### The measure #############################################################

let frames = 0;                             // images since the last report
let showMs = 0;                             // time spent in show() since then
let layoutsAtReport = 0;                    // ui._pass at the last report
let reportAt = Date.now();
let step = 0;                               // images since the start
let scrollDown = true;

/**
 * The change of the case, for the next image.
 */
function change() {
    step++;

    if (CASE === "text") {
        value.text = `${20 + (step % 9)}.${step % 10}`;
    } else if (CASE === "press") {
        const event = { target: pressed, offsetX: -1, offsetY: -1, clientX: -1, clientY: -1 };
        if (step % 2 === 1) {
            pressed.onPointerDown(event);
        } else {
            pressed.onPointerUp(event);
        }
    } else {
        const most = list._contentHeight - list._viewHeight;
        if (list.scrollY >= most) {
            scrollDown = false;
        }
        if (list.scrollY <= 0) {
            scrollDown = true;
        }
        list.scrollTo(0, list.scrollY + (scrollDown ? SCROLL_STEP : -SCROLL_STEP));
    }
}

/**
 * Prints the numbers since the last report, then starts counting again.
 */
function report() {
    const now = Date.now();
    const elapsed = now - reportAt;
    const layouts = ui._pass - layoutsAtReport;
    const perSecond = frames * 1000 / elapsed;
    const msPerImage = elapsed / Math.max(1, frames);
    const showPerImage = showMs / Math.max(1, frames);
    const jsLoad = Math.round(load().js * 100);
    const heap = memory().jsHeap;
    console.log(`${CASE}: ${perSecond.toFixed(1)} images/s, ${msPerImage.toFixed(1)} ms/image, show ${showPerImage.toFixed(1)} ms, layouts/image ${(layouts / Math.max(1, frames)).toFixed(2)}, JS ${jsLoad} %, heap ${heap}`);

    frames = 0;
    showMs = 0;
    layoutsAtReport = ui._pass;
    reportAt = now;
}

// the components of the page, and the measures of content made (each class's
// measureContent counted)
let components = 0;
let measures = 0;

function countComponents(component) {
    components++;
    for (const child of component.children) {
        countComponents(child);
    }
}

const COUNT_MEASURES = false;               // true: wraps the measureContent methods (a little slower)

for (const type of COUNT_MEASURES ? [Component, Label, Button, Switch, Checkbox, Slider] : []) {
    const own = type.prototype.measureContent;
    type.prototype.measureContent = function (...args) {
        if (type === this.constructor || !Object.hasOwn(this.constructor.prototype, "measureContent")) {
            measures++;
        }
        return own.apply(this, args);
    };
}

setInterval(() => {
    const layouts = Math.max(1, ui._pass);
    console.log(`${components} components, ${measures} measures in ${ui._pass} layouts: ${(measures / layouts).toFixed(0)} a layout`);
}, 5000);

// each image shown counts, then the next change is made
const realShow = lcd.show.bind(lcd);

lcd.show = async (areas) => {
    const start = Date.now();
    const isShown = await realShow(areas);
    showMs += Date.now() - start;
    frames++;
    change();
    return isShown;
};

setInterval(() => {
    report();
}, REPORT_MS);

// ### The opcodes executed (measure build only) ###############################

let stepAtStatsStart = 0;                   // images made before the counting

/**
 * Starts counting the opcodes, then reads them STATS_MS later.
 */
function startOpcodeStats() {
    stepAtStatsStart = step;
    __opcodeStats("start");
    setTimeout(printOpcodeStats, STATS_MS);
}

/**
 * Prints the opcodes counted, between two marker lines, with the images made
 * meanwhile (to give the counts by image).
 */
function printOpcodeStats() {
    const images = step - stepAtStatsStart;
    console.log(`STATS begin ${CASE} images ${images}`);
    console.log(__opcodeStats("read"));
    console.log("STATS end");
}

// only in a build that counts them
if (typeof __opcodeStats === "function") {
    setTimeout(startOpcodeStats, STATS_START_MS);
}

countComponents(page);
ui.show(page);
