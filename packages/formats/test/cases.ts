// The recorded runs the format tests read (make-results.ts writes them).
export const RESULT_CASES: [fixture: string, config: string][] = [
  ['multipage-mixed', 'auto'], // text + ocr pages, lists, tables, footnote, furniture dropped
  ['digital-two-column', 'auto-furniture'], // caption, footnote, furniture kept
  ['scan-rot90', 'auto'], // turned a quarter, tables
  ['scan-rot180', 'auto'], // turned upside down
  ['scan-skew', 'auto'], // deskewed
  ['hybrid-image-text', 'auto'], // text layer + OCR'd image text
  ['scan-multiscript', 'auto'], // Cyrillic, Greek, Devanagari, Bengali OCR text
  ['digital-rotated', 'auto'], // /Rotate pages
  ['digital-cropbox', 'auto'], // a crop box with an offset origin
  ['scan-arabic', 'ocr-scripts'], // right-to-left OCR lines (rec_rtl), RTL page order
  ['digital-vertical-ja', 'auto-scripts'], // a vertical page (text layer): columns as lines
  ['scan-world', 'ocr-scripts'], // Devanagari, Thai, Tamil, Ethiopic (rec_world)
];
