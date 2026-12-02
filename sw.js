// Vela's offline shell: the app's own files are kept so it opens without internet, and refreshed in the
// background whenever there is internet (newest copy first). Answers (Gemini) and accounts (Firebase) always go to the network.
const CACHE = 'vela-260296631f';
const FILES = ["", "account.js", "app.js", "docs.js", "icon-180.png", "icon-192.png", "icon-512.png", "icon-maskable.png", "index.html", "manifest.webmanifest", "style.css", "vela.png", "web-bridge.js"];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => './' + f)))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Newest first: the network (given 4 s), then the kept copy when there's no internet.
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    try {
      const r = await Promise.race([fetch(e.request), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 4000))]);
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch (err) {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('./index.html')) || Response.error();
    }
  }));
});
