// Ported from indra_ocr/lm.py (indra-ocr 1.1.2, https://github.com/datalab-to/indra).
// Modified from the original (Apache-2.0): lm.npz is parsed from bytes (fflate
// + the .npy headers); uint64 keys are kept as (high, low) 32-bit word pairs,
// searched per history length (the Python merged tables, tagged by length in
// the top 3 bits, hold the same entries); Python's float64 math.exp / math.log
// are reproduced exactly (pymath.pyExp / pyLog), dicts are insertion-ordered
// Maps and sorts are stable, like Python's.
//
// Beam search with a token n-gram language model, for lines the recognizer is
// unsure of: score = log P_ctc + alpha * log P_lm + beta * tokens.

import { unzipSync } from 'fflate';
import { pyExp, pyLog } from './pymath';

export const BITS = 11; // per token, unless lm.npz holds "bits"
export const TAG_SHIFT = 61; // the history length goes in the top 3 bits
export const LM_BOS = -1;

const TWO32 = 4294967296;

/** A sorted table of uint64 keys as two word arrays. */
interface KeyTable {
  hi: Uint32Array;
  lo: Uint32Array;
}

interface Npy {
  descr: string;
  shape: number[];
  bytes: Uint8Array; // the data, 8-byte aligned copy
}

function parseNpy(raw: Uint8Array): Npy {
  if (raw[0] !== 0x93 || String.fromCharCode(...raw.subarray(1, 6)) !== 'NUMPY')
    throw new Error('lm.npz: not a .npy member');
  const major = raw[6]!;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const hlen = major >= 2 ? dv.getUint32(8, true) : dv.getUint16(8, true);
  const start = (major >= 2 ? 12 : 10) + hlen;
  const header = new TextDecoder('latin1').decode(raw.subarray(major >= 2 ? 12 : 10, start));
  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1];
  if (!descr) throw new Error('lm.npz: bad .npy header');
  if (/'fortran_order':\s*True/.test(header)) throw new Error('lm.npz: fortran order');
  const shape = (/'shape':\s*\(([^)]*)\)/.exec(header)?.[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
  return { descr, shape, bytes: raw.slice(start) };
}

const count = (a: Npy) => a.shape.reduce((p, v) => p * v, 1);

function scalarInt(a: Npy): number {
  if (a.descr !== '<i8' && a.descr !== '<u8') throw new Error(`lm.npz: ${a.descr} scalar`);
  const v = new DataView(a.bytes.buffer).getBigInt64(0, true);
  return Number(v);
}

function keyTable(a: Npy): KeyTable {
  if (a.descr !== '<u8') throw new Error(`lm.npz: keys are ${a.descr}, not <u8`);
  const n = count(a);
  const w = new Uint32Array(a.bytes.buffer, 0, 2 * n);
  const hi = new Uint32Array(n);
  const lo = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = w[2 * i]!;
    hi[i] = w[2 * i + 1]!;
  }
  return { hi, lo };
}

function values(a: Npy): Float32Array {
  if (a.descr === '<f4') return new Float32Array(a.bytes.buffer, 0, count(a));
  if (a.descr === '<f8') return Float32Array.from(new Float64Array(a.bytes.buffer, 0, count(a)));
  throw new Error(`lm.npz: values are ${a.descr}`);
}

/** The index of (hi, lo) in a sorted key table (np.searchsorted, left), or -1. */
function find(t: KeyTable, hi: number, lo: number): number {
  const H = t.hi;
  const L = t.lo;
  let a = 0;
  let b = H.length;
  while (a < b) {
    const m = (a + b) >>> 1;
    const h = H[m]!;
    if (h < hi || (h === hi && L[m]! < lo)) a = m + 1;
    else b = m;
  }
  return a < H.length && H[a] === hi && L[a] === lo ? a : -1;
}

/** Python's _pack of tokens (LM_BOS -> 0, token t -> t + 1) as (high, low) words. */
function packTokens(tokens: number[], bits: number): [number, number] {
  let hi = 0;
  let lo = 0;
  const n = tokens.length;
  for (let k = 0; k < n; k++) {
    const t = tokens[k] === LM_BOS ? 0 : tokens[k]! + 1;
    [hi, lo] = place(hi, lo, t, bits * (n - 1 - k));
  }
  return [hi, lo];
}

/** (hi, lo) | v << s, for v < 2^bits placed on free bits (exact doubles). */
function place(hi: number, lo: number, v: number, s: number): [number, number] {
  if (v === 0) return [hi, lo];
  const x = v * 2 ** s;
  if (s >= 32) return [hi + x / TWO32, lo];
  const q = Math.floor(x / TWO32);
  return [hi + q, lo + (x - q * TWO32)];
}

export class NgramLM {
  readonly order: number;
  readonly vocabSize: number;
  readonly bits: number;
  readonly k: KeyTable[];
  readonly v: Float32Array[];
  readonly hk: KeyTable[];
  readonly hb: Float32Array[];
  private readonly cache = new Map<number, Map<number, number>>();
  private cacheSize = 0;
  private maxLogpValue: number | null = null;
  private readonly logV: number;

  private constructor(z: Map<string, Npy>) {
    const get = (k: string) => {
      const a = z.get(k);
      if (!a) throw new Error(`lm.npz: no ${k}`);
      return a;
    };
    this.order = scalarInt(get('order'));
    this.vocabSize = scalarInt(get('vocab_size'));
    this.bits = z.has('bits') ? scalarInt(get('bits')) : BITS;
    if (this.order * this.bits > TAG_SHIFT)
      throw new Error(`order ${this.order} x ${this.bits} bits do not fit a key`);
    const ns = Array.from({ length: this.order }, (_, n) => n);
    this.k = ns.map((n) => keyTable(get(`k${n}`)));
    this.v = ns.map((n) => values(get(`v${n}`)));
    this.hk = ns.map((n) => keyTable(get(`hk${n}`)));
    this.hb = ns.map((n) => values(get(`hb${n}`)));
    this.logV = pyLog(this.vocabSize);
  }

  /** An n-gram model from the bytes of an lm.npz (NgramLM(path) in Python). */
  static fromNpz(bytes: Uint8Array): NgramLM {
    const files = unzipSync(bytes);
    const z = new Map<string, Npy>();
    for (const [name, raw] of Object.entries(files)) {
      if (name.endsWith('.npy')) z.set(name.slice(0, -4), parseNpy(raw));
    }
    return new NgramLM(z);
  }

  /**
   * Whether every key table is strictly increasing (Python merges them, tagged
   * by history length in the top bits, and argsorts; with sorted unique keys
   * that is the same table). A check for tests.
   */
  tablesSorted(): boolean {
    for (const t of [...this.k, ...this.hk]) {
      for (let i = 1; i < t.hi.length; i++) {
        const a = t.hi[i - 1]!;
        const b = t.hi[i]!;
        if (a > b || (a === b && t.lo[i - 1]! >= t.lo[i]!)) return false;
      }
    }
    return true;
  }

  /**
   * An upper bound of every value logp and logpKeys return: the largest
   * log-probability plus every positive backoff weight a back-off can add.
   */
  get maxLogp(): number {
    if (this.maxLogpValue === null) {
      let pmax = -Infinity;
      for (const v of this.v) for (let i = 0; i < v.length; i++) if (v[i]! > pmax) pmax = v[i]!;
      const top = Math.max(pmax, -this.logV);
      let bo = 0;
      for (const h of this.hb) {
        if (!h.length) continue;
        let m = -Infinity;
        for (let i = 0; i < h.length; i++) if (h[i]! > m) m = h[i]!;
        bo += Math.max(0.0, m);
      }
      this.maxLogpValue = top + bo;
    }
    return this.maxLogpValue;
  }

  /** logp(hist, t): hist a tuple of token ids (LM_BOS = -1), as NgramLM.logp. */
  logp(hist: number[], t: number): number {
    const top = Math.min(hist.length, this.order - 1);
    const hs = Array.from({ length: top + 1 }, (_, n) => (n ? hist.slice(hist.length - n) : []));
    let m = 0;
    for (let n = 1; n <= top; n++) {
      const [hi, lo] = packTokens(hs[n]!, this.bits);
      if (find(this.hk[n]!, hi, lo) < 0) break;
      m = n;
    }
    let acc = 0.0;
    for (let n = m; n >= 0; n--) {
      const [phi, plo] = packTokens([...hs[n]!, t], this.bits);
      const i = find(this.k[n]!, phi, plo);
      if (i >= 0) return acc + this.v[n]![i]!;
      const [hhi, hlo] = packTokens(hs[n]!, this.bits);
      const j = find(this.hk[n]!, hhi, hlo);
      const hb = this.hb[n]!;
      acc += hb[j >= 0 ? j : hb.length - 1]!; // Python indexes [-1] when not found
    }
    return acc - this.logV;
  }

  /**
   * logp for (history, token) pairs given as keys: the last order - 1 history
   * tokens and then the token, packed (line start 0, token t as t + 1), as
   * NgramLM.logp_keys.
   */
  logpKeys(keys: bigint[]): number[] {
    const mask = (1n << BigInt(this.bits)) - 1n;
    return keys.map((key) => {
      const hist: number[] = [];
      let h = key >> BigInt(this.bits);
      for (let n = 0; n < this.order - 1; n++) {
        hist.unshift(Number(h & mask));
        h >>= BigInt(this.bits);
      }
      return this.logpPacked(hist, Number(key & mask));
    });
  }

  /**
   * logp_keys of one pair: `hist` the last order - 1 packed history tokens
   * (0 = line start, t + 1 = token t), oldest first; `ct` the packed token.
   */
  logpPacked(hist: ArrayLike<number>, ct: number): number {
    const N = this.order;
    const bits = this.bits;
    // cache key: the full key's words
    let fhi = 0;
    let flo = 0;
    for (let k = 0; k < N - 1; k++) [fhi, flo] = place(fhi, flo, hist[k]!, bits * (N - 1 - k));
    [fhi, flo] = place(fhi, flo, ct, 0);
    let row = this.cache.get(fhi);
    const hit = row?.get(flo);
    if (hit !== undefined) return hit;
    const v = this.lookup(hist, ct);
    if (this.cacheSize < 1_000_000) {
      if (!row) this.cache.set(fhi, (row = new Map()));
      row.set(flo, v);
      this.cacheSize++;
    }
    return v;
  }

  private lookup(hist: ArrayLike<number>, ct: number): number {
    const N = this.order;
    const bits = this.bits;
    // History keys, n = 0 .. N-1 (the last n tokens), and whether each is known.
    const hhi = new Array<number>(N);
    const hlo = new Array<number>(N);
    const hb = new Array<number>(N);
    hhi[0] = 0;
    hlo[0] = 0;
    let j = find(this.hk[0]!, 0, 0);
    hb[0] = j >= 0 ? this.hb[0]![j]! : 0.0;
    let m = 0; // the longest history length the model has seen
    let a = 0;
    let b = 0;
    for (let n = 1; n < N; n++) {
      [a, b] = place(a, b, hist[N - 1 - n]!, bits * (n - 1));
      hhi[n] = a;
      hlo[n] = b;
      j = find(this.hk[n]!, a, b);
      if (j < 0) break;
      hb[n] = this.hb[n]![j]!;
      m = n;
    }
    // The longest seen history n <= m that saw the token.
    for (let n = m; n >= 0; n--) {
      // (history << bits) | ct
      const x = hhi[n]! * 2 ** bits;
      const y = hlo[n]! * 2 ** bits;
      const q = Math.floor(y / TWO32);
      const i = find(this.k[n]!, x + q, y - q * TWO32 + ct);
      if (i >= 0) {
        let s = 0;
        for (let u = m; u > n; u--) s = u === m ? hb[u]! : s + hb[u]!;
        return s + this.v[n]![i]!;
      }
    }
    let s = 0;
    for (let u = m; u >= 0; u--) s = u === m ? hb[u]! : s + hb[u]!;
    return s - this.logV;
  }
}

/** log(exp(a) + exp(b)) as lm._lse (Python floats, glibc exp / log). */
export function lse(a: number, b: number): number {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = a >= b ? a : b;
  return m + pyLog(pyExp(a - m) + pyExp(b - m));
}

interface Beam {
  prefix: number[];
  b: number; // log p ending in blank
  nb: number; // log p ending in non-blank
  s: number; // lm score
  st: number[]; // steps
  hk: number[]; // the prefix's last order - 1 tokens, packed (0 = line start)
}

/** Recognizer top-k outputs of one line: [T] blank, [T, k] values and class ids. */
export interface LineTopK {
  blank: ArrayLike<number>;
  topv: ArrayLike<number>;
  topi: ArrayLike<number | bigint>;
  /** k (the top-k width) */
  k: number;
  /** steps */
  T: number;
}

export interface BeamOptions {
  alpha?: number;
  beta?: number;
  beam?: number;
  blankSkip?: number;
  candFloor?: number;
}

const LOG_SKIP_0999 = pyLog(0.999);

/**
 * CTC prefix beam search over a line's steps (lm.beam_search). A class under
 * `candFloor` probability at a step is not tried there. Returns (token ids,
 * the step where each token was first emitted).
 */
export function beamSearch(
  line: LineTopK,
  lm: NgramLM,
  opts: BeamOptions = {},
): [number[], number[]] {
  const alpha = opts.alpha ?? 0.5;
  const beta = opts.beta ?? 1.5;
  const beamW = opts.beam ?? 8;
  const blankSkip = opts.blankSkip ?? 0.999;
  const candFloor = opts.candFloor ?? 1e-3;
  const N1 = lm.order - 1;
  const { blank, topv, topi, k: K, T } = line;
  let beams = new Map<string, Beam>([
    ['', { prefix: [], b: 0.0, nb: -Infinity, s: 0.0, st: [], hk: new Array<number>(N1).fill(0) }],
  ]);
  const logSkip = blankSkip === 0.999 ? LOG_SKIP_0999 : pyLog(blankSkip);
  const logFloor = pyLog(candFloor);
  const reach = beta + alpha * lm.maxLogp;
  const cc: number[] = [];
  const cv: number[] = [];
  for (let t = 0; t < T; t++) {
    const b0 = blank[t]!;
    if (b0 > logSkip) {
      const next = new Map<string, Beam>();
      for (const [p, e] of beams) next.set(p, { ...e, b: lse(e.b, e.nb) + b0, nb: -Infinity });
      beams = next;
      continue;
    }
    const nxt = new Map<string, Beam>();
    const add = (
      key: string,
      e: Beam,
      b: number,
      nb: number,
      s: number,
      st: number[],
      hk: number[],
    ) => {
      const old = nxt.get(key);
      if (old === undefined) nxt.set(key, { prefix: e.prefix, b, nb, s, st, hk });
      else {
        old.b = lse(old.b, b);
        old.nb = lse(old.nb, nb);
      }
    };
    cc.length = 0;
    cv.length = 0;
    for (let j = 0; j < K; j++) {
      const c = Number(topi[t * K + j]!);
      const v = topv[t * K + j]!;
      if (c !== 0 && v >= logFloor) {
        cc.push(c);
        cv.push(v);
      }
    }
    // Every beam's own entries first (the blank, and a repeat that collapses).
    for (const [p, e] of beams) {
      add(p, e, lse(e.b, e.nb) + b0, -Infinity, e.s, e.st, e.hk);
      const last = e.prefix.length ? e.prefix[e.prefix.length - 1]! : -1;
      for (let j = 0; j < cc.length; j++)
        if (cc[j] === last) add(p, e, -Infinity, e.nb + cv[j]!, e.s, e.st, e.hk);
    }
    let floor = -Infinity;
    if (beams.size >= beamW) {
      floor = Infinity;
      for (const e of nxt.values()) {
        const v = lse(e.b, e.nb) + e.s;
        if (v < floor) floor = v;
      }
    }
    const ext: [string, Beam, number, number][] = []; // (new prefix key, beam, class, log p of the new token)
    for (const [p, e] of beams) {
      const tot = lse(e.b, e.nb);
      const last = e.prefix.length ? e.prefix[e.prefix.length - 1]! : -1;
      for (let j = 0; j < cc.length; j++) {
        const c = cc[j]!;
        const lp = cv[j]!;
        // after a blank, the same class is a new token
        const newFrom = c === last ? e.b + lp : tot + lp;
        if (newFrom === -Infinity) continue;
        const q = p + String.fromCharCode(c);
        if (nxt.has(q)) add(q, e, -Infinity, newFrom, e.s, e.st, e.hk);
        else if (newFrom + e.s + reach >= floor - 1e-9) ext.push([q, e, c, newFrom]);
      }
    }
    for (const [q, e, c, newFrom] of ext) {
      const lmp = lm.logpPacked(e.hk, c + 1);
      const hk = N1 ? [...e.hk.slice(1), c + 1] : [];
      const key = q;
      const old = nxt.get(key);
      const s = e.s + alpha * lmp + beta;
      if (old === undefined)
        nxt.set(key, {
          prefix: [...e.prefix, c],
          b: -Infinity,
          nb: newFrom,
          s,
          st: [...e.st, t],
          hk,
        });
      else {
        old.b = lse(old.b, -Infinity);
        old.nb = lse(old.nb, newFrom);
      }
    }
    const items = [...nxt.entries()].map(([p, e]) => [p, e, -(lse(e.b, e.nb) + e.s)] as const);
    items.sort((x, y) => (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0)); // stable, like sorted()
    beams = new Map(items.slice(0, beamW).map(([p, e]) => [p, e]));
  }
  let best: Beam | null = null;
  let top = -Infinity;
  for (const e of beams.values()) {
    const v = lse(e.b, e.nb) + e.s;
    if (best === null || v > top) {
      best = e;
      top = v;
    }
  }
  return [best!.prefix.slice(), best!.st.slice()];
}
