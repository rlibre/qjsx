---
title: User interfaces
description: Pages of buttons, switches, sliders, lists and tabs with stdlib/ui.
---

`stdlib/ui` builds touch interfaces on a display of `stdlib/display` with the fingers of
`stdlib/touch`: pages made of components (labels, buttons, switches, checkboxes, sliders,
lists, tabs, images, drawing areas, a title bar) laid out by flexbox and styled by small
CSS selectors, in a dark (or light) theme. It is written in JS; what it draws goes
through the display list, so only the boards with a display (and their twins) have it.
Every class is described in the API reference of [stdlib/ui](../../api/stdlib/ui/readme/).

The names follow the web where it fits (CSS properties in camelCase, `onClick`,
`onInput`, `onChange`, `className`, `hidden`), and React Native where the web says
nothing (a column by default).

## A first page

```js
import { Display } from "stdlib/display";
import { Touch } from "stdlib/touch";
import { Ui, defaultTheme, VBox, HBox, AppBar, Label, Button, Switch, Slider } from "stdlib/ui";
import inter16 from "stdlib/fonts/inter16";
import inter24 from "stdlib/fonts/inter24";

const lcd = new Display({
    type: "st7796", port: 2, sclk: 5, mosi: 1, cs: 2, dc: 3, backlight: 6,
    rotation: 90, commands: 1024,
});
const touch = new Touch({ type: "ft6336", address: 0x15, port: 0, sda: 8, scl: 7, display: lcd });
const ui = new Ui({
    display: lcd,
    touch,
    theme: defaultTheme({ fonts: { normal: inter16, title: inter24 } }),
});

const level = new Label({ text: "Brightness: 80 %", className: "muted" });

ui.show(new VBox({
    children: [
        new AppBar({ title: "Settings" }),
        new VBox({
            style: { flex: 1, padding: [8, 16], gap: 4, overflowY: "scroll" },
            children: [
                new Switch({ text: "Wi-Fi", checked: true, onChange: on => console.log(`Wi-Fi ${on}`) }),
                new Slider({
                    value: 80,
                    onInput: value => { level.text = `Brightness: ${value} %`; },
                    onChange: value => lcd.backlight(value / 100),
                }),
                level,
                new HBox({ style: { gap: 12 }, children: [
                    new Button({ text: "Cancel", className: "secondary", style: { flex: 1 } }),
                    new Button({ text: "Save", style: { flex: 1 }, onClick: () => console.log("saved") }),
                ] }),
            ],
        }),
    ],
}));
```

The `Ui` takes the display, the touch and a theme. From then on it owns the touch (do
not give it an `onChange` of your own) and draws by itself: change a component (a
`text`, a `value`, a child added) and what changed is shown at the next image. Nothing
runs while nothing changes.

Give the display room for its list (`commands: 1024`): an area of the screen is drawn
as one list. When it is too small, the Ui says so once on the console and something is
missing on the screen.

## The components

| Component | What it is | Its events |
|---|---|---|
| `VBox`, `HBox` | containers: their children in a column, in a row | |
| `Label` | one line of text | |
| `Button` | a text, an icon or both (`icon: "plus"`) | `onClick(event)` |
| `Switch` | a text and a switch; the whole line reacts | `onChange(checked)` |
| `Checkbox` | a box and a text | `onChange(checked)` |
| `Slider` | a value between `min` and `max`, on a `step` | `onInput(value)` while it moves, `onChange(value)` when the finger lifts |
| `List` | rows drawn from data, which scroll | `onClick(event)`, with `event.index` and `event.item` |
| `Tabs` | a bar of titles and the chosen tab's content | `onChange(index)` |
| `Image` | a PNG imported with `{ type: "image" }` | |
| `Canvas` | an area the program draws in itself | |
| `AppBar` | the title bar of a page: back arrow, title, actions | |

Every component takes `className`, `style`, `disabled`, `hidden`, `children` and
`onClick`. Values set by the program (`checked`, `value` of a slider or of tabs) fire no
event: only a finger does.

The framework's icons, for `Button` and the actions of an `AppBar`: `check`,
`caret-up`, `caret-down`, `caret-left`, `caret-right`, `x`, `plus`, `minus`, `list`
(the menu) and `arrow-left` (back).

## Layout

The layout is the web's flexbox. A component is as large as its content, unless its
style says otherwise:

- `width`, `height`: pixels, or a percentage of the parent's content (`"50%"`);
- `flex: 1`: a share of the room left along the parent's direction (counted from 0, as
  CSS `flex: 1`). Two children with `flex: 1` share it equally;
- in the parent: `flexDirection` (`"column"` by default, `HBox` sets `"row"`), `gap`,
  `padding`, `justifyContent` (`flex-start`, `center`, `flex-end`, `space-between`),
  `alignItems` (`stretch` by default: the children take the whole width of a column),
  `flexWrap: "wrap"`;
- in a child: `alignSelf`; `position: "absolute"` with `left`, `top`, `right`, `bottom`
  places it in its parent, out of the flow;
- `hidden: true` (or `display: "none"` in a style) takes a component out of the layout.

A page fills the screen. Its `AppBar` is 48 pixels high; the rest is usually a `VBox`
with `flex: 1`.

## Styles and themes

A style is an object of CSS properties in camelCase. The theme holds rules, each
attached to a selector made of a component's type, its classes, its states and a part:

```js
ui.theme.addStyles({
    "Button.danger": { backgroundColor: 0xdc2626 },
    "Button.danger:active": { backgroundColor: 0xb91c1c },
    "Slider::thumb": { backgroundColor: "onSurface" },
    ".big": { font: "title" },
});
new Button({ text: "Erase", className: "danger" });
```

- the type is the name of the class, or of one of its parent classes: a
  `class MyButton extends Button` takes the styles of `Button`;
- the states are `:active` (a finger presses it), `:checked` (a switch on, the chosen
  tab), `:disabled`;
- a part is something a component draws inside itself: `Switch::track` and `::thumb`,
  `Slider::track`, `::progress`, `::thumb`, `Checkbox::box` and `::check`, `List::item`,
  `::separator`, `::detail`, `::chevron`, `Tabs::bar`, `::tab`, `::indicator`, and
  `::scrollbar` of anything that scrolls;
- a color is `0xRRGGBB` or a role of the theme: `primary`, `onPrimary`, `background`,
  `surface`, `onSurface`, `outline`, `muted`;
- a font is a role of the theme: `normal`, `title`, `small` (a role the theme lacks is
  `normal`).

Which rule wins: a rule with more states wins over one with fewer; at equal states, the
one added last. The theme's rules come first, then the program's (`theme.addStyles`,
`component.addStyle(style, selector)`), then the `style` option of a component. There
is no cascade: only `color` and `font` are inherited from the parent.

`defaultTheme({ fonts, colors, dark })` is dark unless `dark: false`; `colors` replaces
roles of its palette (`{ primary: 0x10b981 }`). Its classes: `Button` filled,
`.secondary` outlined, `.text` without a background (for the actions of an `AppBar`);
`Label` `.muted`, `.title`, `.small`. Touch targets are 44 pixels high.

The theme has no font of its own: the program gives its fonts by role.

## Pages

```js
ui.show(home);              // instead of every page there
ui.push(details);           // over the page there
ui.pop();                   // back to the page under it (false on the last one)
```

A page given as a component keeps its state while it is covered. A page given as a
function (`ui.push(() => makeDetails())`) is made each time it is shown and freed while
covered: less memory for pages seldom seen. The same holds for the content of a tab.

The `AppBar` of a page shows a back arrow when a page is under it, which calls
`ui.pop()`; its `onBack` option replaces that. Its `actions` are components on its
right, usually `Button`s of class `text`.

## Scrolling

A container with `overflowY: "scroll"` (or `overflowX`) whose content is larger than
itself scrolls with a finger: past 8 pixels a finger becomes a scroll, with momentum when
it lifts fast, and a thin bar shows where the view is while the content moves. A button
under that finger is not clicked. A `Slider` keeps its finger (`touchAction: "none"`):
its container does not scroll from it.

A `List` scrolls by itself; give it `flex: 1` or a height. Its rows are drawn from its
`items` (strings, or `{ text, detail, chevron }`), or by your `drawItem(ctx, item, box,
index, style)`: a list of a thousand rows costs no component per row. For rows that hold
controls, use a `VBox` with `overflowY: "scroll"` and real components.

## Drawing: Canvas

A `Canvas` is an area the program draws itself, a chart or an oscilloscope. Its `draw`
gets the size of its inner box and draws with the display's calls, from its top left,
cut to it. Call `invalidate()` to draw it again:

```js
const trace = new Int16Array(2 * 200);
const scope = new Canvas({
    style: { flex: 1, backgroundColor: 0x05080c },
    draw(ctx, width, height) {
        for (let i = 0; i < 200; i++) {
            trace[2 * i] = Math.round(i * (width - 1) / 199);
            trace[2 * i + 1] = (height >> 1) + Math.round(samples[i] * height / 3);
        }
        ctx.display.polyline(trace, 0x30e070);
    },
});
setInterval(() => scope.invalidate(), 50);
```

Only the Canvas is drawn again, not the rest of the screen. A curve goes in one
`polyline()` (see [Displays](../displays/#curves)).

## A component of your own

A component of the program is a subclass of `Component` (or of another component). It
draws itself in `draw(ctx)`, tells the size of its content in `_measureContent()`, and
reacts to the finger with `onPointerDown` (return `true` to take the finger),
`onPointerMove`, `onPointerUp` and `onPointerCancel`:

```js
import { Component } from "stdlib/ui";

class Gauge extends Component {
    #value = 0;

    set value(value) {
        this.#value = value;
        this.invalidate();          // its look changed: drawn again
    }

    draw(ctx) {
        super.draw(ctx);            // its background and border
        const { x, y, width, height } = ctx.box;
        const style = ctx.style();
        const radius = Math.min(width, height) >> 1;
        ctx.display.arc(x + (width >> 1), y + (height >> 1), radius, -135, -135 + 270 * this.#value, 10, style.color);
    }

    _measureContent() {
        return { width: 120, height: 120 };
    }
}
```

`ctx` gives the display, the component's box, its resolved styles (`ctx.style(part)`),
and helpers that use them: `fillBox`, `text`, `textWidth`, `textTop`, `icon`, `clip`.
Its styles may be set in the theme under its class name (`"Gauge": { color: "primary" }`).

## Licenses

The icons of the framework come from Phosphor (MIT license), the fonts of the standard
library from Inter (SIL Open Font License). Both notices must go with what you deliver
when your program uses them: they are in `lib/stdlib/src/fonts/` of the qjsx sources
(`LICENSE-Phosphor.txt`, `LICENSE-Inter.txt`).
