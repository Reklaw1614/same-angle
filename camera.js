// Live camera screen: WebGL viewfinder with the goal photo ghosted on top, plus the guidance display.
import { makeGL } from './gl.js?v=6'; import { Guide, project } from './guide.js?v=6'; import { vision } from './vision.js?v=6';
const FRAG = `uniform sampler2D V,G; uniform vec4 F; uniform vec2 px; uniform int mode; uniform vec3 tint; uniform float amt,line;
float L(vec2 p){ return dot(textureLod(G,p,1.).rgb,vec3(.3,.59,.11)); }
void main(){ vec3 c=texture(V,uv).rgb; vec2 q=(uv-F.xy)/F.zw; bool inside=all(greaterThanEqual(q,vec2(0)))&&all(lessThanEqual(q,vec2(1)));
 if(!inside) c*=.35; else { if(mode>0) c=mix(c,texture(G,q).rgb,amt); if(line>0.){ vec2 e=px*1.15; float a=L(q-e),b=L(q+vec2(0,-e.y)),d=L(q+vec2(e.x,-e.y)),f=L(q+vec2(-e.x,0)),g=L(q+vec2(e.x,0)),h=L(q+vec2(-e.x,e.y)),i=L(q+vec2(0,e.y)),j=L(q+e);
   float s=length(vec2(d+2.*g+j-a-2.*f-h,h+2.*i+j-a-2.*b-d)); float m=.5*(a+j)+.12; c=mix(c,tint,smoothstep(.95,2.3,s/m)*line); } } o=vec4(c,1); }`;
export const LIVE_F = 0.743; // focal length / long side for a typical phone main camera in 4:3
const OFF = '#ff6a4d', ON = '#4be38f';

export class CameraView {
  constructor({ gl, hud, video }) { this.video = video; this.hud = hud; this.cx = hud.getContext('2d'); this.canvas = gl; this.g = makeGL(gl, FRAG); this.vt = this.g.tex(); this.gt = this.g.tex(true); this.guide = new Guide(); this.ghost = 'ghost'; this.strength = 0.5; this.armed = true; this.tol = 'normal'; this.auto = true; this.state = { found: false }; this.stats = {}; this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches; }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NoCamera' });
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 }, aspectRatio: { ideal: 4 / 3 }, frameRate: { ideal: 30 } } });
    this.track = this.stream.getVideoTracks()[0]; const caps = this.track.getCapabilities?.() || {};
    if (caps.zoom && caps.zoom.min <= 1 && caps.zoom.max >= 1) await this.track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
    this.video.srcObject = this.stream; await this.video.play(); this.live = true; this.track.onended = () => this.onlost?.();
    this.lock = await navigator.wakeLock?.request('screen').catch(() => null); this.loop(); this.look();
  }
  /** goal: {bitmap,w,h,f}; newest: optional {bitmap,f,pose} once the scene may have changed since the goal photo. */
  async setGoal(goal, newest) {
    this.goal = goal; this.guide.reset(); if (!goal) return vision('setRef', { slot: 0 });
    this.g.load(this.gt, goal.bitmap, true); this.gpx = [1 / goal.bitmap.width, 1 / goal.bitmap.height]; const k = Math.max(goal.bitmap.width, goal.bitmap.height) / 640; this.gpx = this.gpx.map(v => v * Math.max(1, k * 0.7));
    const own = await createImageBitmap(goal.bitmap); this.features = await vision('setRef', { slot: 0, bmp: own, f: goal.f }, [own]);
    if (newest) await vision('setRef', { slot: 1, bmp: newest.bitmap, f: newest.f, toGoal: newest.pose }, [newest.bitmap]); else await vision('setRef', { slot: 1 });
  }
  /** Part of the live frame that corresponds to the goal photo's shape, in video pixels. */
  crop() { const W = this.video.videoWidth, H = this.video.videoHeight; if (!this.goal) return [0, 0, W, H]; const a = this.goal.w / this.goal.h, w = Math.min(W, H * a), h = w / a; return [(W - w) / 2, (H - h) / 2, w, h]; }
  get sideways() { return !!this.goal && this.video.videoWidth > 0 && Math.abs(this.goal.w / this.goal.h - 1) > 0.05 && (this.goal.w > this.goal.h) !== (this.video.videoWidth > this.video.videoHeight); }
  f1(c) { return LIVE_F * Math.max(this.video.videoWidth, this.video.videoHeight) / Math.max(c[2], c[3]); }
  async look() { // vision loop: always works on the newest frame, never queues
    while (this.live) {
      if (!this.goal || this.paused || this.sideways || this.video.readyState < 2) { await new Promise(r => setTimeout(r, 120)); if (this.sideways) this.state = this.guide.update(null, performance.now(), { tol: this.tol }); continue; }
      const c = this.crop(), k = 640 / Math.max(c[2], c[3]), f1 = this.f1(c), t0 = performance.now();
      try {
        const bmp = await this.grab(c, k);
        const r = await vision('frame', { bmp, f1 }, [bmp]); if (!this.live) return; const now = performance.now();
        const was = this.state.aligned; this.errors = 0; this.state = this.guide.update(r.pose, now, { tol: this.tol, f0: this.goal.f, f1 }); this.cropF = f1;
        this.stats = { ms: r.ms, total: now - t0, fps: 0.8 * (this.stats.fps || 1000 / (now - (this.prev || now - 100))) + 0.2 * 1000 / (now - (this.prev || now - 100)), inliers: r.pose?.inliers || 0, via: r.via, raw: r.pose }; this.prev = now;
        if (this.state.aligned && !was) navigator.vibrate?.(25);
        if (!this.armed && this.state.found && Math.max(...Object.values(this.state.norm)) > 3) this.armed = true;
        if (this.auto && this.armed && !this.paused && this.state.aligned && this.state.held > 750) { this.paused = true; navigator.vibrate?.([30, 40, 30]); this.onauto?.(); }
        this.onstate?.(this.state, this.stats);
      } catch (e) { this.visionError = e; this.plain = true; if (++this.errors === 6) this.onblind?.(e); console.warn(e); await new Promise(r => setTimeout(r, 300)); }
      await new Promise(r => setTimeout(r, 4));
    }
  }
  edge() { // faint while far off, clear for the final approach
    const st = this.state, want = !st.found ? 0.6 : st.aligned ? 0.75 : 0.22 + 0.5 * Math.exp(-Math.max(0, Math.max(...Object.values(st.norm)) - 1.5) / 2.5); return this.ed = (this.ed ?? want) + (want - (this.ed ?? want)) * 0.12; }
  async grab(c, k) { // small copy of the current frame; the canvas route is for browsers that cannot resize video directly
    const w = Math.round(c[2] * Math.min(1, k)), h = Math.round(c[3] * Math.min(1, k)); if (!this.plain) return createImageBitmap(this.video, ...c.map(Math.round), { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
    const s = this.small ||= document.createElement('canvas'); if (s.width !== w || s.height !== h) { s.width = w; s.height = h; } s.getContext('2d').drawImage(this.video, ...c, 0, 0, w, h); return createImageBitmap(s); }
  layout() { // where the video sits on screen
    const d = Math.min(2, devicePixelRatio || 1), W = this.canvas.clientWidth, H = this.canvas.clientHeight; for (const c of [this.canvas, this.hud]) if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
    const vw = this.video.videoWidth || 4, vh = this.video.videoHeight || 3, s = Math.min(W / vw, H / vh), w = vw * s, h = vh * s; return { d, W, H, x: (W - w) / 2, y: (H - h) / 2, w, h, s };
  }
  loop() {
    if (!this.live) return; requestAnimationFrame(() => this.loop()); if (this.video.readyState < 2) return;
    const v = this.layout(), { gl } = this.g, vw = this.video.videoWidth, vh = this.video.videoHeight; gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clearColor(0.04, 0.045, 0.045, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.viewport(Math.round(v.x * v.d), Math.round((v.H - v.y - v.h) * v.d), Math.round(v.w * v.d), Math.round(v.h * v.d));
    gl.activeTexture(gl.TEXTURE0); this.g.load(this.vt, this.video); this.g.bind(0, this.vt, 'V'); this.g.bind(1, this.gt, 'G');
    const c = this.crop(); gl.uniform4f(this.g.u('F'), c[0] / vw, c[1] / vh, c[2] / vw, c[3] / vh); const on = this.goal && !this.sideways, blink = this.ghost === 'blink';
    gl.uniform1i(this.g.u('mode'), on && (this.ghost === 'ghost' || blink) ? 1 : 0); gl.uniform1f(this.g.u('amt'), blink ? (performance.now() % 1000 < 500 ? 1 : 0) : this.strength);
    gl.uniform1f(this.g.u('line'), !on ? 0 : this.ghost === 'outline' ? this.edge() : this.ghost === 'ghost' ? (this.state.aligned ? 0.7 : 0.22) : 0);
    gl.uniform3f(this.g.u('tint'), ...(this.state.aligned ? [0.29, 0.89, 0.56] : [1, 0.93, 0.85])); if (this.gpx) gl.uniform2f(this.g.u('px'), ...this.gpx); this.g.draw(); this.draw(v, c);
  }
  draw(v, c) {
    const x = this.cx, st = this.state; x.setTransform(v.d, 0, 0, v.d, 0, 0); x.clearRect(0, 0, v.W, v.H); if (this.sideways) return;
    const F = { x: v.x + c[0] * v.s, y: v.y + c[1] * v.s, w: c[2] * v.s, h: c[3] * v.s }, mx = F.x + F.w / 2, my = F.y + F.h / 2, L = Math.max(F.w, F.h), t = this.calm ? 0.5 : performance.now() / 1000;
    x.lineCap = x.lineJoin = 'round'; const stroke = (w, col, path) => { x.beginPath(); path(); x.lineWidth = w + 3; x.strokeStyle = 'rgba(0,0,0,.38)'; x.stroke(); x.lineWidth = w; x.strokeStyle = col; x.stroke(); };
    // fixed frame: four corners at 78% of the picture. The goal's own corners, seen from here, should land on them.
    const q = 0.39, hx = q * F.w, hy = q * F.h, cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]], arm = L * 0.045, col = st.aligned ? ON : '#fff';
    for (const [a, b] of cs) stroke(3, col, () => { x.moveTo(mx + a * hx, my + b * (hy - arm)); x.lineTo(mx + a * hx, my + b * hy); x.lineTo(mx + a * (hx - arm), my + b * hy); });
    if (!this.goal) { // first photo: thirds, to help compose it
      x.beginPath(); for (const i of [1, 2]) { x.moveTo(F.x + F.w * i / 3, F.y); x.lineTo(F.x + F.w * i / 3, F.y + F.h); x.moveTo(F.x, F.y + F.h * i / 3); x.lineTo(F.x + F.w, F.y + F.h * i / 3); } x.lineWidth = 1; x.strokeStyle = 'rgba(255,255,255,.4)'; x.stroke(); return; }
    if (!st.found) return;
    // smooth the drawn pose between vision results
    const tgt = [...st.pose.R, ...st.pose.t]; this.shown = this.shown && this.guide.pose ? this.shown.map((p, i) => p + (tgt[i] - p) * 0.35) : tgt; const P = { R: this.shown.slice(0, 9), t: this.shown.slice(9) };
    if (!st.aligned) {
      const pts = cs.map(([a, b]) => { const p = project(P, a * hx / L, b * hy / L, this.goal.f, this.cropF); return [mx + p[0] * L, my + p[1] * L]; });
      stroke(2.5, OFF, () => { pts.forEach((p, i) => (i ? x.lineTo(...p) : x.moveTo(...p))); x.closePath(); });
      for (const p of pts) { x.beginPath(); x.arc(p[0], p[1], 5, 0, 7); x.fillStyle = OFF; x.fill(); }
    }
    // where to stand: bring the moving ring onto the fixed one
    const r = Math.min(34, L * 0.07), lim = Math.min(F.w, F.h) * 0.34, gain = L * 1.1; let dx = P.t[0] * gain, dy = P.t[1] * gain; const m = Math.hypot(dx, dy); if (m > lim) { dx *= lim / m; dy *= lim / m; }
    const rr = Math.max(9, Math.min(r * 2.4, r * Math.exp(-P.t[2] * 2.6))), good = st.aligned || (st.norm.x < 1 && st.norm.y < 1 && st.norm.z < 1);
    stroke(3, good ? ON : '#fff', () => x.arc(mx, my, r, 0, 7)); if (!good) { if (m > r * 0.5) stroke(2, OFF, () => { x.moveTo(mx, my); x.lineTo(mx + dx, my + dy); }); stroke(4, OFF, () => x.arc(mx + dx, my + dy, rr, 0, 7)); }
    // big direction arrow for the one thing to do next
    if (!st.key) return; const k = st.key, s = st.sign, z = L * 0.05, ph = (t * 1.6) % 1; const chev = (cx, cy, ax, ay, i) => { x.globalAlpha = this.calm ? 1 : 0.35 + 0.65 * Math.max(0, 1 - Math.abs(((ph * 3 - i + 3) % 3) - 1)); stroke(6, OFF, () => { x.moveTo(cx - ax * z * 0.5 - ay * z, cy - ay * z * 0.5 - ax * z); x.lineTo(cx + ax * z * 0.5, cy + ay * z * 0.5); x.lineTo(cx - ax * z * 0.5 + ay * z, cy - ay * z * 0.5 + ax * z); }); x.globalAlpha = 1; };
    if (k === 'x' || k === 'yaw' || k === 'aimx') for (let i = 0; i < 3; i++) chev(mx + s * (F.w * 0.33 + i * z * 0.9), my, s, 0, i);
    else if (k === 'y' || k === 'pitch' || k === 'aimy') for (let i = 0; i < 3; i++) chev(mx, my + s * (F.h * 0.29 + i * z * 0.9), 0, s, i);
    else if (k === 'z') for (const [a, b] of cs) for (let i = 0; i < 2; i++) { const d = s > 0 ? 0.27 - i * 0.055 : 0.2 + i * 0.055, n = Math.SQRT1_2, X = mx + a * d * F.w, Y = my + b * d * F.h, ux = -a * n * s, uy = -b * n * s; x.globalAlpha = this.calm ? 1 : 0.45 + 0.55 * Math.abs(Math.sin((t * 2.4 - i * 0.7))); stroke(5, OFF, () => { x.moveTo(X - ux * z * 0.4 - uy * z * 0.75, Y - uy * z * 0.4 + ux * z * 0.75); x.lineTo(X + ux * z * 0.4, Y + uy * z * 0.4); x.lineTo(X - ux * z * 0.4 + uy * z * 0.75, Y - uy * z * 0.4 - ux * z * 0.75); }); x.globalAlpha = 1; }
    else if (k === 'roll') { const Q = Math.min(F.w, F.h) * 0.3, a0 = -Math.PI / 2, a1 = a0 + s * 0.9; stroke(6, OFF, () => { x.arc(mx, my, Q, a0 - s * 0.5, a1, s < 0); }); const ex = mx + Q * Math.cos(a1), ey = my + Q * Math.sin(a1), tx = -Math.sin(a1) * s, ty = Math.cos(a1) * s; stroke(6, OFF, () => { x.moveTo(ex - tx * z * 0.7 - ty * z * 0.7, ey - ty * z * 0.7 + tx * z * 0.7); x.lineTo(ex, ey); x.lineTo(ex - tx * z * 0.7 + ty * z * 0.7, ey - ty * z * 0.7 - tx * z * 0.7); }); }
  }
  /** Take the photo. Grabs the live frame at once, then swaps in a full-resolution still if that matches too. */
  async shoot() {
    this.paused = true; const c = this.crop().map(Math.round), f = this.f1(c), cv = new OffscreenCanvas(c[2], c[3]); cv.getContext('2d').drawImage(this.video, ...c, 0, 0, c[2], c[3]);
    let shot = { file: await cv.convertToBlob({ type: 'image/jpeg', quality: 0.94 }), w: c[2], h: c[3], f, still: false };
    try { if ('ImageCapture' in self && this.track.readyState === 'live') {
      const ic = new ImageCapture(this.track), pc = await ic.getPhotoCapabilities().catch(() => null), opt = {}; if (pc?.imageWidth?.max > 0) { const k = Math.min(1, 4096 / Math.max(pc.imageWidth.max, pc.imageHeight.max)); opt.imageWidth = Math.round(pc.imageWidth.max * k); opt.imageHeight = Math.round(pc.imageHeight.max * k); }
      const blob = await Promise.race([ic.takePhoto(opt).catch(() => ic.takePhoto()), new Promise(r => setTimeout(r, 3500))]);
      if (blob) { const b = await createImageBitmap(blob); if (b.width * b.height > shot.w * shot.h * 1.3) {
        const a = c[2] / c[3], w = Math.round(Math.min(b.width, b.height * a)), h = Math.round(w / a), full = Math.abs(w - b.width) < 8 && Math.abs(h - b.height) < 8; let file = blob;
        if (!full) { const o = new OffscreenCanvas(w, h); o.getContext('2d').drawImage(b, (b.width - w) / 2, (b.height - h) / 2, w, h, 0, 0, w, h); file = await o.convertToBlob({ type: 'image/jpeg', quality: 0.94 }); }
        // the still must show the same view as the frame that was lined up
        const l = await createImageBitmap(shot.file), s = await createImageBitmap(file), r = await vision('pair', { a: l, b: s, fa: f, fb: f }, [l, s]);
        if (r.pose && Math.abs(r.pose.sim[0] - 1) < 0.02 && Math.abs(r.pose.sim[1]) < 0.02 && Math.hypot(r.pose.sim[2], r.pose.sim[3]) < 0.02 && Math.hypot(...r.pose.t) < 0.03) shot = { file, w: full ? b.width : w, h: full ? b.height : h, f, still: true }; else this.stillRejected = r; } b.close(); } } } catch (e) { console.warn('full-resolution still skipped:', e); }
    return shot;
  }
  resume() { this.guide.reset(); this.shown = null; this.state = { found: false }; this.paused = false; }
  stop() { this.live = false; this.stream?.getTracks().forEach(t => t.stop()); this.video.srcObject = null; this.lock?.release?.().catch(() => {}); this.g.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
