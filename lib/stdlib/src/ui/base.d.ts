/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * What the parts of `stdlib/ui` share: the types of the styles and of the rectangles.
 * A part of `stdlib/ui`: a program imports `stdlib/ui`.
 *
 * @module stdlib/ui/base
 */
declare module "stdlib/ui/base" {
    import type { DisplayFont as Font } from "stdlib/display";

    /** A color `0xRRGGBB`, or a color role of the theme (`"primary"`...). */
    export type Color = number | string;

    /** An icon of the framework, drawn from its icon font. */
    export type IconName =
        "check" | "caret-up" | "caret-down" | "caret-left" | "caret-right" | "x" | "plus" | "minus" | "list" | "arrow-left";

    /**
     * The style properties: the CSS ones, in camelCase, that the framework
     * knows. A rule gives some of them; a resolved style has them all.
     */
    export interface Style {
        /** Pixels, `"n%"` of the parent's content, or none: the content's. */
        width?: number | string;
        height?: number | string;

        /**
         * Share of the free room along the parent's direction, counted from 0
         * (as CSS `flex: n`). Default 0: the child keeps its size. No shrink.
         */
        flex?: number;

        /** How the children are laid out. Default `"column"`. */
        flexDirection?: "column" | "row";

        /** `"wrap"`: children that do not fit go to a new line. Default `"nowrap"`. */
        flexWrap?: "nowrap" | "wrap";

        /** Along the direction, when there is room left. Default `"flex-start"`. */
        justifyContent?: "flex-start" | "center" | "flex-end" | "space-between";

        /** Across the direction. Default `"stretch"` (unless the child has that size). */
        alignItems?: "stretch" | "flex-start" | "center" | "flex-end";

        /** `alignItems` for this child only. */
        alignSelf?: "stretch" | "flex-start" | "center" | "flex-end";

        /** Pixels between two children. Default 0. */
        gap?: number;

        /** Pixels: `n`, `[vertical, horizontal]` or `[top, right, bottom, left]`. Default 0. */
        padding?: number | [number, number] | [number, number, number, number];

        /**
         * `"absolute"`: out of the flexbox, placed by `left` / `top` /
         * `right` / `bottom` in the parent's box (without its border).
         */
        position?: "relative" | "absolute";
        left?: number;
        top?: number;
        right?: number;
        bottom?: number;

        /**
         * `"scroll"`: the content larger than the box scrolls with a finger
         * (scroll bars while it moves); `"hidden"`: cut to the box. Default
         * `"visible"`.
         */
        overflowX?: "visible" | "hidden" | "scroll";
        overflowY?: "visible" | "hidden" | "scroll";

        /** `"none"`: not laid out, not drawn. */
        display?: "flex" | "none";

        /** The background; `null`: none (what is under shows). */
        backgroundColor?: Color | null;

        /** The border, drawn inside the box. */
        borderColor?: Color | null;
        borderWidth?: number;

        /** The radius of the corners, pixels (the background and the border). */
        borderRadius?: number;

        /** The color of texts and icons. Inherited. */
        color?: Color;

        /**
         * A font role of the theme (`"normal"`, `"title"`, `"small"`...), or
         * a font of {@link Display.font}. Inherited.
         */
        font?: string | Font;

        /** Where a text goes in its box (Label, Button). Default `"left"`. */
        textAlign?: "left" | "center" | "right";

        /**
         * `"none"`: a finger put down on the component stays its own, a
         * container never takes it to scroll (a slider). Default `"auto"`.
         */
        touchAction?: "auto" | "none";
    }

    /** An object of selectors to style properties. */
    export type StyleSheet = Record<string, Style>;

    /** A rectangle of the screen, pixels. */
    export interface Box {
        x: number;
        y: number;
        width: number;
        height: number;
    }

    /** The resolved style of a part: every property, colors as numbers. */
    export interface ResolvedStyle extends Required<Pick<Style,
        "flex" | "flexDirection" | "flexWrap" | "justifyContent" | "alignItems" | "gap" | "position" |
        "overflowX" | "overflowY" | "display" | "borderWidth" | "borderRadius" | "textAlign" | "touchAction">> {
        width: number | string | undefined;
        height: number | string | undefined;
        alignSelf: Style["alignSelf"];
        left: number | undefined;
        top: number | undefined;
        right: number | undefined;
        bottom: number | undefined;
        backgroundColor: number | null;
        borderColor: number | null;
        color: number;
        font: string | Font;

        /** As [top, right, bottom, left]. */
        padding: [number, number, number, number];
    }

    /** @internal Pressed by a finger. */
    export const ACTIVE: number;
    /** @internal On (a switch, a checkbox, the chosen tab). */
    export const CHECKED: number;
    /** @internal Receives no finger. */
    export const DISABLED: number;
    /** @internal The state bits by name, for the selectors. */
    export const STATE_BITS: Record<string, number>;
    /** @internal The part of a component its own style is for. */
    export const MAIN: string;
    /** @internal The order of a new style rule. */
    export function nextRuleOrder(): number;
    /** @internal */
    export function clamp(value: number, low: number, high: number): number;
    /** @internal */
    export function overlaps(a: Box, b: Box): boolean;
    /** @internal */
    export function intersection(a: Box, b: Box): Box | null;
    /** @internal */
    export function union(a: Box, b: Box): Box;
    /** @internal */
    export function surface(rect: Box): number;
    /** @internal */
    export function isSameRect(a: Box, b: Box): boolean;
    /** @internal */
    export function contains(rect: Box, x: number, y: number): boolean;
    /** @internal A selector and its properties read into a rule. */
    export function parseRule(selector: string, props: Style, order: number): object;
}
