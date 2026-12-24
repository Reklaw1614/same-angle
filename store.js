// Everything stays on this device: IndexedDB, plus an optional real folder of JPEGs per series.
let dbp;
const open = () => dbp ||= new Promise((ok, no) => { const r = indexedDB.open('same-angle', 1);
  r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('series', { keyPath: 'id' }); d.createObjectStore('photos', { keyPath: 'id' }).createIndex('series', 'series'); d.createObjectStore('files'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (stores, mode, fn) => { const d = await open(); return new Promise((ok, no) => { const t = d.transaction(stores, mode); const r = fn(t); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error || new Error('Storage failed')); }); };
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const allSeries = async () => (await tx('series', 'readonly', t => t.objectStore('series').getAll())).sort((a, b) => b.touched - a.touched);
export const getSeries = id => tx('series', 'readonly', t => t.objectStore('series').get(id));
export const putSeries = s => tx('series', 'readwrite', t => t.objectStore('series').put(s));
// Images are stored as raw bytes: Safari refuses Blobs in some modes. unpack() still accepts Blobs saved by older versions.
const pack = async b => b instanceof Blob ? { type: b.type || 'image/jpeg', bytes: await b.arrayBuffer() } : b, unpack = x => x?.bytes ? new Blob([x.bytes], { type: x.type }) : x;
export const photosOf = async id => (await tx('photos', 'readonly', t => t.objectStore('photos').index('series').getAll(id))).map(p => ({ ...p, thumb: unpack(p.thumb) })).sort((a, b) => a.time - b.time);
export const putPhoto = async (p, file) => { const row = { ...p, thumb: await pack(p.thumb) }, f = file && await pack(file); return tx(['photos', 'files'], 'readwrite', t => { t.objectStore('photos').put(row); if (f) t.objectStore('files').put(f, p.id); }); };
export const fileOf = async id => unpack(await tx('files', 'readonly', t => t.objectStore('files').get(id)));
export const dropPhoto = id => tx(['photos', 'files'], 'readwrite', t => { t.objectStore('photos').delete(id); t.objectStore('files').delete(id); });
export async function dropSeries(id) { const ps = await photosOf(id); await tx(['series', 'photos', 'files'], 'readwrite', t => { t.objectStore('series').delete(id); for (const p of ps) { t.objectStore('photos').delete(p.id); t.objectStore('files').delete(p.id); } }); }
export const persist = () => navigator.storage?.persist?.().catch(() => false);

// ---- linked folder ----
export const canFolder = () => 'showDirectoryPicker' in self;
const pad = n => String(n).padStart(2, '0');
export const stamp = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };
export const pickFolder = () => showDirectoryPicker({ id: 'same-angle', mode: 'readwrite', startIn: 'pictures' });
export async function folderOk(h, ask) { if (!h) return false; const o = { mode: 'readwrite' }; try { return (await h.queryPermission(o)) === 'granted' || (ask && (await h.requestPermission(o)) === 'granted'); } catch { return false; } }
const write = async (dir, name, data) => { const f = await dir.getFileHandle(name, { create: true }), s = await f.createWritable(); await s.write(data); await s.close(); };
export async function toFolder(series, photos) { // writes any missing photos and the series.json index
  const dir = series.folder, have = new Set(); for await (const n of dir.keys()) have.add(n);
  for (const p of photos) if (!have.has(p.name)) await write(dir, p.name, await fileOf(p.id));
  const goal = photos.find(p => p.id === series.goal);
  await write(dir, 'series.json', JSON.stringify({ app: 'Same Angle', id: series.id, name: series.name, goal: goal?.name, photos: photos.map(({ name, time, f }) => ({ name, time, f })) }, null, 1));
}
export async function readFolder(dir) { const files = []; let index = null;
  for await (const [n, h] of dir.entries()) { if (h.kind !== 'file') continue; if (n === 'series.json') { try { index = JSON.parse(await (await h.getFile()).text()); } catch {} } else if (/\.(jpe?g|png|webp|avif)$/i.test(n)) files.push(await h.getFile()); }
  return { files, index }; }

// ---- photo facts ----
/** Capture time and 35mm-equivalent focal length from JPEG EXIF, falling back to the file name, then the file date. */
export async function facts(file) {
  let time = 0, f35 = 0; const m = /(20\d\d)[-_]?(\d\d)[-_]?(\d\d)[-_ T]?(\d\d)?[-_.:]?(\d\d)?[-_.:]?(\d\d)?/.exec(file.name || '');
  try { const v = new DataView(await file.slice(0, 262144).arrayBuffer());
    if (v.getUint16(0) === 0xffd8) for (let o = 2; o + 4 < v.byteLength;) { const mk = v.getUint16(o), len = v.getUint16(o + 2);
      if (mk === 0xffe1 && v.getUint32(o + 4) === 0x45786966) { const b = o + 10, le = v.getUint16(b) === 0x4949, u16 = p => v.getUint16(b + p, le), u32 = p => v.getUint32(b + p, le);
        const dir = (p, cb) => { for (let i = 0, n = u16(p); i < n; i++) cb(u16(p + 2 + i * 12), p + 10 + i * 12); };
        dir(u32(4), (tag, at) => { if (tag === 0x8769) dir(u32(at), (t2, a2) => { if (t2 === 0xa405) f35 = u16(a2); if (t2 === 0x9003) { let s = ''; for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(b + u32(a2) + i)); const [d, h] = s.split(' '); time = +new Date(d.replace(/:/g, '-') + 'T' + h) || 0; } }); }); break; }
      if ((mk & 0xff00) !== 0xff00 || mk === 0xffda) break; o += 2 + len; } } catch {}
  if (!time && m) time = +new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0)) || 0;
  return { time: time || file.lastModified || Date.now(), f35 };
}
