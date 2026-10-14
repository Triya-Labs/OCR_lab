// Ported from indra_ocr/textlayer.py (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): PDFium is reached through a small
// structural interface (packages/pdfium's PdfPage satisfies it) instead of
// pypdfium2. Upstream behaviours are kept as they are, including the char angle
// sign (docs/indra-pwa/04-python-to-ts-port-map.md §5).

import type { GrayU8 } from './imgops';
import { medianF32, pyRound } from './pymath';
import { controlCategory, isSpaceChar, pyRoundTo, pySplitJoin } from './pystr';

const f32 = Math.fround; // module-local (see imgops.ts)

export const MAX_INVISIBLE_FRAC = 0.05;
export const MAX_BAD_CHAR_FRAC = 0.005;
export const MAX_NO_INK_LINE_FRAC = 0.03;
export const DARK = 160; // grey level below which a pixel counts as ink
/** TextLayer.reason: the layer's codes are not text. */
export const BROKEN_FONT_MAP = 'broken font map';
export const MIN_MODEL_AGREEMENT = 0.85;

const REPLACEMENT = String.fromCharCode(0xfffd);
const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_TEXTRENDERMODE_INVISIBLE = 3;

/** The text page calls textlayer needs (packages/pdfium PdfTextPage). */
export interface TextPageLike {
  count(): number;
  unicode(i: number): number;
  angle(i: number): number;
  /** [left, right, bottom, top] in page points, or null when PDFium fails. */
  charBox(i: number): [number, number, number, number] | null;
  close(): void;
}

/** The page calls textlayer and document need (packages/pdfium PdfPage). */
export interface PageLike {
  size(): [number, number];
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

/** A character with its box (x0, y0, x1, y1) in points on the rendered page. */
export type TextChar = [string, [number, number, number, number]];

/** One text-layer run: its box, text, and characters with boxes (PDF order). */
export interface TextLine {
  bbox: [number, number, number, number];
  text: string;
  chars: TextChar[];
}

export interface TextLayerStats {
  chars?: number;
  rotated?: number;
  bad?: number;
  off_page?: number;
  no_ink?: number;
}

export interface TextLayer {
  /** Runs in PDF content order. */
  lines: TextLine[];
  /** Page width, height in points (as rendered). */
  size: [number, number];
  trusted: boolean;
  /** Why the layer is not trusted. */
  reason: string;
  stats: TextLayerStats;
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

/** Upright text runs of a page, in content order, and the character stats. */
export function extractRuns(page: PageLike): { runs: TextLine[]; stats: TextLayerStats } {
  const tp = page.textPage();
  const chars: string[] = [];
  const raw: [number, number, number, number][] = []; // l, b, r, t
  const breaks: number[] = []; // a run ends after these positions
  let nChars = 0;
  let nRot = 0;
  let nBad = 0;
  try {
    const n = tp.count();
    // A character is upright on the rendered page when its baseline, mapped
    // through the page-to-render transform, runs left to right.
    const L = deviceAffine(page);
    const upright = new Map<number, boolean>();
    const bad = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      let c = String.fromCodePoint(tp.unicode(i));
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
        let up = upright.get(a);
        if (up === undefined) {
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          const d0 = L[0]![0]! * cos + L[0]![1]! * sin;
          const d1 = L[1]![0]! * cos + L[1]![1]! * sin;
          up = !(d0 <= 0 || Math.abs(d1) > 1e-3 * Math.max(Math.abs(d0), 1e-9));
          upright.set(a, up);
        }
        if (!up) {
          nRot++; // not upright on the rendered page
          breaks.push(chars.length);
          continue;
        }
      }
      chars.push(c);
      const b = tp.charBox(i); // l, r, b, t
      if (!b) throw Object.assign(new Error('Failed to get charbox.'), { name: 'PdfiumError' });
      raw.push([b[0], b[2], b[1], b[3]]);
    }
  } finally {
    tp.close();
  }
  const stats: TextLayerStats = { chars: nChars, rotated: nRot, bad: nBad };
  if (!chars.length) return { runs: [], stats };
  // Page space -> rendered frame.
  const A = deviceAffine(page);
  const boxes = raw.map(([l, b, r, t]) => {
    const xs = [l, r, l, r];
    const ys = [b, b, t, t];
    const px = xs.map((x, k) => A[0]![0]! * x + A[0]![1]! * ys[k]! + A[0]![2]!);
    const py = xs.map((x, k) => A[1]![0]! * x + A[1]![1]! * ys[k]! + A[1]![2]!);
    return [Math.min(...px), Math.min(...py), Math.max(...px), Math.max(...py)] as [
      number,
      number,
      number,
      number,
    ];
  });
  // Characters outside the rendered frame (beyond a crop box) are dropped.
  const [W, H] = page.size();
  const visible = boxes.map((b) => {
    const cx = (b[0] + b[2]) / 2;
    const cy = (b[1] + b[3]) / 2;
    return cx >= 0 && cx <= W && cy >= 0 && cy <= H;
  });
  stats.off_page = visible.filter((v) => !v).length;
  const runs: TextLine[] = [];
  const cuts = [...new Set([...breaks, chars.length])].sort((a, b) => a - b);
  let start = 0;
  for (const end of cuts) {
    const seg: TextChar[] = [];
    for (let i = start; i < end; i++) if (visible[i]) seg.push([chars[i]!, boxes[i]!]);
    start = end;
    const ink = seg.filter(([c]) => !isSpaceChar(c)).map(([, b]) => b);
    if (!ink.length) continue;
    const bbox: [number, number, number, number] = [
      Math.min(...ink.map((v) => v[0])),
      Math.min(...ink.map((v) => v[1])),
      Math.max(...ink.map((v) => v[2])),
      Math.max(...ink.map((v) => v[3])),
    ];
    runs.push({ bbox, text: pySplitJoin(seg.map(([c]) => c).join('')), chars: seg });
  }
  return { runs, stats };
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

/** Text-layer runs of a page and the verdict on them (`gray`: a render at `scale` px/pt). */
export function readTextLayer(page: PageLike, gray: GrayU8, scale: number): TextLayer {
  const size = page.size();
  const inv = invisibleTextFrac(page);
  if (inv > MAX_INVISIBLE_FRAC) {
    return {
      lines: [],
      size,
      trusted: false,
      reason: `invisible text ${percent(inv)} (OCR layer)`,
      stats: {},
    };
  }
  const { runs, stats } = extractRuns(page);
  if (!runs.length) return { lines: [], size, trusted: false, reason: 'no text layer', stats };
  if (stats.bad! > MAX_BAD_CHAR_FRAC * Math.max(stats.chars!, 1)) {
    return { lines: runs, size, trusted: false, reason: BROKEN_FONT_MAP, stats };
  }
  const empty = noInkFrac(gray, runs, scale);
  stats.no_ink = pyRoundTo(empty, 4);
  if (empty > MAX_NO_INK_LINE_FRAC) {
    return {
      lines: runs,
      size,
      trusted: false,
      reason: `${percent(empty)} of text runs have no ink`,
      stats,
    };
  }
  return { lines: runs, size, trusted: true, reason: '', stats };
}

/** Upward moves in content order that do not go to a column on the right. */
export function orderBacktracks(boxes: ArrayLike<number>[]): number {
  if (boxes.length < 3) return 0;
  const h = medianF32(boxes.map((b) => f32(b[3]! - b[1]!)));
  const halfH = f32(0.5 * h);
  let bt = 0;
  for (let k = 0; k + 1 < boxes.length; k++) {
    const a = boxes[k]!;
    const b = boxes[k + 1]!;
    // float32 array values against Python floats: numpy computes in float32
    if (b[1]! < f32(a[1]! - halfH) && b[0]! < f32(a[2]! - h)) bt++;
  }
  return bt;
}

/**
 * Is the content order a reading order? Few upward moves that are not column
 * changes, and (with the order model's pairwise logits, in this order) the
 * model agrees with most consecutive pairs.
 */
export function pdfOrderCoherent(
  boxes: ArrayLike<number>[],
  pairLogits?: ArrayLike<number> | null,
): boolean {
  const n = boxes.length;
  if (orderBacktracks(boxes) > Math.max(1, Math.trunc(0.02 * n))) return false;
  if (!pairLogits || n < 3) return true;
  let agree = 0;
  for (let i = 0; i + 1 < n; i++) if (pairLogits[i * n + i + 1]! > 0) agree++;
  return agree / (n - 1) >= MIN_MODEL_AGREEMENT;
}
