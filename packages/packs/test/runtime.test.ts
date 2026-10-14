// Static (runtime) packs are copied from node_modules at build time: their bytes
// must be exactly what packs.json pins, so a dependency bump forces a manifest update.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PACKS, packFileUrl } from '../src';
import { runtimeSource } from '../runtime-sources.mjs';

describe('runtime packs', () => {
  const statics = PACKS.filter((p) => p.origin === 'static');
  it('exist for ONNX Runtime, PDFium and Tesseract (optional)', () => {
    expect(statics.map((p) => p.id).sort()).toEqual([
      'runtime-ort@1.30.0',
      'runtime-pdfium@2.15.1',
      'runtime-tesseract@7.0.0',
    ]);
  });
  for (const pack of statics) {
    for (const f of pack.files) {
      it(`${pack.id}/${f.name} matches the pinned dependency`, () => {
        const bytes = readFileSync(runtimeSource(pack.id, f.name));
        expect(bytes.length).toBe(f.bytes);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256);
        expect(packFileUrl(pack, f)).toBe(`/runtime/${pack.prefix}/${f.name}`);
      });
    }
  }
});
