/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A scientific and programmer's calculator on the M5Stack Tab5 (1280 x 720,
// landscape), made with stdlib/ui: the expression typed and its result at
// the top, the scientific keys (or the programmer's) on the left, the digits
// and the operators on the right.
//   - the expression is a list of pieces, one per key ("sin(", "7", "×"):
//     ⌫ takes the last one away; expression.js computes its value;
//   - its result is shown, small, while it is typed; "=" makes it the answer
//     ("Ans", the last result), shown large;
//   - 2nd turns sin cos tan into their inverses, ln and log into eˣ and 10ˣ,
//     √x into x²; deg / rad chooses the unit of the angles;
//   - m+ and m- add the result to the memory or take it away, mr types the
//     memory, mc clears it;
//   - dec / hex / bin: the programmer's mode in hex and binary, whole numbers
//     of 64 bits; the keys change with the mode, the digits the base does
//     not have are disabled, and the result is also shown in the other
//     bases.
import { Display } from "stdlib/display";
import { Touch } from "stdlib/touch";
import { Ui, defaultTheme, Component, VBox, HBox, Button } from "stdlib/ui";
import { evaluate, evaluateInteger, format, formatInteger, toInteger, RADIX } from "./expression.js";
import keys40 from "./keys40.bin" with { type: "bytes" };
import small22 from "./small22.bin" with { type: "bytes" };
import result96 from "./result96.bin" with { type: "bytes" };

// ### Constants ###############################################################

// fonts, colors, styles
// the colors of the screen
const SCREEN_BACKGROUND = 0x0b0f14;     // the area of the expression and the result
const MODES_COLOR = 0x7dd3fc;           // the modes in the corner
const EXPRESSION_COLOR = 0xe6edf3;      // the expression being typed
const MUTED_COLOR = 0x8b9bb0;           // the expression after "=", the preview, the other bases
const ANSWER_COLOR = 0xffffff;          // the answer, after "="

// the screen of the calculator
const EXPRESSION_Y = 16;            // points from the top to the expression

// what the keys do
// the pieces that go on from the answer when typed right after "="
const OPERATORS = [
    "+", "−", "×", "÷", "^", " mod ", "%", "²",
    " and ", " or ", " xor ", " nand ", " nor ", "<<", ">>", " rol ", " ror ",
];

// ### The screen and the touch panel ##########################################

const lcd = new Display({ type: "builtin", backlight: 22, rotation: 90, commands: 4096 });
const touch = new Touch({ type: "gt911", port: 0, sda: 31, scl: 32, interrupt: 23, display: lcd });

/**
 * A size in points (1/160 inch), in pixels of this screen.
 */
function pt(points) {
    return Math.round(points * lcd.ppi / 160);
}

// ### Fonts, colors, styles ###################################################

const FONT_KEYS = lcd.font(keys40);
const FONT_SMALL = lcd.font(small22);
const FONT_RESULT = lcd.font(result96, { tabularDigits: true });

// the theme, with the fonts of the calculator
const theme = defaultTheme({ fonts: { normal: FONT_KEYS, small: FONT_SMALL, title: FONT_KEYS } });

// the keys: a color for each kind, a lighter one while pressed
theme.addStyles({
    "Button.key": { flex: 1, height: "100%", borderRadius: pt(10), padding: 0 },
    "Button.digit": { backgroundColor: 0x2a3441, color: 0xf0f3f6 },
    "Button.digit:active": { backgroundColor: 0x3a4656 },
    "Button.function": { backgroundColor: 0x1c2430, color: 0xb8c4d2 },
    "Button.function:active": { backgroundColor: 0x2a3441 },
    "Button.operator": { backgroundColor: 0x334155, color: 0x7dd3fc },
    "Button.operator:active": { backgroundColor: 0x475569 },
    "Button.clear": { backgroundColor: 0x3b1f24, color: 0xfca5a5 },
    "Button.clear:active": { backgroundColor: 0x4c2830 },
    "Button.equals": { backgroundColor: 0xf59e0b, color: 0x111111 },
    "Button.equals:active": { backgroundColor: 0xd97706 },
    "Button.memory": { backgroundColor: 0x14352a, color: 0x86efac },
    "Button.memory:active": { backgroundColor: 0x1d4a3a },
    "Button.on": { backgroundColor: 0x0e4a6e, color: 0xe0f2fe },
    "Button.on:active": { backgroundColor: 0x155e85 },
});

// the user interface, on the screen and the touch panel
const ui = new Ui({ display: lcd, touch, theme });

// ### The state of the calculator #############################################

const state = {
    pieces: [],                     // the expression, one piece per key: { typed, shown }
    answer: 0,                      // Ans: the last result given by "=" (a Number)
    integerAnswer: 0n,              // Ans in the programmer's mode (a BigInt of 64 bits)
    memory: 0,                      // m+ and m- add to it or take from it, mr types it
    shown: null,                    // the result "=" gave, as shown, while nothing is typed after it
    shownValue: null,               // its value (a Number or a BigInt); null: an error
    degrees: true,                  // the unit of the angles: degrees, else radians
    second: false,                  // 2nd: the inverse functions on the keys
    base: "dec",                    // "dec" (scientific), "hex" or "bin" (programmer's)
};

/**
 * True in the programmer's mode (hex or bin).
 */
function isProgrammer() {
    return state.base !== "dec";
}

/**
 * The expression as the parser reads it.
 */
function typed() {
    const parts = [];

    // the pieces, as the parser reads them
    for (const piece of state.pieces) {
        parts.push(piece.typed);
    }

    return parts.join("");
}

/**
 * The expression as it is shown.
 */
function shownExpression() {
    const parts = [];

    // the pieces, as they are shown
    for (const piece of state.pieces) {
        parts.push(piece.shown);
    }

    return parts.join("");
}

/**
 * The value of the expression typed: a Number (dec) or a BigInt (hex, bin).
 * Throws an ExpressionError when it cannot be read.
 */
function valueOfTyped() {
    if (isProgrammer()) {
        const values = { answer: state.integerAnswer, memory: state.memory };
        return evaluateInteger(typed(), RADIX[state.base], values);
    }

    // scientific: a Number
    const values = { degrees: state.degrees, answer: state.answer, memory: state.memory };
    return evaluate(typed(), values);
}

/**
 * The value of the expression typed, or null when there is none yet or it
 * cannot be read.
 */
function previewValue() {
    // nothing typed: no preview
    if (state.pieces.length === 0) {
        return null;
    }

    // its value; while it cannot be read (an operator at the end...): none
    try {
        return valueOfTyped();
    } catch (error) {
        return null;
    }
}

/**
 * A value as shown in the mode.
 */
function shownOf(value) {
    // a whole number, in the base of the mode
    if (isProgrammer()) {
        return formatInteger(value, state.base);
    }

    // a Number
    return format(value);
}

// ### The screen of the calculator ############################################

/**
 * The largest of 'fonts' (largest first) in which 'text' fits in 'width';
 * the smallest when none does.
 */
function fitting(display, text, fonts, width) {
    // the first one it fits in
    for (const font of fonts) {
        if (display.textWidth(text, font) <= width) {
            return font;
        }
    }

    // it fits in none: the smallest
    return fonts[fonts.length - 1];
}

/**
 * The modes, in the top left corner: "deg 2nd m" or "hex 64-bit m".
 */
function modesText() {
    const parts = [];
    if (isProgrammer()) {
        parts.push(state.base);
        parts.push("64-bit");
    } else if (state.degrees) {
        parts.push("deg");
    } else {
        parts.push("rad");
    }

    // 2nd, in the scientific mode
    if (!isProgrammer() && state.second) {
        parts.push("2nd");
    }

    // m: something is in the memory
    if (state.memory !== 0) {
        parts.push("m");
    }

    return parts.join("   ");
}

/**
 * The value in the other bases, for the programmer's mode: "dec 255     hex
 * FF" (not binary: too wide).
 */
function otherBasesText(value) {
    const parts = [];

    // the bases other than the one of the mode
    for (const base of ["dec", "hex"]) {
        if (base !== state.base) {
            parts.push(`${base} ${formatInteger(value, base)}`);
        }
    }

    return parts.join("     ");
}

/**
 * The expression on its line (its end shown when too long), the result
 * under it (large after "="), the modes in the corner; in the programmer's
 * mode, the value in the other bases on the right of the modes.
 */
class Screen extends Component {
    /**
     * Draws the modes, the other bases, the expression and the result.
     */
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this.contentBox;
        const right = box.x + box.width;
        const bottom = box.y + box.height;

        // the modes
        display.text(box.x, box.y, modesText(), FONT_SMALL, MODES_COLOR);

        // the value: the answer after "=", else the preview of what is typed
        let value = previewValue();
        if (state.shown !== null) {
            value = state.shownValue;
        }

        // the programmer's mode: the value in the other bases
        const isWholeNumber = typeof value === "bigint";
        if (isProgrammer() && isWholeNumber) {
            const text = otherBasesText(value);
            const width = display.textWidth(text, FONT_SMALL);
            display.text(right - width, box.y, text, FONT_SMALL, MUTED_COLOR);
        }

        // the expression, its end on the right (cut on the left when too long);
        // muted after "="
        const expression = shownExpression();
        let expressionColor = EXPRESSION_COLOR;
        if (state.shown !== null) {
            expressionColor = MUTED_COLOR;
        }

        // the expression
        const expressionWidth = display.textWidth(expression, FONT_KEYS);
        const expressionY = box.y + pt(EXPRESSION_Y);
        display.text(right - expressionWidth, expressionY, expression, FONT_KEYS, expressionColor);

        // after "=": the answer, large (smaller when too wide: 64 bits in
        // binary), and no preview
        if (state.shown !== null) {
            const font = fitting(display, state.shown, [FONT_RESULT, FONT_KEYS, FONT_SMALL], box.width);
            const width = display.textWidth(state.shown, font);
            display.text(right - width, bottom - font.lineHeight, state.shown, font, ANSWER_COLOR);
            return;
        }

        // else the preview, smaller and muted
        if (value !== null) {
            const text = `= ${shownOf(value)}`;
            const font = fitting(display, text, [FONT_KEYS, FONT_SMALL], box.width);
            const width = display.textWidth(text, font);
            display.text(right - width, bottom - font.lineHeight, text, font, MUTED_COLOR);
        }
    }
}

// the area of the expression and the result, at the top
const screen = new Screen({
    style: {
        height: pt(110),
        backgroundColor: SCREEN_BACKGROUND,
        borderRadius: pt(10),
        padding: [pt(8), pt(14)],
    },
});

// ### The keys ################################################################

/**
 * A key: its text, its kind (its look: "digit", "function", "operator",
 * "clear", "equals", "memory", "on"), what it does.
 */
function key(text, kind, action) {
    return new Button({ text, className: `key ${kind}`, onClick: action });
}

/**
 * A key that types a piece of the expression ('piece', the key's text by
 * default), written 'shown' in the expression (the piece itself by
 * default).
 */
function typeKey(text, kind, piece = text, shown = piece) {
    return key(text, kind, () => {
        type(piece, shown);
    });
}

/**
 * A row of keys.
 */
function row(...keys) {
    return new HBox({ style: { flex: 1, gap: pt(6) }, children: keys });
}

// the keys 2nd changes: their label and the piece they type, without and
// with 2nd
const secondKeys = [
    { first: { label: "sin", piece: "sin(" }, second: { label: "sin⁻¹", piece: "asin(" } },
    { first: { label: "cos", piece: "cos(" }, second: { label: "cos⁻¹", piece: "acos(" } },
    { first: { label: "tan", piece: "tan(" }, second: { label: "tan⁻¹", piece: "atan(" } },
    { first: { label: "ln", piece: "ln(" }, second: { label: "eˣ", piece: "e^(" } },
    { first: { label: "log", piece: "log(" }, second: { label: "10ˣ", piece: "10^(" } },
    { first: { label: "√x", piece: "√(" }, second: { label: "x²", piece: "²" } },
];

// their keys: the piece typed depends on 2nd
for (const entry of secondKeys) {
    entry.button = key(entry.first.label, "function", () => {
        let piece = entry.first.piece;
        if (state.second) {
            piece = entry.second.piece;
        }

        // typed
        type(piece);
    });
}

// 2nd, and deg / rad
const secondButton = key("2nd", "function", toggleSecond);
const degreesButton = key("deg", "function", toggleDegrees);

// the key of the base, one on each pad
const baseButtons = [key("dec", "on", nextBase), key("dec", "on", nextBase)];

// the digits, 0 to F; those the base does not have are disabled
const digitButtons = new Map();

// a key for each
for (const name of "0123456789ABCDEF") {
    digitButtons.set(name, typeKey(name, "digit"));
}

// the point, and % (both disabled in whole numbers)
const pointButton = typeKey(".", "digit");
const percentButton = typeKey("%", "operator");

/**
 * The key of a digit.
 */
function digit(name) {
    return digitButtons.get(name);
}

/**
 * The memory keys at the end of two rows: mc and m- above, mr and m+ under.
 */
function memoryKeys() {
    const clear = key("mc", "memory", memoryClear);
    const subtract = key("m-", "memory", () => {
        memoryChange(-1);
    });

    // mr and m+
    const recall = typeKey("mr", "memory", "M", "m");
    const add = key("m+", "memory", () => {
        memoryChange(1);
    });

    return { clear, subtract, recall, add };
}

// the memory keys of the scientific pad
const scientificMemory = memoryKeys();

// the scientific keys, on the left in dec
const scientific = new VBox({
    style: { flex: 5, gap: pt(6) },
    children: [
        row(
            secondButton,
            degreesButton,
            typeKey("exp", "function", "E"),
            typeKey("mod", "function", " mod "),
            typeKey("|x|", "function", "abs("),
        ),
        row(
            secondKeys[0].button,
            secondKeys[1].button,
            secondKeys[2].button,
            typeKey("π", "function"),
            typeKey("e", "function"),
        ),
        row(
            secondKeys[3].button,
            secondKeys[4].button,
            secondKeys[5].button,
            typeKey("x^y", "function", "^"),
            typeKey("1/x", "function", "^(−1)"),
        ),
        row(
            typeKey("sinh", "function", "sinh("),
            typeKey("cosh", "function", "cosh("),
            typeKey("tanh", "function", "tanh("),
            scientificMemory.clear,
            scientificMemory.subtract,
        ),
        row(
            baseButtons[0],
            typeKey("(", "function"),
            typeKey(")", "function"),
            scientificMemory.recall,
            scientificMemory.add,
        ),
    ],
});

// the memory keys of the programmer's pad
const programmerMemory = memoryKeys();

// the programmer's keys, on the left in hex and bin
const programmer = new VBox({
    style: { flex: 5, gap: pt(6) },
    hidden: true,
    children: [
        row(digit("A"), digit("B"), digit("C"), digit("D"), digit("E")),
        row(
            digit("F"),
            typeKey("and", "function", " and "),
            typeKey("or", "function", " or "),
            typeKey("xor", "function", " xor "),
            typeKey("not", "function", "not "),
        ),
        row(
            typeKey("nand", "function", " nand "),
            typeKey("nor", "function", " nor "),
            typeKey("<<", "function"),
            typeKey(">>", "function"),
            typeKey("mod", "function", " mod "),
        ),
        row(
            typeKey("rol", "function", " rol "),
            typeKey("ror", "function", " ror "),
            typeKey("|x|", "function", "abs("),
            programmerMemory.clear,
            programmerMemory.subtract,
        ),
        row(
            baseButtons[1],
            typeKey("(", "function"),
            typeKey(")", "function"),
            programmerMemory.recall,
            programmerMemory.add,
        ),
    ],
});

// the digits and the operators, on the right
const numbers = new VBox({
    style: { flex: 4, gap: pt(6) },
    children: [
        row(
            key("AC", "clear", clearAll),
            key("⌫", "clear", backspace),
            percentButton,
            typeKey("÷", "operator"),
        ),
        row(digit("7"), digit("8"), digit("9"), typeKey("×", "operator")),
        row(digit("4"), digit("5"), digit("6"), typeKey("−", "operator")),
        row(digit("1"), digit("2"), digit("3"), typeKey("+", "operator")),
        row(digit("0"), pointButton, typeKey("±", "digit", "−"), key("=", "equals", equals)),
    ],
});

// ### What the keys do ########################################################

/**
 * Adds a piece to the expression, written 'shown' in it. Right after "=",
 * an operator goes on from the answer (shown as its value, "25+", read as
 * Ans so that its digits beyond those shown are kept); anything else starts
 * a new expression.
 */
function type(piece, shown = piece) {
    if (state.shown !== null) {
        const answer = { typed: "Ans", shown: state.shown };
        const isOperator = OPERATORS.includes(piece);
        const isValid = state.shown !== "error";
        state.shown = null;

        // "not" applies to the answer ("not FF"): the expression is ready
        if (piece === "not " && isValid) {
            state.pieces = [{ typed: piece, shown }, answer];
            screen.invalidate();
            return;
        }

        // an operator goes on from the answer
        state.pieces = [];
        if (isOperator && isValid) {
            state.pieces.push(answer);
        }
    }

    // the piece added, the expression drawn again
    state.pieces.push({ typed: piece, shown });
    screen.invalidate();
}

/**
 * Keeps 'value' (a Number or a BigInt) as the answer, in both modes, and
 * shows it.
 */
function keepAnswer(value) {
    if (typeof value === "bigint") {
        state.integerAnswer = value;
        state.answer = Number(value);
    } else if (Number.isFinite(value)) {
        state.answer = value;
        state.integerAnswer = toInteger(value);
    }

    // the answer shown
    state.shownValue = value;
    state.shown = shownOf(value);
}

/**
 * "=": the result becomes the answer; "error" when the expression cannot be
 * read.
 */
function equals() {
    // nothing typed: nothing to compute
    if (state.pieces.length === 0) {
        return;
    }

    // its value as the answer; "error" when it cannot be read
    try {
        keepAnswer(valueOfTyped());
    } catch (error) {
        state.shown = "error";
        state.shownValue = null;
    }

    // drawn again
    screen.invalidate();
}

/**
 * m+ (sign 1) and m- (sign -1): the answer shown (after "="), else the value
 * of the expression typed, added to the memory or taken from it.
 */
function memoryChange(sign) {
    try {
        let value = state.answer;
        if (state.shown === null) {
            value = Number(valueOfTyped());
        }

        // added or taken away
        if (Number.isFinite(value)) {
            state.memory += sign * value;
        }
    } catch (error) {
        // the expression cannot be read: nothing to add
    }

    // drawn again
    screen.invalidate();
}

/**
 * mc: the memory cleared.
 */
function memoryClear() {
    state.memory = 0;
    screen.invalidate();
}

/**
 * AC: everything cleared but the answer and the memory.
 */
function clearAll() {
    state.pieces = [];
    state.shown = null;
    screen.invalidate();
}

/**
 * ⌫: the last piece taken away.
 */
function backspace() {
    state.shown = null;
    state.pieces.pop();
    screen.invalidate();
}

/**
 * 2nd: the inverse functions on the keys, or back.
 */
function toggleSecond() {
    state.second = !state.second;

    // the labels of the keys
    for (const entry of secondKeys) {
        if (state.second) {
            entry.button.text = entry.second.label;
        } else {
            entry.button.text = entry.first.label;
        }
    }

    // the 2nd key lit while on
    if (state.second) {
        secondButton.className = "key on";
    } else {
        secondButton.className = "key function";
    }

    // drawn again
    screen.invalidate();
}

/**
 * deg / rad.
 */
function toggleDegrees() {
    state.degrees = !state.degrees;
    if (state.degrees) {
        degreesButton.text = "deg";
    } else {
        degreesButton.text = "rad";
    }

    // drawn again
    screen.invalidate();
}

/**
 * The base after 'base': dec, hex, bin, then dec again.
 */
function baseAfter(base) {
    if (base === "dec") {
        return "hex";
    }

    // after hex, bin
    if (base === "hex") {
        return "bin";
    }

    // after bin, back to dec
    return "dec";
}

/**
 * dec -> hex -> bin -> dec: the keys of the mode shown, the digits the base
 * does not have disabled, the answer shown in the new base (an operator goes
 * on from it).
 */
function nextBase() {
    state.base = baseAfter(state.base);

    // the keys of the mode
    scientific.hidden = isProgrammer();
    programmer.hidden = !isProgrammer();

    // the key of the base shows the base
    for (const button of baseButtons) {
        button.text = state.base;
    }

    // the digits the base does not have, the point and % in whole numbers
    for (const [name, button] of digitButtons) {
        const digitValue = parseInt(name, 16);
        button.disabled = digitValue >= RADIX[state.base];
    }

    // no point and no % in whole numbers
    pointButton.disabled = isProgrammer();
    percentButton.disabled = isProgrammer();

    // the answer, in the new base
    state.pieces = [];
    if (isProgrammer()) {
        keepAnswer(state.integerAnswer);
    } else {
        keepAnswer(state.answer);
    }

    // drawn again
    screen.invalidate();
}

// ### The page ################################################################

ui.show(new VBox({
    style: { padding: pt(8), gap: pt(8) },
    children: [
        screen,
        new HBox({ style: { flex: 1, gap: pt(10) }, children: [scientific, programmer, numbers] }),
    ],
}));
