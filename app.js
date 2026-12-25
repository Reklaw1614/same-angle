import * as S from './store.js?v=9'; import { vision } from './vision.js?v=9'; import { CameraView, LIVE_F } from './camera.js?v=9'; import { phoneIcon } from './icon.js?v=9'; import { askMotion } from './motion.js?v=9'; import { Player, linedUp } from './player.js?v=9';
const $ = s => document.querySelector(s), view = $('#view'), esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pref = (k, v) => { try { if (v === undefined) return localStorage['sa-' + k]; localStorage['sa-' + k] = v; } catch {} };
const day = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(new Date(t).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
const ago = t => { const d = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 14 ? `${d} days ago` : `on ${day(t)}`; };
const I = { back: '<path d="M15 5l-7 7 7 7"/>', more: '<circle cx="12" cy="5" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="12" cy="19" r="1.2"/>', play: '<path d="M8 5l11 7-11 7z"/>', pause: '<path d="M8 5v14M16 5v14"/>' }, ico = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;
let urls = [], player; const url = b => { const u = URL.createObjectURL(b); urls.push(u); return u; }, clear = () => { urls.forEach(URL.revokeObjectURL); urls = []; player?.destroy(); player = null; };
let tt; const toast = (m, ms = 3800) => { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(tt); if (ms) tt = setTimeout(() => t.hidden = true, ms); };
const ask = (text, { input, yes = 'OK' } = {}) => new Promise(ok => { const d = $('#ask'), i = $('#askInput'); $('#askText').textContent = text; i.hidden = input === undefined; i.value = input || ''; $('#askYes').textContent = yes; d.returnValue = ''; d.showModal(); if (input !== undefined) i.select(); d.onclose = () => ok(d.returnValue === 'yes' ? (input === undefined ? true : i.value.trim()) : null); });
$('#askInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#askYes').click(); } };
const go = h => { location.hash = h; };
const fail = (what, e) => { console.error(what, e); toast(e?.name === 'QuotaExceededError' ? 'This device is out of storage for the browser. Save some photos out, then delete them here.' : `${what}: ${e?.message || e}`, 7000); };

// ---- home ----
async function home() {
  const all = await S.allSeries(), rows = await Promise.all(all.map(async s => { const p = await S.photosOf(s.id); return { s, p, last: p.at(-1) }; }));
  view.innerHTML = `<header class="hero"><div><h1>Same Angle</h1><p>${all.length ? 'Pick up where you left off. The camera guides you back to the same spot.' : 'Take one photo now. Next time, the camera guides you back to the exact same spot.'}</p>${all.length ? '<div style="height:26px"></div>' : HERO}</div></header>
  <div class="wrap">${rows.length ? `<div class="cards">${rows.map(({ s, p, last }) => `<div class="card"><button data-go="s-${s.id}">${last ? `<img alt="" src="${url(last.thumb)}">` : ''}<div><h2>${esc(s.name)}</h2><span>${p.length} photo${p.length === 1 ? '' : 's'}${last ? `, last ${ago(last.time)}` : ''}</span></div></button><button class="go" data-cam="${s.id}">${last ? 'Line up the next photo' : 'Take the first photo'}</button></div>`).join('')}</div>` : ''}
  <div class="actions"><button class="go" id="new">Start a new time lapse</button><button class="quiet" id="from">Continue from my photos</button>${S.canFolder() ? '<button class="quiet" id="folder">Open a time-lapse folder</button>' : ''}</div>
  ${installCard(all.length)}
  <p class="note">Photos stay on this device and are never uploaded. If this page ever forgets a series, choose “Continue from my photos” and pick any earlier shot to match.</p></div>`;
  for (const b of view.querySelectorAll('[data-cam]')) b.onclick = async () => { const s = await S.getSeries(b.dataset.cam); if (s.folder) await S.folderOk(s.folder, true); openCam(s); };
  if ($('#install')) $('#install').onclick = async () => { const e = installEvent; installEvent = null; await e.prompt(); home(); };
  $('#new').onclick = async () => { const s = await create(); openCam(s); };
  $('#from').onclick = () => pick(async files => { const s = await create(); await add(s, files); go('s-' + s.id); });
  if ($('#folder')) $('#folder').onclick = openFolder;
}
// Installing keeps photos safest. iPhones can clear a website's data after a week away, and a Home Screen app keeps
// its own separate storage there, so it has to be added before the first photo.
let installEvent; addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; if (!location.hash && !live) route(); });
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const installCard = started => installed() ? '' : ios ? `<section class="keep"><h2>${started ? 'Save your photos out' : 'Add it to your Home Screen first'}</h2><p style="margin-bottom:0">${started ? 'iPhones can clear a website’s photos after about a week away. Open each time lapse and use “Save all originals”. To avoid this, add Same Angle to your Home Screen and continue there from those photos.' : 'Tap Share, then “Add to Home Screen”, and open it from there. iPhones can clear a website’s photos after about a week away.'}</p></section>` : installEvent ? '<section class="keep"><h2>Keep it on your phone</h2><p>Works with no connection, and your photos are less likely to be cleared.</p><button class="go" id="install">Install Same Angle</button></section>' : '';
const HERO = `<svg viewBox="0 0 430 250" aria-hidden="true"><path d="M0 214h430v36H0z" fill="#0f2c1f"/><path d="M168 150h94l-13 70h-68z" fill="#e9d9b8"/><path d="M160 138h110v20H160z" fill="#f7ecd3"/><path d="M249 158l-9 62h9l13-62z" fill="#cbb78f"/><path d="M211 140c-3-34 1-52 3-78" stroke="#7fc06c" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M206 140c-20-18-48-26-62-58 34 4 58 22 66 58z" fill="#5aa552"/><path d="M220 140c8-28 30-46 66-48-10 26-34 44-60 48z" fill="#4a9348"/><g fill="#e2402d"><path d="M214 62c-30-2-46-18-46-40 22 0 40 12 46 40z"/><path d="M214 62c30-2 46-18 46-40-22 0-40 12-46 40z"/><path d="M214 64c-14-22-12-44 0-58 12 14 14 36 0 58z" fill="#f4604b"/></g><g fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M96 40V14h30M304 14h30v26M334 206v26h-30M126 232H96v-26"/></g><path d="M112 34l196-14 12 190-198 12z" fill="none" stroke="#ff6a4d" stroke-width="3.5"/><path d="M352 100l22 22-22 22M374 100l22 22-22 22" fill="none" stroke="#ff6a4d" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
async function create(name) { const n = (await S.allSeries()).length + 1, s = { id: S.uid(), name: name || `Time lapse ${n}`, created: Date.now(), touched: Date.now(), goal: null }; await S.putSeries(s); return s; }

// ---- adding photos ----
const input = $('#files'); let picked; input.onchange = () => { const f = [...input.files]; input.value = ''; if (f.length) picked(f).catch(e => fail('Could not add the photos', e)); };
const pick = cb => { picked = cb; input.click(); };
const small = async (src, L, w, h) => { const k = Math.min(1, L / Math.max(w, h)); return createImageBitmap(src, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' }); };
async function thumb(b) { const c = new OffscreenCanvas(b.width, b.height); c.getContext('2d').drawImage(b, 0, 0); return c.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); }
async function pose(goal, p) { const [a, b] = await Promise.all([goal, p].map(async q => small(await S.fileOf(q.id), 1280, q.w, q.h))); return (await vision('pair', { a, b, fa: goal.f, fb: p.f }, [a, b])).pose; }
const brief = p => p && { sim: p.sim, R: p.R, t: p.t, inliers: p.inliers, H: p.H, left: p.left };
async function savePhoto(s, { file, w, h, f, time, name }) {
  const goal = s.goal && (await S.photosOf(s.id)).find(p => p.id === s.goal), t = await small(file, 520, w, h), p = { id: S.uid(), series: s.id, time, name: '', w, h, f, thumb: await thumb(t), sim: null, pose: null }; t.close();
  p.name = name || `${S.stamp(time)}.jpg`; const names = new Set((await S.photosOf(s.id)).map(q => q.name)); for (let i = 2; names.has(p.name); i++) p.name = `${S.stamp(time)}-${i}.jpg`;
  await S.putPhoto(p, file); if (!goal) { s.goal = p.id; p.sim = [1, 0, 0, 0]; } else { p.pose = brief(await pose(goal, p)); p.sim = p.pose?.sim || null; }
  await S.putPhoto(p); s.touched = Date.now(); await S.putSeries(s); S.persist(); sync(s); return p;
}
async function add(s, files, index, keepNames) { // keepNames: the files already live in the linked folder under these names
  const list = []; let bad = 0; for (const f of files) list.push({ f, ...(await S.facts(f)) }); list.sort((a, b) => a.time - b.time); const want = index?.goal; if (want) list.sort((a, b) => (b.f.name === want) - (a.f.name === want));
  for (const [i, { f, time, f35 }] of list.entries()) { if (list.length > 1) toast(`Adding photo ${i + 1} of ${list.length}`, 0);
    try { const b = await createImageBitmap(f), { width: w, height: h } = b; b.close(); const known = index?.photos?.find(p => p.name === f.name);
      let file = f; if (!/jpe?g/i.test(f.type)) { const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(await createImageBitmap(f), 0, 0); file = await c.convertToBlob({ type: 'image/jpeg', quality: 0.94 }); }
      await savePhoto(s, { file: new Blob([await file.arrayBuffer()], { type: 'image/jpeg' }), w, h, name: keepNames && file === f ? f.name : '', time: known?.time || time, f: known?.f || (f35 >= 18 && f35 <= 60 ? f35 / 34.6 : LIVE_F) }); } catch (e) { bad++; console.warn('skipped', f.name, e); } }
  const ps = await S.photosOf(s.id); if (!ps.length) { await S.dropSeries(s.id); throw new Error('the browser could not open them. Use JPEG, PNG or WebP'); }
  if (ps.length && !ps.some(p => p.id === s.goal)) { s.goal = ps[0].id; await S.putSeries(s); }
  toast(bad ? `${bad} photo${bad > 1 ? 's' : ''} could not be opened and ${bad > 1 ? 'were' : 'was'} skipped.` : list.length > 1 ? `${list.length} photos added.` : 'Photo added. New shots will match it.');
}
async function setGoal(s, p) { toast('Lining every photo up with this one', 0); s.goal = p.id; await S.putSeries(s); for (const q of await S.photosOf(s.id)) { if (q.id === p.id) { q.pose = null; q.sim = [1, 0, 0, 0]; } else { q.pose = brief(await pose(p, q)); q.sim = q.pose?.sim || null; } await S.putPhoto(q); } sync(s); toast('New photos will match this one.'); }

// Photos measured by an older version lack the full correction: measure them once more.
async function upgrade(ps, goal) { const old = ps.filter(p => p !== goal && p.pose && !p.pose.H); for (const [i, p] of old.entries()) { toast(`Improving how your photos line up, ${i + 1} of ${old.length}`, 0); const q = brief(await pose(goal, p)); if (q) { p.pose = q; p.sim = q.sim; } else p.pose.H = null; await S.putPhoto(p); if (i === old.length - 1) toast('Your photos now line up better.'); } }

// ---- folder ----
async function sync(s, askFirst) { if (!s.folder) return; try { if (!await S.folderOk(s.folder, askFirst)) return false; await S.toFolder(s, await S.photosOf(s.id)); return true; } catch (e) { fail('Could not write to the folder', e); return false; } }
async function openFolder() { try { const dir = await S.pickFolder(), { files, index } = await S.readFolder(dir); if (!files.length) return toast('No photos in that folder.');
  const old = index?.id && await S.getSeries(index.id); if (old) { old.folder = dir; await S.putSeries(old); const have = new Set((await S.photosOf(old.id)).map(p => p.name)), extra = files.filter(f => !have.has(f.name)); if (extra.length) await add(old, extra, index, true); else toast('This time lapse is up to date.'); return go('s-' + old.id); }
  const s = await create(index?.name || dir.name); if (index?.id) { await S.dropSeries(s.id); s.id = index.id; } await add(s, files, index, true); s.folder = dir; await S.putSeries(s); go('s-' + s.id); } catch (e) { if (e.name !== 'AbortError') fail('Could not open the folder', e); } }
async function linkFolder(s) { try { s.folder = await S.pickFolder(); await S.putSeries(s); if (await sync(s, true)) toast(`Saved to “${s.folder.name}”. New photos go there too.`); series(s.id); } catch (e) { if (e.name !== 'AbortError') fail('Could not use that folder', e); } }
async function saveOut(files) { // share sheet on phones, plain download elsewhere
  const fs = files.map(f => new File([f.blob], f.name, { type: f.blob.type })); if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: fs })) { try { await navigator.share({ files: fs }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  for (const f of files) { const a = document.createElement('a'); a.href = URL.createObjectURL(f.blob); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); await new Promise(r => setTimeout(r, 250)); }
}

// ---- series ----
async function series(id) {
  const s = await S.getSeries(id); if (!s) return go(''); const ps = await S.photosOf(id), goal = ps.find(p => p.id === s.goal) || ps[0], linked = s.folder && await S.folderOk(s.folder);
  if (goal) await upgrade(ps, goal).catch(e => console.warn('correction not updated', e));
  clear(); view.innerHTML = `<div class="bar"><button class="icon" id="back" aria-label="All time lapses">${ico('back')}</button><h2>${esc(s.name)}</h2><button class="quiet" id="rename">Rename</button></div>
  ${ps.length ? '<div class="stage"><canvas id="screen" width="${goal.w}" height="${goal.h}"></canvas></div>' : ''}<div class="wrap" style="padding-top:0">
  ${ps.length > 1 ? `<div class="play"><button class="icon" id="pp" aria-label="Play">${ico('play')}</button><input type="range" id="seek" min="0" max="${ps.length - 1}" step="0.01" value="0" aria-label="Position"></div>
  <div class="opts"><label><input type="checkbox" id="al" checked>Line photos up</label><label for="sp">Speed</label><input type="range" id="sp" min="0.5" max="12" step="0.5" value="${pref('speed') || 2}" style="width:130px"><button class="quiet" id="vid">Save video</button></div>` : '<div style="height:18px"></div>'}
  <div class="actions"><button class="go" id="next">${ps.length ? 'Take the next photo' : 'Take the first photo'}</button><button class="quiet" id="more">Add photos from this device</button></div>
  ${ps.length ? `<p class="note">New photos match the one outlined in red.${ps.length > 1 ? ' Tap any photo to compare it or to match that one instead.' : ''}</p><div class="strip">${ps.map(p => `<button data-go="p-${p.id}" class="${p === goal ? 'goal' : ''}">${p === goal ? '<em>Match</em>' : p.sim ? '' : '<em class="warn">Too different</em>'}<img alt="Photo from ${esc(new Date(p.time).toLocaleString())}" src="${url(p.thumb)}" loading="lazy"><small>${day(p.time)}</small></button>`).join('')}</div>
  <section class="keep"><h2>Keep it safe</h2><p>${s.folder ? (linked ? `Every photo is also a file in “${esc(s.folder.name)}”.` : `This page needs your OK again to save into “${esc(s.folder.name)}”.`) : 'These photos live in this browser. Clearing its data would remove them, so keep a copy as normal files.'}</p><div class="actions">${s.folder && !linked ? '<button class="quiet" id="relink">Allow the folder again</button>' : ''}${S.canFolder() ? `<button class="quiet" id="link">${s.folder ? 'Use a different folder' : 'Save into a folder'}</button>` : ''}${ps.length > 1 ? '<button class="quiet" id="outAl">Save lined-up copies</button>' : ''}<button class="quiet" id="out">Save all ${ps.length > 1 ? 'originals' : 'photos'}</button><button class="quiet danger" id="del">Delete this time lapse</button></div></section>` : ''}</div>`;
  $('#back').onclick = () => go(''); $('#next').onclick = async () => { if (s.folder) await S.folderOk(s.folder, true); openCam(s); }; $('#more').onclick = () => pick(async f => { await add(s, f); series(id); });
  $('#rename').onclick = async () => { const n = await ask('Name this time lapse', { input: s.name, yes: 'Save' }); if (n) { s.name = n; await S.putSeries(s); sync(s); series(id); } };
  if (!ps.length) return; $('#relink') && ($('#relink').onclick = async () => { if (await sync(s, true)) series(id); }); $('#link') && ($('#link').onclick = () => linkFolder(s));
  $('#out').onclick = async () => saveOut(await Promise.all(ps.map(async p => ({ name: p.name, blob: await S.fileOf(p.id) }))));
  if ($('#outAl')) $('#outAl').onclick = async () => { try { const f = await Player.copies(ps, goal, (i, n) => toast(`Lining up photo ${i} of ${n}`, 0)); $('#toast').hidden = true; await saveOut(f); } catch (e) { fail('Could not save the copies', e); } };
  $('#del').onclick = async () => { if (await ask(`Delete “${s.name}” and its ${ps.length} photo${ps.length > 1 ? 's' : ''} from this browser? ${s.folder ? 'Files in your folder stay.' : 'This cannot be undone.'}`, { yes: 'Delete' })) { await S.dropSeries(id); go(''); } };
  try { player = new Player($('#screen')); } catch (e) { return fail('Playback is unavailable', e); } const pl = player; await pl.set(ps, goal); if (ps.length < 2 || pl !== player) return;
  const seek = $('#seek'), pp = $('#pp'); pl.speed = +$('#sp').value; pl.onpos = v => seek.value = v; pl.onplay = on => { pp.innerHTML = ico(on ? 'pause' : 'play'); pp.setAttribute('aria-label', on ? 'Pause' : 'Play'); };
  pp.onclick = () => pl.playing ? pl.pause() : pl.play(); seek.oninput = () => { pl.pause(); pl.show(+seek.value); }; $('#sp').oninput = e => { pl.speed = +e.target.value; pref('speed', pl.speed); }; $('#al').onchange = e => { pl.aligned = e.target.checked; if (!pl.playing) pl.show(pl.pos); };
  $('#vid').onclick = async e => { e.target.disabled = true; toast('Recording the time lapse', 0); try { const b = await pl.record(); $('#toast').hidden = true; await saveOut([{ name: `${s.name.replace(/[^\w -]+/g, '') || 'time-lapse'}.${b.type.includes('mp4') ? 'mp4' : 'webm'}`, blob: b }]); } catch (x) { fail('Could not make the video', x); } e.target.disabled = false; };
}

// ---- one photo ----
const compare = (a, b, w, h) => `<div class="cmp" id="cmp" style="aspect-ratio:${w}/${h};width:min(100%,calc(62vh*${w / h}))"><img alt="The photo being matched" src="${a}"><img alt="This photo" src="${b}"><i></i><span style="left:10px">Match</span><span style="right:10px">This one</span></div><div class="wrap" style="padding-top:8px"><input type="range" id="cmpk" min="0" max="100" value="50" aria-label="Compare the two photos"></div>`;
const wireCmp = () => { const c = $('#cmp'), k = $('#cmpk'); if (!c) return; const set = v => { v = Math.max(0, Math.min(100, v)); c.style.setProperty('--k', v + '%'); k.value = v; }; k.oninput = () => set(+k.value); c.onpointerdown = c.onpointermove = e => { if (e.buttons) set((e.clientX - c.getBoundingClientRect().left) / c.clientWidth * 100); }; };
const score = p => { if (!p.pose) return '<p class="note">This photo looks too different from the match for its position to be measured.</p>'; const { R, t } = p.pose, ang = Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) * 57.2958, pc = v => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%'; return `<div class="score"><div><b>${pc(Math.hypot(t[0], t[1]))}</b>off to the side</div><div><b>${pc(Math.abs(t[2]))}</b>${t[2] > 0 ? 'too far' : 'too close'}</div><div><b>${ang.toFixed(1)}°</b>turned</div></div><p class="note" style="margin:0 0 18px">How far the phone was from the first spot, as a share of the distance to your subject. The leftover tilt and shift are corrected in the time lapse.</p>`; };
async function photo(id, fresh) {
  let s, p, ps; for (const q of await S.allSeries()) { ps = await S.photosOf(q.id); p = ps.find(x => x.id === id); if (p) { s = q; break; } } if (!p) return go(''); const goal = ps.find(x => x.id === s.goal), isGoal = goal?.id === p.id;
  const file = await S.fileOf(id), pair = goal && !isGoal ? await linedUp(goal, p).catch(e => (console.warn('comparison not lined up', e), [])) : null, a = pair && (pair[0] ? 'data:,' : url(await S.fileOf(goal.id))); view.innerHTML = `<div class="bar"><button class="icon" id="back" aria-label="Back">${ico('back')}</button><h2>${fresh ? (isGoal ? 'First photo saved' : 'Saved') : esc(new Date(p.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</h2></div>
  <div class="stage">${a ? compare(a, pair[1] ? 'data:,' : url(file), goal.w, goal.h).split('<div class="wrap"')[0] : `<img alt="Photo" src="${url(file)}">`}</div><div class="wrap" style="padding-top:8px">${a ? '<input type="range" id="cmpk" min="0" max="100" value="50" aria-label="Compare the two photos">' + score(p) : `<p class="note" style="margin-bottom:18px">${fresh ? 'Come back tomorrow, next week, any time. Open this time lapse and the camera will guide you to this same spot.' : 'New photos match this one.'}</p>`}
  <div class="actions">${fresh ? `<button class="go" id="done">Done</button><button class="quiet" id="retake">Retake</button>` : ''}${isGoal ? '' : '<button class="quiet" id="goal">Match this photo from now on</button>'}<button class="quiet" id="one">Save this photo</button>${fresh ? '' : '<button class="quiet danger" id="rm">Delete photo</button>'}</div></div>`;
  if (pair?.length) [...view.querySelectorAll('#cmp img')].forEach((im, i) => { pair[i].setAttribute('role', 'img'); pair[i].setAttribute('aria-label', im.alt); im.replaceWith(pair[i]); });
  wireCmp(); $('#back').onclick = () => go('s-' + s.id); if (fresh) { $('#done').onclick = () => go('s-' + s.id); $('#retake').onclick = async () => { await remove(s, p); openCam(await S.getSeries(s.id)); }; }
  if ($('#goal')) $('#goal').onclick = async () => { try { await setGoal(s, p); go('s-' + s.id); } catch (e) { fail('Could not change the match', e); } }; $('#one').onclick = () => saveOut([{ name: p.name, blob: file }]);
  if ($('#rm')) $('#rm').onclick = async () => { if (await ask('Delete this photo from this browser?', { yes: 'Delete' })) { await remove(s, p); go('s-' + s.id); } };
}
async function remove(s, p) { await S.dropPhoto(p.id); if (s.folder && await S.folderOk(s.folder)) await s.folder.removeEntry(p.name).catch(() => {}); const left = await S.photosOf(s.id); if (s.goal === p.id) { s.goal = null; await S.putSeries(s); if (left[0]) await setGoal(s, left[0]); } }

// ---- camera ----
const cam = $('#cam'); let live, camSeries, camReturn;
const seg = (el, opts, get, set) => { el.innerHTML = opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${v === get()}">${l}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v); for (const x of el.children) x.setAttribute('aria-pressed', x === b); }; };
// Put the goal photo into the live view: ghost, peek thumbnail, and the features the guidance compares with.
async function showGoal(goal, ps) { const file = await S.fileOf(goal.id); $('#peek img').src = $('#peekBig img').src = url(goal.w * goal.h > 6e6 ? await thumb(await small(file, 1600, goal.w, goal.h)) : file); const bitmap = await small(file, 1024, goal.w, goal.h), fine = await small(file, 1280, goal.w, goal.h), last = ps.at(-1);
      const newest = last.id !== goal.id && last.pose ? { bitmap: await small(await S.fileOf(last.id), 1280, last.w, last.h), f: last.f, pose: { R: last.pose.R, t: last.pose.t } } : null; await live.setGoal({ bitmap, fine, w: goal.w, h: goal.h, f: goal.f }, newest); if (live.features < 60) toast('The photo to match has little detail, so guidance may struggle.'); chrome2(); }
const chrome2 = () => { const on = !!live?.goal; for (const id of ['#peek', '#camMore']) $(id).style.visibility = on ? '' : 'hidden'; $('#fade').hidden = !on || live.ghost !== 'ghost'; };
$('#fadeK').oninput = e => { if (live) live.strength = e.target.value / 100; pref('fade', e.target.value); };
async function openCam(s) {
  if (live) return; clear(); camSeries = s; camReturn = location.hash; const ps = await S.photosOf(s.id), goal = ps.find(p => p.id === s.goal);
  cam.hidden = false; $('#toast').hidden = true; $('#opts').hidden = true; if (goal && matchMedia('(pointer:coarse)').matches) screen.orientation?.lock?.(goal.w > goal.h ? 'landscape' : 'portrait').catch(() => {}); // only allowed once installed
  $('#peekBig').hidden = true; $('#hold').style.strokeDasharray = '0 100'; tell('Starting camera'); history.pushState({ cam: 1 }, '');
  try { live = new CameraView({ gl: $('#gl').replaceWithNew(), hud: $('#hud'), video: $('#video') }); } catch (e) { closeCam(); return fail('The camera view cannot start', e); }
  live.ghost = pref('ghost2') || 'ghost'; live.strength = (pref('fade') ?? 50) / 100; $('#fadeK').value = live.strength * 100; live.tol = pref('tol') || 'normal'; live.auto = $('#auto').checked = pref('auto') !== '0'; self.sameAngle = live;
  seg($('#ghost'), [['ghost', 'Ghost'], ['outline', 'Outline'], ['blink', 'Blink'], ['off', 'Off']], () => live.ghost, v => { live.ghost = v; pref('ghost2', v); chrome2(); }); seg($('#tol'), [['easy', 'Easy'], ['normal', 'Normal'], ['exact', 'Exact']], () => live.tol, v => { live.tol = v; pref('tol', v); });
  live.onauto = shoot; live.onblind = () => toast('Directions are not working in this browser. You can still line up by the ghost.', 8000); live.onlost = () => { closeCam(); toast('The camera stopped. Open it again to continue.'); }; live.onstate = (st, q) => { show(st); if (!$('#opts').hidden) $('#diag').textContent = `${q.fps.toFixed(0)} checks a second, ${q.ms.toFixed(0)} ms each, ${q.inliers} points matched, motion sensor ${live.motion.best ? 'on' : live.motion.alive ? 'learning' : 'not available'}`; };
  chrome2(); try { if (goal) await showGoal(goal, ps);
    await live?.start(); if (!goal) tell('Frame your first photo', 'Leave room around it to grow'); else show({ found: false });
  } catch (e) { const why = { NotAllowedError: 'Camera access is off for this page. Allow it in the browser’s site settings, then try again.', NotFoundError: 'No camera was found on this device.', NotReadableError: 'Another app is using the camera. Close it and try again.', NoCamera: isSecureContext ? 'This built-in browser cannot use the camera. Open the page in Chrome or Safari instead.' : 'The camera only works on a secure page (https).' }[e.name]; closeCam(); why ? toast(why, 8000) : fail('The camera could not start', e); }
}
let told = ''; const tell = (a, b = '', on = false, icon = '', sign = 1) => { const k = a + b + on + icon + sign; if (k === told) return; told = k; $('#say b').textContent = a; $('#say span').textContent = b; $('#say').classList.toggle('on', on); const h = $('#how'); h.toggleAttribute('hidden', !icon); if (h.dataset.k !== icon + sign) { h.dataset.k = icon + sign; h.setAttribute('class', icon); h.innerHTML = icon ? phoneIcon(icon, sign) : ''; h.style.setProperty('--s', sign); } };
function show(st) { if (!live || live.busy) return; if (live.sideways) { live.turned ||= Date.now(); return tell('Turn your phone', Date.now() - live.turned > 5000 ? 'If this stays, switch on auto-rotate' : live.goal.w > live.goal.h ? 'The photo is wide' : 'The photo is tall'); } live.turned = 0; if (!st.found) tell('Point at the same scene', 'Looking for your photo'); else if (st.aligned && !live.armed) tell('Photo saved', 'Move away to try lining up');
  else if (st.aligned) tell('Hold still', live.auto ? 'Taking the photo' : 'Lined up, tap the button', true);
  else if (st.step === 'aim') tell(st.say, st.tilt ? 'Level the two lines' : 'Bring the dot into the circle', false, st.icon, st.sign);
  else { if (live.motion.alive && live.motion.speed > 18) live.turning = Date.now(); tell(st.say, Date.now() - (live.turning || 0) < 2500 ? 'Slide it, don’t turn it' : 'Match the orange shape', false, st.icon, st.sign); }
  $('#hold').style.strokeDasharray = `${st.found && live.armed && live.auto ? (live.hold || 0) * 100 : 0} 100`; }
setInterval(() => { if (live?.sideways) show(live.state); }, 400);
function closeCam(nav = true) { live?.stop(); live = null; cam.hidden = true; screen.orientation?.unlock?.(); told = ''; if (nav && history.state?.cam) history.back(); else route(); }
async function shoot(pick) { if (!live || live.busy) return; live.busy = true; const f = $('#flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); tell('Saving', '', true);
  try { const time = Date.now(), shot = await live.shoot(pick), p = await savePhoto(camSeries, { ...shot, time });
    if (!live.goal) { // first photo: stay in the camera and start guiding straight away
      await showGoal(p, [p]); live.armed = false; live.busy = false; live.resume(); told = ''; return toast('First photo saved. Move away, then follow the orange shape back.', 6000); }
    fresh = p.id; live.stop(); live = null; cam.hidden = true; screen.orientation?.unlock?.(); told = ''; history.replaceState(null, '', '#p-' + p.id); route(); } catch (e) { fail('The photo was not saved', e); if (live) { live.busy = false; live.resume(); told = ''; } } }
HTMLCanvasElement.prototype.replaceWithNew = function () { const c = this.cloneNode(); this.replaceWith(c); return c; }; // a lost WebGL context cannot be reused
$('#shutter').onclick = () => { live && (live.paused = true); shoot(); }; $('#camClose').onclick = () => closeCam(); $('#camMore').onclick = e => { const o = $('#opts'); o.hidden = !o.hidden; $('#camMore').setAttribute('aria-expanded', !o.hidden); };
$('#gl').parentElement.addEventListener('pointerdown', e => { if (!e.target.closest('#opts,#camMore')) $('#opts').hidden = true; }); $('#auto').onchange = e => { live.auto = e.target.checked; pref('auto', e.target.checked ? '1' : '0'); };
const pk = $('#peek'); pk.onpointerdown = () => $('#peekBig').hidden = false; for (const e of ['pointerup', 'pointercancel', 'pointerleave']) pk.addEventListener(e, () => $('#peekBig').hidden = true); pk.oncontextmenu = e => e.preventDefault();
document.addEventListener('visibilitychange', () => { if (document.hidden && live && !live.busy) closeCam(); });

// ---- routing ----
let fresh = null; view.addEventListener('click', e => { if (e.target.closest('#new,#next,#retake,[data-cam]')) askMotion(); }, true); view.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
async function route() { if (live) { live.stop(); live = null; cam.hidden = true; } clear(); scrollTo(0, 0); const h = location.hash.slice(1), f = fresh; fresh = null; try { if (h.startsWith('s-')) await series(h.slice(2)); else if (h.startsWith('p-')) await photo(h.slice(2), f === h.slice(2)); else await home(); } catch (e) { fail('Could not open that', e); view.innerHTML ||= '<div class="wrap"><p>Same Angle could not read its saved photos in this browser. If this is a private window, open it in a normal one.</p></div>'; } }
addEventListener('popstate', route); addEventListener('hashchange', () => {}); route();
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(e => console.warn('offline copy unavailable', e));
