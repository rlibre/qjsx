/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui" of the standard library (lib/stdlib): a small user
// interface framework over stdlib/display and stdlib/touch (design agreed by
// the user, 2026-12-07; TODO.md "Framework d'interface").
//
//   import { Ui, defaultTheme, VBox, HBox, AppBar, Label, Button, Switch, Slider } from "stdlib/ui";
//   import inter16 from "stdlib/fonts/inter16";
//   import inter24 from "stdlib/fonts/inter24";
//   const ui = new Ui({ display: lcd, touch, theme: defaultTheme({ fonts: { normal: inter16, title: inter24 } }) });
//   const value = new Label({ text: "50" });
//   ui.show(new VBox({ children: [
//       new AppBar({ title: "Settings" }),
//       new VBox({ style: { padding: 12, gap: 8 }, children: [
//           new Switch({ text: "Wi-Fi", checked: true, onChange: on => console.log(on) }),
//           new Slider({ value: 50, onInput: v => { value.text = String(v); } }),
//           value,
//           new Button({ text: "Save", onClick: () => save() }),
//       ] }),
//   ] }));
//
// How it works (the ideas come from LVGL, the names from the web and React
// Native; no code of them is used):
//   - a tree of components that persist, built by code; a page is a
//     component, shown by ui.show(), ui.push(), ui.pop();
//   - layout by flexbox (a column by default, as React Native) and
//     position: "absolute"; sizes in pixels, "50%" of the parent, or the
//     content's;
//   - styles are objects of CSS properties in camelCase, attached by small
//     selectors "Type.class:state::part" (no cascade, no combinators): the
//     theme's, then the program's (theme.addStyles, component.addStyle), then
//     the 'style' option of a component, last. A rule with more states wins,
//     else the one added last. Only 'color' and 'font' are inherited from the
//     parent. A style is resolved when the states change, never at each image;
//   - an image only when something changed, at most maxFps a second: the
//     changed areas (merged into a few rectangles) are drawn again, each cut
//     to its rectangle and shown on its own; at rest nothing runs;
//   - the Ui owns the Touch: the component under a finger put down receives
//     its moves until it lifts; a container that scrolls takes the finger once
//     it moved DRAG_THRESHOLD pixels, unless the component keeps it
//     (touchAction: "none", as a slider);
//   - sizes follow the density of the glass (user, 2026-12-07: 44 pixels
//     are 7 mm on a 3.5" screen but 3.8 mm on the 5" of the Tab5): the
//     theme writes them in points of 1/160 inch and multiplies them ONCE by
//     ppi / 160 when the Ui starts (display.ppi, or the theme's 'ppi');
//     the sizes a program gives in its styles are pixels;
//   - fonts are the program's (by roles: normal, title, small); the icons
//     (check, carets...) come from a small icon font of the framework
//     (Phosphor, MIT: LICENSE-Phosphor.txt next to this file), 16 and 24 px.
//
// Members whose name starts with '_' are shared by the classes of this module
// (and by a component written by a program, carefully); '#' ones are private.
import { Momentum } from "stdlib/scroll";
import icons16 from "./fonts/ui-icons16.bin" with { type: "bytes" };
import icons24 from "./fonts/ui-icons24.bin" with { type: "bytes" };

// The states of a component, as bits.
const ACTIVE = 1;                   // pressed by a finger
const CHECKED = 2;                  // on (a switch, a checkbox, the chosen tab)
const DISABLED = 4;                 // receives no finger
const STATE_BITS = { active: ACTIVE, checked: CHECKED, disabled: DISABLED };

// The part of a component its own style is for.
const MAIN = "main";

// A finger that moves less than this from where it was put down is a tap.
const DRAG_THRESHOLD = 8;           // points (1/160 inch)

// The density the sizes of the themes are written for: a point is a pixel
// there (Android's dp).
const BASE_PPI = 160;

// What a finger put down does.
const PENDING = 0;                  // not moved enough yet: a click if it lifts
const CONTROL = 1;                  // kept by the component that took it
const SCROLLING = 2;                // scrolls a container

// Images.
const DEFAULT_MAX_FPS = 30;
const MOST_AREAS = 4;               // changed areas drawn per image, merged beyond
const MERGE_SLACK = 1.25;           // two areas whose union is at most this times their surfaces: one

// Scroll bars, shown while the content moves.
const SCROLLBAR_MARGIN = 3;         // points from the edge of the component
const SCROLLBAR_SHORTEST = 24;      // points, however large the content

// The cache of text widths (a native call each, costly on a board).
const MOST_TEXT_WIDTHS = 256;

// The slide of the knob of a Switch.
const SWITCH_SLIDE_MS = 120;

// Pressed colors: this much of white (dark theme) or black (light theme).
const ACTIVE_MIX = 0.2;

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

// The style properties that hold a color: a string there is a color role of
// the theme ("primary"...).
const COLOR_PROPERTIES = ["backgroundColor", "borderColor", "color"];

// What a property is when no rule gives it. 'color' and 'font' undefined:
// inherited.
const DEFAULTS = {
    width: undefined,               // pixels, "n%" of the parent's content, or undefined: the content's
    height: undefined,
    flex: 0,                        // share of the free room along the parent's direction, from 0
    flexDirection: "column",        // "column" | "row"
    flexWrap: "nowrap",             // "nowrap" | "wrap"
    justifyContent: "flex-start",   // "flex-start" | "center" | "flex-end" | "space-between"
    alignItems: "stretch",          // "stretch" | "flex-start" | "center" | "flex-end"
    alignSelf: undefined,           // the same, for one child; undefined: its parent's alignItems
    gap: 0,                         // pixels between the children
    padding: 0,                     // n, [vertical, horizontal] or [top, right, bottom, left]
    position: "relative",           // "relative" | "absolute"
    left: undefined,                // pixels, for position: "absolute"
    top: undefined,
    right: undefined,
    bottom: undefined,
    overflowX: "visible",           // "visible" | "hidden" | "scroll"
    overflowY: "visible",
    display: "flex",                // "flex" | "none"
    backgroundColor: null,          // 0xRRGGBB or a color role; null: nothing drawn
    borderColor: null,
    borderWidth: 0,
    borderRadius: 0,
    color: undefined,               // of texts and icons
    font: undefined,                // a font role of the theme, or a font of Display.font()
    textAlign: "left",              // "left" | "center" | "right"
    touchAction: "auto",            // "auto" | "none": the component keeps the finger
};

// The order of the style rules, across themes and components: a later rule
// wins over an earlier one with as many states.
let ruleCount = 0;

// The order of the 'style' option of a component: after every other rule.
const LAST_RULE = Number.MAX_SAFE_INTEGER;

// The order of the styles a theme makes when its Ui starts (made by a
// function, scaled): before every rule added by the program, even earlier.
const FIRST_RULE = -Number.MAX_SAFE_INTEGER;

// The displays a Ui works on (one Ui per display).
const DISPLAYS_IN_USE = new WeakSet();

// The class chains: constructor -> { names, types } from itself up to
// Component (names for the selectors, types for their static defaults).
const CHAINS = new Map();

// ### Helpers ##################################################################

/**
 * 'value' kept between 'low' and 'high'.
 */
function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

/**
 * A color 0xRRGGBB moved 'amount' (0 to 1) of the way toward 'toward'.
 */
function mix(color, toward, amount) {
    let mixed = 0;

    for (const shift of [16, 8, 0]) {
        const from = (color >> shift) & 0xff;
        const to = (toward >> shift) & 0xff;
        mixed |= Math.round(from + (to - from) * amount) << shift;
    }

    return mixed;
}

/**
 * True when the rectangles { x, y, width, height } share a pixel.
 */
function overlaps(a, b) {
    const isBeside = a.x + a.width <= b.x || b.x + b.width <= a.x;
    const isAboveOrBelow = a.y + a.height <= b.y || b.y + b.height <= a.y;
    return !isBeside && !isAboveOrBelow;
}

/**
 * The common part of two rectangles; null when they share no pixel.
 */
function intersection(a, b) {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);
    if (right <= left || bottom <= top) {
        return null;
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The smallest rectangle holding both.
 */
function union(a, b) {
    const left = Math.min(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const right = Math.max(a.x + a.width, b.x + b.width);
    const bottom = Math.max(a.y + a.height, b.y + b.height);
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The surface of a rectangle, pixels.
 */
function surface(rect) {
    return rect.width * rect.height;
}

/**
 * True when the rectangles are the same.
 */
function isSameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * True when (x, y) is in the rectangle.
 */
function contains(rect, x, y) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * A size of a style ('width', 'height') in pixels: a number as it is, "n%"
 * of 'available'; undefined: none given (the content's).
 */
function sizeOf(value, available) {
    if (typeof value === "number") {
        return value;
    }

    const isPercent = typeof value === "string" && value.endsWith("%");
    if (isPercent) {
        return Math.round(available * parseFloat(value) / 100);
    }

    return undefined;
}

/**
 * A padding as [top, right, bottom, left]: from n, [vertical, horizontal]
 * or [top, right, bottom, left].
 */
function paddingOf(value) {
    if (typeof value === "number") {
        return [value, value, value, value];
    }
    if (value.length === 2) {
        return [value[0], value[1], value[0], value[1]];
    }
    return value;
}

/**
 * Where a content 'width' wide starts in 'box' for an alignment 'left',
 * 'center' or 'right'.
 */
function alignedX(textAlign, box, width) {
    if (textAlign === "center") {
        return box.x + ((box.width - width) >> 1);
    }
    if (textAlign === "right") {
        return box.x + box.width - width;
    }
    return box.x;
}

/**
 * The class chain of a component's constructor, from itself up to
 * Component: { names, types } (made once per class).
 */
function chainOf(constructor) {
    let chain = CHAINS.get(constructor);
    if (chain !== undefined) {
        return chain;
    }

    // up the prototypes of the constructor, to Component
    chain = { names: [], types: [] };
    for (let type = constructor; typeof type === "function"; type = Object.getPrototypeOf(type)) {
        chain.names.push(type.name);
        chain.types.push(type);
        if (type === Component) {
            break;
        }
    }

    CHAINS.set(constructor, chain);
    return chain;
}

/**
 * Reads a selector "Type.class:state::part:state" (each piece optional; the
 * states before and after the part add up) into a rule with its properties.
 * A TypeError for an unknown state or two parts.
 */
function parseRule(selector, props, order) {
    const rule = { type: "", classes: [], states: 0, stateCount: 0, part: MAIN, props, order };

    // "Button.secondary::thumb:active" -> ["Button", ".", "secondary", "::", "thumb", ":", "active"]
    const pieces = selector.split(/(::|:|\.)/);
    rule.type = pieces[0];
    let hasPart = false;

    for (let at = 1; at + 1 < pieces.length; at += 2) {
        const mark = pieces[at];
        const name = pieces[at + 1];
        switch (mark) {
            case ".": {
                rule.classes.push(name);
                break;
            }
            case ":": {
                const bit = STATE_BITS[name];
                if (bit === undefined) {
                    throw new TypeError(`ui: unknown state ':${name}' in '${selector}' (known: active, checked, disabled)`);
                }
                rule.states |= bit;
                rule.stateCount++;
                break;
            }
            default: {
                if (hasPart) {
                    throw new TypeError(`ui: two parts in '${selector}'`);
                }
                rule.part = name;
                hasPart = true;
                break;
            }
        }
    }

    return rule;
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

    if (sizes.length > 0) {
        lines.push({ start, end: sizes.length });
    }
    return lines;
}

// ### Theme ####################################################################

// The colors of the default themes, by role.
const DARK_COLORS = {
    primary: 0x3b82f6,              // buttons, chosen things
    onPrimary: 0xffffff,            // text over primary
    background: 0x0d1117,           // the screen
    surface: 0x161d27,              // bars, cards
    onSurface: 0xe6edf3,            // text
    outline: 0x2a3441,              // borders, tracks, separators
    muted: 0x8b9bb0,                // secondary text
};

const LIGHT_COLORS = {
    primary: 0x2563eb,
    onPrimary: 0xffffff,
    background: 0xf5f7fa,
    surface: 0xffffff,
    onSurface: 0x1f2937,
    outline: 0xd1d5db,
    muted: 0x6b7280,
};

/**
 * The styles of the default theme for the colors 'c', by selector (by the
 * NAME of each component: importing the theme pulls no component class),
 * their sizes in points multiplied by 'scale' (pixels per point: ppi / 160).
 */
function defaultStyles(c, isDark, scale) {
    // a pressed color: lighter on a dark theme, darker on a light one
    const pressed = color => mix(color, isDark ? 0xffffff : 0x000000, ACTIVE_MIX);

    // a size in points, in whole pixels (at least one)
    const px = points => Math.max(1, Math.round(points * scale));

    return {
        "::scrollbar": { width: px(3), backgroundColor: c.muted, borderRadius: px(1) },

        "Label.muted": { color: c.muted },
        "Label.title": { font: "title", padding: [0, px(8)] },
        "Label.small": { font: "small" },

        "Button": { height: px(44), padding: [0, px(16)], gap: px(8), borderRadius: px(8), backgroundColor: c.primary, color: c.onPrimary, textAlign: "center" },
        "Button:active": { backgroundColor: pressed(c.primary) },
        "Button.secondary": { backgroundColor: null, borderColor: c.primary, borderWidth: px(2), color: c.primary },
        "Button.secondary:active": { backgroundColor: pressed(c.background) },
        "Button.text": { backgroundColor: null, color: c.primary, padding: [0, px(8)] },
        "Button.text:active": { backgroundColor: pressed(c.surface) },
        "Button:disabled": { backgroundColor: c.outline, borderColor: c.outline, color: c.muted },
        "Button.text:disabled": { backgroundColor: null },

        "Switch": { height: px(44), gap: px(12) },
        "Switch:disabled": { color: c.muted },
        "Switch::track": { width: px(44), height: px(24), borderRadius: px(12), backgroundColor: c.outline },
        "Switch::track:checked": { backgroundColor: c.primary },
        "Switch::track:checked:disabled": { backgroundColor: c.muted },
        "Switch::thumb": { width: px(18), height: px(18), borderRadius: px(9), backgroundColor: 0xffffff },

        "Checkbox": { height: px(44), gap: px(12) },
        "Checkbox:disabled": { color: c.muted },
        "Checkbox::box": { width: px(22), height: px(22), borderRadius: px(4), borderWidth: px(2), borderColor: c.muted },
        "Checkbox::box:checked": { backgroundColor: c.primary, borderColor: c.primary },
        "Checkbox::box:checked:disabled": { backgroundColor: c.muted, borderColor: c.muted },
        "Checkbox::check": { color: c.onPrimary },

        "Slider": { height: px(44), touchAction: "none" },
        "Slider::track": { height: px(4), borderRadius: px(2), backgroundColor: c.outline },
        "Slider::progress": { height: px(4), borderRadius: px(2), backgroundColor: c.primary },
        "Slider::thumb": { width: px(20), height: px(20), borderRadius: px(10), backgroundColor: c.primary },
        "Slider::thumb:active": { width: px(24), height: px(24), borderRadius: px(12) },
        "Slider::progress:disabled": { backgroundColor: c.muted },
        "Slider::thumb:disabled": { backgroundColor: c.muted },

        "List": { overflowY: "scroll" },
        "List::item": { height: px(44), padding: [0, px(16)] },
        "List::item:active": { backgroundColor: pressed(c.background) },
        "List::separator": { height: px(1), backgroundColor: c.outline },
        "List::detail": { color: c.muted },
        "List::chevron": { color: c.muted },

        "Tabs::bar": { height: px(44), backgroundColor: c.surface },
        "Tabs::tab": { color: c.muted },
        "Tabs::tab:checked": { color: c.primary },
        "Tabs::indicator": { height: px(3), backgroundColor: c.primary },

        "AppBar": { height: px(48), padding: [0, px(4)], gap: px(4), alignItems: "center", backgroundColor: c.surface },
    };
}

/**
 * The fonts, colors and styles of an interface. The styles are an object
 * of selectors ("Button", "Slider::thumb:active", ".warning") to style
 * properties; a color may be given by its role ("primary").
 */
export class Theme {
    #rules = new Map();             // type name ("" for none) -> its rules, in order
    #byChain = new Map();           // names of a class chain -> the rules for it (made on demand)
    #makeStyles = null;             // styles(scale) given as a function, made when the Ui starts; null: done

    /**
     * 'fonts': font files by role ('normal' required; 'title', 'small'...),
     * imported with { type: "bytes" } (or fonts made by Display.font());
     * 'colors': the color roles; 'styles': the rules, or a function
     * styles(scale) that makes them with its sizes multiplied by 'scale'
     * (pixels per point), called once when the Ui starts; 'icons': icon font
     * files with the framework's icons (default: 16 and 24 px); 'ppi': the
     * density the sizes are made for (default: the display's).
     */
    constructor({ fonts = {}, colors = {}, styles = {}, icons = [icons16, icons24], ppi } = {}) {
        if (fonts.normal === undefined) {
            throw new TypeError("ui: the theme needs a 'normal' font");
        }

        this.fonts = fonts;
        this.colors = colors;
        this.icons = icons;
        this.ppi = ppi;             // pixels per inch; undefined: the display's
        this.scale = 1;             // pixels per point, set when the Ui starts
        this.version = 0;           // changes with the rules: the styles resolved before are dropped
        if (typeof styles === "function") {
            this.#makeStyles = styles;
        } else {
            this.addStyles(styles);
        }
    }

    /**
     * Adds rules (an object of selectors to style properties), after the
     * ones there: they win over them at equal states.
     */
    addStyles(styles) {
        this.#addRules(styles, () => ++ruleCount);
    }

    /**
     * Sets the density when a Ui starts with this theme (its own 'ppi', else
     * the display's), and makes the styles given as a function, scaled, once:
     * they come before every rule added by the program.
     */
    _prepare(displayPpi) {
        if (this.#makeStyles === null) {
            return;
        }

        this.scale = (this.ppi ?? displayPpi ?? BASE_PPI) / BASE_PPI;
        const styles = this.#makeStyles(this.scale);
        this.#makeStyles = null;

        let order = FIRST_RULE;
        this.#addRules(styles, () => order++);
    }

    /**
     * Adds the rules of 'styles', each numbered by 'nextOrder()'.
     */
    #addRules(styles, nextOrder) {
        for (const selector of Object.keys(styles)) {
            const rule = parseRule(selector, styles[selector], nextOrder());
            const list = this.#rules.get(rule.type);
            if (list === undefined) {
                this.#rules.set(rule.type, [rule]);
            } else {
                list.push(rule);
            }
        }

        this.#byChain.clear();
        this.version++;
    }

    /**
     * The rules for a component whose class chain is 'names' (from
     * chainOf()): those of each of its types and those without a type.
     */
    _rulesFor(names) {
        let rules = this.#byChain.get(names);
        if (rules !== undefined) {
            return rules;
        }

        rules = [...(this.#rules.get("") ?? [])];
        for (const name of names) {
            rules.push(...(this.#rules.get(name) ?? []));
        }
        rules.sort((a, b) => a.order - b.order);

        this.#byChain.set(names, rules);
        return rules;
    }
}

/**
 * The default theme: dark unless 'dark' is false; 'colors' replaces roles of
 * its palette; 'fonts' and 'icons' as for Theme (the program gives the
 * fonts: the framework has none); its sizes made for 'ppi' (default: the
 * display's density).
 */
export function defaultTheme({ fonts, colors = {}, dark = true, ppi, icons } = {}) {
    const palette = { ...(dark ? DARK_COLORS : LIGHT_COLORS), ...colors };
    return new Theme({ fonts, colors: palette, styles: scale => defaultStyles(palette, dark, scale), ppi, icons });
}

// ### Painter ##################################################################

/**
 * What a component's draw(ctx) receives: the display (already cut to what
 * may be drawn), the component's box and helpers for its styles. Made once
 * by the Ui.
 */
class Painter {
    display;                        // the Display
    box = null;                     // the box of the component being drawn, screen pixels
    #ui;                            // the Ui
    #component = null;              // the component being drawn
    #limit = null;                  // what it may draw on: its area, cut by its clipping parents
    #current = null;                // the clip the display list has now
    #areas = [];                    // the areas drawn: a component that meets none of them is skipped

    /**
     * A painter for the components of 'ui'.
     */
    constructor(ui) {
        this.#ui = ui;
        this.display = ui.display;
    }

    /**
     * Adds the components of 'page' that meet one of 'areas' to the display
     * list (just emptied by show(): no clip, no origin), once: the list is
     * shown on each area (the renderer cuts it there).
     */
    paintAreas(page, areas) {
        // what may be drawn: the box around the areas (no clip in the list
        // is the whole screen)
        let around = areas[0];
        for (const area of areas) {
            around = union(around, area);
        }

        this.#areas = areas;
        this.#current = { x: 0, y: 0, width: this.display.width, height: this.display.height };
        this.#paint(page, around);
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
        // corners no rounder than the box allows
        const radius = Math.min(style.borderRadius, box.width >> 1, box.height >> 1);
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
        return cy - font.ascent + (font.capHeight >> 1);
    }

    /**
     * Draws an icon of the framework ("check", "caret-right"...), its left
     * at x, centered on 'cy', in the color of 'style', from the icon font
     * closest to the size of the font of 'style'. An unknown name draws
     * nothing.
     */
    icon(name, x, cy, style) {
        const code = ICONS[name];
        if (code === undefined) {
            return;
        }

        const font = this.#ui._iconFont(style);
        this.display.text(x, cy - (font.lineHeight >> 1), String.fromCharCode(code), font, style.color);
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
        const cut = intersection(this.#limit, { x, y, width, height });
        this.#use(cut ?? { x, y, width: 0, height: 0 });
    }

    /**
     * Paints a component, then its children (cut to it when it clips them),
     * then its scroll bars while it scrolls.
     */
    #paint(component, limit) {
        if (!component._isShown()) {
            return;
        }

        // itself, when it meets what may be drawn and one of the areas, cut
        // to its own box (a text too long for it never draws on a
        // neighbor, where nothing would erase it)
        const ownLimit = intersection(limit, component.box);
        const isVisible = ownLimit !== null && this.#areas.some(area => overlaps(component.box, area));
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
            if (!isVisible) {
                return;
            }
            childLimit = intersection(limit, component._clipBox());
            if (childLimit === null) {
                return;
            }
        }

        for (const child of component.children) {
            this.#paint(child, childLimit);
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
        // their style (part 'scrollbar'): 'width' is their thickness
        const style = component._style("scrollbar", component._states);
        if (style.backgroundColor === null) {
            return;
        }

        const thickness = style.width ?? 3;
        const radius = Math.min(style.borderRadius, thickness >> 1);
        const box = component.box;
        const display = this.display;
        const margin = Math.round(SCROLLBAR_MARGIN * this.#ui.theme.scale);
        const shortest = Math.round(SCROLLBAR_SHORTEST * this.#ui.theme.scale);

        // vertical
        const viewHeight = component._viewHeight;
        const contentHeight = component._contentHeight;
        if (contentHeight > viewHeight) {
            const track = box.height - 2 * margin;
            const length = Math.max(shortest, Math.round(track * viewHeight / contentHeight));
            const place = Math.round((track - length) * component.scrollY / (contentHeight - viewHeight));
            const left = box.x + box.width - margin - thickness;
            display.fillRoundRect(left, box.y + margin + place, thickness, length, radius, style.backgroundColor);
        }

        // horizontal
        const viewWidth = component._viewWidth;
        const contentWidth = component._contentWidth;
        if (contentWidth > viewWidth) {
            const track = box.width - 2 * margin;
            const length = Math.max(shortest, Math.round(track * viewWidth / contentWidth));
            const place = Math.round((track - length) * component.scrollX / (contentWidth - viewWidth));
            const top = box.y + box.height - margin - thickness;
            display.fillRoundRect(box.x + margin + place, top, length, thickness, radius, style.backgroundColor);
        }
    }

    /**
     * Makes 'rect' the clip of the display list, when it is not already.
     */
    #use(rect) {
        if (isSameRect(rect, this.#current)) {
            return;
        }
        this.display.setClip(rect.x, rect.y, rect.width, rect.height);
        this.#current = rect;
    }
}

// ### Ui #######################################################################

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
    #needsLayout = false;           // the layout must be done again before the next image
    #animated = new Set();          // components that asked for images (_tick())
    #frameMs;                       // the shortest time between two images
    #lastFrame = 0;                 // when the last image started, ms
    #timer = null;                  // the next image, planned
    #isDrawing = false;             // an image is being made or shown
    #isClosed = false;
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

        this.display = display;
        this.theme = theme;
        this.#touch = touch;
        this.#frameMs = 1000 / maxFps;
        this.#painter = new Painter(this);

        // the sizes of the theme, for the density of the display (once)
        theme._prepare(display.ppi);
        this.#dragThreshold = Math.round(DRAG_THRESHOLD * theme.scale);

        // the fonts of the theme and the icon fonts, given to the display
        for (const role of Object.keys(theme.fonts)) {
            this.#fonts.set(role, this.#fontOf(theme.fonts[role]));
        }
        for (const file of theme.icons) {
            this.#iconFonts.push(display.font(file));
        }

        // what no component covers takes the theme's background
        display.background = theme.colors.background ?? display.background;
        DISPLAYS_IN_USE.add(display);

        // the finger
        touch?.onChange(() => this.#onTouch());
    }

    /** The width of the screen, pixels. */
    get width() {
        return this.display.width;
    }

    /** The height of the screen, pixels. */
    get height() {
        return this.display.height;
    }

    /** The page shown; null: none. */
    get page() {
        const top = this.#stack[this.#stack.length - 1];
        return top === undefined ? null : top.page;
    }

    /** True when a page is under the one shown (pop() goes back to it). */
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

        this.#open({ source: page, page: null });
    }

    /**
     * Shows 'page' over the one there, which pop() shows again: a component
     * is kept with its state, a function makes the page again each time it
     * is shown (and the page is freed while covered).
     */
    push(page) {
        const top = this.#stack[this.#stack.length - 1];
        if (top !== undefined) {
            this.#cover(top);
        }

        this.#open({ source: page, page: null });
    }

    /**
     * Closes the page shown and shows the one under it again. False (nothing
     * done) when it is the last page.
     */
    pop() {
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

        this.#fonts.clear();
        this.#iconFonts = [];
        DISPLAYS_IN_USE.delete(this.display);
    }

    /**
     * Adds a rectangle of the screen to draw again at the next image.
     */
    _invalidate(rect) {
        // on the screen, at least a pixel
        const screen = { x: 0, y: 0, width: this.display.width, height: this.display.height };
        let area = intersection(rect, screen);
        if (area === null || this.#isClosed) {
            return;
        }

        // merged with the areas it overlaps or nearly fills with
        const areas = this.#areas;
        for (let index = 0; index < areas.length; index++) {
            const other = areas[index];
            const joined = union(area, other);
            const isWorth = overlaps(area, other) || surface(joined) <= (surface(area) + surface(other)) * MERGE_SLACK;
            if (isWorth) {
                areas.splice(index, 1);
                area = joined;
                index = -1;
            }
        }
        areas.push(area);

        // too many: the two that grow the least, merged
        while (areas.length > MOST_AREAS) {
            this.#mergeClosest();
        }

        this.#schedule();
    }

    /**
     * The layout is done again before the next image.
     */
    _requestLayout() {
        this.#needsLayout = true;
        this.#schedule();
    }

    /** A layout of the page is asked for the next image. */
    get _isLayoutRequested() {
        return this.#needsLayout;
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
        const font = style.font;
        if (typeof font === "object" && font !== null) {
            return font;
        }
        return this.#fonts.get(font) ?? this.#fonts.get("normal");
    }

    /**
     * The icon font closest to the size of the font of 'style'.
     */
    _iconFont(style) {
        const size = this._font(style).size;
        let closest = this.#iconFonts[0];

        for (const font of this.#iconFonts) {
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
        this.#textWidths.set(key, width);
        return width;
    }

    /**
     * A font of the theme as a Display.font() handle (a handle given as it
     * is is kept).
     */
    #fontOf(font) {
        const isHandle = typeof font === "object" && font !== null && font.bytes !== undefined && font.index !== undefined;
        return isHandle ? font : this.display.font(font);
    }

    /**
     * Shows a page of the stack: made when it is a function, attached, laid
     * out, drawn whole.
     */
    #open(entry) {
        // the page, made again when it was given as a function
        if (entry.page === null) {
            const page = typeof entry.source === "function" ? entry.source() : entry.source;
            if (!(page instanceof Component)) {
                throw new TypeError("ui: a page must be a Component, or a function that makes one");
            }
            entry.page = page;
        }

        // on top, then attached (it may look at canGoBack)
        this.#stack.push(entry);
        this.#dropFinger();
        entry.page._attach(this);

        this._requestLayout();
        this._invalidate({ x: 0, y: 0, width: this.display.width, height: this.display.height });
    }

    /**
     * Takes a page off the screen (covered or closed): detached; a page made
     * by a function is freed.
     */
    #cover(entry) {
        this.#dropFinger();
        entry.page?._detach();
        if (typeof entry.source === "function") {
            entry.page = null;
        }
    }

    /**
     * Forgets the finger and stops a scroll going on (the page changes).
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

        for (let first = 0; first < areas.length; first++) {
            for (let second = first + 1; second < areas.length; second++) {
                const joined = union(areas[first], areas[second]);
                const growth = surface(joined) - surface(areas[first]) - surface(areas[second]);
                if (best === null || growth < best.growth) {
                    best = { first, second, joined, growth };
                }
            }
        }

        areas.splice(best.second, 1);
        areas[best.first] = best.joined;
    }

    /**
     * Plans the next image, at most maxFps a second (nothing when one is
     * planned or being made: it plans the next one itself).
     */
    #schedule() {
        if (this.#timer !== null || this.#isDrawing || this.#isClosed) {
            return;
        }

        const wait = Math.max(0, this.#lastFrame + this.#frameMs - Date.now());
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.#frame();
        }, wait);
    }

    /**
     * Makes an image: the animations step, the layout is done again when
     * asked, each changed area is drawn and shown. Plans the next image when
     * something is left.
     */
    async #frame() {
        this.#isDrawing = true;
        this.#lastFrame = Date.now();

        try {
            // the animations
            const now = Date.now();
            for (const component of [...this.#animated]) {
                const goesOn = component._ui === this && component._tick(now);
                if (!goesOn) {
                    this.#animated.delete(component);
                }
            }

            // the layout, which adds the areas of the boxes that moved
            const page = this.page;
            if (this.#needsLayout && page !== null) {
                this.#needsLayout = false;
                this._pass++;
                page._layout(0, 0, this.display.width, this.display.height);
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
        const hasMore = this.#areas.length > 0 || this.#animated.size > 0 || this.#needsLayout;
        if (hasMore) {
            this.#schedule();
        }
    }

    /**
     * Draws the areas of the page in one display list and shows them at
     * once (with two images on the board, one switch for all); refused by
     * the display (another image going out): they wait for the next image.
     */
    async #showAreas(page, areas) {
        if (areas.length === 0) {
            return;
        }

        // the components there, added to the display list
        const display = this.display;
        this.#painter.paintAreas(page, areas);
        this.#warnWhenFull();

        // shown; refused: the list dropped, the areas kept for later
        const isShown = await display.show(areas);
        if (this.#isClosed || isShown) {
            return;
        }

        display.clear();
        for (const area of areas) {
            this._invalidate(area);
        }
    }

    /**
     * Tells once that the display list was too small for an image (commands
     * dropped: something is missing on the screen).
     */
    #warnWhenFull() {
        const display = this.display;
        if (display.dropped === 0 || this.#hasWarned) {
            return;
        }

        this.#hasWarned = true;
        console.log(`ui: the display list was full (${display.dropped} commands dropped): give the Display more room, new Display({ commands })`);
    }

    /**
     * The Touch changed: a finger put down, moved, or lifted.
     */
    #onTouch() {
        const touch = this.#touch;
        if (this.page === null || this.#isClosed) {
            return;
        }

        // no finger: the one there lifts
        if (touch.count === 0) {
            if (this.#finger !== null) {
                this.#lift();
            }
            return;
        }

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
        const caught = this.#momentum.isRunning;
        this.#stopScroll();

        // the deepest component under it, and the first that takes it
        const target = this.page._hit(x, y) ?? this.page;
        let owner = null;
        if (!caught) {
            for (let component = target; component !== null; component = component.parent) {
                const takes = component._isEnabled() && component.onPointerDown(this.#event(component, x, y));
                if (takes) {
                    owner = component;
                    break;
                }
            }
        }

        // kept at once by a component that scrolling must not take
        const keepsIt = owner !== null && owner._style(MAIN, owner._states).touchAction === "none";
        this.#finger = {
            target,                 // the component under it
            owner,                  // the component it was given to; null: nobody
            mode: keepsIt ? CONTROL : PENDING,
            startX: x,              // where it was put down
            startY: y,
            x,                      // where it is
            y,
            anchorX: 0,             // where it was when the scroll started
            anchorY: 0,
            anchorScrollX: 0,       // the scroll position then
            anchorScrollY: 0,
        };
        this.#momentum.reset();
    }

    /**
     * The finger moved to (x, y): to its owner, or it scrolls a container.
     */
    #move(x, y) {
        const finger = this.#finger;
        finger.x = x;
        finger.y = y;

        // far enough: a container that can scroll that way takes it, else
        // its owner keeps it
        if (finger.mode === PENDING) {
            const isFar = Math.abs(x - finger.startX) >= this.#dragThreshold || Math.abs(y - finger.startY) >= this.#dragThreshold;
            if (!isFar) {
                return;
            }
            this.#leavePending(x, y);
        }

        // its owner's
        if (finger.mode === CONTROL) {
            finger.owner?.onPointerMove(this.#event(finger.owner, x, y));
            return;
        }

        // the content follows the finger
        this.#momentum.track(x, y);
        this.#scroller.scrollTo(finger.anchorScrollX - (x - finger.anchorX), finger.anchorScrollY - (y - finger.anchorY));
    }

    /**
     * The finger went far: the first of the component under it and its
     * parents that can scroll in its main direction takes it (its owner gets
     * onPointerCancel()); none: its owner keeps it.
     */
    #leavePending(x, y) {
        const finger = this.#finger;
        const isVertical = Math.abs(y - finger.startY) >= Math.abs(x - finger.startX);

        // the container that scrolls that way
        let scroller = null;
        for (let component = finger.target; component !== null; component = component.parent) {
            if (component._canScroll(isVertical)) {
                scroller = component;
                break;
            }
        }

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
        const finger = this.#finger;
        this.#finger = null;

        if (finger.mode !== SCROLLING) {
            finger.owner?.onPointerUp(this.#event(finger.owner, finger.x, finger.y));
            return;
        }

        // the scroll goes on when the finger was fast, else it ends
        const scroller = this.#scroller;
        const mostX = Math.max(0, scroller._contentWidth - scroller._viewWidth);
        const mostY = Math.max(0, scroller._contentHeight - scroller._viewHeight);
        const goesOn = this.#momentum.start(scroller.scrollX, scroller.scrollY, mostX, mostY, (scrollX, scrollY) => {
            scroller.scrollTo(scrollX, scrollY);
            if (!this.#momentum.isRunning) {
                this.#stopScroll();
            }
        });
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

// ### Component ################################################################

/**
 * A rectangle of the interface, laid out in its parent, drawn by draw(ctx),
 * which may hold other components. A program's component is a subclass that
 * draws itself (draw), measures its content (_measureContent) and reacts to
 * the finger (onPointerDown...).
 */
export class Component {
    parent = null;                  // the component that holds it; null: none (a page)
    children = [];                  // the components it holds, in drawing order
    box = { x: 0, y: 0, width: 0, height: 0 };  // where it is, screen pixels (set by the layout)
    _ui = null;                     // the Ui of the page shown it is in; null: not shown
    _states = 0;                    // ACTIVE | CHECKED | DISABLED
    _inner = { x: 0, y: 0, width: 0, height: 0 };   // its box without padding and border
    _viewWidth = 0;                 // the inner size, where its content is seen
    _viewHeight = 0;
    _contentWidth = 0;              // the size of its content (larger than the view: it may scroll)
    _contentHeight = 0;
    _isScrolling = false;           // a finger or a momentum moves its content: scroll bars shown
    _onClick;                       // the 'onClick' option; undefined: none
    #classes;                       // its class names (className split)
    #localRules = [];               // rules of addStyle() and of the 'style' option
    #styles = new Map();            // "part:states" -> resolved style
    #stylesVersion = -1;            // the theme version they were resolved with
    #hidden;                        // 'hidden': not laid out, not drawn
    #scrollX = 0;                   // the point of the content at the top left of the view
    #scrollY = 0;
    #measure = { pass: -1, availableWidth: 0, availableHeight: 0, width: 0, height: 0 };   // kept for one layout pass

    /**
     * Options: 'className' (class names separated by spaces, for the
     * selectors ".name"), 'style' (style properties of this component only,
     * over every rule), 'disabled', 'hidden', 'children' (components it
     * holds), 'onClick(event)'.
     */
    constructor({ className = "", style, disabled = false, hidden = false, children = [], onClick } = {}) {
        this.#classes = className.split(" ").filter(name => name !== "");
        this.#hidden = hidden;
        this._onClick = onClick;
        if (disabled) {
            this._states |= DISABLED;
        }
        if (style !== undefined) {
            this.#localRules.push(parseRule("", style, LAST_RULE));
        }

        for (const child of children) {
            this.add(child);
        }
    }

    /** The Ui showing it; null: not on the page shown. */
    get ui() {
        return this._ui;
    }

    /** Its class names, separated by spaces. */
    get className() {
        return this.#classes.join(" ");
    }

    set className(value) {
        this.#classes = value.split(" ").filter(name => name !== "");
        this._restyle();
    }

    /** True: it and its children receive no finger (state ':disabled'). */
    get disabled() {
        return (this._states & DISABLED) !== 0;
    }

    set disabled(value) {
        this._setState(DISABLED, value);
    }

    /** True: not laid out, not drawn (as HTML's hidden). */
    get hidden() {
        return this.#hidden;
    }

    set hidden(value) {
        if (value === this.#hidden) {
            return;
        }
        this.invalidate();
        this.#hidden = value;
        this._changed();
    }

    /** The point of its content at its left, pixels (a container that scrolls). */
    get scrollX() {
        return this.#scrollX;
    }

    /** The point of its content at its top, pixels. */
    get scrollY() {
        return this.#scrollY;
    }

    /**
     * Adds 'child' at the end of its children (or before 'index'); taken
     * from its former parent.
     */
    add(child, index = this.children.length) {
        child.parent?.remove(child);

        this.children.splice(index, 0, child);
        child.parent = this;
        if (this._ui !== null) {
            child._attach(this._ui);
        }
        this._changed();
        return child;
    }

    /**
     * Takes 'child' out of its children.
     */
    remove(child) {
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
        const changed = area === null ? this.box : intersection(area, this.box);
        if (changed === null) {
            return;
        }

        this._ui?._invalidate(changed);
    }

    /**
     * Adds style properties for this component only, for a selector without
     * type (".class", ":state", "::part"; "" = itself), over the ones added
     * before at equal states.
     */
    addStyle(style, selector = "") {
        this.#localRules.push(parseRule(selector, style, ++ruleCount));
        this._restyle();
    }

    /**
     * Scrolls its content to (x, y), kept within it: what it holds moves,
     * it is drawn again.
     */
    scrollTo(x, y) {
        // within the content
        const mostX = Math.max(0, this._contentWidth - this._viewWidth);
        const mostY = Math.max(0, this._contentHeight - this._viewHeight);
        const scrollX = clamp(Math.round(x), 0, mostX);
        const scrollY = clamp(Math.round(y), 0, mostY);
        const moveX = scrollX - this.#scrollX;
        const moveY = scrollY - this.#scrollY;
        if (moveX === 0 && moveY === 0) {
            return;
        }

        // its children move the other way, without a layout
        this.#scrollX = scrollX;
        this.#scrollY = scrollY;
        for (const child of this.children) {
            child._shiftBoxes(-moveX, -moveY);
        }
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
        if (this._onClick === undefined) {
            return false;
        }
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
        this._setState(ACTIVE, false);
        if (contains(this.box, event.clientX, event.clientY)) {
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
    _measureContent(availableWidth, availableHeight, style) {
        // the children in the flow
        const isRow = style.flexDirection === "row";
        const sizes = [];
        for (const child of this.children) {
            if (child._inFlow()) {
                sizes.push(child._measure(availableWidth, availableHeight));
            }
        }

        // their lines, end to end along the main axis, side by side across
        const gap = style.gap;
        const lines = splitLines(sizes, isRow, isRow ? availableWidth : availableHeight, gap, style.flexWrap === "wrap");
        let main = 0;
        let cross = 0;

        for (const line of lines) {
            let lineMain = gap * (line.end - line.start - 1);
            let lineCross = 0;
            for (let index = line.start; index < line.end; index++) {
                lineMain += isRow ? sizes[index].width : sizes[index].height;
                lineCross = Math.max(lineCross, isRow ? sizes[index].height : sizes[index].width);
            }
            main = Math.max(main, lineMain);
            cross += lineCross;
        }

        cross += gap * Math.max(0, lines.length - 1);
        return isRow ? { width: main, height: cross } : { width: cross, height: main };
    }

    /**
     * Lays out its children in its inner box: by default flexbox ('style'
     * is its main style). Sets the size of its content.
     */
    _layoutChildren(inner, style) {
        // the children in the flow, measured
        const isRow = style.flexDirection === "row";
        const flow = this.children.filter(child => child._inFlow());
        const sizes = flow.map(child => child._measure(inner.width, inner.height));
        const styles = flow.map(child => child._style(MAIN, child._states));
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
        for (const line of lines) {
            let tallest = 0;
            for (let index = line.start; index < line.end; index++) {
                tallest = Math.max(tallest, isRow ? sizes[index].height : sizes[index].width);
            }
            line.cross = wraps ? tallest : crossSize;
            extentMain = Math.max(extentMain, line.used);
            extentCross += wraps ? tallest : Math.max(crossSize, tallest);
        }
        extentCross += gap * Math.max(0, lines.length - 1);

        // the content, and the scroll kept within it
        this._contentWidth = isRow ? extentMain : extentCross;
        this._contentHeight = isRow ? extentCross : extentMain;
        this._clampScroll();

        // each child placed: along its line by justifyContent, across by
        // alignItems / alignSelf, moved by the scroll
        let crossAt = 0;
        for (const line of lines) {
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
        const mains = new Array(sizes.length);

        for (const line of lines) {
            // the fixed lengths, and the flex of the others
            let fixed = gap * (line.end - line.start - 1);
            let totalFlex = 0;
            for (let index = line.start; index < line.end; index++) {
                const flex = styles[index].flex;
                if (flex > 0) {
                    totalFlex += flex;
                    mains[index] = 0;
                } else {
                    mains[index] = isRow ? sizes[index].width : sizes[index].height;
                    fixed += mains[index];
                }
            }

            // the room left shared by flex, rounded so that the shares add up
            const free = mainSize - fixed;
            const shares = free > 0 && totalFlex > 0;
            if (shares) {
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

            line.free = shares ? 0 : Math.max(0, free);
            line.used = shares ? mainSize : fixed;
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
            const crossGiven = (isRow ? childStyle.height : childStyle.width) !== undefined;
            const isStretched = align === "stretch" && !crossGiven;
            const measured = isRow ? sizes[index].height : sizes[index].width;
            const cross = isStretched ? line.cross : measured;
            let crossOffset = 0;
            if (align === "center") {
                crossOffset = (line.cross - cross) >> 1;
            } else if (align === "flex-end") {
                crossOffset = line.cross - cross;
            }

            // placed, moved by the scroll
            const main = Math.round(mainAt);
            const across = lineCrossAt + crossOffset;
            if (isRow) {
                flow[index]._layout(inner.x + main - this.#scrollX, inner.y + across - this.#scrollY, mains[index], cross);
            } else {
                flow[index]._layout(inner.x + across - this.#scrollX, inner.y + main - this.#scrollY, cross, mains[index]);
            }

            mainAt += mains[index] + between;
        }
    }

    /**
     * Its preferred size in the room given (the parent's inner size), with
     * padding and border: the size of its style, or its content's. Kept for
     * the layout pass.
     */
    _measure(availableWidth, availableHeight) {
        // measured already in this pass with this room
        const kept = this.#measure;
        const ui = this._ui;
        const isKept = ui !== null && kept.pass === ui._pass && kept.availableWidth === availableWidth && kept.availableHeight === availableHeight;
        if (isKept) {
            return kept;
        }

        kept.pass = ui === null ? -1 : ui._pass;
        kept.availableWidth = availableWidth;
        kept.availableHeight = availableHeight;
        kept.width = 0;
        kept.height = 0;
        if (ui === null || !this._isShown()) {
            return kept;
        }

        // the size given by its style, else its content's with its insets
        const style = this._style(MAIN, this._states);
        const width = sizeOf(style.width, availableWidth);
        const height = sizeOf(style.height, availableHeight);
        const insets = style.insets;
        const insetWidth = insets[1] + insets[3];
        const insetHeight = insets[0] + insets[2];
        let content = null;
        if (width === undefined || height === undefined) {
            content = this._measureContent((width ?? availableWidth) - insetWidth, (height ?? availableHeight) - insetHeight, style);
        }

        kept.width = width ?? content.width + insetWidth;
        kept.height = height ?? content.height + insetHeight;
        return kept;
    }

    /**
     * Sets its box, lays out its children in it (absolute ones in its box
     * without border).
     */
    _layout(x, y, width, height) {
        this._setBox(x, y, width, height);

        // its inner box: without padding and border
        const style = this._style(MAIN, this._states);
        const insets = style.insets;
        const inner = this._inner;
        inner.x = x + insets[3];
        inner.y = y + insets[0];
        inner.width = Math.max(0, width - insets[1] - insets[3]);
        inner.height = Math.max(0, height - insets[0] - insets[2]);
        this._viewWidth = inner.width;
        this._viewHeight = inner.height;

        // the children in the flow, then the absolute ones
        this._layoutChildren(inner, style);
        for (const child of this.children) {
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
        // the room: the box without border
        const border = style.borderWidth;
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

        child._layout(x - this.#scrollX, y - this.#scrollY, width, height);
    }

    /**
     * Sets its box; a change draws its former and its new place again.
     */
    _setBox(x, y, width, height) {
        const box = this.box;
        const isSame = box.x === x && box.y === y && box.width === width && box.height === height;
        if (isSame) {
            return;
        }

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
        this.box.x += moveX;
        this.box.y += moveY;
        this._inner.x += moveX;
        this._inner.y += moveY;

        for (const child of this.children) {
            child._shiftBoxes(moveX, moveY);
        }
    }

    /**
     * Keeps the scroll position within the content (after a layout).
     */
    _clampScroll() {
        this.#scrollX = clamp(this.#scrollX, 0, Math.max(0, this._contentWidth - this._viewWidth));
        this.#scrollY = clamp(this.#scrollY, 0, Math.max(0, this._contentHeight - this._viewHeight));
    }

    /**
     * True when its content can scroll vertically (or horizontally): its
     * style says "scroll" that way and the content is larger than the view.
     */
    _canScroll(isVertical) {
        const style = this._style(MAIN, this._states);
        if (isVertical) {
            return style.overflowY === "scroll" && this._contentHeight > this._viewHeight;
        }
        return style.overflowX === "scroll" && this._contentWidth > this._viewWidth;
    }

    /**
     * A finger or a momentum moves its content (scroll bars shown) or
     * stopped.
     */
    _setScrolling(isScrolling) {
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
        if (!this._isShown()) {
            return null;
        }

        // out of a component that clips: nothing of it there
        const isInside = contains(this.box, x, y);
        if (!isInside && this._clips()) {
            return null;
        }

        // the last drawn first: it is over the others
        for (let index = this.children.length - 1; index >= 0; index--) {
            const hit = this.children[index]._hit(x, y);
            if (hit !== null) {
                return hit;
            }
        }

        return isInside ? this : null;
    }

    /**
     * True when neither it nor a parent is disabled.
     */
    _isEnabled() {
        for (let component = this; component !== null; component = component.parent) {
            if (component.disabled) {
                return false;
            }
        }
        return true;
    }

    /**
     * True when it is laid out and drawn (not hidden, not display: "none").
     */
    _isShown() {
        return !this.#hidden && (this._ui === null || this._style(MAIN, this._states).display !== "none");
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
        const states = isOn ? this._states | bit : this._states & ~bit;
        if (states === this._states) {
            return;
        }
        this._states = states;
        this._restyle();
    }

    /**
     * Its rules or its states changed: the styles of it and its children
     * resolved again, laid out and drawn again.
     */
    _restyle() {
        this.#forgetStyles();
        this._changed();
    }

    /**
     * Its content changed (a text, a child...): laid out and drawn again.
     */
    _changed() {
        const ui = this._ui;
        if (ui === null) {
            return;
        }
        ui._requestLayout();
        this.invalidate();
    }

    /**
     * Its content changed (a text, an icon): measured again in the room it
     * had at the last layout; the same size draws it again only, another
     * asks for a layout of the page (_changed()). A label whose value
     * changes many times a second then costs no layout (2026-12-07: on the
     * Open Nextion a layout of the page at each new text was about 15 % of
     * the time of the program).
     */
    _contentChanged() {
        // not laid out yet, or a layout coming anyway
        const ui = this._ui;
        const kept = this.#measure;
        if (ui === null || kept.pass < 0 || ui._isLayoutRequested) {
            this._changed();
            return;
        }

        // measured again in the same room (the kept size forgotten first)
        const { availableWidth, availableHeight, width, height } = kept;
        kept.pass = -1;
        const measured = this._measure(availableWidth, availableHeight);
        if (measured.width === width && measured.height === height) {
            this.invalidate();
            return;
        }

        this._changed();
    }

    /**
     * Steps an animation asked by ui._animate(this): true while it goes on.
     */
    _tick(now) {
        return false;
    }

    /**
     * Shown by 'ui' (its page is shown): it and its children, then
     * _attached().
     */
    _attach(ui) {
        this._ui = ui;
        this.#forgetStyles();
        for (const child of this.children) {
            child._attach(ui);
        }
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
        this._ui = null;
        this._isScrolling = false;
        for (const child of this.children) {
            child._detach();
        }
    }

    /**
     * The resolved style of one of its parts in 'states': every property,
     * from the defaults, its class's static defaults (main part), then the
     * rules that apply, the weakest first; 'color' and 'font' inherited.
     */
    _style(part, states) {
        // resolved already with the theme of now
        const ui = this._ui;
        const version = ui === null ? -1 : ui.theme.version;
        if (version !== this.#stylesVersion) {
            this.#styles.clear();
            this.#stylesVersion = version;
        }

        const key = `${part}:${states}`;
        let style = this.#styles.get(key);
        if (style === undefined) {
            style = this.#resolve(part, states);
            this.#styles.set(key, style);
        }
        return style;
    }

    /**
     * Resolves a style (see _style()).
     */
    #resolve(part, states) {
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

        // the rules that apply, the weakest first: fewer states, then older
        const rules = [];
        const candidates = ui === null ? [] : ui.theme._rulesFor(chain.names);
        for (const rule of [...candidates, ...this.#localRules]) {
            if (this.#applies(rule, part, states)) {
                rules.push(rule);
            }
        }
        rules.sort((a, b) => a.stateCount - b.stateCount || a.order - b.order);
        for (const rule of rules) {
            Object.assign(style, rule.props);
        }

        // colors given by role
        const colors = ui === null ? {} : ui.theme.colors;
        for (const property of COLOR_PROPERTIES) {
            if (typeof style[property] === "string") {
                style[property] = colors[style[property]] ?? null;
            }
        }

        // inherited: a part from the main part, the main part from the parent
        if (style.color === undefined || style.font === undefined) {
            const from = this.#inheritedFrom(part, states);
            style.color ??= from === null ? (colors.onSurface ?? 0xffffff) : from.color;
            style.font ??= from === null ? "normal" : from.font;
        }

        // the padding as four sides, and what the inner box loses
        style.padding = paddingOf(style.padding);
        const border = style.borderWidth;
        const padding = style.padding;
        style.insets = [padding[0] + border, padding[1] + border, padding[2] + border, padding[3] + border];
        return style;
    }

    /**
     * The style 'color' and 'font' are inherited from: its main part for a
     * part, its parent's main part for its main part; null: the theme's.
     */
    #inheritedFrom(part, states) {
        if (part !== MAIN) {
            return this._style(MAIN, states);
        }
        const parent = this.parent;
        return parent === null ? null : parent._style(MAIN, parent._states);
    }

    /**
     * True when 'rule' applies to its 'part' in 'states' (its type was
     * chosen already): same part, its states all there, its classes all
     * there.
     */
    #applies(rule, part, states) {
        if (rule.part !== part) {
            return false;
        }

        const hasStates = (rule.states & ~states) === 0;
        if (!hasStates) {
            return false;
        }

        for (const name of rule.classes) {
            if (!this.#classes.includes(name)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Drops the resolved styles of it and of its children (inherited ones
     * may change).
     */
    #forgetStyles() {
        this.#styles.clear();
        for (const child of this.children) {
            child.#forgetStyles();
        }
    }
}

// ### Containers ###############################################################

/**
 * A container whose children are laid out in a column.
 */
export class VBox extends Component {
}

/**
 * A container whose children are laid out in a row.
 */
export class HBox extends Component {
    static defaults = { flexDirection: "row" };
}

// ### Label ####################################################################

/**
 * One line of text.
 */
export class Label extends Component {
    #text;

    /**
     * Options of Component, and 'text'.
     */
    constructor({ text = "", ...options } = {}) {
        super(options);
        this.#text = String(text);
    }

    /** Its text. */
    get text() {
        return this.#text;
    }

    set text(value) {
        const text = String(value);
        if (text === this.#text) {
            return;
        }
        this.#text = text;
        this._contentChanged();
    }

    /**
     * Its text, aligned by textAlign, centered vertically.
     */
    draw(ctx) {
        super.draw(ctx);

        const style = ctx.style();
        const inner = this._inner;
        const width = ctx.textWidth(this.#text, style);
        const cy = inner.y + (inner.height >> 1);
        ctx.text(alignedX(style.textAlign, inner, width), ctx.textTop(cy, style), this.#text, style);
    }

    /**
     * The width of its text, the height of a line.
     */
    _measureContent(availableWidth, availableHeight, style) {
        const font = this._ui._font(style);
        return { width: this._ui._textWidth(this.#text, font), height: font.lineHeight };
    }
}

// ### Button ###################################################################

/**
 * A button: a text, an icon or both; onClick(event) when a finger lifts on
 * it.
 */
export class Button extends Component {
    #text;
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

    /** Its text. */
    get text() {
        return this.#text;
    }

    set text(value) {
        this.#text = String(value);
        this._contentChanged();
    }

    /** Its icon name; null: none. */
    get icon() {
        return this.#icon;
    }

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
        const style = ctx.style();
        const inner = this._inner;
        const iconWidth = this.#icon === null ? 0 : ctx.iconWidth(this.#icon, style);
        const textWidth = this.#text === "" ? 0 : ctx.textWidth(this.#text, style);
        const spacing = iconWidth > 0 && textWidth > 0 ? style.gap : 0;
        const cy = inner.y + (inner.height >> 1);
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
    _measureContent(availableWidth, availableHeight, style) {
        const ui = this._ui;
        const iconWidth = this.#icon === null ? 0 : ui._iconWidth(this.#icon, style);
        const textWidth = this.#text === "" ? 0 : ui._textWidth(this.#text, ui._font(style));
        const spacing = iconWidth > 0 && textWidth > 0 ? style.gap : 0;
        const height = Math.max(ui._font(style).lineHeight, this.#icon === null ? 0 : ui._iconFont(style).lineHeight);
        return { width: iconWidth + spacing + textWidth, height };
    }
}

// ### Switch and Checkbox ######################################################

/**
 * What a Switch and a Checkbox share: a 'text' and a value turned by a
 * finger lifted anywhere on the line; onChange(checked, component).
 */
class Toggle extends Component {
    _text;
    _onChange;

    /**
     * Options of Component, and 'text', 'checked', 'onChange'.
     */
    constructor({ text = "", checked = false, onChange, ...options } = {}) {
        super(options);
        this._text = String(text);
        this._onChange = onChange;
        if (checked) {
            this._states |= CHECKED;
        }
    }

    /** Its text. */
    get text() {
        return this._text;
    }

    set text(value) {
        this._text = String(value);
        this._contentChanged();
    }

    /** True when on (state ':checked'); set by the program: no onChange. */
    get checked() {
        return (this._states & CHECKED) !== 0;
    }

    set checked(value) {
        this._setState(CHECKED, value === true);
    }

    /**
     * Taken by any finger (the whole line reacts).
     */
    onPointerDown(event) {
        this._setState(ACTIVE, true);
        return true;
    }

    /**
     * Lifted on it: turned, onChange told.
     */
    onPointerUp(event) {
        this._setState(ACTIVE, false);
        if (!contains(this.box, event.clientX, event.clientY)) {
            return;
        }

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
        const inner = this._inner;
        const cy = inner.y + (inner.height >> 1);
        ctx.text(x, ctx.textTop(cy, style), this._text, style);
    }

    /**
     * The text and a mark 'part' (the track, the box) side by side.
     */
    _measureWith(part, style) {
        const ui = this._ui;
        const mark = this._style(part, this._states);
        const font = ui._font(style);
        const textWidth = this._text === "" ? 0 : ui._textWidth(this._text, font);
        const spacing = textWidth > 0 ? style.gap : 0;
        return { width: textWidth + spacing + (mark.width ?? 0), height: Math.max(font.lineHeight, mark.height ?? 0) };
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

    /** True when on; set by the program: no onChange, no slide. */
    get checked() {
        return super.checked;
    }

    set checked(value) {
        super.checked = value;
        this.#slide = null;
        this.#knob = this.checked ? 1 : 0;
    }

    /**
     * Its text, then the track at the right end and its knob.
     */
    draw(ctx) {
        super.draw(ctx);
        this._drawText(ctx, this._inner.x);

        // the track, at the right, centered vertically
        const inner = this._inner;
        const track = ctx.style("track");
        const trackBox = {
            x: inner.x + inner.width - track.width,
            y: inner.y + ((inner.height - track.height) >> 1),
            width: track.width,
            height: track.height,
        };
        ctx.fillBox(trackBox, track);

        // the knob, as far as it slid
        const thumb = ctx.style("thumb");
        const margin = (track.height - thumb.height) >> 1;
        const travel = track.width - thumb.width - 2 * margin;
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
    _measureContent(availableWidth, availableHeight, style) {
        return this._measureWith("track", style);
    }

    /**
     * Turned by a finger: the knob slides to its new side.
     */
    _turned() {
        this.#slide = { from: this.#knob, to: this.checked ? 1 : 0, start: Date.now() };
        this._ui?._animate(this);
    }

    /**
     * A step of the slide.
     */
    _tick(now) {
        const slide = this.#slide;
        if (slide === null) {
            return false;
        }

        // where it is now; at the end, still
        const progress = Math.min(1, (now - slide.start) / SWITCH_SLIDE_MS);
        this.#knob = slide.from + (slide.to - slide.from) * progress;
        this.invalidate();
        if (progress >= 1) {
            this.#slide = null;
            return false;
        }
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

        // the box, centered vertically
        const inner = this._inner;
        const box = ctx.style("box");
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
            ctx.icon("check", boxBox.x + ((boxBox.width - width) >> 1), boxBox.y + (boxBox.height >> 1), check);
        }

        this._drawText(ctx, inner.x + box.width + ctx.style().gap);
    }

    /**
     * The box and the text.
     */
    _measureContent(availableWidth, availableHeight, style) {
        return this._measureWith("box", style);
    }
}

// ### Slider ###################################################################

/**
 * A slider: a value between 'min' and 'max' moved by a finger along its
 * track; onInput(value, slider) while the finger moves, onChange(value,
 * slider) when it lifts (if the value changed), as the web's. Parts
 * 'track', 'progress', 'thumb'.
 */
export class Slider extends Component {
    #min;
    #max;
    #step;                          // the value is a multiple of it from min; 0: any
    #value;
    #onInput;
    #onChange;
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
        this.#value = this.#fit(value);
    }

    /** Its value; set by the program: kept within min..max on a step, no event. */
    get value() {
        return this.#value;
    }

    set value(value) {
        const fitted = this.#fit(value);
        if (fitted === this.#value) {
            return;
        }
        this.#value = fitted;
        this.invalidate();
    }

    /**
     * The track, the progress up to the thumb, the thumb.
     */
    draw(ctx) {
        super.draw(ctx);

        // the track, between the two places of the thumb's center
        const inner = this._inner;
        const cy = inner.y + (inner.height >> 1);
        const { left, length } = this.#travel();
        const track = ctx.style("track");
        ctx.fillBox({ x: left, y: cy - (track.height >> 1), width: length, height: track.height }, track);

        // the progress, up to the thumb's center
        const center = left + Math.round(length * this.#ratio());
        const progress = ctx.style("progress");
        ctx.fillBox({ x: left, y: cy - (progress.height >> 1), width: center - left, height: progress.height }, progress);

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
        if (this.#value !== this.#valueAtDown) {
            this.#onChange?.(this.#value, this);
        }
    }

    /**
     * A thumb's height, the room of the track.
     */
    _measureContent(availableWidth, availableHeight, style) {
        const thumb = this._style("thumb", this._states);
        return { width: 0, height: thumb.height ?? 0 };
    }

    /**
     * The value under the finger at 'event'; onInput when it changed.
     */
    #follow(event) {
        const { left, length } = this.#travel();
        const ratio = length > 0 ? clamp((event.clientX - left) / length, 0, 1) : 0;
        const value = this.#fit(this.#min + ratio * (this.#max - this.#min));
        if (value === this.#value) {
            return;
        }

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
        const inner = this._inner;
        const resting = this._style("thumb", this._states & ~ACTIVE).width ?? 0;
        const pressed = this._style("thumb", this._states | ACTIVE).width ?? 0;
        const half = Math.max(resting, pressed) >> 1;
        return { left: inner.x + half, length: Math.max(0, inner.width - 2 * half) };
    }

    /**
     * Where the value is between min and max, 0 to 1.
     */
    #ratio() {
        const span = this.#max - this.#min;
        return span === 0 ? 0 : (this.#value - this.#min) / span;
    }

    /**
     * A value kept within min..max, on a step.
     */
    #fit(value) {
        const low = Math.min(this.#min, this.#max);
        const high = Math.max(this.#min, this.#max);
        let fitted = clamp(value, low, high);
        if (this.#step > 0) {
            fitted = this.#min + Math.round((fitted - this.#min) / this.#step) * this.#step;
            fitted = clamp(fitted, low, high);
        }
        return fitted;
    }
}

// ### Image ####################################################################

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

        const image = this.#image;
        const inner = this._inner;
        const x = inner.x + ((inner.width - image.width) >> 1);
        const y = inner.y + ((inner.height - image.height) >> 1);
        ctx.display.drawImage(x, y, image);
    }

    /**
     * The size of the image.
     */
    _measureContent(availableWidth, availableHeight, style) {
        return { width: this.#image.width, height: this.#image.height };
    }

    /**
     * Shown: the image given to the display (once per file).
     */
    _attached() {
        this.#image ??= this._ui.display.image(this.#source);
    }
}

// ### Canvas ###################################################################

/**
 * An area the program draws in itself: draw(ctx, width, height) with the
 * Display's calls (ctx.display), in coordinates from the top left of its
 * inner box, cut to it. invalidate() draws it again (a new trace of a
 * chart...). Its size comes from its style (width, height, flex).
 */
export class Canvas extends Component {
    #draw;

    /**
     * Options of Component, and 'draw(ctx, width, height)'.
     */
    constructor({ draw, ...options } = {}) {
        super(options);
        if (typeof draw !== "function") {
            throw new TypeError("ui: a Canvas needs a 'draw' function");
        }
        this.#draw = draw;
    }

    /**
     * Its background, then the program's drawing, moved to its inner box
     * and cut to it.
     */
    draw(ctx) {
        super.draw(ctx);

        const inner = this._inner;
        const display = ctx.display;
        ctx.clip(inner.x, inner.y, inner.width, inner.height);
        display.setOrigin(inner.x, inner.y);
        try {
            this.#draw(ctx, inner.width, inner.height);
        } finally {
            display.setOrigin(0, 0);
        }
    }

    /**
     * No content of its own: its style gives its size.
     */
    _measureContent(availableWidth, availableHeight, style) {
        return { width: 0, height: 0 };
    }
}

// ### List #####################################################################

/**
 * A list of rows drawn from data (no component per row), which scrolls. An
 * item is a string, or { text, detail, chevron } (detail: muted text on the
 * right; chevron: a caret on the right); 'drawItem(ctx, item, box, index,
 * style)' draws a row instead. onClick(event) when a finger lifts on a row
 * (event.index, event.item). Parts 'item', 'separator', 'detail',
 * 'chevron'. For controls in rows: a VBox with overflowY: "scroll" and real
 * components.
 */
export class List extends Component {
    #items;
    #drawItem;                      // the program's; undefined: the default rows
    #pressed = -1;                  // the row under the finger that took it; -1: none

    /**
     * Options of Component, and 'items', 'drawItem', 'onClick'.
     */
    constructor({ items = [], drawItem, ...options } = {}) {
        super(options);
        this.#items = items;
        this.#drawItem = drawItem;
    }

    /** Its items; set: laid out and drawn again. */
    get items() {
        return this.#items;
    }

    set items(value) {
        this.#items = value;
        this._changed();
    }

    /**
     * The rows in view, each with its separator.
     */
    draw(ctx) {
        super.draw(ctx);

        // the rows in view, cut to the inner box
        const inner = this._inner;
        const items = this.#items;
        const itemStyle = ctx.style("item");
        const rowHeight = this.#rowHeight();
        const first = Math.max(0, Math.floor(this.scrollY / rowHeight));
        const last = Math.min(items.length, Math.ceil((this.scrollY + inner.height) / rowHeight));
        const separator = ctx.style("separator");
        ctx.clip(inner.x, inner.y, inner.width, inner.height);

        for (let index = first; index < last; index++) {
            // the row, pressed or not
            const rowBox = { x: inner.x, y: inner.y - this.scrollY + index * rowHeight, width: inner.width, height: rowHeight };
            const style = index === this.#pressed ? ctx.style("item", this._states | ACTIVE) : itemStyle;
            ctx.fillBox(rowBox, style);
            if (this.#drawItem === undefined) {
                this.#drawDefault(ctx, items[index], rowBox, style);
            } else {
                this.#drawItem(ctx, items[index], rowBox, index, style);
            }

            // its separator, under its text (none under the last)
            const hasSeparator = index < items.length - 1 && separator.backgroundColor !== null;
            if (hasSeparator) {
                const left = rowBox.x + style.padding[3];
                const thickness = separator.height ?? 1;
                ctx.display.fillRect(left, rowBox.y + rowHeight - thickness, rowBox.width - style.padding[3], thickness, separator.backgroundColor);
            }
        }
    }

    /**
     * A finger on a row: taken when there is an onClick (the row shows
     * pressed).
     */
    onPointerDown(event) {
        if (this._onClick === undefined) {
            return false;
        }

        this.#pressed = this.#rowAt(event.clientY);
        this.invalidate();
        return this.#pressed >= 0;
    }

    /**
     * Lifted on the row it was put down on: onClick with its index and item.
     */
    onPointerUp(event) {
        const index = this.#pressed;
        this.#pressed = -1;
        this.invalidate();

        const isSameRow = index >= 0 && contains(this.box, event.clientX, event.clientY) && this.#rowAt(event.clientY) === index;
        if (isSameRow) {
            this._onClick({ ...event, index, item: this.#items[index] });
        }
    }

    /**
     * The finger became a scroll: no row pressed.
     */
    onPointerCancel(event) {
        this.#pressed = -1;
        this.invalidate();
    }

    /**
     * All its rows (a list in a column without flex nor height takes them
     * all: give it flex: 1 or a height to scroll).
     */
    _measureContent(availableWidth, availableHeight, style) {
        return { width: 0, height: this.#items.length * this.#rowHeight() };
    }

    /**
     * No children: the content is its rows.
     */
    _layoutChildren(inner, style) {
        this._contentWidth = inner.width;
        this._contentHeight = this.#items.length * this.#rowHeight();
        this._clampScroll();
    }

    /**
     * The height of a row (style of the part 'item'), at least 1.
     */
    #rowHeight() {
        return Math.max(1, this._style("item", this._states).height ?? 44);
    }

    /**
     * The row at 'y' of the screen; -1: none.
     */
    #rowAt(y) {
        const index = Math.floor((y - this._inner.y + this.scrollY) / this.#rowHeight());
        return index >= 0 && index < this.#items.length ? index : -1;
    }

    /**
     * A default row: its text on the left, its chevron and detail on the
     * right.
     */
    #drawDefault(ctx, item, box, style) {
        const isText = typeof item !== "object" || item === null;
        const text = isText ? String(item) : String(item.text ?? "");
        const padding = style.padding;
        const cy = box.y + (box.height >> 1);
        let right = box.x + box.width - padding[1];

        // the text
        ctx.text(box.x + padding[3], ctx.textTop(cy, style), text, style);
        if (isText) {
            return;
        }

        // the chevron, at the right end
        if (item.chevron) {
            const chevron = ctx.style("chevron");
            const width = ctx.iconWidth("caret-right", chevron);
            right -= width;
            ctx.icon("caret-right", right, cy, chevron);
            right -= style.gap || 8;
        }

        // the detail, before it
        if (item.detail !== undefined) {
            const detail = ctx.style("detail");
            const string = String(item.detail);
            const width = ctx.textWidth(string, detail);
            ctx.text(right - width, ctx.textTop(cy, detail), string, detail);
        }
    }
}

// ### Tabs #####################################################################

/**
 * Tabs: a bar of titles, the chosen tab's content under it. 'tabs': [{
 * title, content }], content a component or a function that makes it (made
 * when chosen, freed when another is chosen). onChange(index, tabs) when a
 * finger chooses a tab. Parts 'bar', 'tab' (:checked for the chosen one),
 * 'indicator' (the line under it).
 */
export class Tabs extends Component {
    #tabs;
    #value;                         // the chosen tab
    #onChange;
    #pressed = -1;                  // the tab under the finger; -1: none
    #content = null;                // the chosen tab's component

    /**
     * Options of Component, and 'tabs', 'value' (0), 'onChange'.
     */
    constructor({ tabs = [], value = 0, onChange, ...options } = {}) {
        super(options);
        this.#tabs = tabs;
        this.#onChange = onChange;
        this.#value = -1;
        this.#choose(value);
    }

    /** The chosen tab; set by the program: no onChange. */
    get value() {
        return this.#value;
    }

    set value(index) {
        this.#choose(index);
    }

    /**
     * The bar: each tab's title centered in its share, the chosen one
     * underlined.
     */
    draw(ctx) {
        super.draw(ctx);

        // the bar
        const inner = this._inner;
        const bar = ctx.style("bar");
        const barHeight = this.#barHeight();
        ctx.fillBox({ x: inner.x, y: inner.y, width: inner.width, height: barHeight }, bar);

        // each tab, an equal share of the width
        const count = this.#tabs.length;
        const cy = inner.y + (barHeight >> 1);
        for (let index = 0; index < count; index++) {
            const left = inner.x + Math.round(inner.width * index / count);
            const right = inner.x + Math.round(inner.width * (index + 1) / count);
            const isChosen = index === this.#value;
            const states = this._states | (isChosen ? CHECKED : 0) | (index === this.#pressed ? ACTIVE : 0);
            const tab = ctx.style("tab", states);
            const title = String(this.#tabs[index].title ?? "");
            const width = ctx.textWidth(title, tab);
            ctx.fillBox({ x: left, y: inner.y, width: right - left, height: barHeight }, tab);
            ctx.text(left + ((right - left - width) >> 1), ctx.textTop(cy, tab), title, tab);

            // the line under the chosen one
            if (isChosen) {
                const indicator = ctx.style("indicator", states);
                const thickness = indicator.height ?? 3;
                ctx.fillBox({ x: left, y: inner.y + barHeight - thickness, width: right - left, height: thickness }, indicator);
            }
        }
    }

    /**
     * A finger on the bar: taken (the tab under it).
     */
    onPointerDown(event) {
        const index = this.#tabAt(event.clientX, event.clientY);
        if (index < 0) {
            return false;
        }

        this.#pressed = index;
        this.invalidate();
        return true;
    }

    /**
     * Lifted on the tab it was put down on: that tab chosen.
     */
    onPointerUp(event) {
        const index = this.#pressed;
        this.#pressed = -1;
        this.invalidate();

        const isSameTab = index >= 0 && this.#tabAt(event.clientX, event.clientY) === index;
        if (isSameTab && index !== this.#value) {
            this.#choose(index);
            this.#onChange?.(index, this);
        }
    }

    /**
     * Taken by a scroll: no tab pressed.
     */
    onPointerCancel(event) {
        this.#pressed = -1;
        this.invalidate();
    }

    /**
     * The bar and the content.
     */
    _measureContent(availableWidth, availableHeight, style) {
        const barHeight = this.#barHeight();
        const content = this.#content?._measure(availableWidth, availableHeight - barHeight) ?? { width: 0, height: 0 };
        return { width: content.width, height: barHeight + content.height };
    }

    /**
     * The content fills the room under the bar.
     */
    _layoutChildren(inner, style) {
        const barHeight = this.#barHeight();
        this._contentWidth = inner.width;
        this._contentHeight = inner.height;
        this.#content?._layout(inner.x, inner.y + barHeight, inner.width, Math.max(0, inner.height - barHeight));
    }

    /**
     * The content is cut to the room under the bar.
     */
    _clips() {
        return true;
    }

    /**
     * The room under the bar.
     */
    _clipBox() {
        const inner = this._inner;
        const barHeight = this.#barHeight();
        return { x: inner.x, y: inner.y + barHeight, width: inner.width, height: Math.max(0, inner.height - barHeight) };
    }

    /**
     * Chooses a tab: the content of the former one taken out (freed when
     * made by a function), the new one made and put in.
     */
    #choose(index) {
        const isValid = index >= 0 && index < this.#tabs.length;
        if (!isValid || index === this.#value) {
            return;
        }

        // the former content out
        if (this.#content !== null) {
            this.remove(this.#content);
            this.#content = null;
        }

        // the new one in
        const source = this.#tabs[index].content;
        const content = typeof source === "function" ? source() : source;
        this.#value = index;
        if (content instanceof Component) {
            this.#content = content;
            this.add(content);
        }
        this.invalidate();
    }

    /**
     * The height of the bar (style of the part 'bar').
     */
    #barHeight() {
        return this._style("bar", this._states).height ?? 44;
    }

    /**
     * The tab at (x, y) of the screen; -1: not on the bar.
     */
    #tabAt(x, y) {
        const inner = this._inner;
        const isOnBar = x >= inner.x && x < inner.x + inner.width && y >= inner.y && y < inner.y + this.#barHeight();
        if (!isOnBar || this.#tabs.length === 0) {
            return -1;
        }
        return Math.min(this.#tabs.length - 1, Math.floor((x - inner.x) * this.#tabs.length / inner.width));
    }
}

// ### AppBar ###################################################################

/**
 * The title bar of a page: a back arrow (shown when a page is under this one,
 * or when 'onBack' is given: it calls onBack(), else ui.pop()), the title,
 * then the 'actions' (components, as Buttons of class "text").
 */
export class AppBar extends HBox {
    #back;                          // the back Button
    #title;                         // the title Label
    #onBack;

    /**
     * Options of Component, and 'title', 'actions', 'onBack'.
     */
    constructor({ title = "", actions = [], onBack, ...options } = {}) {
        super(options);
        this.#onBack = onBack;

        // the back arrow, the title taking the room, the actions
        this.#back = new Button({
            className: "text",
            icon: "arrow-left",
            style: { color: "onSurface" },
            onClick: () => this.#goBack(),
        });
        this.#title = new Label({ className: "title", text: title, style: { flex: 1 } });
        this.add(this.#back);
        this.add(this.#title);
        for (const action of actions) {
            this.add(action);
        }
    }

    /** Its title. */
    get title() {
        return this.#title.text;
    }

    set title(value) {
        this.#title.text = value;
    }

    /**
     * Shown: the back arrow only when there is somewhere to go back.
     */
    _attached() {
        this.#back.hidden = this.#onBack === undefined && !this._ui.canGoBack;
    }

    /**
     * The back arrow: onBack(), else the page under this one.
     */
    #goBack() {
        if (this.#onBack !== undefined) {
            this.#onBack();
            return;
        }
        this._ui?.pop();
    }
}
