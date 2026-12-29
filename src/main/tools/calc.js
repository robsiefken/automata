'use strict';

// Local calculator for Automata. A small recursive-descent parser for math.
// No eval(), no Function(), no code from the user is ever run.
//
// Supports: + - * / ^ ( ), percentages ("18% of 4200", "50 + 10%"), powers,
// square roots and other roots, rounding and the usual small functions.
// Every step is recorded so the answer can show how the result was found.

class CalcError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CalcError';
    this.code = 'bad_math';
  }
}

const MAX_LENGTH = 500;
const MAX_STEPS = 60;
const CONSTANTS = { pi: Math.PI, e: Math.E };

const FUNCTIONS = {
  sqrt: (args) => {
    if (args.length !== 1) throw new CalcError('sqrt needs one number, for example sqrt(16).');
    if (args[0] < 0) throw new CalcError('Cannot take the square root of a negative number.');
    return Math.sqrt(args[0]);
  },
  root: (args) => {
    if (args.length !== 2) throw new CalcError('root needs two numbers, for example root(27, 3).');
    const [value, degree] = args;
    if (degree === 0) throw new CalcError('Cannot take the 0th root.');
    if (value < 0 && Math.abs(degree % 2) !== 1) throw new CalcError('Cannot take an even root of a negative number.');
    return value < 0 ? -Math.pow(-value, 1 / degree) : Math.pow(value, 1 / degree);
  },
  abs: (args) => {
    if (args.length !== 1) throw new CalcError('abs needs one number, for example abs(-4).');
    return Math.abs(args[0]);
  },
  round: (args) => {
    if (args.length < 1 || args.length > 2) throw new CalcError('round needs one or two numbers, for example round(3.14159, 2).');
    const digits = args.length === 2 ? Math.trunc(args[1]) : 0;
    const factor = Math.pow(10, digits);
    return Math.round((args[0] + Number.EPSILON * Math.sign(args[0])) * factor) / factor;
  },
  ceil: (args) => {
    if (args.length !== 1) throw new CalcError('ceil needs one number.');
    return Math.ceil(args[0]);
  },
  floor: (args) => {
    if (args.length !== 1) throw new CalcError('floor needs one number.');
    return Math.floor(args[0]);
  },
  min: (args) => {
    if (args.length === 0) throw new CalcError('min needs at least one number.');
    return Math.min(...args);
  },
  max: (args) => {
    if (args.length === 0) throw new CalcError('max needs at least one number.');
    return Math.max(...args);
  },
  pow: (args) => {
    if (args.length !== 2) throw new CalcError('pow needs two numbers, for example pow(2, 10).');
    return Math.pow(args[0], args[1]);
  },
  ln: (args) => {
    if (args.length !== 1) throw new CalcError('ln needs one number.');
    if (args[0] <= 0) throw new CalcError('ln needs a number larger than 0.');
    return Math.log(args[0]);
  },
  log: (args) => {
    if (args.length < 1 || args.length > 2) throw new CalcError('log needs one or two numbers, for example log(1000) or log(8, 2).');
    if (args.length === 1) {
      if (args[0] <= 0) throw new CalcError('log needs a number larger than 0.');
      return Math.log10(args[0]);
    }
    if (args[0] <= 0 || args[1] <= 0 || args[1] === 1) throw new CalcError('log needs numbers larger than 0, and the base cannot be 1.');
    return Math.log(args[0]) / Math.log(args[1]);
  },
};

/** Format a number for people: no long tails of digits. */
function formatNumber(value) {
  if (value === 0) return '0';
  const rounded = Number(value.toPrecision(12));
  if (Number.isInteger(rounded) && Math.abs(rounded) < 1e21) {
    return rounded.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 });
  }
  const fixed = Number(rounded.toPrecision(12));
  if (Math.abs(fixed) >= 1e15 || Math.abs(fixed) < 1e-9) return fixed.toExponential(6).replace(/\.?0+e/, 'e');
  return String(fixed);
}

function tokenize(input) {
  const tokens = [];
  let i = 0;
  const text = input;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] || ''))) {
      // Allow thousands separators like 4,200 but not "4,2". A comma after the
      // number is the argument separator in functions like round(3.14, 2).
      const numberMatch = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|^\.\d+/.exec(text.slice(i));
      if (!numberMatch) throw new CalcError(`"${text.slice(i, i + 8)}" is not a valid number.`);
      const raw = numberMatch[0];
      const cleaned = raw.replace(/,/g, '');
      if (cleaned === '.' || cleaned === '') throw new CalcError(`"${raw}" is not a valid number.`);
      const after = text[i + raw.length] || '';
      if (/[0-9.]/.test(after)) throw new CalcError(`"${text.slice(i, i + raw.length + 1)}" is not a valid number.`);
      tokens.push({ type: 'number', value: Number(cleaned) });
      i += raw.length;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let j = i;
      while (j < text.length && /[a-zA-Z]/.test(text[j])) j += 1;
      const word = text.slice(i, j).toLowerCase();
      if (word === 'of') tokens.push({ type: 'op', value: 'of' });
      else if (word === 'percent') tokens.push({ type: 'op', value: '%' });
      else if (word === 'plus') tokens.push({ type: 'op', value: '+' });
      else if (word === 'minus') tokens.push({ type: 'op', value: '-' });
      else if (word === 'times' || word === 'multiplied') tokens.push({ type: 'op', value: '*' });
      else if (word === 'divided') tokens.push({ type: 'op', value: '/' });
      else tokens.push({ type: 'name', value: word });
      i = j;
      continue;
    }
    if (ch === '×' || ch === '·' || ch === 'x' && false) {
      tokens.push({ type: 'op', value: '*' });
      i += 1;
      continue;
    }
    if (ch === '÷') {
      tokens.push({ type: 'op', value: '/' });
      i += 1;
      continue;
    }
    if (ch === '−' || ch === '–') {
      tokens.push({ type: 'op', value: '-' });
      i += 1;
      continue;
    }
    if ('+-*/^()%,'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', value: ch });
      i += 1;
      continue;
    }
    throw new CalcError(`The symbol "${ch}" is not allowed in a math expression.`);
  }
  return tokens;
}

/**
 * Evaluate a math expression. Returns { expression, value, formatted, steps }.
 * Throws CalcError with a plain message on bad input.
 */
function calculate(expression) {
  const source = String(expression === null || expression === undefined ? '' : expression).trim();
  if (!source) throw new CalcError('Write a math expression first, for example 18% of 4200.');
  if (source.length > MAX_LENGTH) throw new CalcError('The math expression is too long. Use a shorter one.');
  const tokens = tokenize(source);
  if (tokens.length === 0) throw new CalcError('Write a math expression first, for example 18% of 4200.');

  let position = 0;
  const steps = [];
  const peek = () => tokens[position];
  const next = () => tokens[position++];
  const isOp = (token, value) => token && token.type === 'op' && token.value === value;

  function record(text) {
    if (steps.length < MAX_STEPS && !steps.includes(text)) steps.push(text);
  }

  function ensureNumber(value) {
    if (!Number.isFinite(value)) throw new CalcError('The result is too large to show. Check the numbers in the expression.');
    return value;
  }

  function parseExpression() {
    let left = parseTerm();
    while (true) {
      const token = peek();
      if (isOp(token, '+') || isOp(token, '-')) {
        next();
        const right = parseTerm();
        const result = ensureNumber(token.value === '+' ? left + right : left - right);
        record(`${formatNumber(left)} ${token.value} ${formatNumber(right)} = ${formatNumber(result)}`);
        left = result;
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (true) {
      const token = peek();
      if (isOp(token, '*') || isOp(token, '/') || isOp(token, 'of')) {
        next();
        const right = parseUnary();
        let result;
        if (token.value === '*') {
          result = ensureNumber(left * right);
          record(`${formatNumber(left)} × ${formatNumber(right)} = ${formatNumber(result)}`);
        } else if (token.value === '/') {
          if (right === 0) throw new CalcError('Cannot divide by zero.');
          result = ensureNumber(left / right);
          record(`${formatNumber(left)} ÷ ${formatNumber(right)} = ${formatNumber(result)}`);
        } else {
          result = ensureNumber(left * right);
          record(`${formatNumber(left)} × ${formatNumber(right)} = ${formatNumber(result)}`);
        }
        left = result;
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary() {
    const token = peek();
    if (isOp(token, '-')) {
      next();
      const value = -parseUnary();
      return ensureNumber(value);
    }
    if (isOp(token, '+')) {
      next();
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePostfix();
    if (isOp(peek(), '^')) {
      next();
      const exponent = parseUnary();
      if (base < 0 && !Number.isInteger(exponent)) throw new CalcError('Cannot take a fractional power of a negative number.');
      const result = ensureNumber(Math.pow(base, exponent));
      record(`${formatNumber(base)} ^ ${formatNumber(exponent)} = ${formatNumber(result)}`);
      return result;
    }
    return base;
  }

  function parsePostfix() {
    let value = parsePrimary();
    while (isOp(peek(), '%')) {
      next();
      const result = ensureNumber(value / 100);
      record(`${formatNumber(value)}% = ${formatNumber(result)}`);
      value = result;
    }
    return value;
  }

  function parsePrimary() {
    const token = next();
    if (!token) throw new CalcError('The expression ends too early. Check the parentheses and numbers.');
    if (token.type === 'number') return token.value;
    if (token.type === '(') {
      const value = parseExpression();
      const close = next();
      if (!close || close.type !== ')') throw new CalcError('A closing parenthesis ) is missing.');
      return value;
    }
    if (token.type === 'name') {
      const name = token.value;
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, name)) {
        if (peek() && peek().type === '(') throw new CalcError(`"${name}" is not a function.`);
        return CONSTANTS[name];
      }
      if (Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) {
        const open = next();
        if (!open || open.type !== '(') throw new CalcError(`${name} needs parentheses, for example ${name}(9).`);
        const args = [];
        if (peek() && peek().type !== ')') {
          args.push(parseExpression());
          while (peek() && peek().type === ',') {
            next();
            args.push(parseExpression());
          }
        }
        const close = next();
        if (!close || close.type !== ')') throw new CalcError(`A closing parenthesis ) is missing after ${name}(...).`);
        const result = ensureNumber(FUNCTIONS[name](args));
        record(`${name}(${args.map(formatNumber).join(', ')}) = ${formatNumber(result)}`);
        return result;
      }
      throw new CalcError(`Unknown word "${name}" in the math expression.`);
    }
    if (token.type === ')') throw new CalcError('There is an extra closing parenthesis ).');
    if (token.type === 'op') throw new CalcError(`The operator "${token.value}" is in the wrong place.`);
    throw new CalcError('The expression is not valid math.');
  }

  const value = parseExpression();
  if (position < tokens.length) {
    const extra = tokens[position];
    if (extra.type === ')') throw new CalcError('There is an extra closing parenthesis ).');
    throw new CalcError(`The expression is not valid math near "${extra.value}".`);
  }
  const finalValue = ensureNumber(value);
  return {
    expression: source,
    value: finalValue,
    formatted: formatNumber(finalValue),
    steps,
  };
}

module.exports = { calculate, formatNumber, CalcError, FUNCTIONS, MAX_LENGTH, MAX_STEPS };
