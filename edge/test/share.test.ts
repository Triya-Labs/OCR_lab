import { describe, expect, it } from 'vitest';
import { handleShare } from '../src/share';

describe('share target fallback', () => {
  it('sends the browser back to the app without reading the body', async () => {
    let read = false;
    const body = new ReadableStream(
      {
        pull() {
          read = true;
        },
      },
      { highWaterMark: 0 }, // pulled only when someone reads
    );
    const req = new Request('https://lab.example/share', {
      method: 'POST',
      body,
      duplex: 'half',
    } as RequestInit);
    const res = handleShare(req);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('/?share=unavailable');
    await new Promise((r) => setTimeout(r, 10));
    expect(read).toBe(false);
  });

  it('allows only GET and POST', () => {
    expect(handleShare(new Request('https://lab.example/share', { method: 'PUT' })).status).toBe(
      405,
    );
  });
});
