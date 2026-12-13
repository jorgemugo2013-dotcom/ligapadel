// Service worker: la app abre sin conexión con la última versión descargada.
// Solo guarda archivos de la propia web. Las peticiones a GitHub (datos y clave de acceso) NUNCA se guardan.
const CACHE = "liga-padel-__VERSION__";
const FILES = ["./", "index.html", "manifest.webmanifest", "apple-touch-icon.png", "icon-192.png", "icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
// Red primero (para recibir actualizaciones). Si no hay conexión, o la red tarda más de 3 s y hay copia guardada
// (poca cobertura en la pista), se usa la copia: la app abre enseguida. La respuesta de la red, si llega, se guarda
// igualmente para la próxima vez.
const ESPERA_MS = 3000;
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const red = fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; });
  e.waitUntil(red.catch(() => {}));
  e.respondWith(new Promise(resolve => {
    let hecho = false;
    const desdeCache = () => caches.match(e.request).then(r => r || caches.match("index.html"));
    const t = setTimeout(() => desdeCache().then(r => { if (r && !hecho) { hecho = true; resolve(r); } }), ESPERA_MS);
    red.then(r => { clearTimeout(t); if (!hecho) { hecho = true; resolve(r); } })
       .catch(() => { clearTimeout(t); desdeCache().then(r => { if (!hecho) { hecho = true; resolve(r || Response.error()); } }); });
  }));
});
