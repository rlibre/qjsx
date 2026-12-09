/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/theme" of the standard library: the fonts, colors and
// styles of an interface (Theme), and the default theme. A program imports
// "stdlib/ui".

import { parseRule, nextRuleOrder } from "./base";
import icons16 from "../fonts/ui-icons16.bin" with { type: "bytes" };
import icons24 from "../fonts/ui-icons24.bin" with { type: "bytes" };

// ### Constants ###############################################################

// The density the sizes of the themes are written for: a point is a pixel
// there (Android's dp).
const BASE_PPI = 160;

// Pressed colors: this much of white (dark theme) or black (light theme).
const ACTIVE_MIX = 0.2;

// The order of the styles a theme makes when its Ui starts (made by a
// function, scaled): before every rule added by the program, even earlier.
const FIRST_RULE = -Number.MAX_SAFE_INTEGER;

// The colors of the dark default theme, by role.
const DARK_COLORS = {
    primary: 0x3b82f6,              // buttons, chosen things
    onPrimary: 0xffffff,            // text over primary
    background: 0x0d1117,           // the screen
    surface: 0x161d27,              // bars, cards
    onSurface: 0xe6edf3,            // text
    outline: 0x2a3441,              // borders, tracks, separators
    muted: 0x8b9bb0,                // secondary text
};

// The colors of the light default theme, by the same roles.
const LIGHT_COLORS = {
    primary: 0x2563eb,
    onPrimary: 0xffffff,
    background: 0xf5f7fa,
    surface: 0xffffff,
    onSurface: 0x1f2937,
    outline: 0xd1d5db,
    muted: 0x6b7280,
};

// #############################################################################

// ### Helpers #################################################################

/**
 * A channel (0 to 255) moved 'amount' (0 to 1) of the way from 'from' to
 * 'to', rounded.
 */
function mixChannel(from, to, amount) {
    return Math.round(from + (to - from) * amount);
}

/**
 * A color 0xRRGGBB moved 'amount' (0 to 1) of the way toward 'toward'.
 */
function mix(color, toward, amount) {
    // each channel by its name: red, green, blue
    const red = mixChannel((color >> 16) & 0xff, (toward >> 16) & 0xff, amount);
    const green = mixChannel((color >> 8) & 0xff, (toward >> 8) & 0xff, amount);
    const blue = mixChannel(color & 0xff, toward & 0xff, amount);

    // packed again as 0xRRGGBB
    return (red << 16) | (green << 8) | blue;
}

/**
 * A pressed color: lighter on a dark theme, darker on a light one.
 */
function pressedColor(color, isDark) {
    const toward = isDark ? 0xffffff : 0x000000;
    return mix(color, toward, ACTIVE_MIX);
}

/**
 * A size in points, in whole pixels (at least one); 'scale' is in pixels
 * per point.
 */
function toPixels(points, scale) {
    return Math.max(1, Math.round(points * scale));
}

/**
 * Sort comparator: the rules by their order, the earliest first.
 */
function byOrder(a, b) {
    return a.order - b.order;
}

/**
 * Appends the rules of 'list' to 'rules', in their order; nothing when
 * 'list' is undefined (no rule for that type).
 */
function appendRules(rules, list) {
    // no rule for that type: nothing to add
    if (list === undefined) {
        return;
    }

    for (const rule of list) {
        rules.push(rule);
    }
}

/**
 * The styles of the default theme for the color roles 'colors', by selector
 * (by the NAME of each component: importing the theme pulls no component
 * class), their sizes in points multiplied by 'scale' (pixels per point:
 * ppi / 160).
 */
function defaultStyles(colors, isDark, scale) {
    // the rules, by component name, then by part and state
    return {
        "::scrollbar": { width: toPixels(3, scale), backgroundColor: colors.muted, borderRadius: toPixels(1, scale) },

        "Label.muted": { color: colors.muted },
        "Label.title": { font: "title", padding: [0, toPixels(8, scale)] },
        "Label.small": { font: "small" },

        "Button": { height: toPixels(44, scale), padding: [0, toPixels(16, scale)], gap: toPixels(8, scale), borderRadius: toPixels(8, scale), backgroundColor: colors.primary, color: colors.onPrimary, textAlign: "center" },
        "Button:active": { backgroundColor: pressedColor(colors.primary, isDark) },
        "Button.secondary": { backgroundColor: null, borderColor: colors.primary, borderWidth: toPixels(2, scale), color: colors.primary },
        "Button.secondary:active": { backgroundColor: pressedColor(colors.background, isDark) },
        "Button.text": { backgroundColor: null, color: colors.primary, padding: [0, toPixels(8, scale)] },
        "Button.text:active": { backgroundColor: pressedColor(colors.surface, isDark) },
        "Button:disabled": { backgroundColor: colors.outline, borderColor: colors.outline, color: colors.muted },
        "Button.text:disabled": { backgroundColor: null },

        "Switch": { height: toPixels(44, scale), gap: toPixels(12, scale) },
        "Switch:disabled": { color: colors.muted },
        "Switch::track": { width: toPixels(44, scale), height: toPixels(24, scale), borderRadius: toPixels(12, scale), backgroundColor: colors.outline },
        "Switch::track:checked": { backgroundColor: colors.primary },
        "Switch::track:checked:disabled": { backgroundColor: colors.muted },
        "Switch::thumb": { width: toPixels(18, scale), height: toPixels(18, scale), borderRadius: toPixels(9, scale), backgroundColor: 0xffffff },

        "Checkbox": { height: toPixels(44, scale), gap: toPixels(12, scale) },
        "Checkbox:disabled": { color: colors.muted },
        "Checkbox::box": { width: toPixels(22, scale), height: toPixels(22, scale), borderRadius: toPixels(4, scale), borderWidth: toPixels(2, scale), borderColor: colors.muted },
        "Checkbox::box:checked": { backgroundColor: colors.primary, borderColor: colors.primary },
        "Checkbox::box:checked:disabled": { backgroundColor: colors.muted, borderColor: colors.muted },
        "Checkbox::check": { color: colors.onPrimary },

        "Slider": { height: toPixels(44, scale), touchAction: "none" },
        "Slider::track": { height: toPixels(4, scale), borderRadius: toPixels(2, scale), backgroundColor: colors.outline },
        "Slider::progress": { height: toPixels(4, scale), borderRadius: toPixels(2, scale), backgroundColor: colors.primary },
        "Slider::thumb": { width: toPixels(20, scale), height: toPixels(20, scale), borderRadius: toPixels(10, scale), backgroundColor: colors.primary },
        "Slider::thumb:active": { width: toPixels(24, scale), height: toPixels(24, scale), borderRadius: toPixels(12, scale) },
        "Slider::progress:disabled": { backgroundColor: colors.muted },
        "Slider::thumb:disabled": { backgroundColor: colors.muted },

        "List": { overflowY: "scroll" },
        "List::item": { height: toPixels(44, scale), padding: [0, toPixels(16, scale)] },
        "List::item:active": { backgroundColor: pressedColor(colors.background, isDark) },
        "List::separator": { height: toPixels(1, scale), backgroundColor: colors.outline },
        "List::detail": { color: colors.muted },
        "List::chevron": { color: colors.muted },

        "Tabs::bar": { height: toPixels(44, scale), backgroundColor: colors.surface },
        "Tabs::tab": { color: colors.muted },
        "Tabs::tab:checked": { color: colors.primary },
        "Tabs::indicator": { height: toPixels(3, scale), backgroundColor: colors.primary },

        "AppBar": { height: toPixels(48, scale), padding: [0, toPixels(4, scale)], gap: toPixels(4, scale), alignItems: "center", backgroundColor: colors.surface },
    };
}

// ### Theme ###################################################################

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
        // a theme without a normal font: refused
        if (fonts.normal === undefined) {
            throw new TypeError("ui: the theme needs a 'normal' font");
        }

        // what it was given; one pixel per point until it is prepared
        this.fonts = fonts;
        this.colors = colors;
        this.icons = icons;
        this.ppi = ppi;             // pixels per inch; undefined: the display's
        this.scale = 1;             // pixels per point; 1 until the theme is prepared for a display
        this.version = 0;           // changes with the rules: the styles resolved before are dropped

        // styles given as a function: made later, scaled; else their rules now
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
        this.#addRules(styles, nextRuleOrder);
    }

    /**
     * Sets the density when a Ui starts with this theme (its own 'ppi', else
     * the display's), and makes the styles given as a function, scaled, once:
     * they come before every rule added by the program.
     */
    _prepare(displayPpi) {
        // no styles left to make (given as an object, or made already): nothing changes
        if (this.#makeStyles === null) {
            return;
        }

        // the density: the theme's, else the display's, else the base one
        this.scale = (this.ppi ?? displayPpi ?? BASE_PPI) / BASE_PPI;

        // the styles made once, scaled
        const styles = this.#makeStyles(this.scale);
        this.#makeStyles = null;

        // their rules numbered from FIRST_RULE up: before every rule of the program
        let order = FIRST_RULE;

        // each rule takes the next number
        this.#addRules(styles, () => {
            return order++;
        });
    }

    /**
     * Adds the rules of 'styles', each numbered by 'nextOrder()'.
     */
    #addRules(styles, nextOrder) {
        // each selector read into a rule, put at the end of the list of its type
        for (const selector of Object.keys(styles)) {
            const rule = parseRule(selector, styles[selector], nextOrder());
            const list = this.#rules.get(rule.type);
            if (list === undefined) {
                this.#rules.set(rule.type, [rule]);
            } else {
                list.push(rule);
            }
        }

        // the rules changed: the chains made again on demand, the resolved styles dropped
        this.#byChain.clear();
        this.version++;
    }

    /**
     * The rules for a component whose class chain is 'names' (from
     * chainOf()): those of each of its types and those without a type.
     */
    _rulesFor(names) {
        // made already for this chain: those
        let rules = this.#byChain.get(names);
        if (rules !== undefined) {
            return rules;
        }

        // the rules without a type, then those of each type of the chain
        rules = [];
        appendRules(rules, this.#rules.get(""));

        for (const name of names) {
            appendRules(rules, this.#rules.get(name));
        }

        // in the order they were added, kept for the next components of this chain
        rules.sort(byOrder);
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
    // the palette, with the roles the program replaces
    const baseColors = dark ? DARK_COLORS : LIGHT_COLORS;
    const palette = { ...baseColors, ...colors };

    // the theme, its styles made when its Ui starts, for the density known then
    return new Theme({
        fonts,
        colors: palette,
        styles: scale => {
            return defaultStyles(palette, dark, scale);
        },
        ppi,
        icons,
    });
}
