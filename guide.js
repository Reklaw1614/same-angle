// Turns a camera pose into one plain instruction at a time.
// Pose: X_now = R * X_ref + t, in the live camera's frame (x right, y down, z forward),
// with t measured in "distances to the subject", so 0.01 = 1% of the way to it.
const DEG = 180 / Math.PI;
export const TOL = { easy: 2, normal: 1, exact: 0.65 };
// Position is what cannot be repaired afterwards, so it is the strict part. A small turn is corrected exactly.
const BASE = { x: 0.005, y: 0.005, z: 0.008, yaw: 0.9, pitch: 0.9, roll: 0.9 };
export const RING = 0.0085; // a dot counts as in its circle within this much of the picture's long side
/** Small offsets are drawn up to three times bigger, so the last few millimetres can be seen. */
export const magnify = r => r * (1 + 2 * Math.exp(-((r / 0.03) ** 2)));

// "Move" = carry the phone there, keeping it pointed the same way. "Turn / Tilt / Twist" = stay put and rotate it.
const SAY = {
  x: ['Move left', 'Move right'], y: ['Move up', 'Move down'], z: ['Move farther away', 'Move closer'],
  yaw: ['Turn left', 'Turn right'], pitch: ['Tilt up', 'Tilt down'], roll: ['Twist left', 'Twist right'],
  aimx: ['Turn left', 'Turn right'], aimy: ['Tilt up', 'Tilt down'],
};

export function errors(p) {
  const { R, t } = p;
  return { x: t[0], y: t[1], z: t[2], yaw: Math.atan2(R[2], R[8]) * DEG, pitch: Math.atan2(R[5], R[8]) * DEG, roll: Math.atan2(R[3], R[0]) * DEG };
}
const norms = (e, m) => { const n = {}; for (const k in BASE) n[k] = Math.abs(e[k]) / (BASE[k] * m); return n; };
/** How far a pose is from the goal: 1 = just within tolerance, lower is better. */
export const offBy = (pose, tol = 'normal') => Math.max(...Object.values(norms(pose.R ? errors(pose) : pose, TOL[tol])));

export class Guide {
  constructor() { this.reset(); }
  reset() { this.e = null; this.key = null; this.keyAt = 0; this.pose = null; this.missed = 0; this.since = 0; this.pts = null; this.bias = null; this.slow = null; this.drift = [0, 0]; this.sign = 0; this.oks = new Set(); }
  /** Feed one engine result (or null). Returns the state to draw. */
  update(pose, now, { tol = 'normal', f0 = 0.743, f1 = 0.743, points = null } = {}) {
    if (!pose) { if (++this.missed > 6) this.reset(); if (this.missed > 2) this.since = 0; return this.state(now, tol); }
    this.missed = 0; const raw = errors(pose), sc = f1 / f0; if (this.bias) for (const k in raw) raw[k] += this.bias[k]; this.pts = points?.map(p => ({ ...p, rx: p.rx * sc, ry: p.ry * sc }));
    if (!this.e) this.e = raw;
    else for (const k in raw) { const base = 1 - Math.exp(-Math.min(1000, now - this.last) / 230); // by time, so slow phones do not lag // steady when nearly still, quick when really moving
      const d = raw[k] - this.e[k], a = Math.min(1, base + Math.abs(d) / BASE[k] * 0.05); this.e[k] += d * a;
    }
    // words follow the average of the last moments, so a shaky hand does not make them flicker
    if (!this.slow) this.slow = { ...raw }; else { const far = Math.max(...Object.values(norms(this.slow, TOL[tol]))) > 8, a = 1 - Math.exp(-Math.min(500, now - this.last) / (far ? 200 : 750)); for (const k in raw) this.slow[k] += (raw[k] - this.slow[k]) * a; if (this.pts?.length) for (const i of [0, 1]) { const m = this.pts.reduce((s, p) => s + (i ? p.y - p.ry : p.x - p.rx), 0) / this.pts.length; this.drift[i] += (m - this.drift[i]) * a; } } this.last = now;
    this.pose = { R: pose.R, t: [this.e.x, this.e.y, this.e.z] };
    const { R } = pose, t = this.pose.t, Z = Math.max(0.15, R[8] + t[2]); this.aim = [(R[2] + t[0]) / Z * f1, (R[5] + t[1]) / Z * f1]; // where the goal's centre is in the live view
    return this.state(now, tol);
  }
  /** The strict check measured the same frame as `live`: carry the difference over so the dots agree with it. */
  correct(precise, live) { const a = errors(precise), b = errors(live), old = this.bias; this.bias = {}; for (const k in a) { const lim = BASE[k] * 2.5, d = Math.max(-lim, Math.min(lim, a[k] - b[k])); this.bias[k] = old ? old[k] * 0.5 + d * 0.5 : d * 0.7; } }
  fix(pose) { const e = errors(pose); if (this.bias) for (const k in e) e[k] += this.bias[k]; return e; }
  state(now, tol) {
    if (!this.e) return { found: false, aligned: false, inPlace: 0, total: 0 };
    const n = norms(this.e, TOL[tol]), posOff = Math.max(n.x, n.y, n.z), rotOff = Math.max(n.yaw, n.pitch, n.roll), worst = Math.max(posOff, rotOff);
    const aligned = worst < (this.since ? 1.25 : 1); if (aligned) { this.since ||= now; this.key = null; } else this.since = 0;
    const sn = norms(this.slow, TOL[tol]), v = k => k === 'aimx' ? this.aim[0] : k === 'aimy' ? this.aim[1] : k && k !== 'still' ? this.slow[k] : 0;
    if (!aligned) {
      const [ax, ay] = this.aim, drift = { x: this.drift[0], yaw: this.drift[0], y: this.drift[1], pitch: this.drift[1] }, sAll = Math.max(...Object.values(sn)); let want;
      if (Math.abs(ax) > 0.26) want = 'aimx'; else if (Math.abs(ay) > 0.22) want = 'aimy'; // subject nearly out of view: that first
      else if (sAll < (this.key === 'still' ? 1.7 : 1.1)) want = 'still'; // in the right place on average, just wobbling
      else { // name whatever pushes the dots furthest out, so the words always agree with what the dots show
        const s = this.slow, push = { x: s.x, y: s.y, z: s.z * 0.4, yaw: s.yaw / DEG, pitch: s.pitch / DEG, roll: s.roll / DEG * 0.4 }, size = k => Math.abs(push[k]) * (sn[k] > 1 ? 1 : 0.1) * (Math.abs(drift[k] || 0) > 0.012 && Math.sign(drift[k]) !== Math.sign(push[k]) ? 0.1 : 1), best = Object.keys(push).reduce((a, b) => (size(b) > size(a) ? b : a));
        want = !(this.key in push) || sn[this.key] < 0.8 || size(this.key) < Math.abs(push[this.key]) * 0.5 || size(best) > size(this.key) * 1.35 ? best : this.key; }
      const sign = Math.sign(v(want)), age = now - this.keyAt; // each instruction stays up long enough to read and act on
      if ((want !== this.key || sign !== this.sign) && (!this.key || age > 1300 || (age > 600 && ((sn[this.key] ?? 9) < 0.5 || (drift[this.key] && Math.abs(drift[this.key]) > 0.015 && Math.sign(drift[this.key]) !== this.sign))))) { this.key = want; this.sign = sign; this.keyAt = now; this.small = (sn[want] ?? 9) < 2.5; }
      else if (want === this.key && age > 1300) { const q = sn[want] ?? 9; this.small = q < (this.small ? 3.5 : 2.5); }
    }
    const k = this.key, m = TOL[tol];
    const pts = (this.pts || []).map(p => { const ok = aligned || Math.hypot(p.x - p.rx, p.y - p.ry) < RING * Math.max(0.7, Math.min(1.4, m)) * (this.oks.has(p.id) ? 1.4 : 1); ok ? this.oks.add(p.id) : this.oks.delete(p.id); return { ...p, ok }; });
    return { found: true, aligned, worst, held: this.since ? now - this.since : 0, errors: { ...this.e }, norm: n, pose: this.pose, points: pts, inPlace: pts.filter(p => p.ok).length, total: pts.length,
      key: k, small: !!k && k !== 'still' && this.small, sign: this.sign, icon: k && k !== 'still' && ({ aimx: 'yaw', aimy: 'pitch' }[k] || k), say: k === 'still' ? 'Hold steady' : k ? SAY[k][this.sign > 0 ? 1 : 0] : 'Hold still' };
  }
}
