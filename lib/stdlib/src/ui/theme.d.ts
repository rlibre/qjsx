/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * `Theme` and `defaultTheme()` of `stdlib/ui`.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/theme
 */
declare module "stdlib/ui/theme" {
    import type { Display, DisplayFont as Font } from "stdlib/display";
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";

    /** What a {@link Theme} is made with. */
    export interface ThemeOptions {
        /**
         * Font files by role (`normal` is required; `title`, `small`...),
         * imported with `{ type: "bytes" }` or from `stdlib/fonts/...`, or
         * fonts made by {@link Display.font}. A role a style asks for and the
         * theme lacks: `normal`.
         */
        fonts: Record<string, Uint8Array | Font>;

        /** The color roles (`primary`, `onPrimary`, `background`, `surface`, `onSurface`, `outline`, `muted`...). */
        colors?: Record<string, number>;

        /**
         * The rules; or a function that makes them with its sizes multiplied
         * by `scale` (pixels per point, `ppi / 160`), called once when the
         * Ui starts: such rules come before every rule the program adds.
         */
        styles?: StyleSheet | ((scale: number) => StyleSheet);

        /** The density the sizes are made for; default the display's ({@link Display.ppi}). */
        ppi?: number;

        /**
         * Icon font files holding the framework's icons at other sizes (the
         * same code points); default: its own, 16 and 24 pixels. The one
         * closest to the size of a component's font is used.
         */
        icons?: Uint8Array[];
    }

    /** The fonts, colors and style rules of an interface. */
    export class Theme {
        constructor(options: ThemeOptions);

        /** The fonts, by role. */
        readonly fonts: Record<string, Uint8Array | Font>;

        /** The colors, by role. */
        readonly colors: Record<string, number>;

        /** The icon font files. */
        readonly icons: Uint8Array[];

        /** Changes with the rules (the styles resolved before are dropped). */
        readonly version: number;

        /** The density given; `undefined`: the display's. */
        readonly ppi: number | undefined;

        /** Pixels per point (`ppi / 160`), set when a Ui starts with the theme. */
        readonly scale: number;

        /**
         * Adds rules, after those there: they win over them at equal states.
         *
         * ```js
         * ui.theme.addStyles({
         *     "Button.danger": { backgroundColor: 0xdc2626 },
         *     "Button.danger:active": { backgroundColor: 0xb91c1c },
         * });
         * ```
         *
         * @throws `TypeError` for an unknown state or two parts in a selector.
         */
        addStyles(styles: StyleSheet): void;

        /** @internal The rules for a class chain. */
        _rulesFor(names: string[]): unknown[];

        /** @internal Sets the density and makes the scaled styles, when a Ui starts. */
        _prepare(displayPpi: number | undefined): void;
    }

    /**
     * The default theme: dark (light with `dark: false`), its colors replaced
     * by `colors`, with the program's `fonts`. Touch targets 44 points high
     * (about 7 mm), an AppBar 48, corners of 8, made for the density of the
     * display or `ppi`. `icons` as for {@link Theme}: larger icons for a
     * dense glass (the framework's are 16 and 24 pixels).
     */
    export function defaultTheme(options: { fonts: Record<string, Uint8Array | Font>; colors?: Record<string, number>; dark?: boolean; ppi?: number; icons?: Uint8Array[] }): Theme;
}
