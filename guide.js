// Turns a camera pose into one plain instruction at a time.
// Pose: X_now = R * X_ref + t, in the live camera's frame (x right, y down, z forward),
// with t measured in "distances to the subject", so 0.05 = 5% of the way to it.
const DEG = 180 / Math.PI;
export const TOL = { easy: 1.7, normal: 1, exact: 0.6 };
const BASE = { x: 0.03, y: 0.03, z: 0.045, yaw: 1.8, pitch: 1.8, roll: 1.8 };

const SAY = {
  x: ['Move left', 'Move right'], y: ['Move up', 'Move down'], z: ['Move back', 'Move closer'],
  yaw: ['Turn left', 'Turn right'], pitch: ['Tilt up', 'Tilt down'], roll: ['Rotate left', 'Rotate right'],
  aimx: ['Point further left', 'Point further right'], aimy: ['Point higher', 'Point lower'],
};

export function errors(p) {
  const { R, t } = p;
  return {
    x: t[0], y: t[1], z: t[2],
    yaw: Math.atan2(R[2], R[8]) * DEG, pitch: Math.atan2(R[5], R[8]) * DEG, roll: Math.atan2(R[3], R[0]) * DEG,
  };
}

/** Where the reference frame's rectangle appears in the live view, as fractions of the live long side from its centre. */
export function project(p, x, y, f0, f1) { // x,y in fractions of the reference long side from centre
  const { R, t } = p, a = x / f0, b = y / f0;
  const X = R[0] * a + R[1] * b + R[2] + t[0], Y = R[3] * a + R[4] * b + R[5] + t[1], Z = Math.max(0.15, R[6] * a + R[7] * b + R[8] + t[2]);
  return [X / Z * f1, Y / Z * f1];
}

export class Guide {
  constructor() { this.reset(); }
  reset() { this.e = null; this.key = null; this.pose = null; this.missed = 0; this.since = 0; }
  /** Feed one engine result (or null). Returns the state to draw. */
  update(pose, now, { tol = 'normal', f0 = 0.743, f1 = 0.743 } = {}) {
    if (!pose) {
      if (++this.missed > 6) { this.e = this.key = this.pose = null; this.since = 0; }
      if (this.missed > 2) this.since = 0;
      return this.state(now, tol);
    }
    this.missed = 0;
    const raw = errors(pose);
    if (!this.e) this.e = raw;
    else for (const k in raw) { // steady when nearly still, quick when really moving
      const d = raw[k] - this.e[k], a = Math.min(1, 0.35 + Math.abs(d) / BASE[k] * 0.12);
      this.e[k] += d * a;
    }
    this.pose = { R: pose.R, t: [this.e.x, this.e.y, this.e.z] };
    this.aim = project(this.pose, 0, 0, f0, f1);
    return this.state(now, tol);
  }
  state(now, tol) {
    if (!this.e) return { found: false, aligned: false };
    const m = TOL[tol], n = {}; for (const k in BASE) n[k] = Math.abs(this.e[k]) / (BASE[k] * m);
    const posOff = Math.max(n.x, n.y, n.z), rotOff = Math.max(n.yaw, n.pitch, n.roll);
    const limit = this.since ? 1.25 : 1; // once in, allow a little drift before dropping out
    const aligned = posOff < limit && rotOff < limit;
    if (aligned) { this.since ||= now; this.key = null; } else this.since = 0;
    if (!aligned) {
      const [ax, ay] = this.aim;
      if (Math.abs(ax) > 0.3) this.key = 'aimx';                         // subject nearly out of view: that first
      else if (Math.abs(ay) > 0.24) this.key = 'aimy';
      else {
        const pool = posOff > 1 ? ['x', 'y', 'z'] : ['yaw', 'pitch', 'roll']; // stand in the right place, then aim
        const best = pool.reduce((a, b) => (n[b] > n[a] ? b : a));
        if (!pool.includes(this.key) || n[this.key] < 0.8 || n[best] > n[this.key] * 1.5) this.key = best;
      }
    }
    const k = this.key, v = k === 'aimx' ? this.aim[0] : k === 'aimy' ? this.aim[1] : k ? this.e[k] : 0;
    const amount = !k ? 0 : n[k] ?? 6;
    return {
      found: true, aligned, held: this.since ? now - this.since : 0, errors: { ...this.e }, norm: n, pose: this.pose, stage: posOff > limit ? 'move' : 'aim',
      key: k, sign: Math.sign(v), say: k ? SAY[k][v > 0 ? 1 : 0] : 'Hold still',
      much: !k ? '' : amount < 2.2 ? 'just a touch' : amount < 5 ? 'a little' : 'keep going',
    };
  }
}
