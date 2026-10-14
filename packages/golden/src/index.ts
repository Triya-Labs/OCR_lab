// Test-only helpers (Node): the fixture PDFs and the golden data recorded from
// the pinned Python indra-ocr (tools/reference/README.md has the format).

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const REPO = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
export const FIXTURES = join(REPO, 'tools/fixtures');
export const GOLDEN = join(REPO, 'tools/reference/golden');

export interface FixtureMeta {
  name: string;
  file: string;
  pages: number;
  sha256: string;
  covers: string[];
  configs: string[];
  password?: string;
}

export function fixtures(): FixtureMeta[] {
  return JSON.parse(readFileSync(join(FIXTURES, 'fixtures.json'), 'utf8')).fixtures;
}

export function fixtureBytes(name: string): Uint8Array {
  const fx = fixtures().find((f) => f.name === name);
  if (!fx) throw new Error(`no fixture ${name}`);
  return new Uint8Array(readFileSync(join(FIXTURES, fx.file)));
}

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function sha256(bytes: ArrayBufferView): string {
  return createHash('sha256')
    .update(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    .digest('hex');
}

export interface ArrayRef {
  dtype: string;
  shape: number[];
  sha256: string;
  file?: string;
}

export type NumArray =
  Float32Array | Float64Array | Int32Array | Uint32Array | Uint8Array | BigInt64Array | Int16Array;

export interface NdArray {
  dtype: string;
  shape: number[];
  data: NumArray;
}

const DTYPES: Record<string, [string, new (b: ArrayBuffer) => NumArray]> = {
  '<f4': ['float32', Float32Array],
  '<f8': ['float64', Float64Array],
  '<i4': ['int32', Int32Array],
  '<u4': ['uint32', Uint32Array],
  '<i8': ['int64', BigInt64Array],
  '<i2': ['int16', Int16Array],
  '|u1': ['uint8', Uint8Array],
  '|b1': ['bool', Uint8Array],
};

/** Parse a (gzip'd or plain) .npy file. */
export function parseNpy(raw: Uint8Array): NdArray {
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : Buffer.from(raw);
  if (buf.toString('latin1', 1, 6) !== 'NUMPY') throw new Error('not a .npy file');
  const major = buf[6]!;
  const hlen = major >= 2 ? buf.readUInt32LE(8) : buf.readUInt16LE(8);
  const start = (major >= 2 ? 12 : 10) + hlen;
  const header = buf.toString('latin1', major >= 2 ? 12 : 10, start);
  const descr = /'descr':\s*'([^']+)'/.exec(header)![1]!;
  if (/'fortran_order':\s*True/.test(header)) throw new Error('fortran order not supported');
  const shape = /'shape':\s*\(([^)]*)\)/
    .exec(header)![1]!
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
  const spec = DTYPES[descr];
  if (!spec) throw new Error(`unsupported dtype ${descr}`);
  const body = buf.subarray(start);
  const ab = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
  return { dtype: spec[0], shape, data: new spec[1](ab) };
}

/** Load an array a golden step references, relative to its config directory. */
export function loadArray(dir: string, ref: ArrayRef): NdArray {
  if (!ref.file) throw new Error(`array ${ref.sha256} was recorded by hash only`);
  const a = parseNpy(new Uint8Array(readFileSync(join(dir, ref.file))));
  if (sha256(a.data) !== ref.sha256) throw new Error(`${ref.file}: sha256 mismatch`);
  return a;
}

export interface GoldenStep {
  step: string;
  [k: string]: unknown;
}

export interface GoldenPage {
  final: Record<string, unknown>;
  steps?: GoldenStep[];
  session_runs?: Record<string, number>;
}

export function configDir(fixture: string, config: string): string {
  return join(GOLDEN, fixture, config);
}

export function goldenPages(fixture: string, config: string): GoldenPage[] {
  const dir = configDir(fixture, config);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^page-\d+\.json$/.test(f))
    .sort((a, b) => Number(a.slice(5, -5)) - Number(b.slice(5, -5)))
    .map((f) => readJson<GoldenPage>(join(dir, f)));
}

/** golden/_pdfium/<fixture>/pdfium.json: raw PDFium facts per page (tools/reference/pdfium_dump.py). */
export interface PdfiumGoldenPage {
  index: number;
  size: [number, number];
  rotation: number;
  affine: number[][];
  chars: number;
  codes: ArrayRef;
  angles: ArrayRef;
  boxes: ArrayRef;
  box_ok: ArrayRef;
  objects: [number, number, number][];
  renders: { scale: number; shape: [number, number]; sha256: string }[];
}

export function pdfiumGolden(fixture: string): {
  dir: string;
  password: string | null;
  pages: PdfiumGoldenPage[];
} {
  const dir = join(GOLDEN, '_pdfium', fixture);
  const d = readJson<{ password: string | null; pages: PdfiumGoldenPage[] }>(
    join(dir, 'pdfium.json'),
  );
  return { dir, password: d.password, pages: d.pages };
}

/** A model file fetched by `pnpm models` (.cache/models) or tools/reference/fetch_models.py. */
export function modelPath(name: string): string {
  for (const dir of [join(REPO, '.cache/models'), join(REPO, 'tools/reference/.models/files')]) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  throw new Error(`model ${name} not found: run \`pnpm models\` first`);
}

export function modelBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(modelPath(name)));
}
