/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * `List` of `stdlib/ui`: rows drawn from data.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/list
 */
declare module "stdlib/ui/list" {
    import type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    import { Component, HBox, ComponentOptions, PointerEvent, DrawContext } from "stdlib/ui/component";

    /** An item of a {@link List} drawn by the default rows. */
    export interface ListItem {
        text: string;

        /** Muted text on the right. */
        detail?: string | number;

        /** A caret on the right (the row opens something). */
        chevron?: boolean;
    }

    /** A click on a row of a {@link List}. */
    export interface ListClickEvent extends PointerEvent {
        index: number;
        item: any;
    }

    /** The options of a {@link List}. */
    export interface ListOptions extends Omit<ComponentOptions, "onClick"> {
        /** Its items: strings, {@link ListItem}, or anything `drawItem` draws. */
        items?: any[];

        /** Draws a row instead of the default one (`box`: the row; `style`: the part `item`, pressed or not). */
        drawItem?(ctx: DrawContext, item: any, box: Box, index: number, style: ResolvedStyle): void;

        /** A finger put down and lifted on a row. */
        onClick?(event: ListClickEvent): void;
    }

    /**
     * A list of rows drawn from data (no component per row) that scrolls:
     * give it `flex: 1` or a height. Parts `item` (its `height` is the rows'),
     * `separator`, `detail`, `chevron`. For controls in rows: a
     * {@link VBox} with `overflowY: "scroll"` and real components.
     */
    export class List extends Component {
        constructor(options?: ListOptions);

        /** Its items; set: laid out and drawn again. */
        items: any[];

        draw(ctx: DrawContext): void;
        onPointerDown(event: PointerEvent): boolean;
        onPointerUp(event: PointerEvent): void;
        onPointerCancel(event: PointerEvent): void;
        measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _layoutChildren(inner: Box, style: ResolvedStyle): void;
    }
}
