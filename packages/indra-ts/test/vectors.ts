// The Python test vectors of make-vectors.py (indra-ocr 1.1.2 run directly).

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export function vectors<T = unknown>(name: string): T {
  const url = new URL(`./data/${name}`, import.meta.url);
  const raw = readFileSync(url);
  const text = name.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text) as T;
}

export function vectorBytes(name: string): Uint8Array {
  const raw = readFileSync(new URL(`./data/${name}`, import.meta.url));
  return new Uint8Array(name.endsWith('.gz') ? gunzipSync(raw) : raw);
}
