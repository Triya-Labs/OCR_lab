// Ported from indra_ocr/textlayer.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): PDFium is reached through a small
// structural interface (packages/pdfium's PdfPage satisfies it) instead of
// pypdfium2. Upstream behaviours are kept as they are
// (docs/indra-pwa/04-python-to-ts-port-map.md §5; the char angle sign is fixed
// upstream since 1.1.0: `F L F` below).

import type { GrayU8 } from './imgops';
import { pyRound } from './pymath';
import { controlCategory, isSpaceChar, pyRoundTo, pySplitJoin } from './pystr';
import { isRtl } from './rtl';

export const MAX_INVISIBLE_FRAC = 0.05;
export const MAX_BAD_CHAR_FRAC = 0.005;
export const MAX_NO_INK_LINE_FRAC = 0.03;
/**
 * Share of neighbouring right-to-left letters in a run that step left to right.
 * Logical order steps right to left (sound layers: 0-1%); a layer in visual
 * order steps left to right (Chrome-printed Arabic script: 52-94%).
 */
export const MAX_VISUAL_RTL_FRAC = 0.25;
export const MIN_RTL_PAIRS = 20;
/** TextLayer.reason: right-to-left letters stored in visual order. */
export const VISUAL_RTL = 'right-to-left text in visual order';
export const DARK = 160; // grey level below which a pixel counts as ink
/** TextLayer.reason: the layer's codes are not text. */
export const BROKEN_FONT_MAP = 'broken font map';

const REPLACEMENT = '�';
const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_TEXTRENDERMODE_INVISIBLE = 3;

/** The text page calls textlayer needs (packages/pdfium PdfTextPage). */
export interface TextPageLike {
  count(): number;
  /** FPDFText_GetUnicode: one UTF-16 code unit (a character above U+FFFF takes two indices). */
  unicode(i: number): number;
  angle(i: number): number;
  /** [left, right, bottom, top] in page points, or null when PDFium fails. */
  charBox(i: number): [number, number, number, number] | null;
  close(): void;
}

/** The page calls textlayer and document need (packages/pdfium PdfPage). */
export interface PageLike {
  size(): [number, number];
  /** Clockwise /Rotate in degrees (pypdfium2 get_rotation). */
  rotation(): number;
  /** Set the clockwise /Rotate in degrees (pypdfium2 set_rotation); sizes, text pages and renders follow it. */
  setRotation(degrees: number): void;
  pageToDevice(
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    x: number,
    y: number,
  ): [number, number];
  objects(maxDepth?: number): Iterable<{ type: number; textRenderMode: number }>;
  textPage(): TextPageLike;
  renderGray(scale: number): GrayU8;
  close(): void;
}

export type Box4 = [number, number, number, number];

/** A character with its box (x0, y0, x1, y1) in points on the rendered page. */
export type TextChar = [string, Box4];

/** One text-layer run: its box, text, and characters with boxes (PDF order). */
export interface TextLine {
  bbox: Box4;
  text: string;
  chars: TextChar[];
  /** Quarter turns from upright in the (turned) frame. */
  quarter?: number;
  /** Position in the page's content order (all runs). */
  seq?: number | null;
}

export interface TextLayerStats {
  chars?: number;
  rotated?: number;
  bad?: number;
  /** Characters per quarter turn (counter-clockwise) of their baseline on the rendered page. */
  quarters?: [number, number, number, number];
  off_page?: number;
  /** Steps between neighbouring upright characters: [down, right]. */
  steps?: [number, number];
  turn?: number;
  frame?: number;
  visual_rtl?: number;
  no_ink?: number;
  /** Set by document.ts: the layer is read in a vertical page's turned frame. */
  vertical?: boolean;
}

export interface TextLayer {
  /** Upright runs in PDF content order. */
  lines: TextLine[];
  /** Page width, height in points (as rendered, in the turned frame). */
  size: [number, number];
  trusted: boolean;
  /** Why the layer is not trusted. */
  reason: string;
  stats: TextLayerStats;
  /** Runs at other quarter turns. */
  rotated: TextLine[];
}

export function badCharCount(text: string): number {
  let n = 0;
  for (const c of text) {
    const cat = controlCategory(c);
    if (
      c === REPLACEMENT ||
      cat === 'Co' ||
      cat === 'Cs' ||
      cat === 'Cn' ||
      (cat === 'Cc' && c !== '\t')
    )
      n++;
  }
  return n;
}

/** [2, 3] map from PDF page space to the rendered frame (points, top-left origin), via FPDF_PageToDevice. */
export function deviceAffine(page: PageLike): number[][] {
  const [W, H] = page.size();
  const S = 1000; // device units per point: keeps the integer output precise
  const dev = (x: number, y: number) =>
    page.pageToDevice(0, 0, pyRound(W * S), pyRound(H * S), 0, x, y).map((v) => v / S);
  const o = dev(0.0, 0.0);
  const ex = dev(1.0, 0.0);
  const ey = dev(0.0, 1.0);
  return [
    [ex[0]! - o[0]!, ey[0]! - o[0]!, o[0]!],
    [ex[1]! - o[1]!, ey[1]! - o[1]!, o[1]!],
  ];
}

/**
 * Quarter turns (counter-clockwise, as np.rot90) that a baseline running in
 * direction d (rendered frame, y down) is turned from left to right; null when
 * it is not a quarter turn.
 */
export function quarterOf(d0: number, d1: number): number | null {
  const q = Math.atan2(d1, d0) / (Math.PI / 2); // pdfium's char angle runs clockwise
  const k = pyRound(q);
  return Math.abs(q - k) < 0.01 ? ((k % 4) + 4) % 4 : null;
}

/** Rendered-frame points in the frame of the page turned upright again (np.rot90(gray, -turn)). */
export function turnFrame(
  px: number,
  py: number,
  W: number,
  H: number,
  turn: number,
): [number, number] {
  if (turn === 1) return [H - py, px];
  if (turn === 2) return [W - px, H - py];
  if (turn === 3) return [py, W - px];
  return [px, py];
}

/**
 * Whether a page's upright characters run top to bottom (vertical writing):
 * most steps between neighbouring characters go down, not right.
 */
export function verticalLayout(stats: TextLayerStats): boolean {
  const [down, right] = stats.steps ?? [0, 0];
  return down >= 30 && down > 2 * right;
}

/** The quarter turn that holds most of the page's characters (a table set sideways on a portrait page), or 0. */
export function pageTurn(stats: TextLayerStats): number {
  const q = stats.quarters ?? [0, 0, 0, 0];
  let k = 1; // np.argmax(q[1:]) + 1: the first maximum
  for (let i = 2; i < 4; i++) if (q[i]! > q[k]!) k = i;
  return q[k]! > 0.5 * Math.max(stats.chars ?? 0, 1) ? k : 0;
}

/**
 * The character of pdfium's UTF-16 code unit `u` (`u2`: the next unit), and
 * whether it used `u2`. A character above U+FFFF (math italic letters, emoji,
 * rare CJK) comes as two surrogates; a lone surrogate becomes U+FFFD.
 */
export function codePoint(u: number, u2 = 0): [string, boolean] {
  if (u >= 0xd800 && u <= 0xdbff && u2 >= 0xdc00 && u2 <= 0xdfff)
    return [String.fromCodePoint(0x10000 + ((u - 0xd800) << 10) + (u2 - 0xdc00)), true];
  if (u >= 0xd800 && u <= 0xdfff) return [REPLACEMENT, false];
  return [String.fromCodePoint(u), false];
}

/**
 * Text runs of a page that read left to right once the page is turned upright
 * by `turn` quarter turns (see pageTurn), in content order; boxes are in the
 * frame turned by `frame` (default `turn`): a vertical page has upright
 * characters (turn 0) read in a turned frame (3).
 */
export function extractRuns(
  page: PageLike,
  turn = 0,
  frame: number | null = null,
): { runs: TextLine[]; stats: TextLayerStats } {
  const fr = frame ?? turn;
  const tp = page.textPage();
  const chars: string[] = [];
  const raw: Box4[] = []; // l, b, r, t
  const breaks: number[] = []; // a run ends after these positions
  const qs: number[] = []; // each character's quarter turn relative to `turn`
  const quarters: [number, number, number, number] = [0, 0, 0, 0];
  let nChars = 0;
  let nRot = 0;
  let nBad = 0;
  try {
    const n = tp.count();
    // A character is upright when its baseline, mapped through the
    // page-to-render transform, runs left to right after `turn` (any /Rotate,
    // any mirroring). pdfium's char angle turns clockwise with y up, and
    // quarterOf counts the other way with y down; F L F (F flips y) applies both.
    const A = deviceAffine(page);
    const L00 = A[0]![0]!;
    const L01 = -A[0]![1]!;
    const L10 = -A[1]![0]!;
    const L11 = A[1]![1]!;
    const upright = new Map<number, number | null>();
    const bad = new Map<string, number>();
    let curQ = 0;
    let low = false; // this index is the second half of a surrogate pair
    for (let i = 0; i < n; i++) {
      if (low) {
        low = false;
        continue;
      }
      const u = tp.unicode(i);
      const u2 = u >= 0xd800 && u <= 0xdbff && i + 1 < n ? tp.unicode(i + 1) : 0;
      let c: string;
      [c, low] = codePoint(u, u2);
      if (c === '\r' || c === '\n') {
        breaks.push(chars.length);
        continue;
      }
      if (c === '\x02') c = '-'; // pdfium's mark for a hyphen at a line break
      if (!isSpaceChar(c)) {
        nChars++;
        let k = bad.get(c);
        if (k === undefined) bad.set(c, (k = badCharCount(c)));
        nBad += k;
        const a = tp.angle(i);
        let q = upright.get(a);
        if (q === undefined) {
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          q = quarterOf(L00 * cos + L01 * sin, L10 * cos + L11 * sin);
          upright.set(a, q);
        }
        if (q !== null) quarters[q] = quarters[q]! + 1;
        if (q !== turn) nRot++; // not upright on the rendered page
        if (q === null) {
          breaks.push(chars.length); // not a quarter turn: not read
          continue;
        }
        curQ = (((q - turn) % 4) + 4) % 4;
      }
      chars.push(c);
      qs.push(curQ);
      const b = tp.charBox(i); // l, r, b, t
      if (!b) throw Object.assign(new Error('Failed to get charbox.'), { name: 'PdfiumError' });
      raw.push([b[0], b[2], b[1], b[3]]);
    }
  } finally {
    tp.close();
  }
  const stats: TextLayerStats = { chars: nChars, rotated: nRot, bad: nBad, quarters };
  if (!chars.length) return { runs: [], stats };
  // Page space -> rendered frame, all characters at once.
  const A = deviceAffine(page);
  const [W, H] = page.size();
  const m = chars.length;
  const boxes: Box4[] = new Array(m);
  const cx = new Float64Array(m);
  const cy = new Float64Array(m);
  const visible: boolean[] = new Array(m);
  const px = [0, 0, 0, 0];
  const py = [0, 0, 0, 0];
  for (let i = 0; i < m; i++) {
    const [l, b, r, t] = raw[i]!;
    const xs = [l, r, l, r];
    const ys = [b, b, t, t];
    for (let k = 0; k < 4; k++) {
      px[k] = A[0]![0]! * xs[k]! + A[0]![1]! * ys[k]! + A[0]![2]!;
      py[k] = A[1]![0]! * xs[k]! + A[1]![1]! * ys[k]! + A[1]![2]!;
    }
    const box: Box4 = [Math.min(...px), Math.min(...py), Math.max(...px), Math.max(...py)];
    // Characters outside the rendered frame (beyond a crop box) are dropped.
    cx[i] = (box[0] + box[2]) / 2;
    cy[i] = (box[1] + box[3]) / 2;
    visible[i] = cx[i]! >= 0 && cx[i]! <= W && cy[i]! >= 0 && cy[i]! <= H;
    if (fr) {
      const tx: number[] = [];
      const ty: number[] = [];
      for (let k = 0; k < 4; k++) {
        const [x, y] = turnFrame(px[k]!, py[k]!, W, H, fr);
        tx.push(x);
        ty.push(y);
      }
      boxes[i] = [Math.min(...tx), Math.min(...ty), Math.max(...tx), Math.max(...ty)];
    } else boxes[i] = box;
    // (the steps below use the rendered-frame centres and heights: keep those)
    raw[i] = box;
  }
  stats.off_page = visible.filter((v) => !v).length;
  // Steps between neighbouring upright characters of a run: down (vertical
  // writing) or right (horizontal), in the rendered frame.
  const brk = new Set(breaks.filter((b) => b > 0 && b < m).map((b) => b - 1));
  let down = 0;
  let right = 0;
  for (let i = 0; i + 1 < m; i++) {
    if (brk.has(i)) continue;
    if (qs[i] !== 0 || qs[i + 1] !== 0) continue;
    if (isSpaceChar(chars[i]!) || isSpaceChar(chars[i + 1]!)) continue;
    const h = Math.max(raw[i]![3] - raw[i]![1], 1e-3);
    const dx = cx[i + 1]! - cx[i]!;
    const dy = cy[i + 1]! - cy[i]!;
    if (!(Math.abs(dx) <= 3 * h && Math.abs(dy) <= 3 * h)) continue; // a jump to another run is not a step
    if (dy > 0.3 * h && Math.abs(dx) < 0.3 * h) down++;
    // Horizontal steps go right (left-to-right scripts) or left (right to left).
    if (Math.abs(dx) > 0.3 * h && Math.abs(dy) < 0.3 * h) right++;
  }
  stats.steps = [down, right];
  const runs: TextLine[] = [];
  // A run also ends where the quarter turn changes (a sideways label in an
  // upright line of characters).
  const turns: number[] = [];
  for (let i = 1; i < m; i++) if (qs[i] !== qs[i - 1]) turns.push(i);
  const cuts = [...new Set([...breaks, ...turns, m])].sort((a, b) => a - b);
  let start = 0;
  for (const end of cuts) {
    const seg: TextChar[] = [];
    for (let i = start; i < end; i++) if (visible[i]) seg.push([chars[i]!, boxes[i]!]);
    let q = start < qs.length ? qs[start]! : 0;
    start = end;
    const ink = seg.filter(([c]) => !isSpaceChar(c)).map(([, b]) => b);
    if (!ink.length) continue;
    const bbox: Box4 = [
      Math.min(...ink.map((v) => v[0])),
      Math.min(...ink.map((v) => v[1])),
      Math.max(...ink.map((v) => v[2])),
      Math.max(...ink.map((v) => v[3])),
    ];
    const text = pySplitJoin(seg.map(([c]) => c).join(''));
    if (fr !== turn && !q && ink.length > 1) {
      // A vertical page read turned: a horizontal run (a header, a caption)
      // runs top to bottom here, so it is a sideways line.
      const a = ink[0]!;
      const z = ink[ink.length - 1]!;
      const dx = Math.abs((z[0] + z[2]) / 2 - (a[0] + a[2]) / 2);
      const dy = Math.abs((z[1] + z[3]) / 2 - (a[1] + a[3]) / 2);
      if (dy > 2 * dx) q = 1;
    }
    runs.push({ bbox, text, chars: seg, quarter: q, seq: runs.length });
  }
  return { runs, stats };
}

/** (pairs, share): neighbouring right-to-left letters inside a run, and the share of them that step left to right on the page. */
export function visualRtlFrac(runs: TextLine[]): [number, number] {
  let pairs = 0;
  let right = 0;
  for (const r of runs) {
    for (let i = 0; i + 1 < r.chars.length; i++) {
      const [a, ba] = r.chars[i]!;
      const [b, bb] = r.chars[i + 1]!;
      if (isRtl(a) && isRtl(b)) {
        pairs++;
        if (bb[0] + bb[2] > ba[0] + ba[2]) right++;
      }
    }
  }
  return [pairs, right / Math.max(pairs, 1)];
}

/** Share of text objects drawn invisibly (an OCR layer). */
export function invisibleTextFrac(page: PageLike): number {
  let n = 0;
  let inv = 0;
  for (const obj of page.objects(4)) {
    if (obj.type === FPDF_PAGEOBJ_TEXT) {
      n++;
      if (obj.textRenderMode === FPDF_TEXTRENDERMODE_INVISIBLE) inv++;
    }
  }
  return n ? inv / n : 0.0;
}

/** Share of runs whose box holds no dark pixel in `gray` (`scale` px/pt). */
export function noInkFrac(gray: GrayU8, runs: TextLine[], scale: number): number {
  const { width: W, height: H, data } = gray;
  let empty = 0;
  for (const ln of runs) {
    const [x0, y0, x1, y1] = ln.bbox;
    const r0 = Math.max(0, Math.trunc(y0 * scale));
    const r1 = Math.min(H, Math.trunc(y1 * scale) + 1);
    const c0 = Math.max(0, Math.trunc(x0 * scale));
    const c1 = Math.min(W, Math.trunc(x1 * scale) + 1);
    let ink = false;
    for (let y = r0; y < r1 && !ink; y++) {
      for (let x = c0; x < c1; x++) {
        if (data[y * W + x]! < DARK) {
          ink = true;
          break;
        }
      }
    }
    if (!ink) empty++;
  }
  return empty / Math.max(runs.length, 1);
}

/** Python's f"{x:.0%}". */
const percent = (x: number) => `${pyRoundTo(x * 100, 0).toFixed(0)}%`;

/**
 * Text-layer runs of a page and the verdict on them. `gray` is a render at
 * `scale` px/pt (a low resolution is enough for the ink check), turned upright
 * by `turn` quarter turns like the runs (np.rot90(gray, -turn)), or by `frame`.
 */
export function readTextLayer(
  page: PageLike,
  gray: GrayU8,
  scale: number,
  turn = 0,
  frame: number | null = null,
): TextLayer {
  const fr = frame ?? turn;
  const [W, H] = page.size();
  const size: [number, number] = fr % 2 ? [H, W] : [W, H];
  const inv = invisibleTextFrac(page);
  if (inv > MAX_INVISIBLE_FRAC) {
    return {
      lines: [],
      size,
      trusted: false,
      reason: `invisible text ${percent(inv)} (OCR layer)`,
      stats: {},
      rotated: [],
    };
  }
  const { runs: all, stats: st } = extractRuns(page, turn, fr);
  st.turn = turn;
  st.frame = fr;
  const rotated = all.filter((r) => r.quarter);
  const runs = all.filter((r) => !r.quarter);
  const out = (trusted: boolean, reason: string): TextLayer => ({
    lines: runs,
    size,
    trusted,
    reason,
    stats: st,
    rotated,
  });
  if (!runs.length) return out(false, 'no text layer');
  if (st.bad! > MAX_BAD_CHAR_FRAC * Math.max(st.chars!, 1)) return out(false, BROKEN_FONT_MAP);
  // Only upright text has a reading direction on the page (a vertical page read
  // turned does not).
  const [pairs, visual] = fr === turn ? visualRtlFrac(runs) : [0, 0.0];
  if (pairs >= MIN_RTL_PAIRS && visual > MAX_VISUAL_RTL_FRAC) {
    st.visual_rtl = pyRoundTo(visual, 3);
    return out(false, VISUAL_RTL);
  }
  const empty = noInkFrac(gray, runs, scale);
  st.no_ink = pyRoundTo(empty, 4);
  if (empty > MAX_NO_INK_LINE_FRAC) return out(false, `${percent(empty)} of text runs have no ink`);
  return out(true, '');
}
