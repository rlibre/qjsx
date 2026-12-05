/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of stdlib/scroll (lib/stdlib/src/scroll.js) with a display and a
// touch played in JS: what the view draws (clip, origin, indicator), a tap,
// a scroll that follows the finger from the threshold and stops at the
// edges, a control that keeps its finger, the moves made while the area is
// going out drawn once at the last position, a finger outside the area,
// the momentum after a fast finger (going on, slowing, stopped by an edge or
// by a finger put down, none after a slow one).
// The pixels of the clip are tested by tests/clip.test.js.
// Run with: bin/Release/qjsx run -A tests/scroll.test.js
import { ScrollView } from "stdlib/scroll";
import { check, equal, throws, report } from "./assert.js";

// A display that records the calls; show() is settled by the test (release()).
class FakeDisplay {
    calls = [];
    shows = 0;
    pending = [];

    setClip(...args) {
        this.calls.push(["clip", ...args]);
    }
    setOrigin(x, y) {
        this.calls.push(["origin", x, y]);
    }
    fillRoundRect(...args) {
        this.calls.push(["indicator", ...args]);
    }
    fillRect(...args) {
        this.calls.push(["fillRect", ...args]);
    }
    clear() {
        this.calls.push(["clear"]);
    }
    show(...area) {
        this.shows++;
        this.calls.push(["show", ...area]);
        return new Promise(resolve => this.pending.push(resolve));
    }
    // settles the shows waiting, then lets the view go on
    async release() {
        const waiting = this.pending;
        this.pending = [];
        for (const resolve of waiting) {
            resolve(true);
        }
        await null;
        await null;
    }
    // the calls of a kind since the last take
    take(kind) {
        const found = this.calls.filter(call => call[0] === kind);
        return found;
    }
    reset() {
        this.calls = [];
    }
}

// A touch with one finger, moved by the test.
class FakeTouch {
    count = 0;
    points = [{ id: 0, x: 0, y: 0 }];
    at(x, y) {
        this.count = 1;
        this.points[0].x = x;
        this.points[0].y = y;
        return this;
    }
    up() {
        this.count = 0;
        return this;
    }
}

// The area: 100 x 50 at (10, 20), over a content of 300 x 200; no momentum
// unless asked (the moves of these tests are not timed).
function makeView(handlers = {}) {
    const lcd = new FakeDisplay();
    const drawn = [];
    const view = new ScrollView(lcd, {
        x: 10, y: 20, width: 100, height: 50, contentWidth: 300, contentHeight: 200, momentum: false,
        draw(visible) {
            drawn.push(visible);
            lcd.fillRect(0, 0, 1, 1, 0);
        },
        ...handlers,
    });
    return { lcd, view, drawn, touch: new FakeTouch() };
}

// 1. the options
throws(() => new ScrollView(new FakeDisplay(), { x: 0, y: 0, width: 0, height: 10, draw() {} }), /RangeError/, "an empty area is a RangeError");
throws(() => new ScrollView(new FakeDisplay(), { x: 0, y: 0, width: 10, height: 10 }), /TypeError/, "no draw() is a TypeError");

// 2. refresh(): clip to the area, origin at its position, draw, origin back, clip lifted, show of the area
{
    const { lcd, view, drawn } = makeView();
    view.refresh();
    const kinds = lcd.calls.map(call => call[0]).join(" ");
    equal(kinds, "clip origin fillRect origin clip show", "refresh: clip, origin, the content, origin back, no clip, show");
    equal(JSON.stringify(lcd.calls[0]), JSON.stringify(["clip", 10, 20, 100, 50]), "the clip is the area");
    equal(JSON.stringify(lcd.calls[1]), JSON.stringify(["origin", 10, 20]), "the origin puts the content's top left at the area's");
    equal(JSON.stringify(lcd.calls[4]), JSON.stringify(["clip", null]), "the clip is lifted after");
    equal(JSON.stringify(lcd.calls[5]), JSON.stringify(["show", 10, 20, 100, 50]), "the area is shown");
    equal(JSON.stringify(drawn[0]), JSON.stringify({ left: 0, top: 0, right: 100, bottom: 50 }), "visible: the top left of the content");
    await lcd.release();
}

// 3. a finger outside the area is not the view's
{
    const { view, touch } = makeView();
    check(view.handleTouch(touch.at(5, 5)) === false, "a finger outside the area: false");
    check(view.handleTouch(touch.up()) === false, "and its lift: false");
}

// 4. a tap: put down and lifted without moving (less than the threshold),
// at the content's coordinates
{
    const taps = [];
    const { lcd, view, touch } = makeView({ tap: (x, y) => taps.push([x, y]) });
    check(view.handleTouch(touch.at(30, 40)) === true, "a finger in the area: true");
    view.handleTouch(touch.at(33, 43));
    view.handleTouch(touch.up());
    equal(JSON.stringify(taps), JSON.stringify([[20, 20]]), "a tap at the content's point where it was put down");
    equal(lcd.shows, 0, "a tap draws nothing");
}

// 5. a scroll: it starts at the threshold without jumping, follows the
// finger, shows the indicators, stops at the edges, hides them at the lift
{
    const taps = [];
    const { lcd, view, touch } = makeView({ tap: () => taps.push(1) });
    view.handleTouch(touch.at(80, 60));
    view.handleTouch(touch.at(80, 52));           // 8 pixels up: it scrolls from here
    equal(view.scrollY, 0, "at the threshold the content has not moved yet");
    view.handleTouch(touch.at(70, 32));           // 10 left, 20 up
    equal(view.scrollX, 10, "the content follows the finger (x)");
    equal(view.scrollY, 20, "the content follows the finger (y)");
    equal(lcd.take("indicator").length, 2, "while it scrolls: an indicator on the right and one at the bottom");
    await lcd.release();

    view.handleTouch(touch.at(500, 500));          // far down right: the content goes back up left, stopped at 0
    await lcd.release();
    equal(view.scrollX, 0, "stopped at the left edge");
    equal(view.scrollY, 0, "stopped at the top edge");
    view.handleTouch(touch.at(-500, -500));
    await lcd.release();
    equal(view.scrollX, 200, "stopped at the right edge (content 300 - area 100)");
    equal(view.scrollY, 150, "stopped at the bottom edge (content 200 - area 50)");

    lcd.reset();
    view.handleTouch(touch.up());
    await lcd.release();
    equal(lcd.take("indicator").length, 0, "the lift draws the area without the indicator");
    equal(lcd.take("show").length, 1, "and shows it once");
    equal(taps.length, 0, "a scroll is not a tap");
}

// 6. moves while the area is going out: drawn once it is out, at the last position
{
    const { lcd, view, drawn, touch } = makeView();
    view.handleTouch(touch.at(80, 60));
    view.handleTouch(touch.at(80, 50));           // scrolling, first show going out
    view.handleTouch(touch.at(80, 45));
    view.handleTouch(touch.at(80, 40));
    view.handleTouch(touch.at(80, 35));
    equal(lcd.shows, 1, "one image at a time");
    await lcd.release();
    equal(lcd.shows, 2, "the moves made meanwhile: one more image");
    equal(drawn[drawn.length - 1].top, 15, "drawn at the last position");
    await lcd.release();
}

// 7. a control keeps its finger: grab, drag, release; nothing scrolls
{
    const events = [];
    const { view, touch } = makeView({
        grab: (x, y) => {
            events.push(["grab", x, y]);
            return y < 10;                          // the control: the first 10 rows of the content
        },
        drag: (x, y) => events.push(["drag", x, y]),
        release: () => events.push(["release"]),
        tap: () => events.push(["tap"]),
    });
    view.handleTouch(touch.at(20, 25));           // content (10, 5): the control
    view.handleTouch(touch.at(60, 45));
    view.handleTouch(touch.up());
    equal(JSON.stringify(events), JSON.stringify([["grab", 10, 5], ["drag", 50, 25], ["release"]]), "the control gets the finger, its moves and its lift");
    equal(view.scrollY, 0, "nothing scrolled");

    events.length = 0;
    view.handleTouch(touch.at(20, 60));           // content (10, 40): not the control
    view.handleTouch(touch.up());
    equal(JSON.stringify(events), JSON.stringify([["grab", 10, 40], ["tap"]]), "elsewhere: grab says no, a tap");
}

// 8. scrollTo() and setContentSize() keep the position within the content
{
    const { lcd, view } = makeView();
    view.scrollTo(1000, -5);
    equal(view.scrollX, 200, "scrollTo: kept within the content (x)");
    equal(view.scrollY, 0, "scrollTo: kept within the content (y)");
    await lcd.release();
    view.setContentSize(150, 40);
    equal(view.scrollX, 50, "a smaller content: the position follows");
    equal(view.scrollY, 0, "a content smaller than the area does not scroll");
    await lcd.release();
}

// 9. momentum: a finger moved fast then lifted leaves the content going on,
// slower and slower, until it stops (the indicator then goes); the shows are
// settled at once here
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// a view whose shows settle by themselves, over a tall content
function makeMovingView(options = {}) {
    const lcd = new FakeDisplay();
    lcd.show = function (...area) {
        this.shows++;
        this.calls.push(["show", ...area]);
        return Promise.resolve(true);
    };
    const view = new ScrollView(lcd, {
        x: 0, y: 0, width: 100, height: 100, contentHeight: 3000,
        draw() {},
        ...options,
    });
    return { lcd, view, touch: new FakeTouch() };
}

// a finger moved up by 'step' pixels every 10 ms, 'steps' times, then lifted
async function flick(view, touch, step, steps) {
    let y = 90;
    view.handleTouch(touch.at(50, y));
    for (let i = 0; i < steps; i++) {
        await sleep(10);
        y -= step;
        view.handleTouch(touch.at(50, y));
    }
    view.handleTouch(touch.up());
}

{
    const { lcd, view, touch } = makeMovingView();
    await flick(view, touch, 15, 6);              // about 1.5 pixels a ms
    const lifted = view.scrollY;
    await sleep(100);
    const later = view.scrollY;
    check(later > lifted + 30, `the content goes on after the finger lifts (${lifted} -> ${later})`);
    await sleep(100);
    const step1 = view.scrollY - later;
    await sleep(100);
    const step2 = view.scrollY - later - step1;
    check(step2 < step1, `it slows down (${step1} then ${step2} pixels in 100 ms)`);
    lcd.reset();
    await sleep(2500);
    const stopped = view.scrollY;
    await sleep(100);
    equal(view.scrollY, stopped, "it stops");
    const last = lcd.calls.filter(call => call[0] === "indicator" || call[0] === "show").slice(-2).map(call => call[0]).join(" ");
    check(last.endsWith("show") && !last.startsWith("indicator"), "its last image has no indicator");
}

// a slow finger: no momentum
{
    const { view, touch } = makeMovingView();
    await flick(view, touch, 1, 12);               // 0.1 pixel a ms, past the threshold
    const lifted = view.scrollY;
    await sleep(150);
    equal(view.scrollY, lifted, "a slow finger: the content stops where it lifts");
}

// a finger put down meanwhile stops it, and is not a tap
{
    const taps = [];
    const { view, touch } = makeMovingView({ tap: () => taps.push(1) });
    await flick(view, touch, 15, 6);
    await sleep(50);
    view.handleTouch(touch.at(50, 50));
    const caught = view.scrollY;
    await sleep(100);
    equal(view.scrollY, caught, "a finger put down stops the content");
    view.handleTouch(touch.up());
    equal(taps.length, 0, "that finger is not a tap");
}

// an edge stops it
{
    const { view, touch } = makeMovingView();
    view.scrollTo(0, 2850);
    await flick(view, touch, 15, 6);
    await sleep(300);
    equal(view.scrollY, 2900, "stopped at the bottom edge (content 3000 - area 100)");
}

// momentum: false
{
    const { view, touch } = makeMovingView({ momentum: false });
    await flick(view, touch, 15, 6);
    const lifted = view.scrollY;
    await sleep(150);
    equal(view.scrollY, lifted, "momentum: false: the content stops where the finger lifts");
}

report("scroll");
