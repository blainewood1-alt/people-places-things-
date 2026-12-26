// Keeps the app and the last data it saw available without a signal.
const SHELL = 'larder-shell-v2', DATA = 'larder-data';
const FILES = ['/', '/app.css', '/app.js', '/lib.js', '/shared/ingredients.js', '/shared/cookware.js', '/manifest.webmanifest', '/fonts/bricolage.woff2', '/fonts/figtree.woff2', '/icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => ![SHELL, DATA].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.origin === location.origin && u.pathname === '/share') return e.respondWith(receive(e.request));
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/images/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(DATA).then((c) => c.put(e.request, copy))); } return r; })));
    return;
  }
  const isState = u.pathname === '/api/state';
  if (!isState && (u.pathname.startsWith('/api/') || u.pathname.startsWith('/mcp'))) return;
  const key = e.request.mode === 'navigate' ? '/' : u.pathname;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(isState ? DATA : SHELL).then((c) => c.put(key, copy))); }
    return r;
  }).catch(async (err) => {
    const hit = await caches.match(key);
    if (!hit) throw err;
    if (!isState) return hit;
    const h = new Headers(hit.headers); h.set('X-Larder-Offline', '1');
    return new Response(hit.body, { status: 200, headers: h });
  }));
});

// Something shared to Larder from another app's share menu.
const go = (q) => Response.redirect('/?' + new URLSearchParams(q), 303);
const base64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
async function receive(request) {
  try {
    const f = await request.formData(), files = f.getAll('files').filter((x) => x.size);
    if (!files.length) return go({ share_url: f.get('url') || '', share_text: f.get('text') || '', share_title: f.get('title') || '' });
    const video = files.find((x) => x.type.startsWith('video/'));
    const r = video ? await fetch('/api/import/video', { method: 'POST', headers: { 'Content-Type': video.type }, body: video })
      : await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ images: await Promise.all(files.map(base64)) }) });
    return go(r.ok ? { shared: 1 } : { share_failed: 1 });
  } catch { return go({ share_failed: 1 }); }
}
