// Ported from indra_ocr/rtl.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): inference only (is_rtl, has_rtl,
// rtl_base, clusters, flip); normalize / visual_label / label_from_visual /
// brackets_as_shapes are training and labelling helpers and are not ported.
// Strings are handled by code point, like Python's str; the bidi classes and
// the combining-mark category come from Python 3.13's unicodedata (unicode15.ts).
//
// A CTC recognizer emits characters in the order it sees them, left to right,
// so the label of a line with Arabic or Hebrew is its characters in visual
// order. `flip` turns logical order into visual order, and the same call turns
// visual order back into logical order (see rtl.py).

import { cps, isBidiL, isLtrChar, isMarkChar, isRtlChar } from './pystr';

const MIRROR = new Map(
  Array.from('()[]{}<>«»‹›').map((c, i) => [c, Array.from(')(][}{><»«›‹')[i]!] as const),
);

/** unicodedata.bidirectional(c) in ("R", "AL"). */
export const isRtl = isRtlChar;

/** Any right-to-left letter in the text. */
export function hasRtl(text: string): boolean {
  for (const c of text) if (isRtlChar(c)) return true;
  return false;
}

/** Whether the line reads right to left: more RTL letters than LTR (bidi L) letters. */
export function rtlBase(text: string): boolean {
  let r = 0;
  let lt = 0;
  for (const c of text) {
    if (isRtlChar(c)) r++;
    if (isBidiL(c)) lt++;
  }
  return r > lt;
}

/** Clusters: a base character with its combining marks (Mn, Me). */
export function clusters(text: string): string[] {
  const out: string[] = [];
  for (const c of text) {
    if (out.length && isMarkChar(c)) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}

type Kind = 'R' | 'L' | 'N';

function kind(cl: string): Kind {
  const c = String.fromCodePoint(cl.codePointAt(0)!);
  return isRtlChar(c) ? 'R' : isLtrChar(c) ? 'L' : 'N';
}

/** [start, end) spans from a `strong` cluster to the last `strong` cluster before a `stop` kind. */
function runs(kinds: Kind[], strong: Kind, stop: Kind): [number, number][] {
  const spans: [number, number][] = [];
  let start = -1;
  let last = -1;
  for (let i = 0; i <= kinds.length; i++) {
    const k = i < kinds.length ? kinds[i] : '#';
    if (k === strong) {
      if (start < 0) start = i;
      last = i;
    } else if (k === stop || k === '#') {
      if (start >= 0) spans.push([start, last + 1]);
      start = last = -1;
    }
  }
  return spans;
}

function mirrorCluster(cl: string): string {
  const c = cps(cl);
  return (MIRROR.get(c[0]!) ?? c[0]!) + c.slice(1).join('');
}

/**
 * Logical order to visual order, and visual order back to logical order.
 * baseRtl: the paragraph direction when known; null decides by `rtlBase`.
 */
export function flip(text: string, mirror = true, baseRtl: boolean | null = null): string {
  if (!hasRtl(text)) return text;
  const cls = clusters(text);
  const kinds = cls.map(kind);
  if (baseRtl === null ? rtlBase(text) : baseRtl) {
    // Units: LTR runs kept whole, every other cluster alone; reverse the units.
    const units: string[] = [];
    const spans = runs(kinds, 'L', 'R');
    spans.push([cls.length, cls.length]);
    let i = 0;
    for (const [a, b] of spans) {
      for (let j = i; j < a; j++) units.push(mirror ? mirrorCluster(cls[j]!) : cls[j]!);
      if (a < b) units.push(cls.slice(a, b).join(''));
      i = b;
    }
    return units.reverse().join('');
  }
  // LTR base: reverse each RTL run in place.
  const out = cls.slice();
  for (const [a, b] of runs(kinds, 'R', 'L')) {
    const seg = cls.slice(a, b).reverse();
    for (let j = 0; j < seg.length; j++) out[a + j] = mirror ? mirrorCluster(seg[j]!) : seg[j]!;
  }
  return out.join('');
}
