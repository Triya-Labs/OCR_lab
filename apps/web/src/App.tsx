import { useCallback, useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { DEFAULT_OPTIONS as ENGINE_DEFAULTS, type EngineId } from '@ocr-lab/engine-api';
import { usePacks } from './hooks/usePacks';
import { useLaunchFiles } from './hooks/useLaunchFiles';
import { useSharedFile } from './hooks/useSharedFile';
import { useEngine } from './hooks/useEngine';
import { useDocument } from './hooks/useDocument';
import { useOcr } from './hooks/useOcr';
import { useStarter } from './hooks/useStarter';
import { useInstallPrompt } from './hooks/useInstallPrompt';
import { markUpdatingHere, useReplacedShell } from './hooks/useReplacedShell';
import { devicePlan } from './runtime/ocr';
import { DEFAULT_UI_OPTIONS, isPdf, PDF_ACCEPT, runScripts, type UiOptions } from './options';
import { INDRA_MATH, installedScripts } from './scripts';
import { runLanguages } from './languages';
import { STARTER, starterBytes, VIEWER } from './starter';
import { parsePageRange } from './page-range';
import { updateSettings, useSettings } from './settings';
import { formatBytes } from './format';
import { Header } from './ui/Header';
import { Landing } from './ui/Landing';
import { Toolbar } from './ui/Toolbar';
import { UnroutedBanner } from './ui/UnroutedBanner';
import { SettingsPanel } from './ui/SettingsPanel';
import { DocumentPane } from './ui/DocumentPane';
import { PageList, type PageStates } from './ui/PageList';
import { ResultsPane } from './ui/ResultsPane';
import { StatusBar } from './ui/StatusBar';
import { About } from './ui/About';
import { DiagnosticsContext, ReportLink } from './ui/ReportLink';
import { diagnosticsReport } from './ui/DiagnosticsSettings';
import { UploadIcon } from './ui/icons';

function useHashRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#/, '') || '/';
}

/** Light by default; dark or the device's choice when the user picks it (Settings). */
function useTheme(theme: string) {
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
}

export function App() {
  const route = useHashRoute();
  const packs = usePacks();
  const settings = useSettings();
  useTheme(settings.theme);
  const sw = useRegisterSW({ immediate: true });
  const [needRefresh] = sw.needRefresh;
  const replaced = useReplacedShell();
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(0);
  const [options, setOptions] = useState<UiOptions>(DEFAULT_UI_OPTIONS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  // The drop overlay ends however the drag ends: dropped here (also on the landing
  // dropzone, which stops the drop's propagation), dropped or cancelled elsewhere,
  // or the pointer gone without a dragleave (some browsers skip it on Esc or when
  // leaving over an iframe). dragover repeats while a drag is over the page, so its
  // silence also ends the overlay.
  const dragTimer = useRef(0);
  const endDrag = useCallback(() => {
    clearTimeout(dragTimer.current);
    setDragging(false);
  }, []);
  useEffect(() => {
    const opts = { capture: true };
    addEventListener('drop', endDrag, opts);
    addEventListener('dragend', endDrag, opts);
    return () => {
      removeEventListener('drop', endDrag, opts);
      removeEventListener('dragend', endDrag, opts);
      clearTimeout(dragTimer.current);
    };
  }, [endDrag]);
  // Narrow screens show the page or the result.
  const [view, setView] = useState<'page' | 'result'>('page');
  // The block selected in the viewer or the output (page, block index).
  const [sel, setSel] = useState<{ page: number; block: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const onFile = useCallback((f: File) => {
    setDragging(false);
    setFile(f);
    setPage(0);
    setSel(null);
    setView('page');
  }, []);
  const openPicker = () => input.current?.click();
  useLaunchFiles(onFile);
  const shareMessage = useSharedFile(onFile);

  const complete = (id: string) => packs.status[id]?.complete ?? false;
  const engineId: EngineId = settings.engine;
  const viewerInstalled = VIEWER.every((p) => complete(p.id));
  const engine = useEngine(viewerInstalled);
  const doc = useDocument(file, engine.status === 'ready');
  const ocr = useOcr();
  // The engine's English set downloads by itself once a PDF is open.
  const starter = useStarter(packs, STARTER[engineId], !!file);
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
    if (block !== null) {
      setPage(p);
      setView('page');
    }
  }, []);
  const scriptsInstalled = installedScripts(complete);
  const range = doc.status === 'open' ? parsePageRange(options.pages, doc.pageCount) : null;
  const pagesError = range && 'error' in range ? range.error : null;
  const preparingWhy = starter.missing.length
    ? starter.busy
      ? 'Preparing the engine…'
      : 'Download the engine first'
    : null;
  const runBlocked = !file
    ? 'Open a PDF first'
    : (preparingWhy ??
      (doc.status === 'error'
        ? 'This PDF cannot be opened'
        : doc.status !== 'open'
          ? 'Opening the PDF…'
          : pagesError
            ? `Pages: ${pagesError}`
            : null));
  const onRun = () => {
    if (doc.status !== 'open' || !file || !range || 'error' in range) return;
    const { pages: _, scripts: __, ...rest } = options;
    setView('result');
    void ocr.run(
      file,
      doc.password,
      doc.pageCount,
      {
        ...ENGINE_DEFAULTS,
        ...rest,
        engine: engineId,
        math: engineId === 'indra' && options.math && complete(INDRA_MATH),
        scripts: engineId === 'indra' ? runScripts(options, scriptsInstalled) : [],
        ...(engineId === 'tesseract'
          ? { mode: 'ocr' as const, languages: runLanguages(settings.tessLanguages, complete) }
          : {}),
        maxPagePixels: devicePlan().maxPagePixels,
      },
      range.pages,
    );
  };
  const installApp = useInstallPrompt();
  const shellReady = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;
  const offlineReady = shellReady && STARTER[engineId].every((p) => complete(p.id));
  const diagnostics = () => diagnosticsReport(packs, engine, ocr.state);

  if (route === '/about')
    return (
      <DiagnosticsContext.Provider value={diagnostics}>
        <About />
      </DiagnosticsContext.Provider>
    );

  const preparing = starter.busy
    ? `Preparing the engine (first time only): ${formatBytes(starter.loaded)} of ${formatBytes(starter.total)}`
    : null;
  return (
    <DiagnosticsContext.Provider value={diagnostics}>
      <div
        className={dragging ? 'app dragging' : 'app'}
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes('Files')) return;
          e.preventDefault();
          setDragging(true);
          clearTimeout(dragTimer.current);
          dragTimer.current = window.setTimeout(endDrag, 400);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target || !e.relatedTarget) endDrag();
        }}
        onDropCapture={endDrag}
        onDrop={(e) => {
          e.preventDefault();
          const f = [...e.dataTransfer.files].find(isPdf);
          if (f) onFile(f);
        }}
      >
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
        <Header offlineReady={offlineReady} onSettings={() => setSettingsOpen(true)} />
        {replaced ? (
          <div className="banner warn" role="alert" data-testid="replaced-shell">
            OCR Lab was updated in another window. Reload this window to keep using it.
            <button onClick={() => location.reload()}>Reload</button>
          </div>
        ) : (
          needRefresh && (
            <div className="banner" role="status">
              A new version of OCR Lab is ready.
              <button
                onClick={() => {
                  markUpdatingHere();
                  void sw.updateServiceWorker(true);
                }}
              >
                Reload
              </button>
            </div>
          )
        )}
        {shareMessage && (
          <div className="banner" role="status">
            {shareMessage}
          </div>
        )}
        {(file || shown) && (
          <>
            <Toolbar
              file={file}
              doc={doc}
              onOpen={openPicker}
              onClose={() => {
                setFile(null);
                resetOcr();
              }}
              engine={engineId}
              onEngine={(e) => updateSettings({ engine: e })}
              options={options}
              onOptions={setOptions}
              packs={packs}
              scriptsInstalled={scriptsInstalled}
              tessChosen={settings.tessLanguages}
              onTessChosen={(l) => updateSettings({ tessLanguages: l })}
              pagesError={pagesError}
              runBlocked={runBlocked}
              ocr={ocr.state}
              pdf={
                active && file && doc.status === 'open' ? { file, password: doc.password } : null
              }
              onRun={onRun}
              onCancel={ocr.cancel}
              view={view}
              onView={setView}
            />
            {starter.busy && (
              <div className="banner info" role="status" data-testid="starter-progress">
                <span>{preparing}. After this, it also works offline.</span>
                <progress value={starter.loaded} max={starter.total} />
              </div>
            )}
            {starter.error && !starter.busy && (
              <div className="banner warn" role="alert" data-testid="starter-error">
                <span>The engine could not be downloaded: {starter.error}</span>
                <button onClick={starter.install}>Try again</button>
                <ReportLink error={starter.error} />
              </div>
            )}
            {shown && !active && (
              <div className="banner info" role="status">
                Showing a saved conversion of “{shown.info.fileName}”. Open that PDF to see it on
                the pages.
              </div>
            )}
            {installApp && ocr.state.status === 'done' && (
              <div className="banner info" role="status" data-testid="install-hint">
                <span>
                  Install OCR Lab as an app: open PDFs from your computer, also without internet.
                </span>
                <button className="primary small-button" onClick={installApp.install}>
                  Install
                </button>
                <button className="small-button" onClick={installApp.dismiss}>
                  Not now
                </button>
              </div>
            )}
            {active && (
              <UnroutedBanner
                run={active}
                packs={packs}
                enabled={options.scripts}
                onEnable={(g) =>
                  setOptions((o) => ({ ...o, scripts: { ...o.scripts, [g]: true } }))
                }
              />
            )}
            <main className={`workspace show-${view}`}>
              <PageList
                doc={doc}
                docKey={file ? file.name + file.size : ''}
                page={page}
                onPage={setPage}
                states={pageStates}
              />
              <DocumentPane
                file={file}
                doc={doc}
                engine={engine}
                preparing={
                  preparing ?? (starter.missing.length ? 'The engine is not downloaded yet.' : null)
                }
                page={page}
                onPage={setPage}
                result={active?.run.pages[page] ?? null}
                stage={pageStates[page] ?? null}
                selected={sel?.page === page ? sel.block : null}
                onSelect={(b) => selectBlock(page, b)}
              />
              <ResultsPane ocr={ocr.state} page={page} selected={sel} onSelect={selectBlock} />
            </main>
          </>
        )}
        {!file && !shown && (
          <main className="landing-wrap">
            <Landing
              onOpen={openPicker}
              onFile={onFile}
              engine={engineId}
              onEngine={(e) => updateSettings({ engine: e })}
              setupBytes={packs.loaded ? starterBytes(engineId, complete) : 0}
            />
          </main>
        )}
        <StatusBar
          shellReady={shellReady}
          modelsReady={offlineReady}
          engine={engine}
          doc={doc}
          ocr={ocr.state}
        />
        {dragging && (
          <div className="drop-overlay" aria-hidden="true">
            <UploadIcon size={40} />
            <p>Drop the PDF to open it</p>
          </div>
        )}
        {settingsOpen && (
          <SettingsPanel
            packs={packs}
            engine={engine}
            onClose={() => setSettingsOpen(false)}
            onShowRun={ocr.show}
            ocr={ocr.state}
          />
        )}
      </div>
    </DiagnosticsContext.Provider>
  );
}
