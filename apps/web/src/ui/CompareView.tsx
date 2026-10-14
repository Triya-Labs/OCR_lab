import { useMemo } from 'react';
import {
  cer,
  pageText,
  wer,
  wordDiff,
  wordF1,
  type EngineId,
  type PageResult,
} from '@ocr-lab/engine-api';
import type { OcrState } from '../hooks/useOcr';

type Active = Exclude<OcrState, { status: 'idle' }>;

export type EngineRuns = Partial<Record<EngineId, Active>>;

const pct = (v: number) => `${(100 * v).toFixed(1)}%`;

/** The two engines' runs of the same PDF, page by page: agreement, timings and a word diff. */
export function CompareView({ runs }: { runs: EngineRuns }) {
  const a = runs.indra;
  const b = runs.tesseract;
  const pages = useMemo(() => {
    if (!a || !b) return [];
    const out: { index: number; pa: PageResult; pb: PageResult }[] = [];
    for (const i of a.run.order) {
      const pa = a.run.pages[i];
      const pb = b.run.pages[i];
      if (pa && pb) out.push({ index: i, pa, pb });
    }
    return out;
  }, [a, b]);
  if (!a || !b)
    return (
      <p className="muted">
        Run this PDF with both engines (the Engine selector in the options bar) to compare them
        here: Indra’s text against Tesseract’s, page by page. Tesseract needs its pack (Settings).
      </p>
    );
  if (!pages.length) return <p className="muted">The two runs have no page in common yet.</p>;
  return (
    <div className="compare" data-testid="compare">
      <p className="muted small">
        Neither engine is ground truth: the scores say how far Tesseract’s text is from Indra’s
        (character and word edit distance in reading order, and word overlap in any order).{' '}
        <del className="diff">Only Indra</del> <ins className="diff">only Tesseract</ins>.
      </p>
      {pages.map(({ index, pa, pb }) => (
        <ComparePage key={index} index={index} pa={pa} pb={pb} />
      ))}
    </div>
  );
}

function ComparePage({ index, pa, pb }: { index: number; pa: PageResult; pb: PageResult }) {
  const ta = pageText(pa);
  const tb = pageText(pb);
  const s = useMemo(
    () => ({ cer: cer(ta, tb), wer: wer(ta, tb), f1: wordF1(ta, tb), diff: wordDiff(ta, tb) }),
    [ta, tb],
  );
  return (
    <section className="result-page" data-testid={`compare-page-${index}`}>
      <h3>
        Page {index + 1}
        <span className="muted small">
          {' '}
          Indra ({pa.source}) {pa.lines.length} lines, {Math.round(pa.timings.total_ms ?? 0)} ms ·
          Tesseract {pb.lines.length} lines, {Math.round(pb.timings.total_ms ?? 0)} ms
        </span>
      </h3>
      <p className="small" data-testid={`compare-scores-${index}`}>
        CER {pct(s.cer)} · WER {pct(s.wer)} · word F1 {s.f1.toFixed(3)}
      </p>
      <p className="diff-text">
        {s.diff.map((d, k) =>
          d.op === 'same' ? (
            <span key={k}>{d.text} </span>
          ) : d.op === 'del' ? (
            <del key={k} className="diff">
              {d.text}
            </del>
          ) : (
            <ins key={k} className="diff">
              {d.text}
            </ins>
          ),
        )}
      </p>
    </section>
  );
}
