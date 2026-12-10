/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

import { memory } from "device/board";
import { Theme, defaultTheme, Ui, Component, VBox, HBox, Label, Button, Switch,
    Checkbox, Slider, Image, Canvas, AppBar, List, Tabs } from "stdlib/ui";

// every export used, so that the build keeps them all
const all = [Theme, defaultTheme, Ui, Component, VBox, HBox, Label, Button, Switch,
    Checkbox, Slider, Image, Canvas, AppBar, List, Tabs];
console.log(`${all.length} names`);
__gc();
console.log(JSON.stringify(memory()));
__memoryMap("ui");
