/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// Module "stdlib/ui" of the standard library (lib/stdlib): a small user
// interface framework over stdlib/display and stdlib/touch (design agreed by
// the user, 2026-12-07; TODO.md "Framework d'interface").
//
//   import { Ui, defaultTheme, VBox, HBox, AppBar, Label, Button, Switch, Slider } from "stdlib/ui";
//   import inter16 from "stdlib/fonts/inter16";
//   import inter24 from "stdlib/fonts/inter24";
//   const ui = new Ui({ display: lcd, touch, theme: defaultTheme({ fonts: { normal: inter16, title: inter24 } }) });
//
//   // the value of the slider, written under it
//   const value = new Label({ text: "50" });
//
//   // Wi-Fi on or off
//   const wifi = new Switch({
//       text: "Wi-Fi",
//       checked: true,
//       onChange: isOn => {
//           console.log(isOn);
//       },
//   });
//
//   // a level, written as it moves
//   const slider = new Slider({
//       value: 50,
//       onInput: level => {
//           value.text = String(level);
//       },
//   });
//
//   // saves the settings
//   const saveButton = new Button({
//       text: "Save",
//       onClick: () => {
//           save();
//       },
//   });
//
//   // the page: a bar, the controls in a column under it
//   const controls = new VBox({ style: { padding: 12, gap: 8 }, children: [wifi, slider, value, saveButton] });
//   ui.show(new VBox({ children: [new AppBar({ title: "Settings" }), controls] }));
//
// How it works (the ideas come from LVGL, the names from the web and React
// Native; no code of them is used):
//   - a tree of components that persist, built by code; a page is a
//     component, shown by ui.show(), ui.push(), ui.pop();
//   - layout by flexbox (a column by default, as React Native) and
//     position: "absolute"; sizes in pixels, "50%" of the parent, or the
//     content's;
//   - styles are objects of CSS properties in camelCase, attached by small
//     selectors "Type.class:state::part" (no cascade, no combinators): the
//     theme's, then the program's (theme.addStyles, component.addStyle), then
//     the 'style' option of a component, last. A rule with more states wins,
//     else the one added last. Only 'color' and 'font' are inherited from the
//     parent. A style is resolved when the states change, never at each image;
//   - an image only when something changed, at most maxFps a second: the
//     changed areas (merged into a few rectangles) are drawn again, each cut
//     to its rectangle and shown on its own; at rest nothing runs;
//   - the Ui owns the Touch: the component under a finger put down receives
//     its moves until it lifts; a container that scrolls takes the finger once
//     it moved DRAG_THRESHOLD points (8, scaled to pixels like the theme's
//     sizes), unless the component keeps it (touchAction: "none", as a
//     slider);
//   - sizes follow the density of the glass (user, 2026-12-07: 44 pixels
//     are 7 mm on a 3.5" screen but 3.8 mm on the 5" of the Tab5): the
//     theme writes them in points of 1/160 inch and multiplies them ONCE by
//     ppi / 160 when the Ui starts (display.ppi, or the theme's 'ppi');
//     the sizes a program gives in its styles are pixels;
//   - fonts are the program's (by roles: normal, title, small); the icons
//     (check, carets...) come from a small icon font of the framework
//     (Phosphor, MIT: LICENSE-Phosphor.txt next to this file), 16 and 24 px.
//
// The code is in parts, each a module of the library (stdlib/ui/<part>),
// which a program does not import: base (states, rule selectors,
// rectangles), theme (Theme, defaultTheme), component (Component, its
// styles and layout; VBox, HBox), screen (Ui and its painter), controls
// (Label, Button, Switch, Checkbox, Slider, Image, Canvas, AppBar), list,
// tabs. Members whose name starts with '_' are shared by the classes of
// these parts (and by a component written by a program, carefully); '#'
// ones are private.

export { Theme, defaultTheme } from "./ui/theme";
export { Ui } from "./ui/screen";
export { Component, VBox, HBox } from "./ui/component";
export { Label, Button, Switch, Checkbox, Slider, Image, Canvas, AppBar } from "./ui/controls";
export { List } from "./ui/list";
export { Tabs } from "./ui/tabs";
