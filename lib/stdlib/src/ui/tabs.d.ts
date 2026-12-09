/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * `Tabs` of `stdlib/ui`: a bar of titles and the chosen tab's content.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/tabs
 */
declare module "stdlib/ui/tabs" {
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    import { Component, HBox, ComponentOptions, PointerEvent, DrawContext } from "stdlib/ui/component";

    /** A tab of {@link Tabs}. */
    export interface Tab {
        title: string;

        /** A component (kept), or a function that makes it when the tab is chosen (freed when another is). */
        content: Component | (() => Component);
    }

    /**
     * The options of {@link Tabs}.
     */
    export interface TabsOptions extends ComponentOptions {
        /**
         * The tabs, in the order of the bar.
         */
        tabs?: Tab[];

        /**
         * The tab chosen at the start. Default 0.
         */
        value?: number;

        /**
         * A finger chose a tab.
         */
        onChange?(index: number, tabs: Tabs): void;
    }

    /**
     * Tabs: a bar of titles (equal shares of the width), the chosen tab's
     * content under it. Parts `bar`, `tab` (`checked` for the chosen one),
     * `indicator` (the line under it).
     */
    export class Tabs extends Component {
        constructor(options?: TabsOptions);

        /** The chosen tab; set by the program: no `onChange`. */
        value: number;

        draw(ctx: DrawContext): void;
        onPointerDown(event: PointerEvent): boolean;
        onPointerUp(event: PointerEvent): void;
        onPointerCancel(event: PointerEvent): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _layoutChildren(inner: Box, style: ResolvedStyle): void;
        /** @internal */
        _placesBySize(child: Component, oldWidth: number, oldHeight: number): boolean;
        protected _clips(): boolean;
        protected _clipBox(): Box;
    }
}
