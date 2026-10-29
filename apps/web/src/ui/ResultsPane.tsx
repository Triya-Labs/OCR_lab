import { useEffect, useMemo, useRef, useState } from 'react';
import {
  documentJsonl,
  documentMarkdown,
  documentText,
  type PageResult,
} from '@ocr-lab/engine-api';
import {
  documentChunks,
  documentHtml,
  documentJson,
  documentTables,
  type DocTable,
  type ExportDoc,
} from '@ocr-lab/formats';
import type { OcrState } from '../hooks/useOcr';
import { renderMarkdown } from '../markdown';
import { baseName, copyText, downloadBlob, downloadText } from '../download';
import { exportFile, tableFile, tableTsv } from '../export';
import { useSettings } from '../settings';
import { LOW_CONF, blockColor } from './blocks';
import { SCRIPT_PACKS } from '../scripts';
import { useExportDoc } from './DownloadButton';
import { CheckIcon, CopyIcon, DownloadIcon, TableIcon } from './icons';
import { JsonTree } from './JsonTree';
import { ReportLink } from './ReportLink';
import { duration } from './RunProgress';

const TABS = ['Document', 'Tables', 'Markdown', 'HTML', 'JSON', 'Text'] as const;
const TECH_TABS = ['Lines', 'Timings'] as const;
type Tab = (typeof TABS)[number] | (typeof TECH_TABS)[number];

interface Props {
  ocr: OcrState;
  /** The page shown in the viewer. */
  page: number;
  selected: { page: number; block: number } | null;
  onSelect: (page: number, block: number | null) => void;
}

type Active = Exclude<OcrState, { status: 'idle' }>;

export function ResultsPane({ ocr, page, selected, onSelect }: Props) {
  const [tab, setTab] = useState<Tab>('Document');
  const { technical } = useSettings();
  const tabs: readonly Tab[] = technical ? [...TABS, ...TECH_TABS] : TABS;
  const shown = tabs.includes(tab) ? tab : 'Document';
  const tableCount = useMemo(
    () =>
      ocr.status === 'idle'
        ? 0
        : documentTables(
            ocr.run.order.map((i) => ocr.run.pages[i]).filter((p): p is PageResult => !!p),
          ).length,
    [ocr],
  );
  return (
    <section className="results" aria-label="Results">
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={t === shown}
            className={t === shown ? 'tab active' : 'tab'}
            onClick={() => setTab(t)}
          >
            {t}
            {t === 'Tables' && tableCount > 0 && <span className="count">{tableCount}</span>}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel" aria-label={shown}>
        {ocr.status === 'idle' ? (
          <div className="results-empty">
            <p className="big">Ready to convert</p>
            <p className="muted">
              Pick the engine and options above, then press <b>Convert</b>. Results appear here page
              by page, and you can download them in the format you need.
            </p>
          </div>
        ) : (
          <>
            <OcrSummary ocr={ocr} />
            {shown === 'Document' && (
              <PagesView ocr={ocr} mode="blocks" selected={selected} onSelect={onSelect} />
            )}
            {shown === 'Tables' && <TablesView ocr={ocr} onSelect={onSelect} />}
            {shown === 'Markdown' && <MarkdownView ocr={ocr} onSelect={onSelect} />}
            {shown === 'HTML' && <HtmlView ocr={ocr} />}
            {shown === 'JSON' && <JsonView ocr={ocr} />}
            {shown === 'Text' && <WholeDocument ocr={ocr} kind="text" />}
            {shown === 'Lines' && (
              <LinesView ocr={ocr} page={page} selected={selected} onSelect={onSelect} />
            )}
            {shown === 'Timings' && <TimingsView ocr={ocr} />}
          </>
        )}
      </div>
    </section>
  );
}

function OcrSummary({ ocr }: { ocr: Active }) {
  const { run } = ocr;
  const total = run.order.length;
  const errors = run.order.filter((i) => run.pages[i]?.source === 'error').length;
  const label =
    ocr.status === 'running'
      ? `Reading… ${run.done} of ${total} page${total > 1 ? 's' : ''}`
      : ocr.status === 'done'
        ? `${total} page${total > 1 ? 's' : ''} converted in ${duration(run.ms)}`
        : ocr.status === 'cancelled'
          ? `Stopped: ${run.done} of ${total} pages converted`
          : `Something went wrong: ${ocr.message}`;
  return (
    <div className="ocr-summary-row">
      <p className={`ocr-summary ${ocr.status}`} data-testid="ocr-status" data-status={ocr.status}>
        {ocr.status === 'done' && <CheckIcon size={16} />} {label}
        {errors > 0 && ocr.status !== 'error' && (
          <span className="error">
            {' '}
            · {errors} page{errors > 1 ? 's' : ''} could not be read
          </span>
        )}
      </p>
      <span className="spacer" />
      {(ocr.status === 'error' || errors > 0) && (
        <ReportLink
          error={
            ocr.message ?? run.order.map((i) => run.pages[i]?.note).find((n) => n) ?? undefined
          }
        />
      )}
      <CopyButton text={() => documentMarkdown(run)} label="Copy all" />
    </div>
  );
}

function CopyButton({ text, label = 'Copy' }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="small-button"
      onClick={() =>
        void copyText(text()).then((ok) => {
          setDone(ok);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? <CheckIcon size={15} /> : <CopyIcon size={15} />} {done ? 'Copied' : label}
    </button>
  );
}

/** Two or three view choices ("Rendered | Source"). */
function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented small" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          className={value === v ? 'on' : ''}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function pageState(ocr: Active, i: number): string {
  const p = ocr.run.pages[i];
  return p ? (p.source === 'error' ? 'error' : 'done') : (ocr.stages[i] ?? 'queued');
}

const STAGE: Record<string, string> = {
  queued: 'waiting',
  render: 'rendering',
  text: 'reading text',
  orient: 'checking orientation',
  det: 'finding lines',
  rec: 'reading',
  order: 'ordering',
};

/**
 * Every page of the run in document order: its output when done, its stage while
 * running. `blocks`: rendered block by block (click: show it on the page);
 * `prose`: rendered as one article; `raw`: the page markdown as text.
 */
function PagesView({
  ocr,
  mode,
  selected,
  onSelect,
}: {
  ocr: Active;
  mode: 'blocks' | 'prose' | 'raw';
  selected: Props['selected'];
  onSelect: Props['onSelect'];
}) {
  const { run, arrivals } = ocr;
  const root = useRef<HTMLDivElement>(null);
  const { technical } = useSettings();
  // A block chosen on the page: bring its output into view.
  useEffect(() => {
    if (!selected) return;
    root.current
      ?.querySelector(`[data-block="${selected.page}-${selected.block}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <div className={`result-pages ${mode}`} ref={root}>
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
            <h3 className="page-divider">
              <span>Page {i + 1}</span>
              <span className="muted small">
                {p
                  ? technical
                    ? `${p.source}${p.vertical ? ' · vertical' : ''} · ${p.lines.length} lines · ${Math.round(p.timings.total_ms ?? 0)} ms`
                    : ''
                  : (STAGE[state] ?? state) + '…'}
              </span>
            </h3>
            {p && p.source === 'error' && (
              <p className="error">
                This page could not be read: {p.note} <ReportLink error={p.note} />
              </p>
            )}
            {p && <UnroutedNote p={p} />}
            {p && mode === 'raw' && p.markdown && (
              <pre className="md" data-testid={`result-md-${i}`}>
                {p.markdown}
              </pre>
            )}
            {p && mode === 'prose' && (
              <div
                className="preview prose"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(p.markdown) }}
              />
            )}
            {p && mode === 'blocks' && (
              <PagePreview p={p} selected={selected} onSelect={onSelect} />
            )}
            {p && p.source !== 'error' && !p.markdown && (
              <p className="muted small">No text found on this page.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** A page's lines in a script whose pack was not loaded (the banner above offers the pack). */
function UnroutedNote({ p }: { p: PageResult }) {
  const parts = SCRIPT_PACKS.filter((s) => (p.unroutedGroups?.[s.group] ?? 0) > 0).map(
    (s) => `${p.unroutedGroups![s.group]} in ${s.label} script`,
  );
  if (!parts.length) return null;
  return (
    <p className="muted small" data-testid={`unrouted-${p.index}`}>
      Lines read without their language pack: {parts.join(', ')}.
    </p>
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
        className="preview prose"
        data-testid={`result-preview-${p.index}`}
        dangerouslySetInnerHTML={{ __html: whole }}
      />
    );
  return (
    <div className="preview prose" data-testid={`result-preview-${p.index}`}>
      {parts.map((html, k) =>
        html ? (
          <div
            key={k}
            className={
              selected?.page === p.index && selected.block === k ? 'pv-block on' : 'pv-block'
            }
            data-block={`${p.index}-${k}`}
            style={{ '--block': blockColor(p.blocks[k]!.label) } as React.CSSProperties}
            title={`${p.blocks[k]!.label.replace(/-/g, ' ')}: click to show it on the page`}
            onClick={() => onSelect(p.index, k)}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : null,
      )}
    </div>
  );
}

function MarkdownView({ ocr, onSelect }: { ocr: Active; onSelect: Props['onSelect'] }) {
  const [view, setView] = useState<'prose' | 'raw'>('prose');
  return (
    <>
      <ViewBar>
        <Segmented
          label="Markdown view"
          value={view}
          onChange={setView}
          options={[
            ['prose', 'Rendered'],
            ['raw', 'Source'],
          ]}
        />
        <span className="spacer" />
        <CopyButton text={() => documentMarkdown(ocr.run)} />
        <SaveButton ocr={ocr} kind="md" label=".md" />
      </ViewBar>
      <PagesView ocr={ocr} mode={view} selected={null} onSelect={onSelect} />
    </>
  );
}

function ViewBar({ children }: { children: React.ReactNode }) {
  return <div className="whole-bar">{children}</div>;
}

/** Download one export format (the same file the Download menu makes). */
function SaveButton({
  ocr,
  kind,
  label,
}: {
  ocr: Active;
  kind: 'md' | 'html' | 'json' | 'chunks' | 'jsonl' | 'txt';
  label: string;
}) {
  const doc = useExportDoc(ocr);
  return (
    <button
      className="small-button"
      disabled={!doc.pages.length}
      onClick={() => void exportFile(kind, doc, null).then((f) => downloadBlob(f.name, f.blob))}
    >
      <DownloadIcon size={15} /> {label}
    </button>
  );
}

function HtmlView({ ocr }: { ocr: Active }) {
  const doc = useExportDoc(ocr);
  const [view, setView] = useState<'rendered' | 'source'>('rendered');
  const html = useMemo(() => documentHtml(doc).trimEnd(), [doc]);
  return (
    <>
      <ViewBar>
        <Segmented
          label="HTML view"
          value={view}
          onChange={setView}
          options={[
            ['rendered', 'Rendered'],
            ['source', 'Source'],
          ]}
        />
        <span className="spacer" />
        <CopyButton text={() => html} />
        <SaveButton ocr={ocr} kind="html" label=".html" />
      </ViewBar>
      {view === 'rendered' ? (
        // OCR text is untrusted: the document renders in a sandbox (no scripts, no same origin).
        <iframe
          className="html-frame"
          title="HTML preview"
          sandbox=""
          srcDoc={html}
          data-testid="result-html-frame"
        />
      ) : (
        <pre className="md code" data-testid="result-html">
          {html}
        </pre>
      )}
    </>
  );
}

type JsonKind = 'jsonl' | 'json' | 'chunks';

const JSON_KINDS: readonly (readonly [JsonKind, string])[] = [
  ['jsonl', 'Pages'],
  ['json', 'Blocks'],
  ['chunks', 'Chunks'],
];

const JSON_NOTES: Record<JsonKind, string> = {
  jsonl: 'One object per page: every line with its box and confidence, and the page markdown.',
  json: 'The document as a tree of blocks (pages, sections, paragraphs, tables), positions in PDF points.',
  chunks: 'The top-level blocks as a flat list, ready for search or AI tools.',
};

function JsonView({ ocr }: { ocr: Active }) {
  const doc = useExportDoc(ocr);
  const [kind, setKind] = useState<JsonKind>('jsonl');
  const [view, setView] = useState<'tree' | 'text'>('tree');
  const [depth, setDepth] = useState({ open: 2, key: 0 });
  const value = useMemo(() => jsonValue(kind, ocr, doc), [kind, ocr, doc]);
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <>
      <ViewBar>
        <Segmented label="JSON format" value={kind} onChange={setKind} options={JSON_KINDS} />
        <Segmented
          label="JSON view"
          value={view}
          onChange={setView}
          options={[
            ['tree', 'Tree'],
            ['text', 'Text'],
          ]}
        />
        {view === 'tree' && (
          <>
            <button
              className="small-button"
              onClick={() => setDepth((d) => ({ open: 99, key: d.key + 1 }))}
            >
              Expand all
            </button>
            <button
              className="small-button"
              onClick={() => setDepth((d) => ({ open: 1, key: d.key + 1 }))}
            >
              Collapse
            </button>
          </>
        )}
        <span className="spacer" />
        <CopyButton text={() => text} />
        <SaveButton ocr={ocr} kind={kind} label={kind === 'jsonl' ? '.jsonl' : '.json'} />
      </ViewBar>
      <p className="muted small">{JSON_NOTES[kind]}</p>
      {view === 'tree' ? (
        <JsonTree key={`${kind}-${depth.key}`} value={value} open={depth.open} />
      ) : (
        <pre className="md code" data-testid={`result-${kind}`}>
          {text}
        </pre>
      )}
    </>
  );
}

function jsonValue(kind: JsonKind, ocr: Active, doc: ExportDoc): unknown {
  switch (kind) {
    case 'jsonl':
      return documentJsonl(ocr.run, ocr.info.fileName)
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as unknown);
    case 'json':
      return documentJson(doc);
    case 'chunks':
      return documentChunks(doc);
  }
}

/** The whole document as plain text, with copy and download. */
function WholeDocument({ ocr, kind }: { ocr: Active; kind: 'text' }) {
  const text = useMemo(() => documentText(ocr.run), [ocr.run]);
  const name = baseName(ocr.info.fileName);
  return (
    <>
      <ViewBar>
        <span className="muted small">
          Plain text, line by line; pages separated by a blank line.
        </span>
        <span className="spacer" />
        <CopyButton text={() => text} />
        <button
          className="small-button"
          onClick={() => downloadText(`${name}.txt`, text + '\n', 'text/plain')}
        >
          <DownloadIcon size={15} /> .txt
        </button>
      </ViewBar>
      <pre className="md plain" data-testid={`result-${kind}`}>
        {text}
      </pre>
    </>
  );
}

/** Every table found, rendered, each with its own downloads. */
function TablesView({ ocr, onSelect }: { ocr: Active; onSelect: Props['onSelect'] }) {
  const doc = useExportDoc(ocr);
  const tables = useMemo(() => documentTables(doc.pages), [doc]);
  const tess = ocr.info.options.engine === 'tesseract';
  const [busy, setBusy] = useState(false);
  const all = (kind: 'xlsx' | 'csv') => {
    setBusy(true);
    void exportFile(kind, doc, null)
      .then((f) => downloadBlob(f.name, f.blob))
      .finally(() => setBusy(false));
  };
  if (!tables.length)
    return (
      <div className="results-empty" data-testid="no-tables">
        <TableIcon size={28} />
        <p className="big">No tables found</p>
        <p className="muted">
          {tess
            ? 'Tesseract reads plain text only. Convert with Indra OCR to find tables.'
            : ocr.status === 'running'
              ? 'Tables appear here as pages are read.'
              : 'No table was found in the pages read.'}
        </p>
      </div>
    );
  return (
    <div className="tables-view" data-testid="tables">
      <ViewBar>
        <span>
          <b>{tables.length}</b> table{tables.length > 1 ? 's' : ''} found
        </span>
        <span className="spacer" />
        <button className="small-button primary" disabled={busy} onClick={() => all('xlsx')}>
          <DownloadIcon size={15} /> All tables in Excel
        </button>
        <button className="small-button" disabled={busy} onClick={() => all('csv')}>
          <DownloadIcon size={15} /> CSV
        </button>
      </ViewBar>
      {tables.map((t, i) => (
        <TableCard key={`${t.page}-${t.block}`} t={t} i={i} doc={doc} onSelect={onSelect} />
      ))}
    </div>
  );
}

function TableCard({
  t,
  i,
  doc,
  onSelect,
}: {
  t: DocTable;
  i: number;
  doc: ExportDoc;
  onSelect: Props['onSelect'];
}) {
  const save = (kind: 'csv' | 'xlsx') =>
    void tableFile(t, i, doc, kind).then((f) => downloadBlob(f.name, f.blob));
  return (
    <article className="table-card" data-testid={`table-${i}`}>
      <header>
        <div>
          <b>Table {i + 1}</b>
          <span className="muted small">
            {' '}
            · page {t.page + 1} · {t.rows.length} row{t.rows.length > 1 ? 's' : ''}
          </span>
          {t.title && <div className="small">{t.title}</div>}
        </div>
        <span className="spacer" />
        <button className="small-button" onClick={() => onSelect(t.page, t.block)}>
          Show on page
        </button>
        <CopyButton text={() => tableTsv(t)} />
        <button className="small-button" onClick={() => save('csv')}>
          CSV
        </button>
        <button className="small-button" onClick={() => save('xlsx')}>
          Excel
        </button>
      </header>
      <div className="table-scroll">
        <table className="data-table">
          <tbody>
            {t.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) =>
                  c.header ? (
                    <th key={ci} colSpan={c.colspan > 1 ? c.colspan : undefined}>
                      {c.text}
                    </th>
                  ) : (
                    <td key={ci} colSpan={c.colspan > 1 ? c.colspan : undefined}>
                      {c.text}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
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
        {info.threads > 1 ? 's' : ''} ({info.planSource}) · {info.options.engine ?? 'indra'} ·{' '}
        {info.options.mode} · {info.options.dpi} dpi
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
