/* Service worker – 4 Vallées
   - The page: saved copy at once, updated in the background. Other app files: network first, but on a weak signal we stop waiting after a few seconds and open the saved copy.
     Exactly one copy of each file is kept, so an old version can never be mixed with a new page.
   - Map tiles, terrain and fonts: saved copy first (fast, works without signal), then the network. They lie in a database (IndexedDB) and NOT in Cache Storage:
     an iPhone reads all of Cache Storage before it opens the page, and with thousands of tiles that was seven seconds of black screen. */
const APP_CACHE = 'fv4-app-2';
const TILE_CACHE = 'fv4-tiles-1';   // the old place of the tiles. The page moves them to the database (moveTiles in d.js); until then both are read
const TILE_HOSTS = ['fonts.gstatic.com', 'fonts.googleapis.com', 's3.amazonaws.com', 'tiles.mapterhorn.com', 'wmts.geo.admin.ch', 'tiles.openfreemap.org', 'tile.opentopomap.org', 'server.arcgisonline.com', 'tiles.opensnowmap.org'];
const MAX_TILES = 14000, SLOW_MS = 3000;
const CORE = ['maplibre-gl.js', 'maplibre-gl.css', 'mqtt.min.js', 'maplibre-contour.min.js', 'manifest.webmanifest', 'icon-192.png', 'opening.mp4', 'osm.json', 'status/status.json'];

caches.open(APP_CACHE).catch(() => {});   // the first call is the slow one: make it while the worker starts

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
    if (page.ok && js.ok) { await cache.put(homeKey(), clean(page)); await cache.put(keyOf(app), await stamp(js, verOf(new URL(app, scope())))); }
  } catch {}
  await Promise.all(CORE.map(async f => { try { const r = await fetch(new URL(f, scope())); if (r.ok) await cache.put(keyOf(f), clean(r)); } catch {} }));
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

// Some hosts (Cloudflare) send index.html on to the folder. Browsers refuse to open a page from a copy that was fetched through such a detour
// ("Response served by service worker has redirections"), so the copy is made anew: before it is saved, and again when it is read.
const clean = res => res && res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res;
async function stamp(res, v) {   // remember which version a saved script is
  if (!v) return res;
  const h = new Headers(res.headers); h.set('x-v', v);
  return new Response(await res.blob(), { status: res.status, headers: h });
}
async function appFile(req, ev) {
  const cache = await caches.open(APP_CACHE), key = keyOf(req.url), v = verOf(req.url);
  const hit = clean(await cache.match(key));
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
  const net = (page ? fetch(req.url, { cache: 'no-cache' }) : fetch(req)).then(async r => {
    const res = clean(r);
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
// ---------- the database of tiles: address → { b: bytes, t: kind } ----------
let dbP = null;
const tileDb = () => dbP || (dbP = new Promise((res, rej) => {
  const r = indexedDB.open('fv4-tiles', 1); r.onupgradeneeded = () => r.result.createObjectStore('t');
  r.onsuccess = () => { const d = r.result; d.onclose = () => { dbP = null; }; d.onversionchange = () => { d.close(); dbP = null; }; res(d); }; r.onerror = () => { dbP = null; rej(r.error); };
}));
const dbRun = (mode, f) => tileDb().then(d => new Promise((res, rej) => {
  const x = d.transaction('t', mode); let r; x.oncomplete = () => res(r && r.result); x.onerror = x.onabort = () => rej(x.error || new Error('tiles')); r = f(x.objectStore('t'));
}));
async function dbAsk(mode, f) { try { return await dbRun(mode, f); } catch { dbP = null; return dbRun(mode, f); } }   // the phone may drop the connection while the app sleeps: open it once more
const waiting = new Map(); let flushP = null, puts = 0;
const answer = v => new Response(v.b, { headers: v.t ? { 'content-type': v.t } : {} });
let old = null;   // are there still tiles in the old place?
async function savedTile(key, href) {
  const w = waiting.get(key); if (w) return answer(w);
  try { const v = await dbAsk('readonly', s => s.get(key)); if (v) return answer(v); } catch {}
  if (old === null) { try { old = !(await dbAsk('readonly', s => s.get('!moved'))) && await caches.has(TILE_CACHE); } catch { old = true; } }
  return old ? await caches.match(key, { cacheName: TILE_CACHE }) || (key !== href ? caches.match(href, { cacheName: TILE_CACHE }) : undefined) : undefined;
}
async function saveTile(key, res) {
  waiting.set(key, { b: await res.arrayBuffer(), t: res.headers.get('content-type') || '' });
  return flushP || (flushP = new Promise(r => setTimeout(r, 150)).then(async () => {   // many at a time
    flushP = null; const L = [...waiting]; try { await dbAsk('readwrite', s => { for (const [k, v] of L) s.put(v, k); }); } catch {}
    for (const [k, v] of L) if (waiting.get(k) === v) waiting.delete(k);
    if ((puts += L.length) >= 300) { puts = 0; await trim(); }
  }));
}
self.addEventListener('message', e => { if (e.data === 'tiles?' && e.ports[0]) e.ports[0].postMessage('database'); });   // the page asks before it moves the old tiles

async function tileJson(req, ev) {
  const hit = await savedTile(req.url, req.url).catch(() => null);
  const net = fetch(req).then(res => { if (res.ok) ev.waitUntil(saveTile(req.url, res.clone()).catch(() => {})); return res; });
  if (!hit) return net;
  ev.waitUntil(net.catch(() => {}));
  const slow = new Promise(r => setTimeout(() => r(null), SLOW_MS));
  try { return (await Promise.race([net, slow])) || hit; } catch { return hit; }
}
async function cacheFirst(req, url, ev) {
  const key = tileKey(url), hit = await savedTile(key, url.href).catch(() => null);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) ev.waitUntil(saveTile(key, res.clone()).catch(() => {}));   // hand the tile to the map right away; save it in the background
  return res;
}
async function trim() {   // photo and topo tiles go first – the saved winter map and terrain stay
  const n = await dbAsk('readonly', s => s.count()); let over = n - MAX_TILES; if (over <= 0) return;
  const keys = (await dbAsk('readonly', s => s.getAllKeys())).filter(k => k[0] !== '!'), photo = k => /arcgisonline|geo\.admin|opentopomap|opensnowmap/.test(k);
  const go = [...keys.filter(photo), ...keys.filter(k => !photo(k))].slice(0, over); await dbAsk('readwrite', s => { for (const k of go) s.delete(k); });
}
