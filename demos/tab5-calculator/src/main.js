/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// A scientific and programmer's calculator on the M5Stack Tab5 (1280 x 720,
// landscape), made with stdlib/ui: the expression typed and its result above,
// the scientific keys (or the programmer's) on the left, the digits and
// operators on the right.
//   - the expression is a list of pieces, one per key ("sin(", "7", "×"):
//     ⌫ takes the last one away; it is read by a small parser of our own
//     (no eval on a device): + − × ÷ mod, ^ (right to left), unary −,
//     postfix % ², functions, π e Ans, numbers with an exponent (EXP),
//     a multiplication left out (2π, 3(4)), parentheses left open closed;
//   - its result is shown as it is typed, small; "=" makes it the answer
//     ("ans", the answer: the last result), large;
//   - 2nd turns sin cos tan into their inverses, ln log into e^x 10^x, √x
//     into x²;
//     deg / rad chooses the unit of the angles;
//   - m+ / m- add the result to a memory or take it from it, mr types it,
//     mc clears it;
//   - dec / hex / bin: the programmer's mode in hex and bin, whole numbers
//     on 64 bits in two's complement (BigInt, wrapped at each step), the
//     operators of C (and or xor not nand nor << >>, rotations rol ror,
//     |x|), the result
//     also shown in the other bases; the keys change with the mode, the
//     digits the base has not are disabled.
import { Display } from "stdlib/display";
import { Touch } from "stdlib/touch";
import { Ui, defaultTheme, Component, VBox, HBox, Button } from "stdlib/ui";
import keys40 from "./keys40.bin" with { type: "bytes" };
import small22 from "./small22.bin" with { type: "bytes" };
import result96 from "./result96.bin" with { type: "bytes" };

const lcd = new Display({ type: "builtin", backlight: 22, rotation: 90, commands: 4096 });
const touch = new Touch({ type: "gt911", port: 0, sda: 31, scl: 32, interrupt: 23, display: lcd });

// a size in points (1/160 inch), in pixels of this glass
const pt = points => Math.round(points * lcd.ppi / 160);

const FONT_KEYS = lcd.font(keys40);
const FONT_SMALL = lcd.font(small22);
const FONT_RESULT = lcd.font(result96, { tabularDigits: true });

const theme = defaultTheme({ fonts: { normal: FONT_KEYS, small: FONT_SMALL, title: FONT_KEYS } });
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
const ui = new Ui({ display: lcd, touch, theme });

// ### the parser ##############################################################

/** An error of the expression: shown as "error". */
class ExpressionError extends Error {}

// the functions of one argument, by their name in the expression
const FUNCTIONS = {
    "sin": x => Math.sin(toRadians(x)),
    "cos": x => Math.cos(toRadians(x)),
    "tan": x => Math.tan(toRadians(x)),
    "asin": x => fromRadians(Math.asin(x)),
    "acos": x => fromRadians(Math.acos(x)),
    "atan": x => fromRadians(Math.atan(x)),
    "ln": x => Math.log(x),
    "log": x => Math.log10(x),
    "√": x => Math.sqrt(x),
    "sinh": x => Math.sinh(x),
    "cosh": x => Math.cosh(x),
    "tanh": x => Math.tanh(x),
    "abs": x => Math.abs(x),
};

const state = {
    pieces: [],                     // the expression, one piece per key: { typed, shown }
    answer: 0,                      // Ans: the last result given by "="
    memory: 0,                      // m+ / m- add to it or take from it, mr types it
    shown: null,                    // the result "=" gave, while nothing is typed after it
    shownValue: null,               // its value (a Number or a BigInt); null: an error
    degrees: true,                  // the unit of the angles
    second: false,                  // 2nd: the inverse functions
    base: "dec",                    // "dec" (scientific), "hex" or "bin" (programmer's)
    integerAnswer: 0n,              // Ans in the programmer's mode (64 bits)
};

/** An angle of the expression in radians. */
function toRadians(angle) {
    return state.degrees ? angle * Math.PI / 180 : angle;
}

/** An angle in radians in the unit of the expression. */
function fromRadians(angle) {
    return state.degrees ? angle * 180 / Math.PI : angle;
}

/**
 * The tokens of an expression: { kind, value }, kind being "number",
 * "name" (a function, a constant, mod, Ans) or a symbol.
 */
function tokenize(text) {
    const tokens = [];
    let at = 0;

    while (at < text.length) {
        const char = text[at];

        // a number, maybe with an exponent (EXP gives "E")
        const isDigit = char >= "0" && char <= "9";
        if (isDigit || char === ".") {
            const match = /^(\d*\.?\d*)(E[−-]?\d+)?/.exec(text.slice(at));
            const written = match[0];
            const number = Number(written.replace("−", "-"));
            if (written === "." || Number.isNaN(number)) {
                throw new ExpressionError("bad number");
            }
            tokens.push({ kind: "number", value: number });
            at += written.length;
            continue;
        }

        // a name: letters, π, or the roots
        const name = /^(Ans|M|[a-z]+|π|√)/.exec(text.slice(at));
        if (name !== null) {
            tokens.push({ kind: "name", value: name[0] });
            at += name[0].length;
            continue;
        }

        // a symbol
        tokens.push({ kind: char, value: char });
        at++;
    }

    return tokens;
}

/**
 * The value of an expression, by recursive descent:
 *   sum      := product (('+' | '−') product)*
 *   product  := unary (('×' | '÷' | 'mod') unary | unary after a value: ×)*
 *   unary    := '−' unary | power
 *   power    := postfix ('^' unary)?           (right to left)
 *   postfix  := primary ('%' | '²')*
 *   primary  := number | π | e | Ans | function primary | '(' sum ')'?
 */
function evaluate(text) {
    const tokens = tokenize(text);
    let at = 0;

    const peek = () => tokens[at];
    const take = () => tokens[at++];
    const isName = (token, name) => token !== undefined && token.kind === "name" && token.value === name;

    /** True when the next token may begin a value: a multiplication left out. */
    const beginsValue = token => {
        if (token === undefined) {
            return false;
        }
        const isFunctionOrConstant = token.kind === "name" && token.value !== "mod";
        return token.kind === "number" || token.kind === "(" || isFunctionOrConstant;
    };

    const sum = () => {
        let value = product();
        while (peek()?.kind === "+" || peek()?.kind === "−") {
            const operator = take().kind;
            const right = product();
            value = operator === "+" ? value + right : value - right;
        }
        return value;
    };

    const product = () => {
        let value = unary();
        for (;;) {
            const token = peek();
            if (token?.kind === "×") {
                take();
                value *= unary();
            } else if (token?.kind === "÷") {
                take();
                value /= unary();
            } else if (isName(token, "mod")) {
                take();
                const right = unary();
                value = value - right * Math.floor(value / right);
            } else if (beginsValue(token)) {
                value *= unary();
            } else {
                return value;
            }
        }
    };

    const unary = () => {
        if (peek()?.kind === "−") {
            take();
            return -unary();
        }
        return power();
    };

    const power = () => {
        const base = postfix();
        if (peek()?.kind === "^") {
            take();
            return Math.pow(base, unary());
        }
        return base;
    };

    const postfix = () => {
        let value = primary();
        for (;;) {
            const kind = peek()?.kind;
            if (kind === "%") {
                value /= 100;
            } else if (kind === "²") {
                value *= value;
            } else {
                return value;
            }
            take();
        }
    };

    const primary = () => {
        const token = take();
        if (token === undefined) {
            throw new ExpressionError("incomplete");
        }

        // a number, a constant
        if (token.kind === "number") {
            return token.value;
        }
        if (isName(token, "π")) {
            return Math.PI;
        }
        if (isName(token, "e")) {
            return Math.E;
        }
        if (isName(token, "Ans")) {
            return state.answer;
        }
        if (isName(token, "M")) {
            return state.memory;
        }

        // a function of what follows (its parenthesis is in the expression)
        if (token.kind === "name" && token.value in FUNCTIONS) {
            return FUNCTIONS[token.value](power());
        }

        // parentheses; left open at the end: closed
        if (token.kind === "(") {
            const value = sum();
            if (peek()?.kind === ")") {
                take();
            } else if (peek() !== undefined) {
                throw new ExpressionError("parenthesis");
            }
            return value;
        }

        throw new ExpressionError(`unexpected ${token.value}`);
    };

    const value = sum();
    if (at < tokens.length) {
        throw new ExpressionError("unexpected end");
    }
    return value;
}

/**
 * A result as shown: 12 significant digits at most, in scientific form
 * when very large or very small; "∞"; "error" for no number.
 */
function format(value) {
    if (Number.isNaN(value)) {
        return "error";
    }
    if (!Number.isFinite(value)) {
        return value > 0 ? "∞" : "-∞";
    }

    const size = Math.abs(value);
    const isScientific = size >= 1e12 || (size !== 0 && size < 1e-9);
    if (isScientific) {
        const [mantissa, exponent] = value.toExponential(8).split("e");
        return `${Number(mantissa)}e${exponent}`;
    }
    return String(Number(value.toPrecision(12)));
}

// ### the programmer's mode: whole numbers on 64 bits ##########################

const BITS = 64;
const RADIX = { dec: 10, hex: 16, bin: 2 };
const SPAN = 1n << 64n;             // 2^64
const HALF = 1n << 63n;             // the first value of 64 bits that is negative signed

// BigInt.asUintN(64, x) gave x itself for a negative x before the engine
// change AA of qjsx (2026-12-07): the two below wrap by hand, so that the
// demo is right on a firmware older than it.

/** The 64 bits of a whole number, as an unsigned value (0 to 2^64 - 1). */
function unsigned(value) {
    const rest = value % SPAN;
    return rest < 0n ? rest + SPAN : rest;
}

/** A whole number wrapped to 64 bits, signed (two's complement). */
function wrap(value) {
    const bits = unsigned(value);
    return bits >= HALF ? bits - SPAN : bits;
}

/** A Number as a whole number of 64 bits (its fraction cut); 0 for no number. */
function toInteger(value) {
    return Number.isFinite(value) ? wrap(BigInt(Math.trunc(value))) : 0n;
}

/** 'value' turned left by 'count' bits on 64 bits (right when negative). */
function rotate(value, count) {
    const by = BigInt(((Number(count % 64n) % 64) + 64) % 64);
    const bits = unsigned(value);
    const turned = (bits << by) | (bits >> (BigInt(BITS) - by));
    return wrap(turned);
}

/**
 * The tokens of an expression of the programmer's mode: numbers in base
 * 'radix' (16: digits and A-F; 2: 0 and 1), names, << >>, symbols.
 */
function tokenizeInteger(text, radix) {
    const tokens = [];
    const digits = radix === 16 ? /^[0-9A-F]+/ : /^[01]+/;
    const prefix = radix === 16 ? "0x" : "0b";
    let at = 0;

    while (at < text.length) {
        const rest = text.slice(at);

        // spaces around the names
        if (rest[0] === " ") {
            at++;
            continue;
        }

        // a name, or a shift (before the numbers: "Ans" begins with the
        // hex digit A)
        const name = /^(Ans|M|nand|nor|and|or|xor|not|mod|rol|ror|abs|<<|>>)/.exec(rest);
        if (name !== null) {
            tokens.push({ kind: name[0], value: name[0] });
            at += name[0].length;
            continue;
        }

        // a number
        const number = digits.exec(rest);
        if (number !== null) {
            tokens.push({ kind: "number", value: wrap(BigInt(prefix + number[0])) });
            at += number[0].length;
            continue;
        }

        // a symbol; anything else is not of this base (a 2 in binary...)
        if ("+−×÷()".includes(rest[0])) {
            tokens.push({ kind: rest[0], value: rest[0] });
            at++;
            continue;
        }
        throw new ExpressionError(`not in base ${radix}: ${rest[0]}`);
    }

    return tokens;
}

/**
 * The value (BigInt, 64 bits) of an expression of the programmer's mode,
 * by recursive descent, the precedences of C:
 *   or      := xor (('or' | 'nor') xor)*
 *   xor     := and ('xor' and)*
 *   and     := shift (('and' | 'nand') shift)*
 *   shift   := sum (('<<' | '>>' | 'rol' | 'ror') sum)*
 *   sum     := product (('+' | '−') product)*
 *   product := unary (('×' | '÷' | 'mod') unary)*
 *   unary   := ('−' | 'not') unary | primary
 *   primary := number | Ans | M | 'abs' primary | '(' or ')'?
 * Each step wrapped to 64 bits; ÷ cuts toward 0; >> keeps the sign.
 */
function evaluateInteger(text, radix) {
    const tokens = tokenizeInteger(text, radix);
    let at = 0;
    const peek = () => tokens[at]?.kind;
    const take = () => tokens[at++];

    /** A level of binary operators: 'operate' for each of 'kinds', over 'next'. */
    const level = (kinds, next, operate) => () => {
        let value = next();
        while (kinds.includes(peek())) {
            const kind = take().kind;
            value = wrap(operate(kind, value, next()));
        }
        return value;
    };

    const primary = () => {
        const token = take();
        if (token === undefined) {
            throw new ExpressionError("incomplete");
        }
        if (token.kind === "number") {
            return token.value;
        }
        if (token.kind === "Ans") {
            return state.integerAnswer;
        }
        if (token.kind === "M") {
            return toInteger(state.memory);
        }
        if (token.kind === "abs") {
            const value = primary();
            return wrap(value < 0n ? -value : value);
        }
        if (token.kind === "(") {
            const value = or();
            if (peek() === ")") {
                take();
            } else if (peek() !== undefined) {
                throw new ExpressionError("parenthesis");
            }
            return value;
        }
        throw new ExpressionError(`unexpected ${token.value}`);
    };

    const unary = () => {
        if (peek() === "−") {
            take();
            return wrap(-unary());
        }
        if (peek() === "not") {
            take();
            return wrap(~unary());
        }
        return primary();
    };

    const product = level(["×", "÷", "mod"], unary, (kind, a, b) => {
        if (kind === "×") {
            return a * b;
        }
        if (b === 0n) {
            throw new ExpressionError("division by zero");
        }
        return kind === "÷" ? a / b : a % b;
    });
    const sum = level(["+", "−"], product, (kind, a, b) => (kind === "+" ? a + b : a - b));
    const shift = level(["<<", ">>", "rol", "ror"], sum, (kind, a, b) => {
        if (kind === "rol" || kind === "ror") {
            return rotate(a, kind === "rol" ? b : -b);
        }
        const by = b < 0n ? 0n : (b > 64n ? 64n : b);
        return kind === "<<" ? a << by : a >> by;
    });
    const and = level(["and", "nand"], shift, (kind, a, b) => (kind === "and" ? a & b : ~(a & b)));
    const xor = level(["xor"], and, (kind, a, b) => a ^ b);
    const or = level(["or", "nor"], xor, (kind, a, b) => (kind === "or" ? a | b : ~(a | b)));

    const value = or();
    if (at < tokens.length) {
        throw new ExpressionError("unexpected end");
    }
    return value;
}

/**
 * A whole number of 64 bits as shown in 'base': decimal signed; hex and bin
 * its 64 bits (no leading zeros), in groups of 4 digits.
 */
function formatInteger(value, base) {
    if (base === "dec") {
        return value.toString();
    }
    const digits = unsigned(value).toString(RADIX[base]).toUpperCase();
    const groups = [];
    for (let end = digits.length; end > 0; end -= 4) {
        groups.unshift(digits.slice(Math.max(0, end - 4), end));
    }
    return groups.join(" ");
}

// ### the expression in the mode ##############################################

/** The value of the expression typed: a Number (dec) or a BigInt (hex, bin). */
function valueOfTyped() {
    if (state.base === "dec") {
        return evaluate(typed());
    }
    return evaluateInteger(typed(), RADIX[state.base]);
}

/** A value as shown in the mode. */
function shownOf(value) {
    return state.base === "dec" ? format(value) : formatInteger(value, state.base);
}

/** The value of the expression typed, or null when there is none yet. */
function previewValue() {
    if (state.pieces.length === 0) {
        return null;
    }
    try {
        return valueOfTyped();
    } catch (error) {
        return null;
    }
}

// ### the screen of the calculator ############################################

/** The largest of 'fonts' (largest first) in which 'text' fits in 'width'. */
function fitting(display, text, fonts, width) {
    for (const font of fonts) {
        if (display.textWidth(text, font) <= width) {
            return font;
        }
    }
    return fonts[fonts.length - 1];
}

/**
 * The expression on its line (the end shown when too long), the result
 * under it (large after "="), the modes in the corner; in the programmer's
 * mode, the value in the other bases on the right of the modes.
 */
class Screen extends Component {
    draw(ctx) {
        super.draw(ctx);
        const display = ctx.display;
        const box = this._inner;
        const right = box.x + box.width;
        const isProgrammer = state.base !== "dec";

        // the modes
        const memory = state.memory !== 0 ? "   m" : "";
        const second = state.second ? "   2nd" : "";
        const modes = isProgrammer ? `${state.base}   64-bit${memory}` : `${state.degrees ? "deg" : "rad"}${second}${memory}`;
        display.text(box.x, box.y, modes, FONT_SMALL, 0x7dd3fc);

        // the programmer's mode: the value in the other bases (not bin: too wide)
        const value = state.shown !== null ? state.shownValue : previewValue();
        if (isProgrammer && typeof value === "bigint") {
            const others = ["dec", "hex"].filter(base => base !== state.base);
            const text = others.map(base => `${base} ${formatInteger(value, base)}`).join("     ");
            const width = display.textWidth(text, FONT_SMALL);
            display.text(right - width, box.y, text, FONT_SMALL, 0x8b9bb0);
        }

        // the expression, its end at the right (cut on the left when too long)
        const expression = state.pieces.map(piece => piece.shown).join("");
        const expressionColor = state.shown === null ? 0xe6edf3 : 0x8b9bb0;
        const expressionY = box.y + pt(16);
        const expressionWidth = display.textWidth(expression, FONT_KEYS);
        display.text(right - expressionWidth, expressionY, expression, FONT_KEYS, expressionColor);

        // the result: the answer, large (smaller when too wide: 64 bits in
        // binary); else the preview, smaller and muted
        if (state.shown !== null) {
            const font = fitting(display, state.shown, [FONT_RESULT, FONT_KEYS, FONT_SMALL], box.width);
            const width = display.textWidth(state.shown, font);
            display.text(right - width, box.y + box.height - font.lineHeight, state.shown, font, 0xffffff);
            return;
        }

        if (value !== null) {
            const text = `= ${shownOf(value)}`;
            const font = fitting(display, text, [FONT_KEYS, FONT_SMALL], box.width);
            const width = display.textWidth(text, font);
            display.text(right - width, box.y + box.height - font.lineHeight, text, font, 0x8b9bb0);
        }
    }
}

// ### the keys ################################################################

/** The expression as the parser reads it. */
function typed() {
    return state.pieces.map(piece => piece.typed).join("");
}

// the pieces that go on from the answer after "="
const OPERATORS = ["+", "−", "×", "÷", "^", " mod ", "%", "²", " and ", " or ", " xor ", " nand ", " nor ", "<<", ">>", " rol ", " ror "];

/**
 * Adds a piece to the expression (after a result: a new expression). After
 * "=", an operator goes on from the answer: shown as its value ("25+"), read
 * as Ans (its digits beyond those shown kept). 'shown': how the piece is
 * written in the expression.
 */
function type(piece, shown = piece) {
    if (state.shown !== null) {
        const answer = { typed: "Ans", shown: state.shown };
        const isOperator = OPERATORS.includes(piece);
        const isValid = state.shown !== "error";
        state.shown = null;

        // "not" applies to the answer: "not FF"
        if (piece === "not " && isValid) {
            state.pieces = [{ typed: piece, shown }, answer];
            screen.invalidate();
            return;
        }
        state.pieces = isOperator && isValid ? [answer] : [];
    }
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
    state.shownValue = value;
    state.shown = shownOf(value);
}

/** "=": the result becomes the answer. */
function equals() {
    if (state.pieces.length === 0) {
        return;
    }
    try {
        keepAnswer(valueOfTyped());
    } catch (error) {
        state.shown = "error";
        state.shownValue = null;
    }
    screen.invalidate();
}

/**
 * m+ (sign 1) and m- (sign -1): the result shown (after "="), else the
 * value of the expression typed, added to the memory or taken from it.
 */
function memoryChange(sign) {
    try {
        const value = state.shown !== null ? state.answer : Number(valueOfTyped());
        if (Number.isFinite(value)) {
            state.memory += sign * value;
        }
    } catch (error) {
        // nothing to add
    }
    screen.invalidate();
}

/** mc: the memory cleared. */
function memoryClear() {
    state.memory = 0;
    screen.invalidate();
}

/** AC: everything cleared but the answer and the memory. */
function clearAll() {
    state.pieces = [];
    state.shown = null;
    screen.invalidate();
}

/** ⌫: the last piece taken away. */
function backspace() {
    state.shown = null;
    state.pieces.pop();
    screen.invalidate();
}

/** 2nd: the inverse functions on the keys, or back. */
function toggleSecond() {
    state.second = !state.second;
    for (const key of secondKeys) {
        key.button.text = state.second ? key.second[0] : key.first[0];
    }
    secondButton.className = state.second ? "key on" : "key function";
    screen.invalidate();
}

/** deg / rad. */
function toggleDegrees() {
    state.degrees = !state.degrees;
    degreesButton.text = state.degrees ? "deg" : "rad";
    screen.invalidate();
}

/**
 * dec -> hex -> bin -> dec: the keys of the mode shown, the digits the base
 * has not disabled, the answer shown in the new base (an operator goes on
 * from it).
 */
function nextBase() {
    state.base = { dec: "hex", hex: "bin", bin: "dec" }[state.base];
    const isProgrammer = state.base !== "dec";

    // the keys
    scientific.hidden = isProgrammer;
    programmer.hidden = !isProgrammer;
    for (const button of baseButtons) {
        button.text = state.base;
    }
    for (const [name, button] of digitButtons) {
        button.disabled = parseInt(name, 16) >= RADIX[state.base];
    }
    pointButton.disabled = isProgrammer;
    percentButton.disabled = isProgrammer;

    // the answer, in the new base
    state.pieces = [];
    keepAnswer(isProgrammer ? state.integerAnswer : state.answer);
    screen.invalidate();
}

/** A key: its text, its look, what it does. */
function key(text, kind, action) {
    return new Button({ text, className: `key ${kind}`, onClick: action });
}

/** A key that types a piece ('shown' in the expression: the piece itself by default). */
function typeKey(text, kind, piece = text, shown = piece) {
    return key(text, kind, () => type(piece, shown));
}

// the keys 2nd changes: [label, piece] without and with 2nd
const secondKeys = [
    { first: ["sin", "sin("], second: ["sin⁻¹", "asin("] },
    { first: ["cos", "cos("], second: ["cos⁻¹", "acos("] },
    { first: ["tan", "tan("], second: ["tan⁻¹", "atan("] },
    { first: ["ln", "ln("], second: ["eˣ", "e^("] },
    { first: ["log", "log("], second: ["10ˣ", "10^("] },
    { first: ["√x", "√("], second: ["x²", "²"] },
];
for (const entry of secondKeys) {
    entry.button = key(entry.first[0], "function", () => type(state.second ? entry.second[1] : entry.first[1]));
}
const secondButton = key("2nd", "function", toggleSecond);

// mr types the memory
const recallButton = typeKey("mr", "memory", "M", "m");
const degreesButton = key("deg", "function", toggleDegrees);

// the key of the base, on both pads
const baseButtons = [key("dec", "on", nextBase), key("dec", "on", nextBase)];

// the digits, disabled when the base has not them
const digitButtons = new Map();
for (const digit of "0123456789ABCDEF") {
    digitButtons.set(digit, typeKey(digit, "digit"));
}
const pointButton = typeKey(".", "digit");
const percentButton = typeKey("%", "operator");

/** A row of keys. */
function row(...keys) {
    return new HBox({ style: { flex: 1, gap: pt(6) }, children: keys });
}

const scientific = new VBox({
    style: { flex: 5, gap: pt(6) },
    children: [
        row(secondButton, degreesButton, typeKey("exp", "function", "E"), typeKey("mod", "function", " mod "), typeKey("|x|", "function", "abs(")),
        row(secondKeys[0].button, secondKeys[1].button, secondKeys[2].button, typeKey("π", "function"), typeKey("e", "function")),
        row(secondKeys[3].button, secondKeys[4].button, secondKeys[5].button, typeKey("x^y", "function", "^"), typeKey("1/x", "function", "^(−1)")),
        row(typeKey("sinh", "function", "sinh("), typeKey("cosh", "function", "cosh("), typeKey("tanh", "function", "tanh("), key("mc", "memory", memoryClear), key("m-", "memory", () => memoryChange(-1))),
        row(baseButtons[0], typeKey("(", "function"), typeKey(")", "function"), recallButton, key("m+", "memory", () => memoryChange(1))),
    ],
});

// the programmer's keys, shown in hex and bin
const digit = name => digitButtons.get(name);
const programmer = new VBox({
    style: { flex: 5, gap: pt(6) },
    children: [
        row(digit("A"), digit("B"), digit("C"), digit("D"), digit("E")),
        row(digit("F"), typeKey("and", "function", " and "), typeKey("or", "function", " or "), typeKey("xor", "function", " xor "), typeKey("not", "function", "not ")),
        row(typeKey("nand", "function", " nand "), typeKey("nor", "function", " nor "), typeKey("<<", "function"), typeKey(">>", "function"), typeKey("mod", "function", " mod ")),
        row(typeKey("rol", "function", " rol "), typeKey("ror", "function", " ror "), typeKey("|x|", "function", "abs("), key("mc", "memory", memoryClear), key("m-", "memory", () => memoryChange(-1))),
        row(baseButtons[1], typeKey("(", "function"), typeKey(")", "function"), typeKey("mr", "memory", "M", "m"), key("m+", "memory", () => memoryChange(1))),
    ],
});
programmer.hidden = true;

const numbers = new VBox({
    style: { flex: 4, gap: pt(6) },
    children: [
        row(key("AC", "clear", clearAll), key("⌫", "clear", backspace), percentButton, typeKey("÷", "operator")),
        row(digit("7"), digit("8"), digit("9"), typeKey("×", "operator")),
        row(digit("4"), digit("5"), digit("6"), typeKey("−", "operator")),
        row(digit("1"), digit("2"), digit("3"), typeKey("+", "operator")),
        row(digit("0"), pointButton, typeKey("±", "digit", "−"), key("=", "equals", equals)),
    ],
});

// ### the page ################################################################

const screen = new Screen({
    style: { height: pt(110), backgroundColor: 0x0b0f14, borderRadius: pt(10), padding: [pt(8), pt(14)] },
});

ui.show(new VBox({
    style: { padding: pt(8), gap: pt(8) },
    children: [
        screen,
        new HBox({ style: { flex: 1, gap: pt(10) }, children: [scientific, programmer, numbers] }),
    ],
}));
