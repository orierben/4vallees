/* Service worker – 4 Vallées
   - The page: saved copy at once, updated in the background. Other app files: network first, but on a weak signal we stop waiting after a few seconds and open the saved copy.
     Exactly one copy of each file is kept, so an old version can never be mixed with a new page.
   - Map tiles, terrain and fonts: saved copy first (fast, works without signal), then the network. */
const APP_CACHE = 'fv4-app-2';
const TILE_CACHE = 'fv4-tiles-1';
const TILE_HOSTS = ['fonts.gstatic.com', 'fonts.googleapis.com', 's3.amazonaws.com', 'tiles.mapterhorn.com', 'wmts.geo.admin.ch', 'tiles.openfreemap.org', 'tile.opentopomap.org', 'server.arcgisonline.com', 'tiles.opensnowmap.org'];
const MAX_TILES = 14000, SLOW_MS = 3000;
const CORE = ['maplibre-gl.js', 'maplibre-gl.css', 'mqtt.min.js', 'maplibre-contour.min.js', 'manifest.webmanifest', 'icon-192.png', 'opening.jpg', 'opening.mp4', 'osm.json', 'status/status.json'];

const scope = () => self.registration.scope;                       // …/4vallees/
const homeKey = () => scope();
// one key per file: pages → the folder, everything else → its path without "?…"
function keyOf(url) {
  const u = new URL(url, scope());
  if (u.href.split(/[?#]/)[0] === scope() || /\/index\.html$/.test(u.pathname)) return homeKey();
  return u.origin + u.pathname;
}
const verOf = url => (new URL(url, scope()).search.match(/[?&]v=(\d+)/) || [])[1] || '';

self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(APP_CACHE);
  try {   // keep a complete, matching set from the start
    const page = await fetch(scope(), { cache: 'no-cache' }), html = await page.clone().text();
    const app = (html.match(/app\.js\?v=\d+/) || ['app.js'])[0], js = await fetch(new URL(app, scope()));
    if (page.ok && js.ok) { await cache.put(homeKey(), page); await cache.put(keyOf(app), await stamp(js, verOf(new URL(app, scope())))); }
  } catch {}
  await Promise.all(CORE.map(async f => { try { const r = await fetch(new URL(f, scope())); if (r.ok) await cache.put(keyOf(f), r); } catch {} }));
  self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('fv4-') && k !== APP_CACHE && k !== TILE_CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

const isTile = url => TILE_HOSTS.some(h => url.hostname === h || url.hostname.endsWith('.' + h));
// OpenFreeMap puts a weekly version in the tile address. Saved tiles must survive that change, so it is left out of the key.
const tileKey = url => { const m = url.hostname === 'tiles.openfreemap.org' && url.pathname.match(/^\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/); return m ? 'https://tiles.openfreemap.org/planet/any/' + m[1] : url.href; };

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) { if (url.searchParams.has('fresh')) return;   // the "new version?" check must reach the network
    if (url.href.startsWith(scope())) e.respondWith(appFile(req, e)); return; }
  if (url.hostname === 'tiles.openfreemap.org' && url.pathname.endsWith('/planet')) { e.respondWith(tileJson(req, e)); return; }
  if (isTile(url)) e.respondWith(cacheFirst(req, url, e));
});

async function stamp(res, v) {   // remember which version a saved script is
  if (!v) return res;
  const h = new Headers(res.headers); h.set('x-v', v);
  return new Response(await res.blob(), { status: res.status, headers: h });
}
async function appFile(req, ev) {
  const cache = await caches.open(APP_CACHE), key = keyOf(req.url), v = verOf(req.url);
  const hit = await cache.match(key);
  if (/\.mp4$/.test(key)) {   // iPhones ask for a film in pieces and refuse a whole file
    if (!hit) return fetch(req);
    ev.waitUntil(fetch(key, { cache: 'no-cache' }).then(r => r.status === 200 ? cache.put(key, r) : 0).catch(() => {}));
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || ''); if (!m) return hit;
    const all = await hit.blob(), a = +m[1], z = Math.min(m[2] ? +m[2] : all.size - 1, all.size - 1);
    return a > z ? new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + all.size } }) : new Response(all.slice(a, z + 1), { status: 206, headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(z - a + 1), 'Content-Range': `bytes ${a}-${z}/${all.size}` } });
  }
  if (v && hit && hit.headers.get('x-v') === v) return hit;         // this exact version is already saved
  if (hit && /\.(png|jpg|css|webmanifest)$|\/(maplibre|mqtt)[^/]*\.js$/.test(key)) { ev.waitUntil(fetch(req).then(r => r.ok ? cache.put(key, r) : 0).catch(() => {})); return hit; }   // libraries hardly ever change
  const page = req.mode === 'navigate';   // the page itself: the saved copy opens at once, the newest is fetched meanwhile and opens next time
  const net = (page ? fetch(req.url, { cache: 'no-cache' }) : fetch(req)).then(async res => {
    if (res.ok) { const copy = res.clone(); ev.waitUntil(stamp(copy, v).then(r => cache.put(key, r)).catch(() => {})); }
    return res;
  });
  if (!hit || v) return net.catch(err => { if (hit) return hit; throw err; });
  // a saved copy exists: give the network a few seconds, then stop waiting (it still updates the copy when it arrives)
  ev.waitUntil(net.catch(() => {}));
  if (page) return hit;
  const slow = new Promise(r => setTimeout(() => r(null), SLOW_MS));
  try { const res = await Promise.race([net, slow]); return res && (res.ok || res.status === 304) ? res : hit; } catch { return hit; }
}
async function tileJson(req, ev) {
  const cache = await caches.open(TILE_CACHE), hit = await cache.match(req.url);
  const net = fetch(req).then(res => { if (res.ok) ev.waitUntil(cache.put(req.url, res.clone())); return res; });
  if (!hit) return net;
  ev.waitUntil(net.catch(() => {}));
  const slow = new Promise(r => setTimeout(() => r(null), SLOW_MS));
  try { return (await Promise.race([net, slow])) || hit; } catch { return hit; }
}

let puts = 0;
async function cacheFirst(req, url, ev) {
  const cache = await caches.open(TILE_CACHE), key = tileKey(url);
  const hit = await cache.match(key) || (key !== url.href && await cache.match(url.href));
  if (hit) return hit;
  const res = await fetch(req);
  // hand the tile to the map right away; save it in the background
  if (res.ok) ev.waitUntil(cache.put(key, res.clone()).then(() => { if (++puts % 300 === 0) return trim(cache); }).catch(() => {}));
  return res;
}
async function trim(cache) {   // photo and topo tiles go first – the saved winter map and terrain stay
  const keys = await cache.keys(); let over = keys.length - MAX_TILES; if (over <= 0) return;
  const extra = keys.filter(k => /arcgisonline|geo\.admin|opentopomap|opensnowmap/.test(k.url));
  for (const k of [...extra, ...keys.filter(k => !extra.includes(k))]) { if (over-- <= 0) return; await cache.delete(k); }
}
