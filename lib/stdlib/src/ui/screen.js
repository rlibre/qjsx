/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/screen" of the standard library: Ui, the interface on a
// display (its pages, the finger, the images), and the painter that draws
// the components. A program imports "stdlib/ui".

import { Momentum } from "stdlib/scroll";
import { MAIN, overlaps, intersection, intersectInto, union, surface, isSameRect } from "./base";
import { Theme } from "./theme";
import { Component } from "./component";

// ### Constants ###############################################################

// A finger that moves less than this from where it was put down is a tap.
const DRAG_THRESHOLD = 8;           // points (1/160 inch)

// What a finger put down does.
const PENDING = 0;                  // not moved enough yet: a click if it lifts
const CONTROL = 1;                  // kept by the component that took it
const SCROLLING = 2;                // scrolls a container

// Images.
const DEFAULT_MAX_FPS = 30;         // images a second
const MOST_AREAS = 4;               // changed areas drawn per image, merged beyond
const MERGE_SLACK = 1.25;           // two areas whose union is at most this times their surfaces: one

// Scroll bars, shown while the content moves.
const SCROLLBAR_MARGIN = 3;         // points from the edge of the component
const SCROLLBAR_SHORTEST = 24;      // points, however large the content

// The cache of text widths (a native call each, costly on a board).
const MOST_TEXT_WIDTHS = 256;

// The icons of the icon fonts (Phosphor bold, tools/fonts/make-stdlib-fonts.sh).
const ICONS = {
    "check": 0xe182,
    "caret-up": 0xe13c,
    "caret-down": 0xe136,
    "caret-left": 0xe138,
    "caret-right": 0xe13a,
    "x": 0xe4f6,
    "plus": 0xe3d4,
    "minus": 0xe32a,
    "list": 0xe2f0,
    "arrow-left": 0xe058,
};

// #############################################################################

// ### Module state ############################################################

// The displays a Ui works on (one Ui per display).
const DISPLAYS_IN_USE = new WeakSet();

// #############################################################################

// ### Helpers #################################################################

/**
 * The rectangle of the whole screen of 'display', pixels (a new object).
 */
function screenRect(display) {
    return { x: 0, y: 0, width: display.width, height: display.height };
}

/**
 * True when 'rect' overlaps one of 'areas'.
 */
function overlapsAny(rect, areas) {
    // an index loop: no iterator made (once per component and per image)
    for (let i = 0; i < areas.length; i++) {
        if (overlaps(rect, areas[i])) {
            // one is enough
            return true;
        }
    }

    return false;
}

/**
 * True when 'joined', the union of 'a' and 'b', is hardly larger than the
 * two of them (at most MERGE_SLACK times their surfaces).
 */
function growsLittle(a, b, joined) {
    const most = (surface(a) + surface(b)) * MERGE_SLACK;
    return surface(joined) <= most;
}

/**
 * True when 'value' is an object, not null.
 */
function isObject(value) {
    return typeof value === "object" && value !== null;
}

/**
 * The length of a scroll bar along a track of 'track' pixels: the part of
 * the content in view, at least 'shortest' pixels.
 */
function barLength(track, view, content, shortest) {
    // the part in view, never shorter (a plain comparison: no native call)
    const inView = Math.round(track * view / content);
    return inView > shortest ? inView : shortest;
}

/**
 * Where a scroll bar of 'length' starts along its track, pixels: the scroll
 * position over the farthest one.
 */
function barPlace(track, length, scroll, view, content) {
    return Math.round((track - length) * scroll / (content - view));
}

// #############################################################################

// ### Painter #################################################################

/**
 * What a component's draw(ctx) receives: the display (already cut to what
 * may be drawn), the component's box and helpers for its styles. One per
 * Ui.
 */
class Painter {
    display;                        // the Display
    box = null;                     // the box of the component being drawn, screen pixels
    #ui;                            // the Ui
    #component = null;              // the component being drawn
    #limit = null;                  // what it may draw on: its area, cut by its clipping parents
    #areas = [];                    // the areas drawn: a component that meets none of them is skipped
    // the clip the display list has now (a copy: the rectangles of #paint
    // are reused)
    #current = { x: 0, y: 0, width: 0, height: 0 };
    // rectangles reused by #paint, two per depth of the page (a component's
    // own limit, its children's): no object made per component and per image
    #rects = [];

    /**
     * A painter for the components of 'ui'.
     */
    constructor(ui) {
        this.#ui = ui;
        this.display = ui.display;
    }

    /**
     * Adds the components of 'page' that meet one of 'areas' to the display
     * list (empty: no clip, no origin), once: the list is shown on each area
     * (the renderer cuts it there).
     */
    paintAreas(page, areas) {
        // what may be drawn: the box around the areas (no clip in the list
        // is the whole screen)
        let around = areas[0];

        // an index loop: no iterator made (each image)
        for (let i = 1; i < areas.length; i++) {
            around = union(around, areas[i]);
        }

        // the components, from the page down (depth 0), the list's clip
        // being the whole screen
        const current = this.#current;
        current.x = 0;
        current.y = 0;
        current.width = this.display.width;
        current.height = this.display.height;
        this.#areas = areas;
        this.#paint(page, around, 0);
    }

    /**
     * The resolved style of a part of the component being drawn ("main" by
     * default), in its states or in 'states'.
     */
    style(part = MAIN, states = this.#component._states) {
        return this.#component._style(part, states);
    }

    /**
     * The font of a style (Display.font() handle).
     */
    font(style) {
        return this.#ui._font(style);
    }

    /**
     * Fills 'box' with the background of 'style' and draws its border, with
     * its rounded corners.
     */
    fillBox(box, style) {
        // corners no rounder than the box allows (plain comparisons: no
        // native call, each box drawn)
        const halfWidth = box.width >> 1;
        const halfHeight = box.height >> 1;
        const halfSide = halfWidth < halfHeight ? halfWidth : halfHeight;
        const radius = style.borderRadius < halfSide ? style.borderRadius : halfSide;
        const display = this.display;

        // the background
        if (style.backgroundColor !== null) {
            if (radius > 0) {
                display.fillRoundRect(box.x, box.y, box.width, box.height, radius, style.backgroundColor);
            } else {
                display.fillRect(box.x, box.y, box.width, box.height, style.backgroundColor);
            }
        }

        // the border, inside the box
        const hasBorder = style.borderWidth > 0 && style.borderColor !== null;
        if (hasBorder) {
            display.roundRect(box.x, box.y, box.width, box.height, radius, style.borderWidth, style.borderColor);
        }
    }

    /**
     * Draws a line of text, the top left of its line at (x, y), in the font
     * and color of 'style'.
     */
    text(x, y, string, style) {
        this.display.text(x, y, string, this.#ui._font(style), style.color);
    }

    /**
     * The width of 'string' in the font of 'style', pixels.
     */
    textWidth(string, style) {
        return this.#ui._textWidth(string, this.#ui._font(style));
    }

    /**
     * The y to give text() for a line of the font of 'style' centered on
     * 'cy' (the capitals centered).
     */
    textTop(cy, style) {
        const font = this.#ui._font(style);
        return cy - font.ascent + Math.floor(font.capHeight / 2);
    }

    /**
     * Draws an icon of the framework ("check", "caret-right"...), its left
     * at x, centered on 'cy', in the color of 'style', from the icon font
     * closest to the size of the font of 'style'. An unknown name draws
     * nothing.
     */
    icon(name, x, cy, style) {
        // an unknown name: nothing drawn
        const code = ICONS[name];
        if (code === undefined) {
            return;
        }

        // its line centered on cy
        const font = this.#ui._iconFont(style);
        const top = cy - Math.floor(font.lineHeight / 2);
        this.display.text(x, top, String.fromCharCode(code), font, style.color);
    }

    /**
     * The width of an icon drawn by icon() with 'style', pixels (0 for an
     * unknown name).
     */
    iconWidth(name, style) {
        return this.#ui._iconWidth(name, style);
    }

    /**
     * Cuts what the component draws after it to the rectangle (x, y,
     * width, height) of the screen, inside what it may draw on.
     */
    clip(x, y, width, height) {
        // inside what it may draw on; nothing of it there: an empty clip
        const cut = intersection(this.#limit, { x, y, width, height });
        this.#use(cut ?? { x, y, width: 0, height: 0 });
    }

    /**
     * Paints a component, then its children (cut to it when it clips them),
     * then its scroll bars while it scrolls.
     */
    #paint(component, limit, depth) {
        // hidden: neither it nor its children drawn
        if (!component._isShown()) {
            return;
        }

        // the two rectangles of this depth: its own limit, its children's
        // (reused: the components of the same depth are painted one after
        // the other, the deeper ones use the next two)
        const ownLimit = this.#rectAt(2 * depth);
        const childRect = this.#rectAt(2 * depth + 1);

        // itself, when it meets what may be drawn and one of the areas, cut
        // to its own box (a text too long for it never draws on a
        // neighbor, where nothing would erase it)
        const meetsLimit = intersectInto(ownLimit, limit, component.box);
        const isVisible = meetsLimit && overlapsAny(component.box, this.#areas);
        if (isVisible) {
            this.#use(ownLimit);
            this.#component = component;
            this.#limit = ownLimit;
            this.box = component.box;
            component.draw(this);
        }

        // its children, cut to it when it clips them (nothing of them out of it)
        let childLimit = limit;
        if (component._clips()) {
            // it clips and is not drawn: none of its children is either
            if (!isVisible) {
                return;
            }

            // its view, inside what may be drawn; out of it: no child drawn
            const meetsView = intersectInto(childRect, limit, component._clipBox());
            if (!meetsView) {
                return;
            }

            childLimit = childRect;
        }

        // an index loop: no iterator made (each component, each image)
        const children = component.children;

        for (let i = 0; i < children.length; i++) {
            this.#paint(children[i], childLimit, depth + 1);
        }

        // its scroll bars, over its children
        if (component._isScrolling && isVisible) {
            this.#use(limit);
            this.#paintScrollbars(component);
        }
    }

    /**
     * The scroll bars of a container whose content moves: on its right edge
     * when the content is taller, on its bottom edge when wider; their
     * length is the part in view, their place the position.
     */
    #paintScrollbars(component) {
        // their style (part 'scrollbar'): 'width' is their thickness; no
        // color: no bar drawn
        const style = component._style("scrollbar", component._states);
        if (style.backgroundColor === null) {
            return;
        }

        // their sizes, pixels
        const thickness = style.width ?? 3;
        const halfThickness = thickness >> 1;
        const radius = style.borderRadius < halfThickness ? style.borderRadius : halfThickness;
        const box = component.box;
        const display = this.display;
        const margin = Math.round(SCROLLBAR_MARGIN * this.#ui.theme.scale);
        const shortest = Math.round(SCROLLBAR_SHORTEST * this.#ui.theme.scale);

        // vertical
        const viewHeight = component._viewHeight;
        const contentHeight = component._contentHeight;
        if (contentHeight > viewHeight) {
            const track = box.height - 2 * margin;
            const length = barLength(track, viewHeight, contentHeight, shortest);
            const place = barPlace(track, length, component.scrollY, viewHeight, contentHeight);
            const left = box.x + box.width - margin - thickness;
            display.fillRoundRect(left, box.y + margin + place, thickness, length, radius, style.backgroundColor);
        }

        // horizontal
        const viewWidth = component._viewWidth;
        const contentWidth = component._contentWidth;
        if (contentWidth > viewWidth) {
            const track = box.width - 2 * margin;
            const length = barLength(track, viewWidth, contentWidth, shortest);
            const place = barPlace(track, length, component.scrollX, viewWidth, contentWidth);
            const top = box.y + box.height - margin - thickness;
            display.fillRoundRect(box.x + margin + place, top, length, thickness, radius, style.backgroundColor);
        }
    }

    /**
     * Makes 'rect' the clip of the display list, when it is not already.
     */
    #use(rect) {
        // already the clip: no command added
        const current = this.#current;
        if (isSameRect(rect, current)) {
            return;
        }

        // the clip, and a copy of it (the rectangle given may be reused)
        this.display.setClip(rect.x, rect.y, rect.width, rect.height);
        current.x = rect.x;
        current.y = rect.y;
        current.width = rect.width;
        current.height = rect.height;
    }

    /**
     * The reused rectangle number 'index' of #paint, made the first time.
     */
    #rectAt(index) {
        const rects = this.#rects;

        // the page deeper than ever: new ones, once
        while (rects.length <= index) {
            rects.push({ x: 0, y: 0, width: 0, height: 0 });
        }

        return rects[index];
    }
}

// ### Ui ######################################################################

/**
 * The interface on a display: its pages, the finger, the images.
 */
export class Ui {
    display;                        // the Display (the program's)
    theme;                          // the Theme
    _pass = 0;                      // the number of the layout pass (measures are kept for one pass)
    #touch;                         // the Touch (the program's); null: none
    #painter;                       // draws the components
    #fonts = new Map();             // font role -> Display.font() handle
    #iconFonts = [];                // Display.font() handles of the icon fonts
    #textWidths = new Map();        // "font index|flags|string" -> width, pixels
    #stack = [];                    // the pages: { source (component or function), page (component or null) }
    #areas = [];                    // changed areas of the screen, to draw again
    #needsLayout = false;           // the whole page must be laid out again before the next image
    #changed = new Set();           // components changed since the last image: laid out again from them
    #animated = new Set();          // components that asked for images (_tick())
    #frameMs;                       // the shortest time between two images, ms
    #lastFrame = 0;                 // when the last image started, ms
    #timer = null;                  // the next image, planned
    #onFrameTimer;                  // the callback of that timer, made once (not one function per image)
    #isDrawing = false;             // an image is being made or shown
    #isClosed = false;              // stopped: no image, no finger any more
    #hasWarned = false;             // the full display list was told once
    #finger = null;                 // the finger down: { target, owner, mode, scroller... }; null: none
    #momentum = new Momentum();     // a scroll going on after the finger lifted
    #scroller = null;               // the container it scrolls
    #dragThreshold;                 // DRAG_THRESHOLD in pixels

    /**
     * An interface on 'display' (a Display of stdlib/display), with the
     * fingers of 'touch' (a Touch of stdlib/touch; none: nothing reacts),
     * drawn with 'theme' (defaultTheme() or a Theme), at most 'maxFps'
     * images a second. One Ui per display.
     */
    constructor({ display, touch = null, theme, maxFps = DEFAULT_MAX_FPS } = {}) {
        // one Ui per display; a theme
        if (DISPLAYS_IN_USE.has(display)) {
            throw new Error("ui: this display has a Ui already");
        }
        if (!(theme instanceof Theme)) {
            throw new TypeError("ui: 'theme' must be a Theme (defaultTheme())");
        }

        // what it works with
        this.display = display;
        this.theme = theme;
        this.#touch = touch;
        this.#frameMs = 1000 / maxFps;
        this.#painter = new Painter(this);

        // the callback of the image timer, made once
        this.#onFrameTimer = () => {
            this.#timer = null;
            this.#frame();
        };

        // the sizes of the theme, for the density of the display (once)
        theme._prepare(display.ppi);
        this.#dragThreshold = Math.round(DRAG_THRESHOLD * theme.scale);

        // the fonts of the theme given to the display
        for (const role of Object.keys(theme.fonts)) {
            this.#fonts.set(role, this.#fontOf(theme.fonts[role]));
        }

        // the icon fonts too
        for (const file of theme.icons) {
            this.#iconFonts.push(display.font(file));
        }

        // what no component covers takes the theme's background
        display.background = theme.colors.background ?? display.background;
        DISPLAYS_IN_USE.add(display);

        // the finger
        touch?.onChange(() => {
            this.#onTouch();
        });
    }

    /**
     * The width of the screen, pixels.
     */
    get width() {
        return this.display.width;
    }

    /**
     * The height of the screen, pixels.
     */
    get height() {
        return this.display.height;
    }

    /**
     * The page shown; null: none.
     */
    get page() {
        const top = this.#stack[this.#stack.length - 1];
        return top === undefined ? null : top.page;
    }

    /**
     * True when a page is under the one shown (pop() goes back to it).
     */
    get canGoBack() {
        return this.#stack.length > 1;
    }

    /**
     * Shows 'page' (a component, or a function that makes it) instead of
     * every page there.
     */
    show(page) {
        // the pages there, closed
        while (this.#stack.length > 0) {
            this.#cover(this.#stack.pop());
        }

        // the new one, alone
        this.#open({ source: page, page: null });
    }

    /**
     * Shows 'page' over the one there, which pop() shows again: a component
     * is kept with its state, a function makes the page again each time it
     * is shown (and the page is freed while covered).
     */
    push(page) {
        // the page there, covered
        const top = this.#stack[this.#stack.length - 1];
        if (top !== undefined) {
            this.#cover(top);
        }

        // the new one, on top
        this.#open({ source: page, page: null });
    }

    /**
     * Closes the page shown and shows the one under it again. False (nothing
     * done) when it is the last page.
     */
    pop() {
        // the last page (or none): kept, false
        if (this.#stack.length <= 1) {
            return false;
        }

        // the top closed, the one under it shown again
        this.#cover(this.#stack.pop());
        const under = this.#stack.pop();
        this.#open(under);
        return true;
    }

    /**
     * Stops the interface: the Touch's onChange is given back, the pages are
     * closed, no image any more. The display and the touch stay the
     * program's.
     */
    close() {
        // stopped already: nothing to do
        if (this.#isClosed) {
            return;
        }

        // the finger, the images
        this.#isClosed = true;
        this.#touch?.onChange(null);
        this.#momentum.stop();
        clearTimeout(this.#timer);
        this.#timer = null;

        // the pages
        while (this.#stack.length > 0) {
            this.#cover(this.#stack.pop());
        }

        // the fonts dropped, the display free for another Ui
        this.#fonts.clear();
        this.#iconFonts = [];
        DISPLAYS_IN_USE.delete(this.display);
    }

    /**
     * Adds a rectangle of the screen to draw again at the next image.
     */
    _invalidate(rect) {
        // on the screen, at least a pixel; off the screen or stopped:
        // nothing to draw
        const screen = screenRect(this.display);
        let area = intersection(rect, screen);
        if (area === null || this.#isClosed) {
            return;
        }

        // merged with the areas it overlaps or nearly fills with
        const areas = this.#areas;
        for (let index = 0; index < areas.length; index++) {
            const other = areas[index];
            const joined = union(area, other);
            const isWorthMerging = overlaps(area, other) || growsLittle(area, other, joined);
            if (isWorthMerging) {
                areas.splice(index, 1);
                area = joined;
                // -1: the loop starts again at the first area (the larger
                // area may now meet one already passed)
                index = -1;
            }
        }

        // kept
        areas.push(area);

        // too many: the two that grow the least, merged
        while (areas.length > MOST_AREAS) {
            this.#mergeClosest();
        }

        // drawn at the next image
        this.#schedule();
    }

    /**
     * The whole page is laid out again before the next image.
     */
    _requestLayout() {
        this.#needsLayout = true;
        this.#schedule();
    }

    /**
     * 'component' changed (its content, its children, its style): before the
     * next image, the page is laid out again from it, as high as sizes
     * change (see Component._layoutLimit()).
     */
    _layoutFrom(component) {
        this.#changed.add(component);
        this.#schedule();
    }

    /**
     * 'component' asks for images: its _tick(now) is called before each one
     * while it returns true.
     */
    _animate(component) {
        this.#animated.add(component);
        this.#schedule();
    }

    /**
     * The font of a style: its 'font' role (or a font of Display.font()
     * given as it is); an unknown role: 'normal'.
     */
    _font(style) {
        // a font handle given as it is: that one
        const font = style.font;
        if (isObject(font)) {
            return font;
        }

        // a role; unknown: the normal font
        return this.#fonts.get(font) ?? this.#fonts.get("normal");
    }

    /**
     * The icon font closest to the size of the font of 'style'.
     */
    _iconFont(style) {
        // from the first one
        const size = this._font(style).size;
        let closest = this.#iconFonts[0];

        // the one whose size is the nearest (an index loop: no iterator
        // made, each icon drawn)
        const fonts = this.#iconFonts;

        for (let i = 0; i < fonts.length; i++) {
            const font = fonts[i];
            const isCloser = Math.abs(font.size - size) < Math.abs(closest.size - size);
            if (isCloser) {
                closest = font;
            }
        }

        return closest;
    }

    /**
     * The width of an icon drawn with 'style', pixels (0: unknown name).
     */
    _iconWidth(name, style) {
        // an unknown name: no width
        const code = ICONS[name];
        if (code === undefined) {
            return 0;
        }

        return this._textWidth(String.fromCharCode(code), this._iconFont(style));
    }

    /**
     * The width of 'string' in 'font', pixels: kept, a native call each.
     */
    _textWidth(string, font) {
        // measured already: the width kept
        const key = `${font.index}|${font.flags}|${string}`;
        let width = this.#textWidths.get(key);
        if (width !== undefined) {
            return width;
        }

        // measured; the cache emptied when large
        width = this.display.textWidth(string, font);
        if (this.#textWidths.size >= MOST_TEXT_WIDTHS) {
            this.#textWidths.clear();
        }

        // kept for the next time
        this.#textWidths.set(key, width);
        return width;
    }

    /**
     * A font of the theme as a Display.font() handle (a handle given as it
     * is is kept).
     */
    #fontOf(font) {
        const isHandle = isObject(font) && font.bytes !== undefined && font.index !== undefined;
        return isHandle ? font : this.display.font(font);
    }

    /**
     * Shows a page of the stack: made when it is a function, attached, laid
     * out, drawn whole.
     */
    #open(entry) {
        // the page, made again when it was given as a function
        if (entry.page === null) {
            let page = entry.source;
            const isMaker = typeof entry.source === "function";
            if (isMaker) {
                page = entry.source();
            }

            // anything else: an error
            if (!(page instanceof Component)) {
                throw new TypeError("ui: a page must be a Component, or a function that makes one");
            }

            entry.page = page;
        }

        // on top, then attached (it may look at canGoBack)
        this.#stack.push(entry);
        this.#dropFinger();
        entry.page._attach(this);

        // laid out and drawn whole
        this._requestLayout();
        this._invalidate(screenRect(this.display));
    }

    /**
     * Takes a page off the screen (covered or closed): detached; a page made
     * by a function is freed.
     */
    #cover(entry) {
        // no finger on it any more
        this.#dropFinger();
        entry.page?._detach();

        // made by a function: made again when shown again
        if (typeof entry.source === "function") {
            entry.page = null;
        }
    }

    /**
     * Forgets the finger and stops a scroll going on.
     */
    #dropFinger() {
        this.#finger = null;
        this.#momentum.stop();
        this.#scroller = null;
    }

    /**
     * Merges the two areas whose union grows the least.
     */
    #mergeClosest() {
        const areas = this.#areas;
        let best = null;

        // each pair: the one whose union is the least larger than the two
        for (let first = 0; first < areas.length; first++) {
            for (let second = first + 1; second < areas.length; second++) {
                const joined = union(areas[first], areas[second]);
                const growth = surface(joined) - surface(areas[first]) - surface(areas[second]);
                const isBetter = best === null || growth < best.growth;
                if (isBetter) {
                    best = { first, second, joined, growth };
                }
            }
        }

        // that pair, one area
        areas.splice(best.second, 1);
        areas[best.first] = best.joined;
    }

    /**
     * Plans the next image, at most maxFps a second (nothing when one is
     * planned or being made: it plans the next one itself).
     */
    #schedule() {
        // planned, being made, or stopped: nothing more
        if (this.#timer !== null || this.#isDrawing || this.#isClosed) {
            return;
        }

        // the shortest time between two images after the last one (passed
        // already: at once)
        const left = this.#lastFrame + this.#frameMs - Date.now();
        const wait = left > 0 ? left : 0;

        // the image, then
        this.#timer = setTimeout(this.#onFrameTimer, wait);
    }

    /**
     * Makes an image: the animations step, the layout is done again when
     * asked, each changed area is drawn and shown. Plans the next image when
     * something is left.
     */
    async #frame() {
        // an image being made: none planned meanwhile
        this.#isDrawing = true;
        this.#lastFrame = Date.now();

        try {
            // the animations, all at the same time
            const now = Date.now();

            // each one steps (on a copy: a step may add or remove one); one
            // done, or no longer on this Ui, leaves them. None: no copy made
            if (this.#animated.size > 0) {
                for (const component of [...this.#animated]) {
                    const goesOn = component._ui === this && component._tick(now);
                    if (!goesOn) {
                        this.#animated.delete(component);
                    }
                }
            }

            // the layout, which adds the areas of the boxes that moved: the
            // whole page when asked (every measure made again), else from
            // each component that changed
            const page = this.page;
            if (this.#needsLayout && page !== null) {
                this.#needsLayout = false;
                this.#changed.clear();
                this._pass++;
                page._layout(0, 0, this.display.width, this.display.height);
            } else if (page !== null) {
                this.#layoutChanged();
            }

            // the areas, each drawn and shown
            const areas = this.#areas;
            this.#areas = [];
            if (page !== null) {
                await this.#showAreas(page, areas);
            }
        } catch (error) {
            console.log(`ui: ${error.message}`);
        } finally {
            this.#isDrawing = false;
        }

        // more to do: the next image
        const hasMore = this.#areas.length > 0 || this.#animated.size > 0 || this.#needsLayout || this.#changed.size > 0;
        if (hasMore) {
            this.#schedule();
        }
    }

    /**
     * Lays out again what changed since the last image: from each changed
     * component up to the first that keeps its size, which is laid out
     * again in its box (Component._layoutLimit()). The measures of the
     * rest of the page are kept.
     */
    #layoutChanged() {
        // nothing changed: nothing to lay out (no new set made)
        if (this.#changed.size === 0) {
            return;
        }

        // taken: a change made by these layouts waits for the next image
        const changed = this.#changed;
        this.#changed = new Set();

        for (const component of changed) {
            // no longer on the page shown: nothing to lay out
            if (component._ui !== this) {
                continue;
            }

            // the limit, laid out again where it is
            const limit = component._layoutLimit();
            const box = limit.box;
            limit._layout(box.x, box.y, box.width, box.height);
        }
    }

    /**
     * Draws the areas of the page in one display list and shows them at
     * once (with two images on the board, one switch for all); refused by
     * the display (another image going out): they wait for the next image.
     */
    async #showAreas(page, areas) {
        // nothing changed: nothing to show
        if (areas.length === 0) {
            return;
        }

        // the components there, added to the display list
        const display = this.display;
        this.#painter.paintAreas(page, areas);
        this.#warnWhenFull();

        // shown, or stopped meanwhile: done
        const isShown = await display.show(areas);
        if (this.#isClosed || isShown) {
            return;
        }

        // refused: the list dropped
        display.clear();

        // the areas kept, drawn again at the next image
        for (const area of areas) {
            this._invalidate(area);
        }
    }

    /**
     * Tells once that the display list was too small for an image (commands
     * dropped: something is missing on the screen).
     */
    #warnWhenFull() {
        // nothing dropped, or told already: silent
        const display = this.display;
        if (display.dropped === 0 || this.#hasWarned) {
            return;
        }

        // told once
        this.#hasWarned = true;
        console.log(`ui: the display list was full (${display.dropped} commands dropped): give the Display more room, new Display({ commands })`);
    }

    /**
     * The Touch changed: a finger put down, moved, or lifted.
     */
    #onTouch() {
        // no page, or stopped: the finger ignored
        const touch = this.#touch;
        if (this.page === null || this.#isClosed) {
            return;
        }

        // no finger: the one there lifts, nothing else
        if (touch.count === 0) {
            if (this.#finger !== null) {
                this.#lift();
            }
            return;
        }

        // the first finger: put down, or moved
        const { x, y } = touch.points[0];
        if (this.#finger === null) {
            this.#putDown(x, y);
        } else {
            this.#move(x, y);
        }
    }

    /**
     * A finger put down at (x, y): the component under it, then the first
     * of it and its parents that takes it (onPointerDown() true). A finger
     * that stops a scroll going on is given to nobody (no click).
     */
    #putDown(x, y) {
        // a scroll going on: stopped
        const wasScrolling = this.#momentum.isRunning;
        this.#stopScroll();

        // the deepest component under it, and the first that takes it
        const target = this.page._hit(x, y) ?? this.page;
        let owner = null;
        if (!wasScrolling) {
            for (let component = target; component !== null; component = component.parent) {
                // onPointerDown() true: the component takes the finger
                const isTaken = component._isEnabled() && component.onPointerDown(this.#event(component, x, y));
                if (isTaken) {
                    // taken: its parents do not see it
                    owner = component;
                    break;
                }
            }
        }

        // kept at once by a component that scrolling must not take
        const keepsIt = owner !== null && owner._style(MAIN, owner._states).touchAction === "none";
        const mode = keepsIt ? CONTROL : PENDING;

        // the finger
        this.#finger = {
            target,                 // the component under it
            owner,                  // the component it was given to; null: nobody
            mode,                   // PENDING, CONTROL or SCROLLING
            startX: x,              // where it was put down
            startY: y,
            x,                      // where it is
            y,
            anchorX: 0,             // where it was when the scroll started
            anchorY: 0,
            anchorScrollX: 0,       // the scroll position then
            anchorScrollY: 0,
        };

        // its speed measured from here
        this.#momentum.reset();
    }

    /**
     * The finger moved to (x, y): to its owner, or it scrolls a container.
     */
    #move(x, y) {
        // where it is now
        const finger = this.#finger;
        finger.x = x;
        finger.y = y;

        // far enough: a container that can scroll that way takes it, else
        // its owner keeps it
        if (finger.mode === PENDING) {
            const isFarX = Math.abs(x - finger.startX) >= this.#dragThreshold;
            const isFar = isFarX || Math.abs(y - finger.startY) >= this.#dragThreshold;

            // not far yet: nothing (a click if it lifts)
            if (!isFar) {
                return;
            }

            this.#leavePending(x, y);
        }

        // its owner's: nothing scrolls
        if (finger.mode === CONTROL) {
            finger.owner?.onPointerMove(this.#event(finger.owner, x, y));
            return;
        }

        // the content follows the finger
        this.#momentum.track(x, y);
        const scrollX = finger.anchorScrollX - (x - finger.anchorX);
        const scrollY = finger.anchorScrollY - (y - finger.anchorY);
        this.#scroller.scrollTo(scrollX, scrollY);
    }

    /**
     * The finger went far: the first of the component under it and its
     * parents that can scroll in its main direction takes it (its owner gets
     * onPointerCancel()); none: its owner keeps it.
     */
    #leavePending(x, y) {
        // its main direction
        const finger = this.#finger;
        const isVertical = Math.abs(y - finger.startY) >= Math.abs(x - finger.startX);

        // the container that scrolls that way
        let scroller = null;

        for (let component = finger.target; component !== null; component = component.parent) {
            if (component._canScroll(isVertical)) {
                // the nearest one: that one
                scroller = component;
                break;
            }
        }

        // none: its owner keeps it
        if (scroller === null) {
            finger.mode = CONTROL;
            return;
        }

        // the owner loses it; the scroll starts here (no jump of the threshold)
        finger.owner?.onPointerCancel(this.#event(finger.owner, x, y));
        finger.owner = null;
        finger.mode = SCROLLING;
        finger.anchorX = x;
        finger.anchorY = y;
        finger.anchorScrollX = scroller.scrollX;
        finger.anchorScrollY = scroller.scrollY;
        this.#scroller = scroller;
        scroller._setScrolling(true);
    }

    /**
     * The finger lifts: to its owner (a click when still on it), or the end
     * of a scroll, which may go on (momentum).
     */
    #lift() {
        // no finger any more
        const finger = this.#finger;
        this.#finger = null;

        // not scrolling: its owner's, and done
        if (finger.mode !== SCROLLING) {
            finger.owner?.onPointerUp(this.#event(finger.owner, finger.x, finger.y));
            return;
        }

        // how far the content can go
        const scroller = this.#scroller;
        const mostX = Math.max(0, scroller._contentWidth - scroller._viewWidth);
        const mostY = Math.max(0, scroller._contentHeight - scroller._viewHeight);

        // the scroll goes on when the finger was fast, until the momentum
        // stops
        const goesOn = this.#momentum.start(scroller.scrollX, scroller.scrollY, mostX, mostY, (scrollX, scrollY) => {
            scroller.scrollTo(scrollX, scrollY);
            if (!this.#momentum.isRunning) {
                this.#stopScroll();
            }
        });

        // else it ends here
        if (!goesOn) {
            this.#stopScroll();
        }
    }

    /**
     * Ends a scroll: no momentum, no scroll bars.
     */
    #stopScroll() {
        this.#momentum.stop();
        this.#scroller?._setScrolling(false);
        this.#scroller = null;
    }

    /**
     * A pointer event for 'component': where the finger is in it (offsetX,
     * offsetY) and on the screen (clientX, clientY), as the web's.
     */
    #event(component, x, y) {
        const box = component.box;
        return { target: component, offsetX: x - box.x, offsetY: y - box.y, clientX: x, clientY: y };
    }
}
