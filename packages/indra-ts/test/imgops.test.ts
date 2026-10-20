// imgops against OpenCV 5.0.0 (golden/_imgops, tools/reference/imgops_vectors.py).
// warpRowSumsU8 (estimate_skew's skipping row sums) is checked against the full warp.

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOLDEN, loadArray, readJson, type ArrayRef, type NdArray } from '@ocr-lab/golden';
import {
  connectedComponents4,
  connectedComponents8,
  resize,
  rot90,
  rotationMatrix2D,
  warpAffineF32Constant,
  warpAffineU8Constant,
  warpAffineU8Replicate,
  warpRowSumsU8,
  type GrayU8,
} from '../src';

const DIR = join(GOLDEN, '_imgops');
interface Case {
  op: string;
  src: string;
  why?: string;
  crop?: [number, number, number, number] | null;
  w?: number;
  h?: number;
  interp?: 'area' | 'linear';
  center?: [number, number];
  angle?: number;
  M?: number[][];
  n?: number;
  out?: ArrayRef;
  labels?: ArrayRef;
  stats?: ArrayRef;
}
const data = readJson<{ inputs: Record<string, ArrayRef>; cases: Case[] }>(join(DIR, 'cases.json'));
const inputs = new Map<string, NdArray>();
const input = (k: string) => {
  if (!inputs.has(k)) inputs.set(k, loadArray(DIR, data.inputs[k]!));
  return inputs.get(k)!;
};
const gray = (a: NdArray): GrayU8 => ({
  width: a.shape[1]!,
  height: a.shape[0]!,
  data: a.data as Uint8Array,
});

function crop(img: GrayU8, c: [number, number, number, number] | null | undefined): GrayU8 {
  if (!c) return img;
  const [x0, y0, x1, y1] = c;
  const w = x1 - x0;
  const out = new Uint8Array(w * (y1 - y0));
  for (let y = y0; y < y1; y++)
    out.set(img.data.subarray(y * img.width + x0, y * img.width + x1), (y - y0) * w);
  return { width: w, height: y1 - y0, data: out };
}

describe('resize matches cv2.resize bit for bit', () => {
  for (const c of data.cases.filter((x) => x.op === 'resize')) {
    it(`${c.interp} ${c.src} -> ${c.w}x${c.h}: ${c.why}`, () => {
      const src = crop(gray(input(c.src)), c.crop);
      const got = resize(src, c.w!, c.h!, c.interp!);
      const want = loadArray(DIR, c.out!);
      expect([got.height, got.width]).toEqual(want.shape);
      let diff = 0;
      for (let i = 0; i < got.data.length; i++) if (got.data[i] !== want.data[i]) diff++;
      expect(diff, `${diff} of ${got.data.length} pixels differ`).toBe(0);
    });
  }
});

describe('getRotationMatrix2D', () => {
  for (const c of data.cases.filter((x) => x.op.startsWith('warp'))) {
    it(`angle ${c.angle}`, () => {
      const M = rotationMatrix2D(c.center![0], c.center![1], c.angle!);
      const want = c.M!.flat();
      for (let i = 0; i < 6; i++) expect(Math.abs(M[i]! - want[i]!)).toBeLessThan(1e-12);
    });
  }
});

describe('warpAffine matches cv2.warpAffine bit for bit', () => {
  const name: Record<string, string> = {
    warp_u8_replicate: 'uint8 replicate',
    warp_u8_const: 'uint8 constant',
    warp_f32_const: 'float32 constant',
  };
  for (const c of data.cases.filter((x) => x.op.startsWith('warp'))) {
    it(`${name[c.op] ?? c.op}, ${c.angle} deg`, () => {
      const a = input(c.src);
      const img = { width: a.shape[1]!, height: a.shape[0]! };
      const M = c.M!.flat();
      const got =
        c.op === 'warp_u8_replicate'
          ? warpAffineU8Replicate({ ...img, data: a.data as Uint8Array }, M).data
          : c.op === 'warp_u8_const'
            ? warpAffineU8Constant({ ...img, data: a.data as Uint8Array }, M).data
            : warpAffineF32Constant({ ...img, data: a.data as Float32Array }, M).data;
      const want = loadArray(DIR, c.out!).data;
      let diff = 0;
      for (let i = 0; i < want.length; i++) if (got[i] !== want[i]) diff++;
      expect(diff, `${diff} of ${want.length} pixels differ`).toBe(0);
      if (c.op === 'warp_u8_const') {
        // estimate_skew's row sums, with the blank pixels skipped
        const rows = warpRowSumsU8(
          { ...img, data: a.data as Uint8Array },
          M,
          new Float64Array(img.height),
        );
        const sums = Array.from({ length: img.height }, (_, y) => {
          let t = 0;
          for (let x = 0; x < img.width; x++) t += want[y * img.width + x] as number;
          return t;
        });
        expect(Array.from(rows)).toEqual(sums);
      }
    });
  }
});

describe('connectedComponentsWithStats (connectivity 4 and 8)', () => {
  for (const c of data.cases.filter((x) => x.op === 'cc4' || x.op === 'cc8')) {
    it(`${c.op} ${c.src}`, () => {
      const m = input(c.src);
      const cc = c.op === 'cc4' ? connectedComponents4 : connectedComponents8;
      const got = cc(m.data as Uint8Array, m.shape[1]!, m.shape[0]!);
      expect(got.n).toBe(c.n);
      expect(Array.from(got.labels)).toEqual(
        Array.from(loadArray(DIR, c.labels!).data as Int32Array),
      );
      expect(Array.from(got.stats)).toEqual(
        Array.from(loadArray(DIR, c.stats!).data as Int32Array),
      );
    });
  }
});

describe('rot90 (np.rot90)', () => {
  // 2 x 3 image [[1,2,3],[4,5,6]]
  const img: GrayU8 = { width: 3, height: 2, data: Uint8Array.from([1, 2, 3, 4, 5, 6]) };
  it('k=1 (counter-clockwise)', () => {
    expect(rot90(img, 1)).toEqual({
      width: 2,
      height: 3,
      data: Uint8Array.from([3, 6, 2, 5, 1, 4]),
    });
  });
  it('k=-1 (clockwise)', () => {
    expect(rot90(img, -1)).toEqual({
      width: 2,
      height: 3,
      data: Uint8Array.from([4, 1, 5, 2, 6, 3]),
    });
  });
  it('k=2 and k=4', () => {
    expect(Array.from(rot90(img, 2).data)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(rot90(img, 4)).toEqual(img);
  });
});
