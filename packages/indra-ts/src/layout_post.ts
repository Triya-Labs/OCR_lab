// Ported from indra_ocr/layout_post.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): numpy dtype semantics are reproduced
// (float32 box arithmetic and medians, float64 where Python floats are used).
// Logit matrices are row-major Float32Arrays: cls [n, BLOCK_CLASSES.length],
// same [n, n], tab = three [n, n] matrices (same row / column / cell).

import { argsortStable, BLOCK_CLASSES, blockClass, cluster, type Box } from './order_post';
import { meanF32, median, medianF32 } from './pymath';
import { cps, htmlEscape, isAlphaChar, isLowerChar, pyRoundTo, pyStrip } from './pystr';

const f32 = Math.fround; // module-local (see imgops.ts)

export const HEADER = BLOCK_CLASSES.indexOf('Page-Header');
export const FOOTER = BLOCK_CLASSES.indexOf('Page-Footer');
export const SECTION = BLOCK_CLASSES.indexOf('Section-Header');
export const LIST = BLOCK_CLASSES.indexOf('List-Group');
export const TABLE = BLOCK_CLASSES.indexOf('Table');

const WHOLE_MATH = /^\$[^$]+\$$/u; // a line that is one formula
// Python's \s (str.isspace) and \d (Nd) in a str pattern.
const WS =
  '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
// A list marker, followed by text or alone on its line.
const ITEM = new RegExp(
  `^${WS}*(?:[•\\-–▪◦*·→]|\\(?\\p{Nd}{1,3}[.)]|\\(?[a-zA-Z][.)])(?:${WS}|$)`,
  'u',
);

/** Lab extra: does a line open a list item (as List-Group blocks are split into items)? */
export function isListItem(text: string): boolean {
  return ITEM.test(text);
}

/** Han, kana, CJK punctuation and fullwidth forms: written without spaces. */
export function isCjk(c: string): boolean {
  const o = c.codePointAt(0)!;
  return (
    (o >= 0x3000 && o <= 0x30ff) ||
    (o >= 0x3400 && o <= 0x9fff) ||
    (o >= 0xf900 && o <= 0xfaff) ||
    (o >= 0xff00 && o <= 0xffef) ||
    (o >= 0x20000 && o <= 0x2fa1f)
  );
}

/** Join the lines of one paragraph (a hyphen at a line end joins the word; no space between CJK). */
export function joinLines(texts: string[]): string {
  let out: string[] = [];
  for (const t0 of texts) {
    const t = cps(pyStrip(t0));
    if (!t.length) continue;
    const n = out.length;
    if (
      n > 1 &&
      out[n - 1] === '-' &&
      isAlphaChar(out[n - 2]!) &&
      isAlphaChar(t[0]!) &&
      isLowerChar(t[0]!)
    ) {
      out = [...out.slice(0, -1), ...t];
    } else if (n && isCjk(out[n - 1]!) && isCjk(t[0]!)) {
      out.push(...t);
    } else {
      out = n ? [...out, ' ', ...t] : t;
    }
  }
  return out.join('');
}

/** Runs of the reading order with a positive same-block logit between neighbours. */
export function splitBlocks(order: number[], same: ArrayLike<number>, n: number): number[][] {
  const blocks: number[][] = [];
  for (const i of order) {
    const last = blocks[blocks.length - 1];
    if (last && same[last[last.length - 1]! * n + i]! > 0) last.push(i);
    else blocks.push([i]);
  }
  return blocks;
}

const heights = (boxes: Box[]) => boxes.map((b) => f32(b[3]! - b[1]!));

/** Group cell lines into rows by vertical centre, top to bottom, left to right. */
export function rows(boxes: Box[]): number[][] {
  const cy = boxes.map((b) => f32(f32(b[1]! + b[3]!) / 2));
  const h = medianF32(heights(boxes));
  const out: number[][] = [];
  for (const i of argsortStable(cy)) {
    const last = out[out.length - 1];
    if (last && Math.abs(f32(cy[i]! - meanF32(last.map((k) => cy[k]!)))) < f32(0.5 * h)) {
      last.push(i);
    } else out.push([i]);
  }
  return out.map((r) => r.slice().sort((a, b) => boxes[a]![0]! - boxes[b]![0]!));
}

/** Join the line rows of wrapped cells into one table row. */
export function mergeWrapped(rws: number[][], boxes: Box[]): number[][] {
  if (rws.length < 3) return rws;
  const h = medianF32(heights(boxes));
  const gaps = rws
    .slice(0, -1)
    .map((cur, k) =>
      f32(
        Math.min(...rws[k + 1]!.map((i) => boxes[i]![1]!)) -
          Math.max(...cur.map((i) => boxes[i]![3]!)),
      ),
    );
  const med = median(gaps);
  const out = [rws[0]!.slice()];
  let prev = rws[0]!;
  rws.slice(1).forEach((r, k) => {
    const g = gaps[k]!;
    // A continuation fills only the wrapped columns: fewer lines than the row above.
    if (g < 0.5 * med && g < 0.6 * h && r.length < prev.length) out[out.length - 1]!.push(...r);
    else out.push(r.slice());
    prev = r;
  });
  return out;
}

/** np.searchsorted(edges, x, side="right"): the number of edges <= x. */
function searchRight(edges: number[], x: number): number {
  let k = 0;
  while (k < edges.length && edges[k]! <= x) k++;
  return k;
}

/** An HTML table from cell lines (one text line per cell). */
export function tableHtml(boxes: Box[], texts: string[]): string {
  let rws = rows(boxes);
  const spanX = f32(Math.max(...boxes.map((b) => b[2]!)) - Math.min(...boxes.map((b) => b[0]!)));
  const width = Math.max(...rws.map((r) => r.length));
  const r00 = boxes[rws[0]![0]!]!;
  if (
    rws.length > 2 &&
    rws[0]!.length === 1 &&
    width > 1 &&
    f32(r00[2]! - r00[0]!) > f32(f32(0.6) * spanX)
  ) {
    const keep = texts.map((_, k) => k).filter((k) => k !== rws[0]![0]);
    return (
      texts[rws[0]![0]!] +
      '\n\n' +
      tableHtml(
        keep.map((k) => boxes[k]!),
        keep.map((k) => texts[k]!),
      )
    );
  }
  const full = rws.filter((r) => r.length === width);
  rws = mergeWrapped(rws, boxes);
  // Column bands from the rows with the most cells: those rows rarely span.
  const bands = Array.from({ length: width }, (_, c) => [
    medianF32(full.map((r) => boxes[r[c]!]![0]!)),
    medianF32(full.map((r) => boxes[r[c]!]![2]!)),
  ]) as [number, number][];
  const edges = [-Infinity];
  for (let c = 0; c < width - 1; c++) edges.push(f32(f32(bands[c]![1] + bands[c + 1]![0]) / 2));
  edges.push(Infinity);
  const out = ['<table>'];
  rws.forEach((r, ri) => {
    const tag = ri === 0 && rws.length > 1 ? 'th' : 'td';
    const cells = new Map<number, [number, string]>();
    const sorted = r
      .slice()
      .sort((a, b) => boxes[a]![1]! - boxes[b]![1]! || boxes[a]![0]! - boxes[b]![0]!);
    for (const k of sorted) {
      const x0 = boxes[k]![0]!;
      const x1 = boxes[k]![2]!;
      const first = searchRight(edges, x0) - 1;
      const last = searchRight(edges, x1) - 1;
      // A cell spans every band it covers by more than half of the band.
      let span: number[] = [];
      for (let c = Math.max(first, 0); c <= Math.min(last, width - 1); c++) {
        const [b0, b1] = bands[c]!;
        if (f32(Math.min(x1, b1) - Math.max(x0, b0)) > f32(0.5 * f32(b1 - b0))) span.push(c);
      }
      if (!span.length) span = [Math.min(Math.max(first, 0), width - 1)];
      const c0 = span[0]!;
      const prev = cells.get(c0);
      const text = prev === undefined ? texts[k]! : prev[1] + ' ' + texts[k]!;
      cells.set(c0, [prev === undefined ? span.length : Math.max(prev[0], span.length), text]);
    }
    out.push('<tr>' + cellsRow(tag, width, (c) => cells.get(c)) + '</tr>');
  });
  out.push('</table>');
  return out.join('\n');
}

function cellsRow(
  tag: string,
  width: number,
  get: (c: number) => [number, string] | undefined,
): string {
  const tds: string[] = [];
  let c = 0;
  while (c < width) {
    const cell = get(c);
    if (cell) {
      const [n, text] = cell;
      const attr = n > 1 ? ` colspan="${n}"` : '';
      tds.push(`<${tag}${attr}>${htmlEscape(text)}</${tag}>`);
      c += n;
    } else {
      tds.push(`<${tag}></${tag}>`);
      c += 1;
    }
  }
  return tds.join('');
}

/** The [k] matrix of tab restricted to the lines `blk` (tab[:, blk][:, :, blk]). */
export function subTab(tab: Float32Array[], n: number, blk: number[]): Float32Array[] {
  return tab.map((t) => {
    const m = blk.length;
    const out = new Float32Array(m * m);
    blk.forEach((i, a) => blk.forEach((j, b) => (out[a * m + b] = t[i * n + j]!)));
    return out;
  });
}

/**
 * The lines of one cell are stacked: when the cell head joins side-by-side
 * lines in more than 10% of its cells, the geometric assembly is used instead.
 */
export function headsPlausible(boxes: Box[], tab: Float32Array[]): boolean {
  const cells = cluster(tab[2]!, boxes.length);
  let bad = 0;
  for (const c of cells) {
    if (c.length < 2) continue;
    let minOverlap = Infinity;
    for (const i of c) {
      for (const j of c) {
        const ov = f32(
          Math.min(boxes[i]![2]!, boxes[j]![2]!) - Math.max(boxes[i]![0]!, boxes[j]![0]!),
        );
        minOverlap = Math.min(minOverlap, ov);
      }
    }
    if (minOverlap < 0) bad++;
  }
  return bad <= 0.1 * cells.length;
}

/** An HTML table from the OrderNet table heads (tab: same row / column / cell logits). */
export function tableHtmlHeads(boxes: Box[], texts: string[], tab: Float32Array[]): string {
  const n = boxes.length;
  const cells = cluster(tab[2]!, n);
  const cb = cells.map((c) => [
    Math.min(...c.map((k) => boxes[k]![0]!)),
    Math.min(...c.map((k) => boxes[k]![1]!)),
    Math.max(...c.map((k) => boxes[k]![2]!)),
    Math.max(...c.map((k) => boxes[k]![3]!)),
  ]);
  const ctext = cells.map((c) =>
    c
      .slice()
      .sort((a, b) => boxes[a]![1]! - boxes[b]![1]! || boxes[a]![0]! - boxes[b]![0]!)
      .map((k) => texts[k]!)
      .join(' '),
  );
  const m = cells.length;
  const cellLogits = (k: number): Float32Array => {
    const out = new Float32Array(m * m);
    for (let a = 0; a < m; a++) {
      for (let b = a + 1; b < m; b++) {
        const vals: number[] = [];
        for (const i of cells[a]!) for (const j of cells[b]!) vals.push(tab[k]![i * n + j]!);
        out[a * m + b] = out[b * m + a] = meanF32(vals);
      }
    }
    return out;
  };
  const byMin = (axis: number) => (g: number[]) => Math.min(...g.map((c) => cb[c]![axis]!));
  const rowsG = cluster(cellLogits(0), m).sort((p, q) => byMin(1)(p) - byMin(1)(q));
  const colsG = cluster(cellLogits(1), m).sort((p, q) => byMin(0)(p) - byMin(0)(q));
  const rowOf = new Map<number, number>();
  rowsG.forEach((g, r) => g.forEach((c) => rowOf.set(c, r)));
  const colOf = new Map<number, number>();
  colsG.forEach((g, k) => g.forEach((c) => colOf.set(c, k)));
  const centers = colsG.map((g) => medianF32(g.map((c) => f32(f32(cb[c]![0]! + cb[c]![2]!) / 2))));
  const h = medianF32(heights(boxes));
  const grid = new Map<string, [number, string]>();
  for (let c = 0; c < m; c++) {
    const c0 = colOf.get(c)!;
    let span = 1;
    while (
      c0 + span < colsG.length &&
      f32(cb[c]![0]! - h) <= centers[c0 + span]! &&
      centers[c0 + span]! <= f32(cb[c]![2]! + h)
    ) {
      span++;
    }
    const key = `${rowOf.get(c)},${c0}`;
    const prev = grid.get(key);
    grid.set(key, prev ? [Math.max(prev[0], span), prev[1] + ' ' + ctext[c]] : [span, ctext[c]!]);
  }
  const out = ['<table>'];
  for (let r = 0; r < rowsG.length; r++) {
    const tag = r === 0 && rowsG.length > 1 ? 'th' : 'td';
    out.push('<tr>' + cellsRow(tag, colsG.length, (c) => grid.get(`${r},${c}`)) + '</tr>');
  }
  out.push('</table>');
  return out.join('\n');
}

export interface Block {
  label: string;
  bbox: [number, number, number, number];
  text: string;
}

/** The layout blocks behind pageMarkdown, in reading order. */
export function pageBlocks(
  boxes: Box[],
  texts: string[],
  order: number[],
  cls: ArrayLike<number>,
  same: ArrayLike<number>,
): Block[] {
  const n = boxes.length;
  return splitBlocks(order, same, n).map((blk) => {
    const b = blk.map((i) => boxes[i]!);
    return {
      label: BLOCK_CLASSES[blockClass(cls, blk)]!,
      bbox: [
        pyRoundTo(Math.min(...b.map((x) => x[0]!)), 1),
        pyRoundTo(Math.min(...b.map((x) => x[1]!)), 1),
        pyRoundTo(Math.max(...b.map((x) => x[2]!)), 1),
        pyRoundTo(Math.max(...b.map((x) => x[3]!)), 1),
      ],
      text: blk.map((i) => texts[i]!).join('\n'),
    };
  });
}

/**
 * Markdown for one page. `cells` maps a line to its table cells [(box, text)]
 * when the line holds several; `tab` builds tables from the heads. `pictures`
 * [P, 4]: picture regions, each written as `![](picture-<k>)` before the first
 * block below it that it overlaps horizontally.
 * Lab extra: `blockParts`, when given, receives each block's markdown in block
 * order ('' for dropped furniture); the page is its non-empty parts joined,
 * with the picture references slotted in.
 */
export function pageMarkdown(
  boxes: Box[],
  texts: string[],
  order: number[],
  cls: ArrayLike<number>,
  same: ArrayLike<number>,
  keepFurniture = false,
  cells?: Map<number, [Box, string][]> | null,
  tab?: Float32Array[] | null,
  blockParts?: string[],
  pictures?: Box[] | null,
): string {
  const n = boxes.length;
  let parts: string[] = [];
  const partBoxes: [number, number, number, number][] = [];
  for (const blk of splitBlocks(order, same, n)) {
    const nParts = parts.length;
    blockPart(parts, blk, boxes, texts, cls, keepFurniture, cells, tab);
    if (parts.length > nParts) {
      const b = blk.map((i) => boxes[i]!);
      partBoxes.push([
        Math.min(...b.map((x) => x[0]!)),
        Math.min(...b.map((x) => x[1]!)),
        Math.max(...b.map((x) => x[2]!)),
        Math.max(...b.map((x) => x[3]!)),
      ]);
    }
    blockParts?.push(parts.length > nParts ? parts[parts.length - 1]! : '');
  }
  if (pictures && pictures.length) {
    const slots = new Map<number, string[]>();
    pictures.forEach((p, k) => {
      const [x0, y0, x1, y1] = [p[0]!, p[1]!, p[2]!, p[3]!];
      const cy = f32(f32(y0 + y1) / 2); // float32 array values
      let at = partBoxes.findIndex(
        ([bx0, by0, bx1, by1]) =>
          f32(f32(by0 + by1) / 2) > cy && Math.min(x1, bx1) > Math.max(x0, bx0),
      );
      if (at < 0) at = parts.length;
      if (!slots.has(at)) slots.set(at, []);
      slots.get(at)!.push(`![](picture-${k})`);
    });
    const merged: string[] = [];
    for (let j = 0; j <= parts.length; j++) {
      merged.push(...(slots.get(j) ?? []));
      if (j < parts.length) merged.push(parts[j]!);
    }
    parts = merged;
  }
  return parts.filter((p) => p).join('\n\n');
}

/** Append one block's markdown to `parts` (nothing for dropped furniture). */
function blockPart(
  parts: string[],
  blk: number[],
  boxes: Box[],
  texts: string[],
  cls: ArrayLike<number>,
  keepFurniture: boolean,
  cells: Map<number, [Box, string][]> | null | undefined,
  tab: Float32Array[] | null | undefined,
): void {
  const n = boxes.length;
  const c = blockClass(cls, blk);
  const textsB = blk.map((i) => texts[i]!);
  if ((c === HEADER || c === FOOTER) && !keepFurniture) return;
  if (textsB.every((t) => WHOLE_MATH.test(pyStrip(t)))) {
    // display equations
    parts.push(textsB.map((t) => '$$' + pyStrip(t).slice(1, -1) + '$$').join('\n'));
    return;
  }
  if (c === SECTION) {
    parts.push('## ' + joinLines(textsB));
  } else if (
    c === TABLE &&
    blk.length > 1 &&
    tab &&
    headsPlausible(
      blk.map((i) => boxes[i]!),
      subTab(tab, n, blk),
    )
  ) {
    parts.push(
      tableHtmlHeads(
        blk.map((i) => boxes[i]!),
        textsB,
        subTab(tab, n, blk),
      ),
    );
  } else if (c === TABLE && blk.length > 1) {
    const cb: Box[] = [];
    const ct: string[] = [];
    for (const i of blk) {
      const parts_ = cells?.get(i);
      for (const [bx, tx] of parts_ && parts_.length ? parts_ : [[boxes[i]!, texts[i]!] as const]) {
        cb.push(Array.from({ length: 4 }, (_, k) => f32(bx[k]!))); // np.array(cb, np.float32)
        ct.push(tx);
      }
    }
    parts.push(tableHtml(cb, ct));
  } else if (c === LIST) {
    const items: string[][] = [];
    for (const t of textsB) {
      if (!items.length || ITEM.test(t)) items.push([t]);
      else items[items.length - 1]!.push(t);
    }
    parts.push(items.map(joinLines).join('\n'));
  } else {
    parts.push(joinLines(textsB));
  }
}
