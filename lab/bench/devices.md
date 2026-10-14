# Device checklist (S7 and S8 acceptance, manual)

The Playwright suite covers the offline flow in headless Chromium
(`e2e/offline-flow.spec.ts`). This checklist is the same flow by hand on real
devices, against the preview deployment (`npx wrangler versions upload` from
Workers Builds; see `docs/indra-pwa/05-deployment.md`). Record one row per
device and date; keep failures with a note.

## Steps

1. **Cold visit** (a fresh profile or cleared site data). The status bar says
   "cross-origin isolated"; the banner offers "Make available offline" with the
   download size.
2. **Install packs**: Settings → "Download everything required". Every pack
   reaches "installed"; storage used goes up by about the pack sizes;
   persistent storage is "granted" (or "Ask again" works).
3. **Offline**: airplane mode (phones) or DevTools → Network → Offline
   (desktop). **Reload.** The app loads; the badge says "● Offline-ready";
   "engine: ready".
4. **Open a PDF**: the picker; drag and drop (desktop); "Open with" (installed
   desktop app, file handler); **Share → OCR Lab** (installed Android app,
   share target). Use `tools/fixtures/pdf/multipage-mixed.pdf` and
   `scan-rot90.pdf`.
5. **Run**: pages stream in (thumbnails show each page's state); the status bar
   shows pages/s, ETA and the pool shape; Cancel stops and a second Run works.
6. **Results**: Preview renders headings, lists and tables; Markdown, JSON,
   Text, Lines and Timings fill in; Copy and Download work.
7. **Viewer**: zoom in and out; overlays (blocks + labels, lines, reading
   order, low confidence) toggle; `scan-rot90` is drawn upright with boxes on
   the text; tapping a block highlights its output and the reverse.
8. **Page range** `2-3` runs only those pages.
9. **History** (Settings, opt-in): the run is listed after a reload and "Show"
   brings its results back; "Clear history" empties it.
10. **About**: the model license notice and use restrictions are shown.
11. **Exports** (S8), still offline: Export → every item downloads. Open the
    searchable PDF of `multipage-mixed.pdf` in Chrome's viewer **and Acrobat
    Reader**: search for "turbidity" finds it on page 2 (the scanned page), and
    selecting text there highlights the scanned words. The DOCX opens in Word
    (headings, lists, three tables), the XLSX in Excel (three sheets), the CSVs
    in Excel with their accents intact; the ZIP holds every format.

Also note: the pool shape in Settings (default and actual), pages/s on
`multipage-mixed.pdf`, and anything the browser killed (a worker out of
memory shows as an error page).

## Results

| Date | Device | Browser | Steps passed | pages/s (pool) | Notes |
|---|---|---|---|---|---|
| | Desktop (Windows/macOS/Linux) | Chrome | | | |
| | Android phone | Chrome | | | install as app first for the share target |
| | iPhone / iPad | Safari | | | no share target or file handler on iOS; check memory with many workers |

## Known platform limits

- **iOS Safari**: no `share_target` or `file_handlers` (open through the
  picker); cross-origin isolation is supported (Safari 15.2+); storage may be
  evicted after 7 days without a visit unless the app is added to the home
  screen.
- **Android Chrome**: the share target needs the installed app (Add to Home
  screen / Install).
- **Memory**: the default is one worker per core (about 280 MB each at most);
  if a phone kills workers, lower "Workers" in Settings.
