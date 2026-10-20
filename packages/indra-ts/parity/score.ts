// TypeScript port of tools/reference/compare.py (the parity gates), so `pnpm test`
// can gate the end-to-end run. Same scores: difflib.SequenceMatcher(autojunk=False)
// ratio over code points, greedy IoU matching, block labels, exact fields.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const GATES = { chars: 0.995, boxes: 0.99, labels: 0.98, markdown: 0.98 } as const;

interface Line {
  box: number[];
  text: string;
  conf?: number;
}
export interface ScoredPage {
  source: string;
  rotation: number;
  /** Absent in pages written before indra-ocr 1.1 (read as false). */
  vertical?: boolean;
  note: string;
  lines: Line[];
  markdown?: string | null;
  blocks?: { label: string; bbox: number[] }[];
  text?: string;
}

/** difflib.SequenceMatcher(None, a, b, autojunk=False): matching characters. */
function matches(a: string[], b: string[]): number {
  const b2j = new Map<string, number[]>();
  b.forEach((c, j) => {
    const l = b2j.get(c);
    if (l) l.push(j);
    else b2j.set(c, [j]);
  });
  const longest = (
    alo: number,
    ahi: number,
    blo: number,
    bhi: number,
  ): [number, number, number] => {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(a[i]!) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      a[besti + bestsize] === b[bestj + bestsize]
    )
      bestsize++;
    return [besti, bestj, bestsize];
  };
  let total = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      total += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return total;
}

export function similarity(a: string, b: string): number {
  if (a === b) return 1.0;
  const ca = Array.from(a);
  const cb = Array.from(b);
  const n = ca.length + cb.length;
  return n ? (2.0 * matches(ca, cb)) / n : 1.0;
}

export function iou(a: number[], b: number[]): number {
  const ix = Math.max(0.0, Math.min(a[2]!, b[2]!) - Math.max(a[0]!, b[0]!));
  const iy = Math.max(0.0, Math.min(a[3]!, b[3]!) - Math.max(a[1]!, b[1]!));
  const inter = ix * iy;
  const union = (a[2]! - a[0]!) * (a[3]! - a[1]!) + (b[2]! - b[0]!) * (b[3]! - b[1]!) - inter;
  return union > 0 ? inter / union : a.every((v, k) => v === b[k]) ? 1.0 : 0.0;
}

/** Greedy one-to-one matching of line boxes by IoU (best pairs first; ties as Python's reverse sort). */
export function matchLines(gold: Line[], cand: Line[]): [number, number, number][] {
  const pairs: [number, number, number][] = [];
  gold.forEach((g, i) =>
    cand.forEach((c, j) => {
      const v = iou(g.box, c.box);
      if (v > 0) pairs.push([v, i, j]);
    }),
  );
  pairs.sort((p, q) => q[0] - p[0] || q[1] - p[1] || q[2] - p[2]);
  const usedG = new Set<number>();
  const usedC = new Set<number>();
  const out: [number, number, number][] = [];
  for (const [v, i, j] of pairs) {
    if (!usedG.has(i) && !usedC.has(j)) {
      usedG.add(i);
      usedC.add(j);
      out.push([i, j, v]);
    }
  }
  return out;
}

function lineLabels(page: ScoredPage): (string | null)[] {
  return page.lines.map((ln) => {
    const [x0, y0, x1, y1] = ln.box as [number, number, number, number];
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    let best: string | null = null;
    let area = Infinity;
    for (const b of page.blocks ?? []) {
      const [bx0, by0, bx1, by1] = b.bbox as [number, number, number, number];
      if (bx0 - 0.5 <= cx && cx <= bx1 + 0.5 && by0 - 0.5 <= cy && cy <= by1 + 0.5) {
        const a = (bx1 - bx0) * (by1 - by0);
        if (a < area) {
          best = b.label;
          area = a;
        }
      }
    }
    return best;
  });
}

const WS = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;
const normMd = (md: string | null | undefined) => (md ?? '').replace(WS, ' ').trim();
const pageText = (p: ScoredPage) => p.text ?? p.lines.map((l) => l.text).join('\n');

export interface Row {
  key: string;
  page?: number;
  missing?: boolean;
  error?: boolean;
  chars?: number;
  boxes?: number;
  labels?: number;
  markdown?: number;
  exact?: boolean;
  lines?: [number, number];
  pass: boolean;
}

export function scorePage(g: ScoredPage, c: ScoredPage): Omit<Row, 'key' | 'pass'> {
  const m = matchLines(g.lines, c.lines);
  const good = m.filter((x) => x[2] >= 0.98);
  const gl = lineLabels(g);
  const cl = lineLabels(c);
  const same = good.filter(([i, j]) => gl[i] === cl[j]).length;
  return {
    chars: similarity(pageText(g), pageText(c)),
    boxes: g.lines.length ? good.length / g.lines.length : c.lines.length ? 0.0 : 1.0,
    labels: good.length ? same / good.length : 1.0,
    markdown: similarity(normMd(g.markdown), normMd(c.markdown)),
    exact:
      g.source === c.source &&
      g.rotation === c.rotation &&
      (g.vertical ?? false) === (c.vertical ?? false) &&
      g.note === c.note,
    lines: [g.lines.length, c.lines.length],
  };
}

export interface Tree {
  [key: string]: { error: { type?: string } | null; pages: Map<number, ScoredPage> };
}

/** Load `<root>/<fixture>/<config>/{document.json,page-*.json}`. */
export function loadTree(root: string, configs?: string[]): Tree {
  const out: Tree = {};
  for (const fx of readdirSync(root).sort()) {
    if (fx.startsWith('_') || fx === 'manifest.json') continue;
    for (const cfg of readdirSync(join(root, fx)).sort()) {
      if (configs && !configs.includes(cfg)) continue;
      const dir = join(root, fx, cfg);
      if (!existsSync(join(dir, 'document.json'))) continue;
      const doc = JSON.parse(readFileSync(join(dir, 'document.json'), 'utf8'));
      const pages = new Map<number, ScoredPage>();
      for (const f of readdirSync(dir)) {
        const m = /^page-(\d+)\.json$/.exec(f);
        if (m) pages.set(Number(m[1]), JSON.parse(readFileSync(join(dir, f), 'utf8')).final);
      }
      out[`${fx}/${cfg}`] = { error: doc.error ?? null, pages };
    }
  }
  return out;
}

export function compare(golden: Tree, cand: Tree): { rows: Row[]; ok: boolean } {
  const rows: Row[] = [];
  let ok = true;
  for (const [key, g] of Object.entries(golden)) {
    const c = cand[key];
    if (!c) {
      rows.push({ key, missing: true, pass: false });
      ok = false;
      continue;
    }
    if (g.error || c.error) {
      const same = (g.error?.type ?? null) === (c.error?.type ?? null);
      rows.push({ key, error: true, pass: same });
      ok &&= same;
      continue;
    }
    for (const [i, gp] of [...g.pages].sort((a, b) => a[0] - b[0])) {
      const cp = c.pages.get(i);
      if (!cp) {
        rows.push({ key, page: i, missing: true, pass: false });
        ok = false;
        continue;
      }
      const s = scorePage(gp, cp);
      const pass =
        !!s.exact && (Object.keys(GATES) as (keyof typeof GATES)[]).every((k) => s[k]! >= GATES[k]);
      ok &&= pass;
      rows.push({ key, page: i, ...s, pass });
    }
  }
  return { rows, ok };
}

/** compare.py's degrade(): one character changed per line, boxes shifted 3 px on the first page. */
export function degrade(tree: Tree): Tree {
  const bad: Tree = JSON.parse(
    JSON.stringify(tree, (_, v) => (v instanceof Map ? { __map: [...v] } : v)),
    (_, v) => (v && v.__map ? new Map(v.__map) : v),
  );
  let first = true;
  for (const v of Object.values(bad)) {
    for (const p of v.pages.values()) {
      for (const ln of p.lines) {
        if (ln.text) ln.text = '#' + Array.from(ln.text).slice(1).join('');
        if (first) ln.box = [ln.box[0]! + 3, ln.box[1]!, ln.box[2]! + 3, ln.box[3]!];
      }
      p.text = p.lines.map((l) => l.text).join('\n');
      first = false;
    }
  }
  return bad;
}

export function formatRows(rows: Row[]): string {
  const out = [
    'fixture/config                       pg  chars  boxes  labels  md     exact lines(g/c)',
  ];
  for (const r of rows) {
    if (r.missing) out.push(`${r.key.padEnd(36)} ${String(r.page ?? '-').padEnd(3)} MISSING`);
    else if (r.error) out.push(`${r.key.padEnd(36)} -   InputError ${r.pass ? 'ok' : 'MISMATCH'}`);
    else
      out.push(
        `${r.key.padEnd(36)} ${String(r.page).padEnd(3)} ${r.chars!.toFixed(4)} ${r.boxes!.toFixed(4)} ` +
          `${r.labels!.toFixed(4)}  ${r.markdown!.toFixed(4)} ${(r.exact ? 'yes' : 'NO').padEnd(5)} ` +
          `${r.lines![0]}/${r.lines![1]}${r.pass ? '' : '  <-- FAIL'}`,
      );
  }
  return out.join('\n');
}
