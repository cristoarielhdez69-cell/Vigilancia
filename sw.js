// Guarda la aplicación en el equipo: abre más rápido y gasta menos datos.
const CACHE = 'vig-2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const fijo = /\/(vendor|modelo)\//.test(url.pathname);   // no cambian: primero la copia guardada
  e.respondWith(caches.open(CACHE).then(async c => {
    const copia = await c.match(e.request);
    if (fijo && copia) return copia;
    try {
      // los archivos de la aplicación se comprueban siempre, para no mezclar versiones
      const r = await (fijo ? fetch(e.request) : fetch(e.request.url, { cache: 'no-cache' }));
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) { if (copia) return copia; throw err; }
  }));
});
