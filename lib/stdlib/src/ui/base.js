/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/base" of the standard library: what the parts of
// stdlib/ui share (the states of a component, the main part, the order of
// the style rules and their selectors, rectangles). A program imports
// "stdlib/ui".

// ### Constants ###############################################################

// The states of a component, as bits.
export const ACTIVE = 1;                   // pressed by a finger
export const CHECKED = 2;                  // on (a switch, a checkbox, the chosen tab)
export const DISABLED = 4;                 // receives no finger

// The bit of each state, by its name in a selector (":active"...).
export const STATE_BITS = { active: ACTIVE, checked: CHECKED, disabled: DISABLED };

// The part of a component its own style is for.
export const MAIN = "main";

// #############################################################################

// ### Module state ############################################################

// The order of the style rules, across themes and components: a later rule
// wins over an earlier one with as many states.
let ruleCount = 0;

// #############################################################################

// ### Helpers #################################################################

/**
 * The order of a new style rule: after every rule made before it (by a
 * theme or by a component).
 */
export function nextRuleOrder() {
    ruleCount++;
    return ruleCount;
}

/**
 * 'value' kept between 'low' and 'high'.
 */
export function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

/**
 * True when the rectangles { x, y, width, height } share a pixel.
 */
export function overlaps(a, b) {
    const isBeside = a.x + a.width <= b.x || b.x + b.width <= a.x;
    const isAboveOrBelow = a.y + a.height <= b.y || b.y + b.height <= a.y;
    return !isBeside && !isAboveOrBelow;
}

/**
 * The common part of two rectangles; null when they share no pixel.
 */
export function intersection(a, b) {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);

    // no pixel in common: null
    const isEmpty = right <= left || bottom <= top;
    if (isEmpty) {
        return null;
    }

    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The smallest rectangle holding both.
 */
export function union(a, b) {
    const left = Math.min(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const right = Math.max(a.x + a.width, b.x + b.width);
    const bottom = Math.max(a.y + a.height, b.y + b.height);
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The surface of a rectangle, pixels.
 */
export function surface(rect) {
    return rect.width * rect.height;
}

/**
 * True when the rectangles are the same.
 */
export function isSameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * True when (x, y) is in the rectangle.
 */
export function contains(rect, x, y) {
    const isInWidth = x >= rect.x && x < rect.x + rect.width;
    const isInHeight = y >= rect.y && y < rect.y + rect.height;
    return isInWidth && isInHeight;
}

/**
 * Reads a selector "Type.class:state::part:state" (each piece optional; the
 * states before and after the part add up) into a rule with its properties.
 * A TypeError for an unknown state or two parts.
 */
export function parseRule(selector, props, order) {
    // an empty rule: any type, no class, no state, the main part
    const rule = { type: "", classes: [], states: 0, stateCount: 0, part: MAIN, props, order };

    // the selector cut at its marks, the marks kept:
    // "Button.secondary::thumb:active" -> ["Button", ".", "secondary", "::", "thumb", ":", "active"]
    const pieces = selector.split(/(::|:|\.)/);

    // the type first (empty for none)
    rule.type = pieces[0];
    let hasPart = false;

    // then each mark with the name after it
    for (let at = 1; at + 1 < pieces.length; at += 2) {
        const mark = pieces[at];
        const name = pieces[at + 1];
        switch (mark) {
            case ".": {
                // a class
                rule.classes.push(name);
                break;
            }
            case ":": {
                // a state, its bit added: an unknown one refused
                const bit = STATE_BITS[name];
                if (bit === undefined) {
                    throw new TypeError(`ui: unknown state ':${name}' in '${selector}' (known: active, checked, disabled)`);
                }

                rule.states |= bit;
                rule.stateCount++;
                break;
            }
            default: {
                // "::", a part: only one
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
