// The diagnostics report holds the run's facts but no document content.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, type PageResult } from '@ocr-lab/engine-api';
import { REPO } from '@ocr-lab/golden';
import { diagnostics } from '../src/diagnostics';
import type { OcrState } from '../src/hooks/useOcr';

const pages = (
  JSON.parse(
    readFileSync(join(REPO, 'packages/formats/test/data/multipage-mixed.auto.json'), 'utf8'),
  ) as { pages: PageResult[] }
).pages;

const ocr: OcrState = {
  status: 'done',
  run: { pageCount: 3, pages, done: 3, inOrder: 3, cancelled: false, ms: 8123.4, order: [0, 1, 2] },
  stages: {},
  arrivals: [0, 1, 2],
  info: {
    fileName: 'Private Medical Record.pdf',
    fileSize: 271_000,
    options: DEFAULT_OPTIONS,
    workers: 3,
    threads: 1,
    planSource: 'device',
    startedAt: 0,
  },
};

describe('diagnostics', () => {
  const input = {
    version: 'abc1234',
    userAgent: 'test',
    crossOriginIsolated: true,
    hardwareConcurrency: 8,
    deviceMemoryGB: 8,
    serviceWorker: true,
    engine: { status: 'ready' },
    packs: {
      'indra-core@v1.1': { complete: true },
      'indra-rtl@v1.1': { complete: true },
      'indra-cjk@v1.1': { complete: false },
    },
    storageUsage: 123,
    pool: { workers: 3, threadsPerWorker: 1, source: 'device', maxPagePixels: 1e8 },
    ocr,
  };
  const report = diagnostics(input);
  const text = JSON.stringify(report);

  it('describes the run page by page', () => {
    expect(report.lastRun!.pages.map((p) => [p.index, p.source, p.lines])).toEqual(
      pages.map((p) => [p.index, p.source, p.lines.length]),
    );
    expect(report.lastRun!.ms).toBe(8123);
  });

  it('holds no document content: no file name, no text', () => {
    expect(text).not.toContain('Private Medical Record');
    for (const p of pages)
      for (const l of p.lines) if (l.text.length > 3) expect(text).not.toContain(l.text);
    expect(text).not.toContain('Sediment');
  });

  it('lists the installed script packs', () => {
    expect(report.scripts).toEqual(['rtl']);
    expect(report.lastRun!.pages.every((p) => p.vertical === false)).toBe(true);
  });

  it('is empty of runs before the first one', () => {
    expect(diagnostics({ ...input, ocr: { status: 'idle' } }).lastRun).toBeNull();
  });
});
