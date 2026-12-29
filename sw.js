// Offline shell: the app's own files are cached; calls to Google are never intercepted.
const VERSION = 'hesab-v49';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'app.css',
  'app.js', 'engine.js', 'api.js', 'format.js', 'charts.js', 'icons.js', 'demo.js', 'data.js', 'install.js', 'moving.js', 'google.js', 'track.js', 'lists.js', 'qrcode.js', 'config.js', 'account.js', 'account-ui.js', 'cloud.js', 'setup.js', 'native.js', 'sharing.js', 'vendor/supabase.js', 'privacy.html', 'delete-account.html',
  'icon.svg',
  'hesab-icon.svg',
  'favicon.svg',
  'apple-touch-icon.png',
];

/** Some hosts send privacy.html on to /privacy. Browsers refuse to open a page from an answer that was
 *  redirected, so the copy that is kept is a plain one. */
const plain = (res) => (res.redirected ? new Response(res.body, { status: res.status, headers: res.headers }) : res);

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map(async (file) => {
    const res = await fetch(file, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${file}: ${res.status}`);
    await c.put(file, plain(res));
  }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first for our own files (so updates show up), cache as the fallback when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // Only keep good answers: a 404 or a server error must never replace a working copy.
        if (res.ok && res.type === 'basic') {
          const copy = plain(res.clone());
          e.waitUntil(caches.open(VERSION).then((c) => c.put(e.request, copy)));
        }
        return res;
      })
      // Offline: the cached file, or the app itself for a page; never the app's HTML in place of a script.
      .catch(async () => {
        const kept = await caches.match(e.request);
        if (kept) return kept;
        if (e.request.mode !== 'navigate') return Response.error();
        return (await caches.match(url.pathname + '.html')) || caches.match('index.html');
      }),
  );
});
