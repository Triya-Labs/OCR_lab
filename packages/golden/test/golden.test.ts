import { describe, expect, it } from 'vitest';
import { configDir, fixtures, goldenPages, loadArray, type ArrayRef } from '../src';

describe('golden data access', () => {
  it('lists the fixtures (22 before indra-ocr 1.1 added its own), each with a hash', () => {
    expect(fixtures().length).toBeGreaterThanOrEqual(22);
    for (const f of fixtures()) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('loads stored arrays and verifies their hash', () => {
    const page = goldenPages('digital-article', 'auto')[0]!;
    const run = page.steps!.find((s) => s.step === 'run:det') as unknown as {
      outputs: Record<string, ArrayRef>;
    };
    const out = loadArray(configDir('digital-article', 'auto'), run.outputs.out!);
    expect(out.dtype).toBe('float32');
    expect(out.shape.slice(0, 2)).toEqual([1, 3]);
    expect(out.data.length).toBe(out.shape.reduce((a, b) => a * b, 1));
  });
});
