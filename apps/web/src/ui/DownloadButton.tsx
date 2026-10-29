import { useMemo, useState } from 'react';
import { exportDoc, type ExportDoc } from '@ocr-lab/formats';
import { downloadBlob } from '../download';
import {
  alreadySearchable,
  EXPORTS,
  exportFile,
  unavailable,
  type ExportGroup,
  type ExportKind,
  type PdfSource,
} from '../export';
import type { OcrState } from '../hooks/useOcr';
import { INDRA_ENGINE_ID } from '../runtime/indra-engine';
import { tesseractEngineId } from '../runtime/tesseract-engine';
import { updateSettings, useSettings } from '../settings';
import { ChevronIcon, DownloadIcon, SearchTextIcon } from './icons';
import { Popover } from './popover';
import { ReportLink } from './ReportLink';

type Active = Exclude<OcrState, { status: 'idle' }>;

/** The run's done pages, in order, as every exporter reads them. */
export function useExportDoc(ocr: Active): ExportDoc {
  return useMemo(
    () =>
      exportDoc(
        ocr.run,
        ocr.info.fileName,
        ocr.info.engine ??
          (ocr.info.options.engine === 'tesseract'
            ? tesseractEngineId(ocr.info.options.languages)
            : INDRA_ENGINE_ID),
        ocr.info.options,
      ),
    [ocr.run, ocr.info],
  );
}

/** Makes and saves one format; reports what it is doing. */
function useExporter(doc: ExportDoc, pdf: PdfSource | null) {
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (kind: ExportKind) => {
    setBusy(kind);
    setError(null);
    try {
      const f = await exportFile(kind, doc, pdf);
      downloadBlob(f.name, f.blob);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, save };
}

const GROUPS: ExportGroup[] = ['Documents', 'Tables', 'Data', 'All'];

/**
 * Download: a split button. The main part saves the last format used (Word at
 * first); the arrow lists every format. Files are made on this device.
 */
export function DownloadButton({ ocr, pdf }: { ocr: Active; pdf: PdfSource | null }) {
  const doc = useExportDoc(ocr);
  const { download } = useSettings();
  const { busy, error, save } = useExporter(doc, pdf);
  const preferred =
    EXPORTS.find((x) => x.kind === download && !unavailable(x.kind, doc, pdf)) ?? EXPORTS[0]!;
  const why = unavailable(preferred.kind, doc, pdf);
  return (
    <div className="split-button" data-testid="download">
      <button
        className="primary"
        disabled={!!why || busy !== null}
        title={why ?? preferred.hint}
        data-testid="download-main"
        onClick={() => void save(preferred.kind)}
      >
        <DownloadIcon />
        {busy === preferred.kind ? 'Preparing…' : `Download ${preferred.short}`}
      </button>
      <Popover
        label={<ChevronIcon />}
        title="All formats"
        buttonClass="primary caret"
        align="right"
        disabled={!doc.pages.length}
        testId="download-menu"
      >
        {(close) => (
          <div className="download-menu" role="menu" aria-label="Download">
            {GROUPS.map((g) => (
              <div key={g} className="menu-group">
                {g !== 'All' && <p className="menu-title">{g}</p>}
                {EXPORTS.filter((x) => x.group === g).map((x) => {
                  const why = unavailable(x.kind, doc, pdf);
                  return (
                    <button
                      key={x.kind}
                      role="menuitem"
                      data-export={x.kind}
                      disabled={!!why || busy !== null}
                      onClick={() =>
                        void save(x.kind).then((ok) => {
                          if (!ok) return;
                          updateSettings({ download: x.kind });
                          close();
                        })
                      }
                    >
                      <span>{busy === x.kind ? `${x.label}…` : x.label}</span>
                      <span className="muted small">{why ?? x.hint}</span>
                    </button>
                  );
                })}
              </div>
            ))}
            <p className="muted small">Files are made on this device; nothing is uploaded.</p>
          </div>
        )}
      </Popover>
      {error && (
        <span className="error small" role="alert">
          {error} <ReportLink error={error} />
        </span>
      )}
    </div>
  );
}

/** The searchable PDF, one click: the scan with selectable text. */
export function SearchablePdfButton({ ocr, pdf }: { ocr: Active; pdf: PdfSource | null }) {
  const doc = useExportDoc(ocr);
  const { busy, error, save } = useExporter(doc, pdf);
  const why = unavailable('pdf', doc, pdf);
  const same = alreadySearchable(doc);
  return (
    <>
      <button
        disabled={!!why || busy !== null}
        data-testid="searchable-pdf"
        title={
          why ??
          (same
            ? 'This PDF already has selectable text: you get it as it is'
            : 'The same pages, with invisible text you can select, copy and search')
        }
        onClick={() => void save('pdf')}
      >
        <SearchTextIcon />
        {busy ? 'Making PDF…' : 'Searchable PDF'}
      </button>
      {error && (
        <span className="error small" role="alert">
          {error} <ReportLink error={error} />
        </span>
      )}
    </>
  );
}
