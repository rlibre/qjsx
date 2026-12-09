/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Tests of stdlib/ui (lib/stdlib/src/ui.js) with a display and a touch played
// in JS: the options, the layout (flexbox, percentages, absolute, hidden),
// the styles (theme, states, classes, local style, inheritance, color roles,
// subclasses, rules added later), the images (only the changed areas, an
// area refused by the display shown again, nothing at rest), the finger
// (click, pressed state, a scroll that takes the finger, a slider that keeps
// it, switches, a disabled component), the pages (push, pop, back arrow,
// pages made by a function), List, Tabs, Canvas and close().
// Run with: bin/Release/qjsx run -A tests/ui.test.js
import { Ui, Theme, defaultTheme, VBox, HBox, AppBar, Label, Button, Switch, Checkbox, Slider, List, Tabs, Canvas } from "stdlib/ui";
import { check, equal, throws, report } from "./assert.js";

const WIDTH = 480;
const HEIGHT = 320;
const PRIMARY = 0x3b82f6;           // of the dark default theme
const SURFACE = 0x161d27;
const MUTED = 0x8b9bb0;

// Two font files, told apart by their length: 1 byte = 16 px, 2 bytes = 24
// px (and the icon fonts of the framework: 744 bytes 16 px, 1412 bytes 24 px).
const NORMAL = new Uint8Array(1);
const TITLE = new Uint8Array(2);

// A display that records the calls; show(areas) resolves at once (true), or
// false once after refuseNext; each show recorded as its areas.
class FakeDisplay {
    width = WIDTH;
    height = HEIGHT;
    background = 0;
    dropped = 0;
    calls = [];
    shows = [];
    refuseNext = false;
    #fonts = [];

    font(bytes) {
        let index = this.#fonts.indexOf(bytes);
        if (index < 0) {
            index = this.#fonts.push(bytes) - 1;
        }
        const size = bytes.length === 2 || bytes.length === 1412 ? 24 : 16;
        return { index, flags: 0, bytes, size, ascent: size, descent: -4, lineHeight: size + 4, capHeight: (size * 3) >> 2 };
    }
    textWidth(string, font) {
        return string.length * (font.size >> 1);
    }
    text(...args) {
        this.calls.push(["text", ...args]);
    }
    fillRect(...args) {
        this.calls.push(["fillRect", ...args]);
    }
    fillRoundRect(...args) {
        this.calls.push(["fillRoundRect", ...args]);
    }
    roundRect(...args) {
        this.calls.push(["roundRect", ...args]);
    }
    setClip(...args) {
        this.calls.push(["clip", ...args]);
    }
    setOrigin(...args) {
        this.calls.push(["origin", ...args]);
    }
    polyline(...args) {
        this.calls.push(["polyline", ...args]);
    }
    clear() {
        this.calls.push(["clear"]);
    }
    show(areas) {
        this.shows.push(areas.map(area => [area.x, area.y, area.width, area.height]));
        if (this.refuseNext) {
            this.refuseNext = false;
            return Promise.resolve(false);
        }
        return Promise.resolve(true);
    }
    reset() {
        this.calls = [];
        this.shows = [];
    }
}

// A touch with one finger, moved by the test; its onChange callback is the Ui's.
class FakeTouch {
    count = 0;
    points = [{ id: 0, x: 0, y: 0 }];
    callback = null;

    onChange(callback) {
        this.callback = callback;
    }
    down(x, y) {
        this.count = 1;
        this.points[0].x = x;
        this.points[0].y = y;
        this.callback?.();
    }
    up() {
        this.count = 0;
        this.callback?.();
    }
}

// Lets the images be made (maxFps 1000: one every ms).
function settle(ms = 30) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// A color moved 20 % toward white: the pressed color of the dark theme.
function pressed(color) {
    let mixed = 0;
    for (const shift of [16, 8, 0]) {
        const from = (color >> shift) & 0xff;
        mixed |= Math.round(from + (255 - from) * 0.2) << shift;
    }
    return mixed;
}

// A Ui on a new fake display and touch.
function makeUi() {
    const display = new FakeDisplay();
    const touch = new FakeTouch();
    const ui = new Ui({ display, touch, theme: defaultTheme({ fonts: { normal: NORMAL, title: TITLE } }), maxFps: 1000 });
    return { display, touch, ui };
}

// The main style of a component.
function styleOf(component) {
    return component._style("main", component._states);
}

// The box of a component as text.
function boxOf(component) {
    const { x, y, width, height } = component.box;
    return `${x},${y} ${width}x${height}`;
}

// The boxes of a component and of all its descendants, as text.
function allBoxes(component) {
    const boxes = [boxOf(component)];

    for (const child of component.children) {
        boxes.push(allBoxes(child));
    }

    return boxes.join(" | ");
}

// A tap: down, then up at the same place.
async function tap(touch, x, y) {
    touch.down(x, y);
    await settle(5);
    touch.up();
    await settle();
}

// ### 1. the options ##########################################################

throws(() => new Ui({ display: new FakeDisplay(), theme: {} }), /TypeError/, "a theme that is not a Theme: TypeError");
throws(() => new Theme({ fonts: {} }), /TypeError/, "a theme without a 'normal' font: TypeError");
throws(() => defaultTheme({ fonts: { normal: NORMAL } }).addStyles({ "Button:hover": {} }), /TypeError/, "an unknown state in a selector: TypeError");
throws(() => defaultTheme({ fonts: { normal: NORMAL } }).addStyles({ "Slider::thumb::track": {} }), /TypeError/, "two parts in a selector: TypeError");
{
    const { display } = makeUi();
    throws(() => new Ui({ display, theme: defaultTheme({ fonts: { normal: NORMAL } }) }), /Error/, "a second Ui on the same display: Error");
}
throws(() => new Canvas({}), /TypeError/, "a Canvas without draw: TypeError");

// ### 2. the layout ###########################################################

const { display, touch, ui } = makeUi();
const label = new Label({ text: "abcd" });
const first = new Button({ text: "One", style: { flex: 1 } });
const second = new Button({ text: "Two", style: { flex: 1 } });
const row = new HBox({ style: { gap: 12, height: 44 }, children: [first, second] });
const half = new Button({ text: "Half", style: { width: "50%" } });
const centered = new Label({ text: "c", style: { alignSelf: "center" } });
const floating = new Label({ text: "f", style: { position: "absolute", right: 10, bottom: 10, width: 20, height: 20 } });
const gone = new Label({ text: "gone", hidden: true });
const body = new VBox({ style: { padding: 10, gap: 5, flex: 1 }, children: [label, row, gone, half, centered, floating] });
const bar = new AppBar({ title: "T" });
const page = new VBox({ children: [bar, body] });
ui.show(page);
await settle();

equal(boxOf(bar), "0,0 480x48", "the AppBar: the whole width, 48 high");
equal(boxOf(body), "0,48 480x272", "flex: 1 takes the rest of the column");
equal(boxOf(label), "10,58 460x20", "in the padding; stretched across, a line high");
equal(boxOf(row), "10,83 460x44", "after the gap of 5; its own height");
equal(`${boxOf(first)} / ${boxOf(second)}`, "10,83 224x44 / 246,83 224x44", "two flex: 1 share the room left after the gap");
equal(boxOf(half), "10,132 230x44", "width 50% of the parent's content; a hidden child takes no room");
equal(boxOf(centered), "236,181 8x20", "alignSelf: center keeps its width, centered");
equal(boxOf(floating), "450,290 20x20", "position absolute, from the right and the bottom of the parent");
const title = bar.children[1];
equal(boxOf(title), "4,10 472x28", "the AppBar's title: flex 1, centered across (title font, 28 high)");
check(bar.children[0].hidden, "the back arrow is hidden on the only page");
equal(ui.canGoBack, false, "canGoBack: false with one page");

// ### 3. the styles ###########################################################

equal(styleOf(first).backgroundColor, PRIMARY, "a Button: the primary color of the theme");
equal(styleOf(first).height, 44, "... 44 pixels high");
equal(styleOf(title).font, "title", "a Label of class 'title': the title font");
equal(display.background, 0x0d1117, "the display's background is the theme's");
{
    const local = new Button({ text: "L", style: { backgroundColor: 0x123456 } });
    const outlined = new Button({ text: "S", className: "secondary" });
    class MyButton extends Button {
    }
    const mine = new MyButton({ text: "M" });
    const tinted = new VBox({ style: { color: 0xff0000 }, children: [new Label({ text: "red" }), new Label({ text: "muted", className: "muted" })] });
    const roled = new Label({ text: "r" });
    roled.addStyle({ backgroundColor: "surface" });
    body.add(local);
    body.add(outlined);
    body.add(mine);
    body.add(tinted);
    body.add(roled);
    await settle();

    equal(styleOf(local).backgroundColor, 0x123456, "the 'style' option wins over the theme's rule");
    local._setState(1, true);
    equal(styleOf(local).backgroundColor, pressed(PRIMARY), "... but a rule with a state (:active) wins over it");
    local._setState(1, false);
    equal(styleOf(outlined).backgroundColor, null, "class 'secondary': no background");
    equal(styleOf(outlined).borderWidth, 2, "... an outline");
    equal(styleOf(mine).backgroundColor, PRIMARY, "a subclass of Button takes the styles of Button");
    equal(styleOf(tinted.children[0]).color, 0xff0000, "color is inherited from the parent");
    equal(styleOf(tinted.children[1]).color, MUTED, "... unless a rule gives it (class 'muted')");
    equal(styleOf(roled).backgroundColor, SURFACE, "a color given by its role ('surface')");
    equal(first._style("main", 0).padding.join(" "), "0 16 0 16", "padding [vertical, horizontal] as four sides");

    ui.theme.addStyles({ "Button": { borderRadius: 3 } });
    equal(styleOf(first).borderRadius, 3, "a rule added later to the theme: the styles resolved again");

    for (const component of [local, outlined, mine, tinted, roled]) {
        body.remove(component);
    }
    await settle();
}

// ### 4. the images ###########################################################

display.reset();
await settle();
equal(display.shows.length, 0, "at rest, no image");

label.text = "abcdefgh";
await settle();
equal(JSON.stringify(display.shows), "[[[10,58,460,20]]]", "a label changed: only its box shown");

{
    // the same width, or another one in a stretched label: never a layout
    // of the whole page (laid out from the label only)
    const passBefore = ui._pass;
    label.text = "hgfedcba";
    await settle();
    equal(ui._pass, passBefore, "a text of the same size: no layout of the page");
    label.text = "abcdefghij";
    await settle();
    equal(ui._pass, passBefore, "a text of another size: no layout of the whole page either");
    label.text = "abcdefgh";
    await settle();
}

display.reset();
label.invalidate();
floating.invalidate();
await settle();
equal(JSON.stringify(display.shows), "[[[10,58,460,20],[450,290,20,20]]]", "two areas far apart: one show of both (not merged)");

display.reset();
label.invalidate({ x: 0, y: 60, width: 40, height: 100 });
await settle();
equal(JSON.stringify(display.shows), "[[[10,60,30,18]]]", "invalidate(area): only that area, cut to the box");

display.reset();
label.invalidate({ x: 0, y: 200, width: 40, height: 10 });
await settle();
equal(display.shows.length, 0, "invalidate(area) outside the box: no image");

display.reset();
display.refuseNext = true;
label.invalidate();
await settle();
equal(JSON.stringify(display.shows), "[[[10,58,460,20]],[[10,58,460,20]]]", "an area refused (another image going out): shown at the next image");
check(display.calls.some(call => call[0] === "clear"), "... its list dropped");

display.reset();
ui._invalidate({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
await settle();
check(display.calls.some(call => call[0] === "text" && call[3] === "abcdefgh"), "the label's text is drawn");
{
    const textAt = display.calls.findIndex(call => call[0] === "text" && call[3] === "abcdefgh");
    const clipBefore = display.calls.slice(0, textAt).reverse().find(call => call[0] === "clip");
    equal(JSON.stringify(clipBefore), JSON.stringify(["clip", 10, 58, 460, 20]), "a component is cut to its own box (a text too long never draws on a neighbor)");
}
check(display.calls.some(call => call[0] === "fillRoundRect" && call[1] === 10 && call[2] === 83), "the button's rounded background is drawn in its box");

// ### 4b. laid out from a change ##############################################

// After each change, the page is laid out only from the changed component
// (no new pass); its boxes must then be those a layout of the whole page
// gives.
{
    const { ui: changeUi } = makeUi();
    const name = new Label({ text: "Room" });
    const value = new Label({ text: "21" });
    const shared = new Button({ text: "Go", style: { flex: 1 } });
    const other = new Button({ text: "Stop", style: { flex: 1 } });
    const line = new HBox({ style: { gap: 8 }, children: [name, value, shared, other] });
    const caption = new Label({ text: "caption" });
    const narrow = new VBox({ style: { width: 60 }, children: [new Label({ text: "n" })] });
    const halfBox = new VBox({ style: { width: "50%" }, children: [new Label({ text: "h" })] });
    const halfLine = new HBox({ children: [halfBox, new Label({ text: "after" })] });
    const toggle = new Checkbox({ text: "Away" });
    toggle.addStyle({ padding: 6 }, ":checked");
    const column = new VBox({ style: { padding: 4, gap: 4 }, children: [line, caption, narrow, halfLine, toggle] });
    changeUi.show(column);
    await settle();

    // the pass of the last layout of the whole page
    let lastPass = changeUi._pass;

    // after a change: no new pass, then the boxes compared with a layout of
    // the whole page
    async function checkAsFullLayout(message) {
        equal(changeUi._pass, lastPass, `${message}: no layout of the whole page`);
        const partial = allBoxes(column);

        changeUi._requestLayout();
        await settle();
        equal(allBoxes(column), partial, `${message}: the boxes of a layout of the whole page`);
        lastPass = changeUi._pass;
    }

    value.text = "21.5 degrees";
    await settle();
    await checkAsFullLayout("a wider text in a line (its neighbors move)");

    shared.text = "Go further";
    await settle();
    await checkAsFullLayout("a longer text in a flex child");

    caption.className = "title";
    await settle();
    await checkAsFullLayout("a taller text (title font) in a column");

    narrow.children[0].text = "far too wide for its column";
    await settle();
    await checkAsFullLayout("a text wider than its stretched line");

    halfBox.children[0].text = "half and more";
    await settle();
    await checkAsFullLayout("a text in a box 50% wide");

    other.hidden = true;
    await settle();
    await checkAsFullLayout("a flex child hidden (the shares change)");
    other.hidden = false;
    await settle();
    await checkAsFullLayout("... and shown again");

    toggle.checked = true;
    await settle();
    await checkAsFullLayout("a state that changes a padding");

    column.add(new Label({ text: "added" }), 1);
    await settle();
    await checkAsFullLayout("a child added");

    changeUi.close();
}

// ### 5. the finger ###########################################################

{
    let clicks = 0;
    const clicked = new Button({ text: "click", onClick: event => { clicks++; check(event.target === clicked && event.offsetX === 5, "onClick: its target, offsetX from its box"); } });
    body.add(clicked, 0);
    await settle();
    const { x, y } = clicked.box;

    touch.down(x + 5, y + 5);
    await settle(5);
    equal(styleOf(clicked).backgroundColor, pressed(PRIMARY), "a finger on a button: state active, pressed color");
    touch.up();
    await settle();
    equal(clicks, 1, "lifted on it: one click");
    equal(styleOf(clicked).backgroundColor, PRIMARY, "... active no more");

    touch.down(x + 5, y + 5);
    touch.down(x + 300, y + 200);
    touch.up();
    await settle();
    equal(clicks, 1, "lifted elsewhere: no click");

    clicked.disabled = true;
    await tap(touch, x + 5, y + 5);
    equal(clicks, 1, "a disabled button: no click");
    body.remove(clicked);
    await settle();
}

{
    const changes = [];
    const wifi = new Switch({ text: "Wi-Fi", onChange: (on, component) => changes.push([on, component === wifi]) });
    const locked = new Switch({ text: "Locked", disabled: true, onChange: () => changes.push("locked") });
    const box = new Checkbox({ text: "Box", checked: true, onChange: on => changes.push(on) });
    ui.show(new VBox({ children: [wifi, locked, box] }));
    await settle();

    await tap(touch, 200, 20);
    await tap(touch, 200, 64);
    await tap(touch, 200, 108);
    equal(JSON.stringify(changes), "[[true,true],false]", "a switch turned on, a disabled one untouched, a checkbox turned off");
    equal(wifi.checked && !locked.checked && !box.checked, true, "... their 'checked'");
    wifi.checked = false;
    equal(JSON.stringify(changes), "[[true,true],false]", "checked set by the program: no onChange");
}

{
    const inputs = [];
    const changes = [];
    const slider = new Slider({ value: 50, onInput: value => inputs.push(value), onChange: value => changes.push(value) });
    const buttons = [];
    let clicks = 0;
    for (let i = 0; i < 10; i++) {
        buttons.push(new Button({ text: `B${i}`, onClick: () => clicks++ }));
    }
    const list = new VBox({ style: { overflowY: "scroll", flex: 1 }, children: [slider, ...buttons] });
    ui.show(new VBox({ children: [list] }));
    await settle();
    equal(boxOf(slider), "0,0 480x44", "the slider at the top of the scrolling column");

    // the slider keeps its finger, even moved far down
    touch.down(10, 20);
    touch.down(240, 20);
    touch.down(240, 200);
    touch.down(470, 200);
    await settle(150);
    touch.up();
    await settle();
    equal(JSON.stringify(inputs), "[0,50,100]", "onInput while the finger moves the slider (min, middle, max)");
    equal(JSON.stringify(changes), "[100]", "onChange once, when it lifts");
    equal(list.scrollY, 0, "a slider's finger never scrolls its container");

    // a finger on a button that goes far: the column scrolls, no click
    const button = buttons[3];
    const top = button.box.y;
    touch.down(240, top + 10);
    await settle(5);
    equal(button._states & 1, 1, "the button is pressed");
    touch.down(240, top);
    touch.down(240, top - 40);
    await settle(150);
    touch.up();
    await settle();
    equal(list.scrollY, 40, "past 8 pixels the column follows the finger");
    equal(button.box.y, top - 40, "... its children moved up");
    equal(button._states & 1, 0, "... the button lost the finger (onPointerCancel)");
    equal(clicks, 0, "... and is not clicked");
    check(!list._isScrolling, "the scroll bars go once the finger lifts (no momentum: slow lift)");

    list.scrollTo(0, 10000);
    equal(list.scrollY, 44 * 11 - HEIGHT, "scrollTo is kept within the content");
}

// ### 6. the pages ############################################################

{
    let made = 0;
    let firstPage = null;
    const makeFirst = () => {
        made++;
        firstPage = new VBox({ children: [new AppBar({ title: "First" })] });
        return firstPage;
    };
    const backArrow = new AppBar({ title: "Second" });
    const secondPage = new VBox({ children: [backArrow] });

    ui.show(makeFirst);
    await settle();
    equal(made, 1, "a page given as a function is made when shown");
    equal(ui.pop(), false, "pop() on the last page: false");

    const covered = firstPage;
    ui.push(secondPage);
    await settle();
    equal(ui.page, secondPage, "push(): the new page is shown");
    equal(ui.canGoBack, true, "... canGoBack");
    equal(backArrow.children[0].hidden, false, "... its AppBar shows the back arrow");
    equal(covered.ui, null, "... the covered page is detached");

    await tap(touch, 20, 24);
    equal(made, 2, "the back arrow pops: the first page, made again by its function");
    check(ui.page === firstPage && firstPage !== covered, "... a new object");
    equal(secondPage.ui, null, "... the page closed is detached");
}

// ### 7. List #################################################################

{
    const clicks = [];
    const items = [];
    for (let i = 0; i < 20; i++) {
        items.push({ text: `Item ${i}`, detail: i, chevron: true });
    }
    const list = new List({ items, style: { flex: 1 }, onClick: event => clicks.push(event.index) });
    ui.show(new VBox({ children: [list] }));
    await settle();

    await tap(touch, 100, 100);
    equal(JSON.stringify(clicks), "[2]", "a tap on the third row (44 high): onClick with its index");

    touch.down(100, 300);
    touch.down(100, 290);
    touch.down(100, 200);
    await settle(150);
    touch.up();
    await settle();
    equal(list.scrollY, 90, "a List scrolls with the finger");
    equal(JSON.stringify(clicks), "[2]", "... no click");

    display.reset();
    ui._invalidate({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
    await settle();
    const texts = display.calls.filter(call => call[0] === "text").map(call => call[3]);
    check(texts.includes("Item 2") && !texts.includes("Item 0") && texts.includes("Item 9"), "only the rows in view are drawn");
}

// ### 8. Tabs and Canvas ######################################################

{
    const changes = [];
    let made = 0;
    let drawnWith = null;
    const canvas = new Canvas({
        style: { flex: 1, padding: 4 },
        draw(ctx, width, height) {
            drawnWith = [width, height];
            ctx.display.polyline([0, 0, 10, 10], 0xffffff);
        },
    });
    const tabs = new Tabs({
        style: { flex: 1 },
        tabs: [
            { title: "Chart", content: canvas },
            { title: "Made", content: () => { made++; return new Label({ text: "made" }); } },
        ],
        onChange: index => changes.push(index),
    });
    ui.show(new VBox({ children: [tabs] }));
    await settle();

    equal(boxOf(canvas), "0,44 480x276", "the content under the bar of 44");
    equal(JSON.stringify(drawnWith), "[472,268]", "the Canvas draws with the size of its inner box");
    const origins = display.calls.filter(call => call[0] === "origin").map(call => call.slice(1).join(","));
    equal(origins.slice(-2).join(" "), "4,48 0,0", "... its origin at its inner box, set back after");

    await tap(touch, 360, 20);
    equal(JSON.stringify(changes), "[1]", "a tap on the second tab: onChange(1)");
    equal(made, 1, "... its content made");
    equal(tabs.children.length, 1, "... the only content held");
    equal(canvas.ui, null, "... the former one detached");

    await tap(touch, 100, 20);
    await tap(touch, 360, 20);
    equal(made, 2, "a content made by a function is made again when its tab comes back");
    tabs.value = 0;
    equal(JSON.stringify(changes), "[1,0,1]", "value set by the program: no onChange");
}

// ### 9. the density of the glass ##############################################

{
    // a display of 320 pixels per inch: the theme's sizes twice as large
    const dense = new FakeDisplay();
    dense.ppi = 320;
    const denseTouch = new FakeTouch();
    const denseUi = new Ui({ display: dense, touch: denseTouch, theme: defaultTheme({ fonts: { normal: NORMAL } }), maxFps: 1000 });
    const button = new Button({ text: "B", style: { width: 100 } });
    const toggle = new Switch({ text: "S" });
    denseUi.show(new VBox({ children: [button, toggle] }));
    await settle();
    equal(denseUi.theme.scale, 2, "320 ppi: two pixels a point");
    equal(boxOf(button), "0,0 100x88", "a button 88 pixels high (44 points); a width given by the program stays pixels");
    equal(toggle._style("track", 0).width, 88, "the track of a switch 88 pixels wide");
    equal(toggle._style("main", 0).padding.join(" "), "0 0 0 0", "a padding of 0 stays 0");

    // the theme's own density wins over the display's
    const other = new FakeDisplay();
    other.ppi = 320;
    const ownUi = new Ui({ display: other, theme: defaultTheme({ fonts: { normal: NORMAL }, ppi: 240 }), maxFps: 1000 });
    equal(ownUi.theme.scale, 1.5, "a theme made for 240 ppi: 1.5 pixels a point");

    // a rule added before the Ui starts wins over the theme's (made later)
    const early = defaultTheme({ fonts: { normal: NORMAL } });
    early.addStyles({ "Button": { height: 50 } });
    const earlyDisplay = new FakeDisplay();
    const earlyUi = new Ui({ display: earlyDisplay, theme: early, maxFps: 1000 });
    const tall = new Button({ text: "T" });
    earlyUi.show(new VBox({ children: [tall] }));
    await settle();
    equal(tall.box.height, 50, "a rule of the program added before the Ui started wins over the theme's");

    // the finger moves 16 pixels (8 points) before a scroll
    const items = [];
    for (let i = 0; i < 20; i++) {
        items.push(`Row ${i}`);
    }
    const list = new List({ items, style: { flex: 1 } });
    denseUi.show(new VBox({ children: [list] }));
    await settle();
    denseTouch.down(100, 300);
    denseTouch.down(100, 288);
    await settle(5);
    equal(list.scrollY, 0, "12 pixels: not yet a scroll at 320 ppi");
    denseTouch.down(100, 270);
    denseTouch.down(100, 200);
    await settle(150);
    denseTouch.up();
    await settle();
    equal(list.scrollY, 70, "past 16 pixels it scrolls");

    denseUi.close();
    ownUi.close();
    earlyUi.close();
}

// ### 10. close ###############################################################

ui.close();
equal(touch.callback, null, "close() gives back the touch's onChange");
display.reset();
label.invalidate();
await settle();
equal(display.shows.length, 0, "closed: no image any more");

report("ui");
