import { useCallback, useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { PACKS, packBytes } from '@ocr-lab/packs';
import { usePacks } from './hooks/usePacks';
import { useLaunchFiles } from './hooks/useLaunchFiles';
import { useSharedFile } from './hooks/useSharedFile';
import { useEngine } from './hooks/useEngine';
import { useDocument } from './hooks/useDocument';
import { useOcr } from './hooks/useOcr';
import { devicePlan } from './runtime/ocr';
import { DEFAULT_OPTIONS as ENGINE_DEFAULTS } from '@ocr-lab/engine-api';
import { TopBar, type UiOptions, DEFAULT_UI_OPTIONS, runScripts } from './ui/TopBar';
import { INDRA_CORE, INDRA_MATH, installedScripts } from './scripts';
import { UnroutedBanner } from './ui/UnroutedBanner';
import { parsePageRange } from './page-range';
import { OfflinePanel } from './ui/OfflinePanel';
import { DocumentPane } from './ui/DocumentPane';
import { PageList, type PageStates } from './ui/PageList';
import { ResultsPane } from './ui/ResultsPane';
import type { EngineRuns } from './ui/CompareView';
import { StatusBar } from './ui/StatusBar';
import { About } from './ui/About';
import { formatBytes } from './format';

function useHashRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#/, '') || '/';
}

const REQUIRED = PACKS.filter((p) => !p.optional);
// The runtimes the viewer needs (PDFium, ONNX Runtime); optional static packs (Tesseract) are extras.
const RUNTIME = PACKS.filter((p) => p.origin === 'static' && !p.optional);

export function App() {
  const route = useHashRoute();
  const packs = usePacks();
  const sw = useRegisterSW({ immediate: true });
  const [needRefresh] = sw.needRefresh;
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<UiOptions>(DEFAULT_UI_OPTIONS);
  const [panelOpen, setPanelOpen] = useState(false);
  // The block selected in the viewer or the output (page, block index).
  const [sel, setSel] = useState<{ page: number; block: number } | null>(null);
  const onFile = useCallback((f: File) => {
    setFile(f);
    setPage(0);
    setSel(null);
  }, []);
  useLaunchFiles(onFile);
  const shareMessage = useSharedFile(onFile);

  const complete = (id: string) => packs.status[id]?.complete ?? false;
  const runtimeInstalled = RUNTIME.every((p) => complete(p.id));
  const requiredInstalled = REQUIRED.every((p) => complete(p.id));
  const engine = useEngine(runtimeInstalled);
  const doc = useDocument(file, engine.status === 'ready');
  const ocr = useOcr();
  const { reset: resetOcr } = ocr;
  const ocrState = useRef(ocr.state);
  ocrState.current = ocr.state;
  // A new PDF clears the results, unless they are a finished run of that very PDF
  // (shown from the history before the PDF was opened).
  useEffect(() => {
    const s = ocrState.current;
    const same =
      s.status !== 'idle' &&
      s.status !== 'running' &&
      file &&
      s.info.fileName === file.name &&
      s.info.fileSize === file.size;
    if (!same) resetOcr();
  }, [file, resetOcr]);
  const shown = ocr.state.status === 'idle' ? null : ocr.state;
  // The last finished run of each engine, for the Compare tab (only runs of the PDF shown count).
  const [finished, setFinished] = useState<EngineRuns>({});
  useEffect(() => {
    const s = ocr.state;
    if (s.status === 'done' || s.status === 'cancelled')
      setFinished((f) => ({ ...f, [s.info.options.engine ?? 'indra']: s }));
  }, [ocr.state]);
  const runs: EngineRuns = Object.fromEntries(
    Object.entries(finished).filter(
      ([, r]) =>
        shown && r.info.fileName === shown.info.fileName && r.info.fileSize === shown.info.fileSize,
    ),
  );
  // A run from the history is drawn on the page only when its PDF is the open one.
  const active =
    shown && file && shown.info.fileName === file.name && shown.info.fileSize === file.size
      ? shown
      : null;
  const pageStates: PageStates = {};
  if (active)
    for (const i of active.run.order) {
      const p = active.run.pages[i];
      pageStates[i] = p
        ? p.source === 'error'
          ? 'error'
          : 'done'
        : (active.stages[i] ?? 'queued');
    }
  const selectBlock = useCallback((p: number, block: number | null) => {
    setSel(block === null ? null : { page: p, block });
    if (block !== null) setPage(p);
  }, []);
  const coreInstalled = complete(INDRA_CORE);
  const scriptsInstalled = installedScripts(complete);
  const tesseractInstalled = complete('runtime-tesseract@7.0.0');
  const engineId = options.engine === 'tesseract' && tesseractInstalled ? 'tesseract' : 'indra';
  const range = doc.status === 'open' ? parsePageRange(options.pages, doc.pageCount) : null;
  const pagesError = range && 'error' in range ? range.error : null;
  const runBlocked =
    doc.status !== 'open'
      ? 'Open a PDF first'
      : engineId === 'indra' && !coreInstalled
        ? 'Download the core models first (Make available offline)'
        : pagesError
          ? `Pages: ${pagesError}`
          : null;
  const onRun = () => {
    if (doc.status !== 'open' || !file || !range || 'error' in range) return;
    const { pages: _, scripts: __, ...engine } = options;
    void ocr.run(
      file,
      doc.password,
      doc.pageCount,
      {
        ...ENGINE_DEFAULTS,
        ...engine,
        engine: engineId,
        math: options.math && complete(INDRA_MATH),
        scripts: runScripts(options, scriptsInstalled),
        maxPagePixels: devicePlan().maxPagePixels,
      },
      range.pages,
    );
  };
  const shellReady = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
  const missingBytes = REQUIRED.filter((p) => !complete(p.id)).reduce(
    (s, p) => s + packBytes(p),
    0,
  );

  if (route === '/about') return <About />;

  return (
    <div className="app">
      <TopBar
        file={file}
        onFile={onFile}
        options={options}
        onOptions={setOptions}
        scriptsInstalled={scriptsInstalled}
        mathInstalled={complete(INDRA_MATH)}
        tesseractInstalled={tesseractInstalled}
        offlineReady={shellReady && requiredInstalled}
        onOpenPanel={() => setPanelOpen(true)}
        pagesError={pagesError}
        runBlocked={runBlocked}
        running={ocr.state.status === 'running'}
        onRun={onRun}
        onCancel={ocr.cancel}
      />
      {needRefresh && (
        <div className="banner" role="status">
          A new version of OCR Lab is ready.
          <button onClick={() => void sw.updateServiceWorker(true)}>Reload</button>
        </div>
      )}
      {shown && !active && (
        <div className="banner info" role="status">
          Showing a saved run of “{shown.info.fileName}”. Open that PDF to see it on the pages.
        </div>
      )}
      {shareMessage && (
        <div className="banner" role="status">
          {shareMessage}
        </div>
      )}
      {active && (
        <UnroutedBanner
          run={active}
          packs={packs}
          enabled={options.scripts}
          onEnable={(g) => setOptions((o) => ({ ...o, scripts: { ...o.scripts, [g]: true } }))}
        />
      )}
      {!requiredInstalled && (
        <div className="banner info" role="status">
          Download the engine and models once (about {formatBytes(missingBytes)}) to view and OCR
          PDFs offline. Your PDFs never leave this device.
          <button onClick={() => setPanelOpen(true)}>Make available offline</button>
        </div>
      )}
      <main className="workspace">
        <PageList
          doc={doc}
          docKey={file ? file.name + file.size : ''}
          page={page}
          onPage={setPage}
          states={pageStates}
        />
        <DocumentPane
          file={file}
          onFile={onFile}
          doc={doc}
          engine={engine}
          page={page}
          onPage={setPage}
          result={active?.run.pages[page] ?? null}
          stage={pageStates[page] ?? null}
          selected={sel?.page === page ? sel.block : null}
          onSelect={(b) => selectBlock(page, b)}
        />
        <ResultsPane
          ocr={ocr.state}
          page={page}
          selected={sel}
          onSelect={selectBlock}
          pdf={active && file && doc.status === 'open' ? { file, password: doc.password } : null}
          runs={runs}
        />
      </main>
      <StatusBar
        shellReady={shellReady}
        modelsReady={requiredInstalled}
        engine={engine}
        doc={doc}
        ocr={ocr.state}
      />
      {panelOpen && (
        <OfflinePanel
          packs={packs}
          engine={engine}
          onClose={() => setPanelOpen(false)}
          onShowRun={ocr.show}
          ocr={ocr.state}
        />
      )}
    </div>
  );
}
