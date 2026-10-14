import { useState } from 'react';
import { documentMarkdown } from '@ocr-lab/engine-api';
import type { OcrState } from '../hooks/useOcr';

const TABS = ['Preview', 'Markdown', 'HTML', 'JSON', 'Chunks', 'Text', 'Lines', 'Timings'] as const;
type Tab = (typeof TABS)[number];
const READY: Tab[] = ['Preview', 'Markdown', 'Timings'];

export function ResultsPane({ ocr }: { ocr: OcrState }) {
  const [tab, setTab] = useState<Tab>('Preview');
  return (
    <section className="results" aria-label="Results">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={t === tab}
            className={t === tab ? 'tab active' : 'tab'}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel">
        {ocr.status === 'idle' ? (
          <p className="muted">Results for each page stream in here once the OCR engine runs.</p>
        ) : (
          <>
            <OcrSummary ocr={ocr} />
            {!READY.includes(tab) && <p className="muted">The {tab} view arrives in stage S8.</p>}
            {tab === 'Preview' && <PagesView ocr={ocr} />}
            {tab === 'Markdown' && <pre className="md">{documentMarkdown(ocr.run)}</pre>}
            {tab === 'Timings' && <TimingsView ocr={ocr} />}
          </>
        )}
      </div>
    </section>
  );
}

type Active = Exclude<OcrState, { status: 'idle' }>;

function OcrSummary({ ocr }: { ocr: Active }) {
  const { run } = ocr;
  const label =
    ocr.status === 'running'
      ? `${run.done}/${run.pageCount} pages`
      : ocr.status === 'done'
        ? `${run.pageCount} pages done in ${(run.ms / 1000).toFixed(1)} s`
        : ocr.status === 'cancelled'
          ? `cancelled: ${run.done}/${run.pageCount} pages done`
          : `error: ${ocr.message}`;
  return (
    <p className="ocr-summary" data-testid="ocr-status" data-status={ocr.status}>
      {label}
    </p>
  );
}

/** Every page in document order: its result when done, its stage while running. */
function PagesView({ ocr }: { ocr: Active }) {
  const { run, stages, arrivals } = ocr;
  return (
    <div className="result-pages">
      {run.order.map((i) => {
        const p = run.pages[i];
        const state = p ? (p.source === 'error' ? 'error' : 'done') : (stages[i] ?? 'queued');
        return (
          <section
            key={i}
            className={`result-page ${state}`}
            data-testid={`result-page-${i}`}
            data-state={state}
            data-arrival={p ? arrivals.indexOf(i) : -1}
            aria-label={`Result for page ${i + 1}`}
          >
            <h3>
              Page {i + 1}
              <span className="muted small">
                {' '}
                {p
                  ? `${p.source} · ${p.lines.length} lines · ${Math.round(p.timings.total_ms ?? 0)} ms`
                  : state}
              </span>
            </h3>
            {p && p.source === 'error' && <p className="error">{p.note}</p>}
            {p && p.markdown && (
              <pre className="md" data-testid={`result-md-${i}`}>
                {p.markdown}
              </pre>
            )}
          </section>
        );
      })}
    </div>
  );
}

const TIMING_KEYS = [
  'text_ms',
  'render_ms',
  'orient_ms',
  'det_ms',
  'rec_ms',
  'order_ms',
  'total_ms',
];

function TimingsView({ ocr }: { ocr: Active }) {
  return (
    <table className="timings" data-testid="timings">
      <thead>
        <tr>
          <th>page</th>
          {TIMING_KEYS.map((k) => (
            <th key={k}>{k.replace('_ms', '')}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {ocr.run.order.map((i) => {
          const p = ocr.run.pages[i];
          return (
            <tr key={i}>
              <td>{i + 1}</td>
              {TIMING_KEYS.map((k) => (
                <td key={k}>{p?.timings[k] !== undefined ? Math.round(p.timings[k]!) : ''}</td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
