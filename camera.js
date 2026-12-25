// Live camera screen: WebGL viewfinder with the goal photo ghosted on top, plus the guidance display.
import { makeGL } from './gl.js?v=7'; import { Guide, offBy, errors, magnify } from './guide.js?v=7'; import { vision } from './vision.js?v=7'; import { Motion } from './motion.js?v=7';
const FRAG = `uniform sampler2D V,G; uniform vec4 F; uniform vec2 px; uniform int mode; uniform vec3 tint; uniform float amt,line;
float L(vec2 p){ return dot(textureLod(G,p,1.).rgb,vec3(.3,.59,.11)); }
void main(){ vec3 c=texture(V,uv).rgb; vec2 q=(uv-F.xy)/F.zw; bool inside=all(greaterThanEqual(q,vec2(0)))&&all(lessThanEqual(q,vec2(1)));
 if(!inside) c*=.35; else { if(mode>0) c=mix(c,texture(G,q).rgb,amt); if(line>0.){ vec2 e=px*1.15; float a=L(q-e),b=L(q+vec2(0,-e.y)),d=L(q+vec2(e.x,-e.y)),f=L(q+vec2(-e.x,0)),g=L(q+vec2(e.x,0)),h=L(q+vec2(-e.x,e.y)),i=L(q+vec2(0,e.y)),j=L(q+e);
   float s=length(vec2(d+2.*g+j-a-2.*f-h,h+2.*i+j-a-2.*b-d)); float m=.5*(a+j)+.12; c=mix(c,tint,smoothstep(.95,2.3,s/m)*line); } } o=vec4(c,1); }`;
export const LIVE_F = 0.743; // focal length / long side for a typical phone main camera in 4:3
const OFF = '#ff6a4d', ON = '#4be38f';
const NEAR = 2.2; // start collecting frames when within this many tolerances

export class CameraView {
  constructor({ gl, hud, video }) { this.video = video; this.hud = hud; this.cx = hud.getContext('2d'); this.canvas = gl; this.g = makeGL(gl, FRAG); this.vt = this.g.tex(); this.gt = this.g.tex(true); this.guide = new Guide(); this.motion = new Motion(); this.feel = e => { const r = e.rotationRate; if (r) this.motion.add(performance.now(), r.alpha, r.beta, r.gamma); }; this.ghost = 'ghost'; this.strength = 0.5; this.armed = true; this.tol = 'normal'; this.auto = true; this.state = { found: false }; this.stats = {}; this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches; }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'NoCamera' });
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 }, aspectRatio: { ideal: 4 / 3 }, frameRate: { ideal: 30 } } });
    this.track = this.stream.getVideoTracks()[0]; const caps = this.track.getCapabilities?.() || {};
    if (caps.zoom && caps.zoom.min <= 1 && caps.zoom.max >= 1) await this.track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
    this.video.srcObject = this.stream; await this.video.play(); this.live = true; addEventListener('devicemotion', this.feel); this.track.onended = () => this.onlost?.();
    this.lock = await navigator.wakeLock?.request('screen').catch(() => null); this.loop(); this.look();
  }
  /** goal: {bitmap,w,h,f}; newest: optional {bitmap,f,pose} once the scene may have changed since the goal photo. */
  async setGoal(goal, newest) {
    this.goal = goal; this.guide.reset(); this.drop(); this.shown = null; if (!goal) return vision('setRef', { slot: 0 });
    this.g.load(this.gt, goal.bitmap, true); this.gpx = [1 / goal.bitmap.width, 1 / goal.bitmap.height]; const k = Math.max(goal.bitmap.width, goal.bitmap.height) / 640; this.gpx = this.gpx.map(v => v * Math.max(1, k * 0.7));
    const own = await createImageBitmap(goal.bitmap); this.features = await vision('setRef', { slot: 0, bmp: own, f: goal.f }, [own]);
    if (goal.fine) await vision('setFine', { bmp: goal.fine, f: goal.f }, [goal.fine]);
    if (newest) await vision('setRef', { slot: 1, bmp: newest.bitmap, f: newest.f, toGoal: newest.pose }, [newest.bitmap]); else await vision('setRef', { slot: 1 });
  }
  /** Part of the live frame that corresponds to the goal photo's shape, in video pixels. */
  crop() { const W = this.video.videoWidth, H = this.video.videoHeight; if (!this.goal) return [0, 0, W, H]; const a = this.goal.w / this.goal.h, w = Math.min(W, H * a), h = w / a; return [(W - w) / 2, (H - h) / 2, w, h]; }
  get sideways() { return !!this.goal && this.video.videoWidth > 0 && Math.abs(this.goal.w / this.goal.h - 1) > 0.05 && (this.goal.w > this.goal.h) !== (this.video.videoWidth > this.video.videoHeight); }
  f1(c) { return LIVE_F * Math.max(this.video.videoWidth, this.video.videoHeight) / Math.max(c[2], c[3]); }
  async look() { // vision loop: always works on the newest frame, never queues
    while (this.live) {
      if (!this.goal || this.paused || this.sideways || this.video.readyState < 2) { await new Promise(r => setTimeout(r, 120)); if (this.sideways) this.state = this.guide.update(null, performance.now(), { tol: this.tol }); continue; }
      const c = this.crop(), k = (this.long ||= 640) / Math.max(c[2], c[3]), f1 = this.f1(c), t0 = performance.now(), speed = this.motion.alive ? this.motion.speed : 0;
      try {
        const near = this.state.found && this.state.worst < NEAR * 2, full = near ? await createImageBitmap(this.video, ...c.map(Math.round)).catch(() => null) : null; // keep the very frame that gets measured
        const bmp = await (full ? this.grab([0, 0, full.width, full.height], k, full) : this.grab(c, k));
        const r = await vision('frame', { bmp, f1 }, [bmp]); if (!this.live) return full?.close(); const now = performance.now();
        // slower phones get a smaller picture; the strict check stays detailed
        const was = this.state.aligned; this.errors = 0; this.state = this.guide.update(r.pose, now, { tol: this.tol, f0: this.goal.f, f1, points: r.points }); this.motion.learn(t0, r.pose && errors(r.pose)); this.seenAt = t0; this.cropF = f1; this.pace = (this.pace || r.ms) * 0.85 + r.ms * 0.15; this.long = this.pace > 170 ? 512 : this.pace < 80 ? 640 : this.long; this.sharpest = Math.max(r.sharp, (this.sharpest || 0) * 0.985);
        this.stats = { ms: r.ms, total: now - t0, fps: 0.8 * (this.stats.fps || 1000 / (now - (this.prev || now - 100))) + 0.2 * 1000 / (now - (this.prev || now - 100)), inliers: r.pose?.inliers || 0, via: r.via, raw: r.pose }; this.prev = now;
        if (this.state.aligned && !was) navigator.vibrate?.(25);
        if (!this.armed && this.state.found && this.state.worst > 6) this.armed = true;
        this.consider(full, r, f1, now, speed); if (this.auto && this.armed && !this.paused) await this.settle(now);
        this.onstate?.(this.state, this.stats);
      } catch (e) { this.visionError = e; this.plain = true; if (++this.errors === 6) this.onblind?.(e); console.warn(e); await new Promise(r => setTimeout(r, 300)); }
      await new Promise(r => setTimeout(r, 4));
    }
  }
  /** Keep the best recent frame: closest to the goal, and not blurred by movement. */
  consider(full, r, f1, now, speed) {
    if (this.best && now - this.best.at > 1600) this.drop(); if (!full) return; if (!r.pose || this.paused) return full.close();
    const p = this.guide.fix(r.pose), off = offBy(p, this.tol), blur = r.sharp / this.sharpest, mark = off + Math.max(0, 0.75 - blur) * 6 + Math.max(0, speed - 8) * 0.1; // turning at more than 8 degrees a second smears detail
    if (off > NEAR || (this.best && mark >= this.best.mark)) return full.close(); this.drop(); this.best = { bmp: full, off, mark, at: now, f1, live: r.pose };
  }
  drop() { this.best?.bmp.close(); this.best = null; }
  /** Once the best frame has stopped improving, measure it again in detail. Only a match is kept. */
  async settle(now) {
    const b = this.best; if (!b || b.mark > 1.4 || now - b.at < 220 || now - (this.checkedAt || 0) < 350) return;
    this.best = null; const copy = await createImageBitmap(b.bmp), r = await vision('check', { bmp: copy, f1: b.f1 }, [copy]), off = r.pose ? offBy(r.pose, this.tol) : 9; this.checkedAt = performance.now(); (this.checks ||= []).push({ at: Math.round(now), live: +b.off.toFixed(2), mark: +b.mark.toFixed(2), off: +off.toFixed(2), ms: Math.round(this.checkedAt - now), e: r.pose && Object.entries(errors(r.pose)).map(([k, v]) => k + (k.length > 1 ? v.toFixed(2) : (v * 100).toFixed(2))).join(' ') });
    if (!this.live || this.paused) return b.bmp.close(); if (r.pose) this.guide.correct(r.pose, b.live);
    if (off <= 1) { this.paused = true; navigator.vibrate?.([30, 40, 30]); this.onauto?.({ ...b, off }); } else b.bmp.close();
  }
  edge() { // faint while far off, clear for the final approach
    const st = this.state, want = !st.found ? 0.6 : st.aligned ? 0.75 : 0.22 + 0.5 * Math.exp(-Math.max(0, st.worst - 1.5) / 4); return this.ed = (this.ed ?? want) + (want - (this.ed ?? want)) * 0.12; }
  async grab(c, k, src = this.video) { // small copy of the current frame; the canvas route is for browsers that cannot resize video directly
    const w = Math.round(c[2] * Math.min(1, k)), h = Math.round(c[3] * Math.min(1, k)); if (!this.plain) return createImageBitmap(src, ...c.map(Math.round), { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
    const s = this.small ||= document.createElement('canvas'); if (s.width !== w || s.height !== h) { s.width = w; s.height = h; } s.getContext('2d').drawImage(src, ...c, 0, 0, w, h); return createImageBitmap(s); }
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
    if (!this.goal) { // first photo: thirds, to help compose it
      x.beginPath(); for (const i of [1, 2]) { x.moveTo(F.x + F.w * i / 3, F.y); x.lineTo(F.x + F.w * i / 3, F.y + F.h); x.moveTo(F.x, F.y + F.h * i / 3); x.lineTo(F.x + F.w, F.y + F.h * i / 3); } x.lineWidth = 1; x.strokeStyle = 'rgba(255,255,255,.4)'; x.stroke(); return; }
    if (!st.found || this.busy) { this.shown = null; return; }
    // circles are fixed to the phone, dots are stuck to real things: line up all of them and the phone is back in place
    const R = L * 0.034, dot = L * 0.0135, old = this.shown || new Map(), now = new Map();
    const g3 = this.motion.since(this.seenAt, performance.now()) || [0, 0, 0], f = this.cropF || LIVE_F; // turned since the last camera check
    for (const p of st.points) { const was = old.get(p.id), dx = p.x - p.rx + g3[0] * f - g3[2] * p.y, dy = p.y - p.ry + g3[1] * f + g3[2] * p.x, ease = this.calm ? 1 : 0.42; now.set(p.id, { rx: p.rx, ry: p.ry, ok: p.ok, dx: was ? was.dx + (dx - was.dx) * ease : dx, dy: was ? was.dy + (dy - was.dy) * ease : dy, in: Math.min(1, (was?.in || 0) + 0.08) }); }
    this.shown = now;
    for (const p of now.values()) { const r = Math.hypot(p.dx, p.dy), g = r > 1e-6 ? magnify(r) / r : 1, cx = mx + p.rx * L, cy = my + p.ry * L; let ex = p.dx * g * L, ey = p.dy * g * L; const d = Math.hypot(ex, ey), col = p.ok ? ON : OFF; x.globalAlpha = p.in;
      if (!p.ok && d > R + dot) { const ux = ex / d, uy = ey / d; stroke(3, OFF, () => { x.moveTo(cx + ux * R, cy + uy * R); x.lineTo(cx + ex - ux * dot, cy + ey - uy * dot); }); }
      if (p.ok) { ex *= 0.4; ey *= 0.4; x.beginPath(); x.arc(cx, cy, R, 0, 7); x.fillStyle = 'rgba(75,227,143,.28)'; x.fill(); }
      stroke(p.ok ? 4 : 3, p.ok ? ON : '#fff', () => { x.moveTo(cx + R, cy); x.arc(cx, cy, R, 0, 7); });
      x.beginPath(); x.arc(cx + ex, cy + ey, dot + 1.5, 0, 7); x.fillStyle = 'rgba(0,0,0,.45)'; x.fill(); x.beginPath(); x.arc(cx + ex, cy + ey, dot, 0, 7); x.fillStyle = col; x.fill(); }
    x.globalAlpha = 1;
  }
  /** Take the photo. `pick` is a frame that already passed the strict check; otherwise the best of the last moments is used,
   *  because tapping the button nudges the phone. A full-resolution still replaces it only if it matches just as well. */
  async shoot(pick) {
    this.paused = true; this.busy = true; const c = this.crop().map(Math.round), f = this.f1(c); let src = pick?.bmp, off = pick?.off;
    if (!src && this.goal && this.best && performance.now() - this.best.at < 1200) { src = this.best.bmp; this.best = null; }
    const cv = new OffscreenCanvas(c[2], c[3]); src ? cv.getContext('2d').drawImage(src, 0, 0, c[2], c[3]) : cv.getContext('2d').drawImage(this.video, ...c, 0, 0, c[2], c[3]); src?.close(); this.drop();
    let shot = { file: await cv.convertToBlob({ type: 'image/jpeg', quality: 0.95 }), w: c[2], h: c[3], f, still: false };
    try { if ('ImageCapture' in self && this.track.readyState === 'live') {
      const ic = new ImageCapture(this.track), pc = await ic.getPhotoCapabilities().catch(() => null), opt = {}; if (pc?.imageWidth?.max > 0) { const k = Math.min(1, 4096 / Math.max(pc.imageWidth.max, pc.imageHeight.max)); opt.imageWidth = Math.round(pc.imageWidth.max * k); opt.imageHeight = Math.round(pc.imageHeight.max * k); }
      const blob = await Promise.race([ic.takePhoto(opt).catch(() => ic.takePhoto()), new Promise(r => setTimeout(r, 3500))]);
      if (blob) { const b = await createImageBitmap(blob); if (b.width * b.height > shot.w * shot.h * 1.3) {
        const a = c[2] / c[3], w = Math.round(Math.min(b.width, b.height * a)), h = Math.round(w / a), full = Math.abs(w - b.width) < 8 && Math.abs(h - b.height) < 8; let file = blob;
        if (!full) { const o = new OffscreenCanvas(w, h); o.getContext('2d').drawImage(b, (b.width - w) / 2, (b.height - h) / 2, w, h, 0, 0, w, h); file = await o.convertToBlob({ type: 'image/jpeg', quality: 0.95 }); }
        if (await this.stillOk(shot.file, file, f, off)) shot = { file, w: full ? b.width : w, h: full ? b.height : h, f, still: true }; } b.close(); } } } catch (e) { console.warn('full-resolution still skipped:', e); }
    return shot;
  }
  /** The phone moves a little before a still arrives, and some phones crop stills differently, so it has to be measured too. */
  async stillOk(frame, still, f, off) {
    const s = await createImageBitmap(still);
    if (this.goal) { if (off === undefined) { const l = await createImageBitmap(frame), r = await vision('check', { bmp: l, f1: f }, [l]); off = r.pose ? offBy(r.pose, this.tol) : 9; } const r = await vision('check', { bmp: s, f1: f }, [s]); return !!r.pose && offBy(r.pose, this.tol) <= Math.max(1, off); }
    const l = await createImageBitmap(frame), { pose: p } = await vision('pair', { a: l, b: s, fa: f, fb: f }, [l, s]); return !!p && Math.abs(p.sim[0] - 1) < 0.02 && Math.abs(p.sim[1]) < 0.02 && Math.hypot(p.sim[2], p.sim[3]) < 0.02 && Math.hypot(...p.t) < 0.03;
  }
  resume() { this.guide.reset(); this.drop(); this.busy = false; this.shown = null; this.state = { found: false }; this.paused = false; }
  stop() { this.live = false; removeEventListener('devicemotion', this.feel); this.drop(); this.stream?.getTracks().forEach(t => t.stop()); this.video.srcObject = null; this.lock?.release?.().catch(() => {}); this.g.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
