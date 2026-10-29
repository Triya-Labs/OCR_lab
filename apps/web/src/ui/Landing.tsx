import { useState } from 'react';
import type { EngineId } from '@ocr-lab/engine-api';
import { formatBytes } from '../format';
import { isPdf } from '../options';
import { EngineSwitch } from './EngineSwitch';
import {
  FileIcon,
  GlobeIcon,
  OfflineIcon,
  SearchTextIcon,
  ShieldIcon,
  TableIcon,
  UploadIcon,
} from './icons';

const FEATURES = [
  {
    icon: <FileIcon size={22} />,
    title: 'Word, Markdown, HTML',
    text: 'Headings, paragraphs, lists and tables, ready to edit.',
  },
  {
    icon: <TableIcon size={22} />,
    title: 'Tables to Excel',
    text: 'Every table found in the PDF, as Excel or CSV.',
  },
  {
    icon: <SearchTextIcon size={22} />,
    title: 'Searchable PDF',
    text: 'Your scan with selectable, copyable text on top.',
  },
  {
    icon: <GlobeIcon size={22} />,
    title: 'Many languages',
    text: 'English out of the box; add Hindi, Chinese, Arabic and more.',
  },
  {
    icon: <ShieldIcon size={22} />,
    title: 'Private by design',
    text: 'Files are read on your device. Nothing is uploaded.',
  },
  {
    icon: <OfflineIcon size={22} />,
    title: 'Works offline',
    text: 'After the first use, no internet is needed.',
  },
];

/** The start page: drop a PDF, pick an engine, see what the tool does. */
export function Landing({
  onOpen,
  onFile,
  engine,
  onEngine,
  setupBytes,
}: {
  onOpen: () => void;
  onFile: (f: File) => void;
  engine: EngineId;
  onEngine: (e: EngineId) => void;
  /** What the first conversion still downloads (0 when the engine is ready). */
  setupBytes: number;
}) {
  const [over, setOver] = useState(false);
  return (
    <div className="landing">
      <section className="hero">
        <h1>Turn PDFs into editable documents</h1>
        <p className="lead">
          Convert scanned or digital PDFs to Word, Excel, Markdown, HTML, JSON or a searchable PDF.
          It all runs in your browser: your files never leave your device.
        </p>
        <div
          className={over ? 'dropzone over' : 'dropzone'}
          data-testid="dropzone"
          role="button"
          tabIndex={0}
          onClick={onOpen}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onOpen()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            const f = [...e.dataTransfer.files].find(isPdf);
            if (f) onFile(f);
          }}
        >
          <UploadIcon size={36} />
          <p className="drop-title">Drop a PDF here</p>
          <p className="muted">or</p>
          <span className="button primary big">Choose a PDF</span>
          <p className="muted small">Free · no sign-up · up to hundreds of pages</p>
        </div>
        <div className="engine-choice">
          <p className="label">OCR engine</p>
          <EngineSwitch value={engine} onChange={onEngine} cards />
          <p className="muted small" data-testid="setup-note">
            {setupBytes > 0
              ? `The first conversion downloads the engine once (${formatBytes(setupBytes)}). After that it works offline.`
              : 'The engine is ready on this device, also offline.'}
          </p>
        </div>
      </section>
      <section className="steps" aria-label="How it works">
        <div>
          <b>1</b>
          <span>Open a PDF</span>
        </div>
        <div>
          <b>2</b>
          <span>Convert</span>
        </div>
        <div>
          <b>3</b>
          <span>Download the format you need</span>
        </div>
      </section>
      <section className="features">
        {FEATURES.map((f) => (
          <article key={f.title}>
            {f.icon}
            <h3>{f.title}</h3>
            <p>{f.text}</p>
          </article>
        ))}
      </section>
    </div>
  );
}
