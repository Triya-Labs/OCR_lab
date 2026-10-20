// Python 3.13 str semantics the port needs (Unicode 15.1, code points not UTF-16
// units). The \p{…} property classes agree with Python's str.isalpha / isupper /
// islower / isdecimal on every Unicode 15.1 code point; they differ only on
// characters added in Unicode 16 (which Python 3.13 does not know).

import { BIDI_EN_AN, BIDI_L, BIDI_R_AL, CATEGORY_CN, CATEGORY_MN_ME, EAW_W_F } from './unicode15';

/** Code points of `s` (Python indexes strings by code point). */
export function cps(s: string): string[] {
  return Array.from(s);
}

const SPACE = /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;
// str.isdigit(): Nd plus the Numeric_Type=Digit characters (superscripts,
// subscripts, circled digits, ...), from unicodedata 15.1.
const DIGIT =
  /^[\p{Nd}\xb2\xb3\xb9\u1369-\u1371\u19da\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247c\u2488-\u2490\u24ea\u24f5-\u24fd\u24ff\u2776-\u277e\u2780-\u2788\u278a-\u2792\u{10a40}-\u{10a43}\u{10e60}-\u{10e68}\u{11052}-\u{1105a}\u{1f100}-\u{1f10a}]$/u;

/** str.isspace() of one code point. */
export const isSpaceChar = (c: string) => SPACE.test(c);
/** str.isdigit() of one code point. */
export const isDigitChar = (c: string) => DIGIT.test(c);
/**
 * str.isalpha() of one code point: a letter in Unicode 15.1 (a letter added in
 * Unicode 16, which Node knows, is unassigned to Python 3.13).
 */
export const isAlphaChar = (c: string) =>
  /^\p{L}$/u.test(c) && !(cn ??= new RangeSet(CATEGORY_CN)).has(c.codePointAt(0)!);
/** str.isupper() of one code point. */
export const isUpperChar = (c: string) => /^\p{Uppercase}$/u.test(c);
/** str.islower() of one code point. */
export const isLowerChar = (c: string) => /^\p{Lowercase}$/u.test(c);
/** str.isdecimal() of one code point; also what `\d` matches in a Python str pattern. */
export const isDecimalChar = (c: string) => /^\p{Nd}$/u.test(c);

/** str.isdigit(): non-empty and every code point a digit. */
export function pyIsDigit(s: string): boolean {
  const c = cps(s);
  return c.length > 0 && c.every(isDigitChar);
}

/** str.isalpha(): non-empty and every code point a letter. */
export function pyIsAlpha(s: string): boolean {
  const c = cps(s);
  return c.length > 0 && c.every(isAlphaChar);
}

/** str.strip() with no argument (Python's whitespace set, not JS trim()'s). */
export function pyStrip(s: string): string {
  const c = cps(s);
  let a = 0;
  let b = c.length;
  while (a < b && isSpaceChar(c[a]!)) a++;
  while (b > a && isSpaceChar(c[b - 1]!)) b--;
  return c.slice(a, b).join('');
}

/** str.rstrip(chars). */
export function pyRstrip(s: string, chars: string): string {
  const c = cps(s);
  const set = new Set(cps(chars));
  let b = c.length;
  while (b > 0 && set.has(c[b - 1]!)) b--;
  return c.slice(0, b).join('');
}

/** " ".join(s.split()): runs of Python whitespace collapsed, ends trimmed. */
export function pySplitJoin(s: string): string {
  const words: string[] = [];
  let cur = '';
  for (const ch of s) {
    if (isSpaceChar(ch)) {
      if (cur) words.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) words.push(cur);
  return words.join(' ');
}

/** html.escape(s, quote=False): only & < > are escaped. */
export function htmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Python `round(x, nd)` for a float: the exact binary value rounded half to even
 * at `nd` decimals (CPython rounds the exact value via dtoa), as the nearest double.
 */
export function pyRoundTo(x: number, nd: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const neg = x < 0;
  // toFixed(100) is the exact decimal expansion for |x| >= 2^-47 (at most 100 digits).
  const ax = Math.abs(x);
  if (ax < 2 ** -47) return neg ? -0 : 0;
  const s = ax.toFixed(100);
  const dot = s.indexOf('.');
  const keep = s.slice(0, dot) + s.slice(dot + 1, dot + 1 + nd);
  const rest = s.slice(dot + 1 + nd);
  let up = false;
  if (rest[0]! > '5') up = true;
  else if (rest[0] === '5') {
    up = /[1-9]/.test(rest.slice(1)) || (Number(keep[keep.length - 1]) & 1) === 1;
  }
  let digits = BigInt(keep);
  if (up) digits += 1n;
  const str = digits.toString().padStart(nd + 1, '0');
  const v = Number(`${str.slice(0, str.length - nd)}.${str.slice(str.length - nd) || '0'}`);
  return neg ? -v : v;
}

/** A set of code point ranges ("a-b,c" in hex), with binary-search lookup. */
class RangeSet {
  private readonly lo: Int32Array;
  private readonly hi: Int32Array;
  constructor(spec: string) {
    const parts = spec.split(',');
    this.lo = new Int32Array(parts.length);
    this.hi = new Int32Array(parts.length);
    parts.forEach((p, i) => {
      const [a, b] = p.split('-');
      this.lo[i] = parseInt(a!, 16);
      this.hi[i] = parseInt(b ?? a!, 16);
    });
  }
  has(cp: number): boolean {
    let a = 0;
    let b = this.lo.length - 1;
    while (a <= b) {
      const m = (a + b) >> 1;
      if (cp < this.lo[m]!) b = m - 1;
      else if (cp > this.hi[m]!) a = m + 1;
      else return true;
    }
    return false;
  }
}

let bidiL: RangeSet | undefined;
let bidiR: RangeSet | undefined;
let bidiN: RangeSet | undefined;
let cn: RangeSet | undefined;
let marks: RangeSet | undefined;
let wide: RangeSet | undefined;

/** unicodedata.bidirectional(c) reduced to the classes indra-ocr tests: 'R' (R or AL), 'L', or ''. */
export function bidiClass(c: string): 'R' | 'L' | '' {
  const cp = c.codePointAt(0)!;
  if ((bidiR ??= new RangeSet(BIDI_R_AL)).has(cp)) return 'R';
  if ((bidiL ??= new RangeSet(BIDI_L)).has(cp)) return 'L';
  return '';
}

/** unicodedata.bidirectional(c) in ("R", "AL") (Python 3.13, Unicode 15.1). */
export function isRtlChar(c: string): boolean {
  return (bidiR ??= new RangeSet(BIDI_R_AL)).has(c.codePointAt(0)!);
}

/** unicodedata.bidirectional(c) == "L". */
export function isBidiL(c: string): boolean {
  return (bidiL ??= new RangeSet(BIDI_L)).has(c.codePointAt(0)!);
}

/** unicodedata.bidirectional(c) in ("L", "EN", "AN"): reads left to right inside RTL text. */
export function isLtrChar(c: string): boolean {
  const cp = c.codePointAt(0)!;
  return (bidiL ??= new RangeSet(BIDI_L)).has(cp) || (bidiN ??= new RangeSet(BIDI_EN_AN)).has(cp);
}

/** unicodedata.category(c) in ("Mn", "Me"): a combining mark. */
export function isMarkChar(c: string): boolean {
  return (marks ??= new RangeSet(CATEGORY_MN_ME)).has(c.codePointAt(0)!);
}

/** unicodedata.east_asian_width(c) in "WF" (wide or fullwidth). */
export function isWideChar(c: string): boolean {
  return (wide ??= new RangeSet(EAW_W_F)).has(c.codePointAt(0)!);
}

/**
 * unicodedata.category(c) for the categories indra-ocr tests (Co, Cs, Cn, Cc),
 * as Python 3.13 (Unicode 15.1) sees them; '' otherwise.
 */
export function controlCategory(c: string): 'Co' | 'Cs' | 'Cn' | 'Cc' | '' {
  if (/^\p{Cc}$/u.test(c)) return 'Cc';
  if (/^\p{Cs}$/u.test(c)) return 'Cs';
  if (/^\p{Co}$/u.test(c)) return 'Co';
  if ((cn ??= new RangeSet(CATEGORY_CN)).has(c.codePointAt(0)!)) return 'Cn';
  return '';
}
