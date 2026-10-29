import { useCallback, useEffect, useState } from 'react';
import { PACKS, type Pack } from '@ocr-lab/packs';
import {
  installPack,
  packStatus,
  removePack,
  PACKS_CACHE,
  type InstallProgress,
  type PackStatus,
} from '@ocr-lab/packs/browser';

export interface PacksState {
  /** The cache was read once (status is meaningful). */
  loaded: boolean;
  status: Record<string, PackStatus>;
  progress: Record<string, InstallProgress | undefined>;
  errors: Record<string, string | undefined>;
  persisted: boolean | null;
  usage: number | null;
  /** Download, verify and cache a pack; false when it failed (the error is in `errors`). */
  install: (pack: Pack) => Promise<boolean>;
  remove: (pack: Pack) => Promise<void>;
  /** Remove every downloaded pack (Settings → Free up space). */
  removeAll: () => Promise<void>;
  persist: () => Promise<void>;
}

const cacheAvailable = typeof caches !== 'undefined';

export function usePacks(): PacksState {
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<Record<string, PackStatus>>({});
  const [progress, setProgress] = useState<Record<string, InstallProgress | undefined>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    if (!cacheAvailable) return;
    const cache = await caches.open(PACKS_CACHE);
    const entries = await Promise.all(
      PACKS.map(async (p) => [p.id, await packStatus(p, cache)] as const),
    );
    setStatus(Object.fromEntries(entries));
    setLoaded(true);
    const est = await navigator.storage?.estimate?.();
    setUsage(est?.usage ?? null);
    setPersisted((await navigator.storage?.persisted?.()) ?? null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const install = useCallback(
    async (pack: Pack) => {
      setErrors((e) => ({ ...e, [pack.id]: undefined }));
      try {
        const cache = await caches.open(PACKS_CACHE);
        await installPack(pack, {
          cache,
          onProgress: (p) => setProgress((s) => ({ ...s, [pack.id]: p })),
        });
        // Ask the browser not to evict the models under storage pressure.
        if (navigator.storage?.persist) setPersisted(await navigator.storage.persist());
        return true;
      } catch (e) {
        setErrors((s) => ({ ...s, [pack.id]: (e as Error).message }));
        return false;
      } finally {
        setProgress((s) => ({ ...s, [pack.id]: undefined }));
        await refresh();
      }
    },
    [refresh],
  );

  const remove = useCallback(
    async (pack: Pack) => {
      const cache = await caches.open(PACKS_CACHE);
      await removePack(
        pack,
        cache,
        PACKS.filter((p) => p.id !== pack.id && status[p.id]?.complete),
      );
      await refresh();
    },
    [refresh, status],
  );

  const removeAll = useCallback(async () => {
    const cache = await caches.open(PACKS_CACHE);
    for (const p of PACKS) await removePack(p, cache);
    await refresh();
  }, [refresh]);

  /** Ask the browser again to keep the files under storage pressure. */
  const persist = useCallback(async () => {
    if (navigator.storage?.persist) setPersisted(await navigator.storage.persist());
  }, []);

  return {
    loaded,
    status,
    progress,
    errors,
    persisted,
    usage,
    install,
    remove,
    removeAll,
    persist,
  };
}
