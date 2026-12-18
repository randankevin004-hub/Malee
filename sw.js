const CACHE = 'malee-v3';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './assets/malee-hero-products.png',
  './products/LED%20strip%20light.png',
  './products/earpods.png',
  './products/selfie%20sticks.png',
  './products/chargers.png',
  './products/cables.png',
  './products/phone%20cooler.png',
  './products/crystal%20desk%20lamp.png',
  './products/crystal%20desk%20lamp%202.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key.startsWith('malee-') && key !== CACHE).map(key => caches.delete(key)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) event.waitUntil(caches.open(CACHE).then(cache => cache.put('./index.html', response.clone())));
      return response;
    }).catch(() => caches.match('./index.html')));
    return;
  }

  event.respondWith(caches.match(request).then(cached => {
    const fresh = fetch(request).then(response => {
      if (response.ok) return caches.open(CACHE).then(cache => cache.put(request, response.clone())).then(() => response);
      return response;
    }).catch(() => cached);
    if (cached) {
      event.waitUntil(fresh.catch(() => {}));
      return cached;
    }
    return fresh;
  }));
});
