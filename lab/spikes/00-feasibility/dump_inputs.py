# Capture the exact tensors the Python pipeline feeds each model on one OCR'd page,
# plus native outputs and timings, so the WASM runtime can be compared bit-for-bit.
import sys, json, time, os, numpy as np, onnxruntime as ort, indra_ocr
out = sys.argv[2]; os.makedirs(out, exist_ok=True)
conv = indra_ocr.load(threads=1, mode="ocr")
ocr = conv.ocr
rec_log = {}
def wrap(name, sess):
    orig = sess.run
    def run(names, feed, *a, **k):
        t0 = time.perf_counter(); res = orig(names, feed, *a, **k); dt = 1000*(time.perf_counter()-t0)
        n = rec_log.setdefault(name, 0); rec_log[name] = n + 1
        if n < 10:
            for kk, v in feed.items(): np.save(f"{out}/{name}_{n}_in_{kk}.npy", np.asarray(v))
            for j, v in enumerate(res): np.save(f"{out}/{name}_{n}_out_{j}.npy", np.asarray(v))
            json.dump({"ms": dt}, open(f"{out}/{name}_{n}_meta.json", "w"))
        return res
    sess.run = run
for nm in ("det", "rec", "order", "orient", "script", "rec_cjk"):
    s = getattr(ocr, nm, None)
    if s is not None: wrap(nm, s)
for i, p in conv.convert(sys.argv[1], max_pages=1):
    json.dump({"timings": p.timings, "markdown": p.markdown, "lines": [[l.box, l.text, l.conf] for l in p.lines]}, open(f"{out}/page.json","w"))
print(rec_log)
