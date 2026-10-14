import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fixtureBytes } from '../../../packages/golden/src/index';
import { Pdfium } from '../../../packages/pdfium/src/index';
import { estimateSkew, resize, rotationMatrix2D, warpAffineF32Constant, pairwiseSumF32, pyRound } from '../../../packages/indra-ts/src';
const f32 = Math.fround;
const require = createRequire(import.meta.url);
const pdfium = await Pdfium.load(readFileSync(createRequire(new URL('../../../packages/pdfium/package.json', import.meta.url).pathname).resolve('@embedpdf/pdfium/pdfium.wasm')));
const mod = await WebAssembly.instantiate(readFileSync(new URL('./skew.wasm', import.meta.url)));
const ex = mod.instance.exports as { memory: WebAssembly.Memory; sharpness: (...a: number[]) => number; heap_base: () => number };
function invert(M: number[]) { const m = M.slice(); let D = m[0]! * m[4]! - m[1]! * m[3]!; D = D !== 0 ? 1 / D : 0; const A11 = m[4]! * D, A22 = m[0]! * D; m[0] = A11; m[1]! *= -D; m[3]! *= -D; m[4] = A22; const b1 = -m[0] * m[2]! - m[1]! * m[5]!, b2 = -m[3]! * m[2]! - m[4] * m[5]!; m[2] = b1; m[5] = b2; return m.map(f32); }
for (const fx of ['scan-article', 'scan-skew', 'scan-rot90']) {
  const doc = pdfium.open(fixtureBytes(fx));
  const gray = doc.page(0).renderGray(200 / 72);
  doc.close();
  const { width: w, height: h } = gray;
  const s = 800 / Math.max(h, w);
  const sw = Math.max(1, pyRound(w * s)), sh = Math.max(1, pyRound(h * s));
  const small = resize(gray, sw, sh, 'area');
  const ink = new Float32Array(sw * sh);
  for (let i = 0; i < ink.length; i++) ink[i] = f32(f32(255 - small.data[i]!) / 255);
  const base = ex.heap_base();
  const need = base + 4 * (sw * sh * 2 + 2 * sh + 8);
  if (ex.memory.buffer.byteLength < need) ex.memory.grow(Math.ceil((need - ex.memory.buffer.byteLength) / 65536));
  const src = base, mp = src + 4 * sw * sh, work = mp + 32;
  new Float32Array(ex.memory.buffer, src, sw * sh).set(ink);
  let diff = 0;
  let tJs = 0, tW = 0;
  for (let a = -5; a <= 5; a += 0.1) {
    const M = rotationMatrix2D(sw / 2, sh / 2, a, 1.0);
    let t0 = performance.now();
    const r = warpAffineF32Constant({ width: sw, height: sh, data: ink }, M);
    const p = new Float32Array(sh); for (let y = 0; y < sh; y++) p[y] = pairwiseSumF32(r.data, y * sw, sw);
    const d = new Float32Array(sh - 1); for (let y = 0; y + 1 < sh; y++) { const v = f32(p[y + 1]! - p[y]!); d[y] = f32(v * v); }
    const js = pairwiseSumF32(d);
    tJs += performance.now() - t0;
    t0 = performance.now();
    new Float32Array(ex.memory.buffer, mp, 6).set(invert(M));
    const wv = ex.sharpness(src, sw, sh, mp, Math.floor(sw / 16) * 16, work);
    tW += performance.now() - t0;
    if (wv !== js) diff++;
  }
  console.log(fx, `${sw}x${sh}`, 'differing angles', diff, 'js', (tJs / 101).toFixed(1), 'ms/angle', 'wasm', (tW / 101).toFixed(1), 'ms/angle');
  void estimateSkew;
}
