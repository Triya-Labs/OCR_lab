// The PWA's share target (POST /share). The service worker answers it in the
// browser, so a shared PDF stays on the device. This route only runs when no
// service worker is in control (the app was never loaded on this origin): the
// body is never read or stored, and the browser is sent back to the app.

export const SHARE_PATH = '/share';

export function handleShare(req: Request): Response {
  if (req.method !== 'POST' && req.method !== 'GET')
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } });
  return new Response(null, {
    status: 303,
    headers: { Location: '/?share=unavailable', 'Cache-Control': 'no-store' },
  });
}
