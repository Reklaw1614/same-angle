// Keeps the whole app on the device so it opens with no connection.
// Versioned names (?v=N, set by release.sh) mean a page never mixes files from two releases.
const N = '?v=9', V = 'same-angle-' + N.slice(3), FILES = ['./', 'manifest.webmanifest', 'icon.svg', 'icon-512.png', 'icon-maskable-512.png', ...['style.css', 'app.js', 'camera.js', 'align.js', 'gl.js', 'icon.js', 'motion.js', 'guide.js', 'player.js', 'store.js', 'vision.js', 'worker.js', 'engine-api.js', 'engine.wasm'].map(f => f + N)];
addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('same-angle-') && x !== V).map(x => caches.delete(x)))).then(() => clients.claim())));
addEventListener('fetch', e => { if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return; // fresh when online, saved copy otherwise
  const page = e.request.mode === 'navigate';
  e.respondWith((page ? fetch(e.request.url, { cache: 'no-cache' }) : fetch(e.request)).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(V).then(k => k.put(e.request, c))); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || (page ? caches.match('./') : Response.error())))); });
