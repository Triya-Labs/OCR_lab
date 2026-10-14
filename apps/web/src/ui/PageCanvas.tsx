import { useEffect, useRef, useState } from 'react';
import { getEngine } from '../runtime/engine';

/** One PDF page rendered by PDFium in the engine worker, drawn into a canvas. */
export function PageCanvas({
  index,
  scale,
  docKey,
  className,
  label,
}: {
  index: number;
  scale: number;
  docKey: string;
  className?: string;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    getEngine()
      .render(index, scale)
      .then((p) => {
        const c = ref.current;
        if (!alive || !c) return;
        c.width = p.width;
        c.height = p.height;
        c.getContext('2d')!.putImageData(
          new ImageData(new Uint8ClampedArray(p.rgba.buffer as ArrayBuffer), p.width, p.height),
          0,
          0,
        );
        setMs(p.ms);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [index, scale, docKey]);
  return (
    <canvas ref={ref} className={className} aria-label={label} data-render-ms={ms ?? undefined} />
  );
}
