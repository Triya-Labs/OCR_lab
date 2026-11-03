import { useEffect, useState } from 'react';

let updatingHere = false;
/** Call before this tab activates a new version (the update banner's Reload). */
export function markUpdatingHere() {
  updatingHere = true;
}

/**
 * True once another window installed a new version of the app: the new service
 * worker then controls this tab too and has dropped the old version's files, so
 * this tab's lazy parts (Word and Excel export, new page workers) can no longer
 * load. The tab has to reload; it says so instead of failing later.
 */
export function useReplacedShell(): boolean {
  const [replaced, setReplaced] = useState(false);
  useEffect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    // A first install taking control is no replacement: there was no old version.
    if (!sw?.controller) return;
    const on = () => {
      if (!updatingHere) setReplaced(true);
    };
    sw.addEventListener('controllerchange', on);
    return () => sw.removeEventListener('controllerchange', on);
  }, []);
  return replaced;
}
