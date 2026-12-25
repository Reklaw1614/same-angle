// Live camera screen: WebGL viewfinder with the goal photo ghosted on top, plus the guidance display.
import { makeGL } from './gl.js?v=9'; import { Guide, offBy, errors, target } from './guide.js?v=9'; import { vision } from './vision.js?v=9'; import { mul3 } from './align.js?v=9'; import { Motion } from './motion.js?v=9';
const FRAG = `uniform sampler2D V,G; uniform vec4 F; uniform vec2 px; uniform mat3 W; uniform int mode; uniform vec3 tint; uniform float amt,line;
float L(vec2 p){ return dot(textureLod(G,p,1.).rgb,vec3(.3,.59,.11)); }
void main(){ vec3 c=texture(V,uv).rgb; vec2 q=(uv-F.xy)/F.zw; bool inside=all(greaterThanEqual(q,vec2(0)))&&all(lessThanEqual(q,vec2(1)));
 if(!inside) c*=.35; else { vec3 h=W*vec3(q,1); q=h.xy/h.z; if(h.z>0.&&all(greaterThanEqual(q,vec2(0)))&&all(lessThanEqual(q,vec2(1)))){ if(mode>0) c=mix(c,texture(G,q).rgb,amt); if(line>0.){ vec2 e=px*1.15; float a=L(q-e),b=L(q+vec2(0,-e.y)),d=L(q+vec2(e.x,-e.y)),f=L(q+vec2(-e.x,0)),g=L(q+vec2(e.x,0)),h=L(q+vec2(-e.x,e.y)),i=L(q+vec2(0,e.y)),j=L(q+e);
   float s=length(vec2(d+2.*g+j-a-2.*f-h,h+2.*i+j-a-2.*b-d)); float m=.5*(a+j)+.12; c=mix(c,tint,smoothstep(.95,2.3,s/m)*line); } } } o=vec4(c,1); }`;
export const LIVE_F = 0.743; // focal length / long side for a typical phone main camera in 4:3
const OFF = '#ff6a4d', ON = '#4be38f';
const NEAR = 3; // start keeping frames within this many zones of the spot
const HOLD = 900; // ms on the spot before the best frame is used; twice that while only just inside, to let it get closer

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
        const near = this.state.found && this.state.off < NEAR, full = near ? await createImageBitmap(this.video, ...c.map(Math.round)).catch(() => null) : null; // keep the very frame that gets measured
        const bmp = await (full ? this.grab([0, 0, full.width, full.height], k, full) : this.grab(c, k));
        const r = await vision('frame', { bmp, f1 }, [bmp]); if (!this.live) return full?.close(); const now = performance.now();
        // slower phones get a smaller picture; the strict check stays detailed
        const was = this.state.aligned, dt = Math.min(500, now - (this.prev || now)); this.errors = 0; this.state = this.guide.update(r.pose, now, { tol: this.tol, f1 }); this.motion.learn(t0, r.pose && errors(r.pose)); this.seenAt = t0; this.cropF = f1; this.pace = (this.pace || r.ms) * 0.85 + r.ms * 0.15; this.long = this.pace > 170 ? 512 : this.pace < 80 ? 640 : this.long; this.sharpest = Math.max(r.sharp, (this.sharpest || 0) * 0.985);
        this.stats = { ms: r.ms, total: now - t0, fps: 0.8 * (this.stats.fps || 1000 / (now - (this.prev || now - 100))) + 0.2 * 1000 / (now - (this.prev || now - 100)), inliers: r.pose?.inliers || 0, via: r.via, raw: r.pose }; this.prev = now;
        if (this.state.aligned && !was && this.armed) navigator.vibrate?.(25);
        if (!this.armed && this.state.found && (this.state.off > 1.8 || this.state.step === 'aim')) this.armed = true;
        this.consider(full, r, f1, now, speed);
        this.hold = Math.max(0, Math.min(1, (this.hold || 0) + (this.state.aligned && this.armed ? dt / HOLD * (this.state.off < 0.55 ? 1 : 0.5) : -dt / 4000))); if (!this.hold) this.tries = 0;
        if (this.auto && this.armed && !this.paused) await this.settle(now);
        this.onstate?.(this.state, this.stats);
      } catch (e) { this.visionError = e; this.plain = true; if (++this.errors === 6) this.onblind?.(e); console.warn(e); await new Promise(r => setTimeout(r, 300)); }
      await new Promise(r => setTimeout(r, 4));
    }
  }
  /** While on the spot, keep the best frame: closest to the goal, least turned, not blurred by movement. */
  consider(full, r, f1, now, speed) {
    if (this.best && now - this.best.at > 2500) this.drop(); if (!full) return; if (!r.pose || this.paused) return full.close();
    const e = this.guide.fix(r.pose), off = offBy(e, this.tol), blur = r.sharp / this.sharpest, mark = off + Math.hypot(e.yaw, e.pitch, e.roll) * 0.08 + Math.max(0, 0.75 - blur) * 4 + Math.max(0, speed - 8) * 0.06; // turning faster than 8 degrees a second smears detail
    if (off > 1.5 || (this.best && mark >= this.best.mark)) return full.close(); this.drop(); this.best = { bmp: full, off, mark, at: now, f1, live: r.pose };
  }
  drop() { this.best?.bmp.close(); this.best = null; }
  /** Green always ends in a photo: once the ring is full, or sooner for a really good frame or when the phone drifts off the spot
   *  again, the best frame is measured in detail.
   *  If the live view was wrong it is put right and the ring backs up a little; the second time a near miss is accepted. */
  async settle(now) {
    const b = this.best; if (!b || !(this.hold >= 1 || (this.hold > 0.5 && b.mark < 0.45) || (!this.state.aligned && this.hold > 0.15 && b.mark < 1.3))) return;
    this.best = null; const copy = await createImageBitmap(b.bmp), r = await vision('check', { bmp: copy, f1: b.f1 }, [copy]), off = r.pose ? offBy(r.pose, this.tol) : 9, tries = this.tries = (this.tries || 0) + 1;
    (this.checks ||= []).push({ at: Math.round(now), live: +b.off.toFixed(2), mark: +b.mark.toFixed(2), off: +off.toFixed(2), ms: Math.round(performance.now() - now), e: r.pose && Object.entries(errors(r.pose)).map(([k, v]) => k + (k.length > 1 ? v.toFixed(2) : (v * 100).toFixed(2))).join(' ') });
    if (!this.live || this.paused) return b.bmp.close();
    if (off <= 1.35 || (tries > 1 && off < 2.5)) { this.paused = true; navigator.vibrate?.([30, 40, 30]); return this.onauto?.({ ...b, off }); }
    b.bmp.close(); this.hold = 0.4; if (r.pose) this.guide.correct(r.pose, b.live);
  }
  clear() { // two overlapping pictures only confuse while they are far apart, so the ghost grows clearer on the way in
    const st = this.state, want = !st.found ? 1 : 0.35 + 0.65 * Math.exp(-Math.max(0, st.off - 4) / 6); return this.cl = (this.cl ?? 1) + (want - (this.cl ?? 1)) * 0.08; }
  edge() { // faint while far off, clear for the final approach
    const st = this.state, want = !st.found ? 0.6 : st.aligned ? 0.75 : 0.22 + 0.5 * Math.exp(-Math.max(0, st.off - 1) / 3); return this.ed = (this.ed ?? want) + (want - (this.ed ?? want)) * 0.12; }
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
    gl.uniform1i(this.g.u('mode'), on && (this.ghost === 'ghost' || blink) ? 1 : 0); gl.uniform1f(this.g.u('amt'), blink ? (performance.now() % 1000 < 500 ? 1 : 0) : this.strength * this.clear());
    gl.uniform1f(this.g.u('line'), !on ? 0 : this.ghost === 'outline' ? this.edge() : this.ghost === 'ghost' ? (this.state.aligned && this.armed ? 0.7 : 0.3) : 0);
    gl.uniformMatrix3fv(this.g.u('W'), false, this.warp(c)); gl.uniform3f(this.g.u('tint'), ...(this.state.aligned && this.armed ? [0.29, 0.89, 0.56] : [1, 0.93, 0.85])); if (this.gpx) gl.uniform2f(this.g.u('px'), ...this.gpx); this.g.draw(); this.draw(v, c);
  }
  /** Ghost placement: undoes the phone's turn, so what still looks doubled comes only from being in the wrong place. */
  warp(c) {
    const st = this.state, L1 = Math.max(c[2], c[3]), goal = this.goal, same = [1, 0, 0, 0, 1, 0, 0, 0, 1]; if (!goal || !st.found || !this.cropF) { this.Rs = null; return same; }
    const [a, b, g] = this.motion.since(this.seenAt, performance.now()) || [0, 0, 0], want = mul3([1, -g, a, g, 1, b, -a, -b, 1], st.R), R = this.Rs = this.Rs ? this.Rs.map((v, i) => v + (want[i] - v) * (this.calm ? 1 : 0.4)) : want;
    const L0 = Math.max(goal.w, goal.h), w1 = c[2] / L1 / this.cropF, h1 = c[3] / L1 / this.cropF, w0 = goal.f * L0 / goal.w, h0 = goal.f * L0 / goal.h;
    const M = mul3([w0, 0, 0.5, 0, h0, 0.5, 0, 0, 1], mul3([R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]], [w1, 0, -w1 / 2, 0, h1, -h1 / 2, 0, 0, 1])); return [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]];
  }
  draw(v, c) {
    const x = this.cx, st = this.state; x.setTransform(v.d, 0, 0, v.d, 0, 0); x.clearRect(0, 0, v.W, v.H); if (this.sideways) return;
    const F = { x: v.x + c[0] * v.s, y: v.y + c[1] * v.s, w: c[2] * v.s, h: c[3] * v.s }, mx = F.x + F.w / 2, my = F.y + F.h / 2, L = Math.max(F.w, F.h), t = this.calm ? 0.5 : performance.now() / 1000;
    x.lineCap = x.lineJoin = 'round'; const stroke = (w, col, path) => { x.beginPath(); path(); x.lineWidth = w + 3; x.strokeStyle = 'rgba(0,0,0,.38)'; x.stroke(); x.lineWidth = w; x.strokeStyle = col; x.stroke(); };
    if (!this.goal) { // first photo: thirds, to help compose it
      x.beginPath(); for (const i of [1, 2]) { x.moveTo(F.x + F.w * i / 3, F.y); x.lineTo(F.x + F.w * i / 3, F.y + F.h); x.moveTo(F.x, F.y + F.h * i / 3); x.lineTo(F.x + F.w, F.y + F.h * i / 3); } x.lineWidth = 1; x.strokeStyle = 'rgba(255,255,255,.4)'; x.stroke(); return; }
    if (!st.found || this.busy) { this.shown = null; return; }
    const now = performance.now(), ease = this.calm ? 1 : 1 - Math.exp(-(now - (this.drawn || now - 16)) / 90), S = this.shown ||= { m: target(st.errors), a: [...st.aim], roll: st.errors.roll, aimIn: 0, dockIn: 0 }; this.drawn = now;
    const g3 = this.motion.since(this.seenAt, now) || [0, 0, 0], f = this.cropF || LIVE_F, to = (o, i, v) => { o[i] += (v - o[i]) * ease; }; target(st.errors).forEach((v, i) => to(S.m, i, v)); to(S.a, 0, st.aim[0] + g3[0] * f); to(S.a, 1, st.aim[1] + g3[1] * f); to(S, 'roll', st.errors.roll + g3[2] * 57.3);
    to(S, 'aimIn', st.step === 'aim' ? 1 : 0); to(S, 'dockIn', st.step === 'aim' ? 0 : 1);
    if (S.aimIn > 0.03) { x.globalAlpha = S.aimIn; // step 1, point: one dot on the scene, one circle on the phone
      if (st.tilt) { const w = L * 0.17, a = S.roll / 57.3; stroke(4, '#fff', () => { x.moveTo(mx - w, my); x.lineTo(mx + w, my); }); stroke(5, OFF, () => { x.moveTo(mx - w * Math.cos(a), my - w * Math.sin(a)); x.lineTo(mx + w * Math.cos(a), my + w * Math.sin(a)); }); }
      else { const R = L * 0.075, r = L * 0.03, d = Math.hypot(...S.a) || 1e-6, k = Math.min(1, Math.min(F.w, F.h) * 0.44 / (d * L)), X = mx + S.a[0] * L * k, Y = my + S.a[1] * L * k, far = d * k * L; stroke(4, '#fff', () => x.arc(mx, my, R, 0, 7));
        if (far > R + r) { const ux = (X - mx) / far, uy = (Y - my) / far; stroke(4, OFF, () => { x.moveTo(mx + ux * R, my + uy * R); x.lineTo(X - ux * r, Y - uy * r); }); } x.beginPath(); x.arc(X, Y, r + 2, 0, 7); x.fillStyle = 'rgba(0,0,0,.4)'; x.fill(); x.beginPath(); x.arc(X, Y, r, 0, 7); x.fillStyle = OFF; x.fill(); } }
    if (S.dockIn > 0.03) { x.globalAlpha = S.dockIn; // step 2, slide: your phone in white, where it has to go in orange (smaller = farther ahead)
      const wide = F.w > F.h, H = L * 0.25, W = H * 0.52, on = st.aligned && this.armed, [ox, oy, sz] = S.m, pull = st.aligned ? 0.8 : 1, X = mx + ox * L * pull, Y = my + oy * L * pull, Z = 1 + (sz - 1) * pull;
      const phone = (cx, cy, k) => { const w = (wide ? H : W) * k, h = (wide ? W : H) * k; x.roundRect(cx - w / 2, cy - h / 2, w, h, W * 0.17 * k); }, col = on ? ON : OFF;
      x.beginPath(); phone(X, Y, Z); x.fillStyle = on ? 'rgba(75,227,143,.3)' : 'rgba(255,106,77,.34)'; x.fill(); if (!st.aligned) stroke(4, OFF, () => phone(X, Y, Z)); stroke(on ? 4 : 5, on ? 'rgba(255,255,255,.65)' : '#fff', () => phone(mx, my, 1));
      if (on && this.auto) { const len = 2 * (W + H); x.setLineDash([len * (this.hold || 0), len * 2]); x.beginPath(); phone(mx, my, 1); x.lineWidth = 9; x.strokeStyle = ON; x.stroke(); x.setLineDash([]); }
      if (st.key === 'z') for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const w = (wide ? H : W) * 0.47, h = (wide ? W : H) * 0.47; stroke(3, '#fff', () => { x.moveTo(mx + a * w, my + b * h); x.lineTo(X + a * w * Z, Y + b * h * Z); }); } // a tunnel to go through
      const d = Math.hypot(X - mx, Y - my); if (!st.aligned && st.key !== 'z' && d > L * 0.03) { const ux = (X - mx) / d, uy = (Y - my) / d, n = L * 0.026, ex = mx + ux * Math.max(d, n * 2.2), ey = my + uy * Math.max(d, n * 2.2); stroke(6, '#fff', () => { x.moveTo(mx, my); x.lineTo(ex, ey); x.moveTo(ex - ux * n - uy * n, ey - uy * n + ux * n); x.lineTo(ex, ey); x.lineTo(ex - ux * n + uy * n, ey - uy * n - ux * n); }); } }
    x.globalAlpha = 1;
  }
  /** Take the photo. `pick` is a frame that already passed the strict check; otherwise the best of the last moments is used,
   *  because tapping the button nudges the phone. A full-resolution still replaces it only if it matches just as well. */
  async shoot(pick) {
    this.paused = true; this.busy = true; const c = this.crop().map(Math.round), f = this.f1(c); let src = pick?.bmp, off = pick?.off;
    if (!src && this.goal && this.best && performance.now() - this.best.at < 1500) { src = this.best.bmp; this.best = null; }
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
  resume() { this.guide.reset(); this.drop(); this.busy = false; this.shown = null; this.hold = this.tries = 0; this.state = { found: false }; this.paused = false; }
  stop() { this.live = false; removeEventListener('devicemotion', this.feel); this.drop(); this.stream?.getTracks().forEach(t => t.stop()); this.video.srcObject = null; this.lock?.release?.().catch(() => {}); this.g.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
