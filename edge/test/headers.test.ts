import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECURITY_HEADERS } from '../src/headers';

describe('security headers', () => {
  it('apps/web/public/_headers applies the same set to every static asset', () => {
    const file = readFileSync(new URL('../../apps/web/public/_headers', import.meta.url), 'utf8');
    const block = file.split(/\r?\n/);
    const start = block.indexOf('/*');
    expect(start).toBeGreaterThanOrEqual(0);
    const lines = new Map<string, string>();
    for (const l of block.slice(start + 1)) {
      if (!/^\s+\S/.test(l)) break;
      const i = l.indexOf(':');
      lines.set(l.slice(0, i).trim(), l.slice(i + 1).trim());
    }
    expect(Object.fromEntries(lines)).toEqual(SECURITY_HEADERS);
  });
});
