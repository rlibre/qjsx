/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/scroll" of the standard library (lib/stdlib): an area of a
// stdlib/display that shows a part of a larger content and scrolls it with
// a finger (stdlib/touch), in both directions (design agreed by the user,
// 2026-12-05).
//
//   import { ScrollView } from "stdlib/scroll";
//   const view = new ScrollView(lcd, {
//       x: 0, y: 44, width: 480, height: 276, contentWidth: 480, contentHeight: 900,
//       draw(visible) { ... },          // draws the content in its own coordinates
//       tap(x, y) { ... },              // a touch without a move
//   });
//   touch.onChange(() => {
//       view.handleTouch(touch);
//   });
//
// How it works:
//   - the program draws its content as if it were all laid out, in
//     coordinates of its own; the view moves it (Display.setOrigin) and cuts
//     it to its area (Display.setClip), then shows its area. 'visible' tells
//     the part in view, so that the program skips the rest;
//   - a finger put down in the area: when the program's grab(x, y) says a
//     control there takes it (a slider...), that control keeps it (drag,
//     release) and nothing scrolls (user: "le contrôle gagne"). Else a
//     finger that moves DRAG_THRESHOLD pixels or more scrolls the content,
//     following it, stopped at the edges; one that lifts before is a tap;
//   - momentum (user, 2026-12-05: too stiff without it): a finger that
//     lifts while moving fast enough leaves the content going on at that
//     speed, slowing down exponentially (TAU_MS, close to a phone's), until
//     it is slow or meets an edge; a finger put down meanwhile stops it (not
//     a tap). The speed is the move of the finger over its last
//     VELOCITY_WINDOW_MS;
//   - while it scrolls, a thin indicator shows where the view is in the
//     content (right edge, and bottom edge when it is wider), gone when the
//     content stops;
//   - one image at a time: the moves that come while the area is being
//     shown are drawn once it is out, at the last position.
//
// The view shows its area itself, at its own times (a touch, refresh()):
// the program must not leave commands in the display's list across an await
// (draw and show in the same turn), or the view's show() would take them.

// ### Constants ################################################################

// A finger that moves less than this from where it was put down is a tap.
const DRAG_THRESHOLD = 8;           // pixels

// Momentum: the speed of the finger, measured over its last moves, goes on
// after it lifts and decreases as e^(-t / TAU_MS); speeds in pixels a ms.
const VELOCITY_WINDOW_MS = 100;     // the moves the speed is measured on
const MOMENTUM_START = 0.15;        // slower than this when the finger lifts: no momentum
const MOMENTUM_STOP = 0.02;         // slower than this: it stops
const MOMENTUM_MOST = 4;            // faster than this: kept to it
const TAU_MS = 325;                 // the time the speed takes to fall to 37 %
const FRAME_MS = 16;                // a step of the momentum, at most one image each

// The indicator.
const INDICATOR_THICKNESS = 4;      // pixels
const INDICATOR_MARGIN = 3;         // pixels from the edge of the area
const INDICATOR_SHORTEST = 24;      // pixels, however large the content
const DEFAULT_INDICATOR_COLOR = 0x8b9bb0; // 0xRRGGBB, a grey blue

// What a finger put down in the area does.
const PENDING = 0;                  // not moved enough yet: a tap if it lifts
const SCROLLING = 1;                // moves the content
const CONTROL = 2;                  // taken by a control of the content (grab)

// A show() refused because another image is going out: tried again after.
const RETRY_MS = 5;

// ##############################################################################

// ### Helpers ##################################################################

/**
 * 'value' kept between 'low' and 'high'.
 */
function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

/**
 * The length of an indicator on a track of 'track' pixels: the part of the
 * content in view ('area' pixels of 'content'), never shorter than
 * INDICATOR_SHORTEST.
 */
function indicatorLength(track, area, content) {
    const inView = Math.round(track * area / content);
    return Math.max(INDICATOR_SHORTEST, inView);
}

/**
 * The place of an indicator of 'length' pixels from the start of its track:
 * the position 'scroll' within 0..most.
 */
function indicatorPlace(track, length, scroll, most) {
    return Math.round((track - length) * scroll / most);
}

/**
 * A promise resolved after 'ms' milliseconds.
 */
function delay(ms) {
    return new Promise(resolve => {
        setTimeout(resolve, ms);
    });
}

// ### Momentum #################################################################

/**
 * What goes on after a finger that scrolled lifts: the speed of its last
 * moves, then a position that keeps moving at that speed, slowing down, until
 * it is slow or meets an edge.
 */
export class Momentum {
    #samples = [];                  // the last moves of the finger: { time, x, y }
    // going on: { x, y, speedX, speedY, mostX, mostY, time, timer, step }; null: still
    #state = null;

    /**
     * True while the position goes on.
     */
    get isRunning() {
        return this.#state !== null;
    }

    /**
     * Forgets the moves of the finger (a new finger).
     */
    reset() {
        this.#samples = [];
    }

    /**
     * A move of the finger to (x, y), screen pixels: only the last
     * VELOCITY_WINDOW_MS are kept.
     */
    track(x, y) {
        // the move, with its time
        const now = Date.now();
        this.#samples.push({ time: now, x, y });

        // the moves older than the window dropped; the last two always kept
        // (the speed needs two)
        while (this.#samples.length > 2) {
            const isOld = now - this.#samples[0].time > VELOCITY_WINDOW_MS;
            if (!isOld) {
                // the oldest is in the window: so are the others
                break;
            }
            this.#samples.shift();
        }
    }

    /**
     * The finger lifted with the content at (x, y), within 0..mostX and
     * 0..mostY: when it moved fast enough over its last moves, the position
     * goes on, step(x, y) called with the new position every FRAME_MS (the
     * last call made with isRunning already false). Returns true when it goes
     * on.
     */
    start(x, y, mostX, mostY, step) {
        // the moves of the finger, forgotten here
        const samples = this.#samples;
        this.#samples = [];

        // fewer than two moves: no speed, still (false)
        if (samples.length < 2) {
            return false;
        }

        // the time the moves took, and whether the last one is recent
        const first = samples[0];
        const last = samples[samples.length - 1];
        const elapsed = last.time - first.time;
        const isRecent = Date.now() - last.time <= VELOCITY_WINDOW_MS;

        // the moves took no time, or the finger stood still before lifting:
        // still (false)
        if (elapsed <= 0 || !isRecent) {
            return false;
        }

        // the speed of the finger; the content moves the other way from it
        const speedX = clamp((first.x - last.x) / elapsed, -MOMENTUM_MOST, MOMENTUM_MOST);
        const speedY = clamp((first.y - last.y) / elapsed, -MOMENTUM_MOST, MOMENTUM_MOST);

        // too slow to go on: still (false)
        if (Math.hypot(speedX, speedY) < MOMENTUM_START) {
            return false;
        }

        // the position going on from here, at that speed
        this.#state = {
            x,                      // the position, with its fractions
            y,
            speedX,                 // pixels a ms
            speedY,
            mostX,                  // the edges: 0..mostX, 0..mostY
            mostY,
            time: Date.now(),       // of the last step, ms
            timer: null,            // the setInterval of the steps
            step,                   // told the new position at each step
        };

        // a step every FRAME_MS
        this.#state.timer = setInterval(() => {
            this.#step();
        }, FRAME_MS);

        // going on (true)
        return true;
    }

    /**
     * Stops the position going on, if it does (step() is not called).
     */
    stop() {
        // going on: its steps stopped, still
        if (this.#state !== null) {
            clearInterval(this.#state.timer);
            this.#state = null;
        }
    }

    /**
     * A step: the position moved by its speed over the time since the last
     * step, within the edges (an edge stops that direction), the speed
     * lowered; slow enough, it stops.
     */
    #step() {
        // the time since the last step
        const state = this.#state;
        const now = Date.now();
        const elapsed = now - state.time;
        state.time = now;

        // moved by its speed
        state.x += state.speedX * elapsed;
        state.y += state.speedY * elapsed;

        // an edge reached: that direction stops
        const isAtEdgeX = state.x <= 0 || state.x >= state.mostX;
        if (isAtEdgeX) {
            state.speedX = 0;
        }

        const isAtEdgeY = state.y <= 0 || state.y >= state.mostY;
        if (isAtEdgeY) {
            state.speedY = 0;
        }

        // kept within the edges
        state.x = clamp(state.x, 0, state.mostX);
        state.y = clamp(state.y, 0, state.mostY);

        // slower; slow enough: stopped before the last step is told
        const slowing = Math.exp(-elapsed / TAU_MS);
        state.speedX *= slowing;
        state.speedY *= slowing;
        const isSlow = Math.hypot(state.speedX, state.speedY) < MOMENTUM_STOP;
        if (isSlow) {
            this.stop();
        }

        // the new position told, in whole pixels
        state.step(Math.round(state.x), Math.round(state.y));
    }
}

// ### ScrollView ###############################################################

/**
 * An area of a Display that shows a part of a larger content, scrolled by a
 * finger, with momentum and a position indicator.
 */
export class ScrollView {
    #lcd;                           // the Display
    #x;                             // the area: left, screen pixels
    #y;                             // top, screen pixels
    #width;                         // pixels
    #height;                        // pixels
    #contentWidth;                  // the content, pixels
    #contentHeight;                 // pixels
    #scrollX = 0;                   // the point of the content at the left of the area
    #scrollY = 0;                   // the point of the content at the top of the area
    #handlers;                      // draw, grab, drag, release, tap (the program's)
    #indicatorColor;                // 0xRRGGBB
    #finger = null;                 // the finger in the area: { mode, anchor... }; null: none
    #hasMomentum;                   // the content goes on after a fast finger lifts
    #momentum = new Momentum();     // the moves of a scrolling finger, the content going on after it
    #isShowing = false;             // the area is going out
    #isDirty = false;               // to draw again once it is out

    /**
     * An area of 'lcd' (x, y, width, height: screen pixels) over a content
     * of contentWidth x contentHeight (default: the area's size). 'draw' is
     * required; 'grab', 'drag', 'release', 'tap' are optional; 'momentum'
     * false: the content stops when the finger lifts. Draws nothing yet:
     * refresh() shows it.
     */
    constructor(lcd, {
        x, y, width, height, contentWidth = width, contentHeight = height,
        draw, grab, drag, release, tap, indicatorColor = DEFAULT_INDICATOR_COLOR, momentum = true,
    } = {}) {
        // an area and a draw() are required
        if (!(width > 0 && height > 0)) {
            throw new RangeError("scroll: width and height must be above 0");
        }
        if (typeof draw !== "function") {
            throw new TypeError("scroll: 'draw' must be a function");
        }

        // the area, in whole pixels
        this.#lcd = lcd;
        this.#x = x | 0;
        this.#y = y | 0;
        this.#width = width | 0;
        this.#height = height | 0;

        // the content, never smaller than the area
        this.#contentWidth = Math.max(this.#width, contentWidth | 0);
        this.#contentHeight = Math.max(this.#height, contentHeight | 0);

        // the program's handlers and options
        this.#handlers = { draw, grab, drag, release, tap };
        this.#indicatorColor = indicatorColor;
        this.#hasMomentum = momentum !== false;
    }

    /**
     * The point of the content at the left of the area.
     */
    get scrollX() {
        return this.#scrollX;
    }

    /**
     * The point of the content at the top of the area.
     */
    get scrollY() {
        return this.#scrollY;
    }

    /**
     * The part of the content in view: { left, top, right, bottom }
     * (right and bottom excluded), in the content's coordinates.
     */
    get visible() {
        return {
            left: this.#scrollX,
            top: this.#scrollY,
            right: this.#scrollX + this.#width,
            bottom: this.#scrollY + this.#height,
        };
    }

    /**
     * Scrolls to (x, y) of the content (kept within it) and shows the area.
     */
    scrollTo(x, y) {
        // the content going on: stopped
        this.#momentum.stop();

        // the new position, within the content, shown
        this.#scrollX = clamp(x | 0, 0, this.#mostX());
        this.#scrollY = clamp(y | 0, 0, this.#mostY());
        this.refresh();
    }

    /**
     * Another size of the content (never smaller than the area): the
     * position is kept within it, the area shown again.
     */
    setContentSize(width, height) {
        // the new size, never smaller than the area
        this.#contentWidth = Math.max(this.#width, width | 0);
        this.#contentHeight = Math.max(this.#height, height | 0);

        // the position kept within it, shown
        this.scrollTo(this.#scrollX, this.#scrollY);
    }

    /**
     * Draws the area again and shows it (the content changed); when an
     * image is going out, once it is out.
     */
    refresh() {
        // to draw again; shown now unless an image is going out (then the
        // loop of #showArea() draws it once that image is out)
        this.#isDirty = true;
        if (!this.#isShowing) {
            this.#showArea();
        }
    }

    /**
     * Adds the area to the image being made, without showing it: for a
     * program that shows a larger part of the screen itself.
     */
    paint() {
        // the drawing cut to the area
        const lcd = this.#lcd;
        lcd.setClip(this.#x, this.#y, this.#width, this.#height);

        // the content, moved to its position
        lcd.setOrigin(this.#x - this.#scrollX, this.#y - this.#scrollY);
        this.#handlers.draw(this.visible);
        lcd.setOrigin(0, 0);

        // the indicator while the content moves
        const isScrolling = this.#finger !== null && this.#finger.mode === SCROLLING;
        if (isScrolling || this.#momentum.isRunning) {
            this.#paintIndicators();
        }

        // the whole screen again
        lcd.setClip(null);
    }

    /**
     * Follows the first finger of 'touch' (a Touch of stdlib/touch): call it
     * from touch.onChange(). True when the finger is the view's (put down
     * in its area); false: the program handles it.
     */
    handleTouch(touch) {
        // no finger: the one the view had lifts
        const isDown = touch.count > 0;
        if (!isDown) {
            // the view had no finger: the program's (false)
            if (this.#finger === null) {
                return false;
            }

            // the view's finger lifted: the view's (true)
            this.#lift();
            return true;
        }

        // a finger put down: the view's when in its area
        const { x, y } = touch.points[0];
        if (this.#finger === null) {
            const isInsideX = x >= this.#x && x < this.#x + this.#width;
            const isInsideY = y >= this.#y && y < this.#y + this.#height;
            const isInside = isInsideX && isInsideY;

            // put down out of the area: the program's (false)
            if (!isInside) {
                return false;
            }

            // put down in the area: the view's (true)
            this.#putDown(x, y);
            return true;
        }

        // the view's finger moved: the view's (true)
        this.#move(x, y);
        return true;
    }

    /**
     * A finger put down at (x, y) of the screen: a control of the content
     * takes it, or it waits to be a tap or a scroll.
     */
    #putDown(x, y) {
        // the content going on: stopped, and this finger is no tap
        const caught = this.#momentum.isRunning;
        this.#momentum.stop();

        // where it is in the content: a control there may take it
        const contentX = this.#contentX(x);
        const contentY = this.#contentY(y);
        const grab = this.#handlers.grab;
        const isGrabbed = grab !== undefined && grab(contentX, contentY) === true;

        // the finger: the control's, or waiting to be a tap or a scroll
        this.#finger = {
            mode: isGrabbed ? CONTROL : PENDING,
            startX: x,              // where it was put down, screen
            startY: y,
            anchorX: x,             // where it was when the scroll started, screen
            anchorY: y,
            // the position of the content when the scroll started
            anchorScrollX: this.#scrollX,
            anchorScrollY: this.#scrollY,
            caught,                 // it stopped the momentum: lifted without moving, nothing
        };

        // its moves measured from here
        this.#momentum.reset();
    }

    /**
     * The finger moved to (x, y) of the screen.
     */
    #move(x, y) {
        const finger = this.#finger;

        // a control's finger: its moves, in the content's coordinates; nothing
        // scrolls
        if (finger.mode === CONTROL) {
            this.#handlers.drag?.(this.#contentX(x), this.#contentY(y));
            return;
        }

        // far enough from where it was put down: it scrolls from here on (no
        // jump of the threshold's length)
        if (finger.mode === PENDING) {
            const isFarX = Math.abs(x - finger.startX) >= DRAG_THRESHOLD;
            const isFarY = Math.abs(y - finger.startY) >= DRAG_THRESHOLD;
            const isFar = isFarX || isFarY;

            // still close: may be a tap, nothing scrolls yet
            if (!isFar) {
                return;
            }

            finger.mode = SCROLLING;
            finger.anchorX = x;
            finger.anchorY = y;
            finger.anchorScrollX = this.#scrollX;
            finger.anchorScrollY = this.#scrollY;
        }

        // the move kept for the speed
        this.#momentum.track(x, y);

        // the content follows the finger, within its edges
        this.#scrollX = clamp(finger.anchorScrollX - (x - finger.anchorX), 0, this.#mostX());
        this.#scrollY = clamp(finger.anchorScrollY - (y - finger.anchorY), 0, this.#mostY());
        this.refresh();
    }

    /**
     * The finger lifts: the end of a control's drag, a tap, or the end of
     * a scroll (the indicator goes).
     */
    #lift() {
        // the view has no finger any more
        const finger = this.#finger;
        this.#finger = null;

        // what it was doing ends
        switch (finger.mode) {
            case CONTROL: {
                this.#handlers.release?.();
                break;
            }
            case PENDING: {
                // it stopped the momentum: no tap, the area shown again
                if (finger.caught) {
                    this.refresh();
                    break;
                }

                // a tap where it was put down, in the content's coordinates
                const contentX = this.#contentX(finger.startX);
                const contentY = this.#contentY(finger.startY);
                this.#handlers.tap?.(contentX, contentY);
                break;
            }
            case SCROLLING: {
                this.#startMomentum();
                this.refresh();
                break;
            }
        }
    }

    /**
     * The finger lifted after a scroll: when it moved fast enough over its
     * last moves, the content goes on (Momentum), shown at each step; the
     * last step shows it without the indicator.
     */
    #startMomentum() {
        // no momentum asked: the moves forgotten, the content stops here
        if (!this.#hasMomentum) {
            this.#momentum.reset();
            return;
        }

        // the edges of the position
        const mostX = this.#mostX();
        const mostY = this.#mostY();

        // the content goes on within them, shown at each step
        this.#momentum.start(this.#scrollX, this.#scrollY, mostX, mostY, (x, y) => {
            this.#scrollX = x;
            this.#scrollY = y;
            this.refresh();
        });
    }

    /**
     * The point of the content under the screen column x.
     */
    #contentX(x) {
        return x - this.#x + this.#scrollX;
    }

    /**
     * The point of the content under the screen row y.
     */
    #contentY(y) {
        return y - this.#y + this.#scrollY;
    }

    /**
     * The largest scrollX: the content's right edge at the area's.
     */
    #mostX() {
        return this.#contentWidth - this.#width;
    }

    /**
     * The largest scrollY: the content's bottom edge at the area's.
     */
    #mostY() {
        return this.#contentHeight - this.#height;
    }

    /**
     * The indicators: on the right edge when the content is taller than
     * the area, on the bottom edge when it is wider; their length is the
     * part in view, their place the position.
     */
    #paintIndicators() {
        // rounded ends: a half of the thickness
        const lcd = this.#lcd;
        const radius = Math.floor(INDICATOR_THICKNESS / 2);
        const color = this.#indicatorColor;

        // vertical, along the right edge
        const isTaller = this.#contentHeight > this.#height;
        if (isTaller) {
            const track = this.#height - 2 * INDICATOR_MARGIN;
            const length = indicatorLength(track, this.#height, this.#contentHeight);
            const place = indicatorPlace(track, length, this.#scrollY, this.#mostY());
            const left = this.#x + this.#width - INDICATOR_MARGIN - INDICATOR_THICKNESS;
            const top = this.#y + INDICATOR_MARGIN + place;
            lcd.fillRoundRect(left, top, INDICATOR_THICKNESS, length, radius, color);
        }

        // horizontal, along the bottom edge
        const isWider = this.#contentWidth > this.#width;
        if (isWider) {
            const track = this.#width - 2 * INDICATOR_MARGIN;
            const length = indicatorLength(track, this.#width, this.#contentWidth);
            const place = indicatorPlace(track, length, this.#scrollX, this.#mostX());
            const left = this.#x + INDICATOR_MARGIN + place;
            const top = this.#y + this.#height - INDICATOR_MARGIN - INDICATOR_THICKNESS;
            lcd.fillRoundRect(left, top, length, INDICATOR_THICKNESS, radius, color);
        }
    }

    /**
     * Draws and shows the area, again while it changed meanwhile; a show()
     * refused (another image going out) is tried again a little later.
     */
    async #showArea() {
        // the area going out: the changes meanwhile wait for the loop
        this.#isShowing = true;

        try {
            while (this.#isDirty) {
                // drawn at the last position
                this.#isDirty = false;
                this.paint();
                const isShown = await this.#lcd.show(this.#x, this.#y, this.#width, this.#height);

                // another image going out: the list was kept, dropped here
                // (drawn again at the next turn)
                if (!isShown) {
                    this.#lcd.clear();
                    this.#isDirty = true;
                    await delay(RETRY_MS);
                }
            }
        } catch (error) {
            // the program's draw() or the display failed: told, the view goes on
            console.log(`scroll: ${error.message}`);
        } finally {
            // another show can start
            this.#isShowing = false;
        }
    }
}
