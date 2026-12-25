// Vision worker: keeps the goal photo's features, compares each live frame to them, and picks the points to line up.
import { loadEngine } from './engine-api.js?v=7'; import { mul3, correction } from './align.js?v=7';
const LONG = 640, FINE = 1280, MIN_INLIERS = 14;
let E, cv, cx; const refs = [null, null]; // slot 0: the goal photo, slot 1: the newest photo (helps once the scene has changed)
const ready = fetch(new URL('./engine.wasm?v=7', import.meta.url)).then(r => r.arrayBuffer()).then(loadEngine).then(e => { E = e; });

function toGray(bmp, long = LONG) {
  const k = Math.min(1, long / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  if (!cv) { cv = new OffscreenCanvas(w, h); cx = cv.getContext('2d', { willReadFrequently: true }); }
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
  let src = bmp; while (src.width > w * 2.2) { const c = new OffscreenCanvas(Math.round(src.width / 2), Math.round(src.height / 2)); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); src = c; } // halve in steps so big photos do not alias
  cx.drawImage(src, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { g, w, h };
}
function sharpness({ g, w, h }) { let s = 0, n = 0; for (let y = 2; y < h - 2; y += 3) for (let x = 2; x < w - 2; x += 3) { const i = y * w + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]; s += v * v; n++; } return s / n; }
const norm = (p, r, c) => { const L0 = Math.max(r.w, r.h), L1 = Math.max(c.w, c.h); return [p.sim[0] * L1 / L0, p.sim[1] * L1 / L0, p.sim[2] / L0, p.sim[3] / L0]; };

let last = null;
function compare(slot, cur, f1, hint) {
  const r = refs[slot]; if (!r) return null;
  const m = E.match(slot, 2); if (m < 8) return null;
  const p = E.pose(r.w, r.h, { w1: cur.w, h1: cur.h, f0: r.f, f1, hint });
  if (!p || p.inliers < MIN_INLIERS) return null;
  p.n = m; p.sim = norm(p, r, cur); return p;
}

// ---- points to line up: real features, spread over the picture and over depth ----
const ZONES = [[0, 0.04], [-0.27, -0.2], [0.27, -0.2], [-0.27, 0.22], [0.27, 0.22]]; // fractions of width and height from the centre
let hits, depth, trust, picks, seen;
const fresh = () => { hits = new Float32Array(1300); depth = new Float32Array(1300).fill(1); trust = new Float32Array(1300); picks = []; seen = 0; };
fresh(); const where = new Map();
function points(p, cur, f1) {
  const r = refs[0], L0 = Math.max(r.w, r.h), L1 = Math.max(cur.w, cur.h), now = new Map(), base = Math.hypot(...p.t);
  if (p.n) { for (let i = 0; i < hits.length; i++) hits[i] *= 0.86; for (const q of E.points(p.n)) { const i = q[5]; now.set(i, q); where.set(i, [(q[0] - r.w / 2) / L0, (q[1] - r.h / 2) / L0]); hits[i] += 0.14; if (base > 0.03) { const w = Math.min(1, base * 5); depth[i] = (depth[i] * trust[i] + q[4] * w) / (trust[i] + w); trust[i] = Math.min(8, trust[i] + w); } } seen++; }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  ZONES.forEach(([zx, zy], z) => {
    if (picks[z] !== undefined && seen > 7 && hits[picks[z]] > 0.1) return; const c = [zx * r.w / L0, zy * r.h / L0]; let best = -1, top = 0;
    for (const i of now.keys()) { const at = where.get(i), d = dist(at, c); if (d > 0.2 || Math.abs(at[0]) > 0.42 * r.w / L0 || Math.abs(at[1]) > 0.42 * r.h / L0) continue; if (picks.some((q, k) => k !== z && q !== undefined && dist(where.get(q), at) < 0.14)) continue;
      const s = hits[i] * (1 - d * 3.2) * (1 + (z ? 0.35 : 0) * Math.min(1, Math.abs(depth[i] - 1))) * (i === picks[z] ? 1.3 : 1); if (s > top) { top = s; best = i; } }
    if (best >= 0) picks[z] = best;
  });
  return picks.flatMap((i, z) => { if (i === undefined || !where.has(i)) return []; const [rx, ry] = where.get(i), q = now.get(i); let x, y; if (q) { x = (q[2] - cur.w / 2) / L1; y = (q[3] - cur.h / 2) / L1; }
    else { const a = rx / r.f, b = ry / r.f, d = depth[i], { R, t } = p, Z = Math.max(0.1, R[6] * a + R[7] * b + R[8] + d * t[2]); x = (R[0] * a + R[1] * b + R[2] + d * t[0]) / Z * f1; y = (R[3] * a + R[4] * b + R[5] + d * t[1]) / Z * f1; }
    return [{ id: z + ':' + i, rx, ry, x, y }]; });
}

let fine = null; // the goal photo at higher resolution, for the strict check
const fineCheck = (B, f1) => {
  if (!fine.ready) { E.detect(fine.g, fine.w, fine.h, 3, { max: 1200 }); fine.ready = true; }
  const n = E.detect(B.g, B.w, B.h, 2, { max: 1200 }), m = E.match(3, 2); if (m < 8) return null;
  const p = E.pose(fine.w, fine.h, { w1: B.w, h1: B.h, f0: fine.f, f1, iters: 1500, th: 1.8 }); return p && p.inliers >= MIN_INLIERS ? { R: p.R, t: p.t, inliers: p.inliers, n } : null;
};

const jobs = {
  setFine({ bmp, f }) { fine = { ...toGray(bmp, FINE), f, ready: false }; bmp.close?.(); return true; },
  /** Strict check of one captured frame against the goal photo. */
  check({ bmp, f1 }) { const B = toGray(bmp, FINE); bmp.close?.(); return { pose: fine && fineCheck(B, f1), sharp: sharpness(B) }; },
  setRef({ bmp, slot, f, toGoal }) { // toGoal: pose of this photo relative to the goal photo
    if (!slot) { last = null; fresh(); where.clear(); } if (!bmp) { refs[slot] = null; return true; }
    const im = toGray(bmp); bmp.close?.(); const n = E.detect(im.g, im.w, im.h, slot); refs[slot] = { w: im.w, h: im.h, f, n, toGoal }; return n;
  },
  frame({ bmp, f1 }) {
    const t0 = performance.now(), cur = toGray(bmp); bmp.close?.();
    const easy = last && last.inliers > 90; // plenty of support: fewer features keeps it quick
    const n = E.detect(cur.g, cur.w, cur.h, 2, { max: easy ? 650 : 1000 });
    let p = compare(0, cur, f1, last), via = 0, pts = p ? points(p, cur, f1) : null;
    if ((!p || p.inliers < 40) && refs[1]?.toGoal) {
      const q = compare(1, cur, f1, null);
      if (q && q.inliers > (p?.inliers || 0) * 1.3) { const g = refs[1].toGoal, d = g.t; // chain: goal -> newest -> now
        const R = mul3(q.R, g.R), t = [0, 1, 2].map(i => q.R[i * 3] * d[0] + q.R[i * 3 + 1] * d[1] + q.R[i * 3 + 2] * d[2] + q.t[i]); p = { ...q, R, t, sim: null, n: 0 }; via = 1; pts = points(p, cur, f1); }
    }
    last = p; return { pose: p, points: pts, sharp: sharpness(cur), via, features: n, ms: performance.now() - t0 };
  },
  /** Careful comparison of two photos at higher resolution, including the correction that lines b up with a. */
  pair({ a, b, fa, fb }) {
    if (fine) fine.ready = false; // same slot
    const A = toGray(a, FINE); E.detect(A.g, A.w, A.h, 3, { max: 1200 }); const B = toGray(b, FINE); a.close?.(); b.close?.(); const n = E.detect(B.g, B.w, B.h, 2, { max: 1200 }), m = E.match(3, 2);
    if (m < 8) return { pose: null, n };
    const p = E.pose(A.w, A.h, { w1: B.w, h1: B.h, f0: fa, f1: fb, iters: 1500, th: 1.8 });
    if (!p || p.inliers < MIN_INLIERS) return { pose: null, n };
    const L0 = Math.max(A.w, A.h), L1 = Math.max(B.w, B.h); p.sim = norm(p, A, B);
    Object.assign(p, correction(E.points(m).map(q => [q[0] / L0, q[1] / L0, q[2] / L1, q[3] / L1]), p.R, { w: A.w / L0, h: A.h / L0, f: fa }, { w: B.w / L1, h: B.h / L1, f: fb })); return { pose: p, n };
  },
};
onmessage = async ({ data: { id, job, args } }) => {
  await ready; try { postMessage({ id, ok: jobs[job](args) }); } catch (e) { postMessage({ id, err: String(e?.message || e) }); }
};
