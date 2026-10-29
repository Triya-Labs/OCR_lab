import type { EngineId } from '@ocr-lab/engine-api';
import { ENGINES } from '../starter';

/** Indra OCR or Tesseract: a two-way switch (compact) or two cards (landing). */
export function EngineSwitch({
  value,
  onChange,
  cards = false,
  disabled = false,
}: {
  value: EngineId;
  onChange: (e: EngineId) => void;
  cards?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className={cards ? 'engine-cards' : 'segmented'} role="radiogroup" aria-label="OCR engine">
      {(Object.keys(ENGINES) as EngineId[]).map((id) => (
        <button
          key={id}
          role="radio"
          aria-checked={value === id}
          className={value === id ? 'on' : ''}
          disabled={disabled}
          title={ENGINES[id].blurb}
          data-engine={id}
          onClick={() => onChange(id)}
        >
          <span className="engine-name">{ENGINES[id].name}</span>
          {cards && <span className="engine-blurb">{ENGINES[id].blurb}</span>}
        </button>
      ))}
    </div>
  );
}
