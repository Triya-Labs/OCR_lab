// math.py: math lines. A classifier finds lines that hold math, and MathRec
// reads them as text with inline LaTeX ("we have $x _ { i } \leq 1$"): a taller
// crop of the line through an encoder, then an attention decoder one token per
// step, with the decoder's keys and values cached (math_dec_step.onnx).
// numpy semantics kept: float32 softmax of the argmax token (numpy's own exp,
// pairwise sums), float64 means of the per-token probabilities.

import type { GrayF32, GrayU8 } from './imgops';
import type { Box } from './order_post';
import {
  MATH_MIN_CONF,
  type InTensor,
  type MathHook,
  type OcrSession,
  type OutTensor,
} from './pipeline';
import { meanF64, npExpF32, pairwiseSumF32 } from './pymath';
import { pySplitJoin } from './pystr';
import { cropLines, padBatch, widthBatches } from './rec_preproc';

const f32 = Math.fround; // module-local (see imgops.ts)

/** Classifier probability above which a line is read as math. */
export const MATH_MIN = 0.5;
/** A line this far below MATH_MIN_CONF after 8 tokens stops decoding (it would be rejected). */
export const EARLY_STOP_MARGIN = 0.1;
export const BOS = 1;
export const EOS = 2;
export const N_SPECIAL = 4;
export const MATH_FILES = [
  'mathcls.onnx',
  'math_enc.onnx',
  'math_dec_init.onnx',
  'math_dec_step.onnx',
] as const;

/** math_meta.json */
export interface MathMeta {
  config: {
    height: number;
    max_tokens: number;
    dec_layers: number;
    dec_heads: number;
    channels: number;
  };
  tokens: string[];
}

export interface MathSessions {
  cls: OcrSession;
  enc: OcrSession;
  init: OcrSession;
  step: OcrSession;
}

/** Tokens -> text; inside math (between "$" tokens) they are joined by spaces. */
export function detokenize(tokens: string[]): string {
  const out: string[] = [];
  let math: string[] = [];
  let inMath = false;
  for (const t of tokens) {
    if (t === '$') {
      if (inMath) {
        out.push('$' + math.join(' ') + '$');
        math = [];
      }
      inMath = !inMath;
    } else if (inMath) math.push(t);
    else out.push(t);
  }
  if (inMath && math.length) out.push('$' + math.join(' ') + '$');
  return pySplitJoin(out.join(''));
}

const f32t = (data: Float32Array, dims: number[]): InTensor => ({ type: 'float32', data, dims });
const i64t = (v: number[], dims = [v.length]): InTensor => ({
  type: 'int64',
  data: BigInt64Array.from(v.map(BigInt)),
  dims,
});

function out(sess: OcrSession, res: Record<string, OutTensor>) {
  return sess.outputNames.map((n) => res[n]!);
}

export class MathReader implements MathHook {
  readonly height: number;
  readonly maxTokens: number;
  readonly layers: number;
  readonly heads: number;
  readonly headDim: number;
  readonly itos: string[];
  /** math_dec_step runs of the last read() (the golden data counts them). */
  steps = 0;

  constructor(
    readonly s: MathSessions,
    meta: MathMeta,
  ) {
    const cfg = meta.config;
    this.height = cfg.height;
    this.maxTokens = cfg.max_tokens;
    this.layers = cfg.dec_layers;
    this.heads = cfg.dec_heads;
    this.headDim = Math.trunc(cfg.channels / cfg.dec_heads);
    this.itos = ['', '', '', '', ...meta.tokens];
  }

  /** Per line crop (the recognizer's crop): does it hold math? */
  async flags(crops: GrayF32[], batch = 64): Promise<boolean[]> {
    const res = crops.map(() => false);
    for (const idx of widthBatches(
      crops.map((c) => c.width),
      batch,
    )) {
      const b = padBatch(idx.map((j) => crops[j]!));
      const [p] = out(
        this.s.cls,
        await this.s.cls.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) }),
      );
      const pd = p!.data as Float32Array;
      idx.forEach((j, k) => (res[j] = pd[k]! > MATH_MIN));
    }
    return res;
  }

  /** (text with inline LaTeX, mean token probability) for each box. */
  async read(gray: GrayU8, boxes: Box[], batch = 64): Promise<[string, number][]> {
    const crops = cropLines(gray, boxes, this.height);
    const res: [string, number][] = crops.map(() => ['', 0.0]);
    this.steps = 0;
    // Few, wide batches: each batch is one decoding loop of up to max_tokens steps.
    for (const idx of widthBatches(
      crops.map((c) => c.width),
      batch,
      4.0,
      64,
      16 * 64 * 640,
    )) {
      const b = padBatch(idx.map((j) => crops[j]!));
      const [mem, mask] = out(
        this.s.enc,
        await this.s.enc.run({ x: f32t(b.data, b.dims), widths: i64t(b.widths) }),
      );
      const memory = f32t(mem!.data as Float32Array, [...mem!.dims]);
      // The encoder's mask goes to the decoder as it came (its type is the graph's).
      const maskT: InTensor =
        mask!.type === 'bool'
          ? {
              type: 'bool',
              data: Uint8Array.from(mask!.data as ArrayLike<number>),
              dims: [...mask!.dims],
            }
          : f32t(mask!.data as Float32Array, [...mask!.dims]);
      const [ck, cv] = out(this.s.init, await this.s.init.run({ memory, mask: maskT }));
      const crossK = f32t(ck!.data as Float32Array, [...ck!.dims]);
      const crossV = f32t(cv!.data as Float32Array, [...cv!.dims]);
      const B = idx.length;
      let sk = f32t(new Float32Array(0), [this.layers, B, this.heads, 0, this.headDim]);
      let sv = sk;
      let tok = new Array<number>(B).fill(BOS);
      const seqs: number[][] = idx.map(() => []);
      const probs: number[][] = idx.map(() => []);
      const done = new Array<boolean>(B).fill(false);
      for (let t = 0; t < this.maxTokens - 1; t++) {
        const [logits, nk, nv] = out(
          this.s.step,
          await this.s.step.run({
            token: i64t(tok),
            pos: i64t([t], []),
            self_k: sk,
            self_v: sv,
            cross_k: crossK,
            cross_v: crossV,
            mask: maskT,
          }),
        );
        this.steps++;
        sk = f32t(nk!.data as Float32Array, [...nk!.dims]);
        sv = f32t(nv!.data as Float32Array, [...nv!.dims]);
        const L = logits!.data as Float32Array;
        const V = logits!.dims[logits!.dims.length - 1]!;
        const e = new Float32Array(V);
        tok = tok.map((_, r) => {
          // argmax (first maximum), then the softmax probability of it:
          // 1 / sum(exp(logits - max)) in float32 with numpy's exp and pairwise sum.
          let best = 0;
          let mx = L[r * V]!;
          for (let v = 1; v < V; v++)
            if (L[r * V + v]! > mx) {
              mx = L[r * V + v]!;
              best = v;
            }
          for (let v = 0; v < V; v++) e[v] = npExpF32(f32(L[r * V + v]! - mx));
          const top = f32(1.0 / pairwiseSumF32(e, 0, V));
          if (!done[r]) {
            probs[r]!.push(top);
            if (best === EOS) done[r] = true;
            else if (
              probs[r]!.length >= 8 &&
              meanF64(probs[r]!) < MATH_MIN_CONF - EARLY_STOP_MARGIN
            )
              done[r] = true; // rejected: keeps a low mean probability
            else if (best >= N_SPECIAL) seqs[r]!.push(best);
          }
          return best;
        });
        if (done.every(Boolean)) break;
      }
      idx.forEach((j, k) => {
        const text = detokenize(seqs[k]!.map((i) => this.itos[i]!));
        res[j] = [text, probs[k]!.length ? meanF64(probs[k]!) : 0.0];
      });
    }
    return res;
  }
}
