// Gyroscope support: fills in how the phone has turned since the last camera check, so the dots react at once.
// Browsers disagree on which axis is which and on the delay between sensor and picture, so both are learned by comparing
// the sensor with what the camera saw. Until they agree well, or without a sensor, everything runs on the camera alone.
const LAGS = [0, 25, 50, 75, 100, 130], KEEP = 0.97;
export class Motion {
  constructor() { this.log = [[0, 0, 0, 0]]; this.prev = null; this.fits = LAGS.map(() => ({ P: [50, 0, 0, 0, 50, 0, 0, 0, 50], M: new Float64Array(9), err: [0, 0, 0], all: [0, 0, 0] })); this.n = 0; this.best = null; }
  /** Turning speed in degrees a second around the sensor's three axes. */
  add(t, a, b, c) {
    if (![a, b, c].every(Number.isFinite)) return; const l = this.log, q = l.at(-1), dt = l.length > 1 || q[0] ? Math.min(0.1, Math.max(0, (t - q[0]) / 1000)) : 0;
    l.push([t, q[1] + a * dt, q[2] + b * dt, q[3] + c * dt]); if (l.length > 400) l.splice(0, 150); const v = Math.hypot(a, b, c); this.speed = this.speed === undefined ? v : this.speed * 0.6 + v * 0.4;
  }
  get alive() { return this.log.length > 5 && performance.now() - this.log.at(-1)[0] < 300; }
  at(t) { const l = this.log; if (t >= l.at(-1)[0]) return l.at(-1).slice(1); let i = l.length - 1; while (i > 0 && l[i - 1][0] > t) i--; if (!i) return l[0].slice(1); const a = l[i - 1], b = l[i], k = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0] || 1))); return [1, 2, 3].map(j => a[j] + (b[j] - a[j]) * k); }
  turn(from, to) { const a = this.at(from), b = this.at(to); return [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; }
  /** A camera check: at time t the phone was turned by yaw, pitch, roll (degrees). null when the scene was lost. */
  learn(t, e) {
    const p = this.prev; this.prev = e && { t, v: [e.yaw, e.pitch, e.roll] }; if (!p || !e || t - p.t > 600 || this.log.length < 6 || p.t - 150 < this.log[1][0]) return;
    const y = this.prev.v.map((v, i) => v - p.v[i]); if (Math.hypot(...y) < 0.25) return; this.n++; // too little movement teaches nothing
    this.fits.forEach((f, k) => { const g = this.turn(p.t - LAGS[k], t - LAGS[k]), { P, M } = f, Pg = [0, 1, 2].map(i => P[i * 3] * g[0] + P[i * 3 + 1] * g[1] + P[i * 3 + 2] * g[2]), d = KEEP + g[0] * Pg[0] + g[1] * Pg[1] + g[2] * Pg[2];
      for (let i = 0; i < 3; i++) { const r = y[i] - (M[i * 3] * g[0] + M[i * 3 + 1] * g[1] + M[i * 3 + 2] * g[2]); f.err[i] = f.err[i] * 0.9 + r * r; f.all[i] = f.all[i] * 0.9 + y[i] * y[i]; for (let j = 0; j < 3; j++) M[i * 3 + j] += r * Pg[j] / d; }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) P[i * 3 + j] = Math.min(1e4, (P[i * 3 + j] - Pg[i] * Pg[j] / d) / KEEP); });
    const sum = a => a[0] + a[1] + a[2]; let b = 0; this.fits.forEach((f, k) => { if (sum(f.err) < sum(this.fits[b].err)) b = k; }); const f = this.fits[b], had = this.best?.use || []; this.trust = f.err.map((e, i) => 1 - e / (f.all[i] + 0.05));
    const real = i => { const m = Math.hypot(f.M[i * 3], f.M[i * 3 + 1], f.M[i * 3 + 2]); return m > 0.6 && m < 1.4; }; // a true match turns degree for degree
    const use = this.trust.map((q, i) => q > (had[i] ? 0.55 : 0.78) && real(i)); this.best = this.n >= 8 && use.some(Boolean) ? { f, lag: LAGS[b], use } : null; // each axis has to earn its place
  }
  /** Turn since camera time t: [yaw, pitch, roll] in radians, or null when the sensor cannot be relied on. */
  since(t, now) { if (!this.best || !this.alive || now - t > 1200) return null; const { f: { M }, lag, use } = this.best, g = this.turn(t - lag, now - lag); return [0, 1, 2].map(i => use[i] ? (M[i * 3] * g[0] + M[i * 3 + 1] * g[1] + M[i * 3 + 2] * g[2]) * Math.PI / 180 : 0); }
}
/** iPhones ask the user first, and only while handling a tap. */
export const askMotion = () => { try { self.DeviceMotionEvent?.requestPermission?.().catch(() => {}); } catch {} };
