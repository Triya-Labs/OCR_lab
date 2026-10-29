import { describe, expect, it } from 'vitest';
import { PACKS, packFiles, resolveKey, packBytes } from '../src';

describe('pack manifest', () => {
  it('has unique R2 keys and well-formed hashes', () => {
    const keys = packFiles().map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of packFiles()) {
      expect(f.file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.file.bytes).toBeGreaterThan(0);
      expect(f.path).toBe(`/packs/${f.key}`);
    }
  });

  it('has unique file names across packs (one flat .cache/models directory)', () => {
    const names = packFiles().map((f) => f.file.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('pins every upstream: a Hugging Face commit or an exact npm version', () => {
    for (const f of packFiles()) {
      if (f.pack.id.startsWith('indra-'))
        expect(f.upstreamUrl).toMatch(
          /^https:\/\/huggingface\.co\/datalab-to\/indra-ocr\/resolve\/[0-9a-f]{40}\/[^/]+$/,
        );
      else
        expect(f.upstreamUrl).toMatch(
          /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+\//,
        );
      expect(f.upstreamUrl.endsWith('/' + f.file.name)).toBe(true);
    }
  });

  it('has Tesseract data for English plus Hindi, Spanish, French, Arabic and Chinese', () => {
    const tess = PACKS.filter((p) => p.id.startsWith('tess-'));
    expect(tess.map((p) => p.id)).toEqual(
      ['eng', 'hin', 'spa', 'fra', 'ara', 'chi_sim'].map((l) => `tess-${l}@4.0.0`),
    );
    // One directory: tesseract.js loads every language from the same langPath.
    expect(new Set(tess.map((p) => p.prefix))).toEqual(new Set(['tessdata/4.0.0_best_int']));
    expect(tess.filter((p) => !p.optional).map((p) => p.id)).toEqual(['tess-eng@4.0.0']);
  });

  it('resolves keys and rejects unknown ones', () => {
    expect(resolveKey('indra/v1.1/rec.onnx')?.file.name).toBe('rec.onnx');
    expect(resolveKey('indra/v1.1/lm_cjk.npz')?.pack.id).toBe('indra-cjk@v1.1');
    expect(resolveKey('indra/v1.1/../secret')).toBeUndefined();
    // The previous model set is gone: nothing serves or pulls it any more.
    expect(resolveKey('indra/v3.1/rec.onnx')).toBeUndefined();
    expect(resolveKey('other.bin')).toBeUndefined();
  });

  it('the Indra packs share one prefix and no file name (one flat model directory)', () => {
    const indra = PACKS.filter((p) => p.id.startsWith('indra-'));
    expect(new Set(indra.map((p) => p.prefix))).toEqual(new Set(['indra/v1.1']));
    const names = indra.flatMap((p) => p.files.map((f) => f.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it('packs the indra-ocr 1.1.2 model set (06-indra-1.1-upgrade.md)', () => {
    const files = (id: string) =>
      PACKS.find((p) => p.id === id)!
        .files.map((f) => f.name)
        .sort();
    expect(files('indra-core@v1.1')).toEqual(
      [
        'det.onnx',
        'rec.onnx',
        'order.onnx',
        'orient.onnx',
        'script.onnx',
        'lm.npz',
        'meta.json',
        'LICENSE',
      ].sort(),
    );
    expect(files('indra-cjk@v1.1')).toEqual(['lm_cjk.npz', 'rec_cjk.onnx']);
    expect(files('indra-rtl@v1.1')).toEqual(['rec_rtl.onnx']);
    expect(files('indra-world@v1.1')).toEqual(['lm_world.npz', 'rec_world.onnx']);
    expect(PACKS.filter((p) => !p.optional).map((p) => p.id)).toEqual(
      expect.arrayContaining(['indra-core@v1.1']),
    );
    for (const id of ['indra-cjk@v1.1', 'indra-rtl@v1.1', 'indra-world@v1.1', 'indra-math@v1.1'])
      expect(PACKS.find((p) => p.id === id)!.optional).toBe(true);
  });

  it('pack sizes as documented (about 25 / 29.1 / 4.8 / 17.3 / 19.9 MB)', () => {
    const mb = (id: string) => packBytes(PACKS.find((p) => p.id === id)!) / 1e6;
    const sizes = { core: 25.0, cjk: 29.1, rtl: 4.8, world: 17.3, math: 19.9 };
    for (const [k, want] of Object.entries(sizes))
      expect(Math.abs(mb(`indra-${k}@v1.1`) - want), k).toBeLessThan(0.15);
  });
});
