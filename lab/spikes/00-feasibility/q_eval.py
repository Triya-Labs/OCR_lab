# Stage 0 spike: see README.md in this folder.
import sys, numpy as np, onnxruntime as ort, time, json
md, q, dd = sys.argv[1:4]
meta = json.load(open(f"{md}/meta.json")); chars = json.loads(meta["vocab"])["chars"]
so = ort.SessionOptions(); so.intra_op_num_threads = 1
a = ort.InferenceSession(f"{md}/rec.onnx", so); b = ort.InferenceSession(q, so)
import difflib
tot = same = 0; ta = tb = 0
def dec(ids, n):
    s = ids[:n]; keep = (s != 0) & np.concatenate([[True], s[1:] != s[:-1]])
    return "".join(chars[i - 1] for i in s[keep])
for i in range(8):
    f = {"x": np.load(f"{dd}/rec_{i}_in_x.npy"), "widths": np.load(f"{dd}/rec_{i}_in_widths.npy")}
    a.run(None, f); b.run(None, f)
    t0 = time.perf_counter(); ra = a.run(None, f); ta += time.perf_counter() - t0
    t0 = time.perf_counter(); rb = b.run(None, f); tb += time.perf_counter() - t0
    for k in range(len(f["widths"])):
        x, y = dec(ra[0][k], ra[2][k]), dec(rb[0][k], rb[2][k])
        tot += max(len(x), 1); same += difflib.SequenceMatcher(None, x, y).ratio() * max(len(x), 1)
print(f"fp32 {1000*ta:.0f}ms  int8 {1000*tb:.0f}ms  char agreement int8 vs fp32 {100*same/tot:.2f}%")
