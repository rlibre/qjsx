/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * An area of a display that shows a part of a larger content and scrolls it
 * with a finger, in both directions: a settings page taller than the screen,
 * a wide table. From the standard library, written in JS over
 * `stdlib/display` and `stdlib/touch`.
 *
 * How it works:
 * - the program draws its content as if it were all laid out, in
 *   coordinates of its own; the view moves it ({@link Display.setOrigin}),
 *   cuts it to its area ({@link Display.setClip}) and shows its area. The
 *   `visible` part given to `draw` lets the program skip the rest;
 * - a finger put down in the area: when `grab(x, y)` says a control of the
 *   content takes it (a slider...), the control keeps it (`drag`,
 *   `release`) and nothing scrolls. Otherwise a finger that moves 8 pixels
 *   or more scrolls the content: it follows the finger and stops at the
 *   edges. A finger that lifts before is a tap (`tap`);
 * - a finger that lifts while moving fast leaves the content going on at
 *   its speed (measured over its last 100 ms), slowing down until it stops
 *   or meets an edge, as on a phone; a finger put down meanwhile stops it
 *   (that touch is not a tap). `momentum: false`: the content stops when the
 *   finger lifts;
 * - while the content moves, a thin indicator shows where the view is in it
 *   (right edge; bottom edge when the content is wider), gone when it stops.
 *
 * The view shows its area itself, at its own times (a touch,
 * {@link ScrollView.refresh}): never leave commands in the display's list
 * across an `await`; draw and show in the same turn.
 *
 * @example
 * import { Display } from "stdlib/display";
 * import { Touch } from "stdlib/touch";
 * import { ScrollView } from "stdlib/scroll";
 *
 * const ROW = 48;
 * const settings = ["Brightness", "Sound", "Wi-Fi", "Clock", "Language", "About"];
 * const view = new ScrollView(lcd, {
 *     x: 0, y: 40, width: lcd.width, height: lcd.height - 40,
 *     contentHeight: settings.length * ROW,
 *     draw(visible) {
 *         settings.forEach((name, i) => {
 *             const top = i * ROW;
 *             if (top + ROW > visible.top && top < visible.bottom) {
 *                 lcd.text(16, top + 14, name, font, 0xffffff);
 *             }
 *         });
 *     },
 *     tap(x, y) {
 *         console.log(`tapped ${settings[Math.floor(y / ROW)]}`);
 *     },
 * });
 * touch.onChange(() => {
 *     if (!view.handleTouch(touch)) {
 *         // a finger elsewhere on the screen: the program's
 *     }
 * });
 * view.refresh();
 *
 * @compatibility
 * | PC | ESP32 | RP2350 | i.MX RT1062 | Twin |
 * |---|---|---|---|---|
 * | — | ✓ ¹ | — | — | ✓ ² |
 *
 * ¹ Where `stdlib/display` is: the boards with a display.
 *
 * ² The twin of such a board: scrolled with the mouse on the screen of the
 * page.
 *
 * @module stdlib/scroll
 */
declare module "stdlib/scroll" {
    import type { Display } from "stdlib/display";
    import type { Touch } from "stdlib/touch";

    /**
     * The part of the content in view, in the content's coordinates
     * (`right` and `bottom` excluded).
     */
    export interface ScrollVisible {
        left: number;
        top: number;
        right: number;
        bottom: number;
    }

    /** What a {@link ScrollView} is made with. */
    export interface ScrollViewOptions {
        /** The area on the screen, pixels. */
        x: number;
        y: number;
        width: number;
        height: number;

        /**
         * The size of the content, pixels; never smaller than the area.
         * Default: the area's (that direction does not scroll).
         */
        contentWidth?: number;
        contentHeight?: number;

        /**
         * Draws the content with the display's drawing calls, in the
         * content's own coordinates (0, 0 at its top left): the view has
         * set the origin and the clip. `visible` is the part in view: what
         * lies outside it may be skipped (it is cut anyway).
         */
        draw(visible: ScrollVisible): void;

        /**
         * A finger is put down on (x, y) of the content: return `true` when
         * a control there takes it (it then gets `drag` and `release`, and
         * the content does not scroll). Without it, nothing is taken.
         */
        grab?(x: number, y: number): boolean;

        /** The finger a control took moved to (x, y) of the content. */
        drag?(x: number, y: number): void;

        /** The finger a control took lifted. */
        release?(): void;

        /** A finger put down and lifted at (x, y) of the content without moving. */
        tap?(x: number, y: number): void;

        /** The color of the indicator (`0xRRGGBB`). Default `0x8b9bb0`. */
        indicatorColor?: number;

        /**
         * The content goes on after a finger lifts while moving fast, and
         * slows down. Default `true`; `false`: it stops when the finger lifts.
         */
        momentum?: boolean;
    }

    /**
     * An area of a display that shows a part of a larger content, scrolled
     * with a finger.
     */
    export class ScrollView {
        /**
         * An area of `lcd` over a content. Draws nothing yet:
         * {@link ScrollView.refresh} shows it.
         *
         * @throws `RangeError` when the area is empty, `TypeError` when
         * `draw` is not a function.
         */
        constructor(lcd: Display, options: ScrollViewOptions);

        /** The point of the content at the left of the area. */
        readonly scrollX: number;

        /** The point of the content at the top of the area. */
        readonly scrollY: number;

        /** The part of the content in view. */
        readonly visible: ScrollVisible;

        /** Scrolls to (x, y) of the content (kept within it) and shows the area. */
        scrollTo(x: number, y: number): void;

        /**
         * Another size of the content (never smaller than the area); the
         * position is kept within it and the area shown again.
         */
        setContentSize(width: number, height: number): void;

        /**
         * Draws the area again and shows it: call it when the content
         * changed. While the area is going out, it is drawn again once it
         * is out.
         */
        refresh(): void;

        /**
         * Adds the area to the image being made without showing it: for a
         * program that shows a larger part of the screen itself.
         */
        paint(): void;

        /**
         * Follows the first finger of `touch`: call it from
         * `touch.onChange()`. Returns `true` when the finger is the view's
         * (put down in its area), `false` when it is the program's.
         */
        handleTouch(touch: Touch): boolean;
    }

    /**
     * What goes on after a finger that scrolled lifts: the speed of its last
     * moves (the last 100 ms), then a position that keeps moving at that
     * speed and slows down (to 37 % in 325 ms), until it is slow or meets an
     * edge. What {@link ScrollView} and the scrolling parts of `stdlib/ui`
     * use; for a program that scrolls something of its own the same way.
     */
    export class Momentum {
        /** True while the position goes on. */
        readonly isRunning: boolean;

        /** Forgets the moves of the finger: call it when a finger is put down. */
        reset(): void;

        /** A move of the finger to (x, y), screen pixels. */
        track(x: number, y: number): void;

        /**
         * The finger lifted with the content at (x, y), kept within
         * 0..mostX and 0..mostY. When the finger moved fast enough over its
         * last moves, the position goes on: `step` gets each new position
         * (whole pixels), about 60 times a second; at its last call
         * {@link Momentum.isRunning} is already false. Returns `true` when
         * it goes on.
         */
        start(x: number, y: number, mostX: number, mostY: number, step: (x: number, y: number) => void): boolean;

        /** Stops the position going on (`step` is not called again). */
        stop(): void;
    }
}
