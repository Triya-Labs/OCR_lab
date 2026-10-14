import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../format';
import type { DocState } from '../hooks/useDocument';
import type { EngineState } from '../hooks/useEngine';
import { PageCanvas } from './PageCanvas';

interface Props {
  file: File | null;
  onFile: (f: File) => void;
  doc: DocState;
  engine: EngineState;
  page: number;
}

export function DocumentPane({ file, onFile, doc, engine, page }: Props) {
  const [over, setOver] = useState(false);
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(800);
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
    const [wPt] = doc.sizes[page] ?? [612, 792];
    const scale = Math.min(4, (width * devicePixelRatio) / wPt);
    body = (
      <PageCanvas
        key={`${file.name}-${page}`}
        index={page}
        scale={scale}
        docKey={file.name + file.size}
        className="page-canvas"
        label={`Page ${page + 1}`}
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

  return (
    <section
      ref={box}
      className={over ? 'viewer drop-over' : 'viewer'}
      aria-label="Document"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = [...e.dataTransfer.files].find(
          (x) => x.type === 'application/pdf' || x.name.endsWith('.pdf'),
        );
        if (f) onFile(f);
      }}
    >
      {body}
    </section>
  );
}
