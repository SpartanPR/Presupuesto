// Service worker de Presupuesto Familiar.
// Para publicar una versión nueva de la app, cambia VERSION (o solo sube el index.html: se recarga solo desde la red).
const VERSION = 'v6-2026-12-28';
const CACHE = 'presupuesto-' + VERSION;
const SHELL = ['./', './index.html', './esposa.html', './manifest.webmanifest', './manifest-esposa.webmanifest',
               './icon-192.png', './icon-512.png', './icon-maskable-512.png'];

// Si uno de estos falta al instalar, la instalación sigue; al abrir el app se vuelven a pedir a la red.
const SCRIPTS = ['./sync-merge.js', './finanzas-plus.js', './radiografia.js'];
// Solo la caché de esta app: en el mismo dominio viven otras apps con las suyas.
const own = (req, opt) => caches.open(CACHE).then((c) => c.match(req, opt));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) =>
    c.addAll(SHELL).then(() => Promise.all(SCRIPTS.map((u) => c.add(u).catch(() => {}))))));
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('presupuesto-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // La sincronización siempre va directo a la red: nunca se guarda en caché.
  if (url.hostname.includes('jsonblob.com')) return;

  // Páginas: primero la red (para ver siempre la última versión); sin internet, la copia guardada.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })
        .catch(() => own(req, { ignoreSearch: true }).then((r) => r || own('./index.html')))
    );
    return;
  }

  // Código compartido: también primero la red, para que nunca se mezcle una página nueva con un .js viejo.
  if (url.origin === self.location.origin && url.pathname.endsWith('.js')) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })
        .catch(() => own(req).then((r) => r || Response.error()))
    );
    return;
  }

  // Resto (iconos, tipografías): lo guardado al instante y se refresca en segundo plano.
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (sameOrigin || isFont) {
    event.respondWith(
      own(req).then((cached) => {
        const net = fetch(req).then((res) => {
          if (res && (res.ok || res.type === 'opaque')) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
          return res;
        }).catch(() => cached);
        return cached || net;
      })
    );
  }
});
