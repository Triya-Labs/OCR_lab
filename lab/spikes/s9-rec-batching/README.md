# S9 spike: recognizer batching for WASM

`bench.ts` recognizes the line crops of six scanned pages with indra-ocr's
batching (`width_batches`: 64 lines, width ratio 1.3, 64*640 columns) and with
other settings, and checks every line's outputs against the default. Results
are in lab/bench/README.md (S9).
