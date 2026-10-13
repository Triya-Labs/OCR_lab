import { describe, expect, it } from 'vitest';
import { PACKS, packFiles, resolveKey, packBytes } from '../src';

describe('pack manifest', () => {
  it('has unique R2 keys and well-formed hashes', () => {
    const keys = packFiles().map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of packFiles()) {
      expect(f.file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.file.bytes).toBeGreaterThan(0);
      expect(f.upstreamUrl.startsWith('https://huggingface.co/datalab-to/indra-ocr/resolve/')).toBe(
        true,
      );
    }
  });

  it('pins upstream to a commit, never a branch or tag', () => {
    for (const p of PACKS.filter((x) => x.origin === 'r2'))
      expect(p.upstream).toMatch(/\/resolve\/[0-9a-f]{40}$/);
  });

  it('resolves keys and rejects unknown ones', () => {
    expect(resolveKey('indra/v3.1/rec.onnx')?.file.name).toBe('rec.onnx');
    expect(resolveKey('indra/v3.1/../secret')).toBeUndefined();
    expect(resolveKey('other.bin')).toBeUndefined();
  });

  it('core pack is the ~8.9 MB documented in the research findings', () => {
    const core = PACKS.find((p) => p.id === 'indra-core@v3.1')!;
    expect(packBytes(core)).toBeGreaterThan(8.8e6);
    expect(packBytes(core)).toBeLessThan(9.0e6);
  });
});
