/// <reference lib="webworker" />
// Service worker: precached app shell + read-only access to verified packs.
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { PACKS } from '@ocr-lab/packs';
import { migratePacks, PACKS_CACHE } from '@ocr-lab/packs/browser';
import { SHARE_CACHE, SHARE_KEY, SHARE_NAME_HEADER } from './share';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// A new version's manifest may drop packs (S11: the indra/v3.1 models): when
// this worker takes over, files no current pack lists leave the packs cache,
// and unchanged ones (same sha256) move to their new path without a download.
// Here rather than in the page, so an older tab never prunes newer packs; pages
// wait for activation before this worker answers them.
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .open(PACKS_CACHE)
      .then((cache) => migratePacks(PACKS, cache))
      .catch(() => undefined),
  );
});
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/packs\//] }),
);

const sameOrigin = (url: URL) => url.origin === self.location.origin;

// The manifest: network first so new pack versions are seen, the cached copy offline.
registerRoute(
  ({ url }) => sameOrigin(url) && url.pathname === '/packs/manifest.json',
  async ({ request }) => {
    const cache = await caches.open(PACKS_CACHE);
    try {
      const res = await fetch(request, { cache: 'no-store' });
      if (res.ok) await cache.put('/packs/manifest.json', res.clone());
      return res;
    } catch {
      return (await cache.match('/packs/manifest.json')) ?? Response.error();
    }
  },
);

// Pack files (models from R2, WASM runtimes from static assets): cache first. Only
// the installer writes them, after their sha256 checks out.
registerRoute(
  ({ url, request }) =>
    sameOrigin(url) &&
    (url.pathname.startsWith('/packs/') || url.pathname.startsWith('/runtime/')) &&
    request.method === 'GET',
  async ({ request, url }) => {
    const hit = await (await caches.open(PACKS_CACHE)).match(url.pathname);
    return hit ?? fetch(request);
  },
);

// Share target (manifest share_target): the shared PDF stays in this browser.
registerRoute(
  ({ url }) => sameOrigin(url) && url.pathname === '/share',
  async ({ request }) => {
    try {
      const form = await request.formData();
      const file = [...form.values()].find(
        (v): v is File =>
          v instanceof File && (v.type === 'application/pdf' || /\.pdf$/i.test(v.name)),
      );
      if (!file) return Response.redirect('/?share=none', 303);
      const cache = await caches.open(SHARE_CACHE);
      await cache.put(
        SHARE_KEY,
        new Response(file, {
          headers: {
            'Content-Type': 'application/pdf',
            [SHARE_NAME_HEADER]: encodeURIComponent(file.name || 'shared.pdf'),
          },
        }),
      );
      return Response.redirect('/?share=1', 303);
    } catch {
      return Response.redirect('/?share=failed', 303);
    }
  },
  'POST',
);

self.addEventListener('message', (e) => {
  if ((e.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
