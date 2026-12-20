/* 4 העמקים – מפה תלת-ממדית + מיקום חי של החברים
   נתוני מסלולים/מעליות/מסעדות: OpenStreetMap (Overpass API)
   גובה תלת-ממדי: Terrarium elevation tiles (AWS Open Data)
   מיקום חי: MQTT מוצפן (AES-GCM) דרך שני ברוקרים ציבוריים */
(() => {
'use strict';

// ---------- הגדרות ----------
const BBOX = { s: 46.02, w: 7.14, n: 46.245, e: 7.47 };
const START = { center: [7.29, 46.128], zoom: 11.45, pitch: 56, bearing: -12 };
const EXAG = 1.35;
const DATA_VERSION = 3;
const DATA_MAX_AGE = 1000 * 60 * 60 * 24 * 7; // שבוע
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];
const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const STALE_MIN = 15;          // אחרי כמה דקות חבר מסומן "לא עדכני"
const GONE_HOURS = 12;         // אחרי כמה שעות לא מציגים אותו
const PUB_MIN_MS = 12000;      // שליחה לכל היותר כל 12 שניות
const PUB_MIN_M = 25;          // או כשזזתי 25 מ'
const HEARTBEAT_MS = 60000;
const EMOJIS = ['⛷️','🏂','🐻','🦊','🐧','🐼','🦁','🐸','🦄','🐯','🐨','🐵','🐺','🦅','🦉','🐶','🐱','🐷','🐮','🐙','🦖','👽','🤖','😎','🤠','🥶','🤪','👑','🔥','⭐','❄️','🍺'];
const COLORS = ['#e8432f','#1f6fe0','#12a150','#9b3fd1','#f08c00','#00a3b4','#d6336c','#5c7cfa','#2b8a3e','#795548','#111111','#e67700'];

const PLACES = [
  ['Haute-Nendaz', 'הוט-ננדז', 7.2930, 46.1830],
  ['Tracouet', 'טרקואה', 7.2770, 46.1630],
  ['Siviez', 'סיביֶה', 7.3260, 46.1290],
  ['Veysonnaz', 'ויסונז', 7.3360, 46.1950],
  ['Thyon 2000', 'תיון 2000', 7.3730, 46.1810],
  ['Mont-Fort', 'מון-פור (3,330 מ\')', 7.3120, 46.0830],
  ['Mont Gelé', 'מון ז\'לה', 7.2700, 46.1050],
  ['Verbier', 'ורבייה', 7.2280, 46.0960],
  ['La Tzoumaz', 'לה צומז', 7.2350, 46.1440],
  ['Bruson', 'ברוזון', 7.1830, 46.0650]
];

const DIFF = {
  novice:      { he: 'מתחילים', color: '#2fa84f', ch: 'ירוק' },
  easy:        { he: 'קל', color: '#1f6fe0', ch: 'כחול' },
  intermediate:{ he: 'בינוני', color: '#d9262c', ch: 'אדום' },
  advanced:    { he: 'קשה', color: '#111111', ch: 'שחור' },
  expert:      { he: 'קשה מאוד', color: '#111111', ch: 'שחור' },
  freeride:    { he: 'שטח לא מטופח (Itinéraire)', color: '#f0a400', ch: 'צהוב/כתום' },
  extreme:     { he: 'אקסטרים', color: '#f0a400', ch: 'צהוב/כתום' }
};
const DIFF_UNKNOWN = { he: 'לא ידוע', color: '#7a8796', ch: 'אפור' };

const LIFT = {
  cable_car:   { he: 'רכבל (טלפריק)', fr: 'Téléphérique', ex: 'תא גדול אחד או שניים שנוסעים הלוך-חזור על כבל. נכנסים עומדים, מחזיקים את הסקי/הסנובורד ביד, ויש לוח זמנים או המתנה לתא הבא. כך עולים למון-פור ולג\'מבו.' },
  gondola:     { he: 'גונדולה', fr: 'Télécabine', ex: 'הרבה תאים קטנים וסגורים (בדרך כלל 4–10 מקומות) שנעים ברציפות. מורידים את הסקי/הסנובורד, מכניסים לתא או למתקן בחוץ ויושבים. חמים ונוח גם במזג אוויר רע.' },
  mixed_lift:  { he: 'מעלית משולבת', fr: 'Télémix', ex: 'כיסאות וגונדולות על אותו כבל. אפשר לבחור לעלות בכיסא (עם הציוד על הרגליים) או בתא סגור.' },
  chair_lift:  { he: 'רכבל כיסאות', fr: 'Télésiège', ex: 'כיסאות פתוחים ל-2–8 אנשים. עולים כשהציוד על הרגליים (סנובורד: רגל אחורית משוחררת), מורידים את מוט הבטיחות למעלה ומרימים אותו לפני היציאה.' },
  drag_lift:   { he: 'מעלית גרירה', fr: 'Téléski', ex: 'גוררת אותך על השלג באמצעות מוט. נשארים עומדים על הסקי/הסנובורד לאורך כל הדרך. לסנובורד: רגל אחורית משוחררת.' },
  't-bar':     { he: 'מעלית גרירה T', fr: 'Téléski (T-bar)', ex: 'מוט בצורת T לשניים, מניחים אותו מאחורי הירכיים ונגררים. לא יושבים עליו!' },
  'j-bar':     { he: 'מעלית גרירה J', fr: 'Téléski', ex: 'מוט לאדם אחד שנגרר מאחורי הירכיים.' },
  platter:     { he: 'מעלית צלחת', fr: 'Téléski (assiette)', ex: 'דיסקית קטנה שמכניסים בין הרגליים ונגררים. לא יושבים עליה.' },
  rope_tow:    { he: 'חבל גרירה', fr: 'Fil-neige', ex: 'חבל נמוך לאזורי מתחילים וילדים. אוחזים בו ונגררים.' },
  magic_carpet:{ he: 'מסוע (שטיח מעופף)', fr: 'Tapis roulant', ex: 'מסוע על השלג למתחילים ולילדים. עומדים עליו עם הציוד.' },
  funicular:   { he: 'רכבל קרקעי (פוניקולר)', fr: 'Funiculaire', ex: 'רכבת על מסילה משופעת.' },
  zip_line:    { he: 'אומגה', fr: 'Tyrolienne', ex: 'אטרקציה, לא מעלית סקי.' }
};
const LIFT_STYLE = {
  cable_car: { color: '#000', w: 3.6 }, gondola: { color: '#1b1b1b', w: 3 }, mixed_lift: { color: '#1b1b1b', w: 3 },
  chair_lift: { color: '#333', w: 2.4 }, funicular: { color: '#000', w: 3 }
};
const PISTE_TYPE = {
  downhill: 'מסלול גלישה', nordic: 'סקי קרוס-קאנטרי', skitour: 'מסלול סקי-טורינג', sled: 'מסלול מזחלות',
  hike: 'שביל הליכה חורפי', snow_park: 'סנו-פארק', playground: 'אזור משחק', sleigh: 'מזחלות', connection: 'מעבר/חיבור', fatbike: 'אופני שלג'
};
const GROOM = { classic: 'מטופח (קלאסי)', skating: 'מטופח (סקייטינג)', 'classic+skating': 'מטופח', mogul: 'מוגולים (גבשושיות)', backcountry: 'לא מטופח', scooter: 'מטופח קל' };
const AMEN = { restaurant: 'מסעדה', cafe: 'בית קפה', bar: 'בר', pub: 'פאב', fast_food: 'אוכל מהיר' };

// ---------- עזרי DOM ----------
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('fv4_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fv4_' + k, JSON.stringify(v)); } catch {} }
};
const loadEl = $('load');
function status(msg, ms) {
  loadEl.textContent = msg; loadEl.hidden = !msg;
  clearTimeout(status.t); if (msg && ms) status.t = setTimeout(() => (loadEl.hidden = true), ms);
}

// ---------- גאומטריה ----------
const R = 6371000, rad = d => d * Math.PI / 180;
function dist(a, b) { // [lon,lat]
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function lineLen(c) { let s = 0; for (let i = 1; i < c.length; i++) s += dist(c[i - 1], c[i]); return s; }
function bearingTo(a, b) {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
const DIRS = ['צפונה', 'צפון-מזרחה', 'מזרחה', 'דרום-מזרחה', 'דרומה', 'דרום-מערבה', 'מערבה', 'צפון-מערבה'];
const dirName = b => DIRS[Math.round(b / 45) % 8];
const fmtM = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' ק"מ' : Math.round(m) + ' מ\'';
function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'עכשיו';
  if (s < 3600) return 'לפני ' + Math.round(s / 60) + ' דק\'';
  return 'לפני ' + (s / 3600).toFixed(s < 36000 ? 1 : 0) + ' שעות';
}
function elev(ll) {
  try { const e = map.queryTerrainElevation(ll); return e == null ? null : e / EXAG; } catch { return null; }
}

// ---------- המפה ----------
const style = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    topo: { type: 'raster', tiles: ['https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://b.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://c.tile.opentopomap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' },
    sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
    snowmap: { type: 'raster', tiles: ['https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 18, attribution: '© OpenSnowMap.org' },
    dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: 'Elevation: Mapzen Terrain Tiles (AWS Open Data)' },
    demShade: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 14, encoding: 'terrarium' }
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#eef3f7' } },
    { id: 'topo', type: 'raster', source: 'topo', paint: { 'raster-saturation': -0.35, 'raster-brightness-max': 1, 'raster-contrast': 0.05 } },
    { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' } },
    { id: 'shade', type: 'hillshade', source: 'demShade', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#3b4a5c' } },
    { id: 'snowmap', type: 'raster', source: 'snowmap', layout: { visibility: 'none' } }
  ],
  terrain: { source: 'dem', exaggeration: EXAG },
  sky: { 'sky-color': '#8fc1ec', 'horizon-color': '#e3eef8', 'fog-color': '#ffffff', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.4 }
};

const map = new maplibregl.Map({
  container: 'map', style, ...START, maxPitch: 80, attributionControl: { compact: true },
  pixelRatio: Math.min(window.devicePixelRatio || 1, 2), fadeDuration: 150,
  maxBounds: [[BBOX.w - 0.25, BBOX.s - 0.18], [BBOX.e + 0.25, BBOX.n + 0.18]]
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showZoom: false }), 'bottom-left');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
map.on('error', e => { if (e && e.error) console.warn('map', e.error.message || e.error); });

let is3d = true;
$('btn3d').onclick = () => {
  is3d = !is3d;
  $('btn3d').textContent = is3d ? '3D' : '2D';
  $('btn3d').classList.toggle('active', is3d);
  if (is3d) { map.setTerrain({ source: 'dem', exaggeration: EXAG }); map.easeTo({ pitch: 62, duration: 700 }); }
  else { map.easeTo({ pitch: 0, bearing: 0, duration: 700 }); setTimeout(() => map.setTerrain(null), 720); }
};

// אייקונים מצוירים
function makeIcon(draw, size = 48) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); draw(g, size);
  return g.getImageData(0, 0, size, size);
}
function addIcons() {
  map.addImage('resto', makeIcon((g, s) => {
    g.fillStyle = '#e8432f'; g.strokeStyle = '#fff'; g.lineWidth = 4;
    g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 3, 0, 7); g.fill(); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = 3.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(18, 13); g.lineTo(18, 35); g.moveTo(14, 13); g.lineTo(14, 21); g.moveTo(22, 13); g.lineTo(22, 21);
    g.moveTo(14, 21); g.quadraticCurveTo(18, 25, 22, 21); g.stroke();
    g.beginPath(); g.moveTo(31, 35); g.lineTo(31, 13); g.quadraticCurveTo(37, 17, 34, 26); g.lineTo(31, 26); g.stroke();
  }), { pixelRatio: 2 });
  map.addImage('station', makeIcon((g, s) => {
    g.fillStyle = '#fff'; g.strokeStyle = '#111'; g.lineWidth = 5;
    g.fillRect(9, 9, s - 18, s - 18); g.strokeRect(9, 9, s - 18, s - 18);
  }, 40), { pixelRatio: 2 });
}

// ---------- נתוני OSM ----------
const DB = { features: [], byId: new Map() };
function overpassQuery() {
  const b = `${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e}`;
  return `[out:json][timeout:120];(
way["piste:type"](${b});
way["aerialway"~"^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet|zip_line)$"](${b});
way["railway"="funicular"](${b});
node["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"](${b});
way["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"](${b});
node["aerialway"="station"](${b});
);out tags geom;`;
}
async function fetchOverpass() {
  const body = 'data=' + encodeURIComponent(overpassQuery());
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 90000);
      const r = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!j.elements || !j.elements.length) throw new Error('ריק');
      return j.elements;
    } catch (e) { lastErr = e; console.warn('overpass', url, e); }
  }
  throw lastErr;
}
// IndexedDB פשוט לשמירת הנתונים במכשיר (עובד גם בלי קליטה אחרי טעינה ראשונה)
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('fv4', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbGet(k) { try { const d = await idb(); return await new Promise(r => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch { return null; } }
async function idbSet(k, v) { try { const d = await idb(); d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch {} }

function toFeatures(els) {
  const out = [];
  for (const el of els) {
    const t = el.tags || {};
    if (el.type === 'node') {
      if (t.amenity) out.push(pt(el, t, 'resto', [el.lon, el.lat]));
      else if (t.aerialway === 'station' && t.name) out.push(pt(el, t, 'station', [el.lon, el.lat]));
      continue;
    }
    if (el.type !== 'way' || !el.geometry) continue;
    const c = el.geometry.map(p => [+p.lon.toFixed(6), +p.lat.toFixed(6)]);
    if (c.length < 2) continue;
    if (t.amenity) { // מסעדה כמבנה – נקודת מרכז
      const x = c.reduce((a, p) => a + p[0], 0) / c.length, y = c.reduce((a, p) => a + p[1], 0) / c.length;
      out.push(pt(el, t, 'resto', [x, y])); continue;
    }
    const closed = c.length > 3 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
    if (t['piste:type']) {
      const type = t['piste:type'];
      const d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN;
      const isArea = closed && (t.area === 'yes' || type === 'snow_park' || type === 'playground');
      out.push({
        type: 'Feature', id: out.length,
        geometry: isArea ? { type: 'Polygon', coordinates: [c] } : { type: 'LineString', coordinates: c },
        properties: { fid: 'w' + el.id, kind: 'piste', ptype: type, down: type === 'downhill' ? 1 : 0, color: type === 'downhill' ? d.color : '#7b4bb3',
          label: t['piste:name'] || t.name || '', ref: t['piste:ref'] || t.ref || '', area: isArea ? 1 : 0 }
      });
      DB.byId.set('w' + el.id, { kind: 'piste', tags: t, coords: c, area: isArea });
      continue;
    }
    const at = t.aerialway || (t.railway === 'funicular' ? 'funicular' : null);
    if (at) {
      const st = LIFT_STYLE[at] || { color: '#4a4a4a', w: 1.8 };
      out.push({
        type: 'Feature', id: out.length, geometry: { type: 'LineString', coordinates: c },
        properties: { fid: 'w' + el.id, kind: 'lift', ltype: at, color: st.color, w: st.w, drag: LIFT_STYLE[at] ? 0 : 1, label: t.name || '' }
      });
      DB.byId.set('w' + el.id, { kind: 'lift', tags: t, coords: c, ltype: at });
    }
  }
  return out;
  function pt(el, t, kind, ll) {
    const fid = el.type[0] + el.id;
    DB.byId.set(fid, { kind, tags: t, coords: [ll] });
    return { type: 'Feature', id: out.length, geometry: { type: 'Point', coordinates: ll }, properties: { fid, kind, label: t.name || '' } };
  }
}

async function loadData(force) {
  let cached = force ? null : await idbGet('osm');
  if (cached && cached.v === DATA_VERSION && cached.els) {
    applyData(cached.els);
    if (Date.now() - cached.t < DATA_MAX_AGE) return;
  } else status('טוען מסלולים, מעליות ומסעדות מ-OpenStreetMap… (פעם ראשונה לוקח עד דקה)');
  try {
    const els = await fetchOverpass();
    await idbSet('osm', { v: DATA_VERSION, t: Date.now(), els });
    applyData(els);
    status('הנתונים עודכנו ✓', 2500);
  } catch (e) {
    if (!cached) {
      status('לא הצלחתי לטעון את נתוני המסלולים. מציג שכבת מסלולים חלופית. נסו שוב מ"שכבות".', 7000);
      setVis('snowmap', true); $('tSnow') && ($('tSnow').checked = true);
    } else status('', 0);
  }
}

function applyData(els) {
  DB.byId.clear();
  DB.features = toFeatures(els);
  const fc = { type: 'FeatureCollection', features: DB.features };
  const after = () => {
    if (map.getSource('osm')) { map.getSource('osm').setData(fc); return; }
    map.addSource('osm', { type: 'geojson', data: fc });
    const F = 'Noto Sans Bold';
    const L = (o) => map.addLayer(o);
    L({ id: 'piste-area', type: 'fill', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'area'], 1]], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 } });
    L({ id: 'piste-other', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'down'], 0], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' }, paint: { 'line-color': '#7b4bb3', 'line-width': 2, 'line-dasharray': [2, 2] } });
    L({ id: 'piste-casing', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 6, 16, 9], 'line-opacity': 0.85 } });
    L({ id: 'piste', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 14, 3.5, 16, 6] } });
    L({ id: 'lift', type: 'line', source: 'osm', filter: ['==', ['get', 'kind'], 'lift'],
      paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 'w'], 0.6], 14, ['get', 'w'], 16, ['*', ['get', 'w'], 1.5]] } });
    L({ id: 'lift-drag', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'lift'], ['==', ['get', 'drag'], 1]],
      paint: { 'line-color': '#fff', 'line-width': 1, 'line-dasharray': [1, 2] } });
    L({ id: 'station', type: 'symbol', source: 'osm', filter: ['==', ['get', 'kind'], 'station'], minzoom: 12,
      layout: { 'icon-image': 'station', 'icon-size': 0.8, 'icon-allow-overlap': true } });
    L({ id: 'piste-label', type: 'symbol', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]], minzoom: 13,
      layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'label'], ''], 'text-font': [F], 'text-size': 12, 'symbol-spacing': 300 },
      paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#fff', 'text-halo-width': 1.6 } });
    L({ id: 'piste-ref', type: 'symbol', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['!=', ['get', 'ref'], '']], minzoom: 12,
      layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'ref'], 'text-font': [F], 'text-size': 12, 'text-allow-overlap': false },
      paint: { 'text-color': '#fff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 3 } });
    L({ id: 'lift-label', type: 'symbol', source: 'osm', filter: ['==', ['get', 'kind'], 'lift'], minzoom: 12,
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'label'], 'text-font': [F], 'text-size': 12, 'text-offset': [0, -0.9] },
      paint: { 'text-color': '#111', 'text-halo-color': '#fff', 'text-halo-width': 1.8 } });
    L({ id: 'resto', type: 'symbol', source: 'osm', filter: ['==', ['get', 'kind'], 'resto'], minzoom: 11.5,
      layout: { 'icon-image': 'resto', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.6, 15, 1], 'icon-allow-overlap': true,
        'text-field': ['step', ['zoom'], '', 14, ['get', 'label']], 'text-font': [F], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.2], 'text-optional': true },
      paint: { 'text-color': '#b0261a', 'text-halo-color': '#fff', 'text-halo-width': 1.6 } });
    applyLayerPrefs();
  };
  whenStyle(after);
}

const CLICK_LAYERS = ['resto', 'station', 'lift', 'piste', 'piste-other', 'piste-area'];
map.on('click', e => {
  const p = e.point, pad = 10;
  const layers = CLICK_LAYERS.filter(l => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
  if (!layers.length) return;
  const fs = map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers });
  if (!fs.length) return;
  const order = { resto: 0, station: 1, lift: 2, piste: 3 };
  fs.sort((a, b) => (order[a.properties.kind] ?? 9) - (order[b.properties.kind] ?? 9));
  showFeature(fs[0].properties.fid);
});
for (const l of CLICK_LAYERS) {
  map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
}

// ---------- גיליון תחתון ----------
const sheet = $('sheet');
function openSheet(title, html) { $('sheetTitle').textContent = title; $('sheetBody').innerHTML = html; sheet.classList.add('open'); $('sheetBody').scrollTop = 0; }
function closeSheet() { sheet.classList.remove('open'); }
$('sheetClose').onclick = closeSheet;
// החלקה למטה סוגרת
{ let y0 = null; sheet.addEventListener('touchstart', e => { if ($('sheetBody').scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchend', e => { if (y0 != null && e.changedTouches[0].clientY - y0 > 70) closeSheet(); y0 = null; }, { passive: true }); }

function kv(rows) { return '<dl class="kv">' + rows.filter(r => r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('') + '</dl>'; }
function navLinks(ll) {
  const q = ll[1].toFixed(5) + ',' + ll[0].toFixed(5);
  return `<div class="btns"><button class="btn alt" data-fly="${ll[0]},${ll[1]}">הצג במפה</button>
  <a class="btn alt" style="display:grid;place-items:center;text-decoration:none" href="https://www.google.com/maps/search/?api=1&query=${q}" target="_blank" rel="noopener">פתח ב-Google Maps</a></div>`;
}
function endsInfo(coords) {
  const a = elev(coords[0]), b = elev(coords[coords.length - 1]);
  if (a == null || b == null || (a === 0 && b === 0)) return null;
  return { a, b, top: Math.max(a, b), bottom: Math.min(a, b), drop: Math.abs(a - b) };
}

function showFeature(fid) {
  const f = DB.byId.get(fid); if (!f) return;
  const t = f.tags;
  if (f.kind === 'piste') {
    const type = t['piste:type'];
    const d = type === 'downhill' ? (DIFF[t['piste:difficulty']] || DIFF_UNKNOWN) : null;
    const len = f.area ? null : lineLen(f.coords);
    const ei = f.area ? null : endsInfo(f.coords);
    const name = t['piste:name'] || t.name || (t['piste:ref'] || t.ref ? 'מסלול ' + (t['piste:ref'] || t.ref) : (PISTE_TYPE[type] || 'מסלול'));
    let h = '';
    if (d) h += `<span class="badge" style="background:${d.color}">${esc(d.ch)} · ${esc(d.he)}</span>`;
    h += kv([
      ['סוג', esc(PISTE_TYPE[type] || type)],
      ['מספר', esc(t['piste:ref'] || t.ref || '')],
      ['אורך', len ? fmtM(len) : ''],
      ['ירידה אנכית', ei ? '≈ ' + Math.round(ei.drop) + ' מ\'' : ''],
      ['גובה', ei ? `${Math.round(ei.top).toLocaleString('he')} ← ${Math.round(ei.bottom).toLocaleString('he')} מ'` : ''],
      ['שיפוע ממוצע', ei && len ? Math.round(ei.drop / len * 100) + '%' : ''],
      ['טיפוח', esc(GROOM[t['piste:grooming']] || '')],
      ['תאורת לילה', t['piste:lit'] === 'yes' ? 'כן' : ''],
      ['הערות', esc(t.description || t['piste:description'] || '')]
    ]);
    if (d && (t['piste:difficulty'] === 'freeride' || t['piste:difficulty'] === 'extreme'))
      h += '<div class="explain">מסלול Itinéraire: מסומן אבל לא מטופח ולא מסוכנן ממפולות כמו מסלול רגיל. כדאי לגלוש בו רק עם ניסיון ובתנאים טובים.</div>';
    if (!d && type) h += `<div class="explain">${type === 'skitour' ? 'מסלול עלייה בסקי-טורינג, לא מסלול גלישה רגיל.' : 'זה לא מסלול גלישה בירידה.'}</div>`;
    h += navLinks(f.coords[Math.floor(f.coords.length / 2)]);
    openSheet(name, h);
  } else if (f.kind === 'lift') {
    const L = LIFT[f.ltype] || { he: 'מעלית', fr: '', ex: '' };
    const len = lineLen(f.coords), ei = endsInfo(f.coords);
    const dur = t['aerialway:duration'];
    const h = `<span class="badge" style="background:#222">${esc(L.he)}</span> <span class="note">${esc(L.fr)}</span>` +
      `<div class="explain">${esc(L.ex)}</div>` +
      kv([
        ['אורך', fmtM(len)],
        ['הפרש גובה', ei ? '≈ ' + Math.round(ei.drop) + ' מ\'' : ''],
        ['תחנה עליונה', ei ? '≈ ' + Math.round(ei.top).toLocaleString('he') + ' מ\'' : ''],
        ['מקומות בתא/כיסא', esc(t['aerialway:occupancy'] || '')],
        ['קיבולת לשעה', t['aerialway:capacity'] ? esc(t['aerialway:capacity']) + ' איש' : ''],
        ['זמן נסיעה', dur ? esc(String(dur).replace(/^PT?/, '').replace('M', ' דק\'')) + (/^\d+$/.test(dur) ? ' דק\'' : '') : ''],
        ['כיסוי (בועה)', t['aerialway:bubble'] === 'yes' ? 'כן' : ''],
        ['מושבים מחוממים', t['aerialway:heating'] === 'yes' ? 'כן' : ''],
        ['מיועד', t['aerialway:access'] === 'exit' ? 'ירידה' : '']
      ]) + navLinks(f.coords[Math.floor(f.coords.length / 2)]);
    openSheet(t.name || L.he, h);
  } else if (f.kind === 'resto') {
    const ll = f.coords[0], e = elev(ll);
    const site = t.website || t['contact:website'];
    const phone = t.phone || t['contact:phone'];
    const h = `<span class="badge" style="background:#e8432f">${esc(AMEN[t.amenity] || 'מסעדה')}</span>` +
      kv([
        ['גובה', e ? '≈ ' + Math.round(e).toLocaleString('he') + ' מ\'' + (e > 1700 ? ' (על ההר)' : ' (בכפר)') : ''],
        ['מטבח', esc((t.cuisine || '').replace(/;/g, ', '))],
        ['שעות', t.opening_hours ? `<span dir="ltr">${esc(t.opening_hours)}</span>` : ''],
        ['טלפון', phone ? `<a dir="ltr" href="tel:${esc(phone.replace(/\s/g, ''))}">${esc(phone)}</a>` : ''],
        ['אתר', site ? `<a dir="ltr" href="${esc(/^https?:/.test(site) ? site : 'https://' + site)}" target="_blank" rel="noopener">${esc(site.replace(/^https?:\/\//, '').slice(0, 40))}</a>` : ''],
        ['ישיבה בחוץ', t.outdoor_seating === 'yes' ? 'יש' : '']
      ]) + (dist(ll, myPos ? [myPos.lon, myPos.lat] : ll) > 30 && myPos ? `<p class="note">מרחק ממך באוויר: ${fmtM(dist([myPos.lon, myPos.lat], ll))}</p>` : '') +
      navLinks(ll);
    openSheet(t.name || AMEN[t.amenity] || 'מסעדה', h);
  } else if (f.kind === 'station') {
    const ll = f.coords[0], e = elev(ll);
    openSheet(t.name, '<span class="badge" style="background:#222">תחנת מעלית</span>' + kv([['גובה', e ? '≈ ' + Math.round(e).toLocaleString('he') + ' מ\'' : '']]) + navLinks(ll));
  }
  const ll = f.coords[Math.floor(f.coords.length / 2)];
  highlight(f.coords, f.kind);
  if (!map.getBounds().contains(ll)) map.easeTo({ center: ll, duration: 600 });
}
function highlight(coords, kind) {
  const g = coords.length === 1 ? { type: 'Point', coordinates: coords[0] } : { type: 'LineString', coordinates: coords };
  const data = { type: 'Feature', geometry: g, properties: {} };
  if (!map.getSource('hl')) {
    map.addSource('hl', { type: 'geojson', data });
    map.addLayer({ id: 'hl-line', type: 'line', source: 'hl', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#ffd400', 'line-width': 10, 'line-opacity': 0.55 } }, map.getLayer('piste-casing') ? 'piste-casing' : undefined);
    map.addLayer({ id: 'hl-pt', type: 'circle', source: 'hl', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 18, 'circle-color': '#ffd400', 'circle-opacity': 0.45 } });
  } else map.getSource('hl').setData(data);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-fly]'); if (b) { const [x, y] = b.dataset.fly.split(',').map(Number); flyTo([x, y], 15); closeSheet(); }
  const f = e.target.closest('[data-fid]'); if (f) showFeature(f.dataset.fid);
  const fr = e.target.closest('[data-friend]'); if (fr) { const p = friends.get(fr.dataset.friend); if (p) { flyTo([p.lon, p.lat], 15.5); closeSheet(); } }
});
function flyTo(ll, z) { map.flyTo({ center: ll, zoom: z, pitch: is3d ? 60 : 0, duration: 1600, essential: true }); }

// ---------- חיפוש ורשימות ----------
let searchTab = 'lift';
$('btnSearch').onclick = () => {
  openSheet('חיפוש', `<input class="t" id="search" type="search" placeholder="שם מסלול, מעלית או מסעדה…" autocomplete="off">
  <div class="tabs" id="stabs">${[['lift', 'מעליות'], ['piste', 'מסלולים'], ['resto', 'מסעדות']].map(([k, v]) => `<button data-tab="${k}" class="${k === searchTab ? 'sel' : ''}">${v}</button>`).join('')}</div>
  <div id="sres"></div>`);
  const run = () => renderSearch($('search').value.trim());
  $('search').addEventListener('input', run);
  $('stabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (!b) return; searchTab = b.dataset.tab; for (const x of $('stabs').children) x.classList.toggle('sel', x === b); run(); };
  run();
};
function renderSearch(q) {
  const ql = q.toLowerCase();
  const items = [];
  const seen = new Set();
  for (const [fid, f] of DB.byId) {
    if (f.kind !== searchTab) continue;
    const t = f.tags;
    const name = t['piste:name'] || t.name || '';
    const ref = t['piste:ref'] || t.ref || '';
    if (f.kind === 'piste' && (t['piste:type'] !== 'downhill' || (!name && !ref))) continue;
    if (!name && f.kind !== 'piste') continue;
    if (ql && !(name.toLowerCase().includes(ql) || ref.toLowerCase() === ql)) continue;
    const key = f.kind + name + ref; if (seen.has(key)) continue; seen.add(key);
    let sub = '', sw = '';
    if (f.kind === 'lift') sub = (LIFT[f.ltype] || {}).he || '';
    if (f.kind === 'piste') { const d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN; sub = d.he; sw = `<span class="sw" style="background:${d.color}"></span>`; }
    if (f.kind === 'resto') sub = AMEN[t.amenity] || '';
    const ll = f.coords[0];
    const dm = myPos ? dist([myPos.lon, myPos.lat], ll) : null;
    items.push({ fid, name: (ref && f.kind === 'piste' ? ref + ' · ' : '') + (name || ''), sub, sw, dm });
  }
  items.sort((a, b) => (a.dm ?? 0) - (b.dm ?? 0) || a.name.localeCompare(b.name));
  const el = $('sres'); if (!el) return;
  el.innerHTML = items.length ? items.slice(0, 120).map(i => `<button class="row" data-fid="${esc(i.fid)}">${i.sw}<span class="grow">${esc(i.name)}<div class="sub">${esc(i.sub)}</div></span>${i.dm != null ? `<span class="sub">${fmtM(i.dm)}</span>` : ''}</button>`).join('')
    : `<p class="note">${DB.byId.size ? 'לא נמצא.' : 'הנתונים עדיין נטענים…'}</p>`;
}

$('btnPlaces').onclick = () => {
  openSheet('קפיצה לאזור', PLACES.map(([fr, he, x, y]) => `<button class="row" data-fly="${x},${y}"><span class="grow">${esc(he)}<div class="sub" dir="ltr" style="text-align:end">${esc(fr)}</div></span></button>`).join('') +
    `<button class="row" id="allArea"><span class="grow"><b>כל 4 העמקים</b></span></button><p class="note">מיקומי האזורים משוערים.</p>`);
  $('allArea').onclick = () => { map.flyTo({ ...START, pitch: is3d ? START.pitch : 0, duration: 1600 }); closeSheet(); };
};

// ---------- מקרא ----------
$('btnLegend').onclick = () => {
  const d = ['easy', 'intermediate', 'advanced', 'freeride'].map(k => `<div class="row"><span class="sw" style="background:${DIFF[k].color}"></span><span class="grow"><b>${DIFF[k].ch}</b> – ${esc(DIFF[k].he)}</span></div>`).join('');
  const l = ['cable_car', 'gondola', 'chair_lift', 'mixed_lift', 'drag_lift'].map(k => `<div class="row" style="align-items:flex-start"><span class="sw${LIFT_STYLE[k] ? '' : ' dash'}" style="background:#222;margin-top:10px"></span><span class="grow"><b>${esc(LIFT[k].he)}</b> <span class="sub">${esc(LIFT[k].fr)}</span><div class="sub">${esc(LIFT[k].ex)}</div></span></div>`).join('');
  openSheet('מקרא והסברים', `<h3>צבעי מסלולים בשווייץ</h3>${d}
  <p class="note">בשווייץ אין בדרך כלל מסלולים ירוקים. כחול הוא הקל ביותר.</p>
  <h3>סוגי מעליות</h3>${l}
  <h3>סימנים נוספים</h3>
  <div class="row"><span class="av" style="background:#e8432f">🍴</span><span class="grow">מסעדה, בית קפה או בר. לחצו לפרטים.</span></div>
  <div class="row"><span class="sw" style="background:#fff;border:2px solid #111;height:14px;width:14px"></span><span class="grow">תחנת מעלית</span></div>
  <div class="row"><span class="av" style="background:#1a73e8">•</span><span class="grow">אתם (המיקום שלכם)</span></div>
  <div class="row"><span class="av" style="background:#12a150">א</span><span class="grow">חבר. לחצו כדי לראות מתי עודכן ובאיזה מרחק הוא</span></div>
  <p class="note">לחיצה על כל קו או סימן במפה מציגה עליו פרטים. גוררים עם שתי אצבעות למעלה ולמטה כדי להטות את התצוגה ולסובב אותה.</p>
  <p class="note">הנתונים מ-OpenStreetMap ויכולים להיות חסרים או לא מעודכנים. בכל מקרה של ספק, המפה הרשמית ושלטי האתר קובעים.</p>`);
};

// ---------- שכבות ----------
const layerPrefs = store.get('layers', { sat: false, snow: false, other: false, resto: true });
function setVis(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
function applyLayerPrefs() {
  setVis('sat', layerPrefs.sat); setVis('topo', !layerPrefs.sat);
  setVis('snowmap', layerPrefs.snow);
  setVis('piste-other', layerPrefs.other);
  setVis('resto', layerPrefs.resto);
}
let styleReady = !!(map.isStyleLoaded && map.isStyleLoaded());
const whenStyle = fn => styleReady ? fn() : map.once('style.load', fn);
const onStyle = () => { styleReady = true; addIcons(); applyLayerPrefs(); };
if (styleReady) onStyle(); else map.once('style.load', onStyle);
$('btnLayers').onclick = () => {
  const tg = (id, label, on) => `<label class="tog"><span>${label}</span><input type="checkbox" id="${id}" ${on ? 'checked' : ''}></label>`;
  openSheet('שכבות והגדרות', tg('tSat', 'צילום לוויין', layerPrefs.sat) + tg('tResto', 'מסעדות וברים', layerPrefs.resto) +
    tg('tOther', 'סקי-טורינג, קרוס-קאנטרי ומזחלות', layerPrefs.other) + tg('tSnow', 'שכבת מסלולים חלופית (OpenSnowMap)', layerPrefs.snow) +
    `<div class="btns"><button class="btn alt" id="reData">רענן נתוני מסלולים</button></div>
    <p class="note">הנתונים נשמרים בטלפון אחרי הטעינה הראשונה, כך שהמסלולים יופיעו גם בלי קליטה. רקע המפה צריך אינטרנט.</p>`);
  const bind = (id, k, fn) => $(id).onchange = e => { layerPrefs[k] = e.target.checked; store.set('layers', layerPrefs); fn(); };
  bind('tSat', 'sat', applyLayerPrefs); bind('tResto', 'resto', applyLayerPrefs); bind('tOther', 'other', applyLayerPrefs); bind('tSnow', 'snow', applyLayerPrefs);
  $('reData').onclick = () => { closeSheet(); loadData(true); };
};

// ---------- המיקום שלי ----------
let myPos = null, watchId = null, meMarker = null, follow = false;
function startGeo() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(onPos, err => {
    if (err.code === 1) status('אין הרשאת מיקום. אפשרו גישה למיקום לדפדפן בהגדרות הטלפון.', 6000);
    else status('לא מצליח לקבל מיקום GPS…', 3000);
    if (err.code === 1) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}
function onPos(p) {
  const first = !myPos;
  myPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude, spd: p.coords.speed, t: Date.now() };
  if (!meMarker) {
    const el = document.createElement('div'); el.className = 'fm me';
    el.innerHTML = '<div class="b"></div><div class="n">אני</div>';
    meMarker = new maplibregl.Marker({ element: el, anchor: 'top' }).setLngLat([myPos.lon, myPos.lat]).addTo(map);
    styleMe();
  } else meMarker.setLngLat([myPos.lon, myPos.lat]);
  if ((first && $('btnMe').dataset.want) || follow) map.easeTo({ center: [myPos.lon, myPos.lat], zoom: Math.max(map.getZoom(), 14.5), duration: 800 });
  maybePublish();
}
function styleMe() {
  if (!meMarker) return;
  const el = meMarker.getElement(), b = el.querySelector('.b'), named = !!me.name;
  b.textContent = named ? me.emoji : '';
  b.classList.toggle('emo', named);
  b.style.borderColor = named ? me.color : '';
  el.querySelector('.n').hidden = !named;
}
$('btnMe').onclick = () => {
  $('btnMe').dataset.want = '1';
  if (!myPos) { startGeo(); status('מחפש את המיקום שלך…', 4000); return; }
  follow = !follow; $('btnMe').classList.toggle('active', follow);
  map.easeTo({ center: [myPos.lon, myPos.lat], zoom: Math.max(map.getZoom(), 14.5), duration: 800 });
};
map.on('dragstart', () => { if (follow) { follow = false; $('btnMe').classList.remove('active'); } });

// ---------- חברים: מיקום חי מוצפן ----------
const me = store.get('me', null) || { id: Math.random().toString(36).slice(2, 10), name: '', color: COLORS[Math.floor(Math.random() * COLORS.length)] };
if (!me.emoji) me.emoji = EMOJIS[Math.floor(Math.random() * 12)];
const okEmoji = e => typeof e === 'string' && /^[^\x00-\x7F]{1,16}$/.test(e);
let room = (location.hash.match(/g=([A-Za-z0-9]{6,40})/) || [])[1] || store.get('room', '');
let sharing = store.get('sharing', false);
if (room) store.set('room', room);
const friends = new Map();   // id -> {name,color,lat,lon,alt,acc,t,marker}
let topic = '', aesKey = null, clients = [], lastPub = null, hbTimer = null, wakeLock = null;

const enc = new TextEncoder(), dec = new TextDecoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function deriveRoom(code) {
  const th = await crypto.subtle.digest('SHA-256', enc.encode('4vallees-topic:' + code));
  topic = 'fv4x/' + hex(th).slice(0, 28);
  const kh = await crypto.subtle.digest('SHA-256', enc.encode('4vallees-key:' + code));
  aesKey = await crypto.subtle.importKey('raw', kh, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
async function unseal(buf) {
  const u = new Uint8Array(buf);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, aesKey, u.slice(12));
  return JSON.parse(dec.decode(pt));
}
function newRoomCode() {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...crypto.getRandomValues(new Uint8Array(12))].map(b => a[b % a.length]).join('');
}
function shareLink() { return location.origin + location.pathname + '#g=' + room; }

async function connectRoom() {
  disconnect();
  if (!room || !window.mqtt || !crypto.subtle) { updateNet(); return; }
  await deriveRoom(room);
  clients = BROKERS.map(url => {
    const c = mqtt.connect(url, { clientId: 'fv4_' + me.id + '_' + Math.random().toString(36).slice(2, 6), clean: true, keepalive: 30, reconnectPeriod: 5000, connectTimeout: 10000, protocolVersion: 4 });
    c.on('connect', () => { c.subscribe(topic + '/#', { qos: 0 }); updateNet(); if (sharing && myPos) publish(true); });
    c.on('close', updateNet); c.on('offline', updateNet); c.on('error', e => console.warn('mqtt', url, e && e.message));
    c.on('message', onMessage);
    return c;
  });
  updateNet();
  clearInterval(hbTimer);
  hbTimer = setInterval(() => { if (sharing && myPos) publish(true); refreshFriends(); }, HEARTBEAT_MS);
}
function disconnect() { for (const c of clients) try { c.end(true); } catch {} clients = []; }
async function onMessage(t, payload) {
  const id = t.split('/').pop();
  if (id === me.id) return;
  if (!payload || !payload.length) { removeFriend(id); return; }
  let m; try { m = await unseal(payload); } catch { return; }
  if (!m || m.id !== id || typeof m.lat !== 'number' || typeof m.lon !== 'number') return;
  const old = friends.get(id);
  if (old && old.t >= m.t) return;            // הודעה ישנה (הגיעה מהברוקר השני)
  if (Date.now() - m.t > GONE_HOURS * 3600e3) return;
  const f = Object.assign(old || {}, { id, name: String(m.name || '?').slice(0, 24), emoji: okEmoji(m.emoji) ? m.emoji : '', color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#555', lat: m.lat, lon: m.lon, alt: m.alt, acc: m.acc, t: m.t, spd: m.spd });
  friends.set(id, f);
  drawFriend(f);
  updateCount();
  if (sheet.classList.contains('open') && $('friendList')) renderFriendList();
}
function drawFriend(f) {
  const stale = Date.now() - f.t > STALE_MIN * 60e3;
  if (!f.marker) {
    const el = document.createElement('div'); el.className = 'fm';
    el.innerHTML = '<div class="b"></div><div class="n"></div>';
    el.addEventListener('click', ev => { ev.stopPropagation(); showFriend(f.id); });
    f.marker = new maplibregl.Marker({ element: el, anchor: 'top' }).setLngLat([f.lon, f.lat]).addTo(map);
  }
  const el = f.marker.getElement(), b = el.querySelector('.b');
  b.classList.toggle('emo', !!f.emoji);
  b.style.background = f.emoji ? '' : f.color;
  b.style.borderColor = f.emoji ? f.color : '';
  b.textContent = f.emoji || (f.name.trim()[0] || '?').toUpperCase();
  el.querySelector('.n').textContent = f.name + (stale ? ' · ' + ago(f.t) : '');
  el.classList.toggle('stale', stale);
  glide(f.marker, [f.lon, f.lat]);
}
// תנועה חלקה של סמן למיקום החדש
function glide(marker, to) {
  const from = marker.getLngLat();
  const d = dist([from.lng, from.lat], to);
  cancelAnimationFrame(marker._raf);
  if (d < 1 || d > 3000 || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) { marker.setLngLat(to); return; }
  const t0 = performance.now(), dur = 900;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    marker.setLngLat([from.lng + (to[0] - from.lng) * e, from.lat + (to[1] - from.lat) * e]);
    if (k < 1) marker._raf = requestAnimationFrame(step);
  };
  marker._raf = requestAnimationFrame(step);
}
function removeFriend(id) { const f = friends.get(id); if (f && f.marker) f.marker.remove(); friends.delete(id); updateCount(); }
function refreshFriends() {
  for (const f of friends.values()) { if (Date.now() - f.t > GONE_HOURS * 3600e3) removeFriend(f.id); else drawFriend(f); }
  if (sheet.classList.contains('open') && $('friendList')) renderFriendList();
}
function updateCount() { $('friendsCount').textContent = friends.size ? `${friends.size} חברים` : 'חברים'; }
function updateNet() {
  const on = clients.filter(c => c.connected).length;
  $('netDot').className = 'dot ' + (!room ? '' : on === 2 ? 'on' : on === 1 ? 'mid' : 'off');
}
function maybePublish() {
  if (!sharing || !myPos || !aesKey) return;
  const moved = lastPub ? dist([lastPub.lon, lastPub.lat], [myPos.lon, myPos.lat]) : Infinity;
  const dt = lastPub ? Date.now() - lastPub.t : Infinity;
  if (dt > PUB_MIN_MS && (moved > PUB_MIN_M || dt > HEARTBEAT_MS)) publish();
}
async function publish(force) {
  if (!myPos || !aesKey || !clients.length) return;
  if (!force && lastPub && Date.now() - lastPub.t < PUB_MIN_MS) return;
  const msg = { id: me.id, name: me.name || 'בלי שם', color: me.color, emoji: me.emoji, lat: +myPos.lat.toFixed(6), lon: +myPos.lon.toFixed(6), alt: myPos.alt ? Math.round(myPos.alt) : null, acc: Math.round(myPos.acc || 0), spd: myPos.spd != null ? Math.round(myPos.spd * 3.6) : null, t: Date.now() };
  const live = clients.filter(c => c.connected);
  if (!live.length) return;                 // עוד לא מחובר – ננסה שוב כשהחיבור יעלה
  const payload = await seal(msg);
  for (const c of live) c.publish(topic + '/' + me.id, payload, { qos: 0, retain: true });
  lastPub = { lat: myPos.lat, lon: myPos.lon, t: msg.t };
}
function clearMine() { for (const c of clients) if (c.connected) c.publish(topic + '/' + me.id, new Uint8Array(0), { qos: 0, retain: true }); }

async function setWake(on) {
  try {
    if (on && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); }
    else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { status('המכשיר לא מאפשר להשאיר מסך דלוק מהדפדפן', 3000); }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (store.get('wake', false)) setWake(true);
    if (sharing && myPos) publish(true);
    refreshFriends();
  }
});

function showFriend(id) {
  const f = friends.get(id); if (!f) return;
  const mine = myPos ? [myPos.lon, myPos.lat] : null, ll = [f.lon, f.lat];
  const e = elev(ll), me_e = mine ? elev(mine) : null;
  let rel = '';
  if (mine) {
    const d = dist(mine, ll);
    rel = fmtM(d) + ' ' + dirName(bearingTo(mine, ll));
    if (e != null && me_e != null && Math.abs(e - me_e) > 30) rel += ` · ${Math.round(Math.abs(e - me_e))} מ' ${e > me_e ? 'מעליך' : 'מתחתיך'}`;
  }
  const near = nearestNamed(ll);
  openSheet((f.emoji ? f.emoji + ' ' : '') + f.name, kv([
    ['עודכן', ago(f.t)],
    ['גובה', e ? '≈ ' + Math.round(e).toLocaleString('he') + ' מ\'' : (f.alt ? f.alt + ' מ\' (GPS)' : '')],
    ['ליד', near ? esc(near) : ''],
    ['ממך', rel],
    ['מהירות', f.spd != null && f.spd > 3 ? f.spd + ' קמ"ש' : ''],
    ['דיוק GPS', f.acc ? '± ' + f.acc + ' מ\'' : '']
  ]) + navLinks(ll));
}
function nearestNamed(ll) {
  let best = null, bd = 400;
  for (const f of DB.byId.values()) {
    if (f.kind !== 'lift' && f.kind !== 'resto' && f.kind !== 'station') continue;
    const name = f.tags.name; if (!name) continue;
    for (let i = 0; i < f.coords.length; i += Math.max(1, Math.floor(f.coords.length / 12))) {
      const d = dist(ll, f.coords[i]); if (d < bd) { bd = d; best = (f.kind === 'lift' ? (LIFT[f.ltype] || {}).he + ' ' : '') + name; }
    }
  }
  return best;
}

$('friendsBtn').onclick = () => { if (!room || !me.name) setupDialog(); else friendsSheet(); };
function friendsSheet() {
  openSheet('החברים שלי', `<div id="friendList"></div>
  <label class="tog"><span><b>שתף את המיקום שלי</b><div class="sub note" style="margin:0">רק חברי הקבוצה רואים, מוצפן</div></span><input type="checkbox" id="tShare" ${sharing ? 'checked' : ''}></label>
  <label class="tog"><span>השאר מסך דלוק (מעדכן ברציפות, צורך סוללה)</span><input type="checkbox" id="tWake" ${store.get('wake', false) ? 'checked' : ''}></label>
  <h3>הזמנת חברים</h3>
  <p class="note">שלחו לחברים את הקישור. מי שפותח אותו מצטרף לקבוצה.</p>
  <div class="btns"><button class="btn" id="bShare">שלח קישור</button><a class="btn alt" style="display:grid;place-items:center;text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('המפה שלנו ל-4 העמקים, כולל איפה כל אחד נמצא: ' + shareLink())}">וואטסאפ</a></div>
  <p class="note" dir="ltr" style="word-break:break-all;text-align:left">${esc(shareLink())}</p>
  <div class="explain"><b>חשוב:</b> המיקום מתעדכן כשהאפליקציה פתוחה על המסך. כשהטלפון נעול או שהאפליקציה ברקע, החברים רואים את המיקום האחרון ומתי הוא עודכן. כדי לעדכן, פשוט פותחים את האפליקציה לשנייה.</div>
  <div class="btns"><button class="btn alt" id="bEdit">שינוי שם, סמיילי וצבע</button><button class="btn alt" id="bLeave">יציאה מהקבוצה</button></div>`);
  renderFriendList();
  $('tShare').onchange = e => setSharing(e.target.checked);
  $('tWake').onchange = e => { store.set('wake', e.target.checked); setWake(e.target.checked); };
  $('bShare').onclick = async () => {
    const data = { title: '4 העמקים – המפה שלנו', text: 'הצטרפו למפה שלנו ל-4 העמקים:', url: shareLink() };
    try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(shareLink()); status('הקישור הועתק ✓', 2000); } } catch {}
  };
  $('bEdit').onclick = setupDialog;
  $('bLeave').onclick = () => {
    if (!$('bLeave').dataset.sure) { $('bLeave').dataset.sure = 1; $('bLeave').textContent = 'בטוח? לחצו שוב'; $('bLeave').classList.add('red'); return; }
    if (sharing) clearMine(); setSharing(false); disconnect();
    for (const id of [...friends.keys()]) removeFriend(id);
    room = ''; store.set('room', ''); history.replaceState(null, '', location.pathname); updateNet(); closeSheet();
  };
}
function renderFriendList() {
  const el = $('friendList'); if (!el) return;
  const mine = myPos ? [myPos.lon, myPos.lat] : null;
  const list = [...friends.values()].sort((a, b) => b.t - a.t);
  el.innerHTML = list.length ? list.map(f => {
    const d = mine ? fmtM(dist(mine, [f.lon, f.lat])) : '';
    const stale = Date.now() - f.t > STALE_MIN * 60e3;
    return `<button class="row" data-friend="${esc(f.id)}" style="${stale ? 'opacity:.6' : ''}"><span class="av${f.emoji ? ' emo' : ''}" style="${f.emoji ? 'border-color' : 'background'}:${esc(f.color)}">${esc(f.emoji || (f.name[0] || '?').toUpperCase())}</span><span class="grow">${esc(f.name)}<div class="sub">${ago(f.t)}</div></span><span class="sub">${d}</span></button>`;
  }).join('') : '<p class="note">עוד אין חברים על המפה. שלחו להם את הקישור למטה. כל אחד צריך לפתוח אותו ולהפעיל "שתף את המיקום שלי".</p>';
}
function setSharing(on) {
  sharing = on; store.set('sharing', on);
  if (on) { startGeo(); if (myPos) publish(true); status('משתף מיקום עם הקבוצה ✓', 2000); }
  else { clearMine(); status('שיתוף המיקום הופסק', 2000); }
}

function setupDialog() {
  let col = me.color, emo = me.emoji;
  openSheet(room && me.name ? 'הפרטים שלי' : 'הצטרפות לקבוצה', `
    <label class="f" for="nm">השם שיופיע לחברים</label>
    <input class="t" id="nm" maxlength="20" value="${esc(me.name)}" placeholder="למשל: אורי" autocomplete="nickname">
    <label class="f">הסמיילי שלך על המפה</label>
    <div class="emojis" id="emos">${EMOJIS.map(e => `<button type="button" data-e="${e}" class="${e === emo ? 'sel' : ''}" aria-label="סמיילי ${e}">${e}</button>`).join('')}</div>
    <label class="f">הצבע שלך</label>
    <div class="colors" id="cols">${COLORS.map(c => `<button type="button" style="background:${c}" data-c="${c}" class="${c === col ? 'sel' : ''}" aria-label="צבע ${c}"></button>`).join('')}</div>
    ${room ? '' : `<label class="f" for="rc">קוד קבוצה (מגיע בקישור מחבר)</label>
    <input class="t" id="rc" dir="ltr" placeholder="ריק = קבוצה חדשה" autocomplete="off">`}
    <div class="btns"><button class="btn" id="go">${room && me.name ? 'שמירה' : 'יאללה, להצטרף'}</button></div>
    <p class="note">השם, הצבע והמיקום נשלחים מוצפנים, ורק מי שיש לו את קישור הקבוצה יכול לפענח אותם.</p>`);
  $('emos').onclick = e => { const b = e.target.closest('[data-e]'); if (!b) return; emo = b.dataset.e; for (const x of $('emos').children) x.classList.toggle('sel', x === b); };
  $('cols').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; col = b.dataset.c; for (const x of $('cols').children) x.classList.toggle('sel', x === b); };
  $('go').onclick = async () => {
    const n = $('nm').value.trim(); if (!n) { $('nm').focus(); return; }
    const firstTime = !store.get('me', null);
    me.name = n; me.color = col; me.emoji = emo; store.set('me', me); styleMe();
    if (!room) {
      const rc = ($('rc').value.match(/g=([A-Za-z0-9]{6,40})/) || [])[1] || $('rc').value.trim().replace(/[^A-Za-z0-9]/g, '');
      room = rc.length >= 6 ? rc : newRoomCode();
      store.set('room', room); history.replaceState(null, '', '#g=' + room);
      await connectRoom();
      setSharing(true);
    } else if (firstTime && !sharing) setSharing(true);
    else if (sharing) publish(true);
    friendsSheet();
  };
}

// ---------- הפעלה ----------
map.once('load', () => status('', 0));
setTimeout(() => { if (loadEl.textContent === 'טוען מפה…') status('', 0); }, 8000);
{
  loadData(false);
  if (room) connectRoom();
  if (room && sharing) startGeo();
  else if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGeo(); }).catch(() => {});
  if (store.get('wake', false)) setWake(true);
  if (room && !me.name) setTimeout(setupDialog, 800);
  else if (!store.get('welcomed', false)) setTimeout(welcome, 800);
}
window.addEventListener('hashchange', () => {
  const r = (location.hash.match(/g=([A-Za-z0-9]{6,40})/) || [])[1];
  if (r && r !== room) { for (const id of [...friends.keys()]) removeFriend(id); room = r; store.set('room', r); me.name ? connectRoom() : setupDialog(); }
});
function welcome() {
  store.set('welcomed', true);
  openSheet('ברוכים הבאים ל-4 העמקים', `<p>המפה מציגה את כל האתר בתלת-ממד: מסלולים לפי צבע, מעליות לפי סוג ומסעדות. לחיצה על כל דבר במפה מציגה עליו פרטים.</p>
  <div class="btns"><button class="btn" id="wJoin">הצטרפות לחברים</button><button class="btn alt" id="wLater">אחר כך</button></div>
  <p class="note">טיפ: באייפון, לחצו על כפתור השיתוף ב-Safari ואז "הוסף למסך הבית". כך האפליקציה תיפתח כמו אפליקציה רגילה.</p>`);
  $('wJoin').onclick = setupDialog; $('wLater').onclick = closeSheet;
}
setInterval(refreshFriends, 30000);
})();
