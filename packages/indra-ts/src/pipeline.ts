// Ported from indra_ocr/pipeline.py (indra-ocr 0.3.1, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): ONNX Runtime calls go through an
// injected session interface (onnxruntime-web in the browser and in Node);
// file and image loading are left to the caller.

import { meanF32 } from './pymath';
import { PAD_X } from './rec_preproc';
import type { Vocab } from './vocab';

/** A recognized line below this confidence (mean CTC peak probability) gets no text. */
export const MIN_CONF = 0.5;

/** A token: (vocab id, page x) from the recognizer, (char, page x) from the CJK recognizer. */
export type Token = [number | string, number];

/** (text, confidence, tokens) per line, as OrtOCR.recognize returns. */
export type RecLine = [string, number, Token[]];

/**
 * One line of a recognizer batch: CTC greedy decoding of the best ids (`seq`,
 * `pm` = their probabilities, `n` valid timesteps), with each kept token's page
 * x from its timestep mapped back through the crop.
 */
export function ctcLine(
  seq: ArrayLike<number>,
  pm: ArrayLike<number>,
  n: number,
  box: ArrayLike<number>,
  cropWidth: number,
  stride: number,
  vocab: Vocab,
  asChars: boolean,
): RecLine {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    if (seq[i] !== 0 && (i === 0 || seq[i] !== seq[i - 1])) t.push(i);
  }
  const x0 = box[0]!;
  const y0 = box[1]!;
  const x1 = box[2]!;
  const y1 = box[3]!;
  const h = Math.max(1, y1 - y0);
  const ix0 = Math.floor(x0 - PAD_X * h);
  const cw = Math.ceil(x1 + PAD_X * h) - ix0;
  const f = cw / cropWidth;
  const ids = t.map((i) => seq[i]!);
  const toks: Token[] = t.map((i, k) => [
    asChars ? vocab.chars[ids[k]! - 1]! : ids[k]!,
    ix0 + (i + 0.5) * stride * f,
  ]);
  const conf = t.length ? meanF32(t.map((i) => pm[i]!)) : 0;
  return conf >= MIN_CONF ? [vocab.decode(ids), conf, toks] : ['', conf, []];
}
