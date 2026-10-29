// "Report a problem": opens a prefilled GitHub issue in a new tab. Nothing is
// sent by the app; the user sees the issue and decides whether to submit it.
// The report holds the app version, the browser and an error message the user
// saw, plus (optionally) the diagnostics report: never document content.

export const REPO_URL = 'https://github.com/shubhs650/OCR_lab';
export const HOME_URL = 'https://www.openengtools.com';

/** GitHub rejects very long URLs; keep the whole link well under 8 KB. */
const MAX_BODY = 6000;

export function issueUrl(opts: { title?: string; error?: string; diagnostics?: string } = {}) {
  const parts = [
    '**What happened?**',
    '<!-- Describe what you did and what went wrong. Please do not attach confidential documents. -->',
    '',
    '',
    '**What did you expect?**',
    '',
    '',
    `**App:** OCR Lab ${__APP_VERSION__} · ${navigator.userAgent}`,
  ];
  if (opts.error) parts.push('', '**Error shown:**', '```', opts.error.slice(0, 1500), '```');
  let body = parts.join('\n');
  if (opts.diagnostics) {
    const room = MAX_BODY - body.length - 120;
    const d =
      opts.diagnostics.length > room
        ? opts.diagnostics.slice(0, Math.max(0, room)) + '\n… (truncated)'
        : opts.diagnostics;
    body +=
      '\n\n<details><summary>Diagnostics (no document content)</summary>\n\n```json\n' +
      d +
      '\n```\n</details>';
  }
  const q = new URLSearchParams({ title: opts.title ?? '', body });
  return `${REPO_URL}/issues/new?${q.toString()}`;
}
