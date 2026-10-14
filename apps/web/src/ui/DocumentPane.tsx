import { useEffect, useRef, useState } from 'react';
import type { PageResult } from '@ocr-lab/engine-api';
import { formatBytes } from '../format';
import type { DocState } from '../hooks/useDocument';
import type { EngineState } from '../hooks/useEngine';
import { updateSettings, useSettings, type Overlays } from '../settings';
import { PageView } from './PageView';
import { BLOCK_COLORS } from './blocks';

interface Props {
  file: File | null;
  onFile: (f: File) => void;
  doc: DocState;
  engine: EngineState;
  page: number;
  onPage: (i: number) => void;
  /** The page's OCR result, once it is done. */
  result: PageResult | null;
  /** The page's stage while it is being read ('queued', 'det', ...). */
  stage: string | null;
  selected: number | null;
  onSelect: (block: number | null) => void;
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

const OVERLAY_LABELS: [keyof Overlays, string][] = [
  ['blocks', 'Blocks'],
  ['labels', 'Labels'],
  ['lines', 'Lines'],
  ['order', 'Reading order'],
  ['lowConf', 'Low confidence'],
];

const SOURCE: Record<string, string> = {
  text: 'text layer',
  ocr: 'OCR',
  hybrid: 'text layer + OCR',
  error: 'error',
};

export function DocumentPane({
  file,
  onFile,
  doc,
  engine,
  page,
  onPage,
  result,
  stage,
  selected,
  onSelect,
}: Props) {
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [zoom, setZoom] = useState(1);
  const { overlays } = useSettings();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, e!.contentRect.width - 48)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  let body;
  if (!file) {
    body = (
      <div className="empty">
        <p className="big">Drop a PDF here</p>
        <p className="muted">
          or use “Open PDF”. Files are processed on this device and never uploaded.
        </p>
      </div>
    );
  } else if (doc.status === 'open') {
    body = (
      <PageView
        key={`${file.name}-${file.size}-${page}`}
        index={page}
        docKey={file.name + file.size}
        sizePt={doc.sizes[page] ?? [612, 792]}
        cssWidth={Math.round(Math.min(width, 1100) * zoom)}
        result={result}
        overlays={overlays}
        selected={selected}
        onSelect={onSelect}
      />
    );
  } else {
    const status =
      engine.status === 'unavailable'
        ? 'Install the offline engine (Make available offline) to view and OCR it.'
        : engine.status === 'error'
          ? `Engine error: ${engine.message}`
          : doc.status === 'error'
            ? `Cannot open: ${doc.message}`
            : 'Opening…';
    body = (
      <div className="empty">
        <p className="big">{file.name}</p>
        <p className="muted">
          {formatBytes(file.size)} · in memory only. {status}
        </p>
      </div>
    );
  }

  const open = doc.status === 'open';
  const zi = ZOOMS.indexOf(zoom);
  return (
    <section className="viewer-pane" aria-label="Document">
      {open && (
        <div className="viewer-bar">
          <div className="zoom" role="group" aria-label="Page">
            <button
              disabled={page <= 0}
              onClick={() => onPage(page - 1)}
              aria-label="Previous page"
            >
              ‹
            </button>
            <span className="page-num" data-testid="page-num">
              {page + 1}/{doc.pageCount}
            </span>
            <button
              disabled={page >= doc.pageCount - 1}
              onClick={() => onPage(page + 1)}
              aria-label="Next page"
            >
              ›
            </button>
          </div>
          <div className="zoom" role="group" aria-label="Zoom">
            <button
              disabled={zi <= 0}
              onClick={() => setZoom(ZOOMS[zi - 1]!)}
              aria-label="Zoom out"
            >
              −
            </button>
            <button onClick={() => setZoom(1)} title="Fit the width" data-testid="zoom">
              {Math.round(zoom * 100)}%
            </button>
            <button
              disabled={zi >= ZOOMS.length - 1}
              onClick={() => setZoom(ZOOMS[zi + 1]!)}
              aria-label="Zoom in"
            >
              +
            </button>
          </div>
          <div className="overlay-toggles" role="group" aria-label="Overlays">
            {OVERLAY_LABELS.map(([k, label]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={overlays[k]}
                  onChange={(e) =>
                    updateSettings({ overlays: { ...overlays, [k]: e.target.checked } })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <span className="spacer" />
          <span className="page-badge" data-testid="page-badge">
            Page {page + 1}
            {result
              ? ` · ${SOURCE[result.source] ?? result.source}${
                  result.rotation ? ` · turned ${result.rotation}°` : ''
                }${result.skew ? ` · straightened ${result.skew}°` : ''} · ${Math.round(
                  result.timings.total_ms ?? 0,
                )} ms`
              : stage
                ? ` · ${stage}`
                : ''}
          </span>
        </div>
      )}
      {open && result && result.source !== 'error' && overlays.blocks && (
        <div className="legend muted small">
          {Object.entries(BLOCK_COLORS)
            .filter(([k]) => k !== 'Page-Footer')
            .map(([k, c]) => (
              <span key={k}>
                <i style={{ background: c }} />
                {k === 'Page-Header' ? 'Header/Footer' : k.replace(/-/g, ' ')}
              </span>
            ))}
        </div>
      )}
      {result?.source === 'error' && <p className="error page-error">{result.note}</p>}
      <div
        ref={box}
        className={over ? 'viewer drop-over' : 'viewer'}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = [...e.dataTransfer.files].find(
            (x) => x.type === 'application/pdf' || x.name.toLowerCase().endsWith('.pdf'),
          );
          if (f) onFile(f);
        }}
      >
        {body}
      </div>
    </section>
  );
}
