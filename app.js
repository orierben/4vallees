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
const DATA_VERSION = 4;
const DATA_MAX_AGE = 1000 * 60 * 60 * 24 * 7; // שבוע
const OVERPASS = [
  'https://overpass.osm.ch/api/interpreter',          // השרת של OSM שווייץ – מהיר ופחות עמוס
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const STALE_MIN = 15;          // אחרי כמה דקות חבר מסומן "לא עדכני"
const GONE_HOURS = 12;         // אחרי כמה שעות לא מציגים אותו
const PUB_MIN_MS = 12000;      // שליחה לכל היותר כל 12 שניות
const PUB_MIN_M = 25;          // או כשזזתי 25 מ'
const HEARTBEAT_MS = 60000;
const EMOJIS = ['⛷️','🏂','🐻','🦊','🐧','🐼','🦁','🐸','🦄','🐯','🐨','🐵','🐺','🦅','🦉','🐶','🐱','🐷','🐮','🐙','🦖','👽','🤖','😎','🤠','🥶','🤪','👑','🔥','⭐','❄️','🍺'];
const COLORS = ['#e8432f','#1f6fe0','#12a150','#9b3fd1','#f08c00','#00a3b4','#d6336c','#5c7cfa','#2b8a3e','#795548','#111111','#e67700'];

// אזורים: המיקום המדויק נלקח מנתוני OSM (תחנה/מסעדה/מעלית בשם הזה); המספרים הם רק גיבוי
// [שם, עברית, lon, lat, ביטוי לחיפוש, 'top' = קצה עליון של מעלית / 'low' = קצה תחתון]
const PLACES = [
  ['Haute-Nendaz', 'הוט-ננדז', 7.2948, 46.1834, /^tracouet$|nendaz/, 'low'],
  ['Tracouet', 'טרקואה (2,200 מ\')', 7.2810, 46.1650, /tracouet/, 'top'],
  ['Plan du Fou', 'פלאן דו פו (2,430 מ\')', 7.2600, 46.1330, /plan.?du.?fou/, 'top'],
  ['Siviez', 'סיביֶה', 7.3260, 46.1290, /siviez/, 'low'],
  ['Veysonnaz', 'ויסונז', 7.3360, 46.1950, /veysonnaz/, 'low'],
  ['Thyon 2000', 'תיון 2000', 7.3730, 46.1810, /thyon/, 'top'],
  ['Mont-Fort', 'מון-פור (3,330 מ\')', 7.3120, 46.0830, /mont.?fort/, 'top'],
  ['Mont Gelé', 'מון ז\'לה (3,023 מ\')', 7.2700, 46.1050, /mont.?gel/, 'top'],
  ['Verbier', 'ורבייה', 7.2280, 46.0960, /m[eé]dran|verbier/, 'low'],
  ['La Tzoumaz', 'לה צומז', 7.2350, 46.1440, /tzoumaz|savoleyres/, 'low'],
  ['Bruson', 'ברוזון', 7.1830, 46.0650, /bruson/, 'low']
];
function resolvePlace(pl) {
  const [, , x, y, re, end] = pl;
  let best = null;
  for (const f of DB.byId.values()) {
    if (f.kind !== 'station' && f.kind !== 'lift' && !(f.kind === 'resto' && f.off)) continue;
    if (!re.test(norm(f.tags.name))) continue;
    const ends = f.kind === 'lift' ? [f.coords[0], f.coords[f.coords.length - 1]] : [f.coords[0]];
    for (const c of ends) {
      const e = elev(c) || 0, score = (f.kind === 'lift' ? 0 : 5000) + (end === 'top' ? e : -e);
      if (dist(c, [x, y]) < 6000 && (!best || score > best.score)) best = { c, score };
    }
  }
  return best ? best.c : [x, y];
}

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
const CUISINE = { regional: 'מקומי (ואלה)', swiss: 'שווייצרי', french: 'צרפתי', italian: 'איטלקי', pizza: 'פיצה', burger: 'המבורגרים', international: 'בינלאומי',
  fondue: 'פונדו', raclette: 'רקלט', cheese: 'גבינות', local: 'מקומי', steak_house: 'סטייקים', grill: 'גריל', sandwich: 'כריכים', coffee_shop: 'קפה', crepe: 'קרפים',
  asian: 'אסייתי', thai: 'תאילנדי', japanese: 'יפני', sushi: 'סושי', chinese: 'סיני', indian: 'הודי', mexican: 'מקסיקני', kebab: 'קבב', vegetarian: 'צמחוני', fish: 'דגים', seafood: 'פירות ים', ice_cream: 'גלידה', bakery: 'מאפים' };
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
/* שלושה סגנונות רקע באותו style (מחליפים בהסתרה, כדי לא לאבד את שכבות המסלולים):
   winter – סגנון "חורף" וקטורי: צבע לפי גובה (שלג מעל ~1300 מ'), הצללה רב-כיוונית כחולה, קווי גובה,
            יערות, אגמים, כבישים, בתים בתלת-ממד ושמות כפרים ופסגות שנשארים קריאים מכל זווית.
   sat    – צילום לוויין + הצללה עדינה.   topo – מפה טופוגרפית קלאסית. */
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
let contourUrl = null;
try {
  if (window.mlcontour) {
    const demSource = new mlcontour.DemSource({ url: DEM_URL, encoding: 'terrarium', maxzoom: 13, worker: true, cacheSize: 120 });
    demSource.setupMaplibre(maplibregl);
    contourUrl = demSource.contourProtocolUrl({ thresholds: { 11: [100, 500], 12: [50, 250], 13: [50, 250], 14: [20, 100], 15: [10, 50] }, contourLayer: 'contours', elevationKey: 'ele', levelKey: 'level' });
  }
} catch (e) { console.warn('contours', e); }
const W = 'winter', FONT = ['Noto Sans Regular'], FONTB = ['Noto Sans Bold'];
const wl = (o) => Object.assign(o, { metadata: { base: W }, layout: Object.assign({ visibility: 'visible' }, o.layout || {}) });
const style = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: Object.assign({
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap contributors · OpenFreeMap' },
    topo: { type: 'raster', tiles: ['https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://b.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://c.tile.opentopomap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' },
    sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
    snowmap: { type: 'raster', tiles: ['https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 18, attribution: '© OpenSnowMap.org' },
    dem: { type: 'raster-dem', tiles: [DEM_URL], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: 'Elevation: Mapzen Terrain Tiles (AWS Open Data)' },
    demShade: { type: 'raster-dem', tiles: [DEM_URL], tileSize: 256, maxzoom: 14, encoding: 'terrarium' }
  }, contourUrl ? { contours: { type: 'vector', tiles: [contourUrl], maxzoom: 15 } } : {}),
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#eef3f8' } },
    // --- חורף ---
    wl({ id: 'w-relief', type: 'color-relief', source: 'demShade', paint: { 'color-relief-opacity': 1, 'color-relief-color': ['interpolate', ['linear'], ['elevation'],
      300, '#aebaa6', 900, '#c3ccbd', 1250, '#dfe5e3', 1500, '#eef3f8', 2400, '#f6f9fc', 3400, '#ffffff'] } }),
    wl({ id: 'w-wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'],
      paint: { 'fill-color': '#4f6f63', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.25, 14, 0.42] } }),
    wl({ id: 'w-ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], paint: { 'fill-color': '#dff0ff', 'fill-opacity': 0.8 } }),
    wl({ id: 'w-town', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']]],
      paint: { 'fill-color': '#d9dde5', 'fill-opacity': 0.55 } }),
    wl({ id: 'w-shade', type: 'hillshade', source: 'demShade', paint: { 'hillshade-method': 'multidirectional', 'hillshade-exaggeration': 0.45,
      'hillshade-shadow-color': ['#2a4a78', '#3a5f92', '#5079ad', '#6a8fbf'], 'hillshade-highlight-color': ['#ffffff', '#ffffff', '#f2f7ff', '#ffffff'],
      'hillshade-illumination-direction': [270, 315, 0, 45], 'hillshade-illumination-altitude': [30, 30, 30, 30] } }),
    wl({ id: 'w-water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#6fa3d8' } }),
    wl({ id: 'w-river', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 11, paint: { 'line-color': '#6fa3d8', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 2] } }),
    ...(contourUrl ? [
      wl({ id: 'w-contour', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 11,
        paint: { 'line-color': '#5f7ea6', 'line-opacity': ['match', ['get', 'level'], 1, 0.42, 0.18], 'line-width': ['match', ['get', 'level'], 1, 0.9, 0.5] } }),
      wl({ id: 'w-contour-lbl', type: 'symbol', source: 'contours', 'source-layer': 'contours', minzoom: 13, filter: ['>', ['get', 'level'], 0],
        layout: { 'symbol-placement': 'line', 'text-field': ['concat', ['number-format', ['get', 'ele'], {}], ''], 'text-font': FONT, 'text-size': 10 },
        paint: { 'text-color': '#5f7ea6', 'text-halo-color': '#f4f8fc', 'text-halo-width': 1.2 } })
    ] : []),
    wl({ id: 'w-road', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor']]],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#9aa6b8', '#b7c0cd'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, ['match', ['get', 'class'], ['motorway', 'trunk'], 1.2, 0.3], 15, ['match', ['get', 'class'], ['motorway', 'trunk'], 4, 2]] } }),
    wl({ id: 'w-bldg', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 14,
      paint: { 'fill-extrusion-color': '#dfe3ea', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.9 } }),
    // --- לוויין / טופו ---
    { id: 'topo', type: 'raster', source: 'topo', metadata: { base: 'topo' }, layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.3 } },
    { id: 'sat', type: 'raster', source: 'sat', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'raster-contrast': 0.08, 'raster-saturation': -0.1 } },
    { id: 'sat-shade', type: 'hillshade', source: 'demShade', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'hillshade-exaggeration': 0.25, 'hillshade-shadow-color': '#1d2c44' } },
    { id: 'snowmap', type: 'raster', source: 'snowmap', layout: { visibility: 'none' } },
    // --- שמות (מעל הכול, בכל הסגנונות חוץ מטופו) ---
    { id: 'peak', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10.5, metadata: { base: 'labels' }, filter: ['has', 'name'],
      layout: { 'text-field': ['concat', '▲ ', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10, 14, 12], 'text-anchor': 'bottom', 'text-max-width': 9 },
      paint: { 'text-color': '#2b3a55', 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.6 } },
    { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place', metadata: { base: 'labels' }, filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet']]],
      layout: { 'text-field': ['coalesce', ['get', 'name:fr'], ['get', 'name']], 'text-font': FONTB, 'text-size': ['match', ['get', 'class'], ['city', 'town'], 15, 'village', 13, 11.5], 'text-max-width': 8 },
      paint: { 'text-color': '#0e2a47', 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 2 } }
  ],
  terrain: { source: 'dem', exaggeration: EXAG },
  sky: { 'sky-color': '#2f6fc0', 'horizon-color': '#d9e9f8', 'fog-color': '#eef4fb', 'sky-horizon-blend': 0.55, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.25, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 9, 1, 13, 0.6, 15, 0.2] }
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
  // התבליט נשאר פעיל גם ב-2D, כדי שהגבהים והירידות של מסלולים ומעליות יחושבו תמיד
  map.easeTo(is3d ? { pitch: 60, duration: 700 } : { pitch: 0, bearing: 0, duration: 700 });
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
  map.addImage('resto-star', makeIcon((g, s) => {
    g.fillStyle = '#e8432f'; g.strokeStyle = '#f5b400'; g.lineWidth = 5;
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
  return `[out:json][timeout:120];
rel["piste:type"](${b})->.pr;
(
way["piste:type"](${b});
way(r.pr);
way["aerialway"~"^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet|zip_line)$"](${b});
way["railway"="funicular"](${b});
node["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"](${b});
way["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"](${b});
node["aerialway"="station"](${b});
);out tags geom;
.pr out body;`;
}
async function fetchOverpass() {
  const body = 'data=' + encodeURIComponent(overpassQuery());
  let lastErr;
  for (const url of [...OVERPASS, ...OVERPASS]) {
    if (lastErr) await new Promise(r => setTimeout(r, 2500));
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

// אזורי סקי שכנים שאינם חלק מ-4 העמקים ונכנסים למלבן החיפוש (אוברונאז/פולי, ואל דה באן הדרומי, לאק דה דיקס)
const EXCLUDE = [[7.0, 46.10, 7.185, 46.30], [7.24, 46.0, 7.50, 46.055], [7.38, 46.0, 7.50, 46.11]];
function outside4V(el) {
  const pts = el.type === 'node' ? [[el.lon, el.lat]] : (el.geometry || []).map(p => [p.lon, p.lat]);
  if (!pts.length) return false;
  const probe = [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];
  return EXCLUDE.some(([w, s, e, n]) => probe.every(([x, y]) => x >= w && x <= e && y >= s && y <= n));
}
function toFeatures(els) {
  const out = [];
  // מסלולים שמוגדרים כ"רלציה" ב-OSM: השם, המספר והקושי יושבים לפעמים רק עליה – מורישים אותם לקטעים
  const relOf = new Map();
  for (const el of els) if (el.type === 'relation' && el.tags && el.tags['piste:type'] && el.members) {
    const rt = el.tags, inh = { 'piste:type': rt['piste:type'] };
    for (const k of ['piste:difficulty', 'piste:grooming', 'piste:lit']) if (rt[k]) inh[k] = rt[k];
    const nm = rt['piste:name'] || rt.name; if (nm) inh['piste:name'] = nm;
    const rf = rt['piste:ref'] || rt.ref; if (rf) inh['piste:ref'] = rf;
    for (const m of el.members) if (m.type === 'way' && (!relOf.has(m.ref) || rt['piste:type'] === 'downhill')) relOf.set(m.ref, inh);
  }
  for (const el of els) {
    if (el.type === 'relation' || outside4V(el)) continue;
    let t = el.tags || {};
    if (el.type === 'way' && relOf.has(el.id) && !t.aerialway && !t.amenity) {
      const inh = relOf.get(el.id);
      if (!t['piste:type'] || t['piste:type'] === inh['piste:type']) t = Object.assign({}, inh, t);
    }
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

// מסעדות הר מוכרות (מאתרי התיירות הרשמיים nendaz.ch / myswitzerland.com ו-skiresort): מסמנים ומעשירים בפרטים מאומתים
const OFFICIAL = [
  [/tracouet/, { alt: 2200, phone: '+41 27 289 52 57', hours: 'כל יום 08:45–16:30', he: 'בראש הגונדולה של טרקואה. מרפסת גדולה, שירות עצמי ומגרש משחקים לילדים.' }],
  [/plan.?du.?fou/, { alt: 2430, phone: '+41 27 289 52 46', hours: 'כל יום 08:45–16:15', he: 'בראש הגונדולה של Plan du Fou, עם נוף של 360° על האלפים.' }],
  [/combatseline/, { alt: 2200, he: 'בראש רכבל הכיסאות Combatseline, מרפסת רחבה ותפריט לילדים.' }],
  [/gentianes/, { alt: 2950, he: 'בין ורבייה לננדז, בדרך למון-פור.' }],
  [/igloo|igl[uo]/, { alt: 3330, he: 'בר האיגלו במון-פור, הגבוה באירופה.' }],
  [/chottes/, { alt: 2210, he: 'ליד המעלית Les Chottes (ויסונז/תיון).' }],
  [/carlsberg/, { he: 'על מסלול Attelas (ורבייה).' }],
  [/caboulis/, { he: 'על המסלול היורד לוויסונז.' }],
  [/mont.?rouge/, { alt: 2000, he: 'בתיון 2000 ליד המעלית לוויסונז. מרפסת שמש ענקית עם נוף לעמק הרון.' }],
  [/tipi/, { he: 'באמצע המסלול מ-Plan du Fou לסיביה.' }],
  [/t[eé]tine/, { he: 'בר סקי בסיביה.' }],
  [/caroline/, { he: 'בסיביה, בתחתית המסלולים.' }],
  [/hameau/, { he: 'Le Hameau de Tortin, בטורטן.' }],
  [/bar du lac/, { he: 'בר ליד האגם בטרקואה.' }],
  [/magrapp/, {}], [/remointze/, {}], [/novelly/, {}], [/ice ?cube/, {}], [/buvette de la chaux|la chaux/, {}], [/chez dany/, {}], [/cabane de tortin/, {}]
];
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function officialOf(name) { const n = norm(name); if (!n) return null; for (const [re, info] of OFFICIAL) if (re.test(n)) return info; return null; }
// מסעדה "על ההר" = עד 250 מ' ממסלול או ממעלית (או מסעדת הר מוכרת). השאר (בכפרים ובעמק) מוסתרות כברירת מחדל
function markSkiRestaurants() {
  const cell = 0.003, grid = new Map();
  const key = (gx, gy) => gx + ':' + gy;
  for (const f of DB.byId.values()) if (f.kind === 'piste' || f.kind === 'lift') for (const c of f.coords) {
    const k = key(Math.floor(c[0] / cell), Math.floor(c[1] / cell)); (grid.get(k) || grid.set(k, []).get(k)).push(c);
  }
  const near = ll => { const gx = Math.floor(ll[0] / cell), gy = Math.floor(ll[1] / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const c of grid.get(key(gx + i, gy + j)) || []) if (dist(ll, c) < 250) return true;
    return false; };
  for (const ft of DB.features) if (ft.properties.kind === 'resto') {
    const f = DB.byId.get(ft.properties.fid); const off = f && officialOf(f.tags.name);
    const on = !!off || near(ft.geometry.coordinates);
    ft.properties.ski = on ? 1 : 0; ft.properties.off = off ? 1 : 0;
    if (f) { f.ski = on; f.off = off; }
  }
}
/* סדר טעינת הנתונים: מה שנשמר בטלפון (עובד גם בלי קליטה), ואם עבר יום – רענון משרתי OpenStreetMap. */
let dataStamp = null;
async function loadData(force) {
  const cached = await idbGet('osm');
  const good = cached && cached.v === DATA_VERSION && cached.els;
  if (good && !force) {
    dataStamp = cached.stamp || null;
    applyData(cached.els);
    if (Date.now() - cached.t < 1000 * 60 * 60 * 20) return;   // מתעדכן לכל היותר פעם ביום
  } else if (!good) status('טוען מסלולים, מעליות ומסעדות…');
  if (force) status('מרענן נתונים מ-OpenStreetMap…');
  const tries = [async () => ({ els: await fetchOverpass(), stamp: new Date().toISOString() })];
  for (const t of tries) {
    try {
      const { els, stamp } = await t();
      if (good && !force && cached.stamp && stamp && stamp <= cached.stamp) { idbSet('osm', Object.assign(cached, { t: Date.now() })); status('', 0); return; }
      dataStamp = stamp || null;
      await idbSet('osm', { v: DATA_VERSION, t: Date.now(), els, stamp });
      applyData(els);
      status(force ? 'הנתונים עודכנו ✓' : '', force ? 2500 : 0);
      return;
    } catch (e) { console.warn('data', e); }
  }
  if (cached && cached.els) { if (!good) applyData(cached.els); status(force ? 'אין חיבור לשרתי הנתונים כרגע. מוצגים הנתונים השמורים.' : '', force ? 4000 : 0); return; }
  status('לא הצלחתי לטעון את נתוני המסלולים. מציג שכבת מסלולים חלופית. נסו שוב מ"שכבות".', 7000);
  layerPrefs.snow = true; applyLayerPrefs();
}

function applyData(els) {
  DB.byId.clear();
  DB.features = toFeatures(els);
  markSkiRestaurants();
  const fc = { type: 'FeatureCollection', features: DB.features };
  const after = () => {
    if (map.getSource('osm')) { map.getSource('osm').setData(fc); return; }
    map.addSource('osm', { type: 'geojson', data: fc });
    const F = 'Noto Sans Bold';
    const L = (o) => map.addLayer(o);
    L({ id: 'piste-area', type: 'fill', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'area'], 1]], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 } });
    L({ id: 'piste-other', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'down'], 0], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' }, paint: { 'line-color': '#7b4bb3', 'line-width': 2, 'line-dasharray': [2, 2] } });
    L({ id: 'piste-glow', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 3, 15, 8], 'line-opacity': 0.32,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 14, 12, 16, 20] } });
    L({ id: 'piste-casing', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 6, 16, 9], 'line-opacity': 0.85 } });
    L({ id: 'piste', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 14, 3.5, 16, 6] } });
    L({ id: 'lift-casing', type: 'line', source: 'osm', filter: ['==', ['get', 'kind'], 'lift'],
      paint: { 'line-color': '#fff', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['+', ['*', ['get', 'w'], 0.6], 2], 14, ['+', ['get', 'w'], 3], 16, ['+', ['*', ['get', 'w'], 1.5], 4]] } });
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
    L({ id: 'resto', type: 'symbol', source: 'osm', filter: restoFilter(), minzoom: 11.5,
      layout: { 'icon-image': ['case', ['==', ['get', 'off'], 1], 'resto-star', 'resto'], 'symbol-sort-key': ['-', 1, ['get', 'off']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.6, 15, 1], 'icon-allow-overlap': true,
        'text-field': ['step', ['zoom'], '', 14, ['get', 'label']], 'text-font': [F], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.2], 'text-optional': true },
      paint: { 'text-color': '#b0261a', 'text-halo-color': '#fff', 'text-halo-width': 1.6 } });
    applyLayerPrefs();
  };
  whenStyle(after);
}

const CLICK_LAYERS = ['resto', 'station', 'lift', 'lift-casing', 'piste', 'piste-casing', 'piste-other', 'piste-area'];
map.on('click', e => {
  const p = e.point, pad = 16;   // מרווח נדיב – קל לפגוע בקו דק עם האצבע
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
    const off = f.off;
    const phone = t.phone || t['contact:phone'] || (off && off.phone) || '';
    const h = `<span class="badge" style="background:#e8432f">${esc(AMEN[t.amenity] || 'מסעדה')}</span>` + (off ? ' <span class="badge" style="background:#f5b400;color:#3a2a00">⭐ מסעדת הר מוכרת</span>' : '') +
      (off && off.he ? `<div class="explain">${esc(off.he)}</div>` : '') +
      kv([
        ['גובה', off && off.alt ? off.alt.toLocaleString('he') + ' מ\'' : e ? '≈ ' + Math.round(e).toLocaleString('he') + ' מ\'' + (f.ski ? ' (על ההר)' : ' (בכפר)') : ''],
        ['מטבח', esc((t.cuisine || '').split(';').map(c => CUISINE[c.trim()] || c.trim()).filter(Boolean).join(', '))],
        ['שעות', t.opening_hours ? `<span dir="ltr">${esc(t.opening_hours)}</span>` : (off && off.hours ? esc(off.hours) + ' <span class="sub">(אתר התיירות)</span>' : '')],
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
function flyTo(ll, z) {
  // בתלת-ממד צריך לתת למצלמה את גובה היעד, אחרת היא מכוונת לנקודה בגובה פני הים ומחטיאה
  const o = { center: ll, zoom: z, pitch: is3d ? 55 : 0, duration: 1600, essential: true };
  if (is3d) { const e = map.queryTerrainElevation(ll); if (e != null) o.elevation = e; }
  map.flyTo(o);
  if (is3d) map.once('moveend', () => recenter(ll, 2));
}
// בתלת-ממד המצלמה לפעמים נעצרת כמה מאות מטרים/קילומטרים מהיעד (בגלל גובה השטח).
// אחרי הטיסה בודקים איפה היעד מופיע על המסך ומזיזים אותו למרכז.
function recenter(ll, n) {
  const p = map.project(ll), c = map.getCanvas();
  const dx = p.x - c.clientWidth / 2, dy = p.y - c.clientHeight / 2;
  if (!isFinite(dx) || !isFinite(dy) || Math.hypot(dx, dy) < 25 || n <= 0) return;
  map.panBy([dx, dy], { duration: 500 });
  map.once('moveend', () => recenter(ll, n - 1));
}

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
    if (f.kind === 'resto' && !f.ski && !layerPrefs.allResto) continue;
    if (!name && f.kind !== 'piste') continue;
    if (ql && !(name.toLowerCase().includes(ql) || ref.toLowerCase() === ql)) continue;
    const key = f.kind + name + ref; if (seen.has(key)) continue; seen.add(key);
    let sub = '', sw = '';
    if (f.kind === 'lift') sub = (LIFT[f.ltype] || {}).he || '';
    if (f.kind === 'piste') { const d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN; sub = d.he; sw = `<span class="sw" style="background:${d.color}"></span>`; }
    if (f.kind === 'resto') sub = AMEN[t.amenity] || '';
    const ll = f.coords[0];
    const dm = myPos ? dist([myPos.lon, myPos.lat], ll) : null;
    items.push({ fid, name: (f.off ? '⭐ ' : '') + (ref && f.kind === 'piste' ? ref + ' · ' : '') + (name || ''), sub, sw, dm, off: f.off ? 1 : 0 });
  }
  items.sort((a, b) => (b.off - a.off) || (a.dm ?? 0) - (b.dm ?? 0) || a.name.localeCompare(b.name));
  const el = $('sres'); if (!el) return;
  el.innerHTML = items.length ? items.slice(0, 120).map(i => `<button class="row" data-fid="${esc(i.fid)}">${i.sw}<span class="grow">${esc(i.name)}<div class="sub">${esc(i.sub)}</div></span>${i.dm != null ? `<span class="sub">${fmtM(i.dm)}</span>` : ''}</button>`).join('')
    : `<p class="note">${DB.byId.size ? 'לא נמצא.' : 'הנתונים עדיין נטענים…'}</p>`;
}

$('btnPlaces').onclick = () => {
  openSheet('קפיצה לאזור', PLACES.map(pl => { const c = resolvePlace(pl); return `<button class="row" data-fly="${c[0]},${c[1]}"><span class="grow">${esc(pl[1])}<div class="sub" dir="ltr" style="text-align:end">${esc(pl[0])}</div></span></button>`; }).join('') +
    `<button class="row" id="allArea"><span class="grow"><b>כל 4 העמקים</b></span></button>`);
  $('allArea').onclick = () => { const o = { ...START, pitch: is3d ? START.pitch : 0, duration: 1600 }; if (is3d) { const e = map.queryTerrainElevation(START.center); if (e != null) o.elevation = e; } map.flyTo(o); closeSheet(); };
};

// ---------- מקרא ----------
$('btnLegend').onclick = () => {
  const d = ['easy', 'intermediate', 'advanced', 'freeride'].map(k => `<div class="row"><span class="sw" style="background:${DIFF[k].color}"></span><span class="grow"><b>${DIFF[k].ch}</b> – ${esc(DIFF[k].he)}</span></div>`).join('');
  const l = ['cable_car', 'gondola', 'chair_lift', 'mixed_lift', 'drag_lift'].map(k => `<div class="row" style="align-items:flex-start"><span class="sw${LIFT_STYLE[k] ? '' : ' dash'}" style="background:#222;margin-top:10px"></span><span class="grow"><b>${esc(LIFT[k].he)}</b> <span class="sub">${esc(LIFT[k].fr)}</span><div class="sub">${esc(LIFT[k].ex)}</div></span></div>`).join('');
  openSheet('מקרא והסברים', `<h3>צבעי מסלולים בשווייץ</h3>${d}
  <p class="note">בשווייץ אין בדרך כלל מסלולים ירוקים. כחול הוא הקל ביותר.</p>
  <h3>סוגי מעליות</h3>${l}
  <h3>סימנים נוספים</h3>
  <div class="row"><span class="av" style="background:#e8432f">🍴</span><span class="grow">מסעדה, בית קפה או בר על ההר. לחצו לפרטים.</span></div>
  <div class="row"><span class="av" style="background:#e8432f;box-shadow:0 0 0 3px #f5b400">🍴</span><span class="grow">⭐ מסעדת הר מוכרת (מאתרי התיירות הרשמיים), עם פרטים מאומתים</span></div>
  <div class="row"><span class="sw" style="background:#fff;border:2px solid #111;height:14px;width:14px"></span><span class="grow">תחנת מעלית</span></div>
  <div class="row"><span class="av" style="background:#1a73e8">•</span><span class="grow">אתם (המיקום שלכם)</span></div>
  <div class="row"><span class="av" style="background:#12a150">א</span><span class="grow">חבר. לחצו כדי לראות מתי עודכן ובאיזה מרחק הוא</span></div>
  <p class="note">לחיצה על כל קו או סימן במפה מציגה עליו פרטים. גוררים עם שתי אצבעות למעלה ולמטה כדי להטות את התצוגה ולסובב אותה.</p>
  <p class="note">הנתונים מ-OpenStreetMap ויכולים להיות חסרים או לא מעודכנים. בכל מקרה של ספק, המפה הרשמית ושלטי האתר קובעים.</p>`);
};

// ---------- שכבות ----------
const layerPrefs = Object.assign({ base: 'winter', snow: false, other: false, resto: true, allResto: false }, store.get('layers', {}));
if (layerPrefs.sat) { layerPrefs.base = 'sat'; delete layerPrefs.sat; }
function restoFilter() { return layerPrefs.allResto ? ['==', ['get', 'kind'], 'resto'] : ['all', ['==', ['get', 'kind'], 'resto'], ['==', ['get', 'ski'], 1]]; }
function setVis(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
function applyLayerPrefs() {
  const st = map.getStyle(); if (!st) return;
  for (const l of st.layers) { const b = l.metadata && l.metadata.base; if (!b) continue;
    setVis(l.id, b === 'labels' ? layerPrefs.base !== 'topo' : b === layerPrefs.base); }
  setVis('snowmap', layerPrefs.snow);
  setVis('piste-other', layerPrefs.other);
  setVis('resto', layerPrefs.resto);
  if (map.getLayer('resto')) map.setFilter('resto', restoFilter());
}
let styleReady = !!(map.isStyleLoaded && map.isStyleLoaded());
const whenStyle = fn => styleReady ? fn() : map.once('style.load', fn);
const onStyle = () => { styleReady = true; addIcons(); applyLayerPrefs(); };
if (styleReady) onStyle(); else map.once('style.load', onStyle);
$('btnLayers').onclick = () => {
  const tg = (id, label, on) => `<label class="tog"><span>${label}</span><input type="checkbox" id="${id}" ${on ? 'checked' : ''}></label>`;
  openSheet('שכבות והגדרות', `<div class="tabs basesel" id="baseSel">${[['winter', '❄️ חורף'], ['sat', '🛰️ לוויין'], ['topo', '🗺️ טופוגרפי']].map(([k, v]) => `<button data-base="${k}" class="${layerPrefs.base === k ? 'sel' : ''}">${v}</button>`).join('')}</div>` + tg('tResto', 'מסעדות וברים על ההר', layerPrefs.resto) + tg('tAllResto', 'גם מסעדות בכפרים ובעמק', layerPrefs.allResto) +
    tg('tOther', 'סקי-טורינג, קרוס-קאנטרי ומזחלות', layerPrefs.other) + tg('tSnow', 'שכבת מסלולים חלופית (OpenSnowMap)', layerPrefs.snow) +
    `<h3>שימוש בלי קליטה</h3><p class="note">שומר בטלפון את המפה, התבליט והשמות של כל 4 העמקים (בערך 50 עד 80 מגה). מומלץ לעשות פעם אחת ב-Wi-Fi לפני הנסיעה.${store.get('offlineAt', 0) ? ' נשמר לאחרונה: ' + new Date(store.get('offlineAt', 0)).toLocaleDateString('he-IL') + '.' : ''}</p>
    <div class="btns"><button class="btn" id="dlOff">${offlineBusy ? 'שומר מפה…' : 'שמירת המפה לשימוש בלי קליטה'}</button></div>
    <div class="btns"><button class="btn alt" id="reData">רענן נתוני מסלולים</button></div>
    <p class="note">נתוני המסלולים, המעליות והמסעדות: OpenStreetMap${dataStamp ? ', מעודכנים ל-' + esc(new Date(dataStamp).toLocaleDateString('he-IL')) : ''}. הנתונים נשמרים בטלפון, כך שהמסלולים יופיעו גם בלי קליטה. רקע המפה צריך אינטרנט.</p>`);
  const bind = (id, k, fn) => $(id).onchange = e => { layerPrefs[k] = e.target.checked; store.set('layers', layerPrefs); fn(); };
  $('baseSel').onclick = e => { const b = e.target.closest('[data-base]'); if (!b) return; layerPrefs.base = b.dataset.base; store.set('layers', layerPrefs); for (const x of $('baseSel').children) x.classList.toggle('sel', x === b); applyLayerPrefs(); }; bind('tResto', 'resto', applyLayerPrefs); bind('tAllResto', 'allResto', applyLayerPrefs); bind('tOther', 'other', applyLayerPrefs); bind('tSnow', 'snow', applyLayerPrefs);
  $('reData').onclick = () => { closeSheet(); loadData(true); };
  $('dlOff').onclick = () => downloadOffline($('dlOff'));
};

// ---------- שימוש בלי קליטה ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
function tilesFor(z) {
  const lon2x = lon => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = lat => Math.floor((1 - Math.log(Math.tan(rad(lat)) + 1 / Math.cos(rad(lat))) / Math.PI) / 2 * 2 ** z);
  const out = [];
  for (let x = lon2x(BBOX.w - 0.03); x <= lon2x(BBOX.e + 0.03); x++) for (let y = lat2y(BBOX.n + 0.03); y <= lat2y(BBOX.s - 0.03); y++) out.push([z, x, y]);
  return out;
}
let offlineBusy = false;
async function downloadOffline(btn) {
  if (offlineBusy) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) { status('הטלפון עוד לא מוכן לזה. סגרו ופתחו את האפליקציה ונסו שוב.', 4000); return; }
  offlineBusy = true;
  const fill = (tpl, [z, x, y]) => tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const urls = [];
  for (let z = 9; z <= 14; z++) for (const t of tilesFor(z)) urls.push(fill(DEM_URL, t));
  try {
    const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
    for (let z = 9; z <= 14; z++) for (const t of tilesFor(z)) urls.push(fill(tj.tiles[0], t));
  } catch (e) { console.warn('tilejson', e); }
  // גם קבצי האפליקציה עצמה, כדי שתיפתח בלי קליטה
  const own = [location.pathname, 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'maplibre-gl.css', ...[...document.scripts].map(x => x.src).filter(Boolean)];
  for (const u of own) urls.push(new URL(u, location.href).href);
  for (const f of ['Noto Sans Regular', 'Noto Sans Bold']) for (const r of ['0-255', '256-511', '8192-8447', '9472-9727']) urls.push(`https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`);
  try { await navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
  let done = 0, failed = 0, i = 0;
  const show = () => { if (btn && btn.isConnected) btn.textContent = `שומר מפה… ${Math.round(done / urls.length * 100)}%`; };
  const worker = async () => { while (i < urls.length) { const u = urls[i++]; try { const r = await fetch(u); if (!r.ok && r.status !== 404) failed++; } catch { failed++; } done++; if (done % 10 === 0) show(); } };
  show();
  await Promise.all(Array.from({ length: 6 }, worker));
  offlineBusy = false;
  let mb = '';
  try { const est = await navigator.storage.estimate(); mb = ` (${Math.round(est.usage / 1048576)} MB)`; } catch {}
  store.set('offlineAt', Date.now());
  if (btn && btn.isConnected) btn.textContent = failed > urls.length * 0.05 ? 'חלק מהמפה לא נשמר – נסו שוב' : 'המפה נשמרה ✓' + mb;
  status(failed > urls.length * 0.05 ? `נשמרו ${done - failed} מתוך ${urls.length} חלקים. כדאי לנסות שוב ב-Wi-Fi.` : 'המפה של כל 4 העמקים נשמרה בטלפון ✓', 4000);
}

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
// ---- סטטיסטיקת גלישה יומית (מהירות שיא, ירידה אנכית, מרחק) ----
const todayKey = () => new Date().toLocaleDateString('en-CA');
let stats = store.get('stats', null);
if (!stats || stats.day !== todayKey()) stats = { day: todayKey(), max: 0, desc: 0, dist: 0, top: 0 };
let lastFix = null, statsSaved = 0;
function trackStats(c) {
  if (stats.day !== todayKey()) stats = { day: todayKey(), max: 0, desc: 0, dist: 0, top: 0 };
  const ll = [c.longitude, c.latitude], t = Date.now();
  const de = elev(ll), e = de && de > 50 ? de : (c.altitude != null ? c.altitude : null);
  if (lastFix && c.accuracy <= 30) {
    const d = dist(lastFix.ll, ll), dt = (t - lastFix.t) / 1000;
    if (dt > 0.5 && d < 3000) {
      const v = (c.speed != null && c.speed >= 0 ? c.speed : d / dt) * 3.6;
      if (v < 130 && c.accuracy <= 20 && v > stats.max) stats.max = Math.round(v);
      if (d > Math.max(8, c.accuracy * 0.6)) stats.dist += d;
      if (e != null && lastFix.e != null && v > 8 && lastFix.e - e > 0) stats.desc += lastFix.e - e;
    }
  }
  if (e != null) stats.top = Math.max(stats.top, Math.round(e));
  if (!lastFix || c.accuracy <= 30) lastFix = { ll, t, e };
  if (t - statsSaved > 10000) { store.set('stats', stats); statsSaved = t; }
}
const statsLine = st => st && (st.max || st.desc) ? `${st.max || 0} קמ"ש שיא · ${Math.round(st.desc || 0).toLocaleString('he')} מ' ירידה · ${((st.dist || 0) / 1000).toFixed(1)} ק"מ` : '';
function showMe() {
  openSheet((me.name ? me.emoji + ' ' + me.name : 'אני') + ' · היום', kv([
    ['מהירות שיא', stats.max ? stats.max + ' קמ"ש' : '—'],
    ['ירידה אנכית', stats.desc ? Math.round(stats.desc).toLocaleString('he') + ' מ\'' : '—'],
    ['מרחק', stats.dist ? (stats.dist / 1000).toFixed(1) + ' ק"מ' : '—'],
    ['גובה מרבי', stats.top ? stats.top.toLocaleString('he') + ' מ\'' : '—'],
    ['גובה עכשיו', myPos && elev([myPos.lon, myPos.lat]) ? '≈ ' + Math.round(elev([myPos.lon, myPos.lat])).toLocaleString('he') + ' מ\'' : ''],
    ['דיוק GPS', myPos && myPos.acc ? '± ' + Math.round(myPos.acc) + ' מ\'' : '']
  ]) + '<p class="note">הנתונים נמדדים רק כשהאפליקציה פתוחה, ומתאפסים כל יום. החברים בקבוצה רואים את השיאים שלך.</p>' + (myPos ? navLinks([myPos.lon, myPos.lat]) : ''));
}
function onPos(p) {
  trackStats(p.coords);
  const first = !myPos;
  myPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude, spd: p.coords.speed, t: Date.now() };
  if (!meMarker) {
    const el = document.createElement('div'); el.className = 'fm me';
    el.innerHTML = '<div class="b"></div><div class="n">אני</div>';
    el.addEventListener('click', ev => { ev.stopPropagation(); showMe(); });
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

// ---------- קבוצה: מיקום חי מוצפן עם אישור מנהל ----------
/* מבנה ההצפנה (בלי שרת):
   - בקישור יש רק "קוד לובי" + המפתח הציבורי של המנהל. הקוד מאפשר רק לשלוח בקשת הצטרפות.
   - מפתח הקבוצה G (שמצפין מיקומים) נוצר אצל המנהל ולא מופיע בקישור.
   - כל משתמש יוצר זוג מפתחות ECDH משלו. באישור, המנהל מצפין את G למפתח של אותו משתמש בלבד.
   - קוד אימות בן 4 ספרות (נגזר מהמפתח של המבקש) מונע התחזות.
   - הוצאת חבר = מפתח קבוצה חדש שנשלח רק למי שנשאר. */
const me = store.get('me', null) || { id: rid(), name: '', color: COLORS[Math.floor(Math.random() * COLORS.length)] };
if (!me.emoji) me.emoji = EMOJIS[Math.floor(Math.random() * 12)];
const okEmoji = e => typeof e === 'string' && /^[^\x00-\x7F]{1,16}$/.test(e);
const okColor = c => /^#[0-9a-f]{6}$/i.test(c) ? c : '#555555';
const okName = n => String(n || '?').slice(0, 24);
function rid() { return [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 10); }

let grp = store.get('grp', null);      // {lobby, adminPub, role, status, myPriv, myPub, adminPriv?, G?, epoch?}
let adm = store.get('adm', null);      // מצב מנהל: {adminId, G, epoch, members:{id:{name,emoji,color,pub}}, removed:[], denied:[]}
let sharing = store.get('sharing', false);
const friends = new Map();             // id -> מיקום אחרון + סמן
const pending = new Map();             // (מנהל) בקשות שממתינות
let roster = null;                     // {epoch, members:{id:{...}}}
let clients = [], lastPub = null, hbTimer = null, wakeLock = null;
const K = {};                          // מפתחות פעילים: lobby, grant, G, admin, base

// ---- עזרי הצפנה ----
const enc = new TextEncoder(), dec = new TextDecoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const b64u = u8 => btoa(String.fromCharCode(...new Uint8Array(u8))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s));
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
async function aesFrom(bytes) { return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']); }
async function genPair() {
  const kp = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  return { priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}
const importPriv = jwk => crypto.subtle.importKey('jwk', jwk, ECDH, false, ['deriveBits']);
const importPub = b64 => crypto.subtle.importKey('raw', unb64u(b64), ECDH, false, []);
async function pairKey(privJwk, pubB64, info) {
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPub(pubB64) }, await importPriv(privJwk), 256));
  const mix = new Uint8Array(bits.length + 40); mix.set(bits); mix.set(enc.encode(('4v:' + info).padEnd(40, '.')).slice(0, 40), bits.length);
  return aesFrom(await sha(mix));
}
async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
}
async function unseal(key, buf) {
  const u = new Uint8Array(buf);
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12))));
}
async function verifyCode(pubB64) { const h = await sha(unb64u(pubB64)); return String(((h[0] << 24 >>> 0) + (h[1] << 16) + (h[2] << 8) + h[3]) % 10000).padStart(4, '0'); }
const randB64 = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const adminPubFromJwk = jwk => b64u(new Uint8Array([4, ...unb64u(jwk.x), ...unb64u(jwk.y)]));

async function setupKeys() {
  K.base = 'fv5/' + hex(await sha('base:' + grp.lobby)).slice(0, 24);
  K.lobby = await aesFrom(await sha('lobby:' + grp.lobby));
  K.grant = grp.role === 'member' ? await pairKey(grp.myPriv, grp.adminPub, 'grant') : null;
  K.admin = grp.role === 'admin' ? await pairKey(grp.adminPriv, grp.adminPub, 'admin') : null;
  const G = grp.role === 'admin' ? adm && adm.G : grp.G;
  K.G = G ? await aesFrom(unb64u(G)) : null;
  K.epoch = grp.role === 'admin' ? adm && adm.epoch : grp.epoch;
}
const approved = () => grp && (grp.role === 'admin' || grp.status === 'approved') && K.G;
function joinLink() { return grp ? location.origin + location.pathname + '#j=' + grp.lobby + '.' + grp.adminPub : ''; }
function parseJoin(h) { const m = (h || '').match(/j=([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]{80,100})/); return m ? { lobby: m[1], adminPub: m[2] } : null; }

// ---- MQTT ----
function connect() {
  disconnect();
  if (!grp || !window.mqtt || !crypto.subtle) { updateNet(); return; }
  clients = BROKERS.map(url => {
    const c = mqtt.connect(url, { clientId: 'fv5_' + me.id + '_' + Math.random().toString(36).slice(2, 6), clean: true, keepalive: 30, reconnectPeriod: 5000, connectTimeout: 20000, protocolVersion: 4 });
    c.on('connect', () => {
      c.subscribe(K.base + '/#', { qos: 0 });
      updateNet();
      onConnected();
    });
    c.on('close', updateNet); c.on('offline', updateNet); c.on('error', e => console.warn('mqtt', url, e && e.message));
    c.on('message', (t, p) => onMessage(t, p).catch(e => console.warn('msg', e)));
    return c;
  });
  updateNet();
  clearInterval(hbTimer);
  hbTimer = setInterval(() => { if (sharing && myPos) publishLoc(true); refreshFriends(); }, HEARTBEAT_MS);
}
function disconnect() { for (const c of clients) try { c.end(true); } catch {} clients = []; }
const live = () => clients.filter(c => c.connected);
function pub(topic, payload) { const l = live(); for (const c of l) c.publish(topic, payload, { qos: 0, retain: true }); return l.length > 0; }
const clearTopic = t => pub(t, new Uint8Array(0));

function onConnected() {
  if (!grp) return;
  if (grp.role === 'member' && grp.status === 'pending') publishRequest();
  if (grp.role === 'admin' && adm) { publishAdmin(); publishRoster(); }
  if (sharing && myPos && approved()) publishLoc(true);
}

async function onMessage(t, payload) {
  if (!t.startsWith(K.base + '/')) return;
  const [kind, id] = t.slice(K.base.length + 1).split('/');
  const empty = !payload || !payload.length;
  if (kind === 'r' && grp.role === 'admin') return onRequest(id, empty ? null : await unseal(K.lobby, payload).catch(() => null));
  if (kind === 'g' && id === me.id && grp.role === 'member') return empty ? null : onGrant(payload);
  if (kind === 'a' && grp.role === 'admin' && !empty && !adm) return onAdminRestore(payload);
  if (kind === 'm' && K.G && !empty) {
    const r = await unseal(K.G, payload).catch(() => null);
    if (r && r.epoch === K.epoch && r.members && (!roster || r.t >= (roster.t || 0))) { roster = r; refreshFriends(); updateCount(); }
    return;
  }
  if (kind === 'l' && id !== me.id) {
    if (empty) { removeFriend(id); return; }
    if (!K.G) return;
    const m = await unseal(K.G, payload).catch(() => null);
    if (!m || m.id !== id || m.epoch !== K.epoch || typeof m.lat !== 'number' || typeof m.lon !== 'number') return;
    const old = friends.get(id);
    if (old && old.t >= m.t) return;
    if (Date.now() - m.t > GONE_HOURS * 3600e3) return;
    const f = Object.assign(old || {}, { id, name: okName(m.name), emoji: okEmoji(m.emoji) ? m.emoji : '', color: okColor(m.color), lat: m.lat, lon: m.lon, alt: m.alt, acc: m.acc, t: m.t, spd: m.spd,
      st: m.st && m.st.day === todayKey() ? { max: +m.st.max || 0, desc: +m.st.desc || 0, dist: +m.st.dist || 0 } : null });
    friends.set(id, f);
    refreshFriends();
  }
}

// ---- צד המבקש ----
async function publishRequest() {
  const msg = { id: me.id, name: me.name, emoji: me.emoji, color: me.color, pub: grp.myPub, t: Date.now() };
  pub(K.base + '/r/' + me.id, await seal(K.lobby, msg));
}
async function onGrant(payload) {
  const g = await unseal(K.grant, payload).catch(() => null);   // רק המנהל האמיתי יכול להצפין כך
  if (!g) return;
  if (g.denied) {
    if (grp.status !== 'denied') { grp.status = 'denied'; delete grp.G; store.set('grp', grp); K.G = null; clearAllFriends(); status('המנהל לא אישר את הבקשה', 5000); if (sheetOpenFor('group')) groupSheet(); updateCount(); }
    return;
  }
  if (typeof g.G !== 'string' || typeof g.epoch !== 'number') return;
  if (grp.status === 'approved' && grp.epoch >= g.epoch && grp.G === g.G) return;
  const first = grp.status !== 'approved';
  grp.status = 'approved'; grp.G = g.G; grp.epoch = g.epoch; store.set('grp', grp);
  K.G = await aesFrom(unb64u(g.G)); K.epoch = g.epoch;
  clearAllFriends(); roster = null;
  for (const c of live()) { c.unsubscribe(K.base + '/#'); c.subscribe(K.base + '/#'); }   // לקבל שוב הודעות שמורות במפתח החדש
  if (first) { status('אושרת! 🎉 עכשיו אתה על המפה', 4000); setSharing(true); }
  else if (sharing) publishLoc(true);
  if (sheetOpenFor('group')) groupSheet();
  updateCount();
}

// ---- צד המנהל ----
async function onRequest(id, r) {
  if (!adm || id === adm.adminId) return;
  if (!r) { pending.delete(id); updateCount(); return; }
  if (r.id !== id || typeof r.pub !== 'string' || r.pub.length < 80) return;
  if (adm.members[id] || adm.removed.includes(id) || adm.denied.includes(id)) return;
  const was = pending.has(id);
  pending.set(id, { id, name: okName(r.name), emoji: okEmoji(r.emoji) ? r.emoji : '', color: okColor(r.color), pub: r.pub, code: await verifyCode(r.pub), t: r.t || Date.now() });
  updateCount();
  if (!was) status(`${okName(r.name)} מבקש להצטרף · לחץ על "חברים"`, 5000);
  if (sheetOpenFor('group')) groupSheet();
}
async function grantTo(id, pubB64) {
  const k = await pairKey(grp.adminPriv, pubB64, 'grant');
  pub(K.base + '/g/' + id, await seal(k, { G: adm.G, epoch: adm.epoch, t: Date.now() }));
}
async function approve(id) {
  const p = pending.get(id); if (!p) return;
  if (!live().length) { status('אין חיבור לאינטרנט כרגע. נסה שוב בעוד רגע.', 3000); return; }
  adm.members[id] = { name: p.name, emoji: p.emoji, color: p.color, pub: p.pub };
  pending.delete(id); saveAdm();
  await grantTo(id, p.pub);
  clearTopic(K.base + '/r/' + id);
  await publishRoster(); await publishAdmin();
  status(`${p.emoji || ''} ${p.name} אושר ✓`, 2500);
  groupSheet();
}
async function deny(id) {
  const p = pending.get(id); if (!p) return;
  adm.denied.push(id); pending.delete(id); saveAdm();
  const k = await pairKey(grp.adminPriv, p.pub, 'grant');
  pub(K.base + '/g/' + id, await seal(k, { denied: true, t: Date.now() }));
  clearTopic(K.base + '/r/' + id);
  await publishAdmin();
  groupSheet();
}
async function removeMember(id) {
  if (!adm.members[id] || id === adm.adminId) return;
  if (!live().length) { status('אין חיבור לאינטרנט כרגע. נסה שוב בעוד רגע.', 3000); return; }
  const gone = adm.members[id];
  delete adm.members[id]; adm.removed.push(id);
  // מפתח קבוצה חדש – מי שהוצא לא יוכל לפענח יותר
  adm.G = randB64(32); adm.epoch += 1; saveAdm();
  K.G = await aesFrom(unb64u(adm.G)); K.epoch = adm.epoch;
  const k = await pairKey(grp.adminPriv, gone.pub, 'grant');
  pub(K.base + '/g/' + id, await seal(k, { denied: true, t: Date.now() }));
  clearTopic(K.base + '/l/' + id);
  for (const [mid, m] of Object.entries(adm.members)) if (mid !== adm.adminId) await grantTo(mid, m.pub);
  await publishRoster(); await publishAdmin();
  removeFriend(id);
  for (const f of friends.values()) { f.t = 0; }   // מיקומים ישנים במפתח הקודם יוחלפו כשיגיעו חדשים
  if (sharing && myPos) publishLoc(true);
  status(`${gone.name} הוצא מהקבוצה, והמפתח הוחלף`, 3000);
  groupSheet();
}
async function publishRoster() {
  if (!adm || !K.G) return;
  const members = {};
  for (const [id, m] of Object.entries(adm.members)) members[id] = { name: m.name, emoji: m.emoji, color: m.color };
  roster = { epoch: adm.epoch, members, t: Date.now() };
  pub(K.base + '/m', await seal(K.G, roster));
  refreshFriends(); updateCount();
}
async function publishAdmin() { if (adm && K.admin) pub(K.base + '/a', await seal(K.admin, adm)); }
function saveAdm() { store.set('adm', adm); }
async function onAdminRestore(payload) {
  const a = await unseal(K.admin, payload).catch(() => null);
  if (!a || !a.G || !a.members) return;
  adm = a; saveAdm();
  me.id = a.adminId; store.set('me', me);
  await setupKeys();
  for (const c of live()) { c.unsubscribe(K.base + '/#'); c.subscribe(K.base + '/#'); }
  roster = null; publishRoster();
  status('הניהול שוחזר ✓', 3000);
  if (sheetOpenFor('group')) groupSheet();
}
function backupCode() { return 'V4M1.' + grp.lobby + '.' + b64u(enc.encode(JSON.stringify({ d: grp.adminPriv.d, x: grp.adminPriv.x, y: grp.adminPriv.y }))); }
function parseBackup(s) {
  const m = (s || '').trim().match(/^V4M1\.([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try { const k = JSON.parse(dec.decode(unb64u(m[2]))); if (!k.d || !k.x || !k.y) return null;
    return { lobby: m[1], jwk: { kty: 'EC', crv: 'P-256', d: k.d, x: k.x, y: k.y, ext: true } }; } catch { return null; }
}

// ---- יצירה / הצטרפות / שחזור / יציאה ----
async function createGroup() {
  const kp = await genPair();
  grp = { lobby: randB64(16), adminPub: kp.pub, adminPriv: kp.priv, role: 'admin', status: 'approved' };
  adm = { adminId: me.id, G: randB64(32), epoch: 1, members: { [me.id]: { name: me.name, emoji: me.emoji, color: me.color, pub: kp.pub } }, removed: [], denied: [] };
  store.set('grp', grp); saveAdm(); store.set('backedUp', false);
  await setupKeys(); connect(); setSharing(true); updateCount();
}
async function joinGroup(j) {
  const kp = await genPair();
  grp = { lobby: j.lobby, adminPub: j.adminPub, role: 'member', status: 'pending', myPriv: kp.priv, myPub: kp.pub };
  store.set('grp', grp); adm = null; store.set('adm', null);
  await setupKeys(); connect(); updateCount();
  if (live().length) publishRequest();
}
async function restoreAdmin(b) {
  grp = { lobby: b.lobby, adminPub: adminPubFromJwk(b.jwk), adminPriv: b.jwk, role: 'admin', status: 'approved' };
  adm = null; store.set('adm', null); store.set('grp', grp); store.set('backedUp', true);
  await setupKeys(); connect();
  status('מחפש את נתוני הקבוצה…', 6000);
}
function leaveGroup() {
  if (grp && live().length) {
    clearTopic(K.base + '/l/' + me.id);
    if (grp.role === 'member') clearTopic(K.base + '/r/' + me.id);
    if (grp.role === 'admin' && adm) {   // סגירת הקבוצה: מוחקים את כל מה שנשמר אצל הברוקרים
      clearTopic(K.base + '/a'); clearTopic(K.base + '/m');
      for (const id of Object.keys(adm.members)) { clearTopic(K.base + '/g/' + id); clearTopic(K.base + '/l/' + id); }
      for (const id of pending.keys()) clearTopic(K.base + '/r/' + id);
    }
  }
  setTimeout(() => {
    disconnect(); clearAllFriends(); pending.clear(); roster = null;
    grp = null; adm = null; store.set('grp', null); store.set('adm', null);
    sharing = false; store.set('sharing', false); for (const k in K) delete K[k];
    updateNet(); updateCount(); closeSheet();
  }, 400);
}

// ---- מיקום ----
function maybePublish() {
  if (!sharing || !myPos || !approved()) return;
  const moved = lastPub ? dist([lastPub.lon, lastPub.lat], [myPos.lon, myPos.lat]) : Infinity;
  const dt = lastPub ? Date.now() - lastPub.t : Infinity;
  if (dt > PUB_MIN_MS && (moved > PUB_MIN_M || dt > HEARTBEAT_MS)) publishLoc();
}
async function publishLoc(force) {
  if (!myPos || !approved() || !live().length) return;
  if (!force && lastPub && Date.now() - lastPub.t < PUB_MIN_MS) return;
  const msg = { id: me.id, epoch: K.epoch, name: me.name || 'בלי שם', color: me.color, emoji: me.emoji, lat: +myPos.lat.toFixed(6), lon: +myPos.lon.toFixed(6), alt: myPos.alt ? Math.round(myPos.alt) : null, acc: Math.round(myPos.acc || 0), spd: myPos.spd != null ? Math.round(myPos.spd * 3.6) : null, st: { max: stats.max, desc: Math.round(stats.desc), dist: Math.round(stats.dist), day: stats.day }, t: Date.now() };
  if (pub(K.base + '/l/' + me.id, await seal(K.G, msg))) lastPub = { lat: myPos.lat, lon: myPos.lon, t: msg.t };
}
function setSharing(on) {
  sharing = on; store.set('sharing', on);
  if (on) { startGeo(); if (myPos) publishLoc(true); }
  else if (grp && K.base) clearTopic(K.base + '/l/' + me.id);
}

// ---- תצוגת חברים ----
const inRoster = id => !roster || !roster.members || !!roster.members[id];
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
function clearAllFriends() { for (const id of [...friends.keys()]) removeFriend(id); }
function refreshFriends() {
  for (const f of [...friends.values()]) {
    if (!f.t && f.marker) { continue; }
    if (Date.now() - f.t > GONE_HOURS * 3600e3 && f.t) { removeFriend(f.id); continue; }
    if (!inRoster(f.id)) { if (f.marker) { f.marker.remove(); f.marker = null; } continue; }
    drawFriend(f);
  }
  updateCount();
  if (sheetOpenFor('group') && $('friendList')) renderFriendList();
}
function visibleFriends() { return [...friends.values()].filter(f => f.t && inRoster(f.id)); }
function updateCount() {
  const n = visibleFriends().length, p = pending.size;
  let txt = 'חברים';
  if (grp && grp.role === 'member' && grp.status === 'pending') txt = 'ממתין לאישור';
  else if (n) txt = `${n} חברים`;
  $('friendsCount').textContent = txt;
  $('pendBadge').hidden = !p; $('pendBadge').textContent = p;
}
function updateNet() {
  const on = live().length;
  $('netDot').className = 'dot ' + (!grp ? '' : on === 2 ? 'on' : on === 1 ? 'mid' : 'off');
}

async function setWake(on) {
  try {
    if (on && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); }
    else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { status('המכשיר לא מאפשר להשאיר מסך דלוק מהדפדפן', 3000); }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (store.get('wake', false)) setWake(true);
    if (sharing && myPos) publishLoc(true);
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
    ['היום', esc(statsLine(f.st))],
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

// ---- מסכים ----
let sheetTag = '';
const sheetOpenFor = tag => sheet.classList.contains('open') && sheetTag === tag;
function openTagged(tag, title, html) { openSheet(title, html); sheetTag = tag; }
$('sheetClose').addEventListener('click', () => (sheetTag = ''));
const avatar = (f) => `<span class="av${f.emoji ? ' emo' : ''}" style="${f.emoji ? 'border-color' : 'background'}:${esc(okColor(f.color))}">${esc(f.emoji || (String(f.name)[0] || '?').toUpperCase())}</span>`;

$('friendsBtn').onclick = () => { if (!grp || !me.name) setupDialog(); else groupSheet(); };

async function groupSheet() {
  if (!grp) return setupDialog();
  if (grp.role === 'member' && grp.status !== 'approved') {
    const code = await verifyCode(grp.myPub);
    const denied = grp.status === 'denied';
    openTagged('group', denied ? 'הבקשה לא אושרה' : 'ממתין לאישור המנהל', denied
      ? `<p>מנהל הקבוצה לא אישר את הבקשה. אם זו טעות, בקש ממנו קישור חדש.</p><div class="btns"><button class="btn alt" id="bLeave">יציאה</button></div>`
      : `<div class="wait"><div class="code" dir="ltr">${code}</div><p><b>קוד האימות שלך.</b> שלח אותו למנהל הקבוצה בוואטסאפ, כדי שיוכל לוודא שזה באמת אתה לפני שהוא מאשר.</p></div>
        <p class="note">ברגע שתאושר, תופיע על המפה ותראה את כל החברים. אפשר לסגור את המסך הזה ולהמשיך להשתמש במפה בינתיים.</p>
        <div class="btns"><button class="btn alt" id="bEdit">שינוי שם, סמיילי וצבע</button><button class="btn alt" id="bLeave">ביטול הבקשה</button></div>`);
    bindLeave(); if ($('bEdit')) $('bEdit').onclick = setupDialog;
    return;
  }
  const isAdm = grp.role === 'admin';
  const pend = [...pending.values()].sort((a, b) => a.t - b.t);
  const pendHtml = isAdm && pend.length ? `<h3>ממתינים לאישור (${pend.length})</h3>` + pend.map(p => `
    <div class="req">${avatar(p)}<div class="grow"><b>${esc(p.name)}</b><div class="sub">קוד אימות: <b dir="ltr" class="vcode">${p.code}</b></div></div>
      <button class="btn sm" data-ok="${esc(p.id)}">אישור</button><button class="btn sm alt" data-no="${esc(p.id)}">דחייה</button></div>`).join('') +
    `<p class="note">לפני שאתה מאשר, בקש מהחבר את קוד האימות שמופיע אצלו ובדוק שהוא זהה. אם הקוד שונה, מישהו מתחזה.</p>` : '';
  const backed = store.get('backedUp', false);
  openTagged('group', isAdm ? 'הקבוצה שלי · מנהל' : 'החברים שלי', pendHtml + `
    ${isAdm && !backed ? `<div class="explain warn"><b>שמור קוד גיבוי למנהל.</b> מפתח הניהול נמצא רק במכשיר הזה. אם הוא יאבד, לא תוכל לאשר חברים חדשים. <button class="btn sm" id="bBackup2">הצג קוד גיבוי</button></div>` : ''}
    ${leaderboard()}
    <h3>על המפה</h3><div id="friendList"></div>
    <label class="tog"><span><b>שתף את המיקום שלי</b><div class="sub note" style="margin:0">רק חברים מאושרים רואים, מוצפן</div></span><input type="checkbox" id="tShare" ${sharing ? 'checked' : ''}></label>
    <label class="tog"><span>השאר מסך דלוק (מעדכן ברציפות, צורך סוללה)</span><input type="checkbox" id="tWake" ${store.get('wake', false) ? 'checked' : ''}></label>
    ${isAdm ? `<h3>הזמנת חברים</h3>
    <p class="note">שלח את הקישור לחברים. מי שפותח אותו שולח לך בקשה, ורק אחרי שתאשר הוא יראה ויופיע על המפה.</p>
    <div class="btns"><button class="btn" id="bShare">שלח קישור</button><a class="btn alt linkbtn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('המפה שלנו ל-4 העמקים 🏔️ פתחו את הקישור, בחרו כינוי וסמיילי, ואני אאשר אתכם: ' + joinLink())}">וואטסאפ</a></div>` : ''}
    <div class="explain"><b>חשוב:</b> המיקום מתעדכן כשהאפליקציה פתוחה על המסך. כשהטלפון נעול, החברים רואים את המיקום האחרון ומתי הוא עודכן.</div>
    <div class="btns"><button class="btn alt" id="bEdit">שינוי שם, סמיילי וצבע</button>${isAdm ? '<button class="btn alt" id="bBackup">קוד גיבוי למנהל</button>' : ''}<button class="btn alt" id="bLeave">${isAdm ? 'סגירת הקבוצה' : 'יציאה מהקבוצה'}</button></div>`);
  renderFriendList();
  $('tShare').onchange = e => { setSharing(e.target.checked); status(e.target.checked ? 'משתף מיקום ✓' : 'שיתוף המיקום הופסק', 2000); };
  $('tWake').onchange = e => { store.set('wake', e.target.checked); setWake(e.target.checked); };
  if ($('bShare')) $('bShare').onclick = async () => {
    const data = { title: '4 העמקים – המפה שלנו', text: 'המפה שלנו ל-4 העמקים 🏔️ פתחו, בחרו כינוי וסמיילי, ואני אאשר אתכם:', url: joinLink() };
    try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(joinLink()); status('הקישור הועתק ✓', 2000); } } catch {}
  };
  $('bEdit').onclick = setupDialog;
  for (const id of ['bBackup', 'bBackup2']) if ($(id)) $(id).onclick = backupSheet;
  bindLeave();
  for (const b of $('sheetBody').querySelectorAll('[data-ok]')) b.onclick = () => { b.disabled = true; approve(b.dataset.ok); };
  for (const b of $('sheetBody').querySelectorAll('[data-no]')) b.onclick = () => { b.disabled = true; deny(b.dataset.no); };
}
function leaderboard() {
  const rows = [{ name: me.name, emoji: me.emoji, color: me.color, st: stats, me: true }, ...visibleFriends().filter(f => f.st)]
    .filter(r => r.st).sort((a, b) => (b.st.max || 0) - (a.st.max || 0));
  if (rows.length < 2 || !rows.some(r => r.st.max || r.st.desc)) return '';
  return `<h3>🏆 שיאי היום</h3>` + rows.map((r, i) => `<div class="row lb">${['🥇', '🥈', '🥉'][i] || (i + 1)}${avatar(r)}<span class="grow">${esc(r.me ? 'אני' : r.name)}<div class="sub">${esc(statsLine(r.st) || 'עוד לא גלש היום')}</div></span></div>`).join('');
}
function bindLeave() {
  const b = $('bLeave'); if (!b) return;
  b.onclick = () => {
    if (!b.dataset.sure) {
      b.dataset.sure = 1; b.classList.add('red');
      b.textContent = grp && grp.role === 'admin' ? 'בטוח? אף אחד לא יוכל לאשר יותר' : 'בטוח? לחצו שוב';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.classList.remove('red'); b.textContent = grp && grp.role === 'admin' ? 'סגירת הקבוצה' : 'יציאה מהקבוצה'; } }, 5000);
      return;
    }
    leaveGroup();
  };
}
function renderFriendList() {
  const el = $('friendList'); if (!el) return;
  const mine = myPos ? [myPos.lon, myPos.lat] : null;
  const isAdm = grp && grp.role === 'admin';
  const list = visibleFriends().sort((a, b) => b.t - a.t);
  // חברים מאושרים שעוד לא שלחו מיקום
  const silent = roster && roster.members ? Object.entries(roster.members).filter(([id]) => id !== me.id && !list.some(f => f.id === id)).map(([id, m]) => ({ id, ...m })) : [];
  el.innerHTML = (list.map(f => {
    const d = mine ? fmtM(dist(mine, [f.lon, f.lat])) : '';
    const stale = Date.now() - f.t > STALE_MIN * 60e3;
    return `<div class="row frow" style="${stale ? 'opacity:.6' : ''}"><button class="rowbtn" data-friend="${esc(f.id)}">${avatar(f)}<span class="grow">${esc(f.name)}<div class="sub">${ago(f.t)}</div></span><span class="sub">${d}</span></button>${isAdm ? `<button class="kick" data-kick="${esc(f.id)}" aria-label="הוצאת ${esc(f.name)}">הוצא</button>` : ''}</div>`;
  }).join('') + silent.map(m => `<div class="row frow" style="opacity:.6"><span class="rowbtn">${avatar(m)}<span class="grow">${esc(okName(m.name))}<div class="sub">מאושר, עוד לא שיתף מיקום</div></span></span>${isAdm ? `<button class="kick" data-kick="${esc(m.id)}" aria-label="הוצאה">הוצא</button>` : ''}</div>`).join(''))
    || `<p class="note">${isAdm ? 'עוד אין חברים מאושרים. שלח להם את הקישור למטה.' : 'עוד אין חברים על המפה.'}</p>`;
  for (const b of el.querySelectorAll('[data-kick]')) b.onclick = () => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'בטוח?'; b.classList.add('sure'); return; }
    b.disabled = true; removeMember(b.dataset.kick);
  };
}
function backupSheet() {
  const code = backupCode();
  openTagged('backup', 'קוד גיבוי למנהל', `
    <p>עם הקוד הזה אפשר להחזיר את הניהול של הקבוצה בכל טלפון. שמור אותו במקום בטוח, למשל בפתקים או בהודעה לעצמך.</p>
    <div class="explain warn"><b>אל תשלח אותו לאף אחד.</b> מי שיש לו את הקוד הזה יכול לאשר ולהוציא חברים.</div>
    <textarea class="t code-box" id="bkTxt" readonly dir="ltr">${esc(code)}</textarea>
    <div class="btns"><button class="btn" id="bkCopy">העתק קוד</button><button class="btn alt" id="bkDone">שמרתי</button></div>`);
  $('bkCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(code); status('הקוד הועתק ✓', 2000); }
    catch { const t = $('bkTxt'); t.focus(); t.select(); status('סמן והעתק את הקוד', 2500); }
    store.set('backedUp', true);
  };
  $('bkDone').onclick = () => { store.set('backedUp', true); groupSheet(); };
}

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// באייפון, אפליקציה שנוספה למסך הבית שומרת נתונים בנפרד מ-Safari – לכן מצטרפים מתוכה
const iosTip = () => isIOS && !isStandalone ? `<div class="explain warn"><b>באייפון:</b> קודם מוסיפים את האפליקציה למסך הבית (כפתור השיתוף ב-Safari ואז "הוסף למסך הבית"), פותחים אותה משם, ורק אז מצטרפים. אחרת האפליקציה במסך הבית לא תזכור את הקבוצה. קיבלתם קישור? העתיקו אותו והדביקו בתוך האפליקציה.</div>` : '';
function setupDialog() {
  let col = me.color, emo = me.emoji;
  const j = parseJoin(location.hash);
  const mode = grp ? 'edit' : j ? 'join' : 'create';
  const title = { edit: 'הפרטים שלי', join: 'בקשת הצטרפות לקבוצה', create: 'פתיחת קבוצה' }[mode];
  openTagged('setup', title, `
    ${mode !== 'edit' ? iosTip() : ''}
    ${mode === 'join' ? '<p class="note">בחר כינוי וסמיילי. אחרי השליחה, מנהל הקבוצה יצטרך לאשר אותך.</p>' : ''}
    ${mode === 'create' ? `<details class="restore" open><summary>קיבלתי קישור הצטרפות מחבר</summary>
      <input class="t" id="jlink" dir="ltr" placeholder="הדביקו כאן את הקישור" autocomplete="off">
      <div class="btns"><button class="btn alt" id="goJoinLink">המשך להצטרפות</button></div></details>` : ''}
    ${mode === 'create' ? '<h3>או: פתיחת קבוצה חדשה שבה אני המנהל</h3>' : ''}
    <label class="f" for="nm">הכינוי שלך</label>
    <input class="t" id="nm" maxlength="20" value="${esc(me.name)}" placeholder="למשל: אורי" autocomplete="nickname">
    <label class="f">הסמיילי שלך על המפה</label>
    <div class="emojis" id="emos">${EMOJIS.map(e => `<button type="button" data-e="${e}" class="${e === emo ? 'sel' : ''}" aria-label="סמיילי ${e}">${e}</button>`).join('')}</div>
    <label class="f">הצבע שלך</label>
    <div class="colors" id="cols">${COLORS.map(c => `<button type="button" style="background:${c}" data-c="${c}" class="${c === col ? 'sel' : ''}" aria-label="צבע ${c}"></button>`).join('')}</div>
    <div class="btns"><button class="btn" id="go">${{ edit: 'שמירה', join: 'שליחת בקשה', create: 'פתיחת קבוצה (אני המנהל)' }[mode]}</button></div>
    ${mode === 'create' ? `<details class="restore"><summary>יש לי קוד גיבוי של מנהל</summary>
      <textarea class="t code-box" id="rcode" dir="ltr" placeholder="V4M1...."></textarea>
      <div class="btns"><button class="btn alt" id="goRestore">שחזור ניהול</button></div></details>` : ''}
    <p class="note">הכינוי, הסמיילי והמיקום נשלחים מוצפנים. רק חברים שהמנהל אישר יכולים לראות אותם.</p>`);
  $('emos').onclick = e => { const b = e.target.closest('[data-e]'); if (!b) return; emo = b.dataset.e; for (const x of $('emos').children) x.classList.toggle('sel', x === b); };
  $('cols').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; col = b.dataset.c; for (const x of $('cols').children) x.classList.toggle('sel', x === b); };
  const saveMe = () => { const n = $('nm').value.trim(); if (!n) { $('nm').focus(); status('צריך לבחור כינוי', 2000); return false; } me.name = n; me.color = col; me.emoji = emo; store.set('me', me); styleMe(); return true; };
  $('go').onclick = async () => {
    if (!saveMe()) return;
    $('go').disabled = true;
    try {
      if (mode === 'create') { await createGroup(); history.replaceState(null, '', location.pathname); }
      else if (mode === 'join') { await joinGroup(j); history.replaceState(null, '', location.pathname); }
      else {
        if (grp.role === 'admin' && adm && adm.members[me.id]) { Object.assign(adm.members[me.id], { name: me.name, emoji: me.emoji, color: me.color }); saveAdm(); publishRoster(); publishAdmin(); }
        if (grp.role === 'member' && grp.status === 'pending') publishRequest();
        if (sharing) publishLoc(true);
      }
      groupSheet();
    } catch (e) { console.error(e); status('משהו השתבש. נסה שוב.', 3000); $('go').disabled = false; }
  };
  if ($('goJoinLink')) $('goJoinLink').onclick = () => {
    const j2 = parseJoin($('jlink').value);
    if (!j2) { status('הקישור לא תקין. העתיקו את כל הקישור מההודעה.', 3000); return; }
    history.replaceState(null, '', location.pathname + '#j=' + j2.lobby + '.' + j2.adminPub); setupDialog();
  };
  if ($('goRestore')) $('goRestore').onclick = async () => {
    const b = parseBackup($('rcode').value);
    if (!b) { status('הקוד לא תקין', 2500); return; }
    if (!saveMe()) return;
    await restoreAdmin(b); history.replaceState(null, '', location.pathname); groupSheet();
  };
}

// הגיע קישור הצטרפות
function handleJoinHash() {
  const j = parseJoin(location.hash);
  if (!j) return false;
  if (grp && grp.lobby === j.lobby) { history.replaceState(null, '', location.pathname); return false; }
  if (grp) {
    openTagged('switch', 'קישור לקבוצה אחרת', `<p>פתחת קישור לקבוצה אחרת. אם תעבור, תצא מהקבוצה הנוכחית.</p>
      <div class="btns"><button class="btn" id="swYes">מעבר לקבוצה החדשה</button><button class="btn alt" id="swNo">להישאר</button></div>`);
    $('swYes').onclick = () => { leaveGroup(); setTimeout(setupDialog, 600); };
    $('swNo').onclick = () => { history.replaceState(null, '', location.pathname); closeSheet(); };
    return true;
  }
  setupDialog();
  return true;
}

// ---------- הפעלה ----------
map.once('load', () => {
  status('', 0);
  // כניסה קולנועית: מתחילים גבוה ומסובבים אל התצוגה הראשית
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && !sessionStorage.getItem('fv4_intro')) {
    try { sessionStorage.setItem('fv4_intro', '1'); } catch {}
    map.jumpTo({ center: [7.27, 46.06], zoom: 10.3, pitch: 35, bearing: -75 });
    map.easeTo({ ...START, duration: 4200, easing: t => 1 - Math.pow(1 - t, 3) });
  }
});
setTimeout(() => { if (loadEl.textContent === 'טוען מפה…') status('', 0); }, 8000);
(async () => {
  loadData(false);
  if (grp) { try { await setupKeys(); connect(); } catch (e) { console.error(e); } }
  if (grp && sharing) startGeo();
  else if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGeo(); }).catch(() => {});
  if (store.get('wake', false)) setWake(true);
  updateCount();
  setTimeout(() => { if (!handleJoinHash() && !store.get('welcomed', false)) welcome(); }, 700);
})();
window.addEventListener('hashchange', handleJoinHash);
function welcome() {
  store.set('welcomed', true);
  openSheet('ברוכים הבאים ל-4 העמקים', `<p>המפה מציגה את כל האתר בתלת-ממד: מסלולים לפי צבע, מעליות לפי סוג ומסעדות. לחיצה על כל דבר במפה מציגה עליו פרטים.</p>
  <div class="btns"><button class="btn" id="wJoin">פתיחת קבוצה לחברים</button><button class="btn alt" id="wLater">אחר כך</button></div>
  <p class="note">טיפ: באייפון, לחצו על כפתור השיתוף ב-Safari ואז "הוסף למסך הבית". כך האפליקציה תיפתח כמו אפליקציה רגילה.</p>
  <p class="note">טיפ לפני הנסיעה: בכפתור השכבות (◈) לחצו "שמירת המפה לשימוש בלי קליטה", כדי שהמפה תעבוד גם כשאין רשת על ההר.</p>`);
  $('wJoin').onclick = setupDialog; $('wLater').onclick = closeSheet;
}
setInterval(refreshFriends, 30000);
})();
