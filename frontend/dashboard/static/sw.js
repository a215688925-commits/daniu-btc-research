const CACHE = 'daniu-btc-shell-v11-evidence-20261027';
const SHELL = [
  '/',
  '/style.css?v=evidence-20261027',
  '/evidence.js?v=evidence-20261027',
  '/app.js?v=evidence-20261027',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('daniu-btc-shell-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    event.respondWith(fetch(request, {cache:'no-store'}));
    return;
  }
  if (request.mode === 'navigate' && url.pathname === '/' && !url.search) {
    const response = fetch(request).catch(() => caches.match('/'));
    event.respondWith(response);
    event.waitUntil(response.then(r => {
      if (r?.ok && !r.redirected && r.headers?.get('content-type')?.includes('text/html')) {
        return caches.open(CACHE).then(cache => cache.put('/', r.clone()));
      }
    }).catch(() => {}));
    return;
  }
  if (!SHELL.includes(url.pathname + url.search)) return;
  event.respondWith(caches.match(request).then(hit => hit || fetch(request)));
});
