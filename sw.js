// ===================================================
// D2: SCHOOL TELEMATICS OFFLINE-FIRST SERVICE WORKER
// Strategy: Network-First with Cache Fallback for app shell,
// never blocks Firestore/APIs or video Range requests,
// and never serves stale version.json when online.
// ===================================================
const CACHE_NAME = 'stc-aurora-cache-v50';
const APP_SHELL_ASSETS = [
    './',
    './index.html',
    './display.html',
    './admin.html',
    './style.css',
    './script-display.js',
    './script-admin.js',
    './firebase-config.js',
    './canvas-particles.js',
    './aurora-bg.jpg',
    './santa-hat.png',
    './keepawake.mp4',
    './teachers-break-end.mp3',
    './manifest.json'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            // Cache each asset individually so one missing optional file never fails install
            return Promise.all(
                APP_SHELL_ASSETS.map((url) => cache.add(url).catch(() => {}))
            );
        }).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    // Never intercept Range requests (e.g. MP4 video streaming on Smart TVs)
    if (req.headers.get('range')) return;

    const url = new URL(req.url);

    // Only cache same-origin app shell & local assets (never touch Firestore/Open-Meteo/external APIs)
    if (url.origin !== self.location.origin) return;

    // Never serve cached version.json (auto-update must always check live server)
    if (url.pathname.endsWith('/version.json') || url.pathname === '/version.json') return;

    // Network-First: Always get latest files when online; seamlessly fall back to cache when offline
    event.respondWith(
        fetch(req)
            .then((networkRes) => {
                if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
                    const copy = networkRes.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
                }
                return networkRes;
            })
            .catch(() =>
                caches.match(req, { ignoreSearch: true }).then((cached) => {
                    if (cached) return cached;
                    if (req.mode === 'navigate') {
                        return caches.match('./display.html', { ignoreSearch: true });
                    }
                    return new Response('', { status: 503, statusText: 'Offline' });
                })
            )
    );
});
