// "Report a problem": opens a prefilled GitHub issue in a new tab. Nothing is
// sent by the app; the user sees the issue and decides whether to submit it.
// The report holds the app version, the browser and an error message the user
// saw, plus (optionally) the diagnostics report: never document content.

export const REPO_URL = 'https://github.com/shubhs650/OCR_lab';
export const HOME_URL = 'https://www.openengtools.com';

/** GitHub rejects very long URLs; keep the whole link, as encoded, under 8 KB. */
export const MAX_URL = 7500;

export function issueUrl(opts: { title?: string; error?: string; diagnostics?: string } = {}) {
  const head = [
    '**What happened?**',
    '<!-- Describe what you did and what went wrong. Please do not attach confidential documents. -->',
    '',
    '',
    '**What did you expect?**',
    '',
    '',
    `**App:** OCR Lab ${__APP_VERSION__} · ${navigator.userAgent}`,
  ].join('\n');
  const url = (error: string, diagnostics: string | null, cut: boolean) => {
    let body = head;
    if (error) body += '\n\n**Error shown:**\n```\n' + error + '\n```';
    if (diagnostics !== null)
      body +=
        '\n\n<details><summary>Diagnostics (no document content)</summary>\n\n```json\n' +
        diagnostics +
        (cut ? '\n… (truncated)' : '') +
        '\n```\n</details>';
    const q = new URLSearchParams({ title: opts.title ?? '', body });
    return `${REPO_URL}/issues/new?${q.toString()}`;
  };
  // The longest prefix of `s` (by characters) for which `make` stays within the limit;
  // the limit counts the encoded URL, where most JSON punctuation takes 3 bytes.
  const fit = (s: string, make: (prefix: string, cut: boolean) => string) => {
    if (make(s, false).length <= MAX_URL) return s;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (make(s.slice(0, mid), true).length <= MAX_URL) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, lo);
  };
  const error = fit((opts.error ?? '').slice(0, 1500), (e) => url(e, null, false));
  if (!opts.diagnostics) return url(error, null, false);
  const d = fit(opts.diagnostics, (p, cut) => url(error, p, cut));
  return url(error, d, d.length < opts.diagnostics.length);
}
