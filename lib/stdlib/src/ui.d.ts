/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

/**
 * A small user interface framework over `stdlib/display` and
 * `stdlib/touch`: pages made of components (buttons, switches, sliders,
 * lists, tabs...) laid out by flexbox, styled by small CSS selectors, moved
 * by a finger. From the standard library, written in JS.
 *
 * How it works:
 * - a tree of components that persist, built by code. A page is a
 *   component (usually a {@link VBox}), shown by {@link Ui.show}, opened over
 *   another by {@link Ui.push}, closed by {@link Ui.pop};
 * - layout by flexbox, as on the web (a column by default, as React Native):
 *   `flex`, `flexDirection`, `justifyContent`, `alignItems`, `gap`,
 *   `padding`, `flexWrap`, and `position: "absolute"`. Sizes in pixels, in
 *   percent of the parent (`"50%"`), or the content's;
 * - styles are objects of CSS properties in camelCase ({@link Style}),
 *   attached by selectors `"Type.class:state::part"`: `"Button"`,
 *   `"Button.secondary:active"`, `"Slider::thumb"`, `".warning"`. No cascade,
 *   no combinators: only `color` and `font` are inherited from the parent.
 *   The rules come from the theme, then from the program
 *   ({@link Theme.addStyles}, {@link Component.addStyle}), then the `style`
 *   option of a component, last. A rule with more states wins; else the one
 *   added last. States: `active` (pressed), `checked`, `disabled`;
 * - only what changed is drawn again, at most `maxFps` images a second; at
 *   rest nothing runs. A component whose look changes calls
 *   {@link Component.invalidate};
 * - the Ui owns the Touch: the component under a finger put down gets its
 *   moves until it lifts. A container that scrolls (`overflowY: "scroll"`)
 *   takes the finger once it moved 8 pixels, unless the component keeps it
 *   (`touchAction: "none"`, as a {@link Slider});
 * - sizes follow the density of the glass: the theme writes them in points
 *   of 1/160 inch and multiplies them once, when the Ui starts, by
 *   `ppi / 160` ({@link Display.ppi}, or the `ppi` of the theme): a touch
 *   target of 44 points is about 7 mm on any screen. The sizes a program
 *   gives in its styles are pixels;
 * - the fonts are the program's (the theme takes them by role: `normal`,
 *   `title`, `small`); the icons of the framework (check, carets, close,
 *   plus, minus, menu, back) come from a small icon font of its own, in 16
 *   and 24 pixels: Phosphor bold, MIT license (its notice must go with what
 *   you deliver, as the one of the Inter font).
 *
 * The display list must hold a whole area of the screen: give the
 * {@link Display} room (`new Display({ commands: 1024 })`); the Ui says once
 * on the console when it was too small.
 *
 * @example
 * import { Display } from "stdlib/display";
 * import { Touch } from "stdlib/touch";
 * import { Ui, defaultTheme, VBox, AppBar, Switch, Slider, Label, Button } from "stdlib/ui";
 * import inter16 from "stdlib/fonts/inter16";
 * import inter24 from "stdlib/fonts/inter24";
 *
 * const lcd = new Display({ ..., rotation: 90, commands: 1024 });
 * const touch = new Touch({ ..., display: lcd });
 * const ui = new Ui({ display: lcd, touch, theme: defaultTheme({ fonts: { normal: inter16, title: inter24 } }) });
 *
 * const level = new Label({ text: "50 %", className: "muted" });
 * ui.show(new VBox({ children: [
 *     new AppBar({ title: "Settings" }),
 *     new VBox({ style: { padding: 16, gap: 8, flex: 1, overflowY: "scroll" }, children: [
 *         new Switch({ text: "Wi-Fi", checked: true, onChange: on => console.log(on) }),
 *         new Slider({ value: 50, onInput: value => { level.text = `${value} %`; } }),
 *         level,
 *         new Button({ text: "Save", onClick: () => console.log("saved") }),
 *     ] }),
 * ] }));
 *
 * @compatibility
 * | PC | ESP32 | RP2350 | i.MX RT1062 | Twin |
 * |---|---|---|---|---|
 * | — | ✓ ¹ | — | — | ✓ ² |
 *
 * ¹ Where `stdlib/display` is: the boards with a display.
 *
 * ² The twin of such a board: touched with the mouse on the screen of the
 * page.
 *
 * @module stdlib/ui
 */
declare module "stdlib/ui" {
    import type { Display, DisplayFont as Font } from "stdlib/display";
    import type { Touch } from "stdlib/touch";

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
        /** @internal */
        _requestLayout(): void;
        /** @internal A layout of the page is asked for the next image. */
        readonly _isLayoutRequested: boolean;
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
     * of its content (`_measureContent`) and reacts to the finger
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
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };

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
        /** Its content changed: laid out and drawn again. */
        protected _changed(): void;
        /**
         * Its content changed (a text, an icon): measured again in the room
         * it had; the same size is only drawn again, another is laid out
         * again (`_changed()`).
         */
        protected _contentChanged(): void;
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

    /** One line of text. Classes of the default theme: `muted`, `title`, `small`. */
    export class Label extends Component {
        constructor(options?: ComponentOptions & { text?: unknown });

        /** Its text. */
        text: string;

        draw(ctx: DrawContext): void;
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /**
     * A button: a text, an icon or both; `onClick` when a finger lifts on it.
     * Classes of the default theme: none (filled), `secondary` (outlined),
     * `text` (no background: the actions of an {@link AppBar}).
     */
    export class Button extends Component {
        constructor(options?: ComponentOptions & { text?: unknown; icon?: IconName | null });

        /** Its text. */
        text: string;

        /** Its icon; `null`: none. */
        icon: IconName | null;

        draw(ctx: DrawContext): void;
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /** The options of a {@link Switch} or a {@link Checkbox}. */
    export interface ToggleOptions extends ComponentOptions {
        /** Its text: the whole line reacts to a finger. */
        text?: unknown;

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
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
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
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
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
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /** An image (a PNG imported with `{ type: "image" }`), centered in its box. */
    export class Image extends Component {
        constructor(options?: ComponentOptions & { source: Uint8Array });

        draw(ctx: DrawContext): void;
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _attached(): void;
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
        constructor(options: ComponentOptions & { draw(ctx: DrawContext, width: number, height: number): void });

        draw(ctx: DrawContext): void;
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
    }

    /** An item of a {@link List} drawn by the default rows. */
    export interface ListItem {
        text: unknown;

        /** Muted text on the right. */
        detail?: unknown;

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
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _layoutChildren(inner: Box, style: ResolvedStyle): void;
    }

    /** A tab of {@link Tabs}. */
    export interface Tab {
        title: unknown;

        /** A component (kept), or a function that makes it when the tab is chosen (freed when another is). */
        content: Component | (() => Component);
    }

    /**
     * Tabs: a bar of titles (equal shares of the width), the chosen tab's
     * content under it. Parts `bar`, `tab` (`checked` for the chosen one),
     * `indicator` (the line under it).
     */
    export class Tabs extends Component {
        constructor(options?: ComponentOptions & { tabs?: Tab[]; value?: number; onChange?(index: number, tabs: Tabs): void });

        /** The chosen tab; set by the program: no `onChange`. */
        value: number;

        draw(ctx: DrawContext): void;
        onPointerDown(event: PointerEvent): boolean;
        onPointerUp(event: PointerEvent): void;
        onPointerCancel(event: PointerEvent): void;
        protected _measureContent(availableWidth: number, availableHeight: number, style: ResolvedStyle): { width: number; height: number };
        protected _layoutChildren(inner: Box, style: ResolvedStyle): void;
        protected _clips(): boolean;
        protected _clipBox(): Box;
    }

    /**
     * The title bar of a page: a back arrow, the title, then the `actions`
     * (Buttons of class `text`, for example). The arrow is shown when a page
     * is under this one (it calls {@link Ui.pop}) or when `onBack` is given
     * (it calls it instead).
     */
    export class AppBar extends HBox {
        constructor(options?: ComponentOptions & { title?: unknown; actions?: Component[]; onBack?(): void });

        /** Its title. */
        title: string;

        protected _attached(): void;
    }
}
