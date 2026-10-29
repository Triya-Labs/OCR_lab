// The runtime packs (ONNX Runtime, PDFium, Tesseract) are downloaded from R2, but
// the app bundles their JavaScript from node_modules: the bytes in R2 must be
// exactly the pinned dependency's, so a dependency bump forces a manifest update.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PACKS, packFileUrl } from '../src';
import { RUNTIME_FILES, runtimeSource } from '../runtime-sources.mjs';

describe('runtime packs', () => {
  it('exist for ONNX Runtime, PDFium and Tesseract', () => {
    expect(PACKS.filter((p) => p.id.startsWith('runtime-')).map((p) => p.id)).toEqual([
      'runtime-ort@1.30.0',
      'runtime-pdfium@2.15.1',
      'runtime-tesseract@7.0.0',
    ]);
  });
  for (const [id, name] of RUNTIME_FILES) {
    it(`${id}/${name} matches the pinned dependency`, () => {
      const pack = PACKS.find((p) => p.id === id)!;
      const f = pack.files.find((x) => x.name === name)!;
      const bytes = readFileSync(runtimeSource(id, name));
      expect(bytes.length).toBe(f.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256);
      expect(packFileUrl(pack, f)).toBe(`/packs/${pack.prefix}/${name}`);
      // The upstream path names the same package version as the dependency.
      expect(f.path).toMatch(/@\d+\.\d+\.\d+\//);
    });
  }
});
