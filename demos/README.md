# Demos

Programs written with qjsx for the boards with a display, each a project of its own
(`qjsx.json`, `src/`). Build and install one from its folder:

```sh
cd demos/tab5-calculator
qjsx build
qjsx deploy            # installs it in flash on the target of its qjsx.json
```

The `target` of each `qjsx.json` is the serial port of the board on the author's PC:
give yours (`qjsx deploy --target serial:COM5`, or edit the file).

| Demo | Board | What it shows |
|---|---|---|
| `tab5-calculator` | M5Stack Tab5 | A scientific and programmer's calculator with `stdlib/ui`: expression parsers of its own (no `eval` on a device), 2nd, deg / rad, a memory; hex and bin on 64 bits (BigInt) with and, or, xor, not, shifts and rotations |
| `tab5-monitor` | M5Stack Tab5 | A patient monitor in landscape, its readings made up: the pulse oximeter's and the ECG's waves moving on (a tap on a wave: scrolling or sweeping), blood pressure, insulin pump, spirometry; a button calls the nurse |
| `onx35-thermostat` | ITEAD Open Nextion 3.5" | A thermostat in a light style, in portrait: a knob turned by the finger, pages chosen by a tab bar (schedule, 24 h history, info, settings, calibration of the touch panel) |

The firmware of the board must be the one of this version of qjsx (`qjsx flash --board
<board> --port <port>`).

## Fonts

The `.bin` files of the demos are fonts in the binary format of LVGL, made with
`lv_font_conv` (`tools/fonts/`) from:

- Inter (rsms/inter), SIL Open Font License 1.1: `LICENSE-Inter.txt`;
- Phosphor icons, MIT: `LICENSE-Phosphor.txt`.

Each holds only the characters its demo shows. A demo whose folder has a `make-fonts.sh`
makes its fonts again with it (`tab5-monitor`: Inter Bold, `tools/fonts/inter/`).
