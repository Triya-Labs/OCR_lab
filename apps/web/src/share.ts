// Share target hand-over between the service worker and the page. The SW takes
// the POST /share form, keeps the PDF in a same-origin cache for a moment and
// redirects to /?share=1; the page takes the file and deletes the entry. The
// file never leaves the device.

export const SHARE_CACHE = 'ocr-lab-share';
export const SHARE_KEY = '/__shared-file';
export const SHARE_NAME_HEADER = 'X-File-Name';
