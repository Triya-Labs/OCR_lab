import { useEffect, useState } from 'react';
import { SHARE_CACHE, SHARE_KEY, SHARE_NAME_HEADER } from '../share';

/**
 * A PDF shared to the installed app (manifest share_target): the service worker
 * left it in a cache and redirected to /?share=1. Returns a message when the
 * share could not be taken.
 */
export function useSharedFile(onFile: (file: File) => void): string | null {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const share = q.get('share');
    if (!share) return;
    history.replaceState(null, '', location.pathname + location.hash);
    if (share !== '1') {
      setMessage(
        share === 'none'
          ? 'Nothing to open: the share held no PDF.'
          : 'The shared file could not be opened. Open the app once, then share again.',
      );
      return;
    }
    void (async () => {
      const cache = await caches.open(SHARE_CACHE);
      const res = await cache.match(SHARE_KEY);
      await cache.delete(SHARE_KEY);
      if (!res) return setMessage('The shared file is no longer available.');
      const name = decodeURIComponent(res.headers.get(SHARE_NAME_HEADER) ?? 'shared.pdf');
      onFile(new File([await res.blob()], name, { type: 'application/pdf' }));
    })().catch((e: unknown) => setMessage(`The shared file could not be opened: ${String(e)}`));
  }, [onFile]);
  return message;
}
