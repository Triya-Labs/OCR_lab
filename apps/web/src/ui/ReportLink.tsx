import { createContext, useContext, type ReactNode } from 'react';
import { issueUrl, REPO_URL } from '../report';
import { BugIcon } from './icons';

/** The diagnostics report of the moment (no document content), for prefilled issues. */
export const DiagnosticsContext = createContext<() => string>(() => '');

/**
 * Opens a prefilled GitHub issue in a new tab (the user reviews it on GitHub
 * before anything is posted). `error` is the message the user saw.
 */
export function ReportLink({
  error,
  title,
  className = 'report-link',
  children = 'Report this problem',
}: {
  error?: string;
  title?: string;
  className?: string;
  children?: ReactNode;
}) {
  const diagnostics = useContext(DiagnosticsContext);
  return (
    <a
      className={className}
      href={`${REPO_URL}/issues/new`}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        e.preventDefault();
        window.open(
          issueUrl({
            title: title ?? (error ? `Error: ${error.slice(0, 80)}` : ''),
            error,
            diagnostics: diagnostics(),
          }),
          '_blank',
          'noopener,noreferrer',
        );
      }}
    >
      <BugIcon size={16} />
      <span>{children}</span>
    </a>
  );
}
