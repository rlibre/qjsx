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
    export { Theme, defaultTheme } from "stdlib/ui/theme";
    export { Ui } from "stdlib/ui/screen";
    export { Component, VBox, HBox } from "stdlib/ui/component";
    export { Label, Button, Switch, Checkbox, Slider, Image, Canvas, AppBar } from "stdlib/ui/controls";
    export { List } from "stdlib/ui/list";
    export { Tabs } from "stdlib/ui/tabs";

    export type { Color, IconName, Style, StyleSheet, Box, ResolvedStyle } from "stdlib/ui/base";
    export type { ThemeOptions } from "stdlib/ui/theme";
    export type { UiOptions } from "stdlib/ui/screen";
    export type { PointerEvent, DrawContext, ComponentOptions } from "stdlib/ui/component";
    export type { LabelOptions, ButtonOptions, ToggleOptions, SliderOptions, ImageOptions, CanvasOptions, AppBarOptions } from "stdlib/ui/controls";
    export type { ListItem, ListClickEvent, ListOptions } from "stdlib/ui/list";
    export type { Tab, TabsOptions } from "stdlib/ui/tabs";
}
