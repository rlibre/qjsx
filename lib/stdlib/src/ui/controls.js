/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/controls" of the standard library: Label, Button,
// Switch, Checkbox, Slider, Image, Canvas and AppBar. A program imports
// "stdlib/ui".

import { ACTIVE, CHECKED, clamp, contains } from "./base";
import { Component, HBox } from "./component";

// ### Constants ###############################################################

// The slide of the knob of a Switch.
const SWITCH_SLIDE_MS = 120;

// #############################################################################

// ### Helpers #################################################################

/**
 * Where a content 'width' wide starts in 'box' for an alignment 'left',
 * 'center' or 'right'.
 */
function alignedX(textAlign, box, width) {
    // centered: half the free room on its left
    if (textAlign === "center") {
        return box.x + ((box.width - width) >> 1);
    }

    // right: against the right edge
    if (textAlign === "right") {
        return box.x + box.width - width;
    }

    // left, or any other value: against the left edge
    return box.x;
}

/**
 * The middle line of 'box', in whole pixels (rounded down).
 */
function middleY(box) {
    return box.y + Math.floor(box.height / 2);
}

/**
 * The room between an icon and a text side by side: the gap of 'style'
 * when both are shown, else 0.
 */
function spacingBetween(iconWidth, textWidth, style) {
    const hasBoth = iconWidth > 0 && textWidth > 0;
    return hasBoth ? style.gap : 0;
}

// ### Label ###################################################################

/**
 * One line of text.
 */
export class Label extends Component {
    #text;                          // the text shown

    /**
     * Options of Component, and 'text'.
     */
    constructor({ text = "", ...options } = {}) {
        super(options);
        this.#text = String(text);
    }

    /**
     * Its text.
     */
    get text() {
        return this.#text;
    }

    /**
     * Changes its text (laid out again when it differs).
     */
    set text(value) {
        // the same text: nothing to lay out again
        const text = String(value);
        if (text === this.#text) {
            return;
        }

        // the new text, laid out again
        this.#text = text;
        this._contentChanged();
    }

    /**
     * Its text, aligned by textAlign, centered vertically.
     */
    draw(ctx) {
        super.draw(ctx);

        // the width of the text and the middle line of the inner box
        const style = ctx.style();
        const inner = this._inner;
        const width = ctx.textWidth(this.#text, style);
        const cy = middleY(inner);

        // the text, aligned on that line
        const x = alignedX(style.textAlign, inner, width);
        ctx.text(x, ctx.textTop(cy, style), this.#text, style);
    }

    /**
     * The width of its text, the height of a line.
     */
    measureContent(availableWidth, availableHeight, style) {
        const font = this._ui._font(style);
        const width = this._ui._textWidth(this.#text, font);
        return { width, height: font.lineHeight };
    }
}

// ### Button ##################################################################

/**
 * A button: a text, an icon or both; onClick(event) when a finger lifts on
 * it.
 */
export class Button extends Component {
    #text;                          // the text shown; "": none
    #icon;                          // an icon name ("plus"...); null: none

    /**
     * Options of Component, and 'text', 'icon' (a name of the framework's
     * icons: check, caret-up, caret-down, caret-left, caret-right, x, plus,
     * minus, list, arrow-left).
     */
    constructor({ text = "", icon = null, ...options } = {}) {
        super(options);
        this.#text = String(text);
        this.#icon = icon;
    }

    /**
     * Its text.
     */
    get text() {
        return this.#text;
    }

    /**
     * Changes its text (laid out again).
     */
    set text(value) {
        this.#text = String(value);
        this._contentChanged();
    }

    /**
     * Its icon name; null: none.
     */
    get icon() {
        return this.#icon;
    }

    /**
     * Changes its icon (laid out again); null: none.
     */
    set icon(value) {
        this.#icon = value;
        this._contentChanged();
    }

    /**
     * Its background, then the icon and the text side by side, aligned by
     * textAlign, centered vertically.
     */
    draw(ctx) {
        super.draw(ctx);

        // the width of what it shows
        const ui = this._ui;
        const style = ctx.style();
        const inner = this._inner;
        const iconWidth = this.#iconWidth(ui, style);
        const textWidth = this.#textWidth(ui, style);
        const spacing = spacingBetween(iconWidth, textWidth, style);

        // where it starts, on the middle line of the inner box
        const cy = middleY(inner);
        let x = alignedX(style.textAlign, inner, iconWidth + spacing + textWidth);

        // the icon, then the text
        if (iconWidth > 0) {
            ctx.icon(this.#icon, x, cy, style);
            x += iconWidth + spacing;
        }

        if (textWidth > 0) {
            ctx.text(x, ctx.textTop(cy, style), this.#text, style);
        }
    }

    /**
     * The icon and the text side by side, a line high.
     */
    measureContent(availableWidth, availableHeight, style) {
        const ui = this._ui;

        // side by side: the icon, the spacing, the text
        const iconWidth = this.#iconWidth(ui, style);
        const textWidth = this.#textWidth(ui, style);
        const spacing = spacingBetween(iconWidth, textWidth, style);

        // a line of text high, or of icons when that is higher
        const textHeight = ui._font(style).lineHeight;
        const iconHeight = this.#icon === null ? 0 : ui._iconFont(style).lineHeight;
        const height = textHeight > iconHeight ? textHeight : iconHeight;
        return { width: iconWidth + spacing + textWidth, height };
    }

    /**
     * The width of its icon in 'style', pixels; 0 without an icon.
     */
    #iconWidth(ui, style) {
        return this.#icon === null ? 0 : ui._iconWidth(this.#icon, style);
    }

    /**
     * The width of its text in the font of 'style', pixels; 0 without a
     * text.
     */
    #textWidth(ui, style) {
        return this.#text === "" ? 0 : ui._textWidth(this.#text, ui._font(style));
    }
}

// ### Switch and Checkbox #####################################################

/**
 * What a Switch and a Checkbox share: a 'text' and a value turned by a
 * finger lifted anywhere on the line; onChange(checked, component).
 */
class Toggle extends Component {
    _text;                          // the text shown; "": none
    _onChange;                      // the 'onChange' option; undefined: none

    /**
     * Options of Component, and 'text', 'checked', 'onChange'.
     */
    constructor({ text = "", checked = false, onChange, ...options } = {}) {
        super(options);
        this._text = String(text);
        this._onChange = onChange;

        // on from the start: state ':checked'
        if (checked) {
            this._states |= CHECKED;
        }
    }

    /**
     * Its text.
     */
    get text() {
        return this._text;
    }

    /**
     * Changes its text (laid out again).
     */
    set text(value) {
        this._text = String(value);
        this._contentChanged();
    }

    /**
     * True when on (state ':checked').
     */
    get checked() {
        return (this._states & CHECKED) !== 0;
    }

    /**
     * Turns it on or off from the program: no onChange.
     */
    set checked(value) {
        this._setState(CHECKED, value === true);
    }

    /**
     * Taken by any finger (the whole line reacts).
     */
    onPointerDown(event) {
        this._setState(ACTIVE, true);

        // finger taken
        return true;
    }

    /**
     * Lifted on it: turned, onChange told.
     */
    onPointerUp(event) {
        // released; lifted outside: not turned
        this._setState(ACTIVE, false);
        if (!contains(this.box, event.clientX, event.clientY)) {
            return;
        }

        // turned, then onChange told
        this._setState(CHECKED, !this.checked);
        this._turned();
        this._onChange?.(this.checked, this);
    }

    /**
     * Turned by a finger (a Switch slides its knob).
     */
    _turned() {
        // nothing by default
    }

    /**
     * The text, vertically centered, from 'x'.
     */
    _drawText(ctx, x) {
        const style = ctx.style();
        const cy = middleY(this._inner);
        ctx.text(x, ctx.textTop(cy, style), this._text, style);
    }

    /**
     * The text and a mark 'part' (the track, the box) side by side.
     */
    _measureWith(part, style) {
        const ui = this._ui;
        const mark = this._style(part, this._states);
        const font = ui._font(style);

        // side by side: the text, the spacing, the mark
        const textWidth = this._text === "" ? 0 : ui._textWidth(this._text, font);
        const spacing = textWidth > 0 ? style.gap : 0;
        const width = textWidth + spacing + (mark.width ?? 0);

        // a line high, or the mark's height when that is higher
        const markHeight = mark.height ?? 0;
        const height = font.lineHeight > markHeight ? font.lineHeight : markHeight;
        return { width, height };
    }
}

/**
 * A switch: its text on the left, a track on the right whose knob slides.
 * Parts 'track' and 'thumb'.
 */
export class Switch extends Toggle {
    #knob;                          // where the knob is, 0 (off) to 1 (on)
    #slide = null;                  // the knob sliding: { from, to, start }; null: still

    /**
     * Options of Toggle (text, checked, onChange).
     */
    constructor(options = {}) {
        super(options);
        this.#knob = this.checked ? 1 : 0;
    }

    /**
     * True when on.
     */
    get checked() {
        return super.checked;
    }

    /**
     * Turns it on or off from the program: no onChange, no slide.
     */
    set checked(value) {
        super.checked = value;

        // the knob at once on its side, a slide going on stopped
        this.#slide = null;
        this.#knob = this.checked ? 1 : 0;
    }

    /**
     * Its text, then the track at the right end and its knob.
     */
    draw(ctx) {
        // its background, then its text from the left
        super.draw(ctx);
        this._drawText(ctx, this._inner.x);

        // the style of the track
        const inner = this._inner;
        const track = ctx.style("track");

        // the track, at the right, centered vertically
        const trackBox = {
            x: inner.x + inner.width - track.width,
            y: inner.y + ((inner.height - track.height) >> 1),
            width: track.width,
            height: track.height,
        };

        ctx.fillBox(trackBox, track);

        // the room the knob travels in the track
        const thumb = ctx.style("thumb");
        const margin = (track.height - thumb.height) >> 1;
        const travel = track.width - thumb.width - 2 * margin;

        // the knob, as far as it slid
        const thumbBox = {
            x: trackBox.x + margin + Math.round(travel * this.#knob),
            y: trackBox.y + margin,
            width: thumb.width,
            height: thumb.height,
        };

        ctx.fillBox(thumbBox, thumb);
    }

    /**
     * The text and the track.
     */
    measureContent(availableWidth, availableHeight, style) {
        return this._measureWith("track", style);
    }

    /**
     * Turned by a finger: the knob slides to its new side.
     */
    _turned() {
        const side = this.checked ? 1 : 0;
        this.#slide = { from: this.#knob, to: side, start: Date.now() };
        this._ui?._animate(this);
    }

    /**
     * A step of the slide: true while it goes on.
     */
    _tick(now) {
        // not sliding: false, no more images
        const slide = this.#slide;
        if (slide === null) {
            return false;
        }

        // where the knob is now
        const progress = Math.min(1, (now - slide.start) / SWITCH_SLIDE_MS);
        this.#knob = slide.from + (slide.to - slide.from) * progress;
        this.invalidate();

        // at the end, still: false, no more images
        if (progress >= 1) {
            this.#slide = null;
            return false;
        }

        // still sliding: true, another image
        return true;
    }
}

/**
 * A checkbox: a box (with a check when on), then its text. Parts 'box' and
 * 'check' (the icon).
 */
export class Checkbox extends Toggle {
    /**
     * The box at the left, its check when on, then the text.
     */
    draw(ctx) {
        super.draw(ctx);

        // the style of the box
        const inner = this._inner;
        const box = ctx.style("box");

        // the box, at the left, centered vertically
        const boxBox = {
            x: inner.x,
            y: inner.y + ((inner.height - box.height) >> 1),
            width: box.width,
            height: box.height,
        };

        ctx.fillBox(boxBox, box);

        // its check, centered in it
        if (this.checked) {
            const check = ctx.style("check");
            const width = ctx.iconWidth("check", check);
            const x = boxBox.x + ((boxBox.width - width) >> 1);
            const cy = boxBox.y + (boxBox.height >> 1);
            ctx.icon("check", x, cy, check);
        }

        // the text, after the box and a gap
        this._drawText(ctx, inner.x + box.width + ctx.style().gap);
    }

    /**
     * The box and the text.
     */
    measureContent(availableWidth, availableHeight, style) {
        return this._measureWith("box", style);
    }
}

// ### Slider ##################################################################

/**
 * A slider: a value between 'min' and 'max' moved by a finger along its
 * track; onInput(value, slider) while the finger moves, onChange(value,
 * slider) when it lifts (if the value changed), as the web's. Parts
 * 'track', 'progress', 'thumb'.
 */
export class Slider extends Component {
    #min;                           // the value at the left end
    #max;                           // the value at the right end
    #step;                          // the value is a multiple of it from min; 0: any
    #value;                         // the value, within min..max on a step
    #onInput;                       // the 'onInput' option; undefined: none
    #onChange;                      // the 'onChange' option; undefined: none
    #valueAtDown = 0;               // the value when the finger was put down

    /**
     * Options of Component, and 'min' (0), 'max' (100), 'step' (1; 0: any
     * value), 'value' (min), 'onInput', 'onChange'.
     */
    constructor({ min = 0, max = 100, step = 1, value = min, onInput, onChange, ...options } = {}) {
        super(options);
        this.#min = min;
        this.#max = max;
        this.#step = step;
        this.#onInput = onInput;
        this.#onChange = onChange;

        // the first value, kept within min..max on a step
        this.#value = this.#fit(value);
    }

    /**
     * Its value.
     */
    get value() {
        return this.#value;
    }

    /**
     * Changes its value from the program: kept within min..max on a step,
     * no event.
     */
    set value(value) {
        // the same value once fitted: nothing to draw
        const fitted = this.#fit(value);
        if (fitted === this.#value) {
            return;
        }

        // the new value, drawn again
        this.#value = fitted;
        this.invalidate();
    }

    /**
     * The track, the progress up to the thumb, the thumb.
     */
    draw(ctx) {
        super.draw(ctx);

        // the middle line, and where the thumb's center may go
        const inner = this._inner;
        const cy = middleY(inner);
        const { left, length } = this.#travel();
        const track = ctx.style("track");

        // the track, between the two places of the thumb's center
        const trackBox = {
            x: left,
            y: cy - (track.height >> 1),
            width: length,
            height: track.height,
        };

        ctx.fillBox(trackBox, track);

        // the thumb's center, where the value is
        const center = left + Math.round(length * this.#ratio());
        const progress = ctx.style("progress");

        // the progress, up to the thumb's center
        const progressBox = {
            x: left,
            y: cy - (progress.height >> 1),
            width: center - left,
            height: progress.height,
        };

        ctx.fillBox(progressBox, progress);

        // the thumb (larger while pressed)
        const thumb = ctx.style("thumb");
        const thumbBox = {
            x: center - (thumb.width >> 1),
            y: cy - (thumb.height >> 1),
            width: thumb.width,
            height: thumb.height,
        };

        ctx.fillBox(thumbBox, thumb);
    }

    /**
     * Taken at once (touchAction: "none" in the theme keeps it from a
     * scroll): the value goes under the finger.
     */
    onPointerDown(event) {
        this.#valueAtDown = this.#value;
        this._setState(ACTIVE, true);
        this.#follow(event);

        // finger taken
        return true;
    }

    /**
     * The value follows the finger.
     */
    onPointerMove(event) {
        this.#follow(event);
    }

    /**
     * The finger lifted: onChange when the value changed.
     */
    onPointerUp(event) {
        this._setState(ACTIVE, false);

        // onChange only when the value is not the one at the finger's down
        const hasChanged = this.#value !== this.#valueAtDown;
        if (hasChanged) {
            this.#onChange?.(this.#value, this);
        }
    }

    /**
     * A thumb's height, the room of the track.
     */
    measureContent(availableWidth, availableHeight, style) {
        const thumb = this._style("thumb", this._states);
        return { width: 0, height: thumb.height ?? 0 };
    }

    /**
     * The value under the finger at 'event'; onInput when it changed.
     */
    #follow(event) {
        // where the finger is along the track, 0 to 1 (0 on a track without length)
        const { left, length } = this.#travel();
        const ratio = length > 0 ? clamp((event.clientX - left) / length, 0, 1) : 0;

        // the value there; the same value: nothing to draw, no onInput
        const value = this.#fit(this.#min + ratio * (this.#max - this.#min));
        if (value === this.#value) {
            return;
        }

        // the new value drawn, onInput told
        this.#value = value;
        this.invalidate();
        this.#onInput?.(value, this);
    }

    /**
     * Where the center of the thumb may go: from 'left', 'length' pixels
     * (half the larger thumb, resting or pressed, from each end of the inner
     * box: the thumb stays in its box, which cuts what it draws).
     */
    #travel() {
        // half the larger thumb, resting or pressed
        const inner = this._inner;
        const resting = this._style("thumb", this._states & ~ACTIVE).width ?? 0;
        const pressed = this._style("thumb", this._states | ACTIVE).width ?? 0;
        const larger = resting > pressed ? resting : pressed;
        const half = larger >> 1;

        // the inner box less that half at each end (never below 0)
        const left = inner.x + half;
        const room = inner.width - 2 * half;
        const length = room > 0 ? room : 0;
        return { left, length };
    }

    /**
     * Where the value is between min and max, 0 to 1 (0 when min is max).
     */
    #ratio() {
        const span = this.#max - this.#min;
        return span === 0 ? 0 : (this.#value - this.#min) / span;
    }

    /**
     * A value kept within min..max, on a step.
     */
    #fit(value) {
        // within the two ends, whichever is the larger
        const low = Math.min(this.#min, this.#max);
        const high = Math.max(this.#min, this.#max);
        let fitted = clamp(value, low, high);

        // on the closest step from min, kept within the ends
        if (this.#step > 0) {
            fitted = this.#min + Math.round((fitted - this.#min) / this.#step) * this.#step;
            fitted = clamp(fitted, low, high);
        }

        return fitted;
    }
}

// ### Image ###################################################################

/**
 * An image: a PNG file imported with { type: "image" } (converted by qjsx
 * build), centered in its box.
 */
export class Image extends Component {
    #source;                        // the image file
    #image = null;                  // its Display.image() handle, once shown

    /**
     * Options of Component, and 'source' (the image file).
     */
    constructor({ source, ...options } = {}) {
        super(options);
        this.#source = source;
    }

    /**
     * Its image, centered in its inner box.
     */
    draw(ctx) {
        super.draw(ctx);

        // centered in the inner box
        const image = this.#image;
        const inner = this._inner;
        const x = inner.x + ((inner.width - image.width) >> 1);
        const y = inner.y + ((inner.height - image.height) >> 1);
        ctx.display.drawImage(x, y, image);
    }

    /**
     * The size of the image.
     */
    measureContent(availableWidth, availableHeight, style) {
        return { width: this.#image.width, height: this.#image.height };
    }

    /**
     * Shown: the image given to the display (once per file).
     */
    _attached() {
        this.#image ??= this._ui.display.image(this.#source);
    }
}

// ### Canvas ##################################################################

/**
 * An area the program draws in itself: draw(ctx, width, height) with the
 * Display's calls (ctx.display), in coordinates from the top left of its
 * inner box, cut to it. invalidate() draws it again (a new trace of a
 * chart...). Its size comes from its style (width, height, flex).
 */
export class Canvas extends Component {
    #draw;                          // the program's draw(ctx, width, height)

    /**
     * Options of Component, and 'draw(ctx, width, height)'.
     */
    constructor({ draw, ...options } = {}) {
        super(options);

        // a draw function is required
        if (typeof draw !== "function") {
            throw new TypeError("ui: a Canvas needs a 'draw' function");
        }

        // kept for each image
        this.#draw = draw;
    }

    /**
     * Its background, then the program's drawing, moved to its inner box
     * and cut to it.
     */
    draw(ctx) {
        super.draw(ctx);

        // cut to the inner box, coordinates from its top left
        const inner = this._inner;
        const display = ctx.display;
        ctx.clip(inner.x, inner.y, inner.width, inner.height);
        display.setOrigin(inner.x, inner.y);

        // the program's drawing; the origin put back even when it throws
        try {
            this.#draw(ctx, inner.width, inner.height);
        } finally {
            display.setOrigin(0, 0);
        }
    }

    /**
     * No content of its own: its style gives its size.
     */
    measureContent(availableWidth, availableHeight, style) {
        return { width: 0, height: 0 };
    }
}

// ### AppBar ##################################################################

/**
 * The title bar of a page: a back arrow (shown when a page is under this one,
 * or when 'onBack' is given: it calls onBack(), else ui.pop()), the title,
 * then the 'actions' (components, as Buttons of class "text").
 */
export class AppBar extends HBox {
    #back;                          // the back Button
    #title;                         // the title Label
    #onBack;                        // the 'onBack' option; undefined: ui.pop()

    /**
     * Options of Component, and 'title', 'actions', 'onBack'.
     */
    constructor({ title = "", actions = [], onBack, ...options } = {}) {
        super(options);
        this.#onBack = onBack;

        // the back arrow
        this.#back = new Button({
            className: "text",
            icon: "arrow-left",
            style: { color: "onSurface" },
            onClick: () => {
                this.#goBack();
            },
        });

        // the title, taking the room
        this.#title = new Label({ className: "title", text: title, style: { flex: 1 } });

        // both in the bar
        this.add(this.#back);
        this.add(this.#title);

        // then the actions
        for (const action of actions) {
            this.add(action);
        }
    }

    /**
     * Its title.
     */
    get title() {
        return this.#title.text;
    }

    /**
     * Changes its title.
     */
    set title(value) {
        this.#title.text = value;
    }

    /**
     * Shown: the back arrow only when there is somewhere to go back.
     */
    _attached() {
        const hasWayBack = this.#onBack !== undefined || this._ui.canGoBack;
        this.#back.hidden = !hasWayBack;
    }

    /**
     * The back arrow: onBack(), else the page under this one.
     */
    #goBack() {
        // the program's own way back: nothing else
        if (this.#onBack !== undefined) {
            this.#onBack();
            return;
        }

        // else the page under this one
        this._ui?.pop();
    }
}
