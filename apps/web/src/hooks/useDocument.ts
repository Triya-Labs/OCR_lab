import { useCallback, useEffect, useState } from 'react';
import { getViewer } from '../runtime/viewer';

export type DocState =
  | { status: 'none' }
  | { status: 'opening' }
  | { status: 'open'; pageCount: number; sizes: [number, number][]; password: string | null }
  /** `retry`: ask for the password again (the prompt was cancelled). */
  | { status: 'error'; message: string; retry?: () => void };

/** Opens the chosen PDF in the viewer worker (asks for a password when needed). */
export function useDocument(file: File | null, engineReady: boolean): DocState {
  const [state, setState] = useState<DocState>({ status: 'none' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  useEffect(() => {
    if (!file) return setState({ status: 'none' });
    if (!engineReady) return;
    let alive = true;
    setState({ status: 'opening' });
    (async () => {
      const data = new Uint8Array(await file.arrayBuffer());
      let password: string | undefined;
      for (;;) {
        const r = await getViewer().open(data.slice(), password);
        if (!alive) return;
        if (r.ok)
          return setState({
            status: 'open',
            pageCount: r.pageCount!,
            sizes: r.sizes!,
            password: password ?? null,
          });
        if (r.code === 'password') {
          const p = window.prompt(
            password === undefined
              ? `"${file.name}" is password-protected. Password:`
              : 'Wrong password. Try again:',
          );
          if (p !== null) {
            password = p;
            continue;
          }
          return setState({ status: 'error', message: 'this PDF needs its password', retry });
        }
        return setState({ status: 'error', message: r.message ?? 'cannot open the PDF' });
      }
    })().catch((e: unknown) => alive && setState({ status: 'error', message: String(e) }));
    return () => {
      alive = false;
    };
  }, [file, engineReady, attempt, retry]);
  return state;
}
