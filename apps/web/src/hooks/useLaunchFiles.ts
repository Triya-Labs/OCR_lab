import { useEffect } from 'react';

interface LaunchParams {
  files: FileSystemFileHandle[];
}
interface LaunchQueue {
  setConsumer(consumer: (params: LaunchParams) => void): void;
}

/** PDFs opened with the installed app ("Open with OCR Lab", manifest file_handlers). */
export function useLaunchFiles(onFile: (file: File) => void): void {
  useEffect(() => {
    const queue = (window as unknown as { launchQueue?: LaunchQueue }).launchQueue;
    queue?.setConsumer(async (params) => {
      const handle = params.files[0];
      if (handle) onFile(await handle.getFile());
    });
  }, [onFile]);
}
