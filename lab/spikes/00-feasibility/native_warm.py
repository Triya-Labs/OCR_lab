# Stage 0 spike: see README.md in this folder.
import sys, glob, os, json, time, numpy as np, onnxruntime as ort
md, dd = sys.argv[1], sys.argv[2]
for th in (1, 4):
    so = ort.SessionOptions(); so.intra_op_num_threads = th; so.inter_op_num_threads = 1; so.enable_cpu_mem_arena = False
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    row = {}
    for m in ("orient", "det", "script", "rec", "order"):
        s = ort.InferenceSession(f"{md}/{m}.onnx", so, providers=["CPUExecutionProvider"])
        calls = sorted({f.split("_")[1] for f in os.listdir(dd) if f.startswith(m + "_") and "_in_" in f}, key=int)
        tot = 0
        for c in calls:
            feed = {f[len(f"{m}_{c}_in_"):-4]: np.load(f"{dd}/{f}") for f in os.listdir(dd) if f.startswith(f"{m}_{c}_in_")}
            s.run(None, feed); ts = []
            for _ in range(3):
                t0 = time.perf_counter(); s.run(None, feed); ts.append(1000 * (time.perf_counter() - t0))
            tot += sorted(ts)[1]
        row[m] = round(tot, 1)
    print("native warm threads", th, row, "sum", round(sum(row.values()), 1))
