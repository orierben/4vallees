/* 4 Vallées – 3D ski map + encrypted live friend locations
   Data: OpenStreetMap (Overpass API) · Elevation: Mapzen/AWS Terrarium tiles · Base map: OpenFreeMap
   Live locations: MQTT over two public brokers, end-to-end encrypted (AES-GCM, ECDH key exchange). */
(() => {
'use strict';

// ---------- config ----------
const BBOX = { s: 46.02, w: 7.14, n: 46.245, e: 7.47 };
const START = { center: [7.292, 46.11], zoom: 10.15, pitch: 0, bearing: 0 };   // the app opens flat (2D), north up
const INTRO = matchMedia('(prefers-reduced-motion: reduce)').matches ? null : { center: START.center, zoom: START.zoom - 0.7, pitch: 0, bearing: 0 };   // where the opening flight starts
const EXAG = 1.35;
const OFFPISTE_FROM = 1800;   // metres; above this, riding away from the marked runs counts too
const DATA_VERSION = 4;
const OVERPASS = [
  'https://overpass.osm.ch/api/interpreter',          // OSM Switzerland – fast and less busy
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const STALE_MIN = 15, GONE_HOURS = 12, PUB_MIN_MS = 12000, PUB_MIN_M = 25, HEARTBEAT_MS = 60000;
const EMOJIS = ['⛷️','🏂','🐻','🦊','🐧','🐼','🦁','🐸','🦄','🐯','🐨','🐵','🐺','🦅','🦉','🐶','🐱','🐷','🐮','🐙','🦖','👽','🤖','😎','🤠','🥶','🤪','👑','🔥','⭐','❄️','🍺'];
const COLORS = ['#e8432f','#1f6fe0','#12a150','#9b3fd1','#f08c00','#00a3b4','#d6336c','#5c7cfa','#2b8a3e','#795548','#111111','#e67700'];

// Areas – coordinates of the actual lift stations as mapped in OpenStreetMap (verified against the data).
// [name, subtitle, lon, lat, zoom, village used for Google searches]
const PLACES = [
  ['Haute-Nendaz', 'Village · Tracouet gondola', 7.2912, 46.1798, 15, 'Haute-Nendaz'],
  ['Tracouet', 'Top station', 7.2833, 46.1618, 15, 'Nendaz'],
  ['Plan du Fou', 'Top station', 7.2940, 46.1403, 15, 'Nendaz'],
  ['Siviez', 'Base · Super-Nendaz', 7.3158, 46.1353, 15, 'Siviez'],
  ['Veysonnaz', 'Village · gondola', 7.3430, 46.1955, 15, 'Veysonnaz'],
  ['Thyon 2000', 'Resort', 7.3661, 46.1803, 15, 'Thyon'],
  ['Col des Gentianes', 'Cable car hub', 7.3021, 46.0849, 14.6, 'Verbier'],
  ['Mont-Fort', 'Summit station', 7.3184, 46.0801, 14.6, 'Verbier'],
  ['Mont Gelé', 'Cable car top station', 7.2787, 46.0965, 14.6, 'Verbier'],
  ['Verbier · Médran', 'Village · Médran station', 7.2336, 46.0936, 15, 'Verbier'],
  ['La Tzoumaz', 'Village · gondola', 7.2331, 46.1448, 15, 'La Tzoumaz'],
  ['Bruson', 'Mayens de Bruson', 7.1964, 46.0604, 15, 'Bruson']
];

// Swiss piste colours. Switzerland has no green runs – blue is the easiest.
const DIFF = {
  novice:      { name: 'Beginner', color: '#2fa84f', ch: 'Green' },
  easy:        { name: 'Easy', color: '#1f6fe0', ch: 'Blue' },
  intermediate:{ name: 'Intermediate', color: '#e11d2e', ch: 'Red' },
  advanced:    { name: 'Difficult', color: '#111827', ch: 'Black' },
  expert:      { name: 'Expert', color: '#111827', ch: 'Black' },
  freeride:    { name: 'Ski route (itinéraire)', color: '#f59e0b', ch: 'Yellow' },
  extreme:     { name: 'Extreme route', color: '#f59e0b', ch: 'Yellow' }
};
const DIFF_UNKNOWN = { name: 'Not rated', color: '#7a8796', ch: 'Grey' };

const LIFT = {
  cable_car:   { name: 'Cable car', fr: 'Téléphérique', speed: 10, ex: 'One or two large cabins shuttle back and forth. You stand inside holding your skis or board; there is a timetable or a short wait for the next cabin.' },
  gondola:     { name: 'Gondola', fr: 'Télécabine', speed: 5, ex: 'Many small closed cabins (usually 4–10 people) that run continuously. Take your skis or board off, put them in the rack and sit down. Warm and comfortable in bad weather.' },
  mixed_lift:  { name: 'Chair + gondola mix', fr: 'Télémix', speed: 5, ex: 'Chairs and gondola cabins on the same cable – choose a chair (skis on) or a closed cabin.' },
  chair_lift:  { name: 'Chairlift', fr: 'Télésiège', speed: 4, ex: 'Open chairs for 2–8 people. Ride with your skis or board on (snowboard: back foot out). Lower the safety bar and raise it before the top.' },
  drag_lift:   { name: 'Drag lift', fr: 'Téléski', speed: 3, ex: 'Pulls you up on the snow – you stay on your skis or board the whole way. Snowboard: back foot out.' },
  't-bar':     { name: 'T-bar', fr: 'Téléski (T-bar)', speed: 3, ex: 'A T-shaped bar for two people behind your thighs. Don’t sit on it!' },
  'j-bar':     { name: 'J-bar', fr: 'Téléski', speed: 3, ex: 'A one-person bar that pulls you from behind the thighs.' },
  platter:     { name: 'Button lift', fr: 'Téléski (assiette)', speed: 3, ex: 'A small disc between your legs pulls you up. Don’t sit on it.' },
  rope_tow:    { name: 'Rope tow', fr: 'Fil-neige', speed: 1.5, ex: 'A low rope for beginner and kids’ areas – hold on and get pulled.' },
  magic_carpet:{ name: 'Magic carpet', fr: 'Tapis roulant', speed: 0.8, ex: 'A conveyor belt on the snow for beginners and kids. Stand on it with your gear.' },
  funicular:   { name: 'Funicular', fr: 'Funiculaire', speed: 6, ex: 'A train on a steep track.' },
  zip_line:    { name: 'Zip line', fr: 'Tyrolienne', speed: 0, ex: 'An attraction, not a ski lift.' }
};
// Not black: a black line is a black run. And lifts hang on pylons (l.js) – only these few lie on the ground.
const LIFT_COLOR = '#56677e', LIFT_GROUND = ['magic_carpet', 'rope_tow', 'funicular'];
const LIFT_STYLE = { cable_car: { color: LIFT_COLOR, w: 3.6 }, gondola: { color: LIFT_COLOR, w: 3 }, mixed_lift: { color: LIFT_COLOR, w: 3 }, chair_lift: { color: LIFT_COLOR, w: 2.4 }, funicular: { color: LIFT_COLOR, w: 3 } };
const PISTE_TYPE = { downhill: 'Ski run', nordic: 'Cross-country trail', skitour: 'Ski-touring route', sled: 'Sledge run', hike: 'Winter walking path', snow_park: 'Snow park', playground: 'Snow playground', sleigh: 'Sleigh route', connection: 'Connection', fatbike: 'Fat-bike trail' };
const GROOM = { classic: 'Groomed', skating: 'Groomed (skating)', 'classic+skating': 'Groomed', mogul: 'Moguls', backcountry: 'Not groomed', scooter: 'Lightly groomed' };
const AMEN = { restaurant: 'Restaurant', cafe: 'Café', bar: 'Bar', pub: 'Bar', fast_food: 'Snack bar' };

// Well-known mountain restaurants (marked with a star). Details shown come from OpenStreetMap only.
const OFFICIAL = [/tracouet/, /plan.?du.?fou/, /combatseline/, /gentianes/, /igloo/, /chottes/, /carlsberg/, /caboulis/, /mont.?rouge/, /tipi/, /t[eé]tine/, /caroline/, /hameau/, /bar du lac/,
  /magrapp/, /remointze/, /novelly/, /ice ?cube/, /buvette de la chaux|la chaux/, /chez dany/, /cabane de tortin/].map(r => [r, {}]);
const CUISINE = { regional: 'Local (Valais)', swiss: 'Swiss', french: 'French', italian: 'Italian', pizza: 'Pizza', burger: 'Burgers', international: 'International', fondue: 'Fondue', raclette: 'Raclette', cheese: 'Cheese', local: 'Local', steak_house: 'Steakhouse', grill: 'Grill', sandwich: 'Sandwiches', coffee_shop: 'Coffee', crepe: 'Crêpes', asian: 'Asian', thai: 'Thai', japanese: 'Japanese', sushi: 'Sushi', chinese: 'Chinese', indian: 'Indian', mexican: 'Mexican', kebab: 'Kebab', vegetarian: 'Vegetarian', fish: 'Fish', seafood: 'Seafood', ice_cream: 'Ice cream', bakery: 'Bakery' };
// Neighbouring ski areas that fall inside the search box but are not part of the 4 Vallées
const EXCLUDE = [[7.0, 46.10, 7.185, 46.30], [7.24, 46.0, 7.50, 46.055], [7.38, 46.0, 7.50, 46.11], [7.42, 46.10, 7.50, 46.14], [7.42, 46.20, 7.60, 46.30]];   // neighbouring areas: Ovronnaz, Lac des Dix, Evolène, Nax

// ---------- helpers ----------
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
// a phone without WebGL can't draw the map – say so instead of loading forever
{ const c = document.createElement('canvas'); let gl = null; try { gl = c.getContext('webgl2') || c.getContext('webgl'); } catch {}
  if (!gl) { const s = $('splash'); if (s) s.remove(); status('This browser can’t draw the 3D map. Try Safari or Chrome, and update it if you can.'); throw new Error('no webgl'); }
  const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); }
// a time of day at the resort (Swiss time), whatever time zone the phone is in
function swissToday(h, m) {
  const now = new Date(), [zh, zm] = now.toLocaleTimeString('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
  const d = new Date(now.getTime() + ((h * 60 + m) - (zh * 60 + zm)) * 60000); d.setSeconds(0, 0); return d;
}
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// forgiving search: accents, hyphens and one or two typos don't matter ("medran" finds "Médran", "gentiane" finds "Gentianes")
function lev(a, b, max) { if (Math.abs(a.length - b.length) > max) return max + 1; let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; let lo = i; for (let j = 1; j <= b.length; j++) { c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); lo = Math.min(lo, c[j]); } if (lo > max) return max + 1; p = c; } return p[b.length]; }
function fuzzy(text, q) {
  const T = norm(text).replace(/[^a-z0-9]+/g, ' ').trim(), Q = norm(q).replace(/[^a-z0-9]+/g, ' ').trim(); if (!Q) return true;
  if (T.replace(/ /g, '').includes(Q.replace(/ /g, ''))) return true;
  const words = T.split(' ');
  return Q.split(' ').every(t => words.some(w => w.startsWith(t) || (t.length >= 4 && lev(t, w.slice(0, t.length + 1), t.length >= 7 ? 2 : 1) <= (t.length >= 7 ? 2 : 1)) || (t.length >= 4 && lev(t, w, t.length >= 7 ? 2 : 1) <= (t.length >= 7 ? 2 : 1))));
}
const R = 6371000, rad = d => d * Math.PI / 180;
function dist(a, b) {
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
const dirName = b => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];
const nf = n => Math.round(n).toLocaleString('en-US');
const fmtM = m => m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.round(m) + ' m';
function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  return (s / 3600).toFixed(s < 36000 ? 1 : 0) + ' h ago';
}
function elev(ll) { try { const e = map.queryTerrainElevation(ll); return e == null ? null : e / EXAG; } catch { return null; } }
const nearestVillage = ll => { let best = PLACES[0], bd = Infinity; for (const p of PLACES) { const d = dist(ll, [p[2], p[3]]); if (d < bd) { bd = d; best = p; } } return best[5]; };
// ---------- language ----------
// The app is written in English; in Hebrew every text on the screen is replaced from this list as it appears (before it is painted).
// Names of runs, lifts and restaurants stay as they are on the signs. "§" = any text (translated too if it is known), "#" = a number.
const LANG = store.get('lang', location.hostname === 'localhost' ? 'en' : 'he'), HEB = LANG === 'he', LOC = HEB ? 'he-IL' : 'en-GB';
const HE = {"3D map of Les 4 Vallées":"מפת תלת־ממד של 4 העמקים",
"Toggle 3D":"מעבר בין תלת־ממד למפה שטוחה",
"Map style":"סגנון המפה",
"Reset north":"צפון למעלה",
"Main":"תפריט ראשי",
"Speed – open My day":"מהירות – פתיחת היום שלי",
"Route steps":"שלבי המסלול",
"Dismiss":"סגירה",
"Simulation speed":"מהירות ההדמיה",
"Voice on or off":"הפעלה או כיבוי של הקול",
"Close":"סגירה",
"My location":"המיקום שלי",
"km/h · top":"קמ״ש · שיא",
"waiting for the slopes":"מחכה למסלולים",
"Who’s coming":"מי מגיע",
"Route":"מסלול",
"Back online – your alert was sent to your group":"הקליטה חזרה – ההתראה נשלחה לקבוצה",
"Back online – your invite was sent":"הקליטה חזרה – ההזמנה נשלחה",
"The admin declined your request":"מנהל הקבוצה דחה את הבקשה",
"You’re in! 🎉 You’re now on the map":"אתם בפנים! 🎉 עכשיו רואים אתכם על המפה",
"§ wants to join · tap Friends":"$1 רוצה להצטרף · לחצו על חברים",
"No internet connection right now. Try again in a moment.":"אין כרגע חיבור לאינטרנט. נסו שוב עוד רגע.",
"§ § approved ✓":"$1 $2 בקבוצה ✓",
"§ was removed and the group key was replaced":"$1 כבר לא בקבוצה, ומפתח ההצפנה הוחלף",
"Admin access restored ✓":"הרשאת המנהל שוחזרה ✓",
"Looking for your group…":"מחפש את הקבוצה…",
"No name":"בלי שם",
"Top station":"תחנה עליונה",
"Resort":"אתר סקי",
"Village":"כפר",
"Village · Tracouet gondola":"כפר · הגונדולה לטרקואה",
"Base · Super-Nendaz":"בסיס · סופר־ננדז",
"Village · gondola":"כפר · גונדולה",
"Cable car hub":"צומת רכבלים",
"Summit station":"תחנת הפסגה",
"Cable car top station":"תחנה עליונה של הרכבל",
"Village · Médran station":"כפר · תחנת מדראן",
"Beginner":"מתחילים",
"Green":"ירוק",
"Easy":"קל",
"Blue":"כחול",
"Intermediate":"בינוני",
"Red":"אדום",
"Difficult":"קשה",
"Black":"שחור",
"Expert":"מומחים",
"Ski route (itinéraire)":"מסלול לא מוחלק (itinéraire)",
"Yellow":"צהוב",
"Extreme route":"מסלול אקסטרים",
"Not rated":"ללא דירוג",
"Grey":"אפור",
"Cable car":"רכבל",
"Gondola":"גונדולה",
"Chair + gondola mix":"כיסאות וגונדולות יחד",
"Chairlift":"רכבל כיסאות",
"Drag lift":"מעלית גרירה",
"T-bar":"מעלית T",
"J-bar":"מעלית J",
"Button lift":"מעלית צלחת",
"Rope tow":"חבל גרירה",
"Magic carpet":"מסוע שלג",
"Funicular":"פוניקולר",
"Zip line":"אומגה",
"One or two large cabins shuttle back and forth. You stand inside holding your skis or board; there is a timetable or a short wait for the next cabin.":"קרון גדול אחד או שניים נוסעים הלוך ושוב. עומדים בפנים ומחזיקים את המגלשיים או הסנובורד. יש לוח זמנים או המתנה קצרה לקרון הבא.",
"Many small closed cabins (usually 4–10 people) that run continuously. Take your skis or board off, put them in the rack and sit down. Warm and comfortable in bad weather.":"הרבה קרונות קטנים וסגורים (בדרך כלל ל־4 עד 10 אנשים) שנוסעים ברצף. מורידים את המגלשיים או הסנובורד, שמים אותם במתקן ומתיישבים. חם ונוח במזג אוויר גרוע.",
"Chairs and gondola cabins on the same cable – choose a chair (skis on) or a closed cabin.":"כיסאות וקרונות סגורים על אותו כבל. בוחרים כיסא (עם המגלשיים על הרגליים) או קרון סגור.",
"Open chairs for 2–8 people. Ride with your skis or board on (snowboard: back foot out). Lower the safety bar and raise it before the top.":"כיסאות פתוחים ל־2 עד 8 אנשים. עולים עם המגלשיים או הסנובורד על הרגליים (בסנובורד הרגל האחורית בחוץ). מורידים את מוט הבטיחות, ומרימים אותו לפני הירידה למעלה.",
"Pulls you up on the snow – you stay on your skis or board the whole way. Snowboard: back foot out.":"מושכת אתכם במעלה השלג. נשארים על המגלשיים או הסנובורד כל הדרך. בסנובורד הרגל האחורית בחוץ.",
"A T-shaped bar for two people behind your thighs. Don’t sit on it!":"מוט בצורת T לשני אנשים, מאחורי הירכיים. לא מתיישבים עליו!",
"A one-person bar that pulls you from behind the thighs.":"מוט לאדם אחד שמושך מאחורי הירכיים.",
"A small disc between your legs pulls you up. Don’t sit on it.":"צלחת קטנה בין הרגליים מושכת אתכם למעלה. לא מתיישבים עליה.",
"A low rope for beginner and kids’ areas – hold on and get pulled.":"חבל נמוך לאזורי מתחילים וילדים. מחזיקים ונמשכים.",
"A conveyor belt on the snow for beginners and kids. Stand on it with your gear.":"מסוע על השלג למתחילים ולילדים. עומדים עליו עם הציוד.",
"A train on a steep track.":"רכבת על מסילה תלולה.",
"An attraction, not a ski lift.":"אטרקציה, לא מעלית סקי.",
"Ski run":"מסלול סקי",
"Cross-country trail":"מסלול סקי למרחקים",
"Ski-touring route":"מסלול סקי טיולים",
"Sledge run":"מסלול מזחלות",
"Winter walking path":"שביל הליכה בחורף",
"Snow park":"סנופארק",
"Snow playground":"מגרש משחקים בשלג",
"Sleigh route":"מסלול מזחלת סוסים",
"Connection":"מעבר מקשר",
"Fat-bike trail":"מסלול אופני שלג",
"Groomed":"מוחלק",
"Groomed (skating)":"מוחלק (סקייטינג)",
"Moguls":"מוגולים",
"Not groomed":"לא מוחלק",
"Lightly groomed":"מוחלק חלקית",
"Restaurant":"מסעדה",
"Café":"בית קפה",
"Bar":"בר",
"Pub":"פאב",
"Snack bar":"מזנון",
"Local (Valais)":"מקומי (ואלה)",
"Swiss":"שווייצרי",
"French":"צרפתי",
"Italian":"איטלקי",
"Pizza":"פיצה",
"Burgers":"המבורגרים",
"International":"בינלאומי",
"Fondue":"פונדו",
"Raclette":"רקלט",
"Cheese":"גבינות",
"Local":"מקומי",
"Steakhouse":"בשרים",
"Grill":"גריל",
"Sandwiches":"כריכים",
"Coffee":"קפה",
"Crêpes":"קרפים",
"Asian":"אסייתי",
"Thai":"תאילנדי",
"Japanese":"יפני",
"Sushi":"סושי",
"Chinese":"סיני",
"Indian":"הודי",
"Mexican":"מקסיקני",
"Kebab":"קבב",
"Vegetarian":"צמחוני",
"Fish":"דגים",
"Seafood":"פירות ים",
"Ice cream":"גלידה",
"Bakery":"מאפייה",
"This browser can’t draw the 3D map. Try Safari or Chrome, and update it if you can.":"הדפדפן הזה לא מצליח להציג את המפה. נסו בספארי או בכרום, ועדכנו אותו אם אפשר.",
"just now":"עכשיו",
"# min ago":"לפני $1 דק׳",
"# h ago":"לפני $1 שע׳",
"Loading runs, lifts and restaurants…":"טוען מסלולים, מעליות ומסעדות…",
"Refreshing data from OpenStreetMap…":"מרענן נתונים מ־OpenStreetMap…",
"Data updated ✓":"הנתונים עודכנו ✓",
"Can’t reach the data servers right now – showing saved data.":"אין כרגע גישה לשרתי הנתונים – מוצגים הנתונים השמורים.",
"Couldn’t load run data. Showing a simpler run layer for now – try again from Map.":"לא הצלחתי לטעון את המסלולים. בינתיים מוצגת שכבה פשוטה יותר – נסו שוב דרך תפריט המפה.",
"Take me here":"קחו אותי לכאן",
"Take me there":"קחו אותי לשם",
"👋 Let’s meet":"👋 בואו ניפגש",
"Let’s meet":"בואו ניפגש",
"Show on map":"הצגה במפה",
"Elevation profile":"פרופיל גבהים",
"Run":"מסלול",
"Runs":"מסלולים",
"Lift":"מעלית",
"Lifts":"מעליות",
"Areas":"אזורים",
"Restaurants":"מסעדות",
"No. §":"מס׳ $1",
"Floodlit":"מואר בלילה",
"Yellow ski route (itinéraire):":"מסלול צהוב (itinéraire):",
"not groomed. Check the resort’s piste map and today’s conditions before skiing it.":"לא מוחלק. לפני שיורדים בו, בדקו את מפת האתר ואת התנאים היום.",
"Length":"אורך",
"Measuring the slope…":"מודד את השיפוע…",
"Measuring…":"מודד…",
"# connected sections":"$1 קטעים מחוברים",
"one section":"קטע אחד",
"Run without a name":"מסלול בלי שם",
"The map data has no name for it":"אין לו שם בנתוני המפה",
"along the slope":"לאורך המדרון",
"Vertical":"הפרש גובה",
"Avg. slope":"שיפוע ממוצע",
"Avg. gradient":"שיפוע ממוצע",
"Steepest":"הכי תלול",
"Length is measured along the run’s centre line; slopes come from an elevation model and are smoothed, so a short steep pitch can be steeper than shown.":"האורך נמדד לאורך אמצע המסלול. השיפועים מחושבים ממודל גבהים ומוחלקים, כך שקטע קצר ותלול יכול להיות תלול יותר ממה שמוצג.",
"on the map":"על המפה",
"Elevation data unavailable right now (no connection?).":"נתוני הגובה לא זמינים כרגע (אין קליטה?).",
"Bubble":"כיסוי מגן",
"Heated seats":"מושבים מחוממים",
"Lift no.":"מס׳ מעלית",
"Lift no. §":"מעלית מס׳ $1",
"Rise":"עלייה",
"Seats":"מושבים",
"Capacity":"תפוקה",
"★ Known mountain restaurant":"★ מסעדת הרים מוכרת",
"In the village":"בכפר",
"Cuisine":"מטבח",
"Hours":"שעות פתיחה",
"(OpenStreetMap)":"(OpenStreetMap)",
"Phone":"טלפון",
"Website":"אתר",
"Terrace":"מרפסת",
"Yes":"יש",
"Altitude":"גובה",
"From you":"מכם",
"straight line":"בקו ישר",
"Lift station":"תחנת מעלית",
"Explore":"חיפוש",
"Run, lift or restaurant…":"מסלול, מעלית או מסעדה…",
"The whole 4 Vallées":"כל 4 העמקים",
"Overview":"מבט כללי",
"Nothing found.":"לא נמצא כלום.",
"Still loading the data…":"הנתונים עדיין נטענים…",
"Jump to an area":"מעבר לאזור",
"Guide":"מדריך",
"Two fingers up/down to tilt, twist to rotate, pinch to zoom. Tap any run, lift or restaurant for details.":"שתי אצבעות למעלה או למטה מטות את המפה, סיבוב שלהן מסובב אותה, וצביטה עושה זום. לחצו על מסלול, מעלית או מסעדה כדי לראות פרטים.",
"Drag to move, scroll to zoom, hold the right mouse button and drag to turn and tilt. Click any run, lift or restaurant for details.":"גוררים כדי לזוז, גוללים כדי לעשות זום, וגוררים עם הכפתור הימני כדי לסובב ולהטות. לחצו על מסלול, מעלית או מסעדה כדי לראות פרטים.",
"👋 Show me around":"👋 סיור באפליקציה",
"A short tour of all the buttons":"הסבר קצר על כל הכפתורים",
"Run colours in Switzerland":"צבעי המסלולים בשווייץ",
"Swiss runs are blue, red and black – blue is the easiest. Yellow routes are not groomed.":"בשווייץ המסלולים הם כחולים, אדומים ושחורים. כחול הוא הקל ביותר. מסלולים צהובים לא מוחלקים.",
"Lift types":"סוגי מעליות",
"On the map":"על המפה",
"Restaurant, café or bar on the mountain – tap for details":"מסעדה, בית קפה או בר על ההר – לחצו לפרטים",
"Well-known mountain restaurant":"מסעדת הרים מוכרת",
"You":"אתם",
"A friend – tap to see where they are and when they were last seen":"חבר – לחצו כדי לראות איפה הוא ומתי נראה לאחרונה",
"Gestures":"תנועות",
"Data: © OpenStreetMap contributors. Runs and lifts can be incomplete or out of date – the official resort map and on-site signs always come first.":"נתונים: © התורמים ל־OpenStreetMap. ייתכנו מסלולים ומעליות חסרים או לא מעודכנים. המפה הרשמית של האתר והשלטים בשטח תמיד קובעים.",
"Colours, lifts and symbols":"צבעים, מעליות וסימנים",
"Winter":"חורף",
"Satellite":"לוויין",
"Topo":"טופוגרפית",
"Map":"מפה",
"Mountain restaurants":"מסעדות על ההר",
"Village restaurants too":"גם מסעדות בכפרים",
"Blue runs only":"רק מסלולים כחולים",
"Fades red and black runs":"מחליש את האדומים והשחורים",
"Touring, cross-country & sledging":"סקי טיולים, סקי למרחקים ומזחלות",
"Runs, lifts and restaurants: OpenStreetMap, updated §. Saved on the phone, so they show even without signal.":"מסלולים, מעליות ומסעדות: OpenStreetMap, עודכן $1. שמורים בטלפון ומופיעים גם בלי קליטה.",
"Style and layers":"סגנון ושכבות",
"Not ready yet – close and reopen the app, then try again.":"עוד לא מוכן – סגרו ופתחו את האפליקציה ונסו שוב.",
"Saving map… #% (# MB)":"שומר את המפה… $1% ($2 MB)",
"Saving map… #%":"שומר את המפה… $1%",
"Saving map…":"שומר את המפה…",
"Some parts failed – try again":"חלק מהמפה לא נשמר – נסו שוב",
"Map saved ✓":"המפה נשמרה ✓",
"Saved # of # parts. Try again on Wi-Fi.":"נשמרו $1 מתוך $2 חלקים. נסו שוב ב־Wi-Fi.",
"The whole 4 Vallées map is saved on this phone ✓":"המפה של כל 4 העמקים שמורה בטלפון ✓",
"Location is blocked. Allow location access for this site in your phone settings.":"הגישה למיקום חסומה. אפשרו אותה לאתר הזה בהגדרות הטלפון.",
"Waiting for GPS…":"מחכה ל־GPS…",
"Nothing is measured until you press Start. Start again as often as you like – the day adds up.":"שום דבר לא נמדד עד שלוחצים על התחלה. אפשר לעצור ולהתחיל כמה פעמים שרוצים – הכול מצטבר ליום אחד.",
"Measuring since §.":"מודד מאז $1.",
"Measuring since § · counts as soon as you’re riding on the mountain.":"מודד מאז $1 · הספירה תתחיל כשתגלשו על ההר.",
"▶ Start":"▶ התחלה",
"■ Stop":"■ עצירה",
"Start":"התחלה",
"# km/h top":"שיא $1 קמ״ש",
"§ m down":"$1 מ׳ ירידה",
"My day":"היום שלי",
"Top speed":"מהירות שיא",
"Vertical down":"סך הירידה",
"Distance":"מרחק",
"Highest point":"הנקודה הגבוהה",
"Altitude now":"הגובה עכשיו",
"Measured only on the mountain and while the app is open on screen; resets every day. Friends in your group can see your stats, but not your route.":"נמדד רק על ההר וכשהאפליקציה פתוחה על המסך, ומתאפס כל יום. חברים בקבוצה רואים את הנתונים שלכם, אבל לא את הדרך שעשיתם.",
"Today":"היום",
"You’re § from the 4 Vallées":"אתם במרחק $1 מ־4 העמקים",
"Me":"אני",
"Finding you…":"מאתר אתכם…",
"Friends":"חברים",
"Pending":"ממתין",
"# friends":"$1 חברים",
"1 friend":"חבר אחד",
"This phone doesn’t allow keeping the screen on from the browser.":"הטלפון הזה לא מאפשר לדפדפן להשאיר את המסך דלוק.",
"§ from you":"$1 מכם",
"Speed":"מהירות",
"Status":"סטטוס",
"Rides":"גולש ב",
"Last seen":"נראה לאחרונה",
"Near":"קרוב ל",
"Near §":"ליד $1",
"near §":"ליד $1",
"Friend":"חבר",
"Request declined":"הבקשה נדחתה",
"Waiting for approval":"מחכה לאישור",
"The group admin didn’t approve your request. If that’s a mistake, ask them for a new invite link.":"מנהל הקבוצה לא אישר את הבקשה. אם זו טעות, בקשו ממנו קישור הזמנה חדש.",
"Leave":"יציאה",
"Your verification code.":"קוד האימות שלכם.",
"Send it to the group admin (e.g. on WhatsApp) so they can check it’s really you before approving.":"שלחו אותו למנהל הקבוצה (למשל בוואטסאפ), כדי שיוודא שזה באמת אתם לפני שיאשר.",
"As soon as you’re approved you’ll appear on the map and see everyone. You can close this and keep using the map meanwhile.":"ברגע שתאושרו תופיעו על המפה ותראו את כולם. בינתיים אפשר לסגור ולהמשיך להשתמש במפה.",
"Edit name & emoji":"עריכת שם ואימוג׳י",
"Cancel request":"ביטול הבקשה",
"Waiting for approval (#)":"מחכים לאישור ($1)",
"Code:":"קוד:",
"Approve":"אישור",
"Decline":"דחייה",
"Before approving, ask your friend for the code shown on their phone and check it matches. A different code means someone else is using the link.":"לפני שמאשרים, בקשו מהחבר את הקוד שמופיע אצלו ובדקו שהוא זהה. קוד אחר אומר שמישהו אחר משתמש בקישור.",
"My group":"הקבוצה שלי",
"Save your admin backup code.":"שמרו את קוד הגיבוי של המנהל.",
"The admin key lives only on this device – without it you can’t approve new friends if the phone is lost.":"מפתח המנהל נמצא רק בטלפון הזה. אם הטלפון יאבד, בלי הקוד לא תוכלו לאשר חברים חדשים.",
"Show backup code":"הצגת קוד הגיבוי",
"Our 4 Vallées ski map 🏔️ Open the link, pick a nickname and emoji, and I’ll approve you:":"מפת הסקי שלנו ל־4 העמקים 🏔️ פתחו את הקישור, בחרו כינוי ואימוג׳י, ואני אאשר אתכם:",
"Our 4 Vallées ski map 🏔️ Open it, pick a nickname and emoji, and I’ll approve you:":"מפת הסקי שלנו ל־4 העמקים 🏔️ פתחו אותה, בחרו כינוי ואימוג׳י, ואני אאשר אתכם:",
"4 Vallées – our ski map":"4 Vallées – מפת הסקי שלנו",
"Invite friends":"הזמנת חברים",
"Send the link. Whoever opens it sends you a request – only after you approve can they see anyone or appear on the map.":"שלחו את הקישור. מי שפותח אותו שולח לכם בקשה, ורק אחרי שתאשרו הוא יראה את האחרים ויופיע על המפה.",
"Share invite link":"שיתוף קישור הזמנה",
"WhatsApp":"וואטסאפ",
"Admin backup code":"קוד גיבוי של המנהל",
"Close group":"סגירת הקבוצה",
"Leave group":"יציאה מהקבוצה",
"Share my location":"שיתוף המיקום שלי",
"Only approved friends see it · encrypted":"רק חברים שאושרו רואים אותו · מוצפן",
"Keep screen on":"השארת המסך דלוק",
"Updates continuously, uses more battery":"מתעדכן ברציפות, צורך יותר סוללה",
"Good to know:":"כדאי לדעת:",
"your location updates while the app is open on screen. When the phone is locked, friends see your last position and when it was updated.":"המיקום מתעדכן כשהאפליקציה פתוחה על המסך. כשהטלפון נעול, החברים רואים את המיקום האחרון ומתי עודכן.",
"You’re the admin":"אתם מנהלי הקבוצה",
"Group":"קבוצה",
"Sharing your location ✓":"המיקום שלכם משותף ✓",
"Location sharing stopped":"שיתוף המיקום הופסק",
"Link copied ✓":"הקישור הועתק ✓",
"🏆 Today’s leaderboard":"🏆 טבלת היום",
"No skiing yet today":"עוד לא גלש היום",
"Sure? Nobody can approve after this":"בטוח? אחרי זה אף אחד לא יוכל לאשר",
"Tap again to confirm":"לחצו שוב לאישור",
"Remove §":"הסרת $1",
"Remove":"הסרה",
"Approved · hasn’t shared a location yet":"בקבוצה · עוד לא שיתף מיקום",
"No approved friends yet – send them the invite link below.":"אין עדיין חברים בקבוצה – שלחו להם את קישור ההזמנה למטה.",
"Nobody on the map yet.":"אף אחד עוד לא על המפה.",
"Sure?":"בטוח?",
"With this code you can restore admin access to the group on any phone. Keep it somewhere safe – for example in your notes or a message to yourself.":"עם הקוד הזה אפשר לשחזר את ניהול הקבוצה בכל טלפון. שמרו אותו במקום בטוח, למשל בפתקים או בהודעה לעצמכם.",
"Don’t send it to anyone.":"אל תשלחו אותו לאף אחד.",
"Whoever has this code can approve and remove friends.":"מי שמחזיק בקוד יכול לאשר ולהסיר חברים.",
"Copy code":"העתקת הקוד",
"I’ve saved it":"שמרתי",
"Keep it private":"לשמור בסוד",
"Code copied ✓":"הקוד הועתק ✓",
"Select and copy the code":"סמנו והעתיקו את הקוד",
"On iPhone:":"באייפון:",
"first add the app to your Home Screen (Share button in Safari → “Add to Home Screen”), open it from there, and only then join. Otherwise the Home Screen app won’t remember your group. Got a link? Copy it and paste it inside the app.":"קודם הוסיפו את האפליקציה למסך הבית (כפתור השיתוף בספארי ← ״הוספה למסך הבית״), פתחו אותה משם, ורק אז הצטרפו. אחרת האפליקציה במסך הבית לא תזכור את הקבוצה. קיבלתם קישור? העתיקו והדביקו אותו בתוך האפליקציה.",
"My profile":"הפרופיל שלי",
"Join the group":"הצטרפות לקבוצה",
"Friends on the map":"חברים על המפה",
"Pick a nickname and an emoji. After you send the request, the group admin needs to approve you.":"בחרו כינוי ואימוג׳י. אחרי שליחת הבקשה, מנהל הקבוצה צריך לאשר אתכם.",
"Paste the link here":"הדביקו כאן את הקישור",
"I got an invite link from a friend":"קיבלתי קישור הזמנה מחבר",
"Continue":"המשך",
"Or start a new group (you’ll be the admin)":"או פתחו קבוצה חדשה (אתם תנהלו אותה)",
"Emoji §":"אימוג׳י $1",
"Colour §":"צבע $1",
"Save":"שמירה",
"Send request":"שליחת בקשה",
"Create group":"יצירת קבוצה",
"I have an admin backup code":"יש לי קוד גיבוי של מנהל",
"Restore admin":"שחזור הניהול",
"e.g. Ori":"למשל אורי",
"Nickname":"כינוי",
"I ride":"אני גולש/ת ב",
"Your emoji on the map":"האימוג׳י שלכם על המפה",
"Your colour":"הצבע שלכם",
"Nickname, emoji and location are end-to-end encrypted. Only friends the admin approved can see them.":"הכינוי, האימוג׳י והמיקום מוצפנים מקצה לקצה. רק חברים שהמנהל אישר יכולים לראות אותם.",
"You’ve been invited":"הוזמנתם",
"Pick a nickname first":"קודם בחרו כינוי",
"Something went wrong – please try again.":"משהו השתבש – נסו שוב.",
"That link doesn’t look right – copy the whole link from the message.":"הקישור לא נראה תקין – העתיקו את כולו מההודעה.",
"That code isn’t valid":"הקוד לא תקין",
"Invite to another group":"הזמנה לקבוצה אחרת",
"You opened an invite to a different group. Switching will take you out of your current group.":"פתחתם הזמנה לקבוצה אחרת. מעבר אליה יוציא אתכם מהקבוצה הנוכחית.",
"Switch group":"מעבר לקבוצה",
"Stay":"להישאר",
"Loading map…":"טוען את המפה…",
"Step # of #":"שלב $1 מתוך $2",
"who you are":"מי אתם",
"Hi! I’m the snowman":"היי! אני איש השלג",
"I’ll show you the app: runs, lifts and restaurants, your friends live on the map, and directions. First, tell me who you are.":"אני אסביר לכם על האפליקציה: מסלולים, מעליות ומסעדות, החברים שלכם על המפה וניווט. קודם כול, ספרו לי מי אתם.",
"Your nickname":"הכינוי שלכם",
"Next":"הבא",
"Skip":"דילוג",
"How do you ride?":"על מה גולשים?",
"routes are planned for you":"המסלולים מותאמים לכם",
"See yourself on the map":"לראות את עצמכם על המפה",
"Your phone will ask for your location. It’s used for your spot on the map, directions and SOS. Friends see it only if you join a group and turn sharing on.":"הטלפון יבקש גישה למיקום. הוא משמש להצגת המקום שלכם על המפה, לניווט ול־SOS. חברים רואים אותו רק אם תצטרפו לקבוצה ותפעילו שיתוף.",
"Turn on location":"הפעלת מיקום",
"Not now":"לא עכשיו",
"your position":"המיקום שלכם",
"Ready for the slopes":"מוכנים למסלולים",
"Map saved ✓ – save again":"המפה שמורה ✓ – שמירה מחדש",
"Save the map now":"שמירת המפה עכשיו",
"There’s often no signal up on the mountain. Save the map on this phone once, on Wi-Fi (about 80 MB) – the map, your position and directions then work without internet.":"על ההר לפעמים אין קליטה. שמרו את המפה בטלפון פעם אחת, ב־Wi-Fi (כ־80 מגה), ואז המפה, המיקום והניווט יעבדו גם בלי אינטרנט.",
"Set up friends":"הוספת חברים",
"Start exploring":"יאללה, מתחילים",
"before you go":"לפני שיוצאים",
"Meeting point":"נקודת מפגש",
"§ set a meet-up: § at §":"$1 קבע מפגש: $2 בשעה $3",
"Join a group first":"קודם הצטרפו לקבוצה",
"Finding your exact position – the alert goes out as soon as it’s found. If someone is hurt, call 144 now.":"מאתר את המיקום המדויק – ההתראה תישלח ברגע שיימצא. אם מישהו נפגע, חייגו 144 עכשיו.",
"Alert sent to your group with your location":"ההתראה נשלחה לקבוצה עם המיקום שלכם",
"No signal – your group will get the alert as soon as there is. If someone is hurt, call 144 now.":"אין קליטה – הקבוצה תקבל את ההתראה ברגע שתהיה. אם מישהו נפגע, חייגו 144 עכשיו.",
"Alert cancelled":"ההתראה בוטלה",
"Waiting for signal to alert your group":"מחכה לקליטה כדי להתריע לקבוצה",
"Your group has been alerted":"הקבוצה קיבלה התראה",
"Since § · they see where you are":"מאז $1 · הם רואים איפה אתם",
"Cancel alert":"ביטול ההתראה",
"Alert my group":"התראה לקבוצה שלי",
"Sends your location to all your friends in the app":"שולח את המיקום שלכם לכל החברים באפליקציה",
"§ needs help.":"$1 צריך עזרה.",
"§ needs help":"$1 צריך עזרה",
"§ sent an emergency alert at §.":"$1 שלח התראת חירום בשעה $2.",
"If they may be hurt, call 144 and give their position below.":"אם ייתכן שהוא נפגע, חייגו 144 ומסרו את המיקום שלמטה.",
"Their position":"המיקום שלו",
"GPS ± # m":"GPS ± $1 מ׳",
"measured at §":"נמדד בשעה $1",
"Copy":"העתקה",
"Take me to §":"קחו אותי אל $1",
"Call 144":"התקשרו 144",
"Call §":"חיוג $1",
"Emergency alert":"התראת חירום",
"Position copied":"המיקום הועתק",
"Meet at § · §":"מפגש: $1 · $2",
"Meet at §":"מפגש: $1",
"Join a group to set a meet-up":"הצטרפו לקבוצה כדי לקבוע מפגש",
"Nobody else in the group yet.":"אין עדיין אף אחד אחר בקבוצה.",
"Everyone":"כולם",
"The whole group is invited.":"כל הקבוצה מוזמנת.",
"The friends you invite see the meeting point on their map, with the way there and when they’ll arrive.":"החברים שתזמינו יראו את נקודת המפגש על המפה, איך להגיע ומתי יגיעו.",
"Where":"איפה",
"When":"מתי",
"Who":"מי",
"Send invite":"שליחת הזמנה",
"Only this friend sees it.":"רק החבר הזה רואה את זה.",
"Only these # friends see it.":"רק $1 החברים האלה רואים את זה.",
"One of the friends you picked needs to open the app once (or ask the admin to) before you can invite them privately.":"אחד החברים שבחרתם צריך לפתוח את האפליקציה פעם אחת (או שהמנהל יפתח) לפני שאפשר להזמין אותו בפרטי.",
"Invite sent: § at §":"ההזמנה נשלחה: $1 בשעה $2",
"Invite sent to # friend: § at §":"ההזמנה נשלחה לחבר אחד: $2 בשעה $3",
"Invite sent to # friends: § at §":"ההזמנה נשלחה ל־$1 חברים: $2 בשעה $3",
"No connection – friends will get it when you’re back online":"אין חיבור – החברים יקבלו את זה כשהקליטה תחזור",
"whole group":"כל הקבוצה",
"# people":"$1 אנשים",
"Cancel meet-up":"ביטול המפגש",
"Set by you":"נקבע על ידיכם",
"Set by §":"נקבע על ידי $1",
"Show":"הצגה",
"Who gets there when":"מתי כל אחד מגיע",
"Working out the routes…":"מחשב את הדרכים…",
"Times are estimates from the runs and lifts on the way.":"הזמנים הם הערכה לפי המסלולים והמעליות שבדרך.",
"Hide":"הסתרה",
"Meet-up cancelled":"המפגש בוטל",
"No route found":"לא נמצאה דרך",
"Not on the ski area":"לא באתר הסקי",
"Already there":"כבר שם",
"on time":"בזמן",
"≈ # min late":"≈ $1 דק׳ איחור",
"a lift on the way may be closed":"ייתכן שמעלית בדרך סגורה",
"Nobody is sharing a location right now.":"אף אחד לא משתף מיקום כרגע.",
"Leave now for § – you may miss the § (closes §)":"צאו עכשיו ל־$1 – $2 – סגירה ב־$3",
"Head back to § by § – § closes §":"חזרו ל־$1 עד $2 – סגירה של $3 ב־$4",
"Time to go back to § now. The § closes at §.":"הגיע הזמן לחזור ל־$1 עכשיו. הסגירה של $2 בשעה $3.",
"Time to head back to § in # minutes.":"צריך לצאת חזרה ל־$1 בעוד $2 דקות.",
"head back":"חזרה",
"Home base":"הבסיס שלי",
"Where you sleep. The app tells you when to head back before the lifts close.":"איפה אתם ישנים. האפליקציה תגיד לכם מתי לחזור לפני שהמעליות נסגרות.",
"The map":"המפה",
"Let me show you around. Tap any run, lift or restaurant to see its details, and “Take me there” for directions. Drag to move, pinch to zoom. Two fingers up or down tilt the view, twisting turns it.":"בואו, אראה לכם מה יש פה. לחצו על מסלול, מעלית או מסעדה כדי לראות פרטים, ועל ״קחו אותי לשם״ לניווט. גוררים כדי לזוז, צובטים כדי לעשות זום. שתי אצבעות למעלה או למטה מטות את המפה, וסיבוב שלהן מסובב אותה.",
"Let me show you around. Click any run, lift or restaurant to see its details, and “Take me there” for directions. Drag to move, scroll to zoom. Hold the right mouse button and drag to turn and tilt.":"בואו, אראה לכם מה יש פה. לחצו על מסלול, מעלית או מסעדה כדי לראות פרטים, ועל ״קחו אותי לשם״ לניווט. גוררים כדי לזוז, גוללים כדי לעשות זום, וגוררים עם הכפתור הימני כדי לסובב ולהטות.",
"Here you find any run, lift, restaurant or area by name, and see what’s open today.":"כאן מחפשים מסלול, מעלית, מסעדה או אזור לפי שם, ורואים מה פתוח היום.",
"Weather":"מזג אוויר",
"Snow, sun and wind on the mountain, with the avalanche bulletin and webcams.":"שלג, שמש ורוח על ההר, יחד עם דוח המפולות והמצלמות.",
"What the run colours and lift types mean, and how to use the map.":"מה אומרים צבעי המסלולים וסוגי המעליות, ואיך משתמשים במפה.",
"Press Start to measure speed, vertical and distance and to draw your route. Press Stop when you’re done. Keep the app open on the screen while measuring.":"לחצו על התחלה כדי למדוד מהירות, ירידה ומרחק ולצייר את הדרך שעשיתם. בסיום לחצו על עצירה. בזמן המדידה השאירו את האפליקציה פתוחה על המסך.",
"Start a group or join one. Friends you approve appear live on the map, and you choose when to share your own position.":"פתחו קבוצה או הצטרפו לאחת. חברים שאישרתם מופיעים על המפה בזמן אמת, ואתם מחליטים מתי לשתף את המיקום שלכם.",
"Where am I?":"איפה אני?",
"Lost? This button shows you where you are on the map.":"הלכתם לאיבוד? הכפתור הזה מראה לכם איפה אתם על המפה.",
"Map view":"תצוגת המפה",
"Switch between 3D and flat, and pick the winter, satellite or other map style.":"מעבר בין תלת־ממד למפה שטוחה, ובחירת סגנון: חורף, לוויין ועוד.",
"Emergency":"חירום",
"Your exact position, rescue phone numbers to call, and a button that alerts your group. I hope you’ll never need it.":"המיקום המדויק שלכם, מספרי טלפון של חילוץ, וכפתור שמתריע לקבוצה. אני מקווה שלא תצטרכו אותם.",
"Settings":"הגדרות",
"Your profile, voice directions and saving the map for use without signal. You can watch this tour again from there.":"הפרופיל שלכם, הנחיות קוליות ושמירת המפה לשימוש בלי קליטה. משם אפשר לראות את הסיור הזה שוב.",
"Skip tour":"דילוג על הסיור",
"Back":"חזרה",
"Done":"סיום",
"# of #":"$1 מתוך $2",
"towards run §":"לכיוון מסלול $1",
"Ride it down":"יורדים בה",
"Up":"למעלה",
"Ski":"סקי",
"End":"סיום",
"Now":"עכשיו",
"Arriving":"מגיעים",
"Then":"אחר כך",
"arrival":"הגעה",
"Simulation":"הדמיה",
"Route ready · tap for steps":"המסלול מוכן · לחצו לשלבים",
"Route to §":"הדרך אל $1",
"Time":"זמן",
"at your pace":"בקצב שלכם",
"estimate":"הערכה",
"Skiing":"גלישה",
"The lifts are closed now.":"המעליות סגורות עכשיו.",
"On this route they close between § and §. Fine for planning tomorrow.":"במסלול הזה הן נסגרות בין $1 ל־$2. מתאים לתכנון למחר.",
"Closed by the time you get there:":"ייסגר עד שתגיעו:",
"§. Pick another destination or leave earlier.":"$1. בחרו יעד אחר או צאו מוקדם יותר.",
"The top of this run can’t be reached by lift (it starts off-piste). This route takes you to the lowest part you can get to.":"אי אפשר להגיע במעלית לראש המסלול הזה (הוא מתחיל מחוץ למסלולים). הדרך הזו מביאה אתכם לחלק שאפשר להגיע אליו.",
"No lift or run reaches this exact spot. This route takes you as close as possible – § away.":"אין מעלית או מסלול שמגיעים בדיוק לנקודה הזו. הדרך הזו מביאה אתכם הכי קרוב שאפשר – $1 משם.",
"There’s no way using only the runs you chose, so this route includes harder runs (black or yellow).":"אין דרך רק במסלולים שבחרתם, לכן הדרך הזו כוללת גם מסלולים קשים יותר (שחור או צהוב).",
"chosen spot":"הנקודה שנבחרה",
"📍 My location":"📍 המיקום שלי",
"Live guidance follows your GPS, so it starts from your own location. Choose “My location” above to use it.":"ההנחיה בזמן אמת עוקבת אחרי ה־GPS, לכן היא מתחילה מהמיקום שלכם. כדי להשתמש בה בחרו למעלה ״המיקום שלי״.",
"🔊 Start with voice":"🔊 התחלה עם קול",
"Skips lifts and runs the resort marked closed this morning. Things can change during the day – always follow the signs on the mountain.":"מדלג על מעליות ומסלולים שהאתר סימן הבוקר כסגורים. המצב יכול להשתנות במהלך היום – תמיד צייתו לשלטים על ההר.",
"Couldn’t get today’s official status, so closed lifts or runs may be included – always follow the signs on the mountain.":"לא הצלחתי לקבל את הסטטוס הרשמי להיום, אז ייתכן שנכללו מעליות או מסלולים סגורים – תמיד צייתו לשלטים על ההר.",
"From":"מאיפה",
"Change":"שינוי",
"Try it from anywhere – fast-forward along the route:":"אפשר לנסות מכל מקום – הדמיה מהירה לאורך הדרך:",
"▶ Simulate":"▶ הדמיה",
"▶ Simulate with voice":"▶ הדמיה עם קול",
"End route":"סיום הניווט",
"Using blue runs only":"רק מסלולים כחולים",
"Using blue and red runs":"מסלולים כחולים ואדומים",
"Using all runs":"כל המסלולים",
"Blue only":"רק כחול",
"Blue + red":"כחול + אדום",
"All runs":"הכול",
"Then walk to §":"משם הולכים ברגל אל $1",
"≈ # min through the village":"≈ $1 דק׳ דרך הכפר",
"Walking directions":"הוראות הליכה",
"Still loading runs and lifts…":"המסלולים והמעליות עדיין נטענים…",
"Finding the best way…":"מחפש את הדרך הטובה ביותר…",
"That spot isn’t on a run or lift – pick another start.":"הנקודה הזו לא על מסלול או מעלית – בחרו התחלה אחרת.",
"You’re not on the slopes right now – pick where to start from.":"אתם לא על המסלולים כרגע – בחרו מאיפה להתחיל.",
"Your location is off – pick where to start from.":"המיקום כבוי – בחרו מאיפה להתחיל.",
"There’s no connected way on the mapped runs and lifts from here.":"אין מכאן דרך רציפה במסלולים ובמעליות שבמפה.",
"Start from":"מאיפה מתחילים",
"Live guidance with GPS":"הנחיה בזמן אמת עם GPS",
"Turns on your location":"מפעיל את המיקום",
"destination":"היעד",
"Simulation ended":"ההדמיה הסתיימה",
"Rerouting…":"מחשב דרך חדשה…",
"Rerouting":"יצאתם מהמסלול. מחשב דרך חדשה",
"Voice on":"הקול פועל",
"Voice off":"הקול כבוי",
"Dropped pin":"נקודה שסימנתם",
"the pin near §":"הנקודה ליד $1",
"the pin":"הנקודה",
"🗑 Remove pin":"🗑 הסרת הנקודה",
"Drag the pin to move it · tap it to open this again":"גררו את הנקודה כדי להזיז · לחצו עליה כדי לפתוח שוב",
"Closed this morning (§)":"סגור הבוקר ($1)",
"Closed today":"סגור היום",
"Open today":"פתוח היום",
"Due to open today":"אמור להיפתח היום",
"closes in §":"נסגר בעוד $1",
"Official resort info":"מידע רשמי מהאתר",
"Official resort info, updated §":"מידע רשמי מהאתר, עודכן $1",
"Old info – couldn’t update today":"מידע ישן – לא הצלחתי לעדכן היום",
"# of # lifts":"$1 מתוך $2 מעליות",
"# of # runs":"$1 מתוך $2 מסלולים",
"links #/#":"מעברים $1/$2",
"Lifts open or due":"מעליות פתוחות או עומדות להיפתח",
"Lifts running":"מעליות פועלות",
"Runs open or due":"מסלולים פתוחים או עומדים להיפתח",
"Runs open":"מסלולים פתוחים",
"None":"אין",
"On the map, closed lifts and runs are faded and navigation avoids them.":"על המפה, מעליות ומסלולים סגורים מוצגים חלש, והניווט נמנע מהם.",
"Lifts closed today":"מעליות סגורות היום",
"Runs closed today":"מסלולים סגורים היום",
"§. Checked three times a day: early morning, after the lifts open, and around noon. For this minute, see the live page.":"$1. נבדק שלוש פעמים ביום: מוקדם בבוקר, אחרי שהמעליות נפתחות ובסביבות הצהריים. למצב ברגע זה, ראו את הדף הרשמי.",
"Official live page":"הדף הרשמי",
"Lifts and runs":"מעליות ומסלולים",
"No route yet today – press Start in My day.":"אין עדיין מסלול היום – לחצו על התחלה ב״היום שלי״.",
"No route saved for that day.":"לא נשמר מסלול ליום הזה.",
"My route today":"המסלול שלי היום",
"My route":"המסלול שלי",
"Drawn while you’re measuring":"מצויר בזמן מדידה",
"No route saved":"לא נשמר מסלול",
"colour = speed":"הצבע = מהירות",
"Show my route on the map":"הצגת המסלול שלי על המפה",
"slow":"לאט",
"75+ km/h":"75+ קמ״ש",
"See this route on the map":"הצגת המסלול הזה על המפה",
"📤 Share my day":"📤 שיתוף היום שלי",
"No connection. Try again when you have signal.":"אין חיבור. נסו שוב כשתהיה קליטה.",
"Too many tries. Wait a minute and try again.":"יותר מדי ניסיונות. חכו דקה ונסו שוב.",
"Sign in with email":"כניסה עם אימייל",
"Continue without an account":"המשך בלי חשבון",
"We’ll email you a 6-digit code. No password to remember. On a new phone your nickname and emoji come back.":"נשלח לכם באימייל קוד בן 6 ספרות. אין סיסמה לזכור. בטלפון חדש הכינוי והאימוג׳י יחזרו.",
"Your email":"האימייל שלכם",
"Send me a code":"שלחו לי קוד",
"Your location and your group are never stored in the account.":"המיקום והקבוצה אף פעם לא נשמרים בחשבון.",
"Check the email address.":"בדקו את כתובת האימייל.",
"Sending…":"שולח…",
"The code couldn’t be sent. Try again.":"לא הצלחתי לשלוח את הקוד. נסו שוב.",
"Enter":"אישור",
"Enter the code":"הזינו את הקוד",
"6-digit code":"קוד בן 6 ספרות",
"We sent a code to":"שלחנו קוד אל",
". It can take a minute – check spam too.":". זה יכול לקחת דקה – בדקו גם בספאם.",
"Use a different email":"אימייל אחר",
"Send again in # s":"שליחה חוזרת בעוד $1 שנ׳",
"Send the code again":"שליחת הקוד שוב",
"Checking…":"בודק…",
"That code isn’t right or has expired.":"הקוד שגוי או שפג תוקפו.",
"Account":"חשבון",
"Signed in":"מחובר",
"Sign out":"יציאה",
"Delete account":"מחיקת החשבון",
"Optional. Brings your nickname and emoji back on a new phone.":"לא חובה. מחזיר את הכינוי והאימוג׳י בטלפון חדש.",
"Tap again to delete":"לחצו שוב למחיקה",
"Deleting…":"מוחק…",
"Your account was deleted.":"החשבון נמחק.",
"Couldn’t delete the account. Try again.":"לא הצלחתי למחוק את החשבון. נסו שוב.",
"Low":"נמוכה",
"Moderate":"מתונה",
"Considerable":"ניכרת",
"High":"גבוהה",
"Very high":"גבוהה מאוד",
"§ – upper range":"$1 – בטווח העליון",
"§ – lower range":"$1 – בטווח התחתון",
"New snow":"שלג חדש",
"Wind-drifted snow":"שלג שנישא ברוח",
"Old snow (weak layers)":"שלג ישן (שכבות חלשות)",
"Wet snow":"שלג רטוב",
"Gliding snow":"שלג מחליק",
"Favourable situation":"מצב נוח",
"No distinct problem":"אין בעיה מובהקת",
"Avalanche danger":"סכנת מפולות",
"Loading the official bulletin…":"טוען את הדוח הרשמי…",
"the tree line":"קו העצים",
"above §":"מעל $1",
"below §":"מתחת ל־$1",
"all elevations":"בכל הגבהים",
"Morning: §":"בבוקר: $1",
"Afternoon: §":"אחר הצהריים: $1",
"All day: §":"כל היום: $1",
"old bulletin – no newer one saved":"דוח ישן – אין חדש יותר שמור",
"valid until §":"בתוקף עד $1",
"slopes facing §":"מדרונות שפונים ל־$1",
"next update §":"עדכון הבא $1",
"Avalanche danger · off-piste":"סכנת מפולות · מחוץ למסלולים",
"Open, marked runs are protected by the resort. The level matters off-piste and on yellow itinéraires (ski routes that are marked but not prepared or patrolled).":"האתר מאבטח את המסלולים הפתוחים והמסומנים. הדרגה חשובה מחוץ למסלולים ובמסלולים צהובים (itinéraires), שמסומנים אבל לא מוכנים ולא מפוטרלים.",
"Avalanche bulletin:":"דוח מפולות:",
"WSL Institute for Snow and Avalanche Research SLF":"המכון השווייצרי לחקר שלג ומפולות SLF",
"Webcams":"מצלמות",
"360° pictures from the resorts, renewed every 10–20 minutes during the day. Swipe the picture to look around.":"תמונות 360° מהאתרים, מתחדשות כל 10–20 דקות במשך היום. החליקו על התמונה כדי להסתכל מסביב.",
"Having lunch":"בהפסקת צהריים",
"Coffee break":"בהפסקת קפה",
"Waiting at the lift":"מחכה במעלית",
"Waiting at the bottom":"מחכה למטה",
"Where is everyone?":"איפה כולם?",
"Done for today":"סיים להיום",
"Tell the group":"עדכון לקבוצה",
"Shows under your name on everyone’s map for 3 hours.":"מופיע מתחת לשם שלכם אצל כולם למשך 3 שעות.",
"Shows under your name on everyone’s map for 3 hours · tap it again to clear.":"מופיע מתחת לשם שלכם אצל כולם למשך 3 שעות · לחצו שוב כדי למחוק.",
"Turn on “Share my location” so friends see it":"הפעילו ״שיתוף המיקום שלי״ כדי שהחברים יראו את זה",
"Sent: §":"נשלח: $1",
"Status cleared":"הסטטוס נמחק",
"📍 Where I am now":"📍 איפה שאני עכשיו",
"my position":"המיקום שלי",
"📌 My dropped pin":"📌 הנקודה שסימנתי",
"Let’s meet – where?":"ניפגש – איפה?",
"Restaurant…":"מסעדה…",
"At a restaurant":"במסעדה",
"Or long-press anywhere on the map to drop a pin, then tap “👋 Let’s meet”.":"או לחצו לחיצה ארוכה על המפה כדי לסמן נקודה, ואז על ״👋 בואו ניפגש״.",
"No match":"אין תוצאות",
"Whole trip":"כל הטיול",
"# days":"$1 ימים",
"📤 Share my trip":"📤 שיתוף הטיול שלי",
"Links between areas":"מעברים בין אזורים",
"# of # open":"$1 מתוך $2 פתוחים",
"A link is a whole chain of runs and lifts between two areas – if it’s closed you can’t ski from one area to the other that way.":"מעבר הוא רצף של מסלולים ומעליות בין שני אזורים. אם הוא סגור, אי אפשר לעבור ביניהם בגלישה בדרך הזו.",
"Add the app to your Home Screen":"הוסיפו את האפליקציה למסך הבית",
"Share":"שיתוף",
"→ “Add to Home Screen”, then open it from there – it keeps your group and works full-screen.":"← ״הוספה למסך הבית״, ואז פתחו אותה משם – היא תזכור את הקבוצה ותעבוד על מסך מלא.",
"Open 24 hours":"פתוח 24 שעות",
"Today §":"היום $1",
"Mid-mountain":"אמצע ההר",
"Summits":"פסגות",
"Clear":"בהיר",
"Partly cloudy":"מעונן חלקית",
"Overcast":"מעונן",
"Fog":"ערפל",
"Drizzle":"טפטוף",
"Rain":"גשם",
"Snow":"שלג",
"Showers":"ממטרים",
"Snow showers":"ממטרי שלג",
"Thunderstorm":"סופת רעמים",
"§° · Weather":"$1°",
"Tomorrow":"מחר",
"Loading forecast…":"טוען תחזית…",
"No forecast right now – check your connection.":"אין תחזית כרגע – בדקו את החיבור.",
"Last night":"הלילה שעבר",
"summits §":"פסגות $1",
"Sun today":"שמש היום",
"feels §°":"מרגיש כמו $1°",
"wind # km/h":"רוח $1 קמ״ש",
"❄️ # cm new snow":"❄️ $1 ס״מ שלג חדש",
"☀️ § h":"☀️ $1 שע׳",
"Fresh snow · mid-mountain 2,200 m":"שלג טרי · אמצע ההר, 2,200 מ׳",
"Right now":"עכשיו",
"Freezing level now":"גובה קו הקיפאון עכשיו",
"Forecast: Open-Meteo (weather models, not the resort’s own report) · updated §. Wind gusts on the summits can close lifts.":"תחזית: Open-Meteo (מודלים של מזג אוויר, לא דיווח של האתר) · עודכן $1. משבי רוח בפסגות עלולים לסגור מעליות.",
"Snowboard":"סנובורד",
"Snowbike":"אופני שלג",
"Telemark":"טלמרק",
"Other":"אחר",
"Routes avoid T-bars and button lifts where there’s another way, and long flat sections. Shown to your friends on the map.":"הניווט נמנע ממעליות גרירה כשיש דרך אחרת, ומקטעים שטוחים ארוכים. מוצג לחברים על המפה.",
"Routes avoid T-bars and button lifts where there’s another way. Shown to your friends on the map.":"הניווט נמנע ממעליות גרירה כשיש דרך אחרת. מוצג לחברים על המפה.",
"Shown to your friends on the map.":"מוצג לחברים על המפה.",
"arrive ≈ §":"הגעה ≈ $1",
"Ambulance – any accident on the slopes":"אמבולנס – לכל תאונה על המסלולים",
"In Valais this also calls rescue helicopters":"בקנטון ואלה המספר הזה מזעיק גם מסוקי חילוץ",
"European emergency number":"מספר החירום האירופי",
"Works from any phone, also foreign SIM cards":"עובד מכל טלפון, גם עם סים זר",
"Rega – Swiss air rescue":"Rega – חילוץ אווירי שווייצרי",
"Air-Glaciers – mountain air rescue (Valais)":"Air-Glaciers – חילוץ אווירי בהרים (ואלה)",
"Police":"משטרה",
"Fire brigade":"מכבי אש",
"Poisoning (Tox Info)":"הרעלות (Tox Info)",
"Doctor on duty (Valais, not life-threatening)":"רופא תורן (ואלה, לא סכנת חיים)",
"Paid call":"שיחה בתשלום",
"Doctors – call first if it isn’t urgent. For a serious accident on the slopes call":"רופאים – התקשרו קודם אם זה לא דחוף. בתאונה קשה על המסלולים חייגו",
"Pharmacy – opening hours change with the season; call first.":"בית מרקחת – שעות הפתיחה משתנות לפי העונה, התקשרו קודם.",
"Medical centre":"מרכז רפואי",
"Pharmacy":"בית מרקחת",
"measured now":"נמדד עכשיו",
"measured # min ago – updating…":"נמדד לפני $1 דק׳ – מתעדכן…",
"Real GPS, on or off the runs":"מיקום GPS אמיתי, על המסלול או מחוץ לו",
"± # m":"± $1 מ׳",
"Your position":"המיקום שלכם",
"📍 Show my exact position":"📍 הצגת המיקום המדויק שלי",
"To read out to rescuers":"להקראה לכוחות החילוץ",
"Call":"חיוג",
"Accident on the slopes? Call 144.":"תאונה על המסלול? חייגו 144.",
"Say where you are (run name, lift, the number on the nearest piste marker) and what happened. Mark the spot above the injured person with crossed skis.":"אמרו איפה אתם (שם המסלול, המעלית, המספר על הסימון הקרוב) ומה קרה. סמנו את המקום מעל הפצוע במגלשיים מוצלבים.",
"Doctors & pharmacies":"רופאים ובתי מרקחת",
"Numbers and addresses from the official Swiss, Rega and 4 Vallées tourist office lists. Opening hours change – call first if it isn’t urgent.":"המספרים והכתובות מהרשימות הרשמיות של שווייץ, Rega ולשכות התיירות של 4 העמקים. שעות הפתיחה משתנות – התקשרו קודם אם זה לא דחוף.",
"Switzerland · free from any phone":"שווייץ · חינם מכל טלפון",
"§ m altitude":"גובה $1 מ׳",
"under Migros":"מתחת ל־Migros",
"emergencies until §":"מקרי חירום עד $1",
"My trip":"הטיול שלי",
"No route recorded this day":"לא נרשם מסלול ביום הזה",
"Runs & lifts © OpenStreetMap contributors":"מסלולים ומעליות © OpenStreetMap",
"Making your card…":"מכין את הכרטיס…",
"My trip in the 4 Vallées":"הטיול שלי ב־4 העמקים",
"My day in the 4 Vallées":"היום שלי ב־4 העמקים",
"Save image":"שמירת התמונה",
"Last saved §":"נשמר לאחרונה $1",
"Save the map again":"שמירת המפה מחדש",
"Save the map":"שמירת המפה",
"Emoji on the map":"אימוג׳י על המפה",
"Colour":"צבע",
"Navigation":"ניווט",
"Voice directions":"הנחיות קוליות",
"Use without signal":"שימוש בלי קליטה",
"Saves the map of the whole 4 Vallées on this phone (about 80 MB). Do it once on Wi-Fi before the trip.":"שומר את המפה של כל 4 העמקים בטלפון (כ־80 מגה). עשו את זה פעם אחת ב־Wi-Fi לפני הטיול.",
"Saves the map of the whole 4 Vallées on this phone (about 80 MB). Do it once on Wi-Fi before the trip. §":"שומר את המפה של כל 4 העמקים בטלפון (כ־80 מגה). עשו את זה פעם אחת ב־Wi-Fi לפני הטיול. $1",
"App":"אפליקציה",
"Version #":"גרסה $1",
"Runs and lifts: OpenStreetMap§":"מסלולים ומעליות: OpenStreetMap$1",
"Check for update":"בדיקת עדכון",
"Refresh map data":"רענון נתוני המפה",
"Saved automatically":"נשמר אוטומטית",
"You have the latest version ✓":"יש לכם את הגרסה האחרונה ✓",
"Version # is ready. End navigation first.":"גרסה $1 מוכנה. קודם סיימו את הניווט.",
"Getting version #…":"מוריד את גרסה $1…",
"Couldn’t check. Try again when you have signal.":"לא הצלחתי לבדוק. נסו שוב כשתהיה קליטה.",
"Starting route to §. First, §.":"יוצאים לדרך, אל $1. קודם כול, $2.",
"Now, §.":"עכשיו, $1.",
"In # metres, §.":"בעוד $1 מטר, $2.",
"Skis off. § is about # minutes on foot.":"מורידים את הציוד. $1 במרחק של כ־$2 דקות הליכה.",
"You’re as close as the lifts and runs go. § is § away.":"זה הכי קרוב שאפשר להגיע במעליות ובמסלולים. $1 במרחק $2.",
"You have arrived at §.":"הגעתם ליעד: $1.",
"You’ve reached the end of the runs":"הגעתם לסוף המסלולים",
"Ski lift":"מעלית סקי",
"Ski touring":"סקי טיולים",
"Playground":"מגרש משחקים",
"Tobbogan Run":"מסלול מזחלות",
"Magic Carpet":"מסוע שלג",
"Map marker":"סימון במפה",
"Toggle attribution":"מקורות המפה",
"GPS accuracy":"דיוק ה־GPS",
", updated §":", עודכן $1",
"📷 Top of the Piste de l’Ours":"📷 ראש Piste de l’Ours",
"Glacier":"הקרחון",
"the § gondola":"גונדולת $1",
"§ gondola":"גונדולת $1",
"§ chairlift":"רכבל הכיסאות $1",
"§ cable car":"רכבל $1",
"§ drag lift":"מעלית הגרירה $1",
"§ button lift":"מעלית הגרירה $1",
"§ t-bar":"מעלית הגרירה $1",
"§ funicular":"הפוניקולר $1",
", updated §. Saved on the phone, so they show even without signal.":", עודכן $1. שמורים בטלפון ומופיעים גם בלי קליטה.",
"Runs, lifts and restaurants: OpenStreetMap. Saved on the phone, so they show even without signal.":"מסלולים, מעליות ומסעדות: OpenStreetMap. שמורים בטלפון ומופיעים גם בלי קליטה.",
"Next days":"הימים הבאים",
"Max temperature: summits (3,000 m) / village (1,400 m). Snow, sun and wind for mid-mountain (2,200 m).":"טמפרטורת מקסימום: פסגות (3,000 מ׳) / כפר (1,400 מ׳). שלג, שמש ורוח בגובה 2,200 מ׳.",
"# per cabin":"$1 בקרון",
"# per chair":"$1 בכיסא",
"# per carrier":"$1 במתקן",
"# / h":"$1 בשעה",
"# m on the map":"$1 מ׳ על המפה",
"# km on the map":"$1 ק״מ על המפה",
"§ · steepest 50 m":"$1 · 50 המ׳ התלולים ביותר",
"The map stopped – close the app and open it again":"המפה נעצרה. סגרו את האפליקציה ופתחו שוב",
"Ski patrol – direct line":"פטרול המסלולים – קו ישיר",
"Nendaz, Veysonnaz and Siviez: call 144.":"Nendaz, Veysonnaz ו־Siviez: התקשרו 144.",
"First aid on the mountain":"עזרה ראשונה על ההר",
"First aid":"עזרה ראשונה",
"First-aid post":"תחנת עזרה ראשונה",
"Defibrillator":"דפיברילטור",
"Defibrillator (AED)":"דפיברילטור",
"Position from OpenStreetMap.":"המיקום מתוך OpenStreetMap.",
"Someone isn’t breathing? Call":"מישהו לא נושם? התקשרו",
"first, start pressing on the chest, and send someone to fetch the defibrillator.":"קודם, התחילו בעיסויי לב ושלחו מישהו להביא את הדפיברילטור.",
"Ski patrol and first aid. It may be unstaffed – for a serious accident call":"פטרול המסלולים ועזרה ראשונה. ייתכן שאין שם אף אחד – בתאונה קשה התקשרו",
"and stay with the injured person.":"והישארו עם הפצוע.",
"Defibrillator · §":"דפיברילטור · $1",
"First-aid post · §":"תחנת עזרה ראשונה · $1",
"Nearest defibrillators":"הדפיברילטורים הקרובים",
"Defibrillators in the ski area":"דפיברילטורים באזור הסקי",
"Toilets":"שירותים",
"Toilets · §":"שירותים · $1",
"Nearest first":"הקרובים קודם",
"Paid":"בתשלום",
"Position from OpenStreetMap. It may be closed when the lifts are.":"המיקום מתוך OpenStreetMap. ייתכן שהמקום סגור כשהמעליות סגורות.",
"Only toilets that are really mapped. Mountain restaurants have their own.":"רק שירותים שרשומים במפה. במסעדות שעל ההר יש שירותים משלהן.",
"Take me to":"קחו אותי אל",
"The top":"ראש המסלול",
"The bottom":"תחתית המסלול",
"Bottom station":"התחנה התחתונה",
"the top of §":"החלק העליון של $1",
"the bottom of §":"החלק התחתון של $1",
"The very top of this run can’t be reached on the open lifts and runs you chose. This route joins it further down.":"אי אפשר להגיע ממש לראש המסלול הזה במעליות ובמסלולים הפתוחים שבחרתם. הדרך הזו מצטרפת אליו קצת יותר למטה.",
"On the map, closed lifts and runs are faded with a red sign, and navigation avoids them.":"על המפה, מעליות ומסלולים סגורים מוצגים חלש עם תמרור אדום, והניווט נמנע מהם.",
"Closed today – run or lift":"סגור היום – מסלול או מעלית",
"A hazard your group marked – press and hold the map to mark one":"סכנה שהקבוצה סימנה – לחיצה ארוכה על המפה מסמנת אחת",
"Back online – your message was sent to the group":"הקליטה חזרה – ההודעה נשלחה לקבוצה",
"⚠️ Hazard here":"⚠️ יש פה סכנה",
"⚠️ Mark a hazard here":"⚠️ סימון סכנה כאן",
"Mark a hazard":"סימון סכנה",
"Your group sees it on the map for the rest of the day, and is warned when they get close.":"הקבוצה רואה את זה על המפה עד סוף היום, ומקבלת אזהרה כשמתקרבים.",
"Ice":"קרח",
"Rocks":"אבנים",
"Too little snow":"מעט מדי שלג",
"Danger":"סכנה",
"Someone hurt? Call":"מישהו נפגע? חייגו",
". This mark only reaches your group, not the ski patrol.":". הסימון מגיע רק לקבוצה שלכם, לא לצוות החילוץ.",
"Marked – your group sees it":"סומן – הקבוצה רואה את זה",
"No signal – your group will see it as soon as there is":"אין קליטה – הקבוצה תראה את זה ברגע שתהיה",
"§ marked a hazard: §":"$1 סימן סכנה: $2",
"§ marked a hazard: § near §":"$1 סימן סכנה: $2, ליד $3",
"Careful, hazard ahead: §":"זהירות, סכנה לפניכם: $1",
"Marked at":"סומן בשעה",
"Marked by you. It may have changed since.":"סומן על ידיכם. ייתכן שהמצב השתנה מאז.",
"Marked by §. It may have changed since.":"סומן על ידי $1. ייתכן שהמצב השתנה מאז.",
"Remove for everyone":"הסרה אצל כולם",
"Hide on my map":"הסתרה במפה שלי",
"Menu":"תפריט",
"Map style, 3D, the guide to run colours, and your settings. You can watch this tour again from there.":"סגנון המפה, תלת־ממד, מדריך לצבעי המסלולים וההגדרות. משם אפשר גם לראות שוב את הסיור.",
"Ask me":"שאלו אותי",
"Hi! How can I help?":"היי! במה לעזור?",
"Write a question…":"כתבו שאלה…",
"Where are the nearest toilets?":"איפה השירותים הקרובים?",
"What’s open today?":"מה פתוח היום?",
"When should I head back?":"מתי צריך לחזור?",
"Where are my friends?":"איפה החברים שלי?",
"Coffee nearby":"קפה קרוב",
"A bar nearby":"בר קרוב",
"The nearest lift":"המעלית הקרובה",
"A blue run nearby":"מסלול כחול קרוב",
"A red run nearby":"מסלול אדום קרוב",
"A black run nearby":"מסלול שחור קרוב",
"When do the lifts close?":"מתי המעליות נסגרות?",
"Today’s weather":"מזג האוויר היום",
"Tomorrow’s weather":"מזג האוויר מחר",
"See the mountain live":"לראות את ההר בשידור חי",
"How much did I ski today?":"כמה גלשתי היום?",
"How do we set a meeting point?":"איך קובעים נקודת מפגש?",
"How do I mark a hazard?":"איך מסמנים סכנה?",
"How do I get directions?":"איך מנווטים למקום?",
"What do the colours mean?":"מה אומרים הצבעים?",
"What works without signal?":"מה עובד בלי קליטה?",
"I need a doctor":"אני צריך רופא",
"Someone is hurt":"מישהו נפצע",
"Around me":"סביבי",
"With friends":"עם חברים",
"Help":"עזרה",
"More questions":"עוד שאלות",
"Rules of the slope":"כללי המסלול",
"Who has right of way?":"למי יש זכות קדימה?",
"How do I overtake?":"איך עוקפים?",
"Where may I stop?":"איפה מותר לעצור?",
"How do I join a run?":"איך נכנסים למסלול?",
"What does this sign mean?":"מה אומר השלט הזה?",
"The ten FIS rules":"עשרת הכללים של FIS",
"What do I do in an accident?":"מה עושים בתאונה?",
"The one ahead of you, further down the run.":"למי שלפניכם, במורד המסלול.",
"Whoever comes from behind picks a way that doesn’t put them in danger.":"מי שבא מאחור בוחר דרך שלא מסכנת אותו.",
"On any side, but far away.":"מכל צד, אבל ברווח גדול.",
"Leave so much space that the other person can turn or fall without touching you.":"השאירו מספיק מקום כדי שהאחר יוכל לפנות או ליפול בלי לגעת בכם.",
"At the side, where you are seen from far.":"בצד, במקום שרואים אתכם מרחוק.",
"Not in a narrow place and not behind a bend or a bump. Fell there? Clear the run as soon as you can.":"לא במקום צר ולא אחרי עיקול או גבעה. נפלתם שם? פנו את המסלול מהר ככל האפשר.",
"First look up the run and down the run.":"קודם מסתכלים במעלה המסלול ובמורד המסלול.",
"Set off only when it’s free. The same goes after a stop, and when you climb up.":"יוצאים רק כשפנוי. כך גם אחרי עצירה, וגם כשעולים ברגל.",
"These signs are on the official map of the 4 Vallées.":"השלטים האלה מופיעים במפה הרשמית של 4 העמקים.",
"The rules of the International Ski and Snowboard Federation (FIS), in short.":"הכללים של איגוד הסקי הבינלאומי (FIS), בקצרה.",
"Don’t put others in danger.":"לא מסכנים אחרים.",
"Ski in control, and fit your speed to your level, the snow and the crowd.":"גולשים בשליטה, במהירות שמתאימה לרמה שלכם, לשלג ולעומס.",
"Coming from behind? Keep clear of those ahead.":"באים מאחור? לא מסכנים את מי שלפניכם.",
"Overtake with plenty of space.":"עוקפים ברווח גדול.",
"Look up the run and down the run before you set off.":"מסתכלים במעלה המסלול ובמורד המסלול לפני שיוצאים.",
"Stop at the side, where you are seen.":"עוצרים בצד, במקום שרואים אתכם.",
"On foot, keep to the side.":"הולכים ברגל? רק בצד המסלול.",
"Respect the signs.":"מצייתים לשלטים.",
"In an accident, everyone must help.":"בתאונה כולם חייבים לעזור.",
"After an accident, everyone gives their name and address, also those who only saw it.":"אחרי תאונה כולם מוסרים שם וכתובת, גם מי שרק ראה.",
"Everyone must help.":"כולם חייבים לעזור.",
"Mark the place with crossed skis, and have someone warn those who come from above.":"סמנו את המקום במגלשיים מוצלבים, ושמישהו יזהיר את מי שבא מלמעלה.",
"Help the injured person and keep them warm.":"עזרו לפצוע ושמרו עליו מהקור.",
"Call for rescue. The number and your exact position are in Emergency.":"הזעיקו חילוץ. המספר והמיקום המדויק שלכם נמצאים במסך החירום.",
"Then swap names and addresses, also with those who only saw it.":"אחר כך החליפו שמות וכתובות, גם עם מי שרק ראה.",
"Closed":"סגור",
"Closed: flags":"דגלי סגור",
"Warning flags":"דגלי סכנה",
"Cliff":"מצוק",
"Crossing":"הצטלבות",
"Narrow":"היצרות",
"Snow groomer":"מכונת שלג",
"Protected forest":"יער מוגן",
"The run is closed.":"המסלול סגור.",
"Don’t go in, even if it looks fine.":"לא נכנסים, גם אם הוא נראה בסדר.",
"Red and white flags are stretched across it. Don’t go past them.":"דגלים אדומים ולבנים מתוחים לרוחבו. לא עוברים אותם.",
"A closed-off danger, for example avalanches.":"מקום מסוכן וחסום, למשל בגלל מפולות.",
"Yellow and black flags are stretched in front of it. Don’t go past them.":"דגלים צהובים ושחורים מתוחים לפניו. לא עוברים אותם.",
"Danger, cliff.":"סכנה, מצוק.",
"Stay away and don’t go past this sign.":"התרחקו ואל תעברו את השלט.",
"There is a danger ahead.":"יש סכנה בהמשך.",
"Slow down and look carefully.":"האטו והסתכלו טוב.",
"Runs cross here.":"מסלולים נפגשים כאן.",
"Slow down and look to both sides.":"האטו והסתכלו לשני הצדדים.",
"A drag lift crosses here.":"מעלית גרירה חוצה כאן.",
"Slow down, and look out for people being pulled up.":"האטו ושימו לב לאנשים שנגררים למעלה.",
"The run gets narrow.":"המסלול נעשה צר.",
"Slow down, and don’t stop there.":"האטו ואל תעצרו שם.",
"A snow groomer may be working here.":"ייתכן שעובדת כאן מכונת שלג.",
"Keep far away from it.":"התרחקו ממנה.",
"No skiing in the forest.":"אסור לגלוש ביער.",
"It’s a protected area for trees and wild animals. Stay on the run.":"זה אזור מוגן לעצים ולחיות בר. הישארו על המסלול.",
"Closes at §":"נסגרת ב־$1",
"Closed at §":"נסגרה ב־$1",
"The sign at the lift always comes first.":"השלט במעלית תמיד קובע.",
"Press and hold the map where you want to meet, then tap “👋 Let’s meet”. Your friends see the place, the way there and when each one arrives.":"לחצו לחיצה ארוכה על המפה במקום שבו תרצו להיפגש, ואז על ״👋 בואו ניפגש״. החברים יראו את המקום, איך להגיע ומתי כל אחד מגיע.",
"You need a group for that. After you start or join one, press and hold the map where you want to meet.":"בשביל זה צריך קבוצה. אחרי שתפתחו קבוצה או תצטרפו לאחת, לחצו לחיצה ארוכה על המפה במקום שבו תרצו להיפגש.",
"Tap a run, a lift or a restaurant on the map, or search for it, and then “Take me there”.":"לחצו על מסלול, מעלית או מסעדה במפה, או חפשו אותם, ואז על ״קחו אותי לשם״.",
"The resorts’ live cameras are at the bottom of the weather window. They need signal.":"המצלמות החיות של האתרים נמצאות בתחתית החלון של מזג האוויר. צריך בשבילן קליטה.",
"Find a place to eat":"למצוא מקום לאכול",
"What’s open":"מה פתוח",
"One moment…":"רגע אחד…",
"That I don’t know. This is what I can help with:":"את זה אני לא יודע. בזה אני יכול לעזור:",
"Something went wrong and I couldn’t check. Try again.":"משהו השתבש ולא הצלחתי לבדוק. נסו שוב.",
"Use my location":"להשתמש במיקום שלי",
"No position yet – try again":"עדיין אין מיקום – נסו שוב",
"Nearest to you, in a straight line:":"הכי קרוב אליכם, בקו ישר:",
"Nearest to §, in a straight line:":"הכי קרוב אל $1, בקו ישר:",
"I don’t have your position on the mountain. Nearest to the middle of the map, in a straight line:":"אין לי מיקום שלכם על ההר. הכי קרוב לאמצע המפה, בקו ישר:",
"I didn’t find one on the map.":"לא מצאתי כזה על המפה.",
"I can’t tell if they’re open right now – call first or look at the sign.":"אני לא יודע אם הם פתוחים ברגע זה. התקשרו קודם או בדקו בשלט.",
"Without the ones the resort says are closed.":"בלי אלה שהאתר מדווח שהם סגורים.",
"I don’t have today’s list, so some may be closed.":"אין לי את הרשימה של היום, אז ייתכן שחלקם סגורים.",
"I don’t have today’s list, so I don’t know if it’s open.":"אין לי את הרשימה של היום, אז אני לא יודע אם זה פתוח.",
"It isn’t in the resort’s list, so I don’t know if it’s open.":"זה לא מופיע ברשימה של האתר, אז אני לא יודע אם זה פתוח.",
"I don’t have today’s list, so I don’t know what’s open. It needs a moment of signal.":"אין לי את הרשימה של היום, אז אני לא יודע מה פתוח. צריך לזה רגע של קליטה.",
"Open today: # of # lifts and # of # runs.":"פתוחים היום: $1 מתוך $2 מעליות ו־$3 מתוך $4 מסלולים.",
"Open or due to open today: # of # lifts and # of # runs.":"פתוחים או אמורים להיפתח היום: $1 מתוך $2 מעליות ו־$3 מתוך $4 מסלולים.",
"See what’s closed":"לראות מה סגור",
"In an emergency don’t wait for me.":"במקרה חירום אל תחכו לי.",
"Here are your exact position, the rescue numbers and the alert to your group:":"כאן נמצאים המיקום המדויק שלכם, מספרי החילוץ וההתראה לקבוצה:",
"Emergency help":"עזרה בחירום",
"Call before you go. Is it serious? Use Emergency:":"התקשרו לפני שאתם באים. זה רציני? לחצו על עזרה בחירום:",
"Take me back":"קחו אותי חזרה",
"I’m counting on you sleeping in §. You can change it in Settings.":"אני מניח שאתם ישנים ב־$1. אפשר לשנות את זה בהגדרות.",
"You’re not on the mountain right now, so I can’t work it out.":"אתם לא על ההר עכשיו, אז אני לא יכול לחשב את זה.",
"To work it out I need to know where you are.":"כדי לחשב את זה אני צריך לדעת איפה אתם.",
"You’re already in §.":"אתם כבר ב־$1.",
"I don’t have today’s closing times, so I can’t say when. Look at the signs at the lifts.":"אין לי את שעות הסגירה של היום, אז אני לא יכול לומר מתי. בדקו בשלטים שליד המעליות.",
"I didn’t find a way to § on the runs and lifts that are open.":"לא מצאתי דרך אל $1 במסלולים ובמעליות הפתוחים.",
"With a quarter of an hour to spare. The sign at the lift always comes first.":"עם רבע שעה ביטחון. השלט שליד המעלית תמיד קובע.",
"You can ski to § without a lift.":"אפשר לגלוש עד $1 בלי מעלית.",
"I don’t know when the lifts on the way close. Look at the signs.":"אני לא יודע מתי המעליות שבדרך נסגרות. בדקו בשלטים.",
"The § on the way closed at §. Ask the lift staff how to get back.":"בדרך, $1 כבר סגורה מ־$2. שאלו את צוות המעליות איך חוזרים.",
"You’re not in a group yet. Start one or join one, and I can tell you where everybody is.":"אתם עוד לא בקבוצה. פתחו קבוצה או הצטרפו לאחת, ואוכל לומר לכם איפה כולם.",
"None of your friends has shared a location yet.":"אף אחד מהחברים עוד לא שיתף מיקום.",
"This is where they were last seen:":"כאן ראו אותם לאחרונה:",
"I don’t have a forecast right now. It needs a moment of signal.":"אין לי תחזית כרגע. צריך לזה רגע של קליטה.",
"§ at 2,200 m: §, §° to §°.":"$1 בגובה 2,200 מ׳: $2, בין $3° ל־$4°.",
"New snow: §. Wind up to # km/h.":"שלג חדש: $1. רוח עד $2 קמ״ש.",
"none":"אין",
"Forecast updated §":"התחזית עודכנה $1",
"Avalanche danger off the runs: # of 5, §.":"סכנת המפולות מחוץ למסלולים: $1 מתוך 5, $2.",
"From the official bulletin. Never leave the open runs without a guide and equipment.":"מהדוח הרשמי. לא יוצאים מהמסלולים הפתוחים בלי מדריך וציוד.",
"I don’t have a valid avalanche bulletin. Don’t leave the open runs.":"אין לי דוח מפולות בתוקף. אל תצאו מהמסלולים הפתוחים.",
"The full bulletin":"הדוח המלא",
"Today: # km, # m down, top speed # km/h.":"היום: $1 ק״מ, ירידה של $2 מ׳, מהירות שיא $3 קמ״ש.",
"Nothing was measured today. Press Start in My day.":"היום לא נמדד כלום. לחצו על התחלה ב״היום שלי״.",
"You’re not in the ski area right now.":"אתם לא באתר הסקי עכשיו.",
"I don’t know where you are yet.":"אני עוד לא יודע איפה אתם.",
"You’re § from §.":"אתם במרחק $1 מ־$2.",
"Height: §":"גובה: $1",
"Press and hold the map where the hazard is. Your group sees it for the rest of the day.":"לחצו לחיצה ארוכה על המפה במקום הסכנה. הקבוצה שלכם תראה את זה עד סוף היום.",
"The runs, lifts and navigation are kept on the phone. In Settings you can also save the whole map, best on Wi-Fi.":"המסלולים, המעליות והניווט שמורים בטלפון. בהגדרות אפשר לשמור גם את כל המפה, עדיף ב־Wi-Fi.",
"Blue is easy, red is intermediate and black is difficult. Yellow routes are not groomed.":"כחול הוא קל, אדום בינוני ושחור קשה. מסלולים צהובים לא מהודקים.",
"Tap one to see it on the map and get directions.":"לחצו על אחד מהם כדי לראות אותו במפה ולקבל הוראות הגעה.",
"§ is on the map. Shall we go?":"מצאתי את $1. יוצאים?",
"This is me! Tap me and ask where things are, what’s open or when to head back. I work without signal too.":"זה אני! לחצו עליי ושאלו איפה דברים נמצאים, מה פתוח ומתי לחזור. אני עובד גם בלי קליטה.",
"Blue run":"מסלול כחול",
"Red run":"מסלול אדום",
"Black run":"מסלול שחור",
"Yellow run":"מסלול צהוב",
"Green run":"מסלול ירוק",
"Grey run":"מסלול לא מדורג",
"In":"בעוד",
"Hi! What would you like to know?":"היי! מה תרצו לדעת?",
"You’re welcome! Have fun on the mountain.":"בשמחה! תיהנו על ההר.",
"Send":"שלח",
"Don’t join":"לא להצטרף",
"Install the app on your phone":"התקינו את האפליקציה בטלפון",
"It opens full-screen, without the address bar.":"היא תיפתח על מסך מלא, בלי שורת הכתובת.",
"Open the browser menu and choose “Install app” or “Add to Home screen”, then open it from the new icon.":"פתחו את התפריט של הדפדפן ובחרו ״התקנת האפליקציה״ או ״הוספה למסך הבית״, ואז פתחו אותה מהסמל החדש.",
"Install":"התקנה",
"The group invitation is waiting under “Friends”":"ההזמנה לקבוצה מחכה ב״חברים״",
"Rules and signs":"כללים ושלטים",
"What the signs mean, and who has right of way":"מה אומרים השלטים, ולמי יש זכות קדימה",
"Signs":"שלטים",
"On the run":"על המסלול",
"FIS rules":"כללי FIS",
"Ski rental":"השכרת ציוד",
"Ski rental · §":"השכרת ציוד · $1",
"Where can I rent equipment?":"איפה אפשר לשכור ציוד?",
"Only shops that the resort’s official site says rent out equipment.":"רק חנויות שבאתר הרשמי של הכפר כתוב שהן משכירות ציוד.",
"Call before you go: I don’t know if it’s open right now.":"התקשרו לפני שאתם הולכים: לא ידוע לי אם פתוח עכשיו."};
const heRules = [], heSeen = new Map(), heSkip = '[data-raw],#map .maplibregl-ctrl-attrib,script,style';
if (HEB) for (const k in HE) if (/[§#]/.test(k)) {
  let n = 0; const kinds = [];
  heRules.push([new RegExp('^' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[§#]/g, c => { kinds.push(c); n++; return c === '#' ? '([\\d.,]+)' : '(.+?)'; }) + '$', 's'), HE[k], k.replace(/[§#]/g, '').length]);
}
heRules.sort((a, b) => b[2] - a[2]);
const HE_UNITS = [
  [/^(≈ )?([\d.,]+)( ?– ?[\d.,]+)? km$/, '$1$2$3 ק״מ'], [/^(≈ )?([−\-+]?[\d.,]+)( ?– ?[\d.,]+)? m$/, '$1$2$3 מ׳'], [/^([\d.,]+) km\/h$/, '$1 קמ״ש'], [/^(≈ )?(\d+) h (\d+) min$/, '$1$2 שע׳ ו־$3 דק׳'], [/^(≈ )?(\d+) min$/, '$1$2 דק׳'], [/^([\d.,]+) h$/, '$1 שע׳'], [/^([\d.,]+) s$/, '$1 שנ׳'],
  [/^([\d.,]+) cm$/, '$1 ס״מ'], [/^([\d.,]+) → ([\d.,]+) m$/, '$1 ← $2 מ׳'], [/^([\d.,]+)\/h$/, '$1 לשעה'], [/^([\d.,]+) (?:people|persons)\/h$/, '$1 אנשים בשעה'], [/^([\d.,]+) people$/, '$1 אנשים'], [/^((?:N|NE|E|SE|S|SW|W|NW)(?: (?:N|NE|E|SE|S|SW|W|NW))*)$/, m => m.split(' ').map(x => ({ N: 'צפון', NE: 'צפון־מזרח', E: 'מזרח', SE: 'דרום־מזרח', S: 'דרום', SW: 'דרום־מערב', W: 'מערב', NW: 'צפון־מערב' }[x])).join(', ')]
];
function tr(s, depth = 0) {   // English → Hebrew; anything unknown stays as it is
  if (!HEB || !s) return s;
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/), t = m[2].replace(/\s+/g, ' ');
  if (!/[A-Za-z→]/.test(t)) return s;
  const has = Object.prototype.hasOwnProperty;
  if (has.call(HE, t)) return m[1] + HE[t] + m[3];
  if (heSeen.has(t)) return m[1] + heSeen.get(t) + m[3];
  let out = null;
  for (const [re, to] of HE_UNITS) if (re.test(t)) { out = t.replace(re, to).replace(/undefined/g, ''); break; }
  if (out == null) for (const [re, to] of heRules) { const g = t.match(re); if (g) { out = to.replace(/\$(\d)/g, (_, i) => depth < 3 ? tr(g[+i] || '', depth + 1) : g[+i] || ''); break; } }
  if (out == null) for (const sep of [' · ', ', ']) if (t.includes(sep) && depth < 3) { const p = t.split(sep), q = p.map(x => tr(x, depth + 1)); if (q.some((x, i) => x !== p[i])) { out = q.join(sep); break; } }
  if (out == null) { const g = t.match(/^([·–:(,]) (.+)$/) || t.match(/^(.+) ([·–:(,])$/); if (g && depth < 3) { const a = tr(g[1], depth + 1), b = tr(g[2], depth + 1); if (a !== g[1] || b !== g[2]) out = a + ' ' + b; } }
  if (out == null && depth < 3) { const g = t.match(/^([^\w\s\u0080-\u024f]\S* )(.+)$/); if (g) { const a = tr(g[2], depth + 1); if (a !== g[2]) out = g[1] + a; } }   // an emoji in front
  if (out == null) out = t;
  if (heSeen.size > 4000) heSeen.clear(); heSeen.set(t, out);
  return out === t ? s : m[1] + out + m[3];
}
// In right-to-left text, "027 288 70 88", "46.1169, 7.3065", "62 / 65" or "4 Vallées" would be shown back to front. An invisible mark keeps their order.
function ltrNum(s) {
  if (!HEB) return s;
  if (/[\u0590-\u05ff]/.test(s)) return s.replace(/(\d)([–\/]| \/ )(?=\d)/g, '$1\u200e$2\u200e').replace(/(^|[\s(])(?=[-−+]\d)/g, '$1\u200e');
  return /^\s*([-−+]\d|[\d±(])/.test(s) && /[A-Za-z]|^\s*[-−+]|\d[°\s,–\/:-]+\d/.test(s) ? s.replace(/^\s*/, m => m + '\u200e') : s;
}
function trNode(n) {
  if (n.nodeType === 3) { if (n.parentElement && n.parentElement.closest(heSkip)) return; const v = ltrNum(tr(n.data)); if (v !== n.data) n.data = v; return; }
  if (n.nodeType !== 1 || n.closest(heSkip)) return;
  for (const e of [n, ...n.querySelectorAll('[placeholder],[aria-label],[title]')]) for (const a of ['placeholder', 'aria-label', 'title']) if (e.hasAttribute(a)) { const v = e.getAttribute(a), w = tr(v); if (v !== w) e.setAttribute(a, w); }
  const w = document.createTreeWalker(n, 4); const list = []; while (w.nextNode()) list.push(w.currentNode); list.forEach(trNode);
}
if (HEB) {
  document.documentElement.lang = 'he'; document.documentElement.dir = 'rtl'; document.documentElement.classList.add('he');
  trNode(document.body);
  new MutationObserver(L => { for (const r of L) { if (r.type === 'childList') r.addedNodes.forEach(trNode); else if (r.type === 'characterData') trNode(r.target); else { const v = r.target.getAttribute(r.attributeName), w = v && tr(v); if (v !== w && !r.target.closest(heSkip)) r.target.setAttribute(r.attributeName, w); } } })
    .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'aria-label', 'title'] });
}
const langSeg = () => `<div class="seg" id="langSeg" data-raw><button type="button" data-lang="he" class="${HEB ? 'sel' : ''}">עברית</button><button type="button" data-lang="en" class="${HEB ? '' : 'sel'}">English</button></div>`;
document.addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (b && b.dataset.lang !== LANG) { store.set('lang', b.dataset.lang); location.reload(); } });
// ---------- avalanche danger (official SLF bulletin, CC BY 4.0) ----------
// The whole 4 Vallées lies in SLF warning region CH-4115 "Martigny - Verbier" (checked point by point:
// Haute-Nendaz, Tracouet, Siviez, Tortin, Mont-Fort, Veysonnaz, Thyon 2000, Verbier, Attelas, La Tzoumaz, Bruson).
const AVA_REGION = 'CH-4115';
const AVA_LEVEL = { low: [1, 'Low', '#c8e66b', '#1a2e05'], moderate: [2, 'Moderate', '#ffe600', '#3a2f00'], considerable: [3, 'Considerable', '#ff9a1f', '#3a1a00'], high: [4, 'High', '#ef2b2b', '#fff'], very_high: [5, 'Very high', '#7f0000', '#fff'] };
const AVA_PROBLEM = { new_snow: 'New snow', wind_slab: 'Wind-drifted snow', persistent_weak_layers: 'Old snow (weak layers)', wet_snow: 'Wet snow', gliding_snow: 'Gliding snow', favourable_situation: 'Favourable situation', no_distinct_avalanche_problem: 'No distinct problem' };
let ava = store.get('ava', null);
async function loadAva(force) {
  if (!force && ava && Date.now() - ava.t < 90 * 60e3) return ava;
  try {
    const r = await fetch('https://aws.slf.ch/api/bulletin/caaml/en/json', { cache: 'no-cache' }); if (!r.ok) throw 0;
    const j = await r.json(), b = (j.bulletins || []).find(x => (x.regions || []).some(g => g.regionID === AVA_REGION)); if (!b) throw 0;
    ava = { t: Date.now(), region: (b.regions.find(g => g.regionID === AVA_REGION) || {}).name || 'Martigny - Verbier',
      dr: (b.dangerRatings || []).map(d => ({ v: d.mainValue, p: d.validTimePeriod || 'all_day', sub: ((d.customData || {}).CH || {}).subdivision || '' })),
      probs: (b.avalancheProblems || []).map(p => ({ type: p.problemType, el: p.elevation || {}, asp: p.aspects || [], p: p.validTimePeriod || 'all_day' })),
      tend: (b.tendency || []).map(x => x.comment).filter(Boolean).join(' '), from: (b.validTime || {}).startTime, to: (b.validTime || {}).endTime, next: b.nextUpdate, pub: b.publicationTime };
    store.set('ava', ava);
  } catch { /* keep the last saved bulletin */ }
  return ava;
}
function avaWorst(a) {   // highest level for the day, with its +/- and the time of day it applies to
  let best = null;
  for (const d of a.dr) { const L = AVA_LEVEL[d.v]; if (L && (!best || L[0] > AVA_LEVEL[best.v][0])) best = d; }
  return best;
}
const avaValid = a => a && a.to && Date.now() < Date.parse(a.to);
function avaBadge(a) {
  const w = a && avaWorst(a); if (!w) return '';
  const L = AVA_LEVEL[w.v], sub = w.sub === 'plus' ? '+' : w.sub === 'minus' ? '−' : '';
  return `<span class="ava-lvl" style="background:${L[2]};color:${L[3]}">${L[0]}${sub}</span>`;
}
function avaHtml() {
  const a = ava;
  if (!a) return `<div id="avaBox"><h3>Avalanche danger</h3><p class="note">Loading the official bulletin…</p></div>`;
  const w = avaWorst(a), L = w ? AVA_LEVEL[w.v] : null, old = !avaValid(a);
  const when = d => new Date(d).toLocaleString(LOC, { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' });
  const asp = list => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].filter(x => list.includes(x)).join(' ');
  const elev = e => e.lowerBound && e.upperBound ? `${e.lowerBound}–${e.upperBound} m` : e.lowerBound ? `above ${e.lowerBound === 'treeline' ? 'the tree line' : e.lowerBound + ' m'}` : e.upperBound ? `below ${e.upperBound === 'treeline' ? 'the tree line' : e.upperBound + ' m'}` : 'all elevations';
  const split = a.dr.length > 1 && a.dr.some(d => d.p !== 'all_day') ? a.dr.map(d => `${d.p === 'earlier' ? 'Morning' : d.p === 'later' ? 'Afternoon' : 'All day'}: ${AVA_LEVEL[d.v] ? AVA_LEVEL[d.v][0] + ' ' + AVA_LEVEL[d.v][1] : d.v}`).join(' · ') : '';
  return `<div id="avaBox"><h3>Avalanche danger · off-piste</h3>
    ${L ? `<div class="ava${old ? ' old' : ''}">${avaBadge(a)}<div class="grow"><b>${L[1]}${w.sub === 'plus' ? ' – upper range' : w.sub === 'minus' ? ' – lower range' : ''}</b><div class="sub">${esc(a.region)} · ${old ? 'old bulletin – no newer one saved' : 'valid until ' + when(a.to)}</div></div></div>` : ''}
    ${split ? `<p class="note" style="margin:4px 0">${esc(split)}</p>` : ''}
    ${a.probs.length ? a.probs.map(p => `<div class="row"><span class="grow"><b>${esc(AVA_PROBLEM[p.type] || p.type)}</b><div class="sub">${esc(elev(p.el))}${p.asp.length && p.asp.length < 8 ? ' · slopes facing ' + esc(asp(p.asp)) : ''}</div></span></div>`).join('') : ''}
    ${a.tend ? `<p class="note" dir="ltr" style="text-align:left" data-raw>${esc(a.tend)}</p>` : ''}
    <p class="note">Open, marked runs are protected by the resort. The level matters off-piste and on yellow itinéraires (ski routes that are marked but not prepared or patrolled).</p>
    <p class="note">Avalanche bulletin: <a href="https://www.slf.ch/en/" target="_blank" rel="noopener">WSL Institute for Snow and Avalanche Research SLF</a>${a.next ? ' · next update ' + when(a.next) : ''}.</p></div>`;
}
async function refreshAvaBox() { const had = ava && ava.t; await loadAva(); if ($('avaBox') && (!had || ava && ava.t !== had || !$('avaBox').querySelector('.ava'))) $('avaBox').outerHTML = avaHtml(); }

// ---------- webcams (the resorts' own live panoramas – each link opens the picture itself) ----------
const RS = (host, path) => `https://${host}.roundshot.com/${path}/`;
const WEBCAMS = [
  ['Nendaz', [['Tracouet', RS('nendaz', 'arriveetracouet')], ['Lac de Tracouet', RS('nendaz', 'lacdetracouet')], ['Plan du Fou', RS('nendaz', 'plandufou')], ['Combatseline', RS('nendaz', 'combatseline')], ['Siviez', RS('nendaz', 'siviez')], ['Greppon Blanc', RS('nendaz', 'greppon-blanc')]]],
  ['Glacier', [['Mont-Fort', RS('verbier', 'montfort')], ['Col des Gentianes', RS('nendaz', 'coldesgentianes')]]],
  ['Veysonnaz · Thyon', [['Top of the Piste de l’Ours', RS('veysonnaz', 'sommet-piste-ours')], ['Thyon', RS('thyon', 'matze')], ['Trabanta', RS('thyon', 'trabanta')]]],
  ['Verbier · La Tzoumaz · Bruson', [['Les Attelas', RS('verbier', 'les-attelas')], ['Fontanet', RS('verbier', 'fontanets')], ['Savoleyres', RS('verbier', 'savoleyres')], ['Croix de Cœur', RS('verbier', 'croix-de-coeur')], ['La Tzoumaz', RS('verbier', 'tzoumaz')], ['Bruson', RS('verbier', 'bruson')]]]
];
const webcamHtml = () => `<h3>Webcams</h3>` + WEBCAMS.map(([area, cams]) => `<div class="cams"><small>${esc(area)}</small><div class="chips">${cams.map(([n, u]) => `<a class="chip" href="${u}" target="_blank" rel="noopener">📷 ${esc(n)}</a>`).join('')}</div></div>`).join('') + '<p class="note">360° pictures from the resorts, renewed every 10–20 minutes during the day. Swipe the picture to look around.</p>';

// ---------- quick status for the group ----------
const STATUSES = { ski: ['⛷️', 'Skiing'], lunch: ['🍽️', 'Having lunch'], coffee: ['☕', 'Coffee break'], lift: ['⏳', 'Waiting at the lift'], bottom: ['📍', 'Waiting at the bottom'], where: ['🧭', 'Where is everyone?'], done: ['🏠', 'Done for today'] };
const STATUS_TTL = 3 * 3600e3;
let myStat = store.get('myStat', null);
function myStatus() { return myStat && Date.now() - myStat.t < STATUS_TTL ? { k: myStat.k, t: myStat.t } : null; }
function okStatus(s) { return s && STATUSES[s.k] && typeof s.t === 'number' && Date.now() - s.t < STATUS_TTL ? { k: s.k, t: s.t } : null; }
const statusText = s => s && STATUSES[s.k] ? STATUSES[s.k][0] + ' ' + STATUSES[s.k][1] : '';
const statusSection = () => !approved() ? '' : `<h3>Tell the group</h3><div class="chips" id="statSel">${Object.entries(STATUSES).map(([k, [i, t]]) => `<button class="chip${myStatus() && myStatus().k === k ? ' sel' : ''}" data-st="${k}">${i} ${t}</button>`).join('')}</div>
  <p class="note" style="margin-top:4px">Shows under your name on everyone’s map for 3 hours${myStatus() ? ' · tap it again to clear' : ''}.</p>`;
function bindStatus() {
  const el = $('statSel'); if (!el) return;
  el.onclick = e => {
    const b = e.target.closest('[data-st]'); if (!b) return;
    myStat = myStatus() && myStatus().k === b.dataset.st ? null : { k: b.dataset.st, t: Date.now() }; store.set('myStat', myStat);
    el.querySelectorAll('[data-st]').forEach(x => x.classList.toggle('sel', !!myStat && x.dataset.st === myStat.k));
    if (myPos && sharing) publishLoc(true); else if (!sharing) status('Turn on “Share my location” so friends see it', 3500);
    status(myStat ? 'Sent: ' + statusText(myStat) : 'Status cleared', 2500); buzz(15);
  };
}

// ---------- "Let's meet" straight from the Friends screen ----------
function meetFromFriends() {
  const restos = [...DB.byId.values()].filter(f => f.kind === 'resto' && f.tags.name && inArea(f.coords[0])).sort((a, b) => a.tags.name.localeCompare(b.tags.name));
  const opts = [];
  if (myPos) opts.push(['📍 Where I am now', [myPos.lon, myPos.lat], nearestNamed([myPos.lon, myPos.lat]) ? 'near ' + nearestNamed([myPos.lon, myPos.lat]) : 'my position']);
  if (pin) { const ll = pin.getLngLat().toArray(); opts.push(['📌 My dropped pin', ll, nearestNamed(ll) ? 'the pin near ' + nearestNamed(ll) : 'the pin']); }
  openSheet('Let’s meet – where?', `${opts.map((o, i) => `<button class="row" data-mopt="${i}"><span class="grow"><b>${o[0]}</b></span><span class="chev">›</span></button>`).join('')}
    <h3>At a restaurant</h3><div class="search"><input class="t" id="mq" type="search" placeholder="Restaurant…" autocomplete="off"></div><div id="mres"></div>
    <p class="note">Or long-press anywhere on the map to drop a pin, then tap “👋 Let’s meet”.</p>`, '', 'meetwhere');
  setBack(groupSheet);
  const draw = () => { const q = norm($('mq').value.trim()); $('mres').innerHTML = restos.filter(f => !q || norm(f.tags.name).includes(q)).slice(0, 40).map(f => `<button class="row" data-mres="${f.coords[0][0]},${f.coords[0][1]}" data-n="${esc(f.tags.name)}"><span class="grow"><b>${esc(f.tags.name)}</b><div class="sub">${esc(nearestNamed(f.coords[0]) || '')}</div></span></button>`).join('') || '<p class="note">No match</p>'; };
  $('mq').oninput = draw; draw();
  $('sheetBody').onclick = e => {
    const o = e.target.closest('[data-mopt]'); if (o) { const [, ll, name] = opts[+o.dataset.mopt]; pickMeetTime(ll, name); setBack(meetFromFriends); return; }
    const r = e.target.closest('[data-mres]'); if (r) { pickMeetTime(r.dataset.mres.split(',').map(Number), r.dataset.n); setBack(meetFromFriends); }
  };
}

// ---------- whole trip (all days in this phone) ----------
function tripStats() {
  const days = savedDays().map(d => ({ d, st: d === todayKey() ? stats : okStats(store.get('stats_' + d, null)) })).filter(x => x.st && (x.st.dist > 200 || x.st.desc > 50));
  const sum = days.reduce((a, x) => ({ desc: a.desc + (x.st.desc || 0), dist: a.dist + (x.st.dist || 0), max: Math.max(a.max, x.st.max || 0), top: Math.max(a.top, x.st.top || 0) }), { desc: 0, dist: 0, max: 0, top: 0 });
  return { days, sum };
}
function tripSection() {
  const { days, sum } = tripStats(); if (days.length < 2) return '';
  return `<h3>Whole trip · ${days.length} days</h3>` + statTiles([['Vertical down', nf(Math.round(sum.desc)) + ' m'], ['Distance', (sum.dist / 1000).toFixed(1) + ' km'], ['Top speed', sum.max + ' km/h'], ['Highest point', sum.top ? nf(sum.top) + ' m' : '—']]) +
    `<div class="btns"><button class="btn alt" id="bShareTrip">📤 Share my trip</button></div>`;
}
function bindTrip() { if ($('bShareTrip')) $('bShareTrip').onclick = () => shareDay($('bShareTrip'), true); }

// ---------- "blue runs only" view ----------
let blueOnly = store.get('blueOnly', false);
// On the way only the route stands out: every other run and lift goes pale
let paleNow = false; const pale = () => navOn && !!route;
const HARD = ['all', ['==', ['get', 'kind'], 'piste'], ['!', ['in', ['get', 'diff'], ['literal', ['novice', 'easy', '']]]]], SHUT = ['==', ['get', 'closed'], 1];
// Closed and faded runs are see-through in their colour. The strength of a whole layer is one plain number, so going pale happens in the very next picture and never waits for the map to be cut anew.
const RGBA = ['to-rgba', ['to-color', ['get', 'color']]], faded = (shut, hard, all = 1) => ['let', 'c', RGBA, ['rgba', ['at', 0, ['var', 'c']], ['at', 1, ['var', 'c']], ['at', 2, ['var', 'c']], ['case', SHUT, shut, ...(blueOnly ? [HARD, hard] : []), all]]];
const lowOpacity = () => ['step', ['zoom'], pale() ? 0.12 : 1, 14.2, 0];   // 'u-lines': close in it is see-through but loaded, ready for zooming out
const isRun = ['all', ['==', ['get', 'down'], 1], ['==', ['get', 'area'], 0]];
const dirFilter = () => ['all', isRun, ['!=', ['get', 'link'], 1], ['!', SHUT], ...(blueOnly ? [['!', HARD]] : [])];
function applyBlueOnly() {
  whenStyle(() => {
    if (!map.getLayer('piste')) return;
    const q = pale(), k = q ? 0.3 : 1, set = (id, prop, v) => map.getLayer(id) && map.setPaintProperty(id, prop, v);
    set('piste', 'line-color', faded(blueOnly ? 0.2 : 0.28, 0.15)); set('u-lines', 'line-color', faded(0, 0)); set('piste-glow', 'line-color', faded(0, 0)); set('lift', 'line-color', faded(0.28, 1));
    set('piste-casing', 'line-color', blueOnly ? ['case', HARD, 'rgba(255,255,255,0.28)', '#fff'] : '#fff'); if (map.getLayer('piste-dir')) map.setFilter('piste-dir', dirFilter());
    set('piste', 'line-opacity', k); set('lift', 'line-opacity', cabOn ? 0 : k); set('lift-ground', 'line-opacity', k); set('lift-drag', 'line-opacity', cabOn ? 0 : k); cabRefresh(); set('u-lines', 'line-opacity', lowOpacity());
    set('piste-glow', 'line-opacity', q ? 0 : 0.3); set('piste-casing', 'line-opacity', q ? 0 : 0.9); set('lift-casing', 'line-opacity', q || cabOn ? 0 : 0.9); set('piste-dir', 'icon-opacity', q ? 0 : 0.95);
    for (const id of ['piste-label', 'piste-ref', 'lift-label', 'lift-tip']) set(id, 'text-opacity', q ? 0.45 : 1);
  });
}
function paleCheck() { if (paleNow !== pale()) { paleNow = pale(); applyBlueOnly(); } }

// ---------- links between areas (from the official status list) ----------
const isLink = x => /connection/i.test(x.diff || '');
function linksHtml() {
  if (!ST || !ST.slopes) return '';
  const L = ST.slopes.filter(isLink); if (!L.length) return '';
  const open = L.filter(x => x.status !== 'closed').length;
  return `<h3>Links between areas · ${open} of ${L.length} open</h3>` + L.map(x => `<div class="row"><span class="dotst ${x.status === 'closed' ? 'bad' : 'ok'}"></span><span class="grow"><b>${esc(x.name.replace(/\s+-\s+/g, ' → ').replace(/^([A-Z][a-zé]+)-(?=[A-Z])/, '$1 → ').replace(/\((par|via) /i, '(via ').replace(/ par /i, ' via ').replace(/plan du fou/i, 'Plan du Fou').replace(/Greppon blanc/i, 'Greppon Blanc'))}</b><div class="sub">${x.status === 'closed' ? closedTxt() : x.status === 'open' ? 'Open today' : 'Due to open today'}</div></span></div>`).join('') +
    `<p class="note" style="margin-top:4px">A link is a whole chain of runs and lifts between two areas – if it’s closed you can’t ski from one area to the other that way.</p>`;
}

// ---------- add to the Home Screen first (Android: installed for real, so it opens without the browser's address bar) ----------
const isAndroid = /Android/.test(navigator.userAgent);
function a2hsBar() {
  if (!(isIOS && !grp || isAndroid) || isStandalone || store.get('a2hsDone', false)) return;
  if ($('a2hs')) $('a2hs').remove();
  const el = document.createElement('div'); el.id = 'a2hs'; el.className = 'glass';
  const done = () => { store.set('a2hsDone', true); el.remove(); }, ask = window.__install;
  if (isAndroid) el.innerHTML = '<span class="grow"><b>Install the app on your phone</b><br><small>' + (ask ? 'It opens full-screen, without the address bar.' : 'Open the browser menu and choose “Install app” or “Add to Home screen”, then open it from the new icon.') + '</small></span>' + (ask ? '<button class="inst">Install</button>' : '') + '<button aria-label="Close">✕</button>';
  else el.innerHTML = '<span class="grow"><b>Add the app to your Home Screen</b><br><small>Share <span class="shareico">⬆︎</span> → “Add to Home Screen”, then open it from there – it keeps your group and works full-screen.</small></span><button aria-label="Close">✕</button>';
  el.querySelector('[aria-label]').onclick = done;
  if (el.querySelector('.inst')) el.querySelector('.inst').onclick = async () => { window.__install = null; el.remove(); ask.prompt(); const r = await ask.userChoice; if (r && r.outcome === 'accepted') done(); };
  document.body.appendChild(el);
}
setTimeout(() => { a2hsBar(); addEventListener('beforeinstallprompt', () => a2hsBar()); }, 2500);
addEventListener('appinstalled', () => { store.set('a2hsDone', true); if ($('a2hs')) $('a2hs').remove(); });

// ---------- opening hours: turn the coded list into one line for today; anything unclear is shown as written ----------
function hoursToday(raw) {
  if (/^24\/7$/.test(raw)) return 'Open 24 hours';
  const D = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Zurich' })), wd = (now.getDay() + 6) % 7;
  const th = new Date(now); th.setDate(now.getDate() - wd + 3); const y1 = new Date(th.getFullYear(), 0, 4); const wk = 1 + Math.round(((th - y1) / 864e5 - 3 + (y1.getDay() + 6) % 7) / 7);
  let out = null;
  for (let r of raw.split(';')) {
    r = r.trim(); if (!r) continue;
    const m = r.match(/^(?:week (\d+)(?:-(\d+))? )?(?:((?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?)+) )?(off|closed|\d{2}:\d{2}-\d{2}:\d{2}(?:,\s?\d{2}:\d{2}-\d{2}:\d{2})*)$/);
    if (!m) return raw;
    if (m[1] && (wk < +m[1] || wk > +(m[2] || m[1]))) continue;
    if (m[3] && !m[3].split(',').some(d => { const [a, b] = d.split('-').map(x => D.indexOf(x)); return a < 0 ? false : b === undefined ? a === wd : a <= b ? wd >= a && wd <= b : wd >= a || wd <= b; })) continue;
    out = /off|closed/.test(m[4]) ? 'Closed today' : 'Today ' + m[4].replace(/-/g, '–').replace(/,\s?/g, ', ');
  }
  return out || 'Closed today';
}
if (location.hostname === 'localhost') window.__hours = hoursToday;

// ---------- elevation model (decoded directly from the terrain tiles, independent of what is on screen) ----------
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const DEM_Z = 13;                 // ≈13 m per pixel at this latitude
// Heights are read from the same model as the mountain on the screen (swisstopo, see 'fine' below). The older tiles are up to 40 m off here,
// so lifts went into the mountain and the heights of stations were wrong; they only help when the good ones can't be loaded.
// Kept in eighths of a metre (half the memory), and unpacked one after the other, so that a phone never holds many big pictures at once.
const HGT_Z = 12, HGT_N = 512, hgtOf = v => v / 8 - 500, demTiles = new Map(), demHave = new Map(), demRough = new Set();   // demHave: arrived, to be read at once · demRough: made from the older tiles
let hgtTurn = Promise.resolve(), hgtDraw = null;
function demTile(x, y) {
  const key = x + '/' + y;
  if (!demTiles.has(key)) { const job = (async () => {
    try {
      let bmp = null; const r = await fineGet(HGT_Z, x, y);
      if (r) bmp = await createImageBitmap(new Blob([r])).catch(() => null);
      if (!bmp) { bmp = await tileFromOld(HGT_Z, x, y); if (!bmp) return null; demRough.add(key); }
      return await (hgtTurn = hgtTurn.catch(() => {}).then(async () => {
        hgtDraw = hgtDraw || (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(HGT_N, HGT_N) : Object.assign(document.createElement('canvas'), { width: HGT_N, height: HGT_N })).getContext('2d', { willReadFrequently: true });
        hgtDraw.drawImage(bmp, 0, 0); if (bmp.close) bmp.close();
        const d = hgtDraw.getImageData(0, 0, HGT_N, HGT_N).data, out = new Uint16Array(HGT_N * HGT_N);
        for (let i = 0; i < out.length; i++) out[i] = Math.max(0, (d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32268) * 8);
        await new Promise(r => setTimeout(r, 0)); return out;
      }));
    } catch { return null; }
  })();
    demTiles.set(key, job); job.then(v => { if (v) demHave.set(key, v); else demTiles.delete(key); });   // no signal just now: try again next time
  }
  return demTiles.get(key);
}
async function elevAt(ll) {
  const n = 2 ** HGT_Z;
  const xf = (ll[0] + 180) / 360 * n;
  const yf = (1 - Math.log(Math.tan(rad(ll[1])) + 1 / Math.cos(rad(ll[1]))) / Math.PI) / 2 * n;
  const tx = Math.floor(xf), ty = Math.floor(yf);
  const t = await demTile(tx, ty); if (!t) return null;
  const px = Math.min(HGT_N - 1.001, Math.max(0, (xf - tx) * HGT_N - 0.5)), py = Math.min(HGT_N - 1.001, Math.max(0, (yf - ty) * HGT_N - 0.5));
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const v = (x, y) => hgtOf(t[y * HGT_N + x]);
  return v(x0, y0) * (1 - fx) * (1 - fy) + v(x0 + 1, y0) * fx * (1 - fy) + v(x0, y0 + 1) * (1 - fx) * fy + v(x0 + 1, y0 + 1) * fx * fy;
}
// A line → evenly spaced samples with elevation, plus run statistics
async function profileOf(coords, step = 15) {
  const pts = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], d = dist(a, b), k = Math.max(1, Math.ceil(d / step));
    for (let j = 1; j <= k; j++) pts.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]);
  }
  const els = await Promise.all(pts.map(elevAt));
  if (els.some(e => e == null)) return null;
  // light smoothing (±2 samples ≈ 60 m) removes elevation-model noise where a run traverses a side slope
  const sm = els.map((e, i) => { let t = 0, n = 0; for (let k = -2; k <= 2; k++) { const v = els[i + k]; if (v != null) { t += v; n++; } } return t / n; });
  const hd = [0]; for (let i = 1; i < pts.length; i++) hd.push(hd[i - 1] + dist(pts[i - 1], pts[i]));
  let len3d = 0; for (let i = 1; i < pts.length; i++) len3d += Math.hypot(hd[i] - hd[i - 1], sm[i] - sm[i - 1]);
  // steepest stretch: gradient over any 50 m of horizontal distance
  let maxG = 0;
  for (let i = 0, j = 0; i < pts.length; i++) {
    while (j < pts.length - 1 && hd[j] - hd[i] < 50) j++;
    if (hd[j] - hd[i] >= 45) maxG = Math.max(maxG, Math.abs(sm[j] - sm[i]) / (hd[j] - hd[i]));
  }
  const top = Math.max(...sm), bottom = Math.min(...sm), H = hd[hd.length - 1];
  if (!maxG && H) maxG = Math.abs(sm[0] - sm[sm.length - 1]) / H;   // very short run
  return { pts, els: sm, hd, len2d: H, len3d, top, bottom, start: sm[0], end: sm[sm.length - 1], drop: Math.abs(sm[0] - sm[sm.length - 1]), avgG: H ? Math.abs(sm[0] - sm[sm.length - 1]) / H : 0, maxG };
}
const pct = g => Math.round(g * 100) + '%';
const deg = g => Math.round(Math.atan(g) * 180 / Math.PI) + '°';

// ---------- detailed terrain ----------
// Mapterhorn: open tiles made from swisstopo's own height model. If one can't be loaded (no signal, or the service is down),
// the same tile is made from the older terrain tiles, which are also the ones saved for offline use.
const FINE_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const oldTiles = new Map();
async function oldDem(z, x, y) {
  const k = z + '/' + x + '/' + y; if (oldTiles.has(k)) return oldTiles.get(k);
  const job = (async () => { try {
    const r = await fetch(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y)); if (!r.ok) return null;
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(await createImageBitmap(await r.blob()), 0, 0); const d = g.getImageData(0, 0, 256, 256).data, o = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) o[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768; return o;
  } catch { return null; } })();
  oldTiles.set(k, job); if (oldTiles.size > 60) oldTiles.delete(oldTiles.keys().next().value);
  job.then(v => { if (!v) oldTiles.delete(k); }); return job;
}
async function tileFromOld(z, x, y) {
  const oz = Math.min(DEM_Z, z + 1), k = 2 ** (oz - z), span = 256 * k, N = 512, out = new ImageData(N, N), tiles = {};
  const x0 = Math.floor(x * k), y0 = Math.floor(y * k), n = Math.max(1, k);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const t = await oldDem(oz, x0 + i, y0 + j); if (!t) return null; tiles[(x0 + i) + '/' + (y0 + j)] = t; }
  const X0 = x0 * 256, Y0 = y0 * 256, W = n * 256, at = (px, py) => { px = Math.min(X0 + W - 1, Math.max(X0, px)); py = Math.min(Y0 + W - 1, Math.max(Y0, py)); return tiles[(px >> 8) + '/' + (py >> 8)][(py & 255) * 256 + (px & 255)]; };
  for (let j = 0; j < N; j++) { const fy = y * span + (j + 0.5) / N * span - 0.5, py = Math.floor(fy), v = fy - py;
    for (let i = 0; i < N; i++) { const fx = x * span + (i + 0.5) / N * span - 0.5, px = Math.floor(fx), u = fx - px;
      const e = (at(px, py) * (1 - u) + at(px + 1, py) * u) * (1 - v) + (at(px, py + 1) * (1 - u) + at(px + 1, py + 1) * u) * v + 32768, q = (j * N + i) * 4;
      out.data[q] = e >> 8; out.data[q + 1] = e & 255; out.data[q + 2] = (e % 1) * 256; out.data[q + 3] = 255; } }
  return createImageBitmap(out);
}
let fineOff = 0;   // after a failure, don't keep asking for a minute
async function fineGet(z, x, y, sig) {   // one good tile, or null
  if (Date.now() <= fineOff) return null;
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 9000); if (sig) sig.addEventListener('abort', () => stop.abort());
  try { const r = await fetch(FINE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: stop.signal }); if (r.ok) return await r.arrayBuffer(); if (r.status >= 500) fineOff = Date.now() + 60e3; }
  catch (e) { if (sig && sig.aborted) throw e; fineOff = Date.now() + 60e3; } finally { clearTimeout(t); }
  return null;
}
maplibregl.addProtocol('fine', async (p, ac) => {
  const [z, x, y] = p.url.slice(7).split('/').map(Number), d = await fineGet(z, x, y, ac.signal); if (d) return { data: d };
  const b = await tileFromOld(z, x, y); if (!b) throw new Error('no terrain tile'); return { data: b };
});
window.addEventListener('online', () => { fineOff = 0; for (const k of demRough) { demTiles.delete(k); demHave.delete(k); } demRough.clear(); });
// ---------- map style ----------
let contourUrl = null;
try {
  if (window.mlcontour) {
    const demSource = new mlcontour.DemSource({ url: FINE_URL, encoding: 'terrarium', maxzoom: 12, worker: true, cacheSize: 30 });
    demSource.setupMaplibre(maplibregl);
    contourUrl = demSource.contourProtocolUrl({ thresholds: { 12: [50, 250], 13: [50, 250], 14: [20, 100], 15: [10, 50] }, contourLayer: 'contours', elevationKey: 'ele', levelKey: 'level' });
  }
} catch (e) { console.warn('contours', e); }
const TOUCH = matchMedia('(pointer: coarse)').matches;
const FONT = ['Noto Sans Regular'], FONTB = ['Noto Sans Bold'];
const wl = o => Object.assign(o, { metadata: { base: 'winter' }, layout: Object.assign({ visibility: 'visible' }, o.layout || {}) });
const style = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: Object.assign({
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap contributors · OpenFreeMap' },
    topo: { type: 'raster', tiles: ['https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://b.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://c.tile.opentopomap.org/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 11, maxzoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' },
    sat: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, minzoom: 12, maxzoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' },
    // the official Swiss aerial photos, for the ski area itself
    satCh: { type: 'raster', tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'], tileSize: 192, minzoom: 10, maxzoom: 19, bounds: [6.98, 46.0, 7.56, 46.32], attribution: 'Aerial photos © swisstopo' },
    snowmap: { type: 'raster', tiles: ['https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 18, attribution: '© OpenSnowMap.org' },
    dem: { type: 'raster-dem', tiles: ['fine://{z}/{x}/{y}'], tileSize: 512, maxzoom: TOUCH ? 12 : 13, encoding: 'terrarium', attribution: 'Terrain © Mapterhorn, swisstopo · Mapzen' },
    // the whole area, coarse: these few tiles stay loaded at every zoom and lie under everything, so that zooming out fast never uncovers a white map
    demLow: { type: 'raster-dem', tiles: ['fine://{z}/{x}/{y}'], tileSize: 512, maxzoom: 10, encoding: 'terrarium' },
    demFar: { type: 'raster-dem', tiles: ['fine://{z}/{x}/{y}'], tileSize: 512, maxzoom: 7, encoding: 'terrarium' },   // about 200 km around
    omtLow: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', maxzoom: 9 },
    // seen from afar both providers change their colours: Esri is nearly black, OpenTopoMap (below 11) dark red. So from afar the Swiss photos, and always the green topo tiles
    satLow: { type: 'raster', tiles: ['https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg'], tileSize: 256, maxzoom: 10 },
    topoLow: { type: 'raster', tiles: ['https://a.tile.opentopomap.org/{z}/{x}/{y}.png'], tileSize: 128, minzoom: 11, maxzoom: 11 },
    demShade: { type: 'raster-dem', tiles: ['fine://{z}/{x}/{y}'], tileSize: 384, maxzoom: 14, encoding: 'terrarium' }
  }, contourUrl ? { contours: { type: 'vector', tiles: [contourUrl], maxzoom: 14 } } : {}),
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#ccd9e8' } },
    wl({ id: 'f-relief', type: 'color-relief', source: 'demFar', paint: { 'color-relief-opacity': 1, 'color-relief-color': ['interpolate', ['linear'], ['elevation'],
      300, '#a9b8a3', 900, '#c2ccbc', 1250, '#dfe6e6', 1500, '#eef3f9', 2400, '#f6f9fd', 3400, '#ffffff'] } }),
    wl({ id: 'f-shade', type: 'hillshade', source: 'demFar', paint: { 'hillshade-method': 'multidirectional', 'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 10, 0.33, 13, 0.4, 15, 0.46],
      'hillshade-shadow-color': ['#5f7ca6', '#6e8bb4', '#829fc4', '#9cb5d4'], 'hillshade-highlight-color': ['#ffffff', '#ffffff', '#f4f8ff', '#ffffff'],
      'hillshade-illumination-direction': [270, 315, 0, 45], 'hillshade-illumination-altitude': [30, 30, 30, 30] } }),
    wl({ id: 'u-relief', type: 'color-relief', source: 'demLow', paint: { 'color-relief-opacity': 1, 'color-relief-color': ['interpolate', ['linear'], ['elevation'],
      300, '#a9b8a3', 900, '#c2ccbc', 1250, '#dfe6e6', 1500, '#eef3f9', 2400, '#f6f9fd', 3400, '#ffffff'] } }),
    wl({ id: 'u-wood', type: 'fill', source: 'omtLow', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'],
      paint: { 'fill-color': '#4a6a5e', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.22, 14, 0.4] } }),
    wl({ id: 'u-shade', type: 'hillshade', source: 'demLow', paint: { 'hillshade-method': 'multidirectional', 'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 10, 0.33, 13, 0.4, 15, 0.46],
      'hillshade-shadow-color': ['#5f7ca6', '#6e8bb4', '#829fc4', '#9cb5d4'], 'hillshade-highlight-color': ['#ffffff', '#ffffff', '#f4f8ff', '#ffffff'],
      'hillshade-illumination-direction': [270, 315, 0, 45], 'hillshade-illumination-altitude': [30, 30, 30, 30] } }),
    wl({ id: 'u-water', type: 'fill', source: 'omtLow', 'source-layer': 'water', paint: { 'fill-color': '#5f9ad6' } }),
    wl({ id: 'w-relief', type: 'color-relief', source: 'demShade', paint: { 'color-relief-opacity': 1, 'color-relief-color': ['interpolate', ['linear'], ['elevation'],
      300, '#a9b8a3', 900, '#c2ccbc', 1250, '#dfe6e6', 1500, '#eef3f9', 2400, '#f6f9fd', 3400, '#ffffff'] } }),
    wl({ id: 'w-wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'],
      paint: { 'fill-color': '#4a6a5e', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.22, 14, 0.4] } }),
    wl({ id: 'w-ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], paint: { 'fill-color': '#e3f1ff', 'fill-opacity': 0.8 } }),
    wl({ id: 'w-rock', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['rock', 'sand']]], paint: { 'fill-color': '#c9cfd8', 'fill-opacity': 0.25 } }),
    wl({ id: 'w-town', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']]],
      paint: { 'fill-color': '#d6dbe4', 'fill-opacity': 0.55 } }),
    wl({ id: 'w-shade', type: 'hillshade', source: 'demShade', paint: { 'hillshade-method': 'multidirectional', 'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 10, 0.33, 13, 0.4, 15, 0.46],
      'hillshade-shadow-color': ['#5f7ca6', '#6e8bb4', '#829fc4', '#9cb5d4'], 'hillshade-highlight-color': ['#ffffff', '#ffffff', '#f4f8ff', '#ffffff'],
      'hillshade-illumination-direction': [270, 315, 0, 45], 'hillshade-illumination-altitude': [30, 30, 30, 30] } }),
    wl({ id: 'w-water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#5f9ad6' } }),
    wl({ id: 'w-river', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 11, paint: { 'line-color': '#5f9ad6', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 2] } }),
    ...(contourUrl ? [
      wl({ id: 'w-contour', type: 'line', source: 'contours', 'source-layer': 'contours', minzoom: 13.5,
        paint: { 'line-color': '#5f7ea6', 'line-opacity': ['match', ['get', 'level'], 1, 0.4, 0.16], 'line-width': ['match', ['get', 'level'], 1, 0.9, 0.5] } }),
      wl({ id: 'w-contour-lbl', type: 'symbol', source: 'contours', 'source-layer': 'contours', minzoom: 15, filter: ['>', ['get', 'level'], 0],
        layout: { 'symbol-placement': 'line', 'text-field': ['number-format', ['get', 'ele'], {}], 'text-font': FONT, 'text-size': 10 },
        paint: { 'text-color': '#5f7ea6', 'text-halo-color': '#f4f8fc', 'text-halo-width': 1.2 } })
    ] : []),
    wl({ id: 'w-road', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor']]],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#93a0b4', '#b4bdca'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, ['match', ['get', 'class'], ['motorway', 'trunk'], 1.2, 0.3], 15, ['match', ['get', 'class'], ['motorway', 'trunk'], 4, 2]] } }),
    wl({ id: 'w-bldg', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: TOUCH ? 15 : 14,
      paint: { 'fill-extrusion-color': '#e2e6ed', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.92 } }),
    { id: 'u-topo', type: 'raster', source: 'topoLow', metadata: { base: 'topo' }, layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.25 } },
    { id: 'u-sat', type: 'raster', source: 'satLow', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'raster-contrast': 0.05, 'raster-brightness-min': 0.04 } },
    { id: 'topo', type: 'raster', source: 'topo', metadata: { base: 'topo' }, layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.25 } },
    { id: 'sat', type: 'raster', source: 'sat', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'raster-brightness-max': 0.86, 'raster-saturation': -0.1 } },
    { id: 'sat-ch', type: 'raster', source: 'satCh', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'raster-contrast': 0.05, 'raster-brightness-min': 0.04 } },
    { id: 'sat-shade', type: 'hillshade', source: 'demShade', metadata: { base: 'sat' }, layout: { visibility: 'none' }, paint: { 'hillshade-exaggeration': 0.25, 'hillshade-shadow-color': '#1d2c44' } },
    { id: 'snowmap', type: 'raster', source: 'snowmap', layout: { visibility: 'none' } },
    { id: 'peak', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10.5, metadata: { base: 'labels' }, filter: ['step', ['zoom'], ['all', ['has', 'name'], ['>=', ['to-number', ['get', 'ele'], 0], 2900]], 12, ['has', 'name']],
      // the triangle marks the exact summit; the name moves to whichever side doesn't cover a run
      layout: { 'icon-image': 'summit', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'text-field': ['case', ['has', 'ele'], ['concat', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'], ['get', 'name']], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10, 14, 12.5], 'text-variable-anchor': ['bottom', 'top', 'left', 'right', 'bottom-left', 'bottom-right', 'top-left', 'top-right'], 'text-radial-offset': 0.9, 'text-padding': 1, 'text-justify': 'auto', 'text-max-width': 9 },
      paint: { 'text-color': '#22324a', 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.6 } },
    { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place', metadata: { base: 'labels' }, filter: ['step', ['zoom'], ['in', ['get', 'class'], ['literal', ['city', 'town']]], 11, ['in', ['get', 'class'], ['literal', ['city', 'town', 'village']]], 12.8, ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet']]]],
      layout: { 'text-field': ['coalesce', ['get', 'name:fr'], ['get', 'name']], 'text-font': FONTB, 'text-size': ['match', ['get', 'class'], ['city', 'town'], 14, 'village', 12.5, 11.5], 'text-max-width': 8 },
      paint: { 'text-color': '#4a5b72', 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 2 } }
  ],
  terrain: { source: 'dem', exaggeration: EXAG },
  sky: { 'sky-color': '#2a6ad0', 'horizon-color': '#d6e8fa', 'fog-color': '#eef4fb', 'sky-horizon-blend': 0.55, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.25, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 9, 1, 13, 0.6, 15, 0.2] }
};

// sharpness: start sharp, and step down on this phone only if moving the map isn't smooth
let pr = Math.min(window.devicePixelRatio || 1, TOUCH ? store.get('pr', 2) : 2);
// The page started again because the phone ran out of graphics memory: go back to where the user was.
const BACK = (() => { try { const v = JSON.parse(sessionStorage.fv4_back || 'null'); delete sessionStorage.fv4_back; return v && Date.now() - v.t < 60e3 ? v : null; } catch { return null; } })();
const map = new maplibregl.Map({
  container: 'map', style, ...START, ...(INTRO || {}), ...(BACK ? BACK.view : {}), maxPitch: TOUCH ? 70 : 75, attributionControl: { compact: true },
  prefetchZoomDelta: TOUCH ? 1 : 3, ...(TOUCH ? { maxTileCacheSize: 12 } : {}), refreshExpiredTiles: false,
  pixelRatio: pr, fadeDuration: 0, minZoom: 9, maxZoom: 16.5, renderWorldCopies: false,
  // We set the camera's target height ourselves (from the real elevation model). MapLibre's own
  // ground-clamping uses whatever terrain tile happens to be loaded and made fly-to targets miss.
  centerClampedToGround: false
});
// The library also asks the graphics chip where each finger is on the terrain at every touch movement, and whether each friend is behind
// a mountain ten times a second. Every such question makes the map wait. Only ask when somebody listens, or once the map stands still.
{
  const h = map.handlers && map.handlers._handlersById && map.handlers._handlersById.mapEvent, tch = ['touchstart', 'touchmove', 'touchend', 'touchcancel'];
  if (h) for (const k of tch) { const f = h[k]; if (f) h[k] = function (...a) { if (map.listens(k)) return f.apply(this, a); }; }
  const M = maplibregl.Marker.prototype, up = M._updateOpacity;
  if (up) M._updateOpacity = () => {};   // people and pins are never faded: the library often took them for hidden behind a mountain
}
// Graphics memory. The library paints the map onto pictures of 2048 × 2048 that it lays over the mountains, keeps up to 30 of them and gives
// each a depth buffer of its own: almost 1 GB, and an iPhone then stops drawing the map altogether. They are painted one after the other, so
// one depth buffer is enough for all; phones also keep fewer, slightly smaller ones.
// The snow colours send every height tile to the graphics chip again each time it is painted (1 MB each). Only send it when it changed:
// another tile, or its edge was completed by a neighbour that arrived later.
function leanUpload(P) {
  if (!P || P.__lean || typeof P.update !== 'function') return; P.__lean = true; const up = P.update;
  P.update = function (img, opt, pos) {
    const d = img && img.data, n = d && d.buffer && !pos && opt && opt.premultiply === false && img.width === img.height && img.width > 200 && d.byteLength === img.width * img.width * 4 && !(d.byteOffset & 3) ? img.width : 0;
    if (!n) { this.__src = null; return up.call(this, img, opt, pos); }
    const u = new Uint32Array(d.buffer, d.byteOffset, n * n); let h = n; for (let i = 0, e = n * (n - 1); i < n; i++) h = (Math.imul(h, 31) + u[i] + Math.imul(u[e + i], 7) + Math.imul(u[i * n], 13) + Math.imul(u[i * n + n - 1], 17)) | 0;
    if (this.__src === d.buffer && this.__sum === h) return;
    up.call(this, img, opt, pos); this.__src = d.buffer; this.__sum = h;
  };
}
let lowMem = store.get('lowMem', 0);
map.on('terrain', () => {
  const T = map.terrain, R = map.painter && map.painter.renderToTexture, pool = R && R.pool; if (!pool || pool.__lean || typeof pool._createObject !== 'function') return;
  pool.__lean = true;
  if (TOUCH && !pool._objects.length) { pool._tileSize = Math.round(T.tileManager.tileSize * (lowMem > 1 ? 1 : lowMem ? 1.5 : 1.75)); pool._size = 18; }
  const make = pool._createObject.bind(pool), ctx = pool._context, own = ctx.createRenderbuffer; let depth = null;
  pool._createObject = id => { ctx.createRenderbuffer = function (...a) { return depth || (depth = own.apply(this, a)); }; try { const o = make(id); leanUpload(Object.getPrototypeOf(o.texture)); return o; } finally { ctx.createRenderbuffer = own; } };
});
// If the phone still takes the graphics away: use less from now on, and bring the map back by itself.
let gpuLost = 0;
function mapBack() {
  if (!gpuLost || document.hidden) return;
  let last = 0; try { last = +sessionStorage.fv4_backAt || 0; } catch {}
  if (Date.now() - last < 20e3) { status('The map stopped – close the app and open it again', 8000); return; }
  const c = map.getCenter(); try {
    sessionStorage.fv4_backAt = Date.now();
    sessionStorage.fv4_back = JSON.stringify({ t: Date.now(), view: { center: [c.lng, c.lat], zoom: Math.min(15.5, map.getZoom()), pitch: map.getPitch(), bearing: map.getBearing() }, is3d, nav: navOn && !simOn && route ? { target: route.target, label: route.label, voice: voiceOn } : null });
  } catch { return; }
  if (measure) { store.set('stats', stats); if (trackDirty) saveTrack(); }
  location.reload();
}
map.on('webglcontextlost', () => { gpuLost = Date.now(); if (!document.hidden) { lowMem = Math.min(2, lowMem + 1); store.set('lowMem', lowMem); pr = Math.max(1.5, pr - 0.25); if (TOUCH) store.set('pr', pr); } setTimeout(mapBack, 2500); });
map.on('webglcontextrestored', () => { gpuLost = 0; });
document.addEventListener('visibilitychange', () => { if (!document.hidden && gpuLost) setTimeout(mapBack, 1500); });
// Names and icons: without fading, the library works out the place of every name anew in every single frame – half of all the work while moving.
// While the map moves, do it five times a second and in small portions; as soon as it stands still, completely and at once.
{
  const lean = st => {
    if (!st || st.__lean || typeof st._updatePlacement !== 'function') return; st.__lean = true; const place = st._updatePlacement;
    st._updatePlacement = function (tr, boxes, fade, ...rest) {
      const P = this.placement; if (P) { if (!P.__t) P.__t = performance.now(); if (map.isMoving()) P.stillRecent = () => performance.now() - P.__t < 200; else delete P.stillRecent; }
      return place.call(this, tr, boxes, P && map.isMoving() ? 1 : fade, ...rest);   // 1 ms of 'fading' switches the small portions on
    };
  };
  map.on('styledata', () => lean(map.style)); lean(map.style); map.on('moveend', () => map.triggerRepaint());
}
// Whether a mountain hides a name is read from a depth picture that the library sometimes makes before the last height tile or movement has
// arrived; names then stay half transparent. Once everything stands still, make that picture once more.
{
  let old = true; const mark = () => { old = true; };
  map.on('move', mark); map.on('terrain', mark); map.on('sourcedata', e => { if (e.sourceId === 'dem') old = true; });
  map.on('idle', () => { const f = map.painter && map.painter.terrainFacilitator; if (!old || !map.terrain || !f) return; old = false; f.depthDirty = true; map.triggerRepaint(); });
}
// Our own scale bar: the library's asks the graphics chip for the terrain under two points on every frame, and the whole map waits for the answer.
map.addControl({
  onAdd(m) {
    const el = this.el = document.createElement('div'); el.className = 'maplibregl-ctrl maplibregl-ctrl-scale'; let last = '';
    this.f = () => {
      const max = 100 * 40075016.7 * Math.cos(rad(m.getCenter().lat)) / (512 * 2 ** m.getZoom()), p = 10 ** Math.floor(Math.log10(max)), q = max / p;
      const d = p * (q >= 5 ? 5 : q >= 3 ? 3 : q >= 2 ? 2 : 1), w = Math.round(100 * d / max) + 'px';
      if (last === d + w) return; last = d + w; el.style.width = w; el.textContent = d >= 1000 ? d / 1000 + ' km' : d + ' m';
    };
    m.on('move', this.f); this.f(); return el;
  },
  onRemove(m) { m.off('move', this.f); this.el.remove(); }
}, 'bottom-left');
map.on('error', e => { if (e && e.error) console.warn('map', e.error.message || e.error); });
if (TOUCH) {
  let moving = false, last = 0, n = 0, slow = 0; const t0 = performance.now();
  const tick = now => { if (!moving) return; if (last) { n++; if (now - last > 45) slow++; } last = now; requestAnimationFrame(tick); };
  map.on('movestart', () => { if (!moving && performance.now() - t0 > 12000) { moving = true; last = 0; requestAnimationFrame(tick); } });
  map.on('moveend', () => { moving = false; if (n < 90) return;
    if (slow / n > 0.2 && pr > 1.25) { pr = Math.max(1.25, pr - 0.25); store.set('pr', pr); }   // used from the next launch – changing it now would freeze the map for a moment
    n = slow = 0; });
}
// Back from another app, an iPhone sometimes reports a page that is one status bar too short, and an empty strip stays below the map.
const fullHeight = () => { const el = map.getContainer(); el.style.height = navigator.standalone && innerHeight > innerWidth ? Math.max(innerHeight, screen.height) + 'px' : '';
  if (Math.abs(map.getCanvas().clientHeight - el.clientHeight) > 1) map.resize(); };
const fullSoon = () => { for (const t of [0, 400, 1500]) setTimeout(fullHeight, t); };
for (const n of ['resize', 'pageshow', 'orientationchange']) window.addEventListener(n, fullSoon); document.addEventListener('visibilitychange', () => { if (!document.hidden) fullSoon(); }); fullSoon();
// Lines that are added later (route, my track, the chosen run) lie above the runs but below every icon and name.
const underIcons = () => ['cables', 'station', 'piste-label', 'piste-ref', 'lift-label', 'closed', 'resto', 'resort', 'rent', 'wc', 'clinic', 'aid'].find(l => map.getLayer(l));
window.__fv4 = { get map() { return map; } };

// Keep the camera's pivot on the real ground under the screen centre
let groundSeq = 0;
async function groundAt(ll) { const e = await elevAt(ll); return e == null ? null : e * EXAG; }
// After a move the pivot can be above or below the ground there. Slide it along the line of sight to the ground:
// the picture stays exactly as it is, nothing jumps, and a finger that is already back on the map is not interrupted.
let fingers = 0;
{ const c = map.getCanvasContainer(), f = e => { fingers = e.touches.length; if (!fingers) fixGround(e); else groundSeq++; };
  c.addEventListener('touchstart', f, { passive: true }); c.addEventListener('touchend', f, { passive: true }); c.addEventListener('touchcancel', f, { passive: true }); }
async function fixGround(ev) {
  if (!(ev && ev.originalEvent) && !(ev && ev.touches)) {   // the app moved the map itself: the target belongs in the middle
    const seq = ++groundSeq, c = map.getCenter(), e = await groundAt([c.lng, c.lat]);
    const e0 = map.getCenterElevation(), t1 = performance.now(); if (seq !== groundSeq || e == null || map.isMoving() || fingers || Math.abs(e0 - e) <= 15) return;
    const rise = now => {   // normally already right (see 'flight'); a late height is reached gradually, never in a jump
      if (seq !== groundSeq || fingers || map.isMoving()) return;
      const k = Math.min(1, Math.max(0, (now - t1) / 600)); map.transform.setElevation(e0 + (e - e0) * k * k * (3 - 2 * k)); map.triggerRepaint();
      if (k < 1) requestAnimationFrame(rise);
    };
    requestAnimationFrame(rise);
    return;
  }
  const seq = ++groundSeq, tr = map.transform, cam = tr.getCameraLngLat(), A = tr.getCameraAltitude(), z0 = tr.zoom, c0 = tr.center, e0 = tr.elevation;
  const p = rad(tr.pitch), b = rad(tr.bearing), d0 = (A - e0) / Math.cos(p);
  if (!(d0 > 0)) return;
  const at = d => { const h = d * Math.sin(p); return [cam.lng + h * Math.sin(b) / (111319.49 * Math.cos(rad(cam.lat))), cam.lat + h * Math.cos(b) / 111319.49]; };
  let lo = 0, d = Math.max(1, d0 * 0.15), hit = false;
  for (let i = 0; i < 90 && d < d0 * 4; i++) {
    const g = await groundAt(at(d)); if (g == null) return;
    const over = A - d * Math.cos(p) - g;
    if (over <= 0) { hit = true; break; }
    lo = d; d += Math.max(d0 * 0.01, over * 0.6);
  }
  if (!hit) return;
  for (let i = 0; i < 9; i++) { const m = (lo + d) / 2, g = await groundAt(at(m)); if (g == null) return; if (A - m * Math.cos(p) > g) lo = m; else d = m; }
  if (seq !== groundSeq || fingers || map.isMoving() || map.transform.zoom !== z0 || map.transform.elevation !== e0) return;
  const zAt = x => z0 + Math.log2(d0 / x * Math.cos(rad(at(x)[1])) / Math.cos(rad(c0.lat)));
  d = Math.min(Math.max(d, d0 / 2 ** (map.getMaxZoom() - z0 - 0.01)), d0 * 2 ** (z0 - map.getMinZoom() - 0.01));
  if (Math.abs(zAt(d) - z0) < 0.1) return;
  // over half a second, so that line widths and labels don't pop either; any touch or movement stops it
  const t1 = performance.now();
  const glide = now => {
    if (seq !== groundSeq || fingers || map.isMoving()) return;
    const k = Math.min(1, Math.max(0, (now - t1) / 500)), q = k * k * (3 - 2 * k), x = d0 + (d - d0) * q, c = at(x), t = map.transform;
    t.setElevation(A - x * Math.cos(p)); t.setZoom(zAt(x)); t.setCenter(new maplibregl.LngLat(c[0], c[1])); map.triggerRepaint();
    if (k < 1) requestAnimationFrame(glide);
  };
  requestAnimationFrame(glide);
}
// The camera stays above the ground – otherwise, zoomed in close, it dives into the mountain and half the screen is empty.
// Moved by hand: it rises over the ridge. Moved by the app: it looks down more steeply, so the target stays in the middle.
let byHand = false, wantPitch = null;   // wantPitch: the tilt to return to after a steeper look
map.on('movestart', e => { byHand = !!e.originalEvent; if (byHand) wantPitch = null; });
function camLack(t, pitch) {   // metres missing between the line of sight and the ground, near the camera
  const mpp = 40075016.7 * Math.cos(rad(t.center.lat)) / (512 * 2 ** t.zoom), D = t.cameraToCenterDistance * mpp, p = rad(pitch), b = rad(t.bearing);
  const H = D * Math.sin(p), V = D * Math.cos(p), c = t.center, clear = Math.min(130, D * 0.2); let lack = 0;
  for (const f of [0, 0.08, 0.16, 0.26, 0.38, 0.5]) {
    const h = H * (1 - f), g = map.terrain.getElevationForLngLatZoom(new maplibregl.LngLat(c.lng - h * Math.sin(b) / (111319.49 * Math.cos(rad(c.lat))), c.lat - h * Math.cos(b) / 111319.49), t.zoom);
    lack = Math.max(lack, g + clear * (1 - f * 1.6) - (t.elevation + V * (1 - f)));
  }
  return lack;
}
// Seen from straight above: the zoom counts from the height of the pivot, and while fingers are on the map the pivot stays where it was. Moving
// from the valley to a summit would put the camera inside the mountain. So it never comes closer to the real ground than the closest zoom allows.
const heightHave = ll => { const n = 2 ** HGT_Z, x = (ll[0] + 180) / 360 * n, y = (1 - Math.log(Math.tan(rad(ll[1])) + 1 / Math.cos(rad(ll[1]))) / Math.PI) / 2 * n, t = demHave.get(Math.floor(x) + '/' + Math.floor(y));
  return t ? hgtOf(t[Math.floor(y % 1 * HGT_N) * HGT_N + Math.floor(x % 1 * HGT_N)]) * EXAG : null; };
let heightAsked = '';
function flatLack(t) {
  const lat = t.center.lat, near = t.cameraToCenterDistance * 40075016.7 * Math.cos(rad(lat)) / (512 * 2 ** map.getMaxZoom()), cam = t.elevation + near * 2 ** (map.getMaxZoom() - t.zoom), c = [t.center.lng, lat];
  if (cam > 5200) return 0;   // above every mountain here
  const key = c.map(v => v.toFixed(2)).join(); if (key !== heightAsked) { heightAsked = key; elevAt(c).then(e => { if (e == null || map.isMoving() || map.getPitch() >= 5) return; const up = flatLack(map.transform); if (up > 1) { map.transform.setElevation(map.transform.elevation + up); map.triggerRepaint(); } }); }
  const dy = near * 0.5 / 111319.49, dx = near * 0.22 / (111319.49 * Math.cos(rad(lat))); let lack = 0;
  for (const [i, j, k] of [[0, 0, 1], [1, 0, 0.5], [-1, 0, 0.5], [0, 1, 0.5], [0, -1, 0.5]]) {
    const q = [c[0] + i * dx, c[1] + j * dy], g = heightHave(q) ?? map.terrain.getElevationForLngLatZoom(new maplibregl.LngLat(q[0], q[1]), t.zoom);
    lack = Math.max(lack, g + near * k - cam);
  }
  return lack;
}
// Flying somewhere: the height of the view travels along with it. (The library keeps the height of the starting point until it lands, and then jumps.)
let flight = null;
for (const name of ['flyTo', 'easeTo']) {
  const go = map[name].bind(map);
  map[name] = (o, ev) => {
    if (o && o.center && !(ev && ev.originalEvent)) {
      const now = performance.now(), f = flight = { from: map.transform.elevation, to: o.elevation, t0: now, dur: Math.max(1, o.duration ?? 500), ease: o.easing || (k => k * k * (3 - 2 * k)) }, end = now + f.dur;
      if (f.to == null) groundAt(maplibregl.LngLat.convert(o.center).toArray()).then(e => { if (e == null || flight !== f) return; const t = performance.now(); f.from = map.transform.elevation; f.to = e; f.t0 = t; f.dur = Math.max(1, end - t); });
    } else if (o && o.center) flight = null;
    return go(o, ev);
  };
}
map.on('movestart', e => { if (e.originalEvent) flight = null; });
map._elevateCameraIfInsideTerrain = () => ({});   // the library's own guard stops exactly on the surface
map.transformCameraUpdate = t => {
  if (!map.terrain) return {};
  const out = {}; if (flight && flight.to != null && !byHand && !fingers) { out.elevation = flight.from + (flight.to - flight.from) * flight.ease(Math.min(1, (performance.now() - flight.t0) / flight.dur)); t.setElevation(out.elevation); }
  if (t.pitch < 5) { const up = flatLack(t); return up > 1 ? { elevation: t.elevation + up } : out; }
  const lack = camLack(t, t.pitch); if (!(lack > 0)) return out;
  if (byHand || fingers) return { elevation: t.elevation + lack };
  let lo = 0, hi = t.pitch; if (camLack(t, 0) > 0) return { elevation: t.elevation + lack };
  for (let i = 0; i < 9; i++) { const m = (lo + hi) / 2; if (camLack(t, m) > 0) hi = m; else lo = m; }
  wantPitch = Math.max(wantPitch || 0, t.pitch);
  out.pitch = lo; return out;
};
map.on('moveend', fixGround);
map.once('load', fixGround);

// Opens flat (Ori, 30.12.2026). The ground is followed in both: flat, too, the camera would otherwise dive into the mountain when zoomed in.
let is3d = false, flatPicked = false;   // flatPicked: 2D was chosen by hand, so navigation stays flat as well
function show3d(v) { is3d = v; $('btn3d').textContent = v ? '3D' : '2D'; $('btn3d').classList.toggle('on', v); }
map.on('pitch', () => { if (!is3d && byHand && map.getPitch() > 10) show3d(true); });   // tilted with two fingers: that is 3D
// Choosing a place turns the map flat again. The button kept saying 3D, and the first tap on it then did nothing one could see.
const syncTilt = () => { if (is3d && !navOn && wantPitch == null && !map.isMoving() && map.getPitch() < 5) show3d(false); };
map.on('moveend', () => setTimeout(syncTilt, 0));
$('btn3dRow').onclick = () => {
  show3d(!is3d); flatPicked = !is3d; wantPitch = null;
  map.easeTo(is3d ? { pitch: 60, duration: 700 } : { pitch: 0, bearing: 0, duration: 700 });
};
const compassSvg = $('compass').querySelector('svg');
const syncCompass = () => { const b = map.getBearing(); compassSvg.style.transform = `rotate(${-b}deg)`; $('compass').classList.toggle('hide', Math.abs(b) < 2); };
map.on('rotate', syncCompass); syncCompass();
$('compass').onclick = () => map.easeTo({ bearing: 0, duration: 500 });

// Going to a place: always seen from above (two fingers tilt it). Very far away (testing at home) the map would only cross areas
// that aren't loaded and stay white, so there it changes at once.
let goSeq = 0;
async function goTo(o, how = 'flyTo', keep) {
  if (!keep) lookAway();   // otherwise the next GPS reading pulls the map back to me
  wantPitch = null; const seq = ++goSeq; o = Object.assign({ pitch: 0, essential: true }, o);
  if (dist(map.getCenter().toArray(), o.center) < 60e3) return void map[how](o);
  const e = await Promise.race([groundAt(o.center).catch(() => null), new Promise(r => setTimeout(r, 1500, null))]); if (seq !== goSeq) return;
  delete o.duration; flight = null; map.jumpTo(Object.assign(o, e != null ? { elevation: e } : {}));
}
const flyTo = (ll, z = 15, keep) => goTo({ center: ll, zoom: z, duration: 1800 }, 'flyTo', keep);
const showAll = () => { closeSheet(); goTo({ center: START.center, zoom: START.zoom, bearing: 0, duration: 1800 }); };

// map icons
function makeIcon(draw, size = 48) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); draw(g, size); return g.getImageData(0, 0, size, size);
}
function forkKnife(g) {
  g.strokeStyle = '#fff'; g.lineWidth = 3.2; g.lineCap = 'round';
  g.beginPath(); g.moveTo(18, 13); g.lineTo(18, 35); g.moveTo(14, 13); g.lineTo(14, 21); g.moveTo(22, 13); g.lineTo(22, 21);
  g.moveTo(14, 21); g.quadraticCurveTo(18, 25, 22, 21); g.stroke();
  g.beginPath(); g.moveTo(31, 35); g.lineTo(31, 13); g.quadraticCurveTo(37, 17, 34, 26); g.lineTo(31, 26); g.stroke();
}
function addIcons() {
  const rr = (g, s, fill, ring) => { g.fillStyle = fill; g.strokeStyle = ring; g.lineWidth = 4; g.beginPath(); g.roundRect ? g.roundRect(4, 4, s - 8, s - 8, 13) : g.rect(4, 4, s - 8, s - 8); g.fill(); g.stroke(); };
  map.addImage('block', { width: 14, height: 14, data: new Uint8Array(14 * 14 * 4) });   // see 'piste-block'
  map.addImage('summit', makeIcon((g, s) => { g.fillStyle = '#22324a'; g.strokeStyle = '#fff'; g.lineWidth = 6; g.lineJoin = 'round'; g.beginPath(); g.moveTo(s * .5, s * .22); g.lineTo(s * .78, s * .74); g.lineTo(s * .22, s * .74); g.closePath(); g.stroke(); g.fill(); }), { pixelRatio: 3.6 });
  map.addImage('down', makeIcon((g, s) => { g.lineCap = g.lineJoin = 'round'; for (const [c, w] of [['#0b1b2e', 15], ['#fff', 8]]) { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(s * .38, s * .24); g.lineTo(s * .64, s * .5); g.lineTo(s * .38, s * .76); g.stroke(); } }), { pixelRatio: 2.6 });
  map.addImage('resto', makeIcon((g, s) => { rr(g, s, '#ff5a3c', '#fff'); forkKnife(g); }), { pixelRatio: 2 });
  map.addImage('resto-star', makeIcon((g, s) => { rr(g, s, '#ff5a3c', '#f5b400'); forkKnife(g); }), { pixelRatio: 2 });
}
if (location.hostname === 'localhost') window.__map = map;

// ---------- OpenStreetMap data ----------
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
      if (!j.elements || j.elements.length < 300) throw new Error('empty');
      return j.elements;
    } catch (e) { lastErr = e; console.warn('overpass', url, e); }
  }
  throw lastErr;
}
// Snapshot saved in the site by the "Update ski data" GitHub workflow (fast, no public-server dependency)
async function fetchSnapshot() {
  for (const u of ['osm.json?d=' + new Date().toISOString().slice(0, 13), 'https://raw.githubusercontent.com/orierben/4vallees/main/osm.json']) {
    try {
      const r = await fetch(u, { cache: 'no-cache' });
      if (!r.ok) continue;
      const j = await r.json();
      if (j.elements && j.elements.length > 300) return { els: j.elements, stamp: j.fetched || null };
    } catch (e) { console.warn('snapshot', u, e); }
  }
  throw new Error('no snapshot');
}
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open('fv4', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbGet(k) { try { const d = await idb(); return await new Promise(r => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch { return null; } }
async function idbSet(k, v) { try { const d = await idb(); d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch {} }

function outside4V(el) {
  const pts = el.type === 'node' ? [[el.lon, el.lat]] : (el.geometry || []).map(p => [p.lon, p.lat]);
  if (!pts.length) return false;
  const probe = [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];
  return EXCLUDE.some(([w, s, e, n]) => probe.every(([x, y]) => x >= w && x <= e && y >= s && y <= n));
}
function toFeatures(els) {
  const out = [];
  // Run names, numbers and difficulty are sometimes only on the route relation – inherit them
  const relOf = new Map();
  for (const el of els) if (el.type === 'relation' && el.tags && el.tags['piste:type'] && el.members) {
    const rt = el.tags, inh = { 'piste:type': rt['piste:type'], _rel: String(el.id) };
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
    // runs and lifts that no longer exist / are out of use
    if (t.abandoned === 'yes' || t['piste:abandoned'] === 'yes' || t.disused === 'yes' || t['aerialway:disused'] === 'yes' || t.construction ||
        /abandonn|d[ée]saffect|disused/i.test((t['piste:name'] || '') + ' ' + (t.name || '')) ||
        t['piste:type'] && /\bancien(ne)?\b/i.test((t['piste:name'] || '') + ' ' + (t.name || ''))) continue;   // "ancienne piste": a former run, e.g. the old speed-ski course on Mont Fort
    if (el.type === 'node') {
      if (t.amenity) out.push(pt(el, t, 'resto', [el.lon, el.lat]));
      else if (t.aerialway === 'station' && t.name) out.push(pt(el, t, 'station', [el.lon, el.lat]));
      continue;
    }
    if (el.type !== 'way' || !el.geometry) continue;
    const c = el.geometry.map(p => [+p.lon.toFixed(6), +p.lat.toFixed(6)]);
    if (c.length < 2) continue;
    if (t.amenity) { out.push(pt(el, t, 'resto', [c.reduce((a, p) => a + p[0], 0) / c.length, c.reduce((a, p) => a + p[1], 0) / c.length])); continue; }
    const closed = c.length > 3 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
    if (t['piste:type']) {
      const type = t['piste:type'], d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN;
      const isArea = closed && (t.area === 'yes' || type === 'snow_park' || type === 'playground');
      out.push({ type: 'Feature', id: out.length, geometry: isArea ? { type: 'Polygon', coordinates: [c] } : { type: 'LineString', coordinates: c },
        properties: { fid: 'w' + el.id, kind: 'piste', ptype: type, diff: t['piste:difficulty'] || '', down: type === 'downhill' ? 1 : 0, color: type === 'downhill' ? d.color : '#7b4bb3',
          label: t['piste:name'] || t.name || '', ref: t['piste:ref'] || t.ref || '', area: isArea ? 1 : 0 } });
      DB.byId.set('w' + el.id, { kind: 'piste', tags: t, coords: c, area: isArea });
      continue;
    }
    const at = t.aerialway || (t.railway === 'funicular' ? 'funicular' : null);
    if (at) {
      const st = LIFT_STYLE[at] || { color: LIFT_COLOR, w: 1.8 };
      out.push({ type: 'Feature', id: out.length, geometry: { type: 'LineString', coordinates: c },
        properties: { fid: 'w' + el.id, kind: 'lift', ltype: at, color: st.color, w: st.w, drag: LIFT_STYLE[at] ? 0 : 1, label: t.name || '' } });
      DB.byId.set('w' + el.id, { kind: 'lift', tags: t, coords: c, ltype: at });
    }
  }
  // where a lift begins and ends. A dot for those without a station in the map data, otherwise the cable just stops in the air
  const at2 = out.filter(f => f.properties.kind === 'station').map(f => f.geometry.coordinates), dots = [];
  for (const f of [...out]) { const p = f.properties, c = f.geometry.coordinates; if (p.kind !== 'lift' || p.ltype === 'zip_line' || LIFT_GROUND.includes(p.ltype)) continue;
    for (const q of [c[0], c[c.length - 1]]) { const bare = at2.every(s => dist(s, q) > 45) && dots.every(s => dist(s, q) > 20); if (bare) dots.push(q);
      out.push({ type: 'Feature', id: out.length, geometry: { type: 'Point', coordinates: q }, properties: { fid: p.fid, kind: 'liftend', label: p.label, dot: bare ? 1 : 0 } }); } }
  return out;
  function pt(el, t, kind, ll) {
    const fid = el.type[0] + el.id;
    DB.byId.set(fid, { kind, tags: t, coords: [ll] });
    return { type: 'Feature', id: out.length, geometry: { type: 'Point', coordinates: ll }, properties: { fid, kind, label: t.name || '' } };
  }
}
function officialOf(name) { const n = norm(name); if (!n) return null; for (const [re, info] of OFFICIAL) if (re.test(n)) return info; return null; }
// A restaurant counts as "on the mountain" if it is within 250 m of a run or lift (or is a known mountain restaurant). A bar is only called a bar, never a known restaurant.
function markSkiRestaurants() {
  const cell = 0.003, grid = new Map(), key = (gx, gy) => gx + ':' + gy;
  for (const f of DB.byId.values()) if (f.kind === 'piste' || f.kind === 'lift') for (const c of f.coords) {
    const k = key(Math.floor(c[0] / cell), Math.floor(c[1] / cell)); (grid.get(k) || grid.set(k, []).get(k)).push(c);
  }
  const near = ll => { const gx = Math.floor(ll[0] / cell), gy = Math.floor(ll[1] / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const c of grid.get(key(gx + i, gy + j)) || []) if (dist(ll, c) < 250) return true;
    return false; };
  for (const ft of DB.features) if (ft.properties.kind === 'resto') {
    const f = DB.byId.get(ft.properties.fid), known = f && officialOf(f.tags.name), off = /^(bar|pub)$/.test(f && f.tags.amenity) ? null : known, on = !!known || near(ft.geometry.coordinates);
    ft.properties.ski = on ? 1 : 0; ft.properties.off = off ? 1 : 0;
    if (f) { f.ski = on; f.off = off; }
  }
}

// The source map also holds pieces that are no run of their own: stairs at a lift station, and short bits without a name that join two runs.
// Stairs and loose ends aren't drawn (navigation still knows them, as a few steps on foot); joining bits are drawn thin, and a tap on one opens the run it belongs to.
function tidyRuns() {
  const cell = 0.0006, grid = new Map(), k = (x, y) => x + ':' + y, runs = [], put = (fid, c) => { const q = k(Math.floor(c[0] / cell), Math.floor(c[1] / cell)); (grid.get(q) || grid.set(q, []).get(q)).push([fid, c]); };
  const nameOf = t => t['piste:name'] || t.name || t['piste:ref'] || t.ref;
  for (const ft of DB.features) { const p = ft.properties, f = DB.byId.get(p.fid); if (p.label) p.tag = p.label.replace(/ /g, '\u2009');   // names along a run with narrow spaces, so that the run doesn't show through between the words like a letter
    if (!f || f.coords.length < 2 || f.area) continue;
    if (p.kind === 'piste' && p.down === 1 && f.tags.highway === 'steps' && !nameOf(f.tags)) { f.stairs = true; p.down = 2; continue; }
    if (p.kind === 'piste' && p.down === 1) runs.push([ft, f]);
    if (p.kind === 'lift' || p.down === 1) for (const c of f.coords) put(p.fid, c); }
  const touch = (c, me) => { const out = [], x = Math.floor(c[0] / cell), y = Math.floor(c[1] / cell); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [fid, q] of grid.get(k(x + i, y + j)) || []) if (fid !== me && dist(c, q) < 25) out.push(fid); return out; };
  for (const [ft, f] of runs) {
    const L = lineLen(f.coords); if (nameOf(f.tags)) { if (L < 40) ft.properties.link = 1; continue; }   // a bridge or a knot of a few metres (Col Brunet): at full width it is only a blob
    if (L > 150) continue;
    const a = touch(f.coords[0], ft.properties.fid), b = touch(f.coords[f.coords.length - 1], ft.properties.fid);
    if ((!a.length || !b.length) && L < 60) { f.stub = true; ft.properties.down = 2; continue; }
    const near = [...a, ...b].map(id => [id, DB.byId.get(id)]).filter(([, g]) => g.kind === 'piste' && nameOf(g.tags));
    const host = near.find(([, g]) => g.tags['piste:difficulty'] === f.tags['piste:difficulty']) || near[0];
    if (host) f.host = host[0];
    if (host || L < 40) ft.properties.link = 1;
  }
}

let dataStamp = null;
async function loadData(force) {
  const cached = await idbGet('osm');
  const good = cached && cached.v === DATA_VERSION && cached.els;
  if (good && !force) {
    dataStamp = cached.stamp || null;
    applyData(cached.els);
    if (Date.now() - cached.t < 1000 * 60 * 60 * 20) return;      // refresh at most once a day
  } else if (!good) status('Loading runs, lifts and restaurants…');
  if (force) status('Refreshing data from OpenStreetMap…');
  const viaOverpass = async () => ({ els: await fetchOverpass(), stamp: new Date().toISOString() });
  for (const t of force ? [viaOverpass, fetchSnapshot] : [fetchSnapshot, viaOverpass]) {
    try {
      const { els, stamp } = await t();
      if (good && !force && cached.stamp && stamp && stamp <= cached.stamp) { idbSet('osm', Object.assign(cached, { t: Date.now() })); status('', 0); return; }
      dataStamp = stamp || null;
      await idbSet('osm', { v: DATA_VERSION, t: Date.now(), els, stamp });
      applyData(els);
      status(force ? 'Data updated ✓' : '', force ? 2500 : 0);
      return;
    } catch (e) { console.warn('data', e); }
  }
  if (cached && cached.els) { if (!good) applyData(cached.els); status(force ? 'Can’t reach the data servers right now – showing saved data.' : '', force ? 4000 : 0); return; }
  status('Couldn’t load run data. Showing a simpler run layer for now – try again from Map.', 7000);
  layerPrefs.snow = true; applyLayerPrefs();
}

// The runs and lifts twice: 'osm' is cut into small pieces that are made anew at every zoom, so zooming out left bare snow around the old
// picture for a moment. 'osmLow' is one coarse piece for the whole area. It is always there and lies under the exact lines.
const lowRuns = () => ({ type: 'FeatureCollection', features: DB.features.filter(f => f.geometry.type === 'LineString' && !f.properties.area && (f.properties.kind === 'lift' ? !cabOn || LIFT_GROUND.includes(f.properties.ltype) : f.properties.down === 1)) });
function drawRuns() { const a = map.getSource('osm'), b = map.getSource('osmLow'); if (a) a.setData({ type: 'FeatureCollection', features: DB.features }); if (b) b.setData(lowRuns()); cabRefresh(); closedSigns(); }
function applyData(els) {
  DB.byId.clear();
  DB.features = toFeatures(els);
  markSkiRestaurants(); tidyRuns();
  if (typeof applyStatus === 'function' && ST) applyStatus();
  const fc = { type: 'FeatureCollection', features: DB.features };
  whenStyle(() => {
    cabBuild();
    if (map.getSource('osm')) { drawRuns(); return; }
    map.addSource('osm', { type: 'geojson', data: fc }); map.addSource('osmLow', { type: 'geojson', data: lowRuns(), maxzoom: 9, tolerance: 0.05 });
    const F = FONTB, L = o => map.addLayer(o);
    const thin = ['case', ['==', ['get', 'link'], 1], 0.55, 1], lift = ['==', ['get', 'kind'], 'lift'];
    L({ id: 'u-lines', type: 'line', source: 'osmLow', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': faded(0, 0), 'line-opacity': lowOpacity(),
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', lift, ['*', ['get', 'w'], 0.35], ['*', thin, 2.2]], 12, ['case', lift, ['*', ['get', 'w'], 0.6], ['*', thin, 3]], 14, ['case', lift, ['*', ['get', 'w'], 0.9], ['*', thin, 4.6]]] } });
    // invisible: keeps the space of runs and lifts free, so peak and village names never cover them
    L({ id: 'piste-block', type: 'symbol', source: 'osm', filter: ['any', isRun, ['==', ['get', 'kind'], 'lift']], minzoom: 10.5, layout: { 'symbol-placement': 'line', 'symbol-spacing': 18, 'icon-image': 'block', 'icon-allow-overlap': true, 'icon-ignore-placement': false, 'icon-padding': 0 }, paint: { 'icon-opacity': 0 } });
    L({ id: 'piste-area', type: 'fill', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'area'], 1]], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 } });
    L({ id: 'piste-other', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'piste'], ['==', ['get', 'down'], 0], ['==', ['get', 'area'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' }, paint: { 'line-color': '#7b4bb3', 'line-width': 2, 'line-dasharray': [2, 2] } });
    L({ id: 'piste-glow', type: 'line', source: 'osm', filter: isRun, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': faded(0, 0), 'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 3, 15, 8], 'line-opacity': 0.3, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 6], 14, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 12], 16, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 20]] } });
    L({ id: 'piste-casing', type: 'line', source: 'osm', filter: isRun, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 3.6], 12, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 4.8], 14, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 7], 16, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 12]], 'line-opacity': 0.9 } });
    L({ id: 'piste', type: 'line', source: 'osm', filter: isRun, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-opacity': 1, 'line-color': faded(0.28, 1), 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 2.2], 12, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 3], 14, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 4.6], 16, ['*', ['case', ['==', ['get', 'link'], 1], 0.55, 1], 8.5]] } });
    L({ id: 'piste-dir', type: 'symbol', source: 'osm', filter: dirFilter(), minzoom: 13.8, layout: { 'symbol-placement': 'line', 'symbol-spacing': 120, 'icon-image': 'down', 'icon-size': ['interpolate', ['linear'], ['zoom'], 13.8, 0.62, 16, 1], 'icon-allow-overlap': false, 'icon-ignore-placement': false, 'icon-padding': 1 }, paint: { 'icon-opacity': 0.95 } });
    L({ id: 'lift-casing', type: 'line', source: 'osm', filter: ['==', ['get', 'kind'], 'lift'],
      paint: { 'line-color': '#fff', 'line-opacity': 0.9, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['+', ['*', ['get', 'w'], 0.35], 1.4], 14, ['+', ['get', 'w'], 3], 16, ['+', ['*', ['get', 'w'], 1.5], 4]] } });
    L({ id: 'lift', type: 'line', source: 'osm', filter: ['==', ['get', 'kind'], 'lift'],
      paint: { 'line-opacity': 1, 'line-color': faded(0.28, 1), 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 'w'], 0.35], 14, ['*', ['get', 'w'], 0.9], 16, ['*', ['get', 'w'], 1.5]] } });
    L({ id: 'lift-ground', type: 'line', source: 'osm', filter: ['in', ['get', 'ltype'], ['literal', LIFT_GROUND]], paint: { 'line-color': faded(0.28, 1), 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 1.8, 16, 3] } });
    L({ id: 'lift-drag', type: 'line', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'lift'], ['==', ['get', 'drag'], 1]], paint: { 'line-color': '#fff', 'line-width': 1, 'line-dasharray': [1, 2] } });
    L({ id: 'station', type: 'circle', source: 'osm', filter: ['any', ['==', ['get', 'kind'], 'station'], ['all', ['==', ['get', 'kind'], 'liftend'], ['==', ['get', 'dot'], 1]]], minzoom: 12,
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3.5, 16, 7], 'circle-color': '#fff', 'circle-stroke-color': '#0b1b2e', 'circle-stroke-width': 2.2 } });
    L({ id: 'piste-label', type: 'symbol', source: 'osm', filter: isRun, minzoom: 13,
      layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'tag'], ''], 'text-font': F, 'text-size': 12, 'symbol-spacing': 320, 'text-max-angle': 25, 'text-padding': 6 },
      paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#fff', 'text-halo-width': 2.8 } });
    L({ id: 'piste-ref', type: 'symbol', source: 'osm', filter: ['all', ['==', ['get', 'down'], 1], ['!=', ['get', 'ref'], '']], minzoom: 12,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 450, 'text-field': ['get', 'ref'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-rotation-alignment': 'viewport', 'text-padding': 4 },
      paint: { 'text-color': '#fff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 3.2 } });
    L({ id: 'lift-label', type: 'symbol', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'lift'], ['!=', ['get', 'ltype'], 'zip_line']], minzoom: 12,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 420, 'text-field': ['get', 'label'], 'text-font': F, 'text-size': 12, 'text-offset': [0, -0.9] },
      paint: { 'text-color': '#0b1b2e', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    // in 3D the name would lie on the snow far below its cable: there it stands at the two ends instead (tiltNames)
    L({ id: 'lift-tip', type: 'symbol', source: 'osm', filter: ['all', ['==', ['get', 'kind'], 'liftend'], ['!=', ['get', 'label'], '']], minzoom: 13.5,
      layout: { visibility: 'none', 'text-field': ['get', 'label'], 'text-font': F, 'text-size': 12, 'text-anchor': 'bottom', 'text-offset': [0, -0.9], 'text-padding': 4 },
      paint: { 'text-color': '#0b1b2e', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    L({ id: 'resto', type: 'symbol', source: 'osm', filter: restoFilter(), minzoom: 11.5,
      layout: { 'icon-image': ['case', ['==', ['get', 'off'], 1], 'resto-star', 'resto'], 'symbol-sort-key': ['-', 1, ['get', 'off']],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.62, 15, 1], 'icon-allow-overlap': ['step', ['zoom'], false, 13.2, true],
        'text-field': ['step', ['zoom'], '', 14, ['get', 'label']], 'text-font': F, 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.25], 'text-optional': true },
      paint: { 'text-color': '#b4321b', 'text-halo-color': '#fff', 'text-halo-width': 1.6 } });
    // our resorts, always readable – tap to fly there
    map.addSource('resorts', { type: 'geojson', data: { type: 'FeatureCollection', features: PLACES.filter(p => /^Village|Resort|^Base/.test(p[1])).map(p => ({ type: 'Feature', properties: { i: PLACES.indexOf(p), n: p[0].replace(' · Médran', '') }, geometry: { type: 'Point', coordinates: [p[2], p[3]] } })) } });
    L({ id: 'resort', type: 'symbol', source: 'resorts', maxzoom: 13.2, layout: { 'text-field': ['get', 'n'], 'text-font': F, 'text-size': ['interpolate', ['linear'], ['zoom'], 9, 12, 12, 16], 'text-anchor': 'bottom', 'text-offset': [0, -0.4], 'text-allow-overlap': false, 'text-padding': 6 }, paint: { 'text-color': '#ffffff', 'text-halo-color': 'rgba(11,27,46,.85)', 'text-halo-width': 1.6 } });
    for (const l of ['mytrack-case', 'mytrack', 'hl-case', 'hl-line', 'hl-pt', 'route-glow', 'route']) if (map.getLayer(l)) map.moveLayer(l, 'station');   // drawn before the runs arrived
    addClosedLayer(); applyLayerPrefs(); applyBlueOnly(); tiltNames(true);
    setTimeout(() => (window.requestIdleCallback || setTimeout)(() => buildGraph().catch(() => {})), 5000);   // ready before the first route is asked for
  });
}

let namesTilt = false;
function tiltNames(fresh) {
  if (!map.style || !map.getLayer('lift-tip')) return; const t = map.getPitch() > 30; if (t === namesTilt && fresh !== true) return; namesTilt = t;
  map.setLayoutProperty('lift-tip', 'visibility', t ? 'visible' : 'none'); map.setLayerZoomRange('lift-label', 12, t ? 13.5 : 24);
}
map.on('moveend', tiltNames);

// ---------- tapping the map ----------
const CLICK_LAYERS = ['resto', 'station', 'lift', 'lift-casing', 'piste', 'piste-casing', 'piste-other', 'piste-area'];
function tapped(fid) { showFeature(fid); const f = DB.byId.get(fid); if (!f) return; if (f.coords.length > 1) { if (!(navOn && follow)) zoomToFeature(fid); } else centerOn(f.coords[0]); }
map.on('click', e => {
  const p = e.point, pad = 16;
  if (map.getLayer('aid')) { const c = map.queryRenderedFeatures([[p.x - 8, p.y - 8], [p.x + 8, p.y + 8]], { layers: ['aid'] }); if (c.length) { showAid(c[0].properties.i); centerOn(aidLL(AID[c[0].properties.i])); return; } }
  if (map.getLayer('clinic')) { const c = map.queryRenderedFeatures([[p.x - 8, p.y - 8], [p.x + 8, p.y + 8]], { layers: ['clinic'] }); if (c.length) { showClinic(c[0].properties.i); centerOn([CLINICS[c[0].properties.i][4], CLINICS[c[0].properties.i][5]]); return; } }
  if (map.getLayer('rent') && map.getLayoutProperty('rent', 'visibility') !== 'none') { const c = map.queryRenderedFeatures([[p.x - 8, p.y - 8], [p.x + 8, p.y + 8]], { layers: ['rent'] }); if (c.length) { const i = c[0].properties.i; showShop(i); centerOn([SHOPS[i][1], SHOPS[i][2]]); return; } }
  if (map.getLayer('wc') && map.getLayoutProperty('wc', 'visibility') !== 'none') { const c = map.queryRenderedFeatures([[p.x - 8, p.y - 8], [p.x + 8, p.y + 8]], { layers: ['wc'] }); if (c.length) { showToilet(c[0].properties.i); centerOn([TOILETS[c[0].properties.i][1], TOILETS[c[0].properties.i][2]]); return; } }
  if (map.getLayer('resort')) { const c = map.queryRenderedFeatures([[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]], { layers: ['resort'] }); if (c.length) { const q = PLACES[c[0].properties.i]; flyTo([q[2], q[3]], 13.8); return; } }
  // a restaurant icon under the finger always wins over the lines beneath it
  if (map.getLayer('resto') && map.getLayoutProperty('resto', 'visibility') !== 'none') {
    const r = map.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['resto'] });
    if (r.length) { tapped(r[0].properties.fid); return; }
    if (!map.loaded() && map.getZoom() >= 13.2) {   // icons still being drawn: check where they will be
      let hit = null, hd = 14;
      for (const [fid, f] of DB.byId) if (f.kind === 'resto' && (f.ski || layerPrefs.allResto) && Math.abs(f.coords[0][0] - e.lngLat.lng) < 0.01 && Math.abs(f.coords[0][1] - e.lngLat.lat) < 0.01) { const q = map.project(f.coords[0]), d = Math.hypot(q.x - p.x, q.y - p.y); if (d < hd) { hd = d; hit = fid; } }
      if (hit) { tapped(hit); return; }
    }
  }
  const layers = CLICK_LAYERS.filter(l => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
  if (!layers.length) return;
  const cab = cabNear(p, e.lngLat, pad), fs = map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers }).filter(f => !cabs.has(f.properties.fid) || !cabOn || cab.has(f.properties.fid));
  for (const fid of cab.keys()) fs.push({ properties: { fid } });
  if (!fs.length) {   // tapped right after a move, before the icons and lines were drawn: look in the data itself
    if (map.loaded() || map.getZoom() < 12) return;
    const c = e.lngLat, on = l => layers.includes(l);
    for (const [fid, f] of DB.byId) {
      if (f.stairs || f.stub) continue;
      if (!(f.kind === 'resto' ? on('resto') && (f.ski || layerPrefs.allResto) : f.kind === 'lift' ? layers.some(l => /^lift/.test(l)) : f.kind === 'piste' && !f.area && layers.some(l => /^piste/.test(l)))) continue;
      if (!f.coords.some(q => Math.abs(q[0] - c.lng) < 0.02 && Math.abs(q[1] - c.lat) < 0.015)) continue;
      const P = f.coords.map(q => map.project(q)); let d = Math.hypot(P[0].x - p.x, P[0].y - p.y);
      for (let i = 1; i < P.length; i++) { const dx = P[i].x - P[i - 1].x, dy = P[i].y - P[i - 1].y, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p.x - P[i - 1].x) * dx + (p.y - P[i - 1].y) * dy) / L)) : 0; d = Math.min(d, Math.hypot(p.x - P[i - 1].x - t * dx, p.y - P[i - 1].y - t * dy)); }
      if (d < pad) fs.push({ properties: { fid } });
    }
  }
  if (!fs.length) return;
  // pick what is really under the finger: screen distance to each candidate's own geometry
  const segD = (q, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy; let t = L ? ((q.x - a.x) * dx + (q.y - a.y) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy); };
  const bonus = { resto: -10, station: -6, lift: 0, piste: 1 }, seen = new Set();
  let best = null, bestS = Infinity;
  for (const ft of fs) {
    const fid = ft.properties.fid; if (seen.has(fid)) continue; seen.add(fid);
    const f = DB.byId.get(fid); if (!f) continue;
    let d = Infinity;
    if (cab.has(fid)) d = cab.get(fid); else if (f.coords.length === 1) d = Math.hypot(map.project(f.coords[0]).x - p.x, map.project(f.coords[0]).y - p.y);
    else { let prev = map.project(f.coords[0]); for (let i = 1; i < f.coords.length; i++) { const cur = map.project(f.coords[i]); d = Math.min(d, segD(p, prev, cur)); prev = cur; } }
    const sc = d + (bonus[f.kind] ?? 0) + (f.host ? 8 : 0);
    if (sc < bestS) { bestS = sc; best = fid; }
  }
  best = best || fs[0].properties.fid; tapped((DB.byId.get(best) || {}).host || best);
});
for (const l of CLICK_LAYERS) {
  map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
}

// ---------- lifts as cables: straight through the air, on pylons ----------
// A line on the map lies on the snow and bends with every bump, so in 3D a lift looked like a run. Here each lift is a tight rope: from station
// to station as straight as the mountain lets it, never under the ground. The pylons stand where the map data has a point on the cable.
const cabs = new Map();   // fid → { p: [[lng, lat, height of the cable, height of the ground, is there a pylon]] }
const CAB_C = 40030228.88, CAB_O = [7.3, 46.1];   // metres round the earth; numbers stay small (and exact) when counted from the middle of the area
const cabX = lng => (lng + 180) / 360, cabY = lat => (1 - Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2)) / Math.PI) / 2, CAB_OX = cabX(CAB_O[0]), CAB_OY = cabY(CAB_O[1]);
let cabOn = false, cabDirty = true, cabHotRoute = [], cabHotHl = [], cabM = null, cabBusy = null;
const cabIs = f => f.kind === 'lift' && !LIFT_GROUND.includes(f.ltype) && f.coords.length > 1;
const cabKey = (fid, f) => fid + ':' + f.ltype + ':' + f.coords.length + ':' + f.coords[0] + ':' + f.coords[f.coords.length - 1];
async function cabOf(f) {
  const c = f.coords, pts = [[...c[0], 0, 0]]; let s = 0;
  for (let i = 1; i < c.length; i++) { const d = dist(c[i - 1], c[i]), k = Math.max(1, Math.ceil(d / 15)); for (let j = 1; j <= k; j++) pts.push([c[i - 1][0] + (c[i][0] - c[i - 1][0]) * j / k, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * j / k, s + d * j / k, j === k ? 1 : 0]); s += d; }
  const g = await Promise.all(pts.map(elevAt)); if (g.some(e => e == null)) return null;
  const top = f.ltype === 'cable_car' ? 22 : LIFT_STYLE[f.ltype] ? 13 : 8, need = pts.map((p, i) => g[i] + 5 + (top - 5) * Math.min(1, p[2] / 60, (s - p[2]) / 60)), H = [];
  for (let i = 0; i < pts.length; i++) {   // a rope pulled tight over these heights
    while (H.length > 1) { const a = H[H.length - 2], b = H[H.length - 1]; if ((need[b] - need[a]) * (pts[i][2] - pts[a][2]) <= (need[i] - need[a]) * (pts[b][2] - pts[a][2])) H.pop(); else break; }
    H.push(i);
  }
  const out = []; for (let k = 1, i = 0; i < pts.length; i++) {
    while (k < H.length - 1 && H[k] < i) k++;
    const a = H[k - 1], b = H[k], t = (pts[i][2] - pts[a][2]) / (pts[b][2] - pts[a][2] || 1);
    out.push([+pts[i][0].toFixed(6), +pts[i][1].toFixed(6), +(need[a] + (need[b] - need[a]) * t).toFixed(1), +g[i].toFixed(1), i && i < pts.length - 1 ? pts[i][3] : 0]);
  }
  // between two posts a straight piece is enough; at most 90 m long, so that taps and hiding behind mountains stay exact
  const keep = [out[0]]; let last = 0; for (let i = 1; i < out.length; i++) if (i === out.length - 1 || out[i][4] || H.includes(i) || pts[i + 1][2] - pts[last][2] > 90) { keep.push(out[i]); last = i; }
  return keep;
}
// The heights are worked out once and kept, so the next time the cables are there at once.
function cabBuild() {
  return cabBusy || (cabBusy = (async () => {
    const all = [...DB.byId].filter(([, f]) => cabIs(f)), saved = (await idbGet('cables2')) || {}, keep = {}; let fresh = 0, miss = 0; if (!all.length) return;
    if (!all.every(([fid, f]) => saved[cabKey(fid, f)])) await new Promise(r => setTimeout(r, 4000));   // the map comes first
    await Promise.all(all.map(async ([fid, f]) => { const k = cabKey(fid, f); let p = saved[k]; if (!p) { p = await cabOf(f).catch(() => null) || await cabOf(f).catch(() => null); fresh++; } if (p) keep[k] = p; else miss++; }));
    __cab.fresh = fresh; __cab.at = performance.now();
    if (fresh && !demRough.size && Object.keys(keep).length) { idbSet('cables2', keep); idbSet('cables', null); }   // never keep what came from the rough heights
    if (miss) { setTimeout(() => { if (!cabOn) cabBuild(); }, 20e3); return; }   // no signal: until then the lines on the ground stay
    cabs.clear(); for (const [fid, f] of all) cabs.set(fid, { p: keep[cabKey(fid, f)] });
    whenStyle(() => { if (!map.style) return; cabOn = true; cabDirty = true; cabLayer(); applyBlueOnly(); const b = map.getSource('osmLow'); if (b) b.setData(lowRuns()); if (route) drawRoute(); map.triggerRepaint(); setTimeout(signsClear, 800); });
  })().finally(() => { cabBusy = null; }));
}
function cabRefresh() { cabDirty = true; if (cabOn) map.triggerRepaint(); }
function cabLayer() {
  if (!map.style || map.getLayer('cables') || !map.getLayer('station')) return;
  const before = ['hl-pt', 'station'].find(l => map.getLayer(l)), rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255); let P, B, n = 0, U;
  map.addLayer({
    id: 'cables', type: 'custom', renderingMode: '3d',
    onAdd(m, gl) {
      const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) console.warn('cables', gl.getShaderInfoLog(o)); return o; };
      P = gl.createProgram();
      // every piece is a flat strip that always faces the screen and is equally wide near and far; it is taken a little nearer, because the mountain is drawn coarser from afar
      gl.attachShader(P, sh(gl.VERTEX_SHADER, `uniform mat4 m; uniform vec2 px; uniform float k; attribute vec3 a; attribute vec3 b; attribute vec2 e; attribute vec4 c; attribute float w; varying vec4 vc; varying float vd; varying float vw;
        void main(){ vec4 p=m*vec4(a,1.), q=m*vec4(b,1.); float n=1e-5; if(p.w<n&&q.w<n){ gl_Position=vec4(2.,2.,2.,1.); return; }
        if(p.w<n) p=mix(p,q,(n-p.w)/(q.w-p.w)); else if(q.w<n) q=mix(q,p,(n-q.w)/(p.w-q.w));
        vec2 d=(q.xy/q.w-p.xy/p.w)*px; float l=length(d); d=l>1e-4?d/l:vec2(1.,0.); vec4 r=e.x<.5?p:q; float h=w*k*.5+1.8;
        vec2 o=vec2(-d.y,d.x)*e.y*h+d*(e.x<.5?-.4:.4); r.xy+=o/px*r.w; r.z=(r.z-.012*r.w)/.988; gl_Position=r; vc=c; vd=e.y*h; vw=w*k*.5; }`));
      gl.attachShader(P, sh(gl.FRAGMENT_SHADER, `precision mediump float; uniform float o; varying vec4 vc; varying float vd; varying float vw;
        void main(){ float d=abs(vd), i=1.-smoothstep(vw-.5,vw+.5,d), s=1.-smoothstep(vw+.6,vw+1.7,d); vec3 c=mix(vec3(1.),vc.rgb,i); float al=max(i,s*.75)*vc.a*o; gl_FragColor=vec4(c*al,al); }`));
      gl.linkProgram(P); B = gl.createBuffer(); cabDirty = true; U = {}; for (const u of ['m', 'px', 'k', 'o']) U[u] = gl.getUniformLocation(P, u); for (const t of ['a', 'b', 'e', 'c', 'w']) U['_' + t] = gl.getAttribLocation(P, t);
    },
    onRemove(m, gl) { gl.deleteProgram(P); gl.deleteBuffer(B); },
    render(gl, args) {
      const M = args.defaultProjectionData.fallbackMatrix || args.defaultProjectionData.mainMatrix, T = new Float64Array(M);
      for (let i = 0; i < 4; i++) T[12 + i] = M[i] * CAB_OX + M[4 + i] * CAB_OY + M[12 + i];
      cabM = T;
      gl.bindVertexArray && gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, B);
      if (cabDirty) { cabDirty = false; const d = cabData(rgb); n = d.length / 13; gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); }
      if (!n) return;
      gl.useProgram(P); gl.uniformMatrix4fv(U.m, false, new Float32Array(T)); const r = gl.drawingBufferWidth / map.getCanvas().clientWidth, z = map.getZoom();
      gl.uniform2f(U.px, gl.drawingBufferWidth / 2 / r, gl.drawingBufferHeight / 2 / r); gl.uniform1f(U.k, Math.max(0.55, Math.min(1.6, 0.55 + (z - 10) * 0.15))); gl.uniform1f(U.o, 1);
      let at = 0; for (const [a, k] of [['_a', 3], ['_b', 3], ['_e', 2], ['_c', 4], ['_w', 1]]) { gl.enableVertexAttribArray(U[a]); gl.vertexAttribPointer(U[a], k, gl.FLOAT, false, 52, at); at += k * 4; }
      gl.depthMask(false); gl.drawArrays(gl.TRIANGLES, 0, n); gl.depthMask(true);
      for (const a of ['_a', '_b', '_e', '_c', '_w']) gl.disableVertexAttribArray(U[a]);
    }
  }, before);
  for (const l of ['mytrack-case', 'mytrack', 'hl-case', 'hl-line', 'route-glow', 'route']) if (map.getLayer(l)) map.moveLayer(l, 'cables');
}
const cabPos = (q, h) => [cabX(q[0]) - CAB_OX, cabY(q[1]) - CAB_OY, h * EXAG / (CAB_C * Math.cos(rad(q[1])))];
function cabData(rgb) {
  const o = [], hot = new Map([...cabHotRoute.map(f => [f, 1]), ...cabHotHl.map(f => [f, 1])]), shut = new Set(DB.features.filter(f => f.properties.kind === 'lift' && f.properties.closed).map(f => f.properties.fid));
  const piece = (a, b, c, w) => { for (const [t, s] of [[0, -1], [0, 1], [1, 1], [0, -1], [1, 1], [1, -1]]) o.push(...a, ...b, t, s, ...c, w); };
  for (const [fid, { p }] of [...cabs].sort((a, b) => (hot.get(a[0]) || 0) - (hot.get(b[0]) || 0))) {
    const f = DB.byId.get(fid); if (!f) continue;
    const st = LIFT_STYLE[f.ltype] || { w: 1.8 }, h = hot.has(fid), c = [...rgb(LIFT_COLOR), h ? 1 : (shut.has(fid) ? 0.35 : 1) * (pale() ? 0.3 : 1)], w = h ? 5 : st.w * 0.72, X = p.map(q => cabPos(q, q[2]));
    for (let i = 1; i < p.length; i++) { piece(X[i - 1], X[i], c, w); if (p[i][4] && f.ltype !== 'zip_line') piece(cabPos(p[i], p[i][3] - 2), X[i], c, h ? 2.2 : 1.1); }
  }
  return new Float32Array(o);
}
// where a cable is on the screen now – for taps: [x, y, how far from the eye]
function cabOnScreen(q, h) {
  if (!cabM) return null; const v = cabPos(q, h), M = cabM, c = map.getCanvas(), w = M[3] * v[0] + M[7] * v[1] + M[11] * v[2] + M[15]; if (w <= 0) return null;
  return { x: ((M[0] * v[0] + M[4] * v[1] + M[8] * v[2] + M[12]) / w + 1) / 2 * c.clientWidth, y: (1 - (M[1] * v[0] + M[5] * v[1] + M[9] * v[2] + M[13]) / w) / 2 * c.clientHeight, w };
}
function cabNear(p, ll, pad) {   // the cables under the finger, without those behind a mountain
  const out = new Map(); if (!cabOn || !cabM) return out;
  const g = elev([ll.lng, ll.lat]), eye = g == null ? null : cabOnScreen([ll.lng, ll.lat], g);
  for (const [fid, { p: L }] of cabs) { let a = cabOnScreen(L[0], L[0][2]), best = Infinity;
    for (let i = 1; i < L.length; i++) { const b = cabOnScreen(L[i], L[i][2]); if (a && b && !(eye && Math.min(a.w, b.w) > eye.w * 1.03)) { const dx = b.x - a.x, dy = b.y - a.y, k = dx * dx + dy * dy, t = k ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / k)) : 0; best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)); } a = b; }
    if (best < pad) out.set(fid, best); }
  return out;
}
const cabFid = c => { if (cabOn && c.length > 1) for (const fid of cabs.keys()) { const f = DB.byId.get(fid); if (f && f.coords === c) return fid; } return null; };
window.__cab = { get hot() { return cabHotRoute; }, closedSigns, closedSpots, signsClear, cabNear, cabData, fresh: -1, at: 0, get on() { return cabOn; }, cabs, cabOnScreen, cabIs };

// ---------- bottom sheet ----------
const sheet = $('sheet');
let sheetTag = '';
function openSheet(title, html, sub = '', tag = '') {
  askHide();   // an alert or any other sheet is never covered by the snowman's answers
  $('sheetTitle').textContent = title; $('sheetSub').textContent = sub; $('sheetSub').hidden = !sub;
  $('sheetBody').innerHTML = html; sheet.classList.add('open'); $('sheetBody').scrollTop = 0; sheetTag = tag; peekSheet(tag === 'welcome');
  for (const b of $('dock').children) b.classList.toggle('on', b.dataset.tag === tag && !!tag);
  setBack(null); setPeek(tag === 'feature' || tag === 'route');   // runs, lifts, restaurants open small so the map stays visible
}
// a "back" arrow in the sheet header, for screens opened from a list
let sheetBackFn = null;
function setPeek(on) { sheet.classList.toggle('peek', !!on); }
function setBack(fn) { sheetBackFn = fn; $('sheetBack').hidden = !fn; }
$('sheetBack').onclick = () => { const fn = sheetBackFn; if (!fn) return; clearHighlight(); fn(); };
// frame a whole run or lift on screen, above the sheet
async function fitFeature(fid) {
  const f = DB.byId.get(fid); if (!f) return;
  const segs = f.kind === 'piste' && !f.area ? runGroup(fid) : [f.coords];
  const b = new maplibregl.LngLatBounds(); for (const c of segs) for (const p of c) b.extend(p);
  return fitView(b);
}
// show an area in the part of the screen the sheet doesn't cover – the one way every "show this" zooms
async function fitView(b, maxZ = 14.6) {
  const wide = innerWidth > 700, peek = sheet.classList.contains('peek');
  const sh = !sheet.classList.contains('open') ? 0 : peek ? innerHeight * 0.42 : Math.min(sheet.getBoundingClientRect().height, innerHeight * 0.62);
  const pad = wide ? { top: 90, bottom: 110, left: sh ? 470 : 60, right: 100 } : { top: 110, bottom: Math.round(Math.max(sh + 30, 110)), left: 50, right: 90 };
  const cam = map.cameraForBounds(b, { padding: pad, bearing: map.getBearing() }); if (location.hostname === 'localhost') window.__lastCam = { cam, pad };
  if (!cam) return;
  // not closer than you can still see around it
  const z = Math.max(10.5, Math.min(cam.zoom - (is3d ? 0.3 : 0), maxZ));
  // put the run in the middle of the part of the screen that the sheet doesn't cover
  const W = 512 * 2 ** z, bc = b.getCenter(), rad_ = Math.PI / 180;
  const wx = (bc.lng + 180) / 360 * W, wy = (1 - Math.log(Math.tan(bc.lat * rad_) + 1 / Math.cos(bc.lat * rad_)) / Math.PI) / 2 * W;
  const sx = (pad.right - pad.left) / 2, sy = (pad.bottom - pad.top) / 2, br = map.getBearing() * rad_;
  const ox = sx * Math.cos(br) - sy * Math.sin(br), oy = sx * Math.sin(br) + sy * Math.cos(br);
  const cx = wx + ox, cy = wy + oy;
  const center = [cx / W * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * cy / W))) / rad_];
  goTo({ center, zoom: z, duration: 1400 }, 'easeTo');
}
function closeSheet() { sheet.classList.remove('open'); sheetTag = ''; for (const b of $('dock').children) b.classList.remove('on'); clearHighlight(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.getElementById('tour')) closeSheet(); });   // on a computer
const sheetOpenFor = tag => sheet.classList.contains('open') && sheetTag === tag;
$('sheetClose').onclick = closeSheet;
// the sheet follows the finger: up = bigger, down = smaller, then closed
{ let d0 = null; const small = () => sheet.classList.contains('peek'), canPeek = () => sheetTag === 'feature' || sheetTag === 'route', phone = () => innerWidth < 760;
  const reset = () => { sheet.style.transition = sheet.style.transform = sheet.style.maxHeight = ''; };
  sheet.addEventListener('touchstart', e => { const head = !!e.target.closest('#sheetHead, .grab') && !e.target.closest('button');
    d0 = phone() && e.touches.length === 1 && (head || $('sheetBody').scrollTop <= 0) ? { y: e.touches[0].clientY, x: e.touches[0].clientX, h: sheet.offsetHeight, head } : null; }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (!d0 || !d0.head) return; const dy = e.touches[0].clientY - d0.y; sheet.style.transition = 'none';
    if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
    else if (small()) sheet.style.maxHeight = Math.min(innerHeight * 0.78, d0.h - dy) + 'px';
  }, { passive: true });
  sheet.addEventListener('touchcancel', () => { d0 = null; reset(); }, { passive: true });
  sheet.addEventListener('touchend', e => {
    if (!d0) return; const g = d0, dy = e.changedTouches[0].clientY - g.y, dx = Math.abs(e.changedTouches[0].clientX - g.x); d0 = null; reset();
    if (dx > Math.abs(dy)) return;                                          // a sideways swipe (tabs, days)
    if (dy < -40 && g.head && small()) setPeek(false);
    else if (dy > 70) { if (canPeek() && !small()) setPeek(true); else closeSheet(); }
  }, { passive: true }); }
$('btnWx').dataset.tag = 'wx'; $('btnSearch').dataset.tag = 'search'; $('btnPlaces').dataset.tag = 'places'; $('btnLayers').dataset.tag = 'layers'; $('btnLegend').dataset.tag = 'legend'; $('btnRules').dataset.tag = 'rules'; $('btnStats').dataset.tag = 'me';

const kv = rows => '<dl class="kv">' + rows.filter(r => r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('') + '</dl>';
const statTiles = tiles => '<div class="stats">' + tiles.filter(t => t && t[1] != null && t[1] !== '').map(([k, v, s]) => `<div class="stat"><span>${esc(k)}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`).join('') + '</div>';
const dayTiles = t => statTiles([t[2], t[0], t[1], t[3]]).replace('class="stats"', 'class="stats day"');   // the distance first and big
function gmapsUrl(ll, name) {
  const q = name ? `${name}, ${nearestVillage(ll)}, Switzerland` : `${ll[1].toFixed(5)},${ll[0].toFixed(5)}`;
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}
// a run or lift has two ends: say which one to go to
const endBtns = (fid, name) => { const lift = DB.byId.get(fid).kind === 'lift', b = (end, txt, cls) => `<button class="btn ${cls}" data-end="${end}" data-of="${esc(fid)}" data-label="${esc(name)}">${txt}</button>`;
  return `<h3>Take me to</h3><div class="btns">${lift ? b('bottom', 'Bottom station', 'brand') + b('top', 'Top station', 'alt') : b('top', 'The top', 'brand') + b('bottom', 'The bottom', 'alt')}</div>`; };
function actions(ll, name, nav, runFid, fly = !nav, ends) {
  return `${ends ? endBtns(ends, name) : nav ? `<div class="btns"><button class="btn brand" data-nav="${nav[0]},${nav[1]}"${runFid ? ` data-run="${runFid}"` : ''} data-label="${esc(name || 'destination')}"><svg class="i" viewBox="0 0 24 24"><path d="M3 11 21 3l-8 18-2-8z"/></svg>Take me here</button></div>` : ''}<div class="btns">${nav && approved() ? `<button class="btn alt" data-meet="${ll[0]},${ll[1]}" data-label="${esc(name || 'here')}">👋 Let’s meet</button>` : ''}${fly ? `<button class="btn alt" data-fly="${ll[0]},${ll[1]}"><svg class="i" viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>Show on map</button>` : ''}
  <a class="btn alt" href="${gmapsUrl(ll, name)}" target="_blank" rel="noopener"><svg class="i" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg><span style="white-space:nowrap">Google Maps</span></a></div>`;
}
function profileSvg(p, color) {
  const W = 340, H = 110, pad = 4, n = p.els.length, max = p.top, min = p.bottom, span = Math.max(20, max - min), Ht = p.hd[n - 1] || 1;
  const xs = i => pad + (p.hd[i] / Ht) * (W - 2 * pad), ys = e => pad + (1 - (e - min) / span) * (H - 2 * pad - 6);
  let d = ''; for (let i = 0; i < n; i++) d += (i ? 'L' : 'M') + xs(i).toFixed(1) + ' ' + ys(p.els[i]).toFixed(1);
  const area = d + `L${xs(n - 1).toFixed(1)} ${H}L${xs(0).toFixed(1)} ${H}Z`;
  return `<div class="profile"><div class="cap"><span>Elevation profile</span><span>${nf(min)}–${nf(max)} m</span></div>
  <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${area}" fill="${color}" opacity=".16"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" vector-effect="non-scaling-stroke"/></svg>
  <div class="cap"><span>0</span><span>${fmtM(Ht)}</span></div></div>`;
}

// highlight of the selected run / lift
function highlight(coordsList, color = '#2563eb') {
  cabHotHl = coordsList.map(cabFid).filter(Boolean); cabRefresh();   // the item's own colour, drawn bold with a white edge (like a route)
  const fc = { type: 'FeatureCollection', features: coordsList.map(c => ({ type: 'Feature', properties: { c: color, l: cabFid(c) ? 1 : 0, s: coordsList.length > 1 && c.length > 1 && lineLen(c) < 40 ? 0.45 : 1 }, geometry: c.length === 1 ? { type: 'Point', coordinates: c[0] } : { type: 'LineString', coordinates: c } })) };
  if (!map.getSource('hl')) {
    map.addSource('hl', { type: 'geojson', data: fc });
    const ln = ['all', ['==', ['geometry-type'], 'LineString'], ['!=', ['get', 'l'], 1]], before = underIcons();
    map.addLayer({ id: 'hl-case', type: 'line', source: 'hl', filter: ln, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 's'], 7], 16, ['*', ['get', 's'], 17]] } }, before);
    map.addLayer({ id: 'hl-line', type: 'line', source: 'hl', filter: ln, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['*', ['get', 's'], 4], 16, ['*', ['get', 's'], 10]] } }, before);
    map.addLayer({ id: 'hl-pt', type: 'circle', source: 'hl', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 18, 'circle-color': ['get', 'c'], 'circle-opacity': 0.25, 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': 3 } }, before);
  } else map.getSource('hl').setData(fc);
}
const featColor = fid => { const ft = DB.features.find(x => x.properties.fid === fid); return ft && ft.properties.color || LIFT_COLOR; };
function clearHighlight() { if (cabHotHl.length) { cabHotHl = []; cabRefresh(); } if (map.getSource('hl')) map.getSource('hl').setData({ type: 'FeatureCollection', features: [] }); }

// A run in OSM is often split into many short segments – join the connected segments of the same run
function runGroup(fid) {
  const f = DB.byId.get(fid); const t = f.tags;
  const key = g => g.tags._rel || [norm(g.tags['piste:name'] || g.tags.name), g.tags['piste:ref'] || g.tags.ref || '', g.tags['piste:difficulty'] || ''].join('|');
  const k = key(f), named = !!(t._rel || t['piste:name'] || t.name || t['piste:ref'] || t.ref);
  if (!named) return [f.coords];
  const segs = [];
  for (const g of DB.byId.values()) if (g.kind === 'piste' && !g.area && g.tags['piste:type'] === t['piste:type'] && key(g) === k) segs.push(g.coords);
  // connected component around the tapped segment
  const near = (a, b) => dist(a, b) < 30, ends = s => [s[0], s[s.length - 1]];
  const inComp = new Set([f.coords]); let grew = true;
  while (grew) { grew = false; for (const s of segs) if (!inComp.has(s)) for (const c of inComp) if (ends(s).some(a => ends(c).some(b => near(a, b)))) { inComp.add(s); grew = true; break; } }
  return [...inComp];
}
function chain(segs) {
  const rest = segs.slice(1).map(s => s.slice()); let line = segs[0].slice(); let changed = true;
  while (changed && rest.length) {
    changed = false;
    for (let i = 0; i < rest.length; i++) {
      const s = rest[i], h = line[0], t = line[line.length - 1];
      if (dist(t, s[0]) < 30) line = line.concat(s.slice(1));
      else if (dist(t, s[s.length - 1]) < 30) line = line.concat(s.slice(0, -1).reverse());
      else if (dist(h, s[s.length - 1]) < 30) line = s.slice(0, -1).concat(line);
      else if (dist(h, s[0]) < 30) line = s.slice(1).reverse().concat(line);
      else continue;
      rest.splice(i, 1); changed = true; break;
    }
  }
  return line;
}
// OSM ride time: "8", "8:30" (min:sec), "0:08:30", "PT8M30S"
function parseDuration(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  let m = s.match(/^P?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (m && (m[1] || m[2] || m[3]) && /[HMS]/i.test(s)) return (+m[1] || 0) * 60 + (+m[2] || 0) + (+m[3] || 0) / 60;
  if (/^\d+(\.\d+)?$/.test(s)) return +s;
  m = s.split(':').map(Number);
  if (m.length === 2 && m.every(isFinite)) return m[0] + m[1] / 60;
  if (m.length === 3 && m.every(isFinite)) return m[0] * 60 + m[1] + m[2] / 60;
  return null;
}
const fmtMin = m => m < 1 ? Math.round(m * 60) + ' s' : (Math.floor(m) + ' min' + (m % 1 >= 1 / 60 ? ' ' + Math.round((m % 1) * 60) + ' s' : ''));

async function showFeature(fid) {
  const f = DB.byId.get(fid); if (!f) return;
  const t = f.tags;
  if (f.kind === 'piste') {
    const type = t['piste:type'], d = type === 'downhill' ? (DIFF[t['piste:difficulty']] || DIFF_UNKNOWN) : null;
    const name = t['piste:name'] || t.name || (t['piste:ref'] || t.ref ? 'Run ' + (t['piste:ref'] || t.ref) : (PISTE_TYPE[type] || 'Run'));
    const segs = f.area ? [f.coords] : runGroup(fid);
    highlight(segs, d ? d.color : '#7b4bb3');
    const line = f.area ? f.coords : chain(segs);
    const head = (d ? `<div class="pills"><span class="pill" style="background:${d.color}">${esc(d.ch)} · ${esc(d.name)}</span>${t['piste:ref'] || t.ref ? `<span class="pill soft">No. ${esc(t['piste:ref'] || t.ref)}</span>` : ''}${GROOM[t['piste:grooming']] ? `<span class="pill soft">${esc(GROOM[t['piste:grooming']])}</span>` : ''}${t['piste:lit'] === 'yes' ? '<span class="pill soft">Floodlit</span>' : ''}</div>` : `<div class="pills"><span class="pill soft">${esc(PISTE_TYPE[type] || type)}</span></div>`);
    const note = d && (t['piste:difficulty'] === 'freeride' || t['piste:difficulty'] === 'extreme') ? '<div class="explain warn"><b>Yellow ski route (itinéraire):</b> not groomed. Check the resort’s piste map and today’s conditions before skiing it.</div>' : '';
    const bare = d && type === 'downhill' && name === PISTE_TYPE.downhill;
    openSheet(bare ? 'Run without a name' : name, head + statusHtml(fid) + actions(line[Math.floor(line.length / 2)], name, line[0], d ? fid : null, false, d && !f.area ? fid : null) + `<div id="fstats">${statTiles([['Length', fmtM(lineLen(line))]])}<p class="note">Measuring the slope…</p></div>` + note, bare ? 'The map data has no name for it' : d ? 'Ski run · ' + (segs.length > 1 ? segs.length + ' connected sections' : 'one section') : '', 'feature');
    if (!f.area) {
      const box = $('fstats');
      let p = await profileOf(line);
      if (p && p.start < p.end) { line.reverse(); p = await profileOf(line); }   // runs go downhill
      if (!box || !box.isConnected) return;   // another item was opened meanwhile
      box.innerHTML = p ? statTiles([
        ['Length', fmtM(p.len3d), 'along the slope'],
        ['Vertical', nf(p.drop) + ' m', `${nf(p.start)} → ${nf(p.end)} m`],
        ['Avg. slope', pct(p.avgG), deg(p.avgG)],
        ['Steepest', pct(p.maxG), deg(p.maxG) + ' · steepest 50 m']
      ]) + profileSvg(p, d ? d.color : '#7b4bb3') + '<p class="note">Length is measured along the run’s centre line; slopes come from an elevation model and are smoothed, so a short steep pitch can be steeper than shown.</p>'
        : statTiles([['Length', fmtM(lineLen(line)), 'on the map']]) + '<p class="note">Elevation data unavailable right now (no connection?).</p>';
    }
  } else if (f.kind === 'lift') {
    highlight([f.coords], featColor(fid));
    const L = LIFT[f.ltype] || { name: 'Lift', fr: '', ex: '', speed: 4 };
    const a = f.coords[0], b = f.coords[f.coords.length - 1], h = lineLen(f.coords);
    const head = `<div class="pills"><span class="pill">${esc(L.name)}</span>${L.fr ? `<span class="pill soft">${esc(L.fr)}</span>` : ''}${t['aerialway:bubble'] === 'yes' ? '<span class="pill soft">Bubble</span>' : ''}${t['aerialway:heating'] === 'yes' ? '<span class="pill soft">Heated seats</span>' : ''}</div>`;
    openSheet(t.name || L.name, head + statusHtml(fid) + actions(f.coords[Math.floor(f.coords.length / 2)], t.name || L.name, f.coords[0], null, false, NAV_LIFTS.has(f.ltype) ? fid : null) + `<div id="fstats">${statTiles([['Length', fmtM(h)]])}<p class="note">Measuring…</p></div><div class="explain">${esc(L.ex)}</div>`, t.ref ? 'Lift no. ' + t.ref : (t.name ? L.name : ''), 'feature');
    const box = $('fstats'), [ea, eb] = await Promise.all([elevAt(a), elevAt(b)]);
    if (!box || !box.isConnected) return;
    const rise = ea != null && eb != null ? Math.abs(eb - ea) : null, slopeLen = rise != null ? Math.hypot(h, rise) : h;
    box.innerHTML = statTiles([
      ['Length', fmtM(slopeLen), rise != null ? fmtM(h) + ' on the map' : ''],
      ['Rise', rise != null ? nf(rise) + ' m' : '', ea != null ? `${nf(Math.min(ea, eb))} → ${nf(Math.max(ea, eb))} m` : ''],
      ['Seats', t['aerialway:occupancy'] ? esc(t['aerialway:occupancy']) + ' per ' + (/cable_car|gondola|mixed/.test(f.ltype) ? 'cabin' : f.ltype === 'chair_lift' ? 'chair' : 'carrier') : ''],
      ['Capacity', t['aerialway:capacity'] ? nf(+t['aerialway:capacity']) + ' / h' : ''],
      ['Avg. gradient', rise != null && h ? pct(rise / h) : '', rise != null && h ? deg(rise / h) : '']
    ]);
  } else if (f.kind === 'resto') {
    highlight([f.coords], '#ff5a3c');
    const ll = f.coords[0], off = f.off, site = t.website || t['contact:website'];
    const phone = t.phone || t['contact:phone'] || '';
    const cuisine = (t.cuisine || '').split(';').map(c => CUISINE[c.trim()] || c.trim().replace(/_/g, ' ')).filter(Boolean).join(', ');
    const head = `<div class="pills"><span class="pill" style="background:#ff5a3c">${esc(AMEN[t.amenity] || 'Restaurant')}</span>${off && t.amenity === 'restaurant' ? '<span class="pill" style="background:#f5b400;color:#3a2a00">★ Known mountain restaurant</span>' : ''}${!f.ski ? '<span class="pill soft">In the village</span>' : ''}</div>`;
    openSheet(t.name || AMEN[t.amenity] || 'Restaurant', head + actions(ll, t.name, ll) + `<div id="fstats"></div>` +
      kv([
        ['Cuisine', esc(cuisine)],
        ['Hours', t.opening_hours ? esc(hoursToday(t.opening_hours)) + ' <span class="note">(OpenStreetMap)</span>' : ''],
        ['Phone', phone ? `<a href="tel:${esc(phone.replace(/\s/g, ''))}">${esc(phone)}</a>` : ''],
        ['Website', site ? `<a href="${esc(/^https?:/.test(site) ? site : 'https://' + site)}" target="_blank" rel="noopener">${esc(site.replace(/^https?:\/\//, '').slice(0, 40))}</a>` : ''],
        ['Terrace', t.outdoor_seating === 'yes' ? 'Yes' : '']
      ]), nearestVillage(ll), 'feature');
    const e = parseFloat(t.ele);
    if ($('fstats')) $('fstats').innerHTML = statTiles([['Altitude', e > 0 ? nf(e) + ' m' : ''], ['From you', myPos ? fmtM(dist([myPos.lon, myPos.lat], ll)) : '', myPos ? 'straight line' : '']]);
  } else if (f.kind === 'station') {
    highlight([f.coords]);
    const ll = f.coords[0];
    openSheet(t.name, '<div class="pills"><span class="pill">Lift station</span></div><div id="fstats"></div>' + actions(ll, t.name, ll), 'Lift station', 'feature');
    const box = $('fstats'), e = t.ele ? +t.ele : await elevAt(ll);
    if (box && box.isConnected) box.innerHTML = statTiles([['Altitude', e ? nf(e) + ' m' : '']]);
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-fly]'); if (b) { const [x, y, z] = b.dataset.fly.split(',').map(Number); flyTo([x, y], z || 15); closeSheet(); return; }
  const f = e.target.closest('[data-fid]');
  if (f) {
    const fromSearch = sheetOpenFor('search'), q = fromSearch && $('search') ? $('search').value : '', y = $('sheetBody').scrollTop;
    showFeature(f.dataset.fid); zoomToFeature(f.dataset.fid);
    if (fromSearch) setBack(() => { $('btnSearch').onclick(); if (q) { $('search').value = q; renderSearch(q.trim()); } $('sheetBody').scrollTop = y; });
    return;
  }
  const fr = e.target.closest('[data-friend]'); if (fr) { const p = friends.get(fr.dataset.friend); if (p) { flyTo([p.lon, p.lat], 15.5); closeSheet(); } }
});
// tapped on the map: it moves to the middle of the free part of the screen, no further away than it was. Not while the map follows me along a route.
function centerOn(ll) { if (navOn && follow) return; setTimeout(() => fitView(new maplibregl.LngLatBounds(ll, ll), Math.max(14, Math.min(15.8, map.getZoom()))), 320); }
function zoomToFeature(fid) {
  const f = DB.byId.get(fid); if (!f) return;
  if (f.coords.length > 1) { setTimeout(() => fitFeature(fid), 320); return; }
  const b = new maplibregl.LngLatBounds(f.coords[0], f.coords[0]); setTimeout(() => fitView(b, 15.8), 320);
}

// ---------- explore / search ----------
let searchTab = 'areas';   // Ori: always opens on Areas
$('btnSearch').onclick = e => {
  if (sheetOpenFor('search')) return closeSheet();
  if (e) searchTab = 'areas';   // a real tap; coming back from a run or lift keeps the list you were in
  openSheet('Navigation', `<div class="search"><svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input class="t" id="search" type="search" placeholder="Run, lift or restaurant…" autocomplete="off"></div>
  ${openTodayRow()}<button class="row" id="openWc"><span class="ico" style="background:#0e7490">WC</span><span class="grow"><b>Toilets</b></span><span class="chev">›</span></button><button class="row" id="openShops"><span class="ico" style="background:${SHOP_COLOR}">${shopPic}</span><span class="grow"><b>Ski rental</b></span><span class="chev">›</span></button>
  <div class="tabs" id="stabs">${[['areas', 'Areas'], ['lift', 'Lifts'], ['piste', 'Runs'], ['resto', 'Restaurants']].map(([k, v]) => `<button data-tab="${k}" class="${k === searchTab ? 'sel' : ''}">${v}</button>`).join('')}</div>
  <div id="sres"></div>`, '', 'search');
  const run = () => renderSearch($('search').value.trim());
  $('search').addEventListener('input', run);
  $('stabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (!b) return; searchTab = b.dataset.tab; for (const x of $('stabs').children) x.classList.toggle('sel', x === b); run(); };
  run();
};
function renderSearch(q) {
  const ql = norm(q), items = [], seen = new Set();
  let areas = '';
  if (searchTab === 'areas') {   // areas live in Explore now
    const el = $('sres'); if (!el) return;
    areas = PLACES.filter(([n, sub]) => !ql || fuzzy(n + ' ' + sub, q)).map(([n, sub, x, y, z]) => `<button class="row" data-fly="${x},${y},${z}"><span class="ico" style="background:#0b1b2e"><svg class="i" viewBox="0 0 24 24" style="width:18px;height:18px"><path d="M2 20 9 8l4 6 3-4 6 10z"/></svg></span><span class="grow"><b>${esc(n)}</b><div class="sub">${esc(sub)}</div></span></button>`).join('') +
      (!ql ? `<button class="row" id="allArea2"><span class="ico" style="background:#2563eb">4V</span><span class="grow"><b>The whole 4 Vallées</b><div class="sub">Overview</div></span></button>` : '');
    if (!ql) { el.innerHTML = areas; $('allArea2').onclick = showAll; return; }   // with a word typed, everything is searched

  }
  for (const [fid, f] of DB.byId) {
    if (searchTab === 'areas' ? !['lift', 'piste', 'resto'].includes(f.kind) : f.kind !== searchTab) continue;
    const t = f.tags, name = t['piste:name'] || t.name || '', ref = t['piste:ref'] || t.ref || '';
    if (f.kind === 'piste' && (t['piste:type'] !== 'downhill' || (!name && !ref))) continue;
    if (f.kind === 'resto' && !f.ski && !layerPrefs.allResto) continue;
    if (!name && f.kind !== 'piste') continue;
    if (ql && !(fuzzy(name, q) || norm(ref) === ql)) continue;
    const key = f.kind + norm(name) + ref + (t['piste:difficulty'] || ''); if (seen.has(key)) continue; seen.add(key);
    let icon = '', sub = '';
    if (f.kind === 'lift') { const L = LIFT[f.ltype] || {}; sub = L.name || 'Lift'; icon = `<span class="ico" style="background:#0b1b2e">${liftGlyph(f.ltype)}</span>`; }
    if (f.kind === 'piste') { const d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN; sub = d.ch + ' · ' + d.name; icon = `<span class="ico" style="background:${d.color}">${esc(ref || '•')}</span>`; }
    if (f.kind === 'resto') { sub = f.off && t.amenity === 'restaurant' ? '★ Known mountain restaurant' : AMEN[t.amenity] || ''; icon = `<span class="ico" style="background:#ff5a3c">${f.off ? '★' : '🍴'}</span>`; }
    const ll = f.coords[0];
    items.push({ fid, name: name || 'Run ' + ref, sub, icon, dm: myPos ? dist([myPos.lon, myPos.lat], ll) : null, off: f.off ? 1 : 0 });
  }
  if (ql) for (const i of items) { const n = norm(i.name); i.hit = n === ql ? 0 : n.startsWith(ql) ? 1 : n.includes(ql) ? 2 : 3; }
  items.sort((a, b) => ((a.hit ?? 0) - (b.hit ?? 0)) || (b.off - a.off) || (a.dm ?? 0) - (b.dm ?? 0) || a.name.localeCompare(b.name));
  const el = $('sres'); if (!el) return;
  el.innerHTML = areas + (items.length ? items.slice(0, 150).map(i => `<button class="row" data-fid="${esc(i.fid)}">${i.icon}<span class="grow"><b>${esc(i.name)}</b><div class="sub">${esc(i.sub)}</div></span>${i.dm != null ? `<span class="sub">${fmtM(i.dm)}</span>` : ''}</button>`).join('')
    : areas ? '' : `<p class="empty">${DB.byId.size ? 'Nothing found.' : 'Still loading the data…'}</p>`);
}
const liftGlyph = t => ({ cable_car: 'CC', gondola: 'G', mixed_lift: 'GM', chair_lift: 'C', funicular: 'F' }[t] || 'T');

// ---------- areas ----------
$('btnPlaces').onclick = () => {
  if (sheetOpenFor('places')) return closeSheet();
  openSheet('Jump to an area', PLACES.map(([n, sub, x, y, z]) => `<button class="row" data-fly="${x},${y},${z}"><span class="ico" style="background:linear-gradient(135deg,#1463ff,#00b3d6)"><svg class="i" viewBox="0 0 24 24" style="width:18px;height:18px"><path d="M2 20 9 8l4 6 3-4 6 10z"/></svg></span><span class="grow"><b>${esc(n)}</b><div class="sub">${esc(sub)}</div></span></button>`).join('') +
    `<button class="row" id="allArea"><span class="ico" style="background:#0b1b2e">4V</span><span class="grow"><b>The whole 4 Vallées</b><div class="sub">Overview</div></span></button>`, '', 'places');
  $('allArea').onclick = showAll;
};

// ---------- guide / legend ----------
$('btnLegend').onclick = () => {
  if (sheetOpenFor('legend')) return closeSheet();
  const d = ['easy', 'intermediate', 'advanced', 'freeride'].map(k => `<div class="row"><span class="sw" style="background:${DIFF[k].color};height:8px"></span><span class="grow"><b>${DIFF[k].ch}</b> · ${esc(DIFF[k].name)}</span></div>`).join('');
  const l = ['cable_car', 'gondola', 'chair_lift', 'mixed_lift', 'drag_lift', 't-bar', 'platter'].map(k => `<div class="row" style="align-items:flex-start"><span class="ico" style="background:#0b1b2e">${liftGlyph(k)}</span><span class="grow"><b>${esc(LIFT[k].name)}</b> <span class="sub">${esc(LIFT[k].fr)}</span><div class="sub">${esc(LIFT[k].ex)}</div></span></div>`).join('');
  openSheet('Guide', `<button class="row" id="gTour"><span class="grow"><b>👋 Show me around</b><div class="sub">A short tour of all the buttons</div></span><span class="chev">›</span></button><button class="row" id="gRules"><span class="grow"><b>Rules and signs</b><div class="sub">What the signs mean, and who has right of way</div></span><span class="chev">›</span></button><h3>Run colours in Switzerland</h3>${d}
  <p class="note">Swiss runs are blue, red and black – blue is the easiest. Yellow routes are not groomed.</p>
  <h3>Lift types</h3>${l}
  <h3>On the map</h3>
  <div class="row"><span class="ico" style="background:#ff5a3c">🍴</span><span class="grow">Restaurant, café or bar on the mountain – tap for details</span></div>
  <div class="row"><span class="ico" style="background:#ff5a3c;box-shadow:0 0 0 3px #f5b400">★</span><span class="grow">Well-known mountain restaurant</span></div>
  <div class="row"><span class="ico" style="background:#dc2626;border-radius:50%">–</span><span class="grow">Closed today – run or lift</span></div>
  <div class="row"><span class="ico" style="background:#0e7490">WC</span><span class="grow">Toilets</span></div>
  <div class="row"><span class="ico" style="background:#fff;box-shadow:0 0 0 2px #f59e0b">⚠️</span><span class="grow">A hazard your group marked – press and hold the map to mark one</span></div>
  <div class="row"><span class="av" style="background:#1463ff">•</span><span class="grow">You</span></div>
  <div class="row"><span class="av emo" style="border-color:#12a150">🐧</span><span class="grow">A friend – tap to see where they are and when they were last seen</span></div>
  <h3>Gestures</h3>
  <p class="note">${TOUCH ? 'Two fingers up/down to tilt, twist to rotate, pinch to zoom. Tap any run, lift or restaurant for details.' : 'Drag to move, scroll to zoom, hold the right mouse button and drag to turn and tilt. Click any run, lift or restaurant for details.'}</p>
  <p class="note">Data: © OpenStreetMap contributors. Runs and lifts can be incomplete or out of date – the official resort map and on-site signs always come first.</p>`, 'Colours, lifts and symbols', 'legend');
  $('gTour').onclick = startTour;
};

// ---------- map settings ----------
const layerPrefs = Object.assign({ base: 'winter', snow: false, other: false, resto: true, allResto: false, wc: true, rent: true }, store.get('layers', {}), { snow: false });   // the OpenSnowMap overlay is only an emergency fallback now
if (layerPrefs.sat) { layerPrefs.base = 'sat'; delete layerPrefs.sat; }
function restoFilter() { return layerPrefs.allResto ? ['==', ['get', 'kind'], 'resto'] : ['all', ['==', ['get', 'kind'], 'resto'], ['==', ['get', 'ski'], 1]]; }
function setVis(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
function applyLayerPrefs() {
  const st = map.getStyle(); if (!st) return;
  for (const l of st.layers) { const b = l.metadata && l.metadata.base; if (b) setVis(l.id, b === 'labels' ? layerPrefs.base !== 'topo' : b === layerPrefs.base); }
  setVis('snowmap', layerPrefs.snow); setVis('piste-other', layerPrefs.other); setVis('resto', layerPrefs.resto); setVis('wc', layerPrefs.wc !== false); setVis('rent', layerPrefs.rent !== false);
  if (map.getLayer('resto')) map.setFilter('resto', restoFilter());
}
let styleReady = !!(map.isStyleLoaded && map.isStyleLoaded());
const whenStyle = fn => styleReady ? fn() : map.once('style.load', fn);
const onStyle = () => { styleReady = true; addIcons(); applyLayerPrefs(); };
if (styleReady) onStyle(); else map.once('style.load', onStyle);
$('btnLayers').onclick = () => {
  if (sheetOpenFor('layers')) return closeSheet();
  const tg = (id, label, on, sub = '') => `<label class="tog"><span><b>${label}</b>${sub ? `<div class="sub note" style="margin:0">${sub}</div>` : ''}</span><input type="checkbox" id="${id}" ${on ? 'checked' : ''}></label>`;
  const cards = [['winter', 'Winter', 'linear-gradient(160deg,#ffffff,#c8d8ee 55%,#5f7ea6)'], ['sat', 'Satellite', 'linear-gradient(160deg,#6b7f5d,#3c4a36 50%,#d9dde3)'], ['topo', 'Topo', 'linear-gradient(160deg,#f4f1e6,#d9e5c9 55%,#a7b98f)']];
  openSheet('Map', `<div class="basecards" id="baseSel">${cards.map(([k, v, g]) => `<button data-base="${k}" class="${layerPrefs.base === k ? 'sel' : ''}"><i style="background:${g}"></i><span>${v}</span></button>`).join('')}</div>` +
    tg('tResto', 'Mountain restaurants', layerPrefs.resto) + tg('tAllResto', 'Village restaurants too', layerPrefs.allResto) + tg('tWc', 'Toilets', layerPrefs.wc) + tg('tRent', 'Ski rental', layerPrefs.rent) +
    tg('tBlue', 'Blue runs only', blueOnly, 'Fades red and black runs') + tg('tOther', 'Touring, cross-country & sledging', layerPrefs.other) +
    `<p class="note">Runs, lifts and restaurants: OpenStreetMap${dataStamp ? ', updated ' + esc(new Date(dataStamp).toLocaleDateString('en-GB')) : ''}. Saved on the phone, so they show even without signal.</p>`, 'Style and layers', 'layers');
  $('baseSel').onclick = e => { const b = e.target.closest('[data-base]'); if (!b) return; layerPrefs.base = b.dataset.base; store.set('layers', layerPrefs); for (const x of $('baseSel').children) x.classList.toggle('sel', x === b); applyLayerPrefs(); };
  const bind = (id, k) => $(id).onchange = e => { layerPrefs[k] = e.target.checked; store.set('layers', layerPrefs); applyLayerPrefs(); };
  bind('tResto', 'resto'); bind('tAllResto', 'allResto'); bind('tWc', 'wc'); bind('tRent', 'rent'); bind('tOther', 'other');
  $('tBlue').onchange = e => { blueOnly = e.target.checked; store.set('blueOnly', blueOnly); applyBlueOnly(); };
};

// ---------- offline ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').then(reg => setTimeout(() => reg.update().catch(() => {}), 4000)).catch(e => console.warn('sw', e));   // ask for the newest one, don't wait for the browser to get round to it
function tilesFor(z) {
  const lon2x = lon => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = lat => Math.floor((1 - Math.log(Math.tan(rad(lat)) + 1 / Math.cos(rad(lat))) / Math.PI) / 2 * 2 ** z);
  const out = [];
  for (let x = lon2x(BBOX.w - 0.03); x <= lon2x(BBOX.e + 0.03); x++) for (let y = lat2y(BBOX.n + 0.03); y <= lat2y(BBOX.s - 0.03); y++) out.push([z, x, y]);
  return out;
}
// Tiles saved by versions before 81 lie in Cache Storage, which an iPhone reads completely before it opens the app (seconds of black screen). They move to the database
// of sw.js, a few at a time and only while the map rests. Every tile is written in the new place before it is deleted in the old one, so closing the app in between loses nothing.
const OLD_TILES = 'fv4-tiles-1', newTileKey = u => { const m = u.match(/^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/); return m ? 'https://tiles.openfreemap.org/planet/any/' + m[1] : u; };
async function moveTiles() {
  if (!window.caches || !navigator.serviceWorker || !navigator.serviceWorker.controller || !await caches.has(OLD_TILES)) return true;
  const knows = await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(true); setTimeout(() => r(false), 4000); navigator.serviceWorker.controller.postMessage('tiles?', [c.port2]); });
  if (!knows) return false;   // the old worker is still at work and wouldn't find them
  const db = await new Promise((res, rej) => { const r = indexedDB.open('fv4-tiles', 1); r.onupgradeneeded = () => r.result.createObjectStore('t'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const put = f => new Promise((res, rej) => { const x = db.transaction('t', 'readwrite'); x.oncomplete = res; x.onerror = x.onabort = () => rej(x.error); f(x.objectStore('t')); });
  try {
    const cache = await caches.open(OLD_TILES), keys = await cache.keys();
    for (let i = 0; i < keys.length; i += 40) {
      while (map.isMoving() || document.hidden) await new Promise(r => setTimeout(r, 500));
      const L = keys.slice(i, i + 40), V = await Promise.all(L.map(async k => { const r = await cache.match(k); return r && { b: await r.arrayBuffer(), t: r.headers.get('content-type') || '' }; }));
      await put(s => V.forEach((v, j) => { if (v) s.put(v, newTileKey(L[j].url)); }));
      await Promise.all(L.map(k => cache.delete(k)));
      await new Promise(r => setTimeout(r, 30));
    }
    if (!(await cache.keys()).length) { await caches.delete(OLD_TILES); await put(s => s.put(1, '!moved')); return true; }
    return false;
  } finally { db.close(); }
}
map.once('idle', () => { let n = 0; const go = () => setTimeout(() => moveTiles().then(ok => { if (!ok && ++n < 8) go(); }).catch(e => { console.warn('tiles', e); if (++n < 3) go(); }), n ? 15000 : 5000); go(); });
let offlineBusy = false;
// Once the map is up, fetch the coarse mountains of the whole area (about 25 small pictures, kept on the phone): zooming out then finds them ready.
map.once('idle', () => setTimeout(async () => { if (!navigator.onLine || (navigator.connection || {}).saveData) return; for (const z of [7, 10, 11]) for (const t of tilesFor(z)) { while (map.isMoving()) await new Promise(r => setTimeout(r, 400)); try { await (await fetch(FINE_URL.replace('{z}', t[0]).replace('{x}', t[1]).replace('{y}', t[2]))).arrayBuffer(); } catch { return; } } }, 4000));
async function downloadOffline(btn) {
  if (offlineBusy) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) { status('Not ready yet – close and reopen the app, then try again.', 4000); return; }
  offlineBusy = true;
  const fill = (tpl, [z, x, y]) => tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const urls = [];
  for (let z = 9; z <= 13; z++) for (const t of tilesFor(z)) { urls.push(fill(DEM_URL, t)); if (z < 13) urls.push(fill(FINE_URL, t)); }
  try { const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json(); for (let z = 9; z <= 14; z++) for (const t of tilesFor(z)) urls.push(fill(tj.tiles[0], t)); } catch (e) { console.warn('tilejson', e); }
  const own = [location.pathname, 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'maplibre-gl.css', ...[...document.scripts].map(x => x.src).filter(Boolean)];
  for (const u of own) urls.push(new URL(u, location.href).href);
  for (const f of ['Noto Sans Regular', 'Noto Sans Bold']) for (const r of ['0-255', '256-511', '8192-8447', '9472-9727']) urls.push(`https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`);
  try { navigator.storage && navigator.storage.persist && await navigator.storage.persist(); } catch {}
  let done = 0, failed = 0, i = 0;
  const show = () => { if (btn && btn.isConnected) btn.textContent = `Saving map… ${Math.round(done / urls.length * 100)}%`; };
  const worker = async () => { while (i < urls.length) { const u = urls[i++]; try { const r = await fetch(u); if (!r.ok && r.status !== 404) failed++; } catch { failed++; } done++; if (done % 10 === 0) show(); } };
  show(); await Promise.all(Array.from({ length: 6 }, worker)); offlineBusy = false;
  let mb = ''; try { const est = await navigator.storage.estimate(); mb = ` (${Math.round(est.usage / 1048576)} MB)`; } catch {}
  store.set('offlineAt', Date.now());
  const bad = failed > urls.length * 0.05;
  if (btn && btn.isConnected) btn.textContent = bad ? 'Some parts failed – try again' : 'Map saved ✓' + mb;
  status(bad ? `Saved ${done - failed} of ${urls.length} parts. Try again on Wi-Fi.` : 'The whole 4 Vallées map is saved on this phone ✓', 4000);
}

// ---------- my location + daily stats ----------
let myPos = null, watchId = null, meMarker = null, follow = false;
function startGeo() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(onPos, err => {
    if (err.code === 1) { status('Location is blocked. Allow location access for this site in your phone settings.', 6000); navigator.geolocation.clearWatch(watchId); watchId = null; }
    else status('Waiting for GPS…', 3000);
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}
const todayKey = () => new Date().toLocaleDateString('en-CA');
const newStats = () => ({ day: todayKey(), max: 0, desc: 0, dist: 0, top: 0, snow: 1 });
// Only riding counts – not the car, the bus or a walk at home: on a mapped run, or high up in the ski area (off-piste).
const okStats = st => st && st.snow ? st : {};   // days saved before this rule existed may hold car trips
let onSnow = false, runGrid = null, runGridN = 0;
function nearRun(ll, m) {
  const C = 0.002, key = (x, y) => Math.floor(x / C) + ':' + Math.floor(y / C);
  if (!runGrid || runGridN !== DB.byId.size) {
    runGrid = new Map(); runGridN = DB.byId.size;
    for (const f of DB.byId.values()) if (f.kind === 'piste' && f.tags['piste:type'] === 'downhill') for (let i = 1; i < f.coords.length; i++) {
      const a = f.coords[i - 1], b = f.coords[i], n = Math.max(1, Math.ceil(dist(a, b) / 25));
      for (let j = 0; j <= n; j++) { const p = [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n], k = key(...p); (runGrid.get(k) || runGrid.set(k, []).get(k)).push(p); } }
  }
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of runGrid.get(key(ll[0] + i * C, ll[1] + j * C)) || []) if (dist(p, ll) <= m) return true;
  return false;
}
let stats = store.get('stats', null);
if (!stats || !stats.snow || stats.day !== todayKey()) stats = newStats();
let lastFix = null, statsSaved = 0;
// Start / Stop: nothing is measured or drawn until the person asks for it. Stays on when the app is reopened, ends with the day.
let measure = store.get('measure', null); if (measure && measure.day !== todayKey()) measure = null;
const measuring = () => !!measure && measure.day === todayKey();
function setMeasure(on) {
  measure = on ? { day: todayKey(), t: Date.now() } : null; store.set('measure', measure);
  lastFix = null; onSnow = false; trackCut = true;
  if (on) startGeo(); else { store.set('stats', stats); store.set('stats_' + stats.day, stats); if (trackDirty) saveTrack(); }
  buzz(20); paintMeasure();
}
function paintMeasure() {
  const on = measuring(), ride = onSnow || simOn;
  $('btnStats').classList.toggle('rec', on);
  $('speedo').hidden = !(on || (simOn && spdShown >= 5));
  $('speedo').classList.toggle('rec', on);
  $('spLine').hidden = !ride; $('spWait').hidden = ride;
  $('spNow').textContent = ride ? Math.round(spdShown) : '–'; $('spTop').textContent = stats.max || 0;
}
const measureBox = () => `<div class="btns"><button class="btn ${measuring() ? 'stop' : 'brand'}" id="bMeasure" style="height:58px;font-size:18px">${measuring() ? '■ Stop' : '▶ Start'}</button></div>
  <p class="note" style="margin-top:4px">${measuring() ? `Measuring since ${new Date(measure.t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}${onSnow ? '' : ' · counts as soon as you’re riding on the mountain'}.` : 'Nothing is measured until you press Start. Start again as often as you like – the day adds up.'}</p>`;
async function trackStats(c) {
  if (!measuring()) { if (measure) setMeasure(false); return; }
  if (stats.day !== todayKey()) stats = newStats();
  const ll = [c.longitude, c.latitude], t = Date.now(); let lastV = null;
  const de = await elevAt(ll), e = de != null ? de : (c.altitude != null ? c.altitude : null);
  if (!measuring()) return;   // stopped while the height was being looked up
  onSnow = inArea(ll) && ((e != null && e >= OFFPISTE_FROM) || nearRun(ll, 80));
  if (!onSnow) { lastFix = null; paintMeasure(); return; }
  if (lastFix && c.accuracy <= 30) {
    const d = dist(lastFix.ll, ll), dt = (t - lastFix.t) / 1000;
    if (dt > 0.5 && d < 3000) {
      const v = (c.speed != null && c.speed >= 0 ? c.speed : d / dt) * 3.6;
      const climbing = e != null && lastFix.e != null && e - lastFix.e > Math.max(1, d * 0.05);   // on a lift
      const sure = Math.min(v, lastFix.v ?? v);                                                // one odd GPS reading is not a record
      if (!climbing && sure < 130 && c.accuracy <= 20 && sure > stats.max) stats.max = Math.round(sure);
      if (!climbing && d > Math.max(8, c.accuracy * 0.6)) stats.dist += d;
      lastV = v;
      if (e != null && lastFix.e != null && v > 8 && lastFix.e - e > 0) stats.desc += lastFix.e - e;
    }
  }
  if (e != null) stats.top = Math.max(stats.top, Math.round(e));
  if (!lastFix || c.accuracy <= 30) lastFix = { ll, t, e, v: lastV };
  if (t - statsSaved > 10000) { store.set('stats', stats); store.set('stats_' + stats.day, stats); statsSaved = t; }
}
const statsLine = st => st && (st.max || st.desc) ? `${st.max || 0} km/h top · ${nf(st.desc || 0)} m down · ${((st.dist || 0) / 1000).toFixed(1)} km` : '';
async function showMe(again) {
  if (again !== true && sheetOpenFor('me')) return closeSheet();
  if (viewDay !== todayKey()) return showPastDay();
  const here = myPos ? await elevAt([myPos.lon, myPos.lat]) : null;
  openSheet(me.name ? `${me.emoji} ${me.name}` : 'My day', dayPicker() + measureBox() + dayTiles([
    ['Top speed', stats.max ? stats.max + ' km/h' : '—'],
    ['Vertical down', stats.desc ? nf(stats.desc) + ' m' : '—'],
    ['Distance', stats.dist ? (stats.dist / 1000).toFixed(1) + ' km' : '—'],
    ['Highest point', stats.top ? nf(stats.top) + ' m' : '—']
  ]) + (myPos ? kv([['Altitude now', here ? '≈ ' + nf(here) + ' m' : ''], ['GPS accuracy', '± ' + Math.round(myPos.acc || 0) + ' m']]) : '') +
    trackSection() + tripSection() + '<p class="note">Measured only on the mountain and while the app is open on screen; resets every day. Friends in your group can see your stats, but not your route.</p>' + (myPos ? actions([myPos.lon, myPos.lat]) : ''), 'Today · ' + new Date().toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'short' }), 'me');
  bindTrackSection(); bindTrip();
  $('bMeasure').onclick = () => { setMeasure(!measuring()); showMe(true); };
}
function showPastDay() {
  const st = okStats(store.get('stats_' + viewDay, {}));
  openSheet(me.name ? `${me.emoji} ${me.name}` : 'My day', dayPicker() + dayTiles([
    ['Top speed', st.max ? st.max + ' km/h' : '—'],
    ['Vertical down', st.desc ? nf(st.desc) + ' m' : '—'],
    ['Distance', st.dist ? (st.dist / 1000).toFixed(1) + ' km' : '—'],
    ['Highest point', st.top ? nf(st.top) + ' m' : '—']
  ]) + trackSection(), dayLabel(viewDay), 'me');
  bindTrackSection();
}
$('btnStats').onclick = () => { if (!sheetOpenFor('me')) { viewDay = todayKey(); drawTrack(true); } showMe(); };
// live speedometer
let spdPrev = null, spdShown = 0;
function updateSpeed(c) {
  const t = Date.now(), ll = [c.longitude, c.latitude];
  let v = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : null;
  if (v == null && spdPrev && c.accuracy <= 25) { const dt = (t - spdPrev.t) / 1000; if (dt > 0.8) v = dist(spdPrev.ll, ll) / dt * 3.6; }
  if (c.accuracy <= 25 || !spdPrev) spdPrev = { ll, t };
  if (v == null || v > 130) return paintMeasure();
  spdShown = v < 3 ? 0 : spdShown ? spdShown * 0.35 + v * 0.65 : v;   // light smoothing, 0 when standing
  paintMeasure();
  clearTimeout(updateSpeed.t); updateSpeed.t = setTimeout(() => { spdShown = 0; paintMeasure(); }, 8000);
}
$('speedo').onclick = () => { viewDay = todayKey(); showMe(true); };
// far from the ski area (e.g. testing at home)
const inArea = ll => ll[0] > BBOX.w - 0.1 && ll[0] < BBOX.e + 0.1 && ll[1] > BBOX.s - 0.1 && ll[1] < BBOX.n + 0.1;
let awayShown = null;
function updateAway(ll) {
  const away = !inArea(ll);
  if (away === awayShown) { if (away) $('awayTxt').textContent = `You’re ${fmtM(dist(ll, START.center))} from the 4 Vallées`; return; }
  awayShown = away; $('away').hidden = !away;
  if (away) { $('awayTxt').textContent = `You’re ${fmtM(dist(ll, START.center))} from the 4 Vallées`; setTimeout(() => ($('away').hidden = true), 6000); }   // say it once, then get out of the way
}
const fixTime = p => { const a = Date.now() - p.timestamp; return !p.sim && a >= 0 && a < 12 * 3600e3 ? p.timestamp : Date.now(); };   // when the phone really measured it
function onPos(p) {
  if (simOn && !p.sim) { realFix = p; return; }   // while simulating, real GPS waits (and isn't overwritten)
  if (!p.sim) { trackStats(p.coords); recordTrack(p.coords); updateAway([p.coords.longitude, p.coords.latitude]); checkHeadBack(); }
  updateSpeed(p.coords);
  const first = !myPos;
  myPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, alt: p.coords.altitude, spd: p.coords.speed, heading: p.coords.heading, t: fixTime(p) };
  if (route) navTick();
  if (!meMarker) {
    const el = document.createElement('div'); el.className = 'fm me';
    el.innerHTML = '<div class="b"></div><div class="n">Me</div>';
    el.addEventListener('click', ev => { ev.stopPropagation(); showMe(); });
    meMarker = new maplibregl.Marker({ element: el, anchor: 'top' }).setLngLat([myPos.lon, myPos.lat]).addTo(map);
    styleMe();
  } else meMarker.setLngLat([myPos.lon, myPos.lat]);
  paintBeam();
  if (first && $('btnMe').dataset.want) flyTo([myPos.lon, myPos.lat], Math.max(map.getZoom(), 14.5), true);
  else if (follow && !map.isMoving()) followTo(drawPos());
  if (!p.sim) { sosTrack(); hazardNear(); paceTick(p.coords); }
  if (!p.sim) maybePublish();   // a simulation is never sent to friends
}
async function followTo(ll) {   // gentle pan instead of a full fly-to on every GPS update
  const e = await groundAt(ll);
  const turn = navOn && heading != null && (myPos.spd || 0) > 2 ? { bearing: heading } : {};   // heading-up while navigating, like Waze
  map.easeTo(Object.assign({ center: ll, duration: simOn ? 1000 : 900, easing: t => t }, navOn ? { offset: navOffset() } : {}, turn, wantPitch != null ? { pitch: wantPitch } : {}, e != null ? { elevation: e } : {}));
}
function styleMe() {
  if (!meMarker) return;
  const el = meMarker.getElement(), b = el.querySelector('.b'), named = !!me.name;
  b.textContent = named ? me.emoji : ''; b.classList.toggle('emo', named);
  b.style.borderColor = named ? me.color : ''; el.querySelector('.n').hidden = !named;
}
$('btnMe').onclick = () => {
  $('btnMe').dataset.want = '1'; compassOn();   // iPhone asks once for the compass – it must come from a tap
  if (!myPos) { startGeo(); status('Finding you…', 4000); return; }
  follow = !follow; $('btnMe').classList.toggle('on', follow);
  if (navOn && follow) navView(); else flyTo([myPos.lon, myPos.lat], Math.max(map.getZoom(), 14.5), true);
};
function lookAway() { if (!follow && !navOn) return; follow = false; $('btnMe').classList.remove('on'); clearTimeout(backToMe);
  if (navOn) backToMe = setTimeout(() => { if (navOn && !sheet.classList.contains('open')) { follow = true; $('btnMe').classList.add('on'); navView(); } }, 12000); }
map.on('dragstart', lookAway);   // like Waze: look around, then it returns to you
// phones sometimes stop sending positions after the app was in the background – start again
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' || watchId == null) return;
  setTimeout(() => { if (watchId != null && myPos && Date.now() - myPos.t > 60000) { navigator.geolocation.clearWatch(watchId); watchId = null; startGeo(); } }, 8000); });
// ---------- Group: encrypted live locations with admin approval ----------
/* Encryption design (no server):
   - The invite link carries only a "lobby" code + the admin's public key. The lobby code only lets you send a join request.
   - The group key G (which encrypts locations) is created on the admin's device and is never in the link.
   - Every user creates their own ECDH key pair. On approval, the admin encrypts G for that user's key only.
   - A 4-digit verification code (derived from the requester's key) prevents impersonation.
   - Removing a member = a new group key sent only to those who remain. */
const me = store.get('me', null) || { id: rid(), name: '', color: COLORS[Math.floor(Math.random() * COLORS.length)] };
if (!me.emoji) me.emoji = EMOJIS[Math.floor(Math.random() * 12)];
const okEmoji = e => typeof e === 'string' && /^[^\x00-\x7F]{1,16}$/.test(e);
const okColor = c => /^#[0-9a-f]{6}$/i.test(c) ? c : '#555555';
const okName = n => String(n || '?').slice(0, 24);
function rid() { return [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 10); }

let grp = store.get('grp', null);      // {lobby, adminPub, role, status, myPriv, myPub, adminPriv?, G?, epoch?}
let adm = store.get('adm', null);      // admin state: {adminId, G, epoch, members:{id:{name,emoji,color,pub}}, removed:[], denied:[]}
let sharing = store.get('sharing', false);
const friends = new Map();             // id -> last location + marker
const pending = new Map();             // (admin) pending join requests
let roster = null;                     // {epoch, members:{id:{...}}}
let clients = [], lastPub = null, hbTimer = null, wakeLock = null;
const K = {};                          // active keys: lobby, grant, G, admin, base

// ---- crypto helpers ----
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
const unsent = new Map();              // important messages waiting for signal (SOS, meet-ups, hazards)
function pubSure(topic, payload) { const ok = pub(topic, payload); if (ok) unsent.delete(topic); else unsent.set(topic, payload); return ok; }
const clearTopic = t => { unsent.delete(t); return pub(t, new Uint8Array(0)); };

function onConnected() {
  if (!grp) return;
  if (grp.role === 'member' && grp.status === 'pending') publishRequest();
  if (grp.role === 'admin' && adm) { publishAdmin(); publishRoster(); }
  if (sharing && myPos && approved()) publishLoc(true);
  if (approved() && unsent.size) { const n = unsent.size; for (const [t, p] of [...unsent]) pubSure(t, p); if (n && !unsent.size) { if (typeof mySos !== 'undefined' && mySos) status('Back online – your alert was sent to your group', 5000); else status('Back online – your message was sent to the group', 3000); } }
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
    if (r && r.epoch === K.epoch && r.members && (!roster || r.t >= (roster.t || 0))) { roster = r; refreshFriends(); updateCount(); if (typeof retryPrivate === 'function') retryPrivate(); }
    return;
  }
  if (kind === 'h' && K.G) return onHazard(id, empty ? null : await unseal(K.G, payload).catch(() => null));
  if ((kind === 's' || kind === 'p') && typeof onGroupExtra === 'function') {
    if (!K.G) return;
    return onGroupExtra(kind, id, empty ? null : await unseal(K.G, payload).catch(() => null));
  }
  if (kind === 'l' && id !== me.id) {
    if (empty) { removeFriend(id); return; }
    if (!K.G) return;
    const m = await unseal(K.G, payload).catch(() => null);
    if (!m || m.id !== id || m.epoch !== K.epoch || typeof m.lat !== 'number' || typeof m.lon !== 'number') return;
    const old = friends.get(id);
    if (old && old.t >= m.t) return;
    if (Date.now() - m.t > GONE_HOURS * 3600e3) return;
    const f = Object.assign(old || {}, { id, name: okName(m.name), emoji: okEmoji(m.emoji) ? m.emoji : '', color: okColor(m.color), sport: typeof okSport === 'function' ? okSport(m.sport) : '', ms: typeof okStatus === 'function' ? okStatus(m.ms) : null, lat: m.lat, lon: m.lon, alt: m.alt, acc: m.acc, ft: Math.min(+m.ft || m.t, m.t), t: m.t, spd: m.spd,
      st: m.st && m.st.day === todayKey() ? { max: +m.st.max || 0, desc: +m.st.desc || 0, dist: +m.st.dist || 0 } : null });
    friends.set(id, f);
    refreshFriends();
  }
}

// ---- requester side ----
async function publishRequest() {
  const msg = { id: me.id, name: me.name, emoji: me.emoji, color: me.color, pub: grp.myPub, t: Date.now() };
  pub(K.base + '/r/' + me.id, await seal(K.lobby, msg));
}
async function onGrant(payload) {
  const g = await unseal(K.grant, payload).catch(() => null);   // only the real admin can encrypt this way
  if (!g) return;
  if (g.denied) {
    if (grp.status !== 'denied') { grp.status = 'denied'; delete grp.G; store.set('grp', grp); K.G = null; clearAllFriends(); status('The admin declined your request', 5000); if (sheetOpenFor('group')) groupSheet(); updateCount(); }
    return;
  }
  if (typeof g.G !== 'string' || typeof g.epoch !== 'number') return;
  if (grp.status === 'approved' && grp.epoch >= g.epoch && grp.G === g.G) return;
  const first = grp.status !== 'approved';
  grp.status = 'approved'; grp.G = g.G; grp.epoch = g.epoch; store.set('grp', grp);
  K.G = await aesFrom(unb64u(g.G)); K.epoch = g.epoch;
  clearAllFriends(); roster = null;
  for (const c of live()) { c.unsubscribe(K.base + '/#'); c.subscribe(K.base + '/#'); }   // re-receive retained messages with the new key
  if (first) { status('You’re in! 🎉 You’re now on the map', 4000); setSharing(true); }
  else if (sharing) publishLoc(true);
  if (sheetOpenFor('group')) groupSheet();
  updateCount();
}

// ---- admin side ----
async function onRequest(id, r) {
  if (!adm || id === adm.adminId) return;
  if (!r) { pending.delete(id); updateCount(); return; }
  if (r.id !== id || typeof r.pub !== 'string' || r.pub.length < 80) return;
  if (adm.members[id] || adm.removed.includes(id) || adm.denied.includes(id)) return;
  const was = pending.has(id);
  pending.set(id, { id, name: okName(r.name), emoji: okEmoji(r.emoji) ? r.emoji : '', color: okColor(r.color), pub: r.pub, code: await verifyCode(r.pub), t: r.t || Date.now() });
  updateCount();
  if (!was) status(`${okName(r.name)} wants to join · tap Friends`, 5000);
  if (sheetOpenFor('group')) groupSheet();
}
async function grantTo(id, pubB64) {
  const k = await pairKey(grp.adminPriv, pubB64, 'grant');
  pub(K.base + '/g/' + id, await seal(k, { G: adm.G, epoch: adm.epoch, t: Date.now() }));
}
async function approve(id) {
  const p = pending.get(id); if (!p) return;
  if (!live().length) { status('No internet connection right now. Try again in a moment.', 3000); return; }
  adm.members[id] = { name: p.name, emoji: p.emoji, color: p.color, pub: p.pub };
  pending.delete(id); saveAdm();
  await grantTo(id, p.pub);
  clearTopic(K.base + '/r/' + id);
  await publishRoster(); await publishAdmin();
  status(`${p.emoji || ''} ${p.name} approved ✓`, 2500);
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
  if (!live().length) { status('No internet connection right now. Try again in a moment.', 3000); return; }
  const gone = adm.members[id];
  delete adm.members[id]; adm.removed.push(id);
  // new group key – a removed member can no longer decrypt
  adm.G = randB64(32); adm.epoch += 1; saveAdm();
  K.G = await aesFrom(unb64u(adm.G)); K.epoch = adm.epoch;
  const k = await pairKey(grp.adminPriv, gone.pub, 'grant');
  pub(K.base + '/g/' + id, await seal(k, { denied: true, t: Date.now() }));
  clearTopic(K.base + '/l/' + id); clearTopic(K.base + '/h/' + id);
  for (const [mid, m] of Object.entries(adm.members)) if (mid !== adm.adminId) await grantTo(mid, m.pub);
  await publishRoster(); await publishAdmin();
  removeFriend(id);
  for (const f of friends.values()) { f.t = 0; }   // old locations (previous key) are replaced as new ones arrive
  if (sharing && myPos) publishLoc(true);
  status(`${gone.name} was removed and the group key was replaced`, 3000);
  groupSheet();
}
async function publishRoster() {
  if (!adm || !K.G) return;
  const members = {};
  for (const [id, m] of Object.entries(adm.members)) members[id] = { name: m.name, emoji: m.emoji, color: m.color, pub: m.pub };   // public keys let friends encrypt to one person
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
  status('Admin access restored ✓', 3000);
  if (sheetOpenFor('group')) groupSheet();
}
function backupCode() { return 'V4M1.' + grp.lobby + '.' + b64u(enc.encode(JSON.stringify({ d: grp.adminPriv.d, x: grp.adminPriv.x, y: grp.adminPriv.y }))); }
function parseBackup(s) {
  const m = (s || '').trim().match(/^V4M1\.([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try { const k = JSON.parse(dec.decode(unb64u(m[2]))); if (!k.d || !k.x || !k.y) return null;
    return { lobby: m[1], jwk: { kty: 'EC', crv: 'P-256', d: k.d, x: k.x, y: k.y, ext: true } }; } catch { return null; }
}

// ---- create / join / restore / leave ----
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
  status('Looking for your group…', 6000);
}
function leaveGroup() {
  if (grp && live().length) {
    clearTopic(K.base + '/l/' + me.id); clearTopic(K.base + '/h/' + me.id);
    if (grp.role === 'member') clearTopic(K.base + '/r/' + me.id);
    if (grp.role === 'admin' && adm) {   // closing the group: wipe everything retained on the brokers
      clearTopic(K.base + '/a'); clearTopic(K.base + '/m');
      for (const id of Object.keys(adm.members)) { clearTopic(K.base + '/g/' + id); clearTopic(K.base + '/l/' + id); clearTopic(K.base + '/h/' + id); }
      for (const id of pending.keys()) clearTopic(K.base + '/r/' + id);
    }
  }
  setTimeout(() => {
    disconnect(); clearAllFriends(); pending.clear(); roster = null;
    grp = null; adm = null; store.set('grp', null); store.set('adm', null);
    sharing = false; store.set('sharing', false); for (const k in K) delete K[k];
    updateNet(); updateCount(); forgetHaz(); closeSheet();
  }, 400);
}

// ---- location publishing ----
function maybePublish() {
  if (!sharing || !myPos || !approved()) return;
  const moved = lastPub ? dist([lastPub.lon, lastPub.lat], [myPos.lon, myPos.lat]) : Infinity;
  const dt = lastPub ? Date.now() - lastPub.t : Infinity;
  if (dt > PUB_MIN_MS && (moved > PUB_MIN_M || dt > HEARTBEAT_MS)) publishLoc();
}
async function publishLoc(force) {
  if (simOn) return;   // a simulated position is never sent
  if (!myPos || !approved() || !live().length) return;
  if (!force && lastPub && Date.now() - lastPub.t < PUB_MIN_MS) return;
  const msg = { id: me.id, epoch: K.epoch, name: me.name || 'No name', color: me.color, emoji: me.emoji, sport: me.sport, ms: typeof myStatus === 'function' ? myStatus() : null, lat: +myPos.lat.toFixed(6), lon: +myPos.lon.toFixed(6), alt: myPos.alt ? Math.round(myPos.alt) : null, acc: Math.round(myPos.acc || 0), spd: myPos.spd != null ? Math.round(myPos.spd * 3.6) : null, st: { max: stats.max, desc: Math.round(stats.desc), dist: Math.round(stats.dist), day: stats.day }, ft: myPos.t, t: Date.now() };
  if (pub(K.base + '/l/' + me.id, await seal(K.G, msg))) lastPub = { lat: myPos.lat, lon: myPos.lon, t: msg.t };
}
function setSharing(on) {
  sharing = on; store.set('sharing', on);
  if (on) { startGeo(); if (myPos) publishLoc(true); }
  else if (grp && K.base) clearTopic(K.base + '/l/' + me.id);
}

// ---------- my track (today's route) ----------
// one saved route per day (key fv4_track_YYYY-MM-DD), so earlier days can be replayed
const trackKey = d => 'track_' + d;
let track = store.get(trackKey(todayKey()), null) || { day: todayKey(), pts: [] };
let viewDay = todayKey();
const viewed = () => viewDay === track.day ? track : (store.get(trackKey(viewDay), null) || { day: viewDay, pts: [] });
function savedDays() {
  const out = new Set([todayKey()]);
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), m = k && k.match(/^fv4_(?:track|stats)_(\d{4}-\d{2}-\d{2})$/); if (m) out.add(m[1]); } } catch {}
  return [...out].sort().reverse();
}
let trackCut = false;   // measuring was stopped and started: no line across the pause
let trackOn = store.get('trackOn', true), trackSaved = 0, trackDirty = false;
function recordTrack(c) {
  if (!measuring()) return;
  if (track.day !== todayKey()) { store.set(trackKey(track.day), track); track = { day: todayKey(), pts: [] }; if (viewDay !== todayKey()) viewDay = viewDay; }
  if (c.accuracy > 30) return;
  const ll = [+c.longitude.toFixed(6), +c.latitude.toFixed(6)], t = Date.now(), last = track.pts[track.pts.length - 1];
  if (last && !trackCut) {
    const d = dist([last[0], last[1]], ll), dt = (t - last[2]) / 1000;
    if (d < Math.max(10, c.accuracy * 0.5)) return;            // ignore GPS jitter while standing
    const v = dt > 0 ? d / dt * 3.6 : 0; if (v > 140) return;   // ignore jumps
    track.pts.push([ll[0], ll[1], t, Math.round(v)]);
  } else { track.pts.push(last ? [ll[0], ll[1], t, 0, 1] : [ll[0], ll[1], t, 0]); trackCut = false; }
  if (track.pts.length > 8000) track.pts.splice(0, track.pts.length - 8000);
  trackDirty = true;
  if (t - trackSaved > 15000) { saveTrack(); trackSaved = t; }
  if (viewDay === track.day) drawTrack();
}
function saveTrack() {
  try { localStorage.setItem('fv4_' + trackKey(track.day), JSON.stringify(track)); trackDirty = false; }
  catch { // storage full – drop the oldest saved day and try again
    const old = savedDays().filter(d => d !== track.day).pop();
    if (old) { try { localStorage.removeItem('fv4_' + trackKey(old)); localStorage.setItem('fv4_' + trackKey(track.day), JSON.stringify(track)); } catch {} }
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && trackDirty) saveTrack(); });
function trackGeo() {
  const f = [], p = viewed().pts;
  for (let i = 1; i < p.length; i++) {
    if (p[i][4] || p[i][2] - p[i - 1][2] > 10 * 60000) continue;          // gap (app was closed) – don't draw a straight jump
    f.push({ type: 'Feature', properties: { v: p[i][3] }, geometry: { type: 'LineString', coordinates: [[p[i - 1][0], p[i - 1][1]], [p[i][0], p[i][1]]] } });
  }
  return { type: 'FeatureCollection', features: f };
}
let trackT = 0;
function drawTrack(force) {
  whenStyle(() => {
    if (!map.getSource('mytrack')) {
      map.addSource('mytrack', { type: 'geojson', data: trackGeo() });
      map.addLayer({ id: 'mytrack-case', type: 'line', source: 'mytrack', layout: { 'line-cap': 'round', 'line-join': 'round', visibility: trackOn ? 'visible' : 'none' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 4, 16, 9] } }, underIcons());
      map.addLayer({ id: 'mytrack', type: 'line', source: 'mytrack', layout: { 'line-cap': 'round', 'line-join': 'round', visibility: trackOn ? 'visible' : 'none' },
        paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.2, 16, 5.5],
          'line-color': ['interpolate', ['linear'], ['get', 'v'], 0, '#7c3aed', 15, '#2563eb', 35, '#06b6d4', 55, '#f59e0b', 75, '#ef4444'] } }, underIcons());
      return;
    }
    const now = Date.now(); if (!force && now - trackT < 4000) return; trackT = now;
    map.getSource('mytrack').setData(trackGeo());
  });
}
function setTrackOn(on) {
  trackOn = on; store.set('trackOn', on);
  whenStyle(() => { for (const id of ['mytrack-case', 'mytrack']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); });
}
function showTrack() {
  setTrackOn(true); drawTrack(true);
  const pts = viewed().pts;
  if (pts.length < 2) { status(viewDay === todayKey() ? 'No route yet today – press Start in My day.' : 'No route saved for that day.', 4000); return; }
  const b = new maplibregl.LngLatBounds(); for (const p of pts) b.extend([p[0], p[1]]);
  closeSheet(); fitView(b, 15);
}
const dayLabel = d => d === todayKey() ? 'Today' : new Date(d + 'T12:00').toLocaleDateString(LOC, { weekday: 'short', day: 'numeric', month: 'short' });
const dayPicker = () => { const ds = savedDays(); return ds.length < 2 ? '' : `<div class="seg" id="daySel" style="overflow-x:auto;flex-wrap:nowrap">${ds.map(d => `<button data-day="${d}" class="${d === viewDay ? 'sel' : ''}" style="white-space:nowrap;flex:0 0 auto;padding:0 14px">${dayLabel(d)}</button>`).join('')}</div>`; };
const trackSection = () => {
  const P = viewed().pts, n = P.length, first = n ? new Date(P[0][2]) : null, lastT = n ? new Date(P[n - 1][2]) : null;
  const hm = d => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `<h3>${viewDay === todayKey() ? 'My route today' : 'My route · ' + dayLabel(viewDay)}</h3>
  <label class="tog"><span><b>Show my route on the map</b><div class="sub note" style="margin:0">${n > 1 ? `${hm(first)}–${hm(lastT)} · colour = speed` : viewDay === todayKey() ? 'Drawn while you’re measuring' : 'No route saved'}</div></span><input type="checkbox" id="tTrack" ${trackOn ? 'checked' : ''}></label>
  <div class="row" style="gap:6px;font-size:12px;color:var(--muted)"><span>slow</span><span style="flex:1;height:6px;border-radius:3px;background:linear-gradient(${document.documentElement.dir === 'rtl' ? 270 : 90}deg,#7c3aed,#2563eb,#06b6d4,#f59e0b,#ef4444)"></span><span>75+ km/h</span></div>
  <div class="btns"><button class="btn brand" id="bTrack">See this route on the map</button></div>
  <div class="btns"><button class="btn alt" id="bShareDay">📤 Share my day</button></div>`;
};
function bindTrackSection() {
  if ($('daySel')) $('daySel').onclick = e => { const b = e.target.closest('[data-day]'); if (!b) return; viewDay = b.dataset.day; drawTrack(true); closeSheet(); showMe(); };
  if ($('tTrack')) $('tTrack').onchange = e => setTrackOn(e.target.checked);
  if ($('bTrack')) $('bTrack').onclick = showTrack;
  if ($('bShareDay')) $('bShareDay').onclick = () => shareDay($('bShareDay'));
}
drawTrack(true);
// ---------- weather (Open-Meteo, no key) ----------
const WX_LEVELS = [['Village', 1400], ['Mid-mountain', 2200], ['Summits', 3000]];
const WX_CODE = c => c === 0 ? ['☀️', 'Clear'] : c <= 2 ? ['🌤️', 'Partly cloudy'] : c === 3 ? ['☁️', 'Overcast'] : c <= 48 ? ['🌫️', 'Fog'] :
  c <= 57 ? ['🌦️', 'Drizzle'] : c <= 67 ? ['🌧️', 'Rain'] : c <= 77 ? ['🌨️', 'Snow'] : c <= 82 ? ['🌦️', 'Showers'] : c <= 86 ? ['🌨️', 'Snow showers'] : ['⛈️', 'Thunderstorm'];
let wx = store.get('wx', null), wxBusy = null;
async function loadWx(force) {
  if (!force && wx && Date.now() - wx.t < 30 * 60000) return wx;
  if (wxBusy) return wxBusy;
  wxBusy = (async () => {
    try {
      const q = WX_LEVELS.map(([, el]) => fetch(`https://api.open-meteo.com/v1/forecast?latitude=46.13&longitude=7.29&elevation=${el}` +
        '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m' +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_speed_10m_max,sunshine_duration' +
        '&hourly=freezing_level_height,snowfall&timezone=Europe%2FZurich&past_days=1&forecast_days=6').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }));
      wx = { t: Date.now(), lv: await Promise.all(q) }; store.set('wx', wx);
    } catch (e) { console.warn('weather', e); }
    wxBusy = null; paintWxBtn(); return wx;
  })();
  return wxBusy;
}
function paintWxBtn() {
  const b = $('btnWx'); if (!b || !wx) return;
  const c = wx.lv[1].current; b.innerHTML = `<span class="wxi">${WX_CODE(c.weather_code)[0]}</span><span>${Math.round(c.temperature_2m)}°</span>`; b.dataset.tag = 'wx';
}
const dayName = (d, i) => i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(d + 'T12:00').toLocaleDateString(LOC, { weekday: 'short', day: 'numeric' });
async function showWx() {
  if (sheetOpenFor('wx')) return closeSheet();
  openSheet('Weather', wx ? '' : '<p class="note">Loading forecast…</p>', '4 Vallées', 'wx');
  await loadWx(); if (!sheetOpenFor('wx')) return;
  if (!wx) { $('sheetBody').innerHTML = '<p class="empty">No forecast right now – check your connection.</p>' + avaHtml() + webcamHtml(); refreshAvaBox(); return; }
  const [vil, mid, top] = wx.lv, h = mid.hourly, now = Date.now();
  let fz = null; if (h && h.time) { const i = h.time.findIndex(t => new Date(t).getTime() > now); fz = h.freezing_level_height[Math.max(0, i - 1)]; }
  // daily arrays start with yesterday (past_days=1)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' });
  const d0 = Math.max(0, mid.daily.time.indexOf(today));
  const snowBetween = (lv, a, b) => { const H = lv.hourly; let t = 0; H.time.forEach((x, i) => { const ms = new Date(x).getTime(); if (ms >= a && ms < b) t += H.snowfall[i] || 0; }); return t; };
  const midnight = new Date(today + 'T00:00').getTime();
  const nightA = midnight - 8 * 3600000, nightB = midnight + 8 * 3600000;   // 16:00 yesterday → 08:00 today
  const cm = v => v < 0.5 ? 'None' : Math.round(v) + ' cm';
  const snowTiles = [
    ['Last night', cm(snowBetween(mid, nightA, nightB)), `summits ${cm(snowBetween(top, nightA, nightB))} · 16:00–08:00`],
    ['Today', cm(mid.daily.snowfall_sum[d0] || 0), `summits ${cm(top.daily.snowfall_sum[d0] || 0)}`],
    ['Tomorrow', cm(mid.daily.snowfall_sum[d0 + 1] || 0), `summits ${cm(top.daily.snowfall_sum[d0 + 1] || 0)}`],
    ['Sun today', (mid.daily.sunshine_duration[d0] / 3600).toFixed(1) + ' h', WX_CODE(mid.daily.weather_code[d0])[1]]
  ];
  const cur = WX_LEVELS.map(([n, el], k) => { const c = wx.lv[k].current; return [n + ' · ' + nf(el) + ' m', `${WX_CODE(c.weather_code)[0]} ${Math.round(c.temperature_2m)}°`, `feels ${Math.round(c.apparent_temperature)}° · wind ${Math.round(c.wind_speed_10m)} km/h`]; });
  const days = mid.daily.time.slice(d0).map((d, j) => { const i = j + d0;
    const [ic, txt] = WX_CODE(mid.daily.weather_code[i]), sn = mid.daily.snowfall_sum[i], sun = mid.daily.sunshine_duration[i] / 3600;
    return `<div class="row" style="align-items:center"><span style="width:76px"><b>${dayName(d, j)}</b></span><span style="font-size:22px;width:34px">${ic}</span>
      <span class="grow"><b>${Math.round(top.daily.temperature_2m_max[i])}° / ${Math.round(vil.daily.temperature_2m_max[i])}°</b><div class="sub">${esc(txt)}${sn >= 0.5 ? ' · ❄️ ' + Math.round(sn) + ' cm new snow' : ''} · ☀️ ${sun.toFixed(sun < 10 ? 1 : 0)} h · wind ${Math.round(mid.daily.wind_speed_10m_max[i])} km/h</div></span></div>`;
  }).join('');
  $('sheetBody').innerHTML = avaHtml() + '<h3>Fresh snow · mid-mountain 2,200 m</h3>' + statTiles(snowTiles) + '<h3>Right now</h3>' + statTiles(cur) + (fz != null ? kv([['Freezing level now', nf(Math.round(fz / 50) * 50) + ' m']]) : '') +
    '<h3>Next days</h3><p class="note" style="margin-top:-4px">Max temperature: summits (3,000 m) / village (1,400 m). Snow, sun and wind for mid-mountain (2,200 m).</p>' + days +
    `<p class="note">Forecast: Open-Meteo (weather models, not the resort’s own report) · updated ${ago(wx.t)}. Wind gusts on the summits can close lifts.</p>` + webcamHtml();
  refreshAvaBox();
}
$('btnWx').onclick = showWx;
paintWxBtn(); loadWx();
setInterval(() => { if (document.visibilityState === 'visible') loadWx(); }, 30 * 60000);
// ---------- navigation: route over runs and lifts ----------
// Graph: run segments go downhill (direction checked against the elevation model), lifts go up,
// short links (≤ 60 m) join runs to each other and to lift stations.
const NAV_LEVELS = { easy: ['novice', 'easy'], intermediate: ['novice', 'easy', 'intermediate'], all: ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride', 'extreme'] };
const NAV_LIFTS = new Set(['cable_car', 'gondola', 'mixed_lift', 'chair_lift', 'drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet', 'funicular']);
let navLevel = store.get('navLevel', 'intermediate'), G = null, Gbusy = null, route = null;
function cellKey(x, y) { return Math.floor(x / 0.0004) + ':' + Math.floor(y / 0.0003); }
async function buildGraph() {
  if (G) return G; if (Gbusy) return Gbusy;
  Gbusy = (async () => {
    const nodes = [], cells = new Map(), adj = [];
    const nodeAt = (p, snap = 12) => {
      const cx = Math.floor(p[0] / 0.0004), cy = Math.floor(p[1] / 0.0003);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const id of cells.get((cx + dx) + ':' + (cy + dy)) || []) if (dist(nodes[id], p) <= snap) return id;
      const id = nodes.length; nodes.push(p); adj.push([]); const k = cx + ':' + cy; (cells.get(k) || cells.set(k, []).get(k)).push(id); return id;
    };
    const near = (p, r) => { const out = [], cx = Math.floor(p[0] / 0.0004), cy = Math.floor(p[1] / 0.0003), n = Math.ceil(r / 25);
      for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) for (const id of cells.get((cx + dx) + ':' + (cy + dy)) || []) { const d = dist(nodes[id], p); if (d <= r) out.push([id, d]); } return out; };
    const edge = (a, b, e) => { if (a !== b) adj[a].push(Object.assign({ to: b }, e)); };
    const runs = [], lifts = [];
    for (const [fid, f] of DB.byId) {
      const t = f.tags;
      if (f.kind === 'piste' && !f.area && (t['piste:type'] === 'downhill' || t['piste:type'] === 'connection')) runs.push([fid, f]);
      else if (f.kind === 'lift' && NAV_LIFTS.has(f.ltype) && t.access !== 'private' && t.usage !== 'goods') lifts.push([fid, f]);
    }
    // direction of each run from the elevation model (OSM usually draws runs downhill, but not always)
    const ends = await Promise.all(runs.map(([, f]) => Promise.all([elevAt(f.coords[0]), elevAt(f.coords[f.coords.length - 1])])));
    const flipped = [];
    runs.forEach(([fid, f], i) => {
      const [ea, eb] = ends[i], c = f.coords, t = f.tags, diff = t['piste:difficulty'] || '';
      // unknown elevation (offline): trust the OSM drawing direction, which is downhill by convention
      const drop = ea != null && eb != null ? ea - eb : null, L0 = lineLen(c) || 1;
      // really flat only if the slope is (nearly) flat – a short but steep piece is still one-way
      const flat = t['piste:type'] === 'connection' || (drop != null && Math.abs(drop) < 12 && Math.abs(drop) / L0 < 0.025);
      const rev = !flat && drop != null && drop < -5;
      if (rev !== !!f.rev) { f.rev = rev; flipped.push(fid); }
      const ids = c.map(p => nodeAt(p));
      for (let k = 1; k < ids.length; k++) {
        const len = dist(c[k - 1], c[k]), e = { fid, kind: 'run', diff, len };
        if (f.stairs) { edge(ids[k - 1], ids[k], { kind: 'walk', len }); edge(ids[k], ids[k - 1], { kind: 'walk', len }); continue; }
        if (flat) { edge(ids[k - 1], ids[k], e); edge(ids[k], ids[k - 1], Object.assign({ back: 1 }, e)); }   // skating back is possible, but slow
        else if (rev) edge(ids[k], ids[k - 1], e); else edge(ids[k - 1], ids[k], e);
      }
    });
    const liftEnds = [];
    const tops = await Promise.all(lifts.map(([, f]) => Promise.all([elevAt(f.coords[0]), elevAt(f.coords[f.coords.length - 1])])));
    for (const [i, [fid, f]] of lifts.entries()) {   // OSM draws lifts bottom → top; the few drawn the other way are turned round
      const [ea, eb] = tops[i], cs = ea != null && eb != null && eb < ea - 10 ? f.coords.slice().reverse() : f.coords;
      const a = nodeAt(cs[0], 3), b = nodeAt(cs[cs.length - 1], 3);
      const len = lineLen(f.coords), mid = cs.slice(1, -1); edge(a, b, { fid, kind: 'lift', len, mid });   // mid: lifts with a bend are followed along the cable
      liftEnds.push(a, b);
      // closed cabins can usually be ridden down too (used only when no run leads there)
      if (/^(cable_car|gondola|mixed_lift|funicular)$/.test(f.ltype)) edge(b, a, { fid, kind: 'lift', len, down: 1, mid: mid.slice().reverse() });
    }
    // short walk / skate links: lift stations ↔ runs, and loose run ends ↔ nearby runs
    const link = (id, r) => { for (const [j, d] of near(nodes[id], r)) if (j !== id && d > 0) { edge(id, j, { kind: 'walk', len: d }); edge(j, id, { kind: 'walk', len: d }); } };
    for (const id of liftEnds) link(id, 60);
    for (let id = 0; id < nodes.length; id++) if (adj[id].length <= 1) link(id, 30);
    G = { nodes, adj, near }; if (flipped.length) showDirections(flipped); return G;
  })().finally(() => { Gbusy = null; });
  return Gbusy;
}
const SPEED = { novice: 5, easy: 7, intermediate: 8, advanced: 7, expert: 6, freeride: 5, extreme: 4 };
function edgeCost(e) {
  if (e.kind === 'walk') return (e.len / 1.2 + 5) * (me.sport === 'snowboard' ? 2 : 1);
  if (e.fid && isClosed(e.fid)) return Infinity;   // closed today (official status)
  if (e.kind === 'lift') { const f = DB.byId.get(e.fid), L = LIFT[f.ltype];
    const drag = /^(drag_lift|t-bar|j-bar|platter|rope_tow)$/.test(f.ltype) && (me.sport === 'snowboard' || me.sport === 'snowbike') ? 3 : 1;   // boarders and snowbikes: avoid drag lifts when possible
    return (e.len / ((L && L.speed) || 4) + (e.down ? 900 : 150)) * drag; }   // + typical wait
  if (e.diff && !NAV_LEVELS[navLevel].includes(e.diff)) return Infinity;
  return e.len / (SPEED[e.diff] || 6) * (e.diff ? 1 : 1.4) * (e.back ? 4 : 1);
}
function dijkstraAll(starts, goalCost, stopAt = Infinity) {
  const { adj } = G, distTo = new Map(), prev = new Map(), heap = [];
  const push = (c, n) => { heap.push([c, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (const [id, c] of starts) if (!(distTo.get(id) <= c)) { distTo.set(id, c); push(c, id); }
  let best = null, bestC = Infinity;
  while (heap.length) {
    const [c, n] = pop(); if (c > distTo.get(n)) continue; if (c >= Math.min(bestC, stopAt)) break;
    if (goalCost && goalCost.has(n) && c + goalCost.get(n) < bestC) { bestC = c + goalCost.get(n); best = n; }
    for (const e of adj[n]) { const w = edgeCost(e); if (!isFinite(w)) continue; const nc = c + w; if (nc < (distTo.get(e.to) ?? Infinity)) { distTo.set(e.to, nc); prev.set(e.to, [n, e]); push(nc, e.to); } }
  }
  return { distTo, prev, best };
}
// where a route can begin: first what is right next to you, then wider; climbing on foot to get there costs a lot
async function startsNear(ll) {
  const all = G.near(ll, 250), e0 = await elevAt(ll);
  const cost = await Promise.all(all.map(async ([id, d]) => { const e = e0 == null ? null : await elevAt(G.nodes[id]); return d / 1.2 + (e != null && e > e0 + 3 ? (e - e0) * 12 : 0); }));
  return [60, 130, 250].map(r => all.map(([id, d], i) => [id, cost[i], d]).filter(x => x[2] <= r).map(x => [x[0], x[1]])).filter((l, i, L) => l.length && (!i || l.length > L[i - 1].length));
}
// tries the closest starting points first; at every ring also with all run levels before giving up
function findPath(rings, goals) {
  for (const all of navLevel === 'all' ? [false] : [false, true]) for (const starts of rings) {
    const keep = navLevel; if (all) navLevel = 'all'; let r; try { r = dijkstraAll(starts, goals); } finally { navLevel = keep; }
    if (r.best != null) return Object.assign(r, { harder: all });
  }
  return null;
}
function pathTo(prev, n) { const path = []; while (prev.has(n)) { const [p, e] = prev.get(n); path.push([p, n, e]); n = p; } return path.reverse(); }
function dijkstra(starts, goals) { const r = dijkstraAll(starts, new Map(goals)); return r.best == null ? null : pathTo(r.prev, r.best); }
const cleanLiftName = n => n.replace(/^(TS[A-Z]*\d*(\/\d+)?|TC[A-Z]*\d*|TK[A-Z]*\d*|TM[A-Z]*\d*|TPH)\s+/i, '').replace(/\s*Telemixt?e?$/i, '').trim();
function stepsOf(path) {
  const steps = [];
  for (const [a, b, e] of path) {
    const f = e.fid ? DB.byId.get(e.fid) : null, t = f ? f.tags : {};
    const name = e.kind === 'run' ? (t['piste:name'] || t.name || '') : e.kind === 'lift' ? cleanLiftName(t.name || '') : '';
    const ref = e.kind === 'run' ? (t['piste:ref'] || t.ref || '') : '';
    const key = e.kind + '|' + (e.kind === 'lift' ? e.fid + (e.down ? 'd' : '') : name + '|' + ref + '|' + e.diff);
    const last = steps[steps.length - 1], pts = [...(e.mid || []), G.nodes[b]];
    if (last && last.key === key) { last.len += e.len; last.coords.push(...pts); continue; }
    steps.push({ key, kind: e.kind, fid: e.fid, diff: e.diff, down: e.down, name, ref, len: e.len, coords: [G.nodes[a], ...pts], ltype: f && f.ltype });
  }
  // fold short skate links and unnamed run scraps into their neighbours
  const out = [];
  for (const s of steps) {
    const tiny = (s.kind === 'walk' && s.len < 80) || (s.kind === 'run' && (s.len < 80 || (!s.name && !s.ref && s.len < 150)));
    const prev = out[out.length - 1];
    if (tiny && prev) { prev.coords.push(...s.coords.slice(1)); if (prev.kind === 'run' && s.kind === 'run') prev.len += s.len; continue; }
    if (tiny && !prev) { s.carry = true; }
    if (prev && prev.kind === 'run' && s.kind === 'run' && prev.key === s.key) { prev.len += s.len; prev.coords.push(...s.coords.slice(1)); continue; }
    out.push(s);
  }
  // a tiny first piece is merged into the step after it
  if (out.length > 1 && out[0].carry) { const [f0, f1] = out; f1.coords = f0.coords.concat(f1.coords.slice(1)); if (f0.kind === 'run' && f1.kind === 'run') f1.len += f0.len; out.shift(); }
  return out;
}
// a run without a name is described by where it leads
function addToward(steps, label) {
  steps.forEach((s, i) => {
    if (s.kind !== 'run' || s.name || s.ref) return;
    let j = i + 1; while (steps[j] && (steps[j].kind === 'walk' || (steps[j].kind === 'run' && !steps[j].name && !steps[j].ref))) j++;
    const n = steps[j];
    s.towardHe = n ? 'לכיוון ' + (n.kind === 'lift' ? (LIFT_THE[n.ltype] || 'המעלית') + (n.name ? ' ' + n.name : '') : n.name || 'מסלול מספר ' + n.ref) : label && label !== 'destination' ? 'לכיוון ' + tr(label) : '';
    s.toward = n ? (n.kind === 'lift' ? (/^(Les?|La) /.test(n.name || '') ? 'to ' : 'to the ') + (n.name ? n.name + ' ' : '') + (LIFT[n.ltype] || { name: 'lift' }).name.toLowerCase() : n.name ? 'towards ' + n.name : 'towards run ' + n.ref)
      : label && label !== 'destination' ? 'towards ' + label : '';
  });
  return steps;
}
const DIFF_TEXT = d => (DIFF[d] || DIFF_UNKNOWN);
// Hebrew needs its own sentences here, not word-by-word replacement
const LIFT_HE = { cable_car: 'רכבל', gondola: 'גונדולה', mixed_lift: 'רכבל', chair_lift: 'רכבל הכיסאות', drag_lift: 'מעלית הגרירה', 't-bar': 'מעלית הגרירה', 'j-bar': 'מעלית הגרירה', platter: 'מעלית הגרירה', rope_tow: 'חבל הגרירה', magic_carpet: 'מסוע השלג', funicular: 'פוניקולר' };
const LIFT_THE = { ...LIFT_HE, cable_car: 'הרכבל', gondola: 'הגונדולה', mixed_lift: 'הרכבל', funicular: 'הפוניקולר' };
const COLOR_HE = d => ({ novice: 'הכחול', easy: 'הכחול', intermediate: 'האדום', advanced: 'השחור', expert: 'השחור', freeride: 'הצהוב', extreme: 'הצהוב' }[d] || '');
const nameHe = s => s.name || (s.ref ? 'מספר ' + s.ref : s.towardHe || '');
function stepHtml(s, i) {
  if (HEB) {
    const d = DIFF_TEXT(s.diff), n = nameHe(s) ? ' ' + esc(nameHe(s)) : '', len = tr(fmtM(s.len));
    if (s.kind === 'lift') return `<span class="ico" style="background:#0b1b2e">${liftGlyph(s.ltype)}</span><span class="grow"><b>${s.down ? 'יורדים' : 'עולים'} ב${LIFT_HE[s.ltype] || 'מעלית'}${s.name ? ' <bdi>' + esc(s.name) + '</bdi>' : ''}</b><div class="sub">${s.down ? 'למטה' : 'למעלה'} · ${len}</div></span>`;
    if (s.kind === 'walk') return `<span class="ico" style="background:#7a8796">⛷</span><span class="grow"><b>מחליקים או הולכים לצד השני</b><div class="sub">${len}</div></span>`;
    return `<span class="ico" style="background:${d.color};color:#fff;font-weight:800">${s.ref ? esc(s.ref).slice(0, 3) : ''}</span><span class="grow"><b>גולשים במסלול${s.name ? '' : ' ' + COLOR_HE(s.diff)}${n ? ' <bdi>' + n.trim() + '</bdi>' : ''}</b><div class="sub">${tr(d.ch)}${s.name && s.ref ? ' · מס׳ ' + esc(s.ref) : ''} · ${len}</div></span>`;
  }
  if (s.kind === 'lift') { const L = LIFT[s.ltype] || { name: 'Lift' };
    return `<span class="ico" style="background:#0b1b2e">${liftGlyph(s.ltype)}</span><span class="grow"><b>${s.down ? 'Ride the' : 'Take the'} ${esc(L.name.toLowerCase())}${s.name ? ' ' + esc(s.name) : ''}${s.down ? ' down' : ''}</b><div class="sub">${s.down ? 'Ride it down' : 'Up'} · ${fmtM(s.len)}</div></span>`; }
  if (s.kind === 'walk') return `<span class="ico" style="background:#7a8796">⛷</span><span class="grow"><b>Skate / walk across</b><div class="sub">${fmtM(s.len)}</div></span>`;
  const d = DIFF_TEXT(s.diff), label = s.name ? '“' + esc(s.name) + '”' : s.ref ? 'run no. ' + esc(s.ref) : 'the ' + d.ch.toLowerCase() + ' run' + (s.toward ? ' ' + esc(s.toward) : '');
  return `<span class="ico" style="background:${d.color};color:#fff;font-weight:800">${s.ref ? esc(s.ref).slice(0, 3) : ''}</span><span class="grow"><b>Ski ${label}</b><div class="sub">${d.ch}${s.name && s.ref ? ' · no. ' + esc(s.ref) : ''} · ${fmtM(s.len)}</div></span>`;
}
function drawRoute() {
  whenStyle(() => {
    cabHotRoute = route && cabOn ? route.steps.filter(s => s.kind === 'lift' && cabs.has(s.fid)).map(s => s.fid) : []; cabRefresh();
    const fc = { type: 'FeatureCollection', features: route ? route.steps.map(s => ({ type: 'Feature', properties: { c: s.kind === 'lift' ? LIFT_COLOR : s.kind === 'walk' ? '#7a8796' : DIFF_TEXT(s.diff).color, l: cabHotRoute.includes(s.fid) ? 1 : 0 }, geometry: { type: 'LineString', coordinates: s.coords } })) : [] };
    if (!map.getSource('route')) {
      map.addSource('route', { type: 'geojson', data: fc });
      map.addLayer({ id: 'route-glow', type: 'line', source: 'route', filter: ['!=', ['get', 'l'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 7, 16, 16], 'line-opacity': 0.95 } }, underIcons());
      map.addLayer({ id: 'route', type: 'line', source: 'route', filter: ['!=', ['get', 'l'], 1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3.5, 16, 8] } }, underIcons());
    } else map.getSource('route').setData(fc);
  });
  $('navBar').hidden = !route; updateNavBar();
}
function updateNavBar(k, toNext) {
  document.body.classList.toggle('navigating', !!(route && navOn)); paleCheck();
  $('navTop').hidden = $('navThen').hidden = !(route && navOn);
  if (!route) return;
  if (k == null) {   // not navigating yet: show the first step, or the step nearest to us
    k = 0;
    if (myPos) { let best = Infinity; const me = [myPos.lon, myPos.lat]; route.steps.forEach((s, i) => { for (const p of s.coords) { const d = dist(p, me); if (d < best) { best = d; k = i; } } }); }
  }
  const s = navOn && toNext != null ? route.steps[k + 1] : route.steps[k], then = navOn && toNext != null ? route.steps[k + 2] : route.steps[k + 1];
  $('navVoice').textContent = voiceOn ? '🔊' : '🔇'; $('navVoice').hidden = !navOn;
  $('navFF').hidden = !simOn; $('navFF').textContent = '⏩ ' + simMul + '×';
  $('navX').textContent = navOn ? 'End' : '✕';
  const title = st => { if (!st) return ''; const t = document.createElement('div'); t.innerHTML = stepHtml(st); return t.querySelector('b').innerHTML; };
  if (navOn) {   // Waze-style: big instruction on top, arrival time below
    $('navIco').style.background = !s || s.kind === 'lift' ? '' : s.kind === 'walk' ? '#7a8796' : DIFF_TEXT(s.diff).color;
    $('navIco').innerHTML = s ? (s.kind === 'lift' ? liftGlyph(s.ltype) : s.kind === 'walk' ? '⛷' : '<svg class="i" viewBox="0 0 24 24"><path d="M6 4c0 5 10 5 10 10v5M11 15l5 5 5-5"/></svg>') : '🏁';
    const far = toNext != null && toNext > 30; $('navDist').innerHTML = s ? (far ? `<small>In</small> <span>${fmtM(Math.round(toNext / 10) * 10)}</span>` : 'Now') : 'Arriving';
    $('navInstr').innerHTML = s ? title(s) : esc(route.label);
    // on a lift the line says which lift this is, otherwise what comes after the next step. The name is a piece of its own, so a long one is cut at its end
    const cur = route.steps[k], onLift = far && cur && cur.kind === 'lift', st = onLift ? cur : then;
    $('navThen').hidden = !st; $('navThen').innerHTML = st ? `<span style="color:var(--muted)">${onLift ? 'Now' : 'Then'}</span><span>${title({ ...st, name: '', ref: st.name ? '' : st.ref, toward: '' })}</span>${st.name ? `<bdi class="nm" data-raw>${esc(st.name)}</bdi>` : ''}` : '';
    const [dur, at] = etaText(navHere).replace('≈ ', '').split(' · arrive ≈ ');
$('navTxt').innerHTML = `<span class="ln"><span class="eta">${at || ''}</span>${simOn ? ' <small>Simulation</small>' : ' <small>arrival</small>'}</span><span class="ln sub2">≈ ${dur}${simOn ? '' : ' · ' + esc(route.label)}</span>`;
  } else {
    $('navTxt').innerHTML = s ? `<small>Route ready · tap for steps</small><br><b>${title(s)}</b>` : `<b>${esc(route.label)}</b>`;
  }
}
function showRoute() {
  if (!route) return;
  openSheet('Route to ' + route.label, `${statTiles([['Time', etaText().split(' · ')[0], paceKnown() ? 'at your pace' : 'estimate'], ['Skiing', fmtM(route.ski)], ['Lifts', String(route.lifts)]])}
    ${route.late && route.late.length ? (route.late.every(x => x.close <= Date.now())
      ? `<div class="explain warn"><b>The lifts are closed now.</b> On this route they close between ${hm(new Date(Math.min(...route.late.map(x => +x.close))))} and ${hm(new Date(Math.max(...route.late.map(x => +x.close))))}. Fine for planning tomorrow.</div>`
      : `<div class="explain warn"><b>Closed by the time you get there:</b> ${route.late.slice(0, 3).map(x => `the ${esc(x.lift)} (closes ${hm(x.close)})`).join(', ')}${route.late.length > 3 ? ` and ${route.late.length - 3} more` : ''}. Pick another destination or leave earlier.</div>`) : ''}
    ${route.joinedLow ? `<div class="explain warn">The very top of this run can’t be reached on the open lifts and runs you chose. This route joins it further down.</div>` : ''}
    ${route.walk || (route.partial && route.partial <= 60) ? '' : route.partial ? `<div class="explain warn">No lift or run reaches this exact spot. This route takes you as close as possible – ${fmtM(route.partial)} away.</div>` : route.harder ? `<div class="explain warn">There’s no way using only the runs you chose, so this route includes harder runs (black or yellow).</div>` : ''}
    <button class="row" id="navFrom"><span class="grow"><div class="sub">From</div><b>${route.from ? esc(route.fromLabel || 'chosen spot') : 'My location'}</b></span><span class="sub">Change</span></button>
    ${route.from ? `<p class="note">Live guidance follows your GPS, so it starts from your own location. Choose “My location” above to use it.</p>`
      : `<div class="btns"><button class="btn brand" id="navGo"><svg class="i" viewBox="0 0 24 24"><path d="M3 11 21 3l-8 18-2-8z"/></svg>Start</button><button class="btn alt" id="navGoV">🔊 Start with voice</button></div>`}
    <p class="note" style="margin:10px 0 0">Try it from anywhere – fast-forward along the route:</p>
    <div class="btns"><button class="btn alt" id="navSim">▶ Simulate</button><button class="btn alt" id="navSimV">▶ Simulate with voice</button></div>
    ${levelSeg()}${route.steps.map((s, i) => `<button class="row" data-step="${i}">${stepHtml(s, i)}</button>`).join('')}${route.walk ? walkHtml(route) : ''}
    <p class="note">${statusFresh() ? 'Skips lifts and runs the resort marked closed this morning. Things can change during the day' : 'Couldn’t get today’s official status, so closed lifts or runs may be included'} – always follow the signs on the mountain.</p>
    <div class="btns"><button class="btn alt" id="navEnd">End route</button></div>`, 'Using ' + { easy: 'blue runs only', intermediate: 'blue and red runs', all: 'all runs' }[navLevel], 'route');
  $('sheetBody').querySelectorAll('[data-step]').forEach(b => b.onclick = () => { const s = route.steps[+b.dataset.step], bb = new maplibregl.LngLatBounds(); s.coords.forEach(p => bb.extend(p)); closeSheet(); fitView(bb, 15); });
  bindLevel(() => planRoute(route.target, route.label, route.from));
  if ($('navGo')) { $('navGo').onclick = () => startNav(false); $('navGoV').onclick = () => startNav(true); }
  $('navFrom').onclick = () => pickStart(route.target, route.label);
  $('navSim').onclick = () => simulate(false); $('navSimV').onclick = () => simulate(true);
  $('navEnd').onclick = () => { endNav(); closeSheet(); };
}
const levelSeg = () => `<div class="seg" id="navLvl">${[['easy', 'Blue only'], ['intermediate', 'Blue + red'], ['all', 'All runs']].map(([k, v]) => `<button data-lvl="${k}" class="${navLevel === k ? 'sel' : ''}">${v}</button>`).join('')}</div>`;
const bindLevel = again => { const el = $('navLvl'); if (el) el.onclick = e => { const b = e.target.closest('[data-lvl]'); if (!b) return; navLevel = b.dataset.lvl; store.set('navLevel', navLevel); again(); }; };
// goals: for a run, any point along it (the higher up, the better); otherwise everything within 200 m
const goalFrac = new Map();
async function goalsFor(target) {
  const G = await buildGraph(); goalFrac.clear();
  const m = new Map(), put = (id, c) => { if (!(m.get(id) <= c)) m.set(id, c); };
  if (target.end && !target.runFid) { for (const r of [45, 120]) if (!m.size) for (const [id, d] of G.near(target.ll, r)) put(id, d / 1.2 * 3); if (m.size) return m; }   // exactly this end, not just somewhere near it
  if (target.runFid && DB.byId.get(target.runFid)) {
    const line = chain(runGroup(target.runFid));
    const [ea, eb] = await Promise.all([elevAt(line[0]), elevAt(line[line.length - 1])]);
    const L = (ea != null && eb != null && eb > ea) ? line.slice().reverse() : line, n = L.length;
    L.forEach((p, i) => { for (const [id, d] of G.near(p, 25)) { put(id, d / 1.2 + (i / n) * (target.end === 'top' ? 9000 : 900)); if (!(goalFrac.get(id) <= i / n)) goalFrac.set(id, i / n); } });
  }
  if (!m.size) for (const [id, d] of G.near(target.ll, 200)) put(id, d / 1.2);
  return m;
}
// Not reachable on skis: the best place to end – quick to reach, a short walk from there, and not uphill if possible
async function closestEnd(starts, ll) {
  const all = dijkstraAll(starts, null), c = [];
  for (const [n, t] of all.distTo) { const d = dist(G.nodes[n], ll); if (d < 3000) c.push([t * 0.3 + d / 1.2 * 3, n, d]); }
  c.sort((x, y) => x[0] - y[0]);
  const top = []; for (const x of c) { if (top.every(y => dist(G.nodes[y[1]], G.nodes[x[1]]) > 60)) top.push(x); if (top.length > 11) break; }
  if (!top.length) return null;
  const e0 = await elevAt(ll);
  const cost = await Promise.all(top.map(async x => { const e = e0 == null ? null : await elevAt(G.nodes[x[1]]); return x[0] + (e == null ? 0 : Math.max(0, e0 - e) * 25); }));
  const i = cost.indexOf(Math.min(...cost)); return { prev: all.prev, n: top[i][1], d: top[i][2] };
}
const inVillage = ll => PLACES.some(p => /^Village|Resort|^Base/.test(p[1]) && dist([p[2], p[3]], ll) < 1800) || dist([7.2135, 46.081], ll) < 900;   // … and Le Châble
const walkMin = m => Math.max(1, Math.round(m * 1.3 / 75));   // streets are longer than a straight line; about 4.5 km/h in ski boots
const walkUrl = ll => `https://www.google.com/maps/dir/?api=1&destination=${ll[1]},${ll[0]}&travelmode=walking`;
const walkHtml = r => `<div class="row"><span class="ico" style="background:#7a8796">🚶</span><span class="grow"><b>Then walk to ${esc(r.label)}</b><div class="sub">≈ ${fmtM(Math.round(r.partial * 1.3 / 10) * 10)} · ≈ ${walkMin(r.partial)} min through the village</div></span></div><div class="btns"><a class="btn alt" target="_blank" rel="noopener" href="${walkUrl(r.to)}">Walking directions</a></div>`;
async function planRoute(target, label, from, opt = {}) {
  if (!DB.byId.size) { status('Still loading runs and lifts…', 3000); return; }
  if (!opt.silent) status('Finding the best way…');
  await buildGraph();
  const start = from || (myPos ? [myPos.lon, myPos.lat] : null);
  const rings = start ? await startsNear(start) : [], starts = rings[rings.length - 1] || [];
  if (!starts.length) { status(''); if (opt.silent) return; return pickStart(target, label, from ? 'That spot isn’t on a run or lift – pick another start.' : myPos ? 'You’re not on the slopes right now – pick where to start from.' : 'Your location is off – pick where to start from.'); }
  const goals = await goalsFor(target);
  let r = findPath(rings, goals) || { best: null }, harder = !!r.harder, partial = 0;
  if (r.best == null) {   // still nothing: go as close as the lifts and runs allow
    const a = await closestEnd(starts, target.ll), b = navLevel === 'all' ? null : await (async () => { const lvl = navLevel; navLevel = 'all'; try { return await closestEnd(starts, target.ll); } finally { navLevel = lvl; } })();
    const useB = b && (!a || a.d > b.d + 800), e = useB ? b : a;   // harder runs only if they really save walking
    if (e) { r = { prev: e.prev, best: e.n }; partial = Math.round(e.d); harder = !!useB; }
  }
  if (opt.silent && !navOn) return;   // navigation was ended while we were looking
  status('');
  if (r.best == null) {
    if (opt.silent) return;
    openSheet('No route found', `<p>There’s no connected way on the mapped runs and lifts from here.</p>`, esc(label), 'route'); return;
  }
  const path = pathTo(r.prev, r.best);
  const steps = path.length ? addToward(stepsOf(path), label) : [];
  const wasNav = navOn;
  const joinedLow = target.runFid && (goalFrac.get(r.best) || 0) > (target.end === 'top' ? 0.12 : 0.5);
  route = { to: target.ll, target, walk: partial > 60 && inVillage(target.ll), label, from, fromLabel: opt.fromLabel, steps, harder, partial, joinedLow, ski: steps.filter(s => s.kind === 'run').reduce((a, s) => a + s.len, 0), lifts: steps.filter(s => s.kind === 'lift').length };
  route.late = lateLifts(steps);
  buildLine(); drawRoute();
  if (opt.silent) { navReset(); if (wasNav) navOn = true; return; }
  navOn = false; showRoute();
  if (steps.length) { const bb = new maplibregl.LngLatBounds(); steps.forEach(s => s.coords.forEach(p => bb.extend(p)));
    setTimeout(() => fitView(bb, 14.6), 330); }
}
// the top or the bottom of a run or lift: the two ends of the whole run, told apart by their height
async function planEnd(fid, end, name, from) {
  const f = DB.byId.get(fid); if (!f) return;
  const line = f.kind === 'lift' ? f.coords : chain(runGroup(fid)), a = line[0], b = line[line.length - 1], [ea, eb] = await Promise.all([elevAt(a), elevAt(b)]);
  const firstIsTop = ea != null && eb != null && Math.abs(ea - eb) > 5 ? ea > eb : f.kind !== 'lift';   // no heights: runs are drawn downwards, lifts upwards
  return planRoute({ ll: (end === 'top') === firstIsTop ? a : b, runFid: f.kind === 'piste' && end === 'top' ? fid : null, end }, `${end === 'top' ? 'the top' : 'the bottom'} of ${name}`, from);
}
document.addEventListener('click', e => { const b = e.target.closest('[data-end]'); if (b) planEnd(b.dataset.of, b.dataset.end, b.dataset.label); });
function pickStart(target, label, why) {
  openSheet('Start from', (why ? `<p class="note">${esc(why)}</p>` : '') +
    `<button class="row" data-from="me"><span class="grow"><b>📍 My location</b><div class="sub">${myPos ? 'Live guidance with GPS' : 'Turns on your location'}</div></span></button>` +
    PLACES.map(([n, sub, x, y], i) => `<button class="row" data-from="${i}"><span class="grow"><b>${esc(n)}</b><div class="sub">${esc(sub)}</div></span></button>`).join(''), esc(label), 'route');
  $('sheetBody').querySelectorAll('[data-from]').forEach(b => b.onclick = () => {
    if (b.dataset.from === 'me') { if (!myPos) { startGeo(); status('Finding you…', 4000); setTimeout(() => planRoute(target, label), 3500); return; } return planRoute(target, label); }
    const p = PLACES[+b.dataset.from]; planRoute(target, label, [p[2], p[3]], { fromLabel: p[0] });
  });
}
document.addEventListener('click', e => { const b = e.target.closest('[data-nav]'); if (!b) return; const [x, y] = b.dataset.nav.split(',').map(Number); planRoute({ ll: [x, y], runFid: b.dataset.run || null }, b.dataset.label || 'destination'); });

// ---------- turn-by-turn guidance (voice) ----------
// While navigating, "me" is DRAWN on the route line when GPS says I'm right next to it. This is only a drawing:
// SOS, friends, distances, statistics and rerouting always use myPos, the real GPS position.
let snapPos = null, snapOk = 0;
const drawPos = () => snapPos || [myPos.lon, myPos.lat];
function snapTo(d, a, b, t) {   // d = metres from the route; a→b = the piece of route next to me
  const lim = Math.min(25, Math.max(15, (myPos.acc || 0) * 1.5));
  const along = heading == null || (myPos.spd || 0) < 1.5 || Math.abs(norm180(bearingTo(a, b) - heading)) < 60;
  const emergency = sheetOpenFor('sos') || (mySos && Date.now() - mySos.t < SOS_TTL);
  if (!navOn || emergency || !along || d > lim) { snapPos = null; snapOk = 0; return; }   // left the run: show the real spot at once
  if (!snapPos && (d > lim * 0.8 || ++snapOk < 2)) return;                              // back on it: wait until it's certain
  snapPos = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
let navHere = 0, navOn = false, voiceOn = store.get('voice', true), navIdx = 0, said = new Set(), offCount = 0, lastReroute = 0, navPrev = null, heading = null;
function buildLine() {   // one polyline over all steps, with the step index and distance from start for every point
  const pts = []; let cum = 0;
  (route ? route.steps : []).forEach((s, k) => s.coords.forEach((p, i) => { if (pts.length) cum += dist(pts[pts.length - 1].p, p); if (i || !pts.length || k) pts.push({ p, k, cum }); }));
  route && (route.line = pts, route.stepStart = route.steps.map((_, k) => (pts.find(q => q.k === k) || { cum: 0 }).cum));
}
function navReset() { navIdx = 0; said = new Set(); offCount = 0; }
const COLOR_WORD = d => ({ novice: 'blue', easy: 'blue', intermediate: 'red', advanced: 'black', expert: 'black', freeride: 'yellow', extreme: 'yellow' }[d] || '');
function stepSpeech(s) {
  if (!s) return '';
  if (HEB) return s.kind === 'lift' ? `${s.down ? 'יורדים' : 'עולים'} ב${LIFT_HE[s.ltype] || 'מעלית'}${s.name ? ' ' + s.name : ''}` : s.kind === 'walk' ? 'מחליקים לצד השני, למסלול הבא' : `גולשים במסלול ${COLOR_HE(s.diff)}${nameHe(s) ? ' ' + nameHe(s) : ''}`;
  if (s.kind === 'lift') { const L = (LIFT[s.ltype] || { name: 'lift' }).name.toLowerCase(); return s.down ? `ride the ${s.name ? s.name + ' ' : ''}${L} down` : `take the ${s.name ? s.name + ' ' : ''}${L} up`; }
  if (s.kind === 'walk') return 'skate across to the next run';
  const c = COLOR_WORD(s.diff);
  return `ski the ${c ? c + ' ' : ''}run${s.name ? ' ' + s.name : s.ref ? ' number ' + s.ref : s.toward ? ' ' + s.toward : ''}`;
}
function say(text, force) {
  if (navOn && text) buzz(60);
  if (!text || !('speechSynthesis' in window) || (!voiceOn && !force)) return;
  try { speechSynthesis.cancel(); speaking = speechParts(tr(text)).map(([lang, t]) => { const u = new SpeechSynthesisUtterance(t), v = voiceFor(lang); u.lang = v ? v.lang : lang; if (v) u.voice = v; u.rate = lang === 'he-IL' ? 0.95 : 0.9; return u; }); speaking.forEach(u => speechSynthesis.speak(u)); } catch {}
}
let speaking = [];   // kept, or some phones forget the rest of the sentence
// The clearest voice on this phone for a language: a downloaded "enhanced" or "premium" one if there is one, never one of the joke voices.
function voiceFor(lang) {
  const L = speechSynthesis.getVoices().filter(v => v.lang.replace('_', '-').slice(0, 2) === lang.slice(0, 2)), sc = v => (/premium|enhanced|natural|neural|siri/i.test(v.name + v.voiceURI) ? 8 : 0) + (v.lang.replace('_', '-') === lang ? 4 : 0) + (/Daniel|Serena|Kate|Samantha|Carmit|Google/.test(v.name) ? 2 : 0) + (v.default ? 1 : 0);
  return L.sort((a, b) => sc(b) - sc(a))[0] || null;
}
// What is said, and in which language. One voice for the whole sentence, names included (Ori: it must sound uniform).
function speechParts(s) {
  s = String(s || '').replace(/\s*·\s*/g, ', ').replace(/[“”„\u200e\u200f]/g, '').trim();
  if (!HEB) return [['en-GB', s]];
  s = s.replace(/ק[״"]מ/g, 'קילומטר').replace(/(\d) ?מ[׳'](?![א-ת])/g, '$1 מטר').replace(/דק[׳']/g, 'דקות').replace(/(^|\s)ל־(?=(?:\d+ )?[A-Za-zÀ-ɏ])/g, '$1אל ').replace(/(\s)כ־(?=\d)/g, '$1בערך ');
  return [['he-IL', s.normalize('NFD').replace(/([A-Za-z])[\u0300-\u036f]+/g, '$1').normalize('NFC')]];   // é → e: a Hebrew voice may stumble over accents
}
// close, tilted view that looks ahead, with you in the lower part of the screen
let backToMe = 0;
const navOffset = () => [0, Math.round(Math.min(innerHeight * 0.16, innerHeight / 2 - $('navTop').offsetHeight - $('navBar').offsetHeight - 130))];   // you, just above the panel at the bottom
async function navView() {
  const p = myPos ? [myPos.lon, myPos.lat] : route && route.line && route.line[0] && route.line[0].p; if (!p) return;
  if (!is3d && !flatPicked) show3d(true);   // navigation is tilted, unless 2D was chosen by hand
  const e = await groundAt(p), l = route && route.line, a = l && l[Math.min(3, l.length - 1)];
  map.easeTo(Object.assign({ center: p, zoom: 15.4, pitch: is3d ? 58 : 0, offset: navOffset(), duration: 1400, essential: true }, a && dist(p, a.p) > 5 ? { bearing: bearingTo(p, a.p) } : {}, e != null ? { elevation: e } : {}));
}
const norm180 = a => ((a + 540) % 360) - 180;
// Left or right, from one run to the next: the bend at the junction itself, so it is the same from far and from near.
// Getting off a lift nothing is said: which way people leave the station isn't known.
function sideOf(k) {
  const a = route.steps[k], b = route.steps[k + 1]; if (!a || !b || a.kind !== 'run' || b.kind !== 'run') return '';
  const far = c => { let d = 0; for (let i = 1; i < c.length; i++) { const s = dist(c[i - 1], c[i]); if (d + s >= 60) { const f = (60 - d) / s; return [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * f, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * f]; } d += s; } return d > 25 ? c[c.length - 1] : null; };
  const from = far(a.coords.slice().reverse()), to = far(b.coords); if (!from || !to) return '';   // too short to tell
  const rel = norm180(bearingTo(b.coords[0], to) - bearingTo(from, a.coords[a.coords.length - 1]));
  return rel > 25 && rel < 155 ? (HEB ? ' מימין' : ' on your right') : rel < -25 && rel > -155 ? (HEB ? ' משמאל' : ' on your left') : '';
}
function startNav(withVoice) {
  if (!route || !route.steps.length) return;
  voiceOn = !!withVoice; store.set('voice', voiceOn); compassOn();
  navOn = true; navReset(); closeSheet(); setWake(true);
  if (!myPos && !simOn) startGeo();
  follow = true; $('btnMe').classList.add('on'); navView();
  if (voiceOn) say(`Starting route to ${route.label}. First, ${stepSpeech(route.steps[0])}.`, true);   // also unlocks speech on iPhone (needs a tap)
  said.add('now0'); updateNavBar();
}
function endNav(msg) { if (navOn && !store.get('wake', false)) setWake(false); navOn = false; route = null; snapPos = null; snapOk = 0; clearTimeout(backToMe); drawRoute(); paintArrow(); if (msg) say(msg); if (simOn) setTimeout(stopSim, msg ? 2500 : 0); }

// ---------- simulation: ride the route at fast-forward, to try navigation at home ----------
let simOn = false, simTimer = null, realFix = null, savedPos = null;
const SIM_FF = { run: 5, walk: 5, lift: 14 };   // fast-forward factors (lifts are slow to watch)
const SIM_SPEEDS = [1, 2, 4, 8]; let simMul = store.get('simMul', 1);
function simulate(voice) {
  if (!route || !route.line || route.line.length < 2) return;
  stopSim(true);
  simOn = true; savedPos = myPos; realFix = null;
  const L = route.line; let d = 0, prev = L[0].p;
  const at = dd => { let i = 1; while (i < L.length - 1 && L[i].cum < dd) i++; const a = L[i - 1], b = L[i], f = b.cum > a.cum ? Math.min(1, Math.max(0, (dd - a.cum) / (b.cum - a.cum))) : 0; return { p: [a.p[0] + (b.p[0] - a.p[0]) * f, a.p[1] + (b.p[1] - a.p[1]) * f], k: b.k }; };
  const feed = (pt, spd) => { const hd = bearingTo(prev, pt); prev = pt; onPos({ sim: true, coords: { latitude: pt[1], longitude: pt[0], accuracy: 5, altitude: null, speed: spd, heading: spd > 0.5 ? hd : null } }); };
  feed(L[0].p, 0);
  startNav(voice); $('navBar').classList.add('sim');
  simTimer = setInterval(() => {
    if (!navOn) return stopSim();
    const s = route.steps[at(d).k] || {}, L2 = s.kind === 'lift' ? ((LIFT[s.ltype] || {}).speed || 4) : s.kind === 'walk' ? 1.5 : 9;   // realistic speed, m/s
    d = Math.min(route.line[route.line.length - 1].cum, d + L2 * (SIM_FF[s.kind] || 5) * simMul);
    feed(at(d).p, L2);
  }, 1000);
}
function leaveSim() { if (!simOn) return; stopSim(true); endNav(); }   // an emergency always uses the real position
function stopSim(quiet) {
  clearInterval(simTimer); simTimer = null;
  if (!simOn) return; simOn = false; $('navBar').classList.remove('sim');
  myPos = savedPos; if (meMarker) { if (myPos) meMarker.setLngLat([myPos.lon, myPos.lat]); else { meMarker.remove(); meMarker = null; } }
  if (realFix) onPos(realFix);
  if (!quiet) status('Simulation ended', 2500);
}
function navTick() {   // called on every GPS fix while a route is shown
  if (!route || !route.line || !myPos) return;
  const me = [myPos.lon, myPos.lat], L = route.line;
  if (navPrev && dist(navPrev, me) > 4) heading = bearingTo(navPrev, me);
  if (myPos.heading != null && !isNaN(myPos.heading) && (myPos.spd || 0) > 1.5) heading = myPos.heading;
  navPrev = me;
  // nearest point ON the route line (not just its corners – a lift is one long straight line),
  // searching forward from where we were so a run that passes close to itself doesn't confuse us
  const kx = 111320 * Math.cos(me[1] * Math.PI / 180), ky = 110540;
  const segAt = i => { const a = L[i].p, b = L[i + 1].p, ax = (a[0] - me[0]) * kx, ay = (a[1] - me[1]) * ky, bx = (b[0] - me[0]) * kx, by = (b[1] - me[1]) * ky, dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0; return [Math.hypot(ax + t * dx, ay + t * dy), t]; };
  let bi = navIdx, bd = Infinity, bt = 0;
  const scan = (from, to) => { for (let i = from; i < Math.min(to, L.length - 1); i++) { const [d, t] = segAt(i); if (d < bd) { bd = d; bi = i; bt = t; } } };
  scan(Math.max(0, navIdx - 5), navIdx + 400);
  if (bd > 120) scan(0, L.length);
  snapTo(bd, L[bi].p, L[Math.min(bi + 1, L.length - 1)].p, bt); paintArrow();
  const tol = Math.max(60, (myPos.acc || 0) * 1.5);
  if (navOn && bd > tol) {
    if (!simOn && ++offCount >= 3 && Date.now() - lastReroute > 15000) { lastReroute = Date.now(); say('Rerouting'); planRoute(route.target, route.label, null, { silent: true }); }
    return updateNavBar();
  }
  offCount = 0; navIdx = bi;
  const k = L[Math.min(bi + 1, L.length - 1)].k, here = L[bi].cum + bt * (L[Math.min(bi + 1, L.length - 1)].cum - L[bi].cum), next = route.steps[k + 1];
  const left = L[L.length - 1].cum - here;   // passing near (or riding over) the destination isn't arriving
  if ((dist(route.to, me) < 40 && left < 200) || (!next && route.line[L.length - 1].cum - here < 30)) {
    if (navOn) { const w = route.walk ? { ...route } : null, arr = w ? `Skis off. ${route.label} is about ${walkMin(route.partial)} minutes on foot.` : route.partial > 60 ? `You’re as close as the lifts and runs go. ${route.label} is ${fmtM(route.partial)} away.` : `You have arrived at ${route.label}.`; endNav(arr); status(arr, 6000); if (w && !document.querySelector('#sheet.open')) openSheet(w.label, walkHtml(w), 'You’ve reached the end of the runs', 'route'); }
    return;
  }
  if (navOn) {
    // never skip an instruction: if a GPS jump put us inside a step we haven't announced, announce it now
    if (!said.has('now' + k)) { said.add('now' + k); said.add('soon' + k); say(`Now, ${stepSpeech(route.steps[k])}.`); }
    else if (next) {
      const toNext = route.stepStart[k + 1] - here;
      if (toNext <= 45 && !said.has('now' + (k + 1))) { said.add('now' + (k + 1)); said.add('soon' + (k + 1)); say(`Now, ${stepSpeech(next)}${sideOf(k)}.`); }
      else if (toNext <= 180 && toNext > 45 && !said.has('soon' + (k + 1))) { said.add('soon' + (k + 1)); say(`In ${Math.max(50, Math.round(toNext / 50) * 50)} metres, ${stepSpeech(next)}${sideOf(k)}.`); }
    }
  }
  navHere = here; updateNavBar(k, next ? route.stepStart[k + 1] - here : null);
}

$('navTop').onclick = () => showRoute();
$('navBar').onclick = e => {
  if (e.target.closest('#navX')) { endNav(); stopSim(); return; }
  if (e.target.closest('#navFF')) { simMul = SIM_SPEEDS[(SIM_SPEEDS.indexOf(simMul) + 1) % SIM_SPEEDS.length]; store.set('simMul', simMul); updateNavBar(); return; }
  if (e.target.closest('#navVoice')) { voiceOn = !voiceOn; store.set('voice', voiceOn); if (voiceOn) say('Voice on', true); else if ('speechSynthesis' in window) speechSynthesis.cancel(); updateNavBar(); return; }
  showRoute();
};

// ---------- drop a pin (long-press the map, or right-click on a computer) ----------
let pin = null;
function dropPin(ll) {
  if (!pin) {
    const el = document.createElement('div'); el.className = 'pin';
    el.innerHTML = '<svg viewBox="0 0 24 32"><path d="M12 0C5.4 0 0 5.2 0 11.7 0 20.5 12 32 12 32s12-11.5 12-20.3C24 5.2 18.6 0 12 0z" fill="#e11d48"/><circle cx="12" cy="11.5" r="4.6" fill="#fff"/></svg>';
    pin = new maplibregl.Marker({ element: el, anchor: 'bottom', draggable: true });
    el.addEventListener('click', ev => { ev.stopPropagation(); pinSheet(); });
    pin.on('dragstart', () => { el.classList.add('lift'); buzz(10); });
    pin.on('dragend', () => { el.classList.remove('lift'); buzz(15); pinSheet(); });
  }
  pin.setLngLat(ll).addTo(map);
  buzz(15);
  pinSheet();
}
function pinSheet() {
  if (!pin) return;
  const ll = pin.getLngLat().toArray(), near = nearestNamed(ll) || '';
  openSheet('Dropped pin', (near ? `<p class="note">Near ${esc(near)}</p>` : '') + actions(ll, near ? 'the pin near ' + near : 'the pin', ll) +
    (approved() ? `<div class="btns"><button class="btn alt" id="pinHaz">⚠️ Mark a hazard here</button></div>` : '') + `<div class="btns"><button class="btn alt" id="pinX">🗑 Remove pin</button></div>`, 'Drag the pin to move it · tap it to open this again', 'pin');
  $('pinX').onclick = removePin; if ($('pinHaz')) $('pinHaz').onclick = () => pickHazard(ll);
}
function removePin() { if (pin) { pin.remove(); pin = null; } if (sheetOpenFor('pin')) closeSheet(); }
(() => {
  const c = map.getCanvasContainer(); let t = null, start = null;
  const cancel = () => { clearTimeout(t); t = null; };
  c.addEventListener('touchstart', e => { cancel(); if (e.touches.length !== 1) return; const r = c.getBoundingClientRect(); start = [e.touches[0].clientX - r.left, e.touches[0].clientY - r.top];
    t = setTimeout(() => { t = null; dropPin(map.unproject(start).toArray()); }, 550); }, { passive: true });
  c.addEventListener('touchmove', e => { if (!t) return; const r = c.getBoundingClientRect(); if (e.touches.length !== 1 || Math.hypot(e.touches[0].clientX - r.left - start[0], e.touches[0].clientY - r.top - start[1]) > 8) cancel(); }, { passive: true });
  c.addEventListener('touchend', cancel, { passive: true }); c.addEventListener('touchcancel', cancel, { passive: true });
  map.on('movestart', e => { if (t && e.originalEvent) cancel(); });
  map.on('contextmenu', e => { if (!TOUCH) dropPin(e.lngLat.toArray()); });
})();
if (location.hostname === 'localhost') { window.__plan = planRoute; window.__planEnd = planEnd; window.__DB = DB; window.__nav = { startNav, navTick, get route() { return route; }, get navOn() { return navOn; }, get snap() { return snapPos; }, get arrow() { return navArrow && navArrow.getLngLat().toArray(); }, addToward, stepHtml, stepSpeech, sideOf }; }   // test hook (local only)

if (location.hostname === 'localhost') window.__sim = { simulate, get simOn() { return simOn; } };

// ---------- direction arrow for "me" while navigating (turns with the phone, like Google Maps) ----------
let navArrow = null, compass = null, compassAt = 0;
function onCompass(e) {
  let h = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.absolute && e.alpha != null ? 360 - e.alpha : null);
  if (h == null || isNaN(h)) return;
  compass = (h + (screen.orientation && screen.orientation.angle || 0) + 360) % 360; compassAt = Date.now(); paintArrow(); paintBeam();
}
let compassListening = false;
async function compassOn() {   // iPhone asks for permission – this must run inside a tap
  if (compassListening) return;
  try { if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function' && (await DeviceOrientationEvent.requestPermission()) !== 'granted') return; } catch { return; }
  compassListening = true;
  window.addEventListener('deviceorientationabsolute', onCompass); window.addEventListener('deviceorientation', onCompass);
}
function arrowHeading() {
  const moving = myPos && (myPos.spd || 0) > 2 && heading != null;
  if (simOn || (moving && !(Date.now() - compassAt < 3000 && (myPos.spd || 0) < 4))) return heading;   // moving: direction of travel
  return Date.now() - compassAt < 3000 ? compass : heading;                                            // standing: where the phone points
}
function paintArrow() {
  const show = navOn && myPos;
  if (!show) { if (navArrow) { navArrow.remove(); navArrow = null; if (meMarker) meMarker.getElement().style.visibility = ''; } return; }
  if (!navArrow) {
    const el = document.createElement('div'); el.className = 'navarrow';
    el.innerHTML = '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21" fill="#fff"/><circle cx="24" cy="24" r="17.5" fill="#2563eb"/><path d="M24 10 34 34 24 28.5 14 34Z" fill="#fff"/></svg>';
    navArrow = new maplibregl.Marker({ element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([myPos.lon, myPos.lat]).addTo(map);
  }
  if (meMarker) meMarker.getElement().style.visibility = 'hidden';
  navArrow.setLngLat(drawPos());
  const h = arrowHeading(); navArrow.getElement().classList.toggle('nohead', h == null); if (h != null) navArrow.setRotation(h);
}

// ---------- the light-blue beam around "me" that shows where the phone points (like Google Maps) ----------
let beam = null, beamRaf = 0;
function paintBeam() {
  if (beamRaf) return;
  beamRaf = requestAnimationFrame(() => {
    beamRaf = 0;
    const h = myPos && !navArrow ? arrowHeading() : null;
    if (h == null) { if (beam) beam.getElement().style.opacity = '0'; return; }
    if (!beam) {
      const el = document.createElement('div'); el.className = 'beam';
      el.innerHTML = '<svg viewBox="0 0 120 120"><defs><radialGradient id="bmg" cx="60" cy="60" r="58" gradientUnits="userSpaceOnUse"><stop offset=".22" stop-color="#2563eb" stop-opacity=".6"/><stop offset="1" stop-color="#2563eb" stop-opacity="0"/></radialGradient></defs><path d="M60 60 L30 6 A62 62 0 0 1 90 6 Z" fill="url(#bmg)"/></svg>';
      beam = new maplibregl.Marker({ element: el, anchor: 'center', offset: [0, 22], rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([myPos.lon, myPos.lat]).addTo(map);
      if (meMarker) meMarker.getElement().parentNode.insertBefore(el, meMarker.getElement());   // under my avatar
    }
    beam.setLngLat([myPos.lon, myPos.lat]).setRotation(h); beam.getElement().style.opacity = '1';
  });
}
setInterval(() => { if (beam) paintBeam(); }, 3000);   // fade out when the compass goes quiet
if (location.hostname === 'localhost') window.__beam = { fake: h => onCompass({ webkitCompassHeading: h }) };

// ---------- which way is down: small arrows on the runs follow the elevation model ----------
function showDirections(fids) {
  const set = new Set(fids);
  for (const ft of DB.features) if (set.has(ft.properties.fid) && ft.geometry.type === 'LineString') { const f = DB.byId.get(ft.properties.fid); ft.geometry = { type: 'LineString', coordinates: f.rev ? f.coords.slice().reverse() : f.coords }; }
  whenStyle(drawRuns);
}

// keep the small "Then…" pill and the side buttons right under the instruction, whatever its height
if ('ResizeObserver' in window) for (const [id, v] of [['navTop', '--nt'], ['navBar', '--nb']]) new ResizeObserver(() => { const n = $(id).offsetHeight; if (n) document.documentElement.style.setProperty(v, n + 'px'); }).observe($(id));
// ---------- official lift & run status (status/status.json, refreshed three times a day by GitHub) ----------
const normName = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(la|le|les|de|du|des|l|d|piste)\b/g, ' ').replace(/[^a-z0-9]/g, '');
// official name → name used on the map, where the two are written differently
const STATUS_ALIAS = { chassoure: 'tortinchassoure', tortingentianes: 'tortincolgentianes', prariontracouet: 'tscd610prariontelemixt', siviezplanfou: 'siviez',
  bambinoi: 'bambino1', bambinoii: 'bambino2', chottes: 'chottesmeinagrepponblanc', piguetgallandtelemixteplanardssavoleyres: 'tmxsavoleyres', tzoumazsavoleyres: 'tzoumaz', tapissiviez: 'thesiviezmagiccarpet', novelly: 'combatseline' };
const TYPE_OK = (off, lt) => { off = off.toLowerCase();
  if (/chair/.test(off)) return lt === 'chair_lift'; if (/t[ée]l[ée]mixte/.test(off)) return lt === 'mixed_lift';
  if (/magic carpet/.test(off)) return lt === 'magic_carpet'; if (/ski lift|pony/.test(off)) return /^(drag_lift|t-bar|j-bar|platter|rope_tow)$/.test(lt);
  if (/cable car|aerial/.test(off)) return /^(gondola|cable_car)$/.test(lt); if (/funispace/.test(off)) return lt === 'cable_car'; if (/funi/.test(off)) return lt === 'funicular'; return false; };
// run names written differently on the map (OpenStreetMap) and in the resort's list – checked one by one
const RUN_ALIAS = (() => { const o = {}, k = (n, c) => normName(n) + (c ? '|' + c : '');
  for (const [osm, off, c] of [['Grande Journée', 'Mont-Gelé-Tortin (Grande Journée)', 'yellow'], ['La Grande Journée (Mt-Gelé - Tortin)', 'Mont-Gelé-Tortin (Grande Journée)', 'yellow'],
    ['Mt-Gelé - La Chaux', 'Mont-Gelé-Chaux', 'yellow'], ['Grands Creux', 'Grand Creux', 'blue'], ['Moneyeu', 'Monneyeux', 'blue'], ['les Ottanes', 'Les Otanes', 'yellow'],
    ['Itinéraire Bruson', 'La Côt-Bruson', 'yellow'], ['Itinéraire Le Châble', 'La Côt-Le Châble', 'yellow'], ['Alpage', 'Tracouet - Hte Nendaz par Alpage', 'red'],
    ['Greppon Blanc 1&2 sup.', 'Greppon Blanc, piste des téléskis, partie supérieure (I et II)', 'black'], ['Greppon Blanc 3', 'Greppon Blanc, piste du télésiège (III)', 'black'],
    ['Grande Jean-Pierre', 'Jean-Pierre-rouge', 'red'], ['Petite Jean-Pierre', 'La Jean-Pierre', 'blue'], ['Lac', 'Lacs', 'blue'], ['Lac', 'Lacs', 'red']]) o[k(osm, c)] = k(off, c);
  return o; })();
const COLOR_OF = { novice: 'blue', easy: 'blue', intermediate: 'red', advanced: 'black', expert: 'black', freeride: 'yellow', extreme: 'yellow' };
let ST = null, stByFid = new Map();
const statusFresh = () => ST && Date.now() - Date.parse(ST.fetched) < 36 * 3600000;
let stAsked = 0;
// back in the app after a while: look for a newer list (one tiny file, at most every 30 minutes)
document.addEventListener('visibilitychange', () => { if (!document.hidden && stAsked && Date.now() - stAsked > 30 * 60e3) loadStatus(); });
async function loadStatus() {
  const was = ST && ST.fetched; stAsked = Date.now();
  try { const r = await fetch('status/status.json', { cache: 'no-cache' }); if (!r.ok) throw 0; ST = await r.json(); store.set('status', ST); if (was && was === ST.fetched) return; }
  catch { if (ST) return; ST = store.get('status', null); }
  applyStatus();
  setTimeout(() => checkHeadBack(true), 1500);
}
function applyStatus() {
  stByFid.clear();
  if (!ST || !DB.byId.size) return;
  const lifts = new Map(), runs = new Map(), add = (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v);
  for (const l of ST.lifts) { const k = normName(l.name); add(lifts, STATUS_ALIAS[k] || k, l); }
  const runsByName = new Map();
  for (const s of ST.slopes) { if (isLink(s)) continue; add(runs, normName(s.name) + '|' + s.diff.toLowerCase(), s); add(runsByName, normName(s.name), s); }
  for (const [fid, f] of DB.byId) {
    const t = f.tags;
    if (f.ltype === 'zip_line') {   // the resort lists its one zip line (Mont Fort – Gentianes) among the runs, as "Mont 4 Zipline"
      const z = ST.slopes.filter(x => /^mont 4 zip/i.test(x.name)); if (z.length === 1 && /mont.?fort/i.test(t.name || '')) stByFid.set(fid, z[0]);
    } else if (f.kind === 'lift') {
      const c = (lifts.get(normName(t.name)) || []).filter(l => TYPE_OK(l.type, f.ltype));
      if (c.length === 1 || (c.length > 1 && c.every(x => x.status === c[0].status))) stByFid.set(fid, c[0]);
    } else if (f.kind === 'piste') {
      const nm = normName(t['piste:name'] || t.name); if (!nm) continue;
      const key = nm + '|' + (COLOR_OF[t['piste:difficulty']] || '?');
      let c = key === 'fis|black' ? ['FIS - inférieure', 'FIS - intermédiaire', 'FIS - supérieure'].flatMap(n => runs.get(normName(n) + '|black') || []) : runs.get(RUN_ALIAS[key] || key) || [];   // Verbier FIS: one line on the map, three sections in the list
      if (!c.length) c = runsByName.get(RUN_ALIAS[nm] || nm) || [];   // same name, colour written differently: only if every entry agrees
      if (c.length && c.every(x => x.status === c[0].status)) stByFid.set(fid, c[0]);
    }
  }
  const closed = fid => statusFresh() && (stByFid.get(fid) || {}).status === 'closed' ? 1 : 0;
  for (const ft of DB.features) ft.properties.closed = closed(ft.properties.fid);
  whenStyle(drawRuns);
}
// the list is read once in the morning, when most lifts are still "in preparation" – so say what it really knows
const stTime = () => ((ST && ST.changed) || '').match(/(\d{1,2}):(\d{2})\s*$/), stEarly = () => { const m = stTime(); return (!!m && +m[1] * 60 + +m[2] < 540) || (!!ST && ST.lifts.filter(l => /prepar/i.test(l.status)).length > ST.lifts.length * 0.2); };
const closedTxt = () => stEarly() ? 'Closed this morning (' + stTime()[0].trim() + ')' : 'Closed today';
const isClosed = fid => statusFresh() && (stByFid.get(fid) || {}).status === 'closed';
function statusHtml(fid) {
  const s = stByFid.get(fid); if (!s || !ST) return '';
  const when = ST.changed ? ST.changed.replace(/^(\d\d)\.(\d\d)\.\d{4} /, '$1.$2 ') : '';
  const hrs = s.hours ? esc(s.hours.replace('-', '–')) : '';
  const [cls, txt] = s.status === 'closed' ? ['bad', closedTxt()] : s.status === 'open' ? ['ok', hrs ? 'Open today · ' + hrs : 'Open today'] : ['ok', hrs ? 'Due to open today · ' + hrs : 'Due to open today'];
  const m = s.status !== 'closed' && statusFresh() && s.hours && s.hours.match(/(\d{1,2}):(\d{2})\s*$/);
  let left = '';
  if (m) { const c = swissToday(+m[1], +m[2]); const mins = Math.round((c - Date.now()) / 60e3); if (mins > 0 && mins < 240) left = ` · closes in ${mins >= 60 ? Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min' : mins + ' min'}`; }
  return `<div class="stat-row ${cls}"><span class="dot"></span><b>${txt}${left}</b>
    <small>${statusFresh() ? 'Official resort info' + (when ? ', updated ' + esc(when) : '') : 'Old info – couldn’t update today'}</small></div>`;
}

// ---- "open today" overview (in Explore) ----
const runningToday = x => x.status !== 'closed';
function openTodayRow() {
  if (!ST || !ST.lifts) return '';
  const L = ST.lifts.filter(runningToday).length, rs = (ST.slopes || []).filter(x => !isLink(x)), R = rs.filter(runningToday).length, lk = (ST.slopes || []).filter(isLink), lo = lk.filter(runningToday).length;
  return `<button class="row" id="openToday"><span class="ico" style="background:#16a34a">✓</span><span class="grow"><b>Open today</b><div class="sub">${statusFresh() ? `${L} of ${ST.lifts.length} lifts · ${R} of ${rs.length} runs${lk.length ? ` · links ${lo}/${lk.length}` : ''}` : 'Old info – couldn’t update today'}</div></span><span class="chev">›</span></button>`;
}
function showOpenToday() {
  if (!ST) return;
  const fidOf = new Map(); for (const [fid, s] of stByFid) if (!fidOf.has(s)) fidOf.set(s, fid);
  const when = ST.changed ? ST.changed.replace(/^(\d\d)\.(\d\d)\.\d{4} /, '$1.$2 ') : '';
  const row = (x, kind) => { const fid = fidOf.get(x); return `<${fid ? `button class="row" data-feat="${fid}"` : 'div class="row"'}><span class="grow"><b>${esc(x.name)}</b><div class="sub">${esc(x.sector)}${kind === 'lift' && x.type ? ' · ' + esc(x.type) : x.diff ? ' · ' + esc(x.diff) : ''}</div></span></${fid ? 'button' : 'div'}>`; };
  const cl = ST.lifts.filter(x => !runningToday(x)), cr = (ST.slopes || []).filter(x => !runningToday(x) && !isLink(x));
  const nR = (ST.slopes || []).filter(x => !isLink(x)).length, L = ST.lifts.length - cl.length, R = nR - cr.length;
  openSheet('Open today', `${statTiles([[stEarly() ? 'Lifts open or due' : 'Lifts running', `${L} / ${ST.lifts.length}`], [stEarly() ? 'Runs open or due' : 'Runs open', `${R} / ${nR}`]])}
    <p class="note" style="margin-top:4px">On the map, closed lifts and runs are faded with a red sign, and navigation avoids them.</p>
    ${linksHtml()}
    <h3>Lifts closed today${cl.length ? ' · ' + cl.length : ''}</h3>${cl.length ? cl.map(x => row(x, 'lift')).join('') : '<p class="note">None</p>'}
    <h3>Runs closed today${cr.length ? ' · ' + cr.length : ''}</h3>${cr.length ? cr.map(x => row(x, 'run')).join('') : '<p class="note">None</p>'}
    <p class="note">${statusFresh() ? 'Official resort info' + (when ? ', updated ' + esc(when) : '') : 'Old info – couldn’t update today'}. Checked three times a day: early morning, after the lifts open, and around noon. For this minute, see the live page.</p>
    <div class="btns"><a class="btn alt" href="${esc(ST.source || 'https://verbier4vallees.ch/en/useful-information/live-information-winter')}" target="_blank" rel="noopener">Official live page</a></div>`, statusFresh() ? 'Lifts and runs' : '', 'opentoday');
}
document.addEventListener('click', e => {
  if (e.target.closest('#openToday')) { showOpenToday(); return; }
  const b = e.target.closest('[data-feat]');
  if (b && sheetOpenFor('opentoday')) {
    const fid = b.dataset.feat, y = $('sheetBody').scrollTop;
    showFeature(fid); setBack(() => { showOpenToday(); $('sheetBody').scrollTop = y; }); setTimeout(() => fitFeature(fid), 320);
  }
});

if (location.hostname === 'localhost') { window.stByFid = stByFid; window.showFeature = showFeature; }
// ---------- what I ride ----------
const SPORTS = { ski: ['⛷️', 'Ski'], snowboard: ['🏂', 'Snowboard'], snowbike: ['🚲', 'Snowbike'], telemark: ['🎿', 'Telemark'], other: ['❄️', 'Other'] };
const okSport = s => Object.prototype.hasOwnProperty.call(SPORTS, s) ? s : '';
if (!okSport(me.sport)) me.sport = 'ski';
const sportSeg = id => `<div class="seg sport" id="${id}">${Object.entries(SPORTS).map(([k, [i, n]]) => `<button type="button" data-sport="${k}" class="${me.sport === k ? 'sel' : ''}">${i}<br><small>${n}</small></button>`).join('')}</div>`;
function bindSportSeg(id, after) {
  const el = $(id); if (!el) return;
  el.onclick = e => { const b = e.target.closest('[data-sport]'); if (!b) return; me.sport = b.dataset.sport; store.set('me', me);
    el.querySelectorAll('[data-sport]').forEach(x => x.classList.toggle('sel', x === b)); if (sharing && myPos) publishLoc(true); after && after(); };
}
const sportSection = () => `<h3>I ride</h3>${sportSeg('mySport')}<p class="note" style="margin-top:4px">${{ snowboard: 'Routes avoid T-bars and button lifts where there’s another way, and long flat sections.', snowbike: 'Routes avoid T-bars and button lifts where there’s another way.' }[me.sport] || 'Shown to your friends on the map.'}</p>`;

// ---------- arrival time (an estimate – shown with ≈) ----------
const RUN_KMH = { novice: 16, easy: 20, intermediate: 22, advanced: 18, expert: 15, freeride: 14, extreme: 10 };
const SPORT_F = { ski: 1, snowboard: 0.9, snowbike: 0.85, telemark: 0.85, other: 0.85 };
const LIFT_WAIT = { cable_car: 300, gondola: 120, mixed_lift: 120, chair_lift: 120, funicular: 300, magic_carpet: 30 };   // seconds, a typical wait incl. boarding
// my own pace: how long my real descents took, compared with the average above. Kept per sport, on this phone only.
let pace = store.get('pace', {}), paceA = null, paceStand = 0, paceSaved = 0;
const paceOf = () => pace[me.sport] || { exp: 0, act: 0 };
const paceKnown = () => paceOf().exp >= 400;   // about 2–3 km of skiing
function paceF() { const p = paceOf(); if (p.exp < 400) return 1; const w = Math.min(1, p.exp / 1500); return Math.max(0.6, Math.min(1.8, 1 + (p.act / p.exp - 1) * w)); }
async function paceTick(c) {
  if (!G || c.accuracy > 25) return;
  const ll = [c.longitude, c.latitude], t = Date.now(), a = paceA;
  if (a && t - a.t < 5000) return;
  const now = paceA = { ll, t, e: null }; now.e = await elevAt(ll);
  if (!a) return;
  const dt = (t - a.t) / 1000, d = dist(a.ll, ll);
  if (dt > 45 || d / dt > 36 || (now.e != null && a.e != null && now.e - a.e > Math.max(2, d * 0.05))) { paceStand = 0; return; }   // a gap, or going up on a lift
  let diff = null, best = 36;
  for (const [id, m] of G.near(ll, 35)) if (m < best) { const e = G.adj[id].find(x => x.kind === 'run'); if (e) { best = m; diff = e.diff; } }
  if (best > 35) return;
  const p = pace[me.sport] = { ...paceOf() };
  if (d / dt < 1.2) { paceStand += dt; if (paceStand > 60 || !p.exp) return; }   // short stops belong to skiing, a lunch or a queue doesn't
  else { paceStand = 0; p.exp += d / ((RUN_KMH[diff] || 18) * (SPORT_F[me.sport] || 1) / 3.6); }
  p.act += dt;
  if (p.exp > 3600) { p.exp /= 2; p.act /= 2; }   // recent runs count more
  if (t - paceSaved > 15000) { store.set('pace', pace); paceSaved = t; }
}
if (location.hostname === 'localhost') window.__pace = { get f() { return paceF(); }, get raw() { return pace; }, set(o) { pace = o; }, stepSeconds, etaText };
// how: my pace · 'safe' = never faster than average (for last lifts) · 'avg' = average (for other people)
function stepSeconds(s, how) {
  if (s.kind === 'walk') return s.len / 1.2;
  if (s.kind === 'lift') { const L = LIFT[s.ltype] || {}; return s.len / (L.speed || 3) + (LIFT_WAIT[s.ltype] ?? 90); }
  return s.len / ((RUN_KMH[s.diff] || 18) * (SPORT_F[me.sport] || 1) / 3.6) * (how === 'avg' ? 1 : how === 'safe' ? Math.max(1, paceF()) : paceF());
}
function etaText(fromCum) {   // remaining time from a point along the route (metres from the start)
  if (!route || !route.steps.length) return '';
  let sec = 0;
  route.steps.forEach((s, k) => {
    const a = route.stepStart ? route.stepStart[k] : 0, b = a + s.len, done = fromCum == null ? 0 : Math.max(0, Math.min(1, (fromCum - a) / Math.max(1, b - a)));
    if (done < 1) sec += stepSeconds(s) * (1 - done) - (done > 0 && s.kind === 'lift' ? (LIFT_WAIT[s.ltype] ?? 90) : 0);
  });
  sec = Math.max(60, sec);
  const m = Math.round(sec / 60), at = new Date(Date.now() + sec * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `≈ ${m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'} · arrive ≈ ${at}`;
}

// ---------- emergency ----------
const EMERGENCY = [
  ['144', 'Ambulance – any accident on the slopes', 'In Valais this also calls rescue helicopters'],
  ['112', 'European emergency number', 'Works from any phone, also foreign SIM cards'],
  ['1414', 'Rega – Swiss air rescue', ''],
  ['1415', 'Air-Glaciers – mountain air rescue (Valais)', ''],
  ['117', 'Police', ''], ['118', 'Fire brigade', ''], ['145', 'Poisoning (Tox Info)', ''],
  ['0900144033', 'Doctor on duty (Valais, not life-threatening)', 'Paid call']
];
// Direct lines of the ski patrols. Verbier: resort's piste map and tourist office; Thyon: the resort's winter leaflet. Nendaz and Veysonnaz publish none, so there it is 144.
const PATROL = [['+41277752506', 'Verbier · La Tzoumaz · Bruson'], ['+41272825713', 'Thyon · Les Collons · Les Masses']];
// First-aid posts and defibrillators in the ski area: aid.json, made from OpenStreetMap by GitHub. Only places that are really mapped – nothing is guessed.
let AID = [];
// Villages of defibrillators with no known place next to them: locality in the official Swiss address register (swisstopo), looked up by position on 30.12.2026.
const AID_AT = { n10978232233: 'Lourtier' };
// Not in the ski area although near a lift or run on the map: Riddes, Fionnay, Ovronnaz. Left out here, so a newly fetched aid.json can't bring them back.
const AID_OUT = ['n10944507838', 'n10976347858', 'n12469084000'];
// where it is: the known place next to it, otherwise the nearest station or restaurant
const aidAt = a => { if (AID_AT[a.id]) return AID_AT[a.id]; if (a.at !== undefined) return a.at; let n = '', d = 700; const see = (nm, ll, max) => { const q = dist(ll, [a.x, a.y]); if (nm && q < Math.min(d, max)) { d = q; n = nm; } };
  for (const p of PLACES) see(p[0].split(' · ').pop(), [p[2], p[3]], 700); if (!n) for (const f of DB.byId.values()) if (f.kind === 'station' || f.kind === 'resto') see(f.tags.name, f.coords[0], 200);
  if (DB.byId.size) a.at = n; return n; };
const aidName = a => a.n || (a.k === 'aed' ? 'Defibrillator' : 'First-aid post') + (aidAt(a) ? ' · ' + aidAt(a) : ''), aidLL = a => [a.x, a.y];
function showAid(i) {
  const a = AID[i]; if (!a) return;
  openSheet(aidName(a), `<div class="explain warn">${a.k === 'aed' ? 'Someone isn’t breathing? Call <b>144</b> first, start pressing on the chest, and send someone to fetch the defibrillator.' : 'Ski patrol and first aid. It may be unstaffed – for a serious accident call <b>144</b> and stay with the injured person.'}</div>
    ${a.d ? `<div class="row"><span class="grow" data-raw>${esc(a.d)}</span></div>` : ''}<div class="btns"><a class="btn brand" href="tel:144">Call 144</a></div>` + actions(aidLL(a), aidName(a), aidLL(a)) + '<p class="note">Position from OpenStreetMap.</p>', a.k === 'aed' ? 'Defibrillator' : 'First aid', 'feature');
  highlight([[aidLL(a)]], a.k === 'aed' ? '#16a34a' : '#dc2626');
}
function aidHtml() {
  if (!AID.length) return '';
  const L = AID.map((a, i) => [i, a, myPos ? dist([myPos.lon, myPos.lat], aidLL(a)) : 0]).sort((p, q) => p[2] - q[2]);
  return `<h3>${L.some(x => x[1].k !== 'aed') ? 'First aid on the mountain' : myPos ? 'Nearest defibrillators' : 'Defibrillators in the ski area'}</h3>${[...L.filter(x => x[1].k !== 'aed').slice(0, 5), ...L.filter(x => x[1].k === 'aed').slice(0, myPos ? 4 : 20)].map(([i, a, d]) => `<div class="row"><span class="grow"><b>${a.k === 'aed' ? '⚡️' : '⛑️'} ${esc(aidName(a))}</b>${myPos && d < 50e3 ? `<div class="sub">${fmtM(d)}</div>` : ''}</span><button class="btn alt sm" data-aid="${i}">Map</button></div>`).join('')}`;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-aid]'); if (!b) return; const i = +b.dataset.aid, ll = aidLL(AID[i]); showAid(i); setTimeout(() => fitView(new maplibregl.LngLatBounds(ll, ll), 15.5), 320); setBack(showEmergency); });
(async () => {
  try { const r = await fetch('aid.json', { cache: 'no-cache' }); if (!r.ok) return; AID = ((await r.json()).places || []).filter(a => !AID_OUT.includes(a.id)); } catch { return; }
  if (AID.length) whenStyle(() => {
    if (map.getSource('aid')) return;
    const ic = (bg, fg, sign) => makeIcon((g, s) => { g.fillStyle = bg; g.strokeStyle = fg; g.lineWidth = 5; g.beginPath(); g.roundRect ? g.roundRect(5, 5, s - 10, s - 10, 13) : g.rect(5, 5, s - 10, s - 10); g.fill(); g.stroke(); g.fillStyle = fg; g.beginPath(); if (sign) { g.moveTo(s * 0.56, s * 0.2); g.lineTo(s * 0.3, s * 0.55); g.lineTo(s * 0.47, s * 0.55); g.lineTo(s * 0.42, s * 0.8); g.lineTo(s * 0.7, s * 0.43); g.lineTo(s * 0.53, s * 0.43); g.closePath(); } else { g.rect(s / 2 - 4, 14, 8, s - 28); g.rect(14, s / 2 - 4, s - 28, 8); } g.fill(); });
    map.addImage('aid', ic('#fff', '#dc2626'), { pixelRatio: 2 }); map.addImage('aed', ic('#fff', '#16a34a', 1), { pixelRatio: 2 });
    map.addSource('aid', { type: 'geojson', data: { type: 'FeatureCollection', features: AID.map((a, i) => ({ type: 'Feature', properties: { i, k: a.k, n: tr(aidName(a)) }, geometry: { type: 'Point', coordinates: aidLL(a) } })) } });
    map.addLayer({ id: 'aid', type: 'symbol', source: 'aid', minzoom: 12, layout: { 'icon-image': ['get', 'k'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 15, 0.95], 'icon-allow-overlap': true } });
    const top = () => { for (const l of ['clinic', 'aid']) if (map.getLayer(l)) map.moveLayer(l); };   // above the runs, whichever arrived first
    top(); if (!map.getLayer('piste')) { const w = () => { if (map.getLayer('resort') || map.getLayer('resto')) { map.off('sourcedata', w); setTimeout(top, 0); } }; map.on('sourcedata', w); }
  });
})();
const CLINICS = [   // checked against the Nendaz, Verbier and La Tzoumaz tourist-office emergency lists; positions from OpenStreetMap / the street address
  ['Centre médical de Nendaz', 'Route des Ecluses 32, 1997 Haute-Nendaz', '+41272887088', 'doctor', 7.28971, 46.18197],
  ['Pharmacie de Nendaz', 'Route des Ecluses 19, 1997 Haute-Nendaz', '+41272881666', 'pharmacy', 7.29219, 46.18193],
  ['Médi’Bagnes (Les Arcades)', 'Route de Verbier-Station 28, 1936 Verbier · under Migros · emergencies until 23:00', '+41277717020', 'doctor', 7.22296, 46.09651],
  ['Centre médical de Verbier (Dr Popescu)', 'Route des Creux 3, 1936 Verbier', '+41277716677', 'doctor', 7.22911, 46.09682],
  ['Pharmacie Internationale', 'Place Centrale 4, 1936 Verbier', '+41277716622', 'pharmacy', 7.22912, 46.09585]
];
function showClinic(i) {
  const [n, a, p, k, x, y] = CLINICS[i];
  openSheet(n, `<div class="explain${k === 'doctor' ? ' warn' : ''}">${k === 'doctor' ? 'Doctors – call first if it isn’t urgent. For a serious accident on the slopes call <b>144</b>.' : 'Pharmacy – opening hours change with the season; call first.'}</div>
    <div class="row"><span class="grow"><b>${esc(a)}</b></span></div>
    <div class="btns"><a class="btn brand" href="tel:${p}">Call ${telFmt(p)}</a></div>` + actions([x, y], n, [x, y]), k === 'doctor' ? 'Medical centre' : 'Pharmacy', 'feature');
  highlight([[[x, y]]], k === 'doctor' ? '#dc2626' : '#16a34a');
}
whenStyle(() => {
  const cross = (fill) => makeIcon((g, s) => { g.fillStyle = fill; g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.roundRect ? g.roundRect(4, 4, s - 8, s - 8, 13) : g.rect(4, 4, s - 8, s - 8); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.fillRect(s / 2 - 4, 13, 8, s - 26); g.fillRect(13, s / 2 - 4, s - 26, 8); });
  if (!map.hasImage('clinic')) map.addImage('clinic', cross('#dc2626'), { pixelRatio: 2 });
  if (!map.hasImage('pharmacy')) map.addImage('pharmacy', cross('#16a34a'), { pixelRatio: 2 });
  map.addSource('clinics', { type: 'geojson', data: { type: 'FeatureCollection', features: CLINICS.map(([n, , , k, x, y], i) => ({ type: 'Feature', properties: { i, n, k }, geometry: { type: 'Point', coordinates: [x, y] } })) } });
  map.addLayer({ id: 'clinic', type: 'symbol', source: 'clinics', minzoom: 12,
    layout: { 'icon-image': ['case', ['==', ['get', 'k'], 'pharmacy'], 'pharmacy', 'clinic'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 15, 1], 'icon-allow-overlap': true,
      'text-field': ['step', ['zoom'], '', 13.5, ['get', 'n']], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.25], 'text-optional': true },
    paint: { 'text-color': ['case', ['==', ['get', 'k'], 'pharmacy'], '#15803d', '#b91c1c'], 'text-halo-color': '#fff', 'text-halo-width': 1.6 } });
  map.on('mouseenter', 'clinic', () => (map.getCanvas().style.cursor = 'pointer')); map.on('mouseleave', 'clinic', () => (map.getCanvas().style.cursor = ''));
});
document.addEventListener('click', e => { const b = e.target.closest('[data-clinic]'); if (!b) return; const i = +b.dataset.clinic; showClinic(i); setTimeout(() => fitView(new maplibregl.LngLatBounds([CLINICS[i][4], CLINICS[i][5]], [CLINICS[i][4], CLINICS[i][5]]), 15.5), 320); setBack(showEmergency); });
const telFmt = n => n.startsWith('+41') ? '0' + n.slice(3).replace(/(\d{2})(\d{3})(\d{2})(\d{2})/, '$1 $2 $3 $4') : n.length > 6 ? n.replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3') : n;
const fixAge = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'measured now' : `measured ${Math.round(s / 60)} min ago – updating…`; };
function paintSosPos() {
  if (!myPos || simOn || !sheetOpenFor('sos')) return;
  if (!$('sosPos')) { const y = $('sheetBody').scrollTop; closeSheet(); showEmergency(); $('sheetBody').scrollTop = y; return; }
  $('sosPos').textContent = `${myPos.lat.toFixed(5)}, ${myPos.lon.toFixed(5)}`;
  $('sosAcc').textContent = `Real GPS, on or off the runs · ± ${Math.round(myPos.acc || 0)} m · ${fixAge(myPos.t)}`;
}
async function showEmergency() {
  if (sheetOpenFor('sos')) return closeSheet();
  leaveSim(); freshFix();   // the real position, measured now
  const pos = myPos ? `${myPos.lat.toFixed(5)}, ${myPos.lon.toFixed(5)}` : '';
  openSheet('Emergency', `
    ${EMERGENCY.slice(0, 1).map(([n, t, sub], i) => `<a class="row sos-row${i === 0 ? ' main' : ''}" href="tel:${n}"><span class="num">${telFmt(n)}</span><span class="grow"><b>${esc(t)}</b>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</span><span class="call">Call</span></a>`).join('')}
    <div class="explain warn"><b>Accident on the slopes? Call 144.</b> Say where you are (run name, lift, the number on the nearest piste marker) and what happened. Mark the spot above the injured person with crossed skis.</div>
    ${pos ? `<div class="sos-pos"><div><small>Your position</small><b id="sosPos">${pos}</b><small id="sosAcc"></small><small id="sosAlt"></small></div><button class="btn alt" id="sosCopy">Copy</button></div>` : `<button class="row" id="sosLoc"><span class="grow"><b>📍 Show my exact position</b><div class="sub">To read out to rescuers</div></span></button>`}
    ${sosGroupHtml()}
    ${EMERGENCY.slice(1).map(([n, t, sub], i) => `<a class="row sos-row" href="tel:${n}"><span class="num">${telFmt(n)}</span><span class="grow"><b>${esc(t)}</b>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</span><span class="call">Call</span></a>`).join('')}
    <h3>Ski patrol – direct line</h3>
    ${PATROL.map(([n, t]) => `<a class="row sos-row" href="tel:${n}"><span class="num">${telFmt(n)}</span><span class="grow"><b data-raw>${esc(t)}</b></span><span class="call">Call</span></a>`).join('')}
    <p class="note">Nendaz, Veysonnaz and Siviez: call 144.</p>
    ${aidHtml()}
    <h3>Doctors & pharmacies</h3>
    ${CLINICS.map(([n, a, p, k], i) => `<div class="row docrow"><span class="grow"><b>${k === 'pharmacy' ? '💊' : '🩺'} ${esc(n)}</b><div class="sub">${esc(a)}</div></span><a class="btn alt sm" href="tel:${p}">${telFmt(p)}</a><button class="btn alt sm" data-clinic="${i}">Map</button></div>`).join('')}
    <p class="note">Numbers and addresses from the official Swiss, Rega and 4 Vallées tourist office lists. Opening hours change – call first if it isn’t urgent.</p>`, 'Switzerland · free from any phone', 'sos');
  bindSosGroup(); paintSosPos();
  if ($('sosCopy')) $('sosCopy').onclick = () => { navigator.clipboard && navigator.clipboard.writeText($('sosPos').textContent.replace(/\u200e/g, '')).then(() => status('Position copied', 2000)); };
  if ($('sosLoc')) $('sosLoc').onclick = () => { startGeo(); status('Finding you…', 3000); setTimeout(() => { if (sheetOpenFor('sos')) { closeSheet(); showEmergency(); } }, 3500); };
  if (myPos && $('sosAlt')) { const e = await elevAt([myPos.lon, myPos.lat]); if (e && $('sosAlt')) $('sosAlt').textContent = '≈ ' + nf(Math.round(e / 10) * 10) + ' m altitude'; }
}
$('btnSos').onclick = showEmergency;
// ---------- lift closing times: "time to head back" and late-lift warnings ----------
// Closing times come from the resort's official list (status.json). Last rides for some links are earlier –
// so we keep a 15-minute safety margin and always say "check the signs".
const SAFETY = 15 * 60;
const VILLAGES = PLACES.filter(p => /^Village|Resort/.test(p[1]));   // where people sleep
let home = store.get('home', 'Haute-Nendaz');
const homePlace = () => VILLAGES.find(p => p[0] === home) || VILLAGES[0];
function closeTime(fid) {   // today's closing time of a lift as a Date, or null
  if (!statusFresh()) return null;
  const s = stByFid.get(fid); if (!s || !s.hours || s.status === 'closed') return null;
  const m = s.hours.match(/(\d{1,2}):(\d{2})\s*$/); if (!m) return null;
  return swissToday(+m[1], +m[2]);
}
function liftName(st) { const L = LIFT[st.ltype] || { name: 'lift' }; return (st.name ? st.name + ' ' : '') + L.name.toLowerCase(); }
// for a list of steps starting now: the latest moment you can still set off, and which lift decides it
function deadlineOf(steps, startSec = 0) {
  let t = startSec, worst = null;
  for (const st of steps) {
    if (st.kind === 'lift') {
      const c = closeTime(st.fid);
      if (c) { const slack = (c - Date.now()) / 1000 - t - SAFETY; if (!worst || slack < worst.slack) worst = { slack, lift: liftName(st), close: c }; }
      t += stepSeconds(st, 'safe');
    } else t += stepSeconds(st, 'safe');
  }
  return worst;
}
function lateLifts(steps) {   // lifts on a route that will be closed when you get there
  let t = 0; const out = [];
  for (const st of steps) { if (st.kind === 'lift') { const c = closeTime(st.fid); if (c && Date.now() + t * 1000 > c.getTime()) out.push({ lift: liftName(st), close: c }); } t += stepSeconds(st, 'safe'); }
  return out;
}
// a route computed quietly (does not touch the route on screen)
async function quietRoute(target, from) {
  await buildGraph();
  const goals = await goalsFor(target);
  const r = findPath(await startsNear(from), goals); return r ? stepsOf(pathTo(r.prev, r.best)) : null;
}
const hm = d => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' });   // resort time
let backState = { level: 0, day: '' }, backBusy = false, lastBackCheck = 0;
async function checkHeadBack(force) {
  if (backBusy || !myPos || simOn || !DB.byId.size || !statusFresh()) return;
  const me = [myPos.lon, myPos.lat];
  if (!inArea(me) || (!force && Date.now() - lastBackCheck < 90000)) return;
  lastBackCheck = Date.now(); backBusy = true;
  try {
    const h = homePlace(); if (dist(me, [h[2], h[3]]) < 400) { showBack(null); return; }   // already home
    const steps = await quietRoute({ ll: [h[2], h[3]] }, me);
    const w = steps && deadlineOf(steps);
    if (backState.day !== todayKey()) backState = { level: 0, day: todayKey() };
    if (!w || w.slack > 45 * 60) { showBack(null); return; }
    const leaveBy = new Date(Date.now() + Math.max(0, w.slack) * 1000), mins = Math.round(w.slack / 60);
    const txt = w.slack <= 0 ? `Leave now for ${h[0]} – you may miss the ${w.lift} (closes ${hm(w.close)})` : `Head back to ${h[0]} by ${hm(leaveBy)} – ${w.lift} closes ${hm(w.close)}`;
    showBack(txt, w.slack <= 15 * 60);
    const lvl = w.slack <= 0 ? 3 : w.slack <= 15 * 60 ? 2 : w.slack <= 30 * 60 ? 1 : 0;
    if (lvl > backState.level) {
      backState.level = lvl; buzz([120, 80, 120]);
      if (voiceOn || navOn) say(w.slack <= 0 ? `Time to go back to ${h[0]} now. The ${w.lift} closes at ${hm(w.close)}.` : `Time to head back to ${h[0]} in ${mins} minutes.`);
      status(txt, 6000);
    }
  } catch (e) { console.warn('head back', e); }
  finally { backBusy = false; }
}
function showBack(text, urgent) {
  const el = $('backBar'); if (!el) return;
  el.hidden = !text || navOn; if (!text) return;
  el.classList.toggle('urgent', !!urgent); $('backTxt').textContent = text;
}
$('backBar').onclick = e => {
  if (e.target.closest('#backX')) { $('backBar').hidden = true; backState.level = 3; return; }
  const h = homePlace(); planRoute({ ll: [h[2], h[3]] }, h[0]);
};
setInterval(() => { if (document.visibilityState === 'visible') checkHeadBack(); }, 60000);
const homeSection = () => `<h3>Home base</h3><p class="note" style="margin-top:0">Where you sleep. The app tells you when to head back before the lifts close.</p><div class="seg wrap" id="homeSel">${VILLAGES.map(p => `<button data-home="${esc(p[0])}" class="${p[0] === homePlace()[0] ? 'sel' : ''}">${esc(p[0].replace(' · Médran', ''))}</button>`).join('')}</div>`;
function bindHome() { const el = $('homeSel'); if (el) el.onclick = e => { const b = e.target.closest('[data-home]'); if (!b) return; home = b.dataset.home; store.set('home', home); el.querySelectorAll('[data-home]').forEach(x => x.classList.toggle('sel', x === b)); backState.level = 0; checkHeadBack(true); }; }
function buzz(p) { try { navigator.vibrate && navigator.vibrate(p); } catch {} }

if (location.hostname === 'localhost') window.__back = { checkHeadBack, deadlineOf, quietRoute };
// ---------- group extras: SOS to friends, and "Meet up" ----------
// Both travel encrypted with the group key, like locations. Retained, so a phone that reconnects still gets them.
const SOS_TTL = 3 * 3600e3;
const sosIn = new Map();          // id -> {name, emoji, lat, lon, t}
let mySos = store.get('mySos', null), sosSeen = 0;
const meets = new Map();          // id -> {ll, name, at, by, t}
let meetMarker = null, meetDone = store.get('meetDone', 0);

let lastOuter = null, meetBarOff = 0;
const early = new Map();   // private invites that arrived before the member list (needed to open them)
function retryPrivate() { for (const [id, m] of [...early]) { early.delete(id); onGroupExtra('p', id, m); } }
async function onGroupExtra(kind, id, m) {   // m may be replaced below by a private copy
  if (location.hostname === 'localhost') lastOuter = m;
  if (kind === 's') {
    if (id === me.id) return;
    if (!m) { sosIn.delete(id); paintSos(); return; }
    if (m.id !== id || m.epoch !== K.epoch || typeof m.lat !== 'number' || Date.now() - m.t > SOS_TTL) return;
    const old = sosIn.get(id); sosIn.set(id, { name: okName(m.name), emoji: okEmoji(m.emoji) ? m.emoji : '', lat: m.lat, lon: m.lon, acc: +m.acc || 0, ft: +m.ft || m.t, t: m.t });
    paintSos();
    if (!old || old.t !== m.t) alertSos(id); else if (sheetOpenFor('sosin') && sosShown === id) showSosFrom(id);   // a newer position: refresh quietly
    return;
  }
  if (kind === 'p') {
    if (!m) { meets.delete(id); paintMeet(); return; }
    if (m.by !== id || m.epoch !== K.epoch) return;
    if (m.boxes) {   // a private invite: only the invited can open their own copy
      const box = m.boxes[me.id];
      if (!box) { meets.delete(id); paintMeet(); return; }
      if (!pubOf(id)) { early.set(id, m); return; }
      const d = await openFrom(id, box);
      if (!d || d.by !== id) return;
      m = { ...d, epoch: m.epoch };
    }
    if (!Array.isArray(m.ll) || typeof m.at !== 'number') return;
    if (id !== me.id && m.t <= meetDone) return;   // I already hid this one
    const was = currentMeet();
    const to = Array.isArray(m.to) ? m.to.map(String).slice(0, 60) : null;
    if (to && id !== me.id && !to.includes(me.id)) { meets.delete(id); paintMeet(); return; }   // not invited
    meets.set(id, { ll: [+m.ll[0], +m.ll[1]], name: String(m.name || 'Meeting point').slice(0, 60), at: m.at, by: id, byName: okName(m.byName), t: m.t, to });
    paintMeet();
    const now = currentMeet();
    if (now && now.by !== me.id && now.by === id && (!was || was.t !== now.t) && now.t > meetDone && Date.now() - now.t < 3 * 3600e3) { buzz([80, 60, 80]); status(`${now.byName} set a meet-up: ${now.name} at ${hm(new Date(now.at))}`, 6000); }
  }
}

// ---- SOS ----
// Always the real GPS position (myPos) – never the drawn one on the route, and never a simulated one.
let sosSent = null, sosWaiting = false;
function freshFix() {   // ask the phone to measure again right now; the usual updates keep running
  startGeo();
  if (navigator.geolocation) navigator.geolocation.getCurrentPosition(onPos, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
const sosMsg = async () => seal(K.G, { id: me.id, epoch: K.epoch, name: me.name || 'No name', emoji: me.emoji, lat: +myPos.lat.toFixed(6), lon: +myPos.lon.toFixed(6), acc: Math.round(myPos.acc || 0), ft: myPos.t, t: mySos.t });
async function sosTrack() {   // called on every real GPS fix: while my alert is on, better or newer positions follow it
  paintSosPos();
  if (sosWaiting) { sosWaiting = false; return sendSos(); }
  if (!mySos || !K.G || !approved() || Date.now() - mySos.t > SOS_TTL) return;
  const s = sosSent, now = Date.now();
  if (s && (now - s.at < 8000 || !(dist([s.lon, s.lat], [myPos.lon, myPos.lat]) > 15 || (myPos.acc || 0) < s.acc * 0.6 || myPos.t - s.ft > 120e3))) return;
  sosSent = { at: now, lat: myPos.lat, lon: myPos.lon, acc: myPos.acc || 0, ft: myPos.t };
  pubSure(K.base + '/s/' + me.id, await sosMsg());
}
async function sendSos() {
  if (!approved()) { status('Join a group first', 3000); return; }
  leaveSim();
  if (!myPos) { sosWaiting = true; freshFix(); status('Finding your exact position – the alert goes out as soon as it’s found. If someone is hurt, call 144 now.', 8000); return; }
  mySos = { t: Date.now() }; store.set('mySos', mySos); snapPos = null; paintArrow(); freshFix();
  sosSent = { at: 0, lat: myPos.lat, lon: myPos.lon, acc: myPos.acc || 0, ft: myPos.t };
  const ok = pubSure(K.base + '/s/' + me.id, await sosMsg());
  if (sharing === false) setSharing(true);
  publishLoc(true);
  status(ok ? 'Alert sent to your group with your location' : 'No signal – your group will get the alert as soon as there is. If someone is hurt, call 144 now.', 6000);
  buzz(200);
  if (sheetOpenFor('sos')) { closeSheet(); showEmergency(); }
}
function cancelSos() {
  mySos = null; sosSent = null; sosWaiting = false; store.set('mySos', null);
  if (K.base) clearTopic(K.base + '/s/' + me.id);
  status('Alert cancelled', 2500);
  if (sheetOpenFor('sos')) { closeSheet(); showEmergency(); }
}
const sosGroupHtml = () => !approved() ? '' : mySos && Date.now() - mySos.t < SOS_TTL
  ? `<div class="row sos-group on"><span class="grow"><b>${unsent.has(K.base + '/s/' + me.id) ? 'Waiting for signal to alert your group' : 'Your group has been alerted'}</b><div class="sub">Since ${hm(new Date(mySos.t))} · they see where you are</div></span><button class="btn alt sm" id="sosCancel">Cancel alert</button></div>`
  : `<button class="row sos-group" id="sosGroup"><span class="num">📣</span><span class="grow"><b>Alert my group</b><div class="sub">Sends your location to all your friends in the app</div></span></button>`;
function bindSosGroup() {
  if ($('sosGroup')) $('sosGroup').onclick = sendSos;
  if ($('sosCancel')) $('sosCancel').onclick = cancelSos;
}
function alertSos(id) {
  const s = sosIn.get(id); if (!s) return;
  if (tourAt >= 0) tourEnd();   // the tour lies above everything and would hide the alert
  buzz([400, 150, 400, 150, 400]);
  say(`${s.name} needs help.`, true);
  showSosFrom(id);
}
let sosShown = null;
function showSosFrom(id) {
  const s = sosIn.get(id); if (!s) return; sosShown = id;
  const f = friends.get(id), live = f && (f.ft || f.t) > s.ft, lat = live ? f.lat : s.lat, lon = live ? f.lon : s.lon, acc = live ? f.acc : s.acc, ft = live ? f.ft || f.t : s.ft;
  const d = myPos ? dist([myPos.lon, myPos.lat], [lon, lat]) : null;
  openSheet(`${s.emoji ? s.emoji + ' ' : ''}${s.name} needs help`, `
    <div class="explain warn"><b>${esc(s.name)} sent an emergency alert at ${hm(new Date(s.t))}.</b> If they may be hurt, call 144 and give their position below.</div>
    <div class="sos-pos"><div><small>Their position${d != null ? ' · ' + fmtM(d) + ' from you' : ''}</small><b id="sosTheir">${lat.toFixed(5)}, ${lon.toFixed(5)}</b><small>GPS${acc ? ' ± ' + Math.round(acc) + ' m' : ''} · measured at ${hm(new Date(ft))}</small></div><button class="btn alt" id="sosTheirCopy">Copy</button></div>
    <div class="btns"><button class="btn brand" data-nav="${lon},${lat}" data-label="${esc(s.name)}">Take me to ${esc(s.name)}</button></div>
    <div class="btns"><a class="btn alt" href="tel:144">Call 144</a><button class="btn alt" data-fly="${lon},${lat},16">Show on map</button></div>`, 'Emergency alert', 'sosin');
  $('sosTheirCopy').onclick = () => navigator.clipboard && navigator.clipboard.writeText($('sosTheir').textContent).then(() => status('Position copied', 2000));
}
function paintSos() {
  for (const [id, f] of friends) if (f.marker) f.marker.getElement().classList.toggle('sos', sosIn.has(id) && Date.now() - sosIn.get(id).t < SOS_TTL);
  const n = [...sosIn.values()].filter(s => Date.now() - s.t < SOS_TTL).length;
  $('btnSos').classList.toggle('alarm', n > 0);
}

// ---- Meet up ----
function currentMeet() {   // the newest meet-up that isn't over
  let best = null;
  for (const m of meets.values()) if (Date.now() < m.at + 3600e3 && (!best || m.t > best.t)) best = m;
  return best;
}
function paintMeet() {
  const m = currentMeet(), bar = $('meetBar');
  if (!m) { if (meetMarker) { meetMarker.remove(); meetMarker = null; } bar.hidden = true; return; }
  if (!meetMarker) { const el = document.createElement('div'); el.className = 'meetpin'; meetMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }); el.onclick = ev => { ev.stopPropagation(); showMeet(); centerOn(meetMarker.getLngLat().toArray()); }; }
  meetMarker.getElement().innerHTML = `<b>👋 ${hm(new Date(m.at))}</b><span></span>`;
  meetMarker.setLngLat(m.ll).addTo(map);
  bar.hidden = navOn || meetBarOff === m.t; $('meetTxt').textContent = `Meet at ${m.name} · ${hm(new Date(m.at))}`;
  document.body.classList.toggle('two-bars', !bar.hidden && !$('backBar').hidden);
}
$('meetBar').onclick = e => { if (e.target.closest('#meetX')) { const m = currentMeet(); meetBarOff = m ? m.t : 0; $('meetBar').hidden = true; return; } showMeet(); };

function pickMeetTime(ll, name) {
  if (!approved()) { status('Join a group to set a meet-up', 3000); return; }
  const people = groupPeople();
  const base = Math.ceil((Date.now() + 15 * 60e3) / (5 * 60e3)) * 5 * 60e3;
  const opts = [0, 15, 30, 45, 60, 90].map(k => base + k * 60e3);
  openSheet('Let’s meet', `<p class="note" style="margin-top:0">The friends you invite see the meeting point on their map, with the way there and when they’ll arrive.</p>
    <h3>Where</h3><div class="row"><span class="grow"><b>${esc(name)}</b></span></div>
    <h3>When</h3><div class="seg wrap" id="meetWhen">${opts.map((t, i) => `<button data-t="${t}" class="${i === 1 ? 'sel' : ''}">${hm(new Date(t))}</button>`).join('')}</div>
    <h3>Who</h3>${people.length ? `<div class="seg wrap" id="meetWho2"><button data-all class="sel">Everyone</button>${people.map(p => `<button data-id="${esc(p.id)}">${esc(p.emoji || '🙂')} ${esc(p.name)}</button>`).join('')}</div>
    <p class="note" style="margin-top:4px" id="meetWhoNote">The whole group is invited.</p>` : '<p class="note">Nobody else in the group yet.</p>'}
    <div class="btns"><button class="btn brand" id="meetSend">Send invite</button></div>`, '', 'meetset');
  const pick = new Set();
  if ($('meetWho2')) $('meetWho2').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.all !== undefined) pick.clear(); else pick.has(b.dataset.id) ? pick.delete(b.dataset.id) : pick.add(b.dataset.id);
    $('meetWho2').querySelectorAll('button').forEach(x => x.classList.toggle('sel', x.dataset.all !== undefined ? !pick.size : pick.has(x.dataset.id)));
    $('meetWhoNote').textContent = pick.size ? `Only ${pick.size === 1 ? 'this friend sees' : `these ${pick.size} friends see`} it.` : 'The whole group is invited.';
  };
  let at = opts[1];
  $('meetWhen').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; at = +b.dataset.t; $('meetWhen').querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b)); };
  $('meetSend').onclick = async () => {
    const to = pick.size ? [...pick] : null;
    const msg = { by: me.id, byName: me.name || 'No name', epoch: K.epoch, ll: [+ll[0].toFixed(6), +ll[1].toFixed(6)], name: String(name).slice(0, 60), at, t: Date.now(), to };
    let out = msg;
    if (to) {   // encrypt a separate copy for each invited friend (and one for me, for my other visits)
      const boxes = {};
      for (const id of [...to, me.id]) { const b = await sealTo(id, msg); if (!b) { status('One of the friends you picked needs to open the app once (or ask the admin to) before you can invite them privately.', 6000); return; } boxes[id] = b; }
      out = { by: me.id, epoch: K.epoch, boxes };
    }
    const ok = pubSure(K.base + '/p/' + me.id, await seal(K.G, out));
    meets.set(me.id, { ...msg, byName: me.name || 'You' }); paintMeet();
    closeSheet(); status(ok ? `Invite sent${to ? ` to ${to.length} friend${to.length > 1 ? 's' : ''}` : ''}: ${name} at ${hm(new Date(at))}` : 'No connection – friends will get it when you’re back online', 4000);
  };
}
async function showMeet() {
  const m = currentMeet(); if (!m) return;
  const mine = m.by === me.id, when = new Date(m.at);
  openSheet(`Meet at ${m.name}`, `<div class="row"><span class="grow"><b>${hm(when)}</b><div class="sub">Set by ${mine ? 'you' : esc(m.byName)} · ${m.to ? `${m.to.length + 1} people` : 'whole group'}</div></span><button class="btn alt sm" data-fly="${m.ll[0]},${m.ll[1]},16">Show</button></div>
    <div class="btns"><button class="btn brand" data-nav="${m.ll[0]},${m.ll[1]}" data-label="${esc(m.name)}">Take me there</button></div>
    <h3>Who gets there when</h3><div id="meetWho"><p class="note">Working out the routes…</p></div>
    <p class="note">Times are estimates from the runs and lifts on the way.</p>
    <div class="btns">${mine ? '<button class="btn alt" id="meetCancel">Cancel meet-up</button>' : ''}<button class="btn alt" id="meetHide">Hide</button></div>`, '', 'meet');
  if ($('meetCancel')) $('meetCancel').onclick = () => { clearTopic(K.base + '/p/' + me.id); meets.delete(me.id); paintMeet(); closeSheet(); status('Meet-up cancelled', 2500); };
  $('meetHide').onclick = () => { meetDone = m.t; store.set('meetDone', m.t); meets.delete(m.by); paintMeet(); closeSheet(); };
  const people = [];
  if (myPos) people.push({ name: 'You', emoji: me.emoji, ll: [myPos.lon, myPos.lat] });
  for (const f of friends.values()) if (f.t && Date.now() - f.t < 30 * 60e3 && (!m.to || m.to.includes(f.id) || f.id === m.by)) people.push({ name: f.name, emoji: f.emoji, ll: [f.lon, f.lat] });
  const rows = [];
  for (const p of people) {
    let txt = inArea(p.ll) ? 'No route found' : 'Not on the ski area', cls = '';
    if (dist(p.ll, m.ll) < 80) txt = 'Already there';
    else {
      const steps = await quietRoute({ ll: m.ll }, p.ll).catch(() => null);
      if (steps) {
        const sec = steps.reduce((a, s) => a + stepSeconds(s, 'avg'), 0), arr = new Date(Date.now() + sec * 1000);
        const late = (arr - when) / 60e3;
        txt = `≈ ${Math.round(sec / 60)} min · ${late > 2 ? `≈ ${Math.round(late)} min late` : 'on time'}`; cls = late > 2 ? 'late' : 'ok';
        if (lateLifts(steps).length) { txt += ' · a lift on the way may be closed'; cls = 'late'; }
      }
    }
    rows.push(`<div class="row"><span class="emo">${esc(p.emoji || '🙂')}</span><span class="grow"><b>${esc(p.name)}</b><div class="sub meet-${cls}">${txt}</div></span></div>`);
    if (!sheetOpenFor('meet')) return;
    $('meetWho').innerHTML = rows.join('');
  }
  if (!people.length) $('meetWho').innerHTML = '<p class="note">Nobody is sharing a location right now.</p>';
}
document.addEventListener('click', e => { const b = e.target.closest('[data-meet]'); if (!b) return; const [x, y] = b.dataset.meet.split(',').map(Number); pickMeetTime([x, y], b.dataset.label || 'here'); });
setInterval(() => { if (meets.size) paintMeet(); if (sosIn.size) paintSos(); }, 60000);
if (location.hostname === 'localhost') window.__grp = { ctx: () => ({ id: me.id, epoch: K.epoch }), outer: () => lastOuter, onGroupExtra, sosIn, meets, pickMeetTime, showMeet };

function groupPeople() {   // everyone in the group except me: roster names, plus anyone sharing a location
  const out = new Map();
  if (roster && roster.members) for (const [id, p] of Object.entries(roster.members)) if (id !== me.id) out.set(id, { id, name: okName(p.name), emoji: p.emoji });
  for (const f of friends.values()) if (!out.has(f.id)) out.set(f.id, { id: f.id, name: f.name, emoji: f.emoji });
  return [...out.values()];
}

// ---- one-to-one encryption between friends (ECDH with the keys the admin approved) ----
const myPriv = () => grp && (grp.role === 'admin' ? grp.adminPriv : grp.myPriv);
const pubOf = id => id === me.id ? (grp.role === 'admin' ? grp.adminPub : grp.myPub) : roster && roster.members && roster.members[id] && roster.members[id].pub;
async function sealTo(id, obj) {
  const p = pubOf(id); if (!p || !myPriv()) return null;
  return b64u(await seal(await pairKey(myPriv(), p, 'meet:' + me.id + '>' + id + ':' + K.epoch), obj));
}
async function openFrom(from, box) {
  const p = pubOf(from); if (!p || !myPriv() || typeof box !== 'string') return null;
  return unseal(await pairKey(myPriv(), p, 'meet:' + from + '>' + me.id + ':' + K.epoch), unb64u(box)).catch(() => null);
}
// ---------- closed marks, toilets, and hazards marked by the group ----------
// Toilets: only those really mapped in OpenStreetMap (looked up 30.12.2026) at most 350 m from our runs and lifts, seen one by one.
// Left out: a private golf club, one marked "check if really exists", and places that are not in the ski area. [id, x, y, place, note]
const TOILETS = [
  ['n2612252142', 7.19606, 46.06032, 'Bruson', ''], ['w880123846', 7.20052, 46.0545, 'Bruson · Moneyeu', ''], ['n2184300357', 7.21471, 46.07862, 'Le Châble', ''],
  ['n250155102', 7.21885, 46.12208, 'Savoleyres', ''], ['n304058376', 7.23359, 46.09352, 'Médran', ''], ['n11195729487', 7.23477, 46.14434, 'La Tzoumaz', ''],
  ['n8986220464', 7.25167, 46.12967, 'Vallon d’Arbi', ''], ['n250155103', 7.26808, 46.09935, 'Les Attelas', ''], ['n1068324641', 7.27012, 46.07993, 'La Chaux', ''],
  ['w1540023759', 7.28737, 46.18075, 'Haute-Nendaz', ''], ['n14058656007', 7.29063, 46.18244, 'Haute-Nendaz · Ecluses', ''], ['n250155106', 7.30194, 46.08498, 'Col des Gentianes', ''],
  ['n14124156897', 7.30409, 46.11335, 'Tortin', 'Paid'], ['n14058532294', 7.31592, 46.13537, 'Siviez', ''], ['n12628452126', 7.36676, 46.17999, 'Thyon · Mont Rouge', ''],
  ['n13647429911', 7.36743, 46.18108, 'Thyon · Le Tipi', ''], ['n9513369984', 7.37243, 46.18121, 'Thyon · Tsermetta', '']
];
const wcName = w => 'Toilets · ' + w[3];
function showToilet(i) {
  const w = TOILETS[i]; if (!w) return; const ll = [w[1], w[2]];
  openSheet(wcName(w), (w[4] ? `<div class="pills"><span class="pill soft">${w[4]}</span></div>` : '') + `<div id="fstats">${statTiles([['From you', myPos ? fmtM(dist([myPos.lon, myPos.lat], ll)) : '', 'straight line']])}</div>` + actions(ll, wcName(w), ll) +
    '<p class="note">Position from OpenStreetMap. It may be closed when the lifts are.</p>', 'Toilets', 'feature');
  highlight([[ll]], '#0e7490');
}
function showToilets() {
  const L = TOILETS.map((w, i) => [i, w, myPos ? dist([myPos.lon, myPos.lat], [w[1], w[2]]) : 0]).sort((a, b) => a[2] - b[2]);
  openSheet('Toilets', L.map(([i, w, d]) => `<button class="row" data-wc="${i}"><span class="ico" style="background:#0e7490">WC</span><span class="grow"><b data-raw>${esc(w[3])}</b>${w[4] ? `<div class="sub">${w[4]}</div>` : ''}</span>${myPos ? `<span class="sub">${fmtM(d)}</span>` : ''}</button>`).join('') +
    '<p class="note">Only toilets that are really mapped. Mountain restaurants have their own.</p>', myPos ? 'Nearest first' : '', 'toilets');
}
document.addEventListener('click', e => {
  if (e.target.closest('#openWc')) { showToilets(); setBack(() => $('btnSearch').onclick()); return; }
  const b = e.target.closest('[data-wc]'); if (!b) return;
  const w = TOILETS[+b.dataset.wc]; showToilet(+b.dataset.wc); setBack(showToilets); setTimeout(() => fitView(new maplibregl.LngLatBounds([w[1], w[2]], [w[1], w[2]]), 15.8), 320);
});
whenStyle(() => {
  if (!map.hasImage('wc')) map.addImage('wc', makeIcon((g, s) => { g.fillStyle = '#0e7490'; g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.roundRect ? g.roundRect(4, 4, s - 8, s - 8, 13) : g.rect(4, 4, s - 8, s - 8); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.font = '800 18px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('WC', s / 2, s / 2 + 1); }), { pixelRatio: 2 });
  map.addSource('wc', { type: 'geojson', data: { type: 'FeatureCollection', features: TOILETS.map((w, i) => ({ type: 'Feature', properties: { i }, geometry: { type: 'Point', coordinates: [w[1], w[2]] } })) } });
  map.addLayer({ id: 'wc', type: 'symbol', source: 'wc', minzoom: 13, layout: { 'icon-image': 'wc', 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.6, 15.5, 0.95], 'icon-allow-overlap': ['step', ['zoom'], false, 14.5, true], visibility: layerPrefs.wc === false ? 'none' : 'visible' } });
});

// ---- closed runs and lifts: a "no entry" sign along the line ----
const closedIcon = () => makeIcon((g, s) => { g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 3, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 6, 0, 7); g.fillStyle = '#dc2626'; g.fill(); g.fillStyle = '#fff'; g.fillRect(s * .25, s * .42, s * .5, s * .16); });
// Where the signs stand. A sign may only lie on its own line: next to an open run or lift (the zip line beside the Mont-Fort cable car) it looked
// as if that one were closed. So every spot gets the zoom from which there is room for the sign; where there never is, the pale line has to do.
const SIGN_PX = 17, MPP = z => 54330 / 2 ** z;   // metres in one point of the screen here
function closedSpots() {
  const line = f => f.geometry.type === 'LineString' && !f.properties.area && (f.properties.kind === 'lift' || f.properties.down === 1), shut = DB.features.filter(f => line(f) && f.properties.closed === 1); if (!shut.length) return [];
  const X = q => q[0] * 77250, Y = q => q[1] * 111320, C = 480, grid = new Map(), cell = (x, y) => x + '/' + y;   // the open lines, sorted into squares of 480 m
  for (const f of DB.features) { if (!line(f) || f.properties.closed === 1) continue; const c = f.geometry.coordinates;
    for (let i = 1; i < c.length; i++) { const s = [X(c[i - 1]), Y(c[i - 1]), X(c[i]), Y(c[i])], n = Math.ceil(Math.hypot(s[2] - s[0], s[3] - s[1]) / 120) || 1, seen = new Set();
      for (let j = 0; j <= n; j++) { const k = cell(Math.floor((s[0] + (s[2] - s[0]) * j / n) / C), Math.floor((s[1] + (s[3] - s[1]) * j / n) / C)); if (!seen.has(k)) { seen.add(k); (grid.get(k) || grid.set(k, []).get(k)).push(s); } } } }
  const room = (x, y) => { let b = C; const cx = Math.floor(x / C), cy = Math.floor(y / C); for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const s of grid.get(cell(cx + i, cy + j)) || []) { const dx = s[2] - s[0], dy = s[3] - s[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / L)) : 0; b = Math.min(b, Math.hypot(x - s[0] - t * dx, y - s[1] - t * dy)); } return b; };
  const out = [];
  for (const f of shut) { const c = f.geometry.coordinates, P = []; let s = 0;
    for (let i = 1; i < c.length; i++) { const d = dist(c[i - 1], c[i]), n = Math.max(1, Math.ceil(d / 30)); for (let j = i > 1 ? 1 : 0; j <= n; j++) { const q = [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * j / n, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * j / n]; P.push({ q, x: X(q), y: Y(q), s: s + d * j / n }); } s += d; }
    for (const p of P) p.r = room(p.x, p.y);
    const put = []; for (let z = 11; z <= 16; z++) { const m = MPP(z), ok = P.filter(p => p.r >= Math.min(C, SIGN_PX * m)).sort((a, b) => Math.min(b.r, 40 * m) - Math.min(a.r, 40 * m) || Math.abs(a.s - s / 2) - Math.abs(b.s - s / 2));
      for (const p of ok) if (put.every(o => Math.hypot(o.x - p.x, o.y - p.y) >= 170 * m)) { put.push(p); out.push({ type: 'Feature', properties: { z, r: Math.round(p.r), fid: f.properties.fid }, geometry: { type: 'Point', coordinates: p.q } }); } } }
  return out;
}
let signs = [], signsTilt = false;
const signData = () => { signs = closedSpots(); return { type: 'FeatureCollection', features: signs }; };
function closedSigns() { const s = map.style && map.getSource('closed'); if (s) { map.removeFeatureState({ source: 'closed' }); s.setData(signData()); signsClear(); } }
// Seen from the side things move together, and a cable hangs in front of other lines: then ask for twice the room, and hide a sign that an open cable crosses.
function signsClear() {   // after the phone took the graphics away there is no style until mapBack
  if (!map.style || !map.getLayer('closed') || !signs.length) return;
  const tilt = map.getPitch() > 25; if (tilt !== signsTilt) { signsTilt = tilt; map.setFilter('closed', ['>=', ['zoom'], tilt ? ['+', ['get', 'z'], 1] : ['get', 'z']]); }
  if (!cabOn) return;
  const B = map.getBounds(), shut = new Set(DB.features.filter(f => f.properties.closed === 1).map(f => f.properties.fid)), L = [...cabs].filter(([fid]) => !shut.has(fid)).map(([, { p }]) => p.map(q => cabOnScreen(q, q[2])));
  signs.forEach((s, i) => { const q = s.geometry.coordinates; if (!B.contains(q)) return; const h = elev(q), a = h == null ? null : cabOnScreen(q, h); if (!a) return;
    const hit = L.some(c => { for (let j = 1; j < c.length; j++) { const u = c[j - 1], v = c[j]; if (!u || !v) continue; const dx = v.x - u.x, dy = v.y - u.y, k = dx * dx + dy * dy, t = k ? Math.max(0, Math.min(1, ((a.x - u.x) * dx + (a.y - u.y) * dy) / k)) : 0; if (Math.hypot(a.x - u.x - t * dx, a.y - u.y - t * dy) < 13) return true; } return false; });
    if (!!s.hid !== hit) { s.hid = hit; map.setFeatureState({ source: 'closed', id: i }, { hid: hit }); } });
}
{ let t = 0; map.on('moveend', () => { clearTimeout(t); t = setTimeout(() => { if (!map.isMoving()) signsClear(); }, 250); }); }   // once, when the map rests
function addClosedLayer() {   // called once, when the runs and lifts are drawn
  if (map.getLayer('closed') || !map.getSource('osm')) return;
  if (!map.hasImage('closed')) map.addImage('closed', closedIcon(), { pixelRatio: 2 });
  map.addSource('closed', { type: 'geojson', generateId: true, data: signData() });
  map.addLayer({ id: 'closed', type: 'symbol', source: 'closed', filter: ['>=', ['zoom'], ['get', 'z']], minzoom: 11.5,
    layout: { 'icon-image': 'closed', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.55, 14, 0.85, 16, 1.05], 'icon-rotation-alignment': 'viewport', 'icon-pitch-alignment': 'viewport', 'icon-padding': 10 }, paint: { 'icon-opacity': ['case', ['boolean', ['feature-state', 'hid'], false], 0, 1] } }, map.getLayer('resto') ? 'resto' : undefined);
  for (const l of ['rent', 'wc', 'clinic', 'aid']) if (map.getLayer(l)) map.moveLayer(l);   // icons above the runs, whichever arrived first
}

// ---- hazards: ice, rocks… seen by everyone in my group, for the rest of the day ----
// Travel like the meet-ups: encrypted with the group key, one retained message per person holding all of that person's marks.
const HAZ = [['🧊', 'Ice'], ['🪨', 'Rocks'], ['🌱', 'Too little snow'], ['⚠️', 'Danger']];
const HAZ_TTL = 8 * 3600e3, HAZ_MAX = 6, hazIn = new Map(), hazPins = new Map();   // hazIn: person -> { name, list: [{ k, ll, t }] }
let hazHidden = store.get('hazHidden', []), hazTold = new Set();
const hazKey = (id, h) => id + ':' + h.t, hazFresh = h => Date.now() - h.t < HAZ_TTL;
let myHaz = store.get('myHaz', []).filter(hazFresh);
function hazAll() {
  const out = myHaz.filter(hazFresh).map(h => ({ ...h, by: me.id, key: hazKey(me.id, h) }));
  for (const [id, p] of hazIn) if (inRoster(id)) for (const h of p.list) if (hazFresh(h) && !hazHidden.includes(hazKey(id, h))) out.push({ ...h, by: id, name: p.name, key: hazKey(id, h) });
  return approved() ? out : [];
}
function onHazard(id, m) {
  if (id === me.id) return;
  if (!m) { hazIn.delete(id); paintHaz(); return; }
  if (m.by !== id || m.epoch !== K.epoch || !Array.isArray(m.list)) return;
  const list = m.list.slice(0, HAZ_MAX).filter(h => h && HAZ[h.k] && Array.isArray(h.ll) && h.ll.length === 2 && h.ll.every(Number.isFinite) && inArea(h.ll) && Number.isFinite(h.t) && h.t < Date.now() + 6e5 && hazFresh(h)).map(h => ({ k: h.k, ll: [h.ll[0], h.ll[1]], t: h.t }));
  const had = new Set((hazIn.get(id) || { list: [] }).list.map(h => h.t)), name = okName(m.name);
  hazIn.set(id, { name, list }); paintHaz();
  const now = list.find(h => !had.has(h.t) && Date.now() - h.t < 10 * 60e3 && !hazHidden.includes(hazKey(id, h)));
  if (now) { buzz([60, 40, 60]); const at = nearestNamed(now.ll); status(`${name} marked a hazard: ${HAZ[now.k][1]}${at ? ' near ' + at : ''}`, 5000); }
}
async function sendHaz() {
  myHaz = myHaz.filter(hazFresh).slice(-HAZ_MAX); store.set('myHaz', myHaz); paintHaz();
  if (!approved()) return false;
  if (!myHaz.length) return clearTopic(K.base + '/h/' + me.id);
  return pubSure(K.base + '/h/' + me.id, await seal(K.G, { by: me.id, epoch: K.epoch, name: me.name || 'No name', list: myHaz }));
}
function pickHazard(ll) {
  if (!approved()) { status('Join a group first', 3000); return; }
  openSheet('Mark a hazard', `<p class="note" style="margin-top:0">Your group sees it on the map for the rest of the day, and is warned when they get close.</p>
    ${HAZ.map(([e, n], k) => `<button class="row" data-haz="${k}"><span class="emo">${e}</span><span class="grow"><b>${n}</b></span></button>`).join('')}
    <div class="explain warn">Someone hurt? Call <b>144</b>. This mark only reaches your group, not the ski patrol.</div>`, nearestNamed(ll) ? 'Near ' + nearestNamed(ll) : '', 'hazset');
  $('sheetBody').querySelectorAll('[data-haz]').forEach(b => b.onclick = async () => {
    const h = { k: +b.dataset.haz, ll: [+ll[0].toFixed(6), +ll[1].toFixed(6)], t: Date.now() }; myHaz.push(h); hazTold.add(hazKey(me.id, h));
    closeSheet(); removePin(); const ok = await sendHaz();
    status(ok ? 'Marked – your group sees it' : 'No signal – your group will see it as soon as there is', 3500);
  });
}
function hazardHere() {   // from the friends screen: the real GPS position, never the drawn or simulated one
  if (!myPos || simOn) { startGeo(); status('Waiting for GPS…', 3000); return; }
  pickHazard([myPos.lon, myPos.lat]);
}
function showHazard(key) {
  const h = hazAll().find(x => x.key === key); if (!h) return; const mine = h.by === me.id, at = nearestNamed(h.ll);
  openSheet(HAZ[h.k][0] + ' ' + HAZ[h.k][1], `${statTiles([['From you', myPos ? fmtM(dist([myPos.lon, myPos.lat], h.ll)) : '', 'straight line'], ['Marked at', hm(new Date(h.t))]])}
    <p class="note">${mine ? 'Marked by you' : `Marked by ${esc(h.name)}`}. It may have changed since.</p>
    <div class="btns"><button class="btn alt" id="hazX">${mine ? 'Remove for everyone' : 'Hide on my map'}</button></div>`, at ? 'Near ' + at : '', 'hazard');
  $('hazX').onclick = () => { if (mine) { myHaz = myHaz.filter(x => x.t !== h.t); sendHaz(); } else { hazHidden = [...hazHidden, h.key].slice(-60); store.set('hazHidden', hazHidden); paintHaz(); } closeSheet(); };
}
function paintHaz() {
  const all = hazAll(), keys = new Set(all.map(h => h.key));
  for (const [k, mk] of hazPins) if (!keys.has(k)) { mk.remove(); hazPins.delete(k); }
  for (const h of all) if (!hazPins.has(h.key)) {
    const el = document.createElement('div'); el.className = 'hazpin'; el.innerHTML = `<b>${HAZ[h.k][0]}</b><span></span>`; el.setAttribute('role', 'button'); el.setAttribute('aria-label', HAZ[h.k][1]);
    el.addEventListener('click', ev => { ev.stopPropagation(); showHazard(h.key); centerOn(h.ll); });
    hazPins.set(h.key, new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(h.ll).addTo(map));
  }
}
function hazardNear() {   // on every real GPS fix: one warning for each hazard, 150 m before it
  if (!myPos || (myPos.acc || 0) > 60) return;
  for (const h of hazAll()) {
    if (hazTold.has(h.key) || dist([myPos.lon, myPos.lat], h.ll) > 150) continue;
    hazTold.add(h.key); buzz([120, 60, 120]); status(`Careful, hazard ahead: ${HAZ[h.k][1]}`, 5000); if (navOn && voiceOn) say(`Careful, hazard ahead: ${HAZ[h.k][1]}`);
  }
}
function forgetHaz() { hazIn.clear(); myHaz = []; store.set('myHaz', myHaz); paintHaz(); }   // left the group
setInterval(() => { if (hazPins.size) paintHaz(); }, 60000);
if (location.hostname === 'localhost') window.__haz = { onHazard, hazAll, pickHazard, TOILETS, near: hazardNear, forget: forgetHaz, seat: id => { roster = roster || { members: {} }; roster.members[id] = { name: id }; } };
// ---------- the snowman: answers common questions from what the app already knows. No AI, no server, works without signal, says so when it doesn't know ----------
const SNOW = '<svg viewBox="0 0 64 70" aria-hidden="true"><defs><radialGradient id="snG" cx=".38" cy=".28" r=".85"><stop offset=".45" stop-color="#fff"/><stop offset="1" stop-color="#c3dcec"/></radialGradient></defs><ellipse cx="32" cy="55" rx="23" ry="14" fill="url(#snG)"/><g class="sn-h"><circle cx="32" cy="26" r="21" fill="url(#snG)"/><g class="sn-e"><circle cx="25" cy="23" r="2.700" fill="#17323a"/><circle cx="40" cy="23" r="2.700" fill="#17323a"/></g><path d="M31.500 26.500c4-.6 9 .4 13.500 3.200-4.500 1.800-9.500 2.200-13 1.300-2.200-.8-2.200-4-.5-4.500z" fill="#f58a2e"/><path d="M25 33.500c3 3.600 8 4.200 11.500 1.800" fill="none" stroke="#17323a" stroke-width="2.200" stroke-linecap="round"/></g><path class="sn-t" d="M42 48c5 3 7 8 6 15l-8 1c.5-6-.5-10-4-13z" fill="#0a5c6c"/><path d="M14 42c10 6.500 26 6.500 36 0 2.500 2 2.500 5.500 0 7.500-11 6-25 6-36 0-2.500-2-2.500-5.500 0-7.500z" fill="#0b7285"/></svg>';
// a whole Hebrew word, with or without ו/ה/ב/ל/כ/מ/ש in front (\b knows only Latin letters)
const heb = w => `(?:^|[^\\u05d0-\\u05ea])[והבלכמש]{0,3}(?:${w})(?![\\u05d0-\\u05ea])`;
const ASK_RE = Object.fromEntries(Object.entries({
  sos: `פצוע|נפצע|פציע|תאונה|חילוץ|דחוף|הצילו|שבור לי|${heb('שבר|שברה|שברתי|נשבר|נשברה')}|מדמם|מחוסר הכרה|לא נושם|${heb('דם|אמבולנס|חירום')}|נקבר|\\bsos\\b|emergency|\\bhurt\\b|injur|accident|ambulance|rescue|unconscious|bleeding`,
  signs: `${heb('שלט|שלטים|השלטים|תמרור|תמרורים')}|\\bsigns?\\b`,
  right: `זכות קדימה|right of way|\\bpriority\\b`,
  pass: `לעקוף|עוקפים|עקיפה|overtak`,
  join: `(?:נכנסים|להיכנס|להכנס|כניסה|מצטרפים) ל(?:תוך ה)?מסלול|(?:join|enter) a run`,
  stop: `(?:מותר|אפשר) (?:לי |לנו )?לעצור|איפה (?:לעצור|עוצרים)|(?:can|may|allowed|where).*\\bto stop\\b|(?:can|may) (?:i|we) stop`,
  rules: `${heb('כללים|הכללים|חוקים|החוקים|כללי המסלול|כללי הסקי|חוקי הסקי|חוקי המסלול')}|\\brules?\\b`,
  clinic: `רופא|מרפאה|בית מרקחת|תרופ|כואב|כאבים|doctor|clinic|pharmac|medicine|\\bpain`,
  ava: `מפול|מחוץ למסלול|אוף פיסט|avalanche|off.?piste`,
  rent: `השכר|לשכור|לשכיר|שוכרים|חנות (?:ה)?(?:סקי|ספורט)|חנויות (?:ה)?(?:סקי|ספורט)|נעל.{0,15}לוחצ|\\brent|\\bhire\\b|ski shop`,
  wc: `שירותים|שרותים|בית שימוש|toilet|restroom|bathroom|\\bwc\\b`,
  food: `מסעד|לאכול|אוכל|רעב|צהריים|(?:^|[^\\u05d0-\\u05ea])[הלב]?בר(?:ים)?(?![\\u05d0-\\u05ea])|${heb('קפה|פאב|בירה|שוקו|לשתות')}|restaurant|\\beat\\b|food|hungry|lunch|coffee|\\bcaf|\\bbar\\b|\\bpub\\b|drink`,
  back: `לחזור|חזרה|חוזרים|הביתה|מעלית ה?אחרונה|רכבל ה?אחרון|last lift|(?:go|get|head) (?:back|home)|way back|back home`,
  open: `פתוח|פתוחים|פתוחות|סגור|נסגר|נפתח|נפתחת|\\bopen|\\bclose`,
  friends: `חבר(?:ים|יי|ות|ה)?(?![\\u05d0-\\u05ea])|חבריי|הקבוצה|friend|my group`,
  wx: `מזג|טמפרט|תחזית|מעלות|${heb('שלג|שמש|רוח|גשם|ערפל')}|(?:^|[^\\u05d0-\\u05ea])(?:קר|חם)(?![\\u05d0-\\u05ea])|weather|forecast|\\bsnow(?!man)|\\bwind|\\bcold\\b|temperature|\\bsun`,
  close: `(?:מתי|עד מתי|באיזו שעה|שעות).*(?:רכבל|מעלית|מעליות).*(?:נסגר|סוגר|פתוח|עובד)|(?:מתי|עד מתי|באיזו שעה).*(?:נסגר|סוגר|פתוח|עובד).*(?:רכבל|מעלית|מעליות)|(?:when|what time|until when).*(?:lift|gondola).*(?:clos|open)|(?:when|what time).*clos.*(?:lift|gondola)`,
  meet: `להיפגש|להפגש|ניפגש|נפגש|נפגשים|מפגש|\\bmeet`,
  nav: `לנווט|מנווט|ניווט|navigat|directions`,
  cams: `מצלמ|שידור חי|webcam|\\bcameras?\\b`,
  stats: `גלשתי|מהירות|כמה קילומטר|סטטיסטיקה|how (?:far|fast)|my speed|top speed|skied`,
  where: `איפה אני(?! יכול)|איפה אנחנו(?! יכול)|המיקום שלי|where am i|where are we|my location`,
  hazard: `סכנה|לסמן|סימון|hazard|\\bmark`,
  offline: `בלי קליטה|אין קליטה|אינטרנט|לשמור את המפה|להוריד את המפה|offline|no signal|save the map`,
  colors: `צבע|colou?r|legend|מקרא`,
  lift: `רכבל|מעלית|מעליות|gondola|chairlift|cable car|\\blifts?\\b`,
  run: `מסלול|\\bruns?\\b|\\bslopes?\\b|piste`,
  thanks: `תודה|אלוף|\\bthanks?\\b|thank you`,
  hello: `${heb('שלום|היי|הי|אהלן|הלו')}|מה (?:נשמע|קורה|שלומך)|(?:בוקר|ערב|צהריים|לילה) טוב|\\b(?:hello|hi|hey)\\b|good (?:morning|evening)`
}).map(([k, v]) => [k, new RegExp(v, 'i')]));
const ASK_COLOR = [[/כחול|(?:^|\s)[הל]?קל(?:ים|ה)?(?![\u05d0-\u05ea])|מתחיל|\bblue\b|\beasy\b|beginner/i, ['novice', 'easy'], 'blue'], [/אדומ|אדום|\bred\b/i, ['intermediate'], 'red'], [/שחור|\bblack\b/i, ['advanced', 'expert'], 'black']];
// how people write the places in Hebrew
const ASK_PLACE = [[/ורבייה|ורביה|וורביי?ה/, 'Verbier · Médran'], [/נא?נדא?[הז]?(?![\u05d0-\u05ea])/, 'Haute-Nendaz'], [/סיביי?(?:[זה]|(?![\u05d0-\u05ea]))/, 'Siviez'], [/ו?ויסונ[אה]?ז?(?![\u05d0-\u05ea])/, 'Veysonnaz'], [/טיון|תיון/, 'Thyon 2000'], [/מון[ -]?פורט?/, 'Mont-Fort'], [/מון[ -]?[זג]['׳]?לה/, 'Mont Gelé'], [/צומא?ז/, 'La Tzoumaz'], [/ברוסון/, 'Bruson'], [/טרא?קוא?ה/, 'Tracouet'], [/פלאן? דו פו/, 'Plan du Fou'], [/[זג]['׳]?נטיאן/, 'Col des Gentianes']];
const ASK_STOP = /\b(where|what|when|which|how|who|why|is|are|am|was|the|a|an|to|of|in|on|at|from|for|near|nearest|closest|next|i|we|me|my|you|your|can|could|do|does|get|go|going|take|show|find|there|here|it|this|that|and|or|please|today|now|open|opened|opens|closed|close|closes|run|runs|lift|lifts|slope|piste|restaurant|restaurants|cafe|bar|gondola|chairlift|have|need|should|time|long|far|way|best|good|any|some|with|will|be|tell|about|know|toilet|toilets|eat|blue|red|black|easy|number)\b/gi;
const latinIn = q => q.replace(ASK_STOP, ' ').replace(/[^A-Za-z\u00c0-\u024f0-9'’\- ]/g, ' ').replace(/(^| )[^ ]{1,2}(?= |$)/g, ' ').replace(/\s+/g, ' ').trim();
function askPlace(q) {
  const h = ASK_PLACE.find(([re]) => re.test(q)); if (h) return PLACES.find(p => p[0] === h[1]);
  const l = latinIn(q); return l.length > 3 && PLACES.find(p => fuzzy(p[0], l)) || null;
}
function askNamed(q) {   // runs, lifts and restaurants named in the question, each once
  const said = latinIn(q), l = said.replace(/^(?:les?|la|du|des) /i, ''), n = (q.match(/(?:מסלול|\brun)\s*(?:מספר|number|no\.?)?\s*(\d{1,3})(?!\d)/i) || [])[1], ln = norm(l), seen = new Set(), out = [];
  if (l.length < 4 && !n) return out;
  for (const [fid, f] of DB.byId) {
    const t = f.tags, name = t['piste:name'] || t.name || '', ref = t['piste:ref'] || t.ref || '';
    if (!['lift', 'piste', 'resto', 'station'].includes(f.kind) || f.kind === 'piste' && t['piste:type'] !== 'downhill') continue;
    if (!(l.length >= 4 && name && fuzzy(name, l)) && !(n && f.kind === 'piste' && ref === n)) continue;
    const k = f.kind + norm(name) + ref + (t['piste:difficulty'] || ''); if (seen.has(k)) continue; seen.add(k);
    out.push({ fid, f, name: name || 'Run ' + ref, hit: norm(name) === ln || norm(name) === norm(said) ? 0 : norm(name).includes(ln) ? 1 : 2 });
  }
  out.sort((a, b) => a.hit - b.hit); return out.filter(x => x.hit === out[0].hit).slice(0, 4);
}
// ---- pieces of an answer ----
const askP = t => `<p>${t}</p>`, askN = t => `<p class="note">${t}</p>`, askGo = (id, t, cls = 'alt') => `<button class="btn ${cls}" data-go="${id}">${t}</button>`;
const askNav = (ll, name) => `<button class="btn brand" data-nav="${ll[0]},${ll[1]}" data-label="${esc(name)}">Take me there</button>`;
const askRow = (attr, name, sub, right) => `<button class="row" ${attr}><span class="grow"><b data-raw>${esc(name)}</b>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</span>${right ? `<span class="sub">${right}</span>` : ''}</button>`;
const askHere = () => myPos && inArea([myPos.lon, myPos.lat]) ? [myPos.lon, myPos.lat] : null;
const askLocate = () => myPos ? '' : '<button class="btn alt" data-locate>Use my location</button>';
function askNear(list, place, none) {   // [{ll, attr, name, sub}] → the three nearest and a way to the first
  const me = place ? null : askHere(), c = map.getCenter(), from = place ? [place[2], place[3]] : me || [c.lng, c.lat];
  const L = list.map(x => ({ ...x, d: dist(from, x.ll) })).sort((a, b) => a.d - b.d).slice(0, 3); if (!L.length) return askP(none);
  return askP(place ? `Nearest to ${esc(place[0])}, in a straight line:` : me ? 'Nearest to you, in a straight line:' : 'I don’t have your position on the mountain. Nearest to the middle of the map, in a straight line:') + L.map(x => askRow(x.attr, x.name, x.sub, fmtM(x.d))).join('') + (L[0].shut ? '' : askNav(L[0].ll, L[0].label || L[0].name)) + (place || me ? '' : askLocate());
}
const nearestOn = (f, from) => f.coords.reduce((b, p) => dist(p, from) < dist(b, from) ? p : b, f.coords[0]);
const askOnce = L => { const seen = new Set(); return L.filter(x => !seen.has(x.name) && seen.add(x.name)); };   // one run is many pieces on the map
const inTime = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
const askHours = f => { const o = f.tags.opening_hours, h = o && hoursToday(o); return h && (h !== o || /^24/.test(o)) ? h : AMEN[f.tags.amenity] || ''; };   // hours that can't be read simply are left out
const askKind = f => f.kind === 'lift' ? (LIFT[f.ltype] || {}).name || 'Lift' : (DIFF[f.tags['piste:difficulty']] || DIFF_UNKNOWN).ch + ' run';
const askStatus = fid => { const s = stByFid.get(fid); if (!statusFresh()) return 'I don’t have today’s list, so I don’t know if it’s open.'; if (!s) return 'It isn’t in the resort’s list, so I don’t know if it’s open.';
  return s.status === 'closed' ? closedTxt() : (s.status === 'open' ? 'Open today' : 'Due to open today') + (s.hours ? ' · ' + s.hours.replace('-', '–') : ''); };
// every question that can be tapped: [which answer, what it needs, the words]
const ASK_Q = {
  wc: ['wc', '', 'Where are the nearest toilets?'], rent: ['rent', '', 'Where can I rent equipment?'], food: ['food', '', 'Find a place to eat'], cafe: ['food', 'coffee', 'Coffee nearby'], bar: ['food', 'bar', 'A bar nearby'],
  lift: ['lift', '', 'The nearest lift'], blue: ['run', 'blue', 'A blue run nearby'], red: ['run', 'red', 'A red run nearby'], black: ['run', 'black', 'A black run nearby'], where: ['where', '', 'Where am I?'],
  open: ['open', '', 'What’s open today?'], close: ['close', '', 'When do the lifts close?'], back: ['back', '', 'When should I head back?'], wx: ['wx', '', 'Today’s weather'], wx1: ['wx', 'tomorrow', 'Tomorrow’s weather'], cams: ['cams', '', 'See the mountain live'], ava: ['ava', '', 'Avalanche danger'], stats: ['stats', '', 'How much did I ski today?'],
  friends: ['friends', '', 'Where are my friends?'], meet: ['meet', '', 'How do we set a meeting point?'], hazard: ['hazard', '', 'How do I mark a hazard?'],
  right: ['right', '', 'Who has right of way?'], pass: ['pass', '', 'How do I overtake?'], stop: ['stop', '', 'Where may I stop?'], join: ['join', '', 'How do I join a run?'], signs: ['signs', '', 'What does this sign mean?'], rules: ['rules', '', 'The ten FIS rules'], accident: ['accident', '', 'What do I do in an accident?'],
  nav: ['nav', '', 'How do I get directions?'], colors: ['colors', '', 'What do the colours mean?'], offline: ['offline', '', 'What works without signal?'], clinic: ['clinic', '', 'I need a doctor'], sos: ['sos', '', 'Someone is hurt']
};
const ASK_ALL = [['Around me', ['wc', 'rent', 'food', 'cafe', 'bar', 'lift', 'blue', 'red', 'black', 'where']], ['Today', ['open', 'close', 'back', 'wx', 'wx1', 'cams', 'ava', 'stats']], ['With friends', ['friends', 'meet', 'hazard']], ['Rules of the slope', ['right', 'pass', 'stop', 'join', 'signs', 'rules', 'accident']], ['Help', ['nav', 'colors', 'offline', 'clinic', 'sos']]];
// what people usually want to know after each answer
const ASK_NEXT = { wc: ['food', 'lift'], rent: ['wc', 'lift'], food: ['wc', 'cafe', 'bar'], run: ['open', 'lift'], lift: ['close', 'back'], open: ['close', 'wx'], close: ['back', 'open'], back: ['close', 'wx1'], friends: ['meet', 'back'], meet: ['friends', 'food'], wx: ['wx1', 'cams', 'wx'], cams: ['wx', 'ava'], ava: ['wx', 'open'], stats: ['friends', 'back'], where: ['lift', 'wc'], hazard: ['friends', 'ava'], nav: ['colors', 'offline'], offline: ['nav', 'colors'], colors: ['blue', 'signs'], right: ['pass', 'stop'], pass: ['right', 'join'], stop: ['join', 'signs'], join: ['right', 'stop'], signs: ['colors', 'rules'], rules: ['right', 'signs'], named: ['open', 'close'], place: ['open', 'back'], thanks: ['open', 'food'] };
const askChips = (L, more = true) => `<div class="askchips">${L.map(k => `<button data-ask="${k}">${ASK_Q[k][2]}</button>`).join('')}${more ? '<button data-ask="all" class="more">More questions</button>' : ''}</div>`;
function askStart() {   // the first four fit the time of day at the resort
  const h = +new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/Zurich' }), who = grp ? 'friends' : 'lift';
  return h >= 17 || h < 5 ? ['wx1', 'food', 'stats', grp ? 'friends' : 'open'] : h >= 14 ? ['back', 'wc', 'close', who] : h >= 11 ? ['food', 'wc', 'back', who] : ['open', 'wx', 'wc', who];
}
const askNext = it => { const tm = it[0] === 'wx' && /מחר(?!תיים)|tomorrow/i.test(it[1]), L = (ASK_NEXT[it[0]] || []).filter(k => ASK_Q[k][0] !== it[0] || (it[0] === 'wx' ? tm === (k === 'wx') : ASK_Q[k][1] !== it[1])).slice(0, 2); return L.length ? `<div class="asknext">${askChips(L)}</div>` : ''; };

const ASK = {
  sos: () => askP('<b>In an emergency don’t wait for me.</b> Here are your exact position, the rescue numbers and the alert to your group:') + askGo('btnSos', 'Emergency help', 'red'),
  clinic: (q, pl) => askNear(CLINICS.map((c, i) => ({ ll: [c[4], c[5]], attr: `data-clinic="${i}"`, name: c[0], sub: c[3] === 'doctor' ? 'Medical centre' : 'Pharmacy' })), pl, '') + askN('Call before you go. Is it serious? Use Emergency:') + askGo('btnSos', 'Emergency help', 'red'),
  rent: (q, pl) => askNear(SHOPS.map((s, i) => ({ ll: [s[1], s[2]], attr: `data-shop="${i}"`, name: s[3], sub: s[4] })), pl, '') + askN('Call before you go: I don’t know if it’s open right now.'),
  wc: (q, pl) => askNear(TOILETS.map((w, i) => ({ ll: [w[1], w[2]], attr: `data-wc="${i}"`, name: w[3], sub: w[4], label: wcName(w) })), pl, ''),
  food: (q, pl) => { const want = /(?:^|\s)[והבל]{0,2}(?:בר|פאב|בירה)(?![\u05d0-\u05ea])|\bbar\b|\bpub\b|beer/i.test(q) ? /^(bar|pub)$/ : /קפה|שוקו|coffee|\bcaf/i.test(q) ? /^cafe$/ : /^(restaurant|cafe|fast_food)$/, L = [];
    for (const [fid, f] of DB.byId) if (f.kind === 'resto' && (f.ski || pl) && f.tags.name && want.test(f.tags.amenity)) L.push({ ll: f.coords[0], attr: `data-fid="${esc(fid)}"`, name: f.tags.name, sub: askHours(f) });
    return askNear(L, pl, 'I didn’t find one on the map.') + askN('I can’t tell if they’re open right now – call first or look at the sign.'); },
  run: (q, pl) => { const c = ASK_COLOR.find(([re]) => re.test(q)), me = pl ? [pl[2], pl[3]] : askHere() || map.getCenter().toArray(), L = [];
    for (const [fid, f] of DB.byId) { const t = f.tags; if (f.kind !== 'piste' || f.area || t['piste:type'] !== 'downhill' || !(t['piste:name'] || t.name) || isClosed(fid) || c && !c[1].includes(t['piste:difficulty'])) continue;
      const d = DIFF[t['piste:difficulty']] || DIFF_UNKNOWN; L.push({ ll: nearestOn(f, me), attr: `data-fid="${esc(fid)}"`, name: t['piste:name'] || t.name, sub: d.ch + ' · ' + d.name }); }
    return askNear(askOnce(L.sort((a, b) => dist(me, a.ll) - dist(me, b.ll))), pl, 'I didn’t find one on the map.') + askN(statusFresh() ? 'Without the ones the resort says are closed.' : 'I don’t have today’s list, so some may be closed.'); },
  lift: (q, pl) => { const me = pl ? [pl[2], pl[3]] : askHere() || map.getCenter().toArray(), L = [];
    for (const [fid, f] of DB.byId) if (f.kind === 'lift' && NAV_LIFTS.has(f.ltype) && f.tags.name && !isClosed(fid)) L.push({ ll: f.coords[0], attr: `data-fid="${esc(fid)}"`, name: f.tags.name, sub: (LIFT[f.ltype] || {}).name || 'Lift' });
    return askNear(askOnce(L.sort((a, b) => dist(me, a.ll) - dist(me, b.ll))), pl, 'I didn’t find one on the map.') + askN(statusFresh() ? 'Without the ones the resort says are closed.' : 'I don’t have today’s list, so some may be closed.'); },
  close: (q, pl) => { if (!statusFresh()) return askP('I don’t have today’s closing times, so I can’t say when. Look at the signs at the lifts.');
    const me = pl ? [pl[2], pl[3]] : askHere() || map.getCenter().toArray(), L = [];
    for (const [fid, f] of DB.byId) { const c = f.kind === 'lift' && NAV_LIFTS.has(f.ltype) && f.tags.name && !isClosed(fid) && closeTime(fid); if (c) L.push({ shut: c < Date.now(), ll: f.coords[0], attr: `data-fid="${esc(fid)}"`, name: f.tags.name, sub: c < Date.now() ? `Closed at ${hm(c)}` : `Closes at ${hm(c)}` }); }
    return askNear(askOnce(L.sort((a, b) => dist(me, a.ll) - dist(me, b.ll))), pl, 'I don’t have today’s closing times, so I can’t say when. Look at the signs at the lifts.') + (L.length ? askN('The sign at the lift always comes first.') : ''); },
  meet: () => askP(grp ? 'Press and hold the map where you want to meet, then tap “👋 Let’s meet”. Your friends see the place, the way there and when each one arrives.' : 'You need a group for that. After you start or join one, press and hold the map where you want to meet.') + askGo('friendsBtn', 'Friends', 'brand'),
  nav: () => askP('Tap a run, a lift or a restaurant on the map, or search for it, and then “Take me there”.') + askGo('btnSearch', 'Search', 'brand'),
  cams: () => askP('The resorts’ live cameras are at the bottom of the weather window. They need signal.') + askGo('btnWx', 'Weather', 'brand'),
  open: () => { if (!ST || !statusFresh()) return askP('I don’t have today’s list, so I don’t know what’s open. It needs a moment of signal.');
    const l = ST.lifts.filter(runningToday).length, rs = (ST.slopes || []).filter(x => !isLink(x)), r = rs.filter(runningToday).length;
    return askP(stEarly() ? `Open or due to open today: ${l} of ${ST.lifts.length} lifts and ${r} of ${rs.length} runs.` : `Open today: ${l} of ${ST.lifts.length} lifts and ${r} of ${rs.length} runs.`) + '<button class="btn brand" id="openToday">See what’s closed</button>'; },
  back: async () => { const h = homePlace(), me = askHere(), set = store.get('home', null) ? '' : askN(`I’m counting on you sleeping in ${esc(h[0])}. You can change it in Settings.`), go = `<button class="btn brand" data-nav="${h[2]},${h[3]}" data-label="${esc(h[0])}">Take me back</button>`;
    if (!me) return askP(myPos ? 'You’re not on the mountain right now, so I can’t work it out.' : 'To work it out I need to know where you are.') + askLocate();
    if (dist(me, [h[2], h[3]]) < 400) return askP(`You’re already in ${esc(h[0])}.`) + set;
    if (!statusFresh()) return askP('I don’t have today’s closing times, so I can’t say when. Look at the signs at the lifts.') + go + set;
    const steps = await quietRoute({ ll: [h[2], h[3]] }, me); if (!steps) return askP(`I didn’t find a way to ${esc(h[0])} on the runs and lifts that are open.`) + set;
    const w = deadlineOf(steps), sign = askN('With a quarter of an hour to spare. The sign at the lift always comes first.');
    if (!steps.some(s => s.kind === 'lift')) return askP(`You can ski to ${esc(h[0])} without a lift.`) + go + set;
    if (!w) return askP('I don’t know when the lifts on the way close. Look at the signs.') + go + set;
    if (w.close < Date.now()) return askP(`The ${esc(w.lift)} on the way closed at ${hm(w.close)}. Ask the lift staff how to get back.`) + set;
    return askP(w.slack <= 0 ? `Leave now for ${esc(h[0])} – you may miss the ${esc(w.lift)} (closes ${hm(w.close)})` : `Head back to ${esc(h[0])} by ${hm(new Date(Date.now() + w.slack * 1000))} – ${esc(w.lift)} closes ${hm(w.close)}`) + go + sign + set; },
  friends: q => { if (!grp) return askP('You’re not in a group yet. Start one or join one, and I can tell you where everybody is.') + askGo('friendsBtn', 'Friends', 'brand');
    let L = visibleFriends().sort((a, b) => b.t - a.t); const one = L.filter(f => f.name && String(f.name).length > 1 && q.toLowerCase().includes(String(f.name).toLowerCase())); if (one.length) L = one;
    if (!L.length) return askP('None of your friends has shared a location yet.') + askGo('friendsBtn', 'Friends'); const me = askHere();
    return askP('This is where they were last seen:') + L.slice(0, 6).map(f => askRow(`data-friend="${esc(f.id)}"`, f.name, ago(f.t), me ? fmtM(dist(me, [f.lon, f.lat])) : '')).join(''); },
  wx: async q => { await inTime(loadWx(), 6000); const day = /מחר(?!תיים)|tomorrow/i.test(q) ? 1 : 0, D = wx && wx.lv[1].daily, i = D ? D.time.indexOf(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' })) + day : -1;
    if (!D || D.time.indexOf(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' })) < 0 || !D.time[i]) return askP('I don’t have a forecast right now. It needs a moment of signal.');
    const sn = D.snowfall_sum[i]; return askP(`${day ? 'Tomorrow' : 'Today'} at 2,200 m: ${WX_CODE(D.weather_code[i])[1]}, ${Math.round(D.temperature_2m_min[i])}° to ${Math.round(D.temperature_2m_max[i])}°.`) + askP(`New snow: ${sn < 0.5 ? 'none' : Math.round(sn) + ' cm'}. Wind up to ${Math.round(D.wind_speed_10m_max[i])} km/h.`) + askN(`Forecast updated ${ago(wx.t)}`) + askGo('btnWx', 'Weather', 'brand'); },
  ava: async () => { await inTime(loadAva(), 6000); const w = avaValid(ava) && avaWorst(ava);
    return (w ? askP(`Avalanche danger off the runs: ${AVA_LEVEL[w.v][0]} of 5, ${AVA_LEVEL[w.v][1]}.`) + askN('From the official bulletin. Never leave the open runs without a guide and equipment.') : askP('I don’t have a valid avalanche bulletin. Don’t leave the open runs.')) + askGo('btnWx', 'The full bulletin', 'brand'); },
  stats: () => measuring() || stats.dist ? askP(`Today: ${((stats.dist || 0) / 1000).toFixed(1)} km, ${nf(stats.desc || 0)} m down, top speed ${stats.max || 0} km/h.`) + askGo('btnStats', 'My day', 'brand') : askP('Nothing was measured today. Press Start in My day.') + askGo('btnStats', 'My day', 'brand'),
  where: async () => { const me = askHere(); if (!me) return askP(myPos ? 'You’re not in the ski area right now.' : 'I don’t know where you are yet.') + askLocate();
    const all = PLACES.map(p => [p[0], p[2], p[3]]).concat([...DB.byId.values()].filter(f => f.kind === 'station' && f.tags.name).map(f => [f.tags.name, ...f.coords[0]])), p = all.reduce((a, b) => dist(me, b.slice(1)) < dist(me, a.slice(1)) ? b : a), e = await inTime(elevAt(me), 4000);
    return askP(`You’re ${fmtM(dist(me, [p[1], p[2]]))} from ${esc(p[0])}.`) + (e ? askP(`Height: ${nf(e)} m`) : '') + askGo('btnMe', 'Show on map', 'brand'); },
  hazard: () => askP('Press and hold the map where the hazard is. Your group sees it for the rest of the day.'),
  offline: () => askP('The runs, lifts and navigation are kept on the phone. In Settings you can also save the whole map, best on Wi-Fi.') + askGo('btnSet', 'Settings', 'brand'),
  colors: () => askP('Blue is easy, red is intermediate and black is difficult. Yellow routes are not groomed.') + askGo('btnLegend', 'Guide', 'brand'),
  named: L => L.map(x => askRow(`data-fid="${esc(x.fid)}"`, x.name, x.f.kind === 'resto' ? askHours(x.f) : x.f.kind === 'station' ? 'Lift station' : askKind(x.f) + ' · ' + askStatus(x.fid))).join('') + (L.length === 1 ? askNav(L[0].f.coords[0], L[0].name) : askN('Tap one to see it on the map and get directions.')),
  place: p => askP(`${esc(p[0])} is on the map. Shall we go?`) + askNav([p[2], p[3]], p[0]) + `<button class="btn alt" data-fly="${p[2]},${p[3]},${p[4]}">Show on map</button>`,
  hello: () => askP('Hi! What would you like to know?') + askChips(askStart()),
  thanks: () => askP('You’re welcome! Have fun on the mountain.'),
  none: () => askP('That I don’t know. This is what I can help with:') + askChips(['food', 'open', 'wx', 'friends', 'back'])
};
const ASK_GEAR = /(?:נשבר(?:ה|ו)?|שבור(?:ה|ים)?|שברתי)\s+(?:(?:לי|לנו|לו|לה)\s+)?(?:את\s+)?ה?(?:מגלשי ה?סקי|סקי|מקל|מקלות|מגלש(?:יים|ים|ת)?|סנובורד|נעל(?:יים|י)?(?: ה?סקי)?)(?![\u05d0-\u05ea])|(?:ה?(?:סקי|מקל|סנובורד|נעל)) שלי\s+(?:נשבר(?:ה|ו)?|שבור(?:ה)?)(?![\u05d0-\u05ea])|(?:broke|broken) (?:my |a |our )?(?:skis?|poles?|snowboard|ski boots?)|my (?:ski|pole|snowboard|ski boot) (?:is |has )?brok?en?/gi;
const askHas = (k, q) => ASK_RE[k].test(q);
function askIntent(q) {   // the question → [which answer, what it needs]
  const whole = q.replace(ASK_GEAR, ' ');   // a broken ski or pole is for the shop; any other word of an injury still leads to the emergency page
  if (askHas('sos', whole)) return ['sos'];
  if (whole !== q) return ['rent', q, askPlace(q)];
  for (const k of ['signs', 'right', 'pass', 'join', 'stop', 'rules']) if (askHas(k, q)) return [k];
  const pl = askPlace(q);
  for (const k of ['clinic', 'ava', 'wc', 'rent', 'food']) if (askHas(k, q)) return [k, q, pl];
  if (askHas('meet', q)) return ['meet'];
  const fr = grp && visibleFriends().some(f => f.name && String(f.name).length > 1 && q.toLowerCase().includes(String(f.name).toLowerCase()));
  if (fr || askHas('friends', q)) return ['friends', q];
  const named = pl && !askHas('open', q) ? [] : askNamed(q); if (named.length) return ['named', named];
  if (askHas('close', q)) return ['close', q, pl];
  if (askHas('back', q)) return pl ? ['place', pl] : ['back', q];
  if (ASK_COLOR.some(([re]) => re.test(q)) && askHas('run', q)) return ['run', q, pl];
  if (askHas('nav', q) && !pl) return ['nav']; if (askHas('cams', q)) return ['cams'];
  for (const k of ['open', 'hazard', 'offline', 'colors', 'wx', 'stats', 'where']) if (askHas(k, q)) return [k, q, pl];
  if (askHas('lift', q)) return ['lift', q, pl]; if (askHas('run', q)) return ['run', q, pl];
  if (pl) return ['place', pl];
  const w = q.trim().split(/\s+/).length; for (const k of ['thanks', 'hello']) if (w < 5 && askHas(k, q)) return [k];   // only a short greeting: a real question after “hi” is still a question
  return ['none'];
}
// ---- the panel at the side ----
function askHide() { const e = $('ask'); if (e) e.remove(); }
function askShow() {
  askHide(); closeSheet(); const el = document.createElement('div'); el.id = 'ask';
  el.innerHTML = `<div id="askBox" role="dialog" aria-modal="true" aria-labelledby="askT"><div id="askHead">${SNOW.replace(/snG/g, 'snG2')}<b id="askT">Ask me</b><button id="askX">Close</button></div><form id="askForm"><input id="askIn" class="t" type="text" maxlength="120" autocomplete="off" enterkeyhint="send" placeholder="Write a question…" aria-label="Write a question…"><button class="btn brand">Send</button></form><div id="askLog" aria-live="polite"><div class="a"><p>Hi! How can I help?</p>${askChips(askStart())}</div></div></div>`;
  document.body.appendChild(el); askFit();
  $('askForm').onsubmit = e => { e.preventDefault(); const q = $('askIn').value.trim(); if (!q) return; $('askIn').value = ''; $('askIn').blur(); askSay(q, askIntent(q)); };   // the keyboard closes, so the whole answer is seen
  el.onclick = e => { if (e.target === el || e.target.closest('#askX')) return askHide();
    const c = e.target.closest('[data-ask]'); if (c) { const k = ASK_Q[c.dataset.ask]; return k ? askSay(c.textContent, [k[0], k[1], null]) : askEvery(); }
    const l = e.target.closest('[data-locate]'); if (l) { const again = l.closest('.a').again; startGeo(); l.disabled = true; l.textContent = 'Finding you…'; const t0 = Date.now(), iv = setInterval(() => { if (!l.isConnected) return clearInterval(iv); if (myPos) { clearInterval(iv); askFill(l.closest('.a'), again); } else if (Date.now() - t0 > 20000) { clearInterval(iv); l.disabled = false; l.textContent = 'No position yet – try again'; } }, 500); return; }
    const g = e.target.closest('[data-go]'); if (g) { askHide(); $(g.dataset.go).click(); return; }
    if (e.target.closest('[data-nav],[data-fid],[data-wc],[data-shop],[data-clinic],[data-friend],[data-fly],#openToday')) setTimeout(askHide, 0); };   // the map or a sheet takes over
}
async function askFill(a, it) {
  a.again = it; a.innerHTML = '<p class="note">One moment…</p>';
  let h; try { h = await ASK[it[0]](...(it.length > 1 ? it.slice(1) : [''])); } catch (e) { console.warn('ask', e); h = askP('Something went wrong and I couldn’t check. Try again.'); }
  if (!a.isConnected) return; a.innerHTML = h + askNext(it); if (!['sos', 'clinic', 'accident', 'none'].includes(it[0])) snowDo('nod'); a.parentElement.scrollTop = 0;
}
function askSay(q, it) {
  const log = $('askLog'); if (!log) return; const b = document.createElement('div'); b.className = 'q'; b.dataset.raw = ''; b.textContent = q; const a = document.createElement('div'); a.className = 'a'; log.replaceChildren(b, a); return askFill(a, it);   // one question at a time: a new one takes the place of the last
}
function askEvery() { const log = $('askLog'), a = document.createElement('div'); a.className = 'a every'; a.innerHTML = ASK_ALL.map(([t, L]) => `<h4>${t}</h4>${askChips(L, false)}`).join(''); log.replaceChildren(a); log.scrollTop = 0; }   // everything he can answer, by subject
// the keyboard must not cover the line you write in
// The line is at the top of the panel, above any keyboard, so an iPhone has no reason to move the page. The panel itself never moves: the numbers an iPhone reports while its keyboard opens can't be trusted.
// Only its lower end comes up, so that the answers can be read to the last line.
let askTall = 0, askWide = 0;
function askFit() {
  const b = $('askBox'), v = window.visualViewport; if (!v) return;
  if (askWide !== innerWidth) { askWide = innerWidth; askTall = 0; } askTall = Math.max(askTall, innerHeight, v.height); if (!b) return;
  const open = askTall - v.height > 120 && document.activeElement === $('askIn');
  if (open && (v.offsetTop > 0 || scrollY > 0)) scrollTo(0, 0);
  b.style.bottom = open ? 'auto' : ''; b.style.height = open ? Math.max(190, v.height - b.offsetTop - 10) + 'px' : '';
}
document.addEventListener('focusin', e => { if (e.target.id === 'askIn') for (const t of [60, 200, 400, 700, 1100]) setTimeout(askFit, t); });
document.addEventListener('focusout', e => { if (e.target.id === 'askIn') setTimeout(askFit, 60); });
if (window.visualViewport) { visualViewport.addEventListener('resize', askFit); visualViewport.addEventListener('scroll', askFit); }
// the same snowman looks over the edge of a window and explains the app to a new user (first steps and tour)
let pkN = 0; const peeker = () => { const n = ++pkN; return `<svg class="peeker" viewBox="0 0 84 62" aria-hidden="true"><defs><clipPath id="pkC${n}"><path d="M-10-20h110v70H-10z"/></clipPath></defs><g clip-path="url(#pkC${n})"><g class="pk-up"><svg x="10" y="3" width="64" height="70" viewBox="0 0 64 70">${SNOW.replace(/^<svg[^>]*>|<\/svg>$/g, '').replace(/snG/g, 'pkG' + n)}</svg></g></g><g fill="#0b7285" stroke="#fff" stroke-width="2"><ellipse cx="14" cy="51" rx="8" ry="6.5"/><ellipse cx="70" cy="51" rx="8" ry="6.5"/></g></svg>`; };   // own names for each copy: a hidden one would blank the others
function peekSheet(on) { const o = sheet.querySelector('.peeker'); if (!on) { if (o) o.remove(); } else if (!o) sheet.insertAdjacentHTML('afterbegin', peeker()); }
$('snow').innerHTML = SNOW; $('snow').onclick = askShow;
// signs of life: now and then he blinks, looks around, his scarf flutters or he hops. Short movements with rests between them, and never while the map moves or guides you: the map gets the whole phone then
const SNOW_DO = { blink: 260, look: 1900, flutter: 1100, hop: 750, nod: 700 };
let snowOff = 0, snowNext = 0;
function snowStop() { clearTimeout(snowOff); for (const e of document.querySelectorAll('[data-do]')) delete e.dataset.do; }
function snowDo(what) {
  snowStop(); if (document.hidden || navOn || map.isMoving()) return false;
  for (const e of document.querySelectorAll($('ask') ? '#askHead svg' : '.peeker,#snow')) e.dataset.do = what;
  snowOff = setTimeout(snowStop, SNOW_DO[what] + 60); return true;
}
function snowLive() { clearTimeout(snowNext); const r = Math.random(); snowDo(r < 0.45 ? 'blink' : r < 0.7 ? 'look' : r < 0.88 ? 'flutter' : 'hop'); snowNext = setTimeout(snowLive, 2600 + Math.random() * 3400); }
map.on('movestart', () => { if (document.querySelector('[data-do]')) snowStop(); });
snowNext = setTimeout(snowLive, 5000);
if (location.hostname === 'localhost') window.__snow = { do: snowDo, all: Object.keys(SNOW_DO) };
document.addEventListener('keydown', e => { if (e.key === 'Escape') askHide(); });
if (location.hostname === 'localhost') window.__ask = { q: ASK_Q, all: ASK_ALL, start: askStart, answer: ASK, intent: askIntent, show: askShow, say: q => askSay(q, askIntent(q)) };
// ---------- rules of the slope, told by the snowman. Works without signal ----------
// The rules: the ten rules of conduct of the International Ski and Snowboard Federation (FIS), the same in every resort, in our own words.
// https://assets.fis-ski.com/f/252177/49280306c8/fis-code-of-conduct-for-skiers-and-snowboarders-en.pdf
// After an accident also the Swiss commission for safety on the runs: https://www.skus.ch/en/skiing-and-snowboarding-9.html
const rSkier = (x, y, c, k = 0.9) => `<g transform="translate(${x} ${y}) scale(${k}) rotate(-20)"><path d="M-27 21H21q6 0 8-5" fill="none" stroke="#17323a" stroke-width="4" stroke-linecap="round"/><path d="M4 19l-8-11 9-10" fill="none" stroke="#17323a" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="M5-3L-4-20" stroke="${c}" stroke-width="13" stroke-linecap="round"/><path d="M-3-17l-12 9" stroke="${c}" stroke-width="6" stroke-linecap="round"/><path d="M-15-8L-6 17" stroke="#5b6d73" stroke-width="2.2" stroke-linecap="round"/><circle cx="-9" cy="-34" r="9.5" fill="#f6d3b3"/><path d="M-19-36a10.5 10.5 0 0 1 20-3l1 5z" fill="${c}"/></g>`;
const rYes = (x, y) => `<g transform="translate(${x} ${y})"><circle r="13" fill="#22c55e"/><path d="M-6 0l4 5 8-9" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const rNo = (x, y) => `<g transform="translate(${x} ${y})"><circle r="13" fill="#e11d2e"/><path d="M-5-5L5 5M5-5L-5 5" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/></g>`;
const rWay = (d, head) => `<g fill="none" stroke="#ff5a3c" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke-dasharray="2 9"/><path d="${head}"/></g>`;
const rPic = g => `<svg class="rpic" viewBox="0 0 300 190" aria-hidden="true"><path fill="#dff0f6" d="M0 0h300v190H0z"/><path d="M0 120L62 60l34 30 48-62 60 70 40-36 56 50v98H0z" fill="#c4dfe9"/><path d="M0 178Q150 138 300 62V190H0z" fill="#f1f8fa"/>${g}</svg>`;
const R_ONE = '#0b7285', R_TWO = '#ff5a3c';
const RULE_PIC = {
  right: () => rPic(rWay('M246 98C236 142 190 170 140 173S70 172 30 176', 'M42 164L27 176l16 10') + rSkier(240, 66, R_TWO) + rSkier(124, 134, R_ONE) + rYes(86, 84)),
  pass: () => rPic(rWay('M240 104C226 146 186 172 140 175S70 174 30 177', 'M42 165L27 177l16 10') + rSkier(240, 66, R_TWO) + rSkier(118, 122, R_ONE) + '<path d="M118 146v20M113 151l5-6 5 6M113 161l5 6 5-6" fill="none" stroke="#17323a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'),
  stop: () => `<svg class="rpic" viewBox="0 0 300 190" aria-hidden="true"><path fill="#c4dfe9" d="M0 0h300v190H0z"/><path d="M118 0h64c6 60 34 90 62 190H46C78 100 112 60 118 0z" fill="#f1f8fa"/><g fill="#7fb3c4">${[[28, 60], [64, 30], [22, 128], [236, 34], [272, 78], [284, 146]].map(([x, y]) => `<path d="M${x} ${y - 20}l13 22h-8l10 16h-30l10-16h-8z"/>`).join('')}</g>${rSkier(82, 146, R_ONE, 0.72)}${rYes(54, 108)}${rSkier(150, 44, R_TWO, 0.5)}${rNo(180, 26)}</svg>`,
  join: () => rPic('<g fill="none" stroke="#0b7285" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M172 106L212 88M201 84l12 4-5 11"/><path d="M84 142L44 156M53 145l-10 11 14 5"/></g>' + rSkier(128, 126, R_ONE) + rSkier(252, 58, R_TWO, 0.7))
};
// The signs: only those that the 4 Vallées show on their own official piste map (edition 2024, every sign compared on 1.1.2027). Another resort needs its own list, looked up in the same way.
// What they mean: also the Swiss guidelines of 2025, pages 25-28, which define all of them but the cliff and the red and white flags:
// https://www.skus.ch/admin/data/files/file/file/58/2025_schneesportanlagen_richtlinien_rabu_skus_de_fr.pdf
const sTri = g => `<path d="M32 12L54 50H10z" fill="#fff" stroke="#e5261f" stroke-width="5" stroke-linejoin="round"/>${g}`;
const sFlag = (x, y) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => `<path d="M${x + c * 6} ${y + r * 6}h6v6h-6z" fill="${(r + c) % 2 ? '#ffd500' : '#111'}"/>`)).join('');
const sSki = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})"><circle cx="8" cy="-11" r="3.4" fill="#111"/><path d="M-12 1L9 12q3 1 4-1" fill="none" stroke="#111" stroke-width="2.2" stroke-linecap="round"/><path d="M4-9L-3-5l5 6-4 5M3-8l3 5 5 1M0-9l-7-2" fill="none" stroke="#111" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const sPage = (bg, g) => `<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="1" y="1" width="62" height="62" rx="15" fill="${bg}" stroke="rgba(18,43,51,.16)"/>${g}</svg>`;
const SIGNS = [
  ['Closed', sPage('#ffd500', '<circle cx="32" cy="32" r="17" fill="#fff" stroke="#e5261f" stroke-width="7"/>'), 'The run is closed.', 'Don’t go in, even if it looks fine.'],
  ['Closed: flags', sPage('#dff0f6', '<path d="M2 20h60" stroke="#111" stroke-width="2.5"/><path d="M4 21h17v18H4zM43 21h17v18H43z" fill="#fff"/><path d="M23.5 21h17v18h-17z" fill="#e5261f"/><g fill="none" stroke="#e5261f" stroke-width="2"><circle cx="12.5" cy="30" r="7.2"/><circle cx="51.5" cy="30" r="7.2"/></g>' + sSki(12, 30, 0.36) + sSki(51, 30, 0.36)), 'The run is closed.', 'Red and white flags are stretched across it. Don’t go past them.'],
  ['Warning flags', sPage('#dff0f6', '<path d="M2 20h60" stroke="#111" stroke-width="2.5"/>' + sFlag(3, 21) + sFlag(23, 21) + sFlag(43, 21)), 'A closed-off danger, for example avalanches.', 'Yellow and black flags are stretched in front of it. Don’t go past them.'],
  ['Cliff', sPage('#dff0f6', '<path d="M32 5L61 56H3z" fill="#ffd500" stroke="#111" stroke-width="3" stroke-linejoin="round"/><path d="M4 55.5L20 28l5 5v22.5z" fill="#111"/><circle cx="44.5" cy="48" r="2.8" fill="#111"/><path d="M33 25L28 51" stroke="#111" stroke-width="2" stroke-linecap="round"/><path d="M32 31l5 7 5 4M30 42l5-1M36 38l4 1M41 43l-5 5-2-4" fill="none" stroke="#111" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M35.500 22l6 16" stroke="#111" stroke-width="1.400" stroke-linecap="round"/>'), 'Danger, cliff.', 'Stay away and don’t go past this sign.'],
  ['Danger', sPage('#ffd500', sTri('<path d="M32 25v11" stroke="#111" stroke-width="4.500" stroke-linecap="round"/><circle cx="32" cy="43" r="2.600" fill="#111"/>')), 'There is a danger ahead.', 'Slow down and look carefully.'],
  ['Crossing', sPage('#ffd500', sTri('<path d="M27 31l10 11M37 31L27 42" stroke="#111" stroke-width="4" stroke-linecap="round"/>')), 'Runs cross here.', 'Slow down and look to both sides.'],
  ['Drag lift', sPage('#ffd500', '<path d="M41 8L31 33" stroke="#111" stroke-width="2.600"/><circle cx="26" cy="17" r="4.600" fill="#111"/><path d="M26 25l3 12M28 28l8-4M29 37l7 7-2 9M29 37l-3 8 2 8" stroke="#111" stroke-width="4.200" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 50l32 8" stroke="#111" stroke-width="3" stroke-linecap="round"/>'), 'A drag lift crosses here.', 'Slow down, and look out for people being pulled up.'],
  ['Narrow', sPage('#ffd500', sTri('<path d="M26.500 45v-5l2.500-4v-7M37.500 45v-5L35 36v-7" fill="none" stroke="#111" stroke-width="3.400" stroke-linecap="round" stroke-linejoin="round"/>')), 'The run gets narrow.', 'Slow down, and don’t stop there.'],
  ['Snow groomer', sPage('#ffd500', sTri('<g transform="translate(7.2 8.4) scale(.78) rotate(12 32 41)"><path d="M23 43h16v3.500H23z" fill="#111" stroke="#111" stroke-width="1.500" stroke-linejoin="round"/><path d="M25 41.500v-2h6v-6h5l3 8z" fill="#111"/><path d="M43.500 39.500v8M39 43l4 1M19.500 42.500v4" stroke="#111" stroke-width="2" stroke-linecap="round"/></g>')), 'A snow groomer may be working here.', 'Keep far away from it.'],
  ['Protected forest', sPage('#fff', '<path d="M1 26h62v14H1z" fill="#e5261f"/><text x="32" y="37.300" text-anchor="middle" font-size="12.500" font-weight="700" font-family="Arial,sans-serif" fill="#fff" data-raw>STOP</text>' + sSki(31, 14.5, 0.72) + '<g fill="#5fb336"><path d="M26 41l7 12H19zM13 44l3.500 6h-7zM51 43l3.500 6h-7zM12 53l3.500 6h-7zM29 54l3 5h-6z"/></g><path d="M38 47q5-1 8 3l6 4q-2 2-5 1l-8-4z" fill="#e5261f"/><path d="M39 48l-4-4M35 44l-2.500.500M36 43l.500-3M39 49l-4 4M41 51l-2 5M50 54l5 1.500M49 54l2 4" stroke="#e5261f" stroke-width="2" stroke-linecap="round"/>'), 'No skiing in the forest.', 'It’s a protected area for trees and wild animals. Stay on the run.']
];
const signSays = i => `<p><b>${SIGNS[i][2]}</b></p><p>${SIGNS[i][3]}</p>`;
Object.assign(ASK, {
  right: () => RULE_PIC.right() + askP('<b>The one ahead of you, further down the run.</b>') + askP('Whoever comes from behind picks a way that doesn’t put them in danger.'),
  pass: () => RULE_PIC.pass() + askP('<b>On any side, but far away.</b>') + askP('Leave so much space that the other person can turn or fall without touching you.'),
  stop: () => RULE_PIC.stop() + askP('<b>At the side, where you are seen from far.</b>') + askP('Not in a narrow place and not behind a bend or a bump. Fell there? Clear the run as soon as you can.'),
  join: () => RULE_PIC.join() + askP('<b>First look up the run and down the run.</b>') + askP('Set off only when it’s free. The same goes after a stop, and when you climb up.'),
  signs: () => `<div class="signsays">${signSays(0)}</div><div class="signs">${SIGNS.map((s, i) => `<button data-sign="${i}" aria-pressed="${!i}">${s[1]}<span>${s[0]}</span></button>`).join('')}</div>` + askN('These signs are on the official map of the 4 Vallées.'),
  rules: () => `<ol class="rules">${['Don’t put others in danger.', 'Ski in control, and fit your speed to your level, the snow and the crowd.', 'Coming from behind? Keep clear of those ahead.', 'Overtake with plenty of space.', 'Look up the run and down the run before you set off.', 'Stop at the side, where you are seen.', 'On foot, keep to the side.', 'Respect the signs.', 'In an accident, everyone must help.', 'After an accident, everyone gives their name and address, also those who only saw it.'].map(t => `<li>${t}</li>`).join('')}</ol>` + askN('The rules of the International Ski and Snowboard Federation (FIS), in short.'),
  accident: () => askP('<b>Everyone must help.</b>') + askGo('btnSos', 'Emergency help', 'red') + `<ol class="rules">${['Mark the place with crossed skis, and have someone warn those who come from above.', 'Help the injured person and keep them warm.', 'Call for rescue. The number and your exact position are in Emergency.', 'Then swap names and addresses, also with those who only saw it.'].map(t => `<li>${t}</li>`).join('')}</ol>`
});
document.addEventListener('click', e => { const b = e.target.closest('[data-sign]'); if (!b) return;
  for (const o of b.parentElement.children) o.setAttribute('aria-pressed', o === b); b.parentElement.previousElementSibling.innerHTML = signSays(+b.dataset.sign); if (b.closest('#askLog')) $('askLog').scrollTop = 0; });
if (location.hostname === 'localhost') window.__signs = SIGNS;
// ---------- ski rental shops, and the page with the rules and signs ----------
// Only shops whose own page on the official site of the resort says that they rent out ski equipment. Name, phone and position are from that page, looked up on 1.1.2027:
// v verbier.ch/en/practice/shop-stores-and-boutique/…-en-ID · n nendaz.ch/en/PID · y veysonnaz.ch/en/PID · t thyon.ch/winter/offers/…-en-winter-ID
// Left out: Ski Service at Les Ruinettes (not on any official page), Cirkel Supply (clothes, ordered online), Vaquin and the OnTheMountain boutique (they sell clothes), Patagonia, Surefoot, Hardcore and others without a source.
// Opening hours are not shown: some of the pages say themselves that they may be out of date. [source, x, y, name, place, phone]
const SHOPS = [
  ['v2844283', 7.232299, 46.095024, 'Backside', 'Verbier', '+41277715556'], ['v2838173', 7.22539, 46.103654, 'Evasion', 'Verbier', '+41277712047'],
  ['v2788075', 7.232336, 46.094168, 'La boit’askis', 'Verbier', '+41277713487'], ['v2788368', 7.226973, 46.096101, 'Médran Sports', 'Verbier', '+41277716048'],
  ['v2788540', 7.233675, 46.092265, 'Mountain Air', 'Verbier', '+41277754403'], ['v2788191', 7.232791, 46.094052, 'N°1 Sports', 'Verbier', '+41277716667'],
  ['v2788511', 7.228608, 46.096312, 'Philippe Roux Sports', 'Verbier', '+41277714712'], ['v2788155', 7.230786, 46.094921, 'Ski Service', 'Verbier', '+41277716770'],
  ['v2788394', 7.229618, 46.09601, 'Xtreme Sports', 'Verbier', '+41277717810'],
  ['v2788146', 7.214549, 46.081232, 'Happy Sports', 'Le Châble', '+41277761544'], ['v2788440', 7.214812, 46.078503, 'Montagne Show', 'Le Châble', '+41277761010'],
  ['v2789013', 7.234735, 46.144206, 'Perraudin Sports', 'La Tzoumaz', '+41273064260'], ['v2789010', 7.234635, 46.144932, 'Monnet Sports', 'La Tzoumaz', '+41273065466'],
  ['n75159', 7.291286, 46.180645, 'Gaby Sports', 'Haute-Nendaz', '+41272882753'], ['n75208', 7.294656, 46.182952, 'Mariéthoz Sports', 'Haute-Nendaz', '+41272882353'],
  ['n75223', 7.295052, 46.180482, 'OnTheMountain', 'Haute-Nendaz', '+41272887022'], ['n75240', 7.290365, 46.18109, 'Sommet et Neige', 'Haute-Nendaz', '+41275657997'],
  ['n75656', 7.292294, 46.180705, 'Intersport Ski Service', 'Haute-Nendaz', '+41272881280'],
  ['n75603', 7.316655, 46.134614, 'Gaby Sports', 'Siviez', '+41272882202'], ['n75639', 7.316625, 46.134603, 'OnTheMountain', 'Siviez', '+41272887022'],
  ['y74852', 7.344016, 46.195641, 'Fragnière Sports', 'Veysonnaz', '+41272071277'], ['y74861', 7.342713, 46.195717, 'OnTheMountain', 'Veysonnaz', '+41272887020'],
  ['y74871', 7.33819, 46.192335, 'Sport & Neige', 'Veysonnaz', '+41272071905'],
  ['t3637173', 7.386189, 46.185475, 'Theytaz Sports', 'Les Collons', '+41272811356'], ['t3637156', 7.385162, 46.179534, 'Genolet Sports', 'Les Collons', '+41272811846'],
  ['t3637177', 7.371091, 46.180454, 'Genolet Sports', 'Thyon 2000', '+41272812863']
];
const shopPic = '<svg viewBox="0 0 64 64" width="24" height="24" aria-hidden="true"><path d="M14 52L34 16q3-6 8-5M28 56L48 20q3-6 8-5" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>', SHOP_COLOR = '#5b4bb7';
function showShop(i) {
  const s = SHOPS[i]; if (!s) return; const ll = [s[1], s[2]];
  openSheet(s[3], `<div id="fstats">${statTiles([['From you', myPos ? fmtM(dist([myPos.lon, myPos.lat], ll)) : '', 'straight line']])}</div><div class="btns"><a class="btn alt" href="tel:${s[5]}">${telFmt(s[5])}</a></div>` + actions(ll, s[3], ll) +
    '<p class="note">Call before you go: I don’t know if it’s open right now.</p>', 'Ski rental · ' + s[4], 'feature');
  highlight([[ll]], SHOP_COLOR);
}
function showShops() {
  const L = SHOPS.map((s, i) => [i, s, myPos ? dist([myPos.lon, myPos.lat], [s[1], s[2]]) : 0]).sort((a, b) => a[2] - b[2]);
  openSheet('Ski rental', L.map(([i, s, d]) => `<button class="row" data-shop="${i}"><span class="ico" style="background:${SHOP_COLOR}">${shopPic}</span><span class="grow"><b data-raw>${esc(s[3])}</b><div class="sub" data-raw>${esc(s[4])}</div></span>${myPos ? `<span class="sub">${fmtM(d)}</span>` : ''}</button>`).join('') +
    '<p class="note">Only shops that the resort’s official site says rent out equipment.</p>', myPos ? 'Nearest first' : '', 'shops');
}
document.addEventListener('click', e => {
  if (e.target.closest('#openShops')) { showShops(); setBack(() => $('btnSearch').onclick()); return; }
  const b = e.target.closest('[data-shop]'); if (!b) return;
  const i = +b.dataset.shop, s = SHOPS[i]; showShop(i); setBack(showShops); setTimeout(() => fitView(new maplibregl.LngLatBounds([s[1], s[2]], [s[1], s[2]]), 15.8), 320);
});
whenStyle(() => {
  if (!map.hasImage('rent')) map.addImage('rent', makeIcon((g, s) => { g.fillStyle = SHOP_COLOR; g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.roundRect ? g.roundRect(4, 4, s - 8, s - 8, 13) : g.rect(4, 4, s - 8, s - 8); g.fill(); g.stroke();
    g.lineWidth = s * .09; g.lineCap = g.lineJoin = 'round'; for (const k of [0, .2]) { g.beginPath(); g.moveTo(s * (.27 + k), s * (.7 + k / 4)); g.lineTo(s * (.47 + k), s * (.33 + k / 4)); g.quadraticCurveTo(s * (.5 + k), s * (.27 + k / 4), s * (.56 + k), s * (.28 + k / 4)); g.stroke(); } }), { pixelRatio: 2 });
  map.addSource('rent', { type: 'geojson', data: { type: 'FeatureCollection', features: SHOPS.map((s, i) => ({ type: 'Feature', properties: { i }, geometry: { type: 'Point', coordinates: [s[1], s[2]] } })) } });
  map.addLayer({ id: 'rent', type: 'symbol', source: 'rent', minzoom: 14, layout: { 'icon-image': 'rent', 'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 16, 0.95], 'icon-allow-overlap': ['step', ['zoom'], false, 15.5, true], visibility: layerPrefs.rent === false ? 'none' : 'visible' } }, map.getLayer('wc') ? 'wc' : undefined);
});

// ---- rules and signs: a page of their own, from the menu. The snowman tells the same ----
let rulesTab = 'signs';
function showRules() {
  const cards = ['right', 'pass', 'stop', 'join', 'accident'].map(k => `<section class="rcard"><h3>${ASK_Q[k][2]}</h3>${ASK[k]()}</section>`).join('');
  const body = { signs: () => ASK.signs(), how: () => cards, fis: () => ASK.rules() };
  openSheet('Rules and signs', `<div class="tabs" id="rtabs">${[['signs', 'Signs'], ['how', 'On the run'], ['fis', 'FIS rules']].map(([k, v]) => `<button data-rtab="${k}" class="${k === rulesTab ? 'sel' : ''}">${v}</button>`).join('')}</div><div id="rulesBox">${body[rulesTab]()}</div>`, '', 'rules');
}
$('btnRules').onclick = () => { if (sheetOpenFor('rules')) return closeSheet(); rulesTab = 'signs'; showRules(); };
document.addEventListener('click', e => {
  const t = e.target.closest('[data-rtab]'); if (t) { rulesTab = t.dataset.rtab; showRules(); return; }
  if (e.target.closest('#gRules')) { rulesTab = 'signs'; showRules(); setBack(() => { closeSheet(); $('btnLegend').click(); }); return; }
  const g = e.target.closest('#rulesBox [data-go]'); if (g) $(g.dataset.go).click();
});
if (location.hostname === 'localhost') window.__shops = SHOPS;
// ---------- shareable day card (an image made on the phone – nothing is uploaded) ----------
async function dayCard(trip) {
  const day = viewDay; let P, st;
  if (trip) {   // every saved day together
    const ts = tripStats(); st = ts.sum; P = [];
    for (const x of ts.days) { const t = x.d === track.day ? track : store.get(trackKey(x.d), null); if (t && t.pts) P.push(...t.pts); }
    P.sort((a, b) => a[2] - b[2]);
  } else { P = viewed().pts; const sd = okStats(store.get('stats_' + day, {})); st = day === todayKey() && (stats.dist || 0) >= (sd.dist || 0) ? stats : sd; }
  const W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#0b1e3a'); bg.addColorStop(.6, '#163a7a'); bg.addColorStop(1, '#2b5cb8');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  const font = (w, s) => `${w} ${s}px -apple-system, "SF Pro Display", "Segoe UI", Roboto, system-ui, sans-serif`;
  g.fillStyle = 'rgba(255,255,255,.7)'; g.font = font(700, 30); g.fillText('4 VALLÉES · NENDAZ · VERBIER', 72, 104);
  g.fillStyle = '#fff'; g.font = font(800, 76); g.fillText(`${me.emoji ? me.emoji + ' ' : ''}${me.name || tr(trip ? 'My trip' : 'My day')}`.slice(0, 26), 72, 196);
  g.fillStyle = 'rgba(255,255,255,.85)'; g.font = font(600, 36);
  if (trip) { const ds = tripStats().days.map(x => x.d).sort(), f = d => new Date(d + 'T12:00').toLocaleDateString(LOC, { day: 'numeric', month: 'short' }); g.fillText(tr('My trip') + ` · ${tr(ds.length + ' days')} · ${f(ds[0])} – ${f(ds[ds.length - 1])}`, 72, 252); }
  else { const when = new Date(day + 'T12:00').toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    g.fillText(when + (P.length > 1 ? ' · ' + hm(new Date(P[0][2])) + '–' + hm(new Date(P[P.length - 1][2])) : ''), 72, 252); }
  // map panel
  const X0 = 60, Y0 = 300, PW = 960, PH = 640, R = 36;
  g.save(); g.beginPath(); g.roundRect(X0, Y0, PW, PH, R); g.fillStyle = 'rgba(255,255,255,.08)'; g.fill(); g.clip();
  if (P.length > 1) {
    let w = 180, e = -180, s = 90, n = -90;
    for (const p of P) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); }
    const k = Math.cos(rad((s + n) / 2)), pad = 70;
    let sx = (e - w) * k || 1e-4, sy = (n - s) || 1e-4;
    const sc = Math.min((PW - 2 * pad) / sx, (PH - 2 * pad) / sy);
    const ox = X0 + (PW - sx * sc) / 2, oy = Y0 + (PH - sy * sc) / 2;
    const xy = c => [ox + (c[0] - w) * k * sc, oy + (n - c[1]) * sc];
    const vw = w - (ox - X0) / (k * sc), ve = e + (X0 + PW - ox - sx * sc) / (k * sc), vs = s - (Y0 + PH - oy - sy * sc) / sc, vn = n + (oy - Y0) / sc;
    // runs and lifts around, faint
    g.lineCap = g.lineJoin = 'round';
    for (const f of DB.byId.values()) {
      if ((f.kind !== 'piste' && f.kind !== 'lift') || f.coords.length < 2) continue;
      if (!f.coords.some(c => c[0] > vw && c[0] < ve && c[1] > vs && c[1] < vn)) continue;
      g.beginPath(); f.coords.forEach((c, i) => { const [x, y] = xy(c); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      if (f.kind === 'lift') { g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2; g.setLineDash([10, 8]); }
      else { g.strokeStyle = ((DIFF[f.tags['piste:difficulty']] || DIFF_UNKNOWN).color) + '66'; g.lineWidth = 5; g.setLineDash([]); }
      g.stroke();
    }
    g.setLineDash([]);
    const col = v => v < 15 ? '#a78bfa' : v < 35 ? '#60a5fa' : v < 55 ? '#22d3ee' : v < 75 ? '#fbbf24' : '#f87171';
    for (const pass of [0, 1]) for (let i = 1; i < P.length; i++) {
      if (P[i][4] || P[i][2] - P[i - 1][2] > 10 * 60000) continue;
      const a = xy(P[i - 1]), b = xy(P[i]);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
      g.strokeStyle = pass ? col(P[i][3]) : 'rgba(255,255,255,.9)'; g.lineWidth = pass ? 7 : 13; g.stroke();
    }
    const a = xy(P[0]), b = xy(P[P.length - 1]);
    for (const [x, y, c] of [[a[0], a[1], '#22c55e'], [b[0], b[1], '#ef4444']]) { g.beginPath(); g.arc(x, y, 14, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(x, y, 9, 0, 7); g.fillStyle = c; g.fill(); }
  } else {
    g.fillStyle = 'rgba(255,255,255,.6)'; g.font = font(600, 36); g.textAlign = 'center'; g.fillText(tr('No route recorded this day'), X0 + PW / 2, Y0 + PH / 2); g.textAlign = 'start';
  }
  g.restore();
  // stat tiles
  const tiles = [['Top speed', st.max ? st.max + ' km/h' : '—'], ['Vertical down', st.desc ? nf(Math.round(st.desc)) + ' m' : '—'], ['Distance', st.dist ? (st.dist / 1000).toFixed(1) + ' km' : '—'], ['Highest point', st.top ? nf(st.top) + ' m' : '—']];
  tiles.forEach(([l, v], i) => {
    const x = 60 + (i % 2) * 490, y = 975 + Math.floor(i / 2) * 160;
    g.beginPath(); g.roundRect(x, y, 470, 140, 28); g.fillStyle = 'rgba(255,255,255,.12)'; g.fill();
    g.fillStyle = 'rgba(255,255,255,.7)'; g.font = font(600, 28); g.fillText(tr(l).toUpperCase(), x + 30, y + 50);
    g.fillStyle = '#fff'; g.font = font(800, 56); g.fillText(tr(v), x + 30, y + 112);
  });
  g.fillStyle = 'rgba(255,255,255,.5)'; g.font = font(500, 22); g.fillText(tr('Runs & lifts © OpenStreetMap contributors'), 72, H - 26);
  return new Promise(r => cv.toBlob(r, 'image/png'));
}
async function shareDay(btn, trip) {
  const label = btn ? btn.textContent : '';
  if (btn) btn.textContent = 'Making your card…';
  const blob = await dayCard(trip), name = trip ? '4vallees-trip.png' : `4vallees-${viewDay}.png`;
  if (btn) btn.textContent = label;
  const file = new File([blob], name, { type: 'image/png' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: tr(trip ? 'My trip in the 4 Vallées' : 'My day in the 4 Vallées') }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const url = URL.createObjectURL(blob);
  openSheet('My day', `<img src="${url}" alt="Day summary" style="width:100%;border-radius:18px;display:block">
    <div class="btns"><a class="btn brand" href="${url}" download="${name}">Save image</a></div>`, dayLabel(viewDay), 'card');
}
if (location.hostname === 'localhost') window.__card = { dayCard, shareDay };
// ---------- optional account (sign in with an e-mail code) ----------
// Works as soon as the account server's address and public key are filled in. Until then nothing about accounts is shown.
// The account only keeps the profile (nickname, emoji, colour, sport). Location, friends and group keys never go there.
const ACCOUNT = { url: '', key: '' };
if (location.hostname === 'localhost') { const t = store.get('testAccount', null); if (t) Object.assign(ACCOUNT, t); }
const hasAccounts = () => !!(ACCOUNT.url && ACCOUNT.key);
let acc = store.get('acc', null);
async function accApi(path, { method = 'POST', body, auth } = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 12000);
  try {
    const r = await fetch(ACCOUNT.url + path, { method, signal: c.signal, cache: 'no-store', headers: { apikey: ACCOUNT.key, 'Content-Type': 'application/json', Authorization: 'Bearer ' + (auth || ACCOUNT.key) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) { const e = new Error((j && (j.msg || j.message || j.error_description)) || 'error'); e.code = r.status; throw e; }
    return j;
  } finally { clearTimeout(t); }
}
const saveAcc = s => { acc = { email: s.user.email, at: s.access_token, rt: s.refresh_token, exp: Date.now() + (s.expires_in || 3600) * 1000 }; store.set('acc', acc); };
let accBusy = null;   // one refresh at a time – a refresh key works only once
async function accToken() {
  if (!acc) throw new Error('signed out');
  if (Date.now() < acc.exp - 60000) return acc.at;
  accBusy = accBusy || accApi('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: acc.rt } }).then(saveAcc).catch(e => { if (e.code === 400 || e.code === 401 || e.code === 403) signOut(); throw e; }).finally(() => { accBusy = null; });
  await accBusy; return acc.at;
}
const accProfile = () => ({ name: me.name || '', emoji: me.emoji || '', color: me.color || '', sport: me.sport || 'ski' });
async function pushProfile() {
  if (!hasAccounts() || !acc) return;
  try { await accApi('/auth/v1/user', { method: 'PUT', auth: await accToken(), body: { data: { profile: accProfile() } } }); store.set('accDirty', false); } catch { store.set('accDirty', true); }
}
function signOut() { acc = null; try { localStorage.removeItem('fv4_acc'); } catch {} }
if (hasAccounts() && acc && store.get('accDirty', false)) setTimeout(pushProfile, 8000);
window.addEventListener('online', () => { if (acc && store.get('accDirty', false)) pushProfile(); });

const accError = e => navigator.onLine === false || e.name === 'AbortError' || e instanceof TypeError ? 'No connection. Try again when you have signal.' : e.code === 429 ? 'Too many tries. Wait a minute and try again.' : null;
// two small steps in the same sheet: e-mail → 6-digit code
function signIn({ head = '', sub = '', done, skip }) {
  openSheet('Sign in with email', `${head}<div class="explain">We’ll email you a 6-digit code. No password to remember. On a new phone your nickname and emoji come back.</div>
    <label class="f" for="acMail">Your email</label><input class="t" id="acMail" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="name@example.com" value="${esc(store.get('acMail', ''))}">
    <p class="formerr" id="acErr" role="alert"></p>
    <div class="btns"><button class="btn brand" id="acSend">Send me a code</button></div>${skip ? '<button class="linkbtn" id="acSkip">Continue without an account</button>' : ''}
    <p class="note">Your location and your group are never stored in the account.</p>`, sub, 'welcome');
  if (skip) $('acSkip').onclick = skip;
  const send = async () => {
    const mail = $('acMail').value.trim().toLowerCase(), b = $('acSend');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail)) { $('acErr').textContent = 'Check the email address.'; return; }
    b.disabled = true; b.textContent = 'Sending…'; $('acErr').textContent = ''; store.set('acMail', mail);
    try { await accApi('/auth/v1/otp', { body: { email: mail, create_user: true } }); if (b.isConnected) enterCode({ mail, head, sub, done, skip }); }
    catch (e) { if (!b.isConnected) return; b.disabled = false; b.textContent = 'Send me a code'; $('acErr').textContent = accError(e) || 'The code couldn’t be sent. Try again.'; }
  };
  $('acSend').onclick = send; $('acMail').onkeydown = e => { if (e.key === 'Enter') send(); };
}
function enterCode(o) {
  openSheet('Enter the code', `${o.head}<div class="explain">We sent a code to <b>${esc(o.mail)}</b>. It can take a minute – check spam too.</div>
    <input class="t otp" id="acCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" aria-label="6-digit code">
    <p class="formerr" id="acErr" role="alert"></p>
    <div class="btns"><button class="btn brand" id="acOk" disabled>Continue</button></div>
    <button class="linkbtn" id="acAgain" disabled></button><button class="linkbtn" id="acBack">Use a different email</button>`, o.sub, 'welcome');
  const inp = $('acCode'), ok = $('acOk'), again = $('acAgain'); let left = 60, busy = false;
  const paint = () => { again.disabled = left > 0; again.textContent = left > 0 ? `Send again in ${left} s` : 'Send the code again'; };
  paint(); const iv = setInterval(() => { if (!again.isConnected) return clearInterval(iv); if (left > 0) { left--; paint(); } }, 1000);
  const go = async () => {
    if (busy || inp.value.length !== 6) return; busy = true; ok.disabled = true; ok.textContent = 'Checking…'; $('acErr').textContent = '';
    try {
      const s = await accApi('/auth/v1/verify', { body: { type: 'email', email: o.mail, token: inp.value } });
      saveAcc(s); const p = (s.user.user_metadata || {}).profile, known = !!(p && p.name);
      if (known) { me.name = String(p.name).slice(0, 20); if (EMOJIS.includes(p.emoji)) me.emoji = p.emoji; if (COLORS.includes(p.color)) me.color = p.color; if (typeof p.sport === 'string' && okSport(p.sport)) me.sport = p.sport; store.set('me', me); styleMe(); } else pushProfile();
      if (inp.isConnected) o.done(known);
    } catch (e) { if (!inp.isConnected) return; busy = false; ok.textContent = 'Continue'; inp.value = ''; inp.focus(); $('acErr').textContent = accError(e) || 'That code isn’t right or has expired.'; }
  };
  inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 6); ok.disabled = inp.value.length !== 6; if (inp.value.length === 6) go(); };
  ok.onclick = go; $('acBack').onclick = () => signIn(o);
  again.onclick = async () => { left = 60; paint(); try { await accApi('/auth/v1/otp', { body: { email: o.mail, create_user: true } }); } catch (e) { if (again.isConnected) $('acErr').textContent = accError(e) || 'The code couldn’t be sent. Try again.'; } };
  setTimeout(() => inp.isConnected && inp.focus(), 350);
}
// section in Settings
const accountSection = () => !hasAccounts() ? '' : acc
  ? `<h3>Account</h3><div class="row"><span class="grow"><b>${esc(acc.email)}</b><div class="sub">Signed in</div></span></div><div class="btns"><button class="btn alt" id="acOut">Sign out</button><button class="btn alt" id="acDel">Delete account</button></div>`
  : `<h3>Account</h3><div class="btns"><button class="btn alt" id="acIn">Sign in with email</button></div><p class="note">Optional. Brings your nickname and emoji back on a new phone.</p>`;
function bindAccount() {
  const back = () => { closeSheet(); showSettings(); };
  if ($('acIn')) $('acIn').onclick = () => signIn({ done: back });
  if ($('acOut')) $('acOut').onclick = () => { signOut(); back(); };
  if ($('acDel')) $('acDel').onclick = async () => {
    const b = $('acDel');
    if (!b.dataset.sure) { b.dataset.sure = 1; b.classList.remove('alt'); b.classList.add('red'); b.textContent = 'Tap again to delete'; setTimeout(() => { if (b.isConnected && b.dataset.sure) { delete b.dataset.sure; b.classList.remove('red'); b.classList.add('alt'); b.textContent = 'Delete account'; } }, 4000); return; }
    b.disabled = true; b.textContent = 'Deleting…';
    try { await accApi('/rest/v1/rpc/delete_my_account', { body: {}, auth: await accToken() }); signOut(); try { localStorage.removeItem('fv4_acMail'); } catch {} status('Your account was deleted.', 4000); back(); }
    catch (e) { if (b.isConnected) { b.disabled = false; delete b.dataset.sure; b.textContent = 'Delete account'; } status(accError(e) || 'Couldn’t delete the account. Try again.', 5000); }
  };
}
// ---------- settings: everything about me and this phone, in one place ----------
const APP_VERSION = +(([...document.scripts].map(s => s.src).find(s => /app\.js/.test(s)) || '').match(/[?&]v=(\d+)/) || [])[1] || 0;
let meTimer = 0;
function saveProfile() {   // saved as you go; friends get the change a moment later
  store.set('me', me); styleMe(); clearTimeout(meTimer);
  meTimer = setTimeout(() => {
    pushProfile(); if (!grp) return;
    if (grp.role === 'admin' && adm && adm.members[me.id]) { Object.assign(adm.members[me.id], { name: me.name, emoji: me.emoji, color: me.color }); saveAdm(); publishRoster(); publishAdmin(); }
    if (grp.role === 'member' && grp.status === 'pending') publishRequest();
    if (sharing) publishLoc(true);
  }, 900);
}
function showSettings() {
  if (sheetOpenFor('settings')) return closeSheet();
  const at = store.get('offlineAt', 0), day = t => new Date(t).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
  openSheet('Settings', `<button class="row" id="stTour"><span class="grow"><b>👋 Show me around</b><div class="sub">A short tour of all the buttons</div></span><span class="chev">›</span></button><h3>Me</h3>
    <label class="f" for="stName">Nickname</label><input class="t" id="stName" maxlength="20" value="${esc(me.name)}" placeholder="e.g. Ori" autocomplete="nickname">
    <label class="f">Emoji on the map</label><div class="emojis" id="stEmo">${EMOJIS.map(e => `<button type="button" data-e="${e}" class="${e === me.emoji ? 'sel' : ''}" aria-label="Emoji ${e}">${e}</button>`).join('')}</div>
    <label class="f">Colour</label><div class="colors" id="stCol">${COLORS.map(c => `<button type="button" style="background:${c}" data-c="${c}" class="${c === me.color ? 'sel' : ''}" aria-label="Colour ${c}"></button>`).join('')}</div>
    ${sportSection()}${homeSection()}
    <h3 data-raw>שפה · Language</h3>${langSeg()}<h3>Navigation</h3><label class="tog"><span><b>Voice directions</b></span><input type="checkbox" id="stVoice" ${voiceOn ? 'checked' : ''}></label>
    <h3>Use without signal</h3><p class="note" style="margin-top:0">Saves the map of the whole 4 Vallées on this phone (about 80 MB). Do it once on Wi-Fi before the trip.${at ? ' Last saved ' + day(at) + '.' : ''}</p>
    <div class="btns"><button class="btn brand" id="dlOff">${offlineBusy ? 'Saving map…' : at ? 'Save the map again' : 'Save the map'}</button></div>
    ${accountSection()}
    <h3>App</h3><div class="row"><span class="grow"><b>Version ${APP_VERSION || '–'}</b><div class="sub" id="stUpd">Runs and lifts: OpenStreetMap${dataStamp ? ', ' + day(dataStamp) : ''}</div></span></div>
    <div class="btns"><button class="btn alt" id="stCheck">Check for update</button><button class="btn alt" id="reData">Refresh map data</button></div>`, 'Saved automatically', 'settings');
  const nm = $('stName');
  nm.oninput = () => { const n = nm.value.trim(); if (n || !grp) { me.name = n; saveProfile(); } };
  nm.onblur = () => { if (!nm.value.trim() && grp) nm.value = me.name; };   // friends in a group need a name
  nm.onkeydown = e => { if (e.key === 'Enter') nm.blur(); };
  const pick = (id, attr, key) => $(id).onclick = e => { const b = e.target.closest(`[data-${attr}]`); if (!b) return; me[key] = b.dataset[attr]; for (const x of $(id).children) x.classList.toggle('sel', x === b); saveProfile(); };
  pick('stEmo', 'e', 'emoji'); pick('stCol', 'c', 'color');
  bindSportSeg('mySport', () => { saveProfile(); const y = $('sheetBody').scrollTop; closeSheet(); showSettings(); $('sheetBody').scrollTop = y; }); bindHome(); bindAccount();
  $('stVoice').onchange = e => { voiceOn = e.target.checked; store.set('voice', voiceOn); if (!voiceOn && 'speechSynthesis' in window) speechSynthesis.cancel(); if (navOn) updateNavBar(); };
  $('dlOff').onclick = () => downloadOffline($('dlOff'));
  $('reData').onclick = () => { closeSheet(); loadData(true); };
  $('stCheck').onclick = checkVersion; $('stTour').onclick = startTour;
}
// The saved copy opens at once, so right after an upload it is one version behind: put the newest page in its place, then open it
async function newestPage() {
  const r = await fetch('./?fresh=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw 0;
  const html = await r.text(), v = +(html.match(/app\.js\?v=(\d+)/) || [])[1]; if (!v) throw 0;
  return { v, html };
}
async function keepNewest({ v, html }) {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
  const js = await fetch('app.js?v=' + v); if (!js.ok) throw 0; await js.blob();   // first the app itself, so the two always match
  const page = new URL('./', location.href).href.split(/[?#]/)[0];
  for (const k of await caches.keys()) if (k.startsWith('fv4-app-')) await (await caches.open(k)).put(page, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
}
let used = false; for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => (used = true), { once: true, capture: true });
async function updateAtStart() {   // once per version, and only while nobody has touched anything yet
  try {
    if (!navigator.onLine || !navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    const n = await newestPage(); if (n.v <= APP_VERSION) return;
    await keepNewest(n);
    if (used || navOn || mySos || measuring() || location.hash || performance.now() > 9000 || sessionStorage.getItem('fv4_upd') === String(n.v)) return;   // it opens next time
    sessionStorage.setItem('fv4_upd', n.v); location.reload();
  } catch {}
}
async function checkVersion() {
  const b = $('stCheck'), say = t => { if ($('stUpd')) $('stUpd').textContent = t; };
  b.disabled = true; say('Checking…');
  try {
    const n = await newestPage(), v = n.v;
    if (v <= APP_VERSION) say('You have the latest version ✓');
    else if (navOn) say(`Version ${v} is ready. End navigation first.`);
    else {
      say(`Getting version ${v}…`);
      try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); } catch {}
      await keepNewest(n);
      return setTimeout(() => location.reload(), 600);
    }
  } catch { say('Couldn’t check. Try again when you have signal.'); }
  if (b.isConnected) b.disabled = false;
}
$('btnSet').onclick = showSettings;
// the small menu at the top: what is needed once in a while
const showMenu = on => { $('menu').hidden = !on; $('brand').setAttribute('aria-expanded', String(on)); };
$('brand').onclick = () => { const on = $('menu').hidden; closeSheet(); showMenu(on); };
document.addEventListener('click', e => { if (!$('menu').hidden && !e.target.closest('#brand,#btn3dRow')) showMenu(false); }, true);
// ---------- a short tour of the buttons, once for a new user (again any time from Settings) ----------
const TOUR = [
  [null, 'The map', TOUCH ? 'Let me show you around. Tap any run, lift or restaurant to see its details, and “Take me there” for directions. Drag to move, pinch to zoom. Two fingers up or down tilt the view, twisting turns it.'
    : 'Let me show you around. Click any run, lift or restaurant to see its details, and “Take me there” for directions. Drag to move, scroll to zoom. Hold the right mouse button and drag to turn and tilt.'],
  ['#btnSearch', 'Navigation', 'Here you find any run, lift, restaurant or area by name, and see what’s open today.'],
  ['#btnWx', 'Weather', 'Snow, sun and wind on the mountain, with the avalanche bulletin and webcams.'],
  ['#btnStats', 'My day', 'Press Start to measure speed, vertical and distance and to draw your route. Press Stop when you’re done. Keep the app open on the screen while measuring.'],
  ['#friendsBtn', 'Friends', 'Start a group or join one. Friends you approve appear live on the map, and you choose when to share your own position.'],
  ['#btnMe', 'Where am I?', 'Lost? This button shows you where you are on the map.'],
  ['#snow', 'Ask me', 'This is me! Tap me and ask where things are, what’s open or when to head back. I work without signal too.'],
  ['#brand', 'Menu', 'Map style, 3D, the guide to run colours, and your settings. You can watch this tour again from there.'],
  ['#btnSos', 'Emergency', 'Your exact position, rescue phone numbers to call, and a button that alerts your group. I hope you’ll never need it.']
];
if (!store.get('welcomed2', false)) store.set('newUser', true);
const tourDue = () => store.get('newUser', false) && !store.get('toured', false);
let tourAt = -1;
function tourEnd() { store.set('toured', true); tourAt = -1; const t = $('tour'); if (t) t.remove(); }
function tourStep(i) {
  if (i >= TOUR.length) return tourEnd();
  tourAt = i; const [sel, title, text] = TOUR[i], last = i === TOUR.length - 1;
  let t = $('tour');
  if (!t) { t = document.createElement('div'); t.id = 'tour'; t.setAttribute('role', 'dialog'); t.setAttribute('aria-modal', 'true'); t.setAttribute('aria-labelledby', 'tourT'); document.body.appendChild(t); t.innerHTML = '<i id="tourHole"></i><div id="tourCard"></div>'; }
  $('tourCard').innerHTML = (sel === '#snow' ? '' : peeker()) + `<div class="tr-top"><small>${i + 1} of ${TOUR.length}</small>${last ? '' : '<button id="tourSkip">Skip tour</button>'}</div><b id="tourT">${title}</b><p>${text}</p>
    <div class="btns">${i ? '<button class="btn alt" id="tourBack">Back</button>' : ''}<button class="btn brand" id="tourNext">${last ? 'Done' : 'Next'}</button></div>`;
  if (!last) $('tourSkip').onclick = tourEnd;
  if (i) $('tourBack').onclick = () => tourStep(i - 1);
  $('tourNext').onclick = () => tourStep(i + 1);
  tourPlace(); $('tourNext').focus({ preventScroll: true });
}
function tourPlace() {
  if (tourAt < 0) return;
  const sel = TOUR[tourAt][0], hole = $('tourHole'), card = $('tourCard'), H = innerHeight, Wd = innerWidth; card.style.cssText = ''; hole.className = sel ? '' : 'none';
  if (!sel) return;
  const rs = [...document.querySelectorAll(sel)].map(e => e.getBoundingClientRect()), p = 6;
  const L = Math.min(...rs.map(r => r.left)) - p, T = Math.min(...rs.map(r => r.top)) - p, R = Math.max(...rs.map(r => r.right)) + p, B = Math.max(...rs.map(r => r.bottom)) + p;
  Object.assign(hole.style, { left: L + 'px', top: T + 'px', width: R - L + 'px', height: B - T + 'px' });
  const pk = card.querySelector('.peeker'), up = pk ? 66 : 0, h = card.offsetHeight, w = card.offsetWidth; let y = B + 14 + up;   // room for the snowman looking over the edge
  if (y + h > H - 12) y = T - h - 14;   // no room below: above it
  if (y < 12) { y = Math.max(12, Math.min(H - h - 12, T)); }
  if (pk) pk.style.display = y < up + 4 ? 'none' : '';
  card.style.transform = 'none'; card.style.top = y + 'px'; card.style.left = Math.max(12, Math.min(Wd - w - 12, (L + R) / 2 - w / 2)) + 'px';
}
window.addEventListener('resize', tourPlace);
document.addEventListener('keydown', e => { if (tourAt >= 0 && e.key === 'Escape') { e.stopImmediatePropagation(); tourEnd(); } }, true);
function startTour() { closeSheet(); setTimeout(() => sheetOpenFor('sosin') || tourStep(0), 320); }   // a friend's SOS that arrived meanwhile goes first
// for a new user: once the welcome steps (or joining a group) are finished and the screen is free
const tourWatch = () => tourDue() && splashGone.then(() => { let calm = 0; const iv = setInterval(() => {
  if (!tourDue()) return clearInterval(iv);
  calm = sheet.classList.contains('open') || navOn || $('a2hs') || tourAt >= 0 || $('btnSos').classList.contains('alarm') ? 0 : calm + 1;   // never during a friend's SOS
  if (calm >= 3) { clearInterval(iv); tourStep(0); }
}, 500); });

// The time-to-go-back bar, the meet-up bar and the speed sit under each other, however tall their text is.
if (window.ResizeObserver) {
  const back = $('backBar'), meet = $('meetBar'), put = () => { const a = back.offsetHeight, m = meet.offsetHeight, st = document.documentElement.style;
    st.setProperty('--ym', 72 + (a ? a + 8 : 0) + 'px'); st.setProperty('--ys', (a || m ? 72 : 76) + (a ? a + 8 : 0) + (m ? m + 8 : 0) + 'px'); };
  const o = new ResizeObserver(put); o.observe(back); o.observe(meet);
}

// Back after the phone ran out of graphics memory: same view (see mapBack), and a running navigation goes on.
if (BACK) {
  if (BACK.is3d) show3d(true);
  if (BACK.nav) (async () => {
    startGeo(); for (let n = 0; n < 60 && !(myPos && DB.byId.size); n++) await new Promise(r => setTimeout(r, 500));
    if (!myPos || navOn) return; await planRoute(BACK.nav.target, BACK.nav.label); if (route && !navOn) startNav(BACK.nav.voice);
  })();
}

// ---- friends on the map ----
const inRoster = id => !roster || !roster.members || !!roster.members[id];
function drawFriend(f) {
  const stale = Date.now() - f.t > STALE_MIN * 60e3;
  if (!f.marker) {
    const el = document.createElement('div'); el.className = 'fm';
    el.innerHTML = '<div class="b"></div><div class="n"></div>';
    el.addEventListener('click', ev => { ev.stopPropagation(); showFriend(f.id); const q = friends.get(f.id); if (q) centerOn([q.lon, q.lat]); });
    f.marker = new maplibregl.Marker({ element: el, anchor: 'top' }).setLngLat([f.lon, f.lat]).addTo(map);
  }
  const el = f.marker.getElement(), b = el.querySelector('.b');
  try { el.classList.toggle('sos', sosIn.has(f.id)); } catch {}
  b.classList.toggle('emo', !!f.emoji);
  b.style.background = f.emoji ? '' : f.color;
  b.style.borderColor = f.emoji ? f.color : '';
  b.textContent = f.emoji || (f.name.trim()[0] || '?').toUpperCase();
  el.querySelector('.n').textContent = (f.ms && okStatus(f.ms) ? STATUSES[f.ms.k][0] + ' ' : '') + f.name + (stale ? ' · ' + ago(f.t) : '');
  el.classList.toggle('stale', stale);
  glide(f.marker, [f.lon, f.lat]);
}
function glide(marker, to) {
  const from = marker.getLngLat(), d = dist([from.lng, from.lat], to);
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
    if (!f.t && f.marker) continue;
    if (f.t && Date.now() - f.t > GONE_HOURS * 3600e3) { removeFriend(f.id); continue; }
    if (!inRoster(f.id)) { if (f.marker) { f.marker.remove(); f.marker = null; } continue; }
    drawFriend(f);
  }
  updateCount();
  if (sheetOpenFor('group') && $('friendList')) renderFriendList();
}
const visibleFriends = () => [...friends.values()].filter(f => f.t && inRoster(f.id));
function updateCount() {
  const list = visibleFriends(), n = list.length, p = pending.size;
  let txt = 'Friends';
  if (grp && grp.role === 'member' && grp.status === 'pending') txt = 'Pending';
  else if (n) txt = n === 1 ? '1 friend' : `${n} friends`;
  $('friendsCount').textContent = txt;
  $('fStack').innerHTML = list.slice(0, 3).map(f => `<span style="border-color:${esc(f.color)}">${esc(f.emoji || (f.name[0] || '?'))}</span>`).join('');
  $('pendBadge').hidden = !p; $('pendBadge').textContent = p;
}
function updateNet() {
  const on = live().length;
  $('netDot').className = 'dot ' + (!grp ? '' : on === 2 ? 'on' : on === 1 ? 'mid' : 'off');
}
async function setWake(on) {
  try { if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); else if (wakeLock) { await wakeLock.release(); wakeLock = null; } }
  catch { status('This phone doesn’t allow keeping the screen on from the browser.', 3000); }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if (store.get('wake', false) || navOn) setWake(true); if (sharing && myPos) publishLoc(true); refreshFriends(); }
});
async function showFriend(id) {
  const f = friends.get(id); if (!f) return;
  const mine = myPos ? [myPos.lon, myPos.lat] : null, ll = [f.lon, f.lat];
  const [e, me_e] = await Promise.all([elevAt(ll), mine ? elevAt(mine) : null]);
  let rel = '', relSub = '';
  if (mine) {
    rel = fmtM(dist(mine, ll)); relSub = dirName(bearingTo(mine, ll));
    if (e != null && me_e != null && Math.abs(e - me_e) > 30) relSub += ` · ${nf(Math.abs(e - me_e))} m ${e > me_e ? 'above' : 'below'} you`;
  }
  openSheet((f.emoji ? f.emoji + ' ' : '') + f.name, statTiles([
    ['From you', rel, relSub], ['Altitude', e ? nf(e) + ' m' : (f.alt ? f.alt + ' m' : '')], ['Speed', f.spd != null && f.spd > 3 ? f.spd + ' km/h' : '']
  ]) + kv([['Status', esc(statusText(okStatus(f.ms)))], ['Rides', f.sport && SPORTS[f.sport] ? SPORTS[f.sport].join(' ') : ''], ['Last seen', ago(f.t)], ['Near', esc(nearestNamed(ll) || '')], ['Today', esc(statsLine(f.st))], ['GPS accuracy', f.acc ? '± ' + f.acc + ' m' : '']]) + actions(ll, f.name, ll, null, true), 'Friend · ' + ago(f.t), 'friend');
}
function nearestNamed(ll) {
  let best = null, bd = 400;
  for (const f of DB.byId.values()) {
    if (f.kind !== 'lift' && f.kind !== 'resto' && f.kind !== 'station') continue;
    const name = f.tags.name; if (!name) continue;
    for (let i = 0; i < f.coords.length; i += Math.max(1, Math.floor(f.coords.length / 12))) {
      const d = dist(ll, f.coords[i]); if (d < bd) { bd = d; best = (f.kind === 'lift' ? (LIFT[f.ltype] || {}).name + ' ' : '') + name; }
    }
  }
  return best;
}

// ---- group screens ----
const avatar = f => `<span class="av${f.emoji ? ' emo' : ''}" style="${f.emoji ? 'border-color' : 'background'}:${esc(okColor(f.color))}">${esc(f.emoji || (String(f.name)[0] || '?').toUpperCase())}</span>`;
$('friendsBtn').onclick = () => { if (sheetOpenFor('group') || sheetOpenFor('setup')) return closeSheet(); if (!grp || !me.name) setupDialog(); else groupSheet(); };

async function groupSheet() {
  if (!grp) return setupDialog();
  if (grp.role === 'member' && grp.status !== 'approved') {
    const code = await verifyCode(grp.myPub), denied = grp.status === 'denied';
    openSheet(denied ? 'Request declined' : 'Waiting for approval', denied
      ? `<p>The group admin didn’t approve your request. If that’s a mistake, ask them for a new invite link.</p><div class="btns"><button class="btn alt" id="bLeave">Leave</button></div>`
      : `<div class="wait"><div class="code">${code}</div><p><b>Your verification code.</b> Send it to the group admin (e.g. on WhatsApp) so they can check it’s really you before approving.</p></div>
        <p class="note">As soon as you’re approved you’ll appear on the map and see everyone. You can close this and keep using the map meanwhile.</p>
        <div class="btns"><button class="btn alt" id="bEdit">Edit name & emoji</button><button class="btn alt" id="bLeave">Cancel request</button></div>`, 'Friends', 'group');
    bindLeave(); if ($('bEdit')) $('bEdit').onclick = showSettings;
    return;
  }
  const isAdm = grp.role === 'admin';
  const pend = [...pending.values()].sort((a, b) => a.t - b.t);
  const pendHtml = isAdm && pend.length ? `<h3>Waiting for approval (${pend.length})</h3>` + pend.map(p => `
    <div class="req">${avatar(p)}<div class="grow"><b>${esc(p.name)}</b><div class="sub">Code: <b class="vcode">${p.code}</b></div></div>
      <button class="btn sm brand" data-ok="${esc(p.id)}">Approve</button><button class="btn sm alt" data-no="${esc(p.id)}">Decline</button></div>`).join('') +
    `<p class="note">Before approving, ask your friend for the code shown on their phone and check it matches. A different code means someone else is using the link.</p>` : '';
  const backed = store.get('backedUp', false);
  openSheet(isAdm ? 'My group' : 'Friends', pendHtml + `
    ${isAdm && !backed ? `<div class="explain warn"><b>Save your admin backup code.</b> The admin key lives only on this device – without it you can’t approve new friends if the phone is lost. <div class="btns" style="margin:8px 0 0"><button class="btn sm" id="bBackup2">Show backup code</button></div></div>` : ''}
    ${approved() ? `<div class="btns"><button class="btn brand" id="bMeet">👋 Let’s meet</button><button class="btn alt" id="bHaz">⚠️ Hazard here</button></div>` : ''}
    ${statusSection()}
    ${leaderboard()}
    <h3>On the map</h3><div id="friendList"></div>
    <label class="tog"><span><b>Share my location</b><div class="sub note" style="margin:0">Only approved friends see it · encrypted</div></span><input type="checkbox" id="tShare" ${sharing ? 'checked' : ''}></label>
    <label class="tog"><span><b>Keep screen on</b><div class="sub note" style="margin:0">Updates continuously, uses more battery</div></span><input type="checkbox" id="tWake" ${store.get('wake', false) ? 'checked' : ''}></label>
    ${isAdm ? `<h3>Invite friends</h3>
    <p class="note">Send the link. Whoever opens it sends you a request – only after you approve can they see anyone or appear on the map.</p>
    <div class="btns"><button class="btn brand" id="bShare">Share invite link</button><a class="btn alt" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(tr('Our 4 Vallées ski map 🏔️ Open the link, pick a nickname and emoji, and I’ll approve you:') + ' ' + joinLink())}">WhatsApp</a></div>` : ''}
    <div class="explain"><b>Good to know:</b> your location updates while the app is open on screen. When the phone is locked, friends see your last position and when it was updated.</div>
    <div class="btns"><button class="btn alt" id="bEdit">Edit name & emoji</button>${isAdm ? '<button class="btn alt" id="bBackup">Admin backup code</button>' : ''}<button class="btn alt" id="bLeave">${isAdm ? 'Close group' : 'Leave group'}</button></div>`, isAdm ? 'You’re the admin' : 'Group', 'group');
  renderFriendList(); bindStatus(); if ($('bMeet')) { $('bMeet').onclick = meetFromFriends; $('bHaz').onclick = hazardHere; }
  $('tShare').onchange = e => { setSharing(e.target.checked); status(e.target.checked ? 'Sharing your location ✓' : 'Location sharing stopped', 2000); };
  $('tWake').onchange = e => { store.set('wake', e.target.checked); setWake(e.target.checked); };
  if ($('bShare')) $('bShare').onclick = async () => {
    const data = { title: tr('4 Vallées – our ski map'), text: tr('Our 4 Vallées ski map 🏔️ Open it, pick a nickname and emoji, and I’ll approve you:'), url: joinLink() };
    try { if (navigator.share) await navigator.share(data); else { await navigator.clipboard.writeText(joinLink()); status('Link copied ✓', 2000); } } catch {}
  };
  $('bEdit').onclick = showSettings;
  for (const id of ['bBackup', 'bBackup2']) if ($(id)) $(id).onclick = backupSheet;
  bindLeave();
  for (const b of $('sheetBody').querySelectorAll('[data-ok]')) b.onclick = () => { b.disabled = true; approve(b.dataset.ok); };
  for (const b of $('sheetBody').querySelectorAll('[data-no]')) b.onclick = () => { b.disabled = true; deny(b.dataset.no); };
}
function leaderboard() {
  const rows = [{ name: me.name, emoji: me.emoji, color: me.color, st: stats, me: true }, ...visibleFriends().filter(f => f.st)]
    .filter(r => r.st).sort((a, b) => (b.st.max || 0) - (a.st.max || 0));
  if (rows.length < 2 || !rows.some(r => r.st.max || r.st.desc)) return '';
  return `<h3>🏆 Today’s leaderboard</h3>` + rows.map((r, i) => `<div class="row lb">${['🥇', '🥈', '🥉'][i] || (i + 1)}${avatar(r)}<span class="grow"><b>${esc(r.me ? 'Me' : r.name)}</b><div class="sub">${esc(statsLine(r.st) || 'No skiing yet today')}</div></span></div>`).join('');
}
function bindLeave() {
  const b = $('bLeave'); if (!b) return;
  const label = b.textContent;
  b.onclick = () => {
    if (!b.dataset.sure) {
      b.dataset.sure = 1; b.classList.add('red'); b.classList.remove('alt');
      b.textContent = grp && grp.role === 'admin' ? 'Sure? Nobody can approve after this' : 'Tap again to confirm';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.classList.remove('red'); b.classList.add('alt'); b.textContent = label; } }, 5000);
      return;
    }
    leaveGroup();
  };
}
function renderFriendList() {
  const el = $('friendList'); if (!el) return;
  const mine = myPos ? [myPos.lon, myPos.lat] : null, isAdm = grp && grp.role === 'admin';
  const list = visibleFriends().sort((a, b) => b.t - a.t);
  const silent = roster && roster.members ? Object.entries(roster.members).filter(([id]) => id !== me.id && !list.some(f => f.id === id)).map(([id, m]) => ({ id, ...m })) : [];
  el.innerHTML = (list.map(f => {
    const d = mine ? fmtM(dist(mine, [f.lon, f.lat])) : '', stale = Date.now() - f.t > STALE_MIN * 60e3;
    return `<div class="row frow" style="${stale ? 'opacity:.6' : ''}"><button class="rowbtn" data-friend="${esc(f.id)}">${avatar(f)}<span class="grow"><b>${esc(f.name)}</b><div class="sub">${ago(f.t)}</div></span><span class="sub">${d}</span></button>${isAdm ? `<button class="kick" data-kick="${esc(f.id)}" aria-label="Remove ${esc(f.name)}">Remove</button>` : ''}</div>`;
  }).join('') + silent.map(m => `<div class="row frow" style="opacity:.6"><span class="rowbtn">${avatar(m)}<span class="grow"><b>${esc(okName(m.name))}</b><div class="sub">Approved · hasn’t shared a location yet</div></span></span>${isAdm ? `<button class="kick" data-kick="${esc(m.id)}">Remove</button>` : ''}</div>`).join(''))
    || `<p class="empty">${isAdm ? 'No approved friends yet – send them the invite link below.' : 'Nobody on the map yet.'}</p>`;
  for (const b of el.querySelectorAll('[data-kick]')) b.onclick = () => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Sure?'; b.classList.add('sure'); return; }
    b.disabled = true; removeMember(b.dataset.kick);
  };
}
function backupSheet() {
  const code = backupCode();
  openSheet('Admin backup code', `
    <p>With this code you can restore admin access to the group on any phone. Keep it somewhere safe – for example in your notes or a message to yourself.</p>
    <div class="explain warn"><b>Don’t send it to anyone.</b> Whoever has this code can approve and remove friends.</div>
    <textarea class="t code-box" id="bkTxt" readonly>${esc(code)}</textarea>
    <div class="btns"><button class="btn brand" id="bkCopy">Copy code</button><button class="btn alt" id="bkDone">I’ve saved it</button></div>`, 'Keep it private', 'backup');
  $('bkCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(code); status('Code copied ✓', 2000); } catch { const t = $('bkTxt'); t.focus(); t.select(); status('Select and copy the code', 2500); }
    store.set('backedUp', true);
  };
  $('bkDone').onclick = () => { store.set('backedUp', true); groupSheet(); };
}

// On iPhone, a Home Screen app keeps its data separate from Safari – so people should join from inside the installed app
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iosTip = () => isIOS && !isStandalone ? `<div class="explain warn"><b>On iPhone:</b> first add the app to your Home Screen (Share button in Safari → “Add to Home Screen”), open it from there, and only then join. Otherwise the Home Screen app won’t remember your group. Got a link? Copy it and paste it inside the app.</div>` : '';
// An invite is kept and taken out of the address, so an icon saved from this page does not open the invite again each time.
// In Safari on iPhone it stays in the address: the app on the Home Screen has its own memory and needs the link again.
const keepInvite = j => { store.set('invite', j ? '#j=' + j.lobby + '.' + j.adminPub : ''); if (parseJoin(location.hash) && !(j && isIOS && !isStandalone)) history.replaceState(null, '', location.pathname); };
const invite = () => parseJoin(store.get('invite', '')) || parseJoin(location.hash);
function setupDialog() {
  if (grp && !invite()) return showSettings();
  let col = me.color, emo = me.emoji;
  const j = invite(), mode = grp ? 'edit' : j ? 'join' : 'create';
  openSheet({ edit: 'My profile', join: 'Join the group', create: 'Friends on the map' }[mode], `
    ${mode !== 'edit' ? iosTip() : ''}
    ${mode === 'join' ? '<p class="note">Pick a nickname and an emoji. After you send the request, the group admin needs to approve you.</p>' : ''}
    ${mode === 'create' ? `<details class="more" open><summary>I got an invite link from a friend</summary>
      <input class="t" id="jlink" placeholder="Paste the link here" autocomplete="off">
      <div class="btns"><button class="btn alt" id="goJoinLink">Continue</button></div></details>
      <h3>Or start a new group (you’ll be the admin)</h3>` : ''}
    <label class="f" for="nm">Nickname</label>
    <input class="t" id="nm" maxlength="20" value="${esc(me.name)}" placeholder="e.g. Ori" autocomplete="nickname">
    <label class="f">I ride</label>${sportSeg('setSport')}
    <label class="f">Your emoji on the map</label>
    <div class="emojis" id="emos">${EMOJIS.map(e => `<button type="button" data-e="${e}" class="${e === emo ? 'sel' : ''}" aria-label="Emoji ${e}">${e}</button>`).join('')}</div>
    <label class="f">Your colour</label>
    <div class="colors" id="cols">${COLORS.map(c => `<button type="button" style="background:${c}" data-c="${c}" class="${c === col ? 'sel' : ''}" aria-label="Colour ${c}"></button>`).join('')}</div>
    <div class="btns"><button class="btn brand" id="go">${{ edit: 'Save', join: 'Send request', create: 'Create group' }[mode]}</button>${mode === 'join' ? '<button class="btn alt" id="noJoin">Don’t join</button>' : ''}</div>
    ${mode === 'create' ? `<details class="more"><summary>I have an admin backup code</summary>
      <textarea class="t code-box" id="rcode" placeholder="V4M1...."></textarea>
      <div class="btns"><button class="btn alt" id="goRestore">Restore admin</button></div></details>` : ''}
    <p class="note">Nickname, emoji and location are end-to-end encrypted. Only friends the admin approved can see them.</p>`, mode === 'join' ? 'You’ve been invited' : '', 'setup');
  $('emos').onclick = e => { const b = e.target.closest('[data-e]'); if (!b) return; emo = b.dataset.e; for (const x of $('emos').children) x.classList.toggle('sel', x === b); };
  $('cols').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; col = b.dataset.c; for (const x of $('cols').children) x.classList.toggle('sel', x === b); };
  bindSportSeg('setSport');
  const saveMe = () => { const n = $('nm').value.trim(); if (!n) { $('nm').focus(); status('Pick a nickname first', 2000); return false; } me.name = n; me.color = col; me.emoji = emo; store.set('me', me); styleMe(); pushProfile(); return true; };
  $('go').onclick = async () => {
    if (!saveMe()) return;
    $('go').disabled = true;
    try {
      if (mode === 'create') { await createGroup(); keepInvite(null); }
      else if (mode === 'join') { await joinGroup(j); keepInvite(null); }
      else {
        if (grp.role === 'admin' && adm && adm.members[me.id]) { Object.assign(adm.members[me.id], { name: me.name, emoji: me.emoji, color: me.color }); saveAdm(); publishRoster(); publishAdmin(); }
        if (grp.role === 'member' && grp.status === 'pending') publishRequest();
        if (sharing) publishLoc(true);
      }
      groupSheet();
    } catch (e) { console.error(e); status('Something went wrong – please try again.', 3000); $('go').disabled = false; }
  };
  if ($('noJoin')) $('noJoin').onclick = () => { keepInvite(null); closeSheet(); };
  if ($('goJoinLink')) $('goJoinLink').onclick = () => {
    const j2 = parseJoin($('jlink').value);
    if (!j2) { status('That link doesn’t look right – copy the whole link from the message.', 3000); return; }
    keepInvite(j2); setupDialog();
  };
  if ($('goRestore')) $('goRestore').onclick = async () => {
    const b = parseBackup($('rcode').value);
    if (!b) { status('That code isn’t valid', 2500); return; }
    if (!saveMe()) return;
    await restoreAdmin(b); keepInvite(null); groupSheet();
  };
}
function handleJoinHash() {
  const j = parseJoin(location.hash);
  if (!j) return false;
  if (grp && grp.lobby === j.lobby) { keepInvite(null); return false; }
  // the same invite again, from an icon that was saved with it: it waits behind the Friends button
  if (!isIOS && store.get('inviteSeen', '') === j.lobby) { keepInvite(j); status('The group invitation is waiting under “Friends”', 3500); return false; }
  store.set('inviteSeen', j.lobby); keepInvite(j);
  if (grp) {
    openSheet('Invite to another group', `<p>You opened an invite to a different group. Switching will take you out of your current group.</p>
      <div class="btns"><button class="btn brand" id="swYes">Switch group</button><button class="btn alt" id="swNo">Stay</button></div>`, '', 'switch');
    $('swYes').onclick = () => { leaveGroup(); setTimeout(setupDialog, 600); };
    $('swNo').onclick = () => { keepInvite(null); closeSheet(); };
    return true;
  }
  setupDialog(); return true;
}

// ---------- start ----------
// ---------- opening animation ----------
// The film and its length are in index.html and never wait for the network; here we only notice when it ends (or was tapped away).
let splashDone = null; const splashGone = new Promise(r => (splashDone = r));
{
  const s = $('splash'), gone = () => { if (s) s.remove(); splashDone(); };
  if (!s) gone();
  else {
    s.addEventListener('animationend', e => { if (e.target === s) gone(); });
    s.onclick = () => s.classList.add('out');
    if (getComputedStyle(s).visibility === 'hidden') gone(); else setTimeout(gone, 7000);
  }
}
const mapReady = new Promise(r => map.once('load', r));
let touched = false; map.once('mousedown', () => (touched = true)); map.once('touchstart', () => (touched = true)); map.once('wheel', () => (touched = true));
splashGone.then(() => { if (!map.loaded()) status('Loading map…'); });
mapReady.then(() => { if (['Loading map…', tr('Loading map…')].includes(loadEl.textContent)) status('', 0); });
// the same short flight to the ski area on every launch, right after the opening animation
if (INTRO && !BACK) Promise.all([splashGone, Promise.race([mapReady, new Promise(r => setTimeout(r, 5000))])]).then(async () => {
  if (touched || route || $('sheet').classList.contains('open') || map.isMoving()) return;
  const e = await Promise.race([groundAt(START.center), new Promise(r => setTimeout(r, 300))]);
  if (!touched) map.easeTo(Object.assign({ ...START, duration: 2600, easing: t => 1 - Math.pow(1 - t, 3) }, e != null ? { elevation: e } : {}));
});
setTimeout(() => { if (['Loading map…', tr('Loading map…')].includes(loadEl.textContent)) status('', 0); }, 8000);
(async () => {
  loadData(false); loadStatus();
  if (grp) { try { await setupKeys(); connect(); } catch (e) { console.error(e); } }
  if (grp && sharing) startGeo();
  else if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') startGeo(); }).catch(() => {});
  if (store.get('wake', false)) setWake(true);
  updateCount();
  splashGone.then(() => setTimeout(() => { if (!handleJoinHash() && !store.get('welcomed2', false)) welcome(); }, 500));
})();
window.addEventListener('hashchange', handleJoinHash);
const W = () => ['who', 'ride', 'gps', 'save'];
function welcome(step) {
  store.set('welcomed2', true);
  const all = hasAccounts() ? ['mail', ...W()] : W();
  step = step || all[0]; const i = all.indexOf(step), next = () => welcome(all[i + 1]);
  const dots = `<div class="obdots" role="img" aria-label="Step ${i + 1} of ${all.length}">${all.map(k => `<i class="${k === step ? 'on' : ''}"></i>`).join('')}</div>`, of = `Step ${i + 1} of ${all.length}`;
  if (step === 'mail') return signIn({ head: dots, sub: of, done: known => welcome(known ? 'gps' : 'who'), skip: next });
  if (step === 'who') {
    let emo = me.emoji || EMOJIS[1];
    openSheet('Hi! I’m the snowman', `${dots}<div class="explain">I’ll show you the app: runs, lifts and restaurants, your friends live on the map, and directions. First, tell me who you are.</div>
      <label class="f" for="obName">Your nickname</label><input class="t" id="obName" maxlength="20" value="${esc(me.name)}" placeholder="e.g. Ori" autocomplete="nickname">
      <label class="f">Your emoji on the map</label><div class="emojis" id="obEmo">${EMOJIS.map(e => `<button type="button" data-e="${e}" class="${e === emo ? 'sel' : ''}">${e}</button>`).join('')}</div>
      <div class="btns"><button class="btn brand" id="obNext">Next</button></div><button class="linkbtn" id="obSkip">Skip</button>`, of + ' · who you are', 'welcome');
    $('obEmo').onclick = e => { const b = e.target.closest('[data-e]'); if (!b) return; emo = b.dataset.e; $('obEmo').querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b)); };
    $('obNext').onclick = () => { const n = $('obName').value.trim(); if (n) me.name = n; me.emoji = emo; store.set('me', me); styleMe(); next(); };
    $('obSkip').onclick = closeSheet;
  } else if (step === 'ride') {
    openSheet('How do you ride?', `${dots}${sportSection()}${homeSection()}
      <div class="btns"><button class="btn brand" id="obNext">Next</button></div>`, of + ' · routes are planned for you', 'welcome');
    bindSportSeg('mySport'); bindHome();
    $('obNext').onclick = () => { pushProfile(); next(); };
  } else if (step === 'gps') {
    openSheet('See yourself on the map', `${dots}<div class="obhero"><i></i></div>
      <div class="explain">Your phone will ask for your location. It’s used for your spot on the map, directions and SOS. Friends see it only if you join a group and turn sharing on.</div>
      <div class="btns"><button class="btn brand" id="obGps">Turn on location</button></div><button class="linkbtn" id="obNext">Not now</button>`, of + ' · your position', 'welcome');
    $('obGps').onclick = () => { startGeo(); next(); };
    $('obNext').onclick = next;
  } else {
    const saved = store.get('offlineAt', 0);
    openSheet('Ready for the slopes', `${dots}${iosTip()}
      <div class="explain">There’s often no signal up on the mountain. Save the map on this phone once, on Wi-Fi (about 80 MB) – the map, your position and directions then work without internet.</div>
      <div class="btns"><button class="btn brand" id="obOff">${saved ? 'Map saved ✓ – save again' : 'Save the map now'}</button></div>
      <div class="btns"><button class="btn alt" id="wJoin">Set up friends</button><button class="btn alt" id="wLater">Start exploring</button></div>`, of + ' · before you go', 'welcome');
    $('obOff').onclick = () => downloadOffline($('obOff'));
    $('wJoin').onclick = setupDialog; $('wLater').onclick = closeSheet;
  }
}
updateAtStart();
setInterval(refreshFriends, 30000);
tourWatch();
if (measuring()) setTimeout(() => { trackCut = true; startGeo(); paintMeasure(); }, 1500);   // reopened while measuring
})();
