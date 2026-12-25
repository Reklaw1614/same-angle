// Turns a camera pose into one easy thing to do at a time: point, then slide, then hold.
// People find it hard to follow moving and turning together (Bae et al., "Computational Re-Photography", 2010), and a small
// turn can be undone exactly afterwards. So turning is only asked for when the view is well off, and the rest is position.
// Pose: X_now = R * X_ref + t, in the live camera's frame (x right, y down, z forward),
// with t measured in "distances to the subject", so 0.01 = 1% of the way to it.
const DEG = 180 / Math.PI, { hypot, abs, max, min, sign, exp, tanh } = Math;
/** How far from the first spot still counts, sideways, as a share of the distance to the subject. Forward/back gets 1.5 times this. */
export const ZONE = { easy: 0.02, normal: 0.012, exact: 0.006 };
const TURN = 4.5; // degrees that may be left for the software to undo
const SAY = { x: ['Slide left', 'Slide right'], y: ['Slide up', 'Slide down'], z: ['Move back', 'Move closer'], yaw: ['Turn left', 'Turn right'], pitch: ['Tilt up', 'Tilt down'], roll: ['Twist left', 'Twist right'] };

export function errors(p) {
  const { R, t } = p;
  return { x: t[0], y: t[1], z: t[2], yaw: Math.atan2(R[2], R[8]) * DEG, pitch: Math.atan2(R[5], R[8]) * DEG, roll: Math.atan2(R[3], R[0]) * DEG };
}
const place = (e, tol) => max(hypot(e.x, e.y), abs(e.z) / 1.5) / ZONE[tol];
/** How far a pose is from the goal: 1 = at the edge of what counts, lower is better. */
export const offBy = (pose, tol = 'normal') => { const e = pose.R ? errors(pose) : pose; return max(place(e, tol), max(abs(e.yaw), abs(e.pitch), abs(e.roll)) / TURN); };
/** Where to draw the target outline: [right, down] as a share of the picture's long side, and size. Magnified close in, never leaves the picture. */
export function target(e) {
  const r = hypot(e.x, e.y), k = r > 1e-6 ? 0.3 * (1 - exp(-r / 0.07)) / r : 0, room = e.z > 0 ? 1.3 : 0.6;
  return [e.x * k, e.y * k, exp(-sign(e.z) * room * tanh(abs(e.z) * 6 / room))];
}

export class Guide {
  constructor() { this.reset(); }
  reset() { this.e = this.key = this.R = this.bias = this.slow = null; this.keyAt = 0; this.missed = 0; this.sign = 0; this.step = 'slide'; this.inside = false; }
  /** Feed one engine result (or null). Returns the state to draw. */
  update(pose, now, { tol = 'normal', f1 = 0.743 } = {}) {
    if (!pose) { if (++this.missed > 6) this.reset(); return this.state(now, tol); }
    this.missed = 0; const raw = this.fix(pose), dt = min(1000, now - this.last); this.last = now; this.R = pose.R;
    if (!this.e) { this.e = { ...raw }; this.slow = { ...raw }; }
    else for (const k in raw) { // steady when nearly still, quick when really moving, and by time so slow phones do not lag
      const d = raw[k] - this.e[k], unit = k.length > 1 ? 1 : 0.01; this.e[k] += d * min(1, 1 - exp(-dt / 200) + abs(d) / unit * 0.08); this.slow[k] += (raw[k] - this.slow[k]) * (1 - exp(-dt / 450)); // words follow the average, so they do not flicker
    }
    const { R } = pose, Z = max(0.15, R[8] + this.e.z); this.aim = [(R[2] + this.e.x) / Z * f1, (R[5] + this.e.y) / Z * f1]; // where the middle of the goal photo is in the live view
    return this.state(now, tol);
  }
  /** The detailed check measured the same frame as `live`: carry the difference over so the outline agrees with it. */
  correct(precise, live) { const a = errors(precise), b = errors(live), old = this.bias; this.bias = {}; for (const k in a) { const lim = k.length > 1 ? 1.5 : k === 'z' ? 0.02 : 0.012, d = max(-lim, min(lim, a[k] - b[k])); this.bias[k] = old ? old[k] * 0.4 + d * 0.6 : d * 0.8; } }
  fix(pose) { const e = errors(pose); if (this.bias) for (const k in e) e[k] += this.bias[k]; return e; }
  state(now, tol) {
    if (!this.e) return { found: false, aligned: false, off: 9 };
    const { e, slow, aim } = this, off = place(e, tol), close = off < 3, a = hypot(...aim), was = this.step === 'aim';
    // 1 point: far away it only has to be roughly right; close to the spot a little better
    const lost = a > (close ? (was ? 0.028 : 0.045) : was ? 0.07 : 0.13), askew = abs(e.roll) > (close ? (was ? 2.5 : 4) : was ? 5 : 10);
    this.inside = !lost && !askew && off < (this.inside ? 1.35 : 1); this.step = lost || askew ? 'aim' : this.inside ? 'hold' : 'slide';
    let want = null;
    if (lost) want = abs(aim[0]) > abs(aim[1]) ? 'yaw' : 'pitch'; else if (askew) want = 'roll';
    else if (!this.inside) { const size = { x: abs(slow.x), y: abs(slow.y), z: abs(slow.z) / 1.5 }, best = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z'; want = this.key in size && size[this.key] > ZONE[tol] * 0.7 && size[best] < size[this.key] * 1.35 ? this.key : best; }
    const v = want === 'yaw' ? aim[0] : want === 'pitch' ? aim[1] : want ? slow[want] : 0, s = sign(v);
    if (!want) this.key = null; else if ((want !== this.key || s !== this.sign) && (!this.key || now - this.keyAt > 800 || (this.key.length > 1) !== (want.length > 1))) { this.key = want; this.sign = s; this.keyAt = now; } // long enough to read
    const k = this.key; return { found: true, aligned: this.inside, step: this.step, off, errors: { ...e }, R: this.R, aim, tilt: askew && !lost, key: k, sign: this.sign, icon: k || '', say: k ? SAY[k][this.sign > 0 ? 1 : 0] : 'Hold still' };
  }
}
