import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { getViewer } from '../runtime/viewer';

/**
 * One PDF page rendered by PDFium in the viewer worker, drawn into a canvas.
 * `lazy` renders only once the canvas is near the viewport (thumbnails): the
 * viewer worker renders one page at a time, so a long list rendered at once
 * would hold up the page being read.
 */
export function PageCanvas({
  index,
  scale,
  docKey,
  className,
  label,
  lazy,
  style,
}: {
  index: number;
  scale: number;
  docKey: string;
  className?: string;
  label: string;
  lazy?: boolean;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ms, setMs] = useState<number | null>(null);
  const [near, setNear] = useState(!lazy || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: '400px 0px' },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  useEffect(() => {
    if (!near) return;
    let alive = true;
    getViewer()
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
  }, [index, scale, docKey, near]);
  return (
    <canvas
      ref={ref}
      className={className}
      style={style}
      aria-label={label}
      data-render-ms={ms ?? undefined}
    />
  );
}
