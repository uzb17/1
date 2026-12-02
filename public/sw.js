/* Service worker: ilova qobig'i va kutubxonalarni keshlaydi (internetsiz ochilish uchun).
   /api/* va xarita plitkalari keshlanmaydi. */
const CACHE = "olmachi-shell-v1";
const CDN = ["cdnjs.cloudflare.com", "cdn.tailwindcss.com"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.pathname.startsWith("/api/")) return;
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !CDN.includes(url.hostname)) return;           // plitkalar va boshqalar — to'g'ridan-to'g'ri tarmoqdan

  if (req.mode === "navigate" || (sameOrigin && url.pathname === "/")) {   // sahifa: avval tarmoq, bo'lmasa kesh
    e.respondWith(fetch(req).then((r) => { caches.open(CACHE).then((c) => c.put("/", r.clone())); return r; })
      .catch(() => caches.match("/")));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {   // kutubxonalar: avval kesh
    if (r.ok || r.type === "opaque") caches.open(CACHE).then((c) => c.put(req, r.clone()));
    return r;
  })));
});
