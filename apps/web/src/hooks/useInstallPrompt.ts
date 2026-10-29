import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const KEY = 'ocr-lab.install-hint-dismissed';

function dismissedBefore(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The browser's own "install this app" prompt (Chromium), kept for the moment
 * the user has seen the app work. Null when the browser does not offer it, the
 * app is installed, or the user said no once.
 */
export function useInstallPrompt(): { install: () => void; dismiss: () => void } | null {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(dismissedBefore);
  useEffect(() => {
    const on = (e: Event) => {
      e.preventDefault();
      setEvent(e as BeforeInstallPromptEvent);
    };
    const installed = () => setEvent(null);
    addEventListener('beforeinstallprompt', on);
    addEventListener('appinstalled', installed);
    return () => {
      removeEventListener('beforeinstallprompt', on);
      removeEventListener('appinstalled', installed);
    };
  }, []);
  if (!event || hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      // not remembered; hidden for this visit
    }
  };
  return {
    install: () => {
      void event.prompt();
      void event.userChoice.finally(() => setEvent(null));
    },
    dismiss,
  };
}
