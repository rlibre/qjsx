/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * The controls of `stdlib/ui`: `Label`, `Button`, `Switch`, `Checkbox`, `Slider`, `Image`, `Canvas`, `AppBar`.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/controls
 */
declare module "stdlib/ui/controls" {
    import type { Display, DisplayFont as Font } from "stdlib/display";
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    import { Component, HBox, ComponentOptions, PointerEvent, DrawContext } from "stdlib/ui/component";

    /**
     * The options of a {@link Label}.
     */
    export interface LabelOptions extends ComponentOptions {
        /**
         * Its text. Default: empty.
         */
        text?: string;
    }

    /** One line of text. Classes of the default theme: `muted`, `title`, `small`. */
    export class Label extends Component {
        constructor(options?: LabelOptions);

        /** Its text. */
        text: string;

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /**
     * The options of a {@link Button}.
     */
    export interface ButtonOptions extends ComponentOptions {
        /**
         * Its text. Default: empty.
         */
        text?: string;

        /**
         * Its icon; null or absent: none.
         */
        icon?: IconName | null;
    }

    /**
     * A button: a text, an icon or both; `onClick` when a finger lifts on it.
     * Classes of the default theme: none (filled), `secondary` (outlined),
     * `text` (no background: the actions of an {@link AppBar}).
     */
    export class Button extends Component {
        constructor(options?: ButtonOptions);

        /** Its text. */
        text: string;

        /** Its icon; `null`: none. */
        icon: IconName | null;

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /** The options of a {@link Switch} or a {@link Checkbox}. */
    export interface ToggleOptions extends ComponentOptions {
        /** Its text: the whole line reacts to a finger. */
        text?: string;

        /** On at the start. */
        checked?: boolean;

        /** A finger turned it. */
        onChange?(checked: boolean, component: Switch | Checkbox): void;
    }

    /** A switch: its text on the left, a track on the right whose knob slides. Parts `track`, `thumb`. */
    export class Switch extends Component {
        constructor(options?: ToggleOptions);

        /** Its text. */
        text: string;

        /** On (state `checked`); set by the program: no `onChange`. */
        checked: boolean;

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        /** @internal */
        protected _turned(): void;
        protected _tick(now: number): boolean;
    }

    /** A checkbox: a box (checked when on), then its text. Parts `box`, `check` (the icon). */
    export class Checkbox extends Component {
        constructor(options?: ToggleOptions);

        /** Its text. */
        text: string;

        /** On (state `checked`); set by the program: no `onChange`. */
        checked: boolean;

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /** The options of a {@link Slider}. */
    export interface SliderOptions extends ComponentOptions {
        /** The ends. Default 0 and 100. */
        min?: number;
        max?: number;

        /** The value is a multiple of it from `min`; 0: any value. Default 1. */
        step?: number;

        /** Default `min`. */
        value?: number;

        /** The value changed under the finger. */
        onInput?(value: number, slider: Slider): void;

        /** The finger lifted, the value changed. */
        onChange?(value: number, slider: Slider): void;
    }

    /**
     * A slider: a value moved by a finger along its track (`onInput` while
     * it moves, `onChange` when it lifts, as on the web). It keeps the finger
     * (`touchAction: "none"`): a container does not scroll from it. Parts
     * `track`, `progress`, `thumb`.
     */
    export class Slider extends Component {
        constructor(options?: SliderOptions);

        /** Its value; set by the program: kept within min..max on a step, no event. */
        value: number;

        draw(ctx: DrawContext): void;
        onPointerDown(event: PointerEvent): boolean;
        onPointerMove(event: PointerEvent): void;
        onPointerUp(event: PointerEvent): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /**
     * The options of an {@link Image}.
     */
    export interface ImageOptions extends ComponentOptions {
        /**
         * The image file: a PNG imported with `{ type: "image" }`.
         */
        source: Uint8Array;
    }

    /** An image (a PNG imported with `{ type: "image" }`), centered in its box. */
    export class Image extends Component {
        constructor(options: ImageOptions);

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _attached(): void;
    }

    /**
     * The options of a {@link Canvas}.
     */
    export interface CanvasOptions extends ComponentOptions {
        /**
         * Draws its content: `ctx.display` in coordinates from the top left of
         * its box (without padding), `width` and `height` the size of that box.
         */
        draw(ctx: DrawContext, width: number, height: number): void;
    }

    /**
     * An area the program draws in itself, a chart or an oscilloscope:
     * `draw(ctx, width, height)` uses the display's calls (`ctx.display`) in
     * coordinates from the top left of its box (without padding), cut to it.
     * {@link Component.invalidate} draws it again. Its size comes from its
     * style (`width`, `height`, `flex`). A curve: {@link Display.polyline},
     * one command for all its points.
     */
    export class Canvas extends Component {
        /** @throws `TypeError` without `draw`. */
        constructor(options: CanvasOptions);

        draw(ctx: DrawContext): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /**
     * The options of an {@link AppBar}.
     */
    export interface AppBarOptions extends ComponentOptions {
        /**
         * Its title. Default: empty.
         */
        title?: string;

        /**
         * The components after the title, on the right (Buttons of class
         * `text`, for example).
         */
        actions?: Component[];

        /**
         * Called by the back arrow instead of {@link Ui.pop}; given, it also
         * shows the arrow on the first page.
         */
        onBack?(): void;
    }

    /**
     * The title bar of a page: a back arrow, the title, then the `actions`
     * (Buttons of class `text`, for example). The arrow is shown when a page
     * is under this one (it calls {@link Ui.pop}) or when `onBack` is given
     * (it calls it instead).
     */
    export class AppBar extends HBox {
        constructor(options?: AppBarOptions);

        /** Its title. */
        title: string;

        protected _attached(): void;
    }
}
