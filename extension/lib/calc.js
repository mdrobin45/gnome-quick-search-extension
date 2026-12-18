// SPDX-License-Identifier: GPL-2.0-or-later
// A small arithmetic parser. Never uses eval(): this runs inside the shell.

const FUNCTIONS = {
    sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor,
    ceil: Math.ceil, sin: Math.sin, cos: Math.cos, tan: Math.tan,
    ln: Math.log, log: Math.log10,
};
const CONSTANTS = {pi: Math.PI, e: Math.E};
const TOKEN = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([a-z]+)|([-+*/^()%]))/y;
const MAX_DEPTH = 50;

function tokenize(text) {
    const tokens = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < text.length) {
        const match = TOKEN.exec(text);
        if (!match)
            return null;
        if (match[1] !== undefined)
            tokens.push({number: parseFloat(match[1])});
        else
            tokens.push({symbol: match[2] ?? match[3]});
    }
    return tokens;
}

class Parser {
    constructor(tokens) {
        this._tokens = tokens;
        this._pos = 0;
        this._depth = 0;
    }

    _accept(symbol) {
        if (this._tokens[this._pos]?.symbol !== symbol)
            return false;
        this._pos++;
        return true;
    }

    parse() {
        const value = this._sum();
        if (this._pos !== this._tokens.length)
            throw new Error('unexpected token');
        return value;
    }

    _sum() {
        if (++this._depth > MAX_DEPTH)
            throw new Error('too deep');
        let value = this._product();
        for (;;) {
            if (this._accept('+'))
                value += this._product();
            else if (this._accept('-'))
                value -= this._product();
            else
                break;
        }
        this._depth--;
        return value;
    }

    _startsOperand() {
        const token = this._tokens[this._pos];
        return token !== undefined && (token.number !== undefined ||
            token.symbol === '(' || /^[a-z]/.test(token.symbol));
    }

    _product() {
        let value = this._unary();
        for (;;) {
            if (this._accept('*')) {
                value *= this._unary();
            } else if (this._accept('/')) {
                value /= this._unary();
            } else if (this._accept('%')) {
                // "17 % 5" is a remainder, "20% * 50" is a percentage.
                value = this._startsOperand() ? value % this._unary() : value / 100;
            } else {
                return value;
            }
        }
    }

    _unary() {
        if (++this._depth > MAX_DEPTH)
            throw new Error('too deep');
        let value;
        if (this._accept('-'))
            value = -this._unary();
        else if (this._accept('+'))
            value = this._unary();
        else
            value = this._power();
        this._depth--;
        return value;
    }

    _power() {
        const base = this._atom();
        return this._accept('^') ? base ** this._unary() : base;
    }

    _atom() {
        const token = this._tokens[this._pos++];
        if (token?.number !== undefined)
            return token.number;
        if (token?.symbol === '(') {
            const value = this._sum();
            if (!this._accept(')'))
                throw new Error('missing )');
            return value;
        }
        if (Object.hasOwn(CONSTANTS, token?.symbol ?? ''))
            return CONSTANTS[token.symbol];
        if (Object.hasOwn(FUNCTIONS, token?.symbol ?? '') && this._accept('(')) {
            const value = this._sum();
            if (!this._accept(')'))
                throw new Error('missing )');
            return FUNCTIONS[token.symbol](value);
        }
        throw new Error('unexpected token');
    }
}

/**
 * @param {string} input - what the user typed
 * @returns {string|null} the formatted result, or null if it is not a sum
 */
export function calculate(input) {
    const text = input.toLowerCase()
        .replace(/^\s*=|=\s*$/g, '')
        .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
        .replace(/[×]/g, '*').replace(/[÷]/g, '/').replace(/−/g, '-').trim();
    // A bare number, word or date-like name is not a calculation.
    if (!/[\d)a-z]/.test(text) || !/[-+*/^%(]/.test(text.slice(1)))
        return null;

    const tokens = tokenize(text);
    if (!tokens)
        return null;
    try {
        const value = new Parser(tokens).parse();
        if (!Number.isFinite(value))
            return null;
        // 12 significant digits hides binary noise such as 0.1 + 0.2.
        return Number.isSafeInteger(value) ? `${value}` : `${Number(value.toPrecision(12))}`;
    } catch {
        return null;
    }
}
