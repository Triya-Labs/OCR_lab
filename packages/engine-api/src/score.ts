// Text metrics for comparing engines (S10): the Compare tab and the benchmark
// runner score with these. Texts are compared after normalize() (NFC, runs of
// whitespace as one space), so line breaks and layout do not count, the
// reading order does.

/** NFC, every run of whitespace one space, trimmed. */
export function normalize(s: string): string {
  return s.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** Words: runs of letters, digits and marks, lower-cased (punctuation dropped). */
export function words(s: string): string[] {
  return (
    s
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}\p{M}]+/gu) ?? []
  );
}

/** Levenshtein distance between two sequences (unit costs; two rows of memory). */
export function editDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  if (a.length < b.length) return editDistance(b, a);
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      const sub = prev[j - 1]! + (ai === b[j - 1] ? 0 : 1);
      const del = prev[j]! + 1;
      const ins = cur[j - 1]! + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : del < ins ? del : ins;
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length]!;
}

/** Character error rate of `hyp` against `ref` (edits / reference characters, code points). */
export function cer(ref: string, hyp: string): number {
  const r = [...normalize(ref)];
  const h = [...normalize(hyp)];
  return r.length ? editDistance(r, h) / r.length : h.length ? 1 : 0;
}

/** Word error rate (edits over words / reference words). */
export function wer(ref: string, hyp: string): number {
  const r = words(ref);
  const h = words(hyp);
  return r.length ? editDistance(r, h) / r.length : h.length ? 1 : 0;
}

/** Order-free word F1: the multiset overlap of the two texts' words. */
export function wordF1(ref: string, hyp: string): number {
  const r = words(ref);
  const h = words(hyp);
  if (!r.length && !h.length) return 1;
  const count = new Map<string, number>();
  for (const w of r) count.set(w, (count.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of h) {
    const n = count.get(w) ?? 0;
    if (n > 0) {
      hit++;
      count.set(w, n - 1);
    }
  }
  const p = h.length ? hit / h.length : 0;
  const rc = r.length ? hit / r.length : 0;
  return p + rc ? (2 * p * rc) / (p + rc) : 0;
}

export type DiffOp = { op: 'same' | 'del' | 'ins'; text: string };

/**
 * A word diff of two texts (longest common subsequence of their
 * whitespace-separated tokens; punctuation kept). `del`: only in `a`; `ins`:
 * only in `b`. Very long pages are compared in full but fall back to one
 * del + ins when the table would pass `maxCells`.
 */
export function wordDiff(a: string, b: string, maxCells = 4e6): DiffOp[] {
  const A = normalize(a).split(' ').filter(Boolean);
  const B = normalize(b).split(' ').filter(Boolean);
  if ((A.length + 1) * (B.length + 1) > maxCells)
    return [
      ...(A.length ? [{ op: 'del' as const, text: A.join(' ') }] : []),
      ...(B.length ? [{ op: 'ins' as const, text: B.join(' ') }] : []),
    ];
  const n = A.length;
  const m = B.length;
  // L[i][j]: LCS length of A[i:] and B[j:].
  const L = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i * (m + 1) + j] =
        A[i] === B[j]
          ? L[(i + 1) * (m + 1) + j + 1]! + 1
          : Math.max(L[(i + 1) * (m + 1) + j]!, L[i * (m + 1) + j + 1]!);
  const out: DiffOp[] = [];
  const push = (op: DiffOp['op'], w: string) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += ' ' + w;
    else out.push({ op, text: w });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      push('same', A[i]!);
      i++;
      j++;
    } else if (L[(i + 1) * (m + 1) + j]! >= L[i * (m + 1) + j + 1]!) push('del', A[i++]!);
    else push('ins', B[j++]!);
  }
  while (i < n) push('del', A[i++]!);
  while (j < m) push('ins', B[j++]!);
  return out;
}
