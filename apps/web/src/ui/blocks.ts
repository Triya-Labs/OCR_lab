// Block colours and names as Indra's own viewer draws them (indra_ocr/viewer.py).

export const BLOCK_COLORS: Record<string, string> = {
  Text: 'oklch(55% .02 263)',
  'Section-Header': 'oklch(45% .22 263)',
  'Page-Header': 'oklch(65% .03 263)',
  'Page-Footer': 'oklch(65% .03 263)',
  'List-Group': 'oklch(58% .15 145)',
  Table: 'oklch(55% .18 320)',
  Caption: 'oklch(62% .14 200)',
  Footnote: 'oklch(60% .12 60)',
  'Table-Of-Contents': 'oklch(55% .12 180)',
  Form: 'oklch(50% .16 25)',
  // indra-ocr 1.1 picture regions (no text): drawn dashed.
  Picture: 'oklch(60% .14 300)',
};

export const blockColor = (label: string) => BLOCK_COLORS[label] ?? BLOCK_COLORS.Text!;

/** Lines read with less confidence than this are flagged (Indra's viewer uses 0.8). */
export const LOW_CONF = 0.8;
