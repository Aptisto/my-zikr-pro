const CACHE_NAME = 'moy-zikr-pro-v78';
const CORE_ASSETS = [
  './',
  './index.html',
  './release-history.json',
  './release.json',
  './manifest.webmanifest',
  './icons/icon-192.png?v=22'
];

// Новая версия активируется автоматически после загрузки.
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});


// Compatibility with older clients.
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'MZP_SKIP_WAITING') self.skipWaiting();
});

// Удаляем кэши предыдущих версий.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('moy-zikr-pro-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// HTML получаем из сети, чтобы при наличии интернета открывалась свежая версия.
// Остальные файлы берём из кэша с обновлением из сети.
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (/\/release(?:-history)?\.json$/.test(url.pathname)) {
    event.respondWith(fetch(request).then(async response => {
      if(response.ok){const cache=await caches.open(CACHE_NAME);await cache.put(url.pathname.endsWith('release-history.json')?'./release-history.json':'./release.json',response.clone());}
      return response;
    }).catch(()=>caches.open(CACHE_NAME).then(cache=>cache.match(url.pathname.endsWith('release-history.json')?'./release-history.json':'./release.json')).then(response=>response||Response.error())));
    return;
  }
  if (request.mode === 'navigate') {
    // Serve the currently installed app shell first. Refresh it in the background.
    // This keeps the old release UI running until the user approves the waiting worker.
    const networkUpdate = caches.open(CACHE_NAME).then(async cache => {
      const response = await fetch(request);
      if (response.ok) await cache.put('./index.html', response.clone());
      return response;
    }).catch(() => null);
    event.waitUntil(networkUpdate.then(() => undefined));
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const fresh = await networkUpdate;
      if (fresh && fresh.ok) return fresh;
      return await cache.match('./index.html') || await cache.match(request) || Response.error();
    })());
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      const network = fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
      return cached || network.catch(() => caches.match('./index.html'));
    })
  );
});


// Server-delivered Web Push notifications.
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (_) {}
  const title = payload.title || 'Мой Зикр Pro';
  const options = {
    body: payload.body || 'Время для поминания Аллаха.',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: payload.tag || 'moy-zikr-pro-push',
    renotify: true,
    data: { url: payload.url || './' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && 'focus' in client) {
        await client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});
