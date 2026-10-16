// Service worker do Gerenciador MAZI (PWA).
// Objetivo: tornar o app instalavel e abrir a "casca" (HTML/CSS/JS) mesmo com
// a rede instavel. Dados NUNCA vem do cache: tudo em /api/ vai direto pra rede,
// porque estoque/ordens/faltas mudam o tempo todo.
// Ao alterar este arquivo ou a lista abaixo, incremente VERSAO.
const VERSAO = "mazi-v1";
const CASCA = [
  "/m",
  "/css/mobile.css",
  "/js/mobile.js",
  "/js/pwa.js",
  "/favicon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(VERSAO)
      .then((c) => c.addAll(CASCA))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) =>
        Promise.all(
          ks.filter((k) => k !== VERSAO).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // CDN (font-awesome) segue o navegador
  if (url.pathname.startsWith("/api/")) return; // dado sempre ao vivo, sem cache

  // Rede primeiro (pega sempre a versao nova); se cair, usa a copia guardada.
  e.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok) {
          const copia = resp.clone();
          caches
            .open(VERSAO)
            .then((c) => c.put(req, copia))
            .catch(() => {});
        }
        return resp;
      })
      .catch(() =>
        caches
          .match(req)
          .then(
            (hit) =>
              hit || (req.mode === "navigate" ? caches.match("/m") : undefined),
          ),
      ),
  );
});
