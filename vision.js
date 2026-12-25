// Promise wrapper around the vision worker.
let w, next = 1; const wait = new Map();
export function vision(job, args = {}, transfer = []) {
  if (!w) { w = new Worker(new URL('./worker.js?v=7', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { const p = wait.get(data.id); wait.delete(data.id); data.err ? p.no(new Error(data.err)) : p.ok(data.ok); };
    w.onerror = e => { for (const p of wait.values()) p.no(new Error(e.message || 'vision worker failed')); wait.clear(); }; }
  return new Promise((ok, no) => { const id = next++; wait.set(id, { ok, no }); w.postMessage({ id, job, args }, transfer); });
}
