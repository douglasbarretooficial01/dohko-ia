// Service worker da Dohko IA: só existe para o app poder ser instalado (Windows, Mac, celular)
// e para mostrar uma tela amigável quando não há internet.
// Não guarda nada da API nem das conversas: todo pedido vai direto para a rede.
const CACHE = "dohko-offline-v1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, "/icone-192.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // só a abertura de páginas do próprio app; /api, /p/ (apps publicados) e /apps/ ficam de fora
  if (req.mode !== "navigate") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || /^\/(api|p|apps)\//.test(url.pathname)) return;
  event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
});
