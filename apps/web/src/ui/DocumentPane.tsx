import { useState } from 'react';
import { formatBytes } from '../format';

export function DocumentPane({ file, onFile }: { file: File | null; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  return (
    <section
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
      {file ? (
        <div className="empty">
          <p className="big">{file.name}</p>
          <p className="muted">
            {formatBytes(file.size)} · loaded in memory only. Page rendering arrives with the PDF
            engine (stage S3).
          </p>
        </div>
      ) : (
        <div className="empty">
          <p className="big">Drop a PDF here</p>
          <p className="muted">
            or use “Open PDF”. Files are processed on this device and never uploaded.
          </p>
        </div>
      )}
    </section>
  );
}
