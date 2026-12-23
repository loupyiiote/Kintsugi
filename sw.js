/* Kintsugi — service worker
   Stratégie : cache-first pour l'app shell, mise à jour en arrière-plan.
   Le repli hors ligne sert l'index en cache. */
'use strict';

const CACHE_VERSION = 'kintsugi-v14';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css?v=14',
  './app.js?v=14',
  './manifest.webmanifest',
  './logo.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Réseau d'abord : les corrections arrivent tout de suite quand il y a du réseau.
  // Le cache ne sert que hors ligne.
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
      }
      return res;
    }).catch(() =>
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return caches.match('./index.html', { ignoreSearch: true });
        }
        return new Response('', { status: 504, statusText: 'Hors ligne' });
      })
    )
  );
});

/* ============ Notifications push (Web Push) ============
   Le serveur envoie un petit JSON {title, body, tag, url, type, urgent}.
   Le tag par type regroupe les notifications semblables (pas de doublons) ;
   renotify fait quand même sonner/vibrer à chaque nouveauté. */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = data.title || 'Kintsugi';
  const options = {
    body: data.body || 'Tu as une nouveauté dans Kintsugi.',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: data.tag || 'kintsugi',
    renotify: true,
    requireInteraction: !!data.urgent,
    data: { url: data.url || './index.html' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if ('focus' in c) {
          // L'application ouverte reçoit la destination et ouvre le bon écran.
          c.postMessage({ type: 'kintsugi-notif', url });
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return null;
    })
  );
});

/* Si le navigateur renouvelle l'abonnement, on se réabonne avec la même
   clé et on prévient l'application, qui réenregistrera l'abonnement
   côté serveur. Si l'application est fermée, elle réparera à la
   prochaine ouverture (refreshPushState). */
self.addEventListener('pushsubscriptionchange', (event) => {
  const old = event.oldSubscription;
  const opts = old && old.options ? old.options : null;
  event.waitUntil(
    (opts ? self.registration.pushManager.subscribe(opts) : Promise.reject(new Error('options absentes')))
      .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .then((clients) => { clients.forEach((c) => c.postMessage({ type: 'kintsugi-push-resubscribed' })); })
      .catch(() => { /* réparé à la prochaine ouverture */ })
  );
});
