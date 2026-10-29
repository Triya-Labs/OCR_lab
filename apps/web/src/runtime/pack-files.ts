// Where the workers get their files: the verified packs, served from the packs
// cache by the service worker (so this works offline once installed).

import { PACKS, packFileUrl } from '@ocr-lab/packs';

export const RUNTIME_ORT = 'runtime-ort@1.30.0';
export const RUNTIME_PDFIUM = 'runtime-pdfium@2.15.1';
export const RUNTIME_TESSERACT = 'runtime-tesseract@7.0.0';
/** Tesseract's English data; every language pack shares its directory (tesseract.js langPath). */
export const TESSDATA_ENG = 'tess-eng@4.0.0';

export function runtimeUrl(packId: string): string {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error(`unknown pack ${packId}`);
  return packFileUrl(pack, pack.files[0]!);
}

/** One named file of a runtime pack (packs with several files). */
export function runtimeFileUrl(packId: string, name: string): string {
  const pack = PACKS.find((p) => p.id === packId);
  const file = pack?.files.find((f) => f.name === name);
  if (!pack || !file) throw new Error(`unknown runtime file ${packId}/${name}`);
  return packFileUrl(pack, file);
}

export function modelUrl(name: string): string {
  for (const p of PACKS) for (const f of p.files) if (f.name === name) return packFileUrl(p, f);
  throw new Error(`unknown model ${name}`);
}

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}
