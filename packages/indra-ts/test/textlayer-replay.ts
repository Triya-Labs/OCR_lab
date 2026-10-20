// Replays the read_text_layer calls document.py makes on a page (the check
// render; then the page turned upright, read without its /Rotate, or read as a
// vertical page; then, when the page read without its /Rotate went to OCR, the
// page turned upright), so each recorded `textlayer` step is checked against
// readTextLayer with the same inputs.

import { expect } from 'vitest';
import { sha256 } from '@ocr-lab/golden';
import type { PdfPage } from '@ocr-lab/pdfium';
import {
  CHECK_DPI,
  pageTurn,
  readTextLayer,
  rot90,
  verticalLayout,
  type GrayU8,
  type TextLayer,
  type TextLine,
} from '../src';

export type RunJson = {
  bbox: number[];
  text: string;
  chars: (string | number)[][];
  quarter?: number;
  seq?: number | null;
};

/** A recorded `textlayer` step. A recorder may add the call's inputs (rotation, args, gray). */
export interface TextLayerStep {
  trusted: boolean;
  reason: string;
  size: [number, number];
  stats: Record<string, unknown>;
  runs: RunJson[];
  rotated?: RunJson[];
  rotation?: number;
  /** The call's turn and frame arguments (make_golden.py records them at the top level). */
  turn?: number;
  frame?: number | null;
  args?: { turn: number; frame: number | null };
  gray?: { shape: number[]; sha256: string };
}

export const runJson = (r: TextLine): RunJson => ({
  bbox: r.bbox,
  text: r.text,
  chars: r.chars.map(([ch, b]) => [ch, ...b]),
  quarter: r.quarter ?? 0,
  seq: r.seq ?? null,
});

/** The recorded run shape: without quarter / seq when the recorder leaves them out. */
function asRecorded(got: RunJson[], want: RunJson[]): RunJson[] {
  if (!want.length || want[0]!.quarter !== undefined) return got;
  return got.map(({ quarter: _q, seq: _s, ...r }) => r);
}

type Branch = 'plain' | 'unrotated' | 'turned' | 'vertical';

/** Check every recorded textlayer call of a page, replayed in order on `page`. */
export function replay(page: PdfPage, want: TextLayerStep[], where: string): void {
  const s = CHECK_DPI / 72.0;
  const rot = page.rotation();
  const check = page.renderGray(s);
  let k = 0;
  let branch: Branch = 'plain';
  try {
    want.forEach((w, i) => {
      const at = `${where} call ${i}`;
      let gray: GrayU8 = check;
      let turn = 0;
      let frame: number | null = null;
      if (i === 1) {
        if (k && (rot + 90 * k) % 360 === 0) {
          branch = 'unrotated';
          page.setRotation(0);
          gray = page.renderGray(s);
        } else if (k) {
          branch = 'turned';
          [gray, turn] = [rot90(check, -k), k];
        } else {
          branch = 'vertical';
          [gray, frame] = [rot90(check, 1), 3];
        }
      } else if (i === 2) {
        expect(branch, `${at}: a third call follows the unrotated read only`).toBe('unrotated');
        page.setRotation(rot);
        [gray, turn] = [rot90(check, -k), k];
      } else if (i > 2) throw new Error(`${at}: more than three text-layer calls`);
      if (w.rotation !== undefined) expect(page.rotation(), `${at} rotation`).toBe(w.rotation);
      const args =
        w.args ?? (w.turn !== undefined ? { turn: w.turn, frame: w.frame ?? null } : null);
      if (args) expect([turn, frame], `${at} args`).toEqual([args.turn, args.frame]);
      if (w.gray) {
        expect([gray.height, gray.width], `${at} gray shape`).toEqual(w.gray.shape);
        expect(sha256(gray.data), `${at} gray`).toBe(w.gray.sha256);
      }
      const tl: TextLayer = readTextLayer(page, gray, s, turn, frame);
      if (i === 0) {
        k = pageTurn(tl.stats);
        if (want.length > 1 && !k) expect(verticalLayout(tl.stats), `${at} vertical`).toBe(true);
      }
      expect(tl.trusted, `${at} trusted`).toBe(w.trusted);
      expect(tl.reason, `${at} reason`).toBe(w.reason);
      expect(tl.size, `${at} size`).toEqual(w.size);
      // A recorder that keeps the stats object also sees the keys document.py
      // sets afterwards (the unrotated page's turn, a vertical page's flag).
      const stats = { ...tl.stats } as Record<string, unknown>;
      if (i === 1 && branch === 'unrotated' && w.stats.turn === k) stats.turn = k;
      if (i === 1 && branch === 'vertical' && w.stats.vertical === true) stats.vertical = true;
      expect(stats, `${at} stats`).toEqual(w.stats);
      expect(asRecorded(tl.lines.map(runJson), w.runs), `${at} runs`).toEqual(w.runs);
      if (w.rotated) expect(tl.rotated.map(runJson), `${at} rotated runs`).toEqual(w.rotated);
    });
  } finally {
    page.setRotation(rot);
  }
}
