// "Report a problem" links stay under GitHub's URL limit, counted as encoded.
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('__APP_VERSION__', '0.0.0-test');
const { issueUrl, MAX_URL } = await import('../src/report');

describe('issueUrl', () => {
  it('keeps a long diagnostics report within the limit once URL-encoded', () => {
    // JSON punctuation and newlines take 3 bytes each when encoded.
    const diagnostics = JSON.stringify(
      Array.from({ length: 400 }, (_, i) => ({ page: i, ms: 1234.5, stage: 'rec' })),
      null,
      2,
    );
    const url = issueUrl({ title: 'Problem', error: '"x":{}'.repeat(400), diagnostics });
    expect(url.length).toBeLessThanOrEqual(MAX_URL);
    const body = new URL(url).searchParams.get('body')!;
    expect(body).toContain('**Error shown:**');
    expect(body).toContain('… (truncated)');
    expect(body).toContain('</details>');
  });

  it('keeps a short report whole', () => {
    const url = issueUrl({ error: 'boom', diagnostics: '{"a":1}' });
    const body = new URL(url).searchParams.get('body')!;
    expect(body).toContain('boom');
    expect(body).toContain('{"a":1}');
    expect(body).not.toContain('truncated');
  });
});
