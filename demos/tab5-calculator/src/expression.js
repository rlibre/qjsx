/*          _
 *  __ _   (_)  ___ __ __    qjsx - JavaScript for devices
 * / _` |  | | (_-< \ \ /    Author: Etienne Cochard + Opus 5.5
 * \__, | _/ | /__/ /_\_\    Copyright (c) 2026 R-LIBRE INGENIERIE
 *    |_| |__/               SPDX-License-Identifier: MIT (see LICENSE)
 */

// The calculations of the calculator, without the screen: the value of an
// expression as typed on the keys, and how a result is written. A device has
// no eval(), so each expression is read by a small parser of its own.
//
// Two kinds of expressions:
//   - scientific: numbers (Number), + − × ÷ mod, ^ (right to left), a unary
//     −, % and ² after a value, functions (sin, ln, √...), π, e, Ans, M,
//     numbers with an exponent ("1.5E−3"), a multiplication left out (2π,
//     3(4)), parentheses left open at the end closed;
//   - programmer's: whole numbers of 64 bits in two's complement (BigInt,
//     wrapped at each step), written in hex or binary, with the operators
//     of C (and or xor not nand nor << >>), the rotations rol and ror, abs,
//     Ans, M.

/**
 * An error in the expression: the calculator shows "error".
 */
export class ExpressionError extends Error {}

// ### Constants ###############################################################

// scientific expressions
// the functions of one argument, by their name in the expression
const FUNCTION_NAMES = [
    "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh",
    "ln", "log", "√", "abs",
];

// how a result is written
const SIGNIFICANT_DIGITS = 12;      // digits of a result shown
const SCIENTIFIC_ABOVE = 1e12;      // a result this large or more is shown as 1.5e12
const SCIENTIFIC_BELOW = 1e-9;      // ... and this small or less (but not 0)
const MANTISSA_DIGITS = 8;          // digits after the point of such a result

// programmer's expressions: whole numbers of 64 bits
const BITS = 64;                    // the size of the whole numbers

// the base of each mode of the calculator
export const RADIX = { dec: 10, hex: 16, bin: 2 };

// the names of the programmer's mode, and the shifts; tried before the
// numbers, because "Ans" begins with the hex digit A
const INTEGER_NAMES = /^(Ans|M|nand|nor|and|or|xor|not|mod|rol|ror|abs|<<|>>)/;

// the symbols of the programmer's mode
const INTEGER_SYMBOLS = "+−×÷()";

// ### Scientific expressions ##################################################

/**
 * The tokens of a scientific expression: { kind, value }, kind being
 * "number" (value: the Number), "name" (a function, a constant, mod, Ans,
 * M) or the symbol itself (+ − × ÷ ^ % ² ( )).
 */
function tokenize(text) {
    const tokens = [];
    let at = 0;

    // one token at a time
    while (at < text.length) {
        const char = text[at];
        const rest = text.slice(at);

        // a number, maybe with an exponent (the EXP key types "E"): digits,
        // a point, digits, then E and maybe a minus sign and digits
        const isDigit = char >= "0" && char <= "9";
        if (isDigit || char === ".") {
            const written = /^(\d*\.?\d*)(E[−-]?\d+)?/.exec(rest)[0];
            const number = Number(written.replace("−", "-"));
            if (written === "." || Number.isNaN(number)) {
                throw new ExpressionError("bad number");
            }

            // the number
            tokens.push({ kind: "number", value: number });
            at += written.length;
            continue;
        }

        // a name: Ans, M, letters, π or √
        const name = /^(Ans|M|[a-z]+|π|√)/.exec(rest);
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
 * Reads a scientific expression by recursive descent, one method per level
 * of priority, the weakest first:
 *   sum      := product (('+' | '−') product)*
 *   product  := unary (('×' | '÷' | 'mod') unary | a value right after: ×)*
 *   unary    := '−' unary | power
 *   power    := postfix ('^' unary)?           (right to left)
 *   postfix  := primary ('%' | '²')*
 *   primary  := number | π | e | Ans | M | function power | '(' sum ')'?
 */
class ScientificParser {
    #tokens;                        // the tokens of the expression
    #at = 0;                        // the index of the next token
    #values;                        // { degrees, answer, memory }

    /**
     * A parser of 'text'. 'values': the unit of the angles (degrees: true or
     * false) and the values of Ans and M.
     */
    constructor(text, values) {
        this.#tokens = tokenize(text);
        this.#values = values;
    }

    /**
     * The value of the whole expression.
     */
    value() {
        const value = this.#sum();
        if (this.#at < this.#tokens.length) {
            throw new ExpressionError("unexpected end");
        }

        return value;
    }

    /**
     * The next token, left in place; undefined at the end.
     */
    #peek() {
        return this.#tokens[this.#at];
    }

    /**
     * The kind of the next token; undefined at the end.
     */
    #peekKind() {
        // at the end: no kind
        const token = this.#peek();
        if (token === undefined) {
            return undefined;
        }

        return token.kind;
    }

    /**
     * The next token, taken.
     */
    #take() {
        const token = this.#tokens[this.#at];
        this.#at++;
        return token;
    }

    /**
     * True when 'token' is the name 'name'.
     */
    #isName(token, name) {
        return token !== undefined && token.kind === "name" && token.value === name;
    }

    /**
     * True when 'token' may begin a value: then a multiplication was left
     * out (2π, 3(4)).
     */
    #beginsValue(token) {
        // at the end: nothing follows
        if (token === undefined) {
            return false;
        }

        // a number, a parenthesis, a function or a constant (not mod, an operator)
        const isFunctionOrConstant = token.kind === "name" && token.value !== "mod";
        return token.kind === "number" || token.kind === "(" || isFunctionOrConstant;
    }

    /**
     * sum := product (('+' | '−') product)*
     */
    #sum() {
        let value = this.#product();

        // each + or − and the product after it
        while (this.#peekKind() === "+" || this.#peekKind() === "−") {
            const operator = this.#take().kind;
            const right = this.#product();
            if (operator === "+") {
                value = value + right;
            } else {
                value = value - right;
            }
        }

        return value;
    }

    /**
     * product := unary (('×' | '÷' | 'mod') unary | a value right after)*
     */
    #product() {
        let value = this.#unary();

        // each ×, ÷ or mod and the value after it
        for (;;) {
            const token = this.#peek();
            const kind = this.#peekKind();
            if (kind === "×") {
                this.#take();
                value = value * this.#unary();
            } else if (kind === "÷") {
                this.#take();
                value = value / this.#unary();
            } else if (this.#isName(token, "mod")) {
                // the remainder has the sign of the divisor, as on a calculator
                this.#take();
                const right = this.#unary();
                value = value - right * Math.floor(value / right);
            } else if (this.#beginsValue(token)) {
                value = value * this.#unary();
            } else {
                // no more factor: the product is complete
                return value;
            }
        }
    }

    /**
     * unary := '−' unary | power
     */
    #unary() {
        if (this.#peekKind() === "−") {
            this.#take();
            return -this.#unary();
        }

        return this.#power();
    }

    /**
     * power := postfix ('^' unary)?  (2^3^2 is 2^9)
     */
    #power() {
        const base = this.#postfix();
        if (this.#peekKind() === "^") {
            this.#take();
            return Math.pow(base, this.#unary());
        }

        return base;
    }

    /**
     * postfix := primary ('%' | '²')*
     */
    #postfix() {
        let value = this.#primary();

        // each % or ² after the value
        for (;;) {
            const kind = this.#peekKind();
            if (kind === "%") {
                value = value / 100;
            } else if (kind === "²") {
                value = value * value;
            } else {
                // no more % or ²: the value is complete
                return value;
            }

            // the % or ² read
            this.#take();
        }
    }

    /**
     * primary := number | π | e | Ans | M | function power | '(' sum ')'?
     */
    #primary() {
        const token = this.#take();
        if (token === undefined) {
            throw new ExpressionError("incomplete");
        }

        // a number: its value
        if (token.kind === "number") {
            return token.value;
        }

        // π
        if (this.#isName(token, "π")) {
            return Math.PI;
        }

        // e
        if (this.#isName(token, "e")) {
            return Math.E;
        }

        // Ans: the last answer
        if (this.#isName(token, "Ans")) {
            return this.#values.answer;
        }

        // M: the memory
        if (this.#isName(token, "M")) {
            return this.#values.memory;
        }

        // a function of what follows (its parenthesis is in the expression)
        const isFunction = token.kind === "name" && FUNCTION_NAMES.includes(token.value);
        if (isFunction) {
            return this.#call(token.value, this.#power());
        }

        // parentheses: their value; left open at the end: closed
        if (token.kind === "(") {
            const value = this.#sum();
            if (this.#peekKind() === ")") {
                this.#take();
            } else if (this.#peek() !== undefined) {
                throw new ExpressionError("parenthesis");
            }

            return value;
        }

        // anything else cannot begin a value
        throw new ExpressionError(`unexpected ${token.value}`);
    }

    /**
     * An angle of the expression in radians.
     */
    #toRadians(angle) {
        // in degrees: converted
        if (this.#values.degrees) {
            return angle * Math.PI / 180;
        }

        // in radians already
        return angle;
    }

    /**
     * An angle in radians in the unit of the expression.
     */
    #fromRadians(angle) {
        // in degrees: converted
        if (this.#values.degrees) {
            return angle * 180 / Math.PI;
        }

        // in radians: as it is
        return angle;
    }

    /**
     * The function 'name' of 'x'.
     */
    #call(name, x) {
        switch (name) {
            case "sin": {
                return Math.sin(this.#toRadians(x));
            }
            case "cos": {
                return Math.cos(this.#toRadians(x));
            }
            case "tan": {
                return Math.tan(this.#toRadians(x));
            }
            case "asin": {
                return this.#fromRadians(Math.asin(x));
            }
            case "acos": {
                return this.#fromRadians(Math.acos(x));
            }
            case "atan": {
                return this.#fromRadians(Math.atan(x));
            }
            case "ln": {
                return Math.log(x);
            }
            case "log": {
                return Math.log10(x);
            }
            case "√": {
                return Math.sqrt(x);
            }
            case "sinh": {
                return Math.sinh(x);
            }
            case "cosh": {
                return Math.cosh(x);
            }
            case "tanh": {
                return Math.tanh(x);
            }
            default: {
                return Math.abs(x);
            }
        }
    }
}

/**
 * The value (a Number) of a scientific expression. 'values': { degrees,
 * answer, memory }. Throws an ExpressionError when it cannot be read.
 */
export function evaluate(text, values) {
    const parser = new ScientificParser(text, values);
    return parser.value();
}

/**
 * A result as shown: 12 significant digits at most, in scientific form when
 * very large or very small; "∞"; "error" when it is not a number.
 */
export function format(value) {
    // not a number (0 ÷ 0, √−1...)
    if (Number.isNaN(value)) {
        return "error";
    }

    // infinite (1 ÷ 0...)
    if (value === Infinity) {
        return "∞";
    }

    // minus infinity
    if (value === -Infinity) {
        return "-∞";
    }

    // very large or very small: 1.5e12
    const size = Math.abs(value);
    const isScientific = size >= SCIENTIFIC_ABOVE || (size !== 0 && size < SCIENTIFIC_BELOW);
    if (isScientific) {
        const [mantissa, exponent] = value.toExponential(MANTISSA_DIGITS).split("e");
        return `${Number(mantissa)}e${exponent}`;
    }

    // Number() drops the zeros toPrecision() leaves at the end
    return String(Number(value.toPrecision(SIGNIFICANT_DIGITS)));
}

// ### Programmer's expressions: whole numbers of 64 bits ######################

/**
 * A whole number wrapped to 64 bits, signed (two's complement).
 */
function wrap(value) {
    return BigInt.asIntN(BITS, value);
}

/**
 * The 64 bits of a whole number, as an unsigned value (0 to 2^64 - 1).
 */
function unsigned(value) {
    return BigInt.asUintN(BITS, value);
}

/**
 * A Number as a whole number of 64 bits, its fraction cut; 0 when it is not
 * a finite number.
 */
export function toInteger(value) {
    // not a finite number: 0
    if (!Number.isFinite(value)) {
        return 0n;
    }

    return wrap(BigInt(Math.trunc(value)));
}

/**
 * 'value' turned left by 'count' bits on 64 bits (right when 'count' is
 * negative): the bits pushed out on one side come back on the other.
 */
function rotate(value, count) {
    // the turn, between 0 and 63 bits to the left
    let by = Number(count % 64n);
    if (by < 0) {
        by += BITS;
    }

    // the bits moved left, and those that went out on the left back on the right
    const bits = unsigned(value);
    const movedLeft = unsigned(bits << BigInt(by));
    const cameBack = bits >> BigInt(BITS - by);
    return wrap(movedLeft | cameBack);
}

/**
 * 'value' shifted by 'count' bits ("<<" or ">>"); the count is kept between
 * 0 and 64; >> keeps the sign.
 */
function shift(value, operator, count) {
    let by = count;
    if (by < 0n) {
        by = 0n;
    }

    // more than 64 bits: as 64
    if (by > 64n) {
        by = 64n;
    }

    // to the left; else to the right, the sign kept
    if (operator === "<<") {
        return value << by;
    }

    return value >> by;
}

/**
 * The tokens of a programmer's expression: numbers (value: a BigInt) in base
 * 'radix' (16: digits and A-F; 2: 0 and 1), names, << >>, symbols. Spaces
 * are skipped. A character the base does not have is an error.
 */
function tokenizeInteger(text, radix) {
    const tokens = [];
    let digits = /^[01]+/;
    let prefix = "0b";
    if (radix === 16) {
        digits = /^[0-9A-F]+/;
        prefix = "0x";
    }

    // from the first character
    let at = 0;

    // one token at a time
    while (at < text.length) {
        const rest = text.slice(at);

        // the spaces around the names
        if (rest[0] === " ") {
            at++;
            continue;
        }

        // a name, or a shift
        const name = INTEGER_NAMES.exec(rest);
        if (name !== null) {
            tokens.push({ kind: name[0], value: name[0] });
            at += name[0].length;
            continue;
        }

        // a number, read by BigInt with its prefix ("0x1F")
        const number = digits.exec(rest);
        if (number !== null) {
            tokens.push({ kind: "number", value: wrap(BigInt(prefix + number[0])) });
            at += number[0].length;
            continue;
        }

        // a symbol; anything else is not of this base (a 2 in binary...)
        if (INTEGER_SYMBOLS.includes(rest[0])) {
            tokens.push({ kind: rest[0], value: rest[0] });
            at++;
            continue;
        }

        // anything else is not of this base
        throw new ExpressionError(`not in base ${radix}: ${rest[0]}`);
    }

    return tokens;
}

/**
 * Reads a programmer's expression by recursive descent, the priorities of
 * C, one method per level, the weakest first:
 *   or      := xor (('or' | 'nor') xor)*
 *   xor     := and ('xor' and)*
 *   and     := shift (('and' | 'nand') shift)*
 *   shift   := sum (('<<' | '>>' | 'rol' | 'ror') sum)*
 *   sum     := product (('+' | '−') product)*
 *   product := unary (('×' | '÷' | 'mod') unary)*
 *   unary   := ('−' | 'not') unary | primary
 *   primary := number | Ans | M | 'abs' primary | '(' or ')'?
 * Each step is wrapped to 64 bits; ÷ cuts toward 0.
 */
class IntegerParser {
    #tokens;                        // the tokens of the expression
    #at = 0;                        // the index of the next token
    #values;                        // { answer (BigInt), memory (Number) }

    /**
     * A parser of 'text' written in base 'radix'. 'values': the values of
     * Ans (a BigInt) and M (a Number).
     */
    constructor(text, radix, values) {
        this.#tokens = tokenizeInteger(text, radix);
        this.#values = values;
    }

    /**
     * The value of the whole expression.
     */
    value() {
        const value = this.#or();
        if (this.#at < this.#tokens.length) {
            throw new ExpressionError("unexpected end");
        }

        return value;
    }

    /**
     * The kind of the next token; undefined at the end.
     */
    #peekKind() {
        // at the end: no kind
        const token = this.#tokens[this.#at];
        if (token === undefined) {
            return undefined;
        }

        return token.kind;
    }

    /**
     * The next token, taken.
     */
    #take() {
        const token = this.#tokens[this.#at];
        this.#at++;
        return token;
    }

    /**
     * or := xor (('or' | 'nor') xor)*
     */
    #or() {
        let value = this.#xor();

        // each or / nor and the value after it
        while (this.#peekKind() === "or" || this.#peekKind() === "nor") {
            const operator = this.#take().kind;
            const right = this.#xor();
            if (operator === "or") {
                value = wrap(value | right);
            } else {
                value = wrap(~(value | right));
            }
        }

        return value;
    }

    /**
     * xor := and ('xor' and)*
     */
    #xor() {
        let value = this.#and();

        // each xor and the value after it
        while (this.#peekKind() === "xor") {
            this.#take();
            value = wrap(value ^ this.#and());
        }

        return value;
    }

    /**
     * and := shift (('and' | 'nand') shift)*
     */
    #and() {
        let value = this.#shift();

        // each and / nand and the value after it
        while (this.#peekKind() === "and" || this.#peekKind() === "nand") {
            const operator = this.#take().kind;
            const right = this.#shift();
            if (operator === "and") {
                value = wrap(value & right);
            } else {
                value = wrap(~(value & right));
            }
        }

        return value;
    }

    /**
     * shift := sum (('<<' | '>>' | 'rol' | 'ror') sum)*
     */
    #shift() {
        let value = this.#sum();

        // each shift or rotation and the count after it
        for (;;) {
            const operator = this.#peekKind();
            if (operator === "<<" || operator === ">>") {
                this.#take();
                value = wrap(shift(value, operator, this.#sum()));
            } else if (operator === "rol") {
                this.#take();
                value = rotate(value, this.#sum());
            } else if (operator === "ror") {
                this.#take();
                value = rotate(value, -this.#sum());
            } else {
                // no more shift or rotation: the value is complete
                return value;
            }
        }
    }

    /**
     * sum := product (('+' | '−') product)*
     */
    #sum() {
        let value = this.#product();

        // each + or − and the product after it
        while (this.#peekKind() === "+" || this.#peekKind() === "−") {
            const operator = this.#take().kind;
            const right = this.#product();
            if (operator === "+") {
                value = wrap(value + right);
            } else {
                value = wrap(value - right);
            }
        }

        return value;
    }

    /**
     * product := unary (('×' | '÷' | 'mod') unary)*
     */
    #product() {
        let value = this.#unary();

        // each ×, ÷ or mod and the value after it
        for (;;) {
            const operator = this.#peekKind();
            const isProductOperator = operator === "×" || operator === "÷" || operator === "mod";
            if (!isProductOperator) {
                // no more factor: the product is complete
                return value;
            }

            // ×: done, on to the next operator
            this.#take();
            const right = this.#unary();
            if (operator === "×") {
                value = wrap(value * right);
                continue;
            }

            // ÷ and mod: not by zero
            if (right === 0n) {
                throw new ExpressionError("division by zero");
            }

            // ÷ cuts toward 0; mod has the sign of the dividend, as in C
            if (operator === "÷") {
                value = wrap(value / right);
            } else {
                value = wrap(value % right);
            }
        }
    }

    /**
     * unary := ('−' | 'not') unary | primary
     */
    #unary() {
        if (this.#peekKind() === "−") {
            this.#take();
            return wrap(-this.#unary());
        }

        // not: the bits turned over
        if (this.#peekKind() === "not") {
            this.#take();
            return wrap(~this.#unary());
        }

        return this.#primary();
    }

    /**
     * primary := number | Ans | M | 'abs' primary | '(' or ')'?
     */
    #primary() {
        const token = this.#take();
        if (token === undefined) {
            throw new ExpressionError("incomplete");
        }

        // a number: its value
        if (token.kind === "number") {
            return token.value;
        }

        // Ans: the last answer
        if (token.kind === "Ans") {
            return this.#values.answer;
        }

        // M: the memory, as a whole number
        if (token.kind === "M") {
            return toInteger(this.#values.memory);
        }

        // abs: the value of what follows without its sign
        if (token.kind === "abs") {
            const value = this.#primary();
            if (value < 0n) {
                return wrap(-value);
            }

            return value;
        }

        // parentheses; left open at the end: closed
        if (token.kind === "(") {
            const value = this.#or();
            if (this.#peekKind() === ")") {
                this.#take();
            } else if (this.#peekKind() !== undefined) {
                throw new ExpressionError("parenthesis");
            }

            return value;
        }

        // anything else cannot begin a value
        throw new ExpressionError(`unexpected ${token.value}`);
    }
}

/**
 * The value (a BigInt of 64 bits) of a programmer's expression written in
 * base 'radix'. 'values': { answer (BigInt), memory (Number) }. Throws an
 * ExpressionError when it cannot be read.
 */
export function evaluateInteger(text, radix, values) {
    const parser = new IntegerParser(text, radix, values);
    return parser.value();
}

/**
 * A whole number of 64 bits as shown in 'base': in decimal with its sign;
 * in hex and binary its 64 bits (no leading zeros), in groups of 4 digits.
 */
export function formatInteger(value, base) {
    // in decimal: with its sign
    if (base === "dec") {
        return value.toString();
    }

    // the digits, then groups of 4 from the right
    const digits = unsigned(value).toString(RADIX[base]).toUpperCase();
    const groups = [];

    // the groups of 4, from the right
    for (let end = digits.length; end > 0; end -= 4) {
        const start = Math.max(0, end - 4);
        groups.unshift(digits.slice(start, end));
    }

    return groups.join(" ");
}
