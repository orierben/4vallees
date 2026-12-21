/* Service worker – 4 העמקים
   - קבצי האפליקציה: קודם רשת (כדי לקבל עדכונים), ואם אין קליטה – מהמטמון.
   - אריחי מפה, גובה וגופנים: קודם מהמטמון (מהיר ועובד בלי קליטה), ואם אין – מהרשת ונשמר. */
const APP_CACHE = 'fv4-app-1';
const TILE_CACHE = 'fv4-tiles-1';
const TILE_HOSTS = ['fonts.gstatic.com', 'fonts.googleapis.com', 's3.amazonaws.com', 'tiles.openfreemap.org', 'tile.opentopomap.org', 'server.arcgisonline.com', 'tiles.opensnowmap.org'];
const MAX_TILES = 14000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('fv4-') && k !== APP_CACHE && k !== TILE_CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

const isTile = url => TILE_HOSTS.some(h => url.hostname === h || url.hostname.endsWith('.' + h));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) { e.respondWith(networkFirst(req)); return; }
  if (url.hostname === 'tiles.openfreemap.org' && url.pathname.endsWith('/planet')) { e.respondWith(networkFirst(req, TILE_CACHE)); return; }
  if (isTile(url)) { e.respondWith(cacheFirst(req, e)); return; }
});

async function networkFirst(req, name = APP_CACHE) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

let puts = 0;
async function cacheFirst(req, ev) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // hand the tile to the map right away; save it in the background
  if (res.ok) ev.waitUntil(cache.put(req, res.clone()).then(() => { if (++puts % 300 === 0) return trim(cache); }).catch(() => {}));
  return res;
}
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}
