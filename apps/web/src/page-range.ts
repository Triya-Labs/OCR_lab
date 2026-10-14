// The options bar's page range: "1-3, 5, 8-" (1-based, inclusive) → page indices.

export type PageRange = { pages: number[] } | { error: string };

/** Pages of a `count`-page document named by `spec`, ascending; empty or "all" is every page. */
export function parsePageRange(spec: string, count: number): PageRange {
  const s = spec.trim().toLowerCase();
  if (!s || s === 'all') return { pages: Array.from({ length: count }, (_, i) => i) };
  const set = new Set<number>();
  for (const part of s.split(',')) {
    const m = /^\s*(\d*)\s*(?:(-)\s*(\d*))?\s*$/.exec(part);
    if (!m || (!m[1] && !m[3])) return { error: `"${part.trim()}" is not a page or a range` };
    const a = m[1] ? Number(m[1]) : 1;
    const b = m[2] ? (m[3] ? Number(m[3]) : count) : a;
    if (a < 1 || b < a) return { error: `"${part.trim()}" is not a valid range` };
    if (a > count) return { error: `page ${a} is past the end (${count} pages)` };
    for (let p = a; p <= Math.min(b, count); p++) set.add(p - 1);
  }
  return { pages: [...set].sort((x, y) => x - y) };
}
