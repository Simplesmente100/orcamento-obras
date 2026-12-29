/* OrçaObras Pro — Service Worker Offline (Sprint 6A) */
const CACHE_VERSION = "orcaobras-12ad4619e1";
const BASE_PATH = "/orcamento-obras/";
const CORE_SHELL = [
  BASE_PATH,
  BASE_PATH + "index.html",
  BASE_PATH + "manifest.webmanifest",
  BASE_PATH + "favicon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(CORE_SHELL)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // Skip cross-origin API calls, keep same-origin + Google Fonts
  const isSameOrigin = url.origin === self.location.origin;
  const isFont = url.origin.includes("fonts.googleapis.com") || url.origin.includes("fonts.gstatic.com");
  if (!isSameOrigin && !isFont) return;

  // Navigation requests: Network-first with offline fallback to cached index.html
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(BASE_PATH + "index.html", copy));
          }
          return res;
        })
        .catch(() => caches.match(BASE_PATH + "index.html").then((cached) => cached || caches.match(BASE_PATH)))
    );
    return;
  }

  // Static assets (JS, CSS, SVG, fonts, sql-wasm.wasm): Stale-While-Revalidate
  const isStaticAsset =
    /\.(js|css|svg|png|jpg|jpeg|webp|woff2?|wasm|webmanifest)$/i.test(url.pathname) || isFont;

  if (isStaticAsset) {
    event.respondWith(
      caches.open(CACHE_VERSION).then((cache) =>
        cache.match(req).then((cached) => {
          const networkPromise = fetch(req)
            .then((res) => {
              if (res && (res.ok || res.type === "opaque")) {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkPromise;
        })
      )
    );
  }
});
