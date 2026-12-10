/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/list" of the standard library: List, rows drawn from
// data. A program imports "stdlib/ui".

import { ACTIVE, contains } from "./base";
import { Component } from "./component";

// ### List ####################################################################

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
    #items;                         // the rows' data: strings or { text, detail, chevron }; the program's array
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

    /**
     * Its items.
     */
    get items() {
        return this.#items;
    }

    /**
     * Sets its items: laid out and drawn again.
     */
    set items(value) {
        this.#items = value;
        this._changed();
    }

    /**
     * The rows in view, each with its separator.
     */
    draw(ctx) {
        super.draw(ctx);

        // the rows in view
        const inner = this._inner;
        const items = this.#items;
        const itemStyle = ctx.style("item");
        const rowHeight = this.#rowHeight();
        const firstInView = Math.floor(this.scrollY / rowHeight);
        const lastInView = Math.ceil((this.scrollY + inner.height) / rowHeight);
        const first = firstInView > 0 ? firstInView : 0;
        const last = lastInView < items.length ? lastInView : items.length;
        const separator = ctx.style("separator");

        // cut to the inner box
        ctx.clip(inner.x, inner.y, inner.width, inner.height);

        for (let index = first; index < last; index++) {
            // the row, pressed or not
            const rowBox = { x: inner.x, y: inner.y - this.scrollY + index * rowHeight, width: inner.width, height: rowHeight };
            const isPressed = index === this.#pressed;
            const style = isPressed ? ctx.style("item", this._states | ACTIVE) : itemStyle;
            ctx.fillBox(rowBox, style);

            // its content: the program's drawing, else the default row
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
        // no onClick: the finger not taken (false)
        if (this._onClick === undefined) {
            return false;
        }

        // the row under it pressed; the finger taken (true) when it is on a row
        this.#pressed = this.#rowAt(event.clientY);
        this.invalidate();
        return this.#pressed >= 0;
    }

    /**
     * Lifted on the row it was put down on: onClick with its index and item.
     */
    onPointerUp(event) {
        // the pressed row released (-1: none)
        const index = this.#pressed;
        this.#pressed = -1;
        this.invalidate();

        // still on that row: its click
        const isInside = contains(this.box, event.clientX, event.clientY);
        const isSameRow = index >= 0 && isInside && this.#rowAt(event.clientY) === index;
        if (isSameRow) {
            this._onClick({ ...event, index, item: this.#items[index] });
        }
    }

    /**
     * The finger became a scroll: no row pressed (-1).
     */
    onPointerCancel(event) {
        this.#pressed = -1;
        this.invalidate();
    }

    /**
     * All its rows (a list in a column without flex nor height takes them
     * all: give it flex: 1 or a height to scroll).
     */
    measureContent(availableWidth, availableHeight, style) {
        return { width: 0, height: this.#items.length * this.#rowHeight() };
    }

    /**
     * No children: the content is its rows.
     */
    _layoutChildren(inner, style) {
        // the content: all its rows, as wide as the inner box
        this._contentWidth = inner.width;
        this._contentHeight = this.#items.length * this.#rowHeight();

        // the scroll kept inside it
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

        // above the first row or under the last one: none (-1)
        const isOnRow = index >= 0 && index < this.#items.length;
        if (!isOnRow) {
            return -1;
        }

        return index;
    }

    /**
     * A default row: its text on the left, its chevron and detail on the
     * right.
     */
    #drawDefault(ctx, item, box, style) {
        // what to write, on the middle line of the row
        const isText = typeof item !== "object" || item === null;
        const text = isText ? String(item) : String(item.text ?? "");
        const padding = style.padding;
        const cy = box.y + Math.floor(box.height / 2);
        let right = box.x + box.width - padding[1];

        // the text; a plain string has nothing else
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
