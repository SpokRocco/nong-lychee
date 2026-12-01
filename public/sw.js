// Service Worker สำหรับโหลดหน้าเว็บและไฟล์สำคัญของน้องลิ้นจี่แบบ Offline
// Cache เฉพาะทรัพยากรแอปฝั่ง static และ navigation — ไม่ cache คำขอ API แบบ POST หรือ Vite HMR
const CACHE_NAME = 'nong-lychee-app-v1';
const PRECACHE_URLS = ['/', '/index.html', '/favicon.svg', '/logo-hadket-2026.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {})),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'CACHE_URLS' && Array.isArray(event.data.urls)) {
    const urls = event.data.urls.filter((u) => typeof u === 'string' && u.startsWith('/'));
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) => Promise.all(urls.map((u) => cache.add(u).catch(() => {})))),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/@') || url.pathname.startsWith('/node_modules/')) return;

  // Navigation: Network-first เพื่อให้ได้เวอร์ชันใหม่เสมอ แล้วตกมาใช้ cache เมื่อออฟไลน์
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/').then((m) => m || caches.match('/index.html'))),
    );
    return;
  }

  // Static assets (/assets/*, /favicon.svg, /logo-hadket-2026.png): Network-first with cache fallback
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (url.pathname.startsWith('/assets/') || PRECACHE_URLS.includes(url.pathname))) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req)),
  );
});
