const APP_VERSION = '1.1.27';
const CACHE_NAME = 'moy-zikr-pro-v82';
const CORE_ASSETS = [
  './',
  './index.html',
  './release-history.json',
  './release.json',
  './manifest.webmanifest',
  './icons/icon-192.png?v=22'
];

// Новая версия ожидает подтверждения пользователя.
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async cache => {
        const responses = await Promise.all(CORE_ASSETS.map(async path => {
          const url = new URL(path, self.registration.scope);
          url.searchParams.set('build', APP_VERSION);
          const response = await fetch(url.href, {cache:'no-store'});
          if (!response.ok) throw Error('Asset unavailable: '+path);
          if (path === './' || path === './index.html') {
            const html = await response.clone().text();
            if (!html.includes("const APP_VERSION='"+APP_VERSION+"';")) throw Error('HTML version mismatch');
          }
          if (path === './release.json' && (await response.clone().json()).version !== APP_VERSION) throw Error('Release mismatch');
          if (path === './release-history.json' && !(await response.clone().json()).releases.some(x=>x.version===APP_VERSION)) throw Error('History mismatch');
          return response;
        }));
        await Promise.all(CORE_ASSETS.map((path,i)=>cache.put(path,responses[i])));
      })
      .then(() => true)
  );
});


// Compatibility with older clients.
self.addEventListener('message', event => {
  if (event.data?.type === 'MZP_GET_VERSION') event.ports[0]?.postMessage({version:APP_VERSION});
  if (event.data?.type === 'MZP_SKIP_WAITING') event.waitUntil(self.skipWaiting());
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
    event.respondWith(fetch(request,{cache:'no-store'}).catch(()=>Response.error()));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match('./index.html');
      return cached || Response.error();
    }));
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
      return cached || network.catch(() => Response.error());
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
