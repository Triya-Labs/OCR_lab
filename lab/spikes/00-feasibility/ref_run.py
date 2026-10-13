# Stage 0 spike: see README.md in this folder.
import sys, time, json, statistics, indra_ocr
path, mode, threads = sys.argv[1], sys.argv[2], int(sys.argv[3])
t0=time.perf_counter(); conv = indra_ocr.load(threads=threads, mode=mode); print("load_ms", round(1000*(time.perf_counter()-t0)))
tot=[]; stages={}
for i, p in indra_ocr.Converter.convert(conv, path, max_pages=int(sys.argv[4]) if len(sys.argv)>4 else 0):
    tot.append(p.timings["total_ms"])
    for k,v in p.timings.items(): stages.setdefault(k,[]).append(v)
    if i==0: first=p
print(mode, "threads", threads, "pages", len(tot), "median_ms", round(statistics.median(tot)), {k: round(statistics.median(v)) for k,v in stages.items()})
print("lines", len(first.lines), "blocks", len(first.blocks), "source", first.source, first.note)
print(first.markdown[:600])
