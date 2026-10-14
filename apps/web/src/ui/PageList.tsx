import type { DocState } from '../hooks/useDocument';
import { PageCanvas } from './PageCanvas';

const THUMB_W = 132;
const MAX_THUMBS = 200;

export function PageList({
  doc,
  docKey,
  page,
  onPage,
}: {
  doc: DocState;
  docKey: string;
  page: number;
  onPage: (i: number) => void;
}) {
  return (
    <aside className="pages" aria-label="Pages">
      <h2>Pages{doc.status === 'open' ? ` (${doc.pageCount})` : ''}</h2>
      {doc.status !== 'open' ? (
        <p className="muted">No document</p>
      ) : (
        <ol className="thumbs">
          {doc.sizes.slice(0, MAX_THUMBS).map(([w], i) => (
            <li key={i}>
              <button
                className={i === page ? 'thumb active' : 'thumb'}
                onClick={() => onPage(i)}
                aria-label={`Show page ${i + 1}`}
              >
                <PageCanvas
                  index={i}
                  scale={(THUMB_W * devicePixelRatio) / w}
                  docKey={docKey}
                  label={`Page ${i + 1} thumbnail`}
                />
                <span>{i + 1}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
