/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * `Ui` of `stdlib/ui`: the interface on a display.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/screen
 */
declare module "stdlib/ui/screen" {
    import type { Display, DisplayFont as Font } from "stdlib/display";
    import type { Touch } from "stdlib/touch";
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    import type { Theme } from "stdlib/ui/theme";
    import type { Component } from "stdlib/ui/component";

    /** What a {@link Ui} is made with. */
    export interface UiOptions {
        /** The display (it stays the program's). */
        display: Display;

        /** The touch panel; none: nothing reacts to a finger. */
        touch?: Touch | null;

        /** The theme, from {@link defaultTheme} or a {@link Theme}. */
        theme: Theme;

        /** At most this many images a second. Default 30. */
        maxFps?: number;
    }

    /** The interface on a display: its pages, the finger, the images. One per display. */
    export class Ui {
        /**
         * @throws `Error` when the display has a Ui already, `TypeError`
         * without a theme, `RangeError` when the display cannot take more
         * fonts (16 at most).
         */
        constructor(options: UiOptions);

        /** The display. */
        readonly display: Display;

        /** The theme. */
        readonly theme: Theme;

        /** The size of the screen, pixels. */
        readonly width: number;
        readonly height: number;

        /** The page shown; `null`: none. */
        readonly page: Component | null;

        /** True when a page is under the one shown ({@link Ui.pop} goes back to it). */
        readonly canGoBack: boolean;

        /** Shows `page` (a component, or a function that makes it) instead of every page there. */
        show(page: Component | (() => Component)): void;

        /**
         * Shows `page` over the one there, which {@link Ui.pop} shows again. A
         * component is kept with its state; a function makes the page again
         * each time it is shown, and the page is freed while covered.
         */
        push(page: Component | (() => Component)): void;

        /** Closes the page shown and shows the one under it. `false` (nothing done) on the last page. */
        pop(): boolean;

        /**
         * Stops the interface: the touch's `onChange` given back, the pages
         * closed, no image any more. The display and the touch stay the
         * program's.
         */
        close(): void;

        /** @internal */
        _pass: number;
        /** @internal */
        _invalidate(rect: Box): void;
        /** @internal The whole page laid out again before the next image. */
        _requestLayout(): void;
        /** @internal Laid out again from `component` before the next image, as high as sizes change. */
        _layoutFrom(component: Component): void;
        /** @internal Asks for images: `component._tick(now)` before each while it returns true. */
        _animate(component: Component): void;
        /** @internal */
        _font(style: ResolvedStyle): Font;
        /** @internal */
        _iconFont(style: ResolvedStyle): Font;
        /** @internal */
        _iconWidth(name: IconName, style: ResolvedStyle): number;
        /** @internal */
        _textWidth(string: string, font: Font): number;
    }
}
