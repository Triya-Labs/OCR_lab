import type { EngineId, ScriptGroup } from '@ocr-lab/engine-api';
import { PACKS } from '@ocr-lab/packs';
import type { DocState } from '../hooks/useDocument';
import type { OcrState } from '../hooks/useOcr';
import type { PacksState } from '../hooks/usePacks';
import type { PdfSource } from '../export';
import { formatBytes } from '../format';
import { TESS_LANGUAGES } from '../languages';
import { QUALITY, runScripts, type UiOptions } from '../options';
import { CORE_LANGUAGES, INDRA_MATH, SCRIPT_PACKS } from '../scripts';
import { DownloadButton, SearchablePdfButton } from './DownloadButton';
import { EngineSwitch } from './EngineSwitch';
import { FileIcon, GlobeIcon, PlayIcon, SlidersIcon, UploadIcon, XIcon } from './icons';
import { Popover } from './popover';
import { RunProgress } from './RunProgress';

interface Props {
  file: File | null;
  doc: DocState;
  onOpen: () => void;
  onClose: () => void;
  engine: EngineId;
  onEngine: (e: EngineId) => void;
  options: UiOptions;
  onOptions: (o: UiOptions) => void;
  packs: PacksState;
  /** Indra script packs installed (cjk, rtl, world). */
  scriptsInstalled: readonly ScriptGroup[];
  /** Tesseract languages chosen (installed or not). */
  tessChosen: readonly string[];
  onTessChosen: (l: string[]) => void;
  pagesError: string | null;
  /** Why the conversion cannot start, or null. */
  runBlocked: string | null;
  ocr: OcrState;
  /** The results are a run of the open PDF (Download needs them; the searchable PDF the file). */
  pdf: PdfSource | null;
  onRun: () => void;
  onCancel: () => void;
  /** Narrow screens: which pane shows. */
  view: 'page' | 'result';
  onView: (v: 'page' | 'result') => void;
}

const complete = (packs: PacksState, id: string) => packs.status[id]?.complete ?? false;

/** A pack row in a menu: a checkbox once installed, a download button before. */
function PackChoice({
  packs,
  packId,
  label,
  detail,
  checked,
  onCheck,
  disabled = false,
}: {
  packs: PacksState;
  packId: string;
  label: string;
  detail?: string;
  checked: boolean;
  onCheck: (on: boolean) => void;
  disabled?: boolean;
}) {
  const pack = PACKS.find((p) => p.id === packId)!;
  const has = complete(packs, packId);
  const pr = packs.progress[packId];
  const err = packs.errors[packId];
  return (
    <div className="pack-choice" data-pack={packId}>
      <label className={has ? '' : 'unavailable'}>
        <input
          type="checkbox"
          checked={has && checked}
          disabled={!has || disabled}
          onChange={(e) => onCheck(e.target.checked)}
        />
        <span>
          {label}
          {detail && <span className="muted small block">{detail}</span>}
        </span>
      </label>
      {!has &&
        (pr ? (
          <span className="small muted">{Math.floor((100 * pr.loaded) / pr.total)}%</span>
        ) : (
          <button
            className="small-button"
            onClick={() => void packs.install(pack).then((ok) => ok && onCheck(true))}
          >
            Download {formatBytes(pack.files.reduce((s, f) => s + f.bytes, 0))}
          </button>
        ))}
      {err && <span className="error small block">Download failed: {err}</span>}
    </div>
  );
}

function LanguagesMenu(p: Props) {
  if (p.engine === 'tesseract') {
    const on = TESS_LANGUAGES.filter(
      (l) => p.tessChosen.includes(l.code) && complete(p.packs, l.packId),
    );
    const summary = on.length
      ? on.map((l) => l.label.replace(/ \(.*\)$/, '')).join(' + ')
      : 'English';
    return (
      <Popover
        label={
          <>
            <GlobeIcon /> <span data-testid="languages-summary">{summary}</span>
          </>
        }
        title="The languages of the document"
        testId="languages"
      >
        <div className="menu-panel" role="group" aria-label="Languages">
          <p className="menu-title">Document languages</p>
          <p className="muted small">
            Tesseract reads the languages you tick. Choose only the ones in the document: each extra
            language makes reading slower.
          </p>
          {TESS_LANGUAGES.map((l) => (
            <PackChoice
              key={l.code}
              packs={p.packs}
              packId={l.packId}
              label={l.label}
              checked={p.tessChosen.includes(l.code)}
              onCheck={(c) =>
                p.onTessChosen(
                  c
                    ? [...new Set([...p.tessChosen, l.code])]
                    : p.tessChosen.filter((x) => x !== l.code),
                )
              }
            />
          ))}
        </div>
      </Popover>
    );
  }
  const on = runScripts(p.options, p.scriptsInstalled);
  return (
    <Popover
      label={
        <>
          <GlobeIcon /> Languages
          <span className="count" data-testid="scripts-summary">
            {on.length ? `+${on.length}` : ''}
          </span>
        </>
      }
      title="Languages Indra can read"
      testId="languages"
    >
      <div className="menu-panel" role="group" aria-label="Scripts">
        <p className="menu-title">Languages</p>
        <p className="muted small">
          Indra recognises the script of every line by itself. Included: {CORE_LANGUAGES}. Add other
          scripts here:
        </p>
        {SCRIPT_PACKS.map((s) => (
          <PackChoice
            key={s.group}
            packs={p.packs}
            packId={s.packId}
            label={s.label}
            detail={s.languages}
            checked={p.options.scripts[s.group]}
            onCheck={(c) =>
              p.onOptions({ ...p.options, scripts: { ...p.options.scripts, [s.group]: c } })
            }
          />
        ))}
      </div>
    </Popover>
  );
}

const MODES: { mode: UiOptions['mode']; label: string; hint: string }[] = [
  {
    mode: 'auto',
    label: 'Smart (recommended)',
    hint: 'Use the text already in the PDF; read scanned parts with OCR',
  },
  { mode: 'ocr', label: 'Always OCR', hint: 'For scans, or PDFs whose text copies as gibberish' },
  { mode: 'text', label: 'Only the PDF’s own text', hint: 'No OCR: fastest, skips scans' },
];

function OptionsMenu(p: Props) {
  const o = p.options;
  const set = <K extends keyof UiOptions>(k: K, v: UiOptions[K]) => p.onOptions({ ...o, [k]: v });
  const indra = p.engine === 'indra';
  const mathPack = PACKS.find((x) => x.id === INDRA_MATH)!;
  return (
    <Popover
      label={
        <>
          <SlidersIcon /> Options
          {(o.pages || o.mode !== 'auto' || o.dpi !== 200) && <i className="dot" aria-hidden />}
        </>
      }
      title="Pages, quality and more"
      testId="options"
    >
      <div className="menu-panel options-panel">
        <label className="field">
          <span className="menu-title">Pages</span>
          <input
            className={p.pagesError ? 'invalid' : ''}
            type="text"
            inputMode="numeric"
            placeholder="All pages (or e.g. 1-3, 5)"
            aria-label="Pages"
            value={o.pages}
            aria-invalid={p.pagesError !== null}
            onChange={(e) => set('pages', e.target.value)}
          />
          {p.pagesError && <span className="error small">{p.pagesError}</span>}
        </label>
        <fieldset>
          <legend className="menu-title">Quality</legend>
          <div className="segmented" role="radiogroup" aria-label="Quality">
            {QUALITY.map((q) => (
              <button
                key={q.dpi}
                role="radio"
                aria-checked={o.dpi === q.dpi}
                className={o.dpi === q.dpi ? 'on' : ''}
                title={`${q.hint} (${q.dpi} dpi)`}
                onClick={() => set('dpi', q.dpi)}
              >
                {q.label}
              </button>
            ))}
          </div>
        </fieldset>
        {indra && (
          <>
            <fieldset>
              <legend className="menu-title">Reading</legend>
              {MODES.map((m) => (
                <label key={m.mode} className="radio-row">
                  <input
                    type="radio"
                    name="mode"
                    checked={o.mode === m.mode}
                    onChange={() => set('mode', m.mode)}
                  />
                  <span>
                    {m.label}
                    <span className="muted small block">{m.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend className="menu-title">Also</legend>
              <label className="radio-row">
                <input
                  type="checkbox"
                  checked={o.imageOcr}
                  disabled={o.mode === 'ocr'}
                  onChange={(e) => set('imageOcr', e.target.checked)}
                />
                <span>Read text inside pictures</span>
              </label>
              <label className="radio-row">
                <input
                  type="checkbox"
                  checked={o.furniture}
                  onChange={(e) => set('furniture', e.target.checked)}
                />
                <span>Keep page headers and footers</span>
              </label>
              <PackChoice
                packs={p.packs}
                packId={mathPack.id}
                label="Math formulas as LaTeX"
                detail="Slower: each formula is decoded"
                checked={o.math}
                onCheck={(c) => set('math', c)}
              />
            </fieldset>
          </>
        )}
      </div>
    </Popover>
  );
}

export function Toolbar(p: Props) {
  const { ocr } = p;
  const running = ocr.status === 'running';
  const hasResults = ocr.status !== 'idle' && ocr.run.done > 0 && !running;
  return (
    <div className="toolbar" role="toolbar" aria-label="Convert">
      <div className="file-chip" title={p.file?.name}>
        <FileIcon />
        {p.file ? (
          <>
            <span className="file-name">{p.file.name}</span>
            <span className="muted small" data-testid="doc">
              {p.doc.status === 'open'
                ? `${p.doc.pageCount} page${p.doc.pageCount > 1 ? 's' : ''}`
                : formatBytes(p.file.size)}
            </span>
            <button
              className="icon-button"
              aria-label="Remove this PDF"
              title="Remove this PDF"
              onClick={p.onClose}
            >
              <XIcon size={16} />
            </button>
          </>
        ) : (
          <>
            <span className="muted">Saved conversion</span>
            <button
              className="icon-button"
              aria-label="Close this conversion"
              title="Close this conversion"
              onClick={p.onClose}
            >
              <XIcon size={16} />
            </button>
          </>
        )}
      </div>
      <button className="icon-text" onClick={p.onOpen} title="Open another PDF">
        <UploadIcon /> <span className="hide-narrow">Open</span>
      </button>
      <span className="toolbar-sep" aria-hidden="true" />
      <EngineSwitch value={p.engine} onChange={p.onEngine} disabled={running} />
      <LanguagesMenu {...p} />
      <OptionsMenu {...p} />
      <span className="spacer" />
      {running && ocr.status === 'running' ? (
        <RunProgress ocr={ocr} onCancel={p.onCancel} />
      ) : (
        <button
          className={hasResults ? '' : 'primary'}
          disabled={p.runBlocked !== null}
          title={p.runBlocked ?? 'Read the chosen pages on this device'}
          data-testid="convert"
          onClick={p.onRun}
        >
          <PlayIcon /> {hasResults ? 'Convert again' : 'Convert'}
        </button>
      )}
      {hasResults && (
        <>
          <SearchablePdfButton ocr={ocr} pdf={p.pdf} />
          <DownloadButton ocr={ocr} pdf={p.pdf} />
        </>
      )}
      {p.runBlocked && !running && !hasResults && (
        <span className="muted small blocked-why">{p.runBlocked}</span>
      )}
      <div className="segmented view-switch" role="tablist" aria-label="Show">
        {(['page', 'result'] as const).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={p.view === v}
            className={p.view === v ? 'on' : ''}
            onClick={() => p.onView(v)}
          >
            {v === 'page' ? 'Page' : 'Result'}
          </button>
        ))}
      </div>
    </div>
  );
}
