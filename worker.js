// Vision worker: keeps the reference photo's features and compares each live frame to them.
import { loadEngine } from './engine-api.js?v=6';
const LONG = 640, MIN_INLIERS = 14;
let E, cv, cx; const refs = [null, null]; // slot 0: the goal photo, slot 1: the newest photo (helps once the scene has changed)
const ready = fetch(new URL('./engine.wasm?v=6', import.meta.url)).then(r => r.arrayBuffer()).then(loadEngine).then(e => { E = e; });

function toGray(bmp, crop) { // -> {g,w,h}, longest side LONG, optional centred crop to an aspect ratio
  const [sx, sy, sw, sh] = crop || [0, 0, bmp.width, bmp.height], k = LONG / Math.max(sw, sh);
  const w = Math.round(sw * k), h = Math.round(sh * k);
  if (!cv) { cv = new OffscreenCanvas(w, h); cx = cv.getContext('2d', { willReadFrequently: true }); }
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
  // halve in steps so big photos do not alias
  let src = bmp, a = [sx, sy, sw, sh];
  while (a[2] > w * 2.2) { const c = new OffscreenCanvas(Math.round(a[2] / 2), Math.round(a[3] / 2)); c.getContext('2d').drawImage(src, ...a, 0, 0, c.width, c.height); src = c; a = [0, 0, c.width, c.height]; }
  cx.drawImage(src, ...a, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { g, w, h };
}
const mul = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]); return o; };
const norm = (p, r, c) => { const L0 = Math.max(r.w, r.h), L1 = Math.max(c.w, c.h); return [p.sim[0] * L1 / L0, p.sim[1] * L1 / L0, p.sim[2] / L0, p.sim[3] / L0]; };

let last = null, turn = 0;
function compare(slot, cur, f1, hint) {
  const r = refs[slot]; if (!r) return null;
  const m = E.match(slot, 2); if (m < 8) return null;
  const p = E.pose(r.w, r.h, { w1: cur.w, h1: cur.h, f0: r.f, f1, hint });
  if (!p || p.inliers < MIN_INLIERS) return null;
  p.sim = norm(p, r, cur); return p;
}
const jobs = {
  setRef({ bmp, slot, f, toGoal }) { // toGoal: pose of this photo relative to the goal photo
    if (!bmp) { refs[slot] = null; return true; }
    const im = toGray(bmp); bmp.close?.(); const n = E.detect(im.g, im.w, im.h, slot);
    refs[slot] = { w: im.w, h: im.h, f, n, toGoal }; if (!slot) last = null; return n;
  },
  frame({ bmp, crop, f1 }) {
    const t0 = performance.now(), cur = toGray(bmp, crop); bmp.close?.();
    const easy = last && last.inliers > 90; // plenty of support: fewer features keeps it quick
    const n = E.detect(cur.g, cur.w, cur.h, 2, { max: easy ? 650 : 1000 });
    let p = compare(0, cur, f1, last), via = 0;
    if ((!p || p.inliers < 40) && refs[1]?.toGoal) {
      const q = compare(1, cur, f1, null);
      if (q && q.inliers > (p?.inliers || 0) * 1.3) { const g = refs[1].toGoal, d = g.t; // chain: goal -> newest -> now
        const R = mul(q.R, g.R), t = [0, 1, 2].map(i => q.R[i * 3] * d[0] + q.R[i * 3 + 1] * d[1] + q.R[i * 3 + 2] * d[2] + q.t[i]); p = { ...q, R, t, sim: null }; via = 1; }
    }
    last = p; return { pose: p, via, features: n, ms: performance.now() - t0 };
  },
  /** One-off comparison of two photos (used after capture, on import and when the goal photo changes). */
  pair({ a, b, fa, fb }) {
    const A = toGray(a); E.detect(A.g, A.w, A.h, 3); const B = toGray(b); a.close?.(); b.close?.(); const n = E.detect(B.g, B.w, B.h, 2);
    if (E.match(3, 2) < 8) return { pose: null, n };
    const p = E.pose(A.w, A.h, { w1: B.w, h1: B.h, f0: fa, f1: fb, iters: 1500 });
    if (!p || p.inliers < MIN_INLIERS) return { pose: null, n };
    p.sim = norm(p, A, B); return { pose: p, n };
  },
  reset() { last = null; },
};
onmessage = async ({ data: { id, job, args } }) => {
  await ready; try { postMessage({ id, ok: jobs[job](args) }); } catch (e) { postMessage({ id, err: String(e?.message || e) }); }
};
