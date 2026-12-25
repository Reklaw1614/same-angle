// Thin wrapper around engine.wasm. Works in a Worker, a page, or Node.
export async function loadEngine(bytes) {
  const stub = new Proxy({}, { get: () => () => 0 });
  const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: stub, env: stub });
  const x = instance.exports; x._initialize?.();
  const mem = () => x.memory.buffer;
  return {
    /** Find features in a grayscale image and keep them in `slot` (0-3). */
    detect(gray, w, h, slot, { up = 0, max = 1000, contrast = 0.012 } = {}) {
      new Uint8Array(mem(), x.input_ptr(), w * h).set(gray);
      return x.detect(w, h, up, max, contrast, slot);
    },
    match: (ref, cur, ratio = 0.82) => x.match(ref, cur, ratio),
    /** Pose of the camera in the last matched pair. Null when the scene is not recognised. */
    pose(w, h, { w1 = w, h1 = h, f0 = 0.743, f1 = f0, iters = 700, hint = null, th = 1.3 } = {}) {
      if (hint) new Float64Array(mem(), x.hint_ptr(), 12).set([...hint.R, ...hint.t]);
      const n = x.pose(w, h, w1, h1, f0, f1, iters, hint ? 1 : 0, th);
      if (!n) return null;
      const o = new Float64Array(mem(), x.out_ptr(), 20);
      return { inliers: n, matches: o[19], R: [...o.slice(1, 10)], t: [...o.slice(10, 13)], rms: o[13], sim: [...o.slice(14, 18)], simRms: o[18] };
    },
    /** Matched points as [refX, refY, curX, curY, inverse depth, ref feature index]. */
    points(n) {
      const f = new Float32Array(mem(), x.match_ptr(), n * 8), d = new Int32Array(mem(), x.match_ptr(), n * 8), r = [];
      for (let i = 0; i < n; i++) if (f[i * 8 + 7] >= 0) r.push([f[i * 8], f[i * 8 + 1], f[i * 8 + 2], f[i * 8 + 3], f[i * 8 + 7], d[i * 8 + 5]]);
      return r;
    },
  };
}
