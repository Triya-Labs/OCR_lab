// The ocr-lab Worker: static assets (the PWA) + /packs/* from R2.
// Static assets are served by Cloudflare before this code runs (headers from
// apps/web/public/_headers); only /packs/* and /share reach fetch()
// (run_worker_first).

import { PACKS_PATH } from '@ocr-lab/packs';
import { withSecurityHeaders } from './headers';
import { handlePacks } from './packs';
import { handleShare, SHARE_PATH } from './share';

export interface Env {
  ASSETS: Fetcher;
  PACKS: R2Bucket;
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === SHARE_PATH) return withSecurityHeaders(handleShare(req));
    if (url.pathname.startsWith(PACKS_PATH)) {
      const res = await handlePacks(req, {
        bucket: env.PACKS,
        fetchUpstream: (u) => fetch(u, { redirect: 'follow' }),
        fixedLength: (body, n) => body.pipeThrough(new FixedLengthStream(n)),
      });
      return withSecurityHeaders(res);
    }
    return withSecurityHeaders(await env.ASSETS.fetch(req));
  },
} satisfies ExportedHandler<Env>;
