import { useEffect, useMemo, useRef, useState } from 'react';
import {
  documentJsonl,
  documentMarkdown,
  documentText,
  type PageResult,
} from '@ocr-lab/engine-api';
import type { OcrState } from '../hooks/useOcr';
import { renderMarkdown } from '../markdown';
import { baseName, copyText, downloadText } from '../download';
import { LOW_CONF, blockColor } from './blocks';

const TABS = ['Preview', 'Markdown', 'HTML', 'JSON', 'Chunks', 'Text', 'Lines', 'Timings'] as const;
type Tab = (typeof TABS)[number];
const LATER: Tab[] = ['HTML', 'Chunks'];

interface Props {
  ocr: OcrState;
  /** The page shown in the viewer. */
  page: number;
  selected: { page: number; block: number } | null;
  onSelect: (page: number, block: number | null) => void;
}

type Active = Exclude<OcrState, { status: 'idle' }>;

export function ResultsPane({ ocr, page, selected, onSelect }: Props) {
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
            title={LATER.includes(t) ? 'Arrives with the output formats (stage S8)' : undefined}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel" aria-label={tab}>
        {ocr.status === 'idle' ? (
          <p className="muted">Results for each page stream in here once the OCR engine runs.</p>
        ) : (
          <>
            <OcrSummary ocr={ocr} />
            {LATER.includes(tab) && (
              <p className="muted">The {tab} output arrives with the output formats (stage S8).</p>
            )}
            {tab === 'Preview' && <PagesView ocr={ocr} selected={selected} onSelect={onSelect} />}
            {tab === 'Markdown' && <PagesView ocr={ocr} raw selected={null} onSelect={onSelect} />}
            {tab === 'JSON' && <WholeDocument ocr={ocr} kind="jsonl" />}
            {tab === 'Text' && <WholeDocument ocr={ocr} kind="text" />}
            {tab === 'Lines' && (
              <LinesView ocr={ocr} page={page} selected={selected} onSelect={onSelect} />
            )}
            {tab === 'Timings' && <TimingsView ocr={ocr} />}
          </>
        )}
      </div>
    </section>
  );
}

function OcrSummary({ ocr }: { ocr: Active }) {
  const { run } = ocr;
  const total = run.order.length;
  const label =
    ocr.status === 'running'
      ? `${run.done}/${total} pages`
      : ocr.status === 'done'
        ? `${total} pages done in ${(run.ms / 1000).toFixed(1)} s`
        : ocr.status === 'cancelled'
          ? `cancelled: ${run.done}/${total} pages done`
          : `error: ${ocr.message}`;
  const name = baseName(ocr.info.fileName);
  return (
    <div className="ocr-summary-row">
      <p className="ocr-summary" data-testid="ocr-status" data-status={ocr.status}>
        {label}
      </p>
      <span className="spacer" />
      <CopyButton text={() => documentMarkdown(run)} />
      <button onClick={() => downloadText(`${name}.md`, documentMarkdown(run), 'text/markdown')}>
        Download .md
      </button>
    </div>
  );
}

function CopyButton({ text, label = 'Copy' }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      onClick={() =>
        void copyText(text()).then((ok) => {
          setDone(ok);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? 'Copied' : label}
    </button>
  );
}

function pageState(ocr: Active, i: number): string {
  const p = ocr.run.pages[i];
  return p ? (p.source === 'error' ? 'error' : 'done') : (ocr.stages[i] ?? 'queued');
}

/**
 * Every page of the run in document order: its output when done, its stage while
 * running. Preview renders each block (click: show it on the page); raw shows the
 * page markdown as text.
 */
function PagesView({
  ocr,
  raw = false,
  selected,
  onSelect,
}: {
  ocr: Active;
  raw?: boolean;
  selected: Props['selected'];
  onSelect: Props['onSelect'];
}) {
  const { run, arrivals } = ocr;
  const root = useRef<HTMLDivElement>(null);
  // A block chosen on the page: bring its output into view.
  useEffect(() => {
    if (!selected) return;
    root.current
      ?.querySelector(`[data-block="${selected.page}-${selected.block}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <div className="result-pages" ref={root}>
      {run.order.map((i) => {
        const p = run.pages[i];
        const state = pageState(ocr, i);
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
            {p && raw && p.markdown && (
              <pre className="md" data-testid={`result-md-${i}`}>
                {p.markdown}
              </pre>
            )}
            {p && !raw && <PagePreview p={p} selected={selected} onSelect={onSelect} />}
          </section>
        );
      })}
    </div>
  );
}

function PagePreview({
  p,
  selected,
  onSelect,
}: {
  p: PageResult;
  selected: Props['selected'];
  onSelect: Props['onSelect'];
}) {
  const parts = useMemo(
    () =>
      p.blocks.length && p.blocks.some((b) => b.markdown)
        ? p.blocks.map((b) => (b.markdown ? renderMarkdown(b.markdown) : ''))
        : null,
    [p],
  );
  const whole = useMemo(() => (parts ? '' : renderMarkdown(p.markdown)), [p, parts]);
  if (!parts)
    return (
      <div
        className="preview"
        data-testid={`result-preview-${p.index}`}
        dangerouslySetInnerHTML={{ __html: whole }}
      />
    );
  return (
    <div className="preview" data-testid={`result-preview-${p.index}`}>
      {parts.map((html, k) =>
        html ? (
          <div
            key={k}
            className={
              selected?.page === p.index && selected.block === k ? 'pv-block on' : 'pv-block'
            }
            data-block={`${p.index}-${k}`}
            style={{ borderLeftColor: blockColor(p.blocks[k]!.label) }}
            title={p.blocks[k]!.label}
            onClick={() => onSelect(p.index, k)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : null,
      )}
    </div>
  );
}

/** The whole document so far in one native format, with copy and download. */
function WholeDocument({ ocr, kind }: { ocr: Active; kind: 'jsonl' | 'text' }) {
  const text = useMemo(
    () => (kind === 'jsonl' ? documentJsonl(ocr.run, ocr.info.fileName) : documentText(ocr.run)),
    [ocr.run, ocr.info.fileName, kind],
  );
  const name = baseName(ocr.info.fileName);
  return (
    <div className="whole">
      <div className="whole-bar">
        <span className="muted small">
          {kind === 'jsonl'
            ? 'Indra JSONL: one object per page, as indra-ocr --format json writes it'
            : 'Plain text: one line per detected line, pages separated by a blank line'}
        </span>
        <span className="spacer" />
        <CopyButton text={() => text} />
        <button
          onClick={() =>
            kind === 'jsonl'
              ? downloadText(`${name}.jsonl`, text + '\n', 'application/jsonl')
              : downloadText(`${name}.txt`, text + '\n')
          }
        >
          Download .{kind === 'jsonl' ? 'jsonl' : 'txt'}
        </button>
      </div>
      <pre className="md" data-testid={`result-${kind}`}>
        {text}
      </pre>
    </div>
  );
}

/** The viewer's page, line by line with confidences; click a line to show its block. */
function LinesView({
  ocr,
  page,
  selected,
  onSelect,
}: {
  ocr: Active;
  page: number;
  selected: Props['selected'];
  onSelect: Props['onSelect'];
}) {
  const p = ocr.run.pages[page];
  if (!p) return <p className="muted">Page {page + 1} is not read yet.</p>;
  const blockOf = new Map<number, number>();
  p.blocks.forEach((b, k) => b.lineIdx.forEach((li) => blockOf.set(li, k)));
  const sel = selected?.page === page ? new Set(p.blocks[selected.block]?.lineIdx) : null;
  return (
    <>
      <p className="muted small">
        Page {page + 1}: {p.lines.length} lines in reading order; confidence under {LOW_CONF} is
        flagged.
      </p>
      <table className="lines" data-testid="lines">
        <thead>
          <tr>
            <th>#</th>
            <th>text</th>
            <th>conf</th>
          </tr>
        </thead>
        <tbody>
          {p.lines.map((l, k) => (
            <tr
              key={k}
              className={sel?.has(k) ? 'on' : undefined}
              onClick={() => onSelect(page, blockOf.get(k) ?? null)}
            >
              <td>{k + 1}</td>
              <td>{l.text || <span className="muted">(no text)</span>}</td>
              <td className={l.conf < LOW_CONF ? 'low' : undefined}>{l.conf.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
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
  const done = ocr.run.order.map((i) => ocr.run.pages[i]).filter((p): p is PageResult => !!p);
  const sum = (k: string) => done.reduce((s, p) => s + (p.timings[k] ?? 0), 0);
  const { info } = ocr;
  return (
    <>
      <p className="muted small">
        {info.workers} worker{info.workers > 1 ? 's' : ''} × {info.threads} thread
        {info.threads > 1 ? 's' : ''} ({info.planSource}) · {info.options.mode} · {info.options.dpi}{' '}
        dpi
        {done.length > 0 &&
          ` · ${Math.round(sum('total_ms') / done.length)} ms per page in a worker`}
      </p>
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
        {done.length > 1 && (
          <tfoot>
            <tr>
              <td>mean</td>
              {TIMING_KEYS.map((k) => (
                <td key={k}>{Math.round(sum(k) / done.length) || ''}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </>
  );
}
