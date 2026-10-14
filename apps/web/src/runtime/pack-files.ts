// Where the workers get their files: the verified packs, served from the packs
// cache by the service worker (so this works offline once installed).

import { PACKS, packFileUrl } from '@ocr-lab/packs';

export const RUNTIME_ORT = 'runtime-ort@1.30.0';
export const RUNTIME_PDFIUM = 'runtime-pdfium@2.15.1';

export function runtimeUrl(packId: string): string {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error(`unknown pack ${packId}`);
  return packFileUrl(pack, pack.files[0]!);
}

export function modelUrl(name: string): string {
  for (const p of PACKS)
    for (const f of p.files) if (f.name === name && p.origin === 'r2') return packFileUrl(p, f);
  throw new Error(`unknown model ${name}`);
}

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}
