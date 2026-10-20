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
  exportDoc,
  type ExportDoc,
} from '@ocr-lab/formats';
import type { OcrState } from '../hooks/useOcr';
import { renderMarkdown } from '../markdown';
import { baseName, copyText, downloadBlob, downloadText } from '../download';
import { EXPORTS, exportFile, unavailable, type ExportKind, type PdfSource } from '../export';
import { INDRA_ENGINE_ID } from '../runtime/indra-engine';
import { TESSERACT_ENGINE_ID } from '../runtime/tesseract-engine';
import { LOW_CONF, blockColor } from './blocks';
import { CompareView, type EngineRuns } from './CompareView';
import { SCRIPT_PACKS } from '../scripts';

const TABS = [
  'Preview',
  'Markdown',
  'HTML',
  'JSON',
  'Chunks',
  'Text',
  'Lines',
  'Timings',
  'Compare',
] as const;
type Tab = (typeof TABS)[number];

interface Props {
  ocr: OcrState;
  /** The page shown in the viewer. */
  page: number;
  selected: { page: number; block: number } | null;
  onSelect: (page: number, block: number | null) => void;
  /** The open PDF, when the results are a run of it (for the searchable PDF). */
  pdf: PdfSource | null;
  /** The last finished run of each engine on the PDF shown (Compare tab). */
  runs: EngineRuns;
}

type Active = Exclude<OcrState, { status: 'idle' }>;

/** The run's done pages, in order, as every exporter reads them. */
function useExportDoc(ocr: Active): ExportDoc {
  return useMemo(
    () =>
      exportDoc(
        ocr.run,
        ocr.info.fileName,
        ocr.info.engine ??
          (ocr.info.options.engine === 'tesseract' ? TESSERACT_ENGINE_ID : INDRA_ENGINE_ID),
        ocr.info.options,
      ),
    [ocr.run, ocr.info],
  );
}

export function ResultsPane({ ocr, page, selected, onSelect, pdf, runs }: Props) {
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
      <div className="tab-body" role="tabpanel" aria-label={tab}>
        {ocr.status === 'idle' ? (
          <p className="muted">Results for each page stream in here once the OCR engine runs.</p>
        ) : (
          <>
            <OcrSummary ocr={ocr} pdf={pdf} />
            {tab === 'Preview' && <PagesView ocr={ocr} selected={selected} onSelect={onSelect} />}
            {tab === 'Markdown' && <PagesView ocr={ocr} raw selected={null} onSelect={onSelect} />}
            {tab === 'HTML' && <WholeDocument ocr={ocr} kind="html" />}
            {tab === 'JSON' && <JsonView ocr={ocr} />}
            {tab === 'Chunks' && <WholeDocument ocr={ocr} kind="chunks" />}
            {tab === 'Text' && <WholeDocument ocr={ocr} kind="text" />}
            {tab === 'Lines' && (
              <LinesView ocr={ocr} page={page} selected={selected} onSelect={onSelect} />
            )}
            {tab === 'Timings' && <TimingsView ocr={ocr} />}
            {tab === 'Compare' && <CompareView runs={runs} />}
          </>
        )}
      </div>
    </section>
  );
}

function OcrSummary({ ocr, pdf }: { ocr: Active; pdf: PdfSource | null }) {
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
  return (
    <div className="ocr-summary-row">
      <p className="ocr-summary" data-testid="ocr-status" data-status={ocr.status}>
        {label}
      </p>
      <span className="spacer" />
      <CopyButton text={() => documentMarkdown(run)} label="Copy markdown" />
      <ExportMenu ocr={ocr} pdf={pdf} />
    </div>
  );
}

/** Every output format as a local download; the binary ones load on first use. */
function ExportMenu({ ocr, pdf }: { ocr: Active; pdf: PdfSource | null }) {
  const doc = useExportDoc(ocr);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const run = async (kind: ExportKind) => {
    setBusy(kind);
    setError(null);
    try {
      const f = await exportFile(kind, doc, pdf);
      downloadBlob(f.name, f.blob);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="export" ref={root}>
      <button
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!doc.pages.length}
        onClick={() => setOpen((o) => !o)}
      >
        Export ▾
      </button>
      {open && (
        <div className="export-menu" role="menu" aria-label="Export">
          {EXPORTS.map((x) => {
            const why = unavailable(x.kind, doc, pdf);
            return (
              <button
                key={x.kind}
                role="menuitem"
                data-export={x.kind}
                disabled={!!why || busy !== null}
                title={why ?? x.hint}
                onClick={() => void run(x.kind)}
              >
                <span>{busy === x.kind ? `${x.label}…` : x.label}</span>
                <span className="muted small">{why ?? x.hint}</span>
              </button>
            );
          })}
          {error && (
            <p className="error small" role="alert">
              {error}
            </p>
          )}
          <p className="muted small">Files are made on this device; nothing is uploaded.</p>
        </div>
      )}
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
                  ? `${p.source}${p.vertical ? ' · vertical' : ''} · ${p.lines.length} lines · ${Math.round(p.timings.total_ms ?? 0)} ms`
                  : state}
              </span>
            </h3>
            {p && p.source === 'error' && <p className="error">{p.note}</p>}
            {p && <UnroutedNote p={p} />}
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

/** A page's lines in a script whose pack was not loaded (the banner above offers the pack). */
function UnroutedNote({ p }: { p: PageResult }) {
  const parts = SCRIPT_PACKS.filter((s) => (p.unroutedGroups?.[s.group] ?? 0) > 0).map(
    (s) => `${p.unroutedGroups![s.group]} in ${s.label} script`,
  );
  if (!parts.length) return null;
  return (
    <p className="muted small" data-testid={`unrouted-${p.index}`}>
      Lines read without their script's pack: {parts.join(', ')}.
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

type WholeKind = 'jsonl' | 'text' | 'html' | 'json' | 'chunks';

const WHOLE: Record<WholeKind, { note: string; ext: string; type: string }> = {
  jsonl: {
    note: 'Indra JSONL: one object per page, as indra-ocr --format json writes it',
    ext: 'jsonl',
    type: 'application/jsonl',
  },
  text: {
    note: 'Plain text: one line per detected line, pages separated by a blank line',
    ext: 'txt',
    type: 'text/plain',
  },
  html: {
    note: 'HTML: a standalone document, Datalab-style blocks (the Preview tab shows it rendered)',
    ext: 'html',
    type: 'text/html',
  },
  json: {
    note: 'JSON block tree: Datalab/marker blocks with ids, PDF-point boxes and section hierarchy',
    ext: 'json',
    type: 'application/json',
  },
  chunks: {
    note: "Chunks: the top-level blocks, flat, as Datalab's chunk output (for RAG)",
    ext: 'chunks.json',
    type: 'application/json',
  },
};

/** The whole document so far in one format, with copy and download. */
function WholeDocument({ ocr, kind }: { ocr: Active; kind: WholeKind }) {
  const doc = useExportDoc(ocr);
  const text = useMemo(() => {
    switch (kind) {
      case 'jsonl':
        return documentJsonl(ocr.run, ocr.info.fileName);
      case 'text':
        return documentText(ocr.run);
      case 'html':
        return documentHtml(doc).trimEnd();
      case 'json':
        return JSON.stringify(documentJson(doc), null, 2);
      case 'chunks':
        return JSON.stringify(documentChunks(doc), null, 2);
    }
  }, [ocr.run, ocr.info.fileName, doc, kind]);
  const { note, ext, type } = WHOLE[kind];
  const name = baseName(ocr.info.fileName);
  return (
    <div className="whole">
      <div className="whole-bar">
        <span className="muted small">{note}</span>
        <span className="spacer" />
        <CopyButton text={() => text} />
        <button onClick={() => downloadText(`${name}.${ext}`, text + '\n', type)}>
          Download .{ext}
        </button>
      </div>
      <pre className="md" data-testid={`result-${kind}`}>
        {text}
      </pre>
    </div>
  );
}

/** JSON: Indra's own JSONL or the Datalab block tree. */
function JsonView({ ocr }: { ocr: Active }) {
  const [kind, setKind] = useState<'jsonl' | 'json'>('jsonl');
  return (
    <>
      <div className="seg" role="radiogroup" aria-label="JSON format">
        {(
          [
            ['jsonl', 'Indra JSONL'],
            ['json', 'Datalab block tree'],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            <input
              type="radio"
              name="json-format"
              checked={kind === k}
              onChange={() => setKind(k)}
            />{' '}
            {label}
          </label>
        ))}
      </div>
      <WholeDocument ocr={ocr} kind={kind} />
    </>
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
