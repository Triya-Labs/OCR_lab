// Ported from indra_ocr/vocab.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): inference only (from_json, index,
// chars, decode). Label canonicalization, tokenization and encoding (training)
// are not ported.

/** Python `str.isalpha()`: every code point is a letter (and at least one). */
export function isAlpha(s: string): boolean {
  return s.length > 0 && /^\p{L}+$/u.test(s);
}

/** Python `len(s)`: code points, not UTF-16 units. */
export function pyLen(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export class Vocab {
  /** Tokens: characters, or LaTeX commands. Class i + 1 is chars[i]; 0 is the CTC blank. */
  readonly chars: string[];
  readonly index: Map<string, number>;
  readonly hasCommands: boolean;
  /** Hangul syllables read as jamo: decode composes them back (NFC). */
  readonly jamo: boolean;

  constructor(chars: string[]) {
    this.chars = [...chars];
    this.index = new Map(this.chars.map((c, i) => [c, i + 1]));
    this.hasCommands = this.chars.some((c) => pyLen(c) > 1);
    this.jamo = this.index.has('\u1100');
  }

  get nClasses(): number {
    return this.chars.length + 1;
  }

  decode(ids: ArrayLike<number>): string {
    const toks: string[] = [];
    for (let k = 0; k < ids.length; k++) {
      const i = ids[k]!;
      if (i > 0 && i <= this.chars.length) toks.push(this.chars[i - 1]!);
    }
    if (this.jamo) return toks.join('').normalize('NFC'); // compose the jamo into syllables
    if (!this.hasCommands) return toks.join('');
    const out: string[] = [];
    toks.forEach((t, k) => {
      out.push(t);
      // "\\alpha" + "x" must not read back as "\\alphax"
      const nxt = k + 1 < toks.length ? toks[k + 1]! : '';
      const first = nxt ? String.fromCodePoint(nxt.codePointAt(0)!) : '';
      if (pyLen(t) > 2 && t[0] === '\\' && isAlpha(t.slice(1)) && isAlpha(first)) out.push(' ');
    });
    return out.join('');
  }

  static fromJson(s: string): Vocab {
    const d = JSON.parse(s) as { blank?: number; chars: string[] };
    if ((d.blank ?? 0) !== 0) throw new Error('only blank=0 vocabularies are supported');
    return new Vocab(d.chars);
  }
}
