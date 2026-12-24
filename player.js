// Plays a series as a time lapse, lining every photo up with the goal photo as it goes.
import { makeGL } from './gl.js?v=6'; import { fileOf } from './store.js?v=6';
const FRAG = `uniform sampler2D A,B; uniform mat3 MA,MB; uniform float k;
vec4 at(sampler2D s, mat3 m){ vec3 q=m*vec3(uv,1); vec2 p=q.xy; vec4 c=texture(s,p); c.a=step(0.,p.x)*step(p.x,1.)*step(0.,p.y)*step(p.y,1.); return c; }
void main(){ vec4 a=at(A,MA), b=at(B,MB); float w=k; if(b.a<.5) w=0.; if(a.a<.5&&b.a>.5) w=1.; o=vec4(mix(a.rgb,b.rgb,w),1); }`;
/** Matrix from output uv to photo uv. sim maps photo->goal in long-side units; z zooms in to hide edges. */
function matrix(p, goal, z, aligned) {
  const L0 = Math.max(goal.w, goal.h), gw = goal.w / L0, gh = goal.h / L0, L1 = Math.max(p.w, p.h), pw = p.w / L1, ph = p.h / L1;
  let [a, b, tx, ty] = aligned && p.sim ? p.sim : (() => { const s = Math.max(gw / pw, gh / ph); return [s, 0, (gw - pw * s) / 2, (gh - ph * s) / 2]; })();
  const d = a * a + b * b, ia = a / d, ib = -b / d; // inverse similarity: goal -> photo
  const f = (u, v) => { const x = (0.5 + (u - 0.5) / z) * gw - tx, y = (0.5 + (v - 0.5) / z) * gh - ty; return [(ia * x - ib * y) / pw, (ib * x + ia * y) / ph]; };
  const o = f(0, 0), x = f(1, 0), y = f(0, 1); return { m: [x[0] - o[0], x[1] - o[1], 0, y[0] - o[0], y[1] - o[1], 0, o[0], o[1], 1], f };
}
export class Player {
  constructor(canvas) { this.c = canvas; this.g = makeGL(canvas, FRAG, { preserveDrawingBuffer: true }); this.slots = [0, 1, 2].map(() => ({ tex: this.g.tex(true), id: null })); this.pos = 0; this.speed = 2; this.aligned = true; this.playing = false; }
  set(photos, goal) {
    this.ps = photos; this.goal = goal; const L = Math.min(1600, Math.max(goal.w, goal.h)), k = L / Math.max(goal.w, goal.h); this.c.width = Math.round(goal.w * k / 2) * 2; this.c.height = Math.round(goal.h * k / 2) * 2;
    this.z = 1; const ok = z => photos.every(p => !p.sim || [[0, 0], [1, 0], [0, 1], [1, 1]].every(([u, v]) => matrix(p, goal, z, true).f(u, v).every(q => q > -0.002 && q < 1.002)));
    while (this.z < 1.5 && !ok(this.z)) this.z += 0.02; this.pos = Math.min(this.pos, photos.length - 1); return this.show(this.pos);
  }
  async need(i, keep) { const p = this.ps[i]; let s = this.slots.find(s => s.id === p.id); if (s) return (await s.wait, s);
    s = this.slots.find(s => !keep.includes(s.id)) || this.slots[0]; s.id = p.id; s.wait = (async () => { const f = await fileOf(p.id), L = Math.max(p.w, p.h), k = Math.min(1, 1600 / L), b = await createImageBitmap(f, { resizeWidth: Math.round(p.w * k), resizeHeight: Math.round(p.h * k), resizeQuality: 'high' }); if (s.id === p.id) this.g.load(s.tex, b, true); b.close(); })(); await s.wait; return s; }
  async show(pos) {
    this.pos = pos; const n = this.ps.length, i = Math.min(n - 1, Math.floor(pos)), j = Math.min(n - 1, i + 1), keep = [this.ps[i].id, this.ps[j].id];
    const A = await this.need(i, keep), B = await this.need(j, keep); if (j + 1 < n) this.need(j + 1, [...keep, this.ps[j + 1].id]).catch(() => {});
    if (this.dead) return; const { g } = this, gl = g.gl, fr = pos - i, t = Math.max(0, Math.min(1, (fr - 0.35) / 0.65)), z = this.aligned ? this.z : 1;
    gl.viewport(0, 0, this.c.width, this.c.height); g.bind(0, A.tex, 'A'); g.bind(1, B.tex, 'B');
    gl.uniformMatrix3fv(g.u('MA'), false, matrix(this.ps[i], this.goal, z, this.aligned).m); gl.uniformMatrix3fv(g.u('MB'), false, matrix(this.ps[j], this.goal, z, this.aligned).m); gl.uniform1f(g.u('k'), t * t * (3 - 2 * t)); g.draw(); this.onpos?.(pos);
  }
  async play(once) { if (this.playing) return; this.playing = true; this.onplay?.(true); if (this.pos >= this.ps.length - 1) this.pos = 0; let last = performance.now();
    while (this.playing && !this.dead) { const now = await new Promise(requestAnimationFrame); const p = this.pos + Math.max(0, Math.min(0.1, (now - last) / 1000)) * this.speed; last = now; const end = this.ps.length - 1;
      if (p >= end + 0.5) { if (once) break; await this.show(0); this.pos = 0; continue; } const keep = p; await this.show(Math.min(p, end)); this.pos = keep; }
    this.pos = Math.min(this.pos, this.ps.length - 1); this.playing = false; this.onplay?.(false); }
  pause() { this.playing = false; }
  async record() { // one pass through, captured to a video file
    this.pause(); await new Promise(r => setTimeout(r, 60)); await this.show(0);
    const type = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)); if (!type) throw new Error('This browser cannot record video');
    const st = this.c.captureStream(30), rec = new MediaRecorder(st, { mimeType: type, videoBitsPerSecond: 12e6 }), parts = []; rec.ondataavailable = e => parts.push(e.data);
    const done = new Promise(r => rec.onstop = r); rec.start(); await new Promise(r => setTimeout(r, 200)); this.pos = 0; await this.play(true); await new Promise(r => setTimeout(r, 300)); rec.stop(); await done; st.getTracks().forEach(t => t.stop());
    return new Blob(parts, { type: type.split(';')[0] }); }
  destroy() { this.dead = true; this.playing = false; this.g.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
