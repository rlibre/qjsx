/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/component" of the standard library: Component (its
// styles, its layout by flexbox, the layout from a change) and the
// containers VBox and HBox. A program imports "stdlib/ui".

import { ACTIVE, DISABLED, MAIN, clamp, intersection, contains, parseRule, nextRuleOrder } from "./base";

// ### Constants ###############################################################

// The style properties that hold a color: a string there is a color role of
// the theme ("primary"...).
const COLOR_PROPERTIES = ["backgroundColor", "borderColor", "color"];

// What a property is when no rule gives it. 'color' and 'font' undefined:
// inherited.
const DEFAULTS = {
    width: undefined,               // pixels, "n%" of the parent's content, or undefined: the content's
    height: undefined,              // the same, for the height
    flex: 0,                       // share of the free room along the parent's direction, from 0
    flexDirection: "column",        // "column" | "row"
    flexWrap: "nowrap",             // "nowrap" | "wrap"
    justifyContent: "flex-start",   // "flex-start" | "center" | "flex-end" | "space-between"
    alignItems: "stretch",          // "stretch" | "flex-start" | "center" | "flex-end"
    alignSelf: undefined,           // the same, for one child; undefined: its parent's alignItems
    gap: 0,                         // pixels between the children
    padding: 0,                     // n, [vertical, horizontal] or [top, right, bottom, left]
    position: "relative",           // "relative" | "absolute"
    left: undefined,                // pixels, for position: "absolute"
    top: undefined,                 // the same, from the top
    right: undefined,               // the same, from the right
    bottom: undefined,              // the same, from the bottom
    overflowX: "visible",           // "visible" | "hidden" | "scroll"
    overflowY: "visible",           // the same, vertically
    display: "flex",                // "flex" | "none"
    backgroundColor: null,          // 0xRRGGBB or a color role; null: nothing drawn
    borderColor: null,              // the same, for the border
    borderWidth: 0,                 // pixels
    borderRadius: 0,                // pixels, of the corners
    color: undefined,               // of texts and icons
    font: undefined,                // a font role of the theme, or a font of Display.font()
    textAlign: "left",              // "left" | "center" | "right"
    touchAction: "auto",            // "auto" | "none": the component keeps the finger
};

// The order of the 'style' option of a component: after every other rule.
const LAST_RULE = Number.MAX_SAFE_INTEGER;

// #############################################################################

// ### Module state ############################################################

// The class chains: constructor -> { names, types } from itself up to
// Component (names for the selectors, types for their static defaults).
const CHAINS = new Map();

// #############################################################################

// ### Helpers #################################################################

/**
 * A size of a style ('width', 'height') in pixels: a number as it is, "n%"
 * of 'available'; undefined: none given (the content's).
 */
function sizeOf(value, available) {
    // in pixels: as it is
    if (typeof value === "number") {
        return value;
    }

    // a share of the room: rounded to a pixel
    const isPercent = typeof value === "string" && value.endsWith("%");
    if (isPercent) {
        return Math.round(available * parseFloat(value) / 100);
    }

    // none given
    return undefined;
}

/**
 * A padding as [top, right, bottom, left]: from n, [vertical, horizontal]
 * or [top, right, bottom, left].
 */
function paddingOf(value) {
    // one number: the same on the four sides
    if (typeof value === "number") {
        return [value, value, value, value];
    }

    // two: vertical and horizontal, each on its two sides
    if (value.length === 2) {
        return [value[0], value[1], value[0], value[1]];
    }

    // four sides given already
    return value;
}

/**
 * The class names of a 'className' option: separated by spaces, empty
 * names left out.
 */
function classNamesOf(text) {
    const names = [];

    for (const name of text.split(" ")) {
        // two spaces in a row, or one at an end: no name there
        const isEmpty = name === "";
        if (!isEmpty) {
            names.push(name);
        }
    }

    return names;
}

/**
 * The farthest a content can scroll along one axis, pixels: what does not
 * fit in the view (0 when it fits).
 */
function mostScroll(contentLength, viewLength) {
    // what does not fit; nothing when it all fits (a plain comparison: no
    // native call, each layout)
    const beyond = contentLength - viewLength;
    return beyond > 0 ? beyond : 0;
}

/**
 * The length of a line across: its highest child (its widest in a column).
 */
function crossOfLine(line, sizes, isRow) {
    let tallest = 0;

    for (let index = line.start; index < line.end; index++) {
        // a plain comparison: no native call (each child, each layout)
        const across = isRow ? sizes[index].height : sizes[index].width;
        if (across > tallest) {
            tallest = across;
        }
    }

    return tallest;
}

/**
 * Comparator of the rules that apply, the weakest first: fewer states,
 * then the older.
 */
function byStrength(a, b) {
    // fewer states: weaker
    const stateDifference = a.stateCount - b.stateCount;
    if (stateDifference !== 0) {
        return stateDifference;
    }

    // as many states: the older is weaker
    return a.order - b.order;
}

/**
 * An empty table of the resolved styles of one part: a place for each
 * combination of the states (ACTIVE | CHECKED | DISABLED: 0 to 7), null
 * until resolved. Filled with null rather than left with holes: QuickJS keeps
 * such an array as a plain table of values, the fastest to read.
 */
function emptyStyleTable() {
    return [null, null, null, null, null, null, null, null];
}

/**
 * The class chain of a component's constructor, from itself up to
 * Component: { names, types } (made once per class).
 */
function chainOf(constructor) {
    // made already for that class: the same chain
    let chain = CHAINS.get(constructor);
    if (chain !== undefined) {
        return chain;
    }

    // up the prototypes of the constructor, to Component
    chain = { names: [], types: [] };

    for (let type = constructor; typeof type === "function"; type = Object.getPrototypeOf(type)) {
        chain.names.push(type.name);
        chain.types.push(type);

        // Component reached: the chain ends with it
        if (type === Component) {
            break;
        }
    }

    // kept for the other components of that class
    CHAINS.set(constructor, chain);
    return chain;
}

/**
 * Splits children measured as 'sizes' into lines along the main axis
 * ('mainSize' long): one line unless 'wraps'. Returns [{ start, end }]
 * (end excluded).
 */
function splitLines(sizes, isRow, mainSize, gap, wraps) {
    const lines = [];
    let start = 0;
    let used = 0;

    for (let index = 0; index < sizes.length; index++) {
        // its length along the line, and the line with it
        const main = isRow ? sizes[index].width : sizes[index].height;
        const isFirst = index === start;
        const needed = isFirst ? main : used + gap + main;

        // too long: it starts the next line
        const isNewLine = wraps && !isFirst && needed > mainSize;
        if (isNewLine) {
            lines.push({ start, end: index });
            start = index;
            used = main;
        } else {
            used = needed;
        }
    }

    // the last line, unless there is no child
    if (sizes.length > 0) {
        lines.push({ start, end: sizes.length });
    }

    return lines;
}

// ### Component ###############################################################

/**
 * A rectangle of the interface, laid out in its parent, drawn by draw(ctx),
 * which may hold other components. A program's component is a subclass that
 * draws itself (draw), measures its content (measureContent) and reacts to
 * the finger (onPointerDown...).
 */
export class Component {
    parent = null;                  // the component that holds it; null: none (a page)
    children = [];                  // the components it holds, in drawing order
    // where it is, screen pixels; zeros until it is laid out
    box = { x: 0, y: 0, width: 0, height: 0 };
    _ui = null;                     // the Ui of the page shown it is in; null: not shown
    _states = 0;                    // ACTIVE | CHECKED | DISABLED
    // its box without padding and border, screen pixels
    _inner = { x: 0, y: 0, width: 0, height: 0 };
    _viewWidth = 0;                 // the inner width, where its content is seen
    _viewHeight = 0;                // the inner height, where its content is seen
    _contentWidth = 0;              // the width of its content (larger than the view: it may scroll)
    _contentHeight = 0;             // the height of its content (the same)
    _isScrolling = false;           // a finger or a momentum moves its content: scroll bars shown
    _onClick;                       // the 'onClick' option; undefined: none
    #classes;                       // its class names (className split)
    #localRules = [];               // rules of addStyle() and of the 'style' option
    #styles = new Map();            // part -> its resolved styles, indexed by states (emptyStyleTable())
    #main = null;                   // the resolved style of the main part in #mainStates (most asked)
    #mainStates = -1;               // the states #main is for; -1: none kept
    #stylesVersion = -1;            // the theme version they were resolved with
    #hidden;                        // 'hidden': not laid out, not drawn
    #scrollX = 0;                   // the point of the content at the left of the view, pixels
    #scrollY = 0;                   // the point of the content at the top of the view, pixels
    // its measure, kept for the layout pass until a change; pass -1: none kept
    #measure = { pass: -1, availableWidth: 0, availableHeight: 0, width: 0, height: 0 };

    /**
     * Options: 'className' (class names separated by spaces, for the
     * selectors ".name"), 'style' (style properties of this component only,
     * over every rule), 'disabled', 'hidden', 'children' (components it
     * holds), 'onClick(event)'.
     */
    constructor({ className = "", style, disabled = false, hidden = false, children = [], onClick } = {}) {
        // its classes, whether it is shown, its click
        this.#classes = classNamesOf(className);
        this.#hidden = hidden;
        this._onClick = onClick;

        // disabled from the start: state ':disabled'
        if (disabled) {
            this._states |= DISABLED;
        }

        // its own style, over every rule
        if (style !== undefined) {
            this.#localRules.push(parseRule("", style, LAST_RULE));
        }

        // the children it holds, in their order
        for (const child of children) {
            this.add(child);
        }
    }

    /**
     * The Ui showing it; null: not on the page shown.
     */
    get ui() {
        return this._ui;
    }

    /**
     * Its class names, separated by spaces.
     */
    get className() {
        return this.#classes.join(" ");
    }

    /**
     * Sets its class names (separated by spaces): its styles resolved again.
     */
    set className(value) {
        this.#classes = classNamesOf(value);
        this._restyle();
    }

    /**
     * True: it and its children receive no finger (state ':disabled').
     */
    get disabled() {
        return (this._states & DISABLED) !== 0;
    }

    /**
     * Disables or enables it (state ':disabled').
     */
    set disabled(value) {
        this._setState(DISABLED, value);
    }

    /**
     * True: not laid out, not drawn (as HTML's hidden).
     */
    get hidden() {
        return this.#hidden;
    }

    /**
     * Hides or shows it: its parent lays it out again.
     */
    set hidden(value) {
        // already so: nothing changes
        if (value === this.#hidden) {
            return;
        }

        // its place drawn again, shown or not; its parent lays it out
        this.invalidate();
        this.#hidden = value;
        this.#placementChanged();
    }

    /**
     * The point of its content at its left, pixels (a container that
     * scrolls).
     */
    get scrollX() {
        return this.#scrollX;
    }

    /**
     * The point of its content at its top, pixels.
     */
    get scrollY() {
        return this.#scrollY;
    }

    /**
     * Its box without padding and border, screen pixels (from its last
     * layout): where a component draws its own content.
     */
    get contentBox() {
        return this._inner;
    }

    /**
     * Adds 'child' at the end of its children (or before 'index'); taken
     * from its former parent.
     */
    add(child, index = this.children.length) {
        // taken from its former parent
        child.parent?.remove(child);

        // among its children, shown with it when it is shown
        this.children.splice(index, 0, child);
        child.parent = this;
        if (this._ui !== null) {
            child._attach(this._ui);
        }

        // laid out and drawn again
        this._changed();
        return child;
    }

    /**
     * Takes 'child' out of its children.
     */
    remove(child) {
        // not one of its children: nothing to do
        const index = this.children.indexOf(child);
        if (index < 0) {
            return;
        }

        // its place drawn again, then it is gone
        child.invalidate();
        this.children.splice(index, 1);
        child._detach();
        child.parent = null;
        this._changed();
    }

    /**
     * Draws it again at the next image (its look changed, not its size):
     * all of it, or only 'area' (a rectangle of the screen, cut to its box),
     * when a small part of a large component changed.
     */
    invalidate(area = null) {
        // the area out of its box: nothing to draw again
        const changed = area === null ? this.box : intersection(area, this.box);
        if (changed === null) {
            return;
        }

        // drawn again by its Ui, when it is shown
        this._ui?._invalidate(changed);
    }

    /**
     * Adds style properties for this component only, for a selector without
     * type (".class", ":state", "::part"; "" = itself), over the ones added
     * before at equal states.
     */
    addStyle(style, selector = "") {
        // the newest of its rules, then its styles resolved again
        this.#localRules.push(parseRule(selector, style, nextRuleOrder()));
        this._restyle();
    }

    /**
     * Scrolls its content to (x, y), kept within it: what it holds moves,
     * it is drawn again.
     */
    scrollTo(x, y) {
        // within the content
        const mostX = mostScroll(this._contentWidth, this._viewWidth);
        const mostY = mostScroll(this._contentHeight, this._viewHeight);
        const scrollX = clamp(Math.round(x), 0, mostX);
        const scrollY = clamp(Math.round(y), 0, mostY);

        // already there: nothing moves
        const moveX = scrollX - this.#scrollX;
        const moveY = scrollY - this.#scrollY;
        const isStill = moveX === 0 && moveY === 0;
        if (isStill) {
            return;
        }

        // its children move the other way, without a layout
        this.#scrollX = scrollX;
        this.#scrollY = scrollY;

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            child._shiftBoxes(-moveX, -moveY);
        }

        // its view drawn again
        this.invalidate();
    }

    /**
     * Draws it: its background and border (style of its main part). A
     * subclass draws more after super.draw(ctx).
     */
    draw(ctx) {
        ctx.fillBox(this.box, ctx.style());
    }

    /**
     * A finger put down on it (or on a child that did not take it): true
     * to take it (its moves and its lift come here). By default taken when
     * it has an onClick (state ':active' while pressed).
     */
    onPointerDown(event) {
        // no onClick: finger not taken (it goes on to its parent)
        if (this._onClick === undefined) {
            return false;
        }

        // pressed: state ':active'; finger taken
        this._setState(ACTIVE, true);
        return true;
    }

    /**
     * The finger it took moved.
     */
    onPointerMove(event) {
        // nothing by default
    }

    /**
     * The finger it took lifted: a click when it lifts on it.
     */
    onPointerUp(event) {
        // no longer pressed
        this._setState(ACTIVE, false);

        // lifted on it: a click
        const isOnIt = contains(this.box, event.clientX, event.clientY);
        if (isOnIt) {
            this._onClick?.(event);
        }
    }

    /**
     * The finger it took was taken by a container that scrolls.
     */
    onPointerCancel(event) {
        this._setState(ACTIVE, false);
    }

    /**
     * The size of its content (without padding and border) in the room
     * given, for the layout: by default its children laid out by flexbox.
     */
    measureContent(availableWidth, availableHeight, style) {
        // the children in the flow, measured
        const isRow = style.flexDirection === "row";
        const sizes = [];

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            if (child._inFlow()) {
                sizes.push(child._measure(availableWidth, availableHeight));
            }
        }

        // their lines, end to end along the main axis, side by side across
        const gap = style.gap;
        const mainSize = isRow ? availableWidth : availableHeight;
        const wraps = style.flexWrap === "wrap";
        const lines = splitLines(sizes, isRow, mainSize, gap, wraps);
        let main = 0;
        let cross = 0;

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            // its children and the gaps between them, along
            let lineMain = gap * (line.end - line.start - 1);

            for (let index = line.start; index < line.end; index++) {
                lineMain += isRow ? sizes[index].width : sizes[index].height;
            }

            // the longest line, and the lines one after the other across
            if (lineMain > main) {
                main = lineMain;
            }
            cross += crossOfLine(line, sizes, isRow);
        }

        // the gaps between the lines, then along and across as a size
        if (lines.length > 1) {
            cross += gap * (lines.length - 1);
        }
        return isRow ? { width: main, height: cross } : { width: cross, height: main };
    }

    /**
     * Lays out its children in its inner box: by default flexbox ('style'
     * is its main style). Sets the size of its content.
     */
    _layoutChildren(inner, style) {
        // the children in the flow, each measured, with its main style
        const flow = [];
        const sizes = [];
        const styles = [];

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            // out of the flow (hidden, absolute): not placed here
            if (!child._inFlow()) {
                continue;
            }

            flow.push(child);
            sizes.push(child._measure(inner.width, inner.height));
            styles.push(child._style(MAIN, child._states));
        }

        // its axes: the room along and across
        const isRow = style.flexDirection === "row";
        const mainSize = isRow ? inner.width : inner.height;
        const crossSize = isRow ? inner.height : inner.width;
        const gap = style.gap;
        const wraps = style.flexWrap === "wrap";

        // the lines, their lengths and the room left on each
        const lines = splitLines(sizes, isRow, mainSize, gap, wraps);
        const mains = this.#lineLengths(lines, sizes, styles, isRow, mainSize, gap);

        // across: each line as high as its highest child (one line: the box)
        let extentMain = 0;
        let extentCross = 0;

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const tallest = crossOfLine(line, sizes, isRow);
            line.cross = wraps ? tallest : crossSize;

            // the longest line, the lines across (plain comparisons: no
            // native call)
            if (line.used > extentMain) {
                extentMain = line.used;
            }
            const largerCross = crossSize > tallest ? crossSize : tallest;
            extentCross += wraps ? tallest : largerCross;
        }

        // the gaps between the lines
        if (lines.length > 1) {
            extentCross += gap * (lines.length - 1);
        }

        // the content, and the scroll kept within it
        this._contentWidth = isRow ? extentMain : extentCross;
        this._contentHeight = isRow ? extentCross : extentMain;
        this._clampScroll();

        // each child placed: along its line by justifyContent, across by
        // alignItems / alignSelf, moved by the scroll
        let crossAt = 0;

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            this.#placeLine(line, crossAt, flow, sizes, styles, mains, inner, style, isRow);
            crossAt += line.cross + gap;
        }
    }

    /**
     * The length of each child along its line: its measure, or its share of
     * the room left for 'flex' children (from 0). Sets on each line 'free'
     * (room left after it) and 'used'.
     */
    #lineLengths(lines, sizes, styles, isRow, mainSize, gap) {
        // the length of each child, by its index in the flow
        const mains = new Array(sizes.length);

        // an index loop: no iterator made (each layout or image)
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            // the fixed lengths, and the flex of the others
            let fixed = gap * (line.end - line.start - 1);
            let totalFlex = 0;

            for (let index = line.start; index < line.end; index++) {
                const flex = styles[index].flex;
                if (flex > 0) {
                    // a share of the room: given below
                    totalFlex += flex;
                    mains[index] = 0;
                } else {
                    // its measure
                    mains[index] = isRow ? sizes[index].width : sizes[index].height;
                    fixed += mains[index];
                }
            }

            // the room left shared by flex, rounded so that the shares add up
            const free = mainSize - fixed;
            const hasShares = free > 0 && totalFlex > 0;
            if (hasShares) {
                let flexSoFar = 0;
                let given = 0;

                for (let index = line.start; index < line.end; index++) {
                    const flex = styles[index].flex;
                    if (flex > 0) {
                        flexSoFar += flex;
                        const until = Math.round(free * flexSoFar / totalFlex);
                        mains[index] = until - given;
                        given = until;
                    }
                }
            }

            // the room left after the line, and the length it takes
            const freeLeft = free > 0 ? free : 0;
            line.free = hasShares ? 0 : freeLeft;
            line.used = hasShares ? mainSize : fixed;
        }

        return mains;
    }

    /**
     * Places the children of one line, which starts 'lineCrossAt' pixels
     * across the inner box.
     */
    #placeLine(line, lineCrossAt, flow, sizes, styles, mains, inner, style, isRow) {
        // where the first child starts, and the room between two
        const count = line.end - line.start;
        let mainAt = 0;
        let between = style.gap;
        switch (style.justifyContent) {
            case "center": {
                mainAt = line.free / 2;
                break;
            }
            case "flex-end": {
                mainAt = line.free;
                break;
            }
            case "space-between": {
                if (count > 1) {
                    between += line.free / (count - 1);
                }
                break;
            }
        }

        for (let index = line.start; index < line.end; index++) {
            // across: stretched unless sized that way
            const childStyle = styles[index];
            const align = childStyle.alignSelf ?? style.alignItems;
            const isCrossGiven = (isRow ? childStyle.height : childStyle.width) !== undefined;
            const isStretched = align === "stretch" && !isCrossGiven;
            const measured = isRow ? sizes[index].height : sizes[index].width;
            const cross = isStretched ? line.cross : measured;

            // its offset in the line across, by its alignment
            let crossOffset = 0;
            if (align === "center") {
                crossOffset = (line.cross - cross) >> 1;
            } else if (align === "flex-end") {
                crossOffset = line.cross - cross;
            }

            // placed, moved by the scroll
            const child = flow[index];
            const main = Math.round(mainAt);
            const across = lineCrossAt + crossOffset;
            if (isRow) {
                const x = inner.x + main - this.#scrollX;
                const y = inner.y + across - this.#scrollY;
                child._layout(x, y, mains[index], cross);
            } else {
                const x = inner.x + across - this.#scrollX;
                const y = inner.y + main - this.#scrollY;
                child._layout(x, y, cross, mains[index]);
            }

            // the next one after it and the room between
            mainAt += mains[index] + between;
        }
    }

    /**
     * Its preferred size in the room given (the parent's inner size), with
     * padding and border: the size of its style, or its content's. Kept for
     * the layout pass.
     */
    _measure(availableWidth, availableHeight) {
        // measured already in this pass with this room: the kept size
        const kept = this.#measure;
        const ui = this._ui;
        const isSamePass = ui !== null && kept.pass === ui._pass;
        const isSameRoom = kept.availableWidth === availableWidth && kept.availableHeight === availableHeight;
        const isKept = isSamePass && isSameRoom;
        if (isKept) {
            return kept;
        }

        // kept for this pass and this room (pass -1: never valid)
        kept.pass = ui === null ? -1 : ui._pass;
        kept.availableWidth = availableWidth;
        kept.availableHeight = availableHeight;
        kept.width = 0;
        kept.height = 0;

        // not shown: no size
        const isShown = ui !== null && this._isShown();
        if (!isShown) {
            return kept;
        }

        // the size given by its style, and its insets
        const style = this._style(MAIN, this._states);
        const width = sizeOf(style.width, availableWidth);
        const height = sizeOf(style.height, availableHeight);
        const insets = style.insets;
        const insetWidth = insets[1] + insets[3];
        const insetHeight = insets[0] + insets[2];

        // a size not given: its content's, in the room left inside
        let content = null;
        const needsContent = width === undefined || height === undefined;
        if (needsContent) {
            const roomWidth = (width ?? availableWidth) - insetWidth;
            const roomHeight = (height ?? availableHeight) - insetHeight;
            content = this.measureContent(roomWidth, roomHeight, style);
        }

        // the given size, else the content's with its insets
        kept.width = width ?? (content.width + insetWidth);
        kept.height = height ?? (content.height + insetHeight);
        return kept;
    }

    /**
     * Sets its box, lays out its children in it (absolute ones in its box
     * without border).
     */
    _layout(x, y, width, height) {
        // its box (drawn again where it changed)
        this._setBox(x, y, width, height);

        // its inner box: without padding and border
        const style = this._style(MAIN, this._states);
        const insets = style.insets;
        const inner = this._inner;
        // (plain comparisons, not Math.max: no native call, each layout)
        const innerWidth = width - insets[1] - insets[3];
        const innerHeight = height - insets[0] - insets[2];
        inner.x = x + insets[3];
        inner.y = y + insets[0];
        inner.width = innerWidth > 0 ? innerWidth : 0;
        inner.height = innerHeight > 0 ? innerHeight : 0;
        this._viewWidth = inner.width;
        this._viewHeight = inner.height;

        // the children in the flow
        this._layoutChildren(inner, style);

        // then the absolute ones
        // (an index loop: no iterator made (each layout or image))
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            const isAbsolute = child._isShown() && child._style(MAIN, child._states).position === "absolute";
            if (isAbsolute) {
                this.#layoutAbsolute(child, style);
            }
        }
    }

    /**
     * Places a child of position: "absolute" by its left / top / right /
     * bottom in this box without its border.
     */
    #layoutAbsolute(child, style) {
        // its border, left out of the room
        const border = style.borderWidth;

        // the room: the box without border
        const room = {
            x: this.box.x + border,
            y: this.box.y + border,
            width: this.box.width - 2 * border,
            height: this.box.height - 2 * border,
        };

        // its size: given, from two opposite sides, or measured
        const childStyle = child._style(MAIN, child._states);
        const measured = child._measure(room.width, room.height);
        let width = sizeOf(childStyle.width, room.width);
        let height = sizeOf(childStyle.height, room.height);
        if (width === undefined) {
            const hasBothSides = childStyle.left !== undefined && childStyle.right !== undefined;
            width = hasBothSides ? room.width - childStyle.left - childStyle.right : measured.width;
        }

        if (height === undefined) {
            const hasBothSides = childStyle.top !== undefined && childStyle.bottom !== undefined;
            height = hasBothSides ? room.height - childStyle.top - childStyle.bottom : measured.height;
        }

        // its place: from the left (or the right), from the top (or the bottom)
        let x = room.x;
        if (childStyle.left !== undefined) {
            x = room.x + childStyle.left;
        } else if (childStyle.right !== undefined) {
            x = room.x + room.width - childStyle.right - width;
        }

        let y = room.y;
        if (childStyle.top !== undefined) {
            y = room.y + childStyle.top;
        } else if (childStyle.bottom !== undefined) {
            y = room.y + room.height - childStyle.bottom - height;
        }

        // laid out there, moved by the scroll
        child._layout(x - this.#scrollX, y - this.#scrollY, width, height);
    }

    /**
     * Sets its box; a change draws its former and its new place again.
     */
    _setBox(x, y, width, height) {
        // the same box: nothing to draw again
        const box = this.box;
        const isSame = box.x === x && box.y === y && box.width === width && box.height === height;
        if (isSame) {
            return;
        }

        // its former place drawn again, then its new one
        this.invalidate();
        box.x = x;
        box.y = y;
        box.width = width;
        box.height = height;
        this.invalidate();
    }

    /**
     * Moves its box and those of its children (its parent scrolled): no
     * layout, nothing drawn (the parent draws its view again).
     */
    _shiftBoxes(moveX, moveY) {
        // its own boxes
        this.box.x += moveX;
        this.box.y += moveY;
        this._inner.x += moveX;
        this._inner.y += moveY;

        // its children with it
        // (an index loop: no iterator made (each layout or image))
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            child._shiftBoxes(moveX, moveY);
        }
    }

    /**
     * Keeps the scroll position within the content (after a layout).
     */
    _clampScroll() {
        // no farther than what does not fit in the view, each way
        const mostX = mostScroll(this._contentWidth, this._viewWidth);
        const mostY = mostScroll(this._contentHeight, this._viewHeight);
        this.#scrollX = clamp(this.#scrollX, 0, mostX);
        this.#scrollY = clamp(this.#scrollY, 0, mostY);
    }

    /**
     * True when its content can scroll vertically (or horizontally): its
     * style says "scroll" that way and the content is larger than the view.
     */
    _canScroll(isVertical) {
        // vertically: by overflowY and the heights
        const style = this._style(MAIN, this._states);
        if (isVertical) {
            return style.overflowY === "scroll" && this._contentHeight > this._viewHeight;
        }

        // horizontally: by overflowX and the widths
        return style.overflowX === "scroll" && this._contentWidth > this._viewWidth;
    }

    /**
     * A finger or a momentum moves its content (scroll bars shown) or
     * stopped.
     */
    _setScrolling(isScrolling) {
        // its scroll bars drawn or erased
        this._isScrolling = isScrolling;
        this.invalidate();
    }

    /**
     * True when its children are cut to its inner box (overflow not
     * "visible").
     */
    _clips() {
        const style = this._style(MAIN, this._states);
        return style.overflowX !== "visible" || style.overflowY !== "visible";
    }

    /**
     * The box its children are cut to, when it clips them.
     */
    _clipBox() {
        return this._inner;
    }

    /**
     * The deepest shown component under (x, y), from this one; null: none.
     */
    _hit(x, y) {
        // not shown: nothing of it under the point
        if (!this._isShown()) {
            return null;
        }

        // out of a component that clips: nothing of it there
        const isInside = contains(this.box, x, y);
        const isCutAway = !isInside && this._clips();
        if (isCutAway) {
            return null;
        }

        // the last drawn first: it is over the others
        for (let index = this.children.length - 1; index >= 0; index--) {
            // a child (or one of its own) is there: the deepest one
            const hit = this.children[index]._hit(x, y);
            if (hit !== null) {
                return hit;
            }
        }

        // none of its children there: itself, when the point is in it
        return isInside ? this : null;
    }

    /**
     * True when neither it nor a parent is disabled.
     */
    _isEnabled() {
        for (let component = this; component !== null; component = component.parent) {
            // disabled there: so is it
            if (component.disabled) {
                return false;
            }
        }

        // none disabled up to the page
        return true;
    }

    /**
     * True when it is laid out and drawn (not hidden, not display: "none").
     */
    _isShown() {
        // hidden by the program: not shown
        if (this.#hidden) {
            return false;
        }

        // on no page: no style known yet, shown
        if (this._ui === null) {
            return true;
        }

        // display: "none" in its style
        return this._style(MAIN, this._states).display !== "none";
    }

    /**
     * True when it takes part in its parent's flexbox (shown, not absolute).
     */
    _inFlow() {
        return this._isShown() && this._style(MAIN, this._states).position !== "absolute";
    }

    /**
     * Sets or clears a state (ACTIVE...): its styles and its children's are
     * resolved again, it is laid out and drawn again.
     */
    _setState(bit, isOn) {
        // already so: nothing changes
        const states = isOn ? this._states | bit : this._states & ~bit;
        if (states === this._states) {
            return;
        }

        // its new states, its styles resolved again
        this._states = states;
        this._restyle();
    }

    /**
     * Its rules or its states changed: the styles of it and its children
     * resolved again, laid out (from its parent: a style may change its
     * place) and drawn again.
     */
    _restyle() {
        // its styles and its children's dropped, then laid out from its parent
        this.#forgetStyles();
        this.#placementChanged();
    }

    /**
     * Its content changed (a text, a child, a style...): drawn again, and
     * laid out again at the next image from it, as high as sizes change
     * (_layoutLimit()), not the whole page. A label whose value changes
     * many times a second then lays out only itself (2026-12-07: on the
     * Open Nextion a layout of the page at each new text was about 15 % of
     * the time of the program).
     */
    _changed() {
        // not on the page shown: laid out when it is
        const ui = this._ui;
        if (ui === null) {
            return;
        }

        // drawn again, laid out from it at the next image
        this.invalidate();
        ui._layoutFrom(this);
    }

    /**
     * Its content changed (a text, an icon): the same as _changed(), under
     * its former name.
     */
    _contentChanged() {
        this._changed();
    }

    /**
     * Where to lay out again after a change in it: the highest of it and its
     * parents whose children move. From it, each is measured again in the
     * room of its last layout; while a size changes, its parent is looked
     * at: when the parent places it by that size, the parent's children
     * move (a stretched child or one with flex is placed by its parent's
     * room, not by its size). The walk ends at the first size that stays
     * the same, or at the page. A component whose size depends on the room
     * it is given ('%', wrapped lines) never ends it: measured in another
     * room by a parent, its size could change.
     */
    _layoutLimit() {
        let limit = this;
        let component = this;

        while (component.parent !== null) {
            // measured again, its former size kept to compare
            const kept = component.#measure;
            const oldWidth = kept.width;
            const oldHeight = kept.height;
            component.#measureAgain();

            // the same size, whatever the room: nothing above it moves, the
            // limit found so far is the one
            const isSameSize = kept.width === oldWidth && kept.height === oldHeight;
            const isSettled = isSameSize && !component.#dependsOnRoom();
            if (isSettled) {
                return limit;
            }

            // placed by that size: its parent lays out its children again
            const parent = component.parent;
            const movesChildren = parent._placesBySize(component, oldWidth, oldHeight);
            if (movesChildren) {
                limit = parent;
            }

            // then the parent's own size
            component = parent;
        }

        // the page reached: its box is the screen, whatever its size
        return limit;
    }

    /**
     * True when the size of 'child' going from oldWidth x oldHeight to its
     * measure now moves its children (flexbox): a length along the line
     * counts unless the child has flex (its share starts from 0); a length
     * across counts unless the child is stretched and stays within the
     * line. A child out of the flow (absolute, hidden) or wrapped lines:
     * always.
     */
    _placesBySize(child, oldWidth, oldHeight) {
        // out of the flow or wrapped lines: lengths decide everything
        const style = this._style(MAIN, this._states);
        const isAlwaysPlaced = !child._inFlow() || style.flexWrap === "wrap";
        if (isAlwaysPlaced) {
            return true;
        }

        // along the line: its new length moves the others, unless it takes
        // a share of the room
        const childStyle = child._style(MAIN, child._states);
        const size = child.#measure;
        const isRow = style.flexDirection === "row";
        const oldMain = isRow ? oldWidth : oldHeight;
        const newMain = isRow ? size.width : size.height;
        const isMainUsed = newMain !== oldMain && childStyle.flex <= 0;
        if (isMainUsed) {
            return true;
        }

        // across: no change, nothing moves
        const oldCross = isRow ? oldHeight : oldWidth;
        const newCross = isRow ? size.height : size.width;
        if (newCross === oldCross) {
            return false;
        }

        // stretched to the line and within it (before and after): its
        // place, its size and the content's size stay the same
        const align = childStyle.alignSelf ?? style.alignItems;
        const isCrossGiven = (isRow ? childStyle.height : childStyle.width) !== undefined;
        const isStretched = align === "stretch" && !isCrossGiven;
        const lineCross = isRow ? this._inner.height : this._inner.width;
        const isWithinLine = oldCross <= lineCross && newCross <= lineCross;
        const staysInPlace = isStretched && isWithinLine;
        return !staysInPlace;
    }

    /**
     * Measures it again in the room of its last measure (the kept size is
     * updated).
     */
    #measureAgain() {
        // the kept size forgotten first (pass -1: never valid), so that it
        // is measured for real
        const kept = this.#measure;
        kept.pass = -1;
        this._measure(kept.availableWidth, kept.availableHeight);
    }

    /**
     * Something its parent places it by changed (shown or hidden, a style:
     * flex, position, alignSelf...): drawn again, and laid out again from
     * its parent (from it when it is the page).
     */
    #placementChanged() {
        // not on the page shown: laid out when it is
        const ui = this._ui;
        if (ui === null) {
            return;
        }

        // drawn again, laid out from its parent (from it: the page)
        this.invalidate();
        ui._layoutFrom(this.parent ?? this);
    }

    /**
     * True when its size may depend on the room it is given: a width or a
     * height in '%', or wrapped lines, in it or in a child of its flow. A
     * component whose width and height are given in pixels depends on
     * nothing.
     */
    #dependsOnRoom() {
        // both sizes given: its children do not matter
        const style = this._style(MAIN, this._states);
        const hasFixedSize = typeof style.width === "number" && typeof style.height === "number";
        if (hasFixedSize) {
            return false;
        }

        // a share of the room, or lines cut to it: it does
        const hasPercent = typeof style.width === "string" || typeof style.height === "string";
        const wraps = style.flexWrap === "wrap";
        if (hasPercent || wraps) {
            return true;
        }

        // the same for the children it measures
        // (an index loop: no iterator made (each layout or image))
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i];
            // a child of its flow does: so does it
            const childDepends = child._inFlow() && child.#dependsOnRoom();
            if (childDepends) {
                return true;
            }
        }

        // nothing in it depends on the room
        return false;
    }

    /**
     * Steps an animation asked by ui._animate(this): true while it goes on.
     */
    _tick(now) {
        // no animation by default: false, it stops at once
        return false;
    }

    /**
     * Shown by 'ui' (its page is shown): it and its children, then
     * _attached().
     */
    _attach(ui) {
        // its Ui; its styles resolved again with its theme
        this._ui = ui;
        this.#forgetStyles();

        // its children too
        for (const child of this.children) {
            child._attach(ui);
        }

        // then told it is shown
        this._attached();
    }

    /**
     * Called once it and its children are shown by a Ui (this._ui set).
     */
    _attached() {
        // nothing by default
    }

    /**
     * No longer shown (its page was covered or closed, or it was removed).
     */
    _detach() {
        // no Ui, no longer scrolling
        this._ui = null;
        this._isScrolling = false;

        // its children too
        for (const child of this.children) {
            child._detach();
        }
    }

    /**
     * The resolved style of one of its parts in 'states': every property,
     * from the defaults, its class's static defaults (main part), then the
     * rules that apply, the weakest first; 'color' and 'font' inherited.
     * Kept until its states, its rules or the theme change; no string is
     * made to find it (this runs many times per component and per image).
     */
    _style(part, states) {
        // resolved with an older theme (version -1: on no page): all dropped
        const ui = this._ui;
        const version = ui === null ? -1 : ui.theme.version;
        const isOutdated = version !== this.#stylesVersion;
        if (isOutdated) {
            this.#dropOwnStyles();
            this.#stylesVersion = version;
        }

        // the main part in the states asked last: the one kept apart
        const isMain = part === MAIN;
        const isMainKept = isMain && states === this.#mainStates;
        if (isMainKept) {
            return this.#main;
        }

        // the table of the part, made the first time it is asked
        let table = this.#styles.get(part);
        if (table === undefined) {
            table = emptyStyleTable();
            this.#styles.set(part, table);
        }

        // its place for these states, resolved the first time
        let style = table[states];
        if (style === null) {
            style = this.#resolve(part, states);
            table[states] = style;
        }

        // the main part kept apart for the next call
        if (isMain) {
            this.#main = style;
            this.#mainStates = states;
        }

        return style;
    }

    /**
     * Resolves a style (see _style()).
     */
    #resolve(part, states) {
        // every property from the defaults
        const ui = this._ui;
        const style = { ...DEFAULTS };

        // the static defaults of its classes, the base class first
        const chain = chainOf(this.constructor);
        if (part === MAIN) {
            for (let index = chain.types.length - 1; index >= 0; index--) {
                const type = chain.types[index];
                if (Object.hasOwn(type, "defaults")) {
                    Object.assign(style, type.defaults);
                }
            }
        }

        // the rules that apply: the theme's (when shown), then its own
        const rules = [];
        if (ui !== null) {
            this.#pickRules(ui.theme._rulesFor(chain.names), part, states, rules);
        }
        this.#pickRules(this.#localRules, part, states, rules);

        // applied the weakest first: fewer states, then older
        rules.sort(byStrength);

        for (const rule of rules) {
            Object.assign(style, rule.props);
        }

        // colors given by role
        const colors = ui === null ? {} : ui.theme.colors;

        for (const property of COLOR_PROPERTIES) {
            const isRole = typeof style[property] === "string";
            if (isRole) {
                style[property] = colors[style[property]] ?? null;
            }
        }

        // inherited: a part from the main part, the main part from the parent
        const needsInherited = style.color === undefined || style.font === undefined;
        if (needsInherited) {
            const from = this.#inheritedFrom(part, states);
            if (from === null) {
                // a page: the theme's text color, the normal font
                style.color ??= colors.onSurface ?? 0xffffff;
                style.font ??= "normal";
            } else {
                style.color ??= from.color;
                style.font ??= from.font;
            }
        }

        // the padding as four sides, and what the inner box loses
        style.padding = paddingOf(style.padding);
        const border = style.borderWidth;
        const padding = style.padding;
        style.insets = [padding[0] + border, padding[1] + border, padding[2] + border, padding[3] + border];
        return style;
    }

    /**
     * Adds to 'rules' those of 'from' that apply to its 'part' in 'states',
     * in their order.
     */
    #pickRules(from, part, states, rules) {
        for (const rule of from) {
            if (this.#applies(rule, part, states)) {
                rules.push(rule);
            }
        }
    }

    /**
     * The style 'color' and 'font' are inherited from: its main part for a
     * part, its parent's main part for its main part; null: the theme's.
     */
    #inheritedFrom(part, states) {
        // a part: from its main part in the same states
        if (part !== MAIN) {
            return this._style(MAIN, states);
        }

        // its main part: from its parent's; a page has none
        const parent = this.parent;
        return parent === null ? null : parent._style(MAIN, parent._states);
    }

    /**
     * True when 'rule' applies to its 'part' in 'states' (its type was
     * chosen already): same part, its states all there, its classes all
     * there.
     */
    #applies(rule, part, states) {
        // for another part: no
        if (rule.part !== part) {
            return false;
        }

        // a state it needs is missing: no
        const hasStates = (rule.states & ~states) === 0;
        if (!hasStates) {
            return false;
        }

        // a class it needs is missing: no
        for (const name of rule.classes) {
            if (!this.#classes.includes(name)) {
                return false;
            }
        }

        // every condition met
        return true;
    }

    /**
     * Drops the resolved styles of it and of its children (inherited ones
     * may change), and their kept measures.
     */
    #forgetStyles() {
        // its measure too (a font may change; pass -1: never valid), its
        // size kept to compare
        this.#dropOwnStyles();
        this.#measure.pass = -1;

        // its children's, which may inherit from it
        for (const child of this.children) {
            child.#forgetStyles();
        }
    }

    /**
     * Drops its own resolved styles (not its children's).
     */
    #dropOwnStyles() {
        // every part forgotten, and the main one kept apart (-1: none)
        this.#styles.clear();
        this.#main = null;
        this.#mainStates = -1;
    }
}

// ### Containers ##############################################################

/**
 * A container whose children are laid out in a column.
 */
export class VBox extends Component {
}

/**
 * A container whose children are laid out in a row.
 */
export class HBox extends Component {
    static defaults = { flexDirection: "row" };     // over DEFAULTS, for its main part
}
