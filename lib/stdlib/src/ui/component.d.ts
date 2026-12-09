/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * `Component`, `VBox` and `HBox` of `stdlib/ui`.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/component
 */
declare module "stdlib/ui/component" {
    import type { Display, DisplayFont as Font } from "stdlib/display";
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    import type { Ui } from "stdlib/ui/screen";

    /**
     * What a pointer event tells: where the finger is in the component
     * (`offsetX`, `offsetY`) and on the screen (`clientX`, `clientY`), as on
     * the web.
     */
    export interface PointerEvent {
        target: Component;
        offsetX: number;
        offsetY: number;
        clientX: number;
        clientY: number;
    }

    /**
     * What {@link Component.draw} receives. The display list is already cut
     * to what the component may draw on.
     */
    export interface DrawContext {
        /** The display: its drawing calls add to the image being made. */
        readonly display: Display;

        /** The box of the component being drawn, screen pixels. */
        readonly box: Box;

        /** The resolved style of a part of the component (`"main"` by default), in its states or in `states`. */
        style(part?: string, states?: number): ResolvedStyle;

        /** The font of a style. */
        font(style: ResolvedStyle): Font;

        /** Fills `box` with the background of `style` and draws its border, with its rounded corners. */
        fillBox(box: Box, style: ResolvedStyle): void;

        /** Draws a line of text, the top left of its line at (x, y), in the font and color of `style`. */
        text(x: number, y: number, string: string, style: ResolvedStyle): void;

        /** The width of `string` in the font of `style`, pixels (kept: a native call each). */
        textWidth(string: string, style: ResolvedStyle): number;

        /** The `y` to give `text()` for a line centered on `cy`. */
        textTop(cy: number, style: ResolvedStyle): number;

        /** Draws an icon, its left at `x`, centered on `cy`, in the color of `style`, the size closest to its font. */
        icon(name: IconName, x: number, cy: number, style: ResolvedStyle): void;

        /** The width of an icon drawn with `style`, pixels. */
        iconWidth(name: IconName, style: ResolvedStyle): number;

        /** Cuts what the component draws after it to a rectangle of the screen (inside what it may draw on). */
        clip(x: number, y: number, width: number, height: number): void;
    }

    /** The options of every component. */
    export interface ComponentOptions {
        /** Class names separated by spaces, for the selectors `.name` (`"secondary"`, `"muted"`...). */
        className?: string;

        /** Style of this component only, over every rule (states aside). */
        style?: Style;

        /** It and its children receive no finger (state `disabled`). */
        disabled?: boolean;

        /** Not laid out, not drawn. */
        hidden?: boolean;

        /** The components it holds. */
        children?: Component[];

        /** A finger put down and lifted on it. */
        onClick?(event: PointerEvent): void;
    }

    /**
     * A rectangle of the interface, laid out in its parent and drawn by
     * {@link Component.draw}, which may hold other components. A component
     * of the program is a subclass: it draws itself (`draw`), gives the size
     * of its content (`measureContent`) and reacts to the finger
     * (`onPointerDown`...).
     */
    export class Component {
        constructor(options?: ComponentOptions);

        /** The component that holds it; `null`: none (a page). */
        parent: Component | null;

        /** The components it holds, in drawing order (change them with add / remove). */
        readonly children: Component[];

        /** Where it is, screen pixels (set by the layout). */
        readonly box: Box;

        /**
         * Its box without padding and border, screen pixels (set by the
         * layout): where a component draws its own content.
         */
        readonly contentBox: Box;

        /** The Ui showing it; `null`: not on the page shown. */
        readonly ui: Ui | null;

        /** Its class names, separated by spaces. */
        className: string;

        /** It and its children receive no finger (state `disabled`). */
        disabled: boolean;

        /** Not laid out, not drawn (as HTML's `hidden`). */
        hidden: boolean;

        /** The point of its content at its left / top (a container that scrolls). */
        readonly scrollX: number;
        readonly scrollY: number;

        /** Adds `child` at the end (or before `index`), taken from its former parent. Returns it. */
        add<T extends Component>(child: T, index?: number): T;

        /** Takes `child` out. */
        remove(child: Component): void;

        /**
         * Draws it again at the next image (its look changed): all of it, or
         * only `area`, a rectangle of the screen (pixels, as {@link box}) cut
         * to its box, when a small part of a large component changed (the
         * mark of a gauge): the image then costs that area only.
         */
        invalidate(area?: { x: number; y: number; width: number; height: number }): void;

        /**
         * Adds style properties for this component only, for a selector
         * without type: `""` itself, `":active"`, `"::thumb"`, `".big"`...
         */
        addStyle(style: Style, selector?: string): void;

        /** Scrolls its content to (x, y), kept within it. */
        scrollTo(x: number, y: number): void;

        /** Draws it: its background and border. A subclass draws more after `super.draw(ctx)`. */
        draw(ctx: DrawContext): void;

        /**
         * A finger put down on it (or on a child that did not take it):
         * return `true` to take it (its moves and its lift then come here).
         * By default taken when it has an `onClick` (state `active`).
         */
        onPointerDown(event: PointerEvent): boolean;

        /** The finger it took moved. */
        onPointerMove(event: PointerEvent): void;

        /** The finger it took lifted (by default: `onClick` when on it). */
        onPointerUp(event: PointerEvent): void;

        /** The finger it took was taken by a container that scrolls. */
        onPointerCancel(event: PointerEvent): void;

        /**
         * The size of its content without padding and border, in the room
         * given: override it in a component that draws something of its own
         * size. By default its children laid out by flexbox.
         */
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };

        /** Lays out its children in its inner box (by default flexbox) and sets the size of its content. */
        protected _layoutChildren(inner: Box, style: ResolvedStyle): void;

        /** @internal */
        protected _measure(availableWidth: number, availableHeight: number): { width: number; height: number };
        /** @internal */
        protected _layout(x: number, y: number, width: number, height: number): void;
        /** @internal */
        protected _setBox(x: number, y: number, width: number, height: number): void;
        /** @internal */
        protected _shiftBoxes(moveX: number, moveY: number): void;
        /** @internal */
        protected _clampScroll(): void;
        /** @internal */
        protected _canScroll(isVertical: boolean): boolean;
        /** @internal */
        protected _setScrolling(isScrolling: boolean): void;
        /** True when its children are cut to its inner box. */
        protected _clips(): boolean;
        /** The box its children are cut to. */
        protected _clipBox(): Box;
        /** @internal */
        protected _hit(x: number, y: number): Component | null;
        /** @internal */
        protected _isEnabled(): boolean;
        /** @internal */
        protected _isShown(): boolean;
        /** @internal */
        protected _inFlow(): boolean;
        /** Sets or clears a state bit (1 active, 2 checked, 4 disabled): its styles resolved again. */
        protected _setState(bit: number, isOn: boolean): void;
        /** @internal */
        protected _restyle(): void;
        /**
         * Its content changed (a text, a child...): drawn again, and laid
         * out again at the next image from it, only as high in its parents
         * as its size changes their layout (not the whole page).
         */
        protected _changed(): void;
        /** The same as `_changed()` (kept for the components that call it). */
        protected _contentChanged(): void;
        /** @internal */
        _layoutLimit(): Component;
        /** @internal */
        _placesBySize(child: Component, oldWidth: number, oldHeight: number): boolean;
        /** A step of an animation asked by `ui._animate(this)`: true while it goes on. */
        protected _tick(now: number): boolean;
        /** @internal */
        protected _attach(ui: Ui): void;
        /** Called once it and its children are shown by a Ui. */
        protected _attached(): void;
        /** @internal */
        protected _detach(): void;
        /** The resolved style of one of its parts in `states` (bits). */
        protected _style(part: string, states: number): ResolvedStyle;
    }

    /** A container whose children are laid out in a column. */
    export class VBox extends Component {
    }

    /** A container whose children are laid out in a row. */
    export class HBox extends Component {
        /** Its style before any rule: `{ flexDirection: "row" }`. */
        static defaults: Style;
    }
}
