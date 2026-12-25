// Correction applied after a photo is taken. Coordinates are in units of each picture's long side, from its top-left.
// H maps photo -> goal. Turning the phone changes a picture in a way that can be undone exactly, so that goes first;
// what a slightly different position leaves behind is removed with shift, size and roll fitted to the subject.
export const mul3 = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]); return o; };
export const inv3 = m => { const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C; return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / D); };
export const at3 = (m, x, y) => { const w = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]; };
export const fromSim = ([a, b, x, y]) => [a, -b, x, b, a, y, 0, 0, 1];
export const turned = R => Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) * 180 / Math.PI;

/** pts: [goalX, goalY, photoX, photoY] in long-side units. Returns {H, left}: left = typical misalignment remaining around the subject. */
export function correction(pts, R, g, p) { // g, p: {w, h (long-side units), f}
  let U = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (turned(R) < 8) { // K_goal * R^T * K_photo^-1 ; past that the picture would be stretched, so only shift/size/roll
    const T = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]]; U = mul3(mul3([g.f, 0, g.w / 2, 0, g.f, g.h / 2, 0, 0, 1], T), [1 / p.f, 0, -p.w / 2 / p.f, 0, 1 / p.f, -p.h / 2 / p.f, 0, 0, 1]);
  }
  const q = pts.map(m => { const [x, y] = at3(U, m[2], m[3]), dx = m[0] - g.w / 2, dy = m[1] - g.h / 2, c = Math.exp(-(dx * dx + dy * dy) / (2 * 0.21 * 0.21)) + 0.002; return { x, y, u: m[0], v: m[1], c, k: c }; });
  let s = [1, 0, 0, 0];
  for (let it = 0; it < 12; it++) { let W = 0, mx = 0, my = 0, nx = 0, ny = 0; for (const o of q) { W += o.k; mx += o.k * o.x; my += o.k * o.y; nx += o.k * o.u; ny += o.k * o.v; } mx /= W; my /= W; nx /= W; ny /= W;
    let A = 0, B = 0, D = 1e-9; for (const o of q) { const x = o.x - mx, y = o.y - my, u = o.u - nx, v = o.v - ny; A += o.k * (x * u + y * v); B += o.k * (x * v - y * u); D += o.k * (x * x + y * y); } A /= D; B /= D; s = [A, B, nx - A * mx + B * my, ny - B * mx - A * my];
    for (const o of q) { const e = Math.hypot(A * o.x - B * o.y + s[2] - o.u, B * o.x + A * o.y + s[3] - o.v); o.e = e; o.k = o.c / (1 + (e / 0.004) ** 2) ** 2; } }
  const H = mul3(fromSim(s), U).map((v, _, a) => v / a[8]), near = q.filter(o => o.c > 0.35).sort((a, b) => a.e - b.e); return { H, left: near.length ? near[near.length >> 1].e : null };
}
