/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui/tabs" of the standard library: Tabs, a bar of titles
// and the chosen tab's content. A program imports "stdlib/ui".

import { ACTIVE, CHECKED } from "./base";
import { Component } from "./component";

// ### Tabs ####################################################################

/**
 * Tabs: a bar of titles, the chosen tab's content under it. 'tabs': [{
 * title, content }], content a component or a function that makes it (made
 * when chosen, freed when another is chosen). onChange(index, tabs) when a
 * finger chooses a tab. Parts 'bar', 'tab' (:checked for the chosen one),
 * 'indicator' (the line under it).
 */
export class Tabs extends Component {
    #tabs;                          // the program's [{ title, content }]
    #value;                         // the index of the chosen tab; -1: none
    #onChange;                      // the program's onChange(index, tabs); undefined: none
    #pressed = -1;                  // the tab under the finger; -1: none
    #content = null;                // the chosen tab's component

    /**
     * Options of Component, and 'tabs', 'value' (0), 'onChange'.
     */
    constructor({ tabs = [], value = 0, onChange, ...options } = {}) {
        super(options);
        this.#tabs = tabs;
        this.#onChange = onChange;

        // none chosen yet (-1), then the one asked
        this.#value = -1;
        this.#choose(value);
    }

    /**
     * The index of the chosen tab.
     */
    get value() {
        return this.#value;
    }

    /**
     * Chooses a tab, by the program: no onChange.
     */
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

        // the titles on the middle line of the bar
        const count = this.#tabs.length;
        const cy = inner.y + (barHeight >> 1);

        for (let index = 0; index < count; index++) {
            // its share of the width
            const left = inner.x + Math.round(inner.width * index / count);
            const right = inner.x + Math.round(inner.width * (index + 1) / count);
            const shareWidth = right - left;

            // its states: chosen, pressed
            const isChosen = index === this.#value;
            const isPressed = index === this.#pressed;
            let states = this._states;
            if (isChosen) {
                states |= CHECKED;
            }

            if (isPressed) {
                states |= ACTIVE;
            }

            // its background, its title centered in it
            const tab = ctx.style("tab", states);
            const title = String(this.#tabs[index].title ?? "");
            const width = ctx.textWidth(title, tab);
            ctx.fillBox({ x: left, y: inner.y, width: shareWidth, height: barHeight }, tab);
            ctx.text(left + ((shareWidth - width) >> 1), ctx.textTop(cy, tab), title, tab);

            // the line under the chosen one
            if (isChosen) {
                const indicator = ctx.style("indicator", states);
                const thickness = indicator.height ?? 3;
                ctx.fillBox({ x: left, y: inner.y + barHeight - thickness, width: shareWidth, height: thickness }, indicator);
            }
        }
    }

    /**
     * A finger on the bar: taken (the tab under it).
     */
    onPointerDown(event) {
        // not on a tab: the finger not taken (false)
        const index = this.#tabAt(event.clientX, event.clientY);
        if (index < 0) {
            return false;
        }

        // that tab pressed; the finger taken (true)
        this.#pressed = index;
        this.invalidate();
        return true;
    }

    /**
     * Lifted on the tab it was put down on: that tab chosen.
     */
    onPointerUp(event) {
        // the pressed tab released (-1: none)
        const index = this.#pressed;
        this.#pressed = -1;
        this.invalidate();

        // still on that tab, another one than the chosen: chosen, onChange
        const isSameTab = index >= 0 && this.#tabAt(event.clientX, event.clientY) === index;
        const isNewChoice = isSameTab && index !== this.#value;
        if (isNewChoice) {
            this.#choose(index);
            this.#onChange?.(index, this);
        }
    }

    /**
     * Taken by a scroll: no tab pressed (-1).
     */
    onPointerCancel(event) {
        this.#pressed = -1;
        this.invalidate();
    }

    /**
     * The bar and the content.
     */
    measureContent(availableWidth, availableHeight, style) {
        // the content's size in the room under the bar; none: zero
        const barHeight = this.#barHeight();
        const content = this.#content?._measure(availableWidth, availableHeight - barHeight) ?? { width: 0, height: 0 };

        // the bar over it
        return { width: content.width, height: barHeight + content.height };
    }

    /**
     * False: the content fills the room under the bar, whatever its size.
     */
    _placesBySize(child, oldWidth, oldHeight) {
        return false;
    }

    /**
     * The content fills the room under the bar.
     */
    _layoutChildren(inner, style) {
        // the content as large as the inner box
        const barHeight = this.#barHeight();
        this._contentWidth = inner.width;
        this._contentHeight = inner.height;

        // the chosen tab's component under the bar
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
        // no such tab, or chosen already: nothing changes
        const isValid = index >= 0 && index < this.#tabs.length;
        if (!isValid || index === this.#value) {
            return;
        }

        // the former content out
        if (this.#content !== null) {
            this.remove(this.#content);
            this.#content = null;
        }

        // the new one: the component, or made by its function
        const source = this.#tabs[index].content;
        let content = source;
        if (typeof source === "function") {
            content = source();
        }

        // chosen; its content in when it is a component
        this.#value = index;
        if (content instanceof Component) {
            this.#content = content;
            this.add(content);
        }

        // drawn again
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
        // on the bar, which has tabs
        const inner = this._inner;
        const count = this.#tabs.length;
        const isInWidth = x >= inner.x && x < inner.x + inner.width;
        const isOnBar = isInWidth && y >= inner.y && y < inner.y + this.#barHeight();

        // off the bar, or no tab: none (-1)
        if (!isOnBar || count === 0) {
            return -1;
        }

        // the share of the width under x (the last one at the right edge)
        const index = Math.floor((x - inner.x) * count / inner.width);
        return Math.min(count - 1, index);
    }
}
