import { useEffect, useState } from 'react';
import type { OcrState } from '../hooks/useOcr';

type Active = Exclude<OcrState, { status: 'idle' }>;

/** Ticks once a second while `on`, so the time left moves between pages. */
export function useClock(on: boolean): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return on ? Math.max(now, performance.now()) : now;
}

export const duration = (ms: number) =>
  ms < 60_000
    ? `${Math.max(1, Math.ceil(ms / 1000))} s`
    : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;

/** "3 of 12 pages · about 20 s left" while running. */
export function runText(ocr: Active, now: number): string {
  const { run, info } = ocr;
  const total = run.order.length;
  const parts = [`${run.done} of ${total} page${total > 1 ? 's' : ''}`];
  if (ocr.status === 'running' && run.done > 0) {
    const rate = run.done / Math.max(1, now - info.startedAt);
    parts.push(`about ${duration((total - run.done) / rate)} left`);
  } else if (ocr.status === 'running') parts.push('starting…');
  return parts.join(' · ');
}

export function RunProgress({ ocr, onCancel }: { ocr: Active; onCancel: () => void }) {
  const now = useClock(true);
  const total = ocr.run.order.length;
  return (
    <div className="run-progress" role="status" data-testid="run-progress">
      <progress value={ocr.run.done} max={total} aria-label="Conversion progress" />
      <span className="small">{runText(ocr, now)}</span>
      <button onClick={onCancel}>Cancel</button>
    </div>
  );
}
