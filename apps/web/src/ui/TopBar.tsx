import { useRef } from 'react';
import type { EngineId, EngineOptions } from '@ocr-lab/engine-api';
import { formatBytes } from '../format';

/** What the options bar sets: the engine options a user chooses, plus the page range. */
export type UiOptions = Pick<
  EngineOptions,
  'mode' | 'dpi' | 'cjk' | 'math' | 'furniture' | 'pdfOrder' | 'imageOcr'
> & {
  engine: EngineId;
  /** "1-3, 5" (1-based); empty for every page. */
  pages: string;
};

export const DEFAULT_UI_OPTIONS: UiOptions = {
  engine: 'indra',
  mode: 'auto',
  dpi: 200,
  cjk: false,
  math: false,
  furniture: false,
  pdfOrder: true,
  imageOcr: true,
  pages: '',
};

export const PDF_ACCEPT = 'application/pdf,.pdf';

interface Props {
  file: File | null;
  onFile: (f: File) => void;
  options: UiOptions;
  onOptions: (o: UiOptions) => void;
  cjkInstalled: boolean;
  mathInstalled: boolean;
  tesseractInstalled: boolean;
  offlineReady: boolean;
  onOpenPanel: () => void;
  /** Why the page range is invalid, or null. */
  pagesError: string | null;
  /** Why OCR cannot run yet, or null when it can. */
  runBlocked: string | null;
  running: boolean;
  onRun: () => void;
  onCancel: () => void;
}

export function TopBar({
  file,
  onFile,
  options,
  onOptions,
  cjkInstalled,
  mathInstalled,
  tesseractInstalled,
  offlineReady,
  onOpenPanel,
  pagesError,
  runBlocked,
  running,
  onRun,
  onCancel,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const set = <K extends keyof UiOptions>(k: K, v: UiOptions[K]) =>
    onOptions({ ...options, [k]: v });
  const tess = options.engine === 'tesseract';
  const textLayer = options.mode !== 'ocr' && !tess;
  return (
    <header className="topbar">
      <div className="toprow">
        <div className="brand">
          <img src="/icons/icon-192.png" alt="" width={28} height={28} />
          <span>OCR Lab</span>
          <span className="engine-tag">{tess ? 'Tesseract' : 'Indra OCR'}</span>
        </div>
        <button className="primary" onClick={() => input.current?.click()}>
          Open PDF
        </button>
        <input
          ref={input}
          type="file"
          accept={PDF_ACCEPT}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
            e.target.value = '';
          }}
        />
        {file && (
          <span className="file-chip" title={file.name}>
            {file.name} · {formatBytes(file.size)}
          </span>
        )}
        <div className="spacer" />
        <button className={offlineReady ? 'badge ok' : 'badge'} onClick={onOpenPanel}>
          {offlineReady ? '● Offline-ready' : '○ Not offline-ready'}
        </button>
        <button className="ghost" onClick={onOpenPanel} title="Settings">
          Settings
        </button>
        <a className="link" href="#/about">
          About
        </a>
      </div>
      <div className="options" role="group" aria-label="Engine options">
        <label
          title={
            tesseractInstalled
              ? 'Tesseract reads every page by OCR (no layout, no text layer): to compare with Indra'
              : 'Install the Tesseract pack to compare engines (Settings)'
          }
        >
          Engine
          <select
            aria-label="Engine"
            value={tess && tesseractInstalled ? 'tesseract' : 'indra'}
            onChange={(e) => set('engine', e.target.value as EngineId)}
          >
            <option value="indra">Indra OCR</option>
            <option value="tesseract" disabled={!tesseractInstalled}>
              Tesseract (compare)
            </option>
          </select>
        </label>
        <label>
          Mode
          <select
            disabled={tess}
            value={options.mode}
            onChange={(e) => set('mode', e.target.value as UiOptions['mode'])}
          >
            <option value="auto">auto (text layer + OCR)</option>
            <option value="ocr">ocr (always OCR)</option>
            <option value="text">text (text layer only)</option>
          </select>
        </label>
        <label>
          DPI
          <select value={options.dpi} onChange={(e) => set('dpi', Number(e.target.value))}>
            {[150, 200, 300].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label title={cjkInstalled ? '' : 'Install the Chinese pack first (Settings)'}>
          <input
            type="checkbox"
            checked={options.cjk && cjkInstalled}
            disabled={!cjkInstalled || tess}
            onChange={(e) => set('cjk', e.target.checked)}
          />
          Chinese
        </label>
        <label
          title={
            mathInstalled
              ? 'Read lines with math as LaTeX (slower: a decoder runs per math line)'
              : 'Install the math pack first (Settings)'
          }
        >
          <input
            type="checkbox"
            checked={options.math && mathInstalled}
            disabled={!mathInstalled || tess}
            onChange={(e) => set('math', e.target.checked)}
          />
          Math
        </label>
        <label title="Keep page headers and footers in the output">
          <input
            type="checkbox"
            checked={options.furniture}
            disabled={tess}
            onChange={(e) => set('furniture', e.target.checked)}
          />
          Headers/footers
        </label>
        <label
          title={
            textLayer
              ? 'Keep the PDF content order when it is coherent (off: the order model orders every page)'
              : 'Only for text-layer pages'
          }
        >
          <input
            type="checkbox"
            checked={options.pdfOrder}
            disabled={!textLayer}
            onChange={(e) => set('pdfOrder', e.target.checked)}
          />
          PDF order
        </label>
        <label
          title={
            textLayer
              ? 'On text-layer pages, also OCR text inside images'
              : 'Only for text-layer pages'
          }
        >
          <input
            type="checkbox"
            checked={options.imageOcr}
            disabled={!textLayer}
            onChange={(e) => set('imageOcr', e.target.checked)}
          />
          Image OCR
        </label>
        <label title={pagesError ?? 'Pages to read, e.g. 1-3, 5 (empty: all)'}>
          Pages
          <input
            className={pagesError ? 'pages-input invalid' : 'pages-input'}
            type="text"
            inputMode="numeric"
            placeholder="all"
            value={options.pages}
            aria-invalid={pagesError !== null}
            onChange={(e) => set('pages', e.target.value)}
          />
        </label>
        {running ? (
          <button onClick={onCancel}>Cancel</button>
        ) : (
          <button
            className="primary"
            disabled={runBlocked !== null}
            title={runBlocked ?? 'Run OCR on the chosen pages (on this device)'}
            onClick={onRun}
          >
            Run
          </button>
        )}
        {runBlocked && !running && <span className="muted small">{runBlocked}</span>}
      </div>
    </header>
  );
}
